/**
 * Turn surfaces: the queue track, the background pill, per-turn metrics, the
 * provider sub-agent footer and the rewind/fork row.
 *
 * One entry point owns this area's locale namespace, its stylesheet and its five
 * slot registrations, so a broken surface cannot stop the others from mounting and
 * a plugin unload leaves nothing behind. Every registration is effect-owned:
 * `slots.inject` watches the *registry's* fiber, so only OUR effect disposes the
 * live entries when this bundle is unloaded or reloaded.
 *
 * Seat choices (each is the shipped slot whose documented purpose is exactly this
 * surface — see the ledger in `dsh-cordis-client-runner/src/client/slot-catalog.ts`):
 *
 * | surface | slot | id | order | why |
 * | --- | --- | --- | --- | --- |
 * | queue track | `conversation.input.dock` | `aaid.queue` | 15 | the full-width band above the composer card, between the goal bar (10) and the native queue dock (20), so the two queues read together |
 * | background pill | `conversation.input.left` | `aaid.background` | 30 | the compact left end of the composer tool row, so it costs no vertical space |
 * | turn metrics | `conversation.chat.turnTail` | `aaid.metrics` | 10 | the finished turn's feature row, before the shipped hover-revealed actions |
 * | rewind/fork | `conversation.chat.turnTail` | `aaid.rewind-fork` | 20 | same row, after the metrics so the destructive actions sit last |
 * | sub-agent footer | `conversation.session.header.actions.subagent.footer` | `aaid.subagents` | 10 | rendered inside the shipped sub-agent catalog dropdown, below its tree |
 *
 * @module all-agents-in-dsh/client/turn
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AaidClientStore } from '../store.js'
import { slotsOf, type SlotComponent } from '../slots.js'
import { BackgroundPill } from './background-pill.js'
import { createDeriveFace, type TurnDeriveFace } from './derive.js'
import { en, zh, TURN_NS } from './locales.js'
import { QueueTrack } from './queue-track.js'
import { RewindFork } from './rewind-fork.js'
import { SubagentFooter } from './subagent-footer.js'
import { injectTurnStyles } from './styles.js'
import { TurnMetrics } from './turn-metrics.js'

/** Business face every turn surface receives alongside the standard props. */
interface TurnInjected {
  /** Shared read model (projection + action channel). */
  readonly aaid: AaidClientStore
  /** Creates the derived Session and fills its draft. */
  readonly derive: TurnDeriveFace['derive']
}

/**
 * Register the turn surfaces.
 *
 * @param ctx - client root Context (already known to expose the slot registry).
 * @param store - the plugin's shared read model.
 */
export function registerTurnSurfaces(ctx: Context, store: AaidClientStore): void {
  injectTurnStyles()
  ctx.effect(() => ctx.locale.register(TURN_NS, { zh, en }), 'all-agents-in-dsh: turn dictionaries')

  const slots = slotsOf(ctx)
  if (slots === undefined) return

  // One inject face for all five entries: it is built once per plugin mount and
  // its identity is stable, so re-renders never re-inject a new object.
  const derive = createDeriveFace(ctx)
  const injected: TurnInjected = { aaid: store, derive: derive.derive }
  const inject = (): TurnInjected => injected

  // Above the composer card, directly before the native queue dock: both bands list
  // prompts waiting to be sent, and reading them side by side is what makes the
  // difference (whose queue is whose) legible.
  ctx.effect(
    () => slots.inject(
      'conversation.input.dock',
      () => slots.register(
        { name: 'conversation.input.dock', id: 'aaid.queue', order: 15, locale: TURN_NS, inject },
        QueueTrack as SlotComponent,
      ),
    ),
    'all-agents-in-dsh: queue track',
  )

  ctx.effect(
    () => slots.inject(
      'conversation.input.left',
      () => slots.register(
        { name: 'conversation.input.left', id: 'aaid.background', order: 30, locale: TURN_NS, inject },
        BackgroundPill as SlotComponent,
      ),
    ),
    'all-agents-in-dsh: background pill',
  )

  // Two entries in the same list, one effect: they belong to the same turn tail and
  // must appear or disappear together, so a reload cannot leave one behind.
  ctx.effect(
    () => slots.inject('conversation.chat.turnTail', () => [
      slots.register(
        { name: 'conversation.chat.turnTail', id: 'aaid.metrics', order: 10, locale: TURN_NS, inject },
        TurnMetrics as SlotComponent,
      ),
      slots.register(
        { name: 'conversation.chat.turnTail', id: 'aaid.rewind-fork', order: 20, locale: TURN_NS, inject },
        RewindFork as SlotComponent,
      ),
    ]),
    'all-agents-in-dsh: turn tail',
  )

  // The shipped catalog renders this footer inside its dropdown, below the tree and
  // the shared-task board (whose id sorts first).
  ctx.effect(
    () => slots.inject(
      'conversation.session.header.actions.subagent.footer',
      () => slots.register(
        {
          name: 'conversation.session.header.actions.subagent.footer',
          id: 'aaid.subagents',
          order: 10,
          locale: TURN_NS,
          inject,
        },
        SubagentFooter as SlotComponent,
      ),
    ),
    'all-agents-in-dsh: sub-agent footer',
  )
}
