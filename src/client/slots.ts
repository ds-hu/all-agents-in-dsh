/**
 * Structural access to the page's slot registry.
 *
 * A bundle's browser half may only `require` the platform table, and the slot
 * registry's owning package (`@deepseek-ai/dsh-client-ui-renderer`) is another
 * feature package — not part of that table. The registry is a Cordis service
 * though, so it is reachable as `ctx.get('slots')`; this module restates just the
 * two methods a registrant calls and keeps the rest of the implementation free
 * of `any`-typed plumbing.
 *
 * Why a facade instead of an ambient `declare module '@deepseek-ai/cordis'`:
 * a global augmentation would collide with the real packages the moment the
 * build starts installing them as type-only devDependencies. A local structural
 * face stays correct either way.
 *
 * @module all-agents-in-dsh/client/slots
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'

/**
 * One registration's disposer.
 *
 * `ctx.slots.inject` hands the registry a factory and wraps the wait in an
 * effect on the REGISTRY's fiber, so its result is only a manual cancel: the
 * caller must own it (our `ctx.effect`) or a plugin reload would leave the live
 * registrations behind.
 */
export type SlotDisposer = () => void

/** Options carried by a keyed/list registration (the subset this bundle sets). */
export interface SlotRegisterOptions {
  /** Slot name from the shipped slot map (`conversation.chat.node`, …). */
  readonly name: string
  /** Stable formatter id (list slots). */
  readonly id?: string
  /** Dispatch key (keyed slots): the chat node kind or the wire tool name. */
  readonly key?: string
  /** Order within a list slot; lower renders earlier. */
  readonly order?: number
  /** Locale namespace that supplies the `t` seat. */
  readonly locale?: string
  /** Business face added to the component's props. */
  readonly inject?: () => object
}

/**
 * Component type accepted by the registry.
 *
 * `ComponentType<never>` is the permissive slot: every renderer function accepts
 * no required props from the registry's point of view, while the component's own
 * declared props stay checked inside its module.
 */
export type SlotComponent = ComponentType<never>

/** Structural face of the shipped `slots` service. */
export interface AaidSlotsFacade {
  /**
   * Run a registration factory once a slot is declared.
   *
   * @param name - slot name to wait for.
   * @param callback - factory returning the registration disposer(s).
   * @returns the waiting effect's disposer.
   */
  inject(name: string, callback: () => SlotDisposer | Iterable<SlotDisposer>): SlotDisposer
  /**
   * Register one component into a declared slot.
   *
   * @param options - slot name, dispatch key/id, order, locale, inject.
   * @param component - the renderer.
   * @returns the registration's disposer.
   */
  register(options: SlotRegisterOptions, component: SlotComponent): SlotDisposer
}

/**
 * Read the slot registry off the Cordis context.
 *
 * @param ctx - the browser-half plugin context.
 * @returns the facade, or undefined when no renderer package is loaded (the
 * bundle then registers no UI instead of crashing).
 */
export function slotsOf(ctx: Context): AaidSlotsFacade | undefined {
  const service = ctx.get('slots') as Partial<AaidSlotsFacade> | undefined
  if (service === undefined || typeof service.inject !== 'function' || typeof service.register !== 'function') {
    return undefined
  }
  return service as AaidSlotsFacade
}

/**
 * The session standard kit, restated as the subset this bundle reads.
 *
 * Session-scoped slots receive it from the renderer; `sessionId` is what the
 * badge keys its projection on and what the cancel command addresses.
 */
export interface SessionSeat {
  /** DSH Session identity. */
  readonly sessionId: string
  /** Session working directory, when the host exposes one. */
  readonly cwd?: string | undefined
}
