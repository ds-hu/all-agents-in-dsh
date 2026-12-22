/**
 * All-Agents-in-DSH: talk to Codex, Claude Code, Antigravity, Cursor and friends
 * from DSH's own chat.
 *
 * This file is the Host half's entry point: it validates the row's configuration
 * and hands everything to `ctx.aaid`, the service that owns the Paseo
 * connection, the agent catalog, the turn bridge and the browser projection.
 *
 * The other two halves are packaged separately on purpose —
 * `all-agents-in-dsh/preset` (the AAID agent preset's listeners) and
 * `all-agents-in-dsh/client` (the browser bundle) — because each is loaded by a
 * different mechanism with different rules.
 *
 * @module all-agents-in-dsh
 */

import type { Context } from '@deepseek-ai/cordis'
import { Config as configSchema, type Config as ConfigOptions } from './host/config.js'
import { AaidHostService } from './host/aaid-service.js'

/** Cordis plugin name of the Host row. */
export const name = 'all-agents-in-dsh'

/**
 * Services the Host half needs before it may start.
 *
 * `webServer` is deliberately absent: a headless profile has no browser half and
 * must still be able to drive external agents through the API.
 */
export const inject = ['llm', 'agents', 'userQuestions', 'connection', 'credentials', 'workingDirectory', 'attachments', 'agentPresets']

/** Deployment configuration schema, exposed to the settings page. */
export const Config = configSchema

/**
 * Load the Host half.
 *
 * @param ctx - Host plugin context.
 * @param config - validated deployment configuration.
 */
export async function apply(ctx: Context, config: ConfigOptions): Promise<void> {
  await ctx.plugin(AaidHostService, config)
  // The service runs on a child fiber; remember the row's own context so a
  // settings save can address the Loader entry that mounted it.
  ctx.get('aaid')?.attachOwnerContext(ctx)
}

/** The validated shape of this row's configuration (value and type share one name). */
export type Config = ConfigOptions
