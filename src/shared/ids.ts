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

/**
 * Prefix of every DSH provider route this plugin registers (`aaid-<agent>`).
 *
 * Legacy-only: the rewritten plugin registers no global provider routes
 * (the silent `aaid` adapter advertises zero models), so new code must
 * not use this prefix or {@link providerRouteFor}. They survive only so
 * old Sessions and old code keep resolving.
 */
export const PROVIDER_PREFIX = 'aaid-'

/** Agent-preset identity selectable in the composer's new-session chooser. */
export const PRESET_ID = 'aaid'

/** Path prefix of the plugin's own HTTP API on the DSH web server. */
export const API_PREFIX = '/aaid/api'

/** Invisible provider id of the silent adapter (`listModels` always returns `[]`). */
export const SILENT_PROVIDER = 'aaid'

/** `ctx.connection` RPC channel of the new authenticated Host↔Client RPC. */
export const RPC_CHANNEL = '/aaid'

/**
 * Exact authenticated SSE path on the DSH web server.
 *
 * Registering it directly on `ctx.webServer` bypasses the `/api` prefix
 * route's waterfall, so a page reload or HMR never re-enters another
 * plugin's interceptor chain while an old stream is still closing
 * (dsh-ntr #51). The prefix path below stays as a fallback for profiles
 * where the Web server is absent.
 */
export const API_SSE_PATH = '/aaid/stream'

/** Fallback SSE path under the `/api` route when no exact route can be registered. */
export const API_SSE_FALLBACK_PATH = '/api/aaid/stream'

/** Prefix of every authenticated `/api/aaid/*` route (new code uses this, not {@link API_PREFIX}). */
export const NEW_API_PREFIX = '/api/aaid'

/** Filename of the single-writer v2 bindings store under {@link STATE_DIRNAME}. */
export const BINDINGS_FILENAME = 'bindings.v2.json'

/** Namespace every plugin-owned Session event type lives in (`aaid/<name>`). */
export const EVENT_NAMESPACE = 'aaid'

/** Directory name under `$DSH_HOME` that holds plugin state. */
export const STATE_DIRNAME = 'all-agents-in-dsh'

/** Default Paseo daemon listen address used when the user configured none. */
export const DEFAULT_DAEMON_URL = '127.0.0.1:6767'

/**
 * Provider route for one Paseo agent kind.
 *
 * Legacy-only: new code must use the Paseo provider id directly and
 * never mint `aaid-<kind>` routes (see {@link PROVIDER_PREFIX}).
 */
export function providerRouteFor(agentKind: string): string {
  return `${PROVIDER_PREFIX}${agentKind}`
}

/** Agent kind behind a provider route, or `undefined` for another plugin's route. */
export function agentKindOf(providerRoute: string): string | undefined {
  if (!providerRoute.startsWith(PROVIDER_PREFIX)) return undefined
  const kind = providerRoute.slice(PROVIDER_PREFIX.length)
  return kind.length === 0 ? undefined : kind
}

/** Default Paseo home directory name under the user's home. */
export const DEFAULT_PASEO_HOME_DIRNAME = '.paseo'

/** Owner IPC endpoint record filename published inside the Paseo home. */
export const PASEO_OWNER_RECORD = 'worker-owner-endpoint.json'

/** Supervisor pid file published inside the Paseo home. */
export const PASEO_PID_FILE = 'paseo.pid'

/** Daemon credential record name this plugin stores through `ctx.credentials`. */
export const DEFAULT_CREDENTIAL_REF = 'paseo-daemon-token'
