/**
 * React bindings for the AAID stores ({@link AaidGlobalStore} /
 * {@link AaidSessionStore}), consumed through `useSyncExternalStore`.
 *
 * Stores are pure classes that publish one cached snapshot object at a
 * time, so `getSnapshot` returns a stable identity between changes —
 * no per-render allocation, no `useSyncExternalStore` resubscribe loop.
 * The session hook creates at most one store per `sessionId` (kept in a
 * ref, never created during render more than once per Session) and
 * attaches/detaches from an effect, disposing on unmount or id change.
 *
 * @module all-agents-in-dsh/client/store/hooks
 */

import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { AaidGlobalStore, AaidGlobalState } from './global.js'
import type { AaidSessionStore, AaidSessionState } from './session.js'

/**
 * Read the global store snapshot.
 *
 * The store is supplied by the plugin entry (created once per plugin
 * mount); this hook only subscribes — it never starts/stops the store.
 */
export function useAaidGlobal(store: AaidGlobalStore): AaidGlobalState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}

/**
 * Read (and own) the store for one Session.
 *
 * `storeFactory` is called at most once per `sessionId`: the instance is
 * memoized in a ref and reused across re-renders, including StrictMode's
 * double render. The effect attaches on mount/id-change and detaches on
 * cleanup, so an unmount closes only this store's subscription. When
 * ownership is shared (ref-counted by the caller), detach on unmount is
 * still correct: a later mount re-attaches the same cached instance.
 *
 * @param storeFactory - creates the store for a Session (e.g. wraps the transport).
 * @param sessionId - the AAID Session to observe.
 */
export function useAaidSession(
  storeFactory: (sessionId: string) => AaidSessionStore,
  sessionId: string,
): AaidSessionState {
  const cacheRef = useRef<{ readonly sessionId: string; readonly store: AaidSessionStore } | undefined>(undefined)
  let entry = cacheRef.current
  if (entry === undefined || entry.sessionId !== sessionId) {
    entry = { sessionId, store: storeFactory(sessionId) }
    cacheRef.current = entry
  }
  const store = entry.store
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    store.attach(sessionId)
    return () => { store.detach() }
  }, [store, sessionId])
  return snapshot
}
