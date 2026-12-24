/**
 * Unit tests for shared model/mode/thinking resolution (`lib/shared/model-selection.js`).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  defaultModelOf,
  resolveDraftDefaults,
  resolveModeForProvider,
  resolveModelForProvider,
  resolveThinkingForModel,
} from '../lib/shared/model-selection.js'

const provider = {
  models: [
    { id: 'old-model', name: 'Old', legacy: true },
    { id: 'alpha', name: 'Alpha', thinkingOptions: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultThinkingOptionId: 'low' },
    { id: 'beta', name: 'Beta', isDefault: true, thinkingOptions: [{ id: 'medium', name: 'Medium' }, { id: 'max', name: 'Max' }], defaultThinkingOptionId: 'medium' },
  ],
  modes: [{ id: 'default', label: 'Default' }, { id: 'plan', label: 'Plan' }],
  defaultModeId: 'default',
}

test('defaultModelOf prefers isDefault, then first non-legacy, then index 0', () => {
  assert.equal(defaultModelOf(provider)?.id, 'beta')
  assert.equal(defaultModelOf({ models: [{ id: 'l', name: 'L', legacy: true }, { id: 'n', name: 'N' }] })?.id, 'n')
  assert.equal(defaultModelOf({ models: [{ id: 'only', name: 'Only', legacy: true }] })?.id, 'only')
  assert.equal(defaultModelOf({ models: [] }), undefined)
})

test('resolveModelForProvider falls back when preferred id is absent or stale', () => {
  assert.equal(resolveModelForProvider(provider, 'alpha')?.id, 'alpha')
  assert.equal(resolveModelForProvider(provider, 'removed-model')?.id, 'beta')
  assert.equal(resolveModelForProvider(provider, null)?.id, 'beta')
})

test('resolveThinkingForModel honors explicit null, valid id, and falls back on stale id', () => {
  const alpha = provider.models[1]
  assert.equal(resolveThinkingForModel(alpha, 'high'), 'high')
  assert.equal(resolveThinkingForModel(alpha, null), null)
  assert.equal(resolveThinkingForModel(alpha, 'stale-effort'), 'low')
  assert.equal(resolveThinkingForModel(alpha, undefined), 'low')
  assert.equal(resolveThinkingForModel({ id: 'plain', name: 'Plain' }, 'high'), null)
})

test('resolveModeForProvider honors remembered mode, then fallback, then provider default', () => {
  assert.equal(resolveModeForProvider(provider, 'plan', 'default'), 'plan')
  assert.equal(resolveModeForProvider(provider, 'removed', 'plan'), 'plan')
  assert.equal(resolveModeForProvider(provider, null, null), 'default')
})

test('resolveDraftDefaults restores per-model thinking effort and falls back cleanly on stale ids', () => {
  assert.deepEqual(
    resolveDraftDefaults({
      provider,
      remembered: {
        modelId: 'alpha',
        modeId: 'plan',
        thinkingOptionId: 'low',
        thinkingByModel: { alpha: 'high', beta: 'max' },
      },
    }),
    { modelId: 'alpha', modeId: 'plan', thinkingOptionId: 'high' },
  )
  assert.deepEqual(
    resolveDraftDefaults({
      provider,
      remembered: {
        modelId: 'deleted',
        modeId: 'deleted',
        thinkingOptionId: 'deleted',
        thinkingByModel: { beta: 'max' },
      },
    }),
    { modelId: 'beta', modeId: 'default', thinkingOptionId: 'max' },
  )
  assert.deepEqual(
    resolveDraftDefaults({ provider, remembered: null }),
    { modelId: 'beta', modeId: 'default', thinkingOptionId: 'medium' },
  )
})
