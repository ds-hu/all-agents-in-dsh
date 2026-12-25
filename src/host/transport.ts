/**
 * Authenticated Host↔Client transport: logical RPC channel + SSE stream.
 *
 * RPC runs on the logical {@link RPC_CHANNEL} (`/aaid`) channel of
 * `ctx.connection` (not an `/api/aaid` HTTP route); live frames run on the
 * exact fetch route {@link API_SSE_PATH} (`/api/aaid/stream`). DSH's exact
 * route table is keyed by the full request pathname, so the registered path and
 * the browser URL are the same string. Authentication is DSH's connection fence
 * — no plugin HTTP server, no loopback check. The class is dependence-injected (structural connection port +
 * dispatch callback), so `node:test` fakes need neither DSH nor a socket;
 * {@link registerAaidTransport} is the production wiring on top of it.
 *
 * Wire shapes are owned by `src/shared/protocol.ts` (frozen): the
 * Connection handler result carries a protocol envelope as its `value`
 * (success) or, for transport-level failures, as `error.details.response`
 * next to the Connection failure (`aaid/unknown-action`,
 * `aaid/bad-request`, `aaid/internal`).
 *
 * @module all-agents-in-dsh/host/transport
 */

import { API_SSE_PATH, RPC_CHANNEL } from '../shared/ids.js'
import {
  AAID_ERROR_CODES,
  isAaidAction,
  isAaidRpcRequest,
  isAaidStreamFrame,
  isSessionScopedFrame,
  rpcErr,
  rpcOk,
  type AaidAction,
  type AaidRpcRequest,
  type AaidRpcResponse,
  type AaidRpcValue,
  type AaidStreamFrame,
} from '../shared/protocol.js'

// Connection ports: structural mirrors of the DSH contract (the
// `@deepseek-ai/dsh-client-connection` package is not a dependency here,
// so this file declares the minimal surface it consumes; a real
// `ctx.connection` satisfies it structurally).

/** Carrier-neutral failure of one logical RPC endpoint (Connection shape). */
export interface AaidConnectionRpcFailure {
  readonly code: string
  readonly message: string
  readonly details: object
}

/** Result of one logical RPC endpoint (Connection shape). */
export type AaidConnectionRpcHandlerResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: AaidConnectionRpcFailure }

/** Decoded-endpoint handler registered on the RPC channel. */
export type AaidConnectionRpcHandler = (
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
  peer: unknown,
) => Promise<AaidConnectionRpcHandlerResult>

/** One exact authenticated fetch route (SSE). */
export interface AaidConnectionFetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
  readonly requestBody: 'buffered' | 'streaming'
  readonly fetch: (request: Request) => Promise<Response>
}

/** Optional exact-route webServer port (avoids `/api` prefix waterfall deadlock on Desktop updates). */
export interface AaidWebServerPort {
  register(route: {
    readonly kind: 'exact'
    readonly path: string
    readonly auth: 'required'
    readonly resource: (request: Request) => Promise<Response>
  }): () => void
}

/** Structural view of `ctx.connection` used by the transport. */
export interface AaidConnectionPort {
  readonly rpc: { handle(channel: string, handler: AaidConnectionRpcHandler): () => Promise<void> }
  readonly fetch: { register(route: AaidConnectionFetchRoute): () => Promise<void> }
}

/**
 * Private owner-explicit registration `register(owner, channel, handler)`
 * of the Connection implementation. Not on the public `HostConnectionHandle`
 * surface, but `rpc.handle` re-roots service lookups at Connection's own
 * scope, which breaks compositions whose owner lacks `webServer` (dsh-ntr
 * §1); passing the plugin ctx explicitly avoids that. Probed structurally.
 */
interface ChannelRegisteringConnection extends AaidConnectionPort {
  register?(owner: unknown, channel: string, handler: AaidConnectionRpcHandler): () => Promise<void>
}

/** Context handed to the dispatch callback for one RPC call. */
export interface AaidDispatchContext {
  readonly signal: AbortSignal
  /** Opaque admitted peer of the caller (forwarded, never inspected). */
  readonly peer: unknown
}

/**
 * Application dispatch for one validated request. Must resolve with the
 * success value `AaidRpcPayloads[request.action]`; throwing maps to an
 * `INTERNAL` failure envelope instead of escaping the handler.
 */
export type AaidDispatch = (request: AaidRpcRequest, context: AaidDispatchContext) => Promise<unknown>

/** Options of {@link AaidTransport} construction. */
export interface AaidTransportConstructorOptions {
  /** Owner context passed to the private `register` probe; see {@link ChannelRegisteringConnection}. */
  readonly owner?: unknown
  /** Optional `webServer` exact-route port; tried before `connection.fetch.register`. */
  readonly webServer?: AaidWebServerPort
  /** Optional warning logger for fallback diagnostics. */
  readonly onWarn?: (message: string) => void
  /** Retained frames available for `Last-Event-ID` replay. Default 256. */
  readonly replayCapacity?: number
  /** Per-subscriber staged chunks before a slow consumer is closed. Default 256. */
  readonly subscriberQueueCapacity?: number
  /** SSE comment heartbeat interval in ms; `0` disables. Default 15,000. */
  readonly heartbeatMs?: number
  /** Optional activation epoch so reconnects from an older Host receive `: resync`. */
  readonly epoch?: number
}

/** Options of {@link registerAaidTransport}. */
export interface AaidTransportOptions extends AaidTransportConstructorOptions {
  readonly dispatch: AaidDispatch
  /** Receives the transport before registration (e.g. so the service can broadcast). */
  readonly onTransport?: (transport: AaidTransport) => void
  /** Skip the owner-explicit private `register` probe and use `rpc.handle` (headless profiles). */
  readonly forceRpcHandle?: boolean
}

/** Minimal host context {@link registerAaidTransport} needs. */
export interface AaidTransportHostContext {
  readonly connection: AaidConnectionPort
  readonly webServer?: AaidWebServerPort
}

/** Async disposer removing every registration and live subscription. */
export type AaidTransportDisposer = () => Promise<void>

const DEFAULT_REPLAY_CAPACITY = 256
const DEFAULT_SUBSCRIBER_QUEUE_CAPACITY = 256
const DEFAULT_HEARTBEAT_MS = 15_000
/** SSE comment emitted when the requested replay position was evicted. */
const RESYNC_COMMENT = ': resync\n\n'
/** SSE comment keeping intermediaries from idling the stream out. */
const HEARTBEAT_COMMENT = ': heartbeat\n\n'

/** One retained frame for replay, with its routing facts precomputed. */
interface ReplayEntry {
  readonly seq: number
  readonly sessionScoped: boolean
  readonly sessionId: string | undefined
  readonly chunk: string
}

/** Live subscription state; mutated only by its own stream callbacks. */
interface Subscriber {
  readonly sessionId: string | undefined
  queue: string[]
  controller: ReadableStreamDefaultController<Uint8Array> | undefined
  closed: boolean
  heartbeat: ReturnType<typeof setInterval> | undefined
  signal: AbortSignal | undefined
  onAbort: (() => void) | undefined
}

/** What one SSE request asked for: optional session filter + replay cursor + epoch. */
interface SseParams {
  readonly sessionId: string | undefined
  readonly lastEventId: number | undefined
  readonly clientEpoch: number | undefined
}

/** True for a non-array object (untrusted JSON record). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A valid envelope `requestId` carried by `payload`, when present. */
function requestIdOf(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined
  const requestId = payload.requestId
  return typeof requestId === 'string' && requestId.length > 0 ? requestId : undefined
}

/** `sessionId` of a session-scoped frame, or `undefined` for connection frames. */
function frameSessionId(frame: AaidStreamFrame): string | undefined {
  return 'sessionId' in frame && typeof frame.sessionId === 'string' ? frame.sessionId : undefined
}

/** Normalize a runtime disposer; a non-function keeps the registration, loses nothing. */
function asDisposer(value: unknown): () => Promise<void> {
  return typeof value === 'function' ? (value as () => Promise<void>) : async () => {}
}

/** Sanitize a capacity option: finite, at least 1, floored. */
function capacityOf(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback
}

/**
 * Parse `sessionId` (query) and the replay cursor: the `Last-Event-ID`
 * header (what reconnects send), with `lastEventId` query as fallback for
 * clients that cannot set headers.
 */
function parseSseParams(request: Request): SseParams {
  let url: URL | undefined
  try { url = new URL(request.url) } catch { url = undefined }
  const sessionId = url?.searchParams.get('sessionId')
  const lastRaw = request.headers.get('last-event-id')
    ?? url?.searchParams.get('lastEventId')
    ?? url?.searchParams.get('last-event-id')
  const last = lastRaw === null || lastRaw === undefined ? Number.NaN : Number(lastRaw)
  const epochRaw = request.headers.get('x-aaid-epoch') ?? url?.searchParams.get('epoch')
  const epoch = epochRaw === null || epochRaw === undefined ? Number.NaN : Number(epochRaw)
  return {
    sessionId: sessionId !== null && sessionId !== undefined && sessionId.length > 0 ? sessionId : undefined,
    lastEventId: Number.isSafeInteger(last) && last >= 0 ? last : undefined,
    clientEpoch: Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : undefined,
  }
}

/**
 * The AAID transport: RPC dispatch on {@link RPC_CHANNEL} plus SSE on
 * {@link API_SSE_PATH}, over an injected connection port.
 *
 * Registration prefers the private owner-explicit `register` (see
 * {@link ChannelRegisteringConnection}) and falls back to public
 * `rpc.handle`; a `register` that exists but throws counts as absent, and
 * one returning a non-disposer is kept (re-registering would double-book
 * the channel). `register()` is memoized — repeat calls return the same
 * registration instead of registering twice.
 */
export class AaidTransport {
  private readonly connection: ChannelRegisteringConnection
  private readonly webServer: AaidWebServerPort | undefined
  private readonly onWarn: ((message: string) => void) | undefined
  private readonly dispatch: AaidDispatch
  private readonly owner: unknown
  private readonly replayCapacity: number
  private readonly subscriberQueueCapacity: number
  private readonly heartbeatMs: number
  private epoch: number | undefined
  private readonly subscribers = new Set<Subscriber>()
  private readonly ring: ReplayEntry[] = []
  private registration: Promise<AaidTransportDisposer> | undefined

  /**
   * @param connection - structural `ctx.connection` port (real or fake).
   * @param dispatch - application handler for validated requests.
   * @param options - owner context, ring/queue capacities, heartbeat.
   */
  constructor(connection: AaidConnectionPort, dispatch: AaidDispatch, options: AaidTransportConstructorOptions = {}) {
    this.connection = connection
    this.webServer = options.webServer
    this.onWarn = options.onWarn
    this.dispatch = dispatch
    this.owner = options.owner
    this.replayCapacity = capacityOf(options.replayCapacity, DEFAULT_REPLAY_CAPACITY)
    this.subscriberQueueCapacity = capacityOf(options.subscriberQueueCapacity, DEFAULT_SUBSCRIBER_QUEUE_CAPACITY)
    this.heartbeatMs = options.heartbeatMs !== undefined && Number.isFinite(options.heartbeatMs)
      ? Math.max(0, Math.floor(options.heartbeatMs))
      : DEFAULT_HEARTBEAT_MS
    this.epoch = options.epoch
  }

  /** Set or update the Host activation epoch used to detect restarts on reconnect. */
  setEpoch(epoch: number): void {
    this.epoch = epoch
  }

  /** Number of live SSE subscriptions (diagnostics/tests). */
  get subscriberCount(): number {
    return this.subscribers.size
  }

  /**
   * Register the RPC channel and the SSE fetch route, exactly once.
   *
   * @returns an async disposer that closes live subscriptions first, then
   *   unregisters both routes; disposing is idempotent and a later
   *   `register()` starts fresh.
   */
  register(): Promise<AaidTransportDisposer> {
    this.registration ??= this.doRegister()
    return this.registration
  }

  /** Close every subscription and unregister both routes (see {@link register}). */
  async dispose(): Promise<void> {
    const registration = this.registration
    if (registration === undefined) return
    await (await registration)()
  }

  /** RPC handler on {@link RPC_CHANNEL}: `endpoint` is the action name. */
  readonly handleRpc: AaidConnectionRpcHandler = async (endpoint, payload, signal, peer) => {
    const requestId = requestIdOf(payload)
    if (!isAaidAction(endpoint)) {
      return { ok: false, error: { code: 'aaid/unknown-action', message: `unknown AAID action: ${String(endpoint)}`, details: {} } }
    }
    const action: AaidAction = endpoint
    // The endpoint is authoritative; a payload `action`, when present, must agree after the merge.
    const candidate: unknown = isRecord(payload) ? { ...payload, action } : { action }
    if (!isAaidRpcRequest(candidate)) {
      const message = `malformed AAID request for ${action}`
      const response = rpcErr(action, AAID_ERROR_CODES.BadRequest, message, requestId)
      return { ok: false, error: { code: 'aaid/bad-request', message, details: { response } } }
    }
    try {
      const value = await this.dispatch(candidate, { signal, peer })
      const response: AaidRpcResponse = rpcOk(action, value as AaidRpcValue<AaidAction>, requestId)
      return { ok: true, value: response }
    } catch (error) {
      const message = error instanceof Error && error.message.length > 0 ? error.message : 'internal error'
      const response = rpcErr(action, AAID_ERROR_CODES.Internal, message, requestId)
      return { ok: false, error: { code: 'aaid/internal', message, details: { response } } }
    }
  }

  /** Fetch handler of the SSE route; one subscription per request. */
  async handleSse(request: Request): Promise<Response> {
    const { sessionId, lastEventId, clientEpoch } = parseSseParams(request)
    const subscriber: Subscriber = { sessionId, queue: [], controller: undefined, closed: false, heartbeat: undefined, signal: undefined, onAbort: undefined }
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        subscriber.controller = controller
        this.subscribers.add(subscriber)
        // Flush response headers immediately; some proxies/curl wait for the first
        // byte before surfacing `text/event-stream`, and an idle 15s heartbeat is
        // longer than a health probe's budget.
        if (lastEventId === undefined && clientEpoch === undefined) subscriber.queue.push(': connected\n\n')
        this.seedReplay(subscriber, lastEventId, clientEpoch)
        this.pump(subscriber)
        this.startHeartbeat(subscriber)
      },
      pull: (controller) => {
        subscriber.controller = controller
        this.pump(subscriber)
      },
      cancel: () => { this.finishSubscriber(subscriber) },
    })
    if (request.signal !== undefined && request.signal !== null) {
      subscriber.signal = request.signal
      subscriber.onAbort = () => this.finishSubscriber(subscriber)
      request.signal.addEventListener('abort', subscriber.onAbort, { once: true })
      if (request.signal.aborted) this.finishSubscriber(subscriber)
    }
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  }

  /**
   * Publish one frame to every matching subscriber and retain it for
   * replay. Session-scoped frames go only to subscribers of that session
   * (or unfiltered ones); connection frames go to all. Frames failing
   * `isAaidStreamFrame` are dropped, never written. The caller owns `seq`
   * assignment (transport-monotonic); it is written as the SSE `id:` and
   * carried unchanged in the JSON payload.
   *
   * @param frame - one validated protocol stream frame.
   */
  broadcast(frame: AaidStreamFrame): void {
    if (!isAaidStreamFrame(frame)) return
    const scoped = isSessionScopedFrame(frame)
    const chunk = `id: ${frame.seq}\ndata: ${JSON.stringify(frame)}\n\n`
    this.ring.push({ seq: frame.seq, sessionScoped: scoped, sessionId: frameSessionId(frame), chunk })
    if (this.ring.length > this.replayCapacity) this.ring.splice(0, this.ring.length - this.replayCapacity)
    for (const subscriber of [...this.subscribers]) {
      if (subscriber.closed) continue
      if (scoped && subscriber.sessionId !== undefined && subscriber.sessionId !== frameSessionId(frame)) continue
      this.enqueue(subscriber, chunk)
    }
  }

  /** Register both routes; on fetch-route failure, undo the RPC route. */
  private async doRegister(): Promise<AaidTransportDisposer> {
    const rpcDisposer = this.registerRpc()
    let fetchDisposer: (() => Promise<void>) | undefined
    try {
      fetchDisposer = this.registerSseRoute()
    } catch (error) {
      this.registration = undefined
      await rpcDisposer().catch(() => {})
      throw error
    }
    let disposed = false
    return async () => {
      if (disposed) return
      disposed = true
      this.registration = undefined
      for (const subscriber of [...this.subscribers]) this.finishSubscriber(subscriber)
      await fetchDisposer?.().catch(() => {})
      await rpcDisposer().catch(() => {})
    }
  }

  /**
   * Prefer `webServer` exact-route registration (matches before the `/api`
   * prefix waterfall so Desktop update drains do not deadlock on an open SSE
   * stream, matching `dsh-ntr` v0.8.4 #51). Fall back to `connection.fetch`
   * only when no `webServer` is present or the exact route refuses the path.
   */
  private registerSseRoute(): (() => Promise<void>) | undefined {
    if (this.webServer !== undefined && typeof this.webServer.register === 'function') {
      try {
        const unregister = this.webServer.register({
          kind: 'exact',
          path: API_SSE_PATH,
          auth: 'required',
          resource: (request) => this.handleSse(request),
        })
        return async () => { if (typeof unregister === 'function') unregister() }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        this.onWarn?.(`aaid transport: ${API_SSE_PATH} exact route unavailable (${reason}); falling back to /api prefix route`)
      }
    }
    return typeof this.connection.fetch?.register === 'function'
      ? asDisposer(this.connection.fetch.register({
        path: API_SSE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => this.handleSse(request),
      }))
      : undefined
  }

  /**
   * RPC registration fallback chain: owner + callable private `register`
   * first (throwing counts as absent; non-disposer return is kept), else
   * public `rpc.handle`. Never both.
   */
  private registerRpc(): () => Promise<void> {
    if (this.owner !== undefined && typeof this.connection.register === 'function') {
      try {
        return asDisposer(this.connection.register(this.owner, RPC_CHANNEL, this.handleRpc))
      } catch { /* an unusable private `register` is no better than none */ }
    }
    if (typeof this.connection.rpc?.handle !== 'function') {
      throw new Error('aaid transport: connection exposes neither register nor rpc.handle')
    }
    return asDisposer(this.connection.rpc.handle(RPC_CHANNEL, this.handleRpc))
  }

  /**
   * Stage retained frames newer than `lastEventId`. Emits an explicit `: resync`
   * comment whenever continuity cannot be proved:
   *   - Host activation `epoch` changed;
   *   - cursor fell behind the retained ring;
   *   - cursor is ahead of the server's newest sequence;
   *   - ring is empty while the client expects continuity (`lastEventId > 0`).
   */
  private seedReplay(subscriber: Subscriber, lastEventId: number | undefined, clientEpoch: number | undefined): void {
    if (clientEpoch !== undefined && this.epoch !== undefined && clientEpoch !== this.epoch) {
      subscriber.queue.push(RESYNC_COMMENT)
      return
    }
    if (lastEventId === undefined) return
    const oldest = this.ring[0]
    const newest = this.ring[this.ring.length - 1]
    if (oldest === undefined || newest === undefined) {
      if (lastEventId > 0) subscriber.queue.push(RESYNC_COMMENT)
      return
    }
    if (lastEventId > newest.seq) {
      subscriber.queue.push(RESYNC_COMMENT)
      return
    }
    if (newest.seq === lastEventId) return
    if (oldest.seq > lastEventId + 1) subscriber.queue.push(RESYNC_COMMENT)
    for (const entry of this.ring) {
      if (entry.seq <= lastEventId) continue
      if (entry.sessionScoped && subscriber.sessionId !== undefined && subscriber.sessionId !== entry.sessionId) continue
      subscriber.queue.push(entry.chunk)
    }
  }

  /** Stage one chunk, then pump; a full staging queue closes the subscriber. */
  private enqueue(subscriber: Subscriber, chunk: string): void {
    if (subscriber.closed) return
    if (subscriber.queue.length >= this.subscriberQueueCapacity) {
      // Slow consumer: close rather than buffer without bound or drop
      // frames silently. The client reconnects and resyncs via Last-Event-ID.
      this.finishSubscriber(subscriber)
      return
    }
    subscriber.queue.push(chunk)
    this.pump(subscriber)
  }

  /**
   * Move staged chunks into the stream while it wants more
   * (`controller.desiredSize > 0`); production pauses at `<= 0` (or null)
   * and resumes from `pull`. Nothing is buffered past the staging queue,
   * and there is no pending counter to lie with.
   */
  private pump(subscriber: Subscriber): void {
    const controller = subscriber.controller
    if (controller === undefined || subscriber.closed) return
    while (subscriber.queue.length > 0) {
      const desired = controller.desiredSize
      if (desired === null || desired <= 0) return
      const chunk = subscriber.queue.shift()
      if (chunk === undefined) return
      try {
        controller.enqueue(new TextEncoder().encode(chunk))
      } catch {
        this.finishSubscriber(subscriber)
        return
      }
    }
  }

  /** Start the per-subscriber comment heartbeat; skipped under backpressure. */
  private startHeartbeat(subscriber: Subscriber): void {
    if (this.heartbeatMs <= 0) return
    subscriber.heartbeat = setInterval(() => {
      if (subscriber.closed) return
      const controller = subscriber.controller
      if (controller === undefined) return
      const desired = controller.desiredSize
      if (desired === null || desired <= 0) return
      try {
        controller.enqueue(new TextEncoder().encode(HEARTBEAT_COMMENT))
      } catch {
        this.finishSubscriber(subscriber)
      }
    }, this.heartbeatMs)
    subscriber.heartbeat.unref?.()
  }

  /** Idempotently tear down one subscription: timer, listener, stream, set. */
  private finishSubscriber(subscriber: Subscriber): void {
    if (subscriber.closed) return
    subscriber.closed = true
    if (subscriber.heartbeat !== undefined) clearInterval(subscriber.heartbeat)
    subscriber.heartbeat = undefined
    if (subscriber.signal !== undefined && subscriber.onAbort !== undefined) {
      subscriber.signal.removeEventListener('abort', subscriber.onAbort)
    }
    subscriber.signal = undefined
    subscriber.onAbort = undefined
    subscriber.queue.length = 0
    this.subscribers.delete(subscriber)
    try { subscriber.controller?.close() } catch { /* already closed/cancelled */ }
  }
}

/**
 * Production wiring: build an {@link AaidTransport} owned by `ctx`, register
 * both routes, and resolve with the combined async disposer.
 *
 * @param ctx - host context exposing the connection port (also passed as
 *   the owner of the private `register` probe).
 * @param options - dispatch callback plus transport tuning.
 * @returns the async disposer removing both registrations.
 */
export async function registerAaidTransport(
  ctx: AaidTransportHostContext,
  options: AaidTransportOptions,
): Promise<AaidTransportDisposer> {
  const transport = new AaidTransport(ctx.connection, options.dispatch, {
    ...options,
    ...(ctx.webServer === undefined ? {} : { webServer: options.webServer ?? ctx.webServer }),
    owner: options.forceRpcHandle === true ? undefined : (options.owner ?? ctx),
  })
  options.onTransport?.(transport)
  return transport.register()
}
