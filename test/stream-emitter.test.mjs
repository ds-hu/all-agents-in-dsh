/**
 * Golden tests for the live framing + durable settlement emitter.
 *
 * Fake `ctx`/`agent`/`append` port only (no DSH runtime): the fake `ctx`
 * satisfies the real `emitAgentEvent` dispatch (`ctx.events.dispatch('emit',
 * [carrier, name, payload])` returning listener callbacks), and the fake
 * append records every durable event with a synthetic `seq`. Pins frame
 * ordering/indexes, revision monotonicity, exactly one settlement per step,
 * abort behavior, append-failure abandonment, and `toDshTokenUsage` mapping.
 *
 * @module all-agents-in-dsh/test/stream-emitter
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { TurnStreamEmitter, ZERO_USAGE, toDshTokenUsage } from '../lib/host/runtime/stream-emitter.js'
import { toolCallContent } from '../lib/host/runtime/tool-mapper.js'

/**
 * Build a recording rig: fake ctx/agent/append plus the emitter under test.
 * @param opts - turn/agent id, and `failOn` append type that throws.
 * @returns frames, appends (in call order), emitter, tool block factory.
 */
function rig({ turn = 7, sessionId = 'sess-1', failOn } = {}) {
  const frames = []
  const appends = []
  let seq = 100
  const ctx = {
    events: {
      dispatch() {
        return [(carrier, name, payload) => frames.push({ name, frame: payload.frame })]
      },
    },
    logger: { warn() {} },
  }
  const agent = { id: sessionId, session: { id: sessionId } }
  const append = {
    append(type, data, opts) {
      if (type === failOn) throw new Error(`append failed: ${type}`)
      appends.push({ type, data, opts, seq: ++seq })
      return { seq }
    },
  }
  const emitter = new TurnStreamEmitter({ ctx, agent, turn, append })
  const toolBlock = (callId, name = 'bash', args = { command: 'ls' }) =>
    toolCallContent({ kind: 'tool_call', callId, name: 'raw', status: 'running', detail: { kind: 'shell', command: 'ls' } })[0]
  return { frames, appends, emitter, toolBlock }
}
/** Append types recorded so far, in order. */
const types = r => r.appends.map(a => a.type)
/** Frame types recorded so far, in order. */
const frameTypes = r => r.frames.map(f => f.frame.type)

test('text-only: start/chunk/end ordering, dense indexes, monotone revision, one message + step/end, no empty tail', () => {
  const r = rig()
  r.emitter.pushText('Hello ')
  r.emitter.pushText('world')
  const committed = r.emitter.commit()
  const closed = r.emitter.closeStep()
  assert.deepEqual(types(r), ['step/start', 'assistant/message', 'step/end'])
  assert.equal(committed.kind, 'committed')
  assert.deepEqual(closed, { kind: 'closed', step: 1 })
  assert.deepEqual(frameTypes(r), ['start', 'chunk', 'chunk', 'chunk', 'chunk', 'chunk', 'end']) // block-start, 2 deltas, block-end, finish
  assert.deepEqual(r.frames.map(f => f.frame.revision), [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(r.frames.filter(f => f.frame.type === 'chunk').map(f => f.frame.index), [0, 1, 2, 3, 4])
  const start = r.frames[0].frame
  assert.equal(start.turn, 7)
  assert.equal(start.step, 1)
  assert.match(start.attemptId, /sess-1:t7:s1:a1$/)
  assert.equal(r.frames.at(-1).frame.index, 5) // end.index = chunk count (incl. finish chunk)
  assert.equal(r.frames.at(-1).frame.outcome.kind, 'committed')
  assert.equal(r.frames.at(-1).frame.outcome.eventType, 'assistant/message')
  assert.equal(r.frames.at(-1).frame.outcome.seq, r.appends[1].seq)
  const msg = r.appends[1].data
  assert.equal(msg.turn, 7)
  assert.equal(msg.step, 1)
  assert.deepEqual(msg.message.content, [{ type: 'text', text: 'Hello world' }])
  assert.equal(msg.message.source.provider, 'aaid')
  assert.equal(msg.message.source.model, 'default')
  assert.equal('usage' in msg, false)
  assert.equal(msg.stream.length > 0, true)
  assert.deepEqual(r.appends[1].opts, { surfaceOp: 'append' })
  // No empty tail: a second commit/close is a noop, nothing more appended.
  assert.equal(r.emitter.commit().kind, 'noop')
  assert.deepEqual(r.emitter.closeStep(), { kind: 'noop', reason: 'no-open-step' })
  assert.deepEqual(types(r), ['step/start', 'assistant/message', 'step/end'])
})

test('revision stays monotone across steps in one emitter', () => {
  const r = rig()
  r.emitter.pushText('one')
  r.emitter.commit()
  r.emitter.closeStep()
  r.emitter.pushText('two')
  r.emitter.commit()
  r.emitter.closeStep()
  const revisions = r.frames.map(f => f.frame.revision)
  assert.deepEqual(revisions, revisions.map((_, i) => i + 1))
  assert.deepEqual(types(r), ['step/start', 'assistant/message', 'step/end', 'step/start', 'assistant/message', 'step/end'])
  assert.equal(r.appends.filter(a => a.type === 'assistant/message').length, 2) // one per step
  assert.equal(r.appends[3].data.step, 2)
})

test('reasoning<->text switching allocates new dense block indexes', () => {
  const r = rig()
  r.emitter.pushReasoning('thinking')
  r.emitter.pushText('answer')
  r.emitter.pushReasoning('more')
  r.emitter.pushText('final')
  r.emitter.commit()
  r.emitter.closeStep()
  const blocks = r.frames.filter(f => f.frame.type === 'chunk' && f.frame.chunk.type === 'block-start').map(f => f.frame.chunk.index)
  assert.deepEqual(blocks, [0, 1, 2, 3])
  assert.deepEqual(r.appends[1].data.message.content, [
    { type: 'reasoning', text: 'thinking' },
    { type: 'text', text: 'answer' },
    { type: 'reasoning', text: 'more' },
    { type: 'text', text: 'final' },
  ])
})

test('tool-call commit: text + tool block share one message, finish tool-calls, still one per step', () => {
  const r = rig()
  r.emitter.pushText('running it')
  r.emitter.pushToolCall(r.toolBlock('call-9'))
  const committed = r.emitter.commit()
  assert.equal(committed.kind, 'committed')
  r.emitter.closeStep()
  const msg = r.appends.find(a => a.type === 'assistant/message')
  assert.equal(r.appends.filter(a => a.type === 'assistant/message').length, 1)
  assert.equal(msg.data.message.content.length, 2)
  assert.deepEqual(msg.data.message.content[0], { type: 'text', text: 'running it' })
  assert.equal(msg.data.message.content[1].type, 'tool-call')
  assert.equal(msg.data.message.content[1].id, 'call-9')
  assert.equal(msg.data.message.content[1].name, 'bash')
  const finish = r.frames.filter(f => f.frame.type === 'chunk' && f.frame.chunk.type === 'finish').at(-1)
  assert.deepEqual(finish.frame.chunk.reason, { kind: 'tool-calls' })
  // Next step is step 2 with its own single message.
  r.emitter.pushText('done')
  r.emitter.commit()
  r.emitter.closeStep()
  const second = r.appends.filter(a => a.type === 'assistant/message')[1]
  assert.equal(second.data.step, 2)
  assert.deepEqual(types(r), ['step/start', 'assistant/message', 'step/end', 'step/start', 'assistant/message', 'step/end'])
})

test('tool-only segment (no text) still commits exactly one tool-call block', () => {
  const r = rig()
  r.emitter.pushToolCall(r.toolBlock('call-1'))
  assert.equal(r.emitter.commit().kind, 'committed')
  r.emitter.closeStep()
  const msg = r.appends.find(a => a.type === 'assistant/message')
  assert.equal(msg.data.message.content.length, 1)
  assert.equal(msg.data.message.content[0].type, 'tool-call')
})

test('abort with visible text: interrupted assistant/message + committed end; closeStep still required', () => {
  const r = rig()
  r.emitter.pushText('partial answer')
  const result = r.emitter.abort()
  assert.equal(result.kind, 'interrupted')
  assert.deepEqual(types(r), ['step/start', 'assistant/message'])
  const msg = r.appends[1].data
  assert.equal(msg.interrupted, true)
  assert.deepEqual(msg.message.content, [{ type: 'text', text: 'partial answer' }])
  const end = r.frames.at(-1).frame
  assert.equal(end.outcome.kind, 'committed')
  assert.equal(end.outcome.eventType, 'assistant/message')
  assert.equal(end.outcome.seq, r.appends[1].seq)
  assert.equal(r.emitter.stepOpen, true) // caller still owes closeStep
  assert.deepEqual(r.emitter.closeStep(), { kind: 'closed', step: 1 })
  assert.deepEqual(types(r), ['step/start', 'assistant/message', 'step/end'])
})

test('abort with only a tool block: tool calls dropped, invisible attempt (no leaked attempt)', () => {
  const r = rig()
  r.emitter.pushToolCall(r.toolBlock('call-1'))
  const result = r.emitter.abort()
  assert.equal(result.kind, 'attempt')
  assert.deepEqual(types(r), ['step/start', 'assistant/attempt'])
  assert.equal(r.frames.at(-1).frame.outcome.eventType, 'assistant/attempt')
  assert.deepEqual(r.emitter.closeStep(), { kind: 'closed', step: 1 })
})

test('abort without text: assistant/attempt only; abort without any attempt is a noop', () => {
  const r = rig()
  assert.deepEqual(r.emitter.abort(), { kind: 'noop', reason: 'no-open-attempt' })
  assert.deepEqual(types(r), [])
  r.emitter.pushText('   ') // whitespace-only: no visible content
  const result = r.emitter.abort()
  assert.equal(result.kind, 'attempt')
  assert.deepEqual(types(r), ['step/start', 'assistant/attempt'])
  assert.equal(r.appends.some(a => a.type === 'assistant/message'), false)
})

test('closeStep with an open attempt throws; settled attempt rejects further pushes', () => {
  const r = rig()
  r.emitter.pushText('x')
  assert.throws(() => r.emitter.closeStep(), /still has an open attempt/)
  r.emitter.commit()
  assert.throws(() => r.emitter.pushText('late'), /already settled/)
  r.emitter.closeStep()
})

test('whitespace-only commit settles as invisible assistant/attempt, not a surface message', () => {
  const r = rig()
  r.emitter.pushText('  \n ')
  assert.equal(r.emitter.commit().kind, 'attempt')
  r.emitter.closeStep()
  assert.deepEqual(types(r), ['step/start', 'assistant/attempt', 'step/end'])
  assert.equal(r.frames.at(-1).frame.outcome.eventType, 'assistant/attempt')
})

test('commit with usage records a usage chunk before finish and stamps assistant/message.usage', () => {
  const r = rig()
  r.emitter.pushText('hi')
  const usage = { inputTokens: 10, outputTokens: 2, totalTokens: 12 }
  assert.equal(r.emitter.commit({ usage }).kind, 'committed')
  r.emitter.closeStep()
  assert.deepEqual(r.appends[1].data.usage, usage)
  const chunkKinds = r.frames.filter(f => f.frame.type === 'chunk').map(f => f.frame.chunk.type)
  assert.ok(chunkKinds.indexOf('usage') > -1 && chunkKinds.indexOf('finish') > chunkKinds.indexOf('usage'))
})

test('append failure on commit: abandoned end emitted, error rethrown, attempt settled', () => {
  const r = rig({ failOn: 'assistant/message' })
  r.emitter.pushText('hi')
  assert.throws(() => r.emitter.commit(), /append failed: assistant\/message/)
  assert.equal(r.frames.at(-1).frame.type, 'end')
  assert.deepEqual(r.frames.at(-1).frame.outcome, { kind: 'abandoned' })
  assert.equal(r.emitter.attemptOpen, false)
  assert.equal(r.emitter.commit().kind, 'noop')
  assert.deepEqual(r.emitter.closeStep(), { kind: 'closed', step: 1 })
})

test('append failure on abort: abandoned end, abort reports abandoned (never throws)', () => {
  const r = rig({ failOn: 'assistant/message' })
  r.emitter.pushText('hi')
  assert.deepEqual(r.emitter.abort(), { kind: 'abandoned', step: 1 })
  assert.deepEqual(r.frames.at(-1).frame.outcome, { kind: 'abandoned' })
  assert.deepEqual(types(r), ['step/start']) // failed append recorded nothing
})

test('toDshTokenUsage: deepseek folded input subtracts cache and never goes negative', () => {
  assert.deepEqual(toDshTokenUsage({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 5 }, 'deepseek'),
    { inputTokens: 60, outputTokens: 5, totalTokens: 105, cacheReadTokens: 40 })
  assert.deepEqual(toDshTokenUsage({ inputTokens: 30, cachedInputTokens: 40, outputTokens: 5 }, 'deepseek'),
    { inputTokens: 0, outputTokens: 5, totalTokens: 45, cacheReadTokens: 40 }) // input clamped at 0; promptTotal = max(30, 0+40) keeps total = disjoint sum
  assert.deepEqual(toDshTokenUsage({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 5 }, 'DeepSeek'),
    { inputTokens: 60, outputTokens: 5, totalTokens: 105, cacheReadTokens: 40 }) // provider match is case-insensitive
})

test('toDshTokenUsage: claude/codex report uncached input (no subtraction)', () => {
  assert.deepEqual(toDshTokenUsage({ inputTokens: 60, cachedInputTokens: 40, outputTokens: 5 }, 'claude'),
    { inputTokens: 60, outputTokens: 5, totalTokens: 105, cacheReadTokens: 40 })
  assert.deepEqual(toDshTokenUsage({ inputTokens: 0, cachedInputTokens: 100, outputTokens: 5 }, 'codex'),
    { inputTokens: 0, outputTokens: 5, totalTokens: 105, cacheReadTokens: 100 }) // fully cached prompt is not zeroed-away twice
})

test('toDshTokenUsage: missing buckets -> undefined; cacheWrite never invented; total stays consistent', () => {
  assert.equal(toDshTokenUsage(undefined, 'claude'), undefined)
  assert.equal(toDshTokenUsage({ contextWindowMaxTokens: 200000 }, 'claude'), undefined) // context-only sample
  assert.equal(toDshTokenUsage({}, 'claude'), undefined)
  const noCache = toDshTokenUsage({ inputTokens: 10, outputTokens: 2 }, 'claude')
  assert.deepEqual(noCache, { inputTokens: 10, outputTokens: 2, totalTokens: 12 })
  assert.equal('cacheReadTokens' in noCache, false)
  assert.equal('cacheWriteTokens' in noCache, false)
  const cached = toDshTokenUsage({ inputTokens: 60, cachedInputTokens: 40, outputTokens: 5 }, 'claude')
  assert.equal('cacheWriteTokens' in cached, false)
  assert.equal(cached.totalTokens, cached.inputTokens + cached.outputTokens + cached.cacheReadTokens)
  const onlyOutput = toDshTokenUsage({ outputTokens: 3 }, 'claude')
  assert.deepEqual(onlyOutput, { inputTokens: 0, outputTokens: 3, totalTokens: 3 })
  const junk = toDshTokenUsage({ inputTokens: -1, cachedInputTokens: 1.5, outputTokens: Number.NaN }, 'claude')
  assert.equal(junk, undefined) // non-safe-integer counts are ignored wholesale
})

test('emitToolCall: appends tool-only message with matching stream, keeps step open, emits no live frames', () => {
  const r = rig()
  const first = r.emitter.emitToolCall(r.toolBlock('call-a'), { usage: ZERO_USAGE })
  const second = r.emitter.emitToolCall(r.toolBlock('call-b'), { usage: ZERO_USAGE })
  assert.equal(first.step, 1)
  assert.equal(second.step, 1)
  assert.equal(r.emitter.stepOpen, true)
  assert.equal(r.emitter.attemptOpen, false)
  assert.equal(r.frames.length, 0) // avoids ClientAssistantStream retainedAttempt rebaseline
  assert.deepEqual(types(r), ['step/start', 'assistant/message', 'assistant/message'])
  assert.equal(r.appends[1].data.message.content[0].id, 'call-a')
  assert.equal(r.appends[2].data.message.content[0].id, 'call-b')
  assert.deepEqual(r.appends[1].data.usage, ZERO_USAGE)
  assert.ok(r.appends[1].data.stream.length > 0)
  assert.throws(() => r.emitter.pushText('late'), /tool-only step/)
  assert.deepEqual(r.emitter.closeStep(), { kind: 'closed', step: 1 })
  // Next step can stream text/reasoning normally again.
  r.emitter.pushText('after')
  assert.equal(r.emitter.commit().kind, 'committed')
  assert.deepEqual(r.emitter.closeStep(), { kind: 'closed', step: 2 })
  assert.deepEqual(types(r), ['step/start', 'assistant/message', 'assistant/message', 'step/end', 'step/start', 'assistant/message', 'step/end'])
})

test('emitToolCall: rejects a step that already owns an assistant attempt', () => {
  const r = rig()
  r.emitter.pushText('streaming')
  assert.throws(() => r.emitter.emitToolCall(r.toolBlock('call-a')), /already owns an assistant attempt/)
  r.emitter.commit()
  assert.throws(() => r.emitter.emitToolCall(r.toolBlock('call-a')), /already owns an assistant attempt/)
  r.emitter.closeStep()
})

test('ZERO_USAGE is the documented non-final placeholder sample', () => {
  assert.deepEqual(ZERO_USAGE, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 })
})
