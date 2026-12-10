/**
 * The four bodies the reused approval card carries.
 *
 * The card owns the decision (`Reject` / `Allow once` / `Always allow`, the risk
 * strip, Enter/Escape, the subject row and the warning popover); these bodies own
 * only what a three-verb card cannot say:
 *
 * * `tool` / `other` — the exact command or payload (monospace), plus any
 *   provider action the card's three verbs cannot reach;
 * * `plan` — the plan itself, rendered with the shipped Markdown viewer;
 * * `question` — one group per question, with the form's real controls and one
 *   free-form answer;
 * * `mode` — the mode rows, when the provider asks *which* mode; a provider that
 *   asks whether to switch sends a plain decision and the card answers it.
 *
 * Everything here is presentation over `AnswerSeat`: a body never talks to the
 * Host, so a body can be reused by the degraded card (no approval plugin in the
 * composition) without knowing it.
 *
 * @module all-agents-in-dsh/client/approval/bodies
 */

import { useId, useMemo } from 'react'
import { Input, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AaidPendingOptionView, AaidPendingView } from '../../shared/control.js'
import type { AnswerSeat } from './answer.js'
import type { ApprovalTranslate } from './locales.js'
import { extraOptionsOf, modeChoicesOf, optionsOf } from './options.js'

/** What every body is rendered from. */
export interface ApprovalBodyProps {
  /** The Host's projection of the request on screen. */
  readonly view: AaidPendingView
  /** Draft state and answer channel of this request. */
  readonly seat: AnswerSeat
  /** This area's translator. */
  readonly t: ApprovalTranslate
}

/**
 * Render the body of one pending request.
 *
 * @param props - projection, answer seat and translator.
 * @returns the kind's body plus the shared feedback line.
 */
export function ApprovalBody({ view, seat, t }: ApprovalBodyProps) {
  // A mode request is usually a decision ("switch to plan mode?") whose options
  // are the provider's allow/deny actions; only a provider that asks *which* mode
  // sends rows worth drawing. See `modeChoicesOf`.
  const modeChoices = modeChoicesOf(view)
  const drawsRows = modeChoices.length > 0
  // A question request whose form could not be parsed has nothing to fill in;
  // it degrades to the plain request body so the card's own verbs still answer.
  const drawsForm = view.kind === 'question' && (view.questions?.length ?? 0) > 0
  // The card owns the decision verbs, so the body shows the request itself and
  // only the provider actions the three verbs cannot reach.
  const showsDetail = !drawsForm && view.kind !== 'plan'
  return (
    <div className="aaid-approval-body" data-aaid-approval-body={view.kind}>
      {drawsForm ? <QuestionForm view={view} seat={seat} t={t} /> : null}
      {view.kind === 'plan' ? <PlanDocument view={view} t={t} /> : null}
      {drawsRows ? <ModeRows choices={modeChoices} seat={seat} t={t} /> : null}
      {showsDetail && !drawsRows && view.detail !== undefined
        ? <pre className="aaid-approval-detail">{view.detail}</pre>
        : null}
      {!drawsForm && !drawsRows ? <ExtraActions view={view} seat={seat} /> : null}
      {seat.error !== undefined && <p className="aaid-approval-feedback aaid-approval-error" role="alert">{seat.error}</p>}
      {seat.hint !== undefined && <p className="aaid-approval-feedback" role="status">{seat.hint}</p>}
    </div>
  )
}

/** The plan document, or the request's own detail when the Host sent no plan. */
function PlanDocument({ view, t }: { readonly view: AaidPendingView; readonly t: ApprovalTranslate }) {
  // The label object carries BOTH markdown-chrome shapes: this bundle typechecks
  // against the primitives version in `package-lock.json` while rendering under
  // the installed one, and the installed viewer reads the nested toolbar labels.
  const labels = useMemo(() => ({
    code: {
      copyLabel: t('code.copy'),
      copiedLabel: t('code.copied'),
      toolbarLabels: { codeLabel: t('code.title'), wrapLabel: t('code.wrap'), unwrapLabel: t('code.unwrap') },
    },
    footnotes: t('markdown.footnotes'),
  }), [t])
  if (view.planMarkdown === undefined) {
    return view.detail === undefined ? null : <pre className="aaid-approval-detail">{view.detail}</pre>
  }
  return (
    <div className="aaid-approval-plan" data-aaid-plan-card="">
      <MarkdownText text={view.planMarkdown} labels={labels} />
    </div>
  )
}

/** One group per question, with the form's real controls. */
function QuestionForm({ view, seat, t }: ApprovalBodyProps) {
  const groupId = useId()
  const questions = view.questions ?? []
  const primary = questions[0]
  return (
    <div className="aaid-approval-questions" data-aaid-question-form="">
      {questions.map((question) => {
        const selected = seat.draft.selections[question.id] ?? []
        const options = optionsOf(view, question.optionIds)
        const multiSelect = question.multiSelect === true
        return (
          <fieldset className="aaid-approval-question" key={question.id}>
            <legend className="aaid-approval-question-head">
              {question.header !== undefined && <span className="aaid-approval-question-tag">{question.header}</span>}
              <span className="aaid-approval-question-text">{question.question}</span>
              {multiSelect && <span className="aaid-approval-question-note">{t('question.multi')}</span>}
            </legend>
            {question.detail !== undefined && <p className="aaid-approval-copy">{question.detail}</p>}
            <div className="aaid-approval-options">
              {options.map(option => (
                <OptionRow
                  key={option.id}
                  option={option}
                  type={multiSelect ? 'checkbox' : 'radio'}
                  name={`${groupId}:${question.id}`}
                  checked={selected.includes(option.id)}
                  onSelect={() => { seat.actions.toggleOption(question.id, option.id, multiSelect) }}
                />
              ))}
            </div>
            {primary !== undefined && question.id === primary.id && (
              <Input
                className="aaid-approval-other"
                value={seat.draft.text}
                placeholder={t('question.other')}
                aria-label={t('question.other')}
                onChange={(event) => { seat.actions.setText(event.target.value) }}
              />
            )}
          </fieldset>
        )
      })}
    </div>
  )
}

/** The mode rows: a radio choice the card's primary button confirms. */
function ModeRows({ choices, seat, t }: {
  readonly choices: readonly AaidPendingOptionView[]
  readonly seat: AnswerSeat
  readonly t: ApprovalTranslate
}) {
  const groupId = useId()
  return (
    <div className="aaid-approval-options" role="radiogroup" aria-label={t('mode.switch')}>
      {choices.map(option => (
        <OptionRow
          key={option.id}
          option={option}
          type="radio"
          name={groupId}
          checked={seat.draft.modeId === option.id}
          onSelect={() => { seat.actions.selectMode(option.id) }}
          note={option.tone === 'deny' ? t('mode.danger') : undefined}
        />
      ))}
    </div>
  )
}

/** Provider actions the card's three verbs cannot express. */
function ExtraActions({ view, seat }: { readonly view: AaidPendingView; readonly seat: AnswerSeat }) {
  const extras = extraOptionsOf(view)
  if (extras.length === 0) return null
  return (
    <div className="aaid-approval-extra">
      {extras.map(option => (
        <button
          key={option.id}
          type="button"
          className="aaid-approval-action"
          data-aaid-approval-option={option.id}
          onClick={() => { void seat.answerOption(option.id).catch(() => {}) }}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** One selectable row: a native control plus the provider's label and copy. */
function OptionRow({ option, type, name, checked, onSelect, note }: {
  readonly option: AaidPendingOptionView
  readonly type: 'radio' | 'checkbox'
  readonly name: string
  readonly checked: boolean
  readonly onSelect: () => void
  /** Extra tone marker shown next to the label (a dangerous mode, …). */
  readonly note?: string | undefined
}) {
  return (
    <label className="aaid-approval-option" data-aaid-approval-option={option.id} data-selected={checked ? 'true' : 'false'}>
      <input type={type} name={name} checked={checked} onChange={onSelect} />
      <span className="aaid-approval-option-text">
        <span className="aaid-approval-option-label">
          {option.label}
          {note !== undefined && <span className="aaid-approval-danger">{note}</span>}
        </span>
        {option.description !== undefined && <span className="aaid-approval-option-desc">{option.description}</span>}
      </span>
    </label>
  )
}
