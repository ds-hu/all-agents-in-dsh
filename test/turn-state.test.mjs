/**
 * PR 06 unit tests: pure delivery/turn state machine (`turn-state.ts`) plus
 * driver-level coverage for early frames, steered/out_of_band receipts,
 * single-shot cancel with "正在核对", idle silence deadline vs human wait,
 * unrelated/duplicate frames not extending timeout, and double dispose.
 *
 * @module all-agents-in-dsh/test/turn-state
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  initialTurnMachineState,
  toWireTurnState,
  transitionTurn,
} from '../lib/host/runtime/turn-state.js'
import { TurnDriver } from '../lib/host/runtime/turn-driver.js'
import { createDshEventCollector, createFakeClock, createOrchestratableEngine } from './helpers.mjs'

test('pure turn machine covers claim → early frame → receipt → permission → chain → settle', () => {
  let state = initialTurnMachineState(1, 'agent-1')
  assert.equal(toWireTurnState(state.phase), 'idle')

  let res = transitionTurn(state, { type: 'claim', bindingGeneration: 1, agentId: 'agent-1' })
  state = res.state
  assert.equal(state.phase, 'preparing')
  assert.deepEqual(res.actions.map((a) => a.type), ['record_delivery', 'subscribe'])

  res = transitionTurn(state, { type: 'subscription_ready' })
  state = res.state
  assert.equal(state.phase, 'awaiting_receipt')
  assert.deepEqual(res.actions.map((a) => a.type), ['submit'])

  // Early frame before receipt is buffered, not dropped or prematurely settled.
  res = transitionTurn(state, { type: 'frame_arrived', bindingGeneration: 1, agentId: 'agent-1' })
  state = res.state
  assert.equal(state.phase, 'awaiting_receipt')
  assert.equal(state.earlyFrameCount, 1)
  assert.deepEqual(res.actions.map((a) => a.type), ['buffer_early_frame'])

  // Late receipt flushes early frames and enters running.
  res = transitionTurn(state, { type: 'receipt', status: 'steered', receiptId: 'r1' })
  state = res.state
  assert.equal(state.phase, 'running')
  assert.ok(res.actions.some((a) => a.type === 'flush_early_frames'))
  assert.ok(res.actions.some((a) => a.type === 'record_delivery' && a.status === 'steered'))

  // Two overlapping permissions pause once and resume only when the last resolves.
  res = transitionTurn(state, { type: 'permission_requested', pendingCount: 1 })
  state = res.state
  assert.equal(state.phase, 'awaiting_reply')
  assert.ok(res.actions.some((a) => a.type === 'pause_idle_timer'))

  res = transitionTurn(state, { type: 'permission_requested', pendingCount: 2 })
  state = res.state
  assert.equal(state.pendingPermissions, 2)
  assert.equal(res.actions.some((a) => a.type === 'pause_idle_timer'), false)

  res = transitionTurn(state, { type: 'permission_resolved', pendingCount: 1 })
  state = res.state
  assert.equal(state.phase, 'awaiting_reply')
  assert.equal(res.actions.some((a) => a.type === 'resume_idle_timer'), false)

  res = transitionTurn(state, { type: 'permission_resolved', pendingCount: 0 })
  state = res.state
  assert.equal(state.phase, 'running')
  assert.ok(res.actions.some((a) => a.type === 'resume_idle_timer'))

  // Turn A chains to B; stale frame from wrong generation or duplicate turn A is ignored.
  res = transitionTurn(state, { type: 'turn_started', turnId: 'turn-A' })
  state = res.state
  res = transitionTurn(state, { type: 'turn_completed', bindingGeneration: 1, agentId: 'agent-1', turnId: 'turn-A', nextTurnPending: true })
  state = res.state
  assert.equal(state.phase, 'chaining')

  res = transitionTurn(state, { type: 'turn_completed', bindingGeneration: 1, agentId: 'agent-1', turnId: 'turn-A', nextTurnPending: false })
  state = res.state
  assert.equal(state.phase, 'chaining')
  assert.equal(state.ignoredFrameCount, 1)

  res = transitionTurn(state, { type: 'turn_completed', bindingGeneration: 0, agentId: 'agent-1', turnId: 'turn-B', nextTurnPending: false })
  state = res.state
  assert.equal(state.phase, 'chaining')
  assert.equal(state.ignoredFrameCount, 2)

  res = transitionTurn(state, { type: 'turn_started', turnId: 'turn-B' })
  state = res.state
  res = transitionTurn(state, { type: 'turn_completed', bindingGeneration: 1, agentId: 'agent-1', turnId: 'turn-B', nextTurnPending: false })
  state = res.state
  assert.equal(state.phase, 'settled')
  assert.ok(res.actions.some((a) => a.type === 'cleanup'))
})

test('pure turn machine handles out_of_band, cancel_once, cancel_unconfirmed, and unknown disconnect', () => {
  let state = initialTurnMachineState(0, 'a1')
  state = transitionTurn(state, { type: 'claim', bindingGeneration: 0, agentId: 'a1' }).state
  state = transitionTurn(state, { type: 'subscription_ready' }).state
  const oob = transitionTurn(state, { type: 'receipt', status: 'out_of_band', receiptId: 'oob-1' })
  assert.equal(oob.state.phase, 'settled')
  assert.ok(oob.actions.some((a) => a.type === 'record_delivery' && a.status === 'out_of_band'))

  let active = initialTurnMachineState(0, 'a1')
  active = transitionTurn(active, { type: 'claim', bindingGeneration: 0, agentId: 'a1' }).state
  active = transitionTurn(active, { type: 'subscription_ready' }).state
  active = transitionTurn(active, { type: 'receipt', status: 'turn_started' }).state
  const c1 = transitionTurn(active, { type: 'cancel_requested', reason: 'stop' })
  const c2 = transitionTurn(c1.state, { type: 'cancel_requested', reason: 'stop again' })
  assert.ok(c1.actions.some((a) => a.type === 'request_cancel_once'))
  assert.equal(c2.actions.some((a) => a.type === 'request_cancel_once'), false)
  const unconfirmed = transitionTurn(c1.state, { type: 'cancel_unconfirmed', reason: 'pending' })
  assert.equal(unconfirmed.state.phase, 'unverified')
  assert.equal(unconfirmed.state.unverifiedReason, '正在核对')

  const dropped = transitionTurn(active, { type: 'stream_disconnected', receiptKnown: false, reason: 'lost' })
  assert.equal(dropped.state.phase, 'unverified')
  assert.ok(dropped.actions.some((a) => a.type === 'verify_core'))
})

test('TurnDriver buffers early frames before receipt and preserves delivery metadata without body', async () => {
  const collector = createDshEventCollector()
  let releaseReceipt
  const receiptGate = new Promise((resolve) => { releaseReceipt = resolve })
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: async () => {
      await receiptGate
      return { deliveryStatus: 'turn_started', messageId: 'p-early' }
    },
  })
  const driver = new TurnDriver({
    ctx: collector.ctx,
    adapter: engine.adapter,
    bindings: collector.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: collector.logger,
    config: {},
    ...collector.driverCallbacks,
  })
  collector.session.append('turn/start', { turn: 1 })
  const drivePromise = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u-secret', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'SUPER_SECRET_BODY' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  // Emit frames BEFORE send() receipt resolves.
  engine.emit({ type: 'turn_started', turnId: 't-early' })
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'arrived-early', messageId: 'm1' } })
  engine.emit({ type: 'turn_completed', turnId: 't-early' })
  releaseReceipt()
  await drivePromise

  const texts = collector.session.events
    .filter((e) => e.type === 'assistant/message')
    .flatMap((e) => e.data.message.content.filter((b) => b.type === 'text').map((b) => b.text))
  assert.deepEqual(texts, ['arrived-early'])
  const delivery = driver.deliveryOf(collector.sessionId)
  assert.equal(delivery?.status, 'settled')
  assert.deepEqual(delivery?.sourceMessageIds, ['u-secret'])
  assert.equal(JSON.stringify(delivery).includes('SUPER_SECRET_BODY'), false, 'delivery record must never persist message body')
  assert.equal(engine.openSubscriptions, 0)
})

test('TurnDriver sends cancel once, marks 正在核对 on cancel error, and handles double dispose safely', async () => {
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'turn_started', messageId: 'p1' }),
  })
  let cancelCalls = 0
  engine.adapter.cancel = async () => {
    cancelCalls += 1
    throw new Error('core busy')
  }
  const driver = new TurnDriver({
    ctx: collector.ctx,
    adapter: engine.adapter,
    bindings: collector.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: collector.logger,
    config: {},
    ...collector.driverCallbacks,
  })
  collector.session.append('turn/start', { turn: 1 })
  const drivePromise = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'work' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  await Promise.all([driver.cancel(collector.sessionId), driver.cancel(collector.sessionId)])
  await assert.rejects(() => drivePromise, (err) => err.name === 'AbortError')
  assert.equal(cancelCalls, 1, 'cancel must be dispatched to core at most once per active drive')
  assert.ok(collector.turnStates.some((s) => s.error === '正在核对'))
  driver.dispose()
  driver.dispose()
  assert.equal(engine.openSubscriptions, 0)
})

test('unrelated frames do not extend idle silence deadline while permission pauses it', async () => {
  const clock = createFakeClock(1_000)
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'turn_started', messageId: 'p1' }),
  })
  const driver = new TurnDriver({
    ctx: collector.ctx,
    adapter: engine.adapter,
    bindings: collector.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: collector.logger,
    config: {},
    idleTimeoutMs: 100,
    clock: {
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    },
    ...collector.driverCallbacks,
  })
  collector.session.append('turn/start', { turn: 1 })
  const drivePromise = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'slow' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  for (let i = 0; i < 50 && clock.pendingCount === 0; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(clock.pendingCount, 1, 'idle silence timer should be armed')
  // Advance 60ms, send unrelated frame, advance 50ms -> total 110ms > 100ms deadline, so it MUST time out.
  clock.advance(60)
  engine.emit({ type: 'mode_changed', modeId: 'default' })
  await new Promise((resolve) => setImmediate(resolve))
  clock.advance(50)
  await assert.rejects(() => drivePromise, (err) => err.code === 'AAID_TURN_TIMEOUT')
  assert.equal(clock.pendingCount, 0, 'no leaked timers after timeout')
})

test('permission wait pauses idle silence timer and resumes a fresh window after final resolution', async () => {
  const clock = createFakeClock(5_000)
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'turn_started', messageId: 'p2' }),
  })
  let releaseAsk
  const askBlocked = new Promise((resolve) => { releaseAsk = resolve })
  const driver = new TurnDriver({
    ctx: collector.ctx,
    adapter: engine.adapter,
    bindings: collector.bindings,
    interaction: {
      handleRequest: async () => { await askBlocked; return { behavior: 'allow', selectedActionId: 'ok' } },
      cancel() {},
    },
    logger: collector.logger,
    config: {},
    idleTimeoutMs: 100,
    clock: { now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
    ...collector.driverCallbacks,
  })
  collector.session.append('turn/start', { turn: 1 })
  const drivePromise = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'ask' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  for (let i = 0; i < 50 && clock.pendingCount === 0; i += 1) await new Promise((resolve) => setImmediate(resolve))
  engine.emit({ type: 'permission_requested', request: { id: 'req-1', kind: 'tool', provider: 'codex', name: 'write', actions: [{ id: 'ok', label: 'Allow', behavior: 'allow' }] } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(clock.pendingCount, 0, 'idle timer must pause while awaiting human reply')
  clock.advance(500)
  releaseAsk()
  await new Promise((resolve) => setImmediate(resolve))
  engine.emit({ type: 'turn_completed', turnId: 't-perm' })
  await drivePromise
  assert.equal(clock.pendingCount, 0)
})
