/**
 * Pure read-model builders owned by the Host coordinator.
 *
 * @module all-agents-in-dsh/host/host-views
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { AaidSessionView, AaidStatusView } from '../shared/protocol.js'
import { resolveModelForProvider } from '../shared/model-selection.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalog, PaseoCatalogProviderView, PaseoCatalogSnapshot } from './paseo/catalog.js'
import type { EmbeddedEngineStatus } from './paseo/embedded-engine.js'
import type { DraftCommandTarget } from './rpc-reads.js'
import { providerViewOf, rewindFlagsOf } from './rpc-views.js'
import type { PersistedSessionBinding } from './store/bindings.js'

/** Resolve draft command lookup parameters for an unbound session. */
export function draftCommandTargetOf(
  ctx: Context,
  binding: PersistedSessionBinding | undefined,
  catalog: PaseoCatalog,
  sessionId: string,
): DraftCommandTarget | undefined {
  if (binding === undefined || binding.paseoAgentId !== null || binding.agentKind.length === 0) return undefined
  const provider = catalog.agent(binding.agentKind)
  if (provider === undefined || !provider.enabled || !provider.ready) return undefined
  const model = binding.modelId ?? resolveModelForProvider(provider, null)?.id
  if (model === undefined || model.length === 0) return undefined
  const agent = ctx.agents?.get?.(sessionId as never) as Agent | undefined
  const wd = ctx.get('workingDirectory') as unknown as { get?(session: unknown): string } | undefined
  const cwd = (agent === undefined ? undefined : (wd?.get?.(agent.session) ?? agent.session.header?.cwd))
  if (typeof cwd !== 'string' || cwd.length === 0) return undefined
  const options: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(binding.options)) {
    if (value !== null && value !== undefined) options[key] = value
  }
  return {
    provider: binding.agentKind,
    cwd,
    model,
    ...(binding.modeId ? { modeId: binding.modeId } : {}),
    ...(binding.thinkingOptionId ? { thinkingOptionId: binding.thinkingOptionId } : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
  }
}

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
