/**
 * Background pill: the background tasks the external agent reports it is running.
 *
 * DSH has its own background-job pill in the session header. This one is the
 * *external* agent's workload, which never becomes a DSH job — the daemon owns
 * those processes, so the only useful action is to ask it to stop one, and the
 * only honest place to show them is next to the composer the person types into.
 *
 * Seat: `conversation.input.left` — the compact band at the left of the composer
 * tool row, so one pill costs no vertical space. The list itself is portaled to
 * the document body: the ledger's own note for this slot says fixed overlays must
 * portal out of the docked composer, which clips and stacks its children.
 *
 * Stopping arms on the first press and confirms on the second (the shipped job
 * pill's rule): a stray click on a background task would otherwise kill work the
 * person cannot restart.
 *
 * @module all-agents-in-dsh/client/turn/background-pill
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  IconLoadingOutlineRegular, IconQueueOutlineRegular, IconStopFillRegular, MenuSurface,
  Tooltip, useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidBackgroundItemView } from '../../shared/control.js'
import type { AaidClientStore } from '../store.js'
import { useAaidActions, useAaidControl } from './hooks.js'
import { TURN_NS } from './locales.js'

/** How long an armed stop waits for its confirming press. */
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
  const rootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  // One anchor name per mounted pill: the menu's CSS anchors itself to the
  // trigger, and two Sessions in one page would otherwise share the name.
  const anchorName = `--aaid-bg-${useId().replaceAll(':', '')}`
  const tasks = control?.background ?? []
  const close = useCallback(() => {
    setOpen(false)
    setArmed(undefined)
  }, [])
  useDismissOnOutsidePointer(rootRef, open, close, menuRef)
  useEffect(() => {
    // The pill unmounts with its Session; a stale armed row must not survive it.
    if (tasks.length === 0 && open) close()
  }, [tasks.length, open, close])
  useEffect(() => {
    if (armed === undefined) return
    const timer = setTimeout(() => { setArmed(undefined) }, ARM_MS)
    return () => { clearTimeout(timer) }
  }, [armed])
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open, close])
  if (control === undefined || tasks.length === 0) return null
  const countLabel = t('bg.pill', { count: tasks.length })
  const press = (task: AaidBackgroundItemView): void => {
    if (armed !== task.id) {
      setArmed(task.id)
      return
    }
    setArmed(undefined)
    void act(`bg:${task.id}`, 'backgroundStop', { sessionId, taskId: task.id })
  }
  return (
    <div ref={rootRef} className="aaid-bg" data-aaid-background style={{ anchorName }}>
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
      {open && createPortal(
        <MenuSurface
          ref={menuRef}
          className="aaid-bg-menu"
          style={{ positionAnchor: anchorName }}
          role="group"
          aria-label={t('bg.title')}
        >
          <div className="aaid-bg-head">
            <IconQueueOutlineRegular size={12} />
            <span>{t('bg.title')}</span>
          </div>
          <ul className="aaid-bg-list" aria-label={t('bg.title')}>
            {tasks.map((task) => {
              const stopping = busy.has(`bg:${task.id}`)
              const isArmed = armed === task.id
              const detail = task.status ?? task.description
              return (
                <li key={task.id} className="aaid-bg-row">
                  <span className="aaid-bg-text">
                    <span className="aaid-bg-name" title={task.title}>{task.title}</span>
                    {detail !== undefined && detail !== '' && <span className="aaid-bg-detail">{detail}</span>}
                  </span>
                  <Tooltip label={isArmed ? t('bg.confirm') : t('bg.stopAria', { title: task.title })} side="top">
                    <button
                      type="button"
                      className="aaid-bg-stop"
                      data-armed={isArmed || undefined}
                      disabled={stopping}
                      aria-label={t('bg.stopAria', { title: task.title })}
                      onClick={() => { press(task) }}
                    >
                      {stopping ? <IconLoadingOutlineRegular size={10} /> : <IconStopFillRegular size={10} />}
                      {isArmed && <span>{t('bg.confirm')}</span>}
                    </button>
                  </Tooltip>
                </li>
              )
            })}
          </ul>
          {error !== undefined && <p className="aaid-turn-error">{t('bg.failed', { error })}</p>}
        </MenuSurface>,
        document.body,
      )}
    </div>
  )
}
