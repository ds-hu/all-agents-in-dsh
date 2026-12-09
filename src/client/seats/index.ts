/**
 * Composer seats: model, permission/mode, and the provider's own feature
 * controls, for every conversation the Web UI renders.
 *
 * Why this area exists at all: DSH draws the composer's model and permission
 * chips from two *single* slots. A conversation running an external agent must
 * show that agent's models and that agent's modes there — the shipped chip names
 * a DSH route the AAID conversation never uses — so this area registers below
 * the shipped rank and replaces both. One consequence drives the whole design:
 * **a single slot is replaced globally**. Every conversation without an AAID
 * preset mounts these components too, so each seat keeps an equivalent native
 * branch that reads the same services the shipped entry reads.
 *
 * Ownership: the entry (`client/index.tsx`) calls {@link registerSeats} once and
 * owns the store; this module owns the registrations, their locale namespace and
 * their stylesheet. Every registration is created inside `ctx.effect`, so a
 * plugin unload disposes the live entries instead of leaving a second chip
 * pointing at a closed store.
 *
 * @module all-agents-in-dsh/client/seats
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { AaidClientStore } from '../store.js'
import { slotsOf, type SlotComponent } from '../slots.js'
import { registerAgentCommand } from './agent-command.js'
import { FeatureControls } from './feature-controls.js'
import { NS, en, zh } from './locales.js'
import { ModelSeat } from './model-seat.js'
import { ModeSeat, submitPermission } from './mode-seat.js'
import { directoryOf, liveSessionOf, sessionsOf } from './native.js'
import { PresetCatalog } from './permission-catalog.js'
import { injectSeatStyles } from './styles.js'

/**
 * Rank this plugin registers at.
 *
 * A *single* slot renders its lowest-ranked live entry and throws when a second
 * registration repeats an occupied rank, so a plugin that replaces a shipped
 * control must register **below** the shipped default rank 0 rather than beside
 * it. `-10` is that shadow rank for both composer seats (the shipped
 * liveshare viewer uses the same value for the same purpose).
 */
export const SEAT_PRIORITY = -10

/** Id of the feature-control entry inside the `conversation.input.left` list. */
export const FEATURES_ID = 'aaid.features'

/**
 * Register the composer seats.
 *
 * @param ctx - client root context.
 * @param store - shared projection store.
 */
export function registerSeats(ctx: Context, store: AaidClientStore): void {
  const slots = slotsOf(ctx)
  if (slots === undefined) return
  injectSeatStyles()
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'all-agents-in-dsh: seat dictionaries')

  // Process-wide permission catalog for the mode seat's native branch. One
  // reader per plugin apply: presets are a property of the deployment, not of a
  // conversation, and a per-Session reader would refetch them per chat.
  const presets = new PresetCatalog(ctx)
  ctx.effect(() => () => { presets.dispose() }, 'all-agents-in-dsh: permission catalog reader')

  // The shipped entry declares `conversation.input.model.options` and this one
  // replaces it, so the child is only reachable if this entry adopts the same
  // declaration. Whether that is allowed is a rule of the running DSH (the
  // registry refuses a second declaration of one key and throws out of
  // `register`, which would abort this plugin's whole browser half), so the
  // declaration is ATTEMPTED and dropped when refused: with it, controls other
  // plugins registered into that child — Agent Teams' mode toggle — keep
  // rendering; without it, only that child is lost, never the seat itself.
  const modelSeat = (): void => {
    const register = (declare: boolean): void => {
      ctx.effect(
        () => slots.inject(
          'conversation.input.model',
          () => slots.register(
            {
              name: 'conversation.input.model',
              priority: SEAT_PRIORITY,
              locale: NS,
              ...(declare
                ? { children: { 'conversation.input.model.options': { kind: 'list' as const, scope: 'session' as const } } }
                : {}),
              inject: (sessionId: string) => ({
                aaid: store,
                // Resolved per render, not per mount: a Session scope that appears
                // a frame after the slot first renders still gets its directory.
                nativeDirectory: () => directoryOf(ctx, sessionId),
                sendCommand: (line: string) => {
                  const sessions = sessionsOf(ctx)
                  const live = sessions === undefined ? undefined : liveSessionOf(sessions, sessionId)
                  if (live === undefined) return
                  void live.command(line).catch(() => undefined)
                },
              }),
            },
            ModelSeat as SlotComponent,
          ),
        ),
        declare ? 'all-agents-in-dsh: model seat (with its child)' : 'all-agents-in-dsh: model seat',
      )
    }
    try {
      register(true)
    } catch (error) {
      console.warn(
        'all-agents-in-dsh: the model seat could not adopt conversation.input.model.options; '
        + 'controls other plugins register there will not render in this DSH',
        error,
      )
      register(false)
    }
  }
  modelSeat()

  ctx.effect(
    () => slots.inject(
      'conversation.input.permission',
      () => slots.register(
        {
          name: 'conversation.input.permission',
          priority: SEAT_PRIORITY,
          locale: NS,
          inject: (sessionId: string) => ({
            aaid: store,
            presets,
            // The shipped chip writes presets through the Session's own
            // `/permission` line; there is no other public writer for them.
            submitPreset: (preset: string) => {
              const sessions = sessionsOf(ctx)
              const live = sessions === undefined ? undefined : liveSessionOf(sessions, sessionId)
              return submitPermission(live, preset)
            },
          }),
        },
        ModeSeat as SlotComponent,
      ),
    ),
    'all-agents-in-dsh: mode seat',
  )

  // `left` is a list, so this adds a control instead of replacing one; it stays
  // last (order 20) to keep the shipped attach/Plan controls where people
  // learned them.
  ctx.effect(
    () => slots.inject(
      'conversation.input.left',
      () => slots.register(
        {
          name: 'conversation.input.left',
          id: FEATURES_ID,
          order: 20,
          locale: NS,
          inject: () => ({ aaid: store }),
        },
        FeatureControls as SlotComponent,
      ),
    ),
    'all-agents-in-dsh: feature controls',
  )

  registerAgentCommand(ctx, store)
}
