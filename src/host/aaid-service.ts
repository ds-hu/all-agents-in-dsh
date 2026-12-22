/** The new `ctx.aaid` Host coordinator (Phase 1 items 2–4 + Phase 2 seams):
 * pool, client adapter, catalog, bindings, authenticated transport and the
 * late-bound runtime ports. Until Phase 2 attaches a runtime, `drivePreStep`
 * returns `'delegated'` and interactions deny. No global provider routes.
 * @module all-agents-in-dsh/host/aaid-service */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import { SILENT_PROVIDER } from '../shared/ids.js'
import {
  AAID_ACTIONS, AAID_ERROR_CODES, AAID_ERROR_CODE_LIST, rpcErr,
  type AaidControlView, type AaidCredentialView, type AaidDraftPicks, type AaidErrorCode, type AaidHostView,
  type AaidProviderView, type AaidQueueRowView, type AaidRpcRequest, type AaidSubagentRowView,
  type AaidSessionView, type AaidSettingsView, type AaidStatusView, type AaidTodoRowView,
} from '../shared/protocol.js'
import type { Config } from './config.js'
import { catalogPayloadOf, optionValue, providerViewOf, rewindAllowed, rewindFlagsOf, sessionViewOf, todoRowsOf, unboundSessionView } from './rpc-views.js'
import { backgroundPayload, closeChild, commandsPayload, queuePayload, subagentsPayload, type ReadDeps } from './rpc-reads.js'
import { liveValue } from './config.js'
import { DiagnosticLog, type DiagnosticLevel } from './log.js'
import { AaidDispatchError } from './dispatch-error.js'
export { AaidDispatchError } from './dispatch-error.js'
import { AaidRpcRouter, type AaidRpcHost } from './rpc-router.js'
import { SettingsStore } from './settings-store.js'
import { clearCredentialOf, credentialViewOf, readCredentialOf, setCredentialOf, type CredentialStorePort } from './credential-target.js'
import { BindingStore, type PersistedSessionBinding } from './store/bindings.js'
import { loadSettings, saveSettings } from './store/settings.js'
import {
  DEFAULT_HOST_ID, PaseoHostPool, PaseoUnavailableError,
  type PaseoCredentialFetcher, type PaseoPoolStatus,
} from './paseo/host-pool.js'
import { PaseoClientAdapter, PaseoRpcError } from './paseo/client-adapter.js'
import { PaseoCatalog, type PaseoCatalogProviderView, type PaseoCatalogSnapshot } from './paseo/catalog.js'
import { DaemonController, type DaemonVerb } from './paseo/daemon-controller.js'
import { resolvePaseoHome } from './paseo/target.js'
import type { PaseoQueueItem } from './paseo/model.js'
import {
  registerAaidTransport,
  type AaidDispatch, type AaidTransport, type AaidTransportDisposer, type AaidTransportHostContext,
} from './transport.js'
import { InteractionBridge } from './runtime/interaction-bridge.js'
import { SilentAaidAdapter } from './runtime/silent-adapter.js'
import { TurnDriver } from './runtime/turn-driver.js'
import { SubagentMirror, type SubagentMirrorAdapter, type SubagentMirrorContext } from './runtime/subagent-mirror.js'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'

/** Input of one preset-scope `agent/pre-step` drive (CONTRACTS §2). */
export interface TurnDriveInput {
  readonly agent: Agent; readonly session: Session; readonly messages: readonly UserMessage[]
  readonly turn: number; readonly step: number; readonly signal: AbortSignal
  /** Captured DSH selection; retained for the port shape, never used as a Paseo route. */
  readonly modelSelection?: Readonly<ModelSelection>
}
export type { ConnectionState, SessionBindingState, TurnState } from '../shared/state-machines.js'
/** Phase-2 turn engine port; attached late via `attachTurnRuntime`. */
export interface TurnRuntimePort {
  drivePreStep(input: TurnDriveInput): Promise<'driven' | 'delegated'>
  forwardSteer(sessionId: string, message: UserMessage): Promise<void>
  forwardQueue(sessionId: string, message: UserMessage): Promise<void>
  interrupt(sessionId: string): Promise<void>
  closeSession(sessionId: string): void
  /** True only while the runtime's live `DriveContext` owns this Session. */
  isDriving(sessionId: string): boolean
}
/** One provider permission/question request handed to the interaction bridge. */
export interface PermissionRequestInput {
  readonly requestId: string; readonly kind?: 'tool' | 'plan' | 'question' | 'mode' | 'other'
  readonly title?: string; readonly detail?: string
  readonly questions?: readonly { readonly id: string; readonly question: string; readonly header?: string; readonly multiSelect?: boolean; readonly options?: readonly { readonly label: string; readonly description?: string }[] }[]
}
/** Answer of `InteractionPort.askPermission`; `deny` is the fail-closed default. */
export interface PermissionDecision { readonly behavior: 'allow' | 'deny' | 'always' | 'custom'; readonly optionId?: string; readonly text?: string; readonly selections?: Readonly<Record<string, readonly string[]>> }
/** Phase-2 `ctx.userQuestions.ask` bridge port; denies until attached. */
export interface InteractionPort {
  askPermission(sessionId: string, request: PermissionRequestInput): Promise<PermissionDecision>
  cancelInteraction(sessionId: string, interactionId: string): Promise<void>
  answerPending?(sessionId: string, answer: {
    readonly requestId: string; readonly optionId: string; readonly text?: string
    readonly selections?: Readonly<Record<string, readonly string[]>>
  }): Promise<void>
}
/** Subagent descriptor handed to the Phase-2 mirror. */
export interface SubagentDescriptorInput { readonly paseoSubagentId: string; readonly mode?: 'one-shot' | 'continuable'; readonly title?: string | null }
/** Handle of a mirrored DSH child Session. */
export interface AaidChildHandle { readonly childSessionId: string }
/** Phase-2 subagent mirror port; opens nothing until attached. */
export interface SubagentPort {
  openSubagent(sessionId: string, descriptor: SubagentDescriptorInput): Promise<AaidChildHandle | undefined>
  closeSubagent(sessionId: string, childSessionId: string): Promise<void>
}
/** One diagnostic row of `diagnostics()`. */
export interface AaidDiagnostic { readonly level: DiagnosticLevel; readonly message: string; readonly at: string }
/** Structural default-model service; the guard target (S21). */
interface AgentDefaultModelPort {
  currentSelection?(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  saveSelection(next: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }): Promise<void>
}
/** Native DSH fork ports, probed only when the user asks for a fork. */
interface SessionForkObservation {
  readonly header?: { readonly cwd?: string | undefined }
  readonly data: {
    fork(childId: SessionId, options: {
      readonly at: number
      readonly meta: Record<string, unknown>
    }): Promise<unknown>
  }
  readonly [Symbol.dispose]?: () => void
}
interface SessionQueryPort { observeSession(id: SessionId): Promise<SessionForkObservation> }
interface AgentPresetsPort {
  resolve(id?: string): Promise<{ readonly id: string }>
  mount(agentCtx: unknown, id: string): Promise<void>
}
interface AgentsPort { createFromData(data: unknown, options: unknown): Promise<unknown> }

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
  private readonly pool: PaseoHostPool
  private readonly paseo: PaseoClientAdapter
  private readonly paseoCatalog: PaseoCatalog
  private readonly bindings: BindingStore
  private readonly settings: SettingsStore
  private daemon: DaemonController
  private daemonDispose: (() => void) | undefined
  /** Extra-host URL list handed to the pool by reference (mutated in place). */
  private readonly extraHosts: string[]
  private turnRuntime: TurnRuntimePort | undefined
  private turnDriver: TurnDriver | undefined
  private interactionBridge: InteractionBridge | undefined
  private interaction: InteractionPort | undefined
  private mirror: SubagentMirror | undefined
  private subagentMirror: SubagentPort | undefined
  private transport: AaidTransport | undefined
  private transportDispose: AaidTransportDisposer | undefined
  private silentAdapter: LlmAdapter | undefined
  private silentRegistration: (() => void) | undefined
  private readonly unsubscribers: Array<() => void> = []
  private seq = 0
  /** Activation epoch: every reload starts a new one, so clients resync instead of trusting replay. */
  private readonly epoch = Date.now()
  private credentialPresence = false
  private started = false
  private stopped = false
  private poolClosed = false
  private lastConnectionKey = ''
  private lastCatalogKey = ''
  private readonly router: AaidRpcRouter


  /** @param ctx - Host plugin context. @param config - validated deployment config (volatile fields read live). @param options - optional prebuilt log ring and silent adapter. */
  constructor(ctx: Context, private readonly config: Config, options: AaidHostServiceOptions = {}) {
    super(ctx, 'aaid')
    this.log = options.logger ?? new DiagnosticLog(500)
    this.silentAdapter = options.silentAdapter ?? new SilentAaidAdapter({
      logger: {
        debug: (message) => this.log.add('debug', message),
        warn: (message) => this.log.add('warn', message),
      },
    })
    this.settings = new SettingsStore(config)
    this.extraHosts = (config.hosts ?? []).filter((h): h is string => typeof h === 'string' && h.length > 0)
    const state = this.settings.state
    const fetchCredentials: PaseoCredentialFetcher = (hostId) => this.fetchCredential(hostId)
    this.pool = new PaseoHostPool({ config: { daemonUrl: { get: () => state.daemonUrl }, hosts: this.extraHosts, daemonPasswordEnv: config.daemonPasswordEnv, paseoHome: { get: () => state.paseoHome } }, logger: this.log, fetchCredentials })
    this.paseo = new PaseoClientAdapter({ pool: this.pool, logger: this.log })
    this.paseoCatalog = new PaseoCatalog({ pool: this.pool, config: { get enabledAgentsMode() { return state.enabledAgentsMode }, enabledAgents: { get: () => state.enabledAgents } }, logger: this.log })
    this.bindings = new BindingStore({ logger: { warn: (message) => this.log.add('warn', message) } })
    this.daemon = this.createDaemonController()
    this.router = new AaidRpcRouter(this as unknown as AaidRpcHost)
  }

  /** Wire subscriptions, store, transport and guards once the service is live. */
  protected async [Service.init](): Promise<void> {
    if (this.started) return
    this.started = true

    this.log.attach((level, message) => {
      const logger = this.ctx.logger?.('all-agents-in-dsh')
      if (level === 'error') logger?.error?.(message)
      else if (level === 'warn') logger?.warn?.(message)
      else if (level === 'debug') logger?.debug?.(message)
      else logger?.info?.(message)
    })
    const logFile = process.env['AAID_LOG_FILE']
    if (logFile !== undefined && logFile.length > 0) this.log.attachFile(logFile)
    await this.bindings.open()
    const storedSettings = await loadSettings()
    if (storedSettings !== undefined) this.settings.apply(storedSettings)
    this.unsubscribers.push(this.bindings.onChange((change) => this.onBindingChange(change.sessionId)))
    this.paseoCatalog.open()
    this.subscribePoolChanges()
    this.unsubscribers.push(this.paseoCatalog.onChange(() => this.emitCatalogFrame()))
    this.installModelGuard()
    this.registerSilentAdapterNow()
    this.startTransport()
    this.attachDaemonWatcher()
    this.watchVolatile()
    this.watchTurnState()
    this.ctx.effect(() => () => { void this.stop() }, 'aaid: lifetime')
    if (this.settings.state.connectOnStart) void this.ensureConnected().catch((error: unknown) => this.log.add('warn', `aaid: initial connect failed: ${errorMessage(error)}`))
    const settings = this.settings
    const interaction = new InteractionBridge({ ctx: this.ctx, logger: this.log, agentFor: (id) => this.ctx.agents.get(id as never) as Agent | undefined })
    const driver = new TurnDriver({ ctx: this.ctx, adapter: this.paseo, bindings: this.bindings, interaction, logger: this.log, config: { get defaultModes() { return settings.state.defaultModes }, get turnIdleTimeoutMs() { return settings.state.turnIdleTimeoutMs } }, onUsage: (sessionId, usage) => {
      this.transport?.broadcast({ type: 'session-patch', seq: this.nextSeq(), sessionId, patch: { usage } })
    }, onTodos: (sessionId, todos) => {
      this.transport?.broadcast({ type: 'session-patch', seq: this.nextSeq(), sessionId, patch: { todos: todoRowsOf(todos) } })
    } })
    this.attachTurnRuntime({ drivePreStep: input => driver.drive(input), forwardSteer: (id, message) => driver.forwardSteer(id, message, this.ctx.agents.get(id as never) as Agent | undefined), forwardQueue: (id, message) => driver.forwardQueue(id, message, this.ctx.agents.get(id as never) as Agent | undefined), interrupt: id => driver.cancel(id), closeSession: id => driver.close(id), isDriving: id => driver.isDriving(id) })
    this.interactionBridge = interaction; this.turnDriver = driver
    const mirror = new SubagentMirror({ ctx: this.ctx as unknown as SubagentMirrorContext, adapter: this.paseo as unknown as SubagentMirrorAdapter, bindings: this.bindings, logger: this.log })
    this.mirror = mirror
    this.attachSubagentMirror({
      openSubagent: async (sessionId, descriptor) => {
        const agent = this.ctx.agents.get(sessionId as never) as Agent | undefined
        if (agent === undefined) return undefined
        const child = mirror.openChild(agent, descriptor.paseoSubagentId)
        return child === undefined ? undefined : { childSessionId: child.id }
      },
      closeSubagent: async (sessionId) => { await mirror.close(sessionId) },
    })
  }

  /** Release transport, guards, catalog, pool and store. Idempotent. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    const stack = new Error('stop').stack?.split('\n').slice(1, 4).join(' | ') ?? 'no stack'
    this.log.add('info', `aaid: service stopping (${stack})`)
    for (const off of this.unsubscribers.splice(0)) { try { off() } catch { /* already released */ } }
    this.silentRegistration?.()
    this.silentRegistration = undefined
    this.interactionBridge?.close()
    this.turnDriver?.dispose()
    this.interactionBridge = undefined
    this.turnDriver = undefined
    await this.mirror?.dispose().catch((error: unknown) => this.log.add('warn', `aaid: subagent mirror dispose failed: ${errorMessage(error)}`))
    this.mirror = undefined
    await this.transportDispose?.().catch(() => undefined)
    this.daemonDispose?.()
    this.daemonDispose = undefined
    this.daemon.dispose()
    this.paseoCatalog.close()
    await this.pool.close().catch(() => undefined)
    await this.bindings.close().catch(() => undefined)
    this.started = false
  }

  // -- Connection / directory (CONTRACTS §2) ----------------------------------
  /** Current pool snapshot (observable via {@link onConnectionChange}). */
  get connection(): PaseoPoolStatus { return this.pool.status() }
  /** Current catalog snapshot (observable via {@link onCatalogChange}). */
  get catalog(): PaseoCatalogSnapshot { return this.paseoCatalog.snapshot() }
  /** Subscribe to pool changes; returns an unsubscribe function. */
  onConnectionChange(listener: (status: PaseoPoolStatus) => void): () => void { return this.pool.onChange(listener) }
  /** Subscribe to published catalog snapshots; returns an unsubscribe function. */
  onCatalogChange(listener: (snapshot: PaseoCatalogSnapshot) => void): () => void { return this.paseoCatalog.onChange(listener) }
  /** Status projection for the settings page and SSE `ready` frames. */
  status(): AaidStatusView { return this.statusView() }
  /** Dial one host (reopening the pool after a disconnect) and refresh the catalog. @throws `PaseoUnavailableError` when unreachable. */
  async ensureConnected(hostId: string = DEFAULT_HOST_ID): Promise<void> {
    if (this.poolClosed) {
      this.poolClosed = false
      await this.pool.open()
      this.subscribePoolChanges()
      this.lastConnectionKey = ''
      this.onPoolChange(this.pool.status())
    }
    await this.pool.ensureConnected(hostId)
    await this.paseoCatalog.refresh(hostId).catch((error: unknown) => this.log.add('debug', `aaid: catalog refresh failed: ${errorMessage(error)}`))
  }
  /** Configured daemon hosts with live connection state; never dials. */
  async listHosts(): Promise<readonly AaidHostView[]> { return this.settingsView().hosts ?? [] }

  // -- Session binding --------------------------------------------------------
  /** View of one bound Session, or `undefined` when no binding record exists. */
  /** Structural dependency bundle for the extracted read payloads. */
  private get readDeps(): ReadDeps {
    return { paseo: this.paseo, bindings: this.bindings, log: this.log, ...(this.subagentMirror === undefined ? {} : { mirror: this.subagentMirror }) }
  }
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
    if (this.mirror === undefined) return
    const agent = this.ctx.agents.get(sessionId as never) as Agent | undefined
    if (agent === undefined) return
    const binding = this.bindings.get(sessionId)
    if (binding === undefined || binding.paseoAgentId === null) return
    try { await this.mirror.sync(agent, binding) }
    catch (error: unknown) { this.log.add('warn', `aaid: subagent sync for ${sessionId} failed: ${errorMessage(error)}`) }
  }
  /** Dispose every mirrored child of one parent without touching the durable mapping. */
  async closeSubagents(sessionId: string): Promise<void> {
    if (this.mirror === undefined) return
    try { await this.mirror.close(sessionId) }
    catch (error: unknown) { this.log.add('warn', `aaid: subagent close for ${sessionId} failed: ${errorMessage(error)}`) }
  }
  /** Diagnostics ring tail (pull model; never broadcast). */
  diagnostics(): readonly AaidDiagnostic[] {
    return this.log.entriesList().slice(-100).map((e) => ({ level: e.level, message: e.message, at: e.at }))
  }

  // -- Silent adapter + default-model guard -----------------------------------
  /** Register the invisible silent `aaid` adapter (Phase 2 provides the impl). */
  registerSilentAdapter(adapter: LlmAdapter): void { this.silentAdapter = adapter; this.registerSilentAdapterNow() }
  private registerSilentAdapterNow(): void {
    if (this.silentRegistration !== undefined || this.silentAdapter === undefined) return
    try { this.silentRegistration = this.ctx.llm.registerAdapter([SILENT_PROVIDER], this.silentAdapter) }
    catch (error) { this.log.add('warn', `aaid: silent adapter registration failed: ${errorMessage(error)}`) }
  }
  /** Refuse to persist the silent provider as the global default model (S21). */
  private installModelGuard(): void {
    this.ctx.inject(['agentDefaultModel'], (scope) => {
      const service = scope.get('agentDefaultModel') as unknown as AgentDefaultModelPort | undefined
      if (service === undefined || typeof service.saveSelection !== 'function') return
      const original = service.saveSelection.bind(service)
      service.saveSelection = async (next) => {
        if (next.provider === SILENT_PROVIDER) { this.log.add('warn', `aaid: refused to persist silent provider "${SILENT_PROVIDER}" as the global default model`); return }
        // DSH's session controller saves the selection even when it already
        // equals the global default. That write remounts the profile row in
        // 0.3 and would drop the AAID turn that is starting, so an unchanged
        // selection is a no-op here.
        const current = service.currentSelection?.()
        if (current !== undefined && current.provider === next.provider && current.model === next.model
          && (current.reasoningEffort ?? '') === (next.reasoningEffort ?? '')) return
        await original(next)
      }
      scope.effect(() => () => { service.saveSelection = original }, 'aaid: default-model guard')
    })
  }

  // -- Configuration volatility -----------------------------------------------
  /** Reconcile live state with volatile configuration (re-read, re-filter, redial). Called by the host entry and on `loader/volatile-update`. */
  reconcile(): void {
    this.syncVolatileMirrors()
    this.paseoCatalog.reconcile()
    if (this.settings.state.connectOnStart || this.pool.status().connected) void this.ensureConnected().catch((error: unknown) => this.log.add('debug', `aaid: reconcile connect failed: ${errorMessage(error)}`))
    this.emitCatalogFrame()
  }
  private syncVolatileMirrors(): void {
    this.settings.syncMirrors(liveValue(this.config.daemonUrl), liveValue(this.config.enabledAgents))
  }
  /** Broadcast the coarse live/idle turn state for a bound Session. */
  private watchTurnState(): void {
    const source = this.ctx as unknown as { on(name: string, listener: (payload: { agent: Agent; status: string }) => void): () => void }
    this.unsubscribers.push(source.on('agent/status', ({ agent, status }) => {
      const sessionId = agent.session.id
      if (this.bindings.get(sessionId) === undefined) return
      const turnState = status === 'running' ? 'streaming' : 'idle'
      this.transport?.broadcast({ type: 'session-patch', seq: this.nextSeq(), sessionId, patch: { turnState } })
    }))
  }

  private watchVolatile(): void {
    const source = this.ctx as unknown as { on(name: string, listener: (paths: readonly (readonly string[])[]) => void): () => void }
    const off = source.on('loader/volatile-update', (paths) => {
      if (!paths.some((p) => p[0] === 'daemonUrl' || p[0] === 'enabledAgents')) return
      this.log.add('info', 'aaid: volatile configuration changed; reconciling')
      this.reconcile()
    })
    this.ctx.effect(() => off, 'aaid: volatile config watcher')
  }

  // -- Transport ----------------------------------------------------------------
  private startTransport(): void {
    // The owner scope must inject `webServer`: Connection resolves that service through
    // the explicit owner when it mounts the SSE route. A headless profile has no
    // webServer; there the transport falls back to `connection.rpc.handle` (owner omitted).
    const run = (scope: Context, owner: Context | undefined): void => {
      scope.effect(() => {
        let dispose: AaidTransportDisposer | undefined
        let cancelled = false
        void registerAaidTransport(scope as unknown as AaidTransportHostContext, {
          dispatch: this.dispatch,
          ...(owner === undefined ? { forceRpcHandle: true } : { owner }),
          onTransport: (transport) => { this.transport = transport },
        }).then((d) => {
          if (cancelled) { void d().catch(() => undefined); return }
          dispose = d; this.transportDispose = d; this.broadcastReady()
        }).catch((error: unknown) => this.log.add('warn', `aaid: transport registration failed: ${errorMessage(error)}`))
        return () => { cancelled = true; void dispose?.().catch(() => undefined) }
      }, 'aaid: transport')
    }
    if (this.ctx.get('webServer') !== undefined) {
      this.ctx.inject(['connection', 'webServer'], (scope) => run(scope, scope as Context))
    } else {
      this.ctx.inject(['connection'], (scope) => run(scope, undefined))
    }
  }
  private subscribePoolChanges(): void { this.unsubscribers.push(this.pool.onChange((status) => this.onPoolChange(status))) }
  private nextSeq(): number { this.seq += 1; return this.seq }
  private broadcastReady(): void {
    const base = { type: 'ready' as const, seq: this.nextSeq(), epoch: this.epoch, status: this.statusView(), catalog: catalogPayloadOf(this.paseoCatalog.snapshot()) }
    void this.daemon.probe().then((daemon) => {
      this.transport?.broadcast({ ...base, daemon })
    }).catch(() => {
      this.transport?.broadcast(base)
    })
  }
  private onPoolChange(status: PaseoPoolStatus): void {
    const primary = status.hosts.find((h) => h.hostId === DEFAULT_HOST_ID) ?? status.hosts[0]
    const key = `${status.state}|${status.connected}|${primary?.error ?? ''}|${primary?.version ?? ''}`
    if (key === this.lastConnectionKey) return
    this.lastConnectionKey = key
    this.transport?.broadcast({
      type: 'connection', seq: this.nextSeq(), connection: status.state, connected: status.connected,
      ...(primary?.error === undefined ? {} : { error: primary.error }),
    })
  }
  private emitCatalogFrame(): void {
    const payload = catalogPayloadOf(this.paseoCatalog.snapshot())
    const key = JSON.stringify(payload)
    if (key === this.lastCatalogKey) return
    this.lastCatalogKey = key
    this.transport?.broadcast({ type: 'catalog', seq: this.nextSeq(), providers: payload.providers, ...(payload.refreshedAt === undefined ? {} : { refreshedAt: payload.refreshedAt }) })
  }
  private onBindingChange(sessionId: string | null): void {
    if (sessionId === null) return
    const binding = this.bindings.get(sessionId)
    const patch: Partial<AaidSessionView> = binding === undefined ? { bindingState: 'unbound', started: false, currentModel: '' } : {
      bindingState: binding.paseoAgentId === null ? 'unbound' : 'bound', started: binding.paseoAgentId !== null, currentModel: binding.modelId ?? '',
      currentModeId: binding.modeId, currentThinkingOptionId: binding.thinkingOptionId,
      ...(binding.paseoAgentId === null && binding.modelId === null ? {} : { binding: { providerId: binding.agentKind, modelId: binding.modelId ?? '', modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId, ...(binding.paseoAgentId === null ? {} : { paseoAgentId: binding.paseoAgentId }) } }),
      turnBoundaries: binding.turnBoundaries.map((b) => ({ dshTurn: b.dshTurn, turnEndSeq: b.turnEndSeq })),
      ...rewindFlagsOf(this.paseoCatalog.agent(binding.agentKind)?.capabilities, binding.paseoAgentId !== null),
    }
    this.transport?.broadcast({ type: 'session-patch', seq: this.nextSeq(), sessionId, patch })
  }

  // -- Views ----------------------------------------------------------------------
  private statusView(): AaidStatusView {
    const pool = this.pool.status(); const snapshot = this.paseoCatalog.snapshot()
    const primary = pool.hosts.find((h) => h.hostId === DEFAULT_HOST_ID) ?? pool.hosts[0]
    const error = primary?.error ?? snapshot.error
    return {
      connection: pool.state, connected: pool.connected, daemonUrl: this.settings.state.daemonUrl,
      ...(primary?.version === undefined ? {} : { daemonVersion: primary.version }),
      ...(error === undefined ? {} : { error }),
      providers: snapshot.providers.map(providerViewOf), diagnostics: this.log.list().slice(-100),
      ...(snapshot.refreshedAt === undefined ? {} : { refreshedAt: snapshot.refreshedAt }),
    }
  }
  private settingsView(): AaidSettingsView {
    return this.settings.view({
      hosts: this.pool.status().hosts.map((h): AaidHostView => ({ id: h.hostId, url: h.target, connected: h.connected, ...(h.version === undefined ? {} : { version: h.version }), ...(h.error === undefined ? {} : { error: h.error }) })),
      credentialConfigured: this.credentialConfigured,
    })
  }
  // -- RPC dispatch ---------------------------------------------------------------
  // Failures return a protocol error envelope as the dispatch value (stable
  // codes survive the transport's success wrap); nothing throws across the wire.
  // Protocol actions Phase 1 does not serve yet (`import.*`, `worktree.*`,
  // `subagents.detach`/`archive`, `session.get` for unbound) answer BAD_REQUEST
  // or an unbound view instead of throwing.
  /** Application dispatch for `registerAaidTransport`; never throws. */
  /** RPC entry point; the router owns action dispatch and its helpers. */
  readonly dispatch: AaidDispatch = (request, _context) => this.router.dispatch(request)

  private async disconnectHost(hostId: string | undefined): Promise<AaidStatusView> {
    if (hostId !== undefined && hostId !== DEFAULT_HOST_ID) {
      this.log.add('warn', `aaid: per-host disconnect for ${hostId} is not supported by the pool yet; left connected`)
      return this.statusView()
    }
    await this.pool.close().catch((error: unknown) => this.log.add('debug', `aaid: pool close failed: ${errorMessage(error)}`))
    this.poolClosed = true
    this.paseo.clearHandles()
    this.paseoCatalog.close()
    this.lastConnectionKey = ''
    this.onPoolChange(this.pool.status())
    this.log.add('info', 'aaid: disconnected from the Paseo daemon(s)')
    return this.statusView()
  }
  private async applySettings(settings: Partial<AaidSettingsView>): Promise<AaidSettingsView> {
    const effects = this.settings.apply(settings)
    if (!effects.changed) return this.settingsView()
    if (effects.connection) this.rebuildDaemonController()
    if (effects.catalog) this.paseoCatalog.reconcile()
    try {
      await saveSettings(this.settings.persisted())
    } catch (error: unknown) {
      this.log.add('warn', `aaid: settings applied for this run but not persisted: ${errorMessage(error)}`)
    }
    if (effects.connection) {
      this.paseoCatalog.reconcile()
      void this.ensureConnected().catch((error: unknown) => this.log.add('debug', `aaid: settings reconnect failed: ${errorMessage(error)}`))
    }
    return this.settingsView()
  }

  /** Rebuild the local daemon controller after its home/bin/timeout settings changed. */
  private rebuildDaemonController(): void {
    this.daemonDispose?.()
    this.daemon.dispose()
    this.daemon = this.createDaemonController()
    this.attachDaemonWatcher()
  }

  /** One controller for the current home/bin/control settings. */
  private createDaemonController(): DaemonController {
    const state = this.settings.state
    return new DaemonController({
      home: resolvePaseoHome(state.paseoHome),
      bin: state.daemonBin,
      controlEnabled: state.daemonControlEnabled,
      timeoutMs: state.daemonControlTimeoutMs,
      logger: this.log,
      connection: () => {
        const primary = this.pool.status().hosts.find((host) => host.hostId === DEFAULT_HOST_ID) ?? this.pool.status().hosts[0]
        return { transport: primary?.transport ?? 'none', ...(primary?.version === undefined ? {} : { version: primary.version }) }
      },
    })
  }

  /** Restart the periodic daemon probe and its broadcast wiring. */
  private attachDaemonWatcher(): void {
    this.daemonDispose?.()
    this.daemonDispose = this.daemon.onChange((view) => {
      this.transport?.broadcast({ type: 'daemon', seq: this.nextSeq(), daemon: view })
    })
    this.daemon.watch()
  }

  /** Answer one local daemon control verb, refusing when the panel would. */
  private async daemonAction(action: DaemonVerb) {
    const view = await this.daemon.run(action)
    this.transport?.broadcast({ type: 'daemon', seq: this.nextSeq(), daemon: view })
    return view
  }

  /** Whether the configured credential record resolves to a value (never the value itself). */
  private get credentialConfigured(): boolean {
    return this.credentialPresence
  }

  /** Credentials priority: the configured reference/record → daemon env ref → pool env/file. */
  private async fetchCredential(hostId: string): Promise<string | undefined> {
    const store = this.ctx.get('credentials') as unknown as CredentialStorePort | undefined
    try {
      const configured = await readCredentialOf(store, this.settings.state.credentialRef)
      if (configured !== undefined) { this.credentialPresence = true; return configured }
      const envName = (this.config.daemonPasswordEnv ?? '').trim() || 'PASEO_PASSWORD'
      const resolved = await readCredentialOf(store, envName)
      if (resolved !== undefined) { this.credentialPresence = true; return resolved }
    } catch (error) { this.log.add('debug', `aaid: credential lookup for ${hostId} failed: ${errorMessage(error)}`) }
    return undefined
  }

  /** Credential presence/writability for the settings page (no secret value). */
  async credentialView(): Promise<AaidCredentialView> {
    return credentialViewOf(this.ctx.get('credentials') as unknown as CredentialStorePort | undefined, this.settings.state.credentialRef)
  }

  /** Store one secret under the configured ref/record key and report presence. */
  async setCredential(value: string): Promise<AaidCredentialView> {
    if (value.length === 0) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'the credential value is empty')
    const view = await setCredentialOf(this.ctx.get('credentials') as unknown as CredentialStorePort | undefined, this.settings.state.credentialRef, value)
    this.credentialPresence = view.configured
    this.log.add('info', `aaid: credential ${view.ref} updated (${view.kind})`)
    return view
  }

  /** Remove the configured credential and report the remaining presence. */
  async clearCredential(): Promise<AaidCredentialView> {
    const view = await clearCredentialOf(this.ctx.get('credentials') as unknown as CredentialStorePort | undefined, this.settings.state.credentialRef)
    this.credentialPresence = view.configured
    this.log.add('info', `aaid: credential ${view.ref} cleared (${view.kind})`)
    return view
  }
}

/** Translate a client-adapter failure code to a protocol error code. */
function paseoRpcCode(code: string): AaidErrorCode {
  if (code === 'NOT_CONNECTED') return AAID_ERROR_CODES.NotConnected
  if (code === 'UNKNOWN_AGENT' || code === 'STALE_AGENT_HANDLE') return AAID_ERROR_CODES.UnknownAgent
  return (AAID_ERROR_CODE_LIST as readonly string[]).includes(code) ? code as AaidErrorCode : AAID_ERROR_CODES.Internal
}
/** Clamp an untrusted limit to `[min, max]`, flooring numbers. */
function clampInt(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : max
}
/** True for a non-array object (untrusted JSON record). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
/** Human-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

