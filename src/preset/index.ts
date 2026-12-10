/**
 * The preset-side row: what makes an AAID session drive the *external* agent
 * instead of running its own loop.
 *
 * The AAID preset deliberately mounts no first-party tools — the external agent
 * brings its own — so this row has nothing to register and one thing to mount:
 * the preset-scoped listeners that hand each claimed turn to `ctx.aaid`.
 *
 * It is a separate plugin (and a separate package subpath) because a preset
 * declaration resolves component names against the *profile*, never against the
 * patch file that inserted the row: `all-agents-in-dsh/preset` is a real export,
 * a relative `./preset.js` would not resolve there.
 *
 * @module all-agents-in-dsh/preset
 */

import type { Context } from '@deepseek-ai/cordis'
import { installAaidPreset } from './aaid-listeners.js'

/** Cordis plugin name of this row. */
export const name = 'all-agents-in-dsh/preset'

/** The preset scope needs the Host service. */
export const inject = ['aaid']

/**
 * Mount the AAID preset listeners for this preset scope.
 *
 * @param ctx - the preset scope's context; its lifetime owns the listeners.
 */
export function apply(ctx: Context): void {
  if (ctx.get('aaid') === undefined) {
    ctx.logger?.warn?.('all-agents-in-dsh/preset: the Host half is not loaded; external turns will not be driven')
    return
  }
  installAaidPreset(ctx)
}
