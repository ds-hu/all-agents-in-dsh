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
import { providerViewOf, sessionViewOf } from './rpc-views.js'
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
export function sessionPatchOf(
  binding: PersistedSessionBinding | undefined,
  provider: PaseoCatalogProviderView | undefined,
  allowSwitch: boolean,
): Partial<AaidSessionView> {
  if (!binding) return {
    bindingState: 'unbound', started: false, currentModel: '', thinkingOptions: [],
    controls: [], canSteer: false, canSwitchProvider: false, canImport: true, handoff: null, forkFromTurn: null,
  }
  // Reuse the same projection as session.get, but leave live slices and turn state alone.
  const view = sessionViewOf('', binding, provider, allowSwitch)
  return {
    bindingState: view.bindingState, binding: view.binding, started: view.started,
    currentModel: view.currentModel, currentModeId: view.currentModeId, currentThinkingOptionId: view.currentThinkingOptionId,
    thinkingOptions: view.thinkingOptions, controls: view.controls, turnBoundaries: view.turnBoundaries,
    canRewind: view.canRewind, canFork: view.canFork, canSteer: view.canSteer,
    canSwitchProvider: view.canSwitchProvider, canImport: view.canImport,
    handoff: view.handoff, forkFromTurn: view.forkFromTurn,
    ...(view.rewoundToTurn === undefined ? {} : { rewoundToTurn: view.rewoundToTurn }),
  }
}
