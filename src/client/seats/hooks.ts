/**
 * The two subscriptions every composer seat needs.
 *
 * Why a shared pair instead of reading services in each component:
 * `useSyncExternalStore` demands a stable `subscribe`/`getSnapshot` pair per
 * store, and an unstable pair tears the subscription down on every render. Both
 * sources are optional at runtime — a Session may not be an AAID one, and a
 * build may ship without the model-selection plugin — so both hooks are written
 * to stay valid while their source is absent.
 *
 * @module all-agents-in-dsh/client/seats/hooks
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { AaidSessionView } from '../../shared/api.js'
import type { AaidClientStore } from '../store.js'
import type { NativeDirectory, NativeDirectoryState } from './native.js'

/**
 * Follow one Session's AAID projection, asking for it on mount.
 *
 * The lookup is demand-driven in the shared store: a live projection, a cached
 * "not AAID" answer, or one loopback GET. Mounting this hook in every
 * conversation therefore costs nothing for Sessions outside the preset — which
 * matters, because the seats replace a shipped control globally.
 *
 * @param aaid - shared read model.
 * @param sessionId - DSH Session identity.
 * @returns the projection, or undefined while unknown or not AAID.
 */
export function useAaidSession(aaid: AaidClientStore, sessionId: string): AaidSessionView | undefined {
  const view = useSyncExternalStore(
    aaid.subscribe,
    () => aaid.session(sessionId),
    () => undefined,
  )
  useEffect(() => {
    aaid.ensureSession(sessionId)
  }, [aaid, sessionId])
  return view
}

/**
 * Follow one Session's shared model directory.
 *
 * The first render asks the directory to load; the snapshot carries the
 * lifecycle, so a failed read renders as an error row instead of a spinner that
 * never settles. A missing directory (no model-selection plugin) yields
 * `undefined` for every render without subscribing to anything.
 *
 * @param directory - this Session's directory, when the build has one.
 * @returns the latest snapshot, or undefined without a directory.
 */
export function useNativeDirectory(directory: NativeDirectory | undefined): NativeDirectoryState | undefined {
  const subscribe = useCallback(
    (listener: () => void): (() => void) => directory === undefined ? () => {} : directory.store.subscribe(listener),
    [directory],
  )
  const getSnapshot = useCallback(
    (): NativeDirectoryState | undefined => directory === undefined ? undefined : directory.store.getSnapshot(),
    [directory],
  )
  const state = useSyncExternalStore(subscribe, getSnapshot, () => undefined)
  useEffect(() => {
    if (directory === undefined) return
    // Rejections are already published on the snapshot; swallowing here only
    // keeps an unhandled-rejection warning out of the console.
    void directory.load().catch(() => undefined)
  }, [directory])
  return state
}
