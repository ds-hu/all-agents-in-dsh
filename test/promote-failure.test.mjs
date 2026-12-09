/**
 * An external failure must reach DSH as a failed tool result.
 *
 * DSH decides a tool result's `isError` from the dispatch outcome, not from the
 * value a tool body returns, so a denied permission used to be recorded as a
 * successful call: the card said "completed" while the model-facing text said
 * "Error: …". The acceptance run caught it on the ACP fixture, and this test pins
 * the rule that fixes it — including the part that matters for the UI, namely
 * that the presentation `meta` survives the promotion (the cards read it).
 *
 * @module all-agents-in-dsh/test/promote-failure
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { promoteFailedResult } from '../lib/host/executor.js'

/** Meta of the denied edit the acceptance run reported as completed. */
const DENIED_EDIT = {
  kind: 'edit',
  filePath: 'notes.txt',
  newString: 'hello',
}

/**
 * Build one successful dispatch result carrying our canonical value.
 *
 * @param {object} value - the value the tool body returned.
 * @returns {object} a DSH success result.
 */
function success(value) {
  return { isError: false, value, content: [{ type: 'text', text: value.summary }] }
}

test('a failed external call becomes a failed tool result and keeps its meta', () => {
  const promoted = promoteFailedResult('aaid_edit', success({
    summary: '修改文件 notes.txt (failed)',
    meta: DENIED_EDIT,
    isError: true,
  }))
  assert.equal(promoted.isError, true)
  assert.deepEqual(promoted.meta, DENIED_EDIT)
  assert.deepEqual(promoted.content, [{ type: 'text', text: 'Error: 修改文件 notes.txt (failed)' }])
  assert.equal(promoted.error.message, '修改文件 notes.txt (failed)')
  assert.deepEqual(promoted.error.info, { name: 'AaidExternalToolError', code: 'AAID_TOOL_FAILED' })
  assert.equal('value' in promoted, false, 'a failed result never carries a successful value')
})

test('a successful external call is left exactly as dispatched', () => {
  const result = success({ summary: 'uname -s', meta: { kind: 'shell', command: 'uname -s' }, isError: false })
  assert.equal(promoteFailedResult('aaid_shell', result), result)
})

test('an already failed result is not touched again', () => {
  const failed = {
    isError: true,
    content: [{ type: 'text', text: 'Error: unknown tool' }],
    error: { message: 'unknown tool', info: { name: 'ToolNotFoundError', code: 'TOOL_NOT_FOUND' } },
  }
  assert.equal(promoteFailedResult('aaid_shell', failed), failed)
})

test('a first-party tool name is never promoted', () => {
  const result = success({ summary: 'x', isError: true })
  assert.equal(promoteFailedResult('bash', result), result)
})

test('our own failure maps to a readable model-facing line when the summary is empty', () => {
  const promoted = promoteFailedResult('aaid_tool', success({ summary: '', meta: { kind: 'generic' }, isError: true }))
  assert.equal(promoted.isError, true)
  assert.equal(promoted.error.message, 'the external call failed')
  assert.deepEqual(promoted.content, [{ type: 'text', text: 'Error: the external call failed' }])
})
