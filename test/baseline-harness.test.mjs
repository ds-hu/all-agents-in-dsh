/**
 * PR 01 baseline test harness verification:
 *   1. Deterministic fake clock (no sleep-based races).
 *   2. Orchestratable fake engine + DSH event collector with all 5 gates.
 *   3. Real ACP echo fixture control-dir pause gates (`session_ready`,
 *      `received`, `first_frame`, `permission_request`, `terminal`).
 *   4. Section 1 golden walkthrough contract captured as executable assertions.
 *
 * @module all-agents-in-dsh/test/baseline-harness
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { TurnDriver } from '../lib/host/runtime/turn-driver.js'
import {
  ROOT,
  createDshEventCollector,
  createFakeClock,
  createOrchestratableEngine,
  withTempDir,
} from './helpers.mjs'

const AGENT = join(ROOT, 'test/fixtures/acp-echo/agent.mjs')

async function waitForFileLine(filePath, predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const text = await readFile(filePath, 'utf8')
      const rows = text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      const match = rows.find(predicate)
      if (match !== undefined) return { match, rows }
    } catch { /* file not created yet */ }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for gate in ${filePath}`)
}

test('createFakeClock fires timers deterministically and tracks leaks', () => {
  const clock = createFakeClock(1000)
  const fired = []
  const t1 = clock.setTimeout(() => fired.push('t1'), 50)
  const t2 = clock.setTimeout(() => fired.push('t2'), 20)
  const i1 = clock.setInterval(() => fired.push(`i@${clock.now()}`), 30)
  clock.clearTimeout(t1)
  assert.equal(clock.pendingCount, 2)
  clock.advance(25)
  assert.deepEqual(fired, ['t2'])
  clock.advance(40)
  assert.deepEqual(fired, ['t2', 'i@1030', 'i@1060'])
  clock.clearInterval(i1)
  clock.clearTimeout(t2)
  assert.equal(clock.pendingCount, 0)
})

test('orchestratable engine blocks at all 5 gates and collects ordered events', async () => {
  const collector = createDshEventCollector()
  const engine = createOrchestratableEngine({
    pausedGates: ['subscribed', 'received', 'first_frame', 'permission_request', 'terminal'],
    collector,
    sendReceipt: () => ({ deliveryStatus: 'started', messageId: 'm-a' }),
  })
  const driver = new TurnDriver({
    ctx: collector.ctx,
    adapter: engine.adapter,
    bindings: collector.bindings,
    interaction: {
      handleRequest: async (_sid, req) => {
        collector.permissionAsks.push(req.id)
        return { behavior: 'allow', selectedActionId: 'allow-once' }
      },
      cancel() {},
    },
    logger: collector.logger,
    config: {},
    ...collector.driverCallbacks,
  })
  collector.session.append('turn/start', { turn: 1 })
  const drivePromise = driver.drive({
    agent: collector.agent,
    session: collector.session,
    messages: [{ id: 'u-a', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'A' }] }],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
  })

  await engine.gates.waitFor('subscribed')
  assert.equal(engine.sends.length, 0, 'send must not run before subscription is ready')
  engine.gates.release('subscribed')

  await engine.gates.waitFor('received')
  assert.equal(engine.sends.length, 1)
  assert.equal(engine.openSubscriptions, 1)
  engine.gates.release('received')

  const firstFrameTask = engine.emitWithGate('first_frame', {
    type: 'timeline',
    item: { type: 'assistant_message', text: 'reply-A', messageId: 'a1' },
  })
  await engine.gates.waitFor('first_frame')
  engine.gates.release('first_frame')
  await firstFrameTask

  const permTask = engine.emitWithGate('permission_request', {
    type: 'permission_requested',
    request: {
      id: 'perm-1',
      provider: 'codex',
      name: 'write',
      kind: 'tool',
      actions: [
        { id: 'allow-once', label: 'Allow', behavior: 'allow' },
        { id: 'deny', label: 'Deny', behavior: 'deny' },
      ],
    },
  })
  await engine.gates.waitFor('permission_request')
  engine.gates.release('permission_request')
  await permTask

  const terminalTask = engine.emitWithGate('terminal', { type: 'turn_completed', turnId: 'turn-A' })
  await engine.gates.waitFor('terminal')
  engine.gates.release('terminal')
  await terminalTask

  await drivePromise
  assert.equal(engine.subscribeCount, 1)
  assert.equal(engine.releaseCount, 1)
  assert.equal(engine.openSubscriptions, 0)
  assert.equal(engine.permissionResponses.length, 1)
  assert.equal(collector.boundaryWrites.length, 1)
  assert.equal(collector.visibleMessages().length, 2)
  assert.deepEqual(engine.gates.reached.map(entry => entry.gate), [
    'subscribed',
    'received',
    'first_frame',
    'permission_request',
    'terminal',
  ])
})

test('ACP echo fixture honors AAID_ECHO_CONTROL_DIR pause gates without touching product code', async () => {
  await withTempDir(async (dir) => {
    const eventsFile = join(dir, 'events.jsonl')
    const child = spawn(process.execPath, [AGENT], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        AAID_ECHO_CONTROL_DIR: dir,
        AAID_ECHO_PAUSE_GATES: 'session_ready,received,first_frame,permission_request,terminal',
        AAID_ECHO_GATE_TIMEOUT_MS: '10000',
      },
    })
    const pending = new Map()
    const notifications = []
    let sequence = 0
    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let idx = buffer.indexOf('\n')
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (line.length > 0) {
          const message = JSON.parse(line)
          if (message.method === 'session/update') notifications.push(message.params.update)
          else if (message.method === 'session/request_permission') {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } })}\n`)
          } else if (message.id !== undefined && pending.has(message.id)) {
            const resolve = pending.get(message.id)
            pending.delete(message.id)
            resolve(message)
          }
        }
        idx = buffer.indexOf('\n')
      }
    })
    const request = (method, params) => new Promise((resolve) => {
      const id = ++sequence
      pending.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
    const release = (gate) => writeFile(join(dir, `release-${gate}`), '', 'utf8')
    try {
      await request('initialize', { protocolVersion: 1 })
      const sessionPromise = request('session/new', { cwd: ROOT })
      await waitForFileLine(eventsFile, row => row.gate === 'session_ready')
      await release('session_ready')
      const session = await sessionPromise

      const promptPromise = request('session/prompt', {
        sessionId: session.result.sessionId,
        prompt: [{ type: 'text', text: 'permission write notes.txt' }],
      })
      for (const gate of ['received', 'first_frame', 'permission_request', 'terminal']) {
        await waitForFileLine(eventsFile, row => row.gate === gate)
        await release(gate)
      }
      const answered = await promptPromise
      assert.equal(answered.result.stopReason, 'end_turn')
      const { rows } = await waitForFileLine(eventsFile, row => row.gate === 'terminal')
      assert.deepEqual(rows.map(row => row.gate), [
        'session_ready',
        'received',
        'first_frame',
        'permission_request',
        'terminal',
      ])
      assert.ok(notifications.some(u => u.sessionUpdate === 'agent_message_chunk' && u.content.text.includes('permission: granted')))
    } finally {
      child.stdin.end()
      await new Promise(resolve => {
        child.once('exit', resolve)
        setTimeout(() => { child.kill('SIGKILL'); resolve() }, 2_000).unref()
      })
    }
  })
})
