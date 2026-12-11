/**
 * The verdict source the client entry gates on: reads the STAGED session's
 * verdict out of the host's session services, and notifies subscribers when
 * either service publishes a new snapshot.
 *
 * Two host observables feed {@link stagedVerdict} (`./verdict.ts`):
 *
 * * `sessions.list` — the rc.5 session-list snapshot (`getSnapshot()`), the
 *   row catalog the verdict walks (`byId` + `retainedBy.mainView`).
 * * `uiSession.adapter.current` — the host-selected session, as a
 *   `{ key }` snapshot; its `key` is passed as the explicit current id so a
 *   selected-but-not-yet-listed session stands down instead of guessing.
 *
 * Both services are probed STRUCTURALLY (`ctx.get(...)` + duck-typed
 * `subscribe`/`getSnapshot`): this bundle may not import the owning feature
 * packages, and an absent or half-shaped service simply yields `undefined`
 * (stand down) rather than throwing. `subscribe` on the returned source
 * attaches to whichever observables exist at call time and returns one
 * idempotent unsubscribe; services that appear later are picked up on the
 * next `evaluate()` (the entry also re-evaluates on its own effect scope, so
 * a late service cannot deadlock the gate).
 *
 * @module all-agents-in-dsh/client/gate
 */

import type { Context } from '@deepseek-ai/cordis'
import { stagedVerdict, type SessionsSnapshot, type StagedVerdict } from './verdict.js'

/** External-store face of one probed host observable. */
interface ObservableLike<T> {
  subscribe(listener: () => void): () => void
  getSnapshot(): T
}

/** The host-selected session authority, narrowed to its `current` observable. */
interface UiSessionLike {
  readonly adapter?: { readonly current?: ObservableLike<{ readonly key?: string } | undefined> }
}

/** The session-list authority, narrowed to its `list` observable. */
interface SessionsLike {
  readonly list?: ObservableLike<SessionsSnapshot | undefined>
}

/** Reads read-only: true when `value` carries callable `subscribe` + `getSnapshot`. */
function isObservable<T>(value: unknown): value is ObservableLike<T> {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record['subscribe'] === 'function' && typeof record['getSnapshot'] === 'function'
}

/** The `sessions.list` observable off the context, when the host exposes it. */
function sessionsList(ctx: Context): ObservableLike<SessionsSnapshot | undefined> | undefined {
  try {
    const service = ctx.get('sessions') as SessionsLike | undefined
    const list = service?.list
    return isObservable<SessionsSnapshot | undefined>(list) ? list : undefined
  } catch {
    return undefined
  }
}

/** The `uiSession.adapter.current` observable off the context, when exposed. */
function uiCurrent(ctx: Context): ObservableLike<{ readonly key?: string } | undefined> | undefined {
  try {
    const service = ctx.get('uiSession') as UiSessionLike | undefined
    const current = service?.adapter?.current
    return isObservable<{ readonly key?: string } | undefined>(current) ? current : undefined
  } catch {
    return undefined
  }
}

/**
 * The staged verdict, re-read from the host services on every call.
 * `undefined` = nothing staged (or an addressed subagent route): callers
 * stand down, so a native session always falls through to the shipped seats.
 */
export type StagedVerdictSource = () => StagedVerdict | undefined

/**
 * Build the verdict source for one plugin mount.
 *
 * @param ctx - client root context (services are re-probed per read, so a
 *   service composed after this plugin still resolves).
 * @returns `evaluate` (the current verdict) with an attached `subscribe`
 *   that notifies on either host observable.
 */
export function stagedVerdictSource(
  ctx: Context,
): StagedVerdictSource & { subscribe(listener: () => void): () => void } {
  const evaluate = (): StagedVerdict | undefined => {
    let snapshot: SessionsSnapshot | undefined
    let currentId: string | undefined
    try {
      snapshot = sessionsList(ctx)?.getSnapshot()
    } catch {
      snapshot = undefined
    }
    try {
      const key = uiCurrent(ctx)?.getSnapshot()?.key
      currentId = typeof key === 'string' && key.length > 0 ? key : undefined
    } catch {
      currentId = undefined
    }
    return stagedVerdict(snapshot, undefined, currentId)
  }

  const subscribe = (listener: () => void): (() => void) => {
    const disposers: Array<() => void> = []
    const onChange = (): void => {
      try {
        listener()
      } catch {
        // A broken listener must not break the gate's other subscribers.
      }
    }
    const list = sessionsList(ctx)
    if (list !== undefined) {
      try {
        disposers.push(list.subscribe(onChange))
      } catch {
        // Half-shaped service: evaluate() still reads it; nothing to undo.
      }
    }
    const current = uiCurrent(ctx)
    if (current !== undefined) {
      try {
        disposers.push(current.subscribe(onChange))
      } catch {
        // See above.
      }
    }
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // Disposal must never throw.
        }
      }
    }
  }

  return Object.assign(evaluate, { subscribe })
}
