/**
 * Authenticated Host↔Client transport contract (`src/host/transport.ts`).
 * The connection port is injected, so a recording fake replaces DSH entirely:
 * no socket, no server, no credentials. Pins the registration fallback chain
 * (private owner-explicit `register` → public `rpc.handle`, never both), the
 * RPC envelope mapping, and SSE filtering, replay and backpressure.
 * @module all-agents-in-dsh/test/transport
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { AaidTransport, registerAaidTransport } from '../lib/host/transport.js'
import { API_SSE_PATH, RPC_CHANNEL } from '../lib/shared/ids.js'

const decode = new TextDecoder()
const okDispatch = async () => ({ connected: true })
const connFrame = (seq) => ({ type: 'connection', seq, connection: 'connected', connected: true })
const sessFrame = (seq, sessionId) => ({ type: 'session-patch', seq, sessionId, patch: { turnState: 'streaming' } })

/** Recording fake of the structural `ctx.connection` port. */
function fakeConnection({ withRegister = false, registerThrows = false } = {}) {
  const calls = { register: [], handle: [], fetch: [], disposed: { rpc: 0, fetch: 0 } }
  const rpcDisposer = async () => { calls.disposed.rpc += 1 }
  const connection = {
    rpc: { handle: (channel, handler) => { calls.handle.push({ channel, handler }); return rpcDisposer } },
    fetch: { register: (route) => { calls.fetch.push(route); return async () => { calls.disposed.fetch += 1 } } },
  }
  if (withRegister) connection.register = (owner, channel, handler) => {
    calls.register.push({ owner, channel, handler })
    if (registerThrows) throw new Error('no private register here')
    return rpcDisposer
  }
  return { connection, calls }
}
const makeTransport = (connection, dispatch, options = {}) =>
  new AaidTransport(connection, dispatch, { heartbeatMs: 0, ...options })
const rpc = (transport, endpoint, payload, opts = {}) => transport.handleRpc(
  endpoint, payload, opts.signal ?? new AbortController().signal, opts.peer ?? { id: 'peer-1' })
const sseRequest = (query = '', headers = undefined, signal = undefined) =>
  new Request(`http://.test${API_SSE_PATH}${query}`, { headers, signal })

/** Read until `count` `data:` frames arrived (or stream ends / deadline). */
async function readFrames(reader, count, timeoutMs = 2_000) {
  let text = ''
  const deadline = Date.now() + timeoutMs
  while ((text.match(/^data: /gm) ?? []).length < count && Date.now() < deadline) {
    const { value, done } = await reader.read()
    if (done) break
    text += decode.decode(value)
  }
  return text
}


// RPC registration fallback chain.
test('private register(owner, channel, handler) is preferred when present', async () => {
  const owner = { plugin: 'aaid' }
  const { connection, calls } = fakeConnection({ withRegister: true })
  const transport = makeTransport(connection, okDispatch, { owner })
  await transport.register()
  assert.equal(calls.register.length, 1)
  assert.equal(calls.register[0].owner, owner)
  assert.equal(calls.register[0].channel, RPC_CHANNEL)
  assert.equal(calls.handle.length, 0, 'rpc.handle must not also be called')
  await transport.dispose()
})

test('rpc.handle is the fallback without register, without owner, or when register throws', async () => {
  for (const [make, options, label] of [
    [fakeConnection(), { owner: { x: 1 } }, 'no private register'],
    [fakeConnection({ withRegister: true, registerThrows: true }), { owner: { x: 1 } }, 'register throws'],
  ]) {
    const transport = makeTransport(make.connection, okDispatch, options)
    await transport.register()
    assert.equal(make.calls.handle.length, 1, label)
    assert.equal(make.calls.handle[0].channel, RPC_CHANNEL, label)
    await transport.dispose()
  }
  const { connection, calls } = fakeConnection({ withRegister: true })
  const transport = makeTransport(connection, okDispatch)
  await transport.register()
  assert.equal(calls.register.length, 0, 'not probed without an owner')
  assert.equal(calls.handle.length, 1)
  await transport.dispose()
})

test('registerAaidTransport wires the production path and hands out the transport', async () => {
  const { connection, calls } = fakeConnection({ withRegister: true })
  const ctx = { connection }
  let seen
  const dispose = await registerAaidTransport(ctx, { dispatch: okDispatch, heartbeatMs: 0, onTransport: (t) => { seen = t } })
  assert.ok(seen instanceof AaidTransport)
  assert.equal(calls.register[0].owner, ctx, 'the host ctx is the registration owner')
  assert.equal(calls.handle.length, 0)
  await dispose()
  await dispose()
  assert.equal(calls.disposed.rpc, 1, 'disposing twice unregisters once')
})

test('register() is memoized and dispose is idempotent', async () => {
  const { connection, calls } = fakeConnection()
  const transport = makeTransport(connection, okDispatch)
  assert.equal(await transport.register(), await transport.register())
  assert.equal(calls.handle.length, 1)
  assert.equal(calls.fetch.length, 1)
  await transport.dispose()
  await transport.dispose()
  assert.equal(calls.disposed.rpc, 1)
  assert.equal(calls.disposed.fetch, 1)
  await transport.register()
  assert.equal(calls.handle.length, 2, 'a later register() starts fresh')
  await transport.dispose()
})

// RPC dispatch.
test('a valid status.get resolves to the ok envelope echoing requestId', async () => {
  const { connection } = fakeConnection()
  const value = { connection: 'connected', connected: true, engineVersion: '0.22.3', providers: [], diagnostics: [] }
  const transport = makeTransport(connection, async () => value)
  const result = await rpc(transport, 'status.get', { requestId: 'req-42' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, { ok: true, action: 'status.get', requestId: 'req-42', value })
})

test('an unknown action fails with aaid/unknown-action and never dispatches', async () => {
  let dispatched = 0
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, async () => { dispatched += 1 })
  const result = await rpc(transport, 'nope.nope', { requestId: 'r1' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'aaid/unknown-action')
  assert.equal(dispatched, 0)
})

test('a malformed request fails as bad-request with the envelope in details', async () => {
  let dispatched = 0
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, async () => { dispatched += 1 })
  const result = await rpc(transport, 'session.get', { requestId: 'r-malformed' }) // no sessionId
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'aaid/bad-request')
  assert.deepEqual(result.error.details.response, {
    ok: false, action: 'session.get', code: 'BAD_REQUEST', requestId: 'r-malformed',
    error: 'malformed AAID request for session.get',
  })
  assert.equal(dispatched, 0)
})

test('a dispatch throw maps to a stable internal error envelope (Error or not)', async () => {
  const { connection } = fakeConnection()
  const boom = makeTransport(connection, async () => { throw new Error('daemon exploded') })
  const result = await rpc(boom, 'status.get', { requestId: 'r-boom' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'aaid/internal')
  assert.deepEqual(result.error.details.response, {
    ok: false, action: 'status.get', code: 'INTERNAL', requestId: 'r-boom', error: 'daemon exploded',
  })
  const weird = makeTransport(connection, async () => { throw 'string failure' })
  const second = await rpc(weird, 'status.get', {})
  assert.equal(second.error.code, 'aaid/internal')
  assert.equal(second.error.details.response.error, 'internal error')
  assert.equal('requestId' in second.error.details.response, false, 'no requestId to echo')
})

test('signal and peer are forwarded to dispatch untouched', async () => {
  const { connection } = fakeConnection()
  const controller = new AbortController()
  const peer = { browser: 'tab-7' }
  let seenRequest, seenContext
  const transport = makeTransport(connection, async (request, context) => {
    seenRequest = request; seenContext = context; return { connected: false }
  })
  const result = await rpc(transport, 'status.get', { requestId: 'r-sig' }, { signal: controller.signal, peer })
  assert.equal(result.ok, true)
  assert.deepEqual(seenRequest, { action: 'status.get', requestId: 'r-sig' })
  assert.equal(seenContext.signal, controller.signal)
  assert.equal(seenContext.peer, peer)
})

// SSE route and stream.
test('fetch route is /api/aaid/stream GET and responses carry event-stream headers', async () => {
  const { connection, calls } = fakeConnection()
  const transport = makeTransport(connection, okDispatch)
  await transport.register()
  assert.equal(calls.fetch.length, 1)
  assert.equal(calls.fetch[0].path, '/api/aaid/stream')
  assert.deepEqual(calls.fetch[0].methods, ['GET'])
  assert.equal(typeof calls.fetch[0].fetch, 'function')
  const response = await transport.handleSse(sseRequest())
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  assert.equal(response.headers.get('cache-control'), 'no-cache')
  assert.equal(response.headers.get('x-accel-buffering'), 'no')
  await response.body.cancel()
  await transport.dispose()
})

test('broadcast writes id: <seq> + data: <json> frames; invalid frames are dropped', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch)
  const reader = (await transport.handleSse(sseRequest())).body.getReader()
  transport.broadcast({ type: 'nope', seq: 1 })
  transport.broadcast({ type: 'connection', seq: -1, connection: 'connected', connected: true })
  transport.broadcast(connFrame(7))
  transport.broadcast(sessFrame(8, 's1'))
  const text = await readFrames(reader, 2)
  assert.doesNotMatch(text, /"nope"|"seq":-1/, 'invalid frames never reach the wire')
  assert.match(text, /^id: 7\ndata: \{"type":"connection","seq":7/m)
  assert.match(text, /^id: 8\ndata: \{"type":"session-patch","seq":8,"sessionId":"s1"/m)
  await reader.cancel()
  await transport.dispose()
})

test('session-scoped frames reach only their session (or unfiltered) subscribers', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch)
  const s1 = (await transport.handleSse(sseRequest('?sessionId=s1'))).body.getReader()
  const all = (await transport.handleSse(sseRequest())).body.getReader()
  transport.broadcast(sessFrame(1, 's2'))
  transport.broadcast(connFrame(2))
  transport.broadcast(sessFrame(3, 's1'))
  const s1Text = await readFrames(s1, 2)
  assert.doesNotMatch(s1Text, /"seq":1/)
  assert.match(s1Text, /"seq":2/)
  assert.match(s1Text, /"seq":3/)
  assert.match(await readFrames(all, 3), /"seq":1/)
  await s1.cancel(); await all.cancel()
  await transport.dispose()
})

test('Last-Event-ID replays the retained suffix from the ring', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch, { replayCapacity: 8 })
  for (const seq of [1, 2, 3, 4]) transport.broadcast(connFrame(seq))
  const response = await transport.handleSse(sseRequest('', { 'Last-Event-ID': '2' }))
  const reader = response.body.getReader()
  const text = await readFrames(reader, 2)
  assert.match(text, /"seq":3/)
  assert.match(text, /"seq":4/)
  assert.doesNotMatch(text, /resync/)
  await reader.cancel()
  await transport.dispose()
})

test('an evicted replay cursor gets a : resync comment before the suffix', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch, { replayCapacity: 3 })
  for (const seq of [1, 2, 3, 4, 5]) transport.broadcast(connFrame(seq)) // ring keeps 3,4,5
  const response = await transport.handleSse(sseRequest('?lastEventId=1'))
  const reader = response.body.getReader()
  const text = await readFrames(reader, 3)
  assert.match(text, /^: resync\n\n/)
  assert.match(text, /"seq":3/)
  assert.match(text, /"seq":5/)
  await reader.cancel()
  await transport.dispose()
})

test('PR 08: epoch mismatch, cursor ahead, and empty ring with cursor > 0 emit : resync', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch, { replayCapacity: 4, epoch: 200 })

  // Empty ring with Last-Event-ID > 0 -> : resync.
  const rEmpty = (await transport.handleSse(sseRequest('', { 'Last-Event-ID': '5' }))).body.getReader()
  assert.equal(decode.decode((await rEmpty.read()).value), ': resync\n\n')
  await rEmpty.cancel()

  transport.broadcast(connFrame(1))
  transport.broadcast(connFrame(2))

  // Cursor ahead of server newest -> : resync.
  const rAhead = (await transport.handleSse(sseRequest('', { 'Last-Event-ID': '9' }))).body.getReader()
  assert.equal(decode.decode((await rAhead.read()).value), ': resync\n\n')
  await rAhead.cancel()

  // Epoch mismatch -> : resync.
  const rEpoch = (await transport.handleSse(sseRequest('?epoch=199', { 'Last-Event-ID': '1' }))).body.getReader()
  assert.equal(decode.decode((await rEpoch.read()).value), ': resync\n\n')
  await rEpoch.cancel()
  await transport.dispose()
})

test('PR 08: client transport fires onResync on chunk-split : resync comment alone and clears cursor', async () => {
  const { AaidClientTransport } = await import('../.tmp/test-client/client/store/transport.js')
  const seenHeaders = []
  let callCount = 0
  const fakeFetch = async (_url, init) => {
    seenHeaders.push(init.headers['last-event-id'])
    callCount += 1
    const body = new ReadableStream({
      start(controller) {
        if (callCount === 1) {
          controller.enqueue(new TextEncoder().encode(': re'))
          controller.enqueue(new TextEncoder().encode('sync\n\n'))
        }
        controller.close()
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const client = new AaidClientTransport({
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
    fetch: fakeFetch,
  })
  let resyncs = 0
  const sub = client.subscribe({
    lastEventId: 42,
    onFrame: () => {},
    onResync: () => { resyncs += 1 },
  })
  for (let i = 0; i < 20 && resyncs === 0; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(resyncs, 1, 'standalone chunk-split : resync comment must invoke onResync')
  assert.equal(sub.lastEventId, undefined, 'cursor must be cleared on : resync')
  sub.close()
})

test('replay honours the session filter', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch)
  transport.broadcast(sessFrame(1, 's2'))
  transport.broadcast(sessFrame(2, 's1'))
  transport.broadcast(connFrame(3))
  const response = await transport.handleSse(sseRequest('?sessionId=s1', { 'Last-Event-ID': '0' }))
  const reader = response.body.getReader()
  const text = await readFrames(reader, 2)
  assert.doesNotMatch(text, /"seq":1/)
  assert.match(text, /"seq":2/)
  assert.match(text, /"seq":3/)
  await reader.cancel()
  await transport.dispose()
})

test('request abort closes the stream and drops the subscriber', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch)
  const controller = new AbortController()
  const response = await transport.handleSse(sseRequest('', undefined, controller.signal))
  const reader = response.body.getReader()
  assert.equal(transport.subscriberCount, 1)
  const flushed = await reader.read()
  if (!flushed.done) assert.match(decode.decode(flushed.value), /^: connected\n\n$/)
  controller.abort()
  assert.equal((await reader.read()).done, true)
  assert.equal(transport.subscriberCount, 0)
  transport.broadcast(connFrame(1))
  assert.equal(transport.subscriberCount, 0, 'nothing is staged for a gone subscriber')
  await transport.dispose()
})

test('a slow reader loses no frames while the queue has room', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch, { subscriberQueueCapacity: 8 })
  const reader = (await transport.handleSse(sseRequest())).body.getReader()
  transport.broadcast(connFrame(1)); transport.broadcast(connFrame(2)); transport.broadcast(connFrame(3))
  assert.match(await readFrames(reader, 1), /"seq":1/)
  transport.broadcast(connFrame(4)); transport.broadcast(connFrame(5))
  const rest = await readFrames(reader, 4)
  for (const seq of [2, 3, 4, 5]) assert.match(rest, new RegExp(`"seq":${seq}`))
  assert.equal(transport.subscriberCount, 1)
  await reader.cancel()
  await transport.dispose()
})

test('a consumer slower than the queue capacity is closed, not buffered forever', async () => {
  const { connection } = fakeConnection()
  const transport = makeTransport(connection, okDispatch, { subscriberQueueCapacity: 2 })
  const reader = (await transport.handleSse(sseRequest())).body.getReader()
  await reader.read() // the fresh-stream `: connected` comment
  for (const seq of [1, 2, 3, 4]) transport.broadcast(connFrame(seq)) // nobody reads
  assert.equal(transport.subscriberCount, 0)
  let text = ''
  for (;;) { const { value, done } = await reader.read(); if (done) break; text += decode.decode(value) }
  assert.match(text, /"seq":1/, 'already-buffered frames are still delivered')
  assert.doesNotMatch(text, /"seq":4/, 'frames past the close are not staged')
  await transport.dispose()
})

test('SSE prefers webServer exact route over connection.fetch.register and falls back with a warning', async () => {
  const { connection, calls } = fakeConnection()
  const exact = []
  let unregistered = 0
  const webServer = {
    register(route) { exact.push(route); return () => { unregistered += 1 } },
  }
  const dispose = await registerAaidTransport({ connection, webServer }, { dispatch: okDispatch, heartbeatMs: 0 })
  assert.equal(exact.length, 1)
  assert.equal(exact[0].kind, 'exact')
  assert.equal(exact[0].path, '/api/aaid/stream')
  assert.equal(exact[0].auth, 'required')
  assert.equal(calls.fetch.length, 0)
  await dispose()
  assert.equal(unregistered, 1)

  const warnings = []
  const fallbackDispose = await registerAaidTransport(
    { connection, webServer: { register() { throw new Error('route taken') } } },
    { dispatch: okDispatch, heartbeatMs: 0, onWarn: (m) => warnings.push(m) },
  )
  assert.equal(calls.fetch.length, 1)
  assert.match(warnings[0] ?? '', /exact route unavailable/)
  await fallbackDispose()
})
