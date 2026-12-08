/**
 * Session-scope status surfaces: which external agent drives this Session.
 *
 * Three seats read the same projection and differ only in size:
 * - `conversation.session.header.actions` renders the full badge (agent, model,
 *   turn state, cancel control) — the visible proof of the plugin's core sentence.
 * - `sidebar.session.row.leading` renders a bare state mark, because that seat is
 *   the row's own state cell and must stay a decoration, not a control.
 * - `conversation.session.header.actions` also renders a connection-error pill, so
 *   a daemon that is down is visible without opening the settings page.
 *
 * Every surface renders from the live projection stream, so it appears and updates
 * while the first turn runs, without a reload; the first render after a page load
 * fills itself from one loopback lookup.
 *
 * Degradation is deliberate: a Session that is not AAID (or not yet bound to an
 * agent) renders nothing, so these seats stay exactly as shipped everywhere else.
 *
 * @module all-agents-in-dsh/client/session-badge
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Glyph } from './icons.js'
import type { SessionSeat } from './slots.js'
import type { AaidClientStore } from './store.js'

/**
 * Props of every session surface: the session seat, the shared store and the
 * locale seat.
 */
export type SessionBadgeProps = SessionSeat & {
  /** Read model that also owns the event stream. */
  readonly aaid: AaidClientStore
} & PropsLocale<'aaid'>

/**
 * Map the external turn state onto the shared status-dot language.
 *
 * @param status - projected turn state.
 * @returns the dot state.
 */
function dotState(status: 'idle' | 'running' | 'error'): StateDotState {
  switch (status) {
    case 'running': return 'ongoing'
    case 'error': return 'error'
    case 'idle': return 'idle'
  }
}

/**
 * Translate the projected turn state to its one-word label.
 *
 * @param status - projected turn state.
 * @param t - namespace translator.
 * @returns the localized state word.
 */
function stateWord(status: 'idle' | 'running' | 'error', t: PropsLocale<'aaid'>['t']): string {
  if (status === 'running') return t('badge.running')
  return status === 'error' ? t('badge.error') : t('badge.ready')
}

/**
 * Subscribe to one Session's projection and make sure it is known.
 *
 * The lookup is a projection read, not a Session binding: every listed Session
 * row may mount this hook without activating or retaining anything.
 *
 * @param aaid - shared read model.
 * @param sessionId - DSH Session identity.
 * @returns the projection, or undefined when unknown or not AAID.
 */
function useSessionView(aaid: AaidClientStore, sessionId: string) {
  const view = useSyncExternalStore(
    aaid.subscribe,
    () => aaid.session(sessionId),
    () => undefined,
  )
  useEffect(() => {
    // One lookup per mounted Session; the stream keeps it current afterwards.
    aaid.ensureSession(sessionId)
  }, [aaid, sessionId])
  return view
}

/**
 * Render the session-header badge.
 *
 * @param props - session seat, store and locale seat.
 * @returns the chip, or null for Sessions outside the AAID preset.
 */
export function SessionBadge({ sessionId, aaid, t }: SessionBadgeProps) {
  const view = useSessionView(aaid, sessionId)
  const [canceling, setCanceling] = useState(false)

  const binding = view?.binding
  const cancel = useCallback(() => {
    if (canceling) return
    setCanceling(true)
    void aaid.cancel(sessionId).finally(() => { setCanceling(false) })
  }, [aaid, canceling, sessionId])

  if (view === undefined || binding === undefined) return null

  const label = aaid.agentLabel(binding.agentKind)
  const running = view.status === 'running'
  const error = view.status === 'error' ? view.error : undefined
  const word = stateWord(view.status, t)
  const base = `${label} · ${binding.model} · ${word}`
  const title = error === undefined ? base : `${base} — ${error}`

  return (
    <span
      className="aaid-badge"
      data-aad-badge
      data-aad-agent={binding.agentKind}
      data-aad-model={binding.model}
      data-aad-status={view.status}
      title={title}
    >
      <StateDot state={dotState(view.status)} size={8} />
      <span className="aaid-badge-label">{label}</span>
      <span className="aaid-badge-model">{binding.model}</span>
      {running
        ? (
            <button
              type="button"
              className="aaid-badge-cancel"
              title={canceling ? t('badge.canceling') : t('badge.cancel')}
              aria-label={canceling ? t('badge.canceling') : t('badge.cancel')}
              onClick={cancel}
            >
              <Glyph slot="close" size={12} />
            </button>
          )
        : null}
    </span>
  )
}

/**
 * Render the sidebar Session-row mark.
 *
 * The seat is a 16px cell beside the row title, so the mark is a dot rather than
 * a chip: the row already carries a title, and a second text run there would
 * compete with it. The tooltip carries what the dot cannot say.
 *
 * @param props - session seat, store and locale seat.
 * @returns the mark, or null for Sessions outside the AAID preset.
 */
export function SessionBadgeMark({ sessionId, aaid, t }: SessionBadgeProps) {
  const view = useSessionView(aaid, sessionId)
  const binding = view?.binding
  if (view === undefined || binding === undefined) return null

  const label = aaid.agentLabel(binding.agentKind)
  const title = `${label} · ${binding.model} · ${stateWord(view.status, t)}`
  return (
    <span
      className="aaid-rowmark"
      data-aad-badge
      data-aad-agent={binding.agentKind}
      data-aad-model={binding.model}
      data-aad-status={view.status}
      role="img"
      aria-label={title}
      title={title}
    >
      <StateDot state={dotState(view.status)} size={8} />
    </span>
  )
}

/**
 * Render the header pill that reports a daemon connection failure.
 *
 * The Host records daemon failures as durable chat notices too, but those only
 * exist once a turn has run; a Session whose daemon died before its first turn
 * would otherwise look healthy. The pill is therefore read from the live status
 * projection and only shows on AAID Sessions, where the daemon is what the
 * Session talks to.
 *
 * @param props - session seat, store and locale seat.
 * @returns the pill, or null while connected, unknown, or outside AAID.
 */
export function SessionConnectionNotice({ sessionId, aaid, t }: SessionBadgeProps) {
  const status = useSyncExternalStore(
    aaid.subscribe,
    () => aaid.getSnapshot().status,
    () => undefined,
  )
  const view = useSessionView(aaid, sessionId)
  useEffect(() => {
    // The stream's first frame carries the status; this covers a stream that has
    // not connected yet (or a browser without EventSource).
    aaid.ensureStatus()
  }, [aaid])

  const error = status?.error
  if (status === undefined || status.connected || error === undefined) return null
  if (view === undefined || view.aaid !== true) return null

  return (
    <span
      className="aaid-header-notice"
      data-aad-notice
      data-aad-notice-level="error"
      role="status"
      title={`${t('notice.connection')} — ${error}`}
    >
      <Glyph slot="warning" size={13} />
      <span className="aaid-header-notice-text">{t('notice.disconnected')}</span>
    </span>
  )
}
