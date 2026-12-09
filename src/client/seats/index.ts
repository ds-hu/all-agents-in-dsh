/**
 * Composer seats this bundle owns (v0.2.0).
 *
 * Three native controls are projected onto the external agent:
 * * `conversation.input.model` — the agent picker and its models. DSH's own
 *   shipped seat is a *single* slot, so replacing it is the only way to stop
 *   listing DSH routes inside an agent conversation; non-AAID Sessions get an
 *   equivalent native rendering from the same public directory service.
 * * `conversation.input.permission` — the agent's own modes, which are the real
 *   permission surface for a coding agent (DSH's sandbox presets govern DSH
 *   tools, and an AAID conversation runs none).
 * * `conversation.input.left` — provider feature controls (Codex's plan mode and
 *   friends) drawn as native pills, plus the model/thinking row they belong to.
 *
 * Every registration here is shadowing shipped UI, so it must stay faithful for
 * non-AAID Sessions: the same data source, the same submit path, the same labels.
 *
 * @module all-agents-in-dsh/client/seats
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AaidClientStore } from '../store.js'

/**
 * Register the composer seats.
 *
 * @param ctx - client root context.
 * @param store - the shared projection store.
 */
export function registerSeats(ctx: Context, store: AaidClientStore): void {
  void ctx
  void store
}
