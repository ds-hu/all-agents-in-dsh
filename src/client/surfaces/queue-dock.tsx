/**
 * Queue dock: the prompts waiting in the external agent's own queue
 * (CLIENT-PLAN §5), above the composer.
 *
 * Collapsed to the `queue.summary` head line until expanded; expanded, one
 * row per waiting prompt — sender kind, one-line preview, withdraw and
 * promote. The store owns the queue slice (frames and action replies
 * replace it whole); this surface only acts through
 * `queueWithdraw` / `queuePromote` and reports failures inline. Renders
 * nothing while the queue is empty.
 *
 * @module all-agents-in-dsh/client/surfaces/queue-dock
 */

import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidQueueRowView } from '../../shared/protocol.js'
import type { AaidSessionStore } from '../store/session.js'
import { Button, Chip, IconButton } from '../ui/primitives.js'
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, SteerIcon } from '../ui/icons.js'

/** Translator of the `aaid` namespace; structural so this file has no cross-file race with `types.ts`. */
type T = (key: string, params?: Record<string, string | number>) => string

/** Props of {@link QueueDock}. */
export interface QueueDockProps {
  /** Per-Session read model (queue slice + held flag + actions). */
  readonly store: AaidSessionStore
  /** Namespace translator. */
  readonly t: T
}

/** Rows past this count collapse to the head line until expanded (the old queue track's rule). */
const COLLAPSE_ABOVE = 3

/**
 * Displayable message for a thrown value.
 * @param error - caught value. @returns a non-empty message.
 */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'internal error'
}

/**
 * Collapse a prompt to one readable line.
 * @param text - prompt as the daemon reports it. @returns single-spaced, single-line text.
 */
function previewOf(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

/**
 * Visible sender label of one queue row.
 *
 * The person's own prompts carry no label; a named sender wins, then the
 * notification kind gets its locale label.
 * @param row - queue row. @param t - translator.
 * @returns the label, or undefined for the person's own prompts.
 */
function senderLabelOf(row: AaidQueueRowView, t: T): string | undefined {
  if (row.sender === 'user') return undefined
  const named = row.senderLabel?.trim()
  if (named !== undefined && named !== '') return named
  if (row.sender === 'notification') return t('queue.senderNotification')
  // TODO(locale): queue.senderAgent / queue.senderOther — only notification is in ui/locales.ts yet.
  return row.sender === 'agent' ? 'Agent' : 'External'
}

/**
 * One queue row: sender kind, preview, held/dispatching flags, withdraw and
 * promote. A dispatching row is already leaving — every control is inert.
 * @param props - row, busy flag, translator and the two actions.
 * @returns the list item.
 */
function QueueRow(props: {
  readonly row: AaidQueueRowView
  readonly busy: boolean
  readonly t: T
  readonly onWithdraw: (row: AaidQueueRowView) => void
  readonly onPromote: (row: AaidQueueRowView) => void
}): ReactNode {
  const { row, busy, t, onWithdraw, onPromote } = props
  const sender = senderLabelOf(row, t)
  const dispatching = row.state === 'dispatching'
  const disabled = busy || dispatching
  const preview = previewOf(row.text)
  return (
    <li className="aaid-track-row" data-aaid-queue-row={row.id}>
      {sender !== undefined && <span className="aaid-note">{sender}</span>}
      {/* The row's own flag, not just the queue-wide one: Stop pauses the rows
          already waiting, while a prompt queued afterwards is not held. */}
      {row.held && (
        <span className="aaid-note" title={t('queue.heldHint')}>
          {t('queue.held')}
        </span>
      )}
      {dispatching && (
        <span className="aaid-note">
          {/* TODO(locale): queue.stateDispatching — not in ui/locales.ts yet. */}
          Sending
        </span>
      )}
      <span className="aaid-label" title={preview}>{preview}</span>
      {/* TODO(locale): queue.dispatchTime — AaidQueueRowView carries no timestamp yet; seq is the only order marker. */}
      <span className="aaid-note">#{row.seq}</span>
      <IconButton label={t('queue.withdraw')} size="sm" disabled={disabled} onClick={() => { onWithdraw(row) }}>
        <CloseIcon width={14} height={14} />
      </IconButton>
      <IconButton label={t('queue.steer')} size="sm" disabled={disabled} onClick={() => { onPromote(row) }}>
        <SteerIcon width={14} height={14} />
      </IconButton>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => { onWithdraw(row) }}>
        {t('queue.withdraw')}
      </Button>
    </li>
  )
}

/**
 * Render the queue dock for the staged Session.
 *
 * Empty queue hides entirely. Above {@link COLLAPSE_ABOVE} rows the dock
 * starts collapsed on the `queue.summary` line and expands on demand; at or
 * below it the rows show immediately. The `queueHeld` banner (Stop paused
 * the external queue) sits in the head line either way.
 *
 * @param props - store + translator. @returns the dock, or null while empty.
 */
export function QueueDock({ store, t }: QueueDockProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const rows = state.queue
  const held = state.view?.queueHeld ?? false
  const [expanded, setExpanded] = useState(false)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | undefined>(undefined)

  if (rows.length === 0) return null
  const collapsible = rows.length > COLLAPSE_ABOVE
  const showRows = !collapsible || expanded

  /**
   * Run one queue action for one row, tracking its busy flag so the row's
   * controls disable until the reply lands. Failures land in the error line.
   * @param row - target row. @param run - the store action to await.
   */
  const act = async (row: AaidQueueRowView, run: (id: string) => Promise<{ readonly ok: boolean; readonly error?: string }>): Promise<void> => {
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
    <section className="aaid-track" data-aaid-queue aria-label={t('queue.title')}>
      <div className="aaid-track-head">
        <span className="aaid-track-title">{t('queue.title')}</span>
        <span className="aaid-track-count" data-aaid-queue-summary>
          {t('queue.summary', { count: rows.length })}
        </span>
        {held && (
          <span className="aaid-badge" data-aaid-queue-held title={t('queue.heldHint')}>
            {t('queue.held')}
          </span>
        )}
        {collapsible && (
          <Chip
            label={expanded ? t('queue.collapse') : t('queue.expand', { count: rows.length })}
            icon={expanded ? <ChevronDownIcon width={12} height={12} /> : <ChevronRightIcon width={12} height={12} />}
            chevron={false}
            open={expanded}
            aria-label={expanded ? t('queue.collapse') : t('queue.expand', { count: rows.length })}
            onClick={() => { setExpanded((current) => !current) }}
          />
        )}
      </div>
      {held && <p className="aaid-note" data-aaid-queue-held-hint>{t('queue.heldHint')}</p>}
      {showRows && (
        <ul className="aaid-track-list" aria-label={t('queue.title')}>
          {rows.map((row) => (
            <QueueRow
              key={row.id}
              row={row}
              busy={busyIds.has(row.id)}
              t={t}
              onWithdraw={(target) => { void act(target, (id) => store.queueWithdraw(id)) }}
              onPromote={(target) => { void act(target, (id) => store.queuePromote(id)) }}
            />
          ))}
        </ul>
      )}
      {error !== undefined && <p className="aaid-error-text" role="alert">{error}</p>}
    </section>
  )
}
