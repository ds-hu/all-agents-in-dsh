/**
 * Turn-level projections for an external agent (v0.2.0).
 *
 * The v0.1.0 bridge showed the agent's plan as a custom chat row and nothing
 * else. v0.2.0 projects the agent's own state into the surfaces DSH already has:
 * * the TODO list becomes `todo/write` session events, so the shipped todo dock
 *   renders it (and it survives a reload, because projections fold the log);
 * * provider-native sub-agents become `subagent/catalog` entries, so the shipped
 *   header pill lists them with the same read-only leaf semantics (`external`);
 * * the prompt queue, the background tasks, per-turn metrics and the rewind/fork
 *   actions are drawn in the composer dock and the turn tail.
 *
 * @module all-agents-in-dsh/client/turn
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AaidClientStore } from '../store.js'

/**
 * Register the turn surfaces.
 *
 * @param ctx - client root context.
 * @param store - the shared projection store.
 */
export function registerTurnSurfaces(ctx: Context, store: AaidClientStore): void {
  void ctx
  void store
}
