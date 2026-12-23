/**
 * Minimal structural facade for the host `slots` Cordis service.
 *
 * `@deepseek-ai/dsh-client-ui-renderer` (which augments `Context.slots`) is
 * not a dependency of this plugin, so reaching `ctx.get('slots')` keeps the
 * install footprint minimal while documenting the exact two methods used.
 *
 * @module all-agents-in-dsh/client/slots
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'

/** One registration's disposer (returned by `slots.inject` / `slots.register`). */
export type SlotDisposer = () => void

/** Registration options subset passed by AAID surfaces. */
export interface SlotRegisterOptions {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly priority?: number
  readonly locale?: string
  readonly inject?: (sessionId: string) => object
  readonly select?: (owner: object) => unknown
}

/** Permissive registration-position component shape. */
export type SlotComponent = ComponentType<never>

/** Minimal structural face of the shipped `slots` service. */
export interface AaidSlotsFacade {
  inject(name: string, callback: () => SlotDisposer | Iterable<SlotDisposer>): SlotDisposer
  register(options: SlotRegisterOptions, component: SlotComponent): SlotDisposer
}

/** Read the slot registry off the Cordis context, or `undefined` when absent. */
export function slotsOf(ctx: Context): AaidSlotsFacade | undefined {
  const service = ctx.get('slots') as Partial<AaidSlotsFacade> | undefined
  if (service === undefined || typeof service.inject !== 'function' || typeof service.register !== 'function') {
    return undefined
  }
  return service as AaidSlotsFacade
}
