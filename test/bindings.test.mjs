/**
 * The single-writer binding store (`src/host/store/bindings.ts`, built to
 * `lib/host/store/bindings.js`).
 *
 * Pinned properties: a missing file is an empty store, never an error; a
 * committed write reads back unchanged; twenty concurrent patches serialise
 * through the queue and lose nothing; the atomic temp file never survives a
 * commit; a corrupt file and a foreign schema version both degrade to an
 * empty store with one logger warning; a v1 `state.json` migrates; and a
 * fresh instance over the same file recovers everything (restart recovery).
 *
 * @module all-agents-in-dsh/test/bindings
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { BINDINGS_VERSION, BindingPersistenceError, BindingStore } from '../lib/host/store/bindings.js'
import { withTempDir } from './helpers.mjs'

/** One complete v2 binding usable as a fixture. */
function binding(overrides = {}) {
  return {
    hostId: 'default',
    paseoAgentId: 'paseo-1',
    agentKind: 'codex',
    modelId: 'gpt-5',
    modeId: 'plan',
    thinkingOptionId: 'high',
    options: {},
    locked: false,
    subagents: {},
    turnBoundaries: [],
    lastTodos: null,
    updatedAt: 1000,
    ...overrides,
  }
}

/** A logger double recording every warning. */
function recordingLogger() {
  const warnings = []
  return { warnings, warn(message) { warnings.push(message) } }
}

/**
 * Open a store over fresh paths inside one temp directory.
 * @param dir - temp root from withTempDir.
 */
async function openStore(dir) {
  const logger = recordingLogger()
  const store = new BindingStore({
    path: join(dir, 'all-agents-in-dsh', 'bindings.v2.json'),
    legacyPath: join(dir, 'all-agents-in-dsh', 'state.json'),
    logger,
  })
  await store.open()
  return { store, logger }
}

test('a missing file opens as an empty store without warnings', async () => {
  await withTempDir(async (dir) => {
    const { store, logger } = await openStore(dir)
    assert.equal(BINDINGS_VERSION, 2)
    assert.deepEqual(store.list(), {})
    assert.equal(store.get('session-1'), undefined)
    assert.equal(store.lastPicked(), null)
    assert.deepEqual(logger.warnings, [])
    await store.close()
  })
})

test('a written binding reads back unchanged and persists to disk', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    const value = binding()
    await store.upsert('session-1', value)
    const stored = store.get('session-1')
    assert.equal(stored.revision, 1)
    assert.deepEqual({ ...stored, revision: undefined }, { ...value, revision: undefined })
    await store.flush()
    const onDisk = JSON.parse(await readFile(store.filePath, 'utf8'))
    assert.equal(onDisk.version, 2)
    assert.deepEqual(onDisk.bindings['session-1'], stored)
    assert.equal(onDisk.lastPicked, null)
    await store.close()
  })
})

test('twenty parallel patches serialise and lose nothing', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.upsert('session-1', binding({ options: {} }))
    // Fire without awaiting: invocation order must be the commit order and
    // every patch must land (the serial queue replaces the old race where
    // catalog and binding writers overwrote each other's snapshots).
    const writes = []
    for (let i = 0; i < 20; i += 1) {
      writes.push(store.patch('session-1', { options: { [`key-${i}`]: i } }))
    }
    await Promise.all(writes)
    await store.flush()
    const got = store.get('session-1')
    assert.equal(got.options['key-19'], 19)
    assert.equal(got.agentKind, 'codex')
    await store.close()
    // And the full result survived to disk.
    const { store: again } = await openStore(dir)
    assert.equal(again.get('session-1').options['key-19'], 19)
    await again.close()
  })
})

test('parallel distinct-field patches on one binding all survive', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.upsert('s', binding({ modeId: null, thinkingOptionId: null }))
    await Promise.all([
      store.patch('s', { modeId: 'auto' }),
      store.patch('s', { thinkingOptionId: 'max' }),
      store.patch('s', { locked: true }),
    ])
    const got = store.get('s')
    assert.equal(got.modeId, 'auto')
    assert.equal(got.thinkingOptionId, 'max')
    assert.equal(got.locked, true)
    await store.close()
  })
})

test('no temp file is left behind after commits', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.upsert('session-1', binding())
    await store.patch('session-1', { modelId: 'gpt-6' })
    await store.flush()
    const names = await readdir(dirname(store.filePath))
    assert.deepEqual(names.filter((name) => name.endsWith('.tmp')), [])
    assert.deepEqual(names, ['bindings.v2.json'])
    await store.close()
  })
})

test('a corrupt file opens read-only, reports once, and refuses overwrites', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'all-agents-in-dsh', 'bindings.v2.json')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '{ not json')
    const { store, logger } = await openStore(dir)
    assert.equal(store.isReadOnly, true)
    assert.deepEqual(store.list(), {})
    assert.equal(logger.warnings.length, 1)
    assert.match(logger.warnings[0], /corrupt/)
    await assert.rejects(
      () => store.upsert('s', binding()),
      (error) => error instanceof BindingPersistenceError && error.code === 'READ_ONLY',
    )
    assert.equal(store.get('s'), undefined)
    assert.equal(await readFile(file, 'utf8'), '{ not json', 'corrupt file must never be overwritten with an empty object')
    await store.close()
  })
})

test('a foreign schema version opens read-only and refuses overwrites', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'all-agents-in-dsh', 'bindings.v2.json')
    const original = JSON.stringify({ version: 99, bindings: { a: binding() }, lastPicked: null })
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, original)
    const { store, logger } = await openStore(dir)
    assert.equal(store.isReadOnly, true)
    assert.deepEqual(store.list(), {})
    assert.equal(logger.warnings.length, 1)
    assert.match(logger.warnings[0], /unrecognised version|unrecognized/)
    await assert.rejects(
      () => store.upsert('b', binding()),
      (error) => error instanceof BindingPersistenceError && error.code === 'READ_ONLY',
    )
    assert.equal(await readFile(file, 'utf8'), original, 'future-version file must never be overwritten')
    await store.close()
  })
})

test('failed temp-file write rejects critical mutation without mutating memory or notifying', async () => {
  await withTempDir(async (dir) => {
    const logger = recordingLogger()
    const file = join(dir, 'all-agents-in-dsh', 'bindings.v2.json')
    const store = new BindingStore({ path: file, legacyPath: join(dir, 'state.json'), logger })
    await store.open()
    await store.upsert('s', binding({ modelId: 'gpt-5' }))
    const notified = []
    store.onChange((change) => notified.push(change))
    // Make `${file}.tmp` a directory so writeFile fails deterministically.
    await mkdir(`${file}.tmp`, { recursive: true })
    await assert.rejects(
      () => store.patch('s', { modelId: 'gpt-6' }),
      (error) => error instanceof BindingPersistenceError && error.code === 'WRITE_FAILED',
    )
    assert.equal(store.get('s').modelId, 'gpt-5', 'failed write must not commit candidate state to memory')
    assert.equal(notified.length, 0, 'failed write must not notify subscribers')
    // Non-critical selection memory warns instead of throwing.
    await store.rememberPicked({ agentKind: 'claude', modelId: 'sonnet', modeId: null, thinkingOptionId: null })
    assert.ok(logger.warnings.some((line) => /write failed/.test(line)))
    await store.close()
  })
})

test('a v1 state.json migrates its bindings into v2 and drops the catalog', async () => {
  await withTempDir(async (dir) => {
    const legacy = join(dir, 'all-agents-in-dsh', 'state.json')
    await mkdir(dirname(legacy), { recursive: true })
    await writeFile(legacy, JSON.stringify({
      version: 1,
      catalog: { codex: { label: 'Codex', models: [{ id: 'gpt-5' }], modes: [], savedAt: 7 } },
      bindings: {
        'session-1': {
          provider: 'aaid-codex', agentKind: 'codex', model: 'gpt-5',
          paseoAgentId: 'paseo-9', cwd: '/somewhere', modeId: 'plan',
          thinkingOptionId: null, updatedAt: 42,
        },
        // A record without a usable kind is dropped, never guessed.
        junk: { provider: 'aaid-codex', model: 'gpt-5' },
      },
    }))
    const { store, logger } = await openStore(dir)
    const got = store.get('session-1')
    assert.equal(got.agentKind, 'codex')
    assert.equal(got.modelId, 'gpt-5')
    assert.equal(got.paseoAgentId, 'paseo-9')
    assert.equal(got.hostId, 'default')
    assert.equal(got.modeId, 'plan')
    assert.equal(got.thinkingOptionId, null)
    assert.deepEqual(got.options, {})
    assert.deepEqual(got.subagents, {})
    assert.deepEqual(got.turnBoundaries, [])
    assert.equal(got.lastTodos, null)
    assert.equal(got.updatedAt, 42)
    assert.equal(store.get('junk'), undefined)
    assert.deepEqual(logger.warnings, [])
    // Migration is persisted as v2 on open, so the next start reads v2.
    const onDisk = JSON.parse(await readFile(store.filePath, 'utf8'))
    assert.equal(onDisk.version, 2)
    assert.equal(onDisk.bindings['session-1'].paseoAgentId, 'paseo-9')
    await store.close()
    const { store: again } = await openStore(dir)
    assert.equal(again.get('session-1').paseoAgentId, 'paseo-9')
    await again.close()
  })
})

test('lastPicked round-trips and survives a restart', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.rememberPicked({ agentKind: 'claude', modelId: 'opus-4', modeId: null, thinkingOptionId: 'high' })
    assert.deepEqual(store.lastPicked(), { agentKind: 'claude', modelId: 'opus-4', modeId: null, thinkingOptionId: 'high' })
    await store.rememberPicked({ agentKind: 'codex', modelId: 'gpt-5', modeId: 'auto', thinkingOptionId: 'xhigh' })
    assert.deepEqual(store.lastPicked(), { agentKind: 'codex', modelId: 'gpt-5', modeId: 'auto', thinkingOptionId: 'xhigh' })
    assert.deepEqual(store.lastPickedFor('claude'), {
      modelId: 'opus-4', modeId: null, thinkingOptionId: 'high', thinkingByModel: { 'opus-4': 'high' },
    })
    assert.deepEqual(store.lastPickedFor('codex'), {
      modelId: 'gpt-5', modeId: 'auto', thinkingOptionId: 'xhigh', thinkingByModel: { 'gpt-5': 'xhigh' },
    })
    await store.rememberPicked({ agentKind: 'claude', modelId: 'sonnet-4', modeId: 'plan', thinkingOptionId: 'low' })
    await store.flush()
    await store.close()
    const { store: again } = await openStore(dir)
    assert.deepEqual(again.lastPicked(), { agentKind: 'claude', modelId: 'sonnet-4', modeId: 'plan', thinkingOptionId: 'low' })
    assert.deepEqual(again.lastPickedFor('claude'), {
      modelId: 'sonnet-4', modeId: 'plan', thinkingOptionId: 'low', thinkingByModel: { 'opus-4': 'high', 'sonnet-4': 'low' },
    })
    assert.deepEqual(again.lastPickedFor('codex'), {
      modelId: 'gpt-5', modeId: 'auto', thinkingOptionId: 'xhigh', thinkingByModel: { 'gpt-5': 'xhigh' },
    })
    await again.close()
  })
})

test('legacy v2 bindings without lastPickedByProvider load cleanly with zero warnings', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'all-agents-in-dsh', 'bindings.v2.json')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({
      version: 2,
      bindings: {},
      lastPicked: { agentKind: 'claude', modelId: 'opus-4', modeId: null, thinkingOptionId: 'high' },
    }))
    const { store, logger } = await openStore(dir)
    assert.deepEqual(logger.warnings, [])
    assert.deepEqual(store.lastPicked(), { agentKind: 'claude', modelId: 'opus-4', modeId: null, thinkingOptionId: 'high' })
    assert.deepEqual(store.lastPickedMap(), {})
    await store.close()
  })
})

test('turn boundaries, lastTodos and the subagent map persist', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.upsert('s', binding())
    await store.appendTurnBoundary('s', { dshTurn: 1, turnEndSeq: 40, paseoMessageId: 'msg-1', boundaryCursor: 'cur-1' })
    await store.appendTurnBoundary('s', { dshTurn: 2, turnEndSeq: 91, paseoMessageId: 'msg-2', boundaryCursor: 'cur-2' })
    await store.setLastTodos('s', [
      { id: 't1', text: 'first', status: 'completed' },
      { text: 'second', status: 'in_progress', activeForm: 'doing second' },
    ])
    await store.setSubagent('s', 'child-1', 'dsh-child-1')
    await store.setSubagent('s', 'child-2', 'dsh-child-2')
    await store.removeSubagent('s', 'child-1')
    const got = store.get('s')
    assert.deepEqual(got.turnBoundaries, [
      { dshTurn: 1, turnEndSeq: 40, paseoMessageId: 'msg-1', boundaryCursor: 'cur-1' },
      { dshTurn: 2, turnEndSeq: 91, paseoMessageId: 'msg-2', boundaryCursor: 'cur-2' },
    ])
    assert.deepEqual(got.lastTodos, [
      { id: 't1', text: 'first', status: 'completed' },
      { text: 'second', status: 'in_progress', activeForm: 'doing second' },
    ])
    assert.deepEqual(got.subagents, { 'child-2': 'dsh-child-2' })
    await store.close()
    const { store: again } = await openStore(dir)
    assert.equal(again.get('s').turnBoundaries.length, 2)
    assert.deepEqual(again.get('s').subagents, { 'child-2': 'dsh-child-2' })
    await again.close()
  })
})

test('a new instance over the same file recovers bindings (restart recovery)', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.upsert('session-a', binding({ paseoAgentId: 'pa' }))
    await store.upsert('session-b', binding({ paseoAgentId: 'pb', agentKind: 'claude' }))
    await store.close()
    const { store: again, logger } = await openStore(dir)
    assert.deepEqual(Object.keys(again.list()).sort(), ['session-a', 'session-b'])
    assert.equal(again.get('session-b').agentKind, 'claude')
    assert.deepEqual(logger.warnings, [])
    await again.close()
  })
})

test('subscribers fire exactly once per committed change, after the write', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    const global = []
    const mine = []
    const other = []
    store.onChange((change) => global.push(change))
    store.onSessionChange('s', (b) => mine.push(b))
    store.onSessionChange('other', (b) => other.push(b))
    await store.upsert('s', binding())
    await store.patch('s', { modelId: 'gpt-6' })
    await store.patch('missing', { modelId: 'nope' }) // no-op: must not fire
    await store.rememberPicked({ agentKind: 'codex', modelId: 'gpt-6', modeId: null, thinkingOptionId: null })
    await store.remove('s')
    assert.equal(global.length, 4)
    assert.deepEqual(global.map((c) => c.sessionId), ['s', 's', null, 's'])
    assert.equal(global[3].binding, undefined)
    assert.equal(global[2].lastPicked.modelId, 'gpt-6')
    assert.equal(mine.length, 3)
    assert.equal(mine[1].modelId, 'gpt-6')
    assert.equal(mine[2], undefined)
    assert.equal(other.length, 0)
    // The snapshot handed to a listener is a copy: mutating it is harmless.
    mine[0].modelId = 'hacked'
    assert.equal(store.get('s'), undefined)
    await store.close()
  })
})

test('remove reports whether a binding existed and stamps survive', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    assert.equal(await store.remove('nope'), false)
    await store.upsert('s', binding({ updatedAt: 5 }))
    assert.equal(await store.remove('s'), true)
    assert.equal(store.get('s'), undefined)
    assert.equal(await store.remove('s'), false)
    await store.close()
  })
})

test('mutations on an unbound session are no-ops, never half-records', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.patch('ghost', { modelId: 'x' })
    await store.setSubagent('ghost', 'c', 'd')
    await store.appendTurnBoundary('ghost', { dshTurn: 1, turnEndSeq: 1, paseoMessageId: 'm', boundaryCursor: 'c' })
    await store.setLastTodos('ghost', [{ text: 't', status: 'pending' }])
    assert.equal(store.get('ghost'), undefined)
    await store.close()
  })
})

test('reads hand out copies the caller cannot use to corrupt the store', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.upsert('s', binding())
    const copy = store.get('s')
    copy.modelId = 'hacked'
    copy.options.injected = true
    assert.equal(store.get('s').modelId, 'gpt-5')
    assert.deepEqual(store.get('s').options, {})
    await store.close()
  })
})

test('fork seed, settled turn and pending handoff survive a restart', async () => {
  await withTempDir(async (dir) => {
    const { store } = await openStore(dir)
    await store.upsert('session-1', binding())
    await store.setLastSettledTurn('session-1', 'turn-42')
    await store.patch('session-1', {
      seedPrompt: '<chat-history-summary>older context</chat-history-summary>',
      rewoundToTurn: 7,
      pendingSwitch: { providerId: 'claude', modelId: 'sonnet', modeId: null, thinkingOptionId: null },
    })
    await store.flush()
    await store.close()

    const { store: again } = await openStore(dir)
    const got = again.get('session-1')
    assert.equal(got.lastSettledTurnId, 'turn-42')
    assert.match(got.seedPrompt, /older context/)
    assert.equal(got.rewoundToTurn, 7)
    assert.deepEqual(got.pendingSwitch, { providerId: 'claude', modelId: 'sonnet', modeId: null, thinkingOptionId: null })
    await again.close()
  })
})
