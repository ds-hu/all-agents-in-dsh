/**
 * The body seat of the reused approval card.
 *
 * The shipped card renders `conversation.approval.detail` as its body content —
 * but only when it is given a `callId` — and the seat is a **single** slot: one
 * entry wins for the whole page, and a second registration at the same rank
 * throws. The chat package already owns that entry, so the only way to put our
 * body inside the shipped card is to take the seat and keep the shipped
 * behaviour for everything that is not ours. That is what this module does:
 *
 * * `callId` is ours (`AaidPendingInteraction.callId`) → the kind's body, with
 *   the draft seat the card's own React tree already provides through context;
 * * any other `callId` → the correlated tool call's command line, which is what
 *   the shipped `ApprovalCommand` renders. Those paragraphs are a restatement of
 *   the shipped selector rather than a call into it: a single slot cannot chain,
 *   and a native approval losing its command line would be a real regression
 *   (that line is the security-relevant part of a permission card).
 *
 * If this component ever throws, the renderer's per-entry boundary makes the
 * cell abdicate and the shipped entry renders after all, so the fallback is
 * automatic rather than silent.
 *
 * @module all-agents-in-dsh/client/approval/detail
 */

import { useContext } from 'react'
import type { AaidPendingView } from '../../shared/control.js'
import { AnswerSeatContext } from './answer.js'
import { ApprovalBody } from './bodies.js'
import type { ApprovalTranslate } from './locales.js'

/** Chat transcript snapshot, restated to the one field the card's detail reads. */
interface ChatSnapshotLike {
  readonly nodes?: ReadonlyMap<string, ChatNodeLike> | undefined
}

/** One transcript node; only tool calls carry a correlated root. */
interface ChatNodeLike {
  readonly kind?: string | undefined
  readonly data?: { readonly root?: unknown } | undefined
}

/** The selector-hook shape of `useChat` (a Session standard prop from the chat package). */
type ChatSelectorHook = <T>(selector: (snapshot: ChatSnapshotLike) => T) => T

/** Props the card hands its detail seat. */
export interface ApprovalDetailProps {
  /** Call id the card was given; ours is synthetic and encodes Session + request. */
  readonly callId: string
  /** The pending seat's own lookup (injected face of this entry). */
  readonly aaidPendingOf: (callId: string) => AaidPendingView | undefined
  /** This area's translator (`locale: aaidApproval`). */
  readonly t: ApprovalTranslate
  /** Chat selector hook, present because the seat is Session-scoped. */
  readonly useChat?: unknown
}

/**
 * Render the approval card's body.
 *
 * @param props - call id, lookup, translator and the chat selector hook.
 * @returns our kind's body, or the shipped command line for a shipped approval.
 */
export function ApprovalDetail(props: ApprovalDetailProps) {
  const seat = useContext(AnswerSeatContext)
  const view = seat === undefined ? undefined : props.aaidPendingOf(props.callId)
  // Unconditional on purpose: the detail entry is mounted for shipped approvals
  // too, and a hook that appears only for some owners would break hook order the
  // moment a request is answered.
  const useChat = props.useChat as ChatSelectorHook | undefined
  const shipped = useChat === undefined ? null : useChat(snapshot => commandOf(snapshot, props.callId))
  if (view === undefined || seat === undefined) return <>{shipped}</>
  return <ApprovalBody view={view} seat={seat} t={props.t} />
}

/**
 * The command a correlated tool call carries (a shell `command`, or the text
 * `terminal_send` types into a terminal).
 *
 * Mirrors the shipped selector so a shipped approval card keeps printing exactly
 * the line it printed before this plugin took the seat.
 *
 * @param snapshot - chat transcript snapshot.
 * @param callId - the correlated call id from the card.
 * @returns the command text, or null when no correlated call carries one.
 */
function commandOf(snapshot: ChatSnapshotLike, callId: string): string | null {
  const nodes = snapshot.nodes
  if (nodes === undefined || typeof nodes.values !== 'function') return null
  for (const node of nodes.values()) {
    if (node.kind !== 'tool-call') continue
    const root = node.data?.root
    if (root === null || typeof root !== 'object') continue
    const call = root as Record<string, unknown>
    // `phase === 'start'` selects the opening half of the call and `'kind' in
    // call` rejects a nested variant, exactly like the shipped selector.
    if (call['callId'] !== callId || call['phase'] !== 'start' || 'kind' in call) continue
    const command = commandOfArgs(call['name'], call['argsRaw'])
    if (command !== undefined) return command
  }
  return null
}

/**
 * Read the command out of one call's raw arguments.
 *
 * @param name - tool name the call was made under.
 * @param argsRaw - the call's JSON arguments as sent.
 * @returns the non-empty command text, or undefined for unusable arguments.
 */
function commandOfArgs(name: unknown, argsRaw: unknown): string | undefined {
  if (typeof argsRaw !== 'string') return undefined
  try {
    const args = JSON.parse(argsRaw) as Record<string, unknown>
    const command = name === 'terminal_send' ? args['text'] : args['command']
    return typeof command === 'string' && command.length > 0 ? command : undefined
  } catch {
    return undefined
  }
}
