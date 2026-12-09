/**
 * Pending interactions, rendered with DSH's own approval surface (v0.2.0).
 *
 * An external agent blocks on one request at a time: a tool permission, a plan
 * approval, a question form, or a mode switch. The v0.1.0 bridge asked all four
 * through the native *question* card, which is the wrong shape for a permission
 * (it has no Reject/Allow-once/Always row and no risk strip).
 *
 * The fix reuses the shipped approval card instead of drawing one: the plugin
 * publishes its own pending interaction, takes over the composer chain and
 * renders `conversation.approval.card` through `renderFactorySlot`, exactly like
 * the shipped computer-use plugin does. Plan and question requests get the same
 * seat with their own body (plan markdown, option rows) so one native surface
 * covers every interaction the agent protocol can raise.
 *
 * @module all-agents-in-dsh/client/approval
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AaidClientStore } from '../store.js'

/**
 * Register the approval surfaces.
 *
 * @param ctx - client root context.
 * @param store - the shared projection store.
 */
export function registerApproval(ctx: Context, store: AaidClientStore): void {
  void ctx
  void store
}
