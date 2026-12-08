/**
 * Browser half entry point (temporary skeleton).
 *
 * The real implementation lives in this directory and is being written against
 * `research/dsh-native-surfaces.md`: native chat rows for the agent's plan and
 * notices, native tool cards for the synthetic AAID tool names, a session-header
 * agent badge, and the settings page that turns agents on.
 *
 * @module all-agents-in-dsh/client
 */

import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name of the browser half. */
export const name = 'all-agents-in-dsh/client'

/** Browser services this half needs. */
export const inject = ['slots', 'locale', 'uiConversation']

/**
 * Register this bundle's browser surfaces.
 *
 * @param _ctx - client root context.
 */
export function apply(_ctx: Context): void {
  // Implemented by the UI half; kept as a compiling entry point so the Host half
  // can be verified independently.
}
