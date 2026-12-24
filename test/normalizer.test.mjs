/**
 * Hostile-payload tolerance + normalization for the Paseo wire vocabulary.
 *
 * Ported from `test/model.test.mjs` (same junk-tolerance assertions, new module
 * path `lib/host/paseo/normalizer.js`), extended with the Phase 1 shapes:
 * capabilities/rewind, MCP identity, every tool-call detail variant, timeline
 * items, permission requests, queue/background/subagent lists, and usage.
 * A field arriving as `null`, a list arriving as an object, or a status this
 * build never heard of must degrade to "not shown" — never a thrown error.
 *
 * @module all-agents-in-dsh/test/normalizer
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  agentControlOf,
  agentListOf,
  agentSnapshotOf,
  arrayField,
  backgroundListOf,
  booleanField,
  capabilitiesOf,
  controlListOf,
  isRecord,
  mcpIdentityOf,
  modeListOf,
  modelListOf,
  numberField,
  permissionRequestOf,
  providerEntriesOf,
  queueSnapshotOf,
  rewindSurfaceOf,
  stringField,
  subagentListOf,
  timelineItemOf,
  timelineListOf,
  toolCallDetailOf,
  usageOf,
  usageReportListOf,
} from '../lib/host/paseo/normalizer.js'

test('records are objects and never arrays', () => {
  assert.equal(isRecord({}), true)
  assert.equal(isRecord([]), false)
  assert.equal(isRecord(null), false)
  assert.equal(isRecord('x'), false)
})

test('field readers ignore the wrong type instead of coercing', () => {
  const value = { text: 'a', count: 3, list: [1], broken: null, flag: true }
  assert.equal(stringField(value, 'text'), 'a')
  assert.equal(stringField(value, 'broken'), undefined)
  assert.equal(numberField(value, 'count'), 3)
  assert.equal(numberField(value, 'text'), undefined)
  assert.equal(numberField({ count: Number.POSITIVE_INFINITY }, 'count'), undefined)
  assert.equal(booleanField(value, 'flag'), true)
  assert.equal(booleanField(value, 'text'), undefined)
  assert.deepEqual(arrayField(value, 'list'), [1])
  assert.equal(arrayField(value, 'text'), undefined)
})

test('a provider snapshot is accepted in either envelope', () => {
  const entries = [{ provider: 'codex', status: 'ready', enabled: true }]
  assert.equal(providerEntriesOf({ entries }).length, 1)
  assert.equal(providerEntriesOf({ providers: entries }).length, 1)
  assert.equal(providerEntriesOf(entries).length, 1)
  assert.equal(providerEntriesOf({ snapshot: { providers: entries } }).length, 1)
})

test('malformed providers are dropped, not rendered', () => {
  assert.deepEqual(providerEntriesOf({ entries: [{ status: 'ready' }, 42, null] }), [])
  assert.deepEqual(providerEntriesOf(null), [])
  assert.deepEqual(providerEntriesOf('providers'), [])
})

test('model and mode lists keep only usable entries', () => {
  const models = [{ id: 'gpt-5', label: 'GPT-5', provider: 'codex' }, { id: 'no-label' }]
  assert.equal(modelListOf({ models }).length, 1)
  assert.equal(modelListOf(models).length, 1)
  assert.equal(modelListOf({ models: models[0] }).length, 0)
  const modes = [{ id: 'plan', label: 'Plan' }, { id: 'broken' }]
  assert.equal(modeListOf({ modes }).length, 1)
  assert.equal(modeListOf(modes).length, 1)
  assert.deepEqual(modeListOf(undefined), [])
})

test('an agent snapshot needs an identity and normalizes its status', () => {
  const snapshot = agentSnapshotOf({
    agent: { id: 'agent-1', provider: 'claude', cwd: '/repo', model: 'sonnet', status: 'hibernating', currentModeId: null },
  })
  assert.equal(snapshot?.id, 'agent-1')
  assert.equal(snapshot?.provider, 'claude')
  assert.equal(snapshot?.cwd, '/repo')
  assert.equal(snapshot?.model, 'sonnet')
  assert.equal(snapshot?.status, 'idle') // unknown lifecycle state reads as idle, never crashes the badge
  assert.equal(snapshot?.currentModeId, null)
})

test('a snapshot without an id is not an agent', () => {
  assert.equal(agentSnapshotOf({ provider: 'codex' }), undefined)
  assert.equal(agentSnapshotOf(undefined), undefined)
})

test('an agent list tolerates a bare array, an envelope, and junk', () => {
  const agents = [{ id: 'a' }, { id: 'b' }, { provider: 'no-id' }]
  assert.equal(agentListOf(agents).length, 2)
  assert.equal(agentListOf({ agents }).length, 2)
  assert.deepEqual(agentListOf({ agents: 'nope' }), [])
  assert.deepEqual(agentListOf(null), [])
})

test('capabilities resolve to booleans and rewind surface derives from the trio', () => {
  const none = capabilitiesOf({ supportsStreaming: true, supportsRewindConversation: 'yes' })
  assert.equal(none.supportsStreaming, true)
  assert.equal(none.supportsRewindConversation, false) // non-boolean junk never advertises rewind
  assert.equal(rewindSurfaceOf(none), null)
  assert.equal(rewindSurfaceOf(capabilitiesOf({ capabilities: { supportsRewindFiles: true } })), 'files')
  assert.equal(rewindSurfaceOf(capabilitiesOf({ supportsRewindConversation: true })), 'conversation')
  assert.equal(rewindSurfaceOf(capabilitiesOf({ supportsRewindConversation: true, supportsRewindFiles: true })), 'both')
  assert.equal(rewindSurfaceOf(capabilitiesOf({ supportsRewindBoth: true })), 'both')
  assert.equal(rewindSurfaceOf(capabilitiesOf(null)), null)
  assert.equal(capabilitiesOf('junk').supportsToolInvocations, false)
})

test('option controls normalize toggle/select and drop broken rows', () => {
  const controls = controlListOf({ controls: [
    { type: 'toggle', key: 'fast', label: 'Fast', defaultValue: true },
    { type: 'select', key: 'tier', label: 'Tier', desktopTrigger: 'icon', choices: [{ value: 'a', label: 'A' }, { value: 'b' }, 'junk'] },
    { type: 'nope', key: 'x', label: 'X' },
    { type: 'toggle', key: 'no-label' },
    42,
  ] })
  assert.equal(controls.length, 2)
  assert.deepEqual(controls[0], { type: 'toggle', key: 'fast', label: 'Fast', defaultValue: true })
  assert.deepEqual(controls[1], { type: 'select', key: 'tier', label: 'Tier', choices: [{ value: 'a', label: 'A' }], desktopTrigger: 'icon' })
})

test('a control snapshot carries controls, capabilities, and rewind gating', () => {
  const snap = agentControlOf({ agent: {
    id: 'a1', provider: 'claude', status: 'running', model: 'sonnet', cwd: '/repo',
    features: [{ type: 'toggle', id: 'plan', label: 'Plan', value: false }],
    controls: [{ type: 'toggle', key: 'ultracode', label: 'Ultracode' }],
    capabilities: { supportsStreaming: true, supportsRewindBoth: true },
    options: { ultracode: false },
    lastUsage: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 },
    backgroundWork: { count: 1 },
  } })
  assert.equal(snap?.running, true)
  assert.equal(snap?.controls.length, 1)
  assert.equal(snap?.capabilities.supportsRewindBoth, true)
  assert.equal(rewindSurfaceOf(snap.capabilities), 'both')
  assert.deepEqual(snap?.usage, { inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 })
  assert.equal(snap?.backgroundCount, 1)
})

test('mcp identity reads item-first, then detail fallbacks, else undefined', () => {
  assert.deepEqual(mcpIdentityOf({ mcp: { server: 'acme', tool: 'ping' } }), { server: 'acme', tool: 'ping' })
  assert.deepEqual(mcpIdentityOf({ mcp: { server: 'item', tool: 'a' }, detail: { mcp: { server: 'detail', tool: 'b' } } }), { server: 'item', tool: 'a' })
  assert.deepEqual(mcpIdentityOf({ detail: { mcp: { server: 'srv', tool: 'run' } } }), { server: 'srv', tool: 'run' })
  assert.deepEqual(mcpIdentityOf({ detail: { type: 'mcp', server: 'srv', tool: 'run' } }), { server: 'srv', tool: 'run' })
  assert.equal(mcpIdentityOf({ mcp: { server: 42, tool: 'ping' } }), undefined)
  assert.equal(mcpIdentityOf({ detail: { type: 'shell', command: 'ls' } }), undefined)
  assert.equal(mcpIdentityOf(null), undefined)
})

test('tool detail: shell/read/edit/write keep typed fields, junk dropped', () => {
  assert.deepEqual(toolCallDetailOf({ type: 'shell', command: 'ls', cwd: '/r', output: 'ok', exitCode: 0 }), { kind: 'shell', command: 'ls', cwd: '/r', output: 'ok', exitCode: 0 })
  assert.deepEqual(toolCallDetailOf({ type: 'shell', command: 'ls', exitCode: null }), { kind: 'shell', command: 'ls', exitCode: null })
  assert.deepEqual(toolCallDetailOf({ type: 'shell', command: 'ls', exitCode: '0' }), { kind: 'shell', command: 'ls' })
  assert.deepEqual(toolCallDetailOf({ type: 'read', filePath: '/f', content: 'x', offset: 3, limit: '9' }), { kind: 'read', filePath: '/f', content: 'x', offset: 3 })
  assert.deepEqual(toolCallDetailOf({ type: 'edit', filePath: '/f', oldString: 'a', newString: 'b' }), { kind: 'edit', filePath: '/f', oldString: 'a', newString: 'b' })
  assert.deepEqual(toolCallDetailOf({ type: 'write', filePath: '/f', content: 'hi' }), { kind: 'write', filePath: '/f', content: 'hi' })
})

test('tool detail: search modes, fetch, worktree, sub-agent, plain text, plan, unknown', () => {
  const search = toolCallDetailOf({ type: 'search', query: 'find', toolName: 'grep', mode: 'content', filePaths: ['/a', 7], webResults: [{ title: 'T', url: 'u' }, { title: 'no-url' }], numMatches: 2, truncated: true, bogusMode: 'count' })
  assert.deepEqual(search, { kind: 'search', query: 'find', toolName: 'grep', mode: 'content', filePaths: ['/a'], webResults: [{ title: 'T', url: 'u' }], numMatches: 2, truncated: true })
  assert.equal(toolCallDetailOf({ type: 'search', query: 'q', toolName: 'nope', mode: 'weird' }).mode, undefined)
  assert.deepEqual(toolCallDetailOf({ type: 'fetch', url: 'https://x', code: 200, result: 'body' }), { kind: 'fetch', url: 'https://x', code: 200, result: 'body' })
  const wt = toolCallDetailOf({ type: 'worktree_setup', worktreePath: '/w', branchName: 'b', log: 'l', commands: [{ command: 'git', cwd: '/w', log: '', status: 'weird', exitCode: 'x' }, 'junk'] })
  assert.deepEqual(wt, { kind: 'worktree_setup', worktreePath: '/w', branchName: 'b', log: 'l', commands: [{ index: 0, command: 'git', cwd: '/w', log: '', status: 'running', exitCode: null }] })
  assert.deepEqual(toolCallDetailOf({ type: 'sub_agent', description: 'child', childSessionId: 'c1', actions: [{ toolName: 'read', summary: 's' }] }), { kind: 'sub_agent', description: 'child', childSessionId: 'c1', actions: [{ index: 0, toolName: 'read', summary: 's' }] })
  assert.deepEqual(toolCallDetailOf({ type: 'plain_text', label: 'L', text: 't' }), { kind: 'plain_text', label: 'L', text: 't' })
  assert.deepEqual(toolCallDetailOf({ type: 'plan', text: 'steps' }), { kind: 'plan', text: 'steps' })
  assert.deepEqual(toolCallDetailOf({ type: 'brand_new', input: { a: 1 }, output: null }), { kind: 'unknown', input: { a: 1 }, output: null })
  assert.deepEqual(toolCallDetailOf({ input: 1 }), { kind: 'unknown', input: 1, output: undefined })
  assert.equal(toolCallDetailOf(null), undefined)
  assert.equal(toolCallDetailOf('shell'), undefined)
})

test('timeline items normalize every kind and drop junk', () => {
  assert.deepEqual(timelineItemOf({ type: 'user_message', text: 'hi', messageId: 'm1', images: [{ id: 'i1', fileName: 'a.png', mimeType: 'image/png', size: 3, path: '/p' }, { noId: true }] }), { kind: 'user_message', text: 'hi', messageId: 'm1', images: [{ id: 'i1', fileName: 'a.png', mimeType: 'image/png', size: 3, path: '/p' }] })
  assert.deepEqual(timelineItemOf({ type: 'assistant_message', text: 'yo' }), { kind: 'assistant_message', text: 'yo' })
  assert.deepEqual(timelineItemOf({ type: 'reasoning', text: 'hmm' }), { kind: 'reasoning', text: 'hmm' })
  const tool = timelineItemOf({ type: 'tool_call', callId: 'c1', name: 'mcp__acme__ping', status: 'completed', mcp: { server: 'acme', tool: 'ping' }, detail: { type: 'unknown', input: {}, output: null } })
  assert.equal(tool?.kind, 'tool_call')
  assert.equal(tool?.status, 'completed')
  assert.deepEqual(tool?.mcp, { server: 'acme', tool: 'ping' })
  assert.equal(timelineItemOf({ type: 'tool_call', name: 'no-id' }), undefined)
  assert.deepEqual(timelineItemOf({ type: 'todo', items: [{ text: 'a', status: 'in_progress' }, { text: '' }, { text: 'b', completed: true }] }), { kind: 'todo', items: [{ text: 'a', completed: false, status: 'in_progress' }, { text: 'b', completed: true }] })
  assert.deepEqual(timelineItemOf({ type: 'error', message: 'boom' }), { kind: 'error', message: 'boom' })
  assert.deepEqual(timelineItemOf({ type: 'notification', level: 'shout', message: 'n' }), { kind: 'notification', level: 'info', message: 'n' })
  assert.deepEqual(timelineItemOf({ type: 'compaction', status: 'loading', trigger: 'auto', preTokens: 9 }), { kind: 'compaction', status: 'loading', trigger: 'auto', preTokens: 9 })
  assert.deepEqual(timelineItemOf({ type: 'plugin', id: 'p1', pluginId: 'pl', kind: 'hud', version: 2, data: { x: 1 } }), { kind: 'plugin', id: 'p1', pluginId: 'pl', pluginKind: 'hud', version: 2, data: { x: 1 } })
  const sw = timelineItemOf({ type: 'provider_switch', fromProvider: 'a', toProvider: 'b', context: { includedItems: 3, truncated: true, charCount: 10, budgetChars: 100 } })
  assert.equal(sw?.kind, 'provider_switch')
  assert.equal(sw?.fromModel, null)
  assert.equal(timelineItemOf({ type: 'teleport' }), undefined)
  assert.equal(timelineItemOf(42), undefined)
})

test('timeline list tolerates bare array, envelope, and junk rows', () => {
  const rows = [{ type: 'reasoning', text: 'r' }, { type: 'nope' }, null, { type: 'error', message: 'e' }]
  assert.equal(timelineListOf(rows).length, 2)
  assert.equal(timelineListOf({ items: rows }).length, 2)
  assert.equal(timelineListOf({ timeline: rows }).length, 2)
  assert.deepEqual(timelineListOf('junk'), [])
})

test('permission requests normalize actions/detail and fall back kind to other', () => {
  const req = permissionRequestOf({ request: {
    id: 'r1', provider: 'claude', name: 'AskUserQuestion', kind: 'question', title: 'Pick',
    input: { questions: [] },
    detail: { type: 'plain_text', text: 't' },
    actions: [
      { id: 'a1', label: 'Allow', behavior: 'allow', variant: 'primary' },
      { id: 'a2', label: 'Nope', behavior: 'maybe' },
      { id: 'a3', label: 'Deny', behavior: 'deny', variant: 'weird', intent: 'dismiss' },
    ],
  } })
  assert.equal(req?.kind, 'question')
  assert.deepEqual(req?.detail, { kind: 'plain_text', text: 't' })
  assert.deepEqual(req?.actions, [
    { id: 'a1', label: 'Allow', behavior: 'allow', variant: 'primary' },
    { id: 'a3', label: 'Deny', behavior: 'deny', intent: 'dismiss' },
  ])
  assert.equal(permissionRequestOf({ id: 'r2', name: 'x', kind: 'mystery' })?.kind, 'other')
  assert.equal(permissionRequestOf({ name: 'no-id' }), undefined)
  assert.equal(permissionRequestOf(null), undefined)
})

test('queue snapshots sort by seq, map senders, and drop id-less rows', () => {
  const snap = queueSnapshotOf({ held: true, items: [
    { id: 'q2', seq: 2, text: 'second', sender: { kind: 'agent_message', title: 'Parent' }, state: 'dispatching' },
    { id: 'q1', seq: 1, text: 'first', sender: { kind: 'user' } },
    { seq: 0, text: 'no id' },
    { id: 'q3', seq: 3, text: 'third', sender: { kind: 'change_request_update' }, held: true },
  ] })
  assert.equal(snap.held, true)
  assert.deepEqual(snap.items.map(i => i.id), ['q1', 'q2', 'q3'])
  assert.equal(snap.items[1].sender, 'agent')
  assert.equal(snap.items[1].senderLabel, 'Parent')
  assert.equal(snap.items[1].state, 'dispatching')
  assert.equal(snap.items[2].sender, 'other')
  assert.equal(snap.items[2].held, true)
  assert.deepEqual(queueSnapshotOf(null), { held: false, items: [] })
  assert.equal(queueSnapshotOf([{ id: 'b1', seq: 1, text: 'x', sender: { kind: 'agent_notification', title: 'N' } }]).items[0].sender, 'notification')
})

test('background list keeps the wire item and derives a readable title', () => {
  const wire = { id: 'bg1', kind: 'shell', description: null, command: 'sleep 5', startedAt: '2024-01-01T00:00:00.000Z', canStop: true, stopToken: 'tok' }
  const list = backgroundListOf({ items: [wire, { kind: 'monitor' }, { id: 'bg2', kind: 'task', description: 'Build' }, 'junk'] })
  assert.equal(list.length, 2)
  assert.equal(list[0].title, 'sleep 5') // null description falls through to command
  assert.equal(list[0].status, 'running')
  assert.equal(list[0].kind, 'shell')
  assert.equal(list[0].startedAt, '2024-01-01T00:00:00.000Z')
  assert.equal(list[0].canStop, true)
  assert.equal(list[0].wire.stopToken, 'tok')
  assert.equal(list[1].title, 'Build')
  assert.equal(list[1].status, 'running')
  assert.equal(list[1].kind, 'task')
  assert.deepEqual(backgroundListOf(null), [])
})

test('subagent descriptors normalize parent/status/timestamps and drop id-less rows', () => {
  const list = subagentListOf({ subagents: [
    { id: 's1', parentSubagentId: 's0', parentAgentId: 'a1', provider: 'claude', title: 'Child', status: 'completed', toolCallId: 't1', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: 'junk' },
    { id: 's2', status: 'sleeping' },
    { title: 'no id' },
  ] })
  assert.equal(list.length, 2)
  assert.equal(list[0].parentId, 's0')
  assert.equal(list[0].parentAgentId, 'a1')
  assert.equal(list[0].provider, 'claude')
  assert.equal(list[0].status, 'completed')
  assert.equal(list[0].createdAt, 1704067200000)
  assert.equal(list[0].updatedAt, 0)
  assert.equal(list[1].status, 'running') // unknown status reads as running
  assert.equal(list[1].title, null)
  assert.equal(subagentListOf([{ id: 's3', status: 'failed' }])[0].status, 'failed')
})

test('usage keeps inputTokens/cachedInputTokens and drops junk or invented buckets', () => {
  assert.deepEqual(usageOf({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 5, totalCostUsd: 0.01, contextWindowMaxTokens: 200000, contextWindowUsedTokens: 140 }), { inputTokens: 100, cachedInputTokens: 40, outputTokens: 5, totalCostUsd: 0.01, contextWindowMaxTokens: 200000, contextWindowUsedTokens: 140 })
  assert.deepEqual(usageOf({ inputTokens: '100', outputTokens: 2 }), { outputTokens: 2 })
  assert.equal(usageOf({ uncachedInputTokens: 5 }), undefined) // no such bucket in the DSH/Paseo accounting
  assert.equal(usageOf({}), undefined)
  assert.equal(usageOf(null), undefined)
  assert.equal(usageOf({ inputTokens: Number.NaN }), undefined)
})

test('usage report entries need id + known status; junk rows dropped', () => {
  const good = { id: 'u1', fetchedAt: '2024-01-01T00:00:00.000Z', sourceId: 's', sourceLabel: 'S', report: { status: 'available', windows: [{ id: 'w', label: '5h', usedPct: 10 }] } }
  const list = usageReportListOf({ reports: [good, { id: 'u2', report: { status: 'mystery' } }, { report: { status: 'error', error: 'x' } }, null] })
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'u1')
  assert.equal(usageReportListOf([good]).length, 1)
  assert.deepEqual(usageReportListOf(undefined), [])
})
