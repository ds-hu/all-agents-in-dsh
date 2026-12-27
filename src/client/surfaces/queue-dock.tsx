/**
 * Queue dock: the prompts waiting in the external agent's own queue, mounted
 * in `conversation.input.dock` (tucked directly above the composer card,
 * matching DSH's native `QueueDock`).
 *
 * Matches native `QueueDock` behavior:
 * * empty queue renders nothing;
 * * a single queued item renders directly with no count header;
 * * multiple queued items start collapsed under a clickable count header.
 *
 * Actions still target the Paseo queue (`queueWithdraw` / `queuePromote`),
 * preserving AAID-specific sender labels, `held` flag, and `dispatching` lock.
 *
 * @module all-agents-in-dsh/client/surfaces/queue-dock
 */

import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidQueueRowView } from '../../shared/protocol.js'
import type { AaidSessionStore } from '../store/session.js'
import {
  Button,
  Modal,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconQueueOutlineRegular,
  IconSendOutlineRegular,
  IconTrashOutlineRegular,
  Tag,
  Tooltip,
} from '../ui/dsh-ui.js'
import type { T } from './surface-types.js'

/** Props of {@link QueueDock}. */
export interface QueueDockProps {
  /** Per-Session read model (queue slice + held flag + actions). */
  readonly store: AaidSessionStore
  /** Namespace translator. */
  readonly t: T
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'internal error'
}

function previewOf(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

function senderLabelOf(row: AaidQueueRowView, t: T): string | undefined {
  if (row.sender === 'user') return undefined
  const named = row.senderLabel?.trim()
  if (named !== undefined && named !== '') return named
  if (row.sender === 'notification') return t('queue.senderNotification')
  return row.sender === 'agent' ? t('queue.senderAgent') : t('queue.senderOther')
}

function QueueRow(props: {
  readonly row: AaidQueueRowView
  readonly showLead: boolean
  readonly busy: boolean
  readonly t: T
  readonly onWithdraw: (row: AaidQueueRowView) => void
  readonly canSteer: boolean
  readonly onInterrupt: (row: AaidQueueRowView) => void
  readonly onPromote: (row: AaidQueueRowView) => void
}): ReactNode {
  const { row, showLead, busy, t, onWithdraw, onPromote } = props
  const sender = senderLabelOf(row, t)
  const dispatching = row.state === 'dispatching'
  const disabled = busy || dispatching
  const preview = previewOf(row.text)
  const withdrawLabel = t('queue.withdraw')
  const steerLabel = t(props.canSteer ? 'queue.steer' : 'queue.interrupt')

  return (
    <li className="aaid-queue-row" data-aaid-queue-row={row.id}>
      {showLead && (
        <span className="aaid-queue-lead" aria-hidden="true">
          <IconQueueOutlineRegular size={14} />
        </span>
      )}
      {sender !== undefined && <span className="aaid-note">{sender}</span>}
      {row.held && (
        <Tag tone="warning">{t('queue.held')}</Tag>
      )}
      {dispatching && (
        <span className="aaid-queue-status" role="status">
          {t('queue.stateDispatching')}
        </span>
      )}
      <button type="button" className="aaid-queue-preview" title={preview}
        onClick={() => props.onInterrupt(row)}>{preview || t('queue.attachment')}</button>
      <span className="aaid-queue-actions">
        <Tooltip portal label={withdrawLabel} side="bottom" delayMs={500} disabled={disabled}>
          <button
            type="button"
            className="aaid-queue-action"
            aria-label={withdrawLabel}
            title={disabled ? withdrawLabel : undefined}
            disabled={disabled}
            onClick={() => { onWithdraw(row) }}
          >
            <IconTrashOutlineRegular size={14} />
          </button>
        </Tooltip>
        <Tooltip portal label={steerLabel} side="bottom" delayMs={500} disabled={disabled}>
          <button
            type="button"
            className="aaid-queue-action"
            aria-label={steerLabel}
            title={disabled ? steerLabel : undefined}
            disabled={disabled}
            data-aaid-promote={props.canSteer ? 'steer' : 'interrupt'}
            onClick={() => { if (props.canSteer) onPromote(row); else props.onInterrupt(row) }}
          >
            <IconSendOutlineRegular size={14} />
          </button>
        </Tooltip>
      </span>
    </li>
  )
}

/**
 * Render the queue dock above the composer card.
 *
 * @param props - store + translator.
 * @returns the dock, or null while empty.
 */
export function QueueDock({ store, t }: QueueDockProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const rawRows = state.queue ?? []
  const seen = new Set<string>()
  const rows: AaidQueueRowView[] = []
  for (const row of rawRows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    rows.push(row)
  }
  const held = state.view?.queueHeld ?? false
  const [collapsed, setCollapsed] = useState(true)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | undefined>(undefined)
  const listId = useId()
  const [inspectId, inspect] = useState<string>()
  const selected = rows.find(row => row.id === inspectId)
  useEffect(() => {
    if (!selected) inspect(undefined)
    if (rows.length === 0) setError(undefined)
  }, [selected, rows.length])

  useEffect(() => {
    if (rows.length === 0 && !collapsed) setCollapsed(true)
  }, [rows.length, collapsed])

  if (rows.length === 0) return null

  const hasHeader = rows.length > 1
  const interactionActive = busyIds.size > 0
  const expanded = !collapsed || interactionActive
  const listVisible = !hasHeader || expanded

  const act = async (
    row: AaidQueueRowView,
    run: (id: string) => Promise<{ readonly ok: boolean; readonly error?: string }>,
  ): Promise<void> => {
    setBusyIds((current) => new Set(current).add(row.id))
    setError(undefined)
    try {
      const response = await run(row.id)
      if (!response.ok) setError(t('queue.failed', { message: response.error ?? '' }))
    } catch (cause) {
      setError(t('queue.failed', { message: messageOf(cause) }))
    } finally {
      setBusyIds((current) => {
        const next = new Set(current)
        next.delete(row.id)
        return next
      })
    }
  }

  return (
    <section className="aaid-queue-dock" data-aaid-queue aria-label={t('queue.title')}>
      <div className="aaid-queue-panel">
        {hasHeader && (
          <button
            type="button"
            className="aaid-queue-head"
            aria-controls={listId}
            aria-expanded={expanded}
            disabled={interactionActive}
            onClick={() => { setCollapsed(value => !value) }}
          >
            <span className="aaid-queue-lead" aria-hidden="true">
              <IconQueueOutlineRegular size={14} />
            </span>
            <span className="aaid-queue-count" data-aaid-queue-summary>
              {t('queue.summary', { count: rows.length })}
            </span>
            {held && (
              <span data-aaid-queue-held title={t('queue.heldHint')}>
                <Tag tone="warning">{t('queue.held')}</Tag>
              </span>
            )}
            <span className="aaid-queue-chevron" aria-hidden="true">
              {expanded ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronUpOutlineRegular size={14} />}
            </span>
          </button>
        )}
        {!hasHeader && held && (
          <p className="aaid-queue-hint" data-aaid-queue-held data-aaid-queue-held-hint title={t('queue.heldHint')}>
            <Tag tone="warning">{t('queue.held')}</Tag>
            <span>{t('queue.heldHint')}</span>
          </p>
        )}
        {hasHeader && held && listVisible && (
          <p className="aaid-queue-hint" data-aaid-queue-held-hint>{t('queue.heldHint')}</p>
        )}
        <ul id={listId} className="aaid-queue-list" hidden={!listVisible} aria-label={t('queue.title')}>
          {listVisible && rows.map((row) => (
            <QueueRow
              key={row.id}
              row={row}
              showLead={!hasHeader}
              busy={interactionActive}
              canSteer={state.view?.canSteer === true && !held}
              onInterrupt={target => inspect(target.id)}
              t={t}
              onWithdraw={(target) => { void act(target, (id) => store.queueWithdraw(id)) }}
              onPromote={(target) => { void act(target, (id) => store.queuePromote(id)) }}
            />
          ))}
        </ul>
        {selected && <Modal open title={t('queue.title')} closeLabel={t('common.close')}
          onClose={() => inspect(undefined)}
          footer={<>
            <Button variant="outline" size="sm" onClick={() => inspect(undefined)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" disabled={interactionActive || selected.state === 'dispatching'}
              onClick={() => {
                inspect(undefined)
                void act(selected, id => store.queuePromote(id, 'interrupt'))
              }}>{t('queue.interrupt')}</Button>
          </>}>
          <div className="aaid-queue-full" data-aaid-queue-full>{selected.text || t('queue.attachment')}</div>
          <p className="aaid-note">{t('queue.confirm')}</p>
        </Modal>}
        {error !== undefined && <p className="aaid-queue-error aaid-error-text" role="alert">{error}</p>}
      </div>
    </section>
  )
}
