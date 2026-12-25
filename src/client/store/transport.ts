/**
 * Browser transport for the Host↔Client wire contract: authenticated
 * logical RPC plus the SSE stream, over injected seams.
 *
 * RPC runs on the logical {@link RPC_CHANNEL} (`/aaid`) channel of
 * `ctx.connection` — not an `/api/aaid` HTTP route (CONTRACTS §3, S40).
 * The Host answers with a protocol envelope as the Connection result
 * `value`; carrier failures are synthesized into the same envelope, so
 * {@link AaidClientTransport.call} never throws. SSE is the exact fetch
 * route {@link API_SSE_PATH} (`/api/aaid/stream`, S41), read through a
 * `ReadableStream` reader — never `EventSource`, which cannot send
 * `Last-Event-ID` or an abort signal. Shapes and validators come from
 * `src/shared/protocol.ts` (single source).
 *
 * @module all-agents-in-dsh/client/store/transport
 */

import { API_SSE_PATH, RPC_CHANNEL } from '../../shared/ids.js'
import {
  AAID_ERROR_CODES,
  isAaidRpcResponse,
  isAaidStreamFrame,
  rpcErr,
  type AaidAction,
  type AaidRpcResponseFor,
  type AaidRpcValue,
  type AaidStreamFrame,
  type AaidStreamType,
} from '../../shared/protocol.js'

// Connection seam: a narrow local mirror (no DSH package import). The
// real client `rpc.call(channel, endpoint, payload, signal?)` satisfies it.

/** Carrier-neutral failure of one logical RPC endpoint (Connection shape). */
export interface AaidClientRpcFailure {
  readonly code: string
  readonly message: string
  readonly details?: unknown
}

/** Result of one logical RPC endpoint call (Connection shape). */
export type ConnectionRpcResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AaidClientRpcFailure }

/** Structural view of the browser `ctx.connection` used here. */
export interface AaidClientConnection {
  readonly rpc: {
    call(
      channel: string,
      endpoint: string,
      payload: unknown,
      signal?: AbortSignal,
    ): Promise<ConnectionRpcResult<unknown>>
  }
}

/** Optional diagnostic sink (defaults to silence). */
export interface AaidClientLogger {
  debug?(message: string, detail?: unknown): void
  warn?(message: string, detail?: unknown): void
}

/** Constructor options of {@link AaidClientTransport}. */
export interface AaidClientTransportOptions {
  readonly connection: AaidClientConnection
  /** Fetch used for SSE; defaults to the global `fetch`. */
  readonly fetch?: typeof fetch
  readonly logger?: AaidClientLogger
}

/** First reconnect delay, in ms; doubles per attempt to the cap. */
const RECONNECT_BASE_MS = 1_000
/** Maximum reconnect delay, in ms. */
const RECONNECT_MAX_MS = 30_000

/** Exponential backoff 1s, 2s, 4s, … capped at 30s (`attempt` is 0-based). */
function backoffMs(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt)
}

/** Resolve after `ms`, or immediately when `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = (): void => { cleanup(); resolve() }
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** True for a non-array object (untrusted JSON record). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Non-empty message of a thrown value, when it has one. */
function messageOf(error: unknown): string | undefined {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return undefined
}

/** Whether a thrown/carrier value is an abort (DOM `AbortError`, code 20). */
function isAbortError(error: unknown): boolean {
  if (!isRecord(error)) return false
  return error['name'] === 'AbortError' || error['code'] === 20 || error['code'] === 'ABORT_ERR'
}

/**
 * Response embedded in a carrier failure's `details.response`, when
 * present (the Host transport-level failure shape, `aaid/*` codes).
 */
function embeddedResponse(failure: AaidClientRpcFailure): unknown {
  return isRecord(failure.details) ? failure.details['response'] : undefined
}

/** A valid replay cursor: a non-negative safe integer, else none. */
function saneCursor(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/**
 * Browser RPC + SSE transport: the only module that knows the RPC
 * channel, the SSE route, and the Connection-result unwrapping.
 */
export class AaidClientTransport {
  private readonly connection: AaidClientConnection
  private readonly fetchFn: typeof fetch
  private readonly logger: AaidClientLogger | undefined

  constructor(options: AaidClientTransportOptions) {
    this.connection = options.connection
    this.fetchFn = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
    this.logger = options.logger
  }

  /**
   * Call one RPC action via
   * `connection.rpc.call(RPC_CHANNEL, action, { ...payload, action, requestId })`.
   *
   * `{ ok: true, value }` returns `value` when it is a valid protocol
   * response for `action` (action/requestId mismatch is `INTERNAL`); a
   * carrier failure carrying `details.response` returns that envelope
   * when valid, else a synthesized `rpcErr` (carrier `gateway/*` and
   * everything unpredictable → `INTERNAL`; the protocol has no
   * `ABORTED` code, so aborts are `INTERNAL` too, message-prefixed).
   * Never throws. Note: for `pending.answer` the payload's own
   * `requestId` is the interaction id — pass it in `payload`, not in
   * `options.requestId`, which would replace it on the wire.
   *
   * @param action - protocol action name (also the endpoint).
   * @param payload - the action's payload fields (no envelope fields).
   * @param options - optional caller abort signal and correlation id.
   */
  async call<A extends AaidAction>(
    action: A,
    payload: AaidRpcValue<A>,
    options?: { readonly signal?: AbortSignal; readonly requestId?: string },
  ): Promise<AaidRpcResponseFor<A>> {
    const requestId = options?.requestId
    const signal = options?.signal
    const body = { ...payload, action, ...(requestId === undefined ? {} : { requestId }) }
    try {
      const result = await this.connection.rpc.call(RPC_CHANNEL, action, body, signal)
      if (result.ok) return this.unwrap(action, result.value, requestId)
      return this.fromFailure(action, result.error, requestId, signal)
    } catch (error) {
      if (signal?.aborted === true || isAbortError(error)) {
        this.logger?.debug?.(`aaid rpc aborted: ${action}`)
        return rpcErr(action, AAID_ERROR_CODES.Internal, `aborted: ${action}`, requestId)
      }
      this.logger?.warn?.(`aaid rpc failed: ${action}`, error)
      return rpcErr(action, AAID_ERROR_CODES.Internal, messageOf(error) ?? 'internal error', requestId)
    }
  }

  /** Unwrap a successful carrier value into a validated protocol response. */
  private unwrap<A extends AaidAction>(
    action: A,
    value: unknown,
    requestId: string | undefined,
  ): AaidRpcResponseFor<A> {
    if (isAaidRpcResponse(value) && value.action === action
      && (value.requestId === undefined || requestId === undefined || value.requestId === requestId)) {
      return value as AaidRpcResponseFor<A>
    }
    this.logger?.warn?.(`aaid rpc malformed response for ${action}`)
    return rpcErr(action, AAID_ERROR_CODES.Internal, `malformed response for ${action}`, requestId)
  }

  /** Map a carrier failure onto a protocol response (embedded one wins). */
  private fromFailure<A extends AaidAction>(
    action: A,
    failure: AaidClientRpcFailure,
    requestId: string | undefined,
    signal: AbortSignal | undefined,
  ): AaidRpcResponseFor<A> {
    const embedded = embeddedResponse(failure)
    if (isAaidRpcResponse(embedded) && embedded.action === action) {
      return embedded as AaidRpcResponseFor<A>
    }
    this.logger?.warn?.(`aaid rpc carrier failure for ${action}: ${failure.code}`, failure)
    if (signal?.aborted === true || isAbortError(failure)) {
      return rpcErr(action, AAID_ERROR_CODES.Internal, `aborted: ${action}`, requestId)
    }
    const message = failure.message.length > 0 ? failure.message : `rpc failed for ${action}`
    return rpcErr(action, AAID_ERROR_CODES.Internal, message, requestId)
  }

  /**
   * Subscribe to the SSE stream (`API_SSE_PATH`, optional `?sessionId=`).
   * Reconnects with 1s→30s backoff, sending `Last-Event-ID` on every
   * attempt after the first frame; `: resync` comments and `seq` gaps
   * surface their frames and the store refetches via `*.get` RPC.
   */
  subscribe(options: AaidSubscribeOptions): AaidSubscription {
    return new AaidSseSubscription(this.fetchFn, options, this.logger)
  }
}

/** Lifecycle state of one SSE subscription. */
export type AaidSubscriptionState = 'connecting' | 'open' | 'reconnecting' | 'closed'

/** Options of {@link AaidClientTransport.subscribe}. */
export interface AaidSubscribeOptions {
  /** Restrict session-scoped frames to this Session (connection frames still arrive). */
  readonly sessionId?: string
  /** Replay cursor (`seq` of the last frame handled); sent as `Last-Event-ID`. */
  readonly lastEventId?: number
  /** Optional Host activation epoch sent so a restarted Host requests resync immediately. */
  readonly epoch?: number
  /** Caller abort signal; ends the loop without retries. */
  readonly signal?: AbortSignal
  /** Called once per valid frame (malformed frames are dropped). */
  readonly onFrame: (frame: AaidStreamFrame) => void
  /** Called immediately when the Host emits `: resync` (even with zero following frames). */
  readonly onResync?: () => void
  /** Called on every lifecycle transition. */
  readonly onState?: (state: AaidSubscriptionState) => void
}

/** Handle of one live SSE subscription. */
export interface AaidSubscription {
  /** Stop the loop and abort any in-flight fetch/read. Idempotent. */
  close(): void
  /** `seq`/`id` of the last valid frame received, for reconnect/resume. */
  readonly lastEventId: number | undefined
  /** Current lifecycle state. */
  readonly state: AaidSubscriptionState
}

/**
 * One SSE subscription: fetch → reader loop → incremental parser →
 * reconnect loop. State: `connecting` on subscribe, `open` once
 * headers arrive, `reconnecting` after any drop (before each retry,
 * backoff resetting on a successful open), `closed` on close/abort.
 */
class AaidSseSubscription implements AaidSubscription {
  private currentState: AaidSubscriptionState = 'connecting'
  private cursor: number | undefined
  private readonly controller = new AbortController()
  private closedFlag = false
  private reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  private readonly listener: (() => void) | undefined

  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly options: AaidSubscribeOptions,
    private readonly logger: AaidClientLogger | undefined,
  ) {
    this.cursor = saneCursor(options.lastEventId)
    if (options.signal !== undefined) {
      this.listener = (): void => { this.close() }
      options.signal.addEventListener('abort', this.listener, { once: true })
      if (options.signal.aborted) this.closedFlag = true
    }
    void this.run()
  }

  get lastEventId(): number | undefined {
    return this.cursor
  }

  get state(): AaidSubscriptionState {
    return this.currentState
  }

  /** Stop the loop: abort the fetch, cancel the reader, detach listeners. */
  close(): void {
    if (this.closedFlag && this.currentState === 'closed') return
    this.closedFlag = true
    this.controller.abort()
    void this.reader?.cancel().catch(() => {})
    this.reader = undefined
    if (this.options.signal !== undefined && this.listener !== undefined) {
      this.options.signal.removeEventListener('abort', this.listener)
    }
    this.setState('closed')
  }

  /** Transition + notify; a throwing listener never breaks the loop. */
  private setState(next: AaidSubscriptionState): void {
    if (this.currentState === next) return
    this.currentState = next
    try {
      this.options.onState?.(next)
    } catch (error) {
      this.logger?.warn?.('aaid sse onState listener threw', error)
    }
  }

  /** Deliver one valid frame; a throwing listener never breaks the loop. */
  private emit(frame: AaidStreamFrame): void {
    try {
      this.options.onFrame(frame)
    } catch (error) {
      this.logger?.warn?.('aaid sse onFrame listener threw', error)
    }
  }

  private get stopped(): boolean {
    return this.closedFlag || this.controller.signal.aborted || this.options.signal?.aborted === true
  }

  /** Reconnect loop: open → read to end → backoff → reopen, until closed. */
  private async run(): Promise<void> {
    if (this.stopped) { this.setState('closed'); return }
    let attempt = 0
    while (!this.stopped) {
      try {
        await this.openOnce()
        attempt = 0
      } catch (error) {
        if (this.stopped) break
        this.logger?.warn?.('aaid sse connection failed; reconnecting', error)
      }
      if (this.stopped) break
      this.setState('reconnecting')
      await sleep(backoffMs(attempt), this.controller.signal)
      attempt += 1
    }
    this.setState('closed')
  }

  /** Deliver one explicit `: resync` signal, clearing the stale cursor first. */
  private emitResync(): void {
    this.cursor = undefined
    try {
      this.options.onResync?.()
    } catch (error) {
      this.logger?.warn?.('aaid sse onResync listener threw', error)
    }
  }

  /** One fetch + read cycle. Resolves at stream end; throws on failure. */
  private async openOnce(): Promise<void> {
    const params: string[] = []
    if (this.options.sessionId !== undefined) params.push(`sessionId=${encodeURIComponent(this.options.sessionId)}`)
    if (this.options.epoch !== undefined) params.push(`epoch=${encodeURIComponent(String(this.options.epoch))}`)
    const query = params.length === 0 ? '' : `?${params.join('&')}`
    const headers: Record<string, string> = { accept: 'text/event-stream' }
    if (this.cursor !== undefined) headers['last-event-id'] = String(this.cursor)
    const response = await this.fetchFn(API_SSE_PATH + query, {
      headers,
      credentials: 'same-origin',
      signal: this.controller.signal,
    })
    if (!response.ok || response.body === null) {
      throw new Error(`aaid sse: HTTP ${response.status}`)
    }
    this.setState('open')
    const reader = response.body.getReader()
    this.reader = reader
    try {
      await this.readAll(reader)
    } finally {
      if (this.reader === reader) this.reader = undefined
      try { reader.releaseLock() } catch { /* already released */ }
    }
  }

  /** Read `reader` to EOF, decoding incrementally and dispatching events. */
  private async readAll(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder()
    const parser = new SseParser(this.logger, () => { this.emitResync() })
    for (;;) {
      if (this.closedFlag || this.controller.signal.aborted) return
      const { done, value } = await reader.read()
      if (done) {
        parser.push(decoder.decode())
        this.dispatch(parser.drain(true))
        return
      }
      if (value !== undefined) parser.push(decoder.decode(value, { stream: true }))
      this.dispatch(parser.drain(false))
    }
  }

  /** Advance the cursor and emit every valid frame of each event. */
  private dispatch(events: readonly ParsedSseEvent[]): void {
    for (const event of events) {
      if (event.id !== undefined) this.cursor = Math.max(this.cursor ?? -1, event.id)
      for (const frame of event.frames) {
        this.cursor = Math.max(this.cursor ?? -1, frame.seq)
        this.emit(frame)
      }
    }
  }
}

/** One dispatched SSE event: optional `id:` plus validated frames from `data:`. */
interface ParsedSseEvent {
  readonly id: number | undefined
  readonly frames: readonly AaidStreamFrame[]
}

/**
 * Incremental SSE parser. Buffers text across chunks (a line or a whole
 * `data:` payload may straddle reads), splits on lines tolerating
 * `\r\n`, accumulates `data:` lines, captures `id:`, ignores comments
 * (`: resync`, `: heartbeat`) and unknown fields, and dispatches on the
 * blank line. A payload failing JSON or {@link isAaidStreamFrame} is
 * dropped, never thrown into the reader loop.
 */
class SseParser {
  private buffer = ''
  private dataLines: string[] = []
  private eventId: number | undefined

  constructor(
    private readonly logger: AaidClientLogger | undefined,
    private readonly onResync?: () => void,
  ) {}

  /** Feed decoded text; may complete zero or more events. */
  push(text: string): void {
    this.buffer += text
  }

  /**
   * Take every complete event. With `flush`, a trailing complete-line
   * event at EOF is dispatched too (a mid-line tail is discarded).
   */
  drain(flush: boolean): ParsedSseEvent[] {
    const events: ParsedSseEvent[] = []
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (nl === -1) break
      let line = this.buffer.slice(0, nl)
      this.buffer = this.buffer.slice(nl + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      const event = this.line(line)
      if (event !== undefined) events.push(event)
    }
    if (flush) {
      if (this.buffer.length > 0) {
        let line = this.buffer
        this.buffer = ''
        if (line.endsWith('\r')) line = line.slice(0, -1)
        const event = this.line(line)
        if (event !== undefined) events.push(event)
      }
      const event = this.dispatchEvent()
      if (event !== undefined) events.push(event)
    }
    return events
  }

  /** Fold one line; returns the dispatched event on a blank line. */
  private line(raw: string): ParsedSseEvent | undefined {
    if (raw.length === 0) return this.dispatchEvent()
    if (raw.startsWith(':')) {
      const comment = raw.slice(1).trim()
      if (comment === 'resync') {
        this.logger?.debug?.('aaid sse resync requested by host')
        this.onResync?.()
      }
      return undefined
    }
    const colon = raw.indexOf(':')
    const field = colon === -1 ? raw : raw.slice(0, colon)
    let value = colon === -1 ? '' : raw.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') this.dataLines.push(value)
    else if (field === 'id') {
      const id = Number(value)
      if (Number.isSafeInteger(id) && id >= 0) this.eventId = id
    }
    // `event:`/`retry:` and unknown fields are ignored: framing is
    // blank-line + `data:` only. Unknown/invalid `id:` values are
    // ignored too; the frame still surfaces and the store resyncs.
    return undefined
  }

  /** Dispatch the accumulated event, validating the JSON payload. */
  private dispatchEvent(): ParsedSseEvent | undefined {
    if (this.dataLines.length === 0 && this.eventId === undefined) return undefined
    const id = this.eventId
    const frames: AaidStreamFrame[] = []
    if (this.dataLines.length > 0) {
      try {
        const parsed: unknown = JSON.parse(this.dataLines.join('\n'))
        if (isAaidStreamFrame(parsed)) frames.push(parsed)
      } catch {
        // Malformed `data:` (split/corrupt): dropped. The resulting
        // `seq` gap still reaches the store, which resyncs via RPC.
      }
    }
    this.dataLines = []
    this.eventId = undefined
    return { id, frames }
  }
}

/** Handler for one frame type. */
export type AaidFrameHandler<T extends AaidStreamType = AaidStreamType> = (
  frame: Extract<AaidStreamFrame, { readonly type: T }>,
) => void

/** Handler map keyed by frame type (all types optional). */
export type AaidFrameHandlers = {
  readonly [T in AaidStreamType]?: AaidFrameHandler<T>
}

/**
 * Tiny typed dispatch table: register a handler per frame `type`
 * (absent types are ignored), then `dispatch(frame)` from
 * `subscribe`'s `onFrame`. Handler errors are contained and logged.
 */
export class AaidFrameDispatcher {
  private readonly handlers: AaidFrameHandlers
  private readonly logger: AaidClientLogger | undefined

  constructor(options: { readonly logger?: AaidClientLogger }, handlers: AaidFrameHandlers) {
    this.logger = options.logger
    this.handlers = { ...handlers }
  }

  /** Register (or replace) the handler for one frame type. */
  on<T extends AaidStreamType>(type: T, handler: AaidFrameHandler<T>): void {
    ;(this.handlers as unknown as Record<string, unknown>)[type] = handler
  }

  /** Remove the handler for one frame type. */
  off(type: AaidStreamType): void {
    ;(this.handlers as unknown as Record<string, unknown>)[type] = undefined
  }

  /** Route one frame to its handler, if any; handler errors are contained. */
  dispatch(frame: AaidStreamFrame): void {
    const handler = this.handlers[frame.type] as AaidFrameHandler | undefined
    if (handler === undefined) return
    try {
      handler(frame)
    } catch (error) {
      this.logger?.warn?.(`aaid frame handler threw for ${frame.type}`, error)
    }
  }
}
