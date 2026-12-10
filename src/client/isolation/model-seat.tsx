/**
 * Seat claims for the composer's two single, session-scoped cells:
 * `conversation.input.model` and `conversation.input.permission`.
 *
 * Slot registration is process-global, but these cells render for whichever
 * conversation the composer is staged on, so an AAID claim must exist ONLY
 * while the staged session is AAID (see `../verdict.ts`) and be disposed the
 * moment it is not — a native session must always fall through to the shipped
 * occupants. Both AAID occupants are EMPTY: the Paseo model is shown by our
 * own composer control in `conversation.input.right`, and DSH permissions do
 * not govern Paseo. Never register a native-looking selector here.
 *
 * Why a claim instead of trusting `priority: -1`: the desktop runner rewrites
 * every non-chain priority with a page-global decreasing counter, so the LAST
 * registration wins a single cell regardless of declared rank. Ownership is
 * therefore component identity: after registering we verify through
 * `entriesOfSlot(key)` that the winner is our component, and retake at most
 * `MAX_SEAT_CLAIMS` times (each retake is a new registration) when a rival
 * registration landed on top. Reaching the cap is reported via `onDiag`,
 * never hidden.
 *
 * The inject face is required: a session-scoped occupant without one receives
 * only the standard kit, and an occupant that crashes on missing plugin state
 * is retired by the slot error boundary (abdication) — silently handing the
 * cell back to the native selector.
 */

import { Fragment, createElement } from 'react'
import type { ReactNode } from 'react'
import type { StagedVerdict } from '../verdict.ts'

/** Exact key of the composer's model seat (single, session-scoped). */
export const MODEL_SEAT_KEY = 'conversation.input.model'

/** Exact key of the composer's permission seat (single, session-scoped). */
export const PERMISSION_SEAT_KEY = 'conversation.input.permission'

/**
 * Declared rank of the first occupant every claim installs. Honoured only by
 * a registry that keeps declared ranks; under the desktop runner the rank is
 * rewritten and the claim's verify/retake loop is what actually holds the
 * cell. Declaring `-1` (never 0) keeps us from colliding with the shipped
 * occupant's rank in a rank-honouring registry.
 */
export const SEAT_PRIORITY = -1

/** How many times ONE claim may retake a cell before it stops and says so. */
export const MAX_SEAT_CLAIMS = 4

/** One live entry in a cell, narrowed to what the claim reads. */
export interface SeatEntry {
  component?: unknown
  options?: { priority?: number; registrant?: string; id?: string; order?: number }
}

/** Registration options, narrowed to what the claim passes. */
export interface SeatRegisterOptions {
  name: string
  id?: string
  order?: number
  locale?: string
  priority?: number
  /**
   * Session-scoped face factory: called with `(sessionId, actions)` and its
   * result merged into the occupant's props. Required — without it a
   * session-scoped occupant renders with only the standard kit.
   */
  inject?(sessionId: unknown, actions?: unknown): unknown
}

/**
 * The slot-registry face this module uses. Structural on purpose: the client
 * runtime packages are not a dependency of this bundle, so the registry is
 * handed over as plain functions and an absent optional member simply means
 * "ownership cannot be verified here".
 */
export interface SeatSlots {
  /** Runs `callback` when the slot is declared; returns the registration disposer. */
  inject(key: string, callback: () => (() => void) | Iterable<() => void>): () => void
  /** Registers `component` into `options.name`; returns the entry disposer. */
  register(options: SeatRegisterOptions, component: unknown): () => void
  /** The renderer's winner view per cell (lowest rank first); may be absent. */
  entriesOfSlot?(key: string): readonly SeatEntry[]
  /** The declaration probe; may be absent. */
  spec?(key: string): { kind?: string } | undefined
}

/** The occupant component shape registered into a seat. */
export type SeatOccupant = (props: unknown) => ReactNode

export interface SeatClaimOptions {
  slots: SeatSlots
  slotKey: string
  /** The occupant component itself (not a per-session closure). */
  occupant: SeatOccupant
  /**
   * The inject face every installed entry declares. Required: omitting it is
   * a compile error here instead of a silent abdication at runtime.
   */
  inject(sessionId: unknown, actions?: unknown): unknown
  /** Every evaluation reports its verdict here. */
  onDiag?(line: string): void
  /** Retake budget per activation; defaults to {@link MAX_SEAT_CLAIMS}. */
  maxClaims?: number
}

export interface SeatClaim {
  /**
   * `true`: install (once), verify, and retake while a rival holds the cell.
   * `false`: release every installed entry. Idempotent in both directions —
   * safe to re-run on every gate evaluation.
   */
  sync(active: boolean): void
  /** Whether the last verified observation found our entry winning the cell. */
  readonly holding: boolean
  /** Release all entries and retire the claim. Idempotent; `sync` is a no-op afterwards. */
  dispose(): void
}

/** Empty occupant for both AAID seats: renders an empty fragment, nothing else. */
export function EmptySeatOccupant(): ReactNode {
  return createElement(Fragment, null)
}

/** Inject face for the empty AAID occupants: plugin state arrives only here. */
function seatInject(sessionId: unknown): { sessionId: unknown; useAaid: true } {
  return { sessionId, useAaid: true }
}

/**
 * One bounded claim on a single-occupant cell. See the module header for why
 * ownership is verified by component identity rather than trusted to rank.
 */
export function createSeatClaim(options: SeatClaimOptions): SeatClaim {
  const { slots, slotKey, occupant, inject } = options
  const onDiag = options.onDiag
  const maxClaims = options.maxClaims ?? MAX_SEAT_CLAIMS
  const ours = new Set<unknown>()
  const declaredRanks = new Set<number>()
  const installed: Array<() => void> = []
  let retakes = 0
  let holding = false
  let disposed = false

  const say = (line: string): void => onDiag?.(line)

  const describe = (entry: SeatEntry | undefined): string => {
    if (entry === undefined) return 'no occupant'
    const who = entry.options?.registrant
    const rank = entry.options?.priority
    if (who === undefined && rank === undefined) return 'another entry'
    return `${who ?? 'an unnamed entry'} (rank ${rank ?? 0})`
  }

  /** The renderer's current winner for our cell, when it can be verified. */
  const winner = (): { verified: boolean; entry?: SeatEntry } => {
    if (typeof slots.entriesOfSlot !== 'function') return { verified: false }
    try {
      const entry = slots.entriesOfSlot(slotKey)?.[0]
      return { verified: true, ...(entry === undefined ? {} : { entry }) }
    } catch {
      return { verified: false }
    }
  }

  const install = (head: SeatEntry | undefined): boolean => {
    const base = installed.length === 0 ? SEAT_PRIORITY : SEAT_PRIORITY - retakes
    let rank = Math.min((head?.options?.priority ?? 0) - 1, base)
    while (declaredRanks.has(rank)) rank -= 1
    const component: SeatOccupant = (props) => occupant(props)
    ours.add(component)
    declaredRanks.add(rank)
    try {
      installed.push(slots.inject(slotKey, () => slots.register(
        { name: slotKey, priority: rank, inject },
        component,
      )))
      return true
    } catch (error) {
      ours.delete(component)
      declaredRanks.delete(rank)
      say(`${slotKey}: registration failed (${error instanceof Error ? error.message : String(error)})`)
      return false
    }
  }

  const release = (): void => {
    while (installed.length > 0) {
      try {
        installed.pop()?.()
      } catch {
        // Disposal must never throw.
      }
    }
    ours.clear()
    declaredRanks.clear()
    retakes = 0
    holding = false
  }

  const claim: SeatClaim = {
    get holding(): boolean {
      return holding
    },
    sync(active: boolean): void {
      if (disposed) return
      if (!active) {
        if (installed.length > 0) release()
        return
      }
      if (installed.length === 0 && !install(undefined)) return
      const view = winner()
      if (!view.verified) {
        // No winner view on this runtime: trust the registration, say so.
        holding = true
        say(`${slotKey}: occupied (ownership is not verifiable on this runtime)`)
        return
      }
      if (ours.has(view.entry?.component)) {
        holding = true
        if (retakes > 0) say(`${slotKey}: held (retook it ${retakes}×)`)
        retakes = 0
        return
      }
      // A rival registered after us and took the cell: retake by registering
      // again (a new registration is the lowest rank on the page). Bounded.
      let incumbent = view.entry
      while (retakes < maxClaims) {
        retakes += 1
        if (!install(incumbent)) return
        const settled = winner()
        if (!settled.verified || ours.has(settled.entry?.component)) {
          holding = true
          say(`${slotKey}: retook it from ${describe(incumbent)} (retake ${retakes})`)
          retakes = 0
          return
        }
        incumbent = settled.entry
      }
      holding = false
      say(`${slotKey}: taken by ${describe(incumbent)} — gave up after ${maxClaims} retakes`)
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      release()
    },
  }
  return claim
}

export interface SeatGateOptions {
  slots: SeatSlots
  /** The current staged verdict, re-read on every evaluation. */
  verdict(): StagedVerdict | undefined
  onDiag?(line: string): void
  maxClaims?: number
}

export interface SeatGate {
  /** Follow the staged verdict: claim both seats while AAID, release otherwise. */
  sync(): void
  /** Release both seats and retire the gate. Idempotent. */
  dispose(): void
}

/**
 * The AAID seat gate: holds BOTH empty seats (`conversation.input.model` and
 * `conversation.input.permission`) exactly while the staged verdict is AAID.
 * A native staged session (or no verdict) registers nothing — sync simply
 * stands the claims down, so not even an empty registration is left behind.
 */
export function installSeatGate(options: SeatGateOptions): SeatGate {
  const model = createSeatClaim({
    slots: options.slots,
    slotKey: MODEL_SEAT_KEY,
    occupant: EmptySeatOccupant,
    inject: seatInject,
    onDiag: options.onDiag,
    maxClaims: options.maxClaims,
  })
  const permission = createSeatClaim({
    slots: options.slots,
    slotKey: PERMISSION_SEAT_KEY,
    occupant: EmptySeatOccupant,
    inject: seatInject,
    onDiag: options.onDiag,
    maxClaims: options.maxClaims,
  })
  let disposed = false
  return {
    sync(): void {
      if (disposed) return
      let active = false
      try {
        active = options.verdict()?.isAaid === true
      } catch {
        active = false
      }
      model.sync(active)
      permission.sync(active)
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      model.dispose()
      permission.dispose()
    },
  }
}
