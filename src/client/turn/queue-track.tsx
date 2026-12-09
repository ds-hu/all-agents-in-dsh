/**
 * Queue track: the prompts waiting in the *external agent's* own queue.
 *
 * DSH has its own composer queue (a prompt you send while a turn runs waits for
 * the next turn). This track is the other one: prompts the daemon has accepted
 * for the agent but not dispatched yet — written by the person while the agent was
 * busy, by another agent, or by an agent notification. They are visible only if
 * the transcript shows them, so the track is the one place they can be acted on.
 *
 * Seat: `conversation.input.dock`, which is the composer row's full-width band
 * *above* the composer card (the shipped todo panel and the native queue dock sit
 * there too). It is not `conversation.input.overlay`: that slot is the floating
 * popup anchor *inside* the card (command palette, slash menu), so a stack there
 * would draw over the draft instead of above it.
 *
 * Every action goes through one Host call and the projection stream repaints the
 * row afterwards; the rows therefore never hold their own copy of the queue and
 * cannot drift from the daemon.
 *
 * @module all-agents-in-dsh/client/turn/queue-track
 */

import { useState } from 'react'
import {
  IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular,
  IconPaperPlaneOutlineRegular, IconRightUpOutlineRegular, Pill, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidQueueItemView } from '../../shared/control.js'
import type { AaidClientStore } from '../store.js'
import { useAaidActions, useAaidControl } from './hooks.js'
import { TURN_NS } from './locales.js'

/** Rows past this count collapse to the head line until the person expands them. */
const COLLAPSE_ABOVE = 3

/** Props of the queue track: one Session's seat, the shared store and `t`. */
export type QueueTrackProps = {
  /** DSH Session identity the dock renders for. */
  readonly sessionId: string
  /** Shared read model (projection + action channel). */
  readonly aaid: AaidClientStore
} & PropsLocale<typeof TURN_NS>

/**
 * Collapse a prompt to one readable line.
 *
 * The queue is a preview surface: the full prompt stays on the row's native
 * `title`, and the transcript shows it once it is dispatched.
 *
 * @param text - prompt as the daemon reports it.
 * @returns single-spaced, single-line text.
 */
function preview(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

/**
 * The badge text of a non-user sender.
 *
 * @param item - queue row.
 * @param t - namespace translator.
 * @returns the sender's label, or undefined for the person's own prompts.
 */
function senderLabel(item: AaidQueueItemView, t: QueueTrackProps['t']): string | undefined {
  if (item.sender === 'user') return undefined
  const named = item.senderLabel?.trim()
  if (named !== undefined && named !== '') return named
  if (item.sender === 'agent') return t('queue.sender.agent')
  return item.sender === 'notification' ? t('queue.sender.notification') : t('queue.sender.other')
}

/**
 * One queue row: sender, one-line preview, dispatch state and the three actions.
 *
 * @param props - row, its busy flag and the action callbacks.
 * @returns the list item.
 */
function QueueRow({ item, busy, t, onPromote, onWithdraw }: {
  item: AaidQueueItemView
  busy: boolean
  t: QueueTrackProps['t']
  onPromote: (item: AaidQueueItemView, behavior: 'interrupt' | 'steer') => void
  onWithdraw: (item: AaidQueueItemView) => void
}) {
  const sender = senderLabel(item, t)
  const dispatching = item.state === 'dispatching'
  // A row already on its way out can no longer be steered or withdrawn: the
  // daemon has committed it, so all three controls are inert until it lands.
  const disabled = busy || dispatching
  return (
    <li className="aaid-queue-row">
      {sender !== undefined && (
        <span className="aaid-queue-sender" aria-label={t('queue.senderAria', { sender })}>{sender}</span>
      )}
      <span className="aaid-queue-text" title={preview(item.text)}>{preview(item.text)}</span>
      {/* The row's own flag, not just the queue-wide one: a Stop pauses the rows
          that were already waiting, while a prompt queued afterwards is not held. */}
      {item.held && <span className="aaid-queue-held-row" title={t('queue.heldHint')}>{t('queue.held')}</span>}
      {dispatching && <span className="aaid-queue-state">{t('queue.state.dispatching')}</span>}
      <span className="aaid-queue-actions">
        <Tooltip label={t('queue.sendNow')} side="top">
          <button
            type="button"
            className="aaid-turn-icon"
            aria-label={t('queue.sendNow')}
            disabled={disabled}
            onClick={() => { onPromote(item, 'interrupt') }}
          >
            <IconPaperPlaneOutlineRegular size={14} />
          </button>
        </Tooltip>
        <Tooltip label={t('queue.steer')} side="top">
          <button
            type="button"
            className="aaid-turn-icon"
            aria-label={t('queue.steer')}
            disabled={disabled}
            onClick={() => { onPromote(item, 'steer') }}
          >
            <IconRightUpOutlineRegular size={14} />
          </button>
        </Tooltip>
        <Tooltip label={t('queue.withdraw')} side="top">
          <button
            type="button"
            className="aaid-turn-icon"
            aria-label={t('queue.withdraw')}
            disabled={disabled}
            onClick={() => { onWithdraw(item) }}
          >
            <IconCloseOutlineRegular size={14} />
          </button>
        </Tooltip>
      </span>
    </li>
  )
}

/**
 * Render the external agent's queue above the composer.
 *
 * @param props - Session seat, store and namespace translator.
 * @returns the track, or null outside AAID Sessions and while the queue is empty.
 */
export function QueueTrack({ sessionId, aaid, t }: QueueTrackProps) {
  const control = useAaidControl(aaid, sessionId)
  const { busy, error, act } = useAaidActions(aaid)
  const [expanded, setExpanded] = useState(false)
  const rows = control?.queue ?? []
  if (control === undefined || rows.length === 0) return null
  const collapsible = rows.length > COLLAPSE_ABOVE
  const showRows = !collapsible || expanded
  const promote = (item: AaidQueueItemView, behavior: 'interrupt' | 'steer'): void => {
    void act(`queue:${item.id}:${behavior}`, 'queuePromote', {
      sessionId,
      messageId: item.id,
      behavior,
    })
  }
  const withdraw = (item: AaidQueueItemView): void => {
    void act(`queue:${item.id}:withdraw`, 'queueWithdraw', { sessionId, messageId: item.id })
  }
  return (
    <section className="aaid-queue" data-aaid-queue aria-label={t('queue.title')}>
      <div className="aaid-queue-head">
        <span className="aaid-queue-title">{t('queue.title')}</span>
        <span className="aaid-queue-count">
          {collapsible && !expanded
            ? t('queue.summary', { count: rows.length })
            : t('queue.count', { count: rows.length })}
        </span>
        {control.queueHeld && (
          <Tooltip label={t('queue.heldHint')} side="top">
            <Pill className="aaid-queue-held">{t('queue.held')}</Pill>
          </Tooltip>
        )}
        {collapsible && (
          <Tooltip label={expanded ? t('queue.collapse') : t('queue.expand', { count: rows.length })} side="top">
            <button
              type="button"
              className="aaid-queue-toggle"
              aria-expanded={expanded}
              aria-label={expanded ? t('queue.collapse') : t('queue.expand', { count: rows.length })}
              onClick={() => { setExpanded(current => !current) }}
            >
              {expanded ? <IconChevronUpOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />}
            </button>
          </Tooltip>
        )}
      </div>
      {showRows && (
        <ul className="aaid-queue-list" aria-label={t('queue.title')}>
          {rows.map(item => (
            <QueueRow
              key={item.id}
              item={item}
              busy={busy.has(`queue:${item.id}:interrupt`)
                || busy.has(`queue:${item.id}:steer`)
                || busy.has(`queue:${item.id}:withdraw`)}
              t={t}
              onPromote={promote}
              onWithdraw={withdraw}
            />
          ))}
        </ul>
      )}
      {error !== undefined && <p className="aaid-turn-error">{t('queue.failed', { error })}</p>}
    </section>
  )
}
