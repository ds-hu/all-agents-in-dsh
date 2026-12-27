/**
 * V4 lifecycle-relationship regression tests for `TurnDriver` and `SubagentMirror`.
 *
 * Mirrors the mandatory checks from `@deepseek-ai/dsh-session-format-v3-to-v4`
 * (`assertV4LifecycleRelationships`) plus `assertCurrentAssistantStreams` from
 * `dsh-session-persistence-jsonl` using `BlockAssembler` and
 * `expandAssistantStream` from `@deepseek-ai/dsh-llm`, so every event sequence
 * produced here would survive a cold DSH restart from `session.v4.jsonl.zstd`.
 *
 * @module all-agents-in-dsh/test/turn-driver
 */

import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import test from 'node:test'
import { BlockAssembler, expandAssistantStream } from '@deepseek-ai/dsh-llm'
import { TurnDriver } from '../lib/host/runtime/turn-driver.js'
import { SubagentMirror } from '../lib/host/runtime/subagent-mirror.js'
import { createDshEventCollector, createOrchestratableEngine } from './helpers.mjs'

/**
 * Validate V4 turn/step nesting, tool-call ownership, compaction pairing, and
 * embedded `assistant/message.stream` consistency across one session event log.
 */
function assertV4SessionLog(events) {
  let turn = null
  let step = null
  let nextTurn = 1
  let nextStep = 1
  let compaction = null
  const tools = new Map()

  for (const [index, event] of events.entries()) {
    const data = event.data ?? {}
    if (event.type === 'turn/start') {
      assert.equal(turn, null, `seq ${index}: turn/start overlaps open turn ${turn}`)
      assert.equal(compaction, null, `seq ${index}: turn/start crosses open compaction`)
      assert.equal(data.turn, nextTurn, `seq ${index}: expected turn ${nextTurn}, got ${data.turn}`)
      turn = nextTurn
      nextStep = 1
      tools.clear()
      continue
    }
    if (event.type === 'turn/end') {
      assert.equal(compaction, null, `seq ${index}: turn/end crosses open compaction`)
      assert.equal(data.turn, turn, `seq ${index}: turn/end mismatch`)
      assert.equal(step, null, `seq ${index}: turn/end leaves open step ${step}`)
      assert.equal(tools.size, 0, `seq ${index}: turn/end leaves unresolved tool call ${tools.keys().next().value}`)
      turn = null
      nextTurn += 1
      continue
    }
    if (event.type === 'step/start') {
      assert.equal(data.turn, turn, `seq ${index}: step/start turn mismatch`)
      assert.equal(step, null, `seq ${index}: step/start overlaps open step ${step}`)
      assert.equal(data.step, nextStep, `seq ${index}: expected step ${nextStep}, got ${data.step}`)
      step = nextStep
      continue
    }
    if (event.type === 'step/end') {
      assert.equal(data.turn, turn, `seq ${index}: step/end turn mismatch`)
      assert.equal(data.step, step, `seq ${index}: step/end step mismatch`)
      assert.equal(tools.size, 0, `seq ${index}: step/end leaves unresolved tool call ${tools.keys().next().value}`)
      step = null
      nextStep += 1
      continue
    }
    if (event.type === 'compaction/start') {
      assert.equal(compaction, null, `seq ${index}: compaction/start overlaps open compaction`)
      assert.equal(data.turn, turn, `seq ${index}: compaction/start turn mismatch`)
      compaction = { id: data.compactionId, turn: data.turn, summarized: false }
      continue
    }
    if (event.type === 'compaction/summary') {
      assert.ok(compaction !== null && compaction.id === data.compactionId, `seq ${index}: orphan compaction/summary`)
      assert.equal(compaction.summarized, false, `seq ${index}: duplicate compaction/summary`)
      compaction.summarized = true
      continue
    }
    if (event.type === 'compaction/end') {
      assert.ok(compaction !== null && compaction.id === data.compactionId, `seq ${index}: orphan compaction/end`)
      assert.ok(data.error !== undefined || compaction.summarized, `seq ${index}: successful compaction/end requires one summary`)
      compaction = null
      continue
    }
    if (event.type === 'assistant/message') {
      assert.equal(data.turn, turn, `seq ${index}: assistant/message turn mismatch (${data.turn} vs ${turn})`)
      assert.equal(data.step, step, `seq ${index}: assistant/message step mismatch (${data.step} vs ${step})`)
      for (const block of data.message.content) {
        if (block.type !== 'tool-call') continue
        assert.equal(tools.has(block.id), false, `seq ${index}: repeats advertised tool call ${block.id}`)
        tools.set(block.id, { name: block.name, arguments: block.arguments, started: false })
      }
      if (Array.isArray(data.stream) && data.stream.length > 0) {
        const assembler = new BlockAssembler()
        for (const member of expandAssistantStream(data.stream)) assembler.push(member.chunk)
        const expected = data.interrupted === true ? assembler.interruptedBlocks() : assembler.blocks()
        assert.ok(isDeepStrictEqual(data.message.content, expected), `seq ${index}: message.content disagrees with embedded stream`)
        assert.ok(isDeepStrictEqual(data.usage, assembler.usage), `seq ${index}: message.usage disagrees with embedded stream`)
      }
      continue
    }
    if (event.type === 'tool/call') {
      assert.equal(data.turn, turn, `seq ${index}: tool/call turn mismatch`)
      assert.equal(data.step, step, `seq ${index}: tool/call step mismatch`)
      const pending = tools.get(data.callId)
      assert.ok(pending !== undefined, `seq ${index}: tool/call ${data.callId} has no advertised tool lifecycle`)
      assert.equal(pending.started, false, `seq ${index}: tool/call ${data.callId} started twice`)
      assert.equal(pending.name, data.name, `seq ${index}: tool/call ${data.callId} name mismatch`)
      assert.equal(pending.arguments, data.arguments, `seq ${index}: tool/call ${data.callId} arguments mismatch`)
      pending.started = true
      continue
    }
    if (event.type === 'tool/result') {
      assert.equal(data.turn, turn, `seq ${index}: tool/result turn mismatch (${data.turn} vs ${turn})`)
      assert.equal(data.step, step, `seq ${index}: tool/result step mismatch (${data.step} vs ${step})`)
      const id = data.message.toolCallId
      const pending = tools.get(id)
      assert.ok(pending !== undefined, `seq ${index}: tool/result ${id} has no advertised tool lifecycle`)
      assert.equal(pending.started, true, `seq ${index}: tool/result ${id} arrived before tool/call`)
      tools.delete(id)
    }
  }
}

/** Build a fake `Session` that records every appended event in order. */
function makeSession(id = 'sess-1') {
  const events = []
  return {
    id,
    header: { cwd: '/workspace', agentPreset: 'aaid', createdAt: 1 },
    get seq() { return events.length },
    events,
    snapshotEvents: () => events,
    append(type, data, options) {
      const entry = { seq: events.length, type, data, ...(options === undefined ? {} : { surfaceOp: options.surfaceOp }) }
      events.push(entry)
      return entry
    },
  }
}

/** Drive one AAID turn against a scripted list of Paseo stream events. */
async function runScriptedTurn(streamEvents, { abortAfter = undefined, closeAfter = undefined, failAfter = undefined, turn = 1 } = {}) {
  const session = makeSession()
  const frames = []
  const usages = []
  const logs = []
  const binding = {
    paseoAgentId: 'agent-1',
    agentKind: 'codex',
    modelId: null,
    modeId: null,
    thinkingOptionId: null,
    options: {},
    subagents: {},
    turnBoundaries: [],
    lastTodos: null,
    lastSettledTurnId: null,
    seedPrompt: null,
    pendingSwitch: null,
    updatedAt: 1,
  }
  const bindings = {
    get: () => binding,
    patch: async (_id, patch) => Object.assign(binding, patch),
    setLastTodos: async (_id, todos) => { binding.lastTodos = todos },
    setLastSettledTurn: async (_id, turnId) => { binding.lastSettledTurnId = turnId },
    appendTurnBoundary: async (_id, entry) => { binding.turnBoundaries.push(entry) },
    rememberPicked: async () => {},
  }
  let pushEvent = null
  const handle = {
    id: 'agent-1',
    timeline: {
      subscribe(handler) {
        pushEvent = (event) => handler({ agentId: 'agent-1', event })
        return { ready: Promise.resolve(), release: async () => {} }
      },
    },
  }
  const controller = new AbortController()
  const adapter = {
    ensureHandle: async () => handle,
    send: async () => {
      void (async () => {
        for (const [index, event] of streamEvents.entries()) {
          if (failAfter === index) {
            pushEvent?.({ type: 'error', error: 'stream boom' })
            return
          }
          pushEvent?.(event)
          await new Promise(resolve => setImmediate(resolve))
          if (abortAfter === index) { controller.abort(); return }
          if (closeAfter === index) return
        }
      })()
      return { deliveryStatus: 'started', messageId: 'msg-user-1' }
    },
    cancel: async () => {},
    respondToPermission: async () => {},
    agentControl: async () => undefined,
  }
  const ctx = {
    events: {
      dispatch() {
        return [(_carrier, _name, payload) => frames.push(payload.frame)]
      },
    },
    logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
  }
  const agent = { id: session.id, session }
  const driver = new TurnDriver({
    onUsage: (_id, usage) => usages.push(usage),
    ctx,
    adapter,
    bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'nope', interrupt: true }), cancel() {} },
    logger: { add: (level, message) => logs.push({ level, message }) },
    config: {},
  })

  session.append('turn/start', { turn })
  let thrown = null
  try {
    await driver.drive({
      agent,
      session,
      messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] }],
      turn,
      step: 1,
      signal: controller.signal,
    })
  } catch (error) {
    thrown = error
  }
  session.append('turn/end', { turn, reason: thrown === null ? { kind: 'completed' } : { kind: 'aborted', reason: { kind: 'legacy' } } })
  return { session, frames, logs, thrown, usages }
}

const shellCall = (callId, status, command = `echo ${callId}`, output = 'ok') => ({
  type: 'timeline',
  item: {
    type: 'tool_call',
    callId,
    name: 'shell',
    status,
    detail: { type: 'shell', command, ...(status === 'running' ? {} : { output, exitCode: 0 }) },
  },
})

test('sequential tool call closes step/end only after tool/result and passes V4 validation', async () => {
  const { session, frames, thrown } = await runScriptedTurn([
    shellCall('c1', 'running'),
    shellCall('c1', 'completed'),
    { type: 'timeline', item: { type: 'assistant_message', text: 'all done', messageId: 'm1' } },
    { type: 'turn_completed', turnId: 't1' },
  ])
  assert.equal(thrown, null)
  assertV4SessionLog(session.events)
  const seqTypes = session.events.map(e => e.type)
  assert.ok(seqTypes.indexOf('tool/result') < seqTypes.indexOf('step/end'))
  // Tool call announcement emitted no transient live frames.
  assert.ok(frames.every(frame => frame.type !== 'chunk' || frame.chunk.type !== 'block-start' || frame.chunk.blockType !== 'tool-call'))
})

test('6 concurrent tool calls with interleaved reasoning and todo/write stay V4-valid and preserve reasoning', async () => {
  const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']
  const { session, frames, thrown } = await runScriptedTurn([
    { type: 'timeline', item: { type: 'assistant_message', text: 'starting', messageId: 'm0' } },
    ...ids.map(id => shellCall(id, 'running')),
    { type: 'timeline', item: { type: 'reasoning', text: 'checking results' } },
    { type: 'timeline', item: { type: 'todo', items: [{ text: 'Step 1', status: 'in_progress' }] } },
    shellCall('c4', 'completed'),
    shellCall('c2', 'completed'),
    { type: 'timeline', item: { type: 'assistant_message', text: 'almost there', messageId: 'm1' } },
    shellCall('c6', 'completed'),
    shellCall('c1', 'completed'),
    shellCall('c5', 'completed'),
    shellCall('c3', 'completed'),
    { type: 'timeline', item: { type: 'assistant_message', text: ' done', messageId: 'm2' } },
    { type: 'turn_completed', turnId: 't1' },
  ])
  assert.equal(thrown, null)
  assertV4SessionLog(session.events)
  // Every tool call and result shares the same single pure tool step.
  const toolCalls = session.events.filter(e => e.type === 'tool/call')
  const toolResults = session.events.filter(e => e.type === 'tool/result')
  assert.equal(toolCalls.length, 6)
  assert.equal(toolResults.length, 6)
  assert.equal(new Set(toolCalls.map(e => e.data.step)).size, 1)
  assert.equal(new Set(toolResults.map(e => e.data.step)).size, 1)
  // Interleaved reasoning and text were flushed after the tool step closed, never dropped or overwritten.
  const visibleTexts = session.events
    .filter(e => e.type === 'assistant/message')
    .flatMap(e => e.data.message.content.filter(b => b.type === 'text' || b.type === 'reasoning').map(b => `${b.type}:${b.text}`))
  assert.deepEqual(visibleTexts, ['text:starting', 'reasoning:checking results', 'text:almost there done'])
  // No overlapping live `start` frames inside the tool step.
  const startCount = frames.filter(f => f.type === 'start').length
  assert.equal(startCount, 2) // opening text + post-tool reasoning/text only
})

test('completed tool call without prior running frame and duplicate frames are handled cleanly', async () => {
  const { session, thrown } = await runScriptedTurn([
    shellCall('c1', 'completed'),
    shellCall('c1', 'completed'),
    shellCall('c2', 'running'),
    shellCall('c2', 'running'),
    shellCall('c2', 'completed'),
    { type: 'turn_completed', turnId: 't1' },
  ])
  assert.equal(thrown, null)
  assertV4SessionLog(session.events)
  assert.equal(session.events.filter(e => e.type === 'tool/call').length, 2)
  assert.equal(session.events.filter(e => e.type === 'tool/result').length, 2)
})

test('turn_completed with a dangling running tool settles it before step/end and turn/end', async () => {
  const { session, thrown } = await runScriptedTurn([
    shellCall('dangling-1', 'running'),
    { type: 'timeline', item: { type: 'assistant_message', text: 'finishing anyway', messageId: 'm1' } },
    { type: 'turn_completed', turnId: 't1' },
  ])
  assert.equal(thrown, null)
  assertV4SessionLog(session.events)
  const result = session.events.find(e => e.type === 'tool/result')
  assert.equal(result.data.message.toolCallId, 'dangling-1')
  assert.equal(result.data.message.isError, true)
  assert.equal(result.data.error.code, 'interrupted')
})

test('abort, turn_failed, and turn_canceled with nextTurnPending close open tools and flush deferred text', async () => {
  const aborted = await runScriptedTurn([
    shellCall('c1', 'running'),
    { type: 'timeline', item: { type: 'reasoning', text: 'mid thought' } },
  ], { abortAfter: 1 })
  assert.ok(aborted.thrown !== null)
  assertV4SessionLog(aborted.session.events)
  assert.equal(aborted.session.events.filter(e => e.type === 'tool/result').length, 1)
  assert.ok(aborted.session.events.some(e => e.type === 'assistant/message' && e.data.interrupted === true))

  const failed = await runScriptedTurn([
    shellCall('c1', 'running'),
    { type: 'timeline', item: { type: 'assistant_message', text: 'partial' } },
    { type: 'turn_failed', error: 'boom' },
  ])
  assert.ok(failed.thrown !== null)
  assertV4SessionLog(failed.session.events)

  const chained = await runScriptedTurn([
    shellCall('c1', 'running'),
    { type: 'turn_canceled', reason: 'replaced', nextTurnPending: true },
    shellCall('c2', 'running'),
    shellCall('c2', 'completed'),
    { type: 'turn_completed', turnId: 't2' },
  ])
  assert.equal(chained.thrown, null)
  assertV4SessionLog(chained.session.events)
  assert.equal(chained.session.events.filter(e => e.type === 'tool/result').length, 2)
})

test('compaction loading/completed emits no invalid compaction/* events', async () => {
  const { session, logs, thrown } = await runScriptedTurn([
    { type: 'timeline', item: { type: 'compaction', status: 'loading' } },
    { type: 'timeline', item: { type: 'compaction', status: 'loading' } },
    { type: 'timeline', item: { type: 'compaction', status: 'completed' } },
    { type: 'timeline', item: { type: 'assistant_message', text: 'ok' } },
    { type: 'turn_completed', turnId: 't1' },
  ])
  assert.equal(thrown, null)
  assertV4SessionLog(session.events)
  assert.equal(session.events.some(e => e.type.startsWith('compaction/')), false)
  assert.ok(logs.some(entry => entry.message.includes('compaction loading')))
  assert.ok(logs.some(entry => entry.message.includes('compaction completed')))
})

test('SubagentMirror writes valid V4 turn/step boundaries and matching streams across polls and close', async () => {
  const parentSession = makeSession('parent-1')
  const childSession = makeSession('child-1')
  const parentAgent = { id: 'parent-1', session: parentSession, status: 'idle' }
  const childAgent = { id: 'child-1', session: childSession, status: 'idle' }
  const binding = {
    paseoAgentId: 'paseo-parent',
    agentKind: 'claude',
    modelId: null,
    modeId: null,
    thinkingOptionId: null,
    options: {},
    subagents: {},
    turnBoundaries: [],
    lastTodos: null,
    lastSettledTurnId: null,
    seedPrompt: null,
    pendingSwitch: null,
    updatedAt: 1,
  }
  const bindings = {
    get: () => binding,
    setSubagent: async (_parent, paseoId, childId) => { binding.subagents[paseoId] = childId },
    removeSubagent: async (_parent, paseoId) => { delete binding.subagents[paseoId] },
  }
  const ctx = {
    get(name) {
      if (name === 'agents') {
        return {
          create: async () => ({ agent: childAgent, dispose: async () => {} }),
          get: (id) => (id === 'child-1' ? childAgent : id === 'parent-1' ? parentAgent : undefined),
        }
      }
      if (name === 'sessionPersistence') return {}
      return undefined
    },
  }
  const polls = [
    [
      { seq: 1, item: { type: 'reasoning', text: 'plan first' } },
      { seq: 2, item: { type: 'tool_call', callId: 'sub-c1', name: 'shell', status: 'running', detail: { type: 'shell', command: 'ls' } } },
      { seq: 3, item: { type: 'assistant_message', text: 'waiting on ls', messageId: 'sm1' } },
    ],
    [
      { seq: 2, item: { type: 'tool_call', callId: 'sub-c1', name: 'shell', status: 'completed', detail: { type: 'shell', command: 'ls', output: 'a.txt', exitCode: 0 } } },
      { seq: 4, item: { type: 'tool_call', callId: 'sub-c2', name: 'shell', status: 'running', detail: { type: 'shell', command: 'sleep 1' } } },
    ],
  ]
  let pollIndex = 0
  const adapter = {
    subagents: async () => [{ id: 'p-sub-1', title: 'Helper', status: 'running', createdAt: 1, updatedAt: 2 }],
    fetchProviderSubagentTimeline: async () => polls[Math.min(pollIndex++, polls.length - 1)],
  }
  const mirror = new SubagentMirror({ ctx, adapter, bindings, logger: { add() {} }, pollIntervalMs: 60_000 })
  await mirror.sync(parentAgent, binding)
  await mirror.sync(parentAgent, binding)
  await mirror.close('parent-1')
  assertV4SessionLog(childSession.events)
  assert.equal(childSession.events.filter(e => e.type === 'tool/call').length, 2)
  assert.equal(childSession.events.filter(e => e.type === 'tool/result').length, 2)
  assert.equal(childSession.events.filter(e => e.type === 'turn/end').length, 1)
  const deferredText = childSession.events
    .filter(e => e.type === 'assistant/message')
    .flatMap(e => e.data.message.content.filter(b => b.type === 'text').map(b => b.text))
  assert.deepEqual(deferredText, ['waiting on ls'])
})

test('R1: duplicate turn_completed for A after nextTurnPending and B start is ignored without ending B', async () => {
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'started', messageId: 'msg-A' }),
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
    messages: [{ id: 'u-a', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'A' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')

  engine.emit({ type: 'turn_started', turnId: 'turn-A' })
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'reply-A', messageId: 'mA' } })
  engine.emit({ type: 'turn_completed', turnId: 'turn-A', nextTurnPending: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(engine.openSubscriptions, 1, 'subscription stays open for chained B')
  assert.equal(collector.boundaryWrites.length, 1)

  engine.emit({ type: 'turn_started', turnId: 'turn-B' })
  // Late duplicate terminal frame for A must be ignored.
  engine.emit({ type: 'turn_completed', turnId: 'turn-A' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(engine.openSubscriptions, 1, 'duplicate turn_completed(A) must not close B subscription')
  assert.equal(collector.boundaryWrites.length, 1, 'duplicate turn_completed(A) must not write a second boundary')
  assert.equal(collector.turnStates.some(s => s.turnState === 'completed'), false)

  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'reply-B', messageId: 'mB' } })
  engine.emit({ type: 'turn_completed', turnId: 'turn-B' })
  await drivePromise

  assert.equal(engine.openSubscriptions, 0)
  assert.equal(collector.boundaryWrites.length, 2)
  assert.equal(collector.turnStates.filter(s => s.turnState === 'completed').length, 1)
  const texts = collector.session.events
    .filter(e => e.type === 'assistant/message')
    .flatMap(e => e.data.message.content.filter(b => b.type === 'text').map(b => b.text))
  assert.deepEqual(texts, ['reply-A', 'reply-B'])
})

test('R1: duplicate turn_completed for A after full drive rebuild is ignored', async () => {
  const collector = createDshEventCollector({
    bindingOverrides: { lastSettledTurnId: 'turn-A', lastSettledAgentId: 'agent-1', bindingGeneration: 0 },
  })
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'started', messageId: 'msg-B' }),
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
  collector.session.append('turn/start', { turn: 2 })
  const drivePromise = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u-b', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'B' }] }],
    turn: 2,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')

  engine.emit({ type: 'turn_completed', turnId: 'turn-A' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(engine.openSubscriptions, 1)
  assert.equal(collector.boundaryWrites.length, 0)

  engine.emit({ type: 'turn_started', turnId: 'turn-B' })
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'B-after-rebuild', messageId: 'mB2' } })
  engine.emit({ type: 'turn_completed', turnId: 'turn-B' })
  await drivePromise

  assert.equal(engine.openSubscriptions, 0)
  assert.equal(collector.boundaryWrites.length, 1)
  assert.equal(collector.boundaryWrites[0].dshTurn, 2)
  assert.equal(collector.turnStates.filter(s => s.turnState === 'completed').length, 1)
})

test('turn_completed with missing turnId never treats two undefined ids as duplicates', async () => {
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'started', messageId: 'msg-1' }),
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
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'first-out', messageId: 'm1' } })
  engine.emit({ type: 'turn_completed', nextTurnPending: true })
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'second-out', messageId: 'm2' } })
  engine.emit({ type: 'turn_completed' })
  await drivePromise

  assert.equal(collector.boundaryWrites.length, 2)
  assert.equal(collector.turnStates.filter(s => s.turnState === 'completed').length, 1)
})

test('stale turn_failed and turn_canceled for settled turn A do not abort active turn B', async () => {
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'started', messageId: 'msg-A' }),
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
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'A' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  engine.emit({ type: 'turn_started', turnId: 'turn-A' })
  engine.emit({ type: 'turn_completed', turnId: 'turn-A', nextTurnPending: true })
  engine.emit({ type: 'turn_started', turnId: 'turn-B' })
  engine.emit({ type: 'turn_failed', turnId: 'turn-A', error: 'late failure' })
  engine.emit({ type: 'turn_canceled', turnId: 'turn-A', reason: 'late cancel' })
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'B-survived', messageId: 'mB' } })
  engine.emit({ type: 'turn_completed', turnId: 'turn-B' })
  await drivePromise
  assert.equal(collector.turnStates.some(s => s.turnState === 'failed' || s.turnState === 'aborted'), false)
  assert.equal(collector.turnStates.filter(s => s.turnState === 'completed').length, 1)
})

test('ambiguous terminal frame queries core and reports unverified delivery instead of completed', async () => {
  const collector = createDshEventCollector()
  let coreStatus = 'running'
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'started', messageId: 'msg-1' }),
  })
  engine.adapter.agentControl = async () => (coreStatus === undefined ? undefined : { status: coreStatus })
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
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'A' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  engine.emit({ type: 'turn_started', turnId: 'turn-B' })
  // While core reports running, mismatched terminal frame is ignored.
  engine.emit({ type: 'turn_completed', turnId: 'turn-unknown-1' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(engine.openSubscriptions, 1)
  // Once core cannot confirm status, settlement stops and surfaces unverified delivery.
  coreStatus = undefined
  engine.emit({ type: 'turn_completed', turnId: 'turn-unknown-2' })
  await assert.rejects(() => drivePromise, (error) => error.code === 'AAID_DELIVERY_UNVERIFIED')
  assert.equal(collector.turnStates.some(s => s.turnState === 'completed'), false)
  assert.equal(collector.turnStates.at(-1)?.turnState, 'failed')
  assert.match(collector.turnStates.at(-1)?.error ?? '', /交付状态待核对/)
})

test('open, subscribe, and send failures settle streaming to failed and old finally preserves new drive', async () => {
  for (const mode of ['open', 'subscribe', 'send']) {
    const collector = createDshEventCollector({
      bindingOverrides: mode === 'open' ? { paseoAgentId: null } : {},
    })
    const engine = createOrchestratableEngine({ collector })
    if (mode === 'open') engine.adapter.createAgent = async () => { throw new Error('open boom') }
    if (mode === 'subscribe') {
      engine.handle.timeline.subscribe = () => ({ ready: Promise.reject(new Error('sub boom')), release: async () => {} })
    }
    if (mode === 'send') engine.adapter.send = async () => { throw new Error('send boom') }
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
    await assert.rejects(() => driver.drive({
      agent: collector.agent,
      session: collector.session,
      messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] }],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    }))
    assert.equal(collector.turnStates[0]?.turnState, 'streaming')
    assert.equal(collector.turnStates.at(-1)?.turnState, 'failed', `${mode} failure must not leave streaming hanging`)
    assert.equal(driver.isDriving(collector.sessionId), false)
  }

  // Ownership check: old drive exiting after a new drive started must not clear `driving`.
  const collector = createDshEventCollector()
  let sendCount = 0
  let releaseFirstSend
  const firstSendBlocked = new Promise(resolve => { releaseFirstSend = resolve })
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: async () => {
      sendCount += 1
      if (sendCount === 1) {
        await firstSendBlocked
        throw new Error('stale send failed')
      }
      return { deliveryStatus: 'started', messageId: 'msg-2' }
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
  const d1 = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '1' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await new Promise(resolve => setImmediate(resolve))
  const d2 = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '2' }] }],
    turn: 2,
    step: 1,
    signal: new AbortController().signal,
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(driver.isDriving(collector.sessionId), true)
  releaseFirstSend()
  await assert.rejects(() => d1)
  assert.equal(driver.isDriving(collector.sessionId), true, 'old drive finally must preserve new drive ownership')
  engine.emit({ type: 'turn_completed', turnId: 't2' })
  await d2
  assert.equal(driver.isDriving(collector.sessionId), false)
})

test('R9: UNKNOWN_AGENT queries snapshot and preserves binding instead of silently recreating', async () => {
  const collector = createDshEventCollector({
    bindingOverrides: { paseoAgentId: 'lost-agent', agentKind: 'codex' },
  })
  let created = 0
  const engine = createOrchestratableEngine({ collector })
  const { PaseoRpcError } = await import('../lib/host/paseo/client-adapter.js')
  engine.adapter.ensureHandle = async () => { throw new PaseoRpcError('unknown agent', 'UNKNOWN_AGENT', 'resolveHandle', 'lost-agent') }
  engine.adapter.agent = async () => undefined
  engine.adapter.createAgent = async () => { created += 1; return engine.handle }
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
  await assert.rejects(
    () => driver.drive({
      agent: collector.agent,
      session: collector.session,
      messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    }),
    (error) => error.code === 'AAID_AGENT_MISSING',
  )
  assert.equal(created, 0, 'must never silently create a second empty agent')
  assert.equal(collector.binding.paseoAgentId, 'lost-agent', 'original agent id must be preserved')
  assert.equal(collector.binding.recoveryStatus, 'missing')
})

test('R9: binding write failure after createAgent keeps recoverable id and blocks duplicate create', async () => {
  const collector = createDshEventCollector({
    bindingOverrides: { paseoAgentId: null, agentKind: 'codex' },
  })
  let created = 0
  let failWrite = true
  const origPatch = collector.bindings.patch
  collector.bindings.patch = async (id, patch) => {
    if (failWrite && patch.paseoAgentId) throw new Error('disk full')
    return origPatch(id, patch)
  }
  const engine = createOrchestratableEngine({ collector })
  engine.adapter.createAgent = async () => { created += 1; return engine.handle }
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
  await assert.rejects(
    () => driver.drive({
      agent: collector.agent,
      session: collector.session,
      messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    }),
    (error) => error.code === 'AAID_BINDING_PERSIST_FAILED',
  )
  assert.equal(created, 1)
  assert.equal(engine.sends.length, 0, 'must not send when binding write failed')
  // Once disk recovers, retry reattaches the saved agent instead of creating a second one.
  failWrite = false
  const retry = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'retry' }] }],
    turn: 2,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')
  engine.emit({ type: 'turn_completed', turnId: 't2' })
  await retry
  assert.equal(created, 1, 'retry must reuse recoverable agent instead of creating a duplicate')
  assert.equal(collector.binding.paseoAgentId, 'agent-1')
})

test('PR 12: repeated text preserved, parallel X/Y fail/complete order, late running ignored, todo dedupe/clear, and tool-only usage kept', async () => {
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    collector,
    sendReceipt: () => ({ deliveryStatus: 'turn_started', messageId: 'm1' }),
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
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'run' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })
  await engine.gates.waitFor('received')

  engine.emit({ type: 'timeline', item: { type: 'reasoning', text: 'thinking' } })
  // Legitimate repeated assistant text must never be deduplicated by equality.
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'ha', messageId: 'm1' } })
  engine.emit({ type: 'timeline', item: { type: 'assistant_message', text: 'ha', messageId: 'm2' } })
  // Todo write -> identical duplicate (deduped) -> explicit empty replace (clears).
  engine.emit({ type: 'timeline', item: { type: 'todo', items: [{ text: 'Step A', status: 'in_progress' }] } })
  engine.emit({ type: 'timeline', item: { type: 'todo', items: [{ text: 'Step A', status: 'in_progress' }] } })
  engine.emit({ type: 'timeline', item: { type: 'todo', items: [] } })
  // Parallel tools X and Y; Y finishes first, X fails, then late running updates arrive.
  engine.emit({ type: 'timeline', item: { type: 'tool_call', callId: 'X', name: 'shell', status: 'running', detail: { type: 'shell', command: 'fail' } } })
  engine.emit({ type: 'timeline', item: { type: 'tool_call', callId: 'Y', name: 'shell', status: 'running', detail: { type: 'shell', command: 'ok' } } })
  engine.emit({ type: 'timeline', item: { type: 'tool_call', callId: 'Y', name: 'shell', status: 'completed', detail: { type: 'shell', command: 'ok', output: 'done', exitCode: 0 } } })
  engine.emit({ type: 'timeline', item: { type: 'tool_call', callId: 'X', name: 'shell', status: 'failed', detail: { type: 'shell', command: 'fail', output: 'err', exitCode: 1 } } })
  engine.emit({ type: 'timeline', item: { type: 'tool_call', callId: 'X', name: 'shell', status: 'running', detail: { type: 'shell', command: 'fail' } } })
  engine.emit({ type: 'timeline', item: { type: 'tool_call', callId: 'Y', name: 'shell', status: 'running', detail: { type: 'shell', command: 'ok' } } })
  // Tool-only final step carries explicit zero usage values.
  engine.emit({ type: 'turn_completed', turnId: 't12', usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 } })
  await drivePromise

  assertV4SessionLog(collector.session.events)
  const texts = collector.session.events
    .filter((e) => e.type === 'assistant/message')
    .flatMap((e) => e.data.message.content.filter((b) => b.type === 'text').map((b) => b.text))
  assert.deepEqual(texts, ['haha'], 'legitimate repeated text must survive')
  assert.equal(collector.session.events.filter((e) => e.type === 'tool/result').length, 2, 'late running frames must not reopen settled calls')
  const todoEvents = collector.session.events.filter((e) => e.type === 'todo/write')
  assert.equal(todoEvents.length, 2, 'duplicate todo replay must be skipped while explicit clear writes')
  assert.deepEqual(todoEvents[1].data.todos, [])
  assert.equal(collector.usages.at(-1)?.usage?.inputTokens, 0)
  assert.equal(collector.usages.at(-1)?.usage?.outputTokens, 0)
})

test('PR 15: legacy seedPrompt is quarantined, confirmed fork context sends once, and switchProvider never double-stacks', async () => {
  // 1. Legacy plaintext seedPrompt must NOT be auto-sent.
  const c1 = createDshEventCollector({
    bindingOverrides: { seedPrompt: 'LEGACY_SECRET_HISTORY' },
  })
  const e1 = createOrchestratableEngine({
    collector: c1,
    sendReceipt: () => ({ deliveryStatus: 'turn_started', messageId: 'm1' }),
  })
  const d1 = new TurnDriver({
    ctx: c1.ctx, adapter: e1.adapter, bindings: c1.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: c1.logger, config: {}, ...c1.driverCallbacks,
  })
  c1.session.append('turn/start', { turn: 1 })
  const p1 = d1.drive({
    agent: c1.agent, session: c1.session,
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'NEW_USER_C' }] }],
    turn: 1, step: 1, signal: new AbortController().signal,
  })
  await e1.gates.waitFor('received')
  e1.emit({ type: 'turn_completed', turnId: 't1' })
  await p1
  assert.equal(e1.sends[0].text, 'NEW_USER_C')
  assert.ok(c1.logs.some((l) => /quarantined legacy seedPrompt/.test(l.message)))

  // 2. Confirmed pendingForkContext resolves from source boundary once, then clears.
  const c2 = createDshEventCollector({
    bindingOverrides: {
      pendingForkContext: {
        sourceSessionId: 'parent-1', sourceAgentId: 'agent-parent', sourceTurn: 2,
        sourceBoundarySeq: 20, sourceMessageId: 'msg-2', itemCount: 2, confirmed: true, createdAt: 1,
      },
    },
  })
  const e2 = createOrchestratableEngine({
    collector: c2,
    sendReceipt: () => ({ deliveryStatus: 'turn_started', messageId: 'm2' }),
  })
  let forkBuilds = 0
  e2.adapter.buildForkContext = async () => { forkBuilds += 1; return { text: 'CONTEXT_A_B', itemCount: 2 } }
  const d2 = new TurnDriver({
    ctx: c2.ctx, adapter: e2.adapter, bindings: c2.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: c2.logger, config: {}, ...c2.driverCallbacks,
  })
  c2.session.append('turn/start', { turn: 1 })
  const p2 = d2.drive({
    agent: c2.agent, session: c2.session,
    messages: [{ id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'ASK_D' }] }],
    turn: 1, step: 1, signal: new AbortController().signal,
  })
  await e2.gates.waitFor('received')
  e2.emit({ type: 'turn_completed', turnId: 't2' })
  await p2
  assert.equal(forkBuilds, 1)
  assert.equal(e2.sends[0].text, 'CONTEXT_A_B\n\nASK_D')
  assert.equal(c2.binding.pendingForkContext, null)

  // 3. switchProvider never double-stacks seedPrompt/fork context and reconciles core identity on start failure.
  const c3 = createDshEventCollector({
    bindingOverrides: {
      agentKind: 'codex',
      bindingGeneration: 1,
      seedPrompt: 'MUST_NOT_STACK',
      pendingSwitch: { providerId: 'claude', modelId: 'sonnet', modeId: 'plan', thinkingOptionId: 'high' },
    },
  })
  const e3 = createOrchestratableEngine({ collector: c3 })
  let switchText = ''
  const { PaseoRpcError } = await import('../lib/host/paseo/client-adapter.js')
  e3.adapter.switchProvider = async (_id, input) => {
    switchText = input.text
    throw new PaseoRpcError('first turn failed', 'PROVIDER_SWITCH_START_FAILED', 'switchProvider', 'agent-1')
  }
  e3.adapter.agentControl = async () => ({ provider: 'claude', model: 'sonnet-actual', currentModeId: 'default', thinkingOptionId: 'low', options: {} })
  const d3 = new TurnDriver({
    ctx: c3.ctx, adapter: e3.adapter, bindings: c3.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: c3.logger, config: {}, ...c3.driverCallbacks,
  })
  c3.session.append('turn/start', { turn: 1 })
  await assert.rejects(() => d3.drive({
    agent: c3.agent, session: c3.session,
    messages: [{ id: 'u3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'SWITCH_MSG' }] }],
    turn: 1, step: 1, signal: new AbortController().signal,
  }), (error) => error.code === 'PROVIDER_SWITCH_START_FAILED')
  assert.equal(switchText, 'SWITCH_MSG', 'switchProvider must not prepend seedPrompt on top of Paseo handoff')
  assert.equal(c3.binding.agentKind, 'claude')
  assert.equal(c3.binding.modelId, 'sonnet-actual')
  assert.equal(c3.binding.bindingGeneration, 2)
  assert.equal(c3.binding.pendingSwitch, null)
})

test('PR 16: SubagentMirror isolates cross-parent same-id children, guards duplicates/cycles, resets on bindingGeneration bump, and background dedupes without stopToken', async () => {
  const { backgroundListViewOf } = await import('../lib/host/rpc-reads.js')
  const created = []
  const agentsMap = new Map()
  const parentA = { id: 'parent-A', session: makeSession('parent-A'), status: 'idle' }
  const parentB = { id: 'parent-B', session: makeSession('parent-B'), status: 'idle' }
  agentsMap.set('parent-A', parentA)
  agentsMap.set('parent-B', parentB)
  const bindingMap = {
    'parent-A': { paseoAgentId: 'p-A', bindingGeneration: 0, agentKind: 'claude', subagents: {}, updatedAt: 1 },
    'parent-B': { paseoAgentId: 'p-B', bindingGeneration: 0, agentKind: 'claude', subagents: {}, updatedAt: 1 },
  }
  const bindings = {
    get: (id) => bindingMap[id],
    setSubagent: async (parentId, subId, childId) => { bindingMap[parentId].subagents[subId] = childId },
    removeSubagent: async (parentId, subId) => { delete bindingMap[parentId].subagents[subId] },
  }
  let childSeq = 0
  let disposed = 0
  const ctx = {
    get(name) {
      if (name === 'agents') {
        return {
          create: async (opts) => {
            childSeq += 1
            const id = `child-${childSeq}`
            const session = makeSession(id)
            const agent = { id, session, status: 'idle' }
            agentsMap.set(id, agent)
            created.push({ id, parent: opts.meta.parentSession })
            return { agent, dispose: async () => { disposed += 1 } }
          },
          get: (id) => agentsMap.get(id),
        }
      }
      if (name === 'sessionPersistence') return {}
      return undefined
    },
  }
  const order = []
  const adapter = {
    onProviderSubagentUpdate: () => { order.push('subscribe'); return () => {} },
    subagents: async (parentAgentId) => {
      order.push(`list:${parentAgentId}`)
      if (parentAgentId === 'p-A') {
        return [
          { id: '   ', title: 'blank', status: 'running', createdAt: 1, updatedAt: 1 },
          { id: 'shared-sub', title: '', status: 'running', createdAt: 1, updatedAt: 1 },
          { id: 'shared-sub', title: 'Latest A', status: 'completed', createdAt: 1, updatedAt: 2 },
          { id: 'cyc-self', parentId: 'cyc-self', title: 'Self', status: 'running', createdAt: 1, updatedAt: 1 },
          { id: 'cyc-1', parentId: 'cyc-2', title: 'C1', status: 'running', createdAt: 1, updatedAt: 1 },
          { id: 'cyc-2', parentId: 'cyc-1', title: 'C2', status: 'running', createdAt: 1, updatedAt: 1 },
        ]
      }
      return [{ id: 'shared-sub', title: 'Parent B Sub', status: 'completed', createdAt: 1, updatedAt: 1 }]
    },
    fetchProviderSubagentTimeline: async () => [],
  }
  const mirror = new SubagentMirror({ ctx, adapter, bindings, logger: { add() {} }, pollIntervalMs: 60_000 })
  await mirror.sync(parentA, bindingMap['parent-A'])
  await mirror.sync(parentB, bindingMap['parent-B'])
  assert.equal(order[0], 'subscribe', 'push subscription must register before initial list fetch')
  assert.equal(created.length, 2, 'duplicates, blank id, self-cycle, and mutual cycle must create no extra children')
  assert.notEqual(bindingMap['parent-A'].subagents['shared-sub'], bindingMap['parent-B'].subagents['shared-sub'])

  // Provider switch bumping bindingGeneration resets mirror state cleanly even with same paseoAgentId.
  bindingMap['parent-A'] = { ...bindingMap['parent-A'], bindingGeneration: 1 }
  await mirror.sync(parentA, bindingMap['parent-A'])
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(disposed >= 1, 'old generation mirror handle must be disposed when bindingGeneration bumps')
  await mirror.dispose()

  // Background dedupe by (id, version) strips wire/stopToken.
  const dedupedBg = backgroundListViewOf([
    { id: 'bg-1', title: 'old', status: 'running', wire: { id: 'bg-1', version: 1, stopToken: 'tok-1' } },
    { id: 'bg-1', title: 'new', status: 'completed', wire: { id: 'bg-1', version: 2, stopToken: 'tok-2' } },
    { id: 'bg-2', title: 'other', status: 'running', wire: { id: 'bg-2', stopToken: 'tok-3' } },
  ])
  assert.equal(dedupedBg.length, 2)
  assert.equal(dedupedBg[0].title, 'new')
  assert.equal(dedupedBg[0].status, 'completed')
  assert.equal('wire' in dedupedBg[0], false)
  assert.equal('stopToken' in dedupedBg[0], false)
})

test('partial terminal token accounting preserves the context window and zero counts', async () => {
  const { usages, thrown } = await runScriptedTurn([
    { type: 'usage_updated', usage: { size: 4096, used: 145 } },
    { type: 'timeline', item: { type: 'assistant_message', text: 'ok', messageId: 'm1' } },
    { type: 'turn_completed', turnId: 't1', usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 25 } },
  ])
  assert.equal(thrown, null)
  assert.deepEqual(usages.at(-1), {
    contextWindowMaxTokens: 4096, contextWindowUsedTokens: 145, inputTokens: 120, cachedInputTokens: 0, outputTokens: 25,
  })
})
