/**
 * Settings save pipeline, rollback guarantees, precedence rules, and
 * provider override sanitization (PR 17).
 *
 * @module all-agents-in-dsh/test/host-settings
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from '../lib/host/config.js'
import { HostSettingsController } from '../lib/host/host-settings.js'
import { SettingsStore } from '../lib/host/settings-store.js'
import { PaseoCatalog } from '../lib/host/paseo/catalog.js'
import { normalizeProviderOverrides } from '../lib/host/paseo/provider-config.js'

function makeHarness({ applyRuntimeConfig, save, entries = [] } = {}) {
  const settings = new SettingsStore(Config({
    enabledAgentsMode: 'all-ready',
    enabledAgents: ['codex'],
    defaultAgent: 'codex',
  }))
  const logs = []
  const log = { add: (level, message) => { logs.push({ level, message }) } }
  const catalog = new PaseoCatalog({
    pool: {
      providers: async () => entries,
      onChange: () => () => undefined,
      status: () => ({ state: 'connected', connected: true }),
    },
    config: {
      get enabledAgentsMode() { return settings.state.enabledAgentsMode },
      get enabledAgents() { return settings.state.enabledAgents },
    },
    logger: log,
  })
  const controller = new HostSettingsController({
    settings,
    log,
    catalog,
    applyRuntimeConfig,
    save,
    view: () => settings.view(),
  })
  return { settings, catalog, controller, logs }
}

test('PR 17: save pipeline executes try-apply -> persist -> reconcile in strict order', async () => {
  const steps = []
  const { controller, catalog, settings } = makeHarness({
    applyRuntimeConfig: async () => { steps.push('runtime') },
    save: async () => { steps.push('save') },
  })
  catalog.reconcile = () => { steps.push('reconcile'); return catalog.snapshot() }

  const view = await controller.apply({
    enabledAgentsMode: 'selected',
    enabledAgents: ['claude'],
    providerOverrides: {
      custom: {
        extends: 'acp',
        command: ['node', 'agent.mjs'],
        options: { safeFlag: true, mcpServers: { bad: {} }, systemPrompt: 'inject', autoApprove: true },
      },
    },
  })
  assert.deepEqual(steps, ['runtime', 'save', 'reconcile'])
  assert.equal(view.enabledAgentsMode, 'selected')
  assert.deepEqual(view.enabledAgents, ['claude'])
  assert.deepEqual(settings.state.providerOverrides['custom'].options, { safeFlag: true })
})

test('PR 17: runtime failure preserves old config and skips persist and reconcile', async () => {
  let saved = 0
  let reconciled = 0
  const { controller, catalog, settings } = makeHarness({
    applyRuntimeConfig: async () => { throw new Error('invalid command') },
    save: async () => { saved += 1 },
  })
  catalog.reconcile = () => { reconciled += 1; return catalog.snapshot() }
  settings.apply({ defaultAgent: 'codex', providerOverrides: { old: { label: 'Old' } } })

  await assert.rejects(
    () => controller.apply({
      defaultAgent: 'claude',
      providerOverrides: { broken: { extends: 'acp' } },
    }),
    /Could not apply provider configuration/,
  )
  assert.equal(saved, 0)
  assert.equal(reconciled, 0)
  assert.equal(settings.state.defaultAgent, 'codex')
  assert.deepEqual(settings.state.providerOverrides, { old: { label: 'Old' } })
})

test('PR 17: persist failure rolls back memory and runtime overrides, and reports inconsistency if rollback fails', async () => {
  const applied = []
  const { controller, catalog, settings } = makeHarness({
    applyRuntimeConfig: async (overrides) => { applied.push(overrides) },
    save: async () => { throw new Error('EROFS read-only fs') },
  })
  let reconciled = 0
  catalog.reconcile = () => { reconciled += 1; return catalog.snapshot() }
  settings.apply({ providerOverrides: { keep: { label: 'Keep' } }, enabledAgentsMode: 'all-ready' })

  await assert.rejects(
    () => controller.apply({ enabledAgentsMode: 'selected', enabledAgents: [], providerOverrides: { next: { label: 'Next' } } }),
    /rolled back changes/,
  )
  assert.equal(reconciled, 0)
  assert.equal(settings.state.enabledAgentsMode, 'all-ready')
  assert.deepEqual(settings.state.providerOverrides, { keep: { label: 'Keep' } })
  assert.deepEqual(applied.at(-1), { keep: { label: 'Keep' } })

  // Rollback failure reports inconsistent state explicitly.
  let call = 0
  const broken = makeHarness({
    applyRuntimeConfig: async () => {
      call += 1
      if (call === 2) throw new Error('rollback boom')
    },
    save: async () => { throw new Error('disk full') },
  })
  await assert.rejects(
    () => broken.controller.apply({ providerOverrides: { next: { label: 'Next' } } }),
    /state inconsistent/,
  )
  assert.ok(broken.logs.some((l) => l.level === 'error' && /inconsistent/.test(l.message)))
})

test('PR 17: precedence defaults -> user file -> volatile syncMirrors, and selected+[] offers none', async () => {
  const { settings, catalog } = makeHarness({
    entries: [
      { provider: 'codex', label: 'Codex', status: 'ready', enabled: true, models: [], modes: [] },
      { provider: 'claude', label: 'Claude', status: 'ready', enabled: true, models: [], modes: [] },
    ],
  })
  await catalog.refresh(undefined, true)
  assert.deepEqual(catalog.snapshot().offeredKinds, ['claude', 'codex'])

  // User override switches to selected + empty list: MUST offer zero providers (never fallback to all-ready).
  settings.apply({ enabledAgentsMode: 'selected', enabledAgents: [] })
  assert.deepEqual(catalog.reconcile().offeredKinds, [])

  // Volatile syncMirrors updates enabledAgents live.
  settings.syncMirrors(['codex'])
  assert.deepEqual(catalog.reconcile().offeredKinds, ['codex'])

  // Forbidden injection keys stripped from normalized overrides.
  const normalized = normalizeProviderOverrides({
    test: {
      extends: 'acp',
      options: {
        mcpBaseUrl: 'http://127.0.0.1:9999',
        appendSystemPrompt: 'evil',
        orchestrationSkills: true,
        paseoToolsEnabled: true,
        custom: 'ok',
      },
    },
  })
  assert.deepEqual(normalized['test'].options, { custom: 'ok' })
})
