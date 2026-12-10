/**
 * The answer state of one pending card.
 *
 * One request owns one of these: what the person has picked so far, which option
 * each of the card's three verbs sends, and the feedback line the body shows
 * when a submission is refused. It lives above the reused card because the card
 * renders its body through a *separate* slot entry (see `approval/detail.tsx`),
 * so the two halves share it through React context instead of props:
 *
 * ```
 * RequestCard (state, card handlers) ──provide──▶ ApprovalBody (rows, inputs)
 * ```
 *
 * Two rules the protocol forces:
 *
 * * a form's real payload rides `selections`/`text`, so the answer envelope
 *   repeats the primary question's first option id (`options.ts`);
 * * a refused submission must *reject*: the shipped card only re-enables its
 *   buttons when the send promise fails, so a silent `return` would leave the
 *   card disabled forever.
 *
 * @module all-agents-in-dsh/client/approval/answer
 */

import { createContext, useCallback, useMemo, useState } from 'react'
import type { AaidPendingAnswer, AaidPendingQuestionView, AaidPendingView } from '../../shared/control.js'
import type { AaidPendingDomain, AaidPendingInteraction } from './interaction.js'
import type { ApprovalTranslate } from './locales.js'
import { allowOptionOf, alwaysOptionOf, denyOptionOf, envelopeOptionOf, modeChoicesOf } from './options.js'

/** What the person has filled in so far. */
export interface AnswerDraft {
  /** Selected option ids per question id. */
  readonly selections: Readonly<Record<string, readonly string[]>>
  /** The free-form answer (one field: `AaidPendingAnswer` carries one text). */
  readonly text: string
  /** Selected mode row (`kind: 'mode'`). */
  readonly modeId: string | undefined
}

/** Draft mutators handed to the body renderers. */
export interface AnswerActions {
  /** Select or deselect one option of one question. */
  readonly toggleOption: (questionId: string, optionId: string, multiSelect: boolean) => void
  /** Replace the free-form answer. */
  readonly setText: (text: string) => void
  /** Pick the mode row the card's primary button will switch to. */
  readonly selectMode: (modeId: string) => void
}

/** The per-request state the card's body renders (shared through context). */
export interface AnswerSeat {
  readonly draft: AnswerDraft
  readonly actions: AnswerActions
  /** Validation hint (`question.incomplete`), cleared on the next edit. */
  readonly hint: string | undefined
  /** Host-authored failure text of the last attempt. */
  readonly error: string | undefined
  /** Answer with one provider option verbatim (the card's three verbs cannot reach it). */
  readonly answerOption: (optionId: string) => Promise<void>
}

/** Everything one card needs to answer its request. */
export interface ApprovalAnswer {
  /** State for the body rendered inside the card. */
  readonly seat: AnswerSeat
  /** Acceptance guard for the card (`ApprovalCardInput.canAnswer`). */
  readonly canAnswer: () => boolean
  /** The card's primary verb. */
  readonly allow: () => Promise<void>
  /** The card's reject verb. */
  readonly reject: () => Promise<void>
  /** The provider's persistent action, absent when it offers none. */
  readonly always: (() => Promise<void>) | undefined
}

/** Context the card body reads its draft seat from (absent for shipped cards). */
export const AnswerSeatContext = createContext<AnswerSeat | undefined>(undefined)

/** Readable text for a caught value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The mode row to preselect.
 *
 * Only a genuine mode list preselects anything: when the request is really a
 * decision (see `modeChoicesOf`), a preselected id would make the card's Allow
 * button send whichever action happened to sort first.
 */
function initialModeOf(view: AaidPendingView, currentModeId: string | undefined): string | undefined {
  const choices = modeChoicesOf(view)
  const candidate = choices.find(option => option.id !== currentModeId) ?? choices[0]
  return candidate?.id
}

/** Draft of a fresh request. */
function initialDraft(view: AaidPendingView, currentModeId: string | undefined): AnswerDraft {
  return {
    selections: {},
    text: '',
    modeId: view.kind === 'mode' ? initialModeOf(view, currentModeId) : undefined,
  }
}

/**
 * The first question the person still has to answer.
 *
 * The free-form field belongs to the primary question (the answer envelope has a
 * single `text`), so text alone satisfies that one and no other.
 */
function unansweredQuestionOf(view: AaidPendingView, draft: AnswerDraft): AaidPendingQuestionView | undefined {
  const questions = view.questions ?? []
  const primary = questions[0]
  for (const question of questions) {
    const selected = draft.selections[question.id] ?? []
    if (selected.length > 0) continue
    if (primary !== undefined && question.id === primary.id && draft.text.trim() !== '') continue
    return question
  }
  return undefined
}

/** The answered part of the form, or undefined when nothing was selected. */
function selectionsOf(view: AaidPendingView, draft: AnswerDraft): Readonly<Record<string, readonly string[]>> | undefined {
  const entries: [string, readonly string[]][] = []
  for (const question of view.questions ?? []) {
    const selected = draft.selections[question.id]
    if (selected !== undefined && selected.length > 0) entries.push([question.id, selected])
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

/**
 * Own one request's answer state.
 *
 * Called from a component keyed by the request, so nothing here has to reset
 * itself when a new request replaces the old one.
 *
 * @param interaction - the request being answered.
 * @param domain - publication/answer channel of the pending seat.
 * @param t - this area's translator.
 * @returns the draft seat plus the three verbs the card renders.
 */
export function useApprovalAnswer(
  interaction: AaidPendingInteraction,
  domain: AaidPendingDomain,
  t: ApprovalTranslate,
): ApprovalAnswer {
  const view = interaction.view
  const [draft, setDraft] = useState<AnswerDraft>(() => initialDraft(view, domain.modeOf(interaction.sessionId)))
  const [hint, setHint] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)

  const actions = useMemo<AnswerActions>(() => ({
    toggleOption: (questionId, optionId, multiSelect) => {
      setHint(undefined)
      setDraft((current) => {
        const selected = current.selections[questionId] ?? []
        const has = selected.includes(optionId)
        const next = multiSelect
          ? (has ? selected.filter(id => id !== optionId) : [...selected, optionId])
          : (has ? [] : [optionId])
        return { ...current, selections: { ...current.selections, [questionId]: next } }
      })
    },
    setText: (text) => {
      setHint(undefined)
      setDraft(current => ({ ...current, text }))
    },
    selectMode: (modeId) => {
      setHint(undefined)
      setDraft(current => ({ ...current, modeId }))
    },
  }), [])

  const send = useCallback(async (answer: AaidPendingAnswer): Promise<void> => {
    setHint(undefined)
    setError(undefined)
    try {
      await domain.submit(interaction, answer)
    } catch (cause) {
      // Surface the Host's own words in the body, then re-throw: the card only
      // re-enables its buttons when the send promise rejects.
      setError(t('answer.failed', { message: messageOf(cause) }))
      throw cause
    }
  }, [domain, interaction, t])

  const allow = useCallback(async (): Promise<void> => {
    // A question request whose form could not be parsed still arrives as
    // `kind: 'question'` with no questions: the card's own allow is the only
    // answer such a request can take, so it must not go down the form path.
    if (view.kind === 'question' && (view.questions?.length ?? 0) > 0) {
      if (unansweredQuestionOf(view, draft) !== undefined) {
        setHint(t('question.incomplete'))
        throw new Error('the answer form is incomplete')
      }
      const selections = selectionsOf(view, draft)
      const text = draft.text.trim()
      await send({
        optionId: envelopeOptionOf(view, draft.selections),
        ...(text === '' ? {} : { text }),
        ...(selections === undefined ? {} : { selections }),
      })
      return
    }
    if (view.kind === 'mode') {
      await send({ optionId: draft.modeId ?? allowOptionOf(view)?.id ?? '' })
      return
    }
    await send({ optionId: allowOptionOf(view)?.id ?? '' })
  }, [draft, send, t, view])

  const reject = useCallback(async (): Promise<void> => {
    // A refusal is an external decision, so every one names itself: a run that showed a
    // request denied 0.7 s after it arrived had no other way to say who refused it.
    console.info(`aaid approval: reject pressed for ${view.requestId} (${view.kind})`)
    await send({ optionId: denyOptionOf(view)?.id ?? '' })
  }, [send, view])

  const alwaysAction = useCallback(async (): Promise<void> => {
    await send({ optionId: alwaysOptionOf(view)?.id ?? '' })
  }, [send, view])

  const answerOption = useCallback(async (optionId: string): Promise<void> => {
    await send({ optionId })
  }, [send])

  const canAnswer = useCallback((): boolean => domain.canAnswer(interaction.sessionId), [domain, interaction])

  const seat = useMemo<AnswerSeat>(
    () => ({ draft, actions, hint, error, answerOption }),
    [actions, answerOption, draft, error, hint],
  )

  return {
    seat,
    canAnswer,
    allow,
    reject,
    always: alwaysOptionOf(view) === undefined ? undefined : alwaysAction,
  }
}
