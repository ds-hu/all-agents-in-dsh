/**
 * Shared React plumbing for the turn surfaces.
 *
 * Two hooks cover every surface in this area:
 *
 * * {@link useAaidControl} reads one Session's control projection from the
 *   shared store — the same read the composer seats use, so a surface that
 *   mounts before the projection arrives renders nothing and then fills itself
 *   from the projection stream, without a reload;
 * * {@link useAaidActions} sends one control action to the Host and tracks, per
 *   control key, whether that control is in flight plus the last readable
 *   failure. Per-key state is what keeps a slow "withdraw" from disabling the
 *   "steer" button of a *different* queue row.
 *
 * @module all-agents-in-dsh/client/turn/hooks
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AaidAction, AaidActionResult } from '../api.js'
import type { AaidClientStore } from '../store.js'
import type { AaidSessionControlView } from '../../shared/control.js'

/** Stable empty set, so an idle control keeps one `busy` identity across renders. */
const NO_KEYS: ReadonlySet<string> = new Set<never>()

/**
 * Read one Session's control projection.
 *
 * @param aaid - shared read model.
 * @param sessionId - DSH Session identity.
 * @returns the projection, or undefined while it is unknown (non-AAID Sessions
 * stay undefined for good, which is what makes every surface here inert
 * outside AAID conversations).
 */
export function useAaidControl(aaid: AaidClientStore, sessionId: string): AaidSessionControlView | undefined {
  const control = useSyncExternalStore(
    aaid.subscribe,
    () => aaid.control(sessionId),
    () => undefined,
  )
  useEffect(() => {
    // Cheap when the header badge already asked: a cache hit, the negative
    // cache, or the in-flight table. It covers turns opened straight from a
    // transcript link, where no header surface may have mounted yet.
    aaid.ensureSession(sessionId)
  }, [aaid, sessionId])
  return control
}

/** In-flight and failure state of one surface's controls, plus the sender. */
export interface AaidActionFace {
  /** Keys whose action is still in flight. */
  readonly busy: ReadonlySet<string>
  /** Last readable failure of this surface, already localized by the Host. */
  readonly error: string | undefined
  /**
   * Send one action.
   *
   * @param key - this control's identity inside the surface (`queue:<id>:steer`).
   * @param name - wire action name.
   * @param body - action body, including the Session identity.
   * @returns the Host's outcome, so a caller may read `value` (fork context).
   */
  readonly act: (key: string, name: AaidAction, body: Record<string, unknown>) => Promise<AaidActionResult>
  /** Drop the current failure line (a surface that reopened its own menu). */
  readonly clearError: () => void
}

/**
 * Human-readable text for a failure that never reached the Host.
 *
 * The Host answers `{ ok: false, error }` for business failures; this covers the
 * transport path, where `fetch` rejects instead.
 *
 * @param error - thrown value.
 * @returns a short message safe to render.
 */
function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Track and send one surface's control actions.
 *
 * @param aaid - shared read model.
 * @returns the action face.
 */
export function useAaidActions(aaid: AaidClientStore): AaidActionFace {
  const [busy, setBusy] = useState<ReadonlySet<string>>(NO_KEYS)
  const [error, setError] = useState<string | undefined>(undefined)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    // A reload of this area unmounts the component mid-flight; the late
    // settlement must not write into a disposed tree.
    return () => { alive.current = false }
  }, [])
  const clearError = useCallback(() => { setError(undefined) }, [])
  const act = useCallback<AaidActionFace['act']>(async (key, name, body) => {
    setBusy((current) => {
      if (current.has(key)) return current
      const next = new Set(current)
      next.add(key)
      return next
    })
    let result: AaidActionResult
    try {
      result = await aaid.act(name, body)
    } catch (cause) {
      result = { ok: false, error: describeFailure(cause) }
    }
    if (alive.current) {
      setBusy((current) => {
        if (!current.has(key)) return current
        const next = new Set(current)
        next.delete(key)
        return next
      })
      // A success clears the previous failure: the projection right next to this
      // line has already changed, so a stale "did not complete" would contradict it.
      setError(result.ok ? undefined : result.error ?? result.code ?? name)
    }
    return result
  }, [aaid])
  return { busy, error, act, clearError }
}
