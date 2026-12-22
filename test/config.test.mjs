/**
 * Deployment configuration contract.
 *
 * The defaults are the plugin's advertised behaviour: an empty patch row must be
 * usable, and a value the settings page writes must survive validation. The
 * upper bound on parallel tool calls is also a real safety property (every
 * parallel call is a settled external call, so the bound only caps DSH's own
 * scheduling), which is why it is asserted rather than assumed.
 *
 * @module all-agents-in-dsh/test/config
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Config, liveValue } from '../lib/host/config.js'

test('an empty configuration resolves to the documented defaults', () => {
  const config = Config({})
  // Volatile fields resolve to an accessor the settings page can rewrite live.
  assert.equal(config.daemonUrl.get(), '127.0.0.1:6767')
  assert.equal(config.daemonPasswordEnv, 'PASEO_PASSWORD')
  assert.equal(liveValue(config.paseoHome), '')
  assert.deepEqual(config.enabledAgents.get(), [])
  assert.deepEqual(liveValue(config.defaultModes), {})
  assert.equal(liveValue(config.connectOnStart), true)
  assert.equal(liveValue(config.turnIdleTimeoutMs), 15 * 60 * 1_000)
  assert.equal(config.maxParallelToolCalls, 8)
  assert.equal(config.showPlan, true)
  assert.equal(config.showNotices, true)
})

test('deployment values pass through validation', () => {
  const config = Config({
    daemonUrl: 'ws://127.0.0.1:6867',
    enabledAgents: ['codex', 'claude'],
    defaultModes: { codex: 'plan' },
    connectOnStart: false,
  })
  assert.equal(config.daemonUrl.get(), 'ws://127.0.0.1:6867')
  assert.deepEqual(config.enabledAgents.get(), ['codex', 'claude'])
  assert.equal(liveValue(config.defaultModes)['codex'], 'plan')
  assert.equal(liveValue(config.connectOnStart), false)
})

test('the parallel-tool bound is enforced', () => {
  assert.equal(Config({ maxParallelToolCalls: 1 }).maxParallelToolCalls, 1)
  assert.equal(Config({ maxParallelToolCalls: 32 }).maxParallelToolCalls, 32)
  assert.throws(() => Config({ maxParallelToolCalls: 33 }))
  assert.throws(() => Config({ maxParallelToolCalls: 0 }))
})

test('a nonsensical idle timeout is rejected instead of silently accepted', () => {
  assert.throws(() => Config({ turnIdleTimeoutMs: 0 }))
})

test('the schema is the deployment layer, not the user layer, for automation', () => {
  // The acceptance workflow configures a fresh profile with no settings file, so
  // the two fields it must set are readable from the process environment. The
  // schema captured the values at import time; this asserts the contract the
  // workflow relies on rather than re-reading its own environment.
  const source = readFileSync(new URL('../src/host/config.ts', import.meta.url), 'utf8')
  assert.match(source, /AAID_PASEO_URL/)
  assert.match(source, /AAID_ENABLED_AGENTS/)
  assert.match(source, /process\.env\[ENV_ENABLED_AGENTS\]/)
})

test('a wrong type is rejected rather than coerced', () => {
  assert.throws(() => Config({ connectOnStart: 'yes' }))
  assert.throws(() => Config({ enabledAgents: 'codex' }))
})
