/**
 * Chat row for the external agent's plan.
 *
 * The row mirrors the shipped todo panel: one 24px header line (leading glyph,
 * title, live progress, chevron) over a capped list of status-dotted items. It is
 * deliberately borderless — the chat flow owns row chrome — and it stays
 * expanded by default, because a plan is only useful when it is readable.
 *
 * @module all-agents-in-dsh/client/plan-row
 */

import { useState } from 'react'
import { StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidPlanItem } from '../shared/events.js'
import { Glyph } from './icons.js'
import type { AaidPlanNode } from './kinds.js'
import type { AaidKey } from './locales.js'

/** Props of the plan row: its node plus the `aaid` locale seat. */
export type PlanRowProps = {
  readonly node: AaidPlanNode
} & PropsLocale<'aaid'>

/**
 * Map one plan status onto the shared status-dot language.
 *
 * @param status - provider-normalized plan status.
 * @returns the dot state.
 */
function dotState(status: AaidPlanItem['status']): StateDotState {
  switch (status) {
    case 'completed': return 'done'
    case 'in_progress': return 'ongoing'
    case 'pending': return 'idle'
  }
}

/**
 * Map one plan status onto its localized status word.
 *
 * @param status - provider-normalized plan status.
 * @param t - namespace translator.
 * @returns the readable status label used as the dot's accessible name.
 */
function statusLabel(status: AaidPlanItem['status'], t: PlanRowProps['t']): string {
  const key: AaidKey = status === 'completed'
    ? 'plan.completed'
    : status === 'in_progress' ? 'plan.inProgress' : 'plan.pending'
  return t(key)
}

/**
 * Render one plan row.
 *
 * @param props - the assembled Chat node and the locale seat.
 * @returns the row, or null when the plan has no rows to show.
 */
export function PlanRow({ node, t }: PlanRowProps) {
  const [collapsed, setCollapsed] = useState(false)
  const items = node.data.items
  if (items.length === 0) return null

  const done = items.filter(item => item.status === 'completed').length
  const active = items.filter(item => item.status === 'in_progress').length
  const progress = t('plan.progress', { done, total: items.length })
  const summary = active === 0 ? progress : `${progress} · ${t('plan.active', { count: active })}`

  return (
    <section className="aaid-plan" data-kind="aaid-plan" data-aad-plan aria-label={t('plan.title')}>
      <button
        type="button"
        className="aaid-plan-head"
        aria-expanded={!collapsed}
        onClick={() => { setCollapsed(value => !value) }}
      >
        <span className="aaid-plan-lead" aria-hidden>
          <Glyph slot="plan" size={16} />
        </span>
        <span className="aaid-plan-title">{t('plan.title')}</span>
        <span className="aaid-plan-progress">{summary}</span>
        <span className="aaid-plan-chevron" aria-hidden>
          <Glyph slot={collapsed ? 'chevronDown' : 'chevronUp'} size={14} />
        </span>
      </button>
      {collapsed ? null : (
        <ul className="aaid-plan-list">
          {items.map((item, index) => (
            <li
              key={item.id ?? `${String(index)}:${item.text}`}
              className="aaid-plan-item"
              data-status={item.status}
            >
              <span className="aaid-plan-glyph" role="img" aria-label={statusLabel(item.status, t)}>
                <StateDot state={dotState(item.status)} />
              </span>
              <span className="aaid-plan-text">
                {item.status === 'in_progress' && item.activeForm !== undefined ? item.activeForm : item.text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
