/**
 * Inheriting the last AAID agent and model into a blank conversation.
 *
 * The rule decides whether the plugin may write into a Session's model selection,
 * so each refusal is a test of its own: a non-blank Session, a conversation that is
 * already on an external-agent route, a browser with nothing remembered, and a
 * Session this plugin already touched.
 *
 * @module all-agents-in-dsh/test/inherit-selection
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  STORAGE_KEY,
  isInheritable,
  parseSelection,
  pickInheritedSelection,
  presetOfRow,
  readRemembered,
  watchInheritance,
  writeRemembered,
} from '../lib/shared/inherit-selection.js'

/** A row that is a blank AAID conversation. */
const blankAaid = { id: 's1', blank: true, projectionValues: { agentPreset: 'aaid' } }

/** An in-memory `localStorage`. */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { map.set(key, String(value)) },
  }
}

test('an AAID row is only inheritable while it is blank', () => {
  assert.equal(presetOfRow(blankAaid), 'aaid')
  assert.equal(isInheritable(blankAaid), true)
  assert.equal(isInheritable({ ...blankAaid, blank: false }), false)
  assert.equal(isInheritable({ ...blankAaid, projectionValues: { agentPreset: 'default' } }), false)
  assert.equal(isInheritable({ id: 's2', blank: true }), false)
  assert.equal(presetOfRow({ id: 's3', blank: true, projectionValues: { agentPreset: 7 } }), undefined)
})

test('a stored pair round-trips and malformed slots are ignored', () => {
  const storage = memoryStorage()
  writeRemembered(storage, { provider: 'aaid-codex', model: 'gpt-5' })
  assert.deepEqual(readRemembered(storage), { provider: 'aaid-codex', model: 'gpt-5' })
  assert.deepEqual(parseSelection(`{"provider":"aaid-claude","model":"opus"}`), { provider: 'aaid-claude', model: 'opus' })
  // Anything that is not an AAID pair is refused, so a foreign value in the slot
  // cannot make the plugin select a provider it does not own.
  assert.equal(parseSelection('{"provider":"deepseek","model":"x"}'), undefined)
  assert.equal(parseSelection('{"provider":"aaid-codex"}'), undefined)
  assert.equal(parseSelection('{"provider":"aaid-codex","model":""}'), undefined)
  assert.equal(parseSelection('not json'), undefined)
  assert.equal(parseSelection(null), undefined)
  assert.equal(readRemembered(undefined), undefined)
})

test('the rule selects the remembered pair only when nothing better is set', () => {
  const remembered = { provider: 'aaid-codex', model: 'gpt-5' }
  const base = { remembered, attempted: false, inheritable: true }
  assert.deepEqual(pickInheritedSelection({ ...base, current: null }), remembered)
  assert.deepEqual(pickInheritedSelection({ ...base, current: { provider: 'deepseek', model: 'chat' } }), remembered)
  // A conversation already served by an external agent keeps what it has.
  assert.equal(pickInheritedSelection({ ...base, current: { provider: 'aaid-claude', model: 'opus' } }), undefined)
  // And an identical current selection needs no write at all.
  assert.equal(pickInheritedSelection({ ...base, current: remembered }), undefined)
  assert.equal(pickInheritedSelection({ ...base, current: null, inheritable: false }), undefined)
  assert.equal(pickInheritedSelection({ ...base, current: null, attempted: true }), undefined)
  assert.equal(pickInheritedSelection({ ...base, current: null, remembered: undefined }), undefined)
})

test('watching the list selects once per Session and remembers what it sees', async () => {
  const storage = memoryStorage()
  const selected = []
  const rows = new Map([['s1', blankAaid]])
  let listener
  const sessions = {
    list: {
      getSnapshot: () => ({ ids: [...rows.keys()], byId: Object.fromEntries(rows) }),
      subscribe: (next) => { listener = next; return () => { listener = undefined } },
    },
    binding: () => undefined,
  }
  const directories = {
    directoryFor: (id) => ({
      store: { getSnapshot: () => ({ current: null }) },
      select: async (choice) => { selected.push([id, choice]) },
    }),
  }
  // First mount with nothing remembered: no write, no crash.
  watchInheritance({ sessions, directories, storage })()
  assert.deepEqual(selected, [])

  writeRemembered(storage, { provider: 'aaid-codex', model: 'gpt-5' })
  const stop = watchInheritance({ sessions, directories, storage })
  await Promise.resolve()
  assert.deepEqual(selected, [['s1', { provider: 'aaid-codex', model: 'gpt-5' }]])
  // A second list change must not repeat the write for the same Session.
  rows.set('s2', { id: 's2', blank: true, projectionValues: { agentPreset: 'aaid' } })
  listener()
  await Promise.resolve()
  assert.deepEqual(selected.map(entry => entry[0]), ['s1', 's2'])
  stop()
})

test('a route the person already chose is remembered instead of being overridden', async () => {
  const storage = memoryStorage()
  const selected = []
  let listener
  const sessions = {
    list: {
      getSnapshot: () => ({ ids: ['s1'], byId: { s1: { id: 's1', blank: false, projectionValues: { agentPreset: 'aaid' } } } }),
      subscribe: (next) => { listener = next; return () => { listener = undefined } },
    },
    binding: () => undefined,
  }
  const directories = {
    directoryFor: () => ({
      store: { getSnapshot: () => ({ current: { provider: 'aaid-claude', model: 'opus' } }) },
      select: async (choice) => { selected.push(choice) },
    }),
  }
  const stop = watchInheritance({ sessions, directories, storage })
  await Promise.resolve()
  // Not blank, so nothing is selected; the observed pair is remembered for later.
  assert.deepEqual(selected, [])
  assert.deepEqual(readRemembered(storage), { provider: 'aaid-claude', model: 'opus' })
  assert.equal(typeof listener, 'function')
  stop()
  assert.equal(listener, undefined)
})

test('a Session without a scope is retried on the next list change', async () => {
  const storage = memoryStorage({ [STORAGE_KEY]: '{"provider":"aaid-echo","model":"echo"}' })
  const selected = []
  const calls = []
  let listener
  const sessions = {
    list: {
      getSnapshot: () => ({ ids: ['s1'], byId: { s1: blankAaid } }),
      subscribe: (next) => { listener = next; return () => { listener = undefined } },
    },
    binding: () => undefined,
  }
  let ready = false
  const directories = {
    directoryFor: (id) => {
      calls.push(id)
      if (!ready) throw new Error('no scope')
      return {
        store: { getSnapshot: () => ({ current: null }) },
        select: async (choice) => { selected.push(choice) },
      }
    },
  }
  watchInheritance({ sessions, directories, storage })
  await Promise.resolve()
  assert.deepEqual(selected, [])
  ready = true
  listener()
  await Promise.resolve()
  assert.deepEqual(selected, [{ provider: 'aaid-echo', model: 'echo' }])
  assert.equal(calls.length, 2)
})
