/**
 * One browser-side read model for the Host half's projection.
 *
 * Three surfaces need the same two projections — the session-header badge needs
 * one Session, the settings page needs the catalog, and both want to react to
 * changes without polling. They share this store: a single Server-Sent-Events
 * connection feeds an immutable snapshot, and components subscribe through
 * `useSyncExternalStore`.
 *
 * Ownership rules that matter here:
 * * The stream and the store are created once per plugin apply and disposed with
 *   the plugin (the caller wires {@link AaidClientStore.open}'s disposer into its
 *   Cordis effect), so a reload never leaves a second stream behind.
 * * Session lookups are demand-driven and cached three ways: a live projection,
 *   a positive "not AAID" answer, or an in-flight request. The badge mounts once
 *   per opened Session, so a cache miss is a single loopback GET.
 *
 * @module all-agents-in-dsh/client/store
 */

import type { AaidActionResult } from './api.js'
import { type AaidAction, EVENTS_ROUTE, requestAction, requestSession, requestStatus, parseSession, parseStatus } from './api.js'
import type { AaidSessionView, AaidStatusView } from '../shared/api.js'
import type { AaidSessionControlView } from '../shared/control.js'

/** Connection state of the browser's event stream. */
export type AaidStreamState = 'connecting' | 'live' | 'offline'

/** Immutable read model; a new object is published on every accepted change. */
export interface AaidClientSnapshot {
  /** Latest catalog + connection projection, once anything arrived. */
  readonly status: AaidStatusView | undefined
  /** Sessions proven to run under the AAID preset, keyed by Session identity. */
  readonly sessions: ReadonlyMap<string, AaidSessionView>
  /** Sessions the Host positively reported as not AAID; never re-fetched. */
  readonly absent: ReadonlySet<string>
  /** Whether the event stream is connected (SSE reconnects on its own). */
  readonly stream: AaidStreamState
}

/** Whether an SSE frame is a plain object we can probe. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read a string field from a frame. */
function stringField(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' ? value : undefined
}

/** Remove one entry from a set, returning the same set when it is absent. */
function without(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (!set.has(key)) return set
  const next = new Set(set)
  next.delete(key)
  return next
}

/** How long a "not an AAID Session" answer is trusted before asking again. */
const ABSENT_RETRY_MS = 1_500

/** Wait before one retry; a transient loopback failure is usually a reload race. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/**
 * Subscribable projection store shared by every AAID surface in the page.
 *
 * Instances are created by the plugin entry and passed down as plain props (the
 * store is not a Cordis service: exactly one plugin owns it, and components need
 * no service lookup).
 */
export class AaidClientStore {
  private current: AaidClientSnapshot = {
    status: undefined,
    sessions: new Map(),
    absent: new Set(),
    stream: 'connecting',
  }

  private readonly listeners = new Set<() => void>()
  private readonly sessionLoads = new Map<string, Promise<void>>()
  private source: EventSource | undefined
  private closed = false
  private statusRequested = false
  /** When each Session last answered "not AAID", for {@link ABSENT_RETRY_MS}. */
  private readonly absentAt = new Map<string, number>()

  /** Subscribe to snapshot changes (`useSyncExternalStore` contract). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Read the current snapshot (`useSyncExternalStore` contract). */
  readonly getSnapshot = (): AaidClientSnapshot => this.current

  /**
   * Open the event stream.
   *
   * Idempotent; the returned disposer closes the stream and stops publishing.
   * When the environment has no `EventSource` the store falls back to a single
   * status fetch so the settings page still renders.
   *
   * @returns the disposer for the Cordis effect that owns this store.
   */
  open(): () => void {
    if (this.closed) return () => {}
    if (this.source !== undefined) return () => { this.close() }
    if (typeof EventSource === 'undefined') {
      this.commit({ stream: 'offline' })
      this.ensureStatus()
      return () => { this.close() }
    }
    const source = new EventSource(EVENTS_ROUTE)
    this.source = source
    source.onopen = () => { this.commit({ stream: 'live' }) }
    source.onmessage = (event: MessageEvent<string>) => { this.handleFrame(event.data) }
    source.onerror = () => {
      const state = source.readyState === EventSource.CLOSED ? 'offline' : 'connecting'
      this.commit({ stream: state })
    }
    this.ensureStatus()
    return () => { this.close() }
  }

  /** Close the stream and release listeners. */
  close(): void {
    this.closed = true
    this.source?.close()
    this.source = undefined
    this.listeners.clear()
  }

  /**
   * Read one Session's projection.
   *
   * @param sessionId - DSH Session identity.
   * @returns the projection, or undefined when unknown or not AAID.
   */
  session(sessionId: string): AaidSessionView | undefined {
    return this.current.sessions.get(sessionId)
  }

  /**
   * Find the catalog entry of one agent kind.
   *
   * @param kind - Paseo provider id (`codex`, `claude`, …).
   * @returns the entry, or undefined before the first catalog arrives.
   */
  agent(kind: string): AaidStatusView['agents'][number] | undefined {
    return this.current.status?.agents.find(agent => agent.kind === kind)
  }

  /**
   * Resolve an agent kind to its display name.
   *
   * The badge must not depend on the catalog having loaded: it falls back to the
   * raw kind so the row still says which agent is driving the Session.
   *
   * @param kind - Paseo provider id.
   * @returns the display label.
   */
  agentLabel(kind: string): string {
    return this.agent(kind)?.label ?? kind
  }

  /**
   * Fetch the status projection once (no-op after the first success).
   *
   * The SSE snapshot already carries it; this covers the window before the
   * stream's first frame and the no-`EventSource` fallback.
   */
  ensureStatus(): void {
    if (this.closed || this.statusRequested) return
    this.statusRequested = true
    void requestStatus().then((status) => {
      if (this.closed) return
      if (status === undefined) {
        // Transient failure: allow a later mount to ask again.
        this.statusRequested = false
        return
      }
      if (this.current.status === undefined) this.commit({ status })
    })
  }

  /**
   * Force a fresh status fetch (settings refresh, or a stream that stays down).
   *
   * @returns the fetched projection, or undefined on failure.
   */
  async reloadStatus(): Promise<AaidStatusView | undefined> {
    const status = await requestStatus()
    if (status !== undefined && !this.closed) this.commit({ status })
    return status
  }

  /**
   * Make sure one Session's projection is known.
   *
   * Cheap to call from every render: hits the live cache, the negative cache, or
   * the in-flight table before touching the network.
   *
   * @param sessionId - DSH Session identity.
   */
  ensureSession(sessionId: string): void {
    if (this.closed) return
    if (this.current.sessions.has(sessionId)) return
    if (this.current.absent.has(sessionId)) {
      // A negative answer is a fact about the Session RIGHT NOW, not forever: a
      // blank Session becomes an AAID one the moment its preset is picked, and the
      // composer that asked a second earlier must not keep rendering the shipped
      // branch for the rest of the page's life. Ask again after a short quiet
      // period instead of on every render.
      const asked = this.absentAt.get(sessionId) ?? 0
      if (Date.now() - asked < ABSENT_RETRY_MS) return
    }
    if (this.sessionLoads.has(sessionId)) return
    const load = this.loadSession(sessionId).finally(() => { this.sessionLoads.delete(sessionId) })
    this.sessionLoads.set(sessionId, load)
  }

  /** Push a status projection obtained elsewhere (settings refresh). */
  publishStatus(status: AaidStatusView): void {
    this.commit({ status })
  }

  /**
   * One Session's control projection (what the composer seats render).
   *
   * @param sessionId - DSH Session identity.
   * @returns the last projected control state, or undefined before it arrived.
   */
  control(sessionId: string): AaidSessionControlView | undefined {
    return this.current.sessions.get(sessionId)?.control
  }

  /**
   * Send one control action to the Host.
   *
   * Every seat, dock and card funnels through here so a failure is handled the
   * same way everywhere: the Host answers a readable code, and the caller decides
   * whether to toast it or to let the projection carry the error.
   *
   * @param name - action name (`setModel`, `queueWithdraw`, …).
   * @param body - action body, always carrying `sessionId`.
   * @returns the Host's outcome.
   */
  async act(name: AaidAction, body: Record<string, unknown>): Promise<AaidActionResult> {
    return requestAction(name, body)
  }

  /** Ask the Host to refresh its catalog and reconnect state. */
  async refresh(): Promise<AaidActionResult> {
    return requestAction('refresh')
  }

  /** Ask the Host to connect to the daemon now. */
  async connect(): Promise<AaidActionResult> {
    return requestAction('connect')
  }

  /** Ask the Host to drop the daemon connection. */
  async disconnect(): Promise<AaidActionResult> {
    return requestAction('disconnect')
  }

  /**
   * Cancel the external turn of one Session.
   *
   * @param sessionId - DSH Session identity.
   * @returns the Host's outcome.
   */
  async cancel(sessionId: string): Promise<AaidActionResult> {
    return requestAction('cancel', { sessionId })
  }

  /** Apply one SSE frame. Unknown or malformed frames are ignored. */
  private handleFrame(raw: string): void {
    if (this.closed) return
    let frame: unknown
    try {
      frame = JSON.parse(raw) as unknown
    } catch {
      return
    }
    if (!isRecord(frame)) return
    const type = stringField(frame, 'type')
    if (type === 'snapshot') {
      const status = parseStatus(frame['status'])
      if (status !== undefined) this.commit({ status })
      return
    }
    if (type === 'status') {
      const status = parseStatus(frame['payload'])
      if (status !== undefined) this.commit({ status })
      return
    }
    if (type === 'session') {
      const session = parseSession(frame['payload'])
      if (session !== undefined) this.putSession(session)
    }
  }

  /** Ask the Host for one Session projection, retrying a transport failure once. */
  private async loadSession(sessionId: string): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await requestSession(sessionId)
      if (this.closed) return
      if (result === 'absent') {
        this.markAbsent(sessionId)
        return
      }
      if (result !== undefined) {
        this.putSession(result)
        return
      }
      if (attempt === 0) await delay(1_000)
    }
  }

  /** Upsert one live projection and clear any stale negative answer. */
  private putSession(view: AaidSessionView): void {
    const sessions = new Map(this.current.sessions)
    sessions.set(view.sessionId, view)
    this.commit({ sessions, absent: without(this.current.absent, view.sessionId) })
  }

  /** Remember a Session that runs outside the AAID preset. */
  private markAbsent(sessionId: string): void {
    this.absentAt.set(sessionId, Date.now())
    if (this.current.absent.has(sessionId)) return
    const sessions = new Map(this.current.sessions)
    sessions.delete(sessionId)
    const absent = new Set(this.current.absent)
    absent.add(sessionId)
    this.commit({ sessions, absent })
  }

  /** Publish one immutable snapshot change. */
  private commit(patch: Partial<AaidClientSnapshot>): void {
    if (this.closed) return
    this.current = { ...this.current, ...patch }
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A broken subscriber must not stop the others.
      }
    }
  }
}
