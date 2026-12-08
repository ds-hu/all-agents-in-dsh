/**
 * Turn bookkeeping: the step queue and the token/usage translation.
 *
 * A DSH step consumes exactly one assistant message, so an external agent's turn
 * has to be buffered and re-sliced. The failure modes here are user-visible and
 * look alike ("nothing happens"), which is why ordering, timeout and cancellation
 * are pinned rather than assumed.
 *
 * @module all-agents-in-dsh/test/turns
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { EventQueue, TURN_IDLE_TIMEOUT_MS, isAaidTool, textOfContent, tokenUsageOf } from '../lib/host/turns.js'

/** A short timeout so the failure path is fast. */
const TINY_MS = 20

test('items are handed out in the order they arrived', async () => {
  const queue = new EventQueue()
  queue.push({ kind: 'text', text: 'one' })
  queue.push({ kind: 'text', text: 'two' })
  assert.deepEqual(queue.tryTake(), { kind: 'text', text: 'one' })
  assert.deepEqual(await queue.next(undefined, 1_000), { kind: 'text', text: 'two' })
  assert.equal(queue.tryTake(), undefined)
})

test('a waiter is served the next push without a poll', async () => {
  const queue = new EventQueue()
  const pending = queue.next(undefined, 1_000)
  queue.push({ kind: 'reasoning', text: 'thinking' })
  assert.deepEqual(await pending, { kind: 'reasoning', text: 'thinking' })
})

test('unshift puts a speculatively read item back at the head', async () => {
  const queue = new EventQueue()
  const first = queue.tryTake()
  assert.equal(first, undefined)
  queue.push({ kind: 'text', text: 'a' })
  const speculative = await queue.next(undefined, 1_000)
  assert.deepEqual(speculative, { kind: 'text', text: 'a' })
  queue.unshift(speculative)
  queue.push({ kind: 'text', text: 'b' })
  assert.deepEqual(queue.tryTake(), { kind: 'text', text: 'a' })
  assert.deepEqual(queue.tryTake(), { kind: 'text', text: 'b' })
})

test('a silent agent times out as a failed turn instead of hanging the step', async () => {
  const queue = new EventQueue()
  // The stall guard deliberately does not keep the process alive, so the test
  // holds the event loop itself while waiting for the guard to fire.
  const keepAlive = new Promise(resolve => setTimeout(resolve, 1_000))
  const item = await Promise.race([queue.next(undefined, TINY_MS), keepAlive.then(() => null)])
  assert.notEqual(item, null, 'the stall guard never fired')
  assert.equal(item.kind, 'turn-failed')
  assert.match(item.message, /stopped responding/)
})

test('an aborted step resolves as closed', async () => {
  const queue = new EventQueue()
  const controller = new AbortController()
  const pending = queue.next(controller.signal, 5_000)
  controller.abort()
  assert.deepEqual(await pending, { kind: 'closed' })
})

test('failAll wakes every waiter and leaves a terminal item behind', async () => {
  const queue = new EventQueue()
  const first = queue.next(undefined, 5_000)
  queue.failAll('agent crashed')
  assert.deepEqual(await first, { kind: 'turn-failed', message: 'agent crashed' })
  assert.deepEqual(queue.tryTake(), { kind: 'turn-failed', message: 'agent crashed' })
})

test('a closed queue answers immediately and keeps ignoring pushes', async () => {
  const queue = new EventQueue()
  queue.close()
  assert.deepEqual(await queue.next(undefined, 5_000), { kind: 'closed' })
  queue.push({ kind: 'text', text: 'late' })
  assert.equal(queue.tryTake(), undefined)
})

test('usage is translated to disjoint counts', () => {
  assert.deepEqual(tokenUsageOf({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 10 }), {
    inputTokens: 60,
    outputTokens: 10,
    totalTokens: 110,
    cacheReadTokens: 40,
  })
  // A provider that reports only output still produces a valid usage record.
  assert.deepEqual(tokenUsageOf({ outputTokens: 5 }), { inputTokens: 0, outputTokens: 5, totalTokens: 5 })
  // Nothing reported means no total, so DSH does not show a fake one.
  assert.deepEqual(tokenUsageOf({}), { inputTokens: 0, outputTokens: 0 })
})

test('a cached count larger than the prompt cannot make input negative', () => {
  assert.equal(tokenUsageOf({ inputTokens: 10, cachedInputTokens: 50 }).inputTokens, 0)
})

test('user text is flattened for the external agent', () => {
  assert.equal(textOfContent([{ type: 'text', text: 'hello' }]), 'hello')
  assert.equal(textOfContent([]), '')
  assert.match(textOfContent([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), /a[\s\S]*b/)
})

test('only the synthetic names count as this plugin’s tools', () => {
  assert.equal(isAaidTool('aaid_shell'), true)
  assert.equal(isAaidTool('bash'), false)
  assert.equal(isAaidTool('aaid_unknown'), false)
})

test('the idle timeout is long enough for a real turn and exported for the row', () => {
  assert.ok(TURN_IDLE_TIMEOUT_MS >= 60_000)
  assert.equal(Number.isInteger(TURN_IDLE_TIMEOUT_MS), true)
})
