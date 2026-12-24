/**
 * Golden tests for the Paseo tool-call -> DSH wire mapping (ENGINE-DESIGN §3).
 *
 * Pure mapper, built output only (`lib/host/runtime/tool-mapper.js`): wire
 * names, `tool/call` arguments, the one-block assistant content, settled
 * `tool/result` payloads, and the clamping/budget rules. Where the code
 * narrows the design text (bash never emits `timeoutMs`; read `totalLines`
 * is the retained-window end), these goldens pin the code and the divergence
 * is reported alongside.
 *
 * @module all-agents-in-dsh/test/tool-mapper
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_ARRAY_ITEMS,
  MAX_FIELD_CHARS,
  MAX_META_BYTES,
  createToolResultEvent,
  mapToolResult,
  mappedToolName,
  toolCallArguments,
  toolCallContent,
  toolCallWire,
  toolResultFor,
  truncateField,
} from '../lib/host/runtime/tool-mapper.js'

/** One normalized tool-call entry; `over` overrides any field. */
const item = (detail, over = {}) => ({ kind: 'tool_call', callId: 'call-1', name: 'raw_name', status: 'completed', detail, ...over })
const shell = over => item({ kind: 'shell', command: 'ls -la', cwd: '/repo', output: 'ok', exitCode: 0 }, over)
const search = (extra, over) => item({ kind: 'search', query: 'needle', ...extra }, over)

test('clamp constants are the pinned budgets', () => {
  assert.equal(MAX_FIELD_CHARS, 60_000)
  assert.equal(MAX_META_BYTES, 256 * 1024)
  assert.equal(MAX_ARRAY_ITEMS, 200)
})

test('mappedToolName: the native eight', () => {
  assert.equal(mappedToolName(shell()), 'bash')
  assert.equal(mappedToolName(item({ kind: 'read', filePath: '/f.ts' })), 'read')
  assert.equal(mappedToolName(item({ kind: 'edit', filePath: '/f.ts' })), 'edit')
  assert.equal(mappedToolName(item({ kind: 'write', filePath: '/f.ts' })), 'write')
  assert.equal(mappedToolName(item({ kind: 'fetch', url: 'https://x' })), 'web_fetch')
  assert.equal(mappedToolName(search({ toolName: 'grep' })), 'grep')
  assert.equal(mappedToolName(search({ toolName: 'glob' })), 'glob')
  assert.equal(mappedToolName(search({ toolName: 'web_search' })), 'web_search')
})

test('mappedToolName: search kind resolves by mode, webResults, then bare content/paths', () => {
  assert.equal(mappedToolName(search({ mode: 'content' })), 'grep')
  assert.equal(mappedToolName(search({ mode: 'files_with_matches' })), 'glob')
  assert.equal(mappedToolName(search({ webResults: [{ title: 'T', url: 'https://u' }] })), 'web_search')
  assert.equal(mappedToolName(search({ content: 'src/a.ts:1:x' })), 'grep') // bare search with content
  assert.equal(mappedToolName(search({ filePaths: ['/a.ts'] })), 'glob') // bare search, paths only
})

test('mappedToolName: the paseo-only variants (11 detail kinds covered)', () => {
  assert.equal(mappedToolName(item({ kind: 'worktree_setup', worktreePath: '/w', branchName: 'b' })), 'paseo_worktree_setup')
  assert.equal(mappedToolName(item({ kind: 'sub_agent', description: 'child' })), 'paseo_subagent')
  assert.equal(mappedToolName(item({ kind: 'plan', text: 'steps' })), 'paseo_plan')
  assert.equal(mappedToolName(item({ kind: 'plain_text', text: 'hi' })), 'paseo_tool')
  assert.equal(mappedToolName(item({ kind: 'unknown', input: {}, output: null })), 'paseo_tool')
})

test('mappedToolName: item.mcp wins over every detail, including loose detail.mcp', () => {
  assert.equal(mappedToolName(shell({ mcp: { server: 'acme', tool: 'ping' } })), 'paseo_mcp')
  assert.equal(mappedToolName(item({ kind: 'shell', command: 'ls', mcp: { server: 's', tool: 't' } })), 'paseo_mcp')
  assert.equal(mappedToolName(item({ kind: 'plan', text: 'x' }, { mcp: { server: 's', tool: 't' } })), 'paseo_mcp')
})

test('mappedToolName: malformed details degrade to paseo_tool, never a native reject', () => {
  assert.equal(mappedToolName(item({ kind: 'shell', command: '  ' })), 'paseo_tool') // blank command
  assert.equal(mappedToolName(item({ kind: 'read', filePath: '' })), 'paseo_tool')
  assert.equal(mappedToolName(item({ kind: 'fetch', url: '' })), 'paseo_tool')
  assert.equal(mappedToolName(search({ toolName: 'glob', query: ' ' })), 'paseo_tool') // glob rejects blank query
  assert.equal(mappedToolName(search({ mode: 'count' })), 'paseo_tool') // count mode has no card
  assert.equal(mappedToolName(item({ kind: 'search', query: '' })), 'paseo_tool')
  assert.equal(mappedToolName(item(undefined)), 'paseo_tool')
  assert.equal(mappedToolName(item(null)), 'paseo_tool')
  assert.equal(mappedToolName(item({ kind: 'teleport' })), 'paseo_tool')
})

test('toolCallArguments: bash command/description/workdir; description is first non-empty line, <=160', () => {
  assert.deepEqual(toolCallArguments(shell()), { command: 'ls -la', description: 'ls -la', workdir: '/repo' })
  const multi = item({ kind: 'shell', command: '\n  \n  echo hi  \nsecond line' })
  assert.equal(toolCallArguments(multi).description, 'echo hi')
  const long = item({ kind: 'shell', command: 'x'.repeat(300) })
  const desc = toolCallArguments(long).description
  assert.equal(desc.length, 160)
  assert.ok(desc.length > 0)
  const noCwd = toolCallArguments(item({ kind: 'shell', command: 'pwd' }))
  assert.equal('workdir' in noCwd, false)
  assert.equal('timeoutMs' in noCwd, false) // GOLDEN DIVERGENCE: §3.2 lists timeoutMs; normalized shell detail has none and code never emits it
})

test('toolCallArguments: read file_path with only positive-integer offset/limit', () => {
  assert.deepEqual(toolCallArguments(item({ kind: 'read', filePath: '/f', offset: 3, limit: 9 })), { file_path: '/f', offset: 3, limit: 9 })
  assert.deepEqual(toolCallArguments(item({ kind: 'read', filePath: '/f', offset: 0, limit: 1.5 })), { file_path: '/f' })
  assert.deepEqual(toolCallArguments(item({ kind: 'read', filePath: '/f' })), { file_path: '/f' })
})

test('toolCallArguments: edit/write strings, missing text falls back to empty, replace_all passthrough', () => {
  assert.deepEqual(toolCallArguments(item({ kind: 'edit', filePath: '/f', oldString: 'a', newString: 'b' })), { file_path: '/f', old_string: 'a', new_string: 'b' })
  assert.deepEqual(toolCallArguments(item({ kind: 'edit', filePath: '/f' })), { file_path: '/f', old_string: '', new_string: '' })
  assert.equal(toolCallArguments(item({ kind: 'edit', filePath: '/f', replace_all: true })).replace_all, true)
  assert.equal(toolCallArguments(item({ kind: 'edit', filePath: '/f', replaceAll: false })).replace_all, false)
  assert.deepEqual(toolCallArguments(item({ kind: 'write', filePath: '/f', content: 'hi' })), { file_path: '/f', content: 'hi' })
  assert.deepEqual(toolCallArguments(item({ kind: 'write', filePath: '/f' })), { file_path: '/f', content: '' })
})

test('toolCallArguments: grep/glob pattern, web_search queries array, web_fetch url', () => {
  assert.deepEqual(toolCallArguments(search({ toolName: 'grep', query: 'needle' })), { pattern: 'needle' })
  assert.deepEqual(toolCallArguments(search({ toolName: 'glob', query: '*.ts' })), { pattern: '*.ts' })
  assert.deepEqual(toolCallArguments(search({ toolName: 'web_search', query: 'news' })), { queries: ['news'] })
  assert.deepEqual(toolCallArguments(item({ kind: 'fetch', url: 'https://x' })), { url: 'https://x' })
})

test('toolCallArguments: degraded native and other variants keep the raw detail', () => {
  assert.deepEqual(toolCallArguments(item({ kind: 'shell', command: '' })), { name: 'raw_name', input: { kind: 'shell', command: '' } })
  assert.deepEqual(toolCallArguments(item({ kind: 'unknown', input: { a: 1 }, output: 2 })), { name: 'raw_name', input: { a: 1 } })
  assert.deepEqual(toolCallArguments(item({ kind: 'unknown', input: 'str', output: 2 })), { name: 'raw_name', input: 'str' }) // Claude/Muse string input preserved
  assert.deepEqual(toolCallArguments(item({ kind: 'unknown', input: null, output: null })), { name: 'raw_name' }) // null input omitted, name preserved
  assert.deepEqual(toolCallArguments(item({ kind: 'plain_text', text: 'details' }, { name: 'request_user_input' })), { name: 'request_user_input', text: 'details' })
  assert.deepEqual(toolCallArguments(item({ kind: 'plan', text: 'steps' })), { text: 'steps' })
  const sub = toolCallArguments(item({ kind: 'sub_agent', subAgentType: 'explore', description: 'look', childSessionId: 'c1' }))
  assert.deepEqual(sub, { subAgentType: 'explore', description: 'look', childSessionId: 'c1' })
})

test('unknown/plain_text/mcp/failed null handling prevents "paseo_tool null" across providers', () => {
  // Antigravity / ACP / Claude / Codex / OpenCode unknown tool with null output.
  const u = toolResultFor(item({ kind: 'unknown', input: { task: 'x' }, output: null }, { name: 'manage_task' }))
  assert.equal(u.text, '')
  assert.equal(u.meta.name, 'manage_task')
  assert.deepEqual(u.meta.input, { task: 'x' })
  assert.equal('output' in u.meta, false)

  // ACP / Codex unknown tool with both input and output null.
  const bothNull = toolResultFor(item({ kind: 'unknown', input: null, output: null }, { name: 'custom_probe' }))
  assert.equal(bothNull.text, '')
  assert.equal(bothNull.meta.name, 'custom_probe')
  assert.equal('input' in bothNull.meta, false)
  assert.equal('output' in bothNull.meta, false)

  // Codex request_user_input / custom-message plain_text without label keeps item.name.
  const pt = toolResultFor(item({ kind: 'plain_text', text: 'answer' }, { name: 'request_user_input' }))
  assert.equal(pt.text, 'answer')
  assert.equal(pt.meta.name, 'request_user_input')

  // MCP call with null input and output omits null keys and avoids literal "null".
  const mcp = toolResultFor(item({ kind: 'unknown', input: null, output: null }, { name: 'acme.ping', mcp: { server: 'acme', tool: 'ping' } }))
  assert.equal(mcp.text, '')
  assert.equal('input' in mcp.meta, false)
  assert.equal('output' in mcp.meta, false)

  // ACP reports generic name "other" with the real title in metadata.title.
  const acpOther = item({ kind: 'unknown', input: { probe: true }, output: null }, { name: 'other', metadata: { kind: 'other', title: 'probe_custom_tool' } })
  assert.deepEqual(toolCallArguments(acpOther), { name: 'probe_custom_tool', input: { probe: true } })
  const acpOtherRes = toolResultFor(acpOther)
  assert.equal(acpOtherRes.text, '')
  assert.equal(acpOtherRes.meta.name, 'probe_custom_tool')
  assert.equal('output' in acpOtherRes.meta, false)

  // Failed tool call with error: null omits bogus reason: "null".
  const failedNull = toolResultFor(shell({ status: 'failed', error: null }))
  assert.deepEqual(failedNull.error, { name: 'ToolError', code: 'tool_failed' })
})

test('toolCallArguments: mcp identity, unknown input ride-along', () => {
  const mcpItem = item({ kind: 'unknown', input: { q: 1 }, output: 'done' }, { mcp: { server: 'acme', tool: 'ping' } })
  assert.deepEqual(toolCallArguments(mcpItem), { server: 'acme', tool: 'ping', input: { q: 1 } })
  assert.deepEqual(toolCallArguments(shell({ mcp: { server: 'acme', tool: 'ping' } })), { server: 'acme', tool: 'ping' })
})

test('toolCallWire: always valid JSON; names are exactly the native 8 + paseo 5', () => {
  const sweep = [
    shell(), item({ kind: 'read', filePath: '/f' }), item({ kind: 'edit', filePath: '/f' }), item({ kind: 'write', filePath: '/f' }),
    search({ toolName: 'grep' }), search({ toolName: 'glob' }), search({ toolName: 'web_search' }), item({ kind: 'fetch', url: 'https://x' }),
    item({ kind: 'worktree_setup' }), item({ kind: 'sub_agent' }), item({ kind: 'plan', text: 't' }),
    item({ kind: 'plain_text', text: 't' }), item({ kind: 'unknown', input: { a: 1 }, output: null }),
    shell({ mcp: { server: 's', tool: 't' } }), item(undefined),
  ]
  const names = new Set()
  for (const it of sweep) {
    const wire = toolCallWire(it)
    names.add(wire.name)
    assert.doesNotThrow(() => JSON.parse(wire.arguments))
    assert.deepEqual(JSON.parse(wire.arguments), toolCallArguments(it))
    assert.equal(wire.name.startsWith('aaid_'), false)
  }
  assert.deepEqual([...names].sort(), ['bash', 'edit', 'glob', 'grep', 'paseo_mcp', 'paseo_plan', 'paseo_subagent', 'paseo_tool', 'paseo_worktree_setup', 'read', 'web_fetch', 'web_search', 'write'])
})

test('toolCallContent: exactly one tool-call block correlated by callId', () => {
  const blocks = toolCallContent(shell())
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'tool-call')
  assert.equal(blocks[0].id, 'call-1')
  assert.equal(blocks[0].name, 'bash')
  assert.deepEqual(JSON.parse(blocks[0].arguments), { command: 'ls -la', description: 'ls -la', workdir: '/repo' })
})

test('bash result: output + exit marker for integer, null, missing, fractional', () => {
  assert.equal(toolResultFor(shell()).text, 'ok\n[exit code: 0]')
  assert.deepEqual(toolResultFor(shell()).meta, { cwd: '/repo' })
  assert.equal(toolResultFor(item({ kind: 'shell', command: 'x', output: 'o', exitCode: 3 })).text, 'o\n[exit code: 3]')
  assert.equal(toolResultFor(item({ kind: 'shell', command: 'x', output: 'o', exitCode: null })).text, 'o\n[exit code: null]')
  assert.equal(toolResultFor(item({ kind: 'shell', command: 'x', output: 'o' })).text, 'o\n[exit code: null]')
  assert.equal(toolResultFor(item({ kind: 'shell', command: 'x', output: 'o', exitCode: 2.9 })).text, 'o\n[exit code: 2]')
  assert.deepEqual(toolResultFor(item({ kind: 'shell', command: 'x', output: 'o' })).meta, {}) // no cwd: empty meta object, not absent
  assert.equal(toolResultFor(shell()).isError, false)
})

test('read result: exact envelope, strictly increasing meta lines, window-end totalLines', () => {
  const r = toolResultFor(item({ kind: 'read', filePath: '/f.ts', offset: 10, content: 'one\ntwo\nthree' }))
  assert.equal(r.text, '<path>/f.ts</path>\n<type>file</type>\n<content>\none\ntwo\nthree\n</content>')
  assert.match(r.text, /^<path>.*<\/path>\n<type>file<\/type>\n<content>\n[\s\S]*\n<\/content>$/)
  assert.deepEqual(r.meta.lines, [{ number: 10, text: 'one' }, { number: 11, text: 'two' }, { number: 12, text: 'three' }])
  assert.equal(r.meta.path, '/f.ts')
  assert.equal(r.meta.offset, 10)
  assert.equal(r.meta.totalLines, 12) // offset + retained lines - 1 (no true Paseo total; §3.2 R6)
  // GOLDEN EDGE: empty content at offset 1 -> no lines, totalLines 0.
  const empty = toolResultFor(item({ kind: 'read', filePath: '/f', content: '' }))
  assert.deepEqual(empty.meta.lines, [])
  assert.equal(empty.meta.totalLines, 0)
  assert.equal(empty.text, '<path>/f</path>\n<type>file</type>\n<content>\n\n</content>')
})

test('edit/write results carry {path, oldText, newText} diffs', () => {
  const edit = toolResultFor(item({ kind: 'edit', filePath: '/f', oldString: 'a', newString: 'b' }))
  assert.equal(edit.text, 'Applied /f')
  assert.deepEqual(edit.meta, { path: '/f', diffs: [{ path: '/f', oldText: 'a', newText: 'b' }] })
  const editNoOld = toolResultFor(item({ kind: 'edit', filePath: '/f', newString: 'b' }))
  assert.deepEqual(editNoOld.meta.diffs, [{ path: '/f', oldText: null, newText: 'b' }])
  const write = toolResultFor(item({ kind: 'write', filePath: '/f', content: 'body' }))
  assert.equal(write.text, 'Wrote /f')
  assert.deepEqual(write.meta, { path: '/f', diffs: [{ path: '/f', oldText: null, newText: 'body' }] })
})

test('grep result: matches meta only when content parses as path:line groups', () => {
  const parsed = toolResultFor(search({ toolName: 'grep', content: 'src/a.ts:12:hello\nsrc/a.ts:30:world\nsrc/b.ts:5:x' }))
  assert.equal(parsed.text, 'src/a.ts:12:hello\nsrc/a.ts:30:world\nsrc/b.ts:5:x')
  assert.deepEqual(parsed.meta, {
    truncated: false, total: 3, shape: 'matches',
    files: [
      { path: 'src/a.ts', matches: [{ lineNumber: 12, line: 'hello' }, { lineNumber: 30, line: 'world' }] },
      { path: 'src/b.ts', matches: [{ lineNumber: 5, line: 'x' }] },
    ],
  })
  const unparsed = toolResultFor(search({ toolName: 'grep', content: 'no matches found' }))
  assert.equal(unparsed.text, 'no matches found')
  assert.equal(unparsed.meta, undefined) // generic card shows raw text instead
  const empty = toolResultFor(search({ toolName: 'grep', content: '' }))
  assert.deepEqual(empty.meta, { truncated: false, total: 0, shape: 'matches', files: [] })
})

test('glob result: joined paths text + paths meta, provider total wins', () => {
  const g = toolResultFor(search({ toolName: 'glob', filePaths: ['/a.ts', '/b.ts'], numFiles: 42 }))
  assert.equal(g.text, '/a.ts\n/b.ts')
  assert.deepEqual(g.meta, { truncated: false, total: 42, shape: 'paths', paths: ['/a.ts', '/b.ts'] })
  const g2 = toolResultFor(search({ toolName: 'glob', filePaths: ['/a.ts'] }))
  assert.equal(g2.meta.total, 1)
})

test('web_search result: title - url lines, sources meta, answer fallback', () => {
  const w = toolResultFor(search({ toolName: 'web_search', webResults: [{ title: 'Docs', url: 'https://d' }, { title: '', url: 'https://e' }] }))
  assert.equal(w.text, 'Docs — https://d\nhttps://e')
  assert.deepEqual(w.meta.sources, [{ url: 'https://d', title: 'Docs' }, { url: 'https://e', title: '' }])
  assert.equal(w.meta.truncated, false)
  const fb = toolResultFor(item({ kind: 'search', query: 'q', toolName: 'web_search', answer: 'the answer', webResults: [] }))
  assert.equal(fb.text, 'the answer')
  assert.equal(fb.meta.answer, 'the answer')
})

test('web_fetch result: integer statusCode (missing/fractional -> 0), codeText fallback', () => {
  const f = toolResultFor(item({ kind: 'fetch', url: 'https://x', code: 200, result: 'body' }))
  assert.equal(f.text, 'body')
  assert.deepEqual(f.meta, { url: 'https://x', statusCode: 200, truncated: false })
  assert.equal(toolResultFor(item({ kind: 'fetch', url: 'https://x', result: 'b' })).meta.statusCode, 0)
  assert.equal(toolResultFor(item({ kind: 'fetch', url: 'https://x', code: 200.5, result: 'b' })).meta.statusCode, 0)
  assert.equal(toolResultFor(item({ kind: 'fetch', url: 'https://x', code: 404, codeText: 'Not Found' })).text, 'Not Found')
})

test('failed status: isError + ToolError/tool_failed + stringified reason', () => {
  const failed = toolResultFor(shell({ status: 'failed', error: 'boom' }))
  assert.equal(failed.isError, true)
  assert.deepEqual(failed.error, { name: 'ToolError', code: 'tool_failed', reason: 'boom' })
  assert.equal(failed.text, 'ok\n[exit code: 0]') // detail text still carried
  const noErr = toolResultFor(shell({ status: 'failed' }))
  assert.deepEqual(noErr.error, { name: 'ToolError', code: 'tool_failed' }) // no reason key invented
  const objErr = toolResultFor(shell({ status: 'failed', error: { code: 3 } }))
  assert.equal(objErr.error.reason, '{"code":3}')
})

test('canceled status and mapToolResult aborted/canceled settlements', () => {
  const canceled = toolResultFor(shell({ status: 'canceled' }))
  assert.deepEqual(canceled.error, { name: 'AbortError', code: 'interrupted', reason: 'tool call canceled by provider' })
  assert.equal(canceled.isError, true)
  const aborted = mapToolResult(shell({ status: 'running' }), 'aborted')
  assert.deepEqual(aborted.error, { name: 'AbortError', code: 'interrupted' }) // aborted carries no reason
  const mapCanceled = mapToolResult(shell({ status: 'running' }), 'canceled')
  assert.deepEqual(mapCanceled.error, { name: 'AbortError', code: 'interrupted', reason: 'tool call canceled by provider' })
})

test('running never settles in toolResultFor; createToolResultEvent settles it as aborted', () => {
  assert.throws(() => toolResultFor(shell({ status: 'running' })), /refusing to settle running/)
  const evt = createToolResultEvent(shell({ status: 'running' }), 4, 2)
  assert.equal(evt.data.message.isError, true)
  assert.deepEqual(evt.data.error, { name: 'AbortError', code: 'interrupted' })
})

test('createToolResultEvent: step/data/options shape; completed nonzero exit is not an error', () => {
  const evt = createToolResultEvent(item({ kind: 'shell', command: 'x', output: 'o', exitCode: 9 }), 4, 2)
  assert.equal(evt.data.turn, 4)
  assert.equal(evt.data.step, 2)
  assert.equal('error' in evt.data, false)
  assert.deepEqual(evt.options, { surfaceOp: 'append' })
  const msg = evt.data.message
  assert.equal(msg.role, 'tool')
  assert.equal(msg.toolCallId, 'call-1')
  assert.deepEqual(msg.source, { kind: 'tool', callId: 'call-1' })
  assert.deepEqual(msg.content, [{ type: 'text', text: 'o\n[exit code: 9]' }])
  assert.equal(msg.isError, false)
  const failed = createToolResultEvent(shell({ status: 'failed', error: 'x' }), 1, 1)
  assert.equal(failed.data.message.isError, true)
  assert.deepEqual(failed.data.error, { name: 'ToolError', code: 'tool_failed', reason: 'x' })
})

test('truncateField: 60k marker counts dropped characters; at-cap text untouched', () => {
  assert.equal(truncateField('a'.repeat(60_000)).length, 60_000)
  const cut = truncateField('a'.repeat(60_005))
  assert.ok(cut.endsWith('\n… [truncated 5 characters]'))
  assert.equal(cut.slice(0, 60_000), 'a'.repeat(60_000))
  const big = toolResultFor(item({ kind: 'shell', command: 'x', output: 'y'.repeat(70_000), exitCode: 0 }))
  assert.ok(big.text.includes('[truncated '))
})

test('array caps at 200 with true totals kept (glob paths, read lines)', () => {
  const paths = Array.from({ length: 250 }, (_, i) => `/p${i}.ts`)
  const g = toolResultFor(search({ toolName: 'glob', filePaths: paths }))
  assert.equal(g.meta.paths.length, 200)
  assert.equal(g.meta.total, 250)
  assert.equal(g.meta.truncated, true)
  const lines = Array.from({ length: 250 }, (_, i) => `l${i}`).join('\n')
  const r = toolResultFor(item({ kind: 'read', filePath: '/f', content: lines }))
  assert.equal(r.meta.lines.length, 200)
  assert.equal(r.meta.lines[199].number, 200)
  assert.equal(r.meta.totalLines, 200) // retained-window end, not the 250-line source (R6)
  assert.ok(r.text.includes('l249'))
})

test('meta stays under 256 KiB by shrinking; hopeless meta is omitted, text kept', () => {
  const fatLines = Array.from({ length: 250 }, () => 'x'.repeat(4000)).join('\n')
  const fat = toolResultFor(item({ kind: 'read', filePath: '/f', content: fatLines }))
  assert.ok(fat.meta !== undefined)
  assert.ok(new TextEncoder().encode(JSON.stringify(fat.meta)).length <= MAX_META_BYTES)
  const wide = Object.fromEntries(Array.from({ length: 40_000 }, (_, i) => [`k${i}`, 'v']))
  const hopeless = toolResultFor(item({ kind: 'unknown', input: wide, output: 'ok' }))
  assert.equal(hopeless.meta, undefined)
  assert.equal(hopeless.text, 'ok')
})

test('cycles and functions in unknown payloads become [unserializable], siblings survive', () => {
  const cyc = { a: 1 }
  cyc.self = cyc
  const cycResult = toolResultFor(item({ kind: 'unknown', input: cyc, output: cyc }))
  assert.equal(cycResult.text, '[unserializable]')
  assert.equal(cycResult.meta.input.a, 1)
  assert.equal(cycResult.meta.input.self, '[unserializable]')
  assert.equal(cycResult.meta.output.self, '[unserializable]')
  const shared = { x: 1 }
  const dag = toolResultFor(item({ kind: 'unknown', input: { p: shared, q: shared, fn: () => 1 }, output: 'o' }))
  assert.deepEqual(dag.meta.input.p, { x: 1 })
  assert.deepEqual(dag.meta.input.q, { x: 1 }) // shared non-cyclic ref is not mistaken for a cycle
  assert.equal(dag.meta.input.fn, '[unserializable]')
})
