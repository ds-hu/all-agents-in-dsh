/**
 * The intake area's imperative face, built once per plugin mount.
 *
 * The three surfaces of this area (the `/` source, the `+` entry and the panel)
 * are mounted by three different registries and cannot see each other. What they
 * share is *behavior*: open the panel, close it, read the catalog, put a pick into
 * the composer. That behavior needs the plugin context, the read model and the
 * localized copy — all of which exist at mount time — so it is closed over once
 * here and handed to each surface as data.
 *
 * Keeping it in one object is also what makes the surfaces dumb: the panel renders
 * state and calls {@link IntakeActions.pick}, and the copy for a failure lives
 * next to the action that produces it instead of being re-derived by each caller.
 *
 * @module all-agents-in-dsh/client/intake/actions
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AaidCommandView } from '../../shared/control.js'
import type { AaidClientStore } from '../store.js'
import { ensureCommands, prewarmCommands } from './commands.js'
import { insertAgentCommand, notifyComposer } from './composer.js'
import type { IntakeTranslate } from './locales.js'
import type { IntakePanelState } from './ui-state.js'

/** What the surfaces may ask the area to do. */
export interface IntakeActions {
  /** Show one Session's panel. */
  open(sessionId: string): void
  /** Hide one Session's panel. */
  close(sessionId: string): void
  /** Read one Session's catalog, waiting for the on-demand fetch when needed. */
  load(sessionId: string, signal: AbortSignal): Promise<readonly AaidCommandView[]>
  /** Start the catalog fetch when a Session scope comes alive. */
  prewarm(sessionId: string): void
  /**
   * Put one command reference into the composer and close the panel.
   *
   * A refusal is surfaced on the composer itself (`notify`), not in the panel:
   * the panel is already gone by then, and the composer is where the person will
   * look after a pick.
   *
   * @param sessionId - DSH Session identity.
   * @param name - command name without its leading slash.
   */
  pick(sessionId: string, name: string): void
}

/**
 * Build the area's actions.
 *
 * @param ctx - browser-half plugin context (a service locator only).
 * @param store - shared read model.
 * @param ui - panel open/close state.
 * @param t - translate bound to this area's namespace.
 * @returns the actions the surfaces call.
 */
export function intakeActions(
  ctx: Context,
  store: AaidClientStore,
  ui: IntakePanelState,
  t: IntakeTranslate,
): IntakeActions {
  return {
    open: (sessionId) => { ui.show(sessionId) },
    close: (sessionId) => { ui.hide(sessionId) },
    load: (sessionId, signal) => ensureCommands(store, sessionId, signal),
    prewarm: (sessionId) => { prewarmCommands(store, sessionId) },
    pick: (sessionId, name) => {
      ui.hide(sessionId)
      const outcome = insertAgentCommand(ctx, sessionId, name)
      if (outcome === 'ok') return
      notifyComposer(
        ctx,
        sessionId,
        'error',
        outcome === 'busy' ? t('panel.insertFailed') : t('panel.noScope'),
      )
    },
  }
}
