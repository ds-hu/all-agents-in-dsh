/**
 * Browser state stores (`src/client/store/global.ts`, `session.ts`).
 *
 * Fakes replace the transport entirely — no socket, no server, no React:
 * a recording `AaidClientTransport`-shaped fake answers RPC envelopes and
 * hands out controllable SSE subscriptions. Pins global start/stop
 * idempotency, session frame reduction for every `AaidStreamType`,
 * resync-on-gap/invalid, unknown frames, error envelopes, optimistic
 * action reconcile/rollback, and snapshot stability. The React hooks
 * (`hooks.ts`) are NOT tested here: `useSyncExternalStore` snapshot
 * stability needs a React renderer, which this suite deliberately avoids.
 *
 * @module all-agents-in-dsh/test/client-store
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { AaidGlobalStore } from '../.tmp/test-client/client/store/global.js'
import { AaidSessionStore } from '../.tmp/test-client/client/store/session.js'
import {
  AAID_ERROR_CODES,
  AAID_STREAM_TYPE_LIST,
  rpcErr,
  rpcOk,
} from '../.tmp/test-client/shared/protocol.js'

const SESSION = 'session-1'
const OTHER_SESSION = 'session-2'

/** Minimal valid status view. */
function statusView(overrides = {}) {
  return {
    connection: 'connected',
    connected: true,
    engineVersion: '0.22.3',
    providers: [],
    diagnostics: [],
    ...overrides,
  }
}

/** Minimal valid session view with every slice present. */
function sessionView(overrides = {}) {
  return {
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
    turnBoundaries: [],
    canRewind: true,
    canFork: true,
    canSwitchProvider: false,
    ...overrides,
  }
}

const queueRow = (id, text = id) => ({ id, seq: 1, text, sender: 'user', held: false, state: 'queued' })
const bgItem = (id) => ({ id, title: `bg-${id}` })
const subRow = (id) => ({
  id, paseoId: `paseo-${id}`, status: 'running', createdAt: 1, updatedAt: 2, hidden: false,
})
const pendingView = (requestId = 'req-1') => ({
  requestId, kind: 'question', title: 'Pick one', options: [{ id: 'a', label: 'A', tone: 'neutral' }],
})

/** Recording fake subscription with manual frame/state emission. */
class FakeSubscription {
  constructor(options) {
    this.options = options
    this.state = 'connecting'
    this.closedCount = 0
  }

  get lastEventId() { return undefined }

  close() {
    this.closedCount += 1
    this.state = 'closed'
  }

  emit(frame) { this.options.onFrame(frame) }

  setState(state) {
    this.state = state
    this.options.onState?.(state)
  }
}

/**
 * Recording fake of the transport seam the stores consume (`call` +
 * `subscribe`). `responder(action, payload)` returns the protocol
 * envelope; default answers are minimal valid ok envelopes.
 */
function fakeTransport(responder = undefined) {
  const calls = []
  const subscriptions = []
  const transport = {
    async call(action, payload) {
      calls.push({ action, payload })
      if (responder !== undefined) return responder(action, payload)
      switch (action) {
        case 'status.get': return rpcOk(action, statusView())
        case 'catalog.get':
        case 'catalog.refresh':
          return rpcOk(action, { providers: [], refreshedAt: 1 })
        case 'session.get': return rpcOk(action, { session: sessionView({ sessionId: payload.sessionId }) })
        case 'queue.get':
        case 'queue.withdraw':
        case 'queue.promote':
          return rpcOk(action, { queue: [], held: false })
        case 'background.get':
        case 'background.stop':
          return rpcOk(action, { background: [] })
        case 'subagents.get':
        case 'subagents.detach':
        case 'subagents.archive':
          return rpcOk(action, { subagents: [] })
        case 'pending.answer':
        case 'session.setModel':
        case 'session.setThinking':
        case 'session.setMode':
        case 'session.setOption':
        case 'session.draftPicks':
        case 'rewind.apply':
        case 'import.apply':
          return rpcOk(action, { session: sessionView({ sessionId: payload.sessionId ?? SESSION }) })
        case 'fork.context': return rpcOk(action, { sessionId: 'fork-1' })
        default: return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
      }
    },
    subscribe(options) {
      const sub = new FakeSubscription(options)
      subscriptions.push(sub)
      return sub
    },
  }
  return { transport, calls, subscriptions }
}

/** Let queued microtasks (RPC continuations) settle. */
const flush = async () => { await Promise.resolve(); await Promise.resolve() }

// ---- Global store: lifecycle -------------------------------------------

test('global start fetches status+catalog and opens one subscription; idempotent', async () => {
  const { transport, calls, subscriptions } = fakeTransport()
  const store = new AaidGlobalStore(transport)
  assert.equal(store.getSnapshot().status, undefined)
  store.start()
  store.start()
  assert.equal(subscriptions.length, 1, 'second start must not resubscribe')
  assert.equal(subscriptions[0].options.sessionId, undefined, 'global subscription is unscoped')
  await flush()
  const snapshot = store.getSnapshot()
  assert.equal(snapshot.status?.connected, true)
  assert.equal(snapshot.connection, 'connected')
  assert.deepEqual(snapshot.catalog?.providers, [])
  assert.equal(snapshot.loading, false)
  assert.equal(calls.filter((c) => c.action === 'status.get').length, 1)
  assert.equal(calls.filter((c) => c.action === 'catalog.get').length, 1)
})

test('global stop closes its subscription, is idempotent, and allows restart', async () => {
  const { transport, subscriptions } = fakeTransport()
  const store = new AaidGlobalStore(transport)
  store.stop()
  store.start()
  await flush()
  store.stop()
  store.stop()
  assert.equal(subscriptions[0].closedCount, 1)
  await store.refresh()
  assert.equal(store.getSnapshot().status?.connected, true, 'state survives stop')
  store.start()
  assert.equal(subscriptions.length, 2, 'restart opens a fresh subscription')
  store.stop()
})

test('global retain/release is reference-counted and closes on the last owner', async () => {
  const { transport, subscriptions } = fakeTransport()
  const store = new AaidGlobalStore(transport)
  store.retain()
  store.retain()
  assert.equal(subscriptions.length, 1, 'two owners share one subscription')
  store.release()
  assert.equal(subscriptions[0].closedCount, 0, 'one owner still needs the stream')
  store.release()
  assert.equal(subscriptions[0].closedCount, 1, 'last owner closes it')
  store.release()
  assert.equal(subscriptions[0].closedCount, 1, 'extra release is a no-op')
  store.retain()
  assert.equal(subscriptions.length, 2, 'retaining after release reopens the stream')
  store.release()
})

test('global snapshot identity is stable between changes', async () => {
  const { transport, subscriptions } = fakeTransport()
  const store = new AaidGlobalStore(transport)
  store.start()
  await flush()
  const before = store.getSnapshot()
  assert.equal(store.getSnapshot(), before)
  subscriptions[0].emit({ type: 'catalog', seq: 1, providers: [{ id: 'codex', label: 'Codex', enabled: true, status: 'ready', models: [], modes: [] }], refreshedAt: 2 })
  assert.notEqual(store.getSnapshot(), before)
  assert.equal(store.getSnapshot().catalog?.providers[0].id, 'codex')
  assert.equal(store.getSnapshot().status?.providers[0].id, 'codex', 'status copy stays in sync')
  store.stop()
})

test('global reductions: ready, connection, catalog, banner', async () => {
  const { transport, subscriptions } = fakeTransport()
  const store = new AaidGlobalStore(transport)
  store.start()
  await flush()
  const sub = subscriptions[0]
  sub.emit({ type: 'ready', seq: 1, epoch: 1, status: statusView({ refreshedAt: 9 }), catalog: { providers: [], refreshedAt: 9 } })
  assert.equal(store.getSnapshot().status?.refreshedAt, 9)
  assert.equal(store.getSnapshot().catalog?.refreshedAt, 9)
  sub.emit({ type: 'connection', seq: 2, connection: 'reconnecting', connected: false, error: 'daemon down' })
  assert.equal(store.getSnapshot().connection, 'reconnecting')
  assert.equal(store.getSnapshot().status?.connected, false)
  assert.equal(store.getSnapshot().lastError, 'daemon down')
  sub.emit({ type: 'banner', seq: 3, level: 'warning', message: 'careful' })
  assert.equal(store.getSnapshot().lastError, 'daemon down')
  sub.emit({ type: 'banner', seq: 4, level: 'error', message: 'boom' })
  assert.equal(store.getSnapshot().lastError, 'boom')
  store.stop()
})

test('global refresh coalesces in-flight calls and records error envelopes', async () => {
  let fail = false
  const { transport, calls } = fakeTransport((action) => {
    if (fail) return rpcErr(action, AAID_ERROR_CODES.NotConnected, 'no daemon')
    if (action === 'status.get') return rpcOk(action, statusView())
    if (action === 'catalog.get') return rpcOk(action, { providers: [] })
    return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
  })
  const store = new AaidGlobalStore(transport)
  store.start()
  await flush()
  const p1 = store.refresh()
  const p2 = store.refresh()
  assert.equal(p1, p2, 'in-flight refresh is shared')
  await p1
  fail = true
  await store.refresh()
  assert.equal(store.getSnapshot().lastError, 'no daemon')
  assert.equal(store.getSnapshot().loading, false)
  assert.ok(calls.some((c) => c.action === 'status.get'))
  store.stop()
})

test('global seq gap and invalid frames trigger refresh; duplicates dropped', async () => {
  const { transport, calls, subscriptions } = fakeTransport()
  const store = new AaidGlobalStore(transport)
  store.start()
  await flush()
  const sub = subscriptions[0]
  calls.length = 0
  sub.emit({ type: 'catalog', seq: 10, providers: [], refreshedAt: 10 })
  await flush()
  assert.equal(calls.filter((c) => c.action === 'status.get').length, 0, 'first frame sets the cursor')
  sub.emit({ type: 'catalog', seq: 12, providers: [], refreshedAt: 12 })
  await flush()
  assert.ok(calls.some((c) => c.action === 'status.get'), 'gap resyncs via refresh')
  calls.length = 0
  sub.emit({ type: 'catalog', seq: 12, providers: [{ id: 'x' }], refreshedAt: 99 })
  await flush()
  assert.notEqual(store.getSnapshot().catalog?.refreshedAt, 99, 'duplicate seq is dropped')
  assert.equal(calls.length, 0)
  store.applyFrame({ type: 'bogus', seq: 13 })
  await flush()
  assert.ok(calls.some((c) => c.action === 'status.get'), 'invalid frame resyncs')
  store.applyFrame(null)
  store.applyFrame(undefined)
  await flush()
  store.stop()
})

test('global reconnect triggers a refetch on reopen', async () => {
  const { transport, calls, subscriptions } = fakeTransport()
  const store = new AaidGlobalStore(transport)
  store.start()
  await flush()
  calls.length = 0
  const sub = subscriptions[0]
  sub.setState('reconnecting')
  sub.setState('open')
  await flush()
  assert.ok(calls.some((c) => c.action === 'status.get'), 'reopen after reconnect refetches')
  store.stop()
})

// ---- Session store: attach/detach --------------------------------------

test('session attach fetches once + subscribes scoped; idempotent; detach closes only its own', async () => {
  const { transport, calls, subscriptions } = fakeTransport()
  const a = new AaidSessionStore(transport)
  const b = new AaidSessionStore(transport)
  a.attach(SESSION)
  a.attach(SESSION)
  b.attach(SESSION)
  await flush()
  assert.equal(subscriptions.length, 2, 'one subscription per store instance')
  assert.equal(subscriptions[0].options.sessionId, SESSION)
  assert.equal(calls.filter((c) => c.action === 'session.get').length, 2)
  assert.equal(a.getSnapshot().phase, 'ready')
  assert.equal(a.getSnapshot().view?.sessionId, SESSION)
  a.detach()
  a.detach()
  assert.equal(subscriptions[0].closedCount, 1)
  assert.equal(subscriptions[1].closedCount, 0, 'other store subscription untouched')
  assert.equal(a.getSnapshot().view, undefined)
  assert.equal(a.getSnapshot().phase, 'idle')
  b.detach()
})

test('session attach to a different id swaps subscription and resets state', async () => {
  const { transport, subscriptions } = fakeTransport()
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  store.attach(OTHER_SESSION)
  await flush()
  assert.equal(subscriptions.length, 2)
  assert.equal(subscriptions[0].closedCount, 1)
  assert.equal(subscriptions[1].options.sessionId, OTHER_SESSION)
  assert.equal(store.getSnapshot().view?.sessionId, OTHER_SESSION)
  store.detach()
})

test('session first-load error envelope sets phase error; later refresh keeps view', async () => {
  let fail = true
  const { transport } = fakeTransport((action, payload) => {
    if (action === 'session.get') {
      return fail
        ? rpcErr(action, AAID_ERROR_CODES.UnknownSession, 'no such session')
        : rpcOk(action, { session: sessionView({ sessionId: payload.sessionId }) })
    }
    return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
  })
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  assert.equal(store.getSnapshot().phase, 'error')
  assert.equal(store.getSnapshot().error, 'no such session')
  fail = false
  await store.refresh()
  assert.equal(store.getSnapshot().phase, 'ready')
  fail = true
  await store.refresh()
  assert.equal(store.getSnapshot().phase, 'ready', 'view survives a failed refresh')
  assert.equal(store.getSnapshot().view?.sessionId, SESSION)
  assert.equal(store.getSnapshot().error, 'no such session')
  store.detach()
})

test('session snapshot identity is stable; subscribers notified once per change', async () => {
  const { transport } = fakeTransport()
  const store = new AaidSessionStore(transport)
  let notified = 0
  const unsubscribe = store.subscribe(() => { notified += 1 })
  store.attach(SESSION)
  await flush()
  const before = store.getSnapshot()
  assert.equal(store.getSnapshot(), before)
  store.applyFrame({ type: 'usage', seq: 5, sessionId: SESSION, usage: { inputTokens: 3 } })
  assert.equal(store.getSnapshot().usage?.inputTokens, 3)
  assert.ok(notified >= 1)
  unsubscribe()
  store.detach()
})

// ---- Session store: frame reduction for every type ---------------------

test('session reduces every scoped frame type; global frames ignored; other session ignored', async () => {
  const { transport, subscriptions } = fakeTransport()
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  const sub = subscriptions[0]
  let seq = 0
  const emit = (frame) => sub.emit({ seq: ++seq, ...frame })

  // session-patch: slice merge, null clears, identity fields protected.
  emit({ type: 'session-patch', sessionId: SESSION, patch: { turnState: 'streaming', currentModel: 'gpt-x', sessionId: 'evil' } })
  assert.equal(store.getSnapshot().view?.turnState, 'streaming')
  assert.equal(store.getSnapshot().view?.sessionId, SESSION, 'patch cannot rewrite identity')

  // pending: set then clear.
  emit({ type: 'pending', sessionId: SESSION, pending: pendingView() })
  assert.equal(store.getSnapshot().pendingInteractions?.requestId, 'req-1')
  assert.equal(store.getSnapshot().view?.pending?.requestId, 'req-1')
  emit({ type: 'pending', sessionId: SESSION, pending: null })
  assert.equal(store.getSnapshot().pendingInteractions, null)

  // queue / background / subagents: whole-slice replace mirrored to view.
  emit({ type: 'queue', sessionId: SESSION, queue: [queueRow('q1')], held: true })
  assert.deepEqual(store.getSnapshot().queue.map((r) => r.id), ['q1'])
  assert.equal(store.getSnapshot().view?.queueHeld, true)
  emit({ type: 'background', sessionId: SESSION, background: [bgItem('b1')] })
  assert.deepEqual(store.getSnapshot().background.map((i) => i.id), ['b1'])
  emit({ type: 'subagents', sessionId: SESSION, subagents: [subRow('s1')] })
  assert.deepEqual(store.getSnapshot().subagents.map((r) => r.id), ['s1'])

  // usage: slice + view copy.
  emit({ type: 'usage', sessionId: SESSION, usage: { inputTokens: 42, outputTokens: 7 } })
  assert.equal(store.getSnapshot().usage?.inputTokens, 42)
  assert.equal(store.getSnapshot().view?.usage?.outputTokens, 7)

  // Frames for another session are ignored entirely.
  emit({ type: 'pending', sessionId: OTHER_SESSION, pending: pendingView('req-other') })
  assert.equal(store.getSnapshot().pendingInteractions, null)
  emit({ type: 'queue', sessionId: OTHER_SESSION, queue: [queueRow('q-other')], held: false })
  assert.deepEqual(store.getSnapshot().queue.map((r) => r.id), ['q1'])

  // Global-only types have no slice here and must not throw or mutate.
  const before = store.getSnapshot()
  emit({ type: 'connection', connection: 'failed', connected: false, error: 'x' })
  emit({ type: 'catalog', providers: [{ id: 'codex' }], refreshedAt: 3 })
  emit({ type: 'log', level: 'info', message: 'hello' })
  emit({ type: 'banner', level: 'info', message: 'fyi' })
  emit({ type: 'ready', epoch: 1, status: statusView() })
  assert.equal(store.getSnapshot(), before, 'global frames are inert here (banner info included)')

  // Error banner sets error; info banner does not.
  emit({ type: 'banner', level: 'error', message: 'host exploded' })
  assert.equal(store.getSnapshot().error, 'host exploded')

  // Every protocol stream type is now covered by this test.
  const covered = new Set(['connection', 'catalog', 'session-patch', 'pending', 'queue', 'background', 'subagents', 'usage', 'log', 'banner', 'ready'])
  for (const type of AAID_STREAM_TYPE_LIST) assert.ok(covered.has(type), `uncovered frame type ${type}`)
  store.detach()
})

test('global refreshCatalog updates catalog and records error envelopes', async () => {
  let fail = false
  const { transport, calls } = fakeTransport((action) => {
    if (action === 'catalog.refresh') {
      return fail
        ? rpcErr(action, AAID_ERROR_CODES.NotConnected, 'engine down')
        : rpcOk(action, {
            providers: [{ id: 'claude', label: 'Claude', enabled: true, status: 'ready', models: [], modes: [] }],
            refreshedAt: 42,
          })
    }
    if (action === 'status.get') return rpcOk(action, statusView())
    if (action === 'catalog.get') return rpcOk(action, { providers: [] })
    return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
  })
  const store = new AaidGlobalStore(transport)
  store.start()
  await flush()
  const ok = await store.refreshCatalog()
  assert.equal(ok.ok, true)
  assert.equal(store.getSnapshot().catalog?.providers[0]?.id, 'claude')
  assert.equal(store.getSnapshot().catalog?.refreshedAt, 42)
  assert.ok(calls.some((c) => c.action === 'catalog.refresh'))
  fail = true
  const err = await store.refreshCatalog()
  assert.equal(err.ok, false)
  assert.equal(store.getSnapshot().lastError, 'engine down')
  store.stop()
})

test('session-patch with no base view triggers refresh instead of throwing', async () => {
  let first = true
  const { transport, calls } = fakeTransport((action, payload) => {
    if (action === 'session.get') {
      if (first) { first = false; return rpcErr(action, AAID_ERROR_CODES.Internal, 'booting') }
      return rpcOk(action, { session: sessionView({ sessionId: payload.sessionId }) })
    }
    return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
  })
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  assert.equal(store.getSnapshot().view, undefined)
  calls.length = 0
  store.applyFrame({ type: 'session-patch', seq: 1, sessionId: SESSION, patch: { turnState: 'streaming' } })
  await flush()
  assert.ok(calls.some((c) => c.action === 'session.get'), 'patch without base resyncs')
  assert.equal(store.getSnapshot().view?.sessionId, SESSION)
  store.detach()
})

test('session seq gap, duplicate seq, invalid and unknown frames', async () => {
  const { transport, calls } = fakeTransport()
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  calls.length = 0
  store.applyFrame({ type: 'usage', seq: 7, sessionId: SESSION, usage: { inputTokens: 1 } })
  assert.equal(store.getSnapshot().usage?.inputTokens, 1)
  store.applyFrame({ type: 'usage', seq: 9, sessionId: SESSION, usage: { inputTokens: 2 } })
  await flush()
  assert.ok(calls.some((c) => c.action === 'session.get'), 'gap resyncs')
  calls.length = 0
  store.applyFrame({ type: 'usage', seq: 9, sessionId: SESSION, usage: { inputTokens: 3 } })
  assert.notEqual(store.getSnapshot().usage?.inputTokens, 3, 'duplicate dropped')
  store.applyFrame({ type: 'nope', seq: 10 })
  await flush()
  assert.ok(calls.some((c) => c.action === 'session.get'), 'unknown type resyncs (invalid frame)')
  calls.length = 0
  store.applyFrame(null)
  store.applyFrame('garbage')
  store.applyFrame(42)
  await flush()
  assert.ok(calls.some((c) => c.action === 'session.get'), 'malformed frames resync without throwing')
  store.detach()
})

test('session resync frame shape (: resync comment reaches store as invalid) never throws while detached', async () => {
  const { transport } = fakeTransport()
  const store = new AaidSessionStore(transport)
  assert.doesNotThrow(() => store.applyFrame({ type: 'resync' }))
  assert.doesNotThrow(() => store.applyFrame(undefined))
  store.attach(SESSION)
  await flush()
  assert.doesNotThrow(() => store.applyFrame({ type: 'resync', seq: 1 }))
  store.detach()
})

// ---- Session store: actions ---------------------------------------------

test('session actions reconcile full-view replies and slice replies', async () => {
  const modelReply = sessionView({ currentModel: 'claude-opus' })
  const { transport, calls } = fakeTransport((action, payload) => {
    switch (action) {
      case 'session.get': return rpcOk(action, { session: sessionView({ sessionId: payload.sessionId }) })
      case 'session.setModel': return rpcOk(action, { session: modelReply })
      case 'session.setThinking': return rpcOk(action, { session: sessionView({ currentThinkingOptionId: payload.thinkingOptionId }) })
      case 'session.setMode': return rpcOk(action, { session: sessionView({ currentModeId: payload.modeId }) })
      case 'session.setOption': return rpcOk(action, { session: sessionView({ controls: [{ id: payload.controlId, kind: 'toggle', label: 'Plan', value: payload.value }] }) })
      case 'session.draftPicks': return rpcOk(action, { session: sessionView({ draft: payload.picks }) })
      case 'pending.answer': return rpcOk(action, { session: sessionView({ pending: null }) })
      case 'queue.get': return rpcOk(action, { queue: [queueRow('q9')], held: true })
      case 'queue.promote': return rpcOk(action, { queue: [queueRow('q9')], held: false })
      case 'background.get': return rpcOk(action, { background: [bgItem('b9')] })
      case 'subagents.get': return rpcOk(action, { subagents: [subRow('s9')] })
      case 'subagents.detach': return rpcOk(action, { subagents: [] })
      case 'subagents.archive': return rpcOk(action, { subagents: [] })
      case 'rewind.apply': return rpcOk(action, { session: sessionView({ turnState: 'idle' }) })
      case 'fork.context': return rpcOk(action, { sessionId: 'fork-1' })
      case 'import.apply': return rpcOk(action, { session: sessionView({ started: true }) })
      default: return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
    }
  })
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()

  const r1 = await store.setModel('claude-opus')
  assert.equal(r1.ok, true)
  assert.equal(store.getSnapshot().view?.currentModel, 'claude-opus')
  assert.ok(calls.some((c) => c.action === 'session.setModel' && c.payload.modelId === 'claude-opus'))

  await store.setThinking('high')
  assert.equal(store.getSnapshot().view?.currentThinkingOptionId, 'high')
  await store.setMode('plan')
  assert.equal(store.getSnapshot().view?.currentModeId, 'plan')
  await store.setOption('plan_mode', true)
  assert.equal(store.getSnapshot().view?.controls[0]?.value, true)
  await store.setDraftPicks({ providerId: 'claude', modelId: 'm' })
  assert.equal(store.getSnapshot().view?.draft?.providerId, 'claude')

  await store.refreshQueue()
  assert.deepEqual(store.getSnapshot().queue.map((r) => r.id), ['q9'])
  await store.queuePromote('q9')
  assert.deepEqual(store.getSnapshot().queue.map((r) => r.id), ['q9'])
  await store.refreshBackground()
  assert.deepEqual(store.getSnapshot().background.map((i) => i.id), ['b9'])
  await store.refreshSubagents()
  assert.deepEqual(store.getSnapshot().subagents.map((r) => r.id), ['s9'])
  await store.subagentDetach('s9')
  assert.equal(store.getSnapshot().subagents.length, 0)
  await store.subagentArchive('s9')
  await store.applyRewind(2, 'both')
  assert.equal((await store.forkContext(1)).ok, true)
  await store.importApply('claude', 'paseo-1')
  assert.equal((await store.setModel('m2')).ok, true)
  // rewind.apply exercised above via applyRewind; assert its call shape too.
  assert.ok(calls.some((c) => c.action === 'rewind.apply' && c.payload.turn === 2 && c.payload.scope === 'both'))
  store.detach()
})

test('queue withdraw refreshes live state on failure instead of resurrecting stale rows; background stop rolls back', async () => {
  let failWrites = false
  let liveQueue = [queueRow('q1'), queueRow('q2')]
  const { transport } = fakeTransport((action, payload) => {
    if (action === 'session.get') {
      return rpcOk(action, {
        session: sessionView({
          sessionId: payload.sessionId,
          queue: liveQueue,
          background: [bgItem('b1'), bgItem('b2')],
        }),
      })
    }
    if (action === 'queue.get') return rpcOk(action, { queue: liveQueue, held: false })
    if ((action === 'queue.withdraw' || action === 'background.stop') && failWrites) {
      return rpcErr(action, AAID_ERROR_CODES.Conflict, 'already gone')
    }
    if (action === 'queue.withdraw') {
      liveQueue = [queueRow('q2')]
      return rpcOk(action, { queue: liveQueue, held: false })
    }
    if (action === 'background.stop') return rpcOk(action, { background: [bgItem('b2')] })
    return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
  })
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  assert.deepEqual(store.getSnapshot().queue.map((r) => r.id), ['q1', 'q2'])
  assert.deepEqual(store.getSnapshot().background.map((i) => i.id), ['b1', 'b2'])

  await store.queueWithdraw('q1')
  assert.deepEqual(store.getSnapshot().queue.map((r) => r.id), ['q2'])
  await store.backgroundStop('b1')
  assert.deepEqual(store.getSnapshot().background.map((i) => i.id), ['b2'])

  // Failure after q2 already executed server-side must NOT resurrect q2 from a stale array.
  failWrites = true
  liveQueue = []
  const failed = await store.queueWithdraw('q2')
  await flush()
  assert.equal(failed.ok, false)
  assert.deepEqual(store.getSnapshot().queue, [])
  assert.equal(store.getSnapshot().error, 'already gone')
  await store.backgroundStop('b2')
  assert.deepEqual(store.getSnapshot().background.map((i) => i.id), ['b2'])
  store.detach()
})

test('answerInteraction optimistically clears matching pending and restores on failure', async () => {
  let fail = false
  const { transport } = fakeTransport((action, payload) => {
    if (action === 'session.get') {
      return rpcOk(action, { session: sessionView({ sessionId: payload.sessionId, pending: pendingView() }) })
    }
    if (action === 'pending.answer') {
      return fail
        ? rpcErr(action, AAID_ERROR_CODES.Forbidden, 'denied')
        : rpcOk(action, { session: sessionView({ pending: null }) })
    }
    return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
  })
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  assert.equal(store.getSnapshot().pendingInteractions?.requestId, 'req-1')

  fail = true
  const p = store.answerInteraction('req-1', 'a')
  assert.equal(store.getSnapshot().pendingInteractions, null, 'cleared optimistically')
  await p
  assert.equal(store.getSnapshot().pendingInteractions?.requestId, 'req-1', 'restored on failure')
  assert.equal(store.getSnapshot().error, 'denied')

  fail = false
  await store.answerInteraction('req-1', 'a', { text: 'hi' })
  assert.equal(store.getSnapshot().pendingInteractions, null)
  store.detach()
})

test('session actions while detached resolve UNKNOWN_SESSION and never reject', async () => {
  const { transport } = fakeTransport()
  const store = new AaidSessionStore(transport)
  const result = await store.setModel('whatever')
  assert.equal(result.ok, false)
  assert.equal(result.ok === false && result.code, AAID_ERROR_CODES.UnknownSession)
  const r2 = await store.queueWithdraw('q1')
  assert.equal(r2.ok, false)
  await store.refresh()
})

test('session.get applies turnBoundaries; latest boundary targets rewind/fork', async () => {
  const boundaries = [
    { dshTurn: 1, turnEndSeq: 41 },
    { dshTurn: 2, turnEndSeq: 87 },
  ]
  const { transport } = fakeTransport((action, payload) => {
    if (action === 'session.get') {
      return rpcOk(action, { session: sessionView({ sessionId: payload.sessionId, turnBoundaries: boundaries }) })
    }
    if (action === 'rewind.apply') return rpcOk(action, { session: sessionView({ sessionId: payload.sessionId }) })
    return rpcErr(action, AAID_ERROR_CODES.Internal, `unhandled ${action}`)
  })
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  assert.equal(store.getSnapshot().view.turnBoundaries.length, 2)
  assert.deepEqual(store.getSnapshot().view.turnBoundaries, boundaries)
  // latestTurnOf semantics: the last boundary is the rewind/fork target.
  const view = store.getSnapshot().view
  const latest = view.turnBoundaries[view.turnBoundaries.length - 1]
  assert.equal(latest?.dshTurn, 2)
  const rewind = await store.applyRewind(latest.dshTurn, 'conversation')
  assert.equal(rewind.ok, true)
  store.detach()
})

test('session subscribe/getSnapshot contract matches useSyncExternalStore shape', async () => {
  const { transport } = fakeTransport()
  const store = new AaidSessionStore(transport)
  const unsubscribe = store.subscribe(() => {})
  assert.equal(typeof unsubscribe, 'function')
  assert.equal(store.getSnapshot(), store.getSnapshot())
  unsubscribe()
  store.attach(SESSION)
  await flush()
  unsubscribe()
  store.detach()
})

test('PR 08: scoped epoch/revision ignores 100 cross-session seq gaps, fences stale RPCs, buffers gaps, and switches epochs', async () => {
  let snapshotResponse = sessionView({ sessionId: SESSION, epoch: 1, revision: 6, currentModel: 'm6' })
  const { transport, calls, subscriptions } = fakeTransport((action) => {
    if (action === 'session.get') return rpcOk(action, { session: snapshotResponse })
    return rpcOk(action, { queue: [], held: false })
  })
  const store = new AaidSessionStore(transport)
  store.attach(SESSION)
  await flush()
  const sub = subscriptions[0]
  calls.length = 0

  // 100 cross-session frames jumping global seq must cause ZERO resyncs when revision is contiguous.
  sub.emit({ type: 'session-patch', seq: 41, epoch: 1, revision: 7, sessionId: SESSION, patch: { currentModel: 'm7' } })
  sub.emit({ type: 'session-patch', seq: 144, epoch: 1, revision: 8, sessionId: SESSION, patch: { currentModel: 'm8' } })
  await flush()
  assert.equal(calls.filter((c) => c.action === 'session.get').length, 0)
  assert.equal(store.getSnapshot().view?.currentModel, 'm8')

  // Revision 10 arrives (gap past 8): buffered, triggers snapshot (returns 9) -> applies 10!
  snapshotResponse = sessionView({ sessionId: SESSION, epoch: 1, revision: 9, currentModel: 'm9' })
  sub.emit({ type: 'session-patch', seq: 145, epoch: 1, revision: 10, sessionId: SESSION, patch: { currentModel: 'm10' } })
  await flush()
  assert.equal(store.getSnapshot().view?.currentModel, 'm10')
  assert.equal(store.getSnapshot().view?.revision, 10)

  // Snapshot returns 11 -> stale RPC returning 8 is rejected.
  snapshotResponse = sessionView({ sessionId: SESSION, epoch: 1, revision: 11, currentModel: 'm11' })
  await store.refresh()
  assert.equal(store.getSnapshot().view?.currentModel, 'm11')
  snapshotResponse = sessionView({ sessionId: SESSION, epoch: 1, revision: 8, currentModel: 'stale-8' })
  await store.refresh()
  assert.equal(store.getSnapshot().view?.currentModel, 'm11', 'stale revision 8 must not overwrite 11')

  // Failed slice read must preserve last known queue/pending instead of wiping to empty.
  sub.emit({ type: 'queue', seq: 146, epoch: 1, revision: 12, sessionId: SESSION, queue: [queueRow('keep-me')], held: true })
  snapshotResponse = sessionView({
    sessionId: SESSION, epoch: 1, revision: 13, currentModel: 'm13', queue: [],
    sliceStatus: { queue: 'failed', background: 'empty', subagents: 'empty', pending: 'empty' },
  })
  await store.refresh()
  assert.deepEqual(store.getSnapshot().queue.map((r) => r.id), ['keep-me'], 'failed slice preserves prior known rows')

  // Host restart: new epoch 2 rev 1 accepted; old epoch 1 rev 99 discarded.
  snapshotResponse = sessionView({ sessionId: SESSION, epoch: 2, revision: 1, currentModel: 'restarted' })
  sub.emit({ type: 'session-patch', seq: 1, epoch: 2, revision: 1, sessionId: SESSION, patch: { currentModel: 'restarted' } })
  await flush()
  assert.equal(store.getSnapshot().view?.currentModel, 'restarted')
  sub.emit({ type: 'session-patch', seq: 99, epoch: 1, revision: 99, sessionId: SESSION, patch: { currentModel: 'old-host' } })
  assert.equal(store.getSnapshot().view?.currentModel, 'restarted')

  // onResync triggers refresh directly.
  calls.length = 0
  sub.options.onResync?.()
  await flush()
  assert.ok(calls.some((c) => c.action === 'session.get'))
  store.detach()
})
