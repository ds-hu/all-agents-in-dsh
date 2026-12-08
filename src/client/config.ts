/**
 * Adapter for the plugin configuration form the settings page edits.
 *
 * DSH renders a bundle's configuration page by asking the `configForms` service
 * for the form that owns this bundle, then rendering it into the
 * `plugins.bundle.config` slot. The slot ALSO passes a `form` prop on some
 * surfaces, but the plugin-detail page (`dsh-client-ui-plugin-manager` renders
 * the bundle config with only `{view:'page'}`) does not — so the settings entry
 * looks the form up from the service instead of trusting the prop.
 *
 * This module exists for the typing reason: `configForms` and its form contract
 * live in `@deepseek-ai/dsh-client-ui-settings`, which a bundle must not
 * value-import (it is another feature package, and the browser bundle may only
 * `require` the platform table). The service is therefore reached structurally,
 * through the same narrow interface the shipped page uses.
 *
 * @module all-agents-in-dsh/client/config
 */

/** Configuration entry id: the bundle's npm package name (see `cordis.patch.yml`). */
export const CONFIG_ENTRY_ID = 'all-agents-in-dsh'

/**
 * The subset of the plugin configuration this UI reads and edits.
 *
 * Only editable, browser-relevant fields are listed. The Host half owns the full
 * schema; a field missing here is simply left untouched by a write.
 */
export interface AaidConfigValues {
  /** Paseo daemon address (`host:port`, `ws://…`, or a socket path). */
  readonly daemonUrl?: string
  /** Agent kinds the user turned on; empty means "every ready agent". */
  readonly enabledAgents?: readonly string[]
  /** Render the external agent's todo plan as a chat row. */
  readonly showPlan?: boolean
  /** Render connection/model/permission notices as chat rows. */
  readonly showNotices?: boolean
}

/** One readable form snapshot (subset of the shipped `ConfigFormSnapshot`). */
export interface AaidConfigSnapshot {
  /** `loading` before the first read; `unavailable` when the entry is unknown. */
  readonly status: 'loading' | 'ready' | 'unavailable'
  /** Effective values (base merged with user overrides). */
  readonly value: AaidConfigValues | undefined
  /** Whether the effective config file accepts writes. */
  readonly writable: boolean
}

/** The settings page's view of the bundle config form. */
export interface AaidConfigForm {
  getSnapshot(): AaidConfigSnapshot
  subscribe(listener: () => void): () => void
  /**
   * Queue one field write at the form's latest known revision.
   *
   * `true` means the Host accepted the write; transport failures reject.
   */
  set(field: string, value: unknown): Promise<boolean>
}

/** Structural face of the shipped `ConfigForm<T>` the adapter relies on. */
interface RawConfigForm {
  getSnapshot(): {
    status: 'loading' | 'ready' | 'unavailable'
    value: unknown
    writable: boolean
  }
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
}

/** Structural face of the shipped `configForms` service. */
interface RawConfigForms {
  get(entryId: string): RawConfigForm | undefined
}

/**
 * Read the plugin configuration form out of the `configForms` service.
 *
 * Returns undefined instead of throwing when the service is not the shipped
 * shape: the settings entry then registers nothing rather than breaking the
 * plugin manager page.
 *
 * @param service - value of `ctx.get('configForms')`.
 * @returns the narrowed form handle, or undefined when unavailable.
 */
export function configFormOf(service: unknown): AaidConfigForm | undefined {
  const forms = service as RawConfigForms | undefined
  const raw = forms?.get(CONFIG_ENTRY_ID)
  if (raw === undefined || typeof raw.getSnapshot !== 'function' || typeof raw.subscribe !== 'function' || typeof raw.set !== 'function') {
    return undefined
  }
  // `useSyncExternalStore` requires a cached snapshot: the shipped form may hand
  // back a fresh object per read, and returning a new object every render would
  // re-render forever. Cache on the raw snapshot identity and, as a backstop,
  // on its content signature.
  let lastRaw: unknown
  let lastSignature: string | undefined
  let lastView: AaidConfigSnapshot | undefined
  const getSnapshot = (): AaidConfigSnapshot => {
    const snapshot = raw.getSnapshot()
    if (snapshot === lastRaw && lastView !== undefined) return lastView
    const view = normalizeSnapshot(snapshot)
    const signature = signatureOf(snapshot)
    if (lastView !== undefined && signature !== undefined && signature === lastSignature) {
      lastRaw = snapshot
      return lastView
    }
    lastRaw = snapshot
    lastSignature = signature
    lastView = view
    return view
  }
  return {
    getSnapshot,
    subscribe: (listener) => raw.subscribe(listener),
    set: (field, value) => raw.set(field, value),
  }
}

/**
 * Narrow one raw snapshot to the fields the settings page reads.
 *
 * @param snapshot - raw form snapshot.
 * @returns the readable projection.
 */
function normalizeSnapshot(snapshot: ReturnType<RawConfigForm['getSnapshot']>): AaidConfigSnapshot {
  return {
    status: snapshot.status,
    value: readValues(snapshot.value),
    writable: snapshot.writable,
  }
}

/**
 * Build a content signature for one raw snapshot.
 *
 * @param snapshot - raw form snapshot.
 * @returns a stable string, or undefined when the payload cannot be serialized.
 */
function signatureOf(snapshot: ReturnType<RawConfigForm['getSnapshot']>): string | undefined {
  try {
    return JSON.stringify({ status: snapshot.status, writable: snapshot.writable, value: snapshot.value })
  } catch {
    return undefined
  }
}

/**
 * Narrow the form's effective value.
 *
 * A malformed value reads as `{}` so the page renders defaults instead of
 * throwing on a missing field.
 *
 * @param value - form value.
 * @returns the values this UI understands.
 */
function readValues(value: unknown): AaidConfigValues | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const record = value as Record<string, unknown>
  const daemonUrl = record['daemonUrl']
  const enabledAgents = record['enabledAgents']
  const showPlan = record['showPlan']
  const showNotices = record['showNotices']
  return {
    ...(typeof daemonUrl === 'string' ? { daemonUrl } : {}),
    ...(Array.isArray(enabledAgents)
      ? { enabledAgents: enabledAgents.filter((entry): entry is string => typeof entry === 'string') }
      : {}),
    ...(typeof showPlan === 'boolean' ? { showPlan } : {}),
    ...(typeof showNotices === 'boolean' ? { showNotices } : {}),
  }
}
