/**
 * Composer intake (v0.2.0): what the person types and attaches, routed at the
 * external agent instead of the harness.
 *
 * Two complaints live behind this area, and they are the same complaint seen from
 * two sides — the composer talks about the wrong program:
 *
 * * typing `/` offered DSH's own commands and DSH's packaged skills (the office
 *   ones) in a conversation served by Codex or Claude Code, and
 * * the `+` button had no way to reach the commands the agent actually publishes.
 *
 * The skill half of the first complaint is fixed one layer up, in the preset: the
 * AAID preset mounts an empty skills registry, so `skills/list` answers nothing and
 * the shipped skill group disappears from AAID sessions (see
 * `presets/aaid.patch.yml`). What a *client* can fix is the other half — so this
 * area adds the agent's own catalog to the same menu, and gives the `+` button a
 * row that opens it.
 *
 * Three surfaces, one namespace, one action object:
 *
 * * {@link agentCommandSource} — the `/` group listing the agent's commands and
 *   skills (`order: 1`, i.e. between DSH's commands and DSH's skills),
 * * {@link agentCommandContribution} — the `+`/`/` command that opens the panel,
 * * {@link AgentCommandPanel} — the native `Modal` with search and keyboard
 *   movement, mounted in the composer's overlay slot.
 *
 * Every registration is effect-owned (`ctx.effect`) because the panel, the source
 * and the dictionaries all outlive a strict-mode render and must disappear with a
 * plugin unload: a reload that left the source registered would throw on the
 * duplicate name, and one that left the panel mounted would render a second
 * dialog. Styles are injected once under an area marker, which is idempotent.
 *
 * @module all-agents-in-dsh/client/intake
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AaidClientStore } from '../store.js'
import { slotsOf, type SlotComponent } from '../slots.js'
import { injectAreaStyles } from '../styles.js'
import { intakeActions } from './actions.js'
import { agentCommandContribution, PLUS_COMMAND_NAME } from './contribution.js'
import { commandUiOf, inputTriggersOf } from './faces.js'
import { INTAKE_NS, en, zh, type IntakeKey } from './locales.js'
import { AgentCommandPanel } from './panel.js'
import { agentCommandSource, AGENT_SOURCE_NAME } from './source.js'
import { INTAKE_CSS } from './styles.js'
import { IntakePanelState } from './ui-state.js'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy owned by the composer-intake area. */
    'aaid.intake': IntakeKey
  }
}

/** Slot entry id of the panel inside the composer overlay. */
const PANEL_ENTRY_ID = 'aaid-agent-commands'

/**
 * Overlay order of the panel.
 *
 * After the shipped slash menu and the shipped popup shell (both order 1): the two
 * are mutually exclusive with this panel in practice, but if a menu is open the
 * person just typed a trigger, and that menu should be the thing in front.
 */
const PANEL_ENTRY_ORDER = 50

/**
 * Register the composer-intake surfaces.
 *
 * @param ctx - client root context.
 * @param store - the shared projection store.
 */
export function registerIntake(ctx: Context, store: AaidClientStore): void {
  // The area owns its copy: registered (and disposed) with the area, so a reload
  // cannot leave a half-translated namespace behind.
  ctx.effect(
    () => ctx.locale.register(INTAKE_NS, { zh, en }),
    'all-agents-in-dsh: intake dictionaries',
  )
  // Styles have no owning fiber; the area marker makes the second injection a
  // replacement rather than a duplicate sheet.
  injectAreaStyles('intake', INTAKE_CSS)

  const t = ctx.locale.bind(INTAKE_NS)
  const ui = new IntakePanelState()
  ctx.effect(() => () => { ui.dispose() }, 'all-agents-in-dsh: intake panel state')
  const intake = intakeActions(ctx, store, ui, t)

  // Each surface is optional on its own: a profile may mount the conversation
  // without the command service, and the remaining surfaces must still work.
  const triggers = inputTriggersOf(ctx)
  if (triggers !== undefined) {
    ctx.effect(
      () => triggers.registerSource(agentCommandSource(intake, t)),
      `all-agents-in-dsh: /${AGENT_SOURCE_NAME} source`,
    )
  }

  const commands = commandUiOf(ctx)
  if (commands !== undefined) {
    ctx.effect(
      () => {
        try {
          const dispose = commands.register(agentCommandContribution(store, intake, t))
          // The `+` entry is the only row this bundle adds to the shipped command menu, and
          // a registration that is silently refused looks exactly like a menu that never
          // offers it. One line per page load keeps the two apart.
          console.info(`aaid intake: registered /${PLUS_COMMAND_NAME} as the "+" entry`)
          return dispose
        } catch (error) {
          console.info(`aaid intake: could not register /${PLUS_COMMAND_NAME}: ${String((error as Error)?.message ?? error)}`)
          return () => undefined
        }
      },
      `all-agents-in-dsh: /${PLUS_COMMAND_NAME} command`,
    )
  } else {
    console.info('aaid intake: no commandUi service, so the "+" entry is not registered')
  }

  const slots = slotsOf(ctx)
  if (slots !== undefined) {
    ctx.effect(
      () => slots.inject('conversation.input.overlay', () => slots.register(
        {
          name: 'conversation.input.overlay',
          id: PANEL_ENTRY_ID,
          order: PANEL_ENTRY_ORDER,
          locale: INTAKE_NS,
          // The renderer hands session-scoped entries their Session id; the panel
          // needs nothing else from the page.
          inject: (sessionId) => ({ sessionId, aaid: store, ui, intake }),
        },
        AgentCommandPanel as SlotComponent,
      )),
      'all-agents-in-dsh: intake panel',
    )
  }
}
