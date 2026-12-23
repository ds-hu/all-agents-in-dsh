/**
 * Deployment configuration contract.
 *
 * The defaults are the plugin's advertised behaviour: an empty patch row must be
 * usable, and a value the settings page writes must survive validation.
 *
 * @module all-agents-in-dsh/test/config
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Config, liveValue } from '../lib/host/config.js'

test('an empty configuration resolves to the documented defaults', () => {
  const config = Config({})
  assert.equal(liveValue(config.enabledAgentsMode), 'all-ready')
  assert.deepEqual(config.enabledAgents.get(), [])
  assert.deepEqual(liveValue(config.defaultModes), {})
  assert.equal(liveValue(config.activeTurnBehavior), 'queue')
  assert.equal(liveValue(config.allowMidChatProviderSwitch), false)
  assert.equal(liveValue(config.turnIdleTimeoutMs), 15 * 60 * 1_000)
  assert.equal(config.showPlan, true)
  assert.equal(config.showNotices, true)
})

test('deployment values pass through validation', () => {
  const config = Config({
    enabledAgentsMode: 'selected',
    enabledAgents: ['codex', 'claude'],
    defaultAgent: 'claude',
    defaultModes: { codex: 'plan' },
    activeTurnBehavior: 'queue',
    allowMidChatProviderSwitch: true,
  })
  assert.equal(liveValue(config.enabledAgentsMode), 'selected')
  assert.deepEqual(config.enabledAgents.get(), ['codex', 'claude'])
  assert.equal(liveValue(config.defaultAgent), 'claude')
  assert.equal(liveValue(config.defaultModes)['codex'], 'plan')
  assert.equal(liveValue(config.activeTurnBehavior), 'queue')
  assert.equal(liveValue(config.allowMidChatProviderSwitch), true)
})

test('a nonsensical idle timeout is rejected instead of silently accepted', () => {
  assert.throws(() => Config({ turnIdleTimeoutMs: 0 }))
})

test('the schema keeps AAID_ENABLED_AGENTS and removes external daemon env vars', () => {
  const source = readFileSync(new URL('../src/host/config.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /AAID_PASEO_URL/)
  assert.match(source, /AAID_ENABLED_AGENTS/)
  assert.match(source, /process\.env\[ENV_ENABLED_AGENTS\]/)
})

test('a wrong type is rejected rather than coerced', () => {
  assert.throws(() => Config({ enabledAgents: 'codex' }))
  assert.throws(() => Config({ allowMidChatProviderSwitch: 'yes' }))
  assert.throws(() => Config({ activeTurnBehavior: 'invalid' }))
})
