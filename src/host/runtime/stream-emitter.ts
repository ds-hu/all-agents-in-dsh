/**
 * Live framing and durable settlement for one AAID turn's assistant segments.
 * The DSH loop's own `AssistantStreamAttempt` never runs here (the driver
 * returns from `agent/pre-step` before the loop steps), so this reproduces
 * that protocol: `emitAgentEvent` start/chunk/end frames with dense chunk
 * indexes and a monotone per-lifecycle `revision`, the same chunks compacted
 * into the durable `stream` by `AssistantStreamAccumulator` and assembled by
 * `BlockAssembler`, and exactly one settlement per step — a surface
 * `assistant/message`, or an invisible `assistant/attempt` when the segment
 * has no visible content — whose returned `seq` the committed `end` reports.
 * The committed `end` fires only after the append returned; `abandoned`
 * only when the append itself failed (mirroring the loop's settle/abandon).
 * @module all-agents-in-dsh/host/runtime/stream-emitter
 */
import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent } from '@deepseek-ai/dsh-agent'
import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import { AssistantStreamAccumulator, BlockAssembler, LlmAttemptId, createAssistantMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, FinishReason, StreamChunk, TokenUsage, ToolCallBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEventMap, SessionSeq } from '@deepseek-ai/dsh-session'
import type { AgentUsage } from '@getpaseo/protocol/agent-types'

/** Silent DSH route stamped on durable messages (never the Paseo provider). */
export const SILENT_PROVIDER = 'aaid'
/** Silent DSH model stamped on durable messages. */
export const SILENT_MODEL = 'default'
/** Zero sample for non-final messages of a turn: keeps the token meter's per-step state machine valid without double-counting the turn total. */
export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }

/**
 * Narrow `Session.append` port. The real `Session.append` returns the
 * committed `SessionEvent` (its `seq` is what the committed end frame
 * reports); the port narrows that return to `{ seq }` so tests record
 * appends with a plain fake (return `{ seq }`). `agent.session.append`
 * satisfies it structurally.
 */
export interface TurnStreamAppendPort {
  append(type: 'assistant/message', data: SessionEventMap['assistant/message'], opts: { surfaceOp: 'append' }): { readonly seq: SessionSeq }
  append(type: 'assistant/attempt', data: SessionEventMap['assistant/attempt']): { readonly seq: SessionSeq }
  append(type: 'step/start' | 'step/end', data: { turn: number; step: number }): { readonly seq: SessionSeq }
}

/** Construction options for {@link TurnStreamEmitter}. */
export interface TurnStreamEmitterOptions {
  /** Cordis context used to dispatch `agent/assistant-stream` frames. */
  readonly ctx: Context
  /** Owning agent; frames emit in its scope and its session id seeds attempt ids. */
  readonly agent: Agent
  /** DSH turn number every frame and durable event here belongs to. */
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
  /** Mapped usage; recorded as a `usage` chunk and on `assistant/message.usage`. */
  readonly usage?: TokenUsage
  /** Terminal finish reason. Defaults to `tool-calls` with a tool block, else `stop`. `aborted`/`error` settle as `assistant/attempt`. */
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

type EndOutcome = Extract<AssistantStreamFrame, { type: 'end' }>['outcome']
interface OpenBlock { readonly index: number; readonly kind: 'text' | 'reasoning'; text: string }
interface AttemptState {
  readonly attemptId: LlmAttemptId
  readonly accumulator: AssistantStreamAccumulator
  readonly assembler: BlockAssembler
  chunkIndex: number
  nextBlockIndex: number
  openBlock: OpenBlock | undefined
  hasToolCall: boolean
  settled: boolean
}

/** Read one Paseo count: only non-negative safe integers survive. */
function countOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/**
 * Provider kinds whose Paseo `inputTokens` folds cache hits into the prompt
 * total (DeepSeek `prompt_tokens` includes `prompt_cache_hit_tokens`), so
 * the cached bucket must be subtracted for DSH's disjoint `inputTokens`.
 * Every other known Paseo provider reports `inputTokens` already uncached —
 * Claude's `input_tokens` excludes `cache_read_input_tokens`; Codex's
 * input+cached+output equals its `total_tokens`; OpenCode/Pi/OMP sum input,
 * output and cache into context-used; ACP reports buckets separately — so
 * subtracting there would zero out fully-cached prompts.
 */
const FOLDED_INPUT_PROVIDERS: ReadonlySet<string> = new Set(['deepseek'])

/**
 * Map one Paseo {@link AgentUsage} sample onto DSH's disjoint
 * {@link TokenUsage} (uncached `inputTokens`; cache buckets separate;
 * `totalTokens` the exact full-call total). Returns `undefined` when the
 * sample has no token counts (context-window-only `usage_updated` events).
 * `cacheWriteTokens` is never emitted: Paseo's normalized shape has no
 * cache-write field (Claude/OpenCode/ACP cache-write values are dropped
 * upstream), so the bucket stays honestly absent. `totalTokens` is derived
 * from the disjoint buckets, keeping it exact against them for the token
 * meter's consistency check. Reason tokens, cost and context fields drop.
 * @param usage - one Paseo usage sample, or undefined when none reported.
 * @param providerKind - Paseo provider id (`claude`, `codex`, `deepseek`, …).
 * @returns the disjoint DSH sample, or undefined when nothing is accountable.
 */
export function toDshTokenUsage(usage: AgentUsage | undefined, providerKind: string): TokenUsage | undefined {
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
    inputTokens = Math.max(0, prompt - cacheRead) // folded prompt: subtract cache hits (never negative)
    promptTotal = Math.max(prompt, inputTokens + cacheRead)
  } else {
    inputTokens = prompt ?? 0 // already the uncached bucket
    promptTotal = inputTokens + cacheRead
  }
  const totalTokens = promptTotal + outputTokens
  if (!Number.isSafeInteger(totalTokens)) return undefined
  return { inputTokens, outputTokens, totalTokens, ...cached === undefined ? {} : { cacheReadTokens: cached } }
}

/**
 * Owns step/attempt lifecycle for one externally driven DSH turn: opens
 * `step/start`, streams `agent/assistant-stream` frames, settles each step
 * with one durable event. Call {@link commit} or {@link abort} before
 * {@link closeStep} (closing with an open attempt throws). A tool step uses
 * {@link emitToolCall} (one or more tool-call-only `assistant/message` rows
 * without transient frames, keeping the step open until every `tool/result`
 * lands, then {@link closeStep}).
 */
export class TurnStreamEmitter {
  /** Owning DSH turn number. */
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
  private toolOnlyStep = false
  private lastRevision = 0

  /** @param options - context, agent, turn and append port. @throws {TypeError} on a non-safe-integer turn. */
  constructor(options: TurnStreamEmitterOptions) {
    if (!Number.isSafeInteger(options.turn)) throw new TypeError(`TurnStreamEmitter turn must be a safe integer, got ${String(options.turn)}`)
    this.turn = options.turn
    this.ctx = options.ctx
    this.agent = options.agent
    this.appendPort = options.append
    this.nextRevisionSource = options.nextRevision
    this.messageSource = options.messageSource ?? { provider: SILENT_PROVIDER, model: SILENT_MODEL }
  }

  /** Currently open step number, or undefined. */
  get step(): number | undefined { return this.currentStepNumber }
  /** Whether a step is open (between step/start and step/end). */
  get stepOpen(): boolean { return this.currentStepNumber !== undefined }
  /** Whether an attempt is streaming (started, not yet settled). */
  get attemptOpen(): boolean { return this.attempt !== undefined && !this.attempt.settled }
  /** Current or most recent attempt id, if any was opened. */
  get attemptId(): LlmAttemptId | undefined { return this.attempt?.attemptId }
  /** Chunk frames of the current/most recent attempt (its end-frame index). */
  get chunkCount(): number { return this.attempt?.chunkIndex ?? 0 }
  /** Revision of the most recently emitted frame (0 before the first). */
  get revision(): number { return this.lastRevision }
  /** Whether a text/reasoning block is open for deltas. */
  get hasOpenBlock(): boolean { return this.attempt?.openBlock !== undefined }
  /** Whether the current/most recent attempt contains a tool-call block. */
  get hasToolCall(): boolean { return this.attempt?.hasToolCall ?? false }
  /** Blocks assembled from the current attempt so far, first-seen order. */
  get blocks(): readonly ContentBlock[] { return this.attempt?.assembler.blocks() ?? [] }

  /**
   * Open the next step (`step/start { turn, step }`); idempotent while open.
   * Pushes also open lazily at the first delta, so content-less steps never exist.
   * @param step - explicit step number; defaults to the next local counter (from 1).
   * @returns the open step number.
   * @throws {TypeError} on a non-positive explicit step; {Error} on switching step mid-step.
   */
  openStep(step?: number): number {
    if (step !== undefined && (!Number.isSafeInteger(step) || step < 1)) throw new TypeError(`TurnStreamEmitter step must be a positive safe integer, got ${String(step)}`)
    if (this.currentStepNumber !== undefined) {
      if (step !== undefined && step !== this.currentStepNumber) throw new Error(`TurnStreamEmitter step ${this.currentStepNumber} is still open; close it before opening step ${step}`)
      return this.currentStepNumber
    }
    const next = step ?? this.stepCounter + 1
    this.stepCounter = Math.max(this.stepCounter, next)
    this.appendPort.append('step/start', { turn: this.turn, step: next })
    this.currentStepNumber = next
    return next
  }

  /** Open the next attempt in the current step (opening the step if needed) and emit `start`. Idempotent while streaming. */
  openAttempt(): LlmAttemptId { return this.ensureAttempt().attemptId }

  /** Stream one text delta; opens step/attempt lazily, new block on kind switch. Empty delta ignored. */
  pushText(delta: string): void { if (delta !== '') this.pushDelta(this.ensureAttempt(), 'text', delta) }

  /** Stream one reasoning delta; same block rules as {@link pushText}. */
  pushReasoning(delta: string): void { if (delta !== '') this.pushDelta(this.ensureAttempt(), 'reasoning', delta) }

  /**
   * Record one complete tool-call block: closes any open text/reasoning
   * block, then `block-start`/`block-end` (complete block) at the next dense
   * block index. The driver still appends the matching `tool/call` after commit.
   * @param block - complete block (Paseo call id as `ToolCallId`, wire name, JSON arguments).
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
   * Settle the open attempt: close open block, push `usage` (when given) and
   * `finish`, append the durable event, then emit committed `end` with its
   * `seq`. Visible content (or a tool block) settles as surface
   * `assistant/message { surfaceOp: 'append' }`; whitespace-only or
   * `aborted`/`error` settles as invisible `assistant/attempt`.
   * @param options - optional usage sample and finish reason.
   * @returns settlement outcome (`noop` when nothing is open).
   * @throws when the durable append fails (after an abandoned `end`).
   */
  commit(options: CommitOptions = {}): CommitResult {
    const attempt = this.attempt
    if (attempt?.settled) return { kind: 'noop', reason: 'already-settled' }
    if (attempt === undefined) return { kind: 'noop', reason: this.stepOpen ? 'no-content' : 'no-step' }
    const step = this.requireStep()
    this.closeOpenBlock(attempt)
    const finish: FinishReason = options.finish ?? (attempt.hasToolCall ? { kind: 'tool-calls' } : { kind: 'stop' })
    if (options.usage !== undefined) this.record(attempt, { type: 'usage', usage: options.usage })
    this.record(attempt, { type: 'finish', reason: finish })
    const blocks = attempt.assembler.blocks()
    const visible = blocks.some(block => block.type === 'tool-call' || ((block.type === 'text' || block.type === 'reasoning') && /\S/.test(block.text)))
    const stream = [...attempt.accumulator.snapshot()]
    const asMessage = visible && finish.kind !== 'aborted' && finish.kind !== 'error'
    let eventType: 'assistant/message' | 'assistant/attempt'
    let seq: SessionSeq
    try {
      if (asMessage) {
        eventType = 'assistant/message'
        seq = this.appendPort.append('assistant/message', {
          turn: this.turn, step, message: createAssistantMessage({ content: blocks, source: this.messageSource }), stream,
          ...options.usage === undefined ? {} : { usage: options.usage },
        }, { surfaceOp: 'append' }).seq
      } else {
        eventType = 'assistant/attempt'
        seq = this.appendPort.append('assistant/attempt', { turn: this.turn, step, stream }).seq
      }
    } catch (error: unknown) {
      attempt.settled = true
      this.emitEnd(attempt, { kind: 'abandoned' })
      throw error
    }
    attempt.settled = true
    this.emitEnd(attempt, { kind: 'committed', eventType, seq })
    return eventType === 'assistant/message' ? { kind: 'committed', seq, step } : { kind: 'attempt', seq, step }
  }

  /**
   * Abort the open attempt without throwing into the driver. Visible streamed
   * text/reasoning commits as `assistant/message { interrupted: true }`
   * (tool blocks dropped, never dispatched) with a committed `end`; no
   * visible prefix settles as `assistant/attempt`; append failure degrades
   * to an abandoned `end`. Never leaves an attempt open; caller still owes closeStep.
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
    let eventType: 'assistant/message' | 'assistant/attempt'
    let seq: SessionSeq
    try {
      if (blocks.length > 0) {
        eventType = 'assistant/message'
        seq = this.appendPort.append('assistant/message', {
          turn: this.turn, step, message: createAssistantMessage({ content: blocks, source: this.messageSource }), stream, interrupted: true,
        }, { surfaceOp: 'append' }).seq
      } else {
        eventType = 'assistant/attempt'
        seq = this.appendPort.append('assistant/attempt', { turn: this.turn, step, stream }).seq
      }
    } catch {
      attempt.settled = true
      this.emitEnd(attempt, { kind: 'abandoned' })
      return { kind: 'abandoned', step }
    }
    attempt.settled = true
    this.emitEnd(attempt, { kind: 'committed', eventType, seq })
    return eventType === 'assistant/message' ? { kind: 'interrupted', seq, step } : { kind: 'attempt', seq, step }
  }

  /**
   * Append one complete tool-call-only `assistant/message` inside the current
   * step without emitting transient `agent/assistant-stream` frames.
   *
   * Keeping transient frames off tool-only announcements avoids
   * `ClientAssistantStream`'s `retainedAttempt` collision (which forces a
   * `rebaseline` whenever a second `start` frame arrives before `step/end` for
   * concurrent tool calls). The embedded durable `stream` still carries the
   * full `block-start`/`block-end`/`usage?`/`finish` chunks so it matches
   * `message.content` and `usage` under `assertCurrentAssistantStreams()`, and
   * live tool cards still render immediately from the driver's `tool/call`.
   * Leaves the step open so concurrent calls share it until all results land.
   * @param block - complete tool-call block.
   * @param options - optional usage sample stamped on both `stream` and message.
   * @returns committed `seq` and owning open `step`.
   * @throws when this step already owns an assistant attempt (commit and close it first).
   */
  emitToolCall(block: ToolCallBlock, options: { readonly usage?: TokenUsage } = {}): { readonly seq: SessionSeq; readonly step: number } {
    if (this.attempt !== undefined) {
      throw new Error(`TurnStreamEmitter step ${this.requireStep()} already owns an assistant attempt; close it before emitToolCall`)
    }
    const step = this.openStep()
    this.toolOnlyStep = true
    const accumulator = new AssistantStreamAccumulator()
    const assembler = new BlockAssembler()
    const recordLocal = (chunk: StreamChunk): void => {
      const timed = accumulator.push({ time: Date.now(), chunk })
      assembler.push(timed.chunk)
    }
    recordLocal({ type: 'block-start', index: 0, blockType: 'tool-call' })
    recordLocal({ type: 'block-end', index: 0, block })
    if (options.usage !== undefined) recordLocal({ type: 'usage', usage: options.usage })
    recordLocal({ type: 'finish', reason: { kind: 'tool-calls' } })
    const blocks = assembler.blocks()
    const stream = [...accumulator.snapshot()]
    const { seq } = this.appendPort.append('assistant/message', {
      turn: this.turn,
      step,
      message: createAssistantMessage({ content: blocks, source: this.messageSource }),
      stream,
      ...(options.usage === undefined ? {} : { usage: options.usage }),
    }, { surfaceOp: 'append' })
    return { seq, step }
  }

  /**
   * Close the open step (`step/end { turn, step }`); attempt must be settled first.
   * @returns the closed step, or `noop` when no step was open. @throws when an attempt is still open.
   */
  closeStep(): CloseStepResult {
    if (this.attemptOpen) throw new Error(`TurnStreamEmitter step ${this.requireStep()} still has an open attempt; commit or abort it before closeStep`)
    if (this.currentStepNumber === undefined) return { kind: 'noop', reason: 'no-open-step' }
    const step = this.currentStepNumber
    this.appendPort.append('step/end', { turn: this.turn, step })
    this.currentStepNumber = undefined
    this.attempt = undefined
    this.toolOnlyStep = false
    return { kind: 'closed', step }
  }

  /** Current step, throwing on violated emitter invariants. */
  private requireStep(): number {
    if (this.currentStepNumber === undefined) throw new Error('TurnStreamEmitter invariant violated: attempt without an open step')
    return this.currentStepNumber
  }

  /** Next frame revision from the shared source or the local counter. */
  private allocateRevision(): number {
    this.lastRevision = this.nextRevisionSource !== undefined ? this.nextRevisionSource() : this.lastRevision + 1
    return this.lastRevision
  }

  /** Emit one frame through the agent-scoped dispatcher. */
  private emitFrame(frame: AssistantStreamFrame): void {
    emitAgentEvent(this.ctx, this.agent, 'agent/assistant-stream', { frame })
  }

  /** Terminal `end` frame at the attempt's dense chunk count. */
  private emitEnd(attempt: AttemptState, outcome: EndOutcome): void {
    this.emitFrame({ type: 'end', attemptId: attempt.attemptId, revision: this.allocateRevision(), index: attempt.chunkIndex, outcome })
  }

  /** Streaming attempt, created (with `start` frame) on first use; settled attempts and tool-only steps reject pushes. */
  private ensureAttempt(): AttemptState {
    if (this.toolOnlyStep) throw new Error(`TurnStreamEmitter step ${this.requireStep()} is a tool-only step; close it before streaming more`)
    if (this.attempt?.settled) throw new Error(`TurnStreamEmitter step ${this.requireStep()} already settled its attempt; close the step before streaming more`)
    if (this.attempt !== undefined) return this.attempt
    const step = this.openStep()
    this.attemptCounter += 1
    const attempt: AttemptState = {
      attemptId: LlmAttemptId(`${this.agent.session.id}:t${this.turn}:s${step}:a${this.attemptCounter}`),
      accumulator: new AssistantStreamAccumulator(), assembler: new BlockAssembler(),
      chunkIndex: 0, nextBlockIndex: 0, openBlock: undefined, hasToolCall: false, settled: false,
    }
    this.attempt = attempt
    this.emitFrame({ type: 'start', attemptId: attempt.attemptId, revision: this.allocateRevision(), turn: this.turn, step })
    return attempt
  }

  /** Snapshot once, then feed durable accumulator, assembler, and live frame from it. */
  private record(attempt: AttemptState, chunk: StreamChunk): void {
    const timed = attempt.accumulator.push({ time: Date.now(), chunk })
    attempt.assembler.push(timed.chunk)
    const frame: AssistantStreamFrame = {
      type: 'chunk', attemptId: attempt.attemptId, revision: this.allocateRevision(),
      index: attempt.chunkIndex, time: timed.time, chunk: timed.chunk,
    }
    attempt.chunkIndex += 1
    this.emitFrame(frame)
  }

  /** Text/reasoning delta; a kind switch closes the block and allocates the next dense index. */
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
    this.record(attempt, { type: kind === 'text' ? 'text-delta' : 'reasoning-delta', index: open.index, text: delta })
  }

  /** Close the open text/reasoning block with its complete block, if any. */
  private closeOpenBlock(attempt: AttemptState): void {
    const open = attempt.openBlock
    if (open === undefined) return
    attempt.openBlock = undefined
    this.record(attempt, {
      type: 'block-end', index: open.index,
      block: open.kind === 'text' ? { type: 'text', text: open.text } : { type: 'reasoning', text: open.text },
    })
  }
}
