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
  type AaidControlView, type AaidDraftPicks, type AaidErrorCode, type AaidHostView,
  type AaidProviderView, type AaidQueueRowView, type AaidRpcRequest, type AaidSubagentRowView,
  type AaidSessionView, type AaidSettingsView, type AaidStatusView, type AaidTodoRowView,
} from '../shared/protocol.js'
import type { Config } from './config.js'
import { liveValue } from './config.js'
import { DiagnosticLog, type DiagnosticLevel } from './log.js'
import { SettingsStore } from './settings-store.js'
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
/** Stable wire failure raised inside dispatch; mapped to an RPC error envelope. */
export class AaidDispatchError extends Error {
  constructor(readonly code: AaidErrorCode, message: string) { super(message); this.name = 'AaidDispatchError' }
}
/** Structural credential store (`ctx.credentials`, S43); fetched per dial, never logged. */
interface CredentialStorePort {
  resolve(ref: string): Promise<{ readonly value: string } | undefined>
  readRecord?(key: string): Promise<{ readonly kind: string; readonly key?: string } | undefined>
}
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
  getSession(sessionId: string): AaidSessionView | undefined {
    const binding = this.bindings.get(sessionId)
    return binding === undefined ? undefined : this.sessionViewOf(sessionId, binding)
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
    await this.applyDraftPicks(sessionId, {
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
  private unboundView(sessionId: string): AaidSessionView {
    return { sessionId, preset: 'aaid', bindingState: 'unbound', turnState: 'idle', started: false, currentModel: '', controls: [], thinkingOptions: [], queue: [], queueHeld: false, subagents: [], background: [], pending: null, todos: [], turnBoundaries: [], canRewind: false, canFork: false, canSwitchProvider: false }
  }
  /** Sync view from the durable binding; live queue/subagents ride their own RPCs. */
  private sessionViewOf(sessionId: string, binding: PersistedSessionBinding): AaidSessionView {
    const provider = this.paseoCatalog.agent(binding.agentKind); const caps = provider?.capabilities
    const controls: readonly AaidControlView[] = (provider?.controls ?? []).map((c) => ({
      id: c.key, kind: c.type, label: c.label,
      ...(c.description === undefined ? {} : { description: c.description }),
      ...(c.tooltip === undefined ? {} : { tooltip: c.tooltip }),
      ...(c.icon === undefined ? {} : { icon: c.icon }),
      value: optionValue(binding.options[c.key]) ?? c.defaultValue ?? null,
      ...(c.choices === undefined ? {} : { options: c.choices.map((ch) => ({ id: ch.value, label: ch.label, ...(ch.description === undefined ? {} : { description: ch.description }) })) }),
    }))
    return {
      sessionId, preset: 'aaid', bindingState: binding.paseoAgentId === null ? 'unbound' : 'bound',
      binding: { providerId: binding.agentKind, modelId: binding.modelId ?? '', modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId, ...(binding.paseoAgentId === null ? {} : { paseoAgentId: binding.paseoAgentId }) },
      turnState: 'idle', started: binding.paseoAgentId !== null, currentModel: binding.modelId ?? '',
      currentThinkingOptionId: binding.thinkingOptionId, currentModeId: binding.modeId,
      controls, thinkingOptions: provider?.models.find((m) => m.id === binding.modelId)?.thinkingOptions ?? [],
      queue: [], queueHeld: false, subagents: [], background: [], pending: null,
      todos: todoRowsOf(binding.lastTodos),
      turnBoundaries: binding.turnBoundaries.map((b) => ({ dshTurn: b.dshTurn, turnEndSeq: b.turnEndSeq })),
      ...rewindFlagsOf(caps, binding.paseoAgentId !== null),
      canSwitchProvider: this.settings.state.allowMidChatProviderSwitch && binding.paseoAgentId !== null,
    }
  }

  // -- RPC dispatch ---------------------------------------------------------------
  // Failures return a protocol error envelope as the dispatch value (stable
  // codes survive the transport's success wrap); nothing throws across the wire.
  // Protocol actions Phase 1 does not serve yet (`import.*`, `worktree.*`,
  // `subagents.detach`/`archive`, `session.get` for unbound) answer BAD_REQUEST
  // or an unbound view instead of throwing.
  /** Application dispatch for `registerAaidTransport`; never throws. */
  readonly dispatch: AaidDispatch = async (request: AaidRpcRequest) => {
    try {
      switch (request.action) {
        case AAID_ACTIONS.StatusGet: return this.statusView()
        case AAID_ACTIONS.CatalogGet: return catalogPayloadOf(this.paseoCatalog.snapshot())
        case AAID_ACTIONS.SettingsGet: return this.settingsView()
        case AAID_ACTIONS.SettingsSet: return await this.applySettings(request.settings)
        case AAID_ACTIONS.DaemonGet: return await this.daemon.probe()
        case AAID_ACTIONS.DaemonStart: return await this.daemonAction('start')
        case AAID_ACTIONS.DaemonStop: return await this.daemonAction('stop')
        case AAID_ACTIONS.DaemonRestart: return await this.daemonAction('restart')
        case AAID_ACTIONS.DaemonReload: return await this.daemonAction('reload')
        case AAID_ACTIONS.DaemonLogs: return { lines: await this.daemon.logs(request.limit ?? 200) }
        case AAID_ACTIONS.HostConnect: await this.ensureConnected(request.hostId); return this.statusView()
        case AAID_ACTIONS.HostDisconnect: return await this.disconnectHost(request.hostId)
        case AAID_ACTIONS.HostsList: return { hosts: await this.listHosts() }
        case AAID_ACTIONS.SessionGet: return { session: this.getSession(request.sessionId) ?? this.unboundView(request.sessionId) }
        case AAID_ACTIONS.SessionDraftPicks: return { session: await this.applyDraftPicks(request.sessionId, request.picks) }
        case AAID_ACTIONS.SessionSetModel: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            // One bundle instead of a model write followed by a thinking write:
            // the daemon applies it atomically, so no interleaved mutation can
            // observe half the new configuration. `expectedProvider` prevents a
            // cross-provider write after a handoff changed the agent kind.
            await this.paseo.applyConfig(agentId, {
              modelId: request.modelId,
              ...(request.thinkingOptionId === undefined ? {} : { thinkingOptionId: request.thinkingOptionId }),
            }, binding.agentKind)
            const patch: Partial<PersistedSessionBinding> = { modelId: request.modelId, ...(request.thinkingOptionId === undefined ? {} : { thinkingOptionId: request.thinkingOptionId }) }
            await this.bindings.patch(request.sessionId, patch); await this.rememberFrom(binding, patch)
          }) }
        }
        case AAID_ACTIONS.SessionSetThinking: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.paseo.applyConfig(agentId, { thinkingOptionId: request.thinkingOptionId }, binding.agentKind)
            await this.bindings.patch(request.sessionId, { thinkingOptionId: request.thinkingOptionId }); await this.rememberFrom(binding, { thinkingOptionId: request.thinkingOptionId })
          }) }
        }
        case AAID_ACTIONS.SessionSetMode: {
          if (request.modeId === null) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'clearing the mode is not supported by the daemon client')
          const modeId = request.modeId
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.paseo.applyConfig(agentId, { modeId }, binding.agentKind)
            await this.bindings.patch(request.sessionId, { modeId }); await this.rememberFrom(binding, { modeId })
          }) }
        }
        case AAID_ACTIONS.SessionSetOption: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.paseo.applyConfig(agentId, { options: { [request.controlId]: request.value } }, binding.agentKind)
            await this.bindings.patch(request.sessionId, { options: { ...binding.options, [request.controlId]: request.value } })
          }) }
        }
        case AAID_ACTIONS.SessionSwitchProvider: return { session: await this.switchProvider(request.sessionId, request) }
        case AAID_ACTIONS.TurnCancel: {
          await this.interrupt(request.sessionId)
          return { session: this.getSession(request.sessionId) ?? this.unboundView(request.sessionId) }
        }
        case AAID_ACTIONS.QueueGet: return await this.queuePayload(request.sessionId)
        case AAID_ACTIONS.QueueWithdraw: {
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          await this.paseo.withdrawQueued(agentId, request.queueItemId)
          return await this.queuePayload(request.sessionId)
        }
        case AAID_ACTIONS.QueuePromote: {
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          await this.paseo.promoteQueued(agentId, request.queueItemId, 'steer')
          return await this.queuePayload(request.sessionId)
        }
        case AAID_ACTIONS.BackgroundGet: return { background: await this.backgroundPayload(request.sessionId) }
        case AAID_ACTIONS.BackgroundStop: {
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          const items = await this.paseo.background(agentId)
          const item = items.find((i) => i.id === request.backgroundItemId)
          if (item === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, `unknown background item: ${request.backgroundItemId}`)
          await this.paseo.stopBackground(agentId, item)
          return { background: await this.backgroundPayload(request.sessionId) }
        }
        case AAID_ACTIONS.CommandsGet: return await this.commandsPayload(request.sessionId)
        case AAID_ACTIONS.SubagentsGet: return { subagents: await this.subagentsPayload(request.sessionId) }
        case AAID_ACTIONS.SubagentsDetach: {
          const binding = this.requireBinding(request.sessionId)
          const child = binding.subagents[request.subagentId]
          if (child !== undefined) await this.closeChild(request.sessionId, child)
          await this.bindings.removeSubagent(request.sessionId, request.subagentId)
          return { subagents: await this.subagentsPayload(request.sessionId) }
        }
        case AAID_ACTIONS.SubagentsArchive: {
          const binding = this.requireBinding(request.sessionId)
          const agentId = this.requireAgentId(binding)
          // Provider archive is the durable operation; dropping the mirror is
          // a local consequence, never the other way around.
          await this.paseo.archiveProviderSubagents(agentId, [request.subagentId])
          const child = binding.subagents[request.subagentId]
          if (child !== undefined) await this.closeChild(request.sessionId, child)
          await this.bindings.removeSubagent(request.sessionId, request.subagentId)
          return { subagents: await this.subagentsPayload(request.sessionId) }
        }
        case AAID_ACTIONS.SubagentsUnarchive: {
          await this.paseo.unarchiveAgent(request.subagentId)
          return { subagents: await this.subagentsPayload(request.sessionId) }
        }
        case AAID_ACTIONS.RewindApply: return { session: await this.applyRewind(request) }
        case AAID_ACTIONS.ForkContext: return { sessionId: await this.forkContext(request.sessionId, request.turn) }
        case AAID_ACTIONS.PendingAnswer: {
          if (this.interaction === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'the interaction bridge is not attached yet')
          if (typeof this.interaction.answerPending !== 'function') throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'the interaction bridge cannot answer pending requests')
          await this.interaction.answerPending(request.sessionId, {
            requestId: request.requestId, optionId: request.optionId,
            ...(request.text === undefined ? {} : { text: request.text }),
            ...(request.selections === undefined ? {} : { selections: request.selections }),
          })
          return { session: this.getSession(request.sessionId) ?? this.unboundView(request.sessionId) }
        }
        case AAID_ACTIONS.ImportRecent: {
          const entries = await this.paseo.recentProviderSessions(request.providerId)
          const sessions = entries.slice(0, clampInt(request.limit ?? 20, 1, 100)).map((entry) => ({
            providerId: entry.providerId,
            providerSessionId: entry.providerSessionId,
            ...(entry.title === undefined || entry.title === null ? {} : { title: entry.title }),
            cwd: entry.cwd,
            ...(Number.isNaN(Date.parse(entry.lastActivityAt)) ? {} : { updatedAt: Date.parse(entry.lastActivityAt) }),
          }))
          return { sessions }
        }
        case AAID_ACTIONS.ImportApply: {
          const agentId = await this.paseo.importProviderSession(request.providerId, request.providerSessionId)
          if (agentId === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${request.providerId} did not return an imported agent`)
          await this.applyDraftPicks(request.sessionId, { providerId: request.providerId })
          await this.bindings.patch(request.sessionId, { paseoAgentId: agentId })
          return { session: this.getSession(request.sessionId) ?? this.unboundView(request.sessionId) }
        }
        case AAID_ACTIONS.LogsGet: {
          const limit = clampInt(request.limit ?? 200, 1, 500)
          const level = request.level === undefined ? undefined : request.level === 'warning' ? 'warn' : request.level
          return { lines: this.log.entriesList().filter((e) => level === undefined || e.level === level).slice(-limit).map((e) => e.line) }
        }
        default: {
          const unknown = request as unknown as { action?: string; requestId?: string }
          return rpcErr(unknown.action ?? 'unknown', AAID_ERROR_CODES.BadRequest, `unsupported AAID action: ${unknown.action ?? 'unknown'}`, unknown.requestId)
        }
      }
    } catch (error) { return this.rpcFailure(request, error) }
  }

  private rpcFailure(request: AaidRpcRequest, error: unknown): unknown {
    let code: AaidErrorCode = AAID_ERROR_CODES.Internal
    if (error instanceof AaidDispatchError) code = error.code
    else if (error instanceof PaseoRpcError) code = paseoRpcCode(error.code)
    else if (error instanceof PaseoUnavailableError) code = error.code === 'UNKNOWN_HOST' ? AAID_ERROR_CODES.BadRequest : AAID_ERROR_CODES.NotConnected
    const message = errorMessage(error)
    this.log.add('warn', `aaid: action ${request.action} failed (${code}): ${message}`)
    return rpcErr(request.action, code, message, request.requestId)
  }

  private requireBinding(sessionId: string): PersistedSessionBinding {
    const binding = this.bindings.get(sessionId)
    if (binding === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.UnknownSession, `unknown AAID session: ${sessionId}`)
    return binding
  }
  private requireAgentId(binding: PersistedSessionBinding): string {
    if (binding.paseoAgentId === null) throw new AaidDispatchError(AAID_ERROR_CODES.UnknownAgent, 'this Session has no external agent yet')
    return binding.paseoAgentId
  }
  /** Run one live control change against a session's agent, then re-view. */
  private async controlSession(sessionId: string, run: (agentId: string, binding: PersistedSessionBinding) => Promise<void>): Promise<AaidSessionView> {
    const binding = this.requireBinding(sessionId)
    const agentId = this.requireAgentId(binding)
    await run(agentId, binding)
    return this.getSession(sessionId) ?? this.unboundView(sessionId)
  }
  private async rememberFrom(binding: PersistedSessionBinding, patch: Partial<PersistedSessionBinding>): Promise<void> {
    await this.bindings.rememberPicked({
      agentKind: binding.agentKind,
      modelId: patch.modelId === undefined ? binding.modelId : patch.modelId,
      modeId: patch.modeId === undefined ? binding.modeId : patch.modeId,
      thinkingOptionId: patch.thinkingOptionId === undefined ? binding.thinkingOptionId : patch.thinkingOptionId,
    })
  }
  private async queuePayload(sessionId: string): Promise<{ queue: readonly AaidQueueRowView[]; held: boolean }> {
    const agentId = this.bindings.get(sessionId)?.paseoAgentId
    if (agentId === null || agentId === undefined) return { queue: [], held: false }
    const snapshot = await this.paseo.queue(agentId)
    return { queue: snapshot.items.map(queueRowOf), held: snapshot.held }
  }
  private async backgroundPayload(sessionId: string) {
    const agentId = this.bindings.get(sessionId)?.paseoAgentId
    if (agentId === null || agentId === undefined) return []
    const items = await this.paseo.background(agentId)
    return items.map((item) => ({ id: item.id, title: item.title, ...(item.description === undefined ? {} : { description: item.description }), ...(item.status === undefined ? {} : { status: item.status }) }))
  }
  private async commandsPayload(sessionId: string) {
    const agentId = this.bindings.get(sessionId)?.paseoAgentId
    if (agentId === null || agentId === undefined) return { commands: [], status: 'idle' as const }
    try {
      const result = await this.paseo.commands(agentId)
      return { commands: result.commands, status: 'ready' as const, ...(result.error === undefined ? {} : { error: result.error }) }
    } catch (error) {
      this.log.add('warn', `aaid: commands for ${sessionId} failed: ${errorMessage(error)}`)
      return { commands: [], status: 'error' as const, error: errorMessage(error) }
    }
  }
  private async subagentsPayload(sessionId: string): Promise<readonly AaidSubagentRowView[]> {
    const binding = this.bindings.get(sessionId)
    if (binding?.paseoAgentId === null || binding?.paseoAgentId === undefined) return []
    const rows = await this.paseo.subagents(binding.paseoAgentId)
    return rows.map((d): AaidSubagentRowView => ({
      id: d.id, paseoId: d.id,
      ...(binding.subagents[d.id] === undefined ? {} : { childSessionId: binding.subagents[d.id] }),
      parentId: d.parentId ?? null, title: d.title ?? null, description: d.description ?? null, subtitle: d.subtitle ?? null,
      status: d.status, toolCallId: d.toolCallId ?? null, createdAt: d.createdAt, updatedAt: d.updatedAt,
      ...(d.archivedAt === null || d.archivedAt === undefined ? {} : { archived: true }), hidden: false,
    }))
  }
  /** Close one mirrored child, tolerating a mirror that is not attached or already gone. */
  private async closeChild(sessionId: string, childSessionId: string): Promise<void> {
    try { await this.subagentMirror?.closeSubagent(sessionId, childSessionId) } catch (error: unknown) {
      this.log.add('warn', `aaid: could not close mirrored child ${childSessionId}: ${errorMessage(error)}`)
    }
  }

  /**
   * Queue (or, before the first prompt, apply) a mid-chat provider handoff.
   *
   * The daemon's switch call carries the *next* prompt so no hidden turn runs
   * outside the DSH transcript. A bound Session therefore records the target
   * in `pendingSwitch`; the turn driver performs the handoff while sending
   * the user's message. Before the first prompt there is no agent to switch,
   * so the pick is written directly.
   */
  private async switchProvider(sessionId: string, request: Extract<AaidRpcRequest, { action: typeof AAID_ACTIONS.SessionSwitchProvider }>): Promise<AaidSessionView> {
    const binding = this.requireBinding(sessionId)
    const provider = this.paseoCatalog.agent(request.providerId)
    if (provider === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, `unknown provider: ${request.providerId}`)
    if (!provider.enabled || provider.status === 'error' || provider.status === 'unavailable') {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${request.providerId} is not available (${provider.status})`)
    }
    if (this.isDriving(sessionId)) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'finish or cancel the running turn before switching providers')
    const modelId = request.modelId ?? provider.models[0]?.id ?? null
    const model = provider.models.find((candidate) => candidate.id === modelId)
    const modeId = request.modeId ?? provider.defaultModeId ?? provider.modes[0]?.id ?? null
    const thinkingOptionId = model?.defaultThinkingOptionId ?? model?.thinkingOptions?.[0]?.id ?? null
    if (binding.paseoAgentId === null) {
      await this.bindings.patch(sessionId, {
        agentKind: request.providerId,
        modelId,
        modeId: modeId ?? null,
        thinkingOptionId,
        options: {},
        pendingSwitch: null,
      })
    } else {
      await this.bindings.patch(sessionId, {
        pendingSwitch: { providerId: request.providerId, modelId, modeId: modeId ?? null, thinkingOptionId },
      })
    }
    this.onBindingChange(sessionId)
    return this.getSession(sessionId) ?? this.unboundView(sessionId)
  }

  private async applyRewind(request: Extract<AaidRpcRequest, { action: typeof AAID_ACTIONS.RewindApply }>): Promise<AaidSessionView> {
    const binding = this.requireBinding(request.sessionId); const agentId = this.requireAgentId(binding)
    const scope = request.scope ?? 'conversation'; const caps = this.paseoCatalog.agent(binding.agentKind)?.capabilities
    if (caps !== undefined && !rewindAllowed(caps, scope)) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${binding.agentKind} does not support rewind scope "${scope}"`)
    const boundary = binding.turnBoundaries.find((b) => b.dshTurn === request.turn)
    if (boundary === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `no completed-turn boundary for turn ${request.turn}`)
    await this.paseo.rewind(agentId, boundary.paseoMessageId, scope)
    // DSH's log is append-only (no public truncate API), so the durable
    // truncation point is the binding: boundaries past the rewind disappear,
    // and the next fork can only target the surviving prefix.
    const kept = binding.turnBoundaries.filter((b) => b.dshTurn <= request.turn)
    await this.bindings.patch(request.sessionId, {
      turnBoundaries: kept,
      rewoundToTurn: request.turn,
      lastTodos: null,
      lastSettledTurnId: null,
    })
    this.onBindingChange(request.sessionId)
    return this.getSession(request.sessionId) ?? this.unboundView(request.sessionId)
  }

  /**
   * Create a native DSH fork at a completed turn and seed the child's first
   * prompt with the provider's handoff text.
   *
   * DSH's Remote fork can neither force the `aaid` preset nor record a parent
   * Session, so this uses the Host data/service ports directly: fork the
   * Session prefix at `turnEndSeq`, compose the preset, create the Agent, then
   * persist a child binding with `paseoAgentId: null` and `seedPrompt`.
   *
   * @param sessionId - source Session id.
   * @param turn - completed turn to fork at.
   * @returns the new child Session id.
   */
  private async forkContext(sessionId: string, turn: number): Promise<string> {
    const binding = this.requireBinding(sessionId)
    const agentId = this.requireAgentId(binding)
    const boundary = binding.turnBoundaries.find((b) => b.dshTurn === turn)
    if (boundary === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `no completed-turn boundary for turn ${turn}`)
    const query = this.ctx.get('sessionQuery') as unknown as SessionQueryPort | undefined
    const agents = this.ctx.get('agents') as unknown as AgentsPort | undefined
    if (query === undefined || agents === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'native session fork is unavailable in this deployment')
    const parent = SessionId(sessionId)
    const childId = SessionId(`session-${randomUUID()}`)
    const observation = await query.observeSession(parent)
    try {
      const data = await observation.data.fork(childId, {
        at: boundary.turnEndSeq,
        meta: {
          parentSession: parent,
          agentPreset: 'aaid',
          ...(observation.header?.cwd === undefined ? {} : { cwd: observation.header.cwd }),
        },
      })
      const presets = this.ctx.get('agentPresets') as unknown as AgentPresetsPort | undefined
      const setup = async (agentCtx: unknown): Promise<void> => {
        installModelSelection(agentCtx as Parameters<typeof installModelSelection>[0])
        if (presets !== undefined) await presets.mount(agentCtx, 'aaid')
      }
      await agents.createFromData(data, {
        mode: 'create',
        agentOptions: { provider: 'aaid', model: 'default' },
        setup,
      })
    } finally {
      observation[Symbol.dispose]?.()
    }
    let seedPrompt: string | null = null
    try {
      const context = await this.paseo.buildForkContext(agentId, boundary.paseoMessageId)
      seedPrompt = context.text.length === 0 ? null : context.text
    } catch (error: unknown) {
      this.log.add('warn', `aaid: fork context could not be built for ${sessionId}: ${errorMessage(error)}`)
    }
    const child = String(childId)
    await this.bindings.upsert(child, {
      ...binding,
      paseoAgentId: null,
      subagents: {},
      turnBoundaries: [],
      lastTodos: null,
      lastSettledTurnId: null,
      seedPrompt,
      rewoundToTurn: null,
      updatedAt: Date.now(),
    })
    this.log.add('info', `aaid: forked ${sessionId} at turn ${turn} into ${child}`)
    return child
  }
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

  /** Draft picks upsert the binding (cwd/worktree resolve at create in Phase 2). */
  private async applyDraftPicks(sessionId: string, picks: AaidDraftPicks): Promise<AaidSessionView> {
    const existing = this.bindings.get(sessionId); const picked = this.bindings.lastPicked()
    const binding: PersistedSessionBinding = {
      hostId: existing?.hostId ?? DEFAULT_HOST_ID, paseoAgentId: existing?.paseoAgentId ?? null,
      agentKind: picks.providerId.length > 0 ? picks.providerId : existing?.agentKind ?? picked?.agentKind ?? '',
      modelId: picks.modelId !== undefined ? picks.modelId : existing?.modelId ?? picked?.modelId ?? null,
      modeId: picks.modeId !== undefined ? picks.modeId : existing?.modeId ?? picked?.modeId ?? null,
      thinkingOptionId: picks.thinkingOptionId !== undefined ? picks.thinkingOptionId : existing?.thinkingOptionId ?? picked?.thinkingOptionId ?? null,
      options: picks.options === undefined ? existing?.options ?? {} : { ...(existing?.options ?? {}), ...picks.options },
      locked: existing?.locked ?? false, subagents: existing?.subagents ?? {}, turnBoundaries: existing?.turnBoundaries ?? [], lastTodos: existing?.lastTodos ?? null, updatedAt: Date.now(),
    }
    await this.bindings.upsert(sessionId, binding)
    await this.bindings.rememberPicked({ agentKind: binding.agentKind, modelId: binding.modelId, modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId })
    return this.getSession(sessionId) ?? this.unboundView(sessionId)
  }
  /** Credentials priority: the configured credential record → env ref via the store → pool env/file. */
  private async fetchCredential(hostId: string): Promise<string | undefined> {
    try {
      const store = this.ctx.get('credentials') as unknown as CredentialStorePort | undefined
      if (store === undefined) return undefined
      const ref = this.settings.state.credentialRef.trim()
      if (ref.length > 0 && typeof store.readRecord === 'function') {
        const record = await store.readRecord(ref)
        if (record?.kind === 'api-key' && record.key !== undefined && record.key.length > 0) {
          this.credentialPresence = true
          return record.key
        }
      }
      const envName = (this.config.daemonPasswordEnv ?? '').trim() || 'PASEO_PASSWORD'
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)) {
        const resolved = await store.resolve(envName)
        if (resolved !== undefined && resolved.value.length > 0) {
          this.credentialPresence = true
          return resolved.value
        }
      }
    } catch (error) { this.log.add('debug', `aaid: credential lookup for ${hostId} failed: ${errorMessage(error)}`) }
    return undefined
  }
}

/** Map one catalog provider to its wire view (rewind flags from capabilities). */
function providerViewOf(p: PaseoCatalogProviderView): AaidProviderView {
  return {
    id: p.kind, label: p.label, ...(p.description === undefined ? {} : { description: p.description }),
    enabled: p.enabled, status: p.status, ...(p.error === undefined ? {} : { error: p.error }),
    ...(p.docsUrl === undefined ? {} : { docsUrl: p.docsUrl }),
    models: p.models, modes: p.modes, ...(p.defaultModeId === undefined ? {} : { defaultModeId: p.defaultModeId }),
    ...(p.iconSvg === undefined ? {} : { iconSvg: p.iconSvg }),
    supportsRewindConversation: p.capabilities.supportsRewindConversation,
    supportsRewindFiles: p.capabilities.supportsRewindFiles,
    supportsRewindBoth: p.capabilities.supportsRewindBoth,
  }
}
/** `catalog.get` / SSE `catalog` payload from a catalog snapshot. */
function catalogPayloadOf(snapshot: PaseoCatalogSnapshot): { providers: readonly AaidProviderView[]; refreshedAt?: number } {
  return { providers: snapshot.providers.map(providerViewOf), ...(snapshot.refreshedAt === undefined ? {} : { refreshedAt: snapshot.refreshedAt }) }
}
/** Map one daemon queue item to its wire row. */
function queueRowOf(item: PaseoQueueItem): AaidQueueRowView {
  return { id: item.id, seq: item.seq, text: item.text, sender: item.sender, ...(item.senderLabel === undefined ? {} : { senderLabel: item.senderLabel }), held: item.held, state: item.state }
}
/** Whether provider capabilities allow one rewind scope. */
function rewindAllowed(caps: PaseoCatalogProviderView['capabilities'], scope: 'conversation' | 'files' | 'both'): boolean {
  if (scope === 'conversation') return caps.supportsRewindConversation || caps.supportsRewindBoth
  if (scope === 'files') return caps.supportsRewindFiles || caps.supportsRewindBoth
  return caps.supportsRewindBoth || (caps.supportsRewindConversation && caps.supportsRewindFiles)
}
/** Translate a client-adapter failure code to a protocol error code. */
function paseoRpcCode(code: string): AaidErrorCode {
  if (code === 'NOT_CONNECTED') return AAID_ERROR_CODES.NotConnected
  if (code === 'UNKNOWN_AGENT' || code === 'STALE_AGENT_HANDLE') return AAID_ERROR_CODES.UnknownAgent
  return (AAID_ERROR_CODE_LIST as readonly string[]).includes(code) ? code as AaidErrorCode : AAID_ERROR_CODES.Internal
}
/** Validate one stored provider-option value for the control view. */
/** Map a persisted native checklist to the protocol's row vocabulary. */
function todoRowsOf(value: readonly unknown[] | null): AaidTodoRowView[] {
  if (!Array.isArray(value)) return []
  const rows: AaidTodoRowView[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const content = (entry as { content?: unknown }).content
    const status = (entry as { status?: unknown }).status
    if (typeof content !== 'string' || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) continue
    // A settled checklist has no live row: the harness treats an unfinished
    // row as pending, which is also what the native dock contract asserts.
    rows.push({ content, status: status === 'in_progress' ? 'pending' : status })
  }
  return rows
}

function optionValue(value: unknown): boolean | string | null | undefined {
  return typeof value === 'boolean' || typeof value === 'string' || value === null ? value : undefined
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

/** Rewind/fork flags shared by the full view and the incremental patch. */
function rewindFlagsOf(caps: { readonly supportsRewindConversation?: boolean; readonly supportsRewindFiles?: boolean; readonly supportsRewindBoth?: boolean } | undefined, forked: boolean): { canRewind: boolean; canFork: boolean } {
  return {
    canRewind: caps !== undefined && (caps.supportsRewindConversation === true || caps.supportsRewindFiles === true || caps.supportsRewindBoth === true),
    canFork: forked,
  }
}
