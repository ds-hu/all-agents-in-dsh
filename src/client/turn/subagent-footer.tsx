/**
 * Provider sub-agent footer: the agent's own sub-agents, under the native catalog.
 *
 * A provider sub-agent is not a DSH Session, so it cannot appear in the shipped
 * sub-agent tree — that tree lists Sessions. The Host mirrors the provider's list
 * into the native `subagent/catalog` projection as `external` entries, which the
 * shipped pill counts; this footer is where the live rows and their one action
 * live, because the projection rows themselves are read-only in the native tree.
 *
 * Seat: `conversation.session.header.actions.subagent.footer`, which the shipped
 * catalog renders *inside* its dropdown below the tree — so these rows cost no
 * header space and open only when the person asks for the catalog.
 *
 * The only action is "hide": the mirror is a display surface, and hiding is the
 * mirror's own detach (the Host keeps a per-Session hidden set and republishes).
 *
 * @module all-agents-in-dsh/client/turn/subagent-footer
 */

import { IconEyeOffOutlineRegular, StateDot, Tooltip, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidSubagentView } from '../../shared/control.js'
import type { AaidClientStore } from '../store.js'
import { useAaidActions, useAaidControl } from './hooks.js'
import { TURN_NS } from './locales.js'

/** Props of the sub-agent footer: one Session's seat, the store and `t`. */
export type SubagentFooterProps = {
  /** DSH Session identity the header renders for. */
  readonly sessionId: string
  /** Shared read model (projection + action channel). */
  readonly aaid: AaidClientStore
} & PropsLocale<typeof TURN_NS>

/**
 * Map one provider status onto the shared status-dot language.
 *
 * @param status - provider lifecycle state.
 * @returns the dot state.
 */
function dotState(status: AaidSubagentView['status']): StateDotState {
  switch (status) {
    case 'running': return 'ongoing'
    case 'completed': return 'done'
    case 'failed': return 'error'
    case 'canceled': return 'idle'
  }
}

/**
 * Localized word for one provider status (also the dot's accessible name).
 *
 * @param status - provider lifecycle state.
 * @param t - namespace translator.
 * @returns the status word.
 */
function statusWord(status: AaidSubagentView['status'], t: SubagentFooterProps['t']): string {
  switch (status) {
    case 'running': return t('sub.status.running')
    case 'completed': return t('sub.status.completed')
    case 'failed': return t('sub.status.failed')
    case 'canceled': return t('sub.status.canceled')
  }
}

/**
 * The row's primary line: provider title, else its subtitle, else a placeholder.
 *
 * Provider text is display-only and never re-derived, so a title that is empty or
 * blank falls through instead of rendering an empty row.
 *
 * @param row - provider sub-agent row.
 * @param t - namespace translator.
 * @returns the label to draw.
 */
function rowTitle(row: AaidSubagentView, t: SubagentFooterProps['t']): string {
  const title = row.title?.trim()
  if (title !== undefined && title !== '') return title
  const subtitle = row.subtitle?.trim()
  if (subtitle !== undefined && subtitle !== '') return subtitle
  return t('sub.untitled')
}

/**
 * Render the provider sub-agent rows.
 *
 * @param props - Session seat, store and namespace translator.
 * @returns the footer, or null outside AAID Sessions and while every row is hidden.
 */
export function SubagentFooter({ sessionId, aaid, t }: SubagentFooterProps) {
  const control = useAaidControl(aaid, sessionId)
  const { busy, error, act } = useAaidActions(aaid)
  const rows = (control?.subagents ?? []).filter(row => !row.hidden)
  if (control === undefined || rows.length === 0) return null
  return (
    <div className="aaid-sub" data-aaid-subagents role="group" aria-label={t('sub.aria')}>
      <div className="aaid-sub-head">
        <span>{t('sub.title')}</span>
        <span>{t('sub.count', { count: rows.length })}</span>
      </div>
      <ul className="aaid-sub-list" aria-label={t('sub.aria')}>
        {rows.map((row) => {
          const title = rowTitle(row, t)
          const word = statusWord(row.status, t)
          const description = row.description?.trim()
          return (
            <li key={row.id} className="aaid-sub-row">
              <StateDot state={dotState(row.status)} />
              {description !== undefined && description !== ''
                ? (
                  <Tooltip label={description} side="top">
                    <span className="aaid-sub-name">{title}</span>
                  </Tooltip>
                )
                : <span className="aaid-sub-name">{title}</span>}
              <span className="aaid-sub-state">{word}</span>
              <Tooltip label={t('sub.hide', { title })} side="top">
                <button
                  type="button"
                  className="aaid-turn-icon"
                  aria-label={t('sub.hide', { title })}
                  disabled={busy.has(`sub:${row.id}`)}
                  onClick={() => { void act(`sub:${row.id}`, 'hideSubagent', { sessionId, subagentId: row.id }) }}
                >
                  <IconEyeOffOutlineRegular size={14} />
                </button>
              </Tooltip>
            </li>
          )
        })}
      </ul>
      {error !== undefined && <p className="aaid-turn-error">{t('sub.failed', { error })}</p>}
    </div>
  )
}
