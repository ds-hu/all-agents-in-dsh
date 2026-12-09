/**
 * The `/` source that lists the external agent's own commands and skills.
 *
 * This is the complaint this area answers: in an AAID conversation, typing `/`
 * used to offer *DSH's* commands and DSH's packaged skills — a menu about the
 * wrong program. The agent's own list is what the person is looking for, because
 * that list is what the agent will actually interpret.
 *
 * Two things had to be true for a second `/` group to be the right shape:
 *
 * * the shipped menu already renders one group per source, so this bundle adds a
 *   group instead of replacing the native one (a pick here must never become a DSH
 *   command claim), and
 * * the rows must be *self-serving*: the catalog lives on the Host, so the source
 *   asks the shared read model for it during a menu pass and waits (bounded) only
 *   when the projection has not arrived yet.
 *
 * A pick returns plain text. That is deliberately the whole behavior: the external
 * agent parses its own `/name` syntax when the message arrives, exactly as it does
 * for a prompt typed by hand, and DSH never claims the line.
 *
 * The rows are titled with a `section` heading rather than the source name: the
 * shipped menu titles a group with `t(<source name>)` from its own dictionary, so
 * an unknown name would render as an untranslated identifier. A section heading is
 * this bundle's own copy.
 *
 * @module all-agents-in-dsh/client/intake/source
 */

import { rankByName } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AaidCommandView } from '../../shared/control.js'
import type { AaidTriggerCandidate, AaidTriggerSource } from './faces.js'
import { CommandGlyph, SkillGlyph } from './glyphs.js'
import type { IntakeTranslate } from './locales.js'
import type { IntakeActions } from './actions.js'

/** Source name: unique within the `/` trigger, stable across reloads. */
export const AGENT_SOURCE_NAME = 'aaid.agent'

/**
 * Menu order of the agent group.
 *
 * After the shipped `command` group (default 0) and before the shipped `skill`
 * group (order 2): a person who typed `/` in an AAID conversation gets DSH's own
 * commands first, then the agent's — the order the two vocabularies matter in.
 */
const AGENT_SOURCE_ORDER = 1

/**
 * Build the `/` source.
 *
 * @param intake - the area's actions (catalog reads and prewarm).
 * @param t - translate bound to this area's namespace.
 * @returns the source to register.
 */
export function agentCommandSource(intake: IntakeActions, t: IntakeTranslate): AaidTriggerSource {
  return {
    trigger: '/',
    name: AGENT_SOURCE_NAME,
    order: AGENT_SOURCE_ORDER,
    async candidates(session, { query, signal }) {
      // A superseded query must not spend the wait; `load` resolves on abort.
      const rows = await intake.load(session.sessionId, signal)
      if (signal.aborted) return []
      const section = t('source.section')
      return rankByName(rows, query).map(row => candidateOf(row, section, t))
    },
    onPick({ candidate }) {
      // Plain text, exactly what the agent's own CLI reads from a prompt.
      return { text: `/${candidate.name} ` }
    },
    warm(session) {
      // Scope birth is the cheapest moment to fetch: the first `/` then has rows
      // without waiting for a round trip.
      intake.prewarm(session.sessionId)
    },
  }
}

/**
 * Project one catalog row to a menu candidate.
 *
 * @param row - the agent's row.
 * @param section - localized heading shared by this group's rows.
 * @param t - translate bound to this area's namespace.
 * @returns the candidate.
 */
function candidateOf(row: AaidCommandView, section: string, t: IntakeTranslate): AaidTriggerCandidate {
  return {
    name: row.name,
    // The argument hint leads: it tells a person what to type next, while the
    // description explains what the command is for.
    description: describeRow(row, t),
    icon: row.kind === 'skill' ? SkillGlyph : CommandGlyph,
    section,
  }
}

/**
 * Compose one row's secondary line.
 *
 * @param row - the agent's row.
 * @param t - translate bound to this area's namespace.
 * @returns `argumentHint · kind · description`, omitting the parts that are empty.
 */
function describeRow(row: AaidCommandView, t: IntakeTranslate): string {
  const kind = row.kind === 'skill' ? t('panel.kind.skill') : t('panel.kind.command')
  const parts = [row.argumentHint, kind, row.description].filter(part => part.length > 0)
  return parts.join(' · ')
}
