/**
 * Generic pending-interaction card: the fallback surface for the one
 * interaction the agent is blocked on (CLIENT-PLAN §5).
 *
 * The native intent cards own the `tool` / `plan` / `question` kinds — when
 * a pending view has the native shape (a permission deciding allow/deny, a
 * plan carrying markdown, or a question form), this card renders nothing and
 * lets those cards answer instead. Everything else — `mode`, `other`, and
 * any shape the native cards decline — renders here with the provider's own
 * option labels, optional free-text feedback and multi-select questions.
 *
 * No timeout: the card stays until the answer settles, and the store's
 * optimistic clear removes it on success. Failures roll the card back (the
 * store restores `pendingInteractions`) and land here as a local error
 * line without unmounting anything (the old approval seat's rule).
 *
 * @module all-agents-in-dsh/client/surfaces/interaction-card
 */

import { useCallback, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidPendingOptionView, AaidPendingView } from '../../shared/protocol.js'
import type { AaidSessionStore } from '../store/session.js'
import { Button, type AaidButtonVariant } from '../ui/primitives.js'

/** Translator of the `aaid` namespace; structural so this file has no cross-file race with `types.ts`. */
type T = (key: string, params?: Record<string, string | number>) => string

/** Props of {@link InteractionCard}. */
export interface InteractionCardProps {
  /** Per-Session read model + answer action. */
  readonly store: AaidSessionStore
  /** Namespace translator. */
  readonly t: T
}

/**
 * Displayable message for a thrown value.
 * @param error - caught value. @returns a non-empty message.
 */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'internal error'
}

/**
 * Whether the pending view is shaped like a native intent card's request.
 *
 * A `tool` permission decides from allow/deny tones, a `plan` carries its
 * markdown body, and a `question` carries a real form — those three are
 * owned elsewhere. A kind that cannot be native-shaped (no options at all,
 * nothing to choose between) is still rendered here as a disabled card so
 * the blockage stays visible instead of vanishing.
 *
 * @param pending - the pending projection. @returns true to defer to a native card.
 */
function isNativeShaped(pending: AaidPendingView): boolean {
  if (pending.options.length === 0) return false
  switch (pending.kind) {
    case 'tool': {
      const hasAllow = pending.options.some((option) => option.tone === 'allow' || option.tone === 'always')
      const hasDeny = pending.options.some((option) => option.tone === 'deny')
      return hasAllow && hasDeny
    }
    case 'plan': return pending.planMarkdown !== undefined
    case 'question': return (pending.questions?.length ?? 0) > 0
    case 'mode':
    case 'other': return false
  }
}

/**
 * Button variant of one option tone.
 * @param tone - option tone. @returns the primitive variant.
 */
function variantOf(tone: AaidPendingOptionView['tone']): AaidButtonVariant {
  switch (tone) {
    case 'allow': return 'primary'
    case 'always': return 'primary'
    case 'deny': return 'danger'
    case 'neutral': return 'outline'
  }
}

/** Selected option ids per question id, only for questions that have any. */
type Selections = Readonly<Record<string, readonly string[]>>

/**
 * One question group of the generic card: radio rows for a single-select
 * question, checkboxes for a multi-select one.
 * @param props - question fields, resolved options, selection state and toggle.
 * @returns the fieldset.
 */
function QuestionGroup(props: {
  readonly t: T
  readonly questionId: string
  readonly question: string
  readonly header: string | undefined
  readonly detail: string | undefined
  readonly multiSelect: boolean
  readonly options: readonly AaidPendingOptionView[]
  readonly selected: readonly string[]
  readonly disabled: boolean
  readonly onToggle: (questionId: string, optionId: string, multiSelect: boolean) => void
}): ReactNode {
  const { t, questionId, question, header, detail, multiSelect, options, selected, disabled, onToggle } = props
  return (
    <fieldset disabled={disabled}>
      <legend>
        {header !== undefined && <span>{header}: </span>}
        {question}
        {multiSelect ? <span> ({/* TODO(locale): interaction.multiHint */}select all that apply)</span> : null}
      </legend>
      {detail !== undefined && <p className="aaid-note">{detail}</p>}
      <div className="aaid-card-actions" role={multiSelect ? undefined : 'radiogroup'}>
        {options.map((option) => {
          const checked = selected.includes(option.id)
          return (
            <label key={option.id} className="aaid-track-row" data-selected={checked ? 'true' : 'false'}>
              <input
                type={multiSelect ? 'checkbox' : 'radio'}
                name={questionId}
                checked={checked}
                disabled={disabled}
                onChange={() => { onToggle(questionId, option.id, multiSelect) }}
              />
              <span>{option.label}</span>
              {option.description !== undefined && <span className="aaid-note">{option.description}</span>}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/**
 * The answer-state body of one pending request, remounted per `requestId` by
 * {@link InteractionCard} so a draft never leaks into the next request.
 * @param props - store + translator (the pending view is read from the store snapshot by the parent and passed down).
 * @returns the card, or null while a native card owns the request.
 */
function InteractionCardBody(props: {
  readonly store: AaidSessionStore
  readonly t: T
  readonly pending: AaidPendingView
}): ReactNode {
  const { store, t, pending } = props
  const [selections, setSelections] = useState<Record<string, readonly string[]>>({})
  const [text, setText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const questions = pending.questions ?? []

  const toggle = useCallback((questionId: string, optionId: string, multiSelect: boolean): void => {
    setError(undefined)
    setSelections((current) => {
      const selected = current[questionId] ?? []
      const next = multiSelect
        ? (selected.includes(optionId) ? selected.filter((id) => id !== optionId) : [...selected, optionId])
        : (selected.includes(optionId) ? [] : [optionId])
      return { ...current, [questionId]: next }
    })
  }, [])

  /**
   * Submit one answer: the picked option, the trimmed feedback and the
   * question selections ride the store's `pending.answer` wrapper. On
   * failure the store restores the pending view; the local error line
   * names it and every control re-enables.
   * @param optionId - provider option id to send ('' only for an empty-typed question answer).
   */
  const submit = useCallback(async (optionId: string): Promise<void> => {
    if (submitting) return
    setSubmitting(true)
    setError(undefined)
    const trimmed = text.trim()
    const picked: Record<string, readonly string[]> = {}
    for (const question of questions) {
      const selected = selections[question.id]
      if (selected !== undefined && selected.length > 0) picked[question.id] = selected
    }
    try {
      const response = await store.answerInteraction(pending.requestId, optionId, {
        ...(trimmed === '' ? {} : { text: trimmed }),
        ...(Object.keys(picked).length === 0 ? {} : { selections: picked as Selections }),
      })
      if (!response.ok) {
        setError(t('interaction.failed', { message: response.error }))
        return
      }
      // Success: the store clears `pendingInteractions` and the parent
      // unmounts this card. Nothing to do here.
    } catch (cause) {
      setError(t('interaction.failed', { message: messageOf(cause) }))
    } finally {
      setSubmitting(false)
    }
  }, [questions, selections, store, submitting, text, t, pending.requestId])

  const title = pending.subject?.name !== undefined
    ? `${pending.subject.name} · ${pending.title}`
    : pending.title
  const showQuestions = questions.length > 0
  const showOptions = pending.options.length > 0 && !showQuestions

  return (
    <section
      className="aaid-card-body aaid-track"
      data-aaid-interaction-card={pending.kind}
      data-aaid-interaction-request={pending.requestId}
      aria-label={t('interaction.waiting')}
    >
      <div className="aaid-track-head">
        <span className="aaid-track-title">{title}</span>
        <span className="aaid-track-count">{t('interaction.waiting')}</span>
      </div>
      {pending.description !== undefined && <p className="aaid-note">{pending.description}</p>}
      {pending.warning !== undefined && (
        <p className="aaid-note" data-aaid-interaction-warning>
          <strong>{pending.warning.label}</strong> {pending.warning.title}
          {pending.warning.detail !== '' ? ` — ${pending.warning.detail}` : ''}
        </p>
      )}
      {pending.planMarkdown !== undefined && <pre className="aaid-note">{pending.planMarkdown}</pre>}
      {pending.detail !== undefined && <pre className="aaid-note">{pending.detail}</pre>}
      {pending.toolName !== undefined && <p className="aaid-note">{pending.toolName}</p>}

      {showQuestions && questions.map((question) => (
        <QuestionGroup
          key={question.id}
          questionId={question.id}
          question={question.question}
          header={question.header}
          detail={question.detail}
          multiSelect={question.multiSelect === true}
          options={question.optionIds
            .map((id) => pending.options.find((option) => option.id === id))
            .filter((option): option is AaidPendingOptionView => option !== undefined)}
          selected={selections[question.id] ?? []}
          disabled={submitting}
          onToggle={toggle}
        />
      ))}

      {showOptions && (
        <div className="aaid-card-actions">
          {pending.options.map((option) => (
            <Button
              key={option.id}
              variant={variantOf(option.tone)}
              size="sm"
              disabled={submitting}
              title={option.description}
              onClick={() => { void submit(option.id) }}
            >
              {option.label}
            </Button>
          ))}
        </div>
      )}

      <label className="aaid-note">
        {t('interaction.feedback')}
        <span> </span>
        <input
          type="text"
          value={text}
          disabled={submitting}
          placeholder={t('interaction.feedback')}
          aria-label={t('interaction.feedback')}
          onChange={(event) => { setError(undefined); setText(event.target.value) }}
        />
      </label>

      {showQuestions && (
        <div className="aaid-card-actions">
          <Button
            variant="primary"
            size="sm"
            disabled={submitting}
            onClick={() => {
              // Envelope rule from the old approval seat: name the primary
              // question's single selection; a multi-select or a typed-only
              // answer sends '', which the host reads after the form payload.
              const primary = questions[0]
              const primaryPick = primary === undefined ? [] : (selections[primary.id] ?? [])
              void submit(primaryPick.length === 1 ? (primaryPick[0] ?? '') : '')
            }}
          >
            {t('interaction.submit')}
          </Button>
        </div>
      )}

      {error !== undefined && <p className="aaid-error-text" role="alert">{error}</p>}
    </section>
  )
}

/**
 * Render the generic pending-interaction card for the staged Session.
 *
 * Reads `pendingInteractions` from the store snapshot (the slice the store
 * patches from `pending` frames and `session.get` replies). Renders nothing
 * when there is no pending interaction, or when the pending view is
 * native-shaped (`tool` permission / `plan` / parsable `question` form) so
 * the native intent cards own it. All other kinds — `mode`, `other`, and
 * any unshaped remainder — render the provider's own options as buttons.
 *
 * @param props - store + translator. @returns the card, or null.
 */
export function InteractionCard({ store, t }: InteractionCardProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const pending = state.pendingInteractions ?? state.view?.pending ?? null
  if (pending === null) return null
  if (isNativeShaped(pending)) return null
  // Keyed by requestId: a new request remounts with a clean draft (the old
  // approval seat's invariant); a settled request unmounts via the store patch.
  return <InteractionCardBody key={pending.requestId} store={store} t={t} pending={pending} />
}
