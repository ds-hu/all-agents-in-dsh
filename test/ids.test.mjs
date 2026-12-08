/**
 * Route and identity invariants.
 *
 * These strings are durable: they appear in provider routes the Host registers,
 * in the preset patch file, and in `plugin:` record types written to Sessions.
 * A rename breaks every Session already on disk, so the tests pin them.
 *
 * @module all-agents-in-dsh/test/ids
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  API_PREFIX,
  DEFAULT_DAEMON_URL,
  EVENT_NAMESPACE,
  PRESET_ID,
  PROVIDER_PREFIX,
  STATE_DIRNAME,
  agentKindOf,
  providerRouteFor,
} from '../lib/shared/ids.js'
import { AAID_TOOL_NAMES, isAaidToolMeta, toolNameForMetaKind } from '../lib/shared/tools.js'

test('provider routes round-trip through the agent kind', () => {
  for (const kind of ['codex', 'claude', 'gemini', 'cursor-cli']) {
    const route = providerRouteFor(kind)
    assert.equal(route, `${PROVIDER_PREFIX}${kind}`)
    assert.equal(agentKindOf(route), kind)
  }
})

test('a foreign provider route is never claimed', () => {
  for (const route of ['deepseek', 'aaid-', 'paseo-codex', 'AAID-codex', '']) {
    assert.equal(agentKindOf(route), undefined, route)
  }
})

test('the plugin builds its API on its own path prefix', () => {
  assert.match(API_PREFIX, /^\/[a-z0-9-]+\/api$/)
  assert.equal(EVENT_NAMESPACE, 'aaid')
  assert.equal(PRESET_ID, 'aaid')
  assert.equal(STATE_DIRNAME, 'all-agents-in-dsh')
  assert.equal(DEFAULT_DAEMON_URL, '127.0.0.1:6767')
})

test('the synthetic tool names are a private, non-shipped namespace', () => {
  // A shipped DSH tool name would shadow the native card for every Session in the
  // profile, not just AAID ones. The `aaid_` prefix is what keeps that impossible.
  const shipped = new Set([
    'bash',
    'read',
    'edit',
    'write',
    'grep',
    'glob',
    'web_search',
    'web_fetch',
    'task',
    'todo_write',
    'present',
  ])
  for (const name of AAID_TOOL_NAMES) {
    assert.match(name, /^aaid_[a-z]+$/)
    assert.equal(shipped.has(name), false, name)
  }
  assert.equal(new Set(AAID_TOOL_NAMES).size, AAID_TOOL_NAMES.length)
})

test('every meta kind maps back to the tool name that carries it', () => {
  const pairs = [
    ['shell', 'aaid_shell'],
    ['read', 'aaid_read'],
    ['edit', 'aaid_edit'],
    ['write', 'aaid_write'],
    ['search', 'aaid_search'],
    ['fetch', 'aaid_fetch'],
    ['task', 'aaid_task'],
    ['generic', 'aaid_tool'],
  ]
  for (const [kind, name] of pairs) {
    assert.equal(toolNameForMetaKind(kind), name, kind)
    assert.equal(isAaidToolMeta({ kind }), true, kind)
  }
})

test('a payload without a known meta kind is rejected', () => {
  for (const value of [undefined, null, {}, { kind: 'bash' }, 'shell', []]) {
    assert.equal(isAaidToolMeta(value), false, JSON.stringify(value) ?? 'undefined')
  }
})
