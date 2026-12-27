/**
 * RPC dispatch for the AAID Host: one action table over the embedded engine,
 * bindings store and session commands.
 *
 * @module all-agents-in-dsh/host/rpc-router
 */
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  AAID_ACTIONS, AAID_ERROR_CODES, AAID_ERROR_CODE_LIST, rpcErr,
  type AaidDraftPicks, type AaidErrorCode, type AaidLegacyImportView, type AaidRpcRequest, type AaidSessionView,
  type AaidSettingsView, type AaidStatusView,
} from '../shared/protocol.js'
import { resolveDraftDefaults, resolveModelForProvider, resolveThinkingForModel } from '../shared/model-selection.js'
import { presetVerdict } from '../shared/state-machines.js'
import { FORBIDDEN_SESSION_OPTION_KEYS, stripUnsafeSessionOptionKeys } from './paseo/provider-config.js'
import type { DiagnosticLog } from './log.js'
import type { SettingsStore } from './settings-store.js'
import { PaseoRpcError, type PaseoClientAdapter } from './paseo/client-adapter.js'
import type { PaseoCatalog, PaseoCatalogSnapshot } from './paseo/catalog.js'
import { DEFAULT_HOST_ID, EngineUnavailableError } from './paseo/embedded-engine.js'
import type { BindingStore, PersistedSessionBinding } from './store/bindings.js'
import { backgroundPayload, closeChild, commandsPayload, queuePayload, subagentsPayload, type ReadDeps } from './rpc-reads.js'
import { catalogPayloadOf, rewindAllowed, unboundSessionView } from './rpc-views.js'
import { AaidDispatchError } from './dispatch-error.js'
import type { InteractionPort } from './aaid-service.js'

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
  readonly interaction: InteractionPort | undefined
  readonly readDeps: ReadDeps
  statusView(): AaidStatusView
  settingsView(): AaidSettingsView
  getSession(sessionId: string): AaidSessionView | undefined
  sessionVersion?(sessionId: string): { readonly epoch: number; readonly revision: number }
  isDriving(sessionId: string): boolean
  interrupt(sessionId: string): Promise<void>
  refreshCatalog(): Promise<PaseoCatalogSnapshot>
  providerDiagnostic(providerId: string): Promise<string>
  applySettings(settings: Partial<AaidSettingsView>): Promise<AaidSettingsView>
  importLegacySettings(paseoHome?: string): Promise<AaidLegacyImportView>
  onBindingChange(sessionId: string | null): void
}

/** Session command and query router for `AaidHostService.dispatch`. */
export class AaidRpcRouter {
  private readonly sessionLocks = new Map<string, Promise<void>>()
  private readonly importingTargets = new Set<string>()

  constructor(private readonly host: AaidRpcHost) {}

  /** Serialize short per-session mutations without holding a lock across user prompts. */
  private async withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    const chain = previous.then(() => current)
    this.sessionLocks.set(sessionId, chain)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.sessionLocks.get(sessionId) === chain) this.sessionLocks.delete(sessionId)
    }
  }

  /**
   * Resolve the real DSH Session/preset/ownership before any mutation.
   * Never trusts client-supplied `preset`, `cwd`, or `canSwitchProvider`.
   */
  private requireAaidSession(sessionId: string, opts: { readonly allowUnboundDraft?: boolean; readonly allowReadOnly?: boolean } = {}): PersistedSessionBinding | undefined {
    const agents = (this.host.ctx as unknown as { agents?: { get?(id: never): { readonly ctx?: Context; readonly session?: { readonly header?: { readonly agentPreset?: string; readonly origin?: string } } } | undefined } }).agents
      ?? (this.host.ctx.get('agents') as { get?(id: never): { readonly ctx?: Context; readonly session?: { readonly header?: { readonly agentPreset?: string; readonly origin?: string } } } | undefined } | undefined)
    const liveAgent = agents?.get?.(sessionId as never)
    const binding = this.host.bindings.get(sessionId)
    if (liveAgent !== undefined) {
      if (opts.allowReadOnly !== true && liveAgent.session?.header?.origin === 'subagent') {
        throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, 'mirrored subagent sessions are read-only')
      }
      const presets = this.host.ctx.get('agentPresets') as { composedPreset?(ctx: unknown): string | undefined; presetForSession?(session: unknown): string | null } | undefined
      const preset = presets?.composedPreset?.(liveAgent.ctx)
        ?? presets?.presetForSession?.(liveAgent.session)
        ?? liveAgent.session?.header?.agentPreset
      if (preset !== undefined && presetVerdict(preset ?? undefined) !== 'aaid') {
        throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, `session ${sessionId} does not belong to the AAID preset`)
      }
    } else if (binding === undefined && opts.allowUnboundDraft !== true) {
      throw new AaidDispatchError(AAID_ERROR_CODES.UnknownSession, `unknown AAID session: ${sessionId}`)
    }
    if (binding === undefined && opts.allowUnboundDraft !== true) {
      throw new AaidDispatchError(AAID_ERROR_CODES.UnknownSession, `unknown AAID session: ${sessionId}`)
    }
    return binding
  }

  /** Reject actions against a subagent id that does not belong to the owning parent binding. */
  private async requireOwnedSubagent(binding: PersistedSessionBinding, agentId: string, subagentId: string): Promise<void> {
    if (Object.hasOwn(binding.subagents, subagentId)) return
    const listed = typeof this.host.paseo.subagents === 'function'
      ? await this.host.paseo.subagents(agentId).catch(() => [])
      : []
    if (listed.some((entry) => entry.id === subagentId)) return
    throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, `subagent ${subagentId} does not belong to this session`)
  }

  readonly dispatch = async (request: AaidRpcRequest): Promise<unknown> => {
    try {
      switch (request.action) {
        case AAID_ACTIONS.StatusGet: return this.host.statusView()
        case AAID_ACTIONS.CatalogGet: return catalogPayloadOf(this.host.paseoCatalog.snapshot())
        case AAID_ACTIONS.CatalogRefresh: return catalogPayloadOf(await this.host.refreshCatalog())
        case AAID_ACTIONS.ProviderDiagnostic: return { providerId: request.providerId, diagnostic: await this.host.providerDiagnostic(request.providerId) }
        case AAID_ACTIONS.SettingsGet: return this.host.settingsView()
        case AAID_ACTIONS.SettingsSet: return await this.host.applySettings(request.settings)
        case AAID_ACTIONS.SettingsImportLegacy: return await this.host.importLegacySettings(request.paseoHome)
        case AAID_ACTIONS.SessionGet: {
          return { session: await this.assembleSessionSnapshot(request.sessionId) }
        }
        case AAID_ACTIONS.SessionDraftPicks: return { session: await this.withSessionLock(request.sessionId, () => this.applyDraftPicks(request.sessionId, request.picks)) }
        case AAID_ACTIONS.SessionSetModel: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            const provider = this.host.paseoCatalog.agent(binding.agentKind)
            const nextModel = provider?.models.find((m) => m.id === request.modelId)
            const nextThinking = request.thinkingOptionId !== undefined
              ? request.thinkingOptionId
              : nextModel !== undefined
                ? resolveThinkingForModel(nextModel, binding.thinkingOptionId)
                : binding.thinkingOptionId
            await this.host.paseo.applyConfig(agentId, {
              modelId: request.modelId,
              ...(nextThinking === binding.thinkingOptionId && request.thinkingOptionId === undefined ? {} : { thinkingOptionId: nextThinking }),
            }, binding.agentKind)
            return { modelId: request.modelId, thinkingOptionId: nextThinking }
          }) }
        }
        case AAID_ACTIONS.SessionSetThinking: {
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.host.paseo.applyConfig(agentId, { thinkingOptionId: request.thinkingOptionId }, binding.agentKind)
            return { thinkingOptionId: request.thinkingOptionId }
          }) }
        }
        case AAID_ACTIONS.SessionSetMode: {
          if (request.modeId === null) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'clearing the mode is not supported')
          const modeId = request.modeId
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.host.paseo.applyConfig(agentId, { modeId }, binding.agentKind)
            return { modeId }
          }) }
        }
        case AAID_ACTIONS.SessionSetOption: {
          if (FORBIDDEN_SESSION_OPTION_KEYS.has(request.controlId)) {
            throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, `option "${request.controlId}" cannot be modified from the session controls`)
          }
          return { session: await this.controlSession(request.sessionId, async (agentId, binding) => {
            await this.host.paseo.applyConfig(agentId, { options: { [request.controlId]: request.value } }, binding.agentKind)
            return { options: { ...binding.options, [request.controlId]: request.value } }
          }, { remember: false }) }
        }
        case AAID_ACTIONS.SessionSwitchProvider: return { session: await this.switchProvider(request.sessionId, request) }
        case AAID_ACTIONS.TurnCancel: {
          this.requireAaidSession(request.sessionId, { allowUnboundDraft: true })
          await this.host.interrupt(request.sessionId)
          return { session: this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId) }
        }
        case AAID_ACTIONS.QueueGet: return await queuePayload(this.host.readDeps, request.sessionId)
        case AAID_ACTIONS.QueueWithdraw: {
          this.requireAaidSession(request.sessionId)
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          const current = await this.host.paseo.queue(agentId)
          const item = current.items.find((row) => row.id === request.queueItemId)
          if (item === undefined) {
            throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'queued message is no longer pending; queue refreshed')
          }
          if (item.state === 'dispatching') {
            throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'queued message is already dispatching and cannot be withdrawn')
          }
          await this.host.paseo.withdrawQueued(agentId, request.queueItemId)
          return await queuePayload(this.host.readDeps, request.sessionId)
        }
        case AAID_ACTIONS.QueuePromote: {
          this.requireAaidSession(request.sessionId)
          const agentId = this.requireAgentId(this.requireBinding(request.sessionId))
          const current = await this.host.paseo.queue(agentId)
          const item = current.items.find((row) => row.id === request.queueItemId)
          if (item === undefined) {
            throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'queued message is no longer pending; queue refreshed')
          }
          if (item.state === 'dispatching') {
            throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'queued message is already dispatching')
          }
          const behavior: 'steer' | 'interrupt' = request.behavior ?? 'steer'
          if (behavior === 'steer') {
            const snapshot = await this.host.paseo.agentControl?.(agentId).catch(() => undefined)
            if (snapshot?.capabilities.supportsActiveTurnSteering !== true) {
              throw new AaidDispatchError(
                AAID_ERROR_CODES.Conflict,
                'provider does not support steering an active turn; keep the message queued or explicitly choose interrupt',
              )
            }
          }
          await this.host.paseo.promoteQueued(agentId, request.queueItemId, behavior)
          return await queuePayload(this.host.readDeps, request.sessionId)
        }
        case AAID_ACTIONS.BackgroundGet: return { background: await backgroundPayload(this.host.readDeps, request.sessionId) }
        case AAID_ACTIONS.BackgroundStop: {
          this.requireAaidSession(request.sessionId)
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
          this.requireAaidSession(request.sessionId)
          const binding = this.requireBinding(request.sessionId)
          const agentId = this.requireAgentId(binding)
          await this.requireOwnedSubagent(binding, agentId, request.subagentId)
          const child = binding.subagents[request.subagentId]
          if (child !== undefined) await closeChild(this.host.readDeps, request.sessionId, child)
          await this.host.bindings.removeSubagent(request.sessionId, request.subagentId)
          return { subagents: await subagentsPayload(this.host.readDeps, request.sessionId) }
        }
        case AAID_ACTIONS.SubagentsArchive: {
          this.requireAaidSession(request.sessionId)
          const binding = this.requireBinding(request.sessionId)
          const agentId = this.requireAgentId(binding)
          await this.requireOwnedSubagent(binding, agentId, request.subagentId)
          await this.host.paseo.archiveProviderSubagents(agentId, [request.subagentId])
          const child = binding.subagents[request.subagentId]
          if (child !== undefined) await closeChild(this.host.readDeps, request.sessionId, child)
          await this.host.bindings.removeSubagent(request.sessionId, request.subagentId)
          return { subagents: await subagentsPayload(this.host.readDeps, request.sessionId) }
        }
        case AAID_ACTIONS.SubagentsUnarchive: {
          this.requireAaidSession(request.sessionId)
          const binding = this.requireBinding(request.sessionId)
          const agentId = this.requireAgentId(binding)
          await this.requireOwnedSubagent(binding, agentId, request.subagentId)
          await this.host.paseo.unarchiveAgent(request.subagentId)
          return { subagents: await subagentsPayload(this.host.readDeps, request.sessionId) }
        }
        case AAID_ACTIONS.RewindApply: return { session: await this.applyRewind(request) }
        case AAID_ACTIONS.ForkContext: return { sessionId: await this.forkContext(request.sessionId, request.turn) }
        case AAID_ACTIONS.PendingAnswer: {
          this.requireAaidSession(request.sessionId)
          // Single answer chain: answers must travel through DSH's live userQuestions card,
          // never by label/index guessing over a detached RPC call.
          if (this.host.interaction === undefined || typeof this.host.interaction.answerPending !== 'function') {
            throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'pending requests must be answered through the active native interaction card')
          }
          await this.host.interaction.answerPending(request.sessionId, {
            requestId: request.requestId, optionId: request.optionId,
            ...(request.text === undefined ? {} : { text: request.text }),
            ...(request.selections === undefined ? {} : { selections: request.selections }),
          })
          return { session: this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId) }
        }
        case AAID_ACTIONS.ImportRecent: {
          const binding = this.requireAaidSession(request.sessionId, { allowUnboundDraft: true })
          const cwd = this.importWorkspace(request.sessionId, request.providerId, binding)
          const entries = await this.host.paseo.recentProviderSessions(request.providerId)
          const linked = new Set(Object.values(this.host.bindings.list())
            .filter(row => row.paseoAgentId !== null && row.importedFrom?.providerId === request.providerId)
            .map(row => row.importedFrom?.providerSessionId))
          const filtered = entries.filter(entry => entry.providerId === request.providerId
            && !linked.has(entry.providerSessionId) && entry.cwd?.trim() && resolve(entry.cwd) === cwd)
          const offset = clampInt(request.offset ?? 0, 0, Math.max(0, filtered.length))
          const limit = clampInt(request.limit ?? 20, 1, 100)
          const sessions = filtered.slice(offset, offset + limit).map((entry) => ({
            providerId: entry.providerId,
            providerSessionId: entry.providerSessionId,
            ...(entry.title === undefined || entry.title === null ? {} : { title: entry.title }),
            cwd: entry.cwd,
            ...(Number.isNaN(Date.parse(entry.lastActivityAt)) ? {} : { updatedAt: Date.parse(entry.lastActivityAt) }),
          }))
          return { sessions }
        }
        case AAID_ACTIONS.ImportApply: {
          return await this.applyImport(request)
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
    else if (error instanceof EngineUnavailableError) code = AAID_ERROR_CODES.NotConnected
    const message = errorMessage(error)
    this.host.log.add('warn', `aaid: action ${request.action} failed (${code}): ${message}`)
    return rpcErr(request.action, code, message, request.requestId)
  }

  private resolveAuthorizedCwd(sessionId: string): string | undefined {
    const agents = (this.host.ctx as unknown as { agents?: { get?(id: never): { readonly session?: { readonly header?: { readonly cwd?: string } } } | undefined } }).agents
      ?? (this.host.ctx.get('agents') as { get?(id: never): { readonly session?: { readonly header?: { readonly cwd?: string } } } | undefined } | undefined)
    const liveAgent = agents?.get?.(sessionId as never)
    const wd = this.host.ctx.get('workingDirectory') as { get?(session: unknown): string | undefined } | undefined
    const raw = (liveAgent?.session !== undefined ? wd?.get?.(liveAgent.session) : undefined) ?? liveAgent?.session?.header?.cwd
    return typeof raw === 'string' && raw.trim().length > 0 ? resolve(raw) : undefined
  }

  private importWorkspace(sessionId: string, providerId: string, binding?: PersistedSessionBinding): string {
    if (binding?.paseoAgentId != null || binding?.pendingForkContext || binding?.pendingSwitch || this.host.isDriving(sessionId)) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'select an empty AAID session to continue a provider session')
    }
    const cwd = this.resolveAuthorizedCwd(sessionId)
    if (!cwd || !this.host.paseoCatalog.snapshot().offeredKinds.includes(providerId)) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, 'select a workspace and an available agent before continuing')
    }
    return cwd
  }

  private async applyImport(
    request: Extract<AaidRpcRequest, { action: typeof AAID_ACTIONS.ImportApply }>,
  ): Promise<{ readonly session: AaidSessionView; readonly historyVisible?: boolean; readonly notice?: string }> {
    const targetKey = `${request.providerId}\0${request.providerSessionId}`
    if (this.importingTargets.has(targetKey)) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider session ${request.providerId}:${request.providerSessionId} is already being imported`)
    }
    this.importingTargets.add(targetKey)
    let importedAgentId: string | undefined
    let committed = false
    try {
      return await this.withSessionLock(request.sessionId, async () => {
        const existing = this.requireAaidSession(request.sessionId, { allowUnboundDraft: true })
        if (this.host.isDriving(request.sessionId)) {
          throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'cannot import into a session with an active turn')
        }
        if (existing?.paseoAgentId !== undefined && existing.paseoAgentId !== null) {
          throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'cannot import into a session that already has an external agent')
        }
        if (existing?.pendingSwitch !== null && existing?.pendingSwitch !== undefined) {
          throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'clear pending provider switch before importing')
        }
        if (existing?.recoveryStatus === 'persist-failed') {
          throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'binding persistence failed earlier; recover before importing')
        }
        const allBindings = typeof this.host.bindings.list === 'function' ? this.host.bindings.list() : {}
        for (const [otherId, binding] of Object.entries(allBindings)) {
          if (otherId === request.sessionId) continue
          if (binding.importedFrom?.providerId === request.providerId
            && binding.importedFrom?.providerSessionId === request.providerSessionId
            && binding.paseoAgentId !== null) {
            throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `external session is already bound to session ${otherId}`)
          }
        }
        const effectiveCwd = this.importWorkspace(request.sessionId, request.providerId, existing)
        const candidates = await this.host.paseo.recentProviderSessions(request.providerId)
        const match = candidates.find(entry => entry.providerId === request.providerId && entry.providerSessionId === request.providerSessionId)
        if (!match) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'provider session was not found')
        if (!match.cwd?.trim() || resolve(match.cwd) !== effectiveCwd) {
          throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, 'provider session belongs to a different workspace directory')
        }
        const agentId = await this.host.paseo.importProviderSession(request.providerId, request.providerSessionId, effectiveCwd)
        if (agentId === undefined) {
          throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${request.providerId} did not return an imported agent`)
        }
        importedAgentId = agentId
        const postImportBindings = typeof this.host.bindings.list === 'function' ? this.host.bindings.list() : {}
        for (const [otherId, binding] of Object.entries(postImportBindings)) {
          if (otherId !== request.sessionId && (binding.paseoAgentId === agentId
            || (binding.importedFrom?.providerId === request.providerId
              && binding.importedFrom?.providerSessionId === request.providerSessionId
              && binding.paseoAgentId !== null))) {
            throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `imported agent ${agentId} is already bound to session ${otherId}`)
          }
        }
        const snapshot = typeof this.host.paseo.agentControl === 'function'
          ? await this.host.paseo.agentControl(agentId).catch(() => undefined)
          : undefined
        let historyVisible = true
        let notice: string | undefined
        if (typeof this.host.paseo.timelineRows === 'function') {
          try {
            await this.host.paseo.timelineRows(agentId)
          } catch (error: unknown) {
            historyVisible = false
            notice = '已连接，早期内容不可见'
            this.host.log.add('warn', `aaid: imported history unavailable for ${agentId}: ${errorMessage(error)}`)
          }
        }
        const provider = this.host.paseoCatalog.agent(request.providerId)
        const remembered = this.host.bindings.lastPickedFor(request.providerId)
        const defaults = resolveDraftDefaults({
          provider,
          remembered,
          fallbackModeId: this.host.settings.state.defaultModes?.[request.providerId] ?? null,
        })
        const candidate: PersistedSessionBinding = {
          hostId: existing?.hostId ?? DEFAULT_HOST_ID,
          paseoAgentId: agentId,
          agentKind: request.providerId,
          modelId: snapshot?.model ?? defaults.modelId,
          modeId: snapshot?.currentModeId ?? defaults.modeId,
          thinkingOptionId: snapshot?.thinkingOptionId ?? defaults.thinkingOptionId,
          options: snapshot?.options === undefined ? {} : stripUnsafeSessionOptionKeys(snapshot.options),
          locked: existing?.locked ?? false,
          subagents: {},
          turnBoundaries: [],
          lastTodos: null,
          lastSettledTurnId: null,
          lastSettledAgentId: null,
          bindingGeneration: (existing?.bindingGeneration ?? 0) + 1,
          pendingSwitch: null,
          recoveryStatus: null,
          importedFrom: { providerId: request.providerId, providerSessionId: request.providerSessionId },
          updatedAt: Date.now(),
        }
        await this.host.bindings.upsert(request.sessionId, candidate)
        committed = true
        this.host.onBindingChange(request.sessionId)
        return {
          session: this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId),
          ...(historyVisible ? {} : { historyVisible: false, notice }),
        }
      })
    } catch (error) {
      if (importedAgentId !== undefined && !committed && typeof this.host.paseo.detachAgent === 'function') {
        await this.host.paseo.detachAgent(importedAgentId).catch(() => undefined)
      }
      throw error
    } finally {
      this.importingTargets.delete(targetKey)
    }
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
  private async controlSession(
    sessionId: string,
    run: (agentId: string, binding: PersistedSessionBinding) => Promise<Partial<PersistedSessionBinding>>,
    opts: { readonly remember?: boolean } = {},
  ): Promise<AaidSessionView> {
    this.requireAaidSession(sessionId)
    const initial = this.requireBinding(sessionId)
    const agentId = this.requireAgentId(initial)
    if (initial.recoveryStatus === 'persist-failed') {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'binding persistence failed earlier; recover before changing agent config')
    }
    const baseRevision = initial.revision ?? 0
    // Release lock during the external engine call, then compare revision on commit.
    let patch: Partial<PersistedSessionBinding>
    try {
      patch = await run(agentId, initial)
    } catch (error: unknown) {
      // Partial applyConfig failure recovery: re-read effective core config so
      // binding reflects real live state instead of the stale pre-failure snapshot.
      const message = errorMessage(error)
      if (/after applying \[/.test(message) && typeof this.host.paseo.agentControl === 'function') {
        const live = await this.host.paseo.agentControl(agentId).catch(() => undefined)
        if (live !== undefined) {
          await this.withSessionLock(sessionId, async () => {
            const latest = this.requireBinding(sessionId)
            if ((latest.revision ?? 0) !== baseRevision) return
            await this.host.bindings.patch(sessionId, {
              modelId: live.model,
              ...(live.currentModeId === undefined ? {} : { modeId: live.currentModeId }),
              ...(live.thinkingOptionId === undefined ? {} : { thinkingOptionId: live.thinkingOptionId }),
              options: stripUnsafeSessionOptionKeys(live.options),
            }).catch(() => undefined)
          }).catch(() => undefined)
        }
      }
      throw error
    }
    await this.withSessionLock(sessionId, async () => {
      const latest = this.requireBinding(sessionId)
      if ((latest.revision ?? 0) !== baseRevision) {
        throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'session binding changed concurrently; please retry')
      }
      await this.host.bindings.patch(sessionId, patch)
      if (opts.remember !== false) {
        await this.rememberFrom(latest, patch).catch((error: unknown) => {
          this.host.log.add('warn', `aaid: failed to persist selection memory: ${errorMessage(error)}`)
        })
      }
    })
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
  private async switchProvider(sessionId: string, request: Extract<AaidRpcRequest, { action: typeof AAID_ACTIONS.SessionSwitchProvider }>): Promise<AaidSessionView> {
    this.requireAaidSession(sessionId)
    const initial = this.requireBinding(sessionId)
    if (request.cancel === true) {
      await this.withSessionLock(sessionId, async () => {
        const latest = this.requireBinding(sessionId)
        if (this.host.isDriving(sessionId) || latest.pendingSwitch?.providerId !== request.providerId) {
          throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'handoff already started or changed')
        }
        await this.host.bindings.patch(sessionId, { pendingSwitch: null })
      })
      this.host.onBindingChange(sessionId)
      return this.host.getSession(sessionId) ?? unboundSessionView(sessionId)
    }
    const isBound = initial.paseoAgentId !== null
    if (isBound && this.host.settings.state.allowMidChatProviderSwitch !== true) {
      if (initial.pendingSwitch !== null && initial.pendingSwitch !== undefined) {
        await this.withSessionLock(sessionId, async () => {
          await this.host.bindings.patch(sessionId, { pendingSwitch: null }).catch(() => undefined)
        })
      }
      throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, 'mid-chat provider switching is disabled in settings')
    }
    const provider = this.host.paseoCatalog.agent(request.providerId)
    if (provider === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, `unknown provider: ${request.providerId}`)
    if (!provider.enabled || provider.status === 'error' || provider.status === 'unavailable') {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${request.providerId} is not available (${provider.status})`)
    }
    if (this.host.isDriving(sessionId)) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'finish or cancel the running turn before switching providers')
    if (isBound && typeof this.host.paseo.queue === 'function') {
      const q = await this.host.paseo.queue(initial.paseoAgentId!)
      if (q.items.length > 0) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'clear queued messages before switching providers')
    }
    const baseRevision = initial.revision ?? 0
    const remembered = this.host.bindings.lastPickedFor(request.providerId)
    const defaults = resolveDraftDefaults({
      provider,
      remembered,
      fallbackModeId: this.host.settings.state.defaultModes?.[request.providerId] ?? null,
    })
    const modelId = request.modelId ?? defaults.modelId
    const model = provider.models.find((candidate) => candidate.id === modelId)
    const modeId = request.modeId !== undefined ? request.modeId : defaults.modeId
    const rememberedThinking =
      model !== undefined && remembered?.thinkingByModel !== undefined && Object.hasOwn(remembered.thinkingByModel, model.id)
        ? remembered.thinkingByModel[model.id]
        : remembered?.modelId === modelId
          ? remembered.thinkingOptionId
          : undefined
    const thinkingOptionId = resolveThinkingForModel(model, rememberedThinking)
    await this.withSessionLock(sessionId, async () => {
      const latest = this.requireBinding(sessionId)
      if ((latest.revision ?? 0) !== baseRevision) {
        throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'session binding changed concurrently; retry provider switch')
      }
      if (latest.paseoAgentId !== null && this.host.settings.state.allowMidChatProviderSwitch !== true) {
        await this.host.bindings.patch(sessionId, { pendingSwitch: null }).catch(() => undefined)
        throw new AaidDispatchError(AAID_ERROR_CODES.Forbidden, 'mid-chat provider switching was disabled')
      }
      if (latest.paseoAgentId === null) {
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
    })
    this.host.onBindingChange(sessionId)
    return this.host.getSession(sessionId) ?? unboundSessionView(sessionId)
  }

  private async applyRewind(request: Extract<AaidRpcRequest, { action: typeof AAID_ACTIONS.RewindApply }>): Promise<AaidSessionView> {
    this.requireAaidSession(request.sessionId)
    const binding = this.requireBinding(request.sessionId)
    const agentId = this.requireAgentId(binding)
    if (binding.recoveryStatus === 'persist-failed') {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'binding persistence failed earlier; recover before rewinding')
    }
    const scope = request.scope ?? 'conversation'
    const caps = this.host.paseoCatalog.agent(binding.agentKind)?.capabilities
    if (caps === undefined || !rewindAllowed(caps, scope)) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `provider ${binding.agentKind} does not support rewind scope "${scope}"`)
    }
    if (this.host.isDriving(request.sessionId)) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'finish or cancel the running turn before rewinding')
    }
    if (binding.pendingSwitch !== null && binding.pendingSwitch !== undefined) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'clear pending provider switch before rewinding')
    }
    const view = this.host.getSession(request.sessionId)
    if (view?.pending !== null && view?.pending !== undefined) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'answer or cancel pending requests before rewinding')
    }
    if (typeof this.host.paseo.pendingPermissions === 'function') {
      const pending = await this.host.paseo.pendingPermissions(agentId).catch(() => [])
      if (pending.length > 0) {
        throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'answer or cancel pending requests before rewinding')
      }
    }
    if (typeof this.host.paseo.queue === 'function') {
      const q = await this.host.paseo.queue(agentId).catch(() => ({ items: [], held: false }))
      if (q.items.length > 0) {
        throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'clear queued messages before rewinding')
      }
    }
    if (typeof this.host.paseo.background === 'function') {
      const bg = await this.host.paseo.background(agentId).catch(() => [])
      if (bg.some((item) => item.status === 'running')) {
        throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'stop running background tasks before rewinding')
      }
    }
    const boundary = binding.turnBoundaries.find((b) => b.dshTurn === request.turn)
    if (boundary === undefined || typeof boundary.paseoMessageId !== 'string' || boundary.paseoMessageId.length === 0) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `no verifiable completed-turn boundary for turn ${request.turn}`)
    }
    const operationId = randomUUID()
    const baseRevision = binding.revision ?? 0
    // Call core rewind exactly once (never auto-retry file mutations on timeout or error).
    await this.host.paseo.rewind(agentId, boundary.paseoMessageId, scope)
    const now = Date.now()
    const rewindMeta = {
      operationId,
      scope,
      turn: request.turn,
      baseRevision,
      status: 'committed' as const,
      at: now,
    }
    try {
      await this.withSessionLock(request.sessionId, async () => {
        const latest = this.requireBinding(request.sessionId)
        if ((latest.revision ?? 0) !== baseRevision) {
          throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'session binding changed during rewind; reload and verify state')
        }
        if (scope === 'files') {
          // Files-only rewind MUST preserve all conversation boundaries, todos, and settled turn metadata.
          await this.host.bindings.patch(request.sessionId, { lastRewind: rewindMeta })
          return
        }
        const kept = latest.turnBoundaries.filter((b) => b.dshTurn <= request.turn)
        await this.host.bindings.patch(request.sessionId, {
          turnBoundaries: kept,
          rewoundToTurn: request.turn,
          lastTodos: null,
          lastSettledTurnId: null,
          lastSettledAgentId: null,
          lastRewind: rewindMeta,
        })
      })
    } catch (error) {
      await this.host.bindings.patch(request.sessionId, {
        recoveryStatus: 'persist-failed',
        lastRewind: { ...rewindMeta, status: 'persist-failed' },
      }).catch(() => undefined)
      if (error instanceof AaidDispatchError) throw error
      throw new AaidDispatchError(
        AAID_ERROR_CODES.Conflict,
        `rewind (${scope}) completed in core but binding update failed; sending is frozen until recovery: ${errorMessage(error)}`,
      )
    }
    this.host.onBindingChange(request.sessionId)
    return this.host.getSession(request.sessionId) ?? unboundSessionView(request.sessionId)
  }

  private async forkContext(sessionId: string, turn: number): Promise<string> {
    this.requireAaidSession(sessionId)
    const binding = this.requireBinding(sessionId)
    const agentId = this.requireAgentId(binding)
    const boundary = binding.turnBoundaries.find((b) => b.dshTurn === turn)
    if (boundary === undefined || typeof boundary.paseoMessageId !== 'string' || boundary.paseoMessageId.length === 0) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `no completed-turn boundary for turn ${turn}`)
    }
    const query = this.host.ctx.get('sessionQuery') as unknown as SessionQueryPort | undefined
    const agents = this.host.ctx.get('agents') as unknown as AgentsPort | undefined
    if (query === undefined || agents === undefined) throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'native session fork is unavailable in this deployment')
    // Verify and build fork context BEFORE creating the DSH child session so failures
    // never leave an empty misleading child claiming to have inherited history.
    let context: { readonly text: string; readonly itemCount: number }
    try {
      context = await this.host.paseo.buildForkContext(agentId, boundary.paseoMessageId)
    } catch (error: unknown) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, `fork context could not be built for turn ${turn}: ${errorMessage(error)}`)
    }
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
    const child = String(childId)
    const pendingForkContext = context.text.length === 0 ? null : {
      sourceSessionId: sessionId,
      sourceAgentId: agentId,
      sourceTurn: turn,
      sourceBoundarySeq: boundary.turnEndSeq,
      sourceMessageId: boundary.paseoMessageId,
      itemCount: context.itemCount,
      confirmed: true,
      createdAt: Date.now(),
    }
    await this.host.bindings.upsert(child, {
      hostId: binding.hostId,
      paseoAgentId: null,
      agentKind: binding.agentKind,
      modelId: binding.modelId,
      modeId: binding.modeId,
      thinkingOptionId: binding.thinkingOptionId,
      options: {},
      locked: false,
      subagents: {},
      turnBoundaries: [],
      lastTodos: null,
      lastSettledTurnId: null,
      lastSettledAgentId: null,
      lastDelivery: null,
      bindingGeneration: 0,
      seedPrompt: null,
      pendingForkContext,
      rewoundToTurn: null,
      pendingSwitch: null,
      recoveryStatus: null,
      importedFrom: null,
      lastRewind: null,
      updatedAt: Date.now(),
    })
    this.host.log.add('info', `aaid: forked ${sessionId} at turn ${turn} into ${child} (${context.itemCount} item(s))`)
    return child
  }

  /**
   * Unified snapshot builder covering binding, live turnState, queue/held,
   * background, subagents, pending, todos, capabilities, and turnBoundaries,
   * tagged with `(epoch, revision)` and per-slice status.
   */
  private async assembleSessionSnapshot(sessionId: string): Promise<AaidSessionView> {
    const startVersion = this.host.sessionVersion?.(sessionId)
    const base = this.host.getSession(sessionId) ?? this.initialUnboundView(sessionId)
    if (base.bindingState !== 'bound') {
      return {
        ...base,
        ...(startVersion === undefined ? {} : { epoch: startVersion.epoch, revision: startVersion.revision }),
        sliceStatus: { queue: 'empty', background: 'empty', subagents: 'empty', pending: 'empty' },
      }
    }
    const deps = this.host.readDeps
    const canQueue = typeof deps.paseo.queue === 'function'
    const canBackground = typeof deps.paseo.background === 'function'
    const canSubagents = typeof deps.paseo.subagents === 'function'
    const [queueRes, bgRes, subRes] = await Promise.all([
      canQueue ? queuePayload(deps, sessionId).then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })) : Promise.resolve(undefined),
      canBackground ? backgroundPayload(deps, sessionId).then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })) : Promise.resolve(undefined),
      canSubagents ? subagentsPayload(deps, sessionId).then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })) : Promise.resolve(undefined),
    ])
    const queue = queueRes?.ok ? queueRes.value.queue : base.queue
    const queueHeld = queueRes?.ok ? queueRes.value.held : base.queueHeld
    const background = bgRes?.ok ? bgRes.value : base.background
    const subagents = subRes?.ok ? subRes.value : base.subagents
    const sliceStatus = {
      queue: queueRes === undefined ? 'unloaded' as const : queueRes.ok ? (queue.length === 0 ? 'empty' as const : 'loaded' as const) : 'failed' as const,
      background: bgRes === undefined ? 'unloaded' as const : bgRes.ok ? (background.length === 0 ? 'empty' as const : 'loaded' as const) : 'failed' as const,
      subagents: subRes === undefined ? 'unloaded' as const : subRes.ok ? (subagents.length === 0 ? 'empty' as const : 'loaded' as const) : 'failed' as const,
      pending: base.pending === null ? 'empty' as const : 'loaded' as const,
    }
    // Re-read base view if the session revision moved during async reads so live fields match the returned version.
    const endVersion = this.host.sessionVersion?.(sessionId)
    const latestBase = (endVersion !== undefined && startVersion !== undefined && (endVersion.epoch !== startVersion.epoch || endVersion.revision !== startVersion.revision))
      ? (this.host.getSession(sessionId) ?? base)
      : base
    const stampVersion = startVersion !== undefined && endVersion !== undefined && endVersion.epoch === startVersion.epoch && endVersion.revision === startVersion.revision
      ? endVersion
      : startVersion
    return {
      ...latestBase,
      ...(stampVersion === undefined ? {} : { epoch: stampVersion.epoch, revision: stampVersion.revision }),
      queue,
      queueHeld,
      background,
      subagents,
      sliceStatus,
    }
  }

  private initialUnboundView(sessionId: string): AaidSessionView {
    const snapshot = this.host.paseoCatalog.snapshot()
    const offered = snapshot.offeredKinds
    const rememberedByProvider = this.host.bindings.lastPickedMap()
    const globalPicked = this.host.bindings.lastPicked()
    const defaultAgent = this.host.settings.state.defaultAgent
    const providerId =
      (globalPicked !== null && offered.includes(globalPicked.agentKind) ? globalPicked.agentKind : undefined)
      ?? (defaultAgent !== undefined && offered.includes(defaultAgent) ? defaultAgent : undefined)
      ?? offered[0]
    const provider = providerId === undefined ? undefined : snapshot.providers.find((entry) => entry.kind === providerId)
    if (providerId === undefined || provider === undefined) {
      return unboundSessionView(sessionId, { rememberedByProvider })
    }
    const defaults = resolveDraftDefaults({
      provider,
      remembered: rememberedByProvider[providerId] ?? null,
      fallbackModeId: this.host.settings.state.defaultModes?.[providerId] ?? null,
    })
    const model = resolveModelForProvider(provider, defaults.modelId)
    return unboundSessionView(sessionId, {
      draft: {
        providerId,
        ...(defaults.modelId === null ? {} : { modelId: defaults.modelId }),
        modeId: defaults.modeId,
        thinkingOptionId: defaults.thinkingOptionId,
      },
      currentModel: defaults.modelId ?? '',
      currentModeId: defaults.modeId,
      currentThinkingOptionId: defaults.thinkingOptionId,
      thinkingOptions: model?.thinkingOptions ?? [],
      rememberedByProvider,
    })
  }

  async applyDraftPicks(sessionId: string, picks: AaidDraftPicks): Promise<AaidSessionView> {
    const existing = this.requireAaidSession(sessionId, { allowUnboundDraft: true })
    if (existing?.paseoAgentId !== undefined && existing.paseoAgentId !== null) {
      throw new AaidDispatchError(AAID_ERROR_CODES.Conflict, 'session is already bound; use session control commands instead of draftPicks')
    }
    const globalPicked = this.host.bindings.lastPicked()
    const agentKind = picks.providerId.length > 0 ? picks.providerId : existing?.agentKind ?? globalPicked?.agentKind ?? ''
    const sameExisting = existing !== undefined && existing.agentKind === agentKind
    const provider = agentKind.length > 0 ? this.host.paseoCatalog.agent(agentKind) : undefined
    const remembered = agentKind.length > 0 ? this.host.bindings.lastPickedFor(agentKind) : null
    const defaults = resolveDraftDefaults({
      provider,
      remembered,
      fallbackModeId: agentKind.length > 0 ? this.host.settings.state.defaultModes?.[agentKind] ?? null : null,
    })
    const modelId = picks.modelId !== undefined
      ? picks.modelId
      : sameExisting
        ? existing.modelId ?? defaults.modelId
        : defaults.modelId
    const modeId = picks.modeId !== undefined
      ? picks.modeId
      : sameExisting
        ? existing.modeId ?? defaults.modeId
        : defaults.modeId
    const resolvedModel = resolveModelForProvider(provider, modelId)
    const rawThinking = picks.thinkingOptionId !== undefined
      ? picks.thinkingOptionId
      : sameExisting
        ? existing.thinkingOptionId !== undefined
          ? existing.thinkingOptionId
          : defaults.thinkingOptionId
        : defaults.thinkingOptionId
    const thinkingOptionId = resolvedModel !== undefined && (resolvedModel.thinkingOptions?.length ?? 0) > 0
      ? resolveThinkingForModel(resolvedModel, rawThinking)
      : rawThinking
    const safePicksOptions = picks.options === undefined ? undefined : stripUnsafeSessionOptionKeys(picks.options)
    // Never trust client-supplied `picks.cwd` or forbidden keys on the binding; clear provider options on provider change.
    const binding: PersistedSessionBinding = {
      hostId: existing?.hostId ?? DEFAULT_HOST_ID, paseoAgentId: null,
      ...(existing?.pendingForkContext ? { pendingForkContext: existing.pendingForkContext } : {}),
      agentKind,
      modelId,
      modeId,
      thinkingOptionId,
      options: safePicksOptions === undefined ? (sameExisting ? stripUnsafeSessionOptionKeys(existing.options) : {}) : { ...(sameExisting ? stripUnsafeSessionOptionKeys(existing.options) : {}), ...safePicksOptions },
      locked: existing?.locked ?? false, subagents: existing?.subagents ?? {}, turnBoundaries: existing?.turnBoundaries ?? [], lastTodos: existing?.lastTodos ?? null, updatedAt: Date.now(),
    }
    await this.host.bindings.upsert(sessionId, binding)
    if (binding.agentKind.length > 0) {
      await this.host.bindings.rememberPicked({ agentKind: binding.agentKind, modelId: binding.modelId, modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId }).catch((error: unknown) => {
        this.host.log.add('warn', `aaid: failed to persist selection memory: ${errorMessage(error)}`)
      })
    }
    return this.host.getSession(sessionId) ?? unboundSessionView(sessionId)
  }
}

function paseoRpcCode(code: string): AaidErrorCode {
  if (code === 'NOT_CONNECTED') return AAID_ERROR_CODES.NotConnected
  if (code === 'UNKNOWN_AGENT' || code === 'STALE_AGENT_HANDLE') return AAID_ERROR_CODES.UnknownAgent
  return (AAID_ERROR_CODE_LIST as readonly string[]).includes(code) ? code as AaidErrorCode : AAID_ERROR_CODES.Internal
}
function clampInt(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : max
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
