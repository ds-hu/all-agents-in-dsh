/**
 * The external agent's command catalog, read through the shared projection.
 *
 * DSH's composer menus are client-side: a source answers with rows it already
 * holds and must never block a keystroke on the network. The catalog itself is a
 * *Host* projection (`control.commands`), because only the Host can ask Paseo; it
 * is fetched on demand by the `loadCommands` action and pushed back over the
 * event stream like every other control field.
 *
 * So this module is the seam between the two:
 *
 * * {@link commandsOf} is the synchronous read a menu pass uses (never awaited),
 * * {@link prewarmCommands} starts the fetch when a session scope comes alive, so
 *   the first `/` is instant instead of empty, and
 * * {@link ensureCommands} is the one place that may wait for the projection to
 *   settle — used by an explicit menu open, where the rows are the whole point
 *   and a short wait beats an empty list.
 *
 * Waiting is bounded by {@link COMMAND_WAIT_MS} and cancellable through the
 * menu's own signal, because a superseded keystroke must not keep a promise
 * alive. A timeout is not an error: the menu then shows what it has (nothing on
 * the first open) and the next open retries.
 *
 * @module all-agents-in-dsh/client/intake/commands
 */

import type { AaidClientStore } from '../store.js'
import type { AaidCommandView } from '../../shared/control.js'

/**
 * How long one menu open waits for the catalog projection.
 *
 * Long enough to cover one loopback round trip to the daemon plus the event
 * stream frame that carries the answer, short enough that a person who opened
 * the menu does not think it froze.
 */
const COMMAND_WAIT_MS = 8_000

/**
 * The rows currently projected for one Session.
 *
 * @param store - shared read model.
 * @param sessionId - DSH Session identity.
 * @returns the rows (empty before the first successful fetch).
 */
export function commandsOf(store: AaidClientStore, sessionId: string): readonly AaidCommandView[] {
  return store.control(sessionId)?.commands ?? []
}

/**
 * Why the catalog is not usable yet, as the panel renders it.
 *
 * @param store - shared read model.
 * @param sessionId - DSH Session identity.
 * @returns the lifecycle state, `idle` when the projection has not arrived.
 */
export function commandsStatusOf(store: AaidClientStore, sessionId: string): 'idle' | 'loading' | 'ready' | 'error' {
  return store.control(sessionId)?.commandsStatus ?? 'idle'
}

/**
 * Start the catalog fetch if nothing has asked for it yet.
 *
 * Fire-and-forget by design: the answer arrives through the projection stream,
 * and a failure is recorded by the Host (so the panel can show it) instead of
 * surfacing as an unhandled rejection here.
 *
 * @param store - shared read model.
 * @param sessionId - DSH Session identity.
 */
export function prewarmCommands(store: AaidClientStore, sessionId: string): void {
  store.ensureSession(sessionId)
  const status = commandsStatusOf(store, sessionId)
  if (status !== 'idle') return
  void store.act('loadCommands', { sessionId }).catch(() => {
    // The projection carries the failure; a prewarm has no reader to report to.
  })
}

/**
 * Read the catalog, waiting for the on-demand fetch when it has not run yet.
 *
 * @param store - shared read model.
 * @param sessionId - DSH Session identity.
 * @param signal - the menu's cancellation (a superseded query aborts the wait).
 * @returns the rows; empty when the catalog could not be read in time.
 */
export async function ensureCommands(
  store: AaidClientStore,
  sessionId: string,
  signal: AbortSignal,
): Promise<readonly AaidCommandView[]> {
  store.ensureSession(sessionId)
  const status = commandsStatusOf(store, sessionId)
  if (status === 'ready' || status === 'error') return commandsOf(store, sessionId)
  if (status === 'idle') {
    void store.act('loadCommands', { sessionId }).catch(() => {
      // Same containment as the prewarm: the projection is the channel.
    })
  }
  await settle(store, sessionId, signal)
  // A panel opened before the Session has an agent reads as "no catalog": the Host has
  // nothing to ask yet and says so. The agent starts on the first message, which can be
  // a moment later, so one more ask here turns that blank panel into the rows it was
  // opened for instead of an emptiness cached until the next open.
  if (commandsOf(store, sessionId).length === 0 && !signal.aborted && store.session(sessionId)?.binding !== undefined) {
    void store.act('loadCommands', { sessionId, force: true }).catch(() => {
      // The projection carries the outcome; nothing here can report it.
    })
    await settle(store, sessionId, signal)
  }
  return commandsOf(store, sessionId)
}

/**
 * Wait until the catalog leaves `idle`/`loading`, the menu is superseded, or the
 * budget runs out — whichever comes first.
 *
 * @param store - shared read model.
 * @param sessionId - DSH Session identity.
 * @param signal - the menu's cancellation.
 */
function settle(store: AaidClientStore, sessionId: string, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    let finished = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let release: () => void = () => {}
    const finish = (): void => {
      if (finished) return
      finished = true
      if (timer !== undefined) clearTimeout(timer)
      release()
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const settled = (): boolean => {
      const status = commandsStatusOf(store, sessionId)
      return status === 'ready' || status === 'error'
    }
    // The answer may already have landed between the caller's read and this
    // subscription; checking both sides means no frame can slip between them.
    if (signal.aborted || settled()) {
      finish()
      return
    }
    timer = setTimeout(finish, COMMAND_WAIT_MS)
    release = store.subscribe(() => {
      if (settled()) finish()
    })
    signal.addEventListener('abort', finish, { once: true })
  })
}
