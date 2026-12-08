/**
 * Stable identifiers shared by the Host half, the AAID preset half and the
 * browser half.
 *
 * These strings cross the wire and enter durable Session logs, so they are
 * constants rather than inline literals: a rename without a migration would
 * orphan every existing Session's plugin events.
 *
 * @module all-agents-in-dsh/shared/ids
 */

/** Prefix of every DSH provider route this plugin registers (`aaid-<agent>`). */
export const PROVIDER_PREFIX = 'aaid-'

/** Agent-preset identity selectable in the composer's new-session chooser. */
export const PRESET_ID = 'aaid'

/** Path prefix of the plugin's own HTTP API on the DSH web server. */
export const API_PREFIX = '/aaid/api'

/** Namespace every plugin-owned Session event type lives in (`aaid/<name>`). */
export const EVENT_NAMESPACE = 'aaid'

/** Directory name under `$DSH_HOME` that holds plugin state. */
export const STATE_DIRNAME = 'all-agents-in-dsh'

/** Default Paseo daemon listen address used when the user configured none. */
export const DEFAULT_DAEMON_URL = '127.0.0.1:6767'

/** Provider route for one Paseo agent kind. */
export function providerRouteFor(agentKind: string): string {
  return `${PROVIDER_PREFIX}${agentKind}`
}

/** Agent kind behind a provider route, or `undefined` for another plugin's route. */
export function agentKindOf(providerRoute: string): string | undefined {
  if (!providerRoute.startsWith(PROVIDER_PREFIX)) return undefined
  const kind = providerRoute.slice(PROVIDER_PREFIX.length)
  return kind.length === 0 ? undefined : kind
}
