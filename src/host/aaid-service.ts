/** The new `ctx.aaid` Host coordinator (Phase 1 items 2–4 + Phase 2 seams):
 * pool, client adapter, catalog, bindings, authenticated transport and the
 * late-bound runtime ports. Until Phase 2 attaches a runtime, `drivePreStep`
 * returns `'delegated'` and interactions deny. No global provider routes.
 * Lifecycle/transport wiring, views and credentials live in `host-*.ts`.
 * @module all-agents-in-dsh/host/aaid-service */
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import {
  AAID_ERROR_CODES,
  type AaidCredentialView, type AaidDaemonView, type AaidHostView, type AaidSessionView,
  type AaidSettingsView, type AaidStatusView,
} from '../shared/protocol.js'
import type { Config } from './config.js'
import { sessionViewOf } from './rpc-views.js'
import type { ReadDeps } from './rpc-reads.js'
import { DiagnosticLog } from './log.js'
import { AaidDispatchError } from './dispatch-error.js'
export { AaidDispatchError } from './dispatch-error.js'
import { AaidRpcRouter, type AaidRpcHost } from './rpc-router.js'
import { SettingsStore } from './settings-store.js'
import { BindingStore, type PersistedSessionBinding } from './store/bindings.js'
import { DEFAULT_HOST_ID, PaseoHostPool, type PaseoPoolStatus } from './paseo/host-pool.js'
import { PaseoClientAdapter } from './paseo/client-adapter.js'
import { PaseoCatalog, type PaseoCatalogSnapshot } from './paseo/catalog.js'
import { DaemonRuntime } from './daemon-runtime.js'
import { SilentAaidAdapter } from './runtime/silent-adapter.js'
import type { AaidDispatch } from './transport.js'
import { HostConnection } from './host-connection.js'
import { HostCredentials } from './host-credentials.js'
import { HostLifecycle } from './host-lifecycle.js'
import { HostSettingsController } from './host-settings.js'
import { HostStream } from './host-stream.js'
import { settingsViewOf, statusViewOf } from './host-views.js'
import type {
  AaidChildHandle, AaidDiagnostic, InteractionPort, PermissionDecision, PermissionRequestInput,
  SubagentDescriptorInput, SubagentPort, TurnDriveInput, TurnRuntimePort,
} from './host-contracts.js'
export type {
  AaidChildHandle, AaidDiagnostic, AgentDefaultModelPort, InteractionPort, PermissionDecision, PermissionRequestInput,
  SubagentDescriptorInput, SubagentPort, TurnDriveInput, TurnRuntimePort,
} from './host-contracts.js'

/** Constructor options of {@link AaidHostService}. */
export interface AaidHostServiceOptions { readonly logger?: DiagnosticLog; readonly silentAdapter?: LlmAdapter }
/**
 * The `ctx.aaid` service: connection, catalog, bindings, transport and the
 * late-bound Phase-2 ports. Optional host services are probed, never required.
 */
export class AaidHostService extends Service {
  /** Only `llm` is required (silent-adapter registration); all else is probed. */
  static inject = ['llm']

  private readonly log: DiagnosticLog
  private readonly paseo: PaseoClientAdapter
  private readonly paseoCatalog: PaseoCatalog
  private readonly bindings: BindingStore
  private readonly settings: SettingsStore
  private readonly daemonRuntime: DaemonRuntime
  private readonly credentials: HostCredentials
  private readonly connections: HostConnection
  private readonly settingsController: HostSettingsController
  private readonly lifecycle: HostLifecycle
  private turnRuntime: TurnRuntimePort | undefined
  private interaction: InteractionPort | undefined
  private subagentMirror: SubagentPort | undefined
  private readonly router: AaidRpcRouter

  /** @param ctx - Host plugin context. @param config - validated deployment config (volatile fields read live). @param options - optional prebuilt log ring and silent adapter. */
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
    const extraHosts = (config.hosts ?? []).filter((h): h is string => typeof h === 'string' && h.length > 0)
    this.credentials = new HostCredentials({ ctx, config, settings: this.settings, log: this.log })
    const pool = new PaseoHostPool({ config: { daemonUrl: { get: () => state.daemonUrl }, hosts: extraHosts, daemonPasswordEnv: config.daemonPasswordEnv, paseoHome: { get: () => state.paseoHome } }, logger: this.log, fetchCredentials: (hostId) => this.credentials.fetch(hostId) })
    this.paseo = new PaseoClientAdapter({ pool, logger: this.log })
    this.paseoCatalog = new PaseoCatalog({ pool, config: { get enabledAgentsMode() { return state.enabledAgentsMode }, enabledAgents: { get: () => state.enabledAgents } }, logger: this.log })
    this.bindings = new BindingStore({ logger: { warn: (message) => this.log.add('warn', message) } })
    const streamRef: { current?: HostStream } = {}
    this.daemonRuntime = new DaemonRuntime({
      settings: this.settings,
      log: this.log,
      connection: () => {
        const primary = pool.status().hosts.find((host) => host.hostId === DEFAULT_HOST_ID) ?? pool.status().hosts[0]
        return { transport: primary?.transport ?? 'none', ...(primary?.version === undefined ? {} : { version: primary.version }) }
      },
      onUpdate: (daemon) => { streamRef.current?.publishDaemon(daemon) },
    })
    const stream = new HostStream({ log: this.log, epoch: Date.now(), statusView: () => this.statusView(), catalog: () => this.paseoCatalog.snapshot(), daemon: () => this.daemonRuntime.probe() })
    streamRef.current = stream
    this.router = new AaidRpcRouter(this as unknown as AaidRpcHost)
    this.connections = new HostConnection({ pool, paseo: this.paseo, catalog: this.paseoCatalog, log: this.log, stream })
    this.settingsController = new HostSettingsController({ settings: this.settings, log: this.log, daemon: this.daemonRuntime, catalog: this.paseoCatalog, ensureConnected: () => this.connections.ensureConnected(), view: () => this.settingsView() })
    this.lifecycle = new HostLifecycle({
      ctx, config, log: this.log, settings: this.settings, pool, paseo: this.paseo, paseoCatalog: this.paseoCatalog,
      bindings: this.bindings, daemonRuntime: this.daemonRuntime, connections: this.connections, stream,
      silentAdapter, dispatch: this.dispatch,
      attachTurnRuntime: (port) => { this.turnRuntime = port },
      attachSubagentMirror: (port) => { this.subagentMirror = port },
    })
  }

  /** Wire subscriptions, store, transport and guards once the service is live. */
  protected async [Service.init](): Promise<void> { await this.lifecycle.init() }

  /** Release transport, guards, catalog, pool and store. Idempotent. */
  async stop(): Promise<void> { await this.lifecycle.stop() }

  // -- Connection / directory (CONTRACTS §2) ----------------------------------
  /** Current pool snapshot (observable via {@link onConnectionChange}). */
  get connection(): PaseoPoolStatus { return this.connections.status }
  /** Current catalog snapshot (observable via {@link onCatalogChange}). */
  get catalog(): PaseoCatalogSnapshot { return this.connections.catalog }
  /** Subscribe to pool changes; returns an unsubscribe function. */
  onConnectionChange(listener: (status: PaseoPoolStatus) => void): () => void { return this.connections.onConnectionChange(listener) }
  /** Subscribe to published catalog snapshots; returns an unsubscribe function. */
  onCatalogChange(listener: (snapshot: PaseoCatalogSnapshot) => void): () => void { return this.connections.onCatalogChange(listener) }
  /** Status projection for the settings page and SSE `ready` frames. */
  status(): AaidStatusView { return this.statusView() }
  /** Dial one host (reopening the pool after a disconnect) and refresh the catalog. @throws `PaseoUnavailableError` when unreachable. */
  async ensureConnected(hostId: string = DEFAULT_HOST_ID): Promise<void> { await this.connections.ensureConnected(hostId) }
  /** Configured daemon hosts with live connection state; never dials. */
  async listHosts(): Promise<readonly AaidHostView[]> { return this.settingsView().hosts ?? [] }

  // -- Session binding --------------------------------------------------------
  /** Structural dependency bundle for the extracted read payloads. */
  private get readDeps(): ReadDeps {
    return { paseo: this.paseo, bindings: this.bindings, log: this.log, ...(this.subagentMirror === undefined ? {} : { mirror: this.subagentMirror }) }
  }
  /** View of one bound Session, or `undefined` when no binding record exists. */
  getSession(sessionId: string): AaidSessionView | undefined {
    const binding = this.bindings.get(sessionId)
    return binding === undefined ? undefined : sessionViewOf(sessionId, binding, this.paseoCatalog.agent(binding.agentKind), this.settings.state.allowMidChatProviderSwitch)
  }
  /** Attach a Session to an external agent id (or the last pick when creating). @returns the persisted binding. */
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
  /** Forget the cached handle and clear the agent id; the binding record stays. */
  async detach(sessionId: string): Promise<void> {
    const binding = this.bindings.get(sessionId)
    if (binding === undefined || binding.paseoAgentId === null) return
    this.paseo.forgetHandle(binding.paseoAgentId)
    await this.bindings.patch(sessionId, { paseoAgentId: null })
  }

  // -- Turn engine / interaction / subagents (late-bound Phase-2 ports) -------
  /** Attach the Phase-2 turn runtime (replaces any previous port). */
  attachTurnRuntime(port: TurnRuntimePort): void { this.turnRuntime = port }
  /** Attach the Phase-2 interaction bridge (replaces any previous port). */
  attachInteractionBridge(port: InteractionPort): void { this.interaction = port }
  /** Attach the Phase-2 subagent mirror (replaces any previous port). */
  attachSubagentMirror(port: SubagentPort): void { this.subagentMirror = port }
  /** Drive one `agent/pre-step` through the attached runtime. @returns `'delegated'` (caller runs `next()`) until attached. */
  async drivePreStep(input: TurnDriveInput): Promise<'driven' | 'delegated'> {
    if (this.turnRuntime === undefined) return 'delegated'
    const sessionId = String(input.session.id)
    if (!(await this.ensureBinding(sessionId))) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'no external agent is available; connect a Paseo daemon and enable a provider')
    }
    return this.turnRuntime.drivePreStep(input)
  }

  /**
   * Bind a first-turn Session to a usable provider before the driver opens it.
   *
   * The browser normally writes draft picks, but a headless/API first message
   * has none. Pick the configured default agent (when offered) or the first
   * offered provider, and its first model/default mode, so the turn runs
   * instead of falling through to the silent adapter.
   *
   * @param sessionId - DSH Session identity.
   * @returns true when a usable binding exists after the call.
   */
  async ensureBinding(sessionId: string): Promise<boolean> {
    const existing = this.bindings.get(sessionId)
    if (existing !== undefined && existing.agentKind.trim() !== '') return true
    const snapshot = this.paseoCatalog.snapshot()
    const preferred = this.settings.state.defaultAgent
    const kind = preferred !== undefined && snapshot.offeredKinds.includes(preferred)
      ? preferred
      : snapshot.offeredKinds[0]
    if (kind === undefined) return false
    const provider = snapshot.providers.find((entry) => entry.kind === kind && entry.ready && entry.enabled)
    if (provider === undefined) return false
    const model = provider.models[0]
    const modeId = provider.defaultModeId ?? provider.modes[0]?.id
    await this.router.applyDraftPicks(sessionId, {
      providerId: kind,
      ...(model === undefined ? {} : { modelId: model.id }),
      ...(modeId === undefined || modeId === null ? {} : { modeId }),
    })
    return true
  }
  /** Whether a live driver owns this Session's Paseo turn (inbox routing gate). */
  isDriving(sessionId: string): boolean { return this.turnRuntime?.isDriving(sessionId) ?? false }
  /** Current deployment behavior for a message that arrives mid-turn. */
  activeTurnBehavior(): 'steer' | 'queue' | 'interrupt' { return this.settings.state.activeTurnBehavior }
  /**
   * Route one live inbox message into the running Paseo turn. Returns false
   * when no driver owns the Session, so the caller can leave native behavior
   * untouched; a transport rejection propagates for the caller to restore.
   *
   * @param sessionId - DSH Session identity.
   * @param message - the inserted user message (text only).
   * @param behavior - resolved `activeTurnBehavior` (`steer` or `queue`).
   * @returns true when the message was handed to the live driver.
   */
  async forwardActive(sessionId: string, message: UserMessage, behavior: 'steer' | 'queue'): Promise<boolean> {
    if (this.turnRuntime === undefined || !this.turnRuntime.isDriving(sessionId)) return false
    if (behavior === 'steer') await this.turnRuntime.forwardSteer(sessionId, message)
    else await this.turnRuntime.forwardQueue(sessionId, message)
    return true
  }
  /** Forward a mid-turn steer; dropped with a warning until a runtime is attached. */
  async forwardSteer(sessionId: string, message: UserMessage): Promise<void> {
    if (this.turnRuntime === undefined) { this.log.add('warn', `aaid: steer for ${sessionId} dropped; turn runtime not attached`); return }
    await this.turnRuntime.forwardSteer(sessionId, message)
  }
  /** Forward a queued follow-up; dropped with a warning until a runtime is attached. */
  async forwardQueue(sessionId: string, message: UserMessage): Promise<void> {
    if (this.turnRuntime === undefined) { this.log.add('warn', `aaid: queued message for ${sessionId} dropped; turn runtime not attached`); return }
    await this.turnRuntime.forwardQueue(sessionId, message)
  }
  /** Interrupt the running turn via the runtime port, else the client adapter. */
  async interrupt(sessionId: string): Promise<void> {
    if (this.turnRuntime !== undefined) { await this.turnRuntime.interrupt(sessionId); return }
    const agentId = this.bindings.get(sessionId)?.paseoAgentId
    if (agentId !== null && agentId !== undefined) await this.paseo.cancel(agentId).catch((error: unknown) => this.log.add('debug', `aaid: interrupt for ${sessionId} failed: ${errorMessage(error)}`))
    else this.log.add('debug', `aaid: interrupt for ${sessionId} ignored; turn runtime not attached and no agent bound`)
  }
  /** Ask through the interaction bridge; denies when none is attached. */
  async askPermission(sessionId: string, request: PermissionRequestInput): Promise<PermissionDecision> {
    if (this.interaction === undefined) return { behavior: 'deny' }
    return this.interaction.askPermission(sessionId, request)
  }
  /** Cancel one pending interaction; a no-op until a bridge is attached. */
  async cancelInteraction(sessionId: string, interactionId: string): Promise<void> {
    if (this.interaction !== undefined) await this.interaction.cancelInteraction(sessionId, interactionId)
  }
  /** Open a mirrored child via the subagent port; `undefined` until attached. */
  async openSubagent(sessionId: string, descriptor: SubagentDescriptorInput): Promise<AaidChildHandle | undefined> {
    if (this.subagentMirror === undefined) return undefined
    return this.subagentMirror.openSubagent(sessionId, descriptor)
  }
  /** Close a mirrored child via the subagent port; a no-op until attached. */
  async closeSubagent(sessionId: string, childSessionId: string): Promise<void> {
    if (this.subagentMirror !== undefined) await this.subagentMirror.closeSubagent(sessionId, childSessionId)
  }
  /** Reconcile one Session's provider subagents through the mirror; never throws. */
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
  /** Dispose every mirrored child of one parent without touching the durable mapping. */
  async closeSubagents(sessionId: string): Promise<void> {
    const mirror = this.lifecycle.subagentMirror
    if (mirror === undefined) return
    try { await mirror.close(sessionId) }
    catch (error: unknown) { this.log.add('warn', `aaid: subagent close for ${sessionId} failed: ${errorMessage(error)}`) }
  }
  /** Diagnostics ring tail (pull model; never broadcast). */
  diagnostics(): readonly AaidDiagnostic[] {
    return this.log.entriesList().slice(-100).map((e) => ({ level: e.level, message: e.message, at: e.at }))
  }

  // -- Silent adapter + configuration volatility ------------------------------
  /** Register the invisible silent `aaid` adapter (Phase 2 provides the impl). */
  registerSilentAdapter(adapter: LlmAdapter): void { this.lifecycle.registerSilentAdapter(adapter) }
  /** Reconcile live state with volatile configuration. Called by the host entry and on `loader/volatile-update`. */
  reconcile(): void { this.lifecycle.reconcile() }

  // -- Views / RPC dispatch -----------------------------------------------------
  // Failures return a protocol error envelope as the dispatch value (stable
  // codes survive the transport's success wrap); nothing throws across the wire.
  // Protocol actions Phase 1 does not serve yet (`import.*`, `worktree.*`,
  // `subagents.detach`/`archive`, `session.get` for unbound) answer BAD_REQUEST
  // or an unbound view instead of throwing.
  /** RPC entry point; the router owns action dispatch and its helpers. */
  readonly dispatch: AaidDispatch = (request, _context) => this.router.dispatch(request)

  private statusView(): AaidStatusView {
    return statusViewOf(this.log, this.connections.status, this.connections.catalog, this.settings.state.daemonUrl)
  }
  private settingsView(): AaidSettingsView {
    return settingsViewOf(this.settings, this.connections.status.hosts, this.credentials.configured)
  }
  private onBindingChange(sessionId: string | null): void { this.lifecycle.onBindingChange(sessionId) }

  private async disconnectHost(hostId: string | undefined): Promise<AaidStatusView> {
    await this.connections.disconnect(hostId)
    return this.statusView()
  }
  private async applySettings(settings: Partial<AaidSettingsView>): Promise<AaidSettingsView> {
    return this.settingsController.apply(settings)
  }

  /** Probe the local daemon without requiring a pool connection. */
  async daemonGet(): Promise<AaidDaemonView> { return this.daemonRuntime.probe() }
  /** Answer one local daemon control verb, refusing when the panel would. */
  async daemonAction(action: 'start' | 'stop' | 'restart' | 'reload'): Promise<AaidDaemonView> { return this.daemonRuntime.run(action) }
  /** Tail the local daemon log with a bounded limit. */
  async daemonLogs(limit: number): Promise<readonly string[]> {
    const bounded = Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.floor(limit))) : 500
    return this.daemonRuntime.logs(bounded)
  }

  // -- Credentials ------------------------------------------------------------
  /** Credential presence/writability for the settings page (no secret value). */
  async credentialView(): Promise<AaidCredentialView> { return this.credentials.view() }
  /** Store one secret under the configured ref/record key and report presence. */
  async setCredential(value: string): Promise<AaidCredentialView> { return this.credentials.set(value) }
  /** Remove the configured credential and report the remaining presence. */
  async clearCredential(): Promise<AaidCredentialView> { return this.credentials.clear() }
}

/** Human-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
