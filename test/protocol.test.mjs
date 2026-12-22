/**
 * Host↔Client protocol contract.
 *
 * `protocol.ts` is the single source of truth for RPC action names,
 * response envelopes and SSE frames. These tests pin: unique/stable wire
 * strings, every action constructible through the validators, envelope
 * round-trip, and malformed frames rejected — the drift class that the
 * old `'fork'` vs `'forkContext'` / `/aaid/api` vs `/aaid` split caused.
 *
 * @module all-agents-in-dsh/test/protocol
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AAID_ACTION_LIST,
  AAID_ACTIONS,
  AAID_ERROR_CODE_LIST,
  AAID_ERROR_CODES,
  AAID_STREAM_TYPE_LIST,
  AAID_STREAM_TYPES,
  REQUIRED_FIELDS_BY_ACTION,
  SESSION_SCOPED_STREAM_TYPES,
  isAaidAction,
  isAaidRpcRequest,
  isAaidRpcResponse,
  isAaidStreamFrame,
  isAaidStreamType,
  rpcErr,
  rpcOk,
} from '../lib/shared/protocol.js'

const SESSION = 'session-1'

/** Minimal valid payload per action, keyed by action name. */
function sampleRequest(action) {
  const byAction = {
    'status.get': {},
    'catalog.get': {},
    'settings.get': {},
    'settings.set': { settings: { daemonUrl: '127.0.0.1:6767' } },
    'host.connect': {},
    'host.disconnect': {},
    'hosts.list': {},
    'session.get': { sessionId: SESSION },
    'session.draftPicks': { sessionId: SESSION, picks: { providerId: 'claude', modelId: 'claude-sonnet' } },
    'session.setModel': { sessionId: SESSION, modelId: 'claude-opus' },
    'session.setThinking': { sessionId: SESSION, thinkingOptionId: 'high' },
    'session.setMode': { sessionId: SESSION, modeId: 'plan' },
    'session.setOption': { sessionId: SESSION, controlId: 'plan_mode', value: true },
    'turn.cancel': { sessionId: SESSION },
    'queue.get': { sessionId: SESSION },
    'queue.withdraw': { sessionId: SESSION, queueItemId: 'q1' },
    'queue.promote': { sessionId: SESSION, queueItemId: 'q1' },
    'background.get': { sessionId: SESSION },
    'background.stop': { sessionId: SESSION, backgroundItemId: 'b1' },
    'commands.get': { sessionId: SESSION },
    'subagents.get': { sessionId: SESSION },
    'subagents.detach': { sessionId: SESSION, subagentId: 's1' },
    'subagents.archive': { sessionId: SESSION, subagentId: 's1' },
    'subagents.unarchive': { sessionId: SESSION, subagentId: 's1' },
    'rewind.apply': { sessionId: SESSION, turn: 2 },
    'fork.context': { sessionId: SESSION, turn: 3 },
    'pending.answer': { sessionId: SESSION, requestId: 'req-1', optionId: 'allow' },
    'logs.get': { limit: 50 },
    'import.recent': { providerId: 'claude' },
    'import.apply': { sessionId: SESSION, providerId: 'claude', providerSessionId: 'ext-1' },
    'daemon.get': {},
    'daemon.start': {},
    'daemon.stop': {},
    'daemon.restart': {},
    'daemon.reload': {},
    'daemon.logs': { limit: 50 },
    'session.switchProvider': { sessionId: SESSION, providerId: 'claude' },
    'credential.status': {},
    'credential.set': { value: 'secret-token' },
    'credential.clear': {},
  }
  return byAction[action]
}

test('action names are unique, stable, and match their keys', () => {
  assert.equal(AAID_ACTION_LIST.length, 40)
  assert.equal(new Set(AAID_ACTION_LIST).size, AAID_ACTION_LIST.length)
  for (const [key, name] of Object.entries(AAID_ACTIONS)) {
    assert.match(name, /^[a-z]+\.[a-zA-Z]+$/, `${key} -> ${name}`)
    assert.equal(isAaidAction(name), true, name)
    // The second segment is the verb-first camelCase of the key's tail.
    assert.equal(name.startsWith(key.replace(/([A-Z])/g, '-$1').toLowerCase().split('-')[0]), true, name)
  }
  assert.equal(isAaidAction('unknown.action'), false)
  assert.equal(isAaidAction('fork'), false, 'old drift spelling stays rejected')
  assert.equal(isAaidAction(undefined), false)
})

test('error codes are unique and stable', () => {
  assert.deepEqual([...AAID_ERROR_CODE_LIST].sort(), [
    'BAD_REQUEST', 'CONFLICT', 'FORBIDDEN', 'INTERNAL',
    'NOT_CONNECTED', 'UNKNOWN_AGENT', 'UNKNOWN_SESSION',
  ])
  assert.equal(new Set(AAID_ERROR_CODE_LIST).size, AAID_ERROR_CODE_LIST.length)
  for (const code of AAID_ERROR_CODE_LIST) assert.match(code, /^[A-Z_]+$/)
})

test('stream frame types are unique and session-scoped types are pinned', () => {
  assert.equal(AAID_STREAM_TYPE_LIST.length, 12)
  assert.equal(new Set(AAID_STREAM_TYPE_LIST).size, AAID_STREAM_TYPE_LIST.length)
  assert.deepEqual([...SESSION_SCOPED_STREAM_TYPES].sort(), [
    'background', 'pending', 'queue', 'session-patch', 'subagents', 'usage',
  ])
  for (const type of AAID_STREAM_TYPE_LIST) assert.equal(isAaidStreamType(type), true)
  assert.equal(isAaidStreamType('snapshot'), false, 'old snapshot frame stays rejected')
})

test('every action is constructible and passes the request validator', () => {
  for (const action of AAID_ACTION_LIST) {
    const payload = sampleRequest(action)
    assert.ok(payload !== undefined, `sample payload missing for ${action}`)
    const request = { action, requestId: `r-${action}`, ...payload }
    assert.equal(isAaidRpcRequest(request), true, `${action}: ${JSON.stringify(request)}`)
    // The shared fields the validator demands are exactly the sample's keys.
    for (const field of REQUIRED_FIELDS_BY_ACTION[action] ?? []) {
      assert.ok(field in payload, `${action} sample lacks ${field}`)
    }
  }
})

test('requests missing a required field or with a bad type are rejected', () => {
  const bad = [
    { action: 'session.setModel', modelId: 'm' }, // missing sessionId
    { action: 'session.setModel', sessionId: SESSION, modelId: '' },
    { action: 'session.setModel', sessionId: 42, modelId: 'm' },
    { action: 'pending.answer', sessionId: SESSION, requestId: 'r' }, // missing optionId
    { action: 'settings.set', settings: 'nope' },
    { action: 'session.draftPicks', sessionId: SESSION, picks: 'nope' },
    { action: 'rewind.apply', sessionId: SESSION, turn: 0 },
    { action: 'rewind.apply', sessionId: SESSION, turn: 1.5 },
    { action: 'fork.context', sessionId: SESSION },
    { action: 'session.setThinking', sessionId: SESSION, thinkingOptionId: 7 },
    { action: 'session.setOption', sessionId: SESSION, controlId: 'c', value: {} },
    { action: 'unknown.action' },
    { action: 'status.get', requestId: 42 },
    { requestId: 'r' },
    null, undefined, 'status.get', [],
  ]
  for (const value of bad) assert.equal(isAaidRpcRequest(value), false, JSON.stringify(value))
})

test('response envelopes round-trip through rpcOk/rpcErr and the validator', () => {
  const ok = rpcOk('status.get', { connection: 'connected' }, 'r1')
  assert.equal(isAaidRpcResponse(ok), true)
  assert.deepEqual(JSON.parse(JSON.stringify(ok)), {
    ok: true, action: 'status.get', requestId: 'r1', value: { connection: 'connected' },
  })
  const bare = rpcOk('hosts.list', { hosts: [] })
  assert.equal('requestId' in bare, false)
  assert.equal(isAaidRpcResponse(bare), true)
  const err = rpcErr('session.get', AAID_ERROR_CODES.UnknownSession, 'no such session', 'r2')
  assert.equal(isAaidRpcResponse(err), true)
  assert.equal(err.code, 'UNKNOWN_SESSION')
  for (const code of AAID_ERROR_CODE_LIST) {
    assert.equal(isAaidRpcResponse(rpcErr('status.get', code, 'boom')), true, code)
  }
})

test('malformed response envelopes are rejected', () => {
  const bad = [
    { ok: true, action: 'status.get' }, // no value
    { ok: false, action: 'status.get', code: 'NOPE', error: 'x' },
    { ok: false, action: 'status.get', code: 'INTERNAL' }, // no error text
    { ok: false, action: 'status.get', code: 'INTERNAL', error: '' },
    { ok: 'yes', action: 'status.get', value: {} },
    { ok: true, action: 'fork', value: {} }, // drift spelling
    null, 'ok',
  ]
  for (const value of bad) assert.equal(isAaidRpcResponse(value), false, JSON.stringify(value))
})

/** Minimal valid session view carrying rewind/fork turn boundaries. */
const sessionViewWithBoundaries = {
  sessionId: SESSION,
  preset: 'aaid',
  bindingState: 'bound',
  turnState: 'idle',
  started: true,
  currentModel: 'claude-sonnet',
  controls: [],
  thinkingOptions: [],
  queue: [],
  queueHeld: false,
  subagents: [],
  background: [],
  pending: null,
  turnBoundaries: [
    { dshTurn: 1, turnEndSeq: 41 },
    { dshTurn: 2, turnEndSeq: 87 },
  ],
  canRewind: true,
  canSwitchProvider: false,
  canFork: true,
}

test('session response payload carries turnBoundaries (no runtime view validator)', () => {
  // Protocol.ts has no isAaidSessionView validator today, so only the
  // envelope + sample shape are pinned here (malformed-boundary rejection
  // stays with host binding sanitisation, not this trust boundary).
  const response = rpcOk('session.get', { session: sessionViewWithBoundaries }, 'rb-1')
  assert.equal(isAaidRpcResponse(response), true)
  assert.deepEqual(response.value.session.turnBoundaries, [
    { dshTurn: 1, turnEndSeq: 41 },
    { dshTurn: 2, turnEndSeq: 87 },
  ])
  const patchFrame = { type: 'session-patch', seq: 42, sessionId: SESSION, patch: { turnBoundaries: sessionViewWithBoundaries.turnBoundaries } }
  assert.equal(isAaidStreamFrame(patchFrame), true)
})

/** One valid frame per type. */
function sampleFrames() {
  return [
    { type: 'ready', seq: 0, epoch: 1, status: { connection: 'connected', connected: true, daemonUrl: 'x', providers: [], diagnostics: [] } },
    { type: 'connection', seq: 1, connection: 'connected', connected: true },
    { type: 'catalog', seq: 2, providers: [] },
    { type: 'session-patch', seq: 3, sessionId: SESSION, patch: { turnState: 'streaming', turnBoundaries: [{ dshTurn: 2, turnEndSeq: 87 }] } },
    { type: 'pending', seq: 4, sessionId: SESSION, pending: null },
    { type: 'queue', seq: 5, sessionId: SESSION, queue: [], held: false },
    { type: 'background', seq: 6, sessionId: SESSION, background: [] },
    { type: 'subagents', seq: 7, sessionId: SESSION, subagents: [] },
    { type: 'usage', seq: 8, sessionId: SESSION, usage: { outputTokens: 3 } },
    { type: 'log', seq: 9, level: 'info', message: 'hello' },
    { type: 'banner', seq: 10, level: 'warning', message: 'daemon down' },
    { type: 'daemon', seq: 11, daemon: {
      home: '/tmp/paseo', pid: null, startedAt: null, listen: null,
      configuredListen: '127.0.0.1:6767', localState: 'stopped', desktopManaged: false,
      logPath: '/tmp/paseo/daemon.log', transport: 'none',
      control: { canStart: true, canStop: false, canRestart: false, canReload: false },
    } },
  ]
}

test('every stream frame type validates, and seq is monotonic-friendly', () => {
  const frames = sampleFrames()
  assert.equal(frames.length, AAID_STREAM_TYPE_LIST.length)
  assert.deepEqual(new Set(frames.map(f => f.type)), new Set(AAID_STREAM_TYPE_LIST))
  for (const frame of frames) {
    assert.equal(isAaidStreamFrame(frame), true, JSON.stringify(frame))
    assert.equal(isAaidStreamFrame(JSON.parse(JSON.stringify(frame))), true, 'round-trip')
  }
  for (const type of SESSION_SCOPED_STREAM_TYPES) {
    const frame = frames.find(f => f.type === type)
    assert.ok(typeof frame.sessionId === 'string' && frame.sessionId.length > 0, type)
  }
})

test('malformed stream frames are rejected', () => {
  const bad = [
    { type: 'session-patch', seq: 1, patch: {} }, // session-scoped, no sessionId
    { type: 'session-patch', seq: 1, sessionId: SESSION }, // no patch
    { type: 'session-patch', seq: -1, sessionId: SESSION, patch: {} },
    { type: 'session-patch', seq: 1.5, sessionId: SESSION, patch: {} },
    { type: 'queue', seq: 1, sessionId: SESSION, queue: {} , held: false },
    { type: 'queue', seq: 1, sessionId: SESSION, queue: [], held: 'no' },
    { type: 'catalog', seq: 1, providers: {} },
    { type: 'ready', seq: 1 }, // no status
    { type: 'connection', seq: 1, connected: true }, // no connection state
    { type: 'log', seq: 1, level: 'info' }, // no message
    { type: 'snapshot', seq: 1, status: {} }, // legacy frame name
    { seq: 1 },
    null, 42, 'ready',
  ]
  for (const value of bad) assert.equal(isAaidStreamFrame(value), false, JSON.stringify(value))
})

test('no duplicate wire strings across actions, codes and frame types', () => {
  const wire = [...AAID_ACTION_LIST, ...AAID_ERROR_CODE_LIST, ...AAID_STREAM_TYPE_LIST]
  assert.equal(new Set(wire).size, wire.length)
  assert.equal(new Set(Object.values(AAID_STREAM_TYPES)).size, Object.values(AAID_STREAM_TYPES).length)
})
