/**
 * The preset-side row: what makes an AAID session execute the *external* agent's
 * tool calls instead of running its own.
 *
 * The AAID preset deliberately mounts no first-party tools — the external agent
 * brings its own — so this row has nothing to register and one thing to select:
 * the executor. DSH dispatches a batch through the executor selected for the
 * calling scope, and this row's scope is the preset, so the selection applies to
 * AAID sessions only. An ordinary DSH session keeps the native executor.
 *
 * It is a separate plugin (and a separate package subpath) because a preset
 * declaration resolves component names against the *profile*, never against the
 * patch file that inserted the row: `all-agents-in-dsh/preset` is a real export,
 * a relative `./preset.js` would not resolve there.
 *
 * @module all-agents-in-dsh/preset
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '../shared/context.ts'

/** Cordis plugin name of this row. */
export const name = 'all-agents-in-dsh/preset'

/** The preset scope needs the Host service and the scoped tool registry. */
export const inject = ['aaid', 'tools']

/**
 * Select the AAID executor for this preset scope.
 *
 * @param ctx - the preset scope's context; its lifetime owns the selection.
 */
export function apply(ctx: Context): void {
  if (ctx.get('aaid') === undefined) {
    ctx.logger?.warn?.('all-agents-in-dsh/preset: the Host half is not loaded; external tool calls will not settle')
    return
  }
  ctx.aaid.installToolExecutor(ctx)
}
