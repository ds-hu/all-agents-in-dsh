/**
 * Unit tests for `InteractionBridge` tool-approval routing, validation
 * fallbacks, answer decoding, and cancellation.
 *
 * @module all-agents-in-dsh/test/interaction-bridge
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { InteractionBridge } from '../lib/host/runtime/interaction-bridge.js'

const dummyAgent = { id: 'agent-1' }

function makeBridge(onAsk) {
  const calls = []
  const logs = []
  const bridge = new InteractionBridge({
    ctx: {
      userQuestions: {
        async ask(req) {
          calls.push(req)
          return onAsk(req)
        },
      },
    },
    logger: {
      add(level, message) {
        logs.push({ level, message })
      },
    },
  })
  return { bridge, calls, logs }
}

test('2-option tool request routes to approval intent with subject and no icon', async () => {
  const { bridge, calls } = makeBridge((req) => ({
    answers: [{ id: req.questions[0].id, selected: ['Allow'] }],
  }))
  const controller = new AbortController()
  const response = await bridge.handleRequest('s-1', {
    id: 'req-1',
    provider: 'codex',
    name: 'shell',
    kind: 'tool',
    title: 'Run command',
    detail: { kind: 'shell', command: 'npm test', cwd: '/repo' },
    actions: [
      { id: 'opt-allow', label: 'Allow', behavior: 'allow' },
      { id: 'opt-deny', label: 'Deny', behavior: 'deny' },
    ],
  }, dummyAgent, controller.signal)

  assert.equal(calls.length, 1)
  const item = calls[0].questions[0]
  assert.equal(item.id, 'aaid-perm:req-1')
  assert.deepEqual(item.intent, {
    kind: 'approval',
    approve: 'Allow',
    reject: 'Deny',
    subject: { name: 'npm test' },
  })
  assert.equal('icon' in item.intent.subject, false)
  assert.deepEqual(response, { behavior: 'allow', selectedActionId: 'opt-allow' })
})

test('4-option tool request extracts remember pair and decodes persistent denial', async () => {
  const { bridge, calls } = makeBridge((req) => ({
    answers: [{ id: req.questions[0].id, selected: ['Always deny'] }],
  }))
  const controller = new AbortController()
  const response = await bridge.handleRequest('s-1', {
    id: 'req-4',
    provider: 'claude',
    name: 'Write',
    kind: 'tool',
    title: 'Write file',
    detail: { kind: 'write', filePath: 'src/a.ts', content: 'export const x = 1' },
    actions: [
      { id: 'allow-once', label: 'Allow once', behavior: 'allow' },
      { id: 'allow-always', label: 'Always allow', behavior: 'allow' },
      { id: 'deny-once', label: 'Deny once', behavior: 'deny' },
      { id: 'deny-always', label: 'Always deny', behavior: 'deny' },
    ],
  }, dummyAgent, controller.signal)

  const item = calls[0].questions[0]
  assert.equal(item.id, 'aaid-perm:req-4')
  assert.deepEqual(item.intent, {
    kind: 'approval',
    approve: 'Allow once',
    reject: 'Deny once',
    remember: { approve: 'Always allow', reject: 'Always deny' },
    subject: { name: 'src/a.ts' },
  })
  assert.equal(response.behavior, 'deny')
  assert.equal(response.selectedActionId, 'deny-always')
})

test('3-option ACP tool request degrades safely to generic aaid-choice question', async () => {
  const { bridge, calls } = makeBridge((req) => ({
    answers: [{ id: req.questions[0].id, selected: ['Allow always'] }],
  }))
  const controller = new AbortController()
  const response = await bridge.handleRequest('s-1', {
    id: 'req-3',
    provider: 'acp',
    name: 'exec',
    kind: 'tool',
    title: 'Run shell',
    detail: { kind: 'shell', command: 'ls -la' },
    actions: [
      { id: 'allow_once', label: 'Allow once', behavior: 'allow' },
      { id: 'allow_always', label: 'Allow always', behavior: 'allow' },
      { id: 'reject_once', label: 'Reject', behavior: 'deny' },
    ],
  }, dummyAgent, controller.signal)

  const item = calls[0].questions[0]
  assert.equal(item.id, 'aaid-choice:req-3')
  assert.equal(item.intent, undefined)
  assert.deepEqual(response, { behavior: 'allow', selectedActionId: 'allow_always' })
})

test('tool request without detail degrades safely to generic aaid-choice question', async () => {
  const { bridge, calls } = makeBridge((req) => ({
    answers: [{ id: req.questions[0].id, selected: ['Deny'] }],
  }))
  const controller = new AbortController()
  const response = await bridge.handleRequest('s-1', {
    id: 'req-empty',
    provider: 'codex',
    name: 'exec',
    kind: 'tool',
    actions: [
      { id: 'a', label: 'Allow', behavior: 'allow' },
      { id: 'd', label: 'Deny', behavior: 'deny' },
    ],
  }, dummyAgent, controller.signal)

  assert.equal(calls[0].questions[0].id, 'aaid-choice:req-empty')
  assert.equal(calls[0].questions[0].intent, undefined)
  assert.equal(response.behavior, 'deny')
  assert.equal(response.selectedActionId, 'd')
})

test('cancel aborts active ask and denies queued requests', async () => {
  const { bridge } = makeBridge(() => new Promise(() => {}))
  const controller = new AbortController()
  const first = bridge.handleRequest('s-1', {
    id: 'r1',
    provider: 'codex',
    name: 'exec',
    kind: 'tool',
    detail: { kind: 'shell', command: 'echo 1' },
    actions: [
      { id: 'a', label: 'Allow', behavior: 'allow' },
      { id: 'd', label: 'Deny', behavior: 'deny' },
    ],
  }, dummyAgent, controller.signal)
  const second = bridge.handleRequest('s-1', {
    id: 'r2',
    provider: 'codex',
    name: 'exec',
    kind: 'tool',
    detail: { kind: 'shell', command: 'echo 2' },
    actions: [
      { id: 'a', label: 'Allow', behavior: 'allow' },
      { id: 'd', label: 'Deny', behavior: 'deny' },
    ],
  }, dummyAgent, controller.signal)

  assert.equal(bridge.pending('s-1').length, 2)
  bridge.cancel('s-1', 'User stopped turn')
  const [res1, res2] = await Promise.all([first, second])
  assert.deepEqual(res1, { behavior: 'deny', message: 'User stopped turn', interrupt: true })
  assert.deepEqual(res2, { behavior: 'deny', message: 'User stopped turn', interrupt: true })
  assert.equal(bridge.pending('s-1').length, 0)
})

test('PR 09: duplicate labels are disambiguated by action id and never dropped', async () => {
  const { bridge, calls } = makeBridge((req) => ({
    answers: [{ id: req.questions[0].id, selected: [req.questions[0].options[1].label] }],
  }))
  const response = await bridge.handleRequest('s-dup', {
    id: 'req-dup',
    provider: 'acp',
    name: 'exec',
    kind: 'tool',
    detail: { kind: 'shell', command: 'echo hi' },
    actions: [
      { id: 'allow-one', label: '允许', behavior: 'allow' },
      { id: 'allow-all', label: '允许', behavior: 'allow' },
    ],
  }, dummyAgent, new AbortController().signal, { bindingGeneration: 1, agentId: 'a1' })
  assert.equal(calls[0].questions[0].options.length, 2, 'second duplicate-label action must not be dropped')
  assert.deepEqual(response, { behavior: 'allow', selectedActionId: 'allow-all' })
})

test('PR 09: resolveExternal settles only the matching head ask while leaving queued ask alive', async () => {
  let askCount = 0
  let resolveSecond
  const secondAnswer = new Promise((resolve) => { resolveSecond = resolve })
  const { bridge } = makeBridge((req) => {
    askCount += 1
    if (askCount === 1) {
      return new Promise((_resolve, reject) => {
        req.signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    }
    return secondAnswer
  })
  const owner = { bindingGeneration: 2, agentId: 'agent-2' }
  const first = bridge.handleRequest('s-ext', {
    id: 'req-head', provider: 'codex', name: 'exec', kind: 'tool',
    detail: { kind: 'shell', command: 'rm a' },
    actions: [{ id: 'a', label: 'Allow', behavior: 'allow' }, { id: 'd', label: 'Deny', behavior: 'deny' }],
  }, dummyAgent, new AbortController().signal, owner)
  const second = bridge.handleRequest('s-ext', {
    id: 'req-next', provider: 'codex', name: 'exec', kind: 'tool',
    detail: { kind: 'shell', command: 'rm b' },
    actions: [{ id: 'a2', label: 'Allow', behavior: 'allow' }, { id: 'd2', label: 'Deny', behavior: 'deny' }],
  }, dummyAgent, new AbortController().signal, owner)

  // Wrong owner must NOT settle the live request.
  assert.equal(bridge.resolveExternal('s-ext', 'req-head', { bindingGeneration: 1, agentId: 'agent-2' }), false)
  // Matching owner settles ONLY the head request; second ask proceeds and completes.
  assert.equal(bridge.resolveExternal('s-ext', 'req-head', owner), true)
  const res1 = await first
  assert.equal(res1.behavior, 'deny')
  assert.equal(res1.interrupt, false)

  for (let i = 0; i < 20 && askCount < 2; i += 1) await new Promise((resolve) => setImmediate(resolve))
  resolveSecond({ answers: [{ id: 'aaid-perm:req-next', selected: ['Allow'] }] })
  const res2 = await second
  assert.deepEqual(res2, { behavior: 'allow', selectedActionId: 'a2' })
  assert.equal(bridge.pending('s-ext').length, 0)
})
