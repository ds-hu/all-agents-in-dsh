/**
 * Live deployment settings of one AAID installation.
 *
 * Holds the validated settings shared by the Host coordinator and the settings
 * page. Old daemon/host/credential keys present in a pre-0.10
 * `settings.v1.json` are silently ignored on load.
 *
 * @module all-agents-in-dsh/host/settings-store
 */

import type { Config } from './config.js'
import { liveValue } from './config.js'
import type { AaidSettingsView } from '../shared/protocol.js'

/** Plain, validated settings state shared by the service and the settings page. */
export interface AaidSettingsState {
  enabledAgents: string[]
  enabledAgentsMode: 'all-ready' | 'selected'
  activeTurnBehavior: 'steer' | 'queue' | 'interrupt'
  allowMidChatProviderSwitch: boolean
  turnIdleTimeoutMs: number
  defaultModes: Record<string, string>
  defaultAgent?: string
}

/** What a changed save requires the service to reconcile. */
export interface AaidSettingsEffects {
  /** The offered provider set changed. */
  readonly catalog: boolean
  /** Anything at all changed (false -> no write, no effects). */
  readonly changed: boolean
}

/** Fields a save writes to the settings document, in schema order. */
const PERSISTED_FIELDS = [
  'enabledAgents', 'enabledAgentsMode', 'defaultAgent', 'defaultModes', 'activeTurnBehavior',
  'allowMidChatProviderSwitch', 'turnIdleTimeoutMs',
] as const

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

/** Project validated configuration into live settings state. */
export function settingsFromConfig(config: Config): AaidSettingsState {
  return {
    enabledAgents: [...(liveValue(config.enabledAgents) ?? [])],
    enabledAgentsMode: liveValue(config.enabledAgentsMode) === 'selected' ? 'selected' : 'all-ready',
    activeTurnBehavior: activeTurnOf(liveValue(config.activeTurnBehavior)),
    allowMidChatProviderSwitch: booleanOr(liveValue(config.allowMidChatProviderSwitch), false),
    turnIdleTimeoutMs: numberOr(liveValue(config.turnIdleTimeoutMs), 15 * 60 * 1_000, 1_000),
    defaultModes: recordOf(liveValue(config.defaultModes)),
    ...(defaultAgentOf(config) === undefined ? {} : { defaultAgent: defaultAgentOf(config) }),
  }
}

/** Mutable settings holder shared by the service. */
export class SettingsStore {
  /** Current plain settings. Mutated only through {@link apply}. */
  readonly state: AaidSettingsState

  constructor(config: Config) {
    this.state = settingsFromConfig(config)
  }

  /** Sync volatile `enabledAgents` updates from the Loader. */
  syncMirrors(enabledAgents: readonly string[]): void {
    this.state.enabledAgents = [...enabledAgents]
  }

  /**
   * Apply a partial settings view. Unknown or malformed values (including
   * legacy daemon/host/credential keys) are ignored rather than rejected.
   */
  apply(patch: Partial<AaidSettingsView>): AaidSettingsEffects {
    const before = this.fingerprint()
    const beforeCatalog = this.catalogFingerprint()
    const s = this.state
    if (Array.isArray(patch.enabledAgents)) {
      s.enabledAgents = patch.enabledAgents.filter((agent): agent is string => typeof agent === 'string' && agent.length > 0)
    }
    if (patch.enabledAgentsMode === 'all-ready' || patch.enabledAgentsMode === 'selected') {
      s.enabledAgentsMode = patch.enabledAgentsMode
    }
    if (patch.activeTurnBehavior === 'steer' || patch.activeTurnBehavior === 'queue' || patch.activeTurnBehavior === 'interrupt') {
      s.activeTurnBehavior = patch.activeTurnBehavior
    }
    if (typeof patch.allowMidChatProviderSwitch === 'boolean') {
      s.allowMidChatProviderSwitch = patch.allowMidChatProviderSwitch
    }
    if (typeof patch.turnIdleTimeoutMs === 'number' && Number.isFinite(patch.turnIdleTimeoutMs) && patch.turnIdleTimeoutMs >= 1_000) {
      s.turnIdleTimeoutMs = Math.floor(patch.turnIdleTimeoutMs)
    }
    if (patch.defaultModes !== undefined) s.defaultModes = recordOf(patch.defaultModes)
    if ('defaultAgent' in patch) {
      s.defaultAgent = typeof patch.defaultAgent === 'string' && patch.defaultAgent.length > 0 ? patch.defaultAgent : undefined
    }
    return {
      changed: before !== this.fingerprint(),
      catalog: beforeCatalog !== this.catalogFingerprint(),
    }
  }

  /** Raw values a save writes into the settings document. */
  persisted(): Record<string, unknown> {
    const s = this.state
    const values: Record<string, unknown> = {
      enabledAgents: [...s.enabledAgents],
      enabledAgentsMode: s.enabledAgentsMode,
      defaultModes: { ...s.defaultModes },
      activeTurnBehavior: s.activeTurnBehavior,
      allowMidChatProviderSwitch: s.allowMidChatProviderSwitch,
      turnIdleTimeoutMs: s.turnIdleTimeoutMs,
    }
    if (s.defaultAgent !== undefined) values['defaultAgent'] = s.defaultAgent
    return values
  }

  /** Build the settings page wire view. */
  view(): AaidSettingsView {
    const s = this.state
    return {
      enabledAgentsMode: s.enabledAgentsMode,
      enabledAgents: [...s.enabledAgents],
      ...(s.defaultAgent === undefined ? {} : { defaultAgent: s.defaultAgent }),
      ...(Object.keys(s.defaultModes).length === 0 ? {} : { defaultModes: { ...s.defaultModes } }),
      activeTurnBehavior: s.activeTurnBehavior,
      allowMidChatProviderSwitch: s.allowMidChatProviderSwitch,
      turnIdleTimeoutMs: s.turnIdleTimeoutMs,
    }
  }

  private fingerprint(): string {
    const s = this.state
    return JSON.stringify([
      s.enabledAgents, s.enabledAgentsMode, s.activeTurnBehavior, s.allowMidChatProviderSwitch,
      s.turnIdleTimeoutMs, s.defaultModes, s.defaultAgent ?? '',
    ])
  }

  private catalogFingerprint(): string {
    const s = this.state
    return JSON.stringify([s.enabledAgents, s.enabledAgentsMode, s.defaultModes])
  }
}

/** Fields persisted by a save, for documentation and tests. */
export const PERSISTED_SETTING_FIELDS: readonly string[] = PERSISTED_FIELDS
