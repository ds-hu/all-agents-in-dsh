/**
 * Hostile-payload tolerance for the Paseo wire vocabulary.
 *
 * The daemon is a separate process on a separate release cadence. A field that
 * arrives as `null`, a list that arrives as an object, or a status string this
 * build has never heard of must degrade to "not shown" — never to a thrown error
 * inside a model call, which would look like a model failure to the user.
 *
 * @module all-agents-in-dsh/test/model
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  agentListOf,
  agentSnapshotOf,
  arrayField,
  isRecord,
  modeListOf,
  modelListOf,
  numberField,
  providerEntriesOf,
  stringField,
} from '../lib/host/paseo/model.js'

test('records are objects and never arrays', () => {
  assert.equal(isRecord({}), true)
  assert.equal(isRecord([]), false)
  assert.equal(isRecord(null), false)
  assert.equal(isRecord('x'), false)
})

test('field readers ignore the wrong type instead of coercing', () => {
  const value = { text: 'a', count: 3, list: [1], broken: null }
  assert.equal(stringField(value, 'text'), 'a')
  assert.equal(stringField(value, 'broken'), undefined)
  assert.equal(numberField(value, 'count'), 3)
  assert.equal(numberField(value, 'text'), undefined)
  assert.equal(numberField({ count: Number.POSITIVE_INFINITY }, 'count'), undefined)
  assert.deepEqual(arrayField(value, 'list'), [1])
  assert.equal(arrayField(value, 'text'), undefined)
})

test('a provider snapshot is accepted in either envelope', () => {
  const entries = [{ provider: 'codex', status: 'ready', enabled: true }]
  assert.equal(providerEntriesOf({ entries }).length, 1)
  assert.equal(providerEntriesOf({ providers: entries }).length, 1)
  assert.equal(providerEntriesOf(entries).length, 1)
})

test('malformed providers are dropped, not rendered', () => {
  assert.deepEqual(providerEntriesOf({ entries: [{ status: 'ready' }, 42, null] }), [])
  assert.deepEqual(providerEntriesOf(null), [])
  assert.deepEqual(providerEntriesOf('providers'), [])
})

test('model and mode lists keep only usable entries', () => {
  const models = [{ id: 'gpt-5', label: 'GPT-5', provider: 'codex' }, { id: 'no-label' }]
  assert.equal(modelListOf({ models }).length, 1)
  assert.equal(modelListOf({ models: models[0] }).length, 0)
  const modes = [{ id: 'plan', label: 'Plan' }, { id: 'broken' }]
  assert.equal(modeListOf({ modes }).length, 1)
  assert.deepEqual(modeListOf(undefined), [])
})

test('an agent snapshot needs an identity and normalizes its status', () => {
  const snapshot = agentSnapshotOf({
    agent: {
      id: 'agent-1',
      provider: 'claude',
      cwd: '/repo',
      model: 'sonnet',
      status: 'hibernating',
      currentModeId: null,
    },
  })
  assert.equal(snapshot?.id, 'agent-1')
  assert.equal(snapshot?.provider, 'claude')
  assert.equal(snapshot?.cwd, '/repo')
  assert.equal(snapshot?.model, 'sonnet')
  // An unknown lifecycle state must not crash the badge; it reads as idle.
  assert.equal(snapshot?.status, 'idle')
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
