/**
 * Pure lookup and gating helpers for `conversation.chat.assistant-actions`
 * (`AaidRewindAction` and `AaidForkAction`).
 *
 * Kept React- and primitives-free so `tsconfig.test.json` compiles it for
 * direct `node:test` verification.
 *
 * @module all-agents-in-dsh/client/surfaces/turn-actions-logic
 */

import type { AaidSessionView, AaidTurnBoundaryView } from '../../shared/protocol.js'

/** Minimal view of a `ChatSnapshot` read to resolve a turn-tail's `dshTurn`. */
export interface ChatSnapshotLike {
  readonly nodes?: {
    values(): Iterable<unknown>
  }
}

/** Resolved owning turn of one assistant-actions row. */
export interface AssistantMessageTurn {
  readonly turn: number
  readonly branchUnavailable: boolean
}

/**
 * Locate the `turn-tail` node whose closing assistant message matches
 * `messageId` and return its owning DSH turn number. Avoids DOM scraping
 * completely.
 */
export function turnOfAssistantMessage(
  snapshot: ChatSnapshotLike | undefined,
  messageId: string | undefined,
): AssistantMessageTurn | undefined {
  if (snapshot?.nodes === undefined || messageId === undefined || messageId === '') return undefined
  for (const raw of snapshot.nodes.values()) {
    if (typeof raw !== 'object' || raw === null) continue
    const node = raw as {
      readonly kind?: unknown
      readonly data?: {
        readonly turn?: unknown
        readonly branchUnavailable?: unknown
        readonly closing?: {
          readonly finalNode?: { readonly messageId?: unknown } | null
        } | null
      }
    }
    if (node.kind !== 'turn-tail') continue
    if (node.data?.closing?.finalNode?.messageId !== messageId) continue
    if (typeof node.data.turn !== 'number' || !Number.isInteger(node.data.turn) || node.data.turn < 1) continue
    return {
      turn: node.data.turn,
      branchUnavailable: node.data.branchUnavailable === true,
    }
  }
  return undefined
}

/** Find the persisted completed-turn boundary matching `turn`, if any. */
export function boundaryForTurn(
  view: Pick<AaidSessionView, 'turnBoundaries'> | undefined,
  turn: number | undefined,
): AaidTurnBoundaryView | undefined {
  if (view === undefined || turn === undefined) return undefined
  return view.turnBoundaries.find(candidate => candidate.dshTurn === turn)
}

/** Localized aria-labels used by DSH's native branch button inside `[data-turn-tail]`. */
export const HOST_BRANCH_LABELS = [
  '在新对话中分支',
  'Branch into a new conversation',
] as const

/** One-shot DOM probe verifying native branch labels still match DSH copy. */
export function findHostBranchButton(doc: Document | undefined): Element | null {
  if (doc === undefined) return null
  if (doc.querySelector('[data-turn-tail]') === null) return null
  const selector = HOST_BRANCH_LABELS
    .map(label => `[data-turn-tail] button[aria-label="${label}"]:not([data-aaid-fork])`)
    .join(', ')
  return doc.querySelector(selector)
}
