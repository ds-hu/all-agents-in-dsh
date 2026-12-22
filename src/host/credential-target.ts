/**
 * The two credential key spaces the daemon-token setting can name.
 *
 * `ctx.credentials` keeps environment-style references (`PASEO_TOKEN`) and
 * owner-scoped records (`all-agents-in-dsh/paseo-token`) apart. The settings
 * field accepts either form; this module classifies it once and hides the
 * branded-type dance plus the record shape from both the RPC and the dialer.
 *
 * @module all-agents-in-dsh/host/credential-target
 */

import type { AaidCredentialView } from '../shared/protocol.js'

/** A writable credential owner: a plain ref or a `<scope>/<id>` record key. */
export type CredentialTarget =
  | { readonly kind: 'record'; readonly key: string }
  | { readonly kind: 'reference'; readonly ref: string }
  | { readonly kind: 'none' }

/** Record shape written for a daemon token; values never leave the Host. */
interface ApiKeyRecordLike { readonly kind: 'api-key'; readonly key?: string; readonly env?: Readonly<Record<string, string>> }
interface RecordInfoLike { readonly configured: boolean; readonly writable: boolean; readonly kind?: string }
interface RefInfoLike { readonly configured: boolean; readonly writable: boolean }

/** Structural subset of `ctx.credentials` used here (brands erased at the seam). */
export interface CredentialStorePort {
  resolve?(ref: string): Promise<{ readonly value: string } | undefined>
  describe?(ref: string): Promise<RefInfoLike>
  set?(ref: string, value: string): Promise<void>
  unset?(ref: string): Promise<void>
  readRecord?(key: string): Promise<ApiKeyRecordLike | undefined>
  describeRecord?(key: string): Promise<RecordInfoLike>
  modifyRecord?(key: string, mutate: (current: ApiKeyRecordLike | undefined) => Promise<ApiKeyRecordLike | undefined>): Promise<unknown>
  deleteRecord?(key: string): Promise<void>
}

const RECORD_KEY = /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/
const REFERENCE = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Classify the configured text without throwing for arbitrary user input. */
export function credentialTargetOf(raw: string): CredentialTarget {
  const value = raw.trim()
  if (RECORD_KEY.test(value)) return { kind: 'record', key: value }
  if (REFERENCE.test(value)) return { kind: 'reference', ref: value }
  return { kind: 'none' }
}

/** Presence/writability view for the settings page; never reads a value. */
export async function credentialViewOf(store: CredentialStorePort | undefined, raw: string): Promise<AaidCredentialView> {
  const target = credentialTargetOf(raw)
  if (store === undefined || target.kind === 'none') return { ref: raw.trim(), configured: false, writable: false, kind: target.kind }
  try {
    if (target.kind === 'record') {
      const info = await store.describeRecord?.(target.key)
      return { ref: target.key, configured: info?.configured ?? false, writable: info?.writable ?? false, kind: 'record' }
    }
    const info = await store.describe?.(target.ref)
    return { ref: target.ref, configured: info?.configured ?? false, writable: info?.writable ?? false, kind: 'reference' }
  } catch {
    return { ref: raw.trim(), configured: false, writable: false, kind: target.kind }
  }
}

/** Write one non-empty secret; throws when the active provider is read-only. */
export async function setCredentialOf(store: CredentialStorePort | undefined, raw: string, value: string): Promise<AaidCredentialView> {
  const target = credentialTargetOf(raw)
  if (store === undefined || target.kind === 'none') throw new Error('the credential reference is empty or not a valid ref/record key')
  if (target.kind === 'record') {
    if (store.modifyRecord === undefined) throw new Error('the credential store cannot write records')
    await store.modifyRecord(target.key, async () => ({ kind: 'api-key', key: value }))
  } else {
    if (store.set === undefined) throw new Error('the credential store cannot write references')
    await store.set(target.ref, value)
  }
  return credentialViewOf(store, raw)
}

/** Remove one stored secret; a no-op when nothing is stored. */
export async function clearCredentialOf(store: CredentialStorePort | undefined, raw: string): Promise<AaidCredentialView> {
  const target = credentialTargetOf(raw)
  if (store !== undefined && target.kind === 'record') await store.deleteRecord?.(target.key)
  else if (store !== undefined && target.kind === 'reference') await store.unset?.(target.ref)
  return credentialViewOf(store, raw)
}

/** Resolve the daemon token for one dial; never logs or returns metadata. */
export async function readCredentialOf(store: CredentialStorePort | undefined, raw: string): Promise<string | undefined> {
  const target = credentialTargetOf(raw)
  if (store === undefined || target.kind === 'none') return undefined
  try {
    if (target.kind === 'record') {
      const record = await store.readRecord?.(target.key)
      return record?.kind === 'api-key' && typeof record.key === 'string' && record.key.length > 0 ? record.key : undefined
    }
    return (await store.resolve?.(target.ref))?.value || undefined
  } catch {
    return undefined
  }
}
