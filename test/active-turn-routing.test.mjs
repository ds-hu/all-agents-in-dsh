/**
 * Focused tests for the live inbox → Paseo steer/queue route.
 *
 * Fake service and inbox only (no DSH runtime): the preset listener must
 * detect an active driver, remove the inserted message before the RPC, append
 * its visible `user/message` row only after success, and leave both idle and
 * duplicate insertions on the native path.
 *
 * @module all-agents-in-dsh/test/active-turn-routing
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { installAaidPreset } from '../lib/preset/aaid-listeners.js'

/** One plain human message. */
function userMessage(id = 'message-1', text = 'hello') {
  return { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

/** Fake Agent with the public inbox/session shape the listener touches. */
function fakeAgent(message) {
  let nextTurn = [message]
  let nextStep = []
  const removals = []
  const appends = []
  const agent = {
    ctx: {},
    model: { current: () => undefined, select() {} },
    session: {
      id: 'session-1',
      header: { agentPreset: 'aaid' },
      append(type, data, options) { appends.push({ type, data, options }); return { seq: appends.length } },
    },
    inbox: {
      get nextTurn() { return nextTurn },
      get nextStep() { return nextStep },
      remove(id) {
        const turn = nextTurn.findIndex(entry => entry.id === id)
        if (turn >= 0) { nextTurn.splice(turn, 1); removals.push(id); return true }
        const step = nextStep.findIndex(entry => entry.id === id)
        if (step >= 0) { nextStep.splice(step, 1); removals.push(id); return true }
        return false
      },
      append(target, entry) {
        if (target === 'next-turn') nextTurn.push(entry)
        else nextStep.push(entry)
      },
      clear() { nextTurn = []; nextStep = [] },
      prepend(target, entry) { this.append(target, entry) },
      replace() { return false },
      splice() { return [] },
    },
    removals,
    appends,
  }
  return agent
}

/** Fake Cordis context with the preset registry, service and listener table. */
function fakeContext(service) {
  const handlers = new Map()
  const ctx = {
    handlers,
    get(name) {
      if (name === 'aaid') return service
      if (name === 'agentPresets') return { composedPreset: () => 'aaid', presetForSession: () => 'aaid' }
      return undefined
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => true
    },
    effect(body) {
      const cleanup = body()
      return cleanup
    },
    logger() { return { warn() {} } },
  }
  return ctx
}

/** Fake Host service port; `forward` controls the RPC outcome. */
function fakeService({ behavior = 'steer', driving = true, fail = false } = {}) {
  const forwarded = []
  const service = {
    behavior,
    driving,
    forwarded,
    drivePreStep: async () => 'driven',
    interrupt: async () => {},
    isDriving: () => service.driving,
    activeTurnBehavior: () => service.behavior,
    forwardActive: async (sessionId, message, activeTurnBehavior) => {
      forwarded.push({ sessionId, message, behavior: activeTurnBehavior })
      if (fail) throw new Error('daemon unavailable')
      return true
    },
  }
  return service
}

/** Let the fire-and-forget listener settle. */
const settle = () => new Promise(resolve => setImmediate(resolve))

test('active steer forwards once, removes once and mirrors the user row once', async () => {
  const message = userMessage()
  const agent = fakeAgent(message)
  const service = fakeService({ behavior: 'steer' })
  const ctx = fakeContext(service)
  installAaidPreset(ctx)
  const inserted = ctx.handlers.get('agent/inbox/inserted')
  inserted({ agent, message })
  await settle()
  assert.equal(service.forwarded.length, 1)
  assert.equal(service.forwarded[0].behavior, 'steer')
  assert.equal(service.forwarded[0].message, message)
  assert.deepEqual(agent.removals, ['message-1'])
  assert.equal(agent.inbox.nextTurn.length, 0)
  assert.equal(agent.appends.length, 1)
  assert.equal(agent.appends[0].type, 'user/message')
  assert.equal(agent.appends[0].data, message)
  assert.deepEqual(agent.appends[0].options, { surfaceOp: 'append' })
})

test('active queue forwards with queue and does not duplicate on a second insert', async () => {
  const message = userMessage()
  const agent = fakeAgent(message)
  const service = fakeService({ behavior: 'queue' })
  const ctx = fakeContext(service)
  installAaidPreset(ctx)
  const inserted = ctx.handlers.get('agent/inbox/inserted')
  inserted({ agent, message })
  await settle()
  assert.equal(service.forwarded.length, 1)
  assert.equal(service.forwarded[0].behavior, 'queue')
  // The message is gone from the inbox, so a duplicate event cannot remove or
  // forward it a second time.
  inserted({ agent, message })
  await settle()
  assert.equal(service.forwarded.length, 1)
  assert.deepEqual(agent.removals, ['message-1'])
  assert.equal(agent.appends.length, 1)
})

test('idle session leaves the inbox untouched', async () => {
  const message = userMessage()
  const agent = fakeAgent(message)
  const service = fakeService({ driving: false })
  const ctx = fakeContext(service)
  installAaidPreset(ctx)
  ctx.handlers.get('agent/inbox/inserted')({ agent, message })
  await settle()
  assert.equal(service.forwarded.length, 0)
  assert.deepEqual(agent.removals, [])
  assert.equal(agent.inbox.nextTurn.length, 1)
  assert.equal(agent.appends.length, 0)
})

test('a failed forward restores the message and appends no row', async () => {
  const message = userMessage()
  const agent = fakeAgent(message)
  const service = fakeService({ behavior: 'steer', fail: true })
  const ctx = fakeContext(service)
  installAaidPreset(ctx)
  ctx.handlers.get('agent/inbox/inserted')({ agent, message })
  await settle()
  assert.equal(service.forwarded.length, 1)
  assert.deepEqual(agent.removals, ['message-1'])
  assert.equal(agent.inbox.nextTurn.length, 1)
  assert.equal(agent.inbox.nextTurn[0].id, 'message-1')
  assert.equal(agent.appends.length, 0)
})

test('attachments are forwarded to the running agent', async () => {
  const message = { ...userMessage(), content: [{ type: 'image', attachment: { attachmentId: 'image-1' } }] }
  const agent = fakeAgent(message)
  const service = fakeService()
  const ctx = fakeContext(service)
  installAaidPreset(ctx)
  ctx.handlers.get('agent/inbox/inserted')({ agent, message })
  await settle()
  assert.equal(service.forwarded.length, 1)
  assert.deepEqual(agent.removals, ['message-1'])
  assert.equal(agent.appends.length, 1)
})

test('agent/created does not bind the silent model and idle wake uses internal source', () => {
  const message = userMessage()
  const agent = fakeAgent(message)
  const sent = []
  agent.send = (msg, target, wake) => { sent.push({ msg, target, wake }) }
  const service = fakeService({ driving: false })
  const ctx = fakeContext(service)
  installAaidPreset(ctx)
  assert.equal(ctx.handlers.has('agent/created'), false, 'must not register agent/created')

  ctx.handlers.get('agent/status')({ agent, status: 'idle' })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].msg.source.kind, 'aaid-wake')
  assert.equal(sent[0].target, 'next-turn')
  assert.equal(sent[0].wake, true)

  // A wake-only inbox must never re-wake itself.
  agent.inbox.clear()
  agent.inbox.append('next-turn', sent[0].msg)
  ctx.handlers.get('agent/status')({ agent, status: 'idle' })
  assert.equal(sent.length, 1)
})

test('missing message source does not throw and is not forwarded', async () => {
  const message = { id: 'no-source-1', role: 'user', content: [{ type: 'text', text: 'mystery' }] }
  const agent = fakeAgent(message)
  const service = fakeService({ behavior: 'steer' })
  const ctx = fakeContext(service)
  installAaidPreset(ctx)
  ctx.handlers.get('agent/inbox/inserted')({ agent, message })
  await settle()
  assert.equal(service.forwarded.length, 0)
  assert.deepEqual(agent.removals, [])
  assert.equal(agent.appends.length, 0)
})

test('keepNative is scoped per session and trailing idle wake fires after debounce window', async () => {
  const msg1 = userMessage('shared-id', 'from session 1')
  const agent1 = fakeAgent(msg1)
  agent1.session.id = 'session-1'
  const msg2 = userMessage('shared-id', 'from session 2')
  const agent2 = fakeAgent(msg2)
  agent2.session.id = 'session-2'
  let failOnce = true
  const forwarded = []
  const service = {
    drivePreStep: async () => 'driven',
    interrupt: async () => {},
    isDriving: () => true,
    activeTurnBehavior: () => 'steer',
    forwardActive: async (sessionId, message) => {
      forwarded.push({ sessionId, id: message.id })
      if (failOnce) { failOnce = false; throw new Error('temporary failure') }
      return true
    },
  }
  const ctx = fakeContext(service)
  const dispose = installAaidPreset(ctx)
  ctx.handlers.get('agent/inbox/inserted')({ agent: agent1, message: msg1 })
  await settle()
  // Even though session-1 recorded `shared-id` in keepNative, session-2 must still route it.
  ctx.handlers.get('agent/inbox/inserted')({ agent: agent2, message: msg2 })
  await settle()
  assert.deepEqual(forwarded, [
    { sessionId: 'session-1', id: 'shared-id' },
    { sessionId: 'session-2', id: 'shared-id' },
  ])
  // Claiming/discarding clears session-1's keepNative entry; dispose cleans up timers.
  ctx.handlers.get('agent/inbox/discarded')({ agent: agent1, message: msg1 })

  // Trailing idle wake test: two rapid idle events within debounce must still wake the final message.
  const sent = []
  agent1.send = (msg) => { sent.push(msg) }
  ctx.handlers.get('agent/status')({ agent: agent1, status: 'idle' })
  assert.equal(sent.length, 1)
  ctx.handlers.get('agent/status')({ agent: agent1, status: 'idle' })
  assert.equal(sent.length, 1, 'second idle inside debounce schedules trailing wake instead of double-sending immediately')
  await new Promise((resolve) => setTimeout(resolve, 320))
  assert.equal(sent.length, 2, 'trailing wake must fire so the last pending message is never stranded')
  dispose()
})
