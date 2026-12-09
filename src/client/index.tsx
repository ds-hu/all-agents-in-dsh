/**
 * Browser half of All Agents in DSH.
 *
 * One plugin mount wires every surface the plugin adds to the native Web UI:
 *
 * * the locale dictionaries for the `aaid` namespace;
 * * one read model (SSE status/session stream + loopback commands) shared by the
 *   header badge and the settings page;
 * * two Chat-row Definitions (the external agent's plan and its notices) plus
 *   their keyed renderers;
 * * keyed tool cards for the eight synthetic `aaid_*` tool names;
 * * the session-header agent badge (plus its connection-error pill) and the
 *   sidebar Session-row mark;
 * * the bundle configuration page (connection + agents + row switches).
 *
 * The stylesheet is injected at mount because plugin bundles have no CSS
 * pipeline; every registration below is effect-owned so a plugin reload leaves
 * no duplicate row, card or stream behind.
 *
 * @module all-agents-in-dsh/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AAID_TOOL_NAMES } from '../shared/tools.js'
import { registerApproval } from './approval/index.js'
import { CONFIG_ENTRY_ID, configFormOf } from './config.js'
import { mountInheritance } from './inherit-selection.js'
import { registerIntake } from './intake/index.js'
import { NOTICE_KIND, PLAN_KIND, noticeDefinition, planDefinition } from './kinds.js'
import { NS, en, zh, type AaidKey } from './locales.js'
import { NoticeRow } from './notice-row.js'
import { PlanRow } from './plan-row.js'
import { SessionBadge, SessionBadgeMark, SessionConnectionNotice } from './session-badge.js'
import { registerSeats } from './seats/index.js'
import { SettingsPage } from './settings.js'
import { slotsOf, type SlotComponent } from './slots.js'
import { AaidClientStore } from './store.js'
import { injectClientStyles } from './styles.js'
import { AaidToolView } from './tool-views.js'
import { registerTurnSurfaces } from './turn/index.js'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy owned by the All-Agents-in-DSH browser half. */
    aaid: AaidKey
  }
}

/** Cordis plugin name of the browser half. */
export const name = 'all-agents-in-dsh/client'

/** Browser services this half needs. */
export const inject = ['slots', 'locale', 'uiConversation']

/**
 * Register this bundle's browser surfaces.
 *
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  injectClientStyles()
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'all-agents-in-dsh: dictionaries')

  const store = new AaidClientStore()
  ctx.effect(() => store.open(), 'all-agents-in-dsh: event stream')

  // A blank AAID conversation inherits the agent and model the person used last
  // (Paseo parity). Optional: a build without the model-selection plugin keeps the
  // previous behaviour instead of losing the whole browser half.
  ctx.effect(
    () => {
      const release = mountInheritance(ctx, (level, message) => {
        if (level === 'warn') ctx.logger?.warn?.(`all-agents-in-dsh: ${message}`)
        else ctx.logger?.info?.(`all-agents-in-dsh: ${message}`)
      })
      return () => { release?.() }
    },
    'all-agents-in-dsh: inherited model selection',
  )

  // Chat rows exist even without a slot registry, so they register first.
  ctx.effect(() => ctx.uiConversation.events.register(planDefinition), 'all-agents-in-dsh: plan row definition')
  ctx.effect(() => ctx.uiConversation.events.register(noticeDefinition), 'all-agents-in-dsh: notice row definition')

  const slots = slotsOf(ctx)
  if (slots === undefined) return

  // Native-control projections. Each area owns its own components, locale
  // namespace and stylesheet; the entry only decides the order, so a broken area
  // cannot stop the others from mounting.
  registerSeats(ctx, store)
  registerApproval(ctx, store)
  registerIntake(ctx, store)
  registerTurnSurfaces(ctx, store)

  // `slots.inject` owns its watch on the registry's fiber, so every call is
  // wrapped in OUR effect: a plugin unload must dispose the live entries too,
  // otherwise a reload would leave a second badge and a stale tool card pointing
  // at the closed store.
  ctx.effect(
    () => slots.inject('conversation.chat.node', () => [
      slots.register(
        { name: 'conversation.chat.node', key: PLAN_KIND, locale: NS },
        PlanRow as SlotComponent,
      ),
      slots.register(
        { name: 'conversation.chat.node', key: NOTICE_KIND, locale: NS },
        NoticeRow as SlotComponent,
      ),
    ]),
    'all-agents-in-dsh: chat rows',
  )

  // Every synthetic name shares one dispatcher: the card varies by the call's
  // presentation meta, not by the wire name it arrived under.
  ctx.effect(
    () => slots.inject('tool.call.toolview', function* () {
      for (const toolName of AAID_TOOL_NAMES) {
        yield slots.register(
          { name: 'tool.call.toolview', key: toolName, locale: NS },
          AaidToolView as SlotComponent,
        )
      }
    }),
    'all-agents-in-dsh: tool cards',
  )

  ctx.effect(() => slots.inject(
    'conversation.session.header.actions',
    () => [
      slots.register(
        {
          name: 'conversation.session.header.actions',
          id: 'aaid-connection',
          // Ahead of the badge: an unreachable daemon is the stronger signal.
          order: -6,
          locale: NS,
          inject: () => ({ aaid: store }),
        },
        SessionConnectionNotice as SlotComponent,
      ),
      slots.register(
        {
          name: 'conversation.session.header.actions',
          id: 'aaid-agent',
          // Right after the agent-preset label (-10), before the subagent/job lists.
          order: -5,
          locale: NS,
          inject: () => ({ aaid: store }),
        },
        SessionBadge as SlotComponent,
      ),
    ],
  ), 'all-agents-in-dsh: header surfaces')

  // The sidebar row seat is the row's own 16px state cell, so it is a
  // decoration, not a control: it may mount for every listed Session, reads only
  // the projection, and never binds or retains anything. The row keeps its
  // native status dot whenever that state outranks the mark (running, pending
  // interaction, unread), which is why the mark's hook covers idle rows.
  ctx.effect(
    () => slots.inject(
      'sidebar.session.row.leading',
      () => slots.register(
        {
          name: 'sidebar.session.row.leading',
          id: 'aaid-agent-mark',
          order: 5,
          locale: NS,
          inject: () => ({ aaid: store }),
        },
        SessionBadgeMark as SlotComponent,
      ),
    ),
    'all-agents-in-dsh: sidebar mark',
  )

  // The configuration form is a service, not a prop: the plugin-detail page
  // renders this slot with `{view:'page'}` only, so it is read from the service
  // and re-read if that service is replaced.
  ctx.inject(['configForms'], (scoped) => {
    const config = configFormOf(scoped.get('configForms'))
    if (config === undefined) return
    scoped.effect(
      () => slots.inject(
        'plugins.bundle.config',
        () => slots.register(
          {
            name: 'plugins.bundle.config',
            key: CONFIG_ENTRY_ID,
            locale: NS,
            inject: () => ({ aaid: store, config }),
          },
          SettingsPage as SlotComponent,
        ),
      ),
      'all-agents-in-dsh: settings page',
    )
  })
}
