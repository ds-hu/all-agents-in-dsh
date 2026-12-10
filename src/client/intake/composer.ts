/**
 * Putting `/<name> ` into the composer, the one way DSH itself does it.
 *
 * Picking a row must land plain text, not a DSH command chip: the external agent
 * interprets its own `/` syntax, and a claim would run a *harness* command
 * instead. So the insert is the pipeline's own text insertion —
 * `slash/input-insert-text` on the Session's scope — which is what the shipped
 * slash menu uses after a pick (`input-trigger`'s `execute`). Going through that
 * event rather than the facade's `setDraft` keeps three things that matter:
 *
 * * the span carries the editor revision, so a draft that changed while the panel
 *   was open is refused instead of overwriting the person's typing,
 * * inline reference chips elsewhere in the draft survive (`setDraft` would
 *   flatten them to text), and
 * * the editor owns the mutation, so undo, caret placement and the composer's
 *   own height all behave as they do for a normal keystroke.
 *
 * The span is computed *here*, from a snapshot read at pick time, which is why
 * this call site does not need a trigger hit: appending at the end of the draft is
 * always a valid, current-revision span.
 *
 * @module all-agents-in-dsh/client/intake/composer
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AaidSessionInput } from './faces.js'
import { conversationInputOf, sessionsOf } from './faces.js'

/** What one insertion attempt did. */
export type InsertOutcome = 'ok' | 'busy' | 'no-scope'

/**
 * Insert one command reference at the end of the composer's draft.
 *
 * @param ctx - browser-half plugin context (used only as a service locator).
 * @param sessionId - DSH Session identity owning the composer.
 * @param name - command name without its leading slash.
 * @returns what happened; the caller owns the localized message for the failures.
 */
export function insertAgentCommand(ctx: Context, sessionId: string, name: string): InsertOutcome {
  const actx = sessionsOf(ctx)?.scope(sessionId)
  if (actx === undefined) return 'no-scope'
  const resolver = conversationInputOf(ctx)
  if (resolver === undefined) return 'no-scope'
  let input: AaidSessionInput
  try {
    input = resolver.input.for(actx)
  } catch {
    // The Session is not retained (closed while the panel was open, or the shell
    // was never assembled): there is no composer to put text into.
    return 'no-scope'
  }
  // Two attempts: the first can lose a race with a keystroke (the span's revision
  // moved), and re-reading the snapshot is exactly the retry the CAS design asks
  // for. A second refusal means the composer is genuinely busy.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const state = input.state.getSnapshot()
    if (state.phase !== 'plain') return 'busy'
    const text = referenceText(state.draft, name)
    const end = state.draft.length
    // `actx` is passed as the dispatch receiver on purpose: every Session scope
    // registers its own listeners for this event, and the scope tag is what limits
    // the dispatch to this Session's shell. Without it the insert would reach
    // every open composer.
    const accepted = actx.bail(actx, 'slash/input-insert-text', {
      text,
      span: { start: end, end, draftRev: state.draftRev },
    }) === true
    if (accepted) {
      input.focus()
      return 'ok'
    }
  }
  return 'busy'
}

/**
 * Compose the text to insert, separating it from whatever the draft already says.
 *
 * A command starts a line, so a draft that ends mid-sentence gets its own line
 * first; an empty or already-terminated draft gets the reference alone.
 *
 * @param draft - the composer's current text projection.
 * @param name - command name without its leading slash.
 * @returns the reference, with its trailing space.
 */
function referenceText(draft: string, name: string): string {
  const reference = `/${name} `
  if (draft.length === 0) return reference
  return /[\s]$/u.test(draft) ? reference : `\n${reference}`
}

/**
 * Surface one message on the Session's own composer.
 *
 * Used for the failures of a pick: the panel has already closed, and the composer
 * is the surface the person is looking at. A Session without a reachable shell has
 * no notice board at all, so that case stays silent rather than throwing from a
 * click handler.
 *
 * @param ctx - browser-half plugin context.
 * @param sessionId - DSH Session identity.
 * @param level - severity tier (`error` for a refused pick).
 * @param text - localized notice body.
 */
export function notifyComposer(
  ctx: Context,
  sessionId: string,
  level: 'info' | 'error',
  text: string,
): void {
  const actx = sessionsOf(ctx)?.scope(sessionId)
  if (actx === undefined) return
  try {
    conversationInputOf(ctx)?.input.for(actx).notify(level, text)
  } catch {
    // No shell: nothing to notify through.
  }
}
