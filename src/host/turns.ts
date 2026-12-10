/**
 * The bridge's state machine: one DSH Session ↔ one external agent process.
 *
 * A DSH step and a Paseo turn are not the same unit. The external agent runs a
 * whole turn in its own process and emits a timeline; DSH runs one model call
 * per step and only continues a turn after a tool result. This module owns the
 * translation in both directions:
 *
 * * `startTurn()` sends a newly written user message to the external agent;
 * * `pump()` consumes the agent's live timeline and yields `StreamChunk`s until
 *   the next **boundary**, which is either a complete tool call (DSH must
 *   execute it before the turn continues) or the end of the external turn;
 * * the synthetic tool executor resolves each call from the same queue, so a
 *   tool call DSH executes here has already happened out there — it is never
 *   re-run.
 *
 * Everything the browser needs beyond native chat rows (plan, notices, binding)
 * is published as a durable plugin record on the DSH Session, so a reload
 * replays the same history.
 *
 * @module all-agents-in-dsh/host/turns
 */

import type { ContentBlock, GenerateOptions, Message, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import type { PaseoAgentHandle } from '@getpaseo/client'
import type { AgentMetric } from '@getpaseo/protocol/agent-types'
import type { AaidTurnBoundaryView, AaidTurnMetricView } from '../shared/control.js'
import type { AaidAgentBinding, AaidNoticeKind, AaidNoticeLevel, AaidPlanItem } from '../shared/events.js'
import { AAID_TOOL_NAMES, type AaidToolMeta } from '../shared/tools.js'
import type { DiagnosticLog } from './log.js'
import type {
  PaseoPermissionRequest,
  PaseoPermissionResponse,
  PaseoStreamEvent,
  PaseoSubagentDescriptor,
  PaseoSendOptions,
  PaseoTaskItem,
  PaseoTimelineItem,
  PaseoUsage,
} from './paseo/model.js'
import type { PaseoLink, PaseoSubscription } from './paseo/link.js'
import type { PaseoPromptAttachments } from './prompt-capture.js'
import { translateNotification, translatePlan, translateToolCall, type TranslatedToolCall } from './translate.js'

/** How long a step waits for a second parallel tool call before ending on the first. */
const TOOL_GROUP_GRACE_MS = 60

/** How long the queue waits for the next displayed item before considering the turn stalled. */
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1_000

/** Whether one optional abort signal has fired (kept out of narrowable expressions). */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/** A completed external tool call, ready to be handed to DSH. */
export interface ToolOutcome {
  readonly content: ContentBlock[]
  readonly isError: boolean
  readonly meta: AaidToolMeta
}

/**
 * One buffered step event.
 *
 * Exported with {@link EventQueue} because the ordering, timeout and
 * cancellation rules below are where a subtle bug reads to the user as "the
 * agent stopped responding", so they are covered by direct unit tests.
 */
export type QueueItem =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string }
  | { readonly kind: 'tool'; readonly call: TranslatedToolCall }
  | { readonly kind: 'turn-end'; readonly usage?: PaseoUsage; readonly stop?: 'max-tokens' }
  | { readonly kind: 'turn-failed'; readonly message: string }
  | { readonly kind: 'turn-canceled'; readonly reason: string }
  | { readonly kind: 'closed' }

/** The services a turn needs from the Host, injected so turns stay testable. */
export interface TurnEnvironment {
  readonly link: PaseoLink
  readonly log: DiagnosticLog
  /** Durability sink: writes plugin records and answers "what did this Session bind to". */
  readonly sink: TurnSink
  /** Human-in-the-loop gate for external permission requests. */
  readonly gate: PermissionGate
  /** Native Session structures (checklist, sub-agent catalog) this bridge writes. */
  readonly structures: TurnStructures
  /** Live settings, re-read per step so a settings edit applies to the next turn. */
  settings(): TurnSettings
  /**
   * Prompt attachments resolved for the step that is starting, or undefined when
   * that step carries none. Read synchronously at the send site: the adapter
   * resolved and uploaded them before the step began.
   */
  readonly outbound?: (sessionId: string) => PaseoPromptAttachments | undefined
}

/**
 * The native Session structures this bridge writes.
 *
 * Declared here as a port rather than imported: the turn pump decides *when* a
 * structure changed (a plan arrived, a turn ended, a step began) and the writer
 * decides *what the log says about it*. Keeping the port structural also keeps the
 * pump free of the `todo/write` and `subagent/catalog` payload shapes, which are the
 * parts that track the installed DSH.
 */
export interface TurnStructures {
  /** Record the external agent's plan as the Session's native TODO checklist. */
  publishTodos(sessionId: string, items: readonly PaseoTaskItem[]): boolean
  /** Re-append the last known checklist, because a DSH turn clears it. */
  reassertTodos(sessionId: string): boolean
  /** Append catalog entries for provider sub-agents not mirrored yet. */
  mirrorSubagents(sessionId: string, descriptors: readonly PaseoSubagentDescriptor[], mirrored: Set<string>): number
  /** Drop the cached structures of a conversation that closed. */
  forget(sessionId: string): void
}

/** Settings a running turn reads. */
export interface TurnSettings {
  readonly defaultModes: Readonly<Record<string, string>>
  readonly turnIdleTimeoutMs: number
  readonly showPlan: boolean
  readonly showNotices: boolean
}

/** The part of the Host that owns Session durability. */
export interface TurnSink {
  /** Latest binding record this Session wrote, if any. */
  lastBinding(sessionId: string): AaidAgentBinding | undefined
  /** Append the binding record. */
  publishBinding(sessionId: string, phase: 'opened' | 'changed' | 'closed', binding?: AaidAgentBinding): void
  /** Append a plan snapshot. */
  publishPlan(sessionId: string, items: readonly AaidPlanItem[], paseoAgentId?: string): void
  /** Append one notice. */
  publishNotice(sessionId: string, level: AaidNoticeLevel, kind: AaidNoticeKind, message: string): void
  /**
   * Record the last finished turn's usage for the native footer.
   *
   * Not a Session event: the control plane owns this projection, so it disappears
   * with the Session instead of being folded into its durable log.
   */
  setUsage(sessionId: string, usage: PaseoUsage | undefined): void
  /** Record the provider's metric rows for the native footer. */
  setMetrics(sessionId: string, rows: readonly AaidTurnMetricView[]): void
  /** Record the provider-side cut points a rewind or fork may target. */
  setTurnBoundaries(sessionId: string, rows: readonly AaidTurnBoundaryView[]): void
  /** Append one turn summary. */
  publishTurn(sessionId: string, record: {
    turnId?: string
    inputTokens?: number
    cachedInputTokens?: number
    outputTokens?: number
    totalCostUsd?: number
    outcome: 'completed' | 'canceled' | 'failed'
  }): void
  /** Tell the browser views this Session's projected state changed. */
  sessionChanged(sessionId: string): void
}

/** One permission decision point. */
export interface PermissionGate {
  /**
   * Ask the human to settle one external permission request.
   *
   * @param sessionId - DSH Session that owns the external agent.
   * @param request - the external request.
   * @param signal - turn cancellation.
   * @returns the response to send back; never throws.
   */
  ask(sessionId: string, request: PaseoPermissionRequest, signal?: AbortSignal): Promise<PaseoPermissionResponse>
}

/**
 * A queued event plus the one consumer that may be waiting for it.
 *
 * Items are always buffered and waiters are only *woken*, never handed an item.
 * Handing an item straight to the oldest waiter loses it as soon as that waiter
 * belongs to a step DSH already stopped consuming at a finish chunk — and worse, the
 * stale waiter keeps its stall timer, so the loss surfaces in a later step as "the
 * external agent stopped responding". Buffering also keeps events that arrive between
 * two steps (an agent that answers while DSH executes a tool) instead of dropping
 * them.
 */
/** One registered consumer: woken by a push, released when the step ends. */
interface QueueWaiter {
  /** The step that registered this waiter; only the live step is woken. */
  readonly step: number
  readonly wake: () => void
  readonly release: () => void
  readonly fail: (message: string) => void
}

export class EventQueue {
  private readonly items: QueueItem[] = []
  private readonly waiters: QueueWaiter[] = []
  private closed = false
  /**
   * The step that is allowed to consume.
   *
   * DSH stops reading a step's chunks at a finish chunk, and the generator may be
   * left suspended inside `next()`; that consumer belongs to a step that is over. A
   * new step bumps the number, and only the waiter carrying the current number is
   * ever woken, so an abandoned consumer can neither take an event nor keep a stall
   * timer alive.
   */
  private liveStep = 0

  push(item: QueueItem): void {
    if (this.closed) return
    this.items.push(item)
    this.wake()
  }

  /** Take one already-queued item without waiting. */
  tryTake(): QueueItem | undefined {
    return this.items.shift()
  }

  /** Put one item back at the head, preserving order after a speculative read. */
  unshift(item: QueueItem): void {
    if (this.closed) return
    this.items.unshift(item)
    this.wake()
  }

  /**
   * Wait for the next item.
   *
   * @param signal - turn cancellation.
   * @param timeoutMs - stall guard.
   * @param graceMs - extra time to wait when the queue is empty right after a tool call.
   * @returns the next item; `closed` when the session released the queue.
   */
  next(signal: AbortSignal | undefined, timeoutMs: number, graceMs = 0): Promise<QueueItem> {
    const immediate = this.items.shift()
    if (immediate !== undefined) return Promise.resolve(immediate)
    if (this.closed) return Promise.resolve({ kind: 'closed' })
    return new Promise((resolve) => {
      let settled = false
      const finish = (item: QueueItem): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        if (graceTimer !== undefined) clearTimeout(graceTimer)
        signal?.removeEventListener('abort', onAbort)
        const index = this.waiters.indexOf(waiter)
        if (index >= 0) this.waiters.splice(index, 1)
        resolve(item)
      }
      // A push only wakes this consumer; the item stays buffered until this closure
      // takes it, so a stale consumer can never swallow somebody else's event.
      const waiter: QueueWaiter = {
        step: this.liveStep,
        wake: () => {
          const item = this.items.shift()
          if (item !== undefined) finish(item)
        },
        release: () => finish({ kind: 'closed' }),
        fail: (message: string) => finish({ kind: 'turn-failed', message }),
      }
      const onAbort = (): void => finish({ kind: 'closed' })
      // A grace read ("is another tool call coming?") is not a stall guard: arming
      // both made the stall timer win the race with the grace timer, so the caller
      // got `turn-failed` where it asked for `closed` — one tool call was enough to
      // end the turn with "the external agent stopped responding".
      const timer = graceMs > 0
        ? undefined
        : setTimeout(() => finish({
            kind: 'turn-failed',
            message: `the external agent stopped responding (no event for ${Math.round(timeoutMs / 1000)}s; queued=${this.items.length})`,
          }), timeoutMs)
      timer?.unref?.()
      const graceTimer = graceMs <= 0
        ? undefined
        : setTimeout(() => finish({ kind: 'closed' }), graceMs)
      graceTimer?.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  /**
   * Release every registered waiter as `closed`, without failing the turn.
   *
   * A waiter outlives its step whenever DSH stops consuming the generator at a
   * finish chunk. Because waiters only wake (they never own an item), a leftover is
   * harmless for delivery — but its stall timer would still fire into a promise
   * nobody reads and its abort listener would linger, so each step starts and ends
   * from a clean list.
   *
   * @returns how many waiters were released.
   */
  abandonWaiters(): number {
    const waiters = this.waiters.splice(0, this.waiters.length)
    for (const waiter of waiters) waiter.release()
    return waiters.length
  }

  /** How many consumers are currently waiting (diagnostics only). */
  waiterCount(): number {
    return this.waiters.length
  }

  /** Deliver a synthetic failure to the consumer and to whoever comes next. */
  failAll(message: string): void {
    if (this.closed) return
    for (const waiter of this.waiters.splice(0, this.waiters.length)) waiter.fail(message)
    this.items.push({ kind: 'turn-failed', message })
  }

  close(): void {
    this.closed = true
    for (const waiter of this.waiters.splice(0, this.waiters.length)) waiter.release()
  }

  /** Begin a step and retire every consumer from the previous one. */
  beginStep(): number {
    this.liveStep += 1
    this.abandonWaiters()
    return this.liveStep
  }

  /** Notify the one waiter of the live step, if any. */
  private wake(): void {
    const waiter = this.waiters.find(entry => entry.step === this.liveStep)
    waiter?.wake()
  }
}

/** One tool call the external agent made, as the executor sees it. */
interface PendingTool {
  call: TranslatedToolCall
  outcome?: ToolOutcome
  readonly waiters: Array<(outcome: ToolOutcome) => void>
}

/** Book-keeping for one open permission request. */
interface PendingPermission {
  readonly request: PaseoPermissionRequest
  asked: boolean
}

/**
 * One DSH Session's external agent: binding, live subscription, and the queue
 * of timeline events that have not reached DSH yet.
 */
export class ExternalSession {
  readonly sessionId: string
  binding: AaidAgentBinding
  private handle: PaseoAgentHandle | undefined
  private subscription: PaseoSubscription | undefined
  /** Settles when the daemon accepted the live subscription; awaited before the first send. */
  private subscriptionReady: Promise<void> = Promise.resolve()
  /**
   * Aborted when the external turn stops, so a pending question stops waiting with it.
   *
   * Deliberately *not* the DSH step signal: a step ends at every tool-call boundary,
   * and an agent's permission request is often raised while DSH is executing the
   * tool — i.e. between two steps. Following the step signal made the question abort
   * the instant it was asked, the gate answered "deny" with `interrupt`, and the
   * daemon cancelled the turn, which read as "the agent stopped responding".
   */
  private turnAbort = new AbortController()
  private readonly queue = new EventQueue()
  private readonly tools = new Map<string, PendingTool>()
  private readonly permissions = new Map<string, PendingPermission>()
  /** DSH user-message ids already sent to the external agent. */
  private readonly forwarded = new Set<string>()
  /**
   * Provider ids of sub-agents already appended to the Session's catalog.
   *
   * Kept per connection rather than in the log: the durable catalog is append-only
   * identity, so the check "did I already write this child" has to be cheap and
   * local. A reconnect re-reads the provider's list, and this set is what stops the
   * second copy from appearing as a duplicate row.
   */
  private readonly mirroredSubagents = new Set<string>()
  private activeStep = false
  private disposed = false
  private turnOpen = false
  private status: 'idle' | 'running' | 'error' = 'idle'
  private lastError: string | undefined
  private lastUsage: PaseoUsage | undefined
  /** Provider-side id of the newest assistant message in the current turn. */
  private lastAssistantMessageId: string | undefined
  /** How many turns this Host has driven to completion for this Session. */
  private completedTurns = 0
  /**
   * Provider-side cut points, ascending.
   *
   * The browser needs these to rewind or fork one specific turn, and it cannot
   * derive them from DSH ids: only the daemon knows its own message ids.
   */
  private readonly turnBoundaries: AaidTurnBoundaryView[] = []
  private lastTurnId: string | undefined
  private stopReason: 'max-tokens' | undefined
  private readonly signal = new AbortController()

  constructor(
    sessionId: string,
    binding: AaidAgentBinding,
    private readonly env: TurnEnvironment,
  ) {
    this.sessionId = sessionId
    this.binding = binding
  }

  /** Current external turn state, for the session header. */
  get state(): { status: 'idle' | 'running' | 'error'; error?: string; pendingToolCalls: number } {
    return {
      status: this.status,
      ...(this.lastError === undefined ? {} : { error: this.lastError }),
      pendingToolCalls: [...this.tools.values()].filter(tool => tool.outcome === undefined).length,
    }
  }

  /** Paseo agent id behind this Session, when one is open. */
  get paseoAgentId(): string | undefined {
    return this.binding.paseoAgentId
  }

  /** Attach a live agent handle and start the timeline subscription. */
  attach(handle: PaseoAgentHandle): void {
    this.handle = handle
    this.binding = { ...this.binding, paseoAgentId: handle.id }
    this.subscription?.release()
    this.subscription = this.env.link.subscribe(
      handle,
      event => this.ingest(event),
      (frame) => {
        if (frame.type === 'error') {
          this.env.log.add('warn', `aaid: timeline error for ${handle.id}: ${frame.error ?? 'unknown'}`)
          return
        }
        if (frame.type === 'replacement' || frame.type === 'rewind') {
          // The daemon rewrote active history (a rewind, or a replaced epoch).
          // The DSH log already holds what the human saw, so the bridge does not
          // retro-edit it; it records the event and keeps streaming forward.
          this.env.log.add('info', `aaid: timeline ${frame.type} for ${handle.id}`)
        }
      },
    )
    // The SDK is explicit: await `ready` before starting work that must be
    // observed. Sending first would race the subscription and lose the turn's
    // opening events; the awaited copy is reused by {@link forwardNewUserMessages}.
    this.subscriptionReady = this.subscription.ready.catch((error: unknown) => {
      this.env.log.add('warn', `aaid: timeline subscription failed: ${String(error)}`)
    })
  }

  /** The handle this Session drives, once opened. */
  get agentHandle(): PaseoAgentHandle | undefined {
    return this.handle
  }

  /**
   * Send the user messages this Session has not forwarded yet.
   *
   * The mark is committed only after the daemon accepted the send, so a failed
   * send leaves the text un-forwarded and the next step retries it.
   *
   * @param messages - this step's derived request messages.
   * @returns whether anything was sent.
   */
  async forwardNewUserMessages(messages: readonly RequestMessageLike[]): Promise<boolean> {
    const handle = this.handle
    if (handle === undefined) {
      this.failWith('the external agent is not open yet', 'connection')
      throw new Error(this.lastError ?? 'the external agent is not open yet')
    }
    const fresh: Array<{ id: string; text: string }> = []
    for (const message of messages) {
      if (message.role !== 'user') continue
      const id = message.id
      if (typeof id !== 'string' || this.forwarded.has(id)) continue
      const text = textOfContent(message.content)
      if (text.length === 0) continue
      fresh.push({ id, text })
    }
    if (fresh.length === 0) return false
    this.status = 'running'
    this.lastError = undefined
    this.env.sink.sessionChanged(this.sessionId)
    await this.subscriptionReady
    this.env.log.add('info', `aaid: sending ${fresh.length} message(s) to ${handle.id}`)
    try {
      await this.env.link.send(
        handle,
        fresh.map(entry => entry.text).join('\n\n'),
        // The capture speaks the daemon's wire shape (images inlined, files
        // uploaded first); `send` accepts exactly those two fields.
        (this.env.outbound?.(this.sessionId) ?? {}) as PaseoSendOptions,
      )
      this.env.log.add('info', `aaid: send accepted by ${handle.id}`)
    } catch (error) {
      // The daemon is gone or refused the send. Record why as a notice row: the
      // person needs to know the message never left, and the text must stay
      // un-forwarded so the next step retries it.
      this.failWith(`could not reach the agent: ${describe(error)}`, 'connection')
      throw error
    }
    for (const entry of fresh) this.forwarded.add(entry.id)
    return true
  }

  /** Whether this Session is currently waiting for the external agent. */
  hasPendingWork(): boolean {
    return !this.disposed && (this.activeStep || this.turnOpen || this.queue.waiterCount() > 0)
  }

  /**
   * Fail the step that is waiting on the queue.
   *
   * @param message - human-facing reason.
   */
  queueFailAll(message: string): void {
    this.queue.failAll(message)
  }

  /**
   * Record one turn-level failure: session status, error text and a notice row.
   *
   * @param message - human-facing reason.
   * @param kind - which part of the bridge failed.
   */
  failWith(message: string, kind: Extract<AaidNoticeKind, 'connection' | 'generic'> = 'generic'): void {
    this.status = 'error'
    this.lastError = message
    this.env.log.add('warn', `aaid: ${message}`)
    this.env.sink.sessionChanged(this.sessionId)
    if (this.env.settings().showNotices) this.env.sink.publishNotice(this.sessionId, 'error', kind, message)
  }

  /**
   * Consume the queue until the next DSH step boundary.
   *
   * @param signal - DSH's cancellation for this step.
   * @param idleTimeoutMs - stall guard for one silent gap.
   * @returns the chunks of one assistant message and its terminal finish chunk.
   */
  async *pump(signal: AbortSignal | undefined, idleTimeoutMs: number): AsyncIterable<StreamChunk> {
    if (this.disposed) {
      yield finishWith({ kind: 'error', failure: { message: 'the external agent was released', code: 'AAID_SESSION_CLOSED' } })
      return
    }
    this.activeStep = true
    // Retire every consumer from the previous step before this one starts reading.
    this.queue.beginStep()
    // A DSH turn clears the native `todos` projection on `turn/start`, while the
    // external agent's plan outlives it. Re-asserting at every step start is what
    // keeps the checklist visible for the whole conversation.
    this.env.structures.reassertTodos(this.sessionId)
    let blockIndex = 0
    let openBlock: { index: number; type: 'text' | 'reasoning'; parts: string[] } | undefined
    try {
      while (true) {
        if (isAborted(signal)) {
          if (openBlock !== undefined) yield* closeBlock(openBlock)
          await this.cancelExternal('canceled by the user')
          throwAbort(signal)
        }
        const item = await this.queue.next(signal, idleTimeoutMs)
        switch (item.kind) {
          case 'closed': {
            // `closed` is also how the queue reports a step abort, so this path has
            // to cancel the external turn as well: a stop that only closed the local
            // queue left the daemon's turn running, which the badge then showed as
            // "still running after the stop control was used".
            const aborted = isAborted(signal)
            if (openBlock !== undefined) yield* closeBlock(openBlock)
            if (aborted) {
              await this.cancelExternal('canceled by the user')
              throwAbort(signal)
            }
            yield finishWith({ kind: 'stop' })
            return
          }
          case 'text':
          case 'reasoning': {
            const type = item.kind
            if (openBlock !== undefined && openBlock.type !== type) {
              yield* closeBlock(openBlock)
              blockIndex += 1
              openBlock = undefined
            }
            if (openBlock === undefined) {
              openBlock = { index: blockIndex, type, parts: [] }
              yield { type: 'block-start', index: blockIndex, blockType: type }
            }
            openBlock.parts.push(item.text)
            yield type === 'text'
              ? { type: 'text-delta', index: openBlock.index, text: item.text }
              : { type: 'reasoning-delta', index: openBlock.index, text: item.text }
            continue
          }
          case 'tool': {
            if (openBlock !== undefined) {
              yield* closeBlock(openBlock)
              blockIndex += 1
              openBlock = undefined
            }
            const group = [item.call]
            // Parallel calls arrive back to back; a short grace collects the rest
            // so DSH schedules them as one batch instead of one step each.
            while (true) {
              const next = await this.queue.next(signal, TOOL_GROUP_GRACE_MS, TOOL_GROUP_GRACE_MS)
              if (next.kind === 'tool') {
                group.push(next.call)
                continue
              }
              // Not a tool call: put it back by re-dispatching after the step.
              this.requeue(next)
              break
            }
            for (const call of group) {
              const index = blockIndex
              blockIndex += 1
              yield { type: 'block-start', index, blockType: 'tool-call' }
              yield { type: 'tool-call-delta', index, id: ToolCallId(call.callId), name: call.name, argumentsDelta: call.argumentsJson }
              yield { type: 'block-end', index, block: { type: 'tool-call', id: ToolCallId(call.callId), name: call.name, arguments: call.argumentsJson } }
            }
            yield finishWith({ kind: 'tool-calls' })
            return
          }
          case 'turn-end': {
            if (openBlock !== undefined) {
              yield* closeBlock(openBlock)
              openBlock = undefined
            }
            if (item.usage !== undefined) yield { type: 'usage', usage: tokenUsageOf(item.usage) }
            yield finishWith(item.stop === 'max-tokens' ? { kind: 'max-tokens' } : { kind: 'stop' })
            return
          }
          case 'turn-failed': {
            if (openBlock !== undefined) {
              yield* closeBlock(openBlock)
              openBlock = undefined
            }
            // The external agent itself failed (a rejected model call, a crashed
            // CLI, a permission it could not get). The row carries the agent's own
            // words, which is the only place they survive: the finish chunk's text
            // is shown once next to the native error row.
            this.failWith(item.message, 'generic')
            yield finishWith({ kind: 'error', failure: { message: item.message, code: 'AAID_AGENT_FAILED' } })
            return
          }
          case 'turn-canceled': {
            if (openBlock !== undefined) {
              yield* closeBlock(openBlock)
              openBlock = undefined
            }
            yield finishWith({ kind: 'aborted', failure: { message: item.reason, code: 'ABORTED' } })
            return
          }
        }
      }
    } finally {
      this.activeStep = false
      // Nothing may stay subscribed to this step's queue once the step is over.
      this.queue.abandonWaiters()
    }
  }

  /** Put one already-dequeued item back at the head of the queue. */
  private requeue(item: QueueItem): void {
    if (item.kind === 'closed') return
    this.queue.unshift(item)
  }

  /**
   * Wait for one external tool call to settle.
   *
   * @param callId - the DSH tool call id, identical to Paseo's.
   * @param signal - executor cancellation.
   * @returns the settled outcome; a failed or canceled external call resolves as
   *   an error result rather than throwing, so DSH records a normal tool result.
   */
  async waitForTool(callId: string, signal: AbortSignal | undefined): Promise<ToolOutcome> {
    const pending = this.tools.get(callId)
    if (pending === undefined) {
      return {
        content: [{ type: 'text', text: `No pending external tool call ${callId}; the agent may have been restarted.` }],
        isError: true,
        meta: { kind: 'generic', toolName: 'aaid_tool', text: 'unknown external call' },
      }
    }
    if (pending.outcome !== undefined) return pending.outcome
    return new Promise<ToolOutcome>((resolve) => {
      const onAbort = (): void => {
        resolve({
          content: [{ type: 'text', text: 'The tool call was canceled before the external agent reported its result.' }],
          isError: true,
          meta: { kind: 'generic', toolName: pending.call.name },
        })
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.waiters.push((outcome) => {
        signal?.removeEventListener('abort', onAbort)
        resolve(outcome)
      })
    })
  }

  /** Release the subscription and fail every waiter. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.signal.abort()
    this.turnAbort.abort()
    this.subscription?.release()
    this.subscription = undefined
    this.subscriptionReady = Promise.resolve()
    this.queue.close()
    for (const [callId, pending] of this.tools) {
      for (const waiter of pending.waiters.splice(0, pending.waiters.length)) {
        waiter({
          content: [{ type: 'text', text: 'The external agent was released before this call settled.' }],
          isError: true,
          meta: { kind: 'generic', toolName: pending.call.name, text: `unsettled ${callId}` },
        })
      }
    }
    this.tools.clear()
    this.handle = undefined
    this.env.structures.forget(this.sessionId)
  }

  /**
   * Mirror the agent's provider-native sub-agents as native catalog rows.
   *
   * Called whenever a turn ends rather than on a timer: a child can only start
   * during a turn, so a turn boundary is exactly when the provider's list can have
   * grown. A failure here is never fatal — the mirror is a display of what happened
   * elsewhere, and a daemon that cannot list children must not fail the turn that
   * just completed.
   *
   * @returns how many catalog entries were appended.
   */
  async mirrorSubagents(): Promise<number> {
    const agentId = this.binding.paseoAgentId
    if (this.disposed || agentId === undefined) return 0
    let descriptors: readonly PaseoSubagentDescriptor[]
    try {
      descriptors = await this.env.link.subagents(agentId)
    } catch (error) {
      this.env.log.add('debug', `aaid: could not list sub-agents of ${agentId}: ${String(error)}`)
      return 0
    }
    if (this.disposed) return 0
    const written = this.env.structures.mirrorSubagents(this.sessionId, descriptors, this.mirroredSubagents)
    if (written > 0) this.env.sink.sessionChanged(this.sessionId)
    return written
  }

  /**
   * The signal a permission question listens to.
   *
   * @returns the session lifetime and the running step, whichever aborts first.
   */
  private questionSignal(): AbortSignal {
    return AbortSignal.any([this.signal.signal, this.turnAbort.signal])
  }

  /** Interrupt the external turn. */
  private async cancelExternal(reason: string): Promise<void> {
    const agentId = this.binding.paseoAgentId
    if (agentId === undefined) return
    await this.rejectPendingPermissions(agentId)
    try {
      await this.env.link.cancel(agentId)
      this.env.log.add('info', `aaid: canceled ${agentId}: ${reason}`)
    } catch (error) {
      this.env.log.add('warn', `aaid: cancel failed: ${String(error)}`)
    }
  }

  /**
   * Answer every unanswered permission with a denial.
   *
   * The agent blocks until each request is answered, so an interrupted turn that
   * left one open keeps the agent busy and every later message queues behind it —
   * which reads to the person as "the stop button stopped nothing".
   *
   * @param agentId - the agent whose requests are being closed.
   */
  private async rejectPendingPermissions(agentId: string): Promise<void> {
    if (this.permissions.size === 0) return
    const pending = [...this.permissions.keys()]
    this.permissions.clear()
    for (const requestId of pending) {
      try {
        await this.env.link.respondToPermission(agentId, requestId, {
          behavior: 'deny',
          message: 'The turn was interrupted.',
          interrupt: true,
        })
      } catch (error) {
        this.env.log.add('debug', `aaid: could not close permission ${requestId}: ${String(error)}`)
      }
    }
    this.env.log.add('info', `aaid: denied ${pending.length} pending permission request(s) after the turn was interrupted`)
  }

  /** Fold one live agent event into the queue. */
  private ingest(event: PaseoStreamEvent): void {
    // One debug line per event: a turn that never settles has to leave a trail
    // naming which events actually arrived, and the ring is what CI collects.
    this.env.log.add('debug', `aaid: event ${event.type} for ${this.sessionId}`)
    switch (event.type) {
      case 'turn_started': {
        this.turnOpen = true
        this.turnAbort = new AbortController()
        this.status = 'running'
        this.lastTurnId = event.turnId
        this.env.sink.sessionChanged(this.sessionId)
        return
      }
      case 'turn_completed': {
        this.turnOpen = false
        this.turnAbort.abort()
        this.lastUsage = event.usage ?? this.lastUsage
        this.status = 'idle'
        this.env.sink.publishTurn(this.sessionId, {
          ...(this.lastTurnId === undefined ? {} : { turnId: this.lastTurnId }),
          ...(this.lastUsage?.inputTokens === undefined ? {} : { inputTokens: this.lastUsage.inputTokens }),
          ...(this.lastUsage?.cachedInputTokens === undefined ? {} : { cachedInputTokens: this.lastUsage.cachedInputTokens }),
          ...(this.lastUsage?.outputTokens === undefined ? {} : { outputTokens: this.lastUsage.outputTokens }),
          ...(this.lastUsage?.totalCostUsd === undefined ? {} : { totalCostUsd: this.lastUsage.totalCostUsd }),
          outcome: 'completed',
        })
        this.queue.push({ kind: 'turn-end', usage: this.lastUsage })
        // The native footer reads the control plane, the durable row keeps the log
        // honest; both come from the same event so they cannot disagree.
        this.env.sink.setUsage(this.sessionId, this.lastUsage)
        this.env.sink.setMetrics(this.sessionId, metricRowsOf(event.metrics))
        this.completedTurns += 1
        if (this.lastAssistantMessageId !== undefined) {
          this.turnBoundaries.push({ turn: this.completedTurns, messageId: this.lastAssistantMessageId })
          this.env.sink.setTurnBoundaries(this.sessionId, this.turnBoundaries)
        }
        this.lastAssistantMessageId = undefined
        this.env.sink.sessionChanged(this.sessionId)
        void this.mirrorSubagents()
        return
      }
      case 'usage_updated': {
        this.lastUsage = event.usage ?? this.lastUsage
        return
      }
      case 'turn_failed': {
        this.turnOpen = false
        this.status = 'error'
        this.lastError = event.error ?? 'the external agent failed'
        this.env.sink.publishTurn(this.sessionId, { outcome: 'failed' })
        this.failPending(this.lastError)
        this.queue.push({ kind: 'turn-failed', message: this.lastError })
        this.env.sink.sessionChanged(this.sessionId)
        // Children a failed turn spawned are still children; the catalog entry is
        // identity, so it is written whatever the turn's outcome was.
        void this.mirrorSubagents()
        return
      }
      case 'turn_canceled': {
        this.turnOpen = false
        this.turnAbort.abort()
        this.status = 'idle'
        this.env.sink.publishTurn(this.sessionId, { outcome: 'canceled' })
        this.queue.push({ kind: 'turn-canceled', reason: event.reason ?? 'the external turn was canceled' })
        this.env.sink.sessionChanged(this.sessionId)
        void this.mirrorSubagents()
        return
      }
      case 'mode_changed': {
        this.binding = { ...this.binding, modeId: event.currentModeId ?? null }
        this.env.sink.publishBinding(this.sessionId, 'changed', this.binding)
        this.notice('info', 'mode', `Mode: ${modeLabel(event.currentModeId, event.availableModes)}`)
        this.env.sink.sessionChanged(this.sessionId)
        return
      }
      case 'model_changed': {
        const model = event.runtimeInfo?.model
        if (typeof model === 'string' && model.length > 0) {
          this.binding = { ...this.binding, model }
          this.env.sink.publishBinding(this.sessionId, 'changed', this.binding)
          this.notice('info', 'model', `Model: ${model}`)
          this.env.sink.sessionChanged(this.sessionId)
        }
        return
      }
      case 'thinking_option_changed': {
        this.binding = { ...this.binding, thinkingOptionId: event.thinkingOptionId ?? null }
        this.env.sink.publishBinding(this.sessionId, 'changed', this.binding)
        if (event.thinkingOptionId !== null && event.thinkingOptionId !== undefined) {
          this.notice('info', 'thinking', `Thinking: ${event.thinkingOptionId}`)
        }
        this.env.sink.sessionChanged(this.sessionId)
        return
      }
      case 'permission_requested': {
        const request = event.request
        if (request === undefined) return
        this.env.log.add(
          'info',
          `aaid: permission requested ${request.id} (${request.kind ?? 'other'}: ${request.name ?? request.title ?? 'untitled'}) for ${this.sessionId}`,
        )
        this.permissions.set(request.id, { request, asked: false })
        this.env.sink.sessionChanged(this.sessionId)
        void this.askPermission(request)
        return
      }
      case 'permission_resolved': {
        if (event.requestId !== undefined) this.permissions.delete(event.requestId)
        this.env.sink.sessionChanged(this.sessionId)
        return
      }
      case 'timeline': {
        this.ingestTimeline(event.item)
        return
      }
      default:
        return
    }
  }

  /** Fold one timeline entry into the queue. */
  private ingestTimeline(item: PaseoTimelineItem): void {
    switch (item.type) {
      case 'assistant_message': {
        if (typeof item.text === 'string' && item.text.length > 0) {
          this.queue.push({ kind: 'text', text: item.text })
        }
        // Remember the provider's own id: it is the only handle the daemon accepts
        // for "rewind to here" and "fork after here".
        if (typeof item.messageId === 'string' && item.messageId.length > 0) {
          this.lastAssistantMessageId = item.messageId
        }
        return
      }
      case 'reasoning': {
        if (typeof item.text === 'string' && item.text.length > 0) {
          this.queue.push({ kind: 'reasoning', text: item.text })
        }
        return
      }
      case 'tool_call': {
        const call = translateToolCall(item)
        if (call === undefined) return
        const pending = this.tools.get(call.callId)
        if (pending === undefined) {
          // A tool that settles before its "running" frame only ever arrives
          // completed; queue its start first so DSH can execute it.
          this.tools.set(call.callId, { call, ...(call.status === 'running' ? {} : { outcome: outcomeOf(call) }), waiters: [] })
        this.env.log.add(
          'info',
          `aaid: tool ${call.name} (${call.callId}) announced status=${call.status} for ${this.sessionId}`,
        )
          if (call.status === 'running') {
            this.queue.push({ kind: 'tool', call })
          } else {
            this.queue.push({ kind: 'tool', call })
            this.settleTool(call.callId, outcomeOf(call))
          }
          this.env.sink.sessionChanged(this.sessionId)
          return
        }
        pending.call = call
        if (call.status !== 'running') {
          this.settleTool(call.callId, outcomeOf(call))
        }
        return
      }
      case 'todo': {
        const items = translatePlan(item.items)
        this.env.log.add(
          'info',
          `aaid: todo timeline item for ${this.sessionId} (${Array.isArray(item.items) ? item.items.length : 'no'} raw item(s) → ${items.length} row(s))`,
        )
        // One provider fact, one visible list. The native checklist (`todo/write`)
        // is what the composer dock renders and it survives a reload, so it owns
        // the live list; the plugin's own `aaid/plan` row is no longer published
        // (two expanded lists of the same items was the v0.1.0 shape). `showPlan`
        // now decides whether the checklist is projected at all, so a deployment
        // that does not want plan UI still has one switch to turn off.
        if (!this.env.settings().showPlan) {
          this.env.log.add('debug', `aaid: todo projection suppressed for ${this.sessionId} (showPlan=false)`)
          return
        }
        this.env.structures.publishTodos(this.sessionId, item.items)
        return
      }
      case 'notification': {
        const notice = translateNotification(item.level, item.message)
        if (notice !== undefined) this.notice(notice.level, notice.kind, notice.message)
        return
      }
      case 'error': {
        this.notice('error', 'generic', item.message)
        return
      }
      case 'compaction': {
        if (item.status === 'completed') {
          this.notice('info', 'generic', 'The external agent compacted its own context.')
        }
        return
      }
      case 'provider_switch': {
        this.notice('info', 'model', `The external agent switched provider to ${item.toProvider}.`)
        return
      }
      case 'user_message':
      case 'plugin':
        return
      default:
        return
    }
  }

  /** Settle one tool call and wake the executor. */
  private settleTool(callId: string, outcome: ToolOutcome): void {
    const pending = this.tools.get(callId)
    if (pending === undefined) return
    // One line per settle: the acceptance run has to be able to tell "the agent
    // reported success" from "the bridge settled the wrong way", which is the
    // difference between a vendor behaviour and our bug.
    this.env.log.add(
      'info',
      `aaid: tool ${pending.call.name} (${callId}) settled isError=${String(outcome.isError)} status=${pending.call.status} for ${this.sessionId}`,
    )
    pending.outcome = outcome
    for (const waiter of pending.waiters.splice(0, pending.waiters.length)) waiter(outcome)
    this.env.sink.sessionChanged(this.sessionId)
  }

  /** Fail every tool still waiting, because the turn cannot continue. */
  private failPending(message: string): void {
    for (const [callId, pending] of this.tools) {
      if (pending.outcome !== undefined) continue
      this.settleTool(callId, {
        content: [{ type: 'text', text: `The external agent failed before this call settled: ${message}` }],
        isError: true,
        meta: { kind: 'generic', toolName: pending.call.name },
      })
    }
  }

  /** Ask the human about one permission request, if a live agent is reachable. */
  private async askPermission(request: PaseoPermissionRequest): Promise<void> {
    const entry = this.permissions.get(request.id)
    if (entry === undefined || entry.asked) return
    entry.asked = true
    const agentId = this.binding.paseoAgentId
    if (agentId === undefined) return
    // Follow DSH's step cancellation too: a person who stops the turn must not be
    // left holding a question card the agent is still waiting on, and the daemon
    // would keep that agent busy until the approval is answered either way.
    const response = await this.env.gate.ask(this.sessionId, request, this.questionSignal())
    try {
      await this.env.link.respondToPermission(agentId, request.id, response)
      this.permissions.delete(request.id)
    } catch (error) {
      this.env.log.add('warn', `aaid: permission reply failed: ${String(error)}`)
    }
    this.env.sink.sessionChanged(this.sessionId)
  }

  /** Publish one notice when the deployment wants notice rows. */
  private notice(level: AaidNoticeLevel, kind: AaidNoticeKind, message: string): void {
    if (!this.env.settings().showNotices) return
    this.env.sink.publishNotice(this.sessionId, level, kind, message)
  }
}

/** Build the DSH result payload for one settled call. */
function outcomeOf(call: TranslatedToolCall): ToolOutcome {
  const text = call.status === 'canceled'
    ? `${call.summary} (canceled)`
    : call.status === 'failed'
      ? `${call.summary} (failed)`
      : call.summary
  return {
    content: [{ type: 'text', text }],
    isError: call.isError,
    meta: call.meta,
  }
}

/** Convert Paseo usage into DSH's disjoint token accounting. */
export function tokenUsageOf(usage: PaseoUsage): TokenUsage {
  const prompt = usage.inputTokens ?? 0
  const cached = usage.cachedInputTokens ?? 0
  const output = usage.outputTokens ?? 0
  const uncached = Math.max(0, prompt - cached)
  return {
    inputTokens: uncached,
    outputTokens: output,
    ...(prompt + output > 0 ? { totalTokens: prompt + output } : {}),
    ...(cached > 0 ? { cacheReadTokens: cached } : {}),
  }
}

/**
 * Map the provider's own metric rows into the control plane's footer vocabulary.
 *
 * The provider formats `value` itself (a duration, a count, a model name), so this
 * is a structural pass-through. Only the three tones the native footer can style
 * survive: an unknown tone would render as an unstyled row, and inventing a fourth
 * one here would make the AAID footer disagree with every other AAID surface.
 *
 * @param metrics - rows `turn_completed` carried, when any.
 * @returns rows the footer can render; empty when the provider reported none.
 */
export function metricRowsOf(metrics: readonly AgentMetric[] | undefined): AaidTurnMetricView[] {
  if (metrics === undefined) return []
  const rows: AaidTurnMetricView[] = []
  for (const metric of metrics) {
    const label = typeof metric.label === 'string' ? metric.label.trim() : ''
    const value = typeof metric.value === 'string' ? metric.value.trim() : ''
    if (label.length === 0 || value.length === 0) continue
    rows.push({
      label,
      value,
      ...(metric.tone === 'default' || metric.tone === 'ok' || metric.tone === 'warning' || metric.tone === 'danger'
        ? { tone: metric.tone }
        : {}),
    })
  }
  return rows
}

/** One terminal finish chunk. */
function finishWith(reason: Parameters<typeof finishChunk>[0]): StreamChunk {
  return finishChunk(reason)
}

/** Build a finish chunk without re-deriving the union. */
function finishChunk(reason: Extract<StreamChunk, { type: 'finish' }>['reason']): Extract<StreamChunk, { type: 'finish' }> {
  return { type: 'finish', reason }
}

/**
 * End the step by throwing the abort DSH gave us.
 *
 * A graceful `finish: {kind:'aborted'}` looks tidier but loses the text the person
 * already saw: the loop appends an `assistant/attempt` with no content for a failed
 * attempt, and only keeps the partial blocks when the stream *throws* while the
 * signal is aborted (`dsh-agent-loop/src/agent.ts` "interruptedBlocks"). So a stop
 * closes the block (the assembler keeps closed blocks), cancels the external turn,
 * and then throws — the harness records the interrupted message itself.
 *
 * @param signal - DSH's aborted step signal.
 * @returns never.
 */
function throwAbort(signal: AbortSignal | undefined): never {
  const reason: unknown = signal?.reason
  if (reason instanceof Error) throw reason
  const abort = new Error('the turn was canceled')
  abort.name = 'AbortError'
  throw abort
}

/** Emit the pending content block's terminator. */
function* closeBlock(block: { index: number; type: 'text' | 'reasoning'; parts: string[] }): Generator<StreamChunk> {
  yield {
    type: 'block-end',
    index: block.index,
    block: block.type === 'text'
      ? { type: 'text', text: block.parts.join('') }
      : { type: 'reasoning', text: block.parts.join('') },
  }
}

/** One-line description of an unknown failure. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Readable label for a mode id. */
function modeLabel(modeId: string | null | undefined, modes: readonly { id: string; label: string }[] | undefined): string {
  if (modeId === null || modeId === undefined) return 'default'
  return modes?.find(mode => mode.id === modeId)?.label ?? modeId
}

/**
 * Owns one {@link ExternalSession} per DSH Session and decides, per step,
 * whether the step opens an external agent, continues one, or just pumps.
 */
export class TurnRegistry {
  private readonly sessions = new Map<string, ExternalSession>()

  constructor(
    private readonly env: TurnEnvironment,
    private readonly resolveAgent: (sessionId: string) => unknown,
  ) {}

  /** Look up one live external session. */
  get(sessionId: string): ExternalSession | undefined {
    return this.sessions.get(sessionId)
  }

  /** Every session this registry currently tracks. */
  list(): ExternalSession[] {
    return [...this.sessions.values()]
  }

  /**
   * Prepare the next step's chunks.
   *
   * @param options - the DSH request for this step.
   * @param agentKind - Paseo provider id behind `options.provider`.
   * @returns an async iterable of chunks for exactly one assistant message.
   * @throws {Error} when the same Session already has a step in flight.
   */
  async *step(options: GenerateOptions, agentKind: string): AsyncIterable<StreamChunk> {
    const sessionId = options.sessionId === undefined ? undefined : String(options.sessionId)
    if (sessionId === undefined) {
      yield finishWith({ kind: 'error', failure: { message: 'AAID sessions must be driven by a Session', code: 'AAID_NO_SESSION' } })
      return
    }
    let external: ExternalSession
    try {
      external = await this.prepare(sessionId, options, agentKind)
    } catch (error) {
      if (error instanceof AgentSwitchRefusedError) {
        // Already explained by its own notice row, and the badge still names the
        // bound agent: this is a readable refusal, not a broken connection, so the
        // Session must not be marked failed.
        yield finishWith({ kind: 'error', failure: { message: error.message, code: 'AAID_AGENT_SWITCH_REFUSED' } })
        return
      }
      const message = `could not open the external agent: ${describe(error)}`
      // Mark the Session itself, not only the chat: the badge and the connection
      // pill are projections of this state, and an unreachable daemon is exactly
      // when a person needs to see them.
      this.sessions.get(sessionId)?.failWith(message, 'connection')
      yield finishWith({ kind: 'error', failure: { message, code: 'AAID_AGENT_OPEN_FAILED' } })
      return
    }
    await external.forwardNewUserMessages(options.messages as readonly RequestMessageLike[])
    yield* external.pump(options.signal, this.env.settings().turnIdleTimeoutMs)
  }

  /** Create or reuse the external session for one step. */
  private async prepare(sessionId: string, options: GenerateOptions, agentKind: string): Promise<ExternalSession> {
    const provider = options.provider
    const model = options.model
    const existing = this.sessions.get(sessionId)
    if (existing !== undefined) {
      await this.reconcile(existing, agentKind, model, options.reasoningEffort)
      return existing
    }
    const previous = this.env.sink.lastBinding(sessionId)
    const binding: AaidAgentBinding = previous ?? {
      provider,
      agentKind,
      model,
    }
    const session = new ExternalSession(sessionId, { ...binding, provider, agentKind, model }, this.env)
    this.sessions.set(sessionId, session)
    // Publish the binding before the agent exists. The human already chose this
    // agent and model, so the Session's identity is a fact even when the daemon is
    // unreachable: without it the badge, the connection pill and the error row have
    // nothing to attach to, and an outage would look like an ordinary empty chat.
    this.env.sink.publishBinding(sessionId, previous === undefined ? 'opened' : 'changed', session.binding)
    const handle = await this.openAgent(session, { provider, agentKind, model, reasoningEffort: options.reasoningEffort })
    session.attach(handle)
    return session
  }

  /**
   * Apply the model, thinking level and agent this step was asked for.
   *
   * The composer's choices are *requests to the external agent*, not edits to a DSH
   * route: the model and the thinking level are written through to the daemon
   * (which is the only authority on what it accepts) and recorded on the binding so
   * the next step and a reload agree. The agent is the one thing that cannot be
   * written — a different agent is a different process with none of this context, so
   * once the conversation started the request is refused instead of obeyed. Paseo's
   * own provider-switch summarization is deliberately not used either: the DSH log
   * already holds the readable history, and swapping the process would split the
   * conversation across two histories with no way back.
   */
  private async reconcile(session: ExternalSession, agentKind: string, model: string, reasoningEffort?: string): Promise<void> {
    const binding = session.binding
    if (binding.agentKind !== agentKind) {
      if (binding.paseoAgentId !== undefined) throw this.refuseSwitch(session, agentKind)
      // The agent was never opened (the daemon was down or the id was unknown), so
      // the person is still choosing: open the one they just picked.
      this.env.log.add('info', `aaid: opening ${agentKind} instead of ${binding.agentKind} for unstarted session ${session.sessionId}`)
      session.binding = { ...binding, agentKind, provider: `aaid-${agentKind}`, model }
      const handle = await this.openAgent(session, { provider: `aaid-${agentKind}`, agentKind, model, reasoningEffort })
      session.attach(handle)
      this.env.sink.publishBinding(session.sessionId, 'changed', session.binding)
      return
    }
    if (binding.model !== model) {
      const agentId = binding.paseoAgentId
      if (agentId !== undefined) {
        try {
          await this.env.link.setModel(agentId, model)
          session.binding = { ...binding, model }
          // Publishing is what refreshes the model seat: the binding record is the
          // projection's only source, so a write the daemon accepted must reach it.
          this.env.sink.publishBinding(session.sessionId, 'changed', session.binding)
          this.env.log.add('info', `aaid: model → ${model} on ${agentId} for ${session.sessionId}`)
        } catch (error) {
          this.env.log.add('warn', `aaid: model switch to ${model} rejected: ${String(error)}`)
          this.warnNotice(session.sessionId, `\`${model}\` was refused by ${binding.agentKind}: ${describe(error)}`)
        }
      }
    }
    if (reasoningEffort !== undefined && reasoningEffort.length > 0 && session.binding.thinkingOptionId !== reasoningEffort) {
      const agentId = session.binding.paseoAgentId
      if (agentId !== undefined) {
        try {
          await this.env.link.setThinking(agentId, reasoningEffort)
          session.binding = { ...session.binding, thinkingOptionId: reasoningEffort }
          this.env.sink.publishBinding(session.sessionId, 'changed', session.binding)
          this.env.log.add('info', `aaid: thinking → ${reasoningEffort} on ${agentId} for ${session.sessionId}`)
        } catch (error) {
          this.env.log.add('warn', `aaid: thinking switch to ${reasoningEffort} rejected: ${String(error)}`)
          this.warnNotice(session.sessionId, `Thinking level \`${reasoningEffort}\` was refused by ${binding.agentKind}: ${describe(error)}`)
        }
      }
    }
  }

  /**
   * Refuse to swap the agent under a running conversation.
   *
   * Three things happen, in order, because each answers a different question the
   * person may ask: a notice row says *why* nothing changed, the binding record is
   * re-published so the badge and the model seat show what the conversation really
   * runs on, and the thrown error becomes the step's error row.
   *
   * @param session - the bound conversation.
   * @param agentKind - the agent the step asked for.
   * @returns the error to throw.
   */
  private refuseSwitch(session: ExternalSession, agentKind: string): AgentSwitchRefusedError {
    const binding = session.binding
    const message = `This conversation is bound to ${binding.agentKind} and cannot switch to ${agentKind} mid-conversation. `
      + 'Start a new conversation (or fork this one) to use another agent.'
    this.env.log.add('warn', `aaid: refused agent switch ${binding.agentKind} → ${agentKind} for ${session.sessionId}`)
    this.env.sink.publishBinding(session.sessionId, 'changed', binding)
    this.warnNotice(session.sessionId, message)
    return new AgentSwitchRefusedError(message, agentKind)
  }

  /** Publish one warning notice, honoring the deployment's notice setting. */
  private warnNotice(sessionId: string, message: string): void {
    if (!this.env.settings().showNotices) return
    this.env.sink.publishNotice(sessionId, 'warning', 'model', message)
  }

  /** Attach the recorded agent or open a fresh one. */
  private async openAgent(session: ExternalSession, input: {
    provider: string
    agentKind: string
    model: string
    reasoningEffort?: string
  }): Promise<PaseoAgentHandle> {
    const recordedBinding = this.env.sink.lastBinding(session.sessionId)
    // Only a binding of the *same* agent may be resumed: attaching Codex's agent
    // to a Session the person switched to Claude would label one process with the
    // other's name and send Claude's models to Codex.
    const recorded = recordedBinding?.agentKind === input.agentKind ? recordedBinding.paseoAgentId : undefined
    if (recorded !== undefined) {
      const attached = await this.env.link.attachAgent(recorded).catch(() => undefined)
      if (attached !== undefined) {
        this.env.log.add('info', `aaid: resumed Paseo agent ${recorded} for session ${session.sessionId}`)
        return attached
      }
    }
    const cwd = this.sessionCwd(session.sessionId)
    const defaultMode = this.env.settings().defaultModes[input.agentKind]
    const created = await this.env.link.createAgent({
      agentKind: input.agentKind,
      cwd,
      ...(input.model.length === 0 ? {} : { model: input.model }),
      ...(defaultMode === undefined ? {} : { modeId: defaultMode }),
      ...(input.reasoningEffort === undefined || input.reasoningEffort.length === 0
        ? {}
        : { thinkingOptionId: input.reasoningEffort }),
    })
    session.binding = { ...session.binding, paseoAgentId: created.id, provider: input.provider, agentKind: input.agentKind, model: input.model }
    return created
  }

  /** The working directory the external agent runs in: the DSH Session's cwd. */
  private sessionCwd(sessionId: string): string {
    const agent = this.resolveAgent(sessionId) as { session?: { header?: { cwd?: string } } } | undefined
    const cwd = agent?.session?.header?.cwd
    return typeof cwd === 'string' && cwd.length > 0 ? cwd : process.cwd()
  }

  /** Release one session's external agent. */
  close(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    this.sessions.delete(sessionId)
    session.dispose()
    this.env.sink.publishBinding(sessionId, 'closed')
  }

  /**
   * Fail every turn that is waiting for an event.
   *
   * The daemon going away is not a slow agent: waiting out the stall guard would
   * take minutes and the person would sit in front of a spinner. Every live Session
   * therefore settles immediately with the same readable reason.
   *
   * @param message - human-facing reason shown in the chat row.
   * @returns how many Sessions were told.
   */
  failAll(message: string): number {
    let count = 0
    for (const session of this.sessions.values()) {
      if (!session.hasPendingWork()) continue
      session.failWith(message, 'connection')
      session.queueFailAll(message)
      count += 1
    }
    return count
  }

  /** Release every session. */
  dispose(): void {
    for (const sessionId of [...this.sessions.keys()]) this.close(sessionId)
  }
}

/**
 * The slice of a derived request message this bridge reads.
 *
 * Declared structurally so the module stays independent of the exact
 * `Message` union while still refusing anonymous one-shot inputs: a Session
 * message always carries an id, and only an id can be forwarded exactly once.
 */
export interface RequestMessageLike {
  readonly role: string
  readonly id?: unknown
  readonly content: readonly ContentBlock[]
}

/**
 * Flatten the text blocks of one message.
 *
 * @param content - message content blocks.
 * @returns joined text, trimmed; empty when the message carries no text.
 */
export function textOfContent(content: readonly ContentBlock[]): string {
  return content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/**
 * Tool definitions this module's executor answers by name.
 *
 * @param name - wire tool name.
 * @returns whether the name belongs to the synthetic AAID vocabulary.
 */
export function isAaidTool(name: string): boolean {
  return (AAID_TOOL_NAMES as readonly string[]).includes(name)
}

/**
 * A step asked for a different agent than the conversation is bound to.
 *
 * Its own error type because it is a *refusal*, not a failure: the Session is fine,
 * the binding is intact, and the person can keep talking on the right route. Only
 * the wording in the chat row differs — it must not read as a broken connection.
 */
export class AgentSwitchRefusedError extends Error {
  constructor(message: string, readonly agentKind: string) {
    super(message)
    this.name = 'AgentSwitchRefusedError'
  }
}

/** Re-export so the Host half has one place to name the default idle guard. */
export const TURN_IDLE_TIMEOUT_MS = DEFAULT_IDLE_TIMEOUT_MS
