/**
 * Lifecycle assembly of one AAID Host activation.
 *
 * Boots the embedded Paseo engine asynchronously (never blocking DSH startup),
 * registers the silent `aaid` adapter, installs the default-model guard, wires
 * transport/SSE and the Phase-2 turn/interaction/subagent runtime, and tears
 * everything down cleanly on stop.
 *
 * @module all-agents-in-dsh/host/host-lifecycle
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { SILENT_PROVIDER } from '../shared/ids.js'
import type { Config } from './config.js'
import { liveValue } from './config.js'
import type { HostConnection } from './host-connection.js'
import type { HostStream } from './host-stream.js'
import { sessionPatchOf } from './host-views.js'
import type { BindingStore } from './store/bindings.js'
import { loadSettings } from './store/settings.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalog } from './paseo/catalog.js'
import type { PaseoClientAdapter } from './paseo/client-adapter.js'
import type { EmbeddedEngineRuntime } from './paseo/embedded-engine.js'
import type { SettingsStore } from './settings-store.js'
import { queueRowOf, todoRowsOf } from './rpc-views.js'
import { backgroundListViewOf } from './rpc-reads.js'
import { InteractionBridge } from './runtime/interaction-bridge.js'
import { TurnDriver } from './runtime/turn-driver.js'
import { SubagentMirror, type SubagentMirrorAdapter, type SubagentMirrorContext } from './runtime/subagent-mirror.js'
import type { AaidDispatch } from './transport.js'
import type { AgentDefaultModelPort, SubagentPort, TurnRuntimePort } from './host-contracts.js'

/** Everything the lifecycle needs from the coordinator, all live. */
export interface HostLifecycleDeps {
  readonly ctx: Context
  readonly config: Config
  readonly log: DiagnosticLog
  readonly settings: SettingsStore
  readonly engine: EmbeddedEngineRuntime
  readonly paseo: PaseoClientAdapter
  readonly paseoCatalog: PaseoCatalog
  readonly bindings: BindingStore
  readonly connections: HostConnection
  readonly stream: HostStream
  readonly silentAdapter: LlmAdapter
  readonly dispatch: AaidDispatch
  readonly attachTurnRuntime: (port: TurnRuntimePort) => void
  readonly attachSubagentMirror: (port: SubagentPort) => void
}

/** Init/stop wiring of one Host activation. */
export class HostLifecycle {
  private readonly unsubscribers: Array<() => void> = []
  private readonly lastTurnStates = new Map<string, 'streaming' | 'completed' | 'aborted' | 'failed' | 'idle'>()
  private interactionBridge: InteractionBridge | undefined
  private turnDriver: TurnDriver | undefined
  private mirror: SubagentMirror | undefined
  private silentAdapter: LlmAdapter | undefined
  private silentRegistration: (() => void) | undefined
  private started = false
  private stopped = false

  constructor(private readonly deps: HostLifecycleDeps) {
    this.silentAdapter = deps.silentAdapter
  }

  /** The raw subagent mirror, once attached. */
  get subagentMirror(): SubagentMirror | undefined {
    return this.mirror
  }

  /** Live turn state recorded for one session (reads runtime state, never resets to idle blindly). */
  liveTurnState(sessionId: string): 'streaming' | 'completed' | 'aborted' | 'failed' | 'idle' {
    if (this.turnDriver?.isDriving(sessionId) === true) return 'streaming'
    return this.lastTurnStates.get(sessionId) ?? 'idle'
  }

  /** Wire subscriptions, store, transport, guards, engine and runtime. */
  async init(): Promise<void> {
    if (this.started) return
    this.started = true

    this.deps.log.attach((level, message) => {
      const logger = this.deps.ctx.logger?.('all-agents-in-dsh')
      if (level === 'error') logger?.error?.(message)
      else if (level === 'warn') logger?.warn?.(message)
      else if (level === 'debug') logger?.debug?.(message)
      else logger?.info?.(message)
    })
    const logFile = process.env['AAID_LOG_FILE']
    if (logFile !== undefined && logFile.length > 0) this.deps.log.attachFile(logFile)
    await this.deps.bindings.open()
    const storedSettings = await loadSettings()
    if (storedSettings !== undefined) this.deps.settings.apply(storedSettings)
    this.unsubscribers.push(this.deps.bindings.onChange((change) => this.onBindingChange(change.sessionId)))
    this.unsubscribers.push(this.deps.engine.onQueueChange((agentId) => { void this.publishQueueForAgent(agentId) }))
    this.unsubscribers.push(this.deps.engine.onBackgroundChange((agentId) => { void this.publishBackgroundForAgent(agentId) }))
    this.unsubscribers.push(this.deps.engine.onQueueError((event) => {
      const ids = event.messageIds.length > 0 ? `[${event.messageIds.join(', ')}] ` : ''
      const summary = `${ids}${event.error}`
      this.deps.log.add('warn', `aaid: queued message dispatch failed on ${event.agentId}: ${summary}`)
      this.deps.stream.publishBanner('error', summary)
      void this.publishQueueForAgent(event.agentId)
    }))
    this.deps.paseoCatalog.open()
    this.deps.connections.subscribe()
    this.unsubscribers.push(this.deps.paseoCatalog.onChange(() => this.deps.connections.emitCatalog()))
    this.installModelGuard()
    this.registerSilentAdapterNow()
    this.deps.stream.start(this.deps.ctx, this.deps.dispatch)
    this.watchVolatile()
    this.watchTurnState()
    this.deps.ctx.effect(() => () => { void this.stop() }, 'aaid: lifetime')

    // Boot the embedded Paseo agent core asynchronously so DSH startup stays fast.
    void this.deps.connections.ensureReady().catch((error: unknown) => {
      this.deps.log.add('warn', `aaid: embedded engine boot failed: ${errorMessage(error)}`)
    })

    const settings = this.deps.settings
    const interaction = new InteractionBridge({ ctx: this.deps.ctx, logger: this.deps.log, agentFor: (id) => this.deps.ctx.agents.get(id as never) as Agent | undefined })
    const driver = new TurnDriver({
      ctx: this.deps.ctx,
      adapter: this.deps.paseo,
      bindings: this.deps.bindings,
      interaction,
      logger: this.deps.log,
      config: { get defaultModes() { return settings.state.defaultModes }, get turnIdleTimeoutMs() { return settings.state.turnIdleTimeoutMs } },
      allowMidChatProviderSwitch: () => settings.state.allowMidChatProviderSwitch,
      onUsage: (sessionId, usage) => { this.deps.stream.publishSessionPatch(sessionId, { usage }) },
      onTodos: (sessionId, todos) => { this.deps.stream.publishSessionPatch(sessionId, { todos: todoRowsOf(todos) }) },
      onTurnState: (sessionId, turnState, error) => {
        this.lastTurnStates.set(sessionId, turnState)
        this.deps.stream.publishSessionPatch(sessionId, { turnState, ...(error === undefined ? {} : { error }) })
      },
    })
    this.deps.attachTurnRuntime({
      drivePreStep: (input) => driver.drive(input),
      forwardSteer: (id, message) => driver.forwardSteer(id, message, this.deps.ctx.agents.get(id as never) as Agent | undefined),
      forwardQueue: (id, message) => driver.forwardQueue(id, message, this.deps.ctx.agents.get(id as never) as Agent | undefined),
      interrupt: (id) => driver.cancel(id),
      closeSession: (id) => driver.close(id),
      isDriving: (id) => driver.isDriving(id),
    })
    this.interactionBridge = interaction
    this.turnDriver = driver
    const mirror = new SubagentMirror({
      ctx: this.deps.ctx as unknown as SubagentMirrorContext,
      adapter: this.deps.paseo as unknown as SubagentMirrorAdapter,
      bindings: this.deps.bindings,
      logger: this.deps.log,
    })
    this.mirror = mirror
    this.deps.attachSubagentMirror({
      openSubagent: async (sessionId, descriptor) => {
        const agent = this.deps.ctx.agents.get(sessionId as never) as Agent | undefined
        if (agent === undefined) return undefined
        const child = mirror.openChild(agent, descriptor.paseoSubagentId)
        return child === undefined ? undefined : { childSessionId: child.id }
      },
      closeSubagent: async (sessionId) => { await mirror.close(sessionId) },
    })
  }

  /** Release transport, guards, catalog, embedded engine and store. Idempotent. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    const stack = new Error('stop').stack?.split('\n').slice(1, 4).join(' | ') ?? 'no stack'
    this.deps.log.add('info', `aaid: service stopping (${stack})`)
    for (const off of this.unsubscribers.splice(0)) { try { off() } catch { /* already released */ } }
    this.deps.connections.close()
    this.silentRegistration?.()
    this.silentRegistration = undefined
    this.interactionBridge?.close()
    this.turnDriver?.dispose()
    this.interactionBridge = undefined
    this.turnDriver = undefined
    await this.mirror?.dispose().catch((error: unknown) => this.deps.log.add('warn', `aaid: subagent mirror dispose failed: ${errorMessage(error)}`))
    this.mirror = undefined
    await this.deps.stream.stop()
    this.deps.paseoCatalog.close()
    await this.deps.engine.close().catch(() => undefined)
    await this.deps.bindings.close().catch(() => undefined)
    this.started = false
  }

  /** Reconcile live state with volatile `enabledAgents` updates. */
  reconcile(): void {
    this.deps.settings.syncMirrors(liveValue(this.deps.config.enabledAgents))
    this.deps.paseoCatalog.reconcile()
    this.deps.connections.emitCatalog()
  }

  /** Broadcast the incremental projection of one binding commit. */
  onBindingChange(sessionId: string | null): void {
    if (sessionId === null) return
    const binding = this.deps.bindings.get(sessionId)
    this.deps.stream.publishSessionPatch(sessionId, sessionPatchOf(binding, binding === undefined ? undefined : this.deps.paseoCatalog.agent(binding.agentKind), this.deps.settings.state.allowMidChatProviderSwitch))
  }

  private async publishQueueForAgent(agentId: string): Promise<void> {
    const entries = Object.entries(this.deps.bindings.list())
    const sessionIds = entries.filter(([, binding]) => binding.paseoAgentId === agentId).map(([sessionId]) => sessionId)
    if (sessionIds.length === 0) return
    try {
      const snapshot = await this.deps.paseo.queue(agentId)
      const rows = snapshot.items.map(queueRowOf)
      for (const sessionId of sessionIds) {
        this.deps.stream.publishQueue(sessionId, rows, snapshot.held)
      }
    } catch (error: unknown) {
      this.deps.log.add('debug', `aaid: queue push refresh failed for ${agentId}: ${errorMessage(error)}`)
    }
  }

  private async publishBackgroundForAgent(agentId: string): Promise<void> {
    const entries = Object.entries(this.deps.bindings.list())
    const sessionIds = entries.filter(([, binding]) => binding.paseoAgentId === agentId).map(([sessionId]) => sessionId)
    if (sessionIds.length === 0) return
    try {
      const items = backgroundListViewOf(await this.deps.paseo.background(agentId))
      for (const sessionId of sessionIds) {
        this.deps.stream.publishBackground(sessionId, items)
      }
    } catch (error: unknown) {
      this.deps.log.add('debug', `aaid: background push refresh failed for ${agentId}: ${errorMessage(error)}`)
    }
  }

  /** Register the invisible silent `aaid` adapter. */
  registerSilentAdapter(adapter: LlmAdapter): void {
    this.silentAdapter = adapter
    this.registerSilentAdapterNow()
  }

  private registerSilentAdapterNow(): void {
    if (this.silentRegistration !== undefined || this.silentAdapter === undefined) return
    try { this.silentRegistration = this.deps.ctx.llm.registerAdapter([SILENT_PROVIDER], this.silentAdapter) }
    catch (error) { this.deps.log.add('warn', `aaid: silent adapter registration failed: ${errorMessage(error)}`) }
  }

  /** Refuse to persist the silent provider as the global default model. */
  private installModelGuard(): void {
    this.deps.ctx.inject(['agentDefaultModel'], (scope) => {
      const service = scope.get('agentDefaultModel') as unknown as AgentDefaultModelPort | undefined
      if (service === undefined || typeof service.saveSelection !== 'function') return
      const original = service.saveSelection.bind(service)
      service.saveSelection = async (next) => {
        if (next.provider === SILENT_PROVIDER) {
          this.deps.log.add('warn', `aaid: refused to persist silent provider "${SILENT_PROVIDER}" as the global default model`)
          return
        }
        const current = service.currentSelection?.()
        if (current !== undefined && current.provider === next.provider && current.model === next.model
          && (current.reasoningEffort ?? '') === (next.reasoningEffort ?? '')) return
        await original(next)
      }
      scope.effect(() => () => { service.saveSelection = original }, 'aaid: default-model guard')
    })
  }

  private watchTurnState(): void {
    const source = this.deps.ctx as unknown as { on(name: string, listener: (payload: { agent: Agent; status: string }) => void): () => void }
    this.unsubscribers.push(source.on('agent/status', ({ agent, status }) => {
      const sessionId = agent.session.id
      if (this.deps.bindings.get(sessionId) === undefined) return
      if (status === 'running') {
        this.lastTurnStates.set(sessionId, 'streaming')
        this.deps.stream.publishSessionPatch(sessionId, { turnState: 'streaming' })
        return
      }
      const last = this.lastTurnStates.get(sessionId)
      if (last === 'completed' || last === 'aborted' || last === 'failed') return
      this.lastTurnStates.set(sessionId, 'idle')
      this.deps.stream.publishSessionPatch(sessionId, { turnState: 'idle' })
    }))
  }

  private watchVolatile(): void {
    const source = this.deps.ctx as unknown as { on(name: string, listener: (paths: readonly (readonly string[])[]) => void): () => void }
    const off = source.on('loader/volatile-update', (paths) => {
      if (!paths.some((p) => p[0] === 'enabledAgents')) return
      this.deps.log.add('info', 'aaid: volatile configuration changed; reconciling')
      this.reconcile()
    })
    this.deps.ctx.effect(() => off, 'aaid: volatile config watcher')
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
