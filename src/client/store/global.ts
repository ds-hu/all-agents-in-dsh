/**
 * Connection-wide browser read model: status / catalog / connection state.
 *
 * One {@link AaidGlobalStore} per plugin mount (CLIENT-PLAN §4). It owns
 * exactly one global SSE subscription (`sessionId: undefined`) plus the
 * `status.get` / `catalog.get` refreshes, and publishes an immutable
 * {@link AaidGlobalState} snapshot through `subscribe`/`getSnapshot`
 * (`useSyncExternalStore`). Reconnect/backoff lives in the transport; this
 * store only refetches after a reconnect or a sequence gap, because either
 * may have missed frames.
 *
 * @module all-agents-in-dsh/client/store/global
 */

import {
  AAID_ERROR_CODES,
  AAID_STREAM_TYPES,
  isAaidStreamFrame,
  rpcErr,
  type AaidAction,
  type AaidRpcResponseFor,
  type AaidRpcValue,
  type AaidDaemonView,
  type AaidStatusView,
} from '../../shared/protocol.js'
import type { ConnectionState } from '../../shared/state-machines.js'
import {
  AaidFrameDispatcher,
  type AaidClientLogger,
  type AaidClientTransport,
  type AaidSubscription,
} from './transport.js'

/** Catalog slice: the `catalog.get` response value. */
export type AaidCatalogView = AaidRpcValue<'catalog.get'>

/** Immutable snapshot published by {@link AaidGlobalStore}. */
export interface AaidGlobalState {
  /** Latest full status projection, once any fetch/frame delivered one. */
  readonly status: AaidStatusView | undefined
  /** Latest catalog payload (`providers` + refresh stamps), once known. */
  readonly catalog: AaidCatalogView | undefined
  /** Daemon connection state, mirrored from status/connection frames. */
  readonly connection: ConnectionState | undefined
  /** Local Paseo daemon read model, once a probe delivered one. */
  readonly daemon: AaidDaemonView | undefined
  /** Last failure message (RPC error envelope or error banner), if any. */
  readonly lastError: string | undefined
  /** Whether a `refresh()` fetch is in flight. */
  readonly loading: boolean
}

/** Constructor options of {@link AaidGlobalStore}. */
export interface AaidGlobalStoreOptions {
  readonly logger?: AaidClientLogger
}

const INITIAL_STATE: AaidGlobalState = {
  status: undefined,
  catalog: undefined,
  connection: undefined,
  daemon: undefined,
  lastError: undefined,
  loading: false,
}

/** RPC name of each daemon control verb (literal map keeps the client typed). */
const DAEMON_ACTIONS = {
  start: 'daemon.start', stop: 'daemon.stop', restart: 'daemon.restart', reload: 'daemon.reload',
} as const

/** Non-empty message of a thrown value, when it has one. */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'internal error'
}

/**
 * Status/catalog/connection store for the settings page and banners.
 *
 * Lifecycle is owner-driven and idempotent: `start()` (once per plugin
 * mount) opens the subscription and fetches; `stop()` closes only this
 * store's subscription and invalidates in-flight fetches. Starting again
 * after `stop()` opens a fresh subscription.
 */
export class AaidGlobalStore {
  private state: AaidGlobalState = INITIAL_STATE
  private readonly listeners = new Set<() => void>()
  private readonly logger: AaidClientLogger | undefined
  private readonly dispatcher: AaidFrameDispatcher
  private subscription: AaidSubscription | undefined
  private started = false
  private stopped = false
  /** Owners that currently need the connection (AAID staging + settings). */
  private refs = 0
  private generation = 0
  private refreshInFlight: Promise<void> | undefined
  private lastSeq: number | undefined
  private sawReconnect = false

  constructor(
    private readonly transport: AaidClientTransport,
    options: AaidGlobalStoreOptions = {},
  ) {
    this.logger = options.logger
    this.dispatcher = new AaidFrameDispatcher({ logger: this.logger }, {
      [AAID_STREAM_TYPES.Ready]: (frame) => {
        this.applyStatus(frame.status)
        if (frame.catalog !== undefined) {
          this.applyCatalog(frame.catalog.providers, frame.catalog.refreshedAt)
        }
        if (frame.daemon !== undefined) this.commit({ daemon: frame.daemon })
      },
      [AAID_STREAM_TYPES.Daemon]: (frame) => {
        this.commit({ daemon: frame.daemon })
      },
      [AAID_STREAM_TYPES.Connection]: (frame) => {
        const status = this.state.status
        this.commit({
          connection: frame.connection,
          ...(status !== undefined
            ? { status: { ...status, connection: frame.connection, connected: frame.connected, error: frame.error } }
            : {}),
          lastError: frame.error ?? (frame.connected ? undefined : this.state.lastError),
        })
      },
      [AAID_STREAM_TYPES.Catalog]: (frame) => {
        this.applyCatalog(frame.providers, frame.refreshedAt)
      },
      [AAID_STREAM_TYPES.Banner]: (frame) => {
        if (frame.level === 'error') this.commit({ lastError: frame.message })
      },
      // Session-scoped frames, `log`, and anything else have no slice here;
      // they are ignored by absence from this table (see applyFrame).
    })
  }

  /** Subscribe to snapshot changes (`useSyncExternalStore` contract). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Read the current snapshot; stable identity between changes. */
  readonly getSnapshot = (): AaidGlobalState => this.state

  /**
   * Open the one global subscription and fetch status + catalog.
   * Idempotent: a second call while started changes nothing.
   */
  start(): void {
    if (this.started) return
    this.started = true
    this.stopped = false
    this.lastSeq = undefined
    this.sawReconnect = false
    const generation = ++this.generation
    this.subscription = this.transport.subscribe({
      onFrame: (frame) => {
        if (generation === this.generation) this.applyFrame(frame)
      },
      onState: (subscriptionState) => {
        if (generation !== this.generation) return
        if (subscriptionState === 'reconnecting') this.sawReconnect = true
        else if (subscriptionState === 'open' && this.sawReconnect) {
          // Frames may have been missed while down; refetch the snapshot.
          this.sawReconnect = false
          void this.refresh()
        }
      },
    })
    void this.refresh()
  }

  /**
   * Add one owner that needs the global connection. The first owner opens
   * the subscription; every later owner reuses it. Pair with {@link release}.
   */
  retain(): void {
    this.refs += 1
    if (this.refs === 1) this.start()
  }

  /**
   * Drop one owner. The last owner closes the subscription so a native
   * Session never leaves an idle `/api/aaid` stream open (REFACTOR_PLAN §七.1).
   */
  release(): void {
    if (this.refs === 0) return
    this.refs -= 1
    if (this.refs === 0) this.stop()
  }

  /** Close this store's subscription; no-op when already stopped. */
  stop(): void {
    if (this.stopped && !this.started) return
    this.started = false
    this.stopped = true
    this.generation += 1
    this.refreshInFlight = undefined
    this.subscription?.close()
    this.subscription = undefined
    this.commit({ loading: false })
  }

  /**
   * Refetch `status.get` + `catalog.get` (coalesced while in flight).
   * Never rejects; failures land in `lastError`. No-op after `stop()`
   * until the next `start()`.
   */
  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.refreshInFlight !== undefined) return this.refreshInFlight
    const generation = this.generation
    this.commit({ loading: true })
    const run = (async (): Promise<void> => {
      try {
        const [status, catalog] = await Promise.all([
          this.rpc('status.get', {}),
          this.rpc('catalog.get', {}),
        ])
        if (generation !== this.generation) return
        let error: string | undefined
        if (status.ok) this.applyStatus(status.value)
        else error = status.error
        if (catalog.ok) this.applyCatalog(catalog.value.providers, catalog.value.refreshedAt)
        else error ??= catalog.error
        this.commit({ loading: false, ...(error !== undefined ? { lastError: error } : {}) })
      } catch (error) {
        if (generation !== this.generation) return
        this.commit({ loading: false, lastError: messageOf(error) })
      } finally {
        if (generation === this.generation) this.refreshInFlight = undefined
      }
    })()
    this.refreshInFlight = run
    return run
  }

  /** Fetch the local daemon read model (`daemon.get`). Never rejects. */
  async refreshDaemon(): Promise<void> {
    const response = await this.rpc('daemon.get', {})
    if (response.ok) this.commit({ daemon: response.value })
    else this.commit({ lastError: response.error })
  }

  /**
   * Run one local daemon control verb and fold the new view into state.
   *
   * The returned view is authoritative even when the verb failed: it carries
   * the refusal reason and last action, and the panel renders both.
   *
   * @param action - one of the five daemon RPC actions.
   * @returns the RPC response, for the caller's inline error handling.
   */
  async daemonControl(action: 'start' | 'stop' | 'restart' | 'reload'): Promise<AaidRpcResponseFor<'daemon.start' | 'daemon.stop' | 'daemon.restart' | 'daemon.reload'>> {
    const name = DAEMON_ACTIONS[action]
    const response = await this.rpc(name, {})
    if (response.ok) this.commit({ daemon: response.value })
    else this.commit({ lastError: response.error })
    return response
  }

  /** Read the bounded daemon log tail (`daemon.logs`). */
  async daemonLogs(limit?: number): Promise<AaidRpcResponseFor<'daemon.logs'>> {
    return this.rpc('daemon.logs', limit === undefined ? {} : { limit })
  }

  /** Ask the daemon host to connect now; applies the returned status. */
  async connect(hostId?: string): Promise<AaidRpcResponseFor<'host.connect'>> {
    const response = await this.rpc('host.connect', hostId === undefined ? {} : { hostId })
    if (response.ok) this.applyStatus(response.value)
    else this.commit({ lastError: response.error })
    return response
  }

  /** Ask the daemon host to disconnect; applies the returned status. */
  async disconnect(hostId?: string): Promise<AaidRpcResponseFor<'host.disconnect'>> {
    const response = await this.rpc('host.disconnect', hostId === undefined ? {} : { hostId })
    if (response.ok) this.applyStatus(response.value)
    else this.commit({ lastError: response.error })
    return response
  }

  /**
   * Reduce one stream frame. Never throws: an invalid frame or a `seq`
   * gap/epoch reset triggers a `refresh()` resync; a duplicate `seq` is
   * dropped; unknown types are ignored by the dispatcher.
   */
  applyFrame(frame: unknown): void {
    try {
      if (!isAaidStreamFrame(frame)) {
        void this.refresh()
        return
      }
      const resync = this.trackSeq(frame.seq)
      if (resync === 'duplicate') return
      this.dispatcher.dispatch(frame)
      if (resync === 'refresh') void this.refresh()
    } catch (error) {
      this.logger?.warn?.('aaid global store: applyFrame failed', error)
    }
  }

  /** Fold a full status projection into the snapshot. */
  private applyStatus(status: AaidStatusView): void {
    this.commit({
      status,
      connection: status.connection,
      lastError: status.error,
    })
    if (status.providers !== undefined) {
      this.applyCatalog(status.providers, status.refreshedAt)
    }
  }

  /** Fold catalog providers into the catalog slice (and the status copy). */
  private applyCatalog(
    providers: AaidCatalogView['providers'],
    refreshedAt: number | undefined,
  ): void {
    const current = this.state.catalog
    if (current !== undefined && current.providers === providers && current.refreshedAt === refreshedAt) {
      return
    }
    const catalog: AaidCatalogView = refreshedAt === undefined
      ? { providers }
      : { providers, refreshedAt }
    const status = this.state.status
    this.commit({
      catalog,
      ...(status !== undefined && (status.providers !== providers || status.refreshedAt !== refreshedAt)
        ? { status: { ...status, providers, refreshedAt } }
        : {}),
    })
  }

  /**
   * Advance the sequence cursor. `'duplicate'` = already applied;
   * `'refresh'` = gap or new-stream epoch (caller resyncs after applying).
   */
  private trackSeq(seq: number): 'ok' | 'duplicate' | 'refresh' {
    const last = this.lastSeq
    this.lastSeq = seq
    if (last === undefined || seq === last + 1) return 'ok'
    if (seq === last) return 'duplicate'
    return 'refresh'
  }

  /**
   * One RPC call through the transport. The transport types its payload
   * parameter as the action's response value (`AaidRpcValue`); on the wire
   * it spreads the object verbatim, so request fields are cast through.
   * Never throws: a throwing transport becomes an `INTERNAL` envelope.
   */
  private async rpc<A extends AaidAction>(
    action: A,
    payload: Record<string, unknown>,
  ): Promise<AaidRpcResponseFor<A>> {
    try {
      return await this.transport.call(action, payload as unknown as AaidRpcValue<A>)
    } catch (error) {
      this.logger?.warn?.(`aaid global store: rpc threw for ${action}`, error)
      return rpcErr(action, AAID_ERROR_CODES.Internal, messageOf(error))
    }
  }

  /** Publish one immutable snapshot change; no-op when nothing changed. */
  private commit(patch: Partial<AaidGlobalState>): void {
    const current = this.state
    let changed = false
    for (const key of Object.keys(patch) as (keyof AaidGlobalState)[]) {
      if (!Object.is(current[key], patch[key])) { changed = true; break }
    }
    if (!changed) return
    this.state = { ...current, ...patch }
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A broken subscriber must not stop the others.
      }
    }
  }
}
