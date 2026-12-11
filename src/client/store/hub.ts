/**
 * Session-store hub: one lazily-created {@link AaidSessionStore} per DSH
 * Session id, owned by the client entry for the plugin's whole lifetime.
 *
 * Stores are created on first `get(sessionId)` and reused thereafter, so
 * every surface mounted for a Session (composer, queue, badge, …) reads and
 * writes the SAME store instance — the single-flight `attach()` in
 * `session.ts` then guarantees one `session.get` fetch and one scoped SSE
 * subscription per Session, however many surfaces ask for it.
 *
 * Lifetime is deliberately simple: stores are bounded by the sessions
 * touched while the plugin is mounted and are all disposed by
 * {@link AaidSessionStoreHub.disposeAll} on teardown (`detach()` closes each
 * store's own subscription). There is no per-session ref-count bookkeeping
 * here — gate stand-down unmounts the surfaces but keeps the cached store,
 * so re-entering an AAID session re-attaches without a cold refetch storm,
 * and a plugin reload still leaks nothing because `disposeAll` runs from the
 * entry's effect cleanup.
 *
 * @module all-agents-in-dsh/client/store/hub
 */

import type { AaidClientTransport } from './transport.js'
import { AaidSessionStore } from './session.js'

/** Creates, caches, and disposes the per-Session stores of one plugin mount. */
export class AaidSessionStoreHub {
  private readonly transport: AaidClientTransport
  private readonly stores = new Map<string, AaidSessionStore>()

  constructor(transport: AaidClientTransport) {
    this.transport = transport
  }

  /**
   * The store for `sessionId`, created (unattached) on first use.
   * Callers attach/detach through the store itself (`attach`/`detach`);
   * the hub never attaches on their behalf.
   *
   * @param sessionId - DSH Session identity.
   * @returns the cached store for that Session.
   */
  get(sessionId: string): AaidSessionStore {
    const existing = this.stores.get(sessionId)
    if (existing !== undefined) return existing
    const created = new AaidSessionStore(this.transport)
    this.stores.set(sessionId, created)
    return created
  }

  /** Number of cached stores (sessions touched since mount). */
  get size(): number {
    return this.stores.size
  }

  /** Detach every cached store and forget them. Idempotent. */
  disposeAll(): void {
    for (const store of this.stores.values()) {
      try {
        store.detach()
      } catch {
        // Disposal must never throw.
      }
    }
    this.stores.clear()
  }
}
