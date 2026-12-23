/**
 * Composer-chain adapter for AAID tool-permission questions (`aaid-perm:*`).
 *
 * Follows DSH's own `dsh-cua/src/client/ApplicationApproval.tsx` blueprint:
 * `dsh-client-ui-user-questions` only renders `plan-review` intents directly,
 * so this small chain entry intercepts AAID's `approval`-intent questions
 * (at `priority: -1`, ahead of `QuestionComposer`) and renders them through
 * the shipped `conversation.approval.card` factory without creating a second
 * request/answer lifetime.
 *
 * Uses structural types so `package-lock.json` stays free of extra
 * devDependencies while `dsh.client.inject` guarantees the approval factory
 * loads first.
 *
 * @module all-agents-in-dsh/client/surfaces/approval-panel
 */

import type { ReactNode } from 'react'

/** Prefix emitted by `src/host/runtime/interaction-bridge.ts` for tool approvals. */
export const AAID_APPROVAL_PREFIX = 'aaid-perm:'

/** Narrow approval intent matching `@deepseek-ai/dsh-user-questions/types`. */
interface ApprovalIntentLike {
  readonly kind: 'approval'
  readonly approve: string
  readonly reject: string
  readonly remember?: { readonly approve: string; readonly reject: string }
  readonly subject?: { readonly name: string; readonly icon?: string }
}

/** Narrow single question item inside a pending question carrier. */
interface PendingQuestionItemLike {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly intent?: { readonly kind?: string } & Partial<ApprovalIntentLike>
}

/** Narrow pending-question carrier matching `PendingQuestion`. */
export interface PendingQuestionLike {
  readonly kind: 'question'
  readonly key: string
  readonly questions: readonly PendingQuestionItemLike[]
  readonly snapshot: () => { readonly channel: string; readonly closed: boolean }
  readonly answer: (answer: { readonly answers: readonly [{ readonly id: string; readonly selected: readonly string[] }] }) => Promise<void>
}

/** Matched payload returned by {@link selectAaidApproval}. */
export interface MatchedAaidApproval {
  readonly pending: PendingQuestionLike
  readonly item: PendingQuestionItemLike
  readonly intent: ApprovalIntentLike
}

/**
 * Elect AAID's reducible `approval`-intent tool permission requests; decline
 * everything else so `QuestionComposer` and `ApprovalPanel` handle their own.
 */
export function selectAaidApproval(owner: { readonly pendingInteraction?: unknown }): MatchedAaidApproval | null {
  const candidate = owner.pendingInteraction as Partial<PendingQuestionLike> | null | undefined
  if (candidate?.kind !== 'question' || !Array.isArray(candidate.questions) || candidate.questions.length !== 1) return null
  const item = candidate.questions[0]
  if (item === undefined || typeof item.id !== 'string' || !item.id.startsWith(AAID_APPROVAL_PREFIX)) return null
  const intent = item.intent
  if (intent?.kind !== 'approval' || typeof intent.approve !== 'string' || typeof intent.reject !== 'string') return null
  if (typeof candidate.snapshot !== 'function' || typeof candidate.answer !== 'function') return null
  return {
    pending: candidate as PendingQuestionLike,
    item,
    intent: intent as ApprovalIntentLike,
  }
}

/** Props passed to {@link AaidApprovalPanel} by the composer chain. */
export interface AaidApprovalPanelProps {
  readonly matched: MatchedAaidApproval
  readonly renderFactorySlot: (
    name: string,
    props: Record<string, unknown>,
    options?: { readonly fallback?: ReactNode },
  ) => ReactNode
}

/**
 * Render the matched AAID tool permission through DSH's shared
 * `conversation.approval.card` factory.
 */
export function AaidApprovalPanel({ matched, renderFactorySlot }: AaidApprovalPanelProps): ReactNode {
  const { pending, item, intent } = matched
  const answer = (label: string): Promise<void> =>
    pending.answer({ answers: [{ id: item.id, selected: [label] }] })

  return renderFactorySlot('conversation.approval.card', {
    requestKey: pending.key,
    title: item.question,
    ...(item.detail === undefined ? {} : { description: item.detail }),
    ...(intent.subject === undefined ? {} : { subject: intent.subject }),
    allowLabel: intent.approve,
    canAnswer: () => {
      const snap = pending.snapshot()
      return snap.channel !== 'none' && !snap.closed
    },
    onAllow: () => answer(intent.approve),
    onReject: () => answer(intent.reject),
    ...(intent.remember === undefined ? {} : {
      remember: {
        onAllow: () => answer(intent.remember!.approve),
        onReject: () => answer(intent.remember!.reject),
      },
    }),
  })
}
