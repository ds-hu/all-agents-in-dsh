/**
 * Credential-target classification and the no-secret read/write seam.
 *
 * The settings field accepts either an environment-style reference or an
 * owner-scoped record key; both must resolve through the same four helpers
 * without ever projecting the stored value into a view.
 *
 * @module all-agents-in-dsh/test/credential-target
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearCredentialOf,
  credentialTargetOf,
  credentialViewOf,
  readCredentialOf,
  setCredentialOf,
} from '../lib/host/credential-target.js'

/** In-memory credential provider with a readable record and one ref. */
function fakeStore() {
  const records = new Map()
  const refs = new Map([['PASEO_TOKEN', 'env-secret']])
  return {
    records,
    refs,
    async describeRecord(key) {
      const record = records.get(key)
      return { configured: record !== undefined, writable: true, ...(record === undefined ? {} : { kind: record.kind }) }
    },
    async modifyRecord(key, mutate) {
      records.set(key, await mutate(records.get(key)))
    },
    async deleteRecord(key) { records.delete(key) },
    async readRecord(key) { return records.get(key) },
    async describe(ref) { return { configured: refs.has(ref), writable: true } },
    async set(ref, value) { refs.set(ref, value) },
    async unset(ref) { refs.delete(ref) },
    async resolve(ref) { return refs.has(ref) ? { value: refs.get(ref) } : undefined },
  }
}

test('targets split record keys from environment references', () => {
  assert.deepEqual(credentialTargetOf(' all-agents-in-dsh/paseo-token '), { kind: 'record', key: 'all-agents-in-dsh/paseo-token' })
  assert.deepEqual(credentialTargetOf('PASEO_TOKEN'), { kind: 'reference', ref: 'PASEO_TOKEN' })
  assert.deepEqual(credentialTargetOf(''), { kind: 'none' })
  assert.deepEqual(credentialTargetOf('not a key!'), { kind: 'none' })
  assert.deepEqual(credentialTargetOf('Upper/record'), { kind: 'none' })
})

test('record writes are visible as presence and readable for a dial', async () => {
  const store = fakeStore()
  const ref = 'all-agents-in-dsh/paseo-token'
  assert.equal((await credentialViewOf(store, ref)).configured, false)
  const view = await setCredentialOf(store, ref, 'record-secret')
  assert.deepEqual(view, { ref, configured: true, writable: true, kind: 'record' })
  assert.equal(await readCredentialOf(store, ref), 'record-secret')
  assert.equal('value' in view, false, 'the view never carries the secret')
  assert.equal((await clearCredentialOf(store, ref)).configured, false)
  assert.equal(await readCredentialOf(store, ref), undefined)
})

test('references share the same helpers without cross-reading records', async () => {
  const store = fakeStore()
  const view = await credentialViewOf(store, 'PASEO_TOKEN')
  assert.deepEqual(view, { ref: 'PASEO_TOKEN', configured: true, writable: true, kind: 'reference' })
  assert.equal(await readCredentialOf(store, 'PASEO_TOKEN'), 'env-secret')
  assert.equal((await setCredentialOf(store, 'PASEO_TOKEN', 'next')).configured, true)
  assert.equal(await readCredentialOf(store, 'PASEO_TOKEN'), 'next')
  assert.equal((await clearCredentialOf(store, 'PASEO_TOKEN')).configured, false)
})

test('an unwritable store reports no presence and refuses writes', async () => {
  assert.deepEqual(await credentialViewOf(undefined, 'PASEO_TOKEN'), { ref: 'PASEO_TOKEN', configured: false, writable: false, kind: 'reference' })
  await assert.rejects(setCredentialOf(undefined, 'PASEO_TOKEN', 'x'), /credential reference/)
  assert.equal(await readCredentialOf(undefined, 'PASEO_TOKEN'), undefined)
})
