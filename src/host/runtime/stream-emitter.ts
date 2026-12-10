/**
 * Live framing and durable settlement for one AAID turn's assistant segments.
 *
 * The DSH loop's own `AssistantStreamAttempt` never runs for an AAID turn
 * (the driver returns from `agent/pre-step` before the loop steps), so this
 * emitter reproduces that protocol exactly: `emitAgentEvent` start/chunk/end
 * frames with dense chunk indexes and a monotone per-lifecycle `revision`,
 * the same chunk sequence compacted into the durable `stream` by
 * `AssistantStreamAccumulator`, blocks assembled by `BlockAssembler`, and
 * exactly one durable settlement per step — an `assistant/message` surface
 * event, or an `assistant/attempt` when the segment carried no visible
 * content — whose returned `seq` is reported back in the committed `end`
 * frame. The committed `end` is emitted only after the append returned, and
 * `abandoned` only when the append itself failed (mirroring
 * `dsh-agent-loop`'s AssistantStreamAttempt settle/abandon).
 *
 * Revision bookkeeping: by default the counter is local to this emitter
 * (first frame is revision 1, as the protocol requires). A driver that
 * keeps one emitter per turn may pass `nextRevision` to share a single
 * per-agent counter across turns.
 *
 * @module all-agents-in-dsh/host/runtime/stream-emitter
 */

import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent } from '@deepseek-ai/dsh-agent'
import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import {
  AssistantStreamAccumulator,
  BlockAssembler,
  LlmAttemptId,
  createAssistantMessage,
} from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock,
  FinishReason,
  StreamChunk,
  TokenUsage,
  ToolCallBlock,
} from '@deepseek-ai/dsh-llm'
import type { SessionEventMap, SessionSeq } from '@deepseek-ai/dsh-session'
import type { AgentUsage } from '@getpaseo/protocol/agent-types'

/** Silent DSH route stamped on every durable assistant message (never the Paseo provider). */
export const SILENT_PROVIDER = 'aaid'
/** Silent DSH model stamped on every durable assistant message. */
export const SILENT_MODEL = 'default'

/**
 * Zero usage sample the driver attaches to every non-final assistant message
 * of a turn: Paseo reports usage once per turn, and the token meter requires
 * each step's settlement to carry a sample while the turn total must not be
 * double-counted.
 */
export const ZERO_USAGE: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
}

/**
 * Narrow `Session.append` port this emitter writes through. `Session.append`
 * returns the committed `SessionEvent`, whose `seq` is what the committed
 * end frame reports; the port narrows that return to the one field consumed
 * here so tests can record appends with a plain fake (return `{ seq }`).
 * `agent.session` satisfies this port structurally.
 */
export interface TurnStreamAppendPort {
  append(
    type: 'assistant/message',
    data: SessionEventMap['assistant/message'],
    opts: { surfaceOp: 'append' },
  ): { readonly seq: SessionSeq }
  append(
    type: 'assistant/attempt',
    data: SessionEventMap['assistant/attempt'],
  ): { readonly seq: SessionSeq }
  append(
    type: 'step/start' | 'step/end',
    data: { turn: number; step: number },
  ): { readonly seq: SessionSeq }
}

/** Construction options for {@link TurnStreamEmitter}. */
export interface TurnStreamEmitterOptions {
  /** Cordis context used to dispatch `agent/assistant-stream` frames. */
  readonly ctx: Context
  /** Owning agent; frames are emitted in its scope and its session id seeds attempt ids. */
  readonly agent: Agent
  /** DSH turn number every frame and durable event of this emitter belongs to. */
  readonly turn: number
  /** Narrow durable-append port (normally the agent session's `append`). */
  readonly append: TurnStreamAppendPort
  /** Shared per-agent revision allocator; defaults to a local counter whose first frame is 1. */
  readonly nextRevision?: () => number
  /** Provider/model stamped on durable messages; defaults to the silent `aaid`/`default` route. */
  readonly messageSource?: { readonly provider: string; readonly model: string }
}

/** Options for {@link TurnStreamEmitter.commit}. */
export interface CommitOptions {
  /** Mapped usage for this settlement; recorded as a `usage` chunk and on `assistant/message.usage`. */
  readonly usage?: TokenUsage
  /**
   * Terminal finish reason recorded as the final chunk. Defaults to
   * `tool-calls` when the segment contains a tool-call block, else `stop`.
   * `aborted`/`error` settle as `assistant/attempt`, never a surface message.
   */
  readonly finish?: FinishReason
}

/** Result of {@link TurnStreamEmitter.commit}. */
export type CommitResult =
  | { readonly kind: 'committed'; readonly seq: SessionSeq; readonly step: number }
  | { readonly kind: 'attempt'; readonly seq: SessionSeq; readonly step: number }
  | { readonly kind: 'noop'; readonly reason: 'no-step' | 'no-content' | 'already-settled' }

/** Result of {@link TurnStreamEmitter.abort}; abort never throws into the driver. */
export type AbortResult =
  | { readonly kind: 'interrupted'; readonly seq: SessionSeq; readonly step: number }
  | { readonly kind: 'attempt'; readonly seq: SessionSeq; readonly step: number }
  | { readonly kind: 'abandoned'; readonly step: number }
  | { readonly kind: 'noop'; readonly reason: 'no-open-attempt' | 'already-settled' }

/** Result of {@link TurnStreamEmitter.closeStep}. */
export type CloseStepResult =
  | { readonly kind: 'closed'; readonly step: number }
  | { readonly kind: 'noop'; readonly reason: 'no-open-step' }

/** Terminal outcome carried by an `end` frame (see AssistantStreamFrame). */
type EndOutcome = Extract<AssistantStreamFrame, { type: 'end' }>['outcome']

/** The block currently receiving deltas, if any. */
interface OpenBlock {
  readonly index: number
  readonly kind: 'text' | 'reasoning'
  text: string
}

/** One attempt's accumulation state; created by the first push or openAttempt. */
interface AttemptState {
  readonly attemptId: LlmAttemptId
  readonly accumulator: AssistantStreamAccumulator
  readonly assembler: BlockAssembler
  /** Dense chunk-frame counter; also the `index` of the eventual end frame. */
  chunkIndex: number
  /** Dense block-index allocator (first-seen order across text/reasoning/tool blocks). */
  nextBlockIndex: number
  openBlock: OpenBlock | undefined
  hasToolCall: boolean
  settled: boolean
}

/** Read one Paseo count: only non-negative safe integers survive, everything else is absent. */
function countOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/**
 * Provider kinds whose Paseo `inputTokens` folds cache hits into the prompt
 * total (DeepSeek's `prompt_tokens` includes `prompt_cache_hit_tokens`), so
 * the cached bucket must be subtracted to reach DSH's disjoint
 * `inputTokens`. Every other known Paseo provider reports `inputTokens`
 * already uncached — Claude's `input_tokens` excludes
 * `cache_read_input_tokens`, Codex's last-turn `inputTokens` plus
 * `cachedInputTokens` plus `outputTokens` equals its `total_tokens`,
 * OpenCode/Pi/OMP sum input+output+cache into the context-window figure,
 * and ACP reports the buckets separately — so subtracting there would
 * zero out fully-cached prompts.
 */
const FOLDED_INPUT_PROVIDERS: ReadonlySet<string> = new Set(['deepseek'])

/**
 * Map one Paseo {@link AgentUsage} sample onto DSH's disjoint
 * {@link TokenUsage} buckets (`inputTokens` is uncached input only;
 * `cacheReadTokens`/`cacheWriteTokens` are separate; `totalTokens` is the
 * exact full-call total). Returns `undefined` when the sample carries no
 * token counts at all (e.g. context-window-only `usage_updated` events).
 *
 * `cacheWriteTokens` is never emitted: Paseo's normalized shape has no
 * cache-write field (Claude's `cache_creation_input_tokens`, OpenCode's
 * `cache.write` and ACP's `cachedWriteTokens` are all dropped upstream), so
 * the bucket stays honestly absent rather than a fabricated zero.
 * `totalTokens` is always derived from the reported disjoint buckets
 * (input + cacheRead + output), which keeps it exact against them and
 * satisfies the token meter's consistency check (prompt total must equal
 * the sum of the reported input buckets when both cache buckets exist, and
 * must cover them otherwise). `reasoningTokens`, cost and context-window
 * fields have no DSH counterpart here and are dropped.
 *
 * @param usage - one Paseo usage sample, or undefined when none was reported.
 * @param providerKind - Paseo provider id (`claude`, `codex`, `deepseek`, …).
 * @returns the disjoint DSH sample, or undefined when there is nothing to account.
 */
export function toDshTokenUsage(
  usage: AgentUsage | undefined,
  providerKind: string,
): TokenUsage | undefined {
  if (usage === undefined) return undefined
  const prompt = countOrUndefined(usage.inputTokens)
  const cached = countOrUndefined(usage.cachedInputTokens)
  const output = countOrUndefined(usage.outputTokens)
  if (prompt === undefined && cached === undefined && output === undefined) return undefined

  const outputTokens = output ?? 0
  const cacheRead = cached ?? 0
  let inputTokens: number
  let promptTotal: number
  if (FOLDED_INPUT_PROVIDERS.has(providerKind.trim().toLowerCase()) && prompt !== undefined) {
    // Folded prompt includes the cache hits: subtract them out (clamped so
    // an inconsistent sample can never yield a negative bucket), and keep
    // the provider's prompt total as the prompt-side total.
    inputTokens = Math.max(0, prompt - cacheRead)
    promptTotal = Math.max(prompt, inputTokens + cacheRead)
  } else {
    // Disjoint prompt: inputTokens is already the uncached bucket.
    inputTokens = prompt ?? 0
    promptTotal = inputTokens + cacheRead
  }
  const totalTokens = promptTotal + outputTokens
  if (!Number.isSafeInteger(totalTokens)) return undefined
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...cached === undefined ? {} : { cacheReadTokens: cached },
  }
}

/**
 * Owns the step/attempt lifecycle of one DSH turn driven from outside the
 * loop: opens `step/start`, streams `agent/assistant-stream` frames, and
 * settles each step with exactly one durable `assistant/message` (or an
 * `assistant/attempt` when the segment has no visible content).
 *
 * Ordering contract: call {@link commit} (or {@link abort}) before
 * {@link closeStep} — closing a step with an open attempt throws.
 * `pushToolCall` + `commit` + `closeStep` is the tool-call sequence; the
 * driver appends `tool/call` between commit and closeStep.
 */
export class TurnStreamEmitter {
  /** The owning DSH turn number. */
  readonly turn: number

  private readonly ctx: Context
  private readonly agent: Agent
  private readonly appendPort: TurnStreamAppendPort
  private readonly nextRevisionSource: (() => number) | undefined
  private readonly messageSource: { readonly provider: string; readonly model: string }

  private stepCounter = 0
  private currentStepNumber: number | undefined
  private attemptCounter = 0
  private attempt: AttemptState | undefined
  private lastRevision = 0

  /**
   * @param options - context, agent, turn and append port for this emitter.
   * @throws {TypeError} when `turn` is not a safe integer.
   */
  constructor(options: TurnStreamEmitterOptions) {
    if (!Number.isSafeInteger(options.turn)) {
      throw new TypeError(`TurnStreamEmitter turn must be a safe integer, got ${String(options.turn)}`)
    }
    this.turn = options.turn
    this.ctx = options.ctx
    this.agent = options.agent
    this.appendPort = options.append
    this.nextRevisionSource = options.nextRevision
    this.messageSource = options.messageSource ?? { provider: SILENT_PROVIDER, model: SILENT_MODEL }
  }

  /** Number of the currently open step, or undefined when no step is open. */
  get step(): number | undefined {
    return this.currentStepNumber
  }

  /** Whether a step is currently open (between step/start and step/end). */
  get stepOpen(): boolean {
    return this.currentStepNumber !== undefined
  }

  /** Whether an attempt is currently streaming (started, not yet settled). */
  get attemptOpen(): boolean {
    return this.attempt !== undefined && !this.attempt.settled
  }

  /** Identity of the current or most recently settled attempt, if any was opened. */
  get attemptId(): LlmAttemptId | undefined {
    return this.attempt?.attemptId
  }

  /** Chunk frames emitted by the current/most recent attempt (its end-frame index). */
  get chunkCount(): number {
    return this.attempt?.chunkIndex ?? 0
  }

  /** Revision of the most recently emitted frame, or 0 before the first frame. */
  get revision(): number {
    return this.lastRevision
  }

  /** Whether a text/reasoning block is currently open for deltas. */
  get hasOpenBlock(): boolean {
    return this.attempt?.openBlock !== undefined
  }

  /** Whether the current/most recent attempt contains a tool-call block. */
  get hasToolCall(): boolean {
    return this.attempt?.hasToolCall ?? false
  }

  /** Blocks assembled from the current attempt so far, in first-seen order. */
  get blocks(): readonly ContentBlock[] {
    return this.attempt?.assembler.blocks() ?? []
  }

  /**
   * Open the next step, appending `step/start { turn, step }`. Idempotent
   * while a step is already open. Pushes also open the step lazily at the
   * first delta, so a step with no content never exists.
   * @param step - explicit step number; defaults to the next local counter value (starting at 1).
   * @returns the open step number.
   * @throws {TypeError} when an explicit step is not a positive safe integer.
   * @throws when a different explicit step is requested while one is open.
   */
  openStep(step?: number): number {
    if (step !== undefined && (!Number.isSafeInteger(step) || step < 1)) {
      throw new TypeError(`TurnStreamEmitter step must be a positive safe integer, got ${String(step)}`)
    }
    if (this.currentStepNumber !== undefined) {
      if (step !== undefined && step !== this.currentStepNumber) {
        throw new Error(
          `TurnStreamEmitter step ${this.currentStepNumber} is still open; close it before opening step ${step}`,
        )
      }
      return this.currentStepNumber
    }
    const next = step ?? this.stepCounter + 1
    this.stepCounter = Math.max(this.stepCounter, next)
    this.appendPort.append('step/start', { turn: this.turn, step: next })
    this.currentStepNumber = next
    return next
  }

  /**
   * Open the next attempt in the current step (opening the step if needed)
   * and emit its `start` frame. Idempotent while an attempt is streaming.
   * @returns the attempt identity.
   * @throws when the previous attempt settled but its step was not closed.
   */
  openAttempt(): LlmAttemptId {
    return this.ensureAttempt().attemptId
  }

  /**
   * Stream one text delta. Opens the step/attempt at the first delta,
   * closes and reopens the block when the previous block was reasoning or a
   * tool call intervened, and preserves first-seen block order. An empty
   * delta is ignored (it must not open a step).
   * @param delta - text fragment to publish and accumulate.
   */
  pushText(delta: string): void {
    if (delta === '') return
    const attempt = this.ensureAttempt()
    this.pushDelta(attempt, 'text', delta)
  }

  /**
   * Stream one reasoning delta; same block-allocation rules as {@link pushText}.
   * @param delta - reasoning fragment to publish and accumulate.
   */
  pushReasoning(delta: string): void {
    if (delta === '') return
    const attempt = this.ensureAttempt()
    this.pushDelta(attempt, 'reasoning', delta)
  }

  /**
   * Record one complete tool-call block: closes any open text/reasoning
   * block, then emits `block-start`/`block-end` (with the complete block) at
   * the next dense block index. The durable message therefore carries the
   * call for derived history; the driver still appends the matching
   * `tool/call` event after {@link commit}.
   * @param block - the complete tool-call block (Paseo call id as `ToolCallId`, wire name, JSON arguments).
   */
  pushToolCall(block: ToolCallBlock): void {
    const attempt = this.ensureAttempt()
    this.closeOpenBlock(attempt)
    const index = attempt.nextBlockIndex
    attempt.nextBlockIndex += 1
    this.record(attempt, { type: 'block-start', index, blockType: 'tool-call' })
    this.record(attempt, { type: 'block-end', index, block })
    attempt.hasToolCall = true
  }

  /**
   * Settle the open attempt: close any open block, push the `usage` chunk
   * (when provided) and the terminal `finish` chunk, append the durable
   * settlement, then emit the committed `end` frame with its `seq`. A
   * segment with visible content (or a tool-call block) settles as
   * `assistant/message` with `{ surfaceOp: 'append' }`; a whitespace-only
   * segment, or an `aborted`/`error` finish, settles as the invisible
   * `assistant/attempt` so no empty surface row is fabricated.
   * @param options - optional usage sample and finish reason.
   * @returns the settlement outcome; `noop` when nothing is open to settle.
   * @throws when the durable append fails (after emitting an abandoned `end`).
   */
  commit(options: CommitOptions = {}): CommitResult {
    const attempt = this.attempt
    if (attempt?.settled) return { kind: 'noop', reason: 'already-settled' }
    if (attempt === undefined) {
      return { kind: 'noop', reason: this.stepOpen ? 'no-content' : 'no-step' }
    }
    const step = this.requireStep()
    this.closeOpenBlock(attempt)
    const finish = options.finish
      ?? (attempt.hasToolCall ? { kind: 'tool-calls' } : { kind: 'stop' }) satisfies FinishReason
    if (options.usage !== undefined) this.record(attempt, { type: 'usage', usage: options.usage })
    this.record(attempt, { type: 'finish', reason: finish })

    const blocks = attempt.assembler.blocks()
    const visible = blocks.some(block =>
      block.type === 'tool-call'
      || ((block.type === 'text' || block.type === 'reasoning') && /\S/.test(block.text)))
    const stream = [...attempt.accumulator.snapshot()]
    const settleAsMessage = visible && finish.kind !== 'aborted' && finish.kind !== 'error'

    let event: { readonly seq: SessionSeq }
    let eventType: 'assistant/message' | 'assistant/attempt'
    try {
      if (settleAsMessage) {
        eventType = 'assistant/message'
        event = this.appendPort.append('assistant/message', {
          turn: this.turn,
          step,
          message: createAssistantMessage({ content: blocks, source: this.messageSource }),
          stream,
          ...options.usage === undefined ? {} : { usage: options.usage },
        }, { surfaceOp: 'append' })
      } else {
        eventType = 'assistant/attempt'
        event = this.appendPort.append('assistant/attempt', { turn: this.turn, step, stream })
      }
    } catch (error: unknown) {
      attempt.settled = true
      this.emitEnd(attempt, { kind: 'abandoned' })
      throw error
    }
    attempt.settled = true
    this.emitEnd(attempt, { kind: 'committed', eventType, seq: event.seq })
    return eventType === 'assistant/message'
      ? { kind: 'committed', seq: event.seq, step }
      : { kind: 'attempt', seq: event.seq, step }
  }

  /**
   * Abort the open attempt without throwing into the driver. When visible
   * text/reasoning was streamed, the prefix is committed as
   * `assistant/message { interrupted: true }` (tool-call blocks are dropped,
   * as they were never dispatched) and the `end` frame reports that commit,
   * mirroring the loop's interrupted settlement; with no visible prefix the
   * attempt settles invisibly as `assistant/attempt`. An append failure
   * degrades to an abandoned `end`. Never leaves an attempt open; the
   * caller still owes {@link closeStep}.
   * @returns a small result describing the settlement (or why none happened).
   */
  abort(): AbortResult {
    const attempt = this.attempt
    if (attempt?.settled) return { kind: 'noop', reason: 'already-settled' }
    if (attempt === undefined) return { kind: 'noop', reason: 'no-open-attempt' }
    const step = this.requireStep()
    this.closeOpenBlock(attempt)
    const blocks = attempt.assembler.interruptedBlocks()
    const stream = [...attempt.accumulator.snapshot()]

    let event: { readonly seq: SessionSeq }
    let eventType: 'assistant/message' | 'assistant/attempt'
    try {
      if (blocks.length > 0) {
        eventType = 'assistant/message'
        event = this.appendPort.append('assistant/message', {
          turn: this.turn,
          step,
          message: createAssistantMessage({ content: blocks, source: this.messageSource }),
          stream,
          interrupted: true,
        }, { surfaceOp: 'append' })
      } else {
        eventType = 'assistant/attempt'
        event = this.appendPort.append('assistant/attempt', { turn: this.turn, step, stream })
      }
    } catch {
      attempt.settled = true
      this.emitEnd(attempt, { kind: 'abandoned' })
      return { kind: 'abandoned', step }
    }
    attempt.settled = true
    this.emitEnd(attempt, { kind: 'committed', eventType, seq: event.seq })
    return eventType === 'assistant/message'
      ? { kind: 'interrupted', seq: event.seq, step }
      : { kind: 'attempt', seq: event.seq, step }
  }

  /**
   * Close the open step, appending `step/end { turn, step }`. The attempt
   * must already be settled via {@link commit} or {@link abort}.
   * @returns the closed step, or `noop` when no step was open.
   * @throws when an attempt is still open.
   */
  closeStep(): CloseStepResult {
    if (this.attemptOpen) {
      throw new Error(
        `TurnStreamEmitter step ${this.requireStep()} still has an open attempt; commit or abort it before closeStep`,
      )
    }
    if (this.currentStepNumber === undefined) return { kind: 'noop', reason: 'no-open-step' }
    const step = this.currentStepNumber
    this.appendPort.append('step/end', { turn: this.turn, step })
    this.currentStepNumber = undefined
    this.attempt = undefined
    return { kind: 'closed', step }
  }

  /** Current step number, throwing when the emitter invariants were violated by the caller. */
  private requireStep(): number {
    if (this.currentStepNumber === undefined) {
      throw new Error('TurnStreamEmitter invariant violated: attempt without an open step')
    }
    return this.currentStepNumber
  }

  /** Allocate the next frame revision from the shared source or the local counter. */
  private allocateRevision(): number {
    this.lastRevision = this.nextRevisionSource !== undefined
      ? this.nextRevisionSource()
      : this.lastRevision + 1
    return this.lastRevision
  }

  /** Emit one frame through the agent-scoped dispatcher. */
  private emitFrame(frame: AssistantStreamFrame): void {
    emitAgentEvent(this.ctx, this.agent, 'agent/assistant-stream', { frame })
  }

  /** Emit the terminal `end` frame for an attempt at its dense chunk count. */
  private emitEnd(attempt: AttemptState, outcome: EndOutcome): void {
    this.emitFrame({
      type: 'end',
      attemptId: attempt.attemptId,
      revision: this.allocateRevision(),
      index: attempt.chunkIndex,
      outcome,
    })
  }

  /**
   * Return the streaming attempt, creating it (with its `start` frame) on
   * first use. A settled attempt rejects pushes until its step is closed.
   */
  private ensureAttempt(): AttemptState {
    if (this.attempt?.settled) {
      throw new Error(
        `TurnStreamEmitter step ${this.requireStep()} already settled its attempt; close the step before streaming more`,
      )
    }
    if (this.attempt !== undefined) return this.attempt
    const step = this.openStep()
    this.attemptCounter += 1
    const attempt: AttemptState = {
      attemptId: LlmAttemptId(`${this.agent.session.id}:t${this.turn}:s${step}:a${this.attemptCounter}`),
      accumulator: new AssistantStreamAccumulator(),
      assembler: new BlockAssembler(),
      chunkIndex: 0,
      nextBlockIndex: 0,
      openBlock: undefined,
      hasToolCall: false,
      settled: false,
    }
    this.attempt = attempt
    this.emitFrame({
      type: 'start',
      attemptId: attempt.attemptId,
      revision: this.allocateRevision(),
      turn: this.turn,
      step,
    })
    return attempt
  }

  /**
   * Snapshot one chunk once, then feed the durable accumulator, the block
   * assembler, and the live frame publication from that same snapshot, so
   * the durable stream and the emitted frames cannot diverge.
   */
  private record(attempt: AttemptState, chunk: StreamChunk): void {
    const timed = attempt.accumulator.push({ time: Date.now(), chunk })
    attempt.assembler.push(timed.chunk)
    const frame: AssistantStreamFrame = {
      type: 'chunk',
      attemptId: attempt.attemptId,
      revision: this.allocateRevision(),
      index: attempt.chunkIndex,
      time: timed.time,
      chunk: timed.chunk,
    }
    attempt.chunkIndex += 1
    this.emitFrame(frame)
  }

  /** Emit a text/reasoning delta, allocating a fresh block when the kind switches. */
  private pushDelta(attempt: AttemptState, kind: 'text' | 'reasoning', delta: string): void {
    if (attempt.openBlock?.kind !== kind) {
      this.closeOpenBlock(attempt)
      const index = attempt.nextBlockIndex
      attempt.nextBlockIndex += 1
      attempt.openBlock = { index, kind, text: '' }
      this.record(attempt, { type: 'block-start', index, blockType: kind })
    }
    const open = attempt.openBlock
    if (open === undefined) throw new Error('TurnStreamEmitter invariant violated: delta without an open block')
    open.text += delta
    this.record(attempt, {
      type: kind === 'text' ? 'text-delta' : 'reasoning-delta',
      index: open.index,
      text: delta,
    })
  }

  /** Close the open text/reasoning block with its complete assembled block, if any. */
  private closeOpenBlock(attempt: AttemptState): void {
    const open = attempt.openBlock
    if (open === undefined) return
    attempt.openBlock = undefined
    this.record(attempt, {
      type: 'block-end',
      index: open.index,
      block: open.kind === 'text' ? { type: 'text', text: open.text } : { type: 'reasoning', text: open.text },
    })
  }
}
