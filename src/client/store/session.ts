/**
 * One Session's browser read model: view, queue, background work,
 * sub-agents, usage, and the pending interaction the agent is blocked on.
 *
 * One {@link AaidSessionStore} per AAID Session id (CLIENT-PLAN §4); the
 * React hook owns creation/disposal and ref-counting decides ownership, so
 * `detach()` only closes this store's own scoped subscription. Full
 * `session.get` responses replace the view; SSE frames patch one slice.
 * A `resync` (protocol `: resync` comment / sequence gap / invalid frame)
 * surfaces here as an invalid or out-of-sequence frame and triggers a
 * refetch. Reconnect/backoff lives in the transport — no timers here.
 *
 * @module all-agents-in-dsh/client/store/session
 */

import {
  AAID_ERROR_CODES,
  AAID_STREAM_TYPES,
  isAaidStreamFrame,
  rpcErr,
  type AaidAction,
  type AaidBackgroundItemView,
  type AaidDraftPicks,
  type AaidPendingView,
  type AaidQueueRowView,
  type AaidRpcResponseFor,
  type AaidRpcValue,
  type AaidSessionView,
  type AaidStreamFrame,
  type AaidSubagentRowView,
  type AaidUsageView,
} from '../../shared/protocol.js'
import {
  AaidFrameDispatcher,
  type AaidClientLogger,
  type AaidClientTransport,
  type AaidSubscription,
} from './transport.js'

/** Lifecycle phase of the Session read model. */
export type AaidSessionPhase = 'idle' | 'loading' | 'ready' | 'error'

/** Immutable snapshot published by {@link AaidSessionStore}. */
export interface AaidSessionState {
  /** Latest full Session view (full replace on `session.get`/action replies). */
  readonly view: AaidSessionView | undefined
  /** `idle` before attach, `loading` during the first fetch, then settled. */
  readonly phase: AaidSessionPhase
  /** Interaction the agent is blocked on (`null` when none/cleared). */
  readonly pendingInteractions: AaidPendingView | null
  /** Queue rows waiting for this agent (sent whole by frames). */
  readonly queue: readonly AaidQueueRowView[]
  /** Background work the agent reports running. */
  readonly background: readonly AaidBackgroundItemView[]
  /** Sub-agent rows mirrored for this Session. */
  readonly subagents: readonly AaidSubagentRowView[]
  /** Usage of the last completed turn, once reported. */
  readonly usage: AaidUsageView | undefined
  /** Last failure message (error envelope / patch `error` / error banner). */
  readonly error: string | undefined
}

/** Constructor options of {@link AaidSessionStore}. */
export interface AaidSessionStoreOptions {
  readonly logger?: AaidClientLogger
}

/** Empty queue slice shared by every fresh snapshot (stable identity). */
const EMPTY_QUEUE: readonly AaidQueueRowView[] = []
/** Empty background slice shared by every fresh snapshot. */
const EMPTY_BACKGROUND: readonly AaidBackgroundItemView[] = []
/** Empty sub-agent slice shared by every fresh snapshot. */
const EMPTY_SUBAGENTS: readonly AaidSubagentRowView[] = []

const MAX_FRAME_BUFFER = 64
const REFRESH_RETRY_BASE_MS = 1_000
const REFRESH_RETRY_MAX_MS = 30_000

const INITIAL_STATE: AaidSessionState = {
  view: undefined,
  phase: 'idle',
  pendingInteractions: null,
  queue: EMPTY_QUEUE,
  background: EMPTY_BACKGROUND,
  subagents: EMPTY_SUBAGENTS,
  usage: undefined,
  error: undefined,
}

/** Non-empty message of a thrown value, when it has one. */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'internal error'
}

/** True when `value` is a non-array object (untrusted JSON record). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Per-Session read model + action wrappers.
 *
 * `attach(sessionId)` is single-flight: it fetches `session.get` once and
 * opens the scoped SSE subscription; re-attaching the same id is a no-op,
 * attaching a different id swaps the subscription (state resets). Action
 * wrappers update the view optimistically only where the wire reply is a
 * full view and the change is reversible by reconcile — queue withdraw by
 * row id, background stop by row id — and every successful reply that
 * carries a `session` replaces it wholesale. Failures roll back the
 * optimistic slice and record `error`.
 */
export class AaidSessionStore {
  private state: AaidSessionState = INITIAL_STATE
  private readonly listeners = new Set<() => void>()
  private readonly logger: AaidClientLogger | undefined
  private readonly dispatcher: AaidFrameDispatcher
  private subscription: AaidSubscription | undefined
  private sessionId: string | undefined
  private generation = 0
  private loadInFlight: Promise<void> | undefined
  private sawReconnect = false
  private lastSeq: number | undefined
  private currentEpoch: number | undefined
  private currentRevision: number | undefined
  private bootstrapping = false
  private bufferedFrames: AaidStreamFrame[] = []
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryAttempt = 0
  private pendingResync = false

  constructor(
    private readonly transport: AaidClientTransport,
    options: AaidSessionStoreOptions = {},
  ) {
    this.logger = options.logger
    this.dispatcher = new AaidFrameDispatcher({ logger: this.logger }, {
      [AAID_STREAM_TYPES.SessionPatch]: (frame) => { this.applyPatch(frame.sessionId, frame.patch) },
      [AAID_STREAM_TYPES.Pending]: (frame) => {
        if (frame.sessionId !== this.sessionId) return
        const view = this.state.view
        this.commit({
          pendingInteractions: frame.pending,
          ...(view !== undefined && view.pending !== frame.pending
            ? { view: { ...view, pending: frame.pending } }
            : {}),
        })
      },
      [AAID_STREAM_TYPES.Queue]: (frame) => {
        if (frame.sessionId !== this.sessionId) return
        const view = this.state.view
        this.commit({
          queue: frame.queue,
          ...(view !== undefined && (view.queue !== frame.queue || view.queueHeld !== frame.held)
            ? { view: { ...view, queue: frame.queue, queueHeld: frame.held } }
            : {}),
        })
      },
      [AAID_STREAM_TYPES.Background]: (frame) => {
        if (frame.sessionId !== this.sessionId) return
        const view = this.state.view
        this.commit({
          background: frame.background,
          ...(view !== undefined && view.background !== frame.background
            ? { view: { ...view, background: frame.background } }
            : {}),
        })
      },
      [AAID_STREAM_TYPES.Subagents]: (frame) => {
        if (frame.sessionId !== this.sessionId) return
        const view = this.state.view
        this.commit({
          subagents: frame.subagents,
          ...(view !== undefined && view.subagents !== frame.subagents
            ? { view: { ...view, subagents: frame.subagents } }
            : {}),
        })
      },
      [AAID_STREAM_TYPES.Usage]: (frame) => {
        if (frame.sessionId !== this.sessionId) return
        const view = this.state.view
        this.commit({
          usage: frame.usage,
          ...(view !== undefined && view.usage !== frame.usage
            ? { view: { ...view, usage: frame.usage } }
            : {}),
        })
      },
      [AAID_STREAM_TYPES.Banner]: (frame) => {
        if (frame.level === 'error') this.commit({ error: frame.message })
      },
      // `ready`/`connection`/`catalog`/`log` have no slice here; the global
      // store owns them. Absence from this table = ignored by the dispatcher.
    })
  }

  /** Subscribe to snapshot changes (`useSyncExternalStore` contract). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Read the current snapshot; stable identity between changes. */
  readonly getSnapshot = (): AaidSessionState => this.state

  /** The Session id this store is attached to, when any. */
  get attachedSessionId(): string | undefined {
    return this.sessionId
  }

  /**
   * Attach to one Session: fetch `session.get` once and open the scoped
   * subscription. Idempotent for the same id; a different id closes the
   * previous subscription and resets the snapshot.
   */
  attach(sessionId: string): void {
    if (this.sessionId === sessionId && this.subscription !== undefined) return
    this.subscription?.close()
    this.subscription = undefined
    this.clearRetry()
    this.loadInFlight = undefined
    this.sawReconnect = false
    this.lastSeq = undefined
    this.currentEpoch = undefined
    this.currentRevision = undefined
    this.bootstrapping = true
    this.bufferedFrames = []
    this.pendingResync = false
    this.retryAttempt = 0
    this.sessionId = sessionId
    const generation = ++this.generation
    this.state = { ...INITIAL_STATE, phase: 'loading', queue: EMPTY_QUEUE, background: EMPTY_BACKGROUND, subagents: EMPTY_SUBAGENTS }
    this.publish()
    // Subscribe and buffer BEFORE requesting the initial snapshot so zero frames are lost in between.
    this.subscription = this.transport.subscribe({
      sessionId,
      onFrame: (frame) => {
        if (generation === this.generation) this.applyFrame(frame)
      },
      onResync: () => {
        if (generation !== this.generation || this.sessionId !== sessionId) return
        this.lastSeq = undefined
        this.scheduleResync()
      },
      onState: (subscriptionState) => {
        if (generation !== this.generation || this.sessionId === undefined) return
        if (subscriptionState === 'reconnecting') this.sawReconnect = true
        else if (subscriptionState === 'open' && this.sawReconnect) {
          this.sawReconnect = false
          this.scheduleResync()
        }
      },
    })
    void this.refresh()
  }

  /** Close only this store's subscription, cancel retry timers, and drop its Session state. */
  detach(): void {
    if (this.sessionId === undefined && this.subscription === undefined) return
    this.generation += 1
    this.sessionId = undefined
    this.clearRetry()
    this.subscription?.close()
    this.subscription = undefined
    this.loadInFlight = undefined
    this.sawReconnect = false
    this.lastSeq = undefined
    this.currentEpoch = undefined
    this.currentRevision = undefined
    this.bootstrapping = false
    this.bufferedFrames = []
    this.pendingResync = false
    this.retryAttempt = 0
    this.state = INITIAL_STATE
    this.publish()
  }

  /**
   * Refetch `session.get` (single-flight). Never rejects; failures set
   * `phase: 'error'` (first load) or keep the last view plus `error`.
   * No-op while detached.
   */
  refresh(): Promise<void> {
    const sessionId = this.sessionId
    if (sessionId === undefined) return Promise.resolve()
    if (this.loadInFlight !== undefined) {
      this.pendingResync = true
      return this.loadInFlight
    }
    this.clearRetry()
    const generation = this.generation
    const firstLoad = this.state.view === undefined
    if (firstLoad) this.commit({ phase: 'loading' })
    const run = (async (): Promise<void> => {
      try {
        const response = await this.rpc('session.get', { sessionId })
        if (generation !== this.generation || this.sessionId !== sessionId) return
        if (response.ok) {
          this.retryAttempt = 0
          this.applyView(response.value.session)
          this.bootstrapping = false
          this.drainBuffer()
          if (response.value.session.sliceStatus === undefined) {
            this.refreshSlices(generation)
          }
        }
        else {
          this.bootstrapping = false
          this.commit({
            error: response.error,
            ...(firstLoad ? { phase: 'error' as const } : {}),
          })
        }
      } catch (error) {
        if (generation !== this.generation || this.sessionId !== sessionId) return
        this.bootstrapping = false
        this.commit({
          error: messageOf(error),
          ...(firstLoad ? { phase: 'error' as const } : {}),
        })
        this.scheduleRetry(generation)
      } finally {
        if (generation === this.generation) {
          this.loadInFlight = undefined
          if (this.pendingResync) {
            this.pendingResync = false
            void this.refresh()
          }
        }
      }
    })()
    this.loadInFlight = run
    return run
  }

  /**
   * Reduce one stream frame. Uses `(epoch, revision)` when provided so
   * filtered global `seq` gaps never trigger false resyncs; falls back to
   * legacy `seq` tracking for older Hosts without `revision`.
   */
  applyFrame(frame: unknown): void {
    try {
      if (!isAaidStreamFrame(frame)) {
        this.scheduleResync()
        return
      }
      if (this.sessionId === undefined) return
      const scoped = 'sessionId' in frame ? frame.sessionId : undefined
      if (scoped !== undefined && scoped !== this.sessionId) return

      const hasVersion = frame.epoch !== undefined || frame.revision !== undefined
      if (hasVersion && scoped !== undefined && frame.revision !== undefined) {
        if (this.currentEpoch !== undefined && frame.epoch !== undefined) {
          if (frame.epoch < this.currentEpoch) return
          if (frame.epoch > this.currentEpoch) {
            // Host restarted: accept new epoch, drop old revision cursor, resync snapshot.
            this.currentEpoch = frame.epoch
            this.currentRevision = undefined
            this.bufferedFrames = []
            this.lastSeq = undefined
            this.bufferFrame(frame)
            this.scheduleResync()
            return
          }
        }
        if (this.bootstrapping) {
          this.bufferFrame(frame)
          return
        }
        if (this.currentRevision !== undefined) {
          if (frame.revision <= this.currentRevision) return
          if (frame.revision > this.currentRevision + 1) {
            this.bufferFrame(frame)
            this.scheduleResync()
            return
          }
        }
        if (frame.epoch !== undefined) this.currentEpoch = frame.epoch
        this.currentRevision = frame.revision
        this.dispatcher.dispatch(frame)
        this.syncViewVersion(frame.epoch, frame.revision)
        return
      }
      if (frame.epoch !== undefined && this.currentEpoch !== undefined && frame.epoch < this.currentEpoch) return
      if (frame.epoch !== undefined && this.currentEpoch !== undefined && frame.epoch > this.currentEpoch) {
        this.currentEpoch = frame.epoch
        this.currentRevision = undefined
        this.bufferedFrames = []
        this.lastSeq = undefined
        this.scheduleResync()
      }
      const resync = this.trackSeq(frame.seq)
      if (resync === 'duplicate') return
      this.dispatcher.dispatch(frame)
      if (resync === 'refresh') this.scheduleResync()
    } catch (error) {
      this.logger?.warn?.('aaid session store: applyFrame failed', error)
    }
  }

  // ---- Action wrappers (only protocol actions; replies reconcile) ------

  /** Persist draft picks (provider/model/…) made before the first prompt. */
  async setDraftPicks(picks: AaidDraftPicks): Promise<AaidRpcResponseFor<'session.draftPicks'>> {
    const detached = this.detached('session.draftPicks')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('session.draftPicks')
    const response = await this.rpc('session.draftPicks', { sessionId, picks })
    return this.reconcile(response)
  }

  /** Switch the bound model (and optionally its thinking level). */
  async setModel(modelId: string, thinkingOptionId?: string | null): Promise<AaidRpcResponseFor<'session.setModel'>> {
    const detached = this.detached('session.setModel')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('session.setModel')
    const response = await this.rpc(
      'session.setModel',
      thinkingOptionId === undefined ? { sessionId, modelId } : { sessionId, modelId, thinkingOptionId },
    )
    return this.reconcile(response)
  }

  /**
   * Hand this Session to another provider. A started Session applies the
   * handoff with its next prompt; a blank one only records the pick.
   */
  async switchProvider(providerId: string, cancel = false): Promise<AaidRpcResponseFor<'session.switchProvider'>> {
    const detached = this.detached('session.switchProvider')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('session.switchProvider')
    const response = await this.rpc('session.switchProvider', { sessionId, providerId, cancel })
    return this.reconcile(response)
  }

  /** Switch the thinking level (`null` clears it). */
  async setThinking(thinkingOptionId: string | null): Promise<AaidRpcResponseFor<'session.setThinking'>> {
    const detached = this.detached('session.setThinking')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('session.setThinking')
    return this.reconcile(await this.rpc('session.setThinking', { sessionId, thinkingOptionId }))
  }

  /** Switch the provider mode (`null` clears it). */
  async setMode(modeId: string | null): Promise<AaidRpcResponseFor<'session.setMode'>> {
    const detached = this.detached('session.setMode')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('session.setMode')
    return this.reconcile(await this.rpc('session.setMode', { sessionId, modeId }))
  }

  /** Set one provider feature control (`toggle`/`select` value). */
  async setOption(controlId: string, value: boolean | string | null): Promise<AaidRpcResponseFor<'session.setOption'>> {
    const detached = this.detached('session.setOption')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('session.setOption')
    return this.reconcile(await this.rpc('session.setOption', { sessionId, controlId, value }))
  }

  /** Cancel the running turn; the reply's full view reconciles. */
  async cancelTurn(): Promise<AaidRpcResponseFor<'turn.cancel'>> {
    const detached = this.detached('turn.cancel')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('turn.cancel')
    const response = await this.rpc('turn.cancel', { sessionId })
    if (response.ok) this.applyView(response.value.session)
    else this.commit({ error: response.error })
    return response
  }

  /** Refetch the queue slice (`queue.get`); updates `queue` + view copy. */
  async refreshQueue(): Promise<AaidRpcResponseFor<'queue.get'>> {
    const detached = this.detached('queue.get')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('queue.get')
    const response = await this.rpc('queue.get', { sessionId })
    if (response.ok) this.applyQueueSlice(response.value.queue, response.value.held)
    else this.commit({ error: response.error })
    return response
  }

  /** Withdraw one queued prompt; relies on live refresh on failure so stale arrays never resurrect executed items. */
  async queueWithdraw(queueItemId: string): Promise<AaidRpcResponseFor<'queue.withdraw'>> {
    const detached = this.detached('queue.withdraw')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('queue.withdraw')
    const response = await this.rpc('queue.withdraw', { sessionId, queueItemId })
    if (response.ok) this.applyQueueSlice(response.value.queue, response.value.held)
    else {
      this.commit({ error: response.error })
      void this.refreshQueue()
    }
    return response
  }

  /**
   * Promote one queued prompt (`steer` by default, or explicit `interrupt`).
   * On failure, refreshes the live queue instead of trusting a stale array.
   */
  async queuePromote(queueItemId: string, behavior?: 'steer' | 'interrupt'): Promise<AaidRpcResponseFor<'queue.promote'>> {
    const detached = this.detached('queue.promote')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('queue.promote')
    const response = await this.rpc(
      'queue.promote',
      behavior === undefined ? { sessionId, queueItemId } : { sessionId, queueItemId, behavior },
    )
    if (response.ok) this.applyQueueSlice(response.value.queue, response.value.held)
    else {
      this.commit({ error: response.error })
      void this.refreshQueue()
    }
    return response
  }

  /** Refetch the background slice (`background.get`). */
  async refreshBackground(): Promise<AaidRpcResponseFor<'background.get'>> {
    const detached = this.detached('background.get')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('background.get')
    const response = await this.rpc('background.get', { sessionId })
    if (response.ok) this.applyBackgroundSlice(response.value.background)
    else this.commit({ error: response.error })
    return response
  }

  /** Stop one background item; optimistic removal, rolled back on failure. */
  async backgroundStop(backgroundItemId: string): Promise<AaidRpcResponseFor<'background.stop'>> {
    const detached = this.detached('background.stop')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('background.stop')
    const previous = this.state.background
    this.applyBackgroundSlice(previous.filter((item) => item.id !== backgroundItemId))
    const response = await this.rpc('background.stop', { sessionId, backgroundItemId })
    if (response.ok) this.applyBackgroundSlice(response.value.background)
    else {
      this.applyBackgroundSlice(previous)
      this.commit({ error: response.error })
    }
    return response
  }

  /** Refetch the sub-agent slice (`subagents.get`). */
  async refreshSubagents(): Promise<AaidRpcResponseFor<'subagents.get'>> {
    const detached = this.detached('subagents.get')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('subagents.get')
    const response = await this.rpc('subagents.get', { sessionId })
    if (response.ok) this.applySubagentsSlice(response.value.subagents)
    else this.commit({ error: response.error })
    return response
  }

  /** Detach one sub-agent (stop mirroring/blocking on it). */
  async subagentDetach(subagentId: string): Promise<AaidRpcResponseFor<'subagents.detach'>> {
    const detached = this.detached('subagents.detach')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('subagents.detach')
    const response = await this.rpc('subagents.detach', { sessionId, subagentId })
    if (response.ok) this.applySubagentsSlice(response.value.subagents)
    else this.commit({ error: response.error })
    return response
  }

  /** Archive one sub-agent row (hides it from the footer). */
  async subagentArchive(subagentId: string): Promise<AaidRpcResponseFor<'subagents.archive'>> {
    const detached = this.detached('subagents.archive')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('subagents.archive')
    const response = await this.rpc('subagents.archive', { sessionId, subagentId })
    if (response.ok) this.applySubagentsSlice(response.value.subagents)
    else this.commit({ error: response.error })
    return response
  }

  /** Restore one archived provider subagent (`subagents.unarchive`). */
  async subagentUnarchive(subagentId: string): Promise<AaidRpcResponseFor<'subagents.unarchive'>> {
    const detached = this.detached('subagents.unarchive')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('subagents.unarchive')
    const response = await this.rpc('subagents.unarchive', { sessionId, subagentId })
    if (response.ok) this.applySubagentsSlice(response.value.subagents)
    else this.commit({ error: response.error })
    return response
  }

  /**
   * Answer the pending interaction. Optimistically clears the card only
   * when the answered `requestId` matches the pending one (a single stray
   * frame can restore it); the reply's full view reconciles.
   */
  async answerInteraction(
    requestId: string,
    optionId: string,
    extra?: { readonly text?: string; readonly selections?: Readonly<Record<string, readonly string[]>> },
  ): Promise<AaidRpcResponseFor<'pending.answer'>> {
    const detached = this.detached('pending.answer')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('pending.answer')
    const previous = this.state.pendingInteractions
    const optimistic = previous !== null && previous.requestId === requestId
    if (optimistic) this.commit({ pendingInteractions: null })
    const payload: Record<string, unknown> = { sessionId, requestId, optionId }
    if (extra?.text !== undefined) payload['text'] = extra.text
    if (extra?.selections !== undefined) payload['selections'] = extra.selections
    const response = await this.rpc('pending.answer', payload)
    if (response.ok) this.applyView(response.value.session)
    else {
      if (optimistic) this.commit({ pendingInteractions: previous })
      this.commit({ error: response.error })
    }
    return response
  }

  /** Rewind the conversation/files to a turn boundary; reply view reconciles. */
  async applyRewind(turn: number, scope?: 'conversation' | 'files' | 'both'): Promise<AaidRpcResponseFor<'rewind.apply'>> {
    const detached = this.detached('rewind.apply')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('rewind.apply')
    const response = await this.rpc(
      'rewind.apply',
      scope === undefined ? { sessionId, turn } : { sessionId, turn, scope },
    )
    return this.reconcile(response)
  }

  /** Fork a new Session from a turn boundary; returns the new Session id. */
  async forkContext(turn: number): Promise<AaidRpcResponseFor<'fork.context'>> {
    const detached = this.detached('fork.context')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('fork.context')
    const response = await this.rpc('fork.context', { sessionId, turn })
    if (!response.ok) this.commit({ error: response.error })
    return response
  }

  async recentSessions(providerId: string, offset = 0): Promise<AaidRpcResponseFor<'import.recent'>> {
    const detached = this.detached('import.recent')
    if (detached !== undefined) return detached
    return this.rpc('import.recent', { sessionId: this.requireSession('import.recent'), providerId, offset, limit: 100 })
  }

  /** Import a recent provider Session onto this Session; reply view reconciles. */
  async importApply(
    providerId: string,
    providerSessionId: string,
  ): Promise<AaidRpcResponseFor<'import.apply'>> {
    const detached = this.detached('import.apply')
    if (detached !== undefined) return detached
    const sessionId = this.requireSession('import.apply')
    const response = await this.rpc('import.apply', { sessionId, providerId, providerSessionId })
    return this.reconcile(response)
  }

  // ---- Internals --------------------------------------------------------

  /** Attached Session id; throws only as a guard when detached. */
  private requireSession(action: AaidAction): string {
    if (this.sessionId === undefined) {
      throw new Error(`aaid session store: ${action} while detached`)
    }
    return this.sessionId
  }

  /**
   * Detached guard for action wrappers: a synthesized `UNKNOWN_SESSION`
   * envelope, or `undefined` when attached. Wrappers return it directly,
   * so calling an action while detached never rejects.
   */
  private detached<A extends AaidAction>(action: A): AaidRpcResponseFor<A> | undefined {
    if (this.sessionId !== undefined) return undefined
    return rpcErr(action, AAID_ERROR_CODES.UnknownSession, `aaid session store: ${action} while detached`)
  }

  /** Apply a reply carrying a full `session` view (or record its error). */
  private reconcile<A extends AaidAction>(
    response: AaidRpcResponseFor<A>,
  ): AaidRpcResponseFor<A> {
    if (response.ok) {
      const value: unknown = response.value
      if (isRecord(value) && isRecord(value['session'])) {
        this.applyView(value['session'] as unknown as AaidSessionView)
      }
    } else {
      this.commit({ error: response.error })
    }
    return response
  }

  /** Full replace fenced by `(epoch, revision)`; preserves live slices marked `'failed'`. */
  private applyView(view: AaidSessionView): void {
    if (this.currentEpoch !== undefined && view.epoch !== undefined) {
      if (view.epoch < this.currentEpoch) return
      if (view.epoch === this.currentEpoch
        && this.currentRevision !== undefined
        && view.revision !== undefined
        && view.revision < this.currentRevision) {
        return
      }
    }
    if (view.epoch !== undefined) {
      if (this.currentEpoch !== undefined && view.epoch > this.currentEpoch) {
        this.currentRevision = undefined
        this.bufferedFrames = []
      }
      this.currentEpoch = view.epoch
    }
    if (view.revision !== undefined) {
      this.currentRevision = this.currentRevision === undefined
        ? view.revision
        : Math.max(this.currentRevision, view.revision)
    }
    const status = view.sliceStatus
    const keepQueue = status?.queue === 'failed'
    const keepBg = status?.background === 'failed'
    const keepSub = status?.subagents === 'failed'
    const keepPending = status?.pending === 'failed'
    const nextQueue = keepQueue ? this.state.queue : view.queue
    const nextBg = keepBg ? this.state.background : view.background
    const nextSub = keepSub ? this.state.subagents : view.subagents
    const nextPending = keepPending ? this.state.pendingInteractions : view.pending
    const mergedView: AaidSessionView = (keepQueue || keepBg || keepSub || keepPending)
      ? {
          ...view,
          queue: nextQueue,
          queueHeld: keepQueue ? (this.state.view?.queueHeld ?? view.queueHeld) : view.queueHeld,
          background: nextBg,
          subagents: nextSub,
          pending: nextPending,
        }
      : view
    this.commit({
      view: mergedView,
      phase: 'ready',
      pendingInteractions: nextPending,
      queue: nextQueue,
      background: nextBg,
      subagents: nextSub,
      usage: mergedView.usage,
      error: mergedView.error,
    })
  }

  private bufferFrame(frame: AaidStreamFrame): void {
    if (this.bufferedFrames.length >= MAX_FRAME_BUFFER) {
      this.bufferedFrames = []
      this.pendingResync = true
      return
    }
    this.bufferedFrames.push(frame)
  }

  private drainBuffer(): void {
    if (this.bufferedFrames.length === 0) return
    const queued = this.bufferedFrames.splice(0)
    queued.sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0) || a.seq - b.seq)
    for (const frame of queued) {
      if (frame.epoch !== undefined && this.currentEpoch !== undefined && frame.epoch < this.currentEpoch) continue
      if (frame.revision !== undefined && this.currentRevision !== undefined && frame.revision <= this.currentRevision) continue
      if (frame.revision !== undefined && this.currentRevision !== undefined && frame.revision > this.currentRevision + 1) {
        this.bufferFrame(frame)
        this.scheduleResync()
        return
      }
      if (frame.epoch !== undefined) this.currentEpoch = frame.epoch
      if (frame.revision !== undefined) this.currentRevision = frame.revision
      this.dispatcher.dispatch(frame)
      this.syncViewVersion(frame.epoch, frame.revision)
    }
  }

  private syncViewVersion(epoch: number | undefined, revision: number | undefined): void {
    const view = this.state.view
    if (view === undefined) return
    const nextEpoch = epoch ?? view.epoch
    const nextRev = revision ?? view.revision
    if (view.epoch === nextEpoch && view.revision === nextRev) return
    this.commit({
      view: {
        ...view,
        ...(nextEpoch === undefined ? {} : { epoch: nextEpoch }),
        ...(nextRev === undefined ? {} : { revision: nextRev }),
      },
    })
  }

  private scheduleResync(): void {
    if (this.sessionId === undefined) return
    if (this.loadInFlight !== undefined) {
      this.pendingResync = true
      return
    }
    void this.refresh()
  }

  private scheduleRetry(generation: number): void {
    if (this.retryTimer !== undefined || this.sessionId === undefined) return
    const delay = Math.min(REFRESH_RETRY_MAX_MS, REFRESH_RETRY_BASE_MS * 2 ** this.retryAttempt)
    this.retryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (generation !== this.generation || this.sessionId === undefined) return
      void this.refresh()
    }, delay)
  }

  private clearRetry(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  /** Apply a `session-patch` frame: `null` clears a field. */
  private applyPatch(sessionId: string, patch: Partial<AaidSessionView>): void {
    if (sessionId !== this.sessionId) return
    const view = this.state.view
    if (view === undefined) {
      // No base view yet: a patch alone cannot form one; resync.
      void this.refresh()
      return
    }
    if (!isRecord(patch)) {
      void this.refresh()
      return
    }
    const next: Record<string, unknown> = { ...(view as unknown as Record<string, unknown>) }
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'sessionId' || key === 'preset') continue
      if (value === undefined) {
        delete next[key]
      } else if (value === null && (key === 'pending' || key === 'usage' || key === 'error')) {
        next[key] = null
      } else {
        next[key] = value
      }
    }
    const merged = next as unknown as AaidSessionView
    this.commit({
      view: merged,
      pendingInteractions: merged.pending ?? null,
      queue: merged.queue,
      background: merged.background,
      subagents: merged.subagents,
      usage: merged.usage,
      error: 'error' in patch ? merged.error : this.state.error,
    })
    if (patch.turnState !== undefined && merged.turnState === 'idle') this.refreshSlices(this.generation)
  }

  /** Refetch the live slices a legacy view does not bundle, discarding replies overtaken by newer revisions. */
  private refreshSlices(generation: number): void {
    const sessionId = this.sessionId
    if (sessionId === undefined || generation !== this.generation) return
    const baseEpoch = this.currentEpoch
    const baseRevision = this.currentRevision
    const isFresh = (): boolean =>
      generation === this.generation
      && this.sessionId === sessionId
      && this.currentEpoch === baseEpoch
      && this.currentRevision === baseRevision
    void this.rpc('queue.get', { sessionId }).then((res) => {
      if (isFresh() && res.ok) this.applyQueueSlice(res.value.queue, res.value.held)
    }).catch(() => undefined)
    void this.rpc('background.get', { sessionId }).then((res) => {
      if (isFresh() && res.ok) this.applyBackgroundSlice(res.value.background)
    }).catch(() => undefined)
    void this.rpc('subagents.get', { sessionId }).then((res) => {
      if (isFresh() && res.ok) this.applySubagentsSlice(res.value.subagents)
    }).catch(() => undefined)
  }

  /** Replace the queue slice (deduped by id) and its copy on the view, when present. */
  private applyQueueSlice(queue: readonly AaidQueueRowView[], held: boolean): void {
    const seen = new Set<string>()
    const deduped: AaidQueueRowView[] = []
    for (const row of queue) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      deduped.push(row)
    }
    const view = this.state.view
    this.commit({
      queue: deduped,
      ...(view !== undefined && (view.queue !== deduped || view.queueHeld !== held)
        ? { view: { ...view, queue: deduped, queueHeld: held } }
        : {}),
    })
  }

  /** Replace the background slice and its copy on the view, when present. */
  private applyBackgroundSlice(background: readonly AaidBackgroundItemView[]): void {
    const view = this.state.view
    this.commit({
      background,
      ...(view !== undefined && view.background !== background
        ? { view: { ...view, background } }
        : {}),
    })
  }

  /** Replace the sub-agent slice and its copy on the view, when present. */
  private applySubagentsSlice(subagents: readonly AaidSubagentRowView[]): void {
    const view = this.state.view
    this.commit({
      subagents,
      ...(view !== undefined && view.subagents !== subagents
        ? { view: { ...view, subagents } }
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
   * One RPC call through the transport (see the note in `global.ts`:
   * request fields are passed as the payload object and cast through).
   * Never throws.
   */
  private async rpc<A extends AaidAction>(
    action: A,
    payload: Record<string, unknown>,
  ): Promise<AaidRpcResponseFor<A>> {
    try {
      return await this.transport.call(action, payload as unknown as AaidRpcValue<A>)
    } catch (error) {
      this.logger?.warn?.(`aaid session store: rpc threw for ${action}`, error)
      return rpcErr(action, AAID_ERROR_CODES.Internal, messageOf(error))
    }
  }

  /** Publish one immutable snapshot change; no-op when nothing changed. */
  private commit(patch: Partial<AaidSessionState>): void {
    const current = this.state
    let changed = false
    for (const key of Object.keys(patch) as (keyof AaidSessionState)[]) {
      if (!Object.is(current[key], patch[key])) { changed = true; break }
    }
    if (!changed) return
    this.state = { ...current, ...patch }
    this.publish()
  }

  /** Notify subscribers; a throwing listener never breaks the others. */
  private publish(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A broken subscriber must not stop the others.
      }
    }
  }
}
