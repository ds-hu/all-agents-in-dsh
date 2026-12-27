/**
 * Wire view builders (`lib/host/rpc-views.js`): the unbound/bound split, the
 * switch gate, the todo normalization the native dock asserts, and rewind
 * capability flags.
 *
 * @module all-agents-in-dsh/test/rpc-views
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { rewindAllowed, sessionViewOf, todoRowsOf, unboundSessionView } from '../lib/host/rpc-views.js'

/** One durable binding fixture. */
function binding(overrides = {}) {
  return {
    hostId: 'default', paseoAgentId: 'paseo-1', agentKind: 'codex', modelId: 'gpt-5',
    modeId: null, thinkingOptionId: null, options: {}, locked: false, subagents: {},
    turnBoundaries: [], lastTodos: null, updatedAt: 1, ...overrides,
  }
}

test('an unbound view names no provider and cannot switch', () => {
  const view = unboundSessionView('s')
  assert.equal(view.bindingState, 'unbound')
  assert.equal(view.started, false)
  assert.equal(view.canSwitchProvider, false)
})

test('a bound view exposes the handoff gate only when the preference allows it', () => {
  const provider = { kind: 'codex', capabilities: { supportsRewindConversation: true, supportsRewindFiles: false, supportsRewindBoth: false }, models: [], modes: [], controls: [] }
  const enabled = sessionViewOf('s', binding(), provider, true)
  const disabled = sessionViewOf('s', binding(), provider, false)
  assert.equal(enabled.canSwitchProvider, true)
  assert.equal(disabled.canSwitchProvider, false)
  assert.equal(enabled.canRewind, true)
  assert.equal(rewindAllowed(provider.capabilities, 'conversation'), true)
  assert.equal(rewindAllowed(provider.capabilities, 'both'), false)
  assert.equal(rewindAllowed(provider.capabilities, 'files'), false)
  // PR 14: never fake `both` from `conversation && files`, and never assume `both` implies sub-scopes.
  assert.equal(rewindAllowed({ supportsRewindConversation: true, supportsRewindFiles: true, supportsRewindBoth: false }, 'both'), false)
  assert.equal(rewindAllowed({ supportsRewindConversation: false, supportsRewindFiles: false, supportsRewindBoth: true }, 'both'), true)
  assert.equal(rewindAllowed({ supportsRewindConversation: false, supportsRewindFiles: false, supportsRewindBoth: true }, 'conversation'), false)
  assert.equal(rewindAllowed({ supportsRewindConversation: false, supportsRewindFiles: false, supportsRewindBoth: true }, 'files'), false)
})

test('an in-progress todo settles as pending for the native checklist', () => {
  assert.deepEqual(todoRowsOf([{ content: 'one', status: 'in_progress' }, { content: 'two', status: 'completed' }]), [
    { content: 'one', status: 'pending' },
    { content: 'two', status: 'completed' },
  ])
})

test('sessionViewOf resolves thinkingOptions from the default model when binding.modelId is null', () => {
  const provider = {
    kind: 'codex',
    capabilities: { supportsRewindConversation: false, supportsRewindFiles: false, supportsRewindBoth: false },
    models: [
      { id: 'gpt-5', name: 'GPT-5', isDefault: true, thinkingOptions: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultThinkingOptionId: 'low' },
    ],
    modes: [],
    controls: [],
  }
  const view = sessionViewOf('s', binding({ modelId: null }), provider, false, {
    codex: { modelId: 'gpt-5', modeId: null, thinkingOptionId: 'high', thinkingByModel: { 'gpt-5': 'high' } },
  })
  assert.equal(view.currentModel, 'gpt-5')
  assert.deepEqual(view.thinkingOptions, [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }])
  assert.equal(view.rememberedByProvider.codex.thinkingOptionId, 'high')
})

test('PR 10: sessionViewOf distinguishes unset, explicit null, false, and empty string option values', () => {
  const provider = {
    kind: 'codex',
    capabilities: { supportsRewindConversation: false, supportsRewindFiles: false, supportsRewindBoth: false },
    models: [],
    modes: [],
    controls: [
      { key: 'unsetOpt', type: 'select', label: 'Unset', defaultValue: 'fallback' },
      { key: 'nullOpt', type: 'select', label: 'Null', defaultValue: 'fallback' },
      { key: 'falseOpt', type: 'toggle', label: 'False', defaultValue: true },
      { key: 'emptyOpt', type: 'select', label: 'Empty', defaultValue: 'fallback' },
    ],
  }
  const view = sessionViewOf('s', binding({
    options: { nullOpt: null, falseOpt: false, emptyOpt: '' },
  }), provider, false)
  const byId = Object.fromEntries(view.controls.map((c) => [c.id, c.value]))
  assert.equal(byId['unsetOpt'], 'fallback')
  assert.equal(byId['nullOpt'], null)
  assert.equal(byId['falseOpt'], false)
  assert.equal(byId['emptyOpt'], '')
})

test('handoff and steering stay consistent between live binding frames and reload', async () => {
  const { sessionPatchOf } = await import('../lib/host/host-views.js')
  const provider = { kind: 'codex', capabilities: { supportsActiveTurnSteering: true }, models: [], controls: [] }
  const current = binding({ pendingSwitch: { providerId: 'claude', modelId: 'sonnet' } })
  const patch = sessionPatchOf(current, provider, true)
  assert.equal(patch.canSteer, true)
  assert.equal(patch.canSwitchProvider, true)
  assert.deepEqual(patch.handoff, sessionViewOf('s', current, provider, true).handoff)
  assert.equal(sessionPatchOf(binding(), provider, true).handoff, null)
  assert.equal('turnState' in patch, false)
})
