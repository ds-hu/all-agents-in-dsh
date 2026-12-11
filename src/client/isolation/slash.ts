/**
 * Slash isolation: while the staged session is AAID, the composer's `/` menu
 * belongs to AAID alone; otherwise DSH's own sources answer untouched.
 *
 * DSH input-trigger sources are registered GLOBALLY
 * (`InputTriggerService.registerSource`) — there is no public per-session
 * availability seam, and a source registered later can never outrank the
 * host's `command` source for one conversation. The only proven isolation is
 * wrapping the service's private live array,
 * `InputTriggerService.live.sources` (a mutable array the service is still
 * reading through its roster closures), in memory:
 *
 * - while the staged session is AAID, `live.sources` points at a NEW array:
 *   the AAID-owned sources only (the caller-supplied `aaidSource`). Every
 *   non-AAID DSH source (including the host `command` source) is invisible
 *   to the menu, Enter adjudication, and lexicon of that conversation.
 * - on stand-down the EXACT original array object is restored — a caller
 *   still holding the roster sees the untouched registrations.
 *
 * Fail-open by design: if `live.sources` is absent (future DSH renamed the
 * private field) the isolation logs ONCE and passes through — DSH commands
 * stay in charge instead of breaking the composer. No timers, no retries, no
 * handshake: `sync()` is a pure function of the current verdict and is safe
 * to re-run on every gate evaluation.
 *
 * The wrapper is per-ARRAY, not per-source: source objects themselves are
 * never patched, so no other plugin's source can be corrupted by a restore.
 */

import type { StagedVerdict } from '../verdict.ts'

/** One registered trigger source, narrowed to the fields isolation compares. */
export interface SlashSourceLike {
  readonly trigger: string
  readonly name: string
  [key: string]: unknown
}

/** The input-triggers service face, probed structurally for its private array. */
export interface SlashTriggers {
  registerSource(source: SlashSourceLike): () => void
  /** Private in DSH (`private readonly live`): read structurally, never assumed. */
  readonly live?: { readonly sources?: unknown } | undefined
}

export interface SlashIsolationOptions {
  /** The live `inputTriggers` service (`ctx.inputTriggers`). */
  triggers: SlashTriggers
  /**
   * The AAID-owned source (`{ trigger: '/', name: 'aaid', … }`) visible while
   * the staged session is AAID. Registered through `registerSource` on the
   * first activation and unregistered on stand-down, so a native session
   * never even sees an AAID group.
   */
  aaidSource: SlashSourceLike
  /** Fail-open reports; the "absent private field" line is emitted once. */
  logger?(line: string): void
}

export interface SlashIsolation {
  /** Re-apply the wrapper for the current verdict. Idempotent; no timers. */
  sync(staged: StagedVerdict | undefined): void
  /** Restore the exact original array and unregister our source. Idempotent. */
  dispose(): void
}

/** The private field path this wrapper touches: `InputTriggerService.live.sources`. */
const LIVE_SOURCES = 'live.sources'

/**
 * Publish the wrapper's state for diagnostics and native-UI acceptance. The
 * attribute is inert; it exists because the private-array swap has no public
 * observable and a screenshot-only lane must be able to name the failure.
 * @param state - `active` while AAID sources own the menu, else `inactive`.
 */
const publishState = (state: 'active' | 'inactive'): void => {
  try {
    if (typeof document === 'undefined') return
    document.documentElement.dataset['aaidSlash'] = state
  } catch {
    // Diagnostics must never break the composer.
  }
}

const readLiveSources = (triggers: SlashTriggers): unknown => {
  try {
    return (triggers as { live?: { sources?: unknown } }).live?.sources
  } catch {
    return undefined
  }
}

const writeLiveSources = (triggers: SlashTriggers, sources: unknown): boolean => {
  try {
    const live = (triggers as { live?: { sources?: unknown } }).live
    if (live === undefined || live === null || typeof live !== 'object') return false
    live.sources = sources
    return true
  } catch {
    return false
  }
}

/**
 * Hide every non-AAID DSH source from the staged AAID conversation by
 * swapping `InputTriggerService.live.sources` for an AAID-only array, and
 * restore the exact original array on stand-down.
 */
export function installSlashIsolation(options: SlashIsolationOptions): SlashIsolation {
  const { triggers, aaidSource, logger } = options
  /** The original array object, held while wrapped (`null` = not wrapped). */
  let original: unknown[] | null = null
  /** Disposer for our own source registration, while active. */
  let disposeSource: (() => void) | null = null
  let loggedAbsent = false
  let disposed = false

  const sayAbsent = (): void => {
    if (loggedAbsent) return
    loggedAbsent = true
    logger?.(
      `slash isolation unavailable: InputTriggerService.${LIVE_SOURCES} is absent; `
      + 'DSH slash commands stay in charge for AAID sessions',
    )
  }

  const deactivate = (): void => {
    publishState('inactive')
    if (original !== null) {
      // Restore the EXACT original array object — but only while our wrapper
      // is still the live array. If the host replaced it meanwhile, leave the
      // host's array alone rather than clobbering a newer registration list.
      const current = readLiveSources(triggers)
      if (
        Array.isArray(current)
        && current.length === 1
        && current[0] === aaidSource
      ) {
        writeLiveSources(triggers, original)
      }
      original = null
    }
    if (disposeSource !== null) {
      try {
        disposeSource()
      } catch {
        // Disposal must never throw.
      }
      disposeSource = null
    }
  }

  return {
    sync(staged: StagedVerdict | undefined): void {
      if (disposed) return
      let active = false
      try {
        // Trust the verdict handed in with this sync. Re-reading the host
        // services here can disagree transiently (a list snapshot during a
        // turn), which would restore the native sources while the AAID
        // controls remain mounted.
        active = staged !== undefined && staged.isAaid === true
      } catch {
        active = false
      }
      if (!active) {
        deactivate()
        return
      }
      const live = readLiveSources(triggers)
      if (!Array.isArray(live)) {
        sayAbsent()
        return
      }
      if (original !== null) return // already wrapped; nested sync is a no-op
      // Pin the original array object, register our source into it, then swap
      // the live slot to an AAID-only array. Registration goes FIRST so the
      // service's own duplicate/notify logic sees a normal registration; the
      // swap then hides every non-AAID source from the staged conversation.
      const sourceArray = live as unknown[]
      original = sourceArray
      if (!sourceArray.includes(aaidSource)) {
        try {
          disposeSource = triggers.registerSource(aaidSource) ?? null
        } catch {
          disposeSource = null
        }
      }
      if (!writeLiveSources(triggers, [aaidSource])) {
        // The array was readable but not writable (frozen service): pass
        // through and report once, exactly like an absent private field.
        original = null
        sayAbsent()
      } else {
        publishState('active')
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      deactivate()
    },
  }
}
