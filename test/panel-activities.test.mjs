/**
 * Unit tests for AAID's session-panel activity projection helpers
 * (`aaid-background` and deduplicated `aaid-subagents`).
 *
 * @module all-agents-in-dsh/test/panel-activities
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  backgroundActivityItems,
  catalogKeyOf,
  isAaidPresetRow,
  normalizeActivityStatus,
  readNativeCatalogIds,
  subagentActivityItems,
} from '../.tmp/test-client/client/surfaces/panel-activities-logic.js'

test('isAaidPresetRow accepts only affirmative aaid preset rows', () => {
  assert.equal(isAaidPresetRow({ projectionValues: { agentPreset: 'aaid' } }), true)
  assert.equal(isAaidPresetRow({ header: { agentPreset: 'aaid' } }), true)
  assert.equal(isAaidPresetRow({ agentPreset: 'aaid' }), true)
  assert.equal(isAaidPresetRow({ projectionValues: { agentPreset: 'standard' } }), false)
  assert.equal(isAaidPresetRow({ projectionValues: { agentPreset: null }, header: { agentPreset: 'aaid' } }), false)
  assert.equal(isAaidPresetRow({}), false)
  assert.equal(isAaidPresetRow(undefined), false)
})

test('normalizeActivityStatus maps provider statuses onto DSH activity vocabulary', () => {
  assert.equal(normalizeActivityStatus('running'), 'running')
  assert.equal(normalizeActivityStatus('stopping'), 'running')
  assert.equal(normalizeActivityStatus('attention'), 'attention')
  assert.equal(normalizeActivityStatus('pending'), 'waiting')
  assert.equal(normalizeActivityStatus('completed'), 'done')
  assert.equal(normalizeActivityStatus('error'), 'failed')
  assert.equal(normalizeActivityStatus('cancelled'), 'canceled')
  assert.equal(normalizeActivityStatus('killed'), 'canceled')
  assert.equal(normalizeActivityStatus('mystery', 'running'), 'running')
  assert.equal(normalizeActivityStatus(undefined, 'inactive'), 'inactive')
})

test('backgroundActivityItems uses startedAt, respects canStop, and keeps localized status text', () => {
  const handlers = new Map()
  const stopHandler = (id) => {
    if (!handlers.has(id)) handlers.set(id, async () => true)
    return handlers.get(id)
  }
  const startedAt = '2026-12-24T12:00:00.000Z'
  const items = backgroundActivityItems([
    { id: 'bg-1', title: 'npm run dev', status: 'running', kind: 'shell', command: 'npm run dev', startedAt, canStop: true, description: 'port 3000' },
    { id: 'bg-2', title: 'build', status: 'completed', startedAt: 'not-a-date' },
    { id: 'bg-3', title: 'sleep 30', status: 'running', kind: 'shell', command: 'sleep 30', canStop: false },
  ], { stopHandler, statusFallback: 'Running…' })

  assert.equal(items.length, 3)
  assert.equal(items[0].status, 'running')
  assert.equal(items[0].time, Date.parse(startedAt))
  assert.equal(items[0].onStop, handlers.get('bg-1'))
  assert.deepEqual(items[0].details, { title: 'npm run dev', statusText: 'Running…', description: ['port 3000', 'shell'] })
  assert.equal(items[1].status, 'done')
  assert.equal(items[1].time, undefined)
  assert.equal(items[1].onStop, undefined)
  assert.equal(items[2].status, 'running')
  assert.equal(items[2].onStop, undefined)
  assert.deepEqual(items[2].details, { title: 'sleep 30', statusText: 'Running…', description: ['shell'] })
})

test('readNativeCatalogIds and catalogKeyOf read and stabilize child ids', () => {
  const ids = readNativeCatalogIds({
    projectionsBySession: {
      s1: { values: { subagentCatalog: [{ id: 'c2' }, { id: 'c1' }, { id: '' }, {}] } },
    },
  }, 's1')
  assert.deepEqual([...ids].sort(), ['c1', 'c2'])
  assert.equal(catalogKeyOf(ids), 'c1\0c2')
  assert.equal(readNativeCatalogIds({}, 's1').size, 0)
  assert.equal(catalogKeyOf(new Set()), '')
})

test('subagentActivityItems hides hidden rows and deduplicates mirrored native children', () => {
  const opened = []
  const rows = [
    { id: 'p-1', paseoId: 'p-1', childSessionId: 'c-mirrored', title: 'Mirrored', status: 'running', createdAt: 1, updatedAt: 2, hidden: false },
    { id: 'p-2', paseoId: 'p-2', childSessionId: 'c-pending', title: 'Pending projection', status: 'running', mode: 'continuable', createdAt: 1, updatedAt: 3, hidden: false },
    { id: 'p-3', paseoId: 'p-3', title: 'Unmirrored', subtitle: 'worker', status: 'completed', createdAt: 1, updatedAt: 4, hidden: false },
    { id: 'p-4', paseoId: 'p-4', title: 'Hidden', status: 'completed', createdAt: 1, updatedAt: 5, hidden: true },
  ]
  const items = subagentActivityItems(rows, {
    nativeCatalogIds: new Set(['c-mirrored']),
    openActionFor: (row) => ({ kind: 'goto', onClick: () => { opened.push(row.childSessionId) } }),
  })

  assert.deepEqual(items.map(i => i.id), ['p-2', 'p-3'])
  assert.equal(items[0].status, 'running')
  assert.equal(items[0].action?.kind, 'goto')
  items[0].action?.onClick()
  assert.deepEqual(opened, ['c-pending'])
  assert.equal(items[1].status, 'done')
  assert.equal(items[1].action, undefined)
  assert.deepEqual(items[1].details, { statusText: 'completed', description: ['worker'] })
})
