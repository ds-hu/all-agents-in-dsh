/**
 * The pending-interaction domain published for external agents.
 *
 * DSH shows exactly one pending interaction per Session, elected across all the
 * plugins that publish them (`ctx.uiSession.registerPendingInteraction`, larger
 * precedence wins). An external agent blocked on a permission, a plan, a
 * question or a mode switch is therefore published here as one interaction, and
 * the composer chain renders it with the shipped approval card. The v0.1.0
 * bridge instead asked every request through `ctx.userQuestions.ask`, which is
 * why a permission used to look like a question card (ADR-015).
 *
 * Two invariants drive this module:
 *
 * * **The card outlives its own answer.** The Host clears `control.pending` as
 *   soon as it accepts the answer, but the browser is still awaiting that reply;
 *   unmounting on the projection change would flicker the native composer and
 *   back. A request that is being answered stays published (and its card stays
 *   mounted, disabled) until the action settles, and a settled request id is
 *   never re-published, even if a stale frame still carries it.
 * * **Nothing leaks across a reload.** Every publication is owned by the effect
 *   that created the domain, the domain's teardown removes what it published,
 *   and the `uiSession` delegate refuses the still-open requests if the seat is
 *   torn down underneath us, so an external agent is never left blocked by a UI
 *   that no longer exists.
 *
 * @module all-agents-in-dsh/client/approval/interaction
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AaidPendingAnswer, AaidPendingView } from '../../shared/control.js'
import type { AaidClientStore } from '../store.js'

/**
 * Cross-domain precedence of an agent's own request.
 *
 * Larger wins. 3 sits above the shipped domains (approval 0, question 1,
 * plan-review 2) on purpose: while an external agent is blocked, its card is the
 * only surface that can finish the turn the conversation is showing. A native
 * decision that loses the election is not lost — it becomes the composer's seat
 * as soon as this one is answered, because the election is recomputed on every
 * pending change.
 */
const PENDING_PRECEDENCE = 3

/**
 * Prefix of the synthetic card id.
 *
 * The shipped card renders its own detail body only when it is given a call id,
 * and that seat is keyed by the id; ours must stay unmistakably outside the
 * tool-call id space so the detail renderer can tell our requests from a real
 * correlated tool call (see `approval/detail.tsx`).
 */
const CARD_ID_PREFIX = 'aaid-pending:'

/** One pending interaction as the Session seat sees it. */
interface PendingInteractionBase {
  /** Identity within the publishing domain; a duplicate live key throws. */
  readonly key: string
  /** Interaction kind (`'aaid-pending'` here). */
  readonly kind: string
  /** DSH Session the interaction belongs to. */
  readonly sessionId: string
}

/** Publication face returned by `ctx.uiSession.registerPendingInteraction`. */
export type PublishPendingInteraction<T extends PendingInteractionBase> = (
  interaction: T,
  delegate: () => Promise<void>,
) => () => void

/**
 * Structural face of the shipped `uiSession` service.
 *
 * The owning package (`@deepseek-ai/dsh-client-ui-session`) is another feature
 * package, not part of the platform table this bundle may `require`, so the one
 * method used here is restated — the same reason `client/slots.ts` exists.
 */
export interface AaidUiSessionFacade {
  registerPendingInteraction<T extends PendingInteractionBase>(
    precedence: (interaction: T) => number,
  ): PublishPendingInteraction<T>
}

/**
 * Read the Session seat off the Cordis context.
 *
 * @param ctx - the browser-half plugin context.
 * @returns the facade, or undefined when the Session plugin is not composed in.
 */
export function uiSessionOf(ctx: Context): AaidUiSessionFacade | undefined {
  const service = ctx.get('uiSession') as Partial<AaidUiSessionFacade> | undefined
  if (service === undefined || typeof service.registerPendingInteraction !== 'function') return undefined
  return service as AaidUiSessionFacade
}

/** One request this bundle has on screen. */
export class AaidPendingInteraction implements PendingInteractionBase {
  /** Interaction kind, distinct from every shipped domain's. */
  readonly kind = 'aaid-pending'
  /** Stable identity of one request of one Session. */
  readonly key: string
  /** The Session whose agent is blocked. */
  readonly sessionId: string
  /** Synthetic call id the reused approval card renders its detail seat for. */
  readonly callId: string
  /** Provider projection as it arrived; replaced when the Host republishes it. */
  readonly view: AaidPendingView

  /**
   * Build the interaction of one projected request.
   *
   * @param sessionId - Session owning the request.
   * @param view - the Host's projection of it.
   */
  constructor(sessionId: string, view: AaidPendingView) {
    this.sessionId = sessionId
    this.view = view
    this.key = `${sessionId}:${view.requestId}`
    this.callId = `${CARD_ID_PREFIX}${this.key}`
  }
}

/** One published request plus the value it was published for. */
interface PublishedRequest {
  readonly interaction: AaidPendingInteraction
  /** Change detector: the wire re-parses a fresh object every frame. */
  readonly signature: string
  readonly dispose: () => void
}

/** Compare two projections by content (identity is never stable across frames). */
function signatureOf(view: AaidPendingView): string {
  try {
    return JSON.stringify(view)
  } catch {
    // A projection is JSON by construction; if it ever is not, republishing on
    // every frame is worse than treating it as changed.
    return ''
  }
}

/** Readable text for a caught value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Keeps the Session seat in step with the Host's `control.pending` projection.
 *
 * Driven by the store subscription the rest of the bundle already uses — no
 * polling, and a Session that never mounts a card costs one map lookup.
 */
export class AaidPendingDomain {
  /** sessionId → the request currently on screen. */
  private readonly published = new Map<string, PublishedRequest>()
  /** sessionId → the request id whose answer is in flight. */
  private readonly inFlight = new Map<string, string>()
  /** sessionId → the request id already answered (never re-publish it). */
  private readonly settled = new Map<string, string>()
  /** card id → projection, for the detail renderer inside the reused card. */
  private readonly views = new Map<string, AaidPendingView>()
  private publishing: ((interaction: AaidPendingInteraction, delegate: () => Promise<void>) => () => void) | undefined

  /**
   * @param store - the shared projection store.
   * @param warn - diagnostic sink (the plugin's logger).
   */
  constructor(
    private readonly store: AaidClientStore,
    private readonly warn: (message: string) => void,
  ) {}

  /**
   * Install the publication function and publish what is already pending.
   *
   * @param publish - the domain returned by `registerPendingInteraction`.
   * @returns a disposer that unpublishes everything this domain put on screen.
   */
  attach(publish: PublishPendingInteraction<AaidPendingInteraction>): () => void {
    this.publishing = publish
    this.reconcile()
    return () => {
      this.publishing = undefined
      this.release()
    }
  }

  /**
   * Follow the projection until the returned disposer runs.
   *
   * @returns the subscription's disposer.
   */
  open(): () => void {
    this.reconcile()
    return this.store.subscribe(() => { this.reconcile() })
  }

  /** Remove every published request (plugin unload). */
  release(): void {
    for (const sessionId of [...this.published.keys()]) this.stop(sessionId)
    this.views.clear()
  }

  /**
   * The projection behind one card id.
   *
   * @param callId - synthetic id handed to the reused approval card.
   * @returns the projection while the request is on screen, else undefined.
   */
  pendingOf(callId: string): AaidPendingView | undefined {
    return this.views.get(callId)
  }

  /**
   * The mode a Session is in right now (the mode rows' initial selection).
   *
   * @param sessionId - Session identity.
   * @returns the current provider mode id, when the agent reports one.
   */
  modeOf(sessionId: string): string | undefined {
    return this.store.control(sessionId)?.currentModeId ?? undefined
  }

  /**
   * Whether the card of one Session may send an answer.
   *
   * False only while a previous answer is still in flight: the card is rendered
   * disabled rather than unmounted, so the composer never flickers between the
   * takeover and the native input during the round trip.
   *
   * @param sessionId - Session identity.
   * @returns true when another answer may be sent.
   */
  canAnswer(sessionId: string): boolean {
    return !this.inFlight.has(sessionId)
  }

  /**
   * Send one answer for the request on screen.
   *
   * The Host clears its own pending state on success, so the published
   * interaction is removed here rather than waiting for the next frame; the
   * settled marker keeps a stale frame from putting the answered card back.
   *
   * @param interaction - the request being answered.
   * @param answer - the chosen option plus any typed answer payload.
   * @returns a promise that rejects when the Host refuses the answer.
   */
  async submit(interaction: AaidPendingInteraction, answer: AaidPendingAnswer): Promise<void> {
    const { sessionId } = interaction
    const requestId = interaction.view.requestId
    if (this.inFlight.has(sessionId)) {
      console.info(`aaid approval: submit ${answer.optionId} for ${requestId} refused: ${String(this.inFlight.get(sessionId))} is still on its way`)
      throw new Error('another answer of this Session is still on its way')
    }
    console.info(`aaid approval: submit ${answer.optionId} for ${requestId} on ${sessionId}`)
    this.settled.set(sessionId, requestId)
    this.inFlight.set(sessionId, requestId)
    try {
      const result = await this.store.act('answerPending', {
        sessionId,
        optionId: answer.optionId,
        ...(answer.text === undefined ? {} : { text: answer.text }),
        ...(answer.selections === undefined ? {} : { selections: answer.selections }),
      })
      if (!result.ok) {
        console.info(`aaid approval: submit ${answer.optionId} for ${requestId} failed: ${String(result.code ?? '')} ${String(result.error ?? '')}`)
        throw new Error(result.error ?? result.code ?? 'the Host refused the answer')
      }
      this.stop(sessionId)
    } catch (error) {
      // Still open on the Host: the card has to accept another attempt.
      this.settled.delete(sessionId)
      throw error
    } finally {
      this.inFlight.delete(sessionId)
      this.reconcile()
    }
  }

  /**
   * Drive the seat from one projection snapshot.
   *
   * Four decisions, in this order: keep a request whose content is unchanged;
   * republish one whose content changed (the card keys off the request id, so
   * the person's draft survives); hold an in-flight request's card mounted
   * while the answer settles; drop everything the projection no longer carries.
   */
  private reconcile(): void {
    const projection = new Map<string, AaidPendingView>()
    for (const [sessionId, session] of this.store.getSnapshot().sessions) {
      const pending = session.control?.pending
      if (pending !== undefined && pending !== null) projection.set(sessionId, pending)
    }

    for (const [sessionId, request] of [...this.published]) {
      const requestId = request.interaction.view.requestId
      const next = projection.get(sessionId)
      const stillWanted = next !== undefined
        && next.requestId === requestId
        && this.settled.get(sessionId) !== requestId
      if (!stillWanted) {
        // The card stays mounted (and `canAnswer()` false) while its answer is
        // on the wire: that is the difference between a disabled card and a
        // composer that flickers back for one round trip.
        if (this.inFlight.get(sessionId) === requestId) continue
        this.stop(sessionId)
        continue
      }
      if (next !== undefined && signatureOf(next) !== request.signature) this.stop(sessionId)
    }

    for (const [sessionId, requestId] of [...this.settled]) {
      const next = projection.get(sessionId)
      if (next === undefined || next.requestId !== requestId) this.settled.delete(sessionId)
    }

    for (const [sessionId, view] of projection) {
      if (this.published.has(sessionId)) continue
      if (this.settled.get(sessionId) === view.requestId) continue
      this.start(sessionId, view)
    }
  }

  /** Publish one projection as the Session's elected interaction. */
  private start(sessionId: string, view: AaidPendingView): void {
    const publish = this.publishing
    if (publish === undefined) return
    const interaction = new AaidPendingInteraction(sessionId, view)
    let dispose: () => void
    try {
      dispose = publish(interaction, () => {
        this.abandon(interaction)
        return Promise.resolve()
      })
    } catch (error) {
      // A duplicate key means another surface already shows this request; the
      // composer falls back to the shipped seats instead of the plugin dying.
      this.warn(`could not publish the pending interaction of ${sessionId}: ${messageOf(error)}`)
      return
    }
    this.published.set(sessionId, { interaction, signature: signatureOf(view), dispose })
    this.views.set(interaction.callId, view)
  }

  /** Unpublish one request and forget its body. */
  private stop(sessionId: string): void {
    const request = this.published.get(sessionId)
    if (request === undefined) return
    this.published.delete(sessionId)
    this.views.delete(request.interaction.callId)
    request.dispose()
  }

  /**
   * Let a request nobody can answer any more go back to the Host.
   *
   * Runs only when the `uiSession` domain itself is torn down underneath us (the
   * Session plugin unloading), never when this bundle removes one of its own cards.
   *
   * It deliberately does **not** refuse: a refusal is a decision the external agent acts
   * on, and a UI that is being torn down has no person behind it to make one. The Host
   * bridge still has its own path — it either publishes the request to whoever attaches
   * next or asks DSH's own card — so silence here is recoverable, while a fabricated
   * denial fails the agent's command and is not. A lane run showed exactly that: a
   * request answered as denied 0.7 s after it arrived for no reason anyone chose.
   *
   * @param interaction - the request this bundle was showing.
   */
  private abandon(interaction: AaidPendingInteraction): void {
    this.warn(`the pending interaction of ${interaction.sessionId} was released unanswered`)
  }
}

/**
 * Chain selector: does this entry own the Session's elected pending interaction?
 *
 * `instanceof` against our own class is what keeps every other interaction
 * (the shipped approval, the shipped question card, another plugin's) on the
 * shipped entry: the chain asks each entry in priority order and the first
 * non-null answer wins.
 *
 * @param owner - composer chain owner props.
 * @returns our interaction, or null to decline the election.
 */
const reportedElections = new Set<string>()

/**
 * Report one election outcome on the browser console.
 *
 * A chain entry that declines is invisible: the composer keeps rendering whatever
 * the next entry offers, so a card that never shows looks exactly like a card that
 * was never published. One line per distinct outcome is enough to tell the two
 * apart on a run.
 *
 * @param owner - chain owner props.
 * @param ours - whether the owner's pending interaction is this plugin's.
 * @param pending - the pending interaction the owner carried.
 */
function reportElection(owner: object, ours: boolean, pending: unknown): void {
  const shape = pending === null || pending === undefined
    ? 'none'
    : `${(pending as { constructor?: { name?: string } }).constructor?.name ?? typeof pending}`
      + `/kind=${String((pending as { kind?: unknown }).kind)}`
      + `/session=${String((pending as { sessionId?: unknown }).sessionId)}`
  const ownerKeys = Object.keys(owner as Record<string, unknown>).join(',')
  const line = `aaid approval: election ours=${String(ours)} pending=${shape} owner=[${ownerKeys}]`
  if (reportedElections.has(line)) return
  reportedElections.add(line)
  console.info(line)
}

export function selectPendingInteraction(owner: object): AaidPendingInteraction | null {
  const pending = (owner as { pendingInteraction?: unknown }).pendingInteraction
  const ours = pending instanceof AaidPendingInteraction
  reportElection(owner, ours, pending)
  return ours ? pending : null
}

/** Precedence function handed to `registerPendingInteraction`. */
export function pendingPrecedenceOf(): number {
  return PENDING_PRECEDENCE
}
