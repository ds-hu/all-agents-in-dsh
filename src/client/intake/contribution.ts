/**
 * The `+` entry: the shipped command menu's one route to the agent's list.
 *
 * The composer's `+` button does not open a menu of its own — it opens the shipped
 * slash menu on the `command` source (`inputTriggers.toggleSource('command', …)`),
 * so the only row it can ever show for this bundle is a *client command
 * contribution*. That is the mechanism used here: one contribution, AAID sessions
 * only, whose bare invocation opens {@link AgentCommandPanel}.
 *
 * Why a contribution and not a source: a second `/` source is invisible to the `+`
 * button (the button names its source), while a contribution is merged into the
 * `command` source's own catalog and therefore appears in both places. The two
 * entry points stay complementary — `/` lists the agent's commands inline, `+`
 * opens the same list as a dialog with search and keyboard movement.
 *
 * Availability is answered from the read model, synchronously, because the menu
 * polls it per candidate pass: a Session the projection does not know yet simply
 * does not show the row (the projection arrives with the Session's own badge, so
 * this is the first frame or two after a page load).
 *
 * @module all-agents-in-dsh/client/intake/contribution
 */

import type { AaidClientStore } from '../store.js'
import type { IntakeActions } from './actions.js'
import type { AaidCommandContribution } from './faces.js'
import { AgentEntryGlyph } from './glyphs.js'
import type { IntakeTranslate } from './locales.js'

/**
 * Command name of the `+` entry.
 *
 * Prefixed so it cannot collide with a first-party command; a collision throws at
 * registration, and this name is also what a person would type (`/aaid-agents`).
 */
export const PLUS_COMMAND_NAME = 'aaid-agents'

/**
 * Build the `+` entry contribution.
 *
 * @param store - shared read model (availability is read from it).
 * @param intake - the area's actions.
 * @param t - translate bound to this area's namespace.
 * @returns the contribution to register.
 */
export function agentCommandContribution(
  store: AaidClientStore,
  intake: IntakeActions,
  t: IntakeTranslate,
): AaidCommandContribution {
  return {
    name: PLUS_COMMAND_NAME,
    label: () => t('plus.label'),
    description: () => t('plus.description'),
    icon: AgentEntryGlyph,
    // Called per candidate pass with a fresh projection: read, never cache.
    available: (session) => {
      // A cold page has no projection yet. Asking for it here costs nothing when
      // it is already loaded and makes the row appear on the next open instead of
      // waiting for the Session header's own first fetch.
      store.ensureSession(session.sessionId)
      return store.session(session.sessionId) !== undefined
    },
    ui: {
      kind: 'action',
      run: (session) => { intake.open(session.sessionId) },
    },
  }
}
