/**
 * Pure read-model builders owned by the Host coordinator: status, settings,
 * host rows and the incremental session patch.
 *
 * They depend on the pool/catalog snapshots and the settings store, never on a
 * live transport, so the coordinator can stay a wiring layer and the wire
 * vocabulary stays testable without a daemon.
 *
 * @module all-agents-in-dsh/host/host-views
 */
import type { AaidHostView, AaidSessionView, AaidSettingsView, AaidStatusView } from '../shared/protocol.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalogProviderView, PaseoCatalogSnapshot } from './paseo/catalog.js'
import { DEFAULT_HOST_ID, type PaseoHostStatus, type PaseoPoolStatus } from './paseo/host-pool.js'
import { providerViewOf, rewindFlagsOf } from './rpc-views.js'
import type { SettingsStore } from './settings-store.js'
import type { PersistedSessionBinding } from './store/bindings.js'

/** Primary host of a pool snapshot: the configured default, else the first. */
export function primaryHostOf(hosts: readonly PaseoHostStatus[]): PaseoHostStatus | undefined {
  return hosts.find((host) => host.hostId === DEFAULT_HOST_ID) ?? hosts[0]
}

/** Status projection for the settings page and SSE `ready` frames. */
export function statusViewOf(log: DiagnosticLog, pool: PaseoPoolStatus, catalog: PaseoCatalogSnapshot, daemonUrl: string): AaidStatusView {
  const primary = primaryHostOf(pool.hosts)
  const error = primary?.error ?? catalog.error
  return {
    connection: pool.state, connected: pool.connected, daemonUrl,
    ...(primary?.version === undefined ? {} : { daemonVersion: primary.version }),
    ...(error === undefined ? {} : { error }),
    providers: catalog.providers.map(providerViewOf), diagnostics: log.list().slice(-100),
    ...(catalog.refreshedAt === undefined ? {} : { refreshedAt: catalog.refreshedAt }),
  }
}

/** Wire rows of the configured hosts; never dials. */
export function hostViewsOf(hosts: readonly PaseoHostStatus[]): AaidHostView[] {
  return hosts.map((host): AaidHostView => ({
    id: host.hostId, url: host.target, connected: host.connected,
    ...(host.version === undefined ? {} : { version: host.version }),
    ...(host.error === undefined ? {} : { error: host.error }),
  }))
}

/** Settings page projection, with the pool facts the store cannot know. */
export function settingsViewOf(settings: SettingsStore, hosts: readonly PaseoHostStatus[], credentialConfigured: boolean): AaidSettingsView {
  return settings.view({ hosts: hostViewsOf(hosts), credentialConfigured })
}

/** Incremental session patch after a binding commit (or removal). */
export function sessionPatchOf(binding: PersistedSessionBinding | undefined, provider: PaseoCatalogProviderView | undefined): Partial<AaidSessionView> {
  if (binding === undefined) return { bindingState: 'unbound', started: false, currentModel: '' }
  return {
    bindingState: binding.paseoAgentId === null ? 'unbound' : 'bound', started: binding.paseoAgentId !== null, currentModel: binding.modelId ?? '',
    currentModeId: binding.modeId, currentThinkingOptionId: binding.thinkingOptionId,
    ...(binding.paseoAgentId === null && binding.modelId === null ? {} : { binding: { providerId: binding.agentKind, modelId: binding.modelId ?? '', modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId, ...(binding.paseoAgentId === null ? {} : { paseoAgentId: binding.paseoAgentId }) } }),
    turnBoundaries: binding.turnBoundaries.map((b) => ({ dshTurn: b.dshTurn, turnEndSeq: b.turnEndSeq })),
    ...(binding.rewoundToTurn === null || binding.rewoundToTurn === undefined ? {} : { rewoundToTurn: binding.rewoundToTurn }),
    ...rewindFlagsOf(provider?.capabilities, binding.paseoAgentId !== null),
  }
}
