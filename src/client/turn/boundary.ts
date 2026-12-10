/**
 * Turn boundaries: which finished turn the tail surfaces belong to, and which
 * message identity the external agent needs to rewind or fork at that boundary.
 *
 * ## Two identities, one boundary
 *
 * A turn has two independent message identities:
 *
 * * the **DSH** side — the durable `MessageId` of the closing assistant message,
 *   which the Chat transcript owns (`conversation.chat.assistant-actions`
 *   receives it; `conversation.chat.turnTail` does not);
 * * the **provider** side — the Paseo agent's own `messageId`, the only identity
 *   `rewindAgent` and `buildAgentForkContext` accept.
 *
 * The tail surfaces must speak the provider side, because the Host forwards the
 * id straight to the daemon (`src/host/paseo/link.ts` `rewind`/`forkContext`).
 * A DSH-side id there would be refused by the agent, whose transcript never
 * contained it. The DSH id is therefore *not* what this module returns: it is
 * only useful for describing a boundary in the transcript, which the Chat
 * surfaces already do on their own.
 *
 * The shipped control projection does not carry provider message ids yet, so
 * {@link providerMessageOf} reads a field that is absent today and returns
 * `undefined`; the rewind affordance then explains itself instead of sending an
 * id the daemon cannot honour. See the module report for the exact
 * `src/shared/control.ts` + `src/host/**` patch that turns this on without
 * touching this file: the field shape read below (`turnBoundaries` rows of
 * `{ turn, messageId }`) is the proposed contract.
 *
 * @module all-agents-in-dsh/client/turn/boundary
 */

import type { AaidSessionControlView } from '../../shared/control.js'

/**
 * Structural subset of the Chat turn location these surfaces read.
 *
 * Restated instead of imported from `dsh-client-ui-chat` so the turn area stays
 * readable on its own: the owner props are structurally compatible, and this is
 * the exact pair of fields used (`turn` for identity, `status` for "finished").
 */
export interface TurnBoundary {
  /** 1-based turn number inside the Session. */
  readonly turn: number
  /** Whether the turn is still running, closed, or unknown to the assembler. */
  readonly status: 'open' | 'closed' | 'unknown'
}

/**
 * Whether a turn is finished enough to rewind or fork at.
 *
 * An `open` turn has no closing message to cut at, and rewinding into the turn
 * that is still running would desynchronize the agent from the transcript.
 *
 * @param boundary - the tail's turn.
 * @returns true for a closed turn.
 */
export function isFinishedTurn(boundary: TurnBoundary): boolean {
  return boundary.status === 'closed'
}

/** Rewind scopes the daemon offers, in increasing destructiveness. */
export type RewindMode = 'conversation' | 'files' | 'both'

/** Rewind scopes in menu order. */
export const REWIND_MODES: readonly RewindMode[] = ['conversation', 'files', 'both']

/**
 * One provider-side boundary, as projected by the proposed control contract.
 *
 * Never imported from `shared/control.ts`: the field does not exist there yet,
 * and adding it here as a restated shape keeps this module compiling before and
 * after the Host patch.
 */
interface ProviderBoundary {
  readonly turn: number
  readonly messageId: string
}

/**
 * Read the wire ids of provider boundaries off a control projection.
 *
 * The projection arrives over HTTP/JSON, so every field is probed defensively: a
 * future Host that also projects boundary *cursors* must not break this reader.
 *
 * @param control - the Session's control projection.
 * @returns the boundaries the projection carried, possibly none.
 */
function providerBoundariesOf(control: AaidSessionControlView | undefined): readonly ProviderBoundary[] {
  if (control === undefined) return []
  const raw = (control as unknown as { readonly turnBoundaries?: unknown }).turnBoundaries
  if (!Array.isArray(raw)) return []
  const boundaries: ProviderBoundary[] = []
  for (const entry of raw as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const turn = record['turn']
    const messageId = record['messageId']
    if (typeof turn !== 'number' || !Number.isSafeInteger(turn)) continue
    if (typeof messageId !== 'string' || messageId === '') continue
    boundaries.push({ turn, messageId })
  }
  return boundaries
}

/**
 * The agent's own message id closing one finished turn, when the Host projects it.
 *
 * @param control - the Session's control projection.
 * @param turn - 1-based turn number from the tail owner props.
 * @returns the provider message id, or undefined when the projection has none.
 */
export function providerMessageOf(
  control: AaidSessionControlView | undefined,
  turn: number,
): string | undefined {
  return providerBoundariesOf(control).find(boundary => boundary.turn === turn)?.messageId
}
