/**
 * The composer takeover that renders an external agent's pending request.
 *
 * This entry sits in the `conversation.composer` chain ahead of every shipped
 * entry (`priority: -5`) and selects only our own interaction class, so a Session
 * with no agent request is untouched: the chain asks the entries in rank order
 * and the first non-null selector wins, which is exactly how the shipped approval
 * panel and the shipped question card keep their own requests.
 *
 * The card itself is **not** drawn here. `renderFactorySlot('conversation.approval.card', …)`
 * renders the shipped component, so the risk strip, the subject row, the warning
 * popover, the Reject/Allow/Always row and the Enter/Escape handling are the
 * product's own and cannot drift. This module only supplies its input and owns
 * the two things the card cannot know:
 *
 * * the synthetic `callId` that makes the card render its detail seat, where the
 *   body of the active kind is drawn (`approval/detail.tsx`);
 * * the fallback card used when the approval plugin is not in the composition at
 *   all — an agent blocked on a request must still be answerable, so the seat
 *   degrades to this bundle's own frame instead of rendering nothing.
 *
 * Keyboard: the card handles Enter/Escape for its own area and stops those
 * events, so the handler here only sees keys the card declined — namely those
 * typed into the body we render (a form field, an option row).
 *
 * @module all-agents-in-dsh/client/approval/card
 */

import { useCallback, type KeyboardEvent, type ReactNode } from 'react'
import type { AaidPendingView } from '../../shared/control.js'
import type { RenderFactorySlot } from '../slots.js'
import { AnswerSeatContext, useApprovalAnswer, type AnswerSeat, type ApprovalAnswer } from './answer.js'
import { ApprovalBody } from './bodies.js'
import type { AaidPendingDomain, AaidPendingInteraction } from './interaction.js'
import type { ApprovalTranslate } from './locales.js'

/**
 * The shipped approval card's input, restated.
 *
 * The approval package is not a type dependency of this bundle (it is another
 * feature package, not a platform module), and the card is reached through the
 * factory slot precisely so no import is needed. Only the fields this seat fills
 * are restated, and they are the ones `dsh-client-ui-approval`'s
 * `ApprovalCardInput` declares.
 */
interface ApprovalCardInput {
  /** Identity of the decision; the card resets its own state per value. */
  readonly requestKey: string
  /** Correlated call id — ours is synthetic and only addresses the detail seat. */
  readonly callId: string
  readonly title: string
  readonly description?: string | undefined
  readonly warning?: AaidPendingView['warning']
  readonly subject?: AaidPendingView['subject']
  /** Replaces the card's "Allow once" label (Submit / Implement / Switch). */
  readonly allowLabel?: string | undefined
  /** Whether an answer may be sent right now. */
  readonly canAnswer: () => boolean
  readonly onAllow: () => Promise<void>
  readonly onReject: () => Promise<void>
  readonly onAlways?: (() => Promise<void>) | undefined
}

/** Props the composer chain hands this entry. */
export interface ApprovalPanelProps {
  /** The elected interaction (`select` returned it). */
  readonly matched: AaidPendingInteraction
  /** This area's translator (`locale: aaidApproval`). */
  readonly t: ApprovalTranslate
  /** Factory renderer injected by the slot kit. */
  readonly renderFactorySlot: RenderFactorySlot
  /** Pending seat published by `index.ts` (the injected face). */
  readonly aaidPending: AaidPendingDomain
}

/**
 * Render the pending request of one Session.
 *
 * @param props - elected interaction, translator, factory renderer and seat.
 * @returns the request's card (or the degraded card when the shipped one is absent).
 */
export function ApprovalPanel(props: ApprovalPanelProps) {
  // Remount per request: the draft, the feedback line and the card's own
  // "answered" latch must never leak from one request into the next.
  return <RequestCard key={props.matched.key} {...props} />
}

/** One request's card, stateful for exactly the lifetime of that request. */
function RequestCard({ matched, t, renderFactorySlot, aaidPending }: ApprovalPanelProps) {
  const view = matched.view
  const answer = useApprovalAnswer(matched, aaidPending, t)
  const input = cardInputOf(view, matched, answer, t)
  const keydown = usePanelKeydown(answer)
  const card = renderFactorySlot('conversation.approval.card', input, {
    fallback: <DegradedCard input={input} view={view} seat={answer.seat} t={t} />,
  }) as ReactNode
  return (
    <div
      className="aaid-approval"
      data-aaid-approval={view.kind}
      data-aaid-approval-kind={view.kind}
      data-aaid-approval-request={view.requestId}
      onKeyDown={keydown}
    >
      <AnswerSeatContext.Provider value={answer.seat}>{card}</AnswerSeatContext.Provider>
    </div>
  )
}

/**
 * Build the shipped card's input from one projection.
 *
 * @param view - the Host's projection of the request.
 * @param interaction - the elected interaction (carries the synthetic card id).
 * @param answer - this request's answer state.
 * @param t - this area's translator.
 * @returns the card input, with one verb per provider tone.
 */
function cardInputOf(
  view: AaidPendingView,
  interaction: AaidPendingInteraction,
  answer: ApprovalAnswer,
  t: ApprovalTranslate,
): ApprovalCardInput {
  const subject = view.subject ?? (view.toolName === undefined ? undefined : { name: view.toolName })
  const allowLabel = allowLabelOf(view, t)
  return {
    requestKey: view.requestId,
    callId: interaction.callId,
    title: view.title,
    ...(view.description === undefined ? {} : { description: view.description }),
    ...(view.warning === undefined ? {} : { warning: view.warning }),
    ...(subject === undefined ? {} : { subject }),
    ...(allowLabel === undefined ? {} : { allowLabel }),
    canAnswer: answer.canAnswer,
    onAllow: answer.allow,
    onReject: answer.reject,
    ...(answer.always === undefined ? {} : { onAlways: answer.always }),
  }
}

/**
 * The card's primary label per kind.
 *
 * The other two labels stay the shipped ones: "reject" and "always allow" mean
 * the same thing for every kind, while the primary verb is the kind's own
 * (submit a form, implement a plan, switch a mode).
 */
function allowLabelOf(view: AaidPendingView, t: ApprovalTranslate): string | undefined {
  switch (view.kind) {
    case 'question':
      // An unparsable form degrades to the card's own allow, which the shipped
      // "Allow once" wording already covers.
      return (view.questions?.length ?? 0) > 0 ? t('question.submit') : undefined
    case 'plan': return t('plan.implement')
    case 'mode': return t('mode.switch')
    case 'tool':
    case 'other':
      return undefined
  }
}

/**
 * Enter/Escape for the body, since the card only handles its own area.
 *
 * @param answer - the request's verbs.
 * @returns the keydown handler for the panel wrapper.
 */
function usePanelKeydown(answer: ApprovalAnswer) {
  return useCallback((event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return
    const key = event.key
    if (key !== 'Enter' && key !== 'Escape') return
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (!event.currentTarget.contains(document.activeElement)) return
    const target = event.target instanceof Element ? event.target : null
    if (key === 'Enter') {
      // Only the body: the card already answered for its own area (and stopped
      // the event), and a focused action row keeps its native button semantics.
      if (target === null || target.closest('.aaid-approval-body') === null) return
      if (target.closest('button, a[href], [role="button"]') !== null) return
    }
    // oxlint-disable-next-line typescript/no-deprecated -- IME 229 covers engines without isComposing.
    if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'Escape') {
      // Escape must not answer. A refusal is a decision the external agent acts on, and
      // Escape is what a person presses to dismiss whatever else is on screen — one
      // mis-focused keystroke turned a tool request into a denial, failed the agent's
      // command, and left the turn running on nothing. The card keeps its reject button
      // for the same decision, made on purpose.
      console.info('aaid approval: escape ignored, the card keeps waiting for a decision')
      return
    }
    void answer.allow().catch(() => {})
  }, [answer])
}

/**
 * The card used when `conversation.approval.card` is not in the composition.
 *
 * Deliberately minimal: a plain frame around the same body and the same three
 * verbs, so the request stays answerable. It is never the normal path — a
 * composition without the approval plugin has no native decision card at all,
 * and refusing to render one would leave the external agent blocked forever.
 */
function DegradedCard({ input, view, seat, t }: {
  readonly input: ApprovalCardInput
  readonly view: AaidPendingView
  readonly seat: AnswerSeat
  readonly t: ApprovalTranslate
}) {
  const title = input.subject === undefined ? input.title : `${input.subject.name} · ${input.title}`
  return (
    <div className="aaid-approval-shell">
      <div className="aaid-approval-card">
        <div className="aaid-approval-strip">{t('fallback.waiting')}</div>
        <div className="aaid-approval-card-body">
          <div className="aaid-approval-title">{title}</div>
          {input.description === undefined ? null : <p className="aaid-approval-copy">{input.description}</p>}
          <ApprovalBody view={view} seat={seat} t={t} />
        </div>
        <div className="aaid-approval-card-actions">
          <button
            type="button"
            className="aaid-approval-button"
            data-aaid-approval-verb="reject"
            onClick={() => { void input.onReject().catch((error: unknown) => {
              console.info(`aaid approval: reject refused: ${String((error as Error)?.message ?? error)}`)
            }) }}
          >
            {t('fallback.reject')}
          </button>
          <button
            type="button"
            className="aaid-approval-button"
            data-aaid-approval-verb="allow"
            onClick={() => { void input.onAllow().catch((error: unknown) => {
              console.info(`aaid approval: allow refused: ${String((error as Error)?.message ?? error)}`)
            }) }}
          >
            {input.allowLabel ?? t('fallback.allow')}
          </button>
          {input.onAlways === undefined ? null : (
            <button
              type="button"
              className="aaid-approval-button aaid-approval-button-primary"
              data-aaid-approval-verb="always"
              onClick={() => { void input.onAlways?.().catch(() => {}) }}
            >
              {t('fallback.always')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
