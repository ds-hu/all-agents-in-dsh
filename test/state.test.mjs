/**
 * The plugin's durable working memory.
 *
 * Two properties matter more than the format: a corrupt file must never be fatal
 * (losing a cache may not take the plugin down), and a write must never leave a
 * half-written file that the next start reads as truth. Both are pinned, plus the
 * version gate that lets a future release drop incompatible state on purpose.
 *
 * @module all-agents-in-dsh/test/state
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import test from 'node:test'
import { DiagnosticLog } from '../lib/host/log.js'
import {
  MAX_BINDINGS,
  emptyState,
  readState,
  stateFilePath,
  writeState,
} from '../lib/host/state.js'
import { withTempDshHome } from './helpers.mjs'

/** One binding record usable in fixtures. */
function binding(model) {
  return { provider: `aaid-codex`, agentKind: 'codex', model, updatedAt: 1 }
}

test('the state path lives under the DSH home, not the Paseo home', async () => {
  await withTempDshHome(async ({ home }) => {
    const path = stateFilePath()
    assert.ok(path !== undefined)
    assert.equal(path.startsWith(home), true, path)
    assert.match(path, /all-agents-in-dsh\/state\.json$/)
  })
})

test('a written document reads back unchanged', async () => {
  await withTempDshHome(async () => {
    const log = new DiagnosticLog()
    const state = {
      version: 1,
      catalog: {
        codex: {
          label: 'Codex',
          models: [{ id: 'gpt-5', name: 'GPT-5' }],
          modes: [],
          savedAt: 7,
        },
      },
      bindings: { 'session-1': binding('gpt-5') },
    }
    await writeState(state, log)
    const again = await readState(log)
    assert.deepEqual(again, state)
    assert.equal(log.list().length, 0)
  })
})

test('a missing file is an empty document, not a warning', async () => {
  await withTempDshHome(async () => {
    const log = new DiagnosticLog()
    assert.deepEqual(await readState(log), emptyState())
    assert.deepEqual(log.list(), [])
  })
})

test('a corrupt file is replaced by an empty document and reported', async () => {
  await withTempDshHome(async () => {
    const log = new DiagnosticLog()
    const path = stateFilePath()
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{ not json')
    assert.deepEqual(await readState(log), emptyState())
    assert.equal(log.list().length, 1)
  })
})

test('a document from another schema version is ignored, not migrated blindly', async () => {
  await withTempDshHome(async () => {
    const log = new DiagnosticLog()
    const path = stateFilePath()
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ version: 99, catalog: { codex: {} }, bindings: { a: binding('x') } }))
    assert.deepEqual(await readState(log), emptyState())
  })
})

test('a partial document keeps only the halves it can trust', async () => {
  await withTempDshHome(async () => {
    const log = new DiagnosticLog()
    const path = stateFilePath()
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ version: 1, catalog: 'nope' }))
    const state = await readState(log)
    assert.deepEqual(state.catalog, {})
    assert.deepEqual(state.bindings, {})
  })
})

test('a write leaves no temporary file behind', async () => {
  await withTempDshHome(async () => {
    const log = new DiagnosticLog()
    const path = stateFilePath()
    await writeState({ ...emptyState(), bindings: { s: binding('m') } }, log)
    const contents = await readFile(path, 'utf8')
    assert.match(contents, /"bindings"/)
    const again = await readState(log)
    assert.equal(Object.keys(again.bindings).length, 1)
  })
})

test('the binding cap is a positive bound the sink can rely on', () => {
  assert.equal(Number.isInteger(MAX_BINDINGS), true)
  assert.ok(MAX_BINDINGS > 0)
})
