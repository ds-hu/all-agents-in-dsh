/**
 * The Host half's single owner: one daemon connection, one catalog, one turn
 * registry, one adapter registration, one browser-facing projection.
 *
 * It is a Cordis `Service` (`ctx.aaid`) for exactly one reason: the AAID agent
 * preset is mounted in its own scope and needs to reach the turn registry to
 * install its tool executor. A service name is the platform's way to cross a
 * scope boundary without either side importing the other's implementation.
 *
 * Everything expensive is lazy. Applying the plugin opens no socket and reads
 * no disk beyond the small state file; the daemon is dialled when a Session
 * first steps or the settings page asks, and the provider routes are published
 * as soon as the catalog is known.
 *
 * @module all-agents-in-dsh/host/service
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { AdapterRegistrationHandle } from '@deepseek-ai/dsh-llm'
import type { AaidEvent, AaidSessionView, AaidStatusView } from '../shared/api.js'
import type { AaidPendingAnswer } from '../shared/control.js'
import { agentKindOf, PRESET_ID, providerRouteFor } from '../shared/ids.js'
import type { AaidSessionView as SessionView } from '../shared/api.js'
import type { Config } from './config.js'
import { AaidLlmAdapter } from './adapter.js'
import { AgentCatalog } from './catalog.js'
import { AgentControlPlane } from './control.js'
import { ApprovalBridge } from './approvals.js'
import { AaidToolExecutor, type AaidToolEnvironment } from './executor.js'
import { DiagnosticLog } from './log.js'
import { mountModelGuard, type ModelPort } from './model-guard.js'
import { PaseoLink, type PaseoConnectionState } from './paseo/link.js'
import { PromptCapture, type CaptureAttachmentSource } from './prompt-capture.js'
import { SessionStructures } from './session-structures.js'
import { SessionSink } from './sink.js'
import { readState } from './state.js'
import { TurnRegistry, type TurnSettings } from './turns.js'

/** Route prefix this bundle owns on the DSH web server. */
export const CLIENT_ROUTE_PREFIX = '/aaid'

/** Server-Sent-Events endpoint the browser subscribes to. */
export const EVENTS_ROUTE = `${CLIENT_ROUTE_PREFIX}/events`

/** Read-only status endpoint (loopback only). */
export const STATUS_ROUTE = `${CLIENT_ROUTE_PREFIX}/status`

/** Session projection endpoint (loopback only). */
export const SESSION_ROUTE = `${CLIENT_ROUTE_PREFIX}/session`

/** Action endpoint used by the settings page (loopback only). */
export const ACTION_ROUTE = `${CLIENT_ROUTE_PREFIX}/action`

/** Upper bound on frames buffered for one slow SSE subscriber. */
const MAX_QUEUED_FRAMES = 32

/** One subscribed browser connection. */
interface Subscriber {
  readonly write: (frame: AaidEvent | { type: 'snapshot'; status: AaidStatusView }) => void
  readonly close: () => void
  readonly closed: boolean
  pending: number
}

/**
 * The `ctx.aaid` service: Paseo connection, catalog, turn registry and routes.
 */
export default class AaidHost extends Service {
  /**
   * Declared, not assumed: the service reads agents and asks questions from
   * inside turn and tool handling, so the platform must hold those services
   * before this one starts rather than discovering them at the first turn.
   */
  // `sessions` is what tells a blank Session's preset (the pre-start projection);
  // every listed name is also a Cordis requirement the profile must provide.
  static inject = ['llm', 'tools', 'agents', 'userQuestions', 'sessions', 'agentPresets']

  /**
   * Diagnostics shared by the settings page, `/aaid/status` and the Host log.
   *
   * The ring is larger than a settings panel needs because it is also the only
   * evidence a CI run can collect after the fact: a turn that never settles has
   * to leave a trail naming what the daemon said.
   */
  private readonly log = new DiagnosticLog(500)
  private readonly link: PaseoLink
  private readonly catalog: AgentCatalog
  private readonly sink: SessionSink
  private readonly turns: TurnRegistry
  /** Native-control plane: one projection per Session plus every control action. */
  private readonly control: AgentControlPlane
  /** Last socket state the service acted on, so one loss is handled once. */
  private lastConnectionState: PaseoConnectionState = 'disconnected'
  private readonly adapter: AaidLlmAdapter
  private readonly subscribers = new Set<Subscriber>()
  private registration: AdapterRegistrationHandle | undefined
  /** Sessions whose control projection is being refreshed right now. */
  private readonly refreshing = new Set<string>()
  /** Last control refresh per Session, for the coarse throttle. */
  private readonly refreshedAt = new Map<string, number>()
  private routes: Array<() => void> = []
  /** Sessions already reported as having no pre-start projection (one line each). */
  private readonly preStartMisses = new Set<string>()
  /** Sessions already moved onto the AAID composition by {@link adoptPreset}. */
  private readonly adopted = new Set<string>()
  private started = false
  /** Native Session structures (checklist, sub-agent catalog) the turn bridge writes. */
  private readonly structures: SessionStructures
  /** Prompt attachments: raw references read before projection, resolved before the send. */
  private readonly capture: PromptCapture
  /** Human-in-the-loop bridge: the gate the turns ask and the port the browser answers. */
  private readonly approvals: ApprovalBridge
  /** Disposer for the `/model` fence, once `[Service.init]` mounted it. */
  private guard: (() => void) | undefined

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'aaid')
    this.link = new PaseoLink(() => ({
      daemonUrl: this.config.daemonUrl.get(),
      paseoHome: this.config.paseoHome,
      passwordEnv: this.config.daemonPasswordEnv,
    }), this.log)
    this.catalog = new AgentCatalog(this.link, this.log, () => this.config.enabledAgents.get())
    this.structures = new SessionStructures({
      log: this.log,
      resolveAgent: sessionId => this.agentOf(sessionId),
    })
    // Read the attachment service lazily: a headless profile mounts none, and this
    // row is constructed before the web composition finishes providing services.
    this.capture = new PromptCapture({
      attachments: () => this.ctx.get('attachments') as CaptureAttachmentSource | undefined,
      link: this.link,
      log: this.log,
    })
    this.approvals = new ApprovalBridge({
      log: this.log,
      setPending: (sessionId, pending) => { this.control.setPending(sessionId, pending) },
      resolveAgent: sessionId => this.agentOf(sessionId),
      askNative: input => this.ctx.userQuestions.ask(input),
      // A subscriber is the browser's liveness signal: with none attached the
      // pending card has no reader, so the native question card answers at once
      // instead of every request waiting out the deadline.
      browserAttached: () => this.subscribers.size > 0,
      answerTimeoutMs: this.config.pendingAnswerTimeoutMs,
    })
    this.sink = new SessionSink(
      { version: 1, catalog: {}, bindings: {} },
      this.log,
      sessionId => this.agentOf(sessionId),
      sessionId => this.publishSession(sessionId),
      {
        setUsage: (sessionId, usage) => { this.control.setUsage(sessionId, usage) },
        setMetrics: (sessionId, rows) => { this.control.setMetrics(sessionId, rows) },
        setTurnBoundaries: (sessionId, rows) => { this.control.setTurnBoundaries(sessionId, rows) },
      },
    )
    this.turns = new TurnRegistry({
      link: this.link,
      log: this.log,
      sink: this.sink,
      gate: this.approvals,
      structures: this.structures,
      settings: () => this.turnSettings(),
      outbound: sessionId => this.capture.outbound(sessionId),
    }, sessionId => this.agentOf(sessionId))
    this.control = new AgentControlPlane({
      link: this.link,
      log: this.log,
      bindingOf: sessionId => this.turns.get(sessionId)?.binding ?? this.sink.lastBinding(sessionId),
      agentOf: kind => this.catalog.status(this.log.list()).agents.find(agent => agent.kind === kind),
      publish: sessionId => { this.publishSession(sessionId) },
    })
    this.adapter = new AaidLlmAdapter({
      catalog: this.catalog,
      turns: () => this.turns,
      log: this.log,
      capture: this.capture,
    })
  }

  /**
   * Wire subscriptions once the service is live.
   *
   * `Service.start` is not a Cordis hook: a service that never overrides
   * `[Service.init]` is constructed, registered and then simply sits there, so
   * routes are never mounted and the plugin looks loaded while answering 404.
   * Everything that must happen before the service is usable lives here.
   */
  protected async [Service.init](): Promise<void> {
    if (this.started) return
    this.started = true
    this.log.attach((level, message) => {
      const logger = this.ctx.logger?.('all-agents-in-dsh')
      switch (level) {
        case 'error':
          logger?.error?.(message)
          return
        case 'warn':
          logger?.warn?.(message)
          return
        case 'debug':
          logger?.debug?.(message)
          return
        default:
          logger?.info?.(message)
      }
    })
    const logFile = process.env['AAID_LOG_FILE']
    if (logFile !== undefined && logFile.length > 0) this.log.attachFile(logFile)
    const state = await readState(this.log)
    this.sink.replaceState(state)
    await this.catalog.load()
    // The link notifies on connection changes *and* on every provider push, so
    // absorbing its cache here is what makes the projection live: a provider that
    // finishes discovery turns `aaid-*` from "no models" into a usable route.
    this.link.onChange(() => {
      this.catalog.absorb()
      this.noteConnectionState()
      void this.publishStatus()
      void this.syncRoutes()
    })
    this.catalog.onChange(() => {
      void this.publishStatus()
      void this.syncRoutes()
    })
    // The control plane forwards a browser answer to whichever provider request
    // is waiting behind the published view; the bridge is the only object that
    // knows that request. Without this binding `answerPending` is a hard error.
    this.control.bindPendingPort(this.approvals)
    // The `/model` fence: a conversation cannot change agent, and the composer's
    // route picker is the other way that could happen.
    this.guard = mountModelGuard({
      log: this.log,
      bindingOf: sessionId => this.turns.get(sessionId)?.binding ?? this.sink.lastBinding(sessionId),
      modelOf: sessionId => (this.agentOf(sessionId) as { model?: ModelPort } | undefined)?.model,
      selectAgentModel: (sessionId, model) => this.control.setModel(sessionId, model),
      notice: (sessionId, message) => {
        if (!this.config.showNotices) return
        this.sink.publishNotice(sessionId, 'warning', 'model', message)
      },
      onSessionEvent: listener => this.ctx.on('session/event', (session, event) => {
        const sessionId = String(session.id)
        // Picking one of this plugin's routes IS the decision to run this plugin's
        // composition: a Session created under another preset would otherwise keep
        // that preset's tools and prompt while its conversation is served by an
        // external agent — a mix nothing downstream expects.
        if (event.type === 'model/selection') void this.adoptPreset(sessionId)
        listener(sessionId, event.type, event.data)
      }),
    })
    this.registerRoutes()
    this.ctx.effect(() => this.capture.install(this.ctx), 'aaid: prompt capture')
    this.ctx.effect(() => () => {
      void this.stop()
    }, 'aaid: lifetime')
    if (this.config.connectOnStart) {
      void this.connect().catch((error: unknown) => {
        this.log.add('warn', `aaid: initial connect failed: ${errorMessage(error)}`)
      })
    } else {
      await this.syncRoutes()
    }
  }

  /** Release the socket, routes and pending state writes. */
  async stop(): Promise<void> {
    this.guard?.()
    this.guard = undefined
    // Deny every wait before the turns go away: an external agent blocked on a
    // question nobody can answer would keep its process alive.
    this.approvals.dispose()
    this.turns.dispose()
    this.capture.dispose()
    this.registration?.()
    this.registration = undefined
    for (const dispose of this.routes.splice(0, this.routes.length)) {
      try {
        dispose()
      } catch (error) {
        this.log.add('debug', `aaid: route dispose failed: ${String(error)}`)
      }
    }
    for (const subscriber of [...this.subscribers]) subscriber.close()
    this.subscribers.clear()
    await this.sink.dispose()
    await this.link.dispose()
  }

  /** Tool environment handed to the preset-scoped executor. */
  toolEnvironment(): AaidToolEnvironment {
    return {
      turns: () => this.turns,
      log: this.log,
      maxParallel: () => this.config.maxParallelToolCalls,
    }
  }

  /** Mount the preset's tool executor in the calling (preset) scope. */
  installToolExecutor(ctx: Context): () => void {
    return ctx.tools.setExecutor(new AaidToolExecutor(ctx, this.toolEnvironment()))
  }

  /** Connect to the daemon and publish the provider routes. */
  async connect(): Promise<void> {
    await this.link.ensureConnected()
    await this.catalog.refresh(true)
    await this.syncRoutes()
    await this.publishStatus()
    // Discovery spawns every vendor CLI; the snapshot above is therefore mostly
    // `loading`. Follow it in the background instead of blocking the connection,
    // and republish when it lands (the link also pushes intermediate updates).
    void this.catalog.waitReady().then(() => this.publishStatus())
  }

  /**
   * React to the socket going away.
   *
   * A lost daemon is not a slow agent: the turns that are waiting would otherwise
   * sit in front of a spinner until the stall guard fires minutes later. They are
   * failed at once with one readable reason, which is also what makes the native
   * error row and the connection pill appear.
   */
  private noteConnectionState(): void {
    const state = this.link.connectionState
    if (state === this.lastConnectionState) return
    const previous = this.lastConnectionState
    this.lastConnectionState = state
    if (state !== 'disconnected' && state !== 'connecting') return
    if (previous !== 'connected') return
    // A lost connection invalidates every cached knob: the next projection must
    // not offer a mode, a queue row or a sub-agent the daemon no longer has.
    this.control.reset()
    const failed = this.turns.failAll('The Paseo daemon connection was lost.')
    this.log.add('warn', `aaid: the daemon connection was lost; failed ${failed} waiting turn(s)`)
  }

  /** Drop the socket; sessions keep their bindings but cannot send. */
  async disconnect(): Promise<void> {
    await this.link.disconnect()
    this.registration?.replace([])
    await this.publishStatus()
  }

  /** Current status projection. */
  status(): AaidStatusView {
    return this.catalog.status(this.log.list())
  }

  /** Projection of one Session, or `undefined` when it is not an AAID Session. */
  /**
   * Projection of a Session that has not opened an agent yet.
   *
   * The composer renders the agent's controls from this view, so a conversation
   * that has not sent its first prompt needs one too: without it the model seat
   * has no way to tell an AAID Session from any other and falls back to the
   * shipped chip, which is exactly the shared-DSH picker this plugin replaced.
   *
   * The route is the authority here, not the preset: a Session is an AAID one
   * when its recorded model selection names this plugin's provider. That is also
   * what makes the pre-start pick work — choosing an agent writes that route.
   *
   * @param sessionId - DSH Session identity.
   * @returns the pre-start view, or undefined when the Session is not ours.
   */
  private preStartView(sessionId: string): AaidSessionView | undefined {
    // Neither a Turn nor a live Agent is required: a Session that has not sent its
    // first prompt has no agent process yet, and the composer still has to show the
    // agent list — that is the step where the pick happens. Two durable facts make
    // such a Session ours: its preset is the AAID one, or its recorded route is one
    // of this plugin's providers.
    const session = this.ctx.sessions.get(sessionId as never) as {
      readonly header?: { readonly agentPreset?: string }
    } | undefined
    // The header records the preset a Session STARTED with; a blank Session may
    // still be re-composed (the picker writes `agent-preset/selected`), and that is
    // the composition the first turn will run — so the live Agent's composed preset
    // is the authority, with the header as the fallback for a cold Session.
    const registry = this.ctx.get('agentPresets') as unknown as {
      readonly composedPreset?: (agent: unknown) => string | undefined
    } | undefined
    const agent = this.agentOf(sessionId) as {
      readonly model?: { readonly current?: () => Readonly<{ provider: string; model: string }> | undefined }
    } | undefined
    // The registry reads the preset off an Agent's CONTEXT (`composedPreset(ctx)`),
    // not off the Agent wrapper: passing the Agent answers undefined and silently
    // falls back to the creation-time header.
    const composed = agent === undefined
      ? undefined
      : registry?.composedPreset?.((agent as { readonly ctx?: unknown }).ctx)
    const preset = composed ?? session?.header?.agentPreset
    const selection = agent?.model?.current?.()
    const agentKind = selection === undefined ? undefined : agentKindOf(selection.provider)
    if (agentKind === undefined && preset !== PRESET_ID) {
      // One line per Session, on the diagnostic log the settings page and
      // `/aaid/status` carry: without it a composer that falls back to the shipped
      // chip says nothing about why.
      if (!this.preStartMisses.has(sessionId)) {
        this.preStartMisses.add(sessionId)
        this.log.add(
          'debug',
          `aaid: no pre-start projection for ${sessionId} (session record: ${session === undefined ? 'absent' : 'present'},`
          + ` preset: ${String(preset)}, route: ${String(selection?.provider)})`,
        )
      }
      return undefined
    }
    const binding = {
      provider: selection?.provider ?? providerRouteFor(agentKind ?? ''),
      agentKind: agentKind ?? '',
      model: selection?.model ?? '',
    }
    return {
      sessionId,
      aaid: true,
      binding,
      status: 'idle',
      pendingToolCalls: 0,
      control: this.control.view(sessionId, binding),
    }
  }

  sessionView(sessionId: string): AaidSessionView | undefined {
    const external = this.turns.get(sessionId)
    if (external === undefined) return this.preStartView(sessionId)
    const binding = external.binding
    const state = external.state
    return {
      sessionId,
      aaid: true,
      binding: {
        provider: binding.provider,
        agentKind: binding.agentKind,
        model: binding.model,
        ...(binding.paseoAgentId === undefined ? {} : { paseoAgentId: binding.paseoAgentId }),
        ...(binding.modeId === undefined ? {} : { modeId: binding.modeId }),
        ...(binding.thinkingOptionId === undefined ? {} : { thinkingOptionId: binding.thinkingOptionId }),
      },
      status: state.status,
      ...(state.error === undefined ? {} : { error: state.error }),
      pendingToolCalls: state.pendingToolCalls,
      control: this.control.view(sessionId),
    }
  }

  /**
   * Apply one settings-page action.
   *
   * @param action - action name from the browser.
   * @param body - optional action payload.
   * @returns a JSON-safe result; failures are reported as `{ ok: false }`.
   */
  async act(action: string, body: Record<string, unknown>): Promise<{ ok: boolean; code?: string; error?: string; value?: unknown }> {
    try {
      switch (action) {
        case 'refresh': {
          await this.catalog.refresh(true)
          await this.publishStatus()
          return { ok: true }
        }
        case 'connect': {
          await this.connect()
          return { ok: true }
        }
        case 'disconnect': {
          await this.disconnect()
          return { ok: true }
        }
        case 'cancel': {
          const sessionId = String(body['sessionId'] ?? '')
          const binding = this.turns.get(sessionId)?.binding
          if (binding?.paseoAgentId === undefined) return { ok: false, code: 'NO_AGENT', error: 'This Session has no external agent.' }
          await this.link.cancel(binding.paseoAgentId)
          return { ok: true }
        }
        // --- native control plane (v0.2.0) --------------------------------
        case 'setModel': {
          await this.control.setModel(sessionIdOf(body), String(body['modelId'] ?? ''))
          return { ok: true }
        }
        case 'setMode': {
          await this.control.setMode(sessionIdOf(body), String(body['modeId'] ?? ''))
          return { ok: true }
        }
        case 'setThinking': {
          const thinking = body['thinkingOptionId']
          await this.control.setThinking(sessionIdOf(body), thinking === null || thinking === undefined ? null : String(thinking))
          return { ok: true }
        }
        case 'setFeature': {
          await this.control.setFeature(sessionIdOf(body), String(body['featureId'] ?? ''), body['value'])
          return { ok: true }
        }
        case 'loadCommands': {
          await this.control.loadCommands(sessionIdOf(body), body['force'] === true)
          return { ok: true }
        }
        case 'queueWithdraw': {
          await this.control.withdrawQueued(sessionIdOf(body), String(body['messageId'] ?? ''))
          return { ok: true }
        }
        case 'queuePromote': {
          // The daemon's promote only knows two behaviors; "send now" is an
          // interrupt, everything else steers into the running turn.
          const behavior = body['behavior']
          await this.control.promoteQueued(
            sessionIdOf(body),
            String(body['messageId'] ?? ''),
            behavior === 'interrupt' ? 'interrupt' : 'steer',
          )
          return { ok: true }
        }
        case 'backgroundStop': {
          await this.control.stopBackground(sessionIdOf(body), String(body['taskId'] ?? ''))
          return { ok: true }
        }
        case 'rewind': {
          const mode = body['mode']
          await this.control.rewind(
            sessionIdOf(body),
            String(body['messageId'] ?? ''),
            mode === 'files' || mode === 'both' ? mode : 'conversation',
          )
          return { ok: true }
        }
        case 'hideSubagent': {
          this.control.hideSubagent(sessionIdOf(body), String(body['subagentId'] ?? ''))
          return { ok: true }
        }
        case 'forkContext': {
          // The browser owns Session creation (it has the shipped session
          // service and the navigation); the Host only translates the agent's
          // own history into the transcript tail the derived Session starts from.
          const context = await this.control.forkContext(
            sessionIdOf(body),
            typeof body['messageId'] === 'string' ? body['messageId'] : undefined,
          )
          return { ok: true, value: context }
        }
        case 'answerPending': {
          await this.control.answerPending(sessionIdOf(body), answerOf(body))
          return { ok: true }
        }
        default:
          return { ok: false, code: 'UNKNOWN_ACTION', error: `Unknown action ${action}` }
      }
    } catch (error) {
      this.log.add('warn', `aaid: action ${action} failed: ${errorMessage(error)}`)
      return { ok: false, code: 'ACTION_FAILED', error: errorMessage(error) }
    }
  }

  /** Push the status projection to every subscriber. */
  async publishStatus(): Promise<void> {
    const status = this.status()
    this.broadcast({ type: 'status', payload: status })
  }

  /** Push one Session's projection to every subscriber. */
  publishSession(sessionId: string): void {
    const view = this.sessionView(sessionId)
    if (view === undefined) return
    this.broadcast({ type: 'session', payload: view })
    this.scheduleControlRefresh(sessionId)
  }

  /**
   * Re-read the agent's control state behind one published projection.
   *
   * Coalesced and throttled: publishing happens on every turn event, while the
   * agent snapshot and the queue cost a daemon round trip each. The re-entrant
   * publish from `refresh()` is absorbed by `refreshing`, so this cannot loop.
   *
   * @param sessionId - DSH Session identity.
   */
  private scheduleControlRefresh(sessionId: string): void {
    if (this.refreshing.has(sessionId)) return
    const last = this.refreshedAt.get(sessionId) ?? 0
    if (Date.now() - last < 2_000) return
    if (this.turns.get(sessionId)?.binding.paseoAgentId === undefined) return
    this.refreshing.add(sessionId)
    this.refreshedAt.set(sessionId, Date.now())
    void this.control.refresh(sessionId).catch(() => undefined).finally(() => {
      this.refreshing.delete(sessionId)
    })
  }

  /** Snapshot for a late subscriber's first frame. */
  snapshot(): { type: 'snapshot'; status: AaidStatusView } {
    return { type: 'snapshot', status: this.status() }
  }

  /** Settings a running turn reads, re-read per step. */
  private turnSettings(): TurnSettings {
    return {
      defaultModes: this.config.defaultModes,
      turnIdleTimeoutMs: this.config.turnIdleTimeoutMs,
      showPlan: this.config.showPlan,
      showNotices: this.config.showNotices,
    }
  }

  /** Live Agent lookup used by the sink, the gate and the turn registry. */
  private agentOf(sessionId: string): Agent | undefined {
    return this.ctx.agents.get(sessionId as never) as Agent | undefined
  }

  /**
   * Move a still-blank Session onto the AAID composition.
   *
   * The composer lets a person pick a model route before the first prompt, and a
   * route of this plugin means the conversation will be served by an external
   * agent. A Session created under another preset keeps that preset's tools,
   * prompt and context rules until it is re-composed, so the composition follows
   * the route — but only while the Session is still blank, because that is the
   * window the preset registry allows a rebind in and the only window where the
   * choice cannot contradict history.
   *
   * @param sessionId - DSH Session identity whose selection just changed.
   * @returns nothing; failures are diagnostics, never user-facing errors.
   */
  private async adoptPreset(sessionId: string): Promise<void> {
    if (this.turns.get(sessionId) !== undefined) return
    if (this.adopted.has(sessionId)) return
    const agent = this.agentOf(sessionId)
    if (agent === undefined) return
    const registry = this.ctx.get('agentPresets') as unknown as {
      readonly composedPreset?: (agent: unknown) => string | undefined
      readonly recompose?: (ctx: unknown, id: string) => Promise<unknown>
    } | undefined
    if (registry?.composedPreset === undefined || registry.recompose === undefined) return
    if (registry.composedPreset(agent) === PRESET_ID) return
    const selection = (agent as { model?: { current?: () => Readonly<{ provider: string }> | undefined } }).model?.current?.()
    if (selection === undefined || agentKindOf(selection.provider) === undefined) return
    this.adopted.add(sessionId)
    try {
      await registry.recompose((agent as { readonly ctx?: unknown }).ctx, PRESET_ID)
      this.log.add('info', `aaid: ${sessionId} adopted the AAID composition from its route ${selection.provider}`)
      this.publishSession(sessionId)
    } catch (error) {
      this.log.add('warn', `aaid: recompose to the AAID preset failed for ${sessionId}: ${errorMessage(error)}`)
    }
  }

  /**
   * Publish the adapter routes the current catalog justifies.
   *
   * A route must exist before the model picker can offer that agent, and a route
   * for an agent the daemon no longer reports would offer models that cannot
   * start. So the route set follows the catalog: enabled (or ready) agents only.
   */
  private async syncRoutes(): Promise<void> {
    const kinds = this.catalog.offeredKinds()
    const routes = kinds.map(kind => providerRouteFor(kind))
    if (routes.length === 0) {
      this.registration?.replace([])
      return
    }
    if (this.registration === undefined) {
      this.registration = this.ctx.llm.registerAdapter(routes, this.adapter)
      return
    }
    try {
      this.registration.replace(routes)
    } catch (error) {
      this.log.add('warn', `aaid: publishing provider routes failed: ${errorMessage(error)}`)
    }
  }

  /** Register the browser-facing routes. */
  private registerRoutes(): void {
    const webServer = this.ctx.get('webServer')
    if (webServer === undefined) {
      this.log.add('warn', 'aaid: no web server in this profile; the browser half will not receive events')
      this.ctx.logger?.warn?.('all-agents-in-dsh: no webServer service in this profile; /aaid routes are not mounted')
      return
    }
    this.routes.push(webServer.register({
      kind: 'prefix',
      path: CLIENT_ROUTE_PREFIX,
      handler: (request, response) => {
        // Every failure has to end as a response: an unhandled rejection inside a
        // web-server handler would take down the whole Host process.
        this.handleRoute(request, response).catch((error: unknown) => {
          this.log.add('warn', `aaid: route failed: ${errorMessage(error)}`)
          try {
            sendJson(response, 500, { ok: false, code: 'ROUTE_FAILED', error: errorMessage(error) })
          } catch {
            // The peer is gone; nothing left to answer.
          }
        })
      },
    }))
  }

  /** Dispatch one request under the route prefix. */
  private async handleRoute(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // The routes live outside the `/api` authentication fence, so they serve
    // loopback callers only. DSH's own web server is loopback by default; this
    // guard keeps the projection private when a deployment binds wider.
    const remote = request.socket.remoteAddress ?? ''
    if (!isLoopback(remote)) {
      response.writeHead(403)
      response.end('forbidden')
      return
    }
    const url = new URL(request.url ?? '/', 'http://localhost')
    const path = url.pathname
    if (path === EVENTS_ROUTE) {
      this.serveEvents(request, response)
      return
    }
    if (path === STATUS_ROUTE) {
      sendJson(response, 200, this.status())
      return
    }
    if (path === SESSION_ROUTE) {
      const sessionId = url.searchParams.get('sessionId') ?? ''
      const view = this.sessionView(sessionId)
      if (view === undefined) {
        sendJson(response, 404, { ok: false, code: 'NOT_AAID', error: 'Not an AAID Session.' })
        return
      }
      sendJson(response, 200, view)
      return
    }
    if (path === ACTION_ROUTE) {
      if (request.method !== 'POST') {
        sendJson(response, 405, { ok: false, code: 'METHOD', error: 'POST required.' })
        return
      }
      const body = await readJson(request)
      const action = String((body as { action?: unknown }).action ?? '')
      const result = await this.act(action, body)
      sendJson(response, result.ok ? 200 : 400, result)
      return
    }
    sendJson(response, 404, { ok: false, code: 'NOT_FOUND', error: 'Unknown AAID route.' })
  }

  /** Serve one Server-Sent-Events stream. */
  private serveEvents(request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    response.write(': connected\n\n')
    let closed = false
    const subscriber: Subscriber = {
      pending: 0,
      get closed() {
        return closed
      },
      write: (frame) => {
        if (closed) return
        subscriber.pending += 1
        if (subscriber.pending > MAX_QUEUED_FRAMES) {
          // A subscriber that cannot keep up loses frames, not memory.
          subscriber.pending -= 1
          return
        }
        try {
          response.write(`data: ${JSON.stringify(frame)}\n\n`)
        } finally {
          subscriber.pending -= 1
        }
      },
      close: () => {
        if (closed) return
        closed = true
        this.subscribers.delete(subscriber)
        try {
          response.end()
        } catch {
          // The peer is already gone.
        }
      },
    }
    this.subscribers.add(subscriber)
    subscriber.write(this.snapshot())
    const keepAlive = setInterval(() => {
      if (closed) return
      try {
        response.write(': ping\n\n')
      } catch {
        subscriber.close()
      }
    }, 25_000)
    keepAlive.unref?.()
    const done = (): void => {
      clearInterval(keepAlive)
      subscriber.close()
    }
    request.on('close', done)
    request.on('error', done)
  }

  /** Send one frame to every live subscriber. */
  private broadcast(frame: AaidEvent): void {
    for (const subscriber of [...this.subscribers]) subscriber.write(frame)
  }
}

/** Whether a socket address is this machine. */
function isLoopback(address: string): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/** Write one JSON response. */
function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

/** Read and parse a bounded JSON request body. */
async function readJson(request: IncomingMessage, limit = 256 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.byteLength
    if (size > limit) throw new Error('request body too large')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
}

/** Read a human-facing message from an unknown failure. */
/** Read the Session id out of an action body. */
function sessionIdOf(body: Record<string, unknown>): string {
  return String(body['sessionId'] ?? '')
}

/** Read one pending-interaction answer out of an action body. */
function answerOf(body: Record<string, unknown>): AaidPendingAnswer {
  const selections = body['selections']
  return {
    optionId: String(body['optionId'] ?? ''),
    ...(typeof body['text'] === 'string' ? { text: body['text'] } : {}),
    ...(typeof selections === 'object' && selections !== null && !Array.isArray(selections)
      ? { selections: selections as Readonly<Record<string, readonly string[]>> }
      : {}),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Re-export for the preset half's typing. */
export type { SessionView }
