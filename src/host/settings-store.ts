/**
 * Live deployment settings of one AAID installation.
 *
 * The settings page and the Host both act on this one projection. It exists
 * separately from `AaidHostService` for two reasons:
 *
 * 1. **Persistence boundary.** A save must reach the profile patch through
 *    `ctx.configEditor`, but the Host also needs the new value immediately.
 *    Keeping the plain state in one place makes "apply now, persist after"
 *    explicit instead of a set of assignments plus an unrelated YAML write.
 * 2. **Testability.** Validation and override semantics are pure; the service
 *    only decides which side effects a change triggers (redial, catalog
 *    reconcile, daemon controller rebuild).
 *
 * Every settings-page field is `.volatile()` in the schema, so persisting a
 * save commits into the running row instead of restarting it. Values that a
 * profile supplies for deployment only (hosts, password env) stay ordinary.
 *
 * @module all-agents-in-dsh/host/settings-store
 */

import type { Config } from './config.js'
import { liveValue } from './config.js'
import type { AaidHostView, AaidSettingsView } from '../shared/protocol.js'

/** Plain, validated settings state shared by the service and the settings page. */
export interface AaidSettingsState {
  daemonUrl: string
  paseoHome: string
  daemonBin: string
  daemonControlEnabled: boolean
  daemonControlTimeoutMs: number
  credentialRef: string
  enabledAgents: string[]
  enabledAgentsMode: 'all-ready' | 'selected'
  activeTurnBehavior: 'steer' | 'queue' | 'interrupt'
  allowMidChatProviderSwitch: boolean
  connectOnStart: boolean
  turnIdleTimeoutMs: number
  defaultModes: Record<string, string>
  defaultAgent?: string
}

/** What a changed save requires the service to reconcile. */
export interface AaidSettingsEffects {
  /** The daemon address, home, bin, control or credential settings changed. */
  readonly connection: boolean
  /** The offered provider set changed. */
  readonly catalog: boolean
  /** Anything at all changed (false → no write, no effects). */
  readonly changed: boolean
}

/** Fields a save writes to the profile patch, in schema order. */
const PERSISTED_FIELDS = [
  'daemonUrl', 'paseoHome', 'daemonBin', 'daemonControlEnabled', 'daemonControlTimeoutMs', 'credentialRef',
  'enabledAgents', 'enabledAgentsMode', 'defaultModes', 'activeTurnBehavior', 'allowMidChatProviderSwitch',
  'connectOnStart', 'turnIdleTimeoutMs',
] as const

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function numberOr(value: unknown, fallback: number, min: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? Math.floor(value) : fallback
}

function defaultAgentOf(config: Config): string | undefined {
  const value = liveValue(config.defaultAgent)
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function activeTurnOf(value: unknown): AaidSettingsState['activeTurnBehavior'] {
  return value === 'steer' || value === 'interrupt' ? value : 'queue'
}

function recordOf(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) if (typeof entry === 'string') result[key] = entry
  return result
}

/** Compare two persisted setting values without importing a deep-equal helper. */
function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * Project validated configuration into live settings state.
 *
 * @param config - resolved deployment configuration.
 * @returns plain settings values with every default applied.
 */
export function settingsFromConfig(config: Config): AaidSettingsState {
  return {
    daemonUrl: liveValue(config.daemonUrl) || '127.0.0.1:6767',
    paseoHome: liveValue(config.paseoHome) ?? '',
    daemonBin: liveValue(config.daemonBin) || 'paseo',
    daemonControlEnabled: booleanOr(liveValue(config.daemonControlEnabled), true),
    daemonControlTimeoutMs: numberOr(liveValue(config.daemonControlTimeoutMs), 20_000, 1_000),
    credentialRef: liveValue(config.credentialRef) || 'paseo-daemon-token',
    enabledAgents: [...(liveValue(config.enabledAgents) ?? [])],
    enabledAgentsMode: liveValue(config.enabledAgentsMode) === 'selected' ? 'selected' : 'all-ready',
    activeTurnBehavior: activeTurnOf(liveValue(config.activeTurnBehavior)),
    allowMidChatProviderSwitch: booleanOr(liveValue(config.allowMidChatProviderSwitch), false),
    connectOnStart: booleanOr(liveValue(config.connectOnStart), true),
    turnIdleTimeoutMs: numberOr(liveValue(config.turnIdleTimeoutMs), 15 * 60 * 1_000, 1_000),
    defaultModes: recordOf(liveValue(config.defaultModes)),
    ...(defaultAgentOf(config) === undefined ? {} : { defaultAgent: defaultAgentOf(config) }),
  }
}

/**
 * Mutable settings holder shared by the service.
 *
 * It never talks to a connection, a catalog, or the filesystem: the service
 * owns those effects, and this class owns the rules for what a partial view
 * patch is allowed to change.
 */
export class SettingsStore {
  /** Current plain settings. Mutated only through {@link apply}. */
  readonly state: AaidSettingsState

  constructor(config: Config) {
    this.state = settingsFromConfig(config)
  }

  /**
   * Re-read values a loaded profile patch may have changed while the row
   * stayed mounted. Only the two historical volatile mirrors are synced;
   * every other field is owned by this store after start, so a Loader
   * re-read must not silently overwrite a just-saved value.
   *
   * @param daemonUrl - live daemon address.
   * @param enabledAgents - live offered agent list.
   */
  syncMirrors(daemonUrl: string, enabledAgents: readonly string[]): void {
    if (daemonUrl.length > 0) this.state.daemonUrl = daemonUrl
    this.state.enabledAgents = [...enabledAgents]
  }

  /**
   * Apply a partial settings view.
   *
   * Unknown or malformed values are ignored rather than rejected: the caller
   * is the settings form, and a stale control must not fail the whole save.
   *
   * @param patch - fields the user changed.
   * @returns which effects the new state requires.
   */
  apply(patch: Partial<AaidSettingsView>): AaidSettingsEffects {
    const before = this.fingerprint()
    const beforeConnection = this.connectionFingerprint()
    const beforeCatalog = this.catalogFingerprint()
    const s = this.state
    if (typeof patch.daemonUrl === 'string' && patch.daemonUrl.trim().length > 0) s.daemonUrl = patch.daemonUrl.trim()
    if (typeof patch.paseoHome === 'string') s.paseoHome = patch.paseoHome.trim()
    if (typeof patch.daemonBin === 'string' && patch.daemonBin.trim().length > 0) s.daemonBin = patch.daemonBin.trim()
    if (typeof patch.daemonControlEnabled === 'boolean') s.daemonControlEnabled = patch.daemonControlEnabled
    if (typeof patch.daemonControlTimeoutMs === 'number' && Number.isFinite(patch.daemonControlTimeoutMs)) {
      s.daemonControlTimeoutMs = Math.min(5 * 60_000, Math.max(1_000, Math.floor(patch.daemonControlTimeoutMs)))
    }
    if (typeof patch.credentialRef === 'string') s.credentialRef = patch.credentialRef.trim()
    if (Array.isArray(patch.enabledAgents)) s.enabledAgents = patch.enabledAgents.filter((agent): agent is string => typeof agent === 'string' && agent.length > 0)
    if (patch.enabledAgentsMode === 'all-ready' || patch.enabledAgentsMode === 'selected') s.enabledAgentsMode = patch.enabledAgentsMode
    if (patch.activeTurnBehavior === 'steer' || patch.activeTurnBehavior === 'queue' || patch.activeTurnBehavior === 'interrupt') s.activeTurnBehavior = patch.activeTurnBehavior
    if (typeof patch.allowMidChatProviderSwitch === 'boolean') s.allowMidChatProviderSwitch = patch.allowMidChatProviderSwitch
    if (typeof patch.connectOnStart === 'boolean') s.connectOnStart = patch.connectOnStart
    if (typeof patch.turnIdleTimeoutMs === 'number' && Number.isFinite(patch.turnIdleTimeoutMs) && patch.turnIdleTimeoutMs >= 1_000) {
      s.turnIdleTimeoutMs = Math.floor(patch.turnIdleTimeoutMs)
    }
    if (patch.defaultModes !== undefined) s.defaultModes = recordOf(patch.defaultModes)
    if ('defaultAgent' in patch) s.defaultAgent = typeof patch.defaultAgent === 'string' && patch.defaultAgent.length > 0 ? patch.defaultAgent : undefined
    return {
      changed: before !== this.fingerprint(),
      connection: beforeConnection !== this.connectionFingerprint(),
      catalog: beforeCatalog !== this.catalogFingerprint(),
    }
  }

  /** Raw configuration values a save writes into the profile patch. */
  persisted(): Record<string, unknown> {
    const s = this.state
    const values: Record<string, unknown> = {
      daemonUrl: s.daemonUrl,
      paseoHome: s.paseoHome,
      daemonBin: s.daemonBin,
      daemonControlEnabled: s.daemonControlEnabled,
      daemonControlTimeoutMs: s.daemonControlTimeoutMs,
      credentialRef: s.credentialRef,
      enabledAgents: [...s.enabledAgents],
      enabledAgentsMode: s.enabledAgentsMode,
      defaultModes: { ...s.defaultModes },
      activeTurnBehavior: s.activeTurnBehavior,
      allowMidChatProviderSwitch: s.allowMidChatProviderSwitch,
      connectOnStart: s.connectOnStart,
      turnIdleTimeoutMs: s.turnIdleTimeoutMs,
    }
    if (s.defaultAgent !== undefined) values['defaultAgent'] = s.defaultAgent
    return values
  }

  /**
   * The subset of {@link persisted} that differs from an earlier snapshot.
   *
   * The settings page submits its whole draft, so a save usually changes one
   * control. Persisting only that key keeps the Loader row on the volatile
   * commit path: a save never turns an unrelated deployment field into an
   * ordinary config change, which would remount the plugin and drop live
   * session state.
   *
   * @param before - `persisted()` snapshot taken before the save.
   * @returns the changed keys, ready to spread over the row's raw config.
   */
  persistedPatch(before: Record<string, unknown>): Record<string, unknown> {
    const now = this.persisted()
    return Object.fromEntries(Object.entries(now).filter(([key, value]) => !sameValue(value, before[key])))
  }

  /**
   * Build the settings page view.
   *
   * @param input - facts only the service can answer (host snapshot, whether
   *   the credential record resolves).
   * @returns the wire view.
   */
  view(input: { readonly hosts: readonly AaidHostView[]; readonly credentialConfigured: boolean }): AaidSettingsView {
    const s = this.state
    return {
      daemonUrl: s.daemonUrl,
      paseoHome: s.paseoHome,
      daemonBin: s.daemonBin,
      daemonControlEnabled: s.daemonControlEnabled,
      daemonControlTimeoutMs: s.daemonControlTimeoutMs,
      credentialRef: s.credentialRef,
      credentialConfigured: input.credentialConfigured,
      ...(input.hosts.length === 0 ? {} : { hosts: input.hosts }),
      enabledAgentsMode: s.enabledAgentsMode,
      enabledAgents: [...s.enabledAgents],
      ...(s.defaultAgent === undefined ? {} : { defaultAgent: s.defaultAgent }),
      ...(Object.keys(s.defaultModes).length === 0 ? {} : { defaultModes: { ...s.defaultModes } }),
      activeTurnBehavior: s.activeTurnBehavior,
      allowMidChatProviderSwitch: s.allowMidChatProviderSwitch,
      connectOnStart: s.connectOnStart,
      turnIdleTimeoutMs: s.turnIdleTimeoutMs,
    }
  }

  /** Stable string of every field, used only to detect a real change. */
  private fingerprint(): string {
    const s = this.state
    return JSON.stringify([
      s.daemonUrl, s.paseoHome, s.daemonBin, s.daemonControlEnabled, s.daemonControlTimeoutMs, s.credentialRef,
      s.enabledAgents, s.enabledAgentsMode, s.activeTurnBehavior, s.allowMidChatProviderSwitch, s.connectOnStart,
      s.turnIdleTimeoutMs, s.defaultModes, s.defaultAgent ?? '',
    ])
  }

  private connectionFingerprint(): string {
    const s = this.state
    return JSON.stringify([s.daemonUrl, s.paseoHome, s.daemonBin, s.daemonControlEnabled, s.daemonControlTimeoutMs, s.credentialRef])
  }

  private catalogFingerprint(): string {
    const s = this.state
    return JSON.stringify([s.enabledAgents, s.enabledAgentsMode, s.defaultModes])
  }
}

/** Fields persisted by a save, for documentation and tests. */
export const PERSISTED_SETTING_FIELDS: readonly string[] = PERSISTED_FIELDS
