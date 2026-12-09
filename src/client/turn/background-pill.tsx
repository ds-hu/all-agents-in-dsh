/**
 * Background tasks the external agent reports, as one composer pill.
 *
 * Why a pill and not a dock row: a background task is a *state*, not a turn
 * event. It costs no vertical space in the composer tool row, and it borrows the
 * shipped `Menu` for the list so the popup's dismissal, keyboard handling and
 * elevation are the product's own rather than a second implementation.
 *
 * Nothing renders outside an AAID Session or while the agent reports no task,
 * which is what keeps a stock DSH composer byte-identical.
 *
 * @module all-agents-in-dsh/client/turn/background-pill
 */

import { useEffect, useState, type ReactNode } from 'react'
import {
  IconLoadingOutlineRegular, IconQueueOutlineRegular, Menu, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidBackgroundItemView } from '../../shared/control.js'
import type { AaidClientStore } from '../store.js'
import { useAaidActions, useAaidControl } from './hooks.js'
import { TURN_NS } from './locales.js'

/** How long an armed row waits for its confirming press. */
const ARM_MS = 3_000

/** Props of the background pill: one Session's seat, the store and `t`. */
export type BackgroundPillProps = {
  /** DSH Session identity the composer renders for. */
  readonly sessionId: string
  /** Shared read model (projection + action channel). */
  readonly aaid: AaidClientStore
} & PropsLocale<typeof TURN_NS>

/**
 * Render the pill and, while open, its task list.
 *
 * @param props - Session seat, store and namespace translator.
 * @returns the pill, or null outside AAID Sessions and while no task is reported.
 */
export function BackgroundPill({ sessionId, aaid, t }: BackgroundPillProps) {
  const control = useAaidControl(aaid, sessionId)
  const { busy, error, act } = useAaidActions(aaid)
  const [open, setOpen] = useState(false)
  const [armed, setArmed] = useState<string | undefined>(undefined)
  const tasks = control?.background ?? []
  useEffect(() => {
    // A stale armed row must not survive its task, and a list that emptied itself
    // must not leave an open menu pointing at nothing.
    if (armed !== undefined && !tasks.some(task => task.id === armed)) setArmed(undefined)
  }, [armed, tasks])
  useEffect(() => {
    if (armed === undefined) return
    const timer = setTimeout(() => { setArmed(undefined) }, ARM_MS)
    return () => { clearTimeout(timer) }
  }, [armed])
  if (control === undefined || tasks.length === 0) return null
  const countLabel = t('bg.pill', { count: tasks.length })
  /** Stop one task, two presses: the first arms the row. */
  const press = (task: AaidBackgroundItemView): void => {
    if (armed !== task.id) {
      setArmed(task.id)
      return
    }
    setArmed(undefined)
    void act(`bg:${task.id}`, 'backgroundStop', { sessionId, taskId: task.id })
  }
  const rows: MenuButtonRow[] = tasks.map((task) => {
    const stopping = busy.has(`bg:${task.id}`)
    const isArmed = armed === task.id
    const detail = task.status ?? task.description
    return {
      id: task.id,
      label: task.title,
      ...(detail === undefined || detail === '' ? {} : { description: detail }),
      ...(isArmed ? { hint: t('bg.confirm') } : {}),
      active: isArmed,
      ...(stopping ? { icon: <IconLoadingOutlineRegular size={12} /> } : {}),
      ...(stopping ? { disabled: true } : {}),
      onSelect: () => { press(task) },
    }
  })
  return (
    <div className="aaid-bg" data-aaid-background>
      <Menu
        open={open}
        onClose={() => { setOpen(false) }}
        onSelect={() => { setOpen(false) }}
        side="top"
        align="start"
        portal
        compact
        items={rows}
        footer={[{ type: 'label', id: 'aaid-bg-foot', text: error === undefined ? t('bg.title') : t('action.failed', { error }) }]}
        anchor={(
          <Tooltip label={countLabel} side="top" disabled={open}>
            <button
              type="button"
              className="aaid-bg-trigger"
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={t('bg.pillAria', { count: tasks.length })}
              onClick={() => { setOpen(current => !current) }}
            >
              <IconQueueOutlineRegular size={14} />
              <span>{countLabel}</span>
            </button>
          </Tooltip>
        )}
      />
    </div>
  )
}

/**
 * One row this pill hands to the shipped menu.
 *
 * Declared structurally instead of imported: the menu's item type lives in a
 * platform package whose exact export name differs between DSH lines, while the
 * fields used here (id, label, description, hint, active, icon, disabled,
 * onSelect) are the ones its own callers set.
 */
interface MenuButtonRow {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly hint?: string
  readonly active?: boolean
  readonly icon?: ReactNode
  readonly disabled?: boolean
  readonly onSelect: () => void
}
