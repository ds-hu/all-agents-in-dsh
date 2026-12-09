/**
 * Pending interactions, rendered with DSH's own approval surface (v0.2.0).
 *
 * An external agent blocks on one request at a time: a tool permission, a plan
 * approval, a question form, or a mode switch. The v0.1.0 bridge asked all four
 * through the native *question* card, which is the wrong shape for a permission
 * (it has no Reject/Allow-once/Always row and no risk strip).
 *
 * This area assembles the four pieces that fix that, each owning its own reason
 * to change:
 *
 * * `interaction.ts` — publish our pending interaction per Session from the
 *   Host's `control.pending` projection and send the answer back;
 * * `card.tsx` — take over the `conversation.composer` chain for our own
 *   interaction only, and render the *shipped* `conversation.approval.card`
 *   through `renderFactorySlot` (the same route the shipped computer-use plugin
 *   uses) with our own inputs;
 * * `detail.tsx` — the card's detail seat: our kind-specific body for our
 *   requests, the shipped command line for everybody else's;
 * * `bodies.tsx` / `answer.ts` / `options.ts` — the four bodies, the draft state
 *   they edit, and which provider action each card verb sends.
 *
 * Everything registered here is effect-owned, so a plugin reload leaves no
 * duplicate entry, no leaked interaction and no second stylesheet.
 *
 * @module all-agents-in-dsh/client/approval
 */

import type { Context } from '@deepseek-ai/cordis'
import { slotsOf, type SlotComponent } from '../slots.js'
import type { AaidClientStore } from '../store.js'
import { ApprovalPanel } from './card.js'
import { ApprovalDetail } from './detail.js'
import {
  AaidPendingDomain,
  type AaidPendingInteraction,
  pendingPrecedenceOf,
  selectPendingInteraction,
  uiSessionOf,
} from './interaction.js'
import { APPROVAL_NS, en, zh } from './locales.js'
import { injectApprovalStyles } from './styles.js'

/**
 * Chain rank of the pending card.
 *
 * Lower wins, and the chain asks in rank order until one entry accepts. -5 is
 * ahead of every shipped composer entry (the shipped approval panel registers at
 * 1, the question card at the default 0, the computer-use plugin at -1) while
 * still declining every interaction that is not ours, so the rank only decides
 * who is *asked* first — never who renders what.
 */
const COMPOSER_PRIORITY = -5

/**
 * Rank of the card's body seat.
 *
 * A single slot renders its lowest-ranked entry and a second registration at the
 * same rank throws, so this must be non-zero: the chat package owns the seat at
 * the default 0 and keeps its own behaviour through the fallback in
 * `detail.tsx` rather than by winning the election.
 */
const DETAIL_PRIORITY = -1

/**
 * Register the approval surfaces.
 *
 * @param ctx - client root context.
 * @param store - the shared projection store.
 */
export function registerApproval(ctx: Context, store: AaidClientStore): void {
  injectApprovalStyles()
  ctx.effect(() => ctx.locale.register(APPROVAL_NS, { zh, en }), 'all-agents-in-dsh: approval dictionaries')

  const slots = slotsOf(ctx)
  const uiSession = uiSessionOf(ctx)
  // Without the slot registry there is nothing to draw on; without the Session
  // seat there is no way to publish an interaction. Either way the rest of the
  // bundle keeps working (the same rule the sibling areas follow).
  if (slots === undefined || uiSession === undefined) return

  const domain = new AaidPendingDomain(store, (message) => {
    ctx.logger?.warn?.(`all-agents-in-dsh: ${message}`)
  })

  // One domain for the whole plugin: it publishes the agent's request as this
  // Session's pending interaction and follows the projection until the effect is
  // disposed, which unpublishes whatever is still on screen.
  ctx.effect(
    () => {
      const publish = uiSession.registerPendingInteraction<AaidPendingInteraction>(pendingPrecedenceOf)
      const unpublish = domain.attach(publish)
      const unwatch = domain.open()
      return () => {
        unwatch()
        unpublish()
      }
    },
    'all-agents-in-dsh: pending interactions',
  )

  ctx.effect(
    () => slots.inject(
      'conversation.composer',
      () => slots.register(
        {
          name: 'conversation.composer',
          priority: COMPOSER_PRIORITY,
          locale: APPROVAL_NS,
          select: selectPendingInteraction,
          inject: () => ({ aaidPending: domain }),
        },
        ApprovalPanel as SlotComponent,
      ),
    ),
    'all-agents-in-dsh: pending card',
  )

  // The seat inside the reused card. Registered through `inject` because the
  // approval package declares it only once its factory is installed, and a
  // composition without that package keeps the degraded card from `card.tsx`.
  ctx.effect(
    () => slots.inject(
      'conversation.approval.detail',
      () => {
        try {
          return slots.register(
            {
              name: 'conversation.approval.detail',
              priority: DETAIL_PRIORITY,
              locale: APPROVAL_NS,
              inject: () => ({ aaidPendingOf: (callId: string) => domain.pendingOf(callId) }),
            },
            ApprovalDetail as SlotComponent,
          )
        } catch (error) {
          // A single slot throws when the rank is already taken. Losing the race
          // is survivable — the card still decides, it just carries no body — but
          // an uncaught throw here would take the whole browser half down.
          ctx.logger?.warn?.(`all-agents-in-dsh: no body seat in the approval card: ${messageOf(error)}`)
          return () => {}
        }
      },
    ),
    'all-agents-in-dsh: pending card body',
  )
}

/** Readable text for a caught value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
