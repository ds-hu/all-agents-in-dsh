/**
 * The AAID turn driver: one `agent/pre-step` invocation becomes one complete Paseo turn, with
 * every DSH step, assistant message, tool call/result and todo snapshot written
 * here. The DSH loop's own step never runs (the preset returns `{ kind: 'enter', messages: [] }`).
 *
 * It appends the claimed `user/message` rows itself (the native model step that
 * would do that never runs), never scans history and never batches tool calls
 * with a timer. Claimed messages are read once; the agent is persisted only after a
 * successful open, so a failed create leaves the Session retryable.
 *
 * Subscription API: `PaseoClientAdapter` exposes no `subscribe`; a live handle comes from
 * `adapter.ensureHandle(agentId)`, then the SDK's `handle.timeline.subscribe(handler)`
 * (`PaseoAgentTimelineSubscription` with `ready`/`release()`). Frames are `{ agentId, event }`;
 * `replacement`, `rewind`, `subscription_restored` and `error` are control frames.
 *
 * Empty-input choice: an all-host-injected batch appends nothing (`'driven'`, no step); a claimed
 * human/retry batch with no text and no successful attachment settles as one visible no-output
 * assistant row per ENGINE-DESIGN §1.4 rule 6 (`'driven'`, one step). `'delegated'` is returned only
 * for an explicitly other preset or a missing binding.
 * @module all-agents-in-dsh/host/runtime/turn-driver
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { EmbeddedAgentHandle } from '../paseo/engine-contract.js'
import type { PaseoClientAdapter } from '../paseo/client-adapter.js'
import { PaseoRpcError } from '../paseo/client-adapter.js'
import type { BindingStore, PersistedDeliveryMeta, PersistedSessionBinding } from '../store/bindings.js'
import type { InteractionBridge } from './interaction-bridge.js'
import { toDshTokenUsage, TurnStreamEmitter, ZERO_USAGE, type TurnStreamAppendPort } from './stream-emitter.js'
import { createToolResultEvent, toolCallContent, type ToolCallTimelineItem } from './tool-mapper.js'
import { isRecord, permissionRequestOf, stringField, timelineItemOf, usageOf, type PaseoPermissionRequestRow } from '../paseo/normalizer.js'
import type { AaidMetricView } from '../../shared/protocol.js'
import type { PaseoPermissionResponse, PaseoSendOptions, PaseoStreamEvent, PaseoTaskItem, PaseoUsage } from '../paseo/model.js'
import { stripUnsafeSessionOptionKeys } from '../paseo/provider-config.js'
import { todoWritePayload, type TodoItem } from '../native-events.js'
import {
  formatAttachmentFailures,
  prepareTurnInput,
  releasePreparedUploads,
  type PreparedInput,
  type TurnAttachmentReader,
} from './input.js'
import {
  initialTurnMachineState,
  normalizeTurnId,
  scopedTurnKey,
  transitionTurn,
  type DeliveryStatus,
  type TurnMachineState,
} from './turn-state.js'
export type { TurnAttachmentReader } from './input.js'
/** Injectable clock seam so idle silence timeouts stay deterministic in tests. */
export interface TurnClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
const DEFAULT_CLOCK: TurnClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const timer = setTimeout(fn, ms)
    timer.unref?.()
    return timer
  },
  clearTimeout: (handle) => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}
/** Diagnostics sink (`DiagnosticLog` satisfies it). */
export interface TurnDriverLogger { add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void }
/** Deployment knobs read by the driver; the Host `Config` satisfies this structurally. */
export interface TurnDriverConfig {
  readonly defaultModes?: Readonly<Record<string, string>>
  readonly turnIdleTimeoutMs?: number
  readonly maxImageBytes?: number
}
/** Every port one driver needs. */
export interface TurnDriverDeps {
  readonly ctx: Context; readonly adapter: PaseoClientAdapter; readonly bindings: BindingStore; readonly interaction: InteractionBridge
  readonly logger: TurnDriverLogger; readonly config: TurnDriverConfig; readonly idleTimeoutMs?: number; readonly attachments?: TurnAttachmentReader
  /** Optional deterministic clock for idle silence timeouts. */
  readonly clock?: TurnClock
  /** Publish the latest native checklist so the client dock can update. */
  readonly onTodos?: (sessionId: string, todos: readonly TodoItem[]) => void
  /** Publish the last provider usage snapshot so the client meter can update. */
  readonly onUsage?: (sessionId: string, usage: { readonly inputTokens?: number; readonly cachedInputTokens?: number; readonly outputTokens?: number; readonly totalCostUsd?: number; readonly contextWindowMaxTokens?: number; readonly contextWindowUsedTokens?: number }) => void
  /** Optional live policy check for mid-chat provider switching (re-read right before send). */
  readonly allowMidChatProviderSwitch?: () => boolean
  /** Publish exact turn-lifecycle transitions (`streaming`, `completed`, `aborted`, `failed`, `idle`). */
  readonly onTurnState?: (sessionId: string, turnState: 'streaming' | 'completed' | 'aborted' | 'failed' | 'idle', error?: string) => void
}
/** Input of one preset-scope direct drive. */
export interface TurnDriveInput {
  readonly agent: Agent; readonly session: Session; readonly messages: readonly UserMessage[]
  readonly turn: number; readonly step: number; readonly signal: AbortSignal
  /** Captured DSH selection; retained for the port shape, never used as a Paseo route. */
  readonly modelSelection?: Readonly<ModelSelection>
}
/** The result the preset needs. */
export type TurnDriveOutcome = 'driven' | 'delegated'
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1_000
interface HandleSubscription { readonly ready: Promise<void>; release(): void }
interface OpenToolCall { item: ToolCallTimelineItem; readonly step: number }
interface PendingPermission { readonly request: PaseoPermissionRequestRow; responded: boolean }
type QueueOutcome =
  | { readonly kind: 'event'; readonly event: PaseoStreamEvent }
  | { readonly kind: 'timeout' } | { readonly kind: 'aborted' }
  | { readonly kind: 'closed' } | { readonly kind: 'failed'; readonly message: string; readonly unverified?: boolean }
/** Result of processing one Paseo stream event inside `TurnDriver`. */
export type HandleEventOutcome = 'continue' | 'ignored' | 'chain' | 'settled' | 'unverified'
/** Mutable state of one drive; helpers receive it explicitly rather than as fields. */
interface DriveContext {
  readonly agent: Agent; readonly session: Session; readonly sessionId: string; readonly agentId: string
  readonly bindingGeneration: number; readonly local: AbortController
  readonly turn: number; readonly signal: AbortSignal; binding: PersistedSessionBinding
  readonly queue: TurnQueue; readonly emitter: TurnStreamEmitter
  readonly openToolCalls: Map<string, OpenToolCall>; readonly settledCalls: Set<string>
  readonly settledTurnIds: Set<string>
  readonly permissions: Map<string, PendingPermission>; readonly permissionTasks: Set<Promise<void>>
  readonly pendingSegments: Array<{ kind: 'text' | 'reasoning'; text: string }>
  readonly sourceMessageIds: readonly string[]
  readonly pendingUploadIds: Set<string>
  readonly operationId: string
  machine: TurnMachineState
  idleDeadlineAt: number
  wasAwaitingHuman: boolean
  cancelSentToCore: boolean
  lastTodoSignature: string | undefined
  latestUsage: PaseoUsage | undefined; latestMetrics?: readonly AaidMetricView[]; lastTurnId: string | undefined
  assistantMessages: number; sentMessageId: string | undefined
  lastPaseoMessageId: string | undefined; release: (() => void) | undefined
  terminalPublished: boolean
}
/** One-consumer live queue. Timeout is computed from the driver's absolute silence deadline. */
class TurnQueue {
  private readonly items: PaseoStreamEvent[] = []
  private waiter: ((outcome: QueueOutcome) => void) | undefined
  private timer: unknown | undefined
  private state: 'open' | 'closed' | 'aborted' | 'failed' = 'open'
  private failure = ''
  private failureUnverified = false
  constructor(private readonly clock: TurnClock) {}
  push(event: PaseoStreamEvent): void { if (this.state === 'open') this.deliver({ kind: 'event', event }) }
  fail(message: string, unverified = false): void {
    this.state = 'failed'
    this.failure = message
    this.failureUnverified = unverified
    this.deliver({ kind: 'failed', message, ...(unverified ? { unverified: true } : {}) })
  }
  abort(): void { this.state = 'aborted'; this.deliver({ kind: 'aborted' }) }
  close(): void { this.state = 'closed'; this.deliver({ kind: 'closed' }) }
  next(timeoutMs: number | undefined): Promise<QueueOutcome> {
    if (this.state === 'aborted') return Promise.resolve({ kind: 'aborted' })
    if (this.state === 'closed') return Promise.resolve({ kind: 'closed' })
    if (this.state === 'failed') return Promise.resolve({ kind: 'failed', message: this.failure, ...(this.failureUnverified ? { unverified: true } : {}) })
    const immediate = this.items.shift()
    if (immediate !== undefined) return Promise.resolve({ kind: 'event', event: immediate })
    return new Promise<QueueOutcome>((resolve) => {
      this.waiter = resolve
      if (timeoutMs !== undefined) {
        if (timeoutMs <= 0) { this.deliver({ kind: 'timeout' }); return }
        this.timer = this.clock.setTimeout(() => this.deliver({ kind: 'timeout' }), timeoutMs)
      }
    })
  }
  private deliver(outcome: QueueOutcome): void {
    if (outcome.kind === 'event') {
      if (this.waiter === undefined) { this.items.push(outcome.event); return }
      const waiter = this.waiter; this.waiter = undefined; this.clearTimer(); waiter(outcome); return
    }
    const waiter = this.waiter
    if (waiter !== undefined) { this.waiter = undefined; this.clearTimer(); waiter(outcome) }
  }
  private clearTimer(): void { if (this.timer !== undefined) { this.clock.clearTimeout(this.timer); this.timer = undefined } }
}
/** Drives one AAID Session's Paseo agent; construct once, call once per DSH turn. */
export class TurnDriver {
  private readonly deps: TurnDriverDeps
  private readonly idleTimeoutMs: number
  private readonly clock: TurnClock
  /** Active local abort handles, removed on every exit path. */
  private readonly sessions = new Map<string, AbortController>()
  /** Sessions whose current drive owns a live `DriveContext`; the forwarding gate. */
  private readonly driving = new Set<string>()
  /** Live DriveContext map so `cancel()` sends at most one cancel request to core. */
  private readonly activeContexts = new Map<string, DriveContext>()
  /** Latest compact delivery metadata per session (never contains message body). */
  private readonly deliveries = new Map<string, PersistedDeliveryMeta>()
  /** Agents created externally whose binding write failed; blocks duplicate empty agent creation. */
  private readonly recoverableAgents = new Map<string, string>()
  constructor(deps: TurnDriverDeps) {
    this.deps = deps
    this.clock = deps.clock ?? DEFAULT_CLOCK
    const configured = deps.idleTimeoutMs ?? deps.config.turnIdleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    this.idleTimeoutMs = Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_IDLE_TIMEOUT_MS
  }
  /** Read compact delivery metadata for one session (no message body). */
  deliveryOf(sessionId: string): PersistedDeliveryMeta | undefined {
    return this.deliveries.get(sessionId)
  }
  /** Drive one pre-step payload to Paseo settlement. */
  async drive(input: TurnDriveInput): Promise<TurnDriveOutcome> {
    const sessionId = String(input.session.id)
    // The preset listener is the authority on whose turn this is; the session
    // header can be absent on resumed/registry-composed sessions, and reading it
    // here made a real AAID turn fall through to the silent native model.
    const binding = this.deps.bindings.get(sessionId)
    if (binding === undefined || binding.agentKind.trim() === '') return 'delegated'
    const local = new AbortController()
    this.sessions.set(sessionId, local)
    const signal = input.signal.aborted ? input.signal : AbortSignal.any([input.signal, local.signal])
    const queue = new TurnQueue(this.clock)
    let abortResolve: () => void = () => undefined
    const aborted = new Promise<void>((resolve) => { abortResolve = resolve })
    const onAbort = (): void => { queue.abort(); abortResolve() }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    const emitter = new TurnStreamEmitter({ ctx: this.deps.ctx, agent: input.agent, turn: input.turn, append: input.session as unknown as TurnStreamAppendPort })
    let release: (() => void) | undefined
    let streamingEmitted = false
    let activeCtx: DriveContext | undefined
    const pendingUploadIds = new Set<string>()
    try {
      const reader = this.deps.attachments ?? (this.deps.ctx as unknown as { attachments?: TurnAttachmentReader }).attachments
      const extracted = await prepareTurnInput(input.messages, {
        sessionId,
        signal,
        ...(reader === undefined ? {} : { reader }),
        uploader: this.deps.adapter,
        ...(this.deps.config.maxImageBytes === undefined ? {} : { maxImageBytes: this.deps.config.maxImageBytes }),
        onDebug: (message) => this.deps.logger.add('debug', message),
        onWarn: (message) => this.deps.logger.add('warn', message),
      })
      for (const id of extracted.uploadedIds) pendingUploadIds.add(id)
      throwIfAborted(signal)
      if (extracted.admitted === 0) {
        if (extracted.hasUnverifiedSource) {
          const reason = 'Message source could not be verified; refusing to send externally.'
          this.deps.logger.add('warn', `aaid: ${reason} (${sessionId})`)
          this.deps.onTurnState?.(sessionId, 'failed', reason)
          throw harnessError(reason, 'AAID_SOURCE_UNVERIFIED')
        }
        return 'driven'
      }
      if (extracted.failures.length > 0) {
        const reason = `Attachments could not be delivered: ${formatAttachmentFailures(extracted.failures)}`
        this.deps.logger.add('warn', `aaid: ${reason} (${sessionId})`)
        this.deps.onTurnState?.(sessionId, 'failed', reason)
        throw harnessError(reason, 'AAID_ATTACHMENT_FAILED')
      }
      const hasSendableContent = extracted.batches.some((batch) =>
        batch.text.trim().length > 0 || batch.images.length > 0 || batch.attachments.length > 0)
      if (!hasSendableContent) {
        this.deps.logger.add('info', `aaid: nothing to send for ${sessionId} (empty/whitespace input)`)
        return 'driven'
      }
      throwIfAborted(signal)
      // The native loop appends `user/message` only inside its model step; a
      // driven turn never enters that step, so the driver is the only writer
      // that can keep the person's own bubble in the native transcript.
      // Only ids frozen by `prepareTurnInput` are appended.
      const admittedIds = new Set(extracted.sourceMessageIds)
      for (const message of input.messages) {
        if (!admittedIds.has(String(message.id))) continue
        input.session.append('user/message', message, { surfaceOp: 'append' })
      }
      this.deps.onTurnState?.(sessionId, 'streaming')
      streamingEmitted = true
      const makeContext = (active: PersistedSessionBinding, agentId: string): DriveContext => {
        const bindingGeneration = active.bindingGeneration ?? 0
        const settledTurnIds = new Set<string>()
        const durableTurn = active.lastSettledTurnId
        const durableAgent = active.lastSettledAgentId
        if (typeof durableTurn === 'string' && durableTurn.length > 0 && (durableAgent === undefined || durableAgent === null || durableAgent === agentId)) {
          settledTurnIds.add(scopedTurnKey(bindingGeneration, agentId, durableTurn))
        }
        const operationId = randomUUID()
        const machine = transitionTurn(initialTurnMachineState(bindingGeneration, agentId, settledTurnIds), {
          type: 'claim',
          bindingGeneration,
          agentId,
        }).state
        return {
          agent: input.agent, session: input.session, sessionId, agentId, bindingGeneration, local, turn: input.turn,
          signal, binding: active, queue, emitter, openToolCalls: new Map(), settledCalls: new Set(), settledTurnIds,
          permissions: new Map(), permissionTasks: new Set(), pendingSegments: [],
          sourceMessageIds: extracted.sourceMessageIds,
          pendingUploadIds,
          operationId,
          machine,
          idleDeadlineAt: this.clock.now() + this.idleTimeoutMs,
          wasAwaitingHuman: false,
          cancelSentToCore: false,
          lastTodoSignature: undefined,
          latestUsage: undefined, assistantMessages: 0, sentMessageId: undefined, lastPaseoMessageId: undefined, lastTurnId: undefined,
          release: undefined, terminalPublished: false,
        }
      }
      // A queued mid-chat handoff sends the user's prompt through Paseo's
      // switch call, so it must keep the existing agent id and subscription
      // instead of opening a fresh agent and sending a second message.
      const pending = binding.pendingSwitch ?? null
      if (pending !== null && pending.providerId !== binding.agentKind && binding.paseoAgentId !== null) {
        if (this.deps.allowMidChatProviderSwitch !== undefined && !this.deps.allowMidChatProviderSwitch()) {
          await this.deps.bindings.patch(sessionId, { pendingSwitch: null }).catch(() => undefined)
          throw harnessError('Mid-chat provider switching is disabled in settings.', 'AAID_SWITCH_DISABLED')
        }
        const handle = await this.deps.adapter.ensureHandle(binding.paseoAgentId)
        throwIfAborted(signal)
        const switchedCtx = makeContext(binding, binding.paseoAgentId)
        activeCtx = switchedCtx
        this.activeContexts.set(sessionId, switchedCtx)
        await this.subscribe(switchedCtx, handle, aborted)
        release = switchedCtx.release
        switchedCtx.machine = transitionTurn(switchedCtx.machine, { type: 'subscription_ready' }).state
        await this.recordDelivery(switchedCtx, 'intent')
        await this.replayTodos(switchedCtx)
        const switchDelivery = await this.switchProviderAndSend(switchedCtx, pending, extracted, aborted)
        if (switchDelivery === 'queued') {
          await this.recordDelivery(switchedCtx, 'queued', switchedCtx.sentMessageId)
          switchedCtx.terminalPublished = true
          if (this.sessions.get(sessionId) === local) this.deps.onTurnState?.(sessionId, 'idle')
          return 'driven'
        }
        if (this.sessions.get(sessionId) === local) this.driving.add(sessionId)
        return await this.runTurn(switchedCtx)
      }
      const opened = await this.openAgent(binding, input.session, sessionId, signal)
      throwIfAborted(signal)
      const ctx = makeContext(binding, opened.agentId)
      activeCtx = ctx
      this.activeContexts.set(sessionId, ctx)
      await this.subscribe(ctx, opened.handle, aborted)
      release = ctx.release
      ctx.machine = transitionTurn(ctx.machine, { type: 'subscription_ready' }).state
      await this.recordDelivery(ctx, 'intent')
      await this.replayTodos(ctx)
      const delivery = await this.sendPrompt(ctx, extracted, aborted)
      if (delivery === 'queued') {
        await this.recordDelivery(ctx, 'queued', ctx.sentMessageId)
        ctx.terminalPublished = true
        if (this.sessions.get(sessionId) === local) this.deps.onTurnState?.(sessionId, 'idle')
        return 'driven'
      }
      if (delivery === 'out_of_band') {
        await this.recordDelivery(ctx, 'out_of_band', ctx.sentMessageId)
        ctx.terminalPublished = true
        if (this.sessions.get(sessionId) === local) this.deps.onTurnState?.(sessionId, 'completed')
        return 'driven'
      }
      ctx.machine = transitionTurn(ctx.machine, { type: 'receipt', status: delivery, ...(ctx.sentMessageId === undefined ? {} : { receiptId: ctx.sentMessageId }) }).state
      await this.recordDelivery(ctx, delivery === 'steered' ? 'steered' : 'turn_started', ctx.sentMessageId)
      // Only now is there a live Paseo turn to steer/queue into: routing
      // earlier could overtake the prompt that opened this drive.
      if (this.sessions.get(sessionId) === local) this.driving.add(sessionId)
      return await this.runTurn(ctx)
    } catch (error: unknown) {
      if (pendingUploadIds.size > 0) {
        await releasePreparedUploads(
          this.deps.adapter,
          [...pendingUploadIds],
          (message) => this.deps.logger.add('warn', message),
        )
        pendingUploadIds.clear()
      }
      const alreadyPublished = activeCtx?.terminalPublished === true
      if (streamingEmitted && !alreadyPublished && this.sessions.get(sessionId) === local) {
        if (activeCtx !== undefined) activeCtx.terminalPublished = true
        if (isAbortError(error) || signal.aborted) this.deps.onTurnState?.(sessionId, 'aborted')
        else this.deps.onTurnState?.(sessionId, 'failed', errorMessage(error))
      }
      throw error
    } finally {
      if (this.sessions.get(sessionId) === local) {
        this.driving.delete(sessionId)
        this.sessions.delete(sessionId)
        this.activeContexts.delete(sessionId)
      }
      signal.removeEventListener('abort', onAbort)
      queue.close()
      release?.()
    }
  }
  /** Whether a live `DriveContext` currently owns this session's Paseo turn. */
  isDriving(sessionId: string): boolean { return this.driving.has(sessionId) }
  /** Send a mid-turn steer; the preset owns admission, so no DSH user/message is appended. */
  async forwardSteer(sessionId: string, message: string | UserMessage, agent?: Agent): Promise<void> {
    await this.forward(sessionId, message, 'steer', agent)
  }
  /** Send a queued follow-up; no DSH user/message is appended. */
  async forwardQueue(sessionId: string, message: string | UserMessage, agent?: Agent): Promise<void> {
    await this.forward(sessionId, message, 'queue', agent)
  }
  /** Interrupt the Paseo turn and stop the local drive; sends cancel to core at most once. */
  async cancel(sessionId: string): Promise<void> {
    this.driving.delete(sessionId)
    const active = this.activeContexts.get(sessionId)
    if (active !== undefined) {
      if (active.cancelSentToCore) {
        active.local.abort()
        this.deps.interaction.cancel(sessionId, 'The turn was interrupted.')
        return
      }
      active.cancelSentToCore = true
      active.machine = transitionTurn(active.machine, { type: 'cancel_requested', reason: 'The turn was interrupted.' }).state
    }
    this.sessions.get(sessionId)?.abort()
    const agentId = this.deps.bindings.get(sessionId)?.paseoAgentId
    if (agentId !== null && agentId !== undefined && agentId.length > 0) {
      try { await this.deps.adapter.cancel(agentId) } catch (error: unknown) {
        this.deps.logger.add('warn', `aaid: cancel ${agentId} failed: ${errorMessage(error)}`)
        if (active !== undefined) {
          active.machine = transitionTurn(active.machine, { type: 'cancel_unconfirmed', reason: '正在核对' }).state
          this.deps.onTurnState?.(sessionId, 'failed', '正在核对')
        }
      }
    }
    this.deps.interaction.cancel(sessionId, 'The turn was interrupted.')
  }
  /** Abort local stream handling and drop the map entry; safe to call twice. */
  close(sessionId: string): void {
    this.driving.delete(sessionId)
    this.activeContexts.delete(sessionId)
    this.sessions.get(sessionId)?.abort(); this.sessions.delete(sessionId); this.deps.interaction.cancel(sessionId, 'The Session was closed.')
  }
  /** Abort every active local drive and drop all session entries. */
  dispose(): void { for (const sessionId of [...this.sessions.keys()]) this.close(sessionId) }
  /** Attach an existing agent or create one once; never silently wipes an `UNKNOWN_AGENT` binding or duplicates after a write failure. */
  private async openAgent(binding: PersistedSessionBinding, session: Session, sessionId: string, signal: AbortSignal): Promise<{ agentId: string; handle: EmbeddedAgentHandle }> {
    if (binding.recoveryStatus === 'persist-failed') {
      throw harnessError('Binding state requires recovery before sending another message.', 'AAID_BINDING_PERSIST_FAILED')
    }
    const recoveredId = this.recoverableAgents.get(sessionId)
    if (recoveredId !== undefined) {
      await this.deps.bindings.patch(sessionId, { paseoAgentId: recoveredId, recoveryStatus: null })
      this.recoverableAgents.delete(sessionId)
      return { agentId: recoveredId, handle: await this.deps.adapter.ensureHandle(recoveredId) }
    }
    const existing = binding.paseoAgentId
    if (existing !== null && existing.length > 0) {
      try { return { agentId: existing, handle: await this.deps.adapter.ensureHandle(existing) } } catch (error: unknown) {
        if (!(error instanceof PaseoRpcError) || error.code !== 'UNKNOWN_AGENT') {
          throw harnessError(`Could not attach the Paseo agent ${existing}: ${errorMessage(error)}`, 'AAID_AGENT_ATTACH_FAILED', error)
        }
        // Query core snapshot / archive state before reporting recovery choices to the user.
        const snapshot = typeof this.deps.adapter.agent === 'function'
          ? await this.deps.adapter.agent(existing).catch(() => undefined)
          : undefined
        if (snapshot?.archivedAt) {
          await this.deps.bindings.patch(sessionId, { recoveryStatus: 'archived' }).catch(() => undefined)
          throw harnessError(`The Paseo agent ${existing} is archived; restore it or explicitly open a new blank session.`, 'AAID_AGENT_ARCHIVED', error)
        }
        await this.deps.bindings.patch(sessionId, { recoveryStatus: 'missing' }).catch(() => undefined)
        throw harnessError(`The Paseo agent ${existing} could not be found; restore it or explicitly open a new blank session (chat history kept read-only).`, 'AAID_AGENT_MISSING', error)
      }
    }
    throwIfAborted(signal)
    const modeId = binding.modeId ?? this.deps.config.defaultModes?.[binding.agentKind] ?? null
    const options = stripUnsafeSessionOptionKeys(binding.options)
    const wd = (this.deps.ctx as unknown as { workingDirectory?: { get(session: Session): string } }).workingDirectory
    const rawCwd = wd?.get(session) ?? session.header.cwd
    if (typeof rawCwd !== 'string' || rawCwd.trim().length === 0) {
      throw harnessError('Select a workspace directory before starting an external agent.', 'AAID_CWD_REQUIRED')
    }
    const cwd = rawCwd
    let handle: EmbeddedAgentHandle
    try {
      handle = await this.deps.adapter.createAgent({
        agentKind: binding.agentKind, cwd, ...(binding.modelId === null ? {} : { model: binding.modelId }),
        ...(modeId === null ? {} : { modeId }), ...(binding.thinkingOptionId === null ? {} : { thinkingOptionId: binding.thinkingOptionId }),
        ...(Object.keys(options).length === 0 ? {} : { options }),
      })
    } catch (error: unknown) {
      throw harnessError(`Could not open a Paseo agent for ${sessionId}: ${errorMessage(error)}`, 'AAID_AGENT_OPEN_FAILED', error)
    }
    try {
      await this.deps.bindings.patch(sessionId, {
        paseoAgentId: handle.id,
        agentKind: binding.agentKind,
        modelId: binding.modelId,
        modeId,
        thinkingOptionId: binding.thinkingOptionId,
        options,
        recoveryStatus: null,
      })
    } catch (error: unknown) {
      // Preserve the live handle association in memory so retry cannot create a second empty agent.
      this.recoverableAgents.set(sessionId, handle.id)
      this.deps.logger.add('error', `aaid: created agent ${handle.id} for ${sessionId} but binding write failed; blocking send`)
      throw harnessError(`Created agent ${handle.id} could not be saved; sending is paused to avoid creating a duplicate context.`, 'AAID_BINDING_PERSIST_FAILED', error)
    }
    this.deps.logger.add('info', `aaid: opened Paseo agent ${handle.id} (${binding.agentKind}) for ${sessionId}`)
    return { agentId: handle.id, handle }
  }
  /** Record compact delivery metadata (zero message body) in memory and best-effort in binding. */
  private async recordDelivery(ctx: DriveContext, status: DeliveryStatus, receiptId?: string): Promise<void> {
    const meta: PersistedDeliveryMeta = {
      operationId: ctx.operationId,
      sourceMessageIds: ctx.sourceMessageIds,
      behavior: 'queue',
      status,
      bindingGeneration: ctx.bindingGeneration,
      agentId: ctx.agentId,
      createdAt: this.clock.now(),
      ...(receiptId === undefined ? {} : { receiptId }),
    }
    this.deliveries.set(ctx.sessionId, meta)
    if (status === 'intent' && ctx.binding.recoveryStatus !== 'persist-failed') {
      await this.deps.bindings.patch(ctx.sessionId, { lastDelivery: meta }).catch(() => undefined)
    }
  }
  /** Re-verify core status when the timeline subscription reports restoration/rewind/replacement. */
  private async reconcileAfterControl(ctx: DriveContext, type: string): Promise<void> {
    if (this.sessions.get(ctx.sessionId) !== ctx.local || ctx.terminalPublished) return
    const snapshot = await this.deps.adapter.agentControl(ctx.agentId).catch(() => undefined)
    if (this.sessions.get(ctx.sessionId) !== ctx.local || ctx.terminalPublished) return
    if (type === 'subscription_restored' && (snapshot === undefined || snapshot.status !== 'running')) {
      ctx.queue.fail('交付状态待核对', true)
      return
    }
    this.deps.logger.add('debug', `aaid: reconciled control frame ${type} for ${ctx.sessionId} (status=${snapshot?.status ?? 'unknown'})`)
  }
  /** Subscribe to the live handle and await readiness (or abort), with idempotent release. */
  private async subscribe(ctx: DriveContext, handle: EmbeddedAgentHandle, aborted: Promise<void>): Promise<void> {
    const subscription = subscribeHandle(handle, (event) => ctx.queue.push(event), (type, detail) => {
      if (type === 'error') {
        ctx.queue.fail(detail ?? 'the timeline subscription failed')
      } else {
        this.deps.logger.add('debug', `aaid: timeline ${type} for ${ctx.sessionId}`)
        void this.reconcileAfterControl(ctx, type)
      }
    })
    ctx.release = subscription.release
    const outcome = await Promise.race([subscription.ready.then(() => 'ready' as const, (error: unknown) => ({ kind: 'error' as const, error })), aborted.then(() => 'aborted' as const)])
    if (outcome === 'aborted') { subscription.release(); throw abortError() }
    if (outcome !== 'ready') { subscription.release(); throw harnessError(`Could not subscribe to ${ctx.agentId}: ${errorMessage(outcome.error)}`, 'AAID_SUBSCRIBE_FAILED', outcome.error) }
  }
  /**
   * Resolve confirmed fork context from its durable source reference.
   * Legacy persistent plaintext `seedPrompt` is quarantined and NEVER auto-sent.
   */
  private async resolveForkContext(ctx: DriveContext): Promise<string | null> {
    const ref = ctx.binding.pendingForkContext ?? null
    if (ref !== null) {
      if (ref.confirmed !== true) {
        throw harnessError('Fork context has not been confirmed for sending.', 'AAID_FORK_CONTEXT_UNCONFIRMED')
      }
      const source = this.deps.bindings.get(ref.sourceSessionId)
      if (source !== undefined) {
        const boundaryValid = source.paseoAgentId === ref.sourceAgentId
          && source.turnBoundaries.some((b) => b.paseoMessageId === ref.sourceMessageId && b.turnEndSeq === ref.sourceBoundarySeq)
        if (!boundaryValid) {
          throw harnessError('Fork source session changed or rewound before first send; confirm again.', 'AAID_FORK_CONTEXT_STALE')
        }
      }
      try {
        const built = await this.deps.adapter.buildForkContext(ref.sourceAgentId, ref.sourceMessageId)
        return built.text.length === 0 ? null : built.text
      } catch (error: unknown) {
        throw harnessError(`Could not load confirmed fork context: ${errorMessage(error)}`, 'AAID_FORK_CONTEXT_INVALID', error)
      }
    }
    const legacySeed = ctx.binding.seedPrompt ?? null
    if (legacySeed !== null && legacySeed.length > 0) {
      this.deps.logger.add('warn', `aaid: quarantined legacy seedPrompt on ${ctx.sessionId}; explicit confirmation required before forwarding historical context`)
    }
    return null
  }
  /**
   * Perform a queued provider handoff and send this drive's prompt batch in order.
   *
   * Paseo keeps the agent id but replaces the provider session, so the
   * existing timeline subscription stays valid. The new binding clears the
   * old provider's subagent mirrors and rewind boundaries, both of which
   * identify messages the new provider cannot resolve.
   */
  private async switchProviderAndSend(ctx: DriveContext, pending: NonNullable<PersistedSessionBinding['pendingSwitch']>, extracted: PreparedInput, aborted: Promise<void>): Promise<'started' | 'queued'> {
    const first = extracted.batches[0]!
    const options: PaseoSendOptions = {
      messageId: first.messageId,
      ...(first.images.length === 0 ? {} : { images: [...first.images] }),
      ...(first.attachments.length === 0 ? {} : { attachments: [...first.attachments] }),
    }
    // Paseo builds its own provider-switch handoff from the live timeline; pass raw user text only
    // so historical context is never double-stacked with a fork seed.
    const send = this.deps.adapter.switchProvider(ctx.agentId, {
      provider: pending.providerId,
      ...(pending.modelId === null ? {} : { model: pending.modelId }),
      ...(pending.modeId === null ? {} : { modeId: pending.modeId }),
      ...(pending.thinkingOptionId === null ? {} : { thinkingOptionId: pending.thinkingOptionId }),
      text: first.text,
      ...options,
      activeTurnBehavior: 'queue',
    })
    let outcome: { readonly kind: 'sent'; readonly receipt: Awaited<typeof send> } | { readonly kind: 'aborted' }
    try {
      outcome = await Promise.race([send.then((receipt) => ({ kind: 'sent' as const, receipt })), aborted.then(() => ({ kind: 'aborted' as const }))])
    } catch (error: unknown) {
      if (error instanceof PaseoRpcError && error.code === 'PROVIDER_SWITCH_START_FAILED') {
        for (const id of first.uploadedIds) ctx.pendingUploadIds.delete(id)
        // Re-read live core identity so binding reflects what Paseo actually committed.
        const live = typeof this.deps.adapter.agentControl === 'function'
          ? await this.deps.adapter.agentControl(ctx.agentId).catch(() => undefined)
          : undefined
        const committed: PersistedSessionBinding = {
          ...ctx.binding,
          agentKind: live?.provider ?? pending.providerId,
          modelId: live?.model ?? pending.modelId,
          modeId: live?.currentModeId ?? pending.modeId,
          thinkingOptionId: live?.thinkingOptionId ?? pending.thinkingOptionId,
          options: {},
          subagents: {},
          turnBoundaries: [],
          lastTodos: null,
          lastSettledTurnId: null,
          lastSettledAgentId: null,
          bindingGeneration: (ctx.binding.bindingGeneration ?? 0) + 1,
          seedPrompt: null,
          pendingForkContext: null,
          pendingSwitch: null,
          updatedAt: this.clock.now(),
        }
        ctx.binding = committed
        await this.deps.bindings.patch(ctx.sessionId, committed).catch(() => undefined)
        this.deps.logger.add('warn', `aaid: provider switch for ${ctx.sessionId} committed to ${committed.agentKind} but first turn failed: ${errorMessage(error)}`)
        throw error
      }
      // The old provider session is still intact because Paseo applied nothing.
      // Clear the queued target so a transient failure cannot retry silently on
      // the next prompt; the user can pick again once the reason is visible.
      await this.deps.bindings.patch(ctx.sessionId, { pendingSwitch: null }).catch(() => undefined)
      this.deps.logger.add('warn', `aaid: provider switch for ${ctx.sessionId} failed; kept the current binding: ${errorMessage(error)}`)
      throw error
    }
    if (outcome.kind === 'aborted') {
      void send.catch(() => undefined)
      // Delivery of the first batch is uncertain after abort; keep its uploads safe.
      for (const id of first.uploadedIds) ctx.pendingUploadIds.delete(id)
      await this.settleInterrupted(ctx, 'The turn was interrupted.', true, true)
      throw abortError()
    }
    for (const id of first.uploadedIds) ctx.pendingUploadIds.delete(id)
    if (outcome.receipt.deliveryStatus === 'queued') {
      ctx.sentMessageId = outcome.receipt.messageId ?? first.messageId
      await this.enqueueRemainingBatches(ctx, extracted.batches.slice(1), aborted)
      this.deps.logger.add('info', `aaid: queued provider switch for ${ctx.sessionId} to ${pending.providerId}`)
      return 'queued'
    }
    const binding = ctx.binding
    const next: PersistedSessionBinding = {
      ...binding,
      ...(outcome.receipt.agentId === undefined ? {} : { paseoAgentId: outcome.receipt.agentId }),
      agentKind: pending.providerId,
      modelId: pending.modelId,
      modeId: pending.modeId,
      thinkingOptionId: pending.thinkingOptionId,
      options: {},
      subagents: {},
      turnBoundaries: [],
      lastTodos: null,
      lastSettledTurnId: null,
      lastSettledAgentId: null,
      bindingGeneration: (binding.bindingGeneration ?? 0) + 1,
      seedPrompt: null,
      pendingForkContext: null,
      pendingSwitch: null,
      updatedAt: this.clock.now(),
    }
    ctx.binding = next
    await this.deps.bindings.patch(ctx.sessionId, next)
    await this.deps.bindings.rememberPicked({ agentKind: next.agentKind, modelId: next.modelId, modeId: next.modeId, thinkingOptionId: next.thinkingOptionId })
    ctx.sentMessageId = outcome.receipt.messageId ?? first.messageId
    await this.enqueueRemainingBatches(ctx, extracted.batches.slice(1), aborted)
    this.deps.logger.add('info', `aaid: switched ${ctx.sessionId} to ${pending.providerId} and sent the queued prompt`)
    return 'started'
  }
  /** Send every admitted message batch in original order so distinct commands are never merged. */
  private async sendPrompt(ctx: DriveContext, extracted: PreparedInput, aborted: Promise<void>): Promise<'started' | 'queued' | 'steered' | 'out_of_band'> {
    const first = extracted.batches[0]!
    const options: PaseoSendOptions = {
      activeTurnBehavior: 'queue',
      messageId: first.messageId,
      ...(first.images.length === 0 ? {} : { images: [...first.images] }),
      ...(first.attachments.length === 0 ? {} : { attachments: [...first.attachments] }),
    }
    const forkText = await this.resolveForkContext(ctx)
    const text = forkText === null ? first.text : `${forkText}\n\n${first.text}`
    const send = this.deps.adapter.send(ctx.agentId, text, options)
    const outcome = await Promise.race([send.then((receipt) => ({ kind: 'sent' as const, receipt })), aborted.then(() => 'aborted' as const)])
    if (outcome === 'aborted') {
      void send.catch(() => undefined)
      for (const id of first.uploadedIds) ctx.pendingUploadIds.delete(id)
      await this.settleInterrupted(ctx, 'The turn was interrupted.', true, true)
      throw abortError()
    }
    for (const id of first.uploadedIds) ctx.pendingUploadIds.delete(id)
    ctx.sentMessageId = outcome.receipt.messageId
    if (forkText !== null || ctx.binding.pendingForkContext) {
      await this.deps.bindings.patch(ctx.sessionId, { pendingForkContext: null, seedPrompt: null })
    }
    await this.enqueueRemainingBatches(ctx, extracted.batches.slice(1), aborted)
    if (outcome.receipt.deliveryStatus === 'queued') {
      this.deps.logger.add('info', `aaid: queued ${extracted.admitted} claimed message(s) on ${ctx.agentId} for ${ctx.sessionId} (another turn is still running)`)
      return 'queued'
    }
    if (outcome.receipt.deliveryStatus === 'out_of_band') {
      this.deps.logger.add('info', `aaid: delivered ${extracted.admitted} claimed message(s) out-of-band on ${ctx.agentId} for ${ctx.sessionId}`)
      return 'out_of_band'
    }
    if (outcome.receipt.deliveryStatus === 'steered') {
      this.deps.logger.add('info', `aaid: steered ${extracted.admitted} claimed message(s) into active turn on ${ctx.agentId} for ${ctx.sessionId}`)
      return 'steered'
    }
    this.deps.logger.add('info', `aaid: sent ${extracted.admitted} claimed message(s) to ${ctx.agentId} for ${ctx.sessionId}`)
    return 'started'
  }
  /** Enqueue additional messages in a multi-message claim batch in strict order. */
  private async enqueueRemainingBatches(ctx: DriveContext, remaining: readonly PreparedInput['batches'][number][], aborted: Promise<void>): Promise<void> {
    for (const batch of remaining) {
      if (batch.text.trim().length === 0 && batch.images.length === 0 && batch.attachments.length === 0) continue
      const followUp = this.deps.adapter.send(ctx.agentId, batch.text, {
        activeTurnBehavior: 'queue',
        messageId: batch.messageId,
        ...(batch.images.length === 0 ? {} : { images: [...batch.images] }),
        ...(batch.attachments.length === 0 ? {} : { attachments: [...batch.attachments] }),
      })
      const outcome = await Promise.race([followUp.then(() => 'sent' as const), aborted.then(() => 'aborted' as const)])
      for (const id of batch.uploadedIds) ctx.pendingUploadIds.delete(id)
      if (outcome === 'aborted') {
        void followUp.catch(() => undefined)
        await this.settleInterrupted(ctx, 'The turn was interrupted.', true, true)
        throw abortError()
      }
    }
  }
  /** Push the latest provider usage to the browser projection (no-op before the first frame). */
  /**
   * ACP reports context occupancy out of band. Paseo can persist it on the
   * agent snapshot without putting it on the wire, so a turn's completion
   * reads the snapshot once and forwards any context window the live event
   * did not carry.
   */
  private async publishUsageFromSnapshot(ctx: DriveContext): Promise<void> {
    if (ctx.latestUsage?.contextWindowMaxTokens !== undefined) return
    try {
      const snapshot = await this.deps.adapter.agentControl(ctx.agentId)
      const usage = snapshot?.usage
      if (usage?.contextWindowMaxTokens === undefined) return
      ctx.latestUsage = { ...ctx.latestUsage, ...usage }
      this.publishUsage(ctx)
    } catch {
      // A best-effort enrichment: the turn itself already settled.
    }
  }

  private publishUsage(ctx: DriveContext): void {
    if (ctx.latestUsage === undefined && !ctx.latestMetrics?.length) return
    const raw = ctx.latestUsage ?? {}
    const usage = {
      ...(raw.inputTokens === undefined ? {} : { inputTokens: raw.inputTokens }),
      ...(raw.cachedInputTokens === undefined ? {} : { cachedInputTokens: raw.cachedInputTokens }),
      ...(raw.outputTokens === undefined ? {} : { outputTokens: raw.outputTokens }),
      ...(raw.totalCostUsd === undefined ? {} : { totalCostUsd: raw.totalCostUsd }),
      ...(raw.contextWindowMaxTokens === undefined ? {} : { contextWindowMaxTokens: raw.contextWindowMaxTokens }),
      ...(raw.contextWindowUsedTokens === undefined ? {} : { contextWindowUsedTokens: raw.contextWindowUsedTokens }),
      ...(ctx.latestMetrics === undefined ? {} : { metrics: ctx.latestMetrics }),
    }
    this.deps.onUsage?.(ctx.sessionId, usage)
  }

  /** Consume live events until terminal, timeout or abort. Only real progress extends the silence deadline. */
  private async runTurn(ctx: DriveContext): Promise<TurnDriveOutcome> {
    ctx.idleDeadlineAt = this.clock.now() + this.idleTimeoutMs
    try {
      for (;;) {
        const awaitingHuman = [...ctx.permissions.values()].some((entry) => !entry.responded)
        if (!awaitingHuman && ctx.wasAwaitingHuman) {
          // Resuming from human wait grants a fresh silence window.
          ctx.idleDeadlineAt = this.clock.now() + this.idleTimeoutMs
        }
        ctx.wasAwaitingHuman = awaitingHuman
        const remainingMs = awaitingHuman ? undefined : Math.max(0, ctx.idleDeadlineAt - this.clock.now())
        const outcome = await ctx.queue.next(remainingMs)
        switch (outcome.kind) {
          case 'event': {
            const handled = await this.handleEvent(ctx, outcome.event)
            if (handled === 'settled') {
              await this.recordDelivery(ctx, 'settled', ctx.sentMessageId)
              ctx.terminalPublished = true
              if (this.sessions.get(ctx.sessionId) === ctx.local) this.deps.onTurnState?.(ctx.sessionId, 'completed')
              return 'driven'
            }
            if (handled === 'unverified') {
              const message = '交付状态待核对'
              await this.recordDelivery(ctx, 'unverified', ctx.sentMessageId)
              ctx.terminalPublished = true
              if (this.sessions.get(ctx.sessionId) === ctx.local) {
                this.driving.delete(ctx.sessionId)
                this.deps.onTurnState?.(ctx.sessionId, 'failed', message)
              }
              throw harnessError(`Delivery status could not be verified: ${message}`, 'AAID_DELIVERY_UNVERIFIED')
            }
            if (handled === 'chain') {
              ctx.idleDeadlineAt = this.clock.now() + this.idleTimeoutMs
            }
            continue
          }
          case 'aborted':
            await this.settleInterrupted(ctx, 'The turn was interrupted.', true, true)
            await this.recordDelivery(ctx, 'canceled', ctx.sentMessageId)
            ctx.terminalPublished = true
            if (this.sessions.get(ctx.sessionId) === ctx.local) this.deps.onTurnState?.(ctx.sessionId, 'aborted')
            throw abortError()
          case 'timeout': {
            const message = `No Paseo event arrived within ${this.idleTimeoutMs} ms; the turn was canceled.`
            await this.settleInterrupted(ctx, 'The Paseo turn timed out.', true, true)
            await this.recordDelivery(ctx, 'failed', ctx.sentMessageId)
            ctx.terminalPublished = true
            if (this.sessions.get(ctx.sessionId) === ctx.local) this.deps.onTurnState?.(ctx.sessionId, 'failed', message)
            throw harnessError(message, 'AAID_TURN_TIMEOUT')
          }
          case 'failed': {
            if (outcome.unverified) {
              const message = outcome.message || '交付状态待核对'
              await this.recordDelivery(ctx, 'unverified', ctx.sentMessageId)
              ctx.terminalPublished = true
              if (this.sessions.get(ctx.sessionId) === ctx.local) {
                this.driving.delete(ctx.sessionId)
                this.deps.onTurnState?.(ctx.sessionId, 'failed', message)
              }
              throw harnessError(`Delivery status could not be verified: ${message}`, 'AAID_DELIVERY_UNVERIFIED')
            }
            const message = `The Paseo stream failed: ${outcome.message}`
            await this.settleInterrupted(ctx, outcome.message, true, true)
            await this.recordDelivery(ctx, 'failed', ctx.sentMessageId)
            ctx.terminalPublished = true
            if (this.sessions.get(ctx.sessionId) === ctx.local) this.deps.onTurnState?.(ctx.sessionId, 'failed', outcome.message)
            throw harnessError(message, 'AAID_STREAM_FAILED')
          }
          case 'closed': {
            const message = 'The Paseo stream closed before the turn settled.'
            await this.settleInterrupted(ctx, 'The Paseo stream closed.', false, true)
            await this.recordDelivery(ctx, 'failed', ctx.sentMessageId)
            ctx.terminalPublished = true
            if (this.sessions.get(ctx.sessionId) === ctx.local) this.deps.onTurnState?.(ctx.sessionId, 'failed', message)
            throw harnessError(message, 'AAID_STREAM_CLOSED')
          }
        }
      }
    } catch (error: unknown) {
      this.settleUnexpectedExit(ctx)
      throw error
    }
  }
  /** Handle one event and return an explicit disposition so stale frames never abort active turns. */
  private async handleEvent(ctx: DriveContext, event: PaseoStreamEvent): Promise<HandleEventOutcome> {
    switch (event.type) {
      case 'usage_updated': ctx.latestUsage = mergeUsage(ctx.latestUsage, event.usage); this.publishUsage(ctx); return 'continue'
      case 'timeline': {
        const item = timelineItemOf(event.item)
        if (item === undefined) { this.deps.logger.add('debug', `aaid: dropped malformed timeline item for ${ctx.sessionId}`); return 'continue' }
        if (item.kind === 'assistant_message' || item.kind === 'reasoning' || item.kind === 'tool_call' || item.kind === 'todo') {
          ctx.idleDeadlineAt = this.clock.now() + this.idleTimeoutMs
        }
        await this.handleTimeline(ctx, item, event.item)
        return 'continue'
      }
      case 'permission_requested': this.handlePermission(ctx, event.request); return 'continue'
      case 'permission_resolved': {
        const pending = ctx.permissions.get(event.requestId)
        if (pending !== undefined) {
          pending.responded = true
          ctx.permissions.delete(event.requestId)
          this.deps.interaction.resolveExternal?.(ctx.sessionId, event.requestId, {
            bindingGeneration: ctx.bindingGeneration,
            agentId: ctx.agentId,
          })
          ctx.idleDeadlineAt = this.clock.now() + this.idleTimeoutMs
        }
        return 'continue'
      }
      case 'turn_completed': {
        const ownership = await this.checkTerminalOwnership(ctx, event.turnId, 'turn_completed')
        if (ownership === 'ignored') return 'ignored'
        if (ownership === 'unverified') return 'unverified'
        // Keep `driving` and the timeline subscription alive when Paseo has
        // already claimed a queued follow-up or replacement turn; otherwise
        // that chained turn runs invisibly without reaching DSH's chat flow.
        const nextTurnPending = event.nextTurnPending === true
        if (!nextTurnPending && this.sessions.get(ctx.sessionId) === ctx.local) this.driving.delete(ctx.sessionId)
        ctx.latestUsage = mergeUsage(ctx.latestUsage, event.usage)
        ctx.latestMetrics = event.metrics?.map(metric => ({ label: metric.label, value: metric.value, ...(metric.tone === undefined ? {} : { tone: metric.tone }) }))
        this.publishUsage(ctx)
        await this.publishUsageFromSnapshot(ctx)
        const usage = toDshTokenUsage(ctx.latestUsage, ctx.binding.agentKind)
        this.settleOpenToolCalls(ctx)
        this.flushPendingSegments(ctx)
        const settlement = this.commitSegment(ctx, usage, { kind: 'stop' })
        if (settlement !== 'committed') {
          if (ctx.assistantMessages === 0) this.deps.logger.add('info', `aaid: turn completed with no visible output for ${ctx.sessionId}`)
          else if (usage !== undefined) this.deps.logger.add('info', `aaid: native usage dropped for ${ctx.sessionId}: the final step was a tool call (risk R3)`)
        }
        await this.denyPermissions(ctx, 'The turn ended before the request was answered.', false)
        const settledId = normalizeTurnId(event.turnId) ?? ctx.lastTurnId
        if (settledId !== undefined) ctx.settledTurnIds.add(scopedTurnKey(ctx.bindingGeneration, ctx.agentId, settledId))
        ctx.machine = transitionTurn(ctx.machine, {
          type: 'turn_completed',
          bindingGeneration: ctx.bindingGeneration,
          agentId: ctx.agentId,
          ...(settledId === undefined ? {} : { turnId: settledId }),
          nextTurnPending,
        }).state
        await this.recordBoundary(ctx, settledId)
        if (nextTurnPending) {
          ctx.latestUsage = undefined
          ctx.latestMetrics = undefined
          ctx.assistantMessages = 0
          ctx.lastTurnId = undefined
          ctx.lastPaseoMessageId = undefined
          ctx.sentMessageId = undefined
          ctx.pendingSegments.length = 0
          this.deps.logger.add('debug', `aaid: keeping subscription open for chained next turn on ${ctx.sessionId}`)
          return 'chain'
        }
        return 'settled'
      }
      case 'turn_failed': {
        const failedTurnId = normalizeTurnId((event as { turnId?: unknown }).turnId)
        const ownership = await this.checkTerminalOwnership(ctx, failedTurnId, 'turn_failed')
        if (ownership === 'ignored') return 'ignored'
        if (ownership === 'unverified') return 'unverified'
        if (failedTurnId !== undefined) ctx.settledTurnIds.add(scopedTurnKey(ctx.bindingGeneration, ctx.agentId, failedTurnId))
        const message = event.error.length > 0 ? event.error : 'the Paseo turn failed'
        await this.settleInterrupted(ctx, message, false, true)
        ctx.terminalPublished = true
        if (this.sessions.get(ctx.sessionId) === ctx.local) this.deps.onTurnState?.(ctx.sessionId, 'failed', message)
        throw harnessError(`The Paseo agent failed: ${message}`, 'AAID_TURN_FAILED')
      }
      case 'turn_canceled': {
        const canceledTurnId = normalizeTurnId((event as { turnId?: unknown }).turnId)
        const ownership = await this.checkTerminalOwnership(ctx, canceledTurnId, 'turn_canceled')
        if (ownership === 'ignored') return 'ignored'
        if (ownership === 'unverified') return 'unverified'
        if (canceledTurnId !== undefined) ctx.settledTurnIds.add(scopedTurnKey(ctx.bindingGeneration, ctx.agentId, canceledTurnId))
        const reason = event.reason.length > 0 ? event.reason : 'the Paseo turn was canceled'
        if (event.nextTurnPending === true) {
          await this.settleInterrupted(ctx, reason, false, false)
          // Restore `driving` so subsequent steer/queue stays routed while the
          // promoted replacement turn streams on this subscription.
          if (this.sessions.get(ctx.sessionId) === ctx.local) this.driving.add(ctx.sessionId)
          ctx.latestUsage = undefined
          ctx.latestMetrics = undefined
          ctx.assistantMessages = 0
          ctx.lastTurnId = undefined
          ctx.lastPaseoMessageId = undefined
          ctx.sentMessageId = undefined
          ctx.pendingSegments.length = 0
          this.deps.logger.add('debug', `aaid: keeping subscription open for replacement turn after cancel on ${ctx.sessionId}`)
          return 'chain'
        }
        await this.settleInterrupted(ctx, reason, false, true)
        ctx.terminalPublished = true
        if (this.sessions.get(ctx.sessionId) === ctx.local) this.deps.onTurnState?.(ctx.sessionId, 'aborted')
        throw new DOMException(reason, 'AbortError')
      }
      case 'turn_started':
        ctx.lastTurnId = normalizeTurnId(event.turnId) ?? ctx.lastTurnId
        ctx.machine = transitionTurn(ctx.machine, {
          type: 'turn_started',
          ...(ctx.lastTurnId === undefined ? {} : { turnId: ctx.lastTurnId }),
        }).state
        ctx.idleDeadlineAt = this.clock.now() + this.idleTimeoutMs
        return 'continue'
      case 'thread_started': case 'mode_changed': case 'model_changed':
      case 'thinking_option_changed': case 'attention_required': return 'continue'
    }
  }
  /** Validate terminal-frame ownership within `(bindingGeneration, agentId)`. */
  private async checkTerminalOwnership(ctx: DriveContext, rawTurnId: string | undefined, eventType: string): Promise<'accept' | 'ignored' | 'unverified'> {
    const turnId = normalizeTurnId(rawTurnId)
    if (turnId === undefined) return 'accept'
    const key = scopedTurnKey(ctx.bindingGeneration, ctx.agentId, turnId)
    const current = this.deps.bindings.get(ctx.sessionId)
    const matchesDurable = current?.lastSettledTurnId === turnId
      && (current.bindingGeneration ?? 0) === ctx.bindingGeneration
      && (current.lastSettledAgentId === undefined || current.lastSettledAgentId === null || current.lastSettledAgentId === ctx.agentId)
    if (ctx.settledTurnIds.has(key) || matchesDurable) {
      this.deps.logger.add('debug', `aaid: ignored duplicate ${eventType} ${turnId} for ${ctx.sessionId}`)
      return 'ignored'
    }
    if (ctx.lastTurnId !== undefined && ctx.lastTurnId !== turnId) {
      // Mismatched turn id cannot be proved stale from local state alone; ask the core before settling.
      const snapshot = await this.deps.adapter.agentControl(ctx.agentId).catch(() => undefined)
      if (snapshot?.status === 'running') {
        this.deps.logger.add('warn', `aaid: ignored mismatched ${eventType} ${turnId} while active turn ${ctx.lastTurnId} is still running on ${ctx.sessionId}`)
        return 'ignored'
      }
      this.deps.logger.add('warn', `aaid: unverified ${eventType} ${turnId} (expected ${ctx.lastTurnId}) for ${ctx.sessionId}`)
      return 'unverified'
    }
    return 'accept'
  }
  /** Fold one normalized timeline entry into DSH events. */
  private async handleTimeline(ctx: DriveContext, item: NonNullable<ReturnType<typeof timelineItemOf>>, raw: unknown): Promise<void> {
    switch (item.kind) {
      case 'assistant_message':
        if (item.text.length > 0) {
          if (ctx.openToolCalls.size > 0) this.bufferSegment(ctx, 'text', item.text)
          else ctx.emitter.pushText(item.text)
        }
        if (item.messageId !== undefined && item.messageId.length > 0) ctx.lastPaseoMessageId = item.messageId
        return
      case 'reasoning':
        if (item.text.length > 0) {
          if (ctx.openToolCalls.size > 0) this.bufferSegment(ctx, 'reasoning', item.text)
          else ctx.emitter.pushReasoning(item.text)
        }
        return
      case 'tool_call': {
        this.deps.logger.add('debug', `aaid: tool_call ${item.callId} ${item.name} status=${item.status} detail=${item.detail.kind}`)
        const call: ToolCallTimelineItem = item.status === 'failed' && isRecord(raw) && raw['error'] !== undefined ? { ...item, error: raw['error'] } : item
        this.handleToolCall(ctx, call); return
      }
      case 'todo': {
        const todos = todoItemsOf(item.items)
        const signature = JSON.stringify(todos)
        if (todos.length === 0) {
          // Explicit empty list replaces a non-empty checklist; ignore when already empty/unset.
          if (ctx.lastTodoSignature === undefined || ctx.lastTodoSignature === '[]') return
          ctx.lastTodoSignature = '[]'
          ctx.session.append('todo/write', todoWritePayload([]))
          await this.deps.bindings.setLastTodos(ctx.sessionId, [])
          this.deps.onTodos?.(ctx.sessionId, [])
          this.deps.logger.add('debug', `aaid: cleared todo/write for ${ctx.sessionId}`)
          return
        }
        if (signature === ctx.lastTodoSignature) return
        ctx.lastTodoSignature = signature
        ctx.session.append('todo/write', todoWritePayload(todos)); await this.deps.bindings.setLastTodos(ctx.sessionId, todos)
        this.deps.onTodos?.(ctx.sessionId, todos)
        this.deps.logger.add('debug', `aaid: todo/write ${todos.length} row(s) for ${ctx.sessionId}`); return
      }
      case 'compaction': this.handleCompaction(ctx, item.status); return
      case 'notification':
        this.deps.logger.add(item.level === 'error' ? 'error' : item.level === 'warning' ? 'warn' : 'info', `aaid: Paseo notification for ${ctx.sessionId}: ${item.message}`); return
      case 'error':
        // No standard notice Session event exists, so an error is logged, never invented.
        this.deps.logger.add('error', `aaid: Paseo timeline error for ${ctx.sessionId}: ${item.message}`); return
      case 'provider_switch': this.deps.logger.add('info', `aaid: provider switched to ${item.toProvider} for ${ctx.sessionId}`); return
      case 'plugin': case 'user_message': return
    }
  }
  /** Announce and settle one tool call; keep the tool step open until all open calls settle. */
  private handleToolCall(ctx: DriveContext, item: ToolCallTimelineItem): void {
    if (ctx.settledCalls.has(item.callId)) return
    if (item.status === 'running') { if (!ctx.openToolCalls.has(item.callId)) this.announceToolCall(ctx, item); return }
    if (!ctx.openToolCalls.has(item.callId)) this.announceToolCall(ctx, item)
    const open = ctx.openToolCalls.get(item.callId)
    if (open === undefined) return
    open.item = item
    const event = createToolResultEvent(open.item, ctx.turn, open.step)
    ctx.session.append('tool/result', event.data, event.options)
    ctx.settledCalls.add(item.callId)
    ctx.openToolCalls.delete(item.callId)
    if (ctx.openToolCalls.size === 0) {
      if (ctx.emitter.stepOpen && !ctx.emitter.attemptOpen) ctx.emitter.closeStep()
      this.flushPendingSegments(ctx)
    }
  }
  /** Commit open text, then open or reuse a pure tool step holding tool-call blocks and `tool/call`. */
  private announceToolCall(ctx: DriveContext, item: ToolCallTimelineItem): void {
    // Keep text/reasoning in its own closed step so a pure tool step never
    // overwrites a visible `assistant-step` node, and keep the tool step open
    // while concurrent calls remain unresolved so `step/end` follows every `tool/result`.
    if (ctx.openToolCalls.size === 0) {
      if (ctx.emitter.attemptOpen) this.commitSegment(ctx, ZERO_USAGE, { kind: 'tool-calls' })
      else if (ctx.emitter.stepOpen) ctx.emitter.closeStep()
    }
    const [block] = toolCallContent(item)
    if (block === undefined) throw harnessError('tool-mapper produced no tool-call block', 'AAID_TOOL_BLOCK_MISSING')
    const { step } = ctx.emitter.emitToolCall(block, { usage: ZERO_USAGE })
    ctx.assistantMessages += 1
    this.deps.logger.add('debug', `aaid: tool/call ${block.id} name=${block.name} step=${String(step)}`)
    ctx.session.append('tool/call', { turn: ctx.turn, step, callId: block.id, name: block.name, arguments: block.arguments })
    ctx.openToolCalls.set(item.callId, { item, step })
  }
  /** Commit an open segment with usage/finish and close its step. */
  private commitSegment(ctx: DriveContext, usage: TokenUsage | undefined, finish: { kind: 'stop' | 'tool-calls' }): 'committed' | 'attempt' | 'noop' {
    if (!ctx.emitter.attemptOpen) { if (ctx.emitter.stepOpen) ctx.emitter.closeStep(); return 'noop' }
    const result = ctx.emitter.commit({ ...(usage === undefined ? {} : { usage }), finish })
    if (result.kind === 'committed') ctx.assistantMessages += 1
    ctx.emitter.closeStep(); return result.kind
  }
  /** Register one permission request; the bridge serializes asks per Session. */
  private handlePermission(ctx: DriveContext, raw: unknown): void {
    const request = permissionRequestOf(raw)
    if (request === undefined) { this.deps.logger.add('warn', `aaid: dropped a malformed permission request for ${ctx.sessionId}`); return }
    if (ctx.permissions.has(request.id)) return
    const entry: PendingPermission = { request, responded: false }
    ctx.permissions.set(request.id, entry)
    const task = this.respondPermission(ctx, entry)
    ctx.permissionTasks.add(task); void task.finally(() => { ctx.permissionTasks.delete(task) })
  }
  /** Ask the human through the bridge and forward the answer exactly once. */
  private async respondPermission(ctx: DriveContext, entry: PendingPermission): Promise<void> {
    try {
      const response: PaseoPermissionResponse = await this.deps.interaction.handleRequest(
        ctx.sessionId,
        entry.request,
        ctx.agent,
        ctx.signal,
        { bindingGeneration: ctx.bindingGeneration, agentId: ctx.agentId },
      )
      if (entry.responded || this.sessions.get(ctx.sessionId) !== ctx.local) return
      entry.responded = true
      await this.deps.adapter.respondToPermission(ctx.agentId, entry.request.id, response)
    } catch (error: unknown) {
      this.deps.logger.add('warn', `aaid: permission ${entry.request.id} failed: ${errorMessage(error)}`)
    } finally {
      if (ctx.permissions.get(entry.request.id) === entry) ctx.permissions.delete(entry.request.id)
    }
  }
  /** Deny every unanswered request, cancel queued asks, then join their tasks. */
  private async denyPermissions(ctx: DriveContext, reason: string, interrupt: boolean): Promise<void> {
    for (const entry of ctx.permissions.values()) {
      if (entry.responded) continue
      entry.responded = true
      try { await this.deps.adapter.respondToPermission(ctx.agentId, entry.request.id, { behavior: 'deny', message: reason, interrupt }) } catch (error: unknown) {
        this.deps.logger.add('debug', `aaid: could not deny permission ${entry.request.id}: ${errorMessage(error)}`)
      }
    }
    ctx.permissions.clear(); this.deps.interaction.cancel(ctx.sessionId, reason)
    if (ctx.permissionTasks.size > 0) await Promise.allSettled([...ctx.permissionTasks])
  }
  /** Settle dangling calls in the open tool step, flush deferred text/reasoning, abort emitter, and close step. */
  private async settleInterrupted(ctx: DriveContext, reason: string, cancelAgent: boolean, interrupt: boolean): Promise<void> {
    if (this.sessions.get(ctx.sessionId) === ctx.local) this.driving.delete(ctx.sessionId)
    await this.denyPermissions(ctx, reason, interrupt)
    if (cancelAgent && !ctx.cancelSentToCore) {
      ctx.cancelSentToCore = true
      try { await this.deps.adapter.cancel(ctx.agentId) } catch (error: unknown) {
        this.deps.logger.add('debug', `aaid: cancel ${ctx.agentId} failed: ${errorMessage(error)}`)
      }
    }
    if (ctx.openToolCalls.size > 0) {
      this.settleOpenToolCalls(ctx)
      this.flushPendingSegments(ctx)
    }
    const aborted = ctx.emitter.abort()
    if (aborted.kind === 'interrupted') ctx.assistantMessages += 1
    try { ctx.emitter.closeStep() } catch (error: unknown) { this.deps.logger.add('debug', `aaid: closeStep after interrupt failed: ${errorMessage(error)}`) }
  }
  /** Buffer text/reasoning arriving while a pure tool step is open so it never overwrites or shares that step. */
  private bufferSegment(ctx: DriveContext, kind: 'text' | 'reasoning', text: string): void {
    const last = ctx.pendingSegments.at(-1)
    if (last !== undefined && last.kind === kind) { last.text += text; return }
    ctx.pendingSegments.push({ kind, text })
  }
  /** Replay buffered text/reasoning into a fresh step once the open tool step has closed. */
  private flushPendingSegments(ctx: DriveContext): void {
    if (ctx.openToolCalls.size > 0 || ctx.pendingSegments.length === 0) return
    const segments = ctx.pendingSegments.splice(0)
    for (const segment of segments) {
      if (segment.kind === 'text') ctx.emitter.pushText(segment.text)
      else ctx.emitter.pushReasoning(segment.text)
    }
  }
  /** Settle every open tool call inside its open step, then close that pure tool step. */
  private settleOpenToolCalls(ctx: DriveContext): void {
    for (const [callId, open] of [...ctx.openToolCalls]) {
      try {
        // A still-running item maps through `mapToolResult(item, 'aborted')` inside this factory.
        const event = createToolResultEvent(open.item, ctx.turn, open.step)
        ctx.session.append('tool/result', event.data, event.options); ctx.settledCalls.add(callId)
      } catch (error: unknown) { this.deps.logger.add('warn', `aaid: could not settle tool ${callId}: ${errorMessage(error)}`) }
      ctx.openToolCalls.delete(callId)
    }
    if (ctx.emitter.stepOpen && !ctx.emitter.attemptOpen) {
      try { ctx.emitter.closeStep() } catch (error: unknown) { this.deps.logger.add('debug', `aaid: closeStep after settling tools failed: ${errorMessage(error)}`) }
    }
  }
  /** Best-effort cleanup when `runTurn` throws unexpectedly so no open step or tool call leaks to `turn/end`. */
  private settleUnexpectedExit(ctx: DriveContext): void {
    if (ctx.openToolCalls.size === 0 && !ctx.emitter.stepOpen && ctx.pendingSegments.length === 0) return
    ctx.pendingSegments.length = 0
    this.settleOpenToolCalls(ctx)
    if (ctx.emitter.attemptOpen) ctx.emitter.abort()
    if (ctx.emitter.stepOpen) {
      try { ctx.emitter.closeStep() } catch (error: unknown) { this.deps.logger.add('debug', `aaid: closeStep after unexpected exit failed: ${errorMessage(error)}`) }
    }
  }
  /** External compaction does not shadow DSH's surface, so log it without writing invalid compaction/* events. */
  private handleCompaction(ctx: DriveContext, status: 'loading' | 'completed'): void {
    this.deps.logger.add('info', `aaid: Paseo compaction ${status} for ${ctx.sessionId}`)
  }
  /** Replay an unfinished persisted todo list once at the start of this turn. */
  private async replayTodos(ctx: DriveContext): Promise<void> {
    const saved = ctx.binding.lastTodos
    if (saved === null || saved.length === 0) return
    const todos: TodoItem[] = []
    for (const row of saved) {
      if (!isRecord(row)) continue
      const content = stringField(row, 'content'), status = stringField(row, 'status')
      if (content === undefined || content.trim() === '') continue
      if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') continue
      todos.push({ content, status })
    }
    if (todos.length === 0 || todos.every((todo) => todo.status === 'completed')) return
    ctx.lastTodoSignature = JSON.stringify(todos)
    ctx.session.append('todo/write', todoWritePayload(todos))
    this.deps.onTodos?.(ctx.sessionId, todos)
    this.deps.logger.add('debug', `aaid: replayed ${todos.length} unfinished todo row(s) for ${ctx.sessionId}`)
  }
  /** Persist the DSH turn → Paseo message boundary when the provider reported one. */
  private async recordBoundary(ctx: DriveContext, turnId?: string): Promise<void> {
    const settledTurn = turnId ?? ctx.lastTurnId ?? null
    await this.deps.bindings.setLastSettledTurn(ctx.sessionId, settledTurn)
    if (settledTurn !== null) {
      await this.deps.bindings.patch(ctx.sessionId, {
        lastSettledAgentId: ctx.agentId,
        bindingGeneration: ctx.bindingGeneration,
      }).catch(() => undefined)
    }
    const paseoMessageId = ctx.lastPaseoMessageId ?? ctx.sentMessageId
    if (paseoMessageId === undefined || paseoMessageId.length === 0) return
    await this.deps.bindings.appendTurnBoundary(ctx.sessionId, {
      dshTurn: ctx.turn, turnEndSeq: ctx.session.seq, paseoMessageId, boundaryCursor: paseoMessageId,
    })
  }
  /** Shared steer/queue forwarding using the same input/attachment pipeline; no DSH user/message is appended. */
  private async forward(sessionId: string, message: string | UserMessage, behavior: 'steer' | 'queue', _agent?: Agent): Promise<void> {
    const agentId = this.deps.bindings.get(sessionId)?.paseoAgentId
    if (agentId === null || agentId === undefined || agentId.length === 0) throw harnessError(`The Session ${sessionId} has no live Paseo agent; ${behavior} was not sent.`, 'AAID_AGENT_MISSING')
    if (!this.driving.has(sessionId)) throw harnessError(`No active AAID turn owns ${sessionId}; ${behavior} was not sent.`, 'AAID_TURN_NOT_DRIVING')
    const messageId = typeof message === 'string' ? undefined : String(message.id)
    let text: string
    let images: NonNullable<PaseoSendOptions['images']> = []
    let attachments: NonNullable<PaseoSendOptions['attachments']> = []
    let uploadedIds: readonly string[] = []
    if (typeof message === 'string') {
      text = message
    } else {
      const reader = this.deps.attachments ?? (this.deps.ctx as unknown as { attachments?: TurnAttachmentReader }).attachments
      const extracted = await prepareTurnInput([message], {
        sessionId,
        signal: new AbortController().signal,
        ...(reader === undefined ? {} : { reader }),
        uploader: this.deps.adapter,
        ...(this.deps.config.maxImageBytes === undefined ? {} : { maxImageBytes: this.deps.config.maxImageBytes }),
        onDebug: (msg) => this.deps.logger.add('debug', msg),
        onWarn: (msg) => this.deps.logger.add('warn', msg),
      })
      if (extracted.hasUnverifiedSource) {
        throw harnessError(`The ${behavior} message source for ${sessionId} could not be verified.`, 'AAID_SOURCE_UNVERIFIED')
      }
      if (extracted.failures.length > 0) {
        throw harnessError(`Attachments could not be delivered: ${formatAttachmentFailures(extracted.failures)}`, 'AAID_ATTACHMENT_FAILED')
      }
      text = extracted.text
      images = [...extracted.images]
      attachments = [...extracted.attachments]
      uploadedIds = extracted.uploadedIds
    }
    if (text.trim() === '' && images.length === 0 && attachments.length === 0) {
      await releasePreparedUploads(this.deps.adapter, uploadedIds, (msg) => this.deps.logger.add('warn', msg))
      throw harnessError(`The ${behavior} message for ${sessionId} has no content to forward.`, 'AAID_FORWARD_EMPTY')
    }
    // 0.22 providers that cannot steer would cancel and replace the running
    // turn on `steer`, losing the user's current work. Gate on the live
    // capability and degrade to a queue instead of guessing.
    const resolved = behavior === 'steer' ? await this.steerOrQueue(agentId) : 'queue'
    try {
      await this.deps.adapter.send(agentId, text, {
        activeTurnBehavior: resolved,
        ...(messageId === undefined ? {} : { messageId }),
        ...(images.length === 0 ? {} : { images }),
        ...(attachments.length === 0 ? {} : { attachments }),
      })
    } catch (error: unknown) {
      await releasePreparedUploads(this.deps.adapter, uploadedIds, (msg) => this.deps.logger.add('warn', msg))
      throw error
    }
  }
  /** `steer` only when the provider advertises it; otherwise a safe queue. */
  private async steerOrQueue(agentId: string): Promise<'steer' | 'queue'> {
    try {
      const snapshot = await this.deps.adapter.agentControl(agentId)
      return snapshot?.capabilities.supportsActiveTurnSteering === true ? 'steer' : 'queue'
    } catch (error: unknown) {
      this.deps.logger.add('debug', `aaid: steering capability probe failed for ${agentId}; queueing: ${errorMessage(error)}`)
      return 'queue'
    }
  }
}
/** Map Paseo plan rows to DSH's exact `TodoItem` ({content,status}; no activeForm field). */
function todoItemsOf(items: readonly PaseoTaskItem[]): TodoItem[] {
  const todos: TodoItem[] = []
  for (const item of items) {
    const content = (item.activeForm ?? item.text ?? '').trim(); if (content === '') continue
    const status = item.status === 'pending' || item.status === 'in_progress' || item.status === 'completed' ? item.status : item.completed ? 'completed' : 'pending'
    todos.push({ content, status })
  }
  return todos
}
/** Subscribe to one live handle, separating control frames from stream events, with idempotent release. */
function subscribeHandle(handle: EmbeddedAgentHandle, onEvent: (event: PaseoStreamEvent) => void, onControl: (type: string, detail: string | undefined) => void): HandleSubscription {
  const subscription = handle.timeline.subscribe((frame) => {
    const event: unknown = frame.event
    if (!isRecord(event)) return
    const type = stringField(event, 'type'); if (type === undefined) return
    if (type === 'replacement' || type === 'rewind' || type === 'subscription_restored' || type === 'error') { onControl(type, stringField(event, 'error')); return }
    onEvent(event as unknown as PaseoStreamEvent)
  })
  let released = false
  return {
    ready: subscription.ready,
    release: () => {
      if (released) return
      released = true
      try { void Promise.resolve(subscription.release()).catch(() => undefined) } catch { /* release must be idempotent and non-throwing */ }
    },
  }
}
/** True when `error` represents cancellation/abort rather than a hard failure. */
function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError'
}
/** Abort check usable inside loops without narrowing the signal. */
function throwIfAborted(signal: AbortSignal): void { if (signal.aborted) throw abortError() }
/** The AbortError shape the loop expects for a canceled turn. */
function abortError(): DOMException { return new DOMException('The turn was aborted.', 'AbortError') }
/** One stable HarnessError with an optional cause. */
function harnessError(message: string, code: string, cause?: unknown): HarnessError { return new HarnessError(message, code, cause instanceof Error ? { cause } : undefined) }
/** One-line description of an unknown failure. */
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error) }

/** Terminal usage may supply just token totals, after a separate context-window update. */
function mergeUsage(previous: PaseoUsage | undefined, value: unknown): PaseoUsage | undefined {
  const update = usageOf(value)
  return update ? { ...previous, ...update } : previous
}
