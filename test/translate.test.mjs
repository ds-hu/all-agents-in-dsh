/**
 * Paseo timeline entry → DSH tool-call projection.
 *
 * This translation is the only place where the external agent's vocabulary meets
 * DSH's cards, so it is tested per detail variant rather than per code path: a
 * new Paseo detail type must fall back to the generic card *and* keep the raw
 * payload reachable, or the user loses the only view of what the agent did.
 *
 * @module all-agents-in-dsh/test/translate
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_FIELD_CHARS,
  firstLine,
  translateNotification,
  translatePlan,
  translateToolCall,
  truncate,
} from '../lib/host/translate.js'

/**
 * Build one tool-call timeline entry.
 *
 * @param {object} detail - Paseo `ToolCallDetail`.
 * @param {object} [overrides] - extra item fields.
 * @returns {object} a `tool_call` timeline entry.
 */
function call(detail, overrides = {}) {
  return { type: 'tool_call', callId: 'call-1', name: 'shell', detail, status: 'completed', error: null, ...overrides }
}

test('a shell call becomes a shell card with its exit code', () => {
  const translated = translateToolCall(call({ type: 'shell', command: 'npm test', cwd: '/repo', output: 'ok', exitCode: 0 }))
  assert.equal(translated.name, 'aaid_shell')
  assert.equal(translated.callId, 'call-1')
  assert.equal(translated.isError, false)
  assert.deepEqual(translated.meta, { kind: 'shell', command: 'npm test', cwd: '/repo', output: 'ok', exitCode: 0 })
  assert.equal(translated.summary, 'npm test')
})

test('a non-zero exit code still counts as a successful call', () => {
  // DSH models a failed command as a successful tool call whose payload says so;
  // throwing instead would turn a red test suite into a model failure.
  const translated = translateToolCall(call({ type: 'shell', command: 'false', exitCode: 1 }))
  assert.equal(translated.isError, false)
  assert.deepEqual(translated.meta, { kind: 'shell', command: 'false', exitCode: 1 })
  assert.equal(translated.summary, 'exit 1')
})

test('read, edit and write calls carry their file path and diff', () => {
  const read = translateToolCall(call({ type: 'read', filePath: '/repo/a.ts', content: 'x', offset: 10, limit: 20 }))
  assert.equal(read.name, 'aaid_read')
  assert.equal(read.summary, '/repo/a.ts')
  assert.deepEqual(read.meta, { kind: 'read', filePath: '/repo/a.ts', content: 'x', offset: 10, limit: 20 })

  const edit = translateToolCall(call({ type: 'edit', filePath: '/repo/b.ts', oldString: 'a', newString: 'b', unifiedDiff: '@@' }))
  assert.equal(edit.name, 'aaid_edit')
  assert.deepEqual(edit.meta, {
    kind: 'edit',
    filePath: '/repo/b.ts',
    oldString: 'a',
    newString: 'b',
    unifiedDiff: '@@',
  })

  const write = translateToolCall(call({ type: 'write', filePath: '/repo/c.ts', content: 'hello' }))
  assert.equal(write.name, 'aaid_write')
  assert.deepEqual(write.meta, { kind: 'write', filePath: '/repo/c.ts', content: 'hello' })
})

test('a search call keeps web hits and file hits in one list', () => {
  const translated = translateToolCall(call({
    type: 'search',
    query: 'adapter',
    toolName: 'grep',
    filePaths: ['/repo/a.ts', '/repo/b.ts'],
    webResults: [{ title: 'Docs', url: 'https://example.test/docs' }],
    numFiles: 2,
    numMatches: 5,
  }))
  assert.equal(translated.name, 'aaid_search')
  assert.equal(translated.summary, 'adapter')
  assert.deepEqual(translated.meta, {
    kind: 'search',
    query: 'adapter',
    toolName: 'grep',
    hits: [
      { title: 'Docs', url: 'https://example.test/docs' },
      { title: '/repo/a.ts', path: '/repo/a.ts' },
      { title: '/repo/b.ts', path: '/repo/b.ts' },
    ],
    numFiles: 2,
    numMatches: 5,
  })
})

test('a fetch call keeps the status and body', () => {
  const translated = translateToolCall(call({
    type: 'fetch',
    url: 'https://example.test/x',
    code: 200,
    codeText: 'OK',
    bytes: 12,
    result: 'body',
  }))
  assert.equal(translated.name, 'aaid_fetch')
  assert.equal(translated.summary, 'https://example.test/x')
  assert.deepEqual(translated.meta, {
    kind: 'fetch',
    url: 'https://example.test/x',
    code: 200,
    codeText: 'OK',
    bytes: 12,
    result: 'body',
  })
})

test('sub-agent and worktree calls become task cards', () => {
  const sub = translateToolCall(call({
    type: 'sub_agent',
    description: 'explore the repo',
    subAgentType: 'explorer',
    childSessionId: 'child-1',
    log: 'done',
  }))
  assert.equal(sub.name, 'aaid_task')
  assert.equal(sub.summary, 'explore the repo')
  assert.deepEqual(sub.meta, {
    kind: 'task',
    description: 'explore the repo',
    subAgentType: 'explorer',
    childSessionId: 'child-1',
    log: 'done',
  })

  const worktree = translateToolCall(call({
    type: 'worktree_setup',
    worktreePath: '/repo/.paseo/wt',
    branchName: 'aaid/test',
    log: 'checked out',
    commands: [],
  }))
  assert.equal(worktree.name, 'aaid_task')
  assert.equal(worktree.summary, '/repo/.paseo/wt')
  assert.deepEqual(worktree.meta?.kind, 'task')
})

test('an unknown detail still yields a generic card with the raw payload', () => {
  const translated = translateToolCall(call({ type: 'unknown', input: { a: 1 }, output: { b: 2 } }, { name: 'mystery' }))
  assert.equal(translated.name, 'aaid_tool')
  assert.deepEqual(translated.meta, { kind: 'generic', toolName: 'mystery', input: { a: 1 }, output: { b: 2 } })
  assert.equal(translated.summary, 'mystery')
  assert.match(translated.argumentsJson, /"detail"/)
})

test('failed and canceled calls are flagged, running ones are not', () => {
  assert.equal(translateToolCall(call({ type: 'shell', command: 'x' }, { status: 'failed', error: 'boom' })).isError, true)
  assert.equal(translateToolCall(call({ type: 'shell', command: 'x' }, { status: 'canceled' })).isError, true)
  const running = translateToolCall(call({ type: 'shell', command: 'x' }, { status: 'running' }))
  assert.equal(running.isError, false)
  assert.equal(running.status, 'running')
})

test('oversized fields are clamped, and the clamp says how much was dropped', () => {
  const body = 'a'.repeat(MAX_FIELD_CHARS + 100)
  assert.equal(truncate('short'), 'short')
  const clamped = truncate(body)
  assert.ok(clamped.length < body.length + 80)
  assert.match(clamped, /truncated 100 characters/)
  const translated = translateToolCall(call({ type: 'read', filePath: '/repo/a.ts', content: body }))
  assert.ok(translated.meta?.content.length < body.length)
})

test('summaries are one clamped line', () => {
  assert.equal(firstLine('first\nsecond'), 'first')
  assert.equal(firstLine('\n\n  third  \n'), 'third')
  assert.equal(firstLine('x'.repeat(400)).length, 161)
  assert.equal(firstLine(''), '')
})

test('plan rows drop empty text and normalize unknown states', () => {
  const plan = translatePlan([
    { text: 'step one', status: 'completed' },
    { text: '  ', status: 'pending' },
    { text: 'step two', completed: true },
    { text: 'step three', status: 'in_progress', activeForm: 'working', id: 'p3' },
  ])
  assert.deepEqual(plan, [
    { text: 'step one', status: 'completed' },
    { text: 'step two', status: 'completed' },
    { text: 'step three', status: 'in_progress', id: 'p3', activeForm: 'working' },
  ])
  assert.deepEqual(translatePlan(undefined), [])
})

test('a notice keeps its level and refuses empty text', () => {
  assert.deepEqual(translateNotification('warning', ' gateway slow '), {
    level: 'warning',
    kind: 'generic',
    message: 'gateway slow',
  })
  assert.equal(translateNotification('info', '   '), undefined)
  // An unknown level must not leak into the view as a new state.
  assert.equal(translateNotification('cosmic', 'hi')?.level, 'info')
})
