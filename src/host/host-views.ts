/**
 * Pure read-model builders owned by the Host coordinator.
 *
 * @module all-agents-in-dsh/host/host-views
 */
import type { AaidSessionView, AaidStatusView } from '../shared/protocol.js'
import { resolveModelForProvider } from '../shared/model-selection.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalogProviderView, PaseoCatalogSnapshot } from './paseo/catalog.js'
import type { EmbeddedEngineStatus } from './paseo/embedded-engine.js'
import { providerViewOf, rewindFlagsOf } from './rpc-views.js'
import type { PersistedSessionBinding } from './store/bindings.js'

/** Status projection for the settings page and SSE `ready` frames. */
export function statusViewOf(log: DiagnosticLog, engine: EmbeddedEngineStatus, catalog: PaseoCatalogSnapshot): AaidStatusView {
  const error = engine.error ?? catalog.error
  return {
    connection: engine.state,
    connected: engine.connected,
    ...(engine.version === undefined ? {} : { engineVersion: engine.version }),
    ...(engine.dataDir === undefined ? {} : { dataDir: engine.dataDir }),
    ...(engine.builtinPluginProviders === undefined ? {} : { builtinPluginProviders: engine.builtinPluginProviders }),
    ...(error === undefined ? {} : { error }),
    providers: catalog.providers.map(providerViewOf),
    diagnostics: log.list().slice(-100),
    ...(catalog.refreshedAt === undefined ? {} : { refreshedAt: catalog.refreshedAt }),
  }
}

/** Incremental session patch after a binding commit (or removal). */
export function sessionPatchOf(binding: PersistedSessionBinding | undefined, provider: PaseoCatalogProviderView | undefined): Partial<AaidSessionView> {
  if (binding === undefined) return { bindingState: 'unbound', started: false, currentModel: '', thinkingOptions: [] }
  const effectiveModel = resolveModelForProvider(provider, binding.modelId)
  return {
    bindingState: binding.paseoAgentId === null ? 'unbound' : 'bound', started: binding.paseoAgentId !== null, currentModel: binding.modelId ?? effectiveModel?.id ?? '',
    currentModeId: binding.modeId, currentThinkingOptionId: binding.thinkingOptionId,
    thinkingOptions: effectiveModel?.thinkingOptions ?? [],
    ...(binding.paseoAgentId === null && binding.modelId === null ? {} : { binding: { providerId: binding.agentKind, modelId: binding.modelId ?? '', modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId, ...(binding.paseoAgentId === null ? {} : { paseoAgentId: binding.paseoAgentId }) } }),
    turnBoundaries: binding.turnBoundaries.map((b) => ({ dshTurn: b.dshTurn, turnEndSeq: b.turnEndSeq })),
    ...(binding.rewoundToTurn === null || binding.rewoundToTurn === undefined ? {} : { rewoundToTurn: binding.rewoundToTurn }),
    ...rewindFlagsOf(provider?.capabilities, binding.paseoAgentId !== null),
  }
}
