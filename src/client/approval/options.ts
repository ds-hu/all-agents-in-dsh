/**
 * How one pending request's options become the card's three decisions.
 *
 * The agent protocol hands over *its own* action list (labels and ids the
 * provider chose), while the shipped approval card offers exactly three verbs:
 * allow once, always allow, reject. This module owns that translation — which
 * provider action each verb sends, and which actions the card cannot express at
 * all — so the card, the body and the answer state never disagree about what a
 * click means.
 *
 * @module all-agents-in-dsh/client/approval/options
 */

import type { AaidPendingOptionView, AaidPendingView } from '../../shared/control.js'

/** The option "allow once" sends: the provider's first allow, else its first action. */
export function allowOptionOf(view: AaidPendingView): AaidPendingOptionView | undefined {
  return view.options.find(option => option.tone === 'allow') ?? view.options[0]
}

/** The option "always allow" sends; absent when the provider offers no persistent action. */
export function alwaysOptionOf(view: AaidPendingView): AaidPendingOptionView | undefined {
  return view.options.find(option => option.tone === 'always')
}

/** The option the card's reject button sends; absent when the provider offers no refusal. */
export function denyOptionOf(view: AaidPendingView): AaidPendingOptionView | undefined {
  return view.options.find(option => option.tone === 'deny')
}

/**
 * The actions the card's three verbs cannot reach.
 *
 * A provider may offer more than one allow, or a neutral action that is neither
 * a refusal nor a plain approval ("tell the agent what to change"). Those are
 * drawn as their own rows in the card body; when the provider's list is exactly
 * one allow / one deny / one always there is nothing left and the body stays
 * free of duplicate buttons.
 *
 * @param view - the pending request whose options are being placed.
 * @returns provider actions outside the card's three verbs, in provider order.
 */
export function extraOptionsOf(view: AaidPendingView): readonly AaidPendingOptionView[] {
  const used = new Set<string>()
  for (const option of [allowOptionOf(view), alwaysOptionOf(view), denyOptionOf(view)]) {
    if (option !== undefined) used.add(option.id)
  }
  return view.options.filter(option => !used.has(option.id))
}

/**
 * The option id a question form sends as its answer envelope.
 *
 * `AaidPendingAnswer` always carries an `optionId`, and the Host reads it *after*
 * the form payload: a selection wins, then this id, then the typed text. So the
 * envelope must name the option the person actually picked — and nothing at all
 * when they answered the primary question with text, or the string "first option"
 * would silently override what they typed.
 *
 * @param view - the pending request; only `kind: 'question'` has questions.
 * @param selections - selected option ids per question id.
 * @returns the primary question's single selection, or '' when it has none.
 */
export function envelopeOptionOf(
  view: AaidPendingView,
  selections: Readonly<Record<string, readonly string[]>>,
): string {
  const primary = view.questions?.[0]
  if (primary === undefined) return ''
  const chosen = selections[primary.id] ?? []
  // Two or more selections belong to a multi-select question; the Host reads
  // them from `selections`, and naming one of them here would be a lie.
  return chosen.length === 1 ? chosen[0] ?? '' : ''
}

/**
 * The request's options when they are a mode list rather than a decision set.
 *
 * The wire's `options` are always the provider's *actions*, and a permission
 * request always carries an allow and a deny — so today a mode request arrives as
 * a decision the card's own three verbs answer, and this returns nothing. A
 * provider that instead asks "which mode?" sends plain choices (no allow/deny
 * behaviour, hence tone `neutral` outright), and those are the rows worth drawing.
 *
 * @param view - a `kind: 'mode'` request.
 * @returns the mode choices, or an empty list when the card should decide.
 */
export function modeChoicesOf(view: AaidPendingView): readonly AaidPendingOptionView[] {
  if (view.kind !== 'mode' || view.options.length < 2) return []
  return view.options.every(option => option.tone === 'neutral') ? view.options : []
}

/**
 * Resolve one question's option ids against the request's shared option list.
 *
 * @param view - the pending request carrying every option the provider sent.
 * @param optionIds - ids the question references.
 * @returns the options that exist, in the question's own order.
 */
export function optionsOf(
  view: AaidPendingView,
  optionIds: readonly string[],
): readonly AaidPendingOptionView[] {
  const options: AaidPendingOptionView[] = []
  for (const id of optionIds) {
    const option = view.options.find(candidate => candidate.id === id)
    if (option !== undefined) options.push(option)
  }
  return options
}
