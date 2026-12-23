/**
 * Seat claims for the composer's two single, session-scoped cells:
 * `conversation.input.model` and `conversation.input.permission`.
 *
 * Slot registration is process-global, while these cells render for whichever
 * conversation the composer is staged on. Both AAID entries are installed ONLY
 * while the staged verdict is AAID (see `../verdict.ts`) and disposed the
 * moment it is not, so native sessions always fall through to the shipped
 * occupants.
 *
 * DSH `0.3.0-rc.4` honors declared priority on single slots (lowest wins;
 * duplicate priority throws). The shipped model and permission occupants use
 * priority `0`, so declaring `-1` deterministically claims the seat without
 * the retired DSH 0.2 verify/retake loop.
 */

import { Fragment, createElement } from 'react'
import type { ReactNode } from 'react'
import type { StagedVerdict } from '../verdict.ts'

/** Exact key of the composer's model seat (single, session-scoped). */
export const MODEL_SEAT_KEY = 'conversation.input.model'

/** Exact key of the composer's permission seat (single, session-scoped). */
export const PERMISSION_SEAT_KEY = 'conversation.input.permission'

/** Deterministic DSH 0.3 rank that outranks shipped priority-`0` occupants. */
export const SEAT_PRIORITY = -1

/** Registration options, narrowed to what the claim passes. */
export interface SeatRegisterOptions {
  name: string
  id?: string
  order?: number
  locale?: string
  priority?: number
  /**
   * Session-scoped face factory: called with `(sessionId, actions)` and its
   * result merged into the occupant's props.
   */
  inject?(sessionId: unknown, actions?: unknown): unknown
}

/** Minimal structural face of the DSH `slots` service. */
export interface SeatSlots {
  /** Runs `callback` when the slot is declared; returns the registration disposer. */
  inject(key: string, callback: () => (() => void) | Iterable<() => void>): () => void
  /** Registers `component` into `options.name`; returns the entry disposer. */
  register(options: SeatRegisterOptions, component: unknown): () => void
}

/** Occupant component shape registered into a seat. */
export type SeatOccupant = (props: unknown) => ReactNode

export interface SeatClaimOptions {
  slots: SeatSlots
  slotKey: string
  occupant: SeatOccupant
  inject(sessionId: unknown, actions?: unknown): unknown
  priority?: number
  locale?: string
  onDiag?(line: string): void
}

export interface SeatClaim {
  /**
   * `true`: install once at the declared priority.
   * `false`: release the installed entry. Idempotent in both directions.
   */
  sync(active: boolean): void
  /** Whether this claim currently holds an installed registration. */
  readonly holding: boolean
  /** Release the registration and retire the claim. Idempotent. */
  dispose(): void
}

/** Empty occupant used for seats whose native knob does not govern Paseo (permission). */
export function EmptySeatOccupant(): ReactNode {
  return createElement(Fragment, null)
}

/** Minimal inject face for the empty occupant. */
function seatInject(sessionId: unknown): { sessionId: unknown; useAaid: true } {
  return { sessionId, useAaid: true }
}

/** One deterministic single-slot claim obeying DSH 0.3 priority semantics. */
export function createSeatClaim(options: SeatClaimOptions): SeatClaim {
  const { slots, slotKey, occupant, inject, locale, onDiag } = options
  const priority = options.priority ?? SEAT_PRIORITY
  let disposer: (() => void) | undefined
  let disposed = false

  const release = (): void => {
    if (disposer === undefined) return
    const stop = disposer
    disposer = undefined
    try {
      stop()
    } catch {
      // Disposal must never throw.
    }
  }

  return {
    get holding(): boolean {
      return disposer !== undefined
    },
    sync(active: boolean): void {
      if (disposed) return
      if (!active) {
        release()
        return
      }
      if (disposer !== undefined) return
      try {
        disposer = slots.inject(slotKey, () => slots.register(
          {
            name: slotKey,
            priority,
            inject,
            ...(locale === undefined ? {} : { locale }),
          },
          occupant,
        ))
        onDiag?.(`${slotKey}: claimed at priority ${priority}`)
      } catch (error) {
        disposer = undefined
        onDiag?.(`${slotKey}: registration failed (${error instanceof Error ? error.message : String(error)})`)
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      release()
    },
  }
}

export interface SeatGateOptions {
  slots: SeatSlots
  /** Current staged verdict, re-read on every evaluation. */
  verdict(): StagedVerdict | undefined
  /** Optional custom occupant for `conversation.input.model` (defaults to empty). */
  modelOccupant?: SeatOccupant
  /** Optional inject face for `conversation.input.model`. */
  modelInject?: (sessionId: unknown, actions?: unknown) => unknown
  /** Optional locale namespace for `conversation.input.model`. */
  modelLocale?: string
  onDiag?(line: string): void
}

export interface SeatGate {
  /** Follow the staged verdict: claim both seats while AAID, release otherwise. */
  sync(): void
  /** Release both seats and retire the gate. Idempotent. */
  dispose(): void
}

/**
 * The AAID seat gate: claims `conversation.input.model` (with AAID's own
 * agent/model/thinking picker when provided) and blanks
 * `conversation.input.permission` while the staged verdict is AAID.
 */
export function installSeatGate(options: SeatGateOptions): SeatGate {
  const model = createSeatClaim({
    slots: options.slots,
    slotKey: MODEL_SEAT_KEY,
    occupant: options.modelOccupant ?? EmptySeatOccupant,
    inject: options.modelInject ?? seatInject,
    ...(options.modelLocale === undefined ? {} : { locale: options.modelLocale }),
    ...(options.onDiag === undefined ? {} : { onDiag: options.onDiag }),
  })
  const permission = createSeatClaim({
    slots: options.slots,
    slotKey: PERMISSION_SEAT_KEY,
    occupant: EmptySeatOccupant,
    inject: seatInject,
    ...(options.onDiag === undefined ? {} : { onDiag: options.onDiag }),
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
