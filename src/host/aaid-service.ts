/**
 * The `ctx.aaid` Host coordinator: owns the embedded Paseo agent engine,
 * catalog, bindings, authenticated transport and late-bound runtime ports.
 *
 * @module all-agents-in-dsh/host/aaid-service
 */
import { isAbsolute, relative, resolve } from 'node:path'
import { realpath } from 'node:fs/promises'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import {
  AAID_ERROR_CODES,
  type AaidLegacyImportView, type AaidSessionView, type AaidSettingsView, type AaidStatusView,
} from '../shared/protocol.js'
import { resolveDraftDefaults } from '../shared/model-selection.js'
import { importLegacyPaseoConfig } from './paseo/provider-config.js'
import type { Config } from './config.js'
import { sessionViewOf } from './rpc-views.js'
import type { ReadDeps } from './rpc-reads.js'
import { DiagnosticLog } from './log.js'
import { AaidDispatchError } from './dispatch-error.js'
export { AaidDispatchError } from './dispatch-error.js'
import { AaidRpcRouter, type AaidRpcHost } from './rpc-router.js'
import { SettingsStore } from './settings-store.js'
import { BindingStore, type PersistedSessionBinding } from './store/bindings.js'
import { DEFAULT_HOST_ID, EmbeddedEngineRuntime, type EmbeddedEngineStatus } from './paseo/embedded-engine.js'
import { PaseoClientAdapter } from './paseo/client-adapter.js'
import { PaseoCatalog, type PaseoCatalogSnapshot } from './paseo/catalog.js'
import { SilentAaidAdapter } from './runtime/silent-adapter.js'
import type { AaidDispatch } from './transport.js'
import { HostConnection } from './host-connection.js'
import { HostLifecycle } from './host-lifecycle.js'
import { HostSettingsController } from './host-settings.js'
import { HostStream } from './host-stream.js'
import { draftCommandTargetOf, statusViewOf } from './host-views.js'
import type {
  AaidChildHandle, AaidDiagnostic, InteractionPort, PermissionDecision, PermissionRequestInput,
  SubagentDescriptorInput, SubagentPort, TurnDriveInput, TurnRuntimePort,
} from './host-contracts.js'
export type {
  AaidChildHandle, AaidDiagnostic, AgentDefaultModelPort, InteractionPort, PermissionDecision, PermissionRequestInput,
  SubagentDescriptorInput, SubagentPort, TurnDriveInput, TurnRuntimePort,
} from './host-contracts.js'

/** Constructor options of {@link AaidHostService}. */
export interface AaidHostServiceOptions {
  readonly logger?: DiagnosticLog
  readonly silentAdapter?: LlmAdapter
  readonly engine?: EmbeddedEngineRuntime
}

/** The `ctx.aaid` service coordinating the embedded engine and DSH surfaces. */
export class AaidHostService extends Service {
  /** Only `llm` is required (silent-adapter registration); all else is probed. */
  static inject = ['llm']

  private readonly log: DiagnosticLog
  private readonly paseo: PaseoClientAdapter
  private readonly paseoCatalog: PaseoCatalog
  private readonly bindings: BindingStore
  private readonly settings: SettingsStore
  private readonly connections: HostConnection
  private readonly stream: HostStream
  private readonly settingsController: HostSettingsController
  private readonly lifecycle: HostLifecycle
  private turnRuntime: TurnRuntimePort | undefined
  private interaction: InteractionPort | undefined
  private subagentMirror: SubagentPort | undefined
  private readonly router: AaidRpcRouter

  constructor(ctx: Context, config: Config, options: AaidHostServiceOptions = {}) {
    super(ctx, 'aaid')
    this.log = options.logger ?? new DiagnosticLog(500)
    const silentAdapter = options.silentAdapter ?? new SilentAaidAdapter({
      logger: {
        debug: (message) => this.log.add('debug', message),
        warn: (message) => this.log.add('warn', message),
      },
    })
    this.settings = new SettingsStore(config)
    const state = this.settings.state
    const engine = options.engine ?? new EmbeddedEngineRuntime({
      logger: this.log,
      getProviderOverrides: () => state.providerOverrides,
      resolveWorkspaceApproval: async (cwd) => this.isTrustedWorkspaceCwd(cwd),
    })
    this.paseo = new PaseoClientAdapter({ engine, logger: this.log })
    this.paseoCatalog = new PaseoCatalog({
      pool: engine,
      config: { get enabledAgentsMode() { return state.enabledAgentsMode }, enabledAgents: { get: () => state.enabledAgents } },
      logger: this.log,
    })
    this.bindings = new BindingStore({ logger: { warn: (message) => this.log.add('warn', message) } })
    const stream = new HostStream({
      log: this.log,
      epoch: Date.now(),
      statusView: () => this.statusView(),
      catalog: () => this.paseoCatalog.snapshot(),
    })
    this.stream = stream
    this.router = new AaidRpcRouter(this as unknown as AaidRpcHost)
    this.connections = new HostConnection({ engine, catalog: this.paseoCatalog, log: this.log, stream })
    this.settingsController = new HostSettingsController({
      settings: this.settings,
      log: this.log,
      catalog: this.paseoCatalog,
      applyRuntimeConfig: (overrides) => engine.applyRuntimeConfig(overrides),
      view: () => this.settingsView(),
    })
    this.lifecycle = new HostLifecycle({
      ctx, config, log: this.log, settings: this.settings, engine, paseo: this.paseo, paseoCatalog: this.paseoCatalog,
      bindings: this.bindings, connections: this.connections, stream,
      silentAdapter, dispatch: this.dispatch,
      attachTurnRuntime: (port) => { this.turnRuntime = port },
      attachSubagentMirror: (port) => { this.subagentMirror = port },
    })
  }

  protected async [Service.init](): Promise<void> { await this.lifecycle.init() }
  async stop(): Promise<void> { await this.lifecycle.stop() }

  // -- Engine / directory -----------------------------------------------------
  get connection(): EmbeddedEngineStatus { return this.connections.status }
  get catalog(): PaseoCatalogSnapshot { return this.connections.catalog }
  onConnectionChange(listener: (status: EmbeddedEngineStatus) => void): () => void { return this.connections.onConnectionChange(listener) }
  onCatalogChange(listener: (snapshot: PaseoCatalogSnapshot) => void): () => void { return this.connections.onCatalogChange(listener) }
  status(): AaidStatusView { return this.statusView() }
  async ensureReady(): Promise<void> { await this.connections.ensureReady() }
  async refreshCatalog(): Promise<PaseoCatalogSnapshot> { return await this.connections.refreshCatalog() }
  async providerDiagnostic(providerId: string): Promise<string> { return await this.paseo.providerDiagnostic(providerId) }

  // -- Session binding --------------------------------------------------------
  private get readDeps(): ReadDeps {
    return { paseo: this.paseo, bindings: this.bindings, log: this.log, draftCommandTarget: (sessionId) => draftCommandTargetOf(this.ctx, this.bindings.get(sessionId), this.paseoCatalog, sessionId), ...(this.subagentMirror === undefined ? {} : { mirror: this.subagentMirror }) }
  }
  sessionVersion(sessionId: string): { readonly epoch: number; readonly revision: number } {
    return { epoch: this.stream.epoch, revision: this.stream.sessionRevision(sessionId) }
  }
  getSession(sessionId: string): AaidSessionView | undefined {
    const binding = this.bindings.get(sessionId)
    if (binding === undefined) return undefined
    const live = this.lifecycle.liveTurnState(sessionId)
    return sessionViewOf(sessionId, binding, this.paseoCatalog.agent(binding.agentKind), this.settings.state.allowMidChatProviderSwitch, this.bindings.lastPickedMap(), {
      epoch: this.stream.epoch, revision: this.stream.sessionRevision(sessionId), turnState: live,
    })
  }
  async attach(sessionId: string, paseoAgentId?: string): Promise<PersistedSessionBinding> {
    const existing = this.bindings.get(sessionId)
    if (existing !== undefined) {
      if (paseoAgentId !== undefined && paseoAgentId !== existing.paseoAgentId) await this.bindings.patch(sessionId, { paseoAgentId })
      return this.bindings.get(sessionId) ?? existing
    }
    const picked = this.bindings.lastPicked()
    if (picked === null && paseoAgentId === undefined) throw new Error(`aaid: cannot attach ${sessionId}: no draft pick and no external agent id`)
    const binding: PersistedSessionBinding = {
      hostId: DEFAULT_HOST_ID, paseoAgentId: paseoAgentId ?? null, agentKind: picked?.agentKind ?? '',
      modelId: picked?.modelId ?? null, modeId: picked?.modeId ?? null, thinkingOptionId: picked?.thinkingOptionId ?? null,
      options: {}, locked: false, subagents: {}, turnBoundaries: [], lastTodos: null, updatedAt: Date.now(),
    }
    await this.bindings.upsert(sessionId, binding)
    return binding
  }
  async detach(sessionId: string): Promise<void> {
    const binding = this.bindings.get(sessionId)
    if (binding === undefined || binding.paseoAgentId === null) return
    this.paseo.forgetHandle(binding.paseoAgentId)
    await this.bindings.patch(sessionId, { paseoAgentId: null })
  }

  // -- Turn engine / interaction / subagents ----------------------------------
  attachTurnRuntime(port: TurnRuntimePort): void { this.turnRuntime = port }
  attachInteractionBridge(port: InteractionPort): void { this.interaction = port }
  attachSubagentMirror(port: SubagentPort): void { this.subagentMirror = port }

  async drivePreStep(input: TurnDriveInput): Promise<'driven' | 'delegated'> {
    if (this.turnRuntime === undefined) return 'delegated'
    const sessionId = String(input.session.id)
    if (!(await this.ensureBinding(sessionId))) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'no external agent is available; install/sign in to an agent CLI and enable it in settings')
    }
    return this.turnRuntime.drivePreStep(input)
  }

  async ensureBinding(sessionId: string): Promise<boolean> {
    const existing = this.bindings.get(sessionId)
    if (existing !== undefined && existing.agentKind.trim() !== '') return true
    await this.connections.ensureReady().catch(() => undefined)
    let snapshot = this.paseoCatalog.snapshot()
    if (snapshot.offeredKinds.length === 0 && snapshot.providers.some((entry) => entry.status === 'loading')) {
      snapshot = await this.waitForReadyCatalog(5_000)
    }
    const lastPicked = this.bindings.lastPicked()
    const preferred = this.settings.state.defaultAgent
    const kind =
      (lastPicked !== null && snapshot.offeredKinds.includes(lastPicked.agentKind) ? lastPicked.agentKind : undefined)
      ?? (preferred !== undefined && snapshot.offeredKinds.includes(preferred) ? preferred : undefined)
      ?? snapshot.offeredKinds[0]
    if (kind === undefined) return false
    const provider = snapshot.providers.find((entry) => entry.kind === kind && entry.ready && entry.enabled)
    if (provider === undefined) return false
    const defaults = resolveDraftDefaults({
      provider,
      remembered: this.bindings.lastPickedFor(kind),
      fallbackModeId: this.settings.state.defaultModes?.[kind] ?? null,
    })
    await this.router.applyDraftPicks(sessionId, {
      providerId: kind,
      ...(defaults.modelId === null ? {} : { modelId: defaults.modelId }),
      modeId: defaults.modeId,
      thinkingOptionId: defaults.thinkingOptionId,
    })
    return true
  }

  private waitForReadyCatalog(timeoutMs: number): Promise<ReturnType<PaseoCatalog['snapshot']>> {
    return new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let unsubscribe = (): void => {}
      const finish = (snap: ReturnType<PaseoCatalog['snapshot']>): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        unsubscribe()
        resolve(snap)
      }
      unsubscribe = this.paseoCatalog.onChange((snap) => {
        if (snap.offeredKinds.length > 0 || !snap.providers.some((entry) => entry.status === 'loading')) {
          finish(snap)
        }
      })
      timer = setTimeout(() => { finish(this.paseoCatalog.snapshot()) }, timeoutMs)
      timer.unref?.()
    })
  }

  isDriving(sessionId: string): boolean { return this.turnRuntime?.isDriving(sessionId) ?? false }
  activeTurnBehavior(): 'steer' | 'queue' | 'interrupt' { return this.settings.state.activeTurnBehavior }

  async forwardActive(sessionId: string, message: UserMessage, behavior: 'steer' | 'queue'): Promise<boolean> {
    if (this.turnRuntime === undefined || !this.turnRuntime.isDriving(sessionId)) return false
    if (behavior === 'steer') await this.turnRuntime.forwardSteer(sessionId, message)
    else await this.turnRuntime.forwardQueue(sessionId, message)
    return true
  }
  async forwardSteer(sessionId: string, message: UserMessage): Promise<void> {
    if (this.turnRuntime === undefined) { this.log.add('warn', `aaid: steer for ${sessionId} dropped; turn runtime not attached`); return }
    await this.turnRuntime.forwardSteer(sessionId, message)
  }
  async forwardQueue(sessionId: string, message: UserMessage): Promise<void> {
    if (this.turnRuntime === undefined) { this.log.add('warn', `aaid: queued message for ${sessionId} dropped; turn runtime not attached`); return }
    await this.turnRuntime.forwardQueue(sessionId, message)
  }
  async interrupt(sessionId: string): Promise<void> {
    if (this.turnRuntime !== undefined) { await this.turnRuntime.interrupt(sessionId); return }
    const agentId = this.bindings.get(sessionId)?.paseoAgentId
    if (agentId !== null && agentId !== undefined) await this.paseo.cancel(agentId).catch((error: unknown) => this.log.add('debug', `aaid: interrupt for ${sessionId} failed: ${errorMessage(error)}`))
  }
  async askPermission(sessionId: string, request: PermissionRequestInput): Promise<PermissionDecision> {
    if (this.interaction === undefined) return { behavior: 'deny' }
    return this.interaction.askPermission(sessionId, request)
  }
  async cancelInteraction(sessionId: string, interactionId: string): Promise<void> {
    if (this.interaction !== undefined) await this.interaction.cancelInteraction(sessionId, interactionId)
  }
  async openSubagent(sessionId: string, descriptor: SubagentDescriptorInput): Promise<AaidChildHandle | undefined> {
    if (this.subagentMirror === undefined) return undefined
    return this.subagentMirror.openSubagent(sessionId, descriptor)
  }
  async closeSubagent(sessionId: string, childSessionId: string): Promise<void> {
    if (this.subagentMirror !== undefined) await this.subagentMirror.closeSubagent(sessionId, childSessionId)
  }
  async syncSubagents(sessionId: string): Promise<void> {
    const mirror = this.lifecycle.subagentMirror
    if (mirror === undefined) return
    const agent = this.ctx.agents.get(sessionId as never) as Agent | undefined
    if (agent === undefined) return
    const binding = this.bindings.get(sessionId)
    if (binding === undefined || binding.paseoAgentId === null) return
    try { await mirror.sync(agent, binding) }
    catch (error: unknown) { this.log.add('warn', `aaid: subagent sync for ${sessionId} failed: ${errorMessage(error)}`) }
  }
  async closeSubagents(sessionId: string): Promise<void> {
    const mirror = this.lifecycle.subagentMirror
    if (mirror === undefined) return
    try { await mirror.close(sessionId) }
    catch (error: unknown) { this.log.add('warn', `aaid: subagent close for ${sessionId} failed: ${errorMessage(error)}`) }
  }
  diagnostics(): readonly AaidDiagnostic[] {
    return this.log.entriesList().slice(-100).map((e) => ({ level: e.level, message: e.message, at: e.at }))
  }

  registerSilentAdapter(adapter: LlmAdapter): void { this.lifecycle.registerSilentAdapter(adapter) }
  reconcile(): void { this.lifecycle.reconcile() }

  readonly dispatch: AaidDispatch = (request, _context) => this.router.dispatch(request)

  private statusView(): AaidStatusView {
    return statusViewOf(this.log, this.connections.status, this.connections.catalog)
  }
  private settingsView(): AaidSettingsView {
    return this.settings.view()
  }
  private onBindingChange(sessionId: string | null): void { this.lifecycle.onBindingChange(sessionId) }
  private async applySettings(settings: Partial<AaidSettingsView>): Promise<AaidSettingsView> {
    return this.settingsController.apply(settings)
  }
  private async importLegacySettings(paseoHome?: string): Promise<AaidLegacyImportView> {
    const imported = await importLegacyPaseoConfig(paseoHome)
    const merged = { ...this.settings.state.providerOverrides, ...imported.providerOverrides }
    const settings = await this.settingsController.apply({ providerOverrides: merged })
    return { sourcePath: imported.sourcePath, importedProviders: imported.importedProviders, skippedProviders: imported.skippedProviders, settings }
  }
  private async isTrustedWorkspaceCwd(cwd: string): Promise<boolean> {
    const wd = this.ctx.get('workingDirectory') as unknown as { get?(session: unknown): string } | undefined
    const target = await realpath(cwd).catch(() => resolve(cwd))
    for (const sessionId of Object.keys(this.bindings.list())) {
      const agent = this.ctx.agents.get(sessionId as never) as Agent | undefined
      if (agent === undefined) continue
      const raw = wd?.get?.(agent.session) ?? agent.session.header?.cwd
      if (typeof raw !== 'string' || raw.length === 0) continue
      const root = await realpath(raw).catch(() => resolve(raw))
      const rel = relative(root, target)
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return true
    }
    return false
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
