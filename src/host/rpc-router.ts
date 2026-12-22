/**
 * RPC dispatch for the AAID Host: one action table, its validation-friendly
 * error mapping, and the session commands that only the wire calls.
 *
 * The router holds no lifecycle state. It reads the coordinator through a
 * narrow {@link AaidRpcHost} port, which keeps the transport contract (action
 * → payload) independent from pool wiring and daemon supervision.
 *
 * @module all-agents-in-dsh/host/rpc-router
 */
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  AAID_ACTIONS, AAID_ERROR_CODES, AAID_ERROR_CODE_LIST, rpcErr,
  type AaidCredentialView, type AaidDaemonView, type AaidDraftPicks, type AaidErrorCode, type AaidHostView, type AaidRpcRequest, type AaidSessionView,
  type AaidSettingsView, type AaidStatusView,
} from '../shared/protocol.js'
import type { DiagnosticLog } from './log.js'
import type { SettingsStore } from './settings-store.js'
import { saveSettings } from './store/settings.js'
import { PaseoRpcError, type PaseoClientAdapter } from './paseo/client-adapter.js'
import type { PaseoCatalog } from './paseo/catalog.js'
import type { BindingStore, PersistedSessionBinding } from './store/bindings.js'
import { backgroundPayload, closeChild, commandsPayload, queuePayload, subagentsPayload, type ReadDeps } from './rpc-reads.js'
import { catalogPayloadOf, rewindAllowed, unboundSessionView } from './rpc-views.js'
import { DEFAULT_HOST_ID, PaseoUnavailableError } from './paseo/host-pool.js'
import { AaidDispatchError } from './dispatch-error.js'
import type { InteractionPort } from './aaid-service.js'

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

/** The coordinator members the router may call. */
export interface AaidRpcHost {
  readonly ctx: Context
  readonly paseo: PaseoClientAdapter
  readonly paseoCatalog: PaseoCatalog
  readonly bindings: BindingStore
  readonly settings: SettingsStore
  readonly log: DiagnosticLog
  daemonGet(): Promise<AaidDaemonView>
  daemonAction(action: 'start' | 'stop' | 'restart' | 'reload'): Promise<AaidDaemonView>
  daemonLogs(limit: number): Promise<readonly string[]>
  readonly interaction: InteractionPort | undefined
  readonly readDeps: ReadDeps
  statusView(): AaidStatusView
  settingsView(): AaidSettingsView
  listHosts(): Promise<readonly AaidHostView[]>
  getSession(sessionId: string): AaidSessionView | undefined
  isDriving(sessionId: string): boolean
  interrupt(sessionId: string): Promise<void>
  ensureConnected(hostId?: string): Promise<void>
  applySettings(settings: Partial<AaidSettingsView>): Promise<AaidSettingsView>
  disconnectHost(hostId: string | undefined): Promise<AaidStatusView>
  daemonAction(action: 'start' | 'stop' | 'restart' | 'reload'): Promise<AaidDaemonView>
  onBindingChange(sessionId: string | null): void
  credentialView(): Promise<AaidCredentialView>
  setCredential(value: string): Promise<AaidCredentialView>
  clearCredential(): Promise<AaidCredentialView>
}

/** Session command and query router for `AaidHostService.dispatch`. */
export class AaidRpcRouter {
  constructor(private readonly host: AaidRpcHost) {}

  readonly dispatch = async (request: AaidRpcRequest): Promise<unknown> => {
    try {
      switch (request.action) {
        case AAID_ACTIONS.StatusGet: return this.host.statusView()
        case AAID_ACTIONS.CatalogGet: return catalogPayloadOf(this.host.paseoCatalog.snapshot())
        case AAID_ACTIONS.SettingsGet: return this.host.settingsView()
        case AAID_ACTIONS.SettingsSet: return await this.host.applySettings(request.settings)
        case AAID_ACTIONS.DaemonGet: return await this.host.daemonGet()
        case AAID_ACTIONS.DaemonStart: return await this.host.daemonAction('start')
        case AAID_ACTIONS.DaemonStop: return await this.host.daemonAction('stop')
        case AAID_ACTIONS.DaemonRestart: return await this.host.daemonAction('restart')
        case AAID_ACTIONS.DaemonReload: return await this.host.daemonAction('reload')
        case AAID_ACTIONS.DaemonLogs: return { lines: await this.host.daemonLogs(request.limit ?? 200) }
        case AAID_ACTIONS.HostConnect: await this.host.ensureConnected(request.hostId); return this.host.statusView()
        case AAID_ACTIONS.HostDisconnect: return await this.host.disconnectHost(request.hostId)
        case AAID_ACTIONS.HostsList: return { hosts: await this.host.listHosts() }
        case AAID_ACTIONS.SessionGet: return { session: this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId) }
        case AAID_ACTIONS.SessionDraftPicks: return { session: await this.applyDraftPicks(request.sessionId, request.picks) }
        case AAID_ACTIONS.SessionSetModel: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            // One bundle instead of a model write followed by a thinking write:
            // the daemon applies it atomically, so no interleaved mutation can
            // observe half the new configuration. `expectedProvider` prevents a
            // cross-provider write after a handoff changed the agent kind.
            await this.host.paseo.applyConfig(agentId, {
              modelId: request.modelId,
              ...(request.thinkingOptionId === undefined ? {} : { thinkingOptionId: request.thinkingOptionId }),
            }, binding.agentKind)
            const patch: Partial<PersistedSessionBinding> = { modelId: request.modelId, ...(request.thinkingOptionId === undefined ? {} : { thinkingOptionId: request.thinkingOptionId }) }
            await this.host.bindings.patch(request.sessionId, patch); await this.rememberFrom(binding, patch)
          }) }
        }
        case AAID_ACTIONS.SessionSetThinking: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.host.paseo.applyConfig(agentId, { thinkingOptionId: request.thinkingOptionId }, binding.agentKind)
            await this.host.bindings.patch(request.sessionId, { thinkingOptionId: request.thinkingOptionId }); await this.rememberFrom(binding, { thinkingOptionId: request.thinkingOptionId })
          }) }
        }
        case AAID_ACTIONS.SessionSetMode: {
          if (request.modeId === null) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'clearing the mode is not supported by the daemon client')
          const modeId = request.modeId
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.host.paseo.applyConfig(agentId, { modeId }, binding.agentKind)
            await this.host.bindings.patch(request.sessionId, { modeId }); await this.rememberFrom(binding, { modeId })
          }) }
        }
        case AAID_ACTIONS.SessionSetOption: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.host.paseo.applyConfig(agentId, { options: { [request.controlId]: request.value } }, binding.agentKind)
            await this.host.bindings.patch(request.sessionId, { options: { ...binding.options, [request.controlId]: request.value } })
          }) }
        }
        case AAID_ACTIONS.SessionSwitchProvider: return { session: await this.switchProvider(request.sessionId, request) }
        case AAID_ACTIONS.CredentialStatus: return await this.host.credentialView()
        case AAID_ACTIONS.CredentialSet: return await this.host.setCredential(request.value)
        case AAID_ACTIONS.CredentialClear: return await this.host.clearCredential()
        case AAID_ACTIONS.TurnCancel: {
          await this.host.interrupt(request.sessionId)
          return { session: this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId) }
        }
        case AAID_ACTIONS.QueueGet: return await queuePayload(this.host.readDeps, request.sessionId)
        case AAID_ACTIONS.QueueWithdraw: {
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          await this.host.paseo.withdrawQueued(agentId, request.queueItemId)
          return await queuePayload(this.host.readDeps, request.sessionId)
        }
        case AAID_ACTIONS.QueuePromote: {
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          await this.host.paseo.promoteQueued(agentId, request.queueItemId, 'steer')
          return await queuePayload(this.host.readDeps, request.sessionId)
        }
        case AAID_ACTIONS.BackgroundGet: return { background: await backgroundPayload(this.host.readDeps, request.sessionId) }
        case AAID_ACTIONS.BackgroundStop: {
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          const items = await this.host.paseo.background(agentId)
          const item = items.find((i) => i.id === request.backgroundItemId)
          if (item === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, `unknown background item: ${request.backgroundItemId}`)
          await this.host.paseo.stopBackground(agentId, item)
          return { background: await backgroundPayload(this.host.readDeps, request.sessionId) }
        }
        case AAID_ACTIONS.CommandsGet: return await commandsPayload(this.host.readDeps, request.sessionId)
        case AAID_ACTIONS.SubagentsGet: return { subagents: await subagentsPayload(this.host.readDeps, request.sessionId) }
        case AAID_ACTIONS.SubagentsDetach: {
          const binding = this.requireBinding(request.sessionId)
          const child = binding.subagents[request.subagentId]
          if (child !== undefined) await closeChild(this.host.readDeps, request.sessionId, child)
          await this.host.bindings.removeSubagent(request.sessionId, request.subagentId)
          return { subagents: await subagentsPayload(this.host.readDeps, request.sessionId) }
        }
        case AAID_ACTIONS.SubagentsArchive: {
          const binding = this.requireBinding(request.sessionId)
          const agentId = this.requireAgentId(binding)
          // Provider archive is the durable operation; dropping the mirror is
          // a local consequence, never the other way around.
          await this.host.paseo.archiveProviderSubagents(agentId, [request.subagentId])
          const child = binding.subagents[request.subagentId]
          if (child !== undefined) await closeChild(this.host.readDeps, request.sessionId, child)
          await this.host.bindings.removeSubagent(request.sessionId, request.subagentId)
          return { subagents: await subagentsPayload(this.host.readDeps, request.sessionId) }
        }
        case AAID_ACTIONS.SubagentsUnarchive: {
          await this.host.paseo.unarchiveAgent(request.subagentId)
          return { subagents: await subagentsPayload(this.host.readDeps, request.sessionId) }
        }
        case AAID_ACTIONS.RewindApply: return { session: await this.applyRewind(request) }
        case AAID_ACTIONS.ForkContext: return { sessionId: await this.forkContext(request.sessionId, request.turn) }
        case AAID_ACTIONS.PendingAnswer: {
          if (this.host.interaction === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'the interaction bridge is not attached yet')
          if (typeof this.host.interaction.answerPending !== 'function') throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'the interaction bridge cannot answer pending requests')
          await this.host.interaction.answerPending(request.sessionId, {
            requestId: request.requestId, optionId: request.optionId,
            ...(request.text === undefined ? {} : { text: request.text }),
            ...(request.selections === undefined ? {} : { selections: request.selections }),
          })
          return { session: this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId) }
        }
        case AAID_ACTIONS.ImportRecent: {
          const entries = await this.host.paseo.recentProviderSessions(request.providerId)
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
          const agentId = await this.host.paseo.importProviderSession(request.providerId, request.providerSessionId)
          if (agentId === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${request.providerId} did not return an imported agent`)
          await this.applyDraftPicks(request.sessionId, { providerId: request.providerId })
          await this.host.bindings.patch(request.sessionId, { paseoAgentId: agentId })
          return { session: this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId) }
        }
        case AAID_ACTIONS.LogsGet: {
          const limit = clampInt(request.limit ?? 200, 1, 500)
          const level = request.level === undefined ? undefined : request.level === 'warning' ? 'warn' : request.level
          return { lines: this.host.log.entriesList().filter((e) => level === undefined || e.level === level).slice(-limit).map((e) => e.line) }
        }
        default: {
          const unknown = request as unknown as { action?: string; requestId?: string }
          return rpcErr(AAID_ACTIONS.StatusGet, AAID_ERROR_CODES.BadRequest, `unsupported AAID action: ${unknown.action ?? 'unknown'}`, unknown.requestId)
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
    this.host.log.add('warn', `aaid: action ${request.action} failed (${code}): ${message}`)
    return rpcErr(request.action, code, message, request.requestId)
  }

  private requireBinding(sessionId: string): PersistedSessionBinding {
    const binding = this.host.bindings.get(sessionId)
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
    return this.host.getSession(sessionId) ?? unboundSessionView(sessionId)
  }
  private async rememberFrom(binding: PersistedSessionBinding, patch: Partial<PersistedSessionBinding>): Promise<void> {
    await this.host.bindings.rememberPicked({
      agentKind: binding.agentKind,
      modelId: patch.modelId === undefined ? binding.modelId : patch.modelId,
      modeId: patch.modeId === undefined ? binding.modeId : patch.modeId,
      thinkingOptionId: patch.thinkingOptionId === undefined ? binding.thinkingOptionId : patch.thinkingOptionId,
    })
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
    const provider = this.host.paseoCatalog.agent(request.providerId)
    if (provider === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, `unknown provider: ${request.providerId}`)
    if (!provider.enabled || provider.status === 'error' || provider.status === 'unavailable') {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${request.providerId} is not available (${provider.status})`)
    }
    if (this.host.isDriving(sessionId)) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'finish or cancel the running turn before switching providers')
    const modelId = request.modelId ?? provider.models[0]?.id ?? null
    const model = provider.models.find((candidate) => candidate.id === modelId)
    const modeId = request.modeId ?? provider.defaultModeId ?? provider.modes[0]?.id ?? null
    const thinkingOptionId = model?.defaultThinkingOptionId ?? model?.thinkingOptions?.[0]?.id ?? null
    if (binding.paseoAgentId === null) {
      await this.host.bindings.patch(sessionId, {
        agentKind: request.providerId,
        modelId,
        modeId: modeId ?? null,
        thinkingOptionId,
        options: {},
        pendingSwitch: null,
      })
    } else {
      await this.host.bindings.patch(sessionId, {
        pendingSwitch: { providerId: request.providerId, modelId, modeId: modeId ?? null, thinkingOptionId },
      })
    }
    this.host.onBindingChange(sessionId)
    return this.host.getSession(sessionId) ?? unboundSessionView(sessionId)
  }

  private async applyRewind(request: Extract<AaidRpcRequest, { action: typeof AAID_ACTIONS.RewindApply }>): Promise<AaidSessionView> {
    const binding = this.requireBinding(request.sessionId); const agentId = this.requireAgentId(binding)
    const scope = request.scope ?? 'conversation'; const caps = this.host.paseoCatalog.agent(binding.agentKind)?.capabilities
    if (caps !== undefined && !rewindAllowed(caps, scope)) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${binding.agentKind} does not support rewind scope "${scope}"`)
    const boundary = binding.turnBoundaries.find((b) => b.dshTurn === request.turn)
    if (boundary === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `no completed-turn boundary for turn ${request.turn}`)
    await this.host.paseo.rewind(agentId, boundary.paseoMessageId, scope)
    // DSH's log is append-only (no public truncate API), so the durable
    // truncation point is the binding: boundaries past the rewind disappear,
    // and the next fork can only target the surviving prefix.
    const kept = binding.turnBoundaries.filter((b) => b.dshTurn <= request.turn)
    await this.host.bindings.patch(request.sessionId, {
      turnBoundaries: kept,
      rewoundToTurn: request.turn,
      lastTodos: null,
      lastSettledTurnId: null,
    })
    this.host.onBindingChange(request.sessionId)
    return this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId)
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
    const query = this.host.ctx.get('sessionQuery') as unknown as SessionQueryPort | undefined
    const agents = this.host.ctx.get('agents') as unknown as AgentsPort | undefined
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
      const presets = this.host.ctx.get('agentPresets') as unknown as AgentPresetsPort | undefined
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
      const context = await this.host.paseo.buildForkContext(agentId, boundary.paseoMessageId)
      seedPrompt = context.text.length === 0 ? null : context.text
    } catch (error: unknown) {
      this.host.log.add('warn', `aaid: fork context could not be built for ${sessionId}: ${errorMessage(error)}`)
    }
    const child = String(childId)
    await this.host.bindings.upsert(child, {
      ...binding,
      paseoAgentId: null,
      subagents: {},
      turnBoundaries: [],
      lastTodos: null,
      lastSettledTurnId: null,
      seedPrompt,
      rewoundToTurn: null,
      pendingSwitch: null,
      updatedAt: Date.now(),
    })
    this.host.log.add('info', `aaid: forked ${sessionId} at turn ${turn} into ${child}`)
    return child
  }

  /** Draft picks upsert the binding (cwd/worktree resolve at create in Phase 2). */
  async applyDraftPicks(sessionId: string, picks: AaidDraftPicks): Promise<AaidSessionView> {
    const existing = this.host.bindings.get(sessionId); const picked = this.host.bindings.lastPicked()
    const binding: PersistedSessionBinding = {
      hostId: existing?.hostId ?? DEFAULT_HOST_ID, paseoAgentId: existing?.paseoAgentId ?? null,
      agentKind: picks.providerId.length > 0 ? picks.providerId : existing?.agentKind ?? picked?.agentKind ?? '',
      modelId: picks.modelId !== undefined ? picks.modelId : existing?.modelId ?? picked?.modelId ?? null,
      modeId: picks.modeId !== undefined ? picks.modeId : existing?.modeId ?? picked?.modeId ?? null,
      thinkingOptionId: picks.thinkingOptionId !== undefined ? picks.thinkingOptionId : existing?.thinkingOptionId ?? picked?.thinkingOptionId ?? null,
      options: picks.options === undefined ? existing?.options ?? {} : { ...(existing?.options ?? {}), ...picks.options },
      locked: existing?.locked ?? false, subagents: existing?.subagents ?? {}, turnBoundaries: existing?.turnBoundaries ?? [], lastTodos: existing?.lastTodos ?? null, updatedAt: Date.now(),
    }
    await this.host.bindings.upsert(sessionId, binding)
    await this.host.bindings.rememberPicked({ agentKind: binding.agentKind, modelId: binding.modelId, modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId })
    return this.host.getSession(sessionId) ?? unboundSessionView(sessionId)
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
/** Human-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
