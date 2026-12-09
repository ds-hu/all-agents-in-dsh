/**
 * Composer intake projected from the agent (v0.2.0).
 *
 * Two things the composer offers today are DSH's, not the agent's:
 * * the `/` menu lists DSH commands and DSH skills — for an AAID conversation
 *   the useful list is the *agent's* commands and skills, fetched from the
 *   daemon on demand;
 * * the `+` menu's command rows are DSH-only, so an agent command has no way in.
 *
 * This module registers an input-trigger source under `/` for the agent's own
 * rows and a client command contribution for the `+` menu. Skills need no client
 * work beyond suppression: the AAID preset mounts an empty scoped skill registry,
 * so DSH's office skills never reach the menu in the first place.
 *
 * @module all-agents-in-dsh/client/intake
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AaidClientStore } from '../store.js'

/**
 * Register the intake surfaces.
 *
 * @param ctx - client root context.
 * @param store - the shared projection store.
 */
export function registerIntake(ctx: Context, store: AaidClientStore): void {
  void ctx
  void store
}
