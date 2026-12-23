/**
 * Header session badge (`conversation.session.header.actions`).
 *
 * Reports the external agent's turn state (`badge.running` / `badge.needsInput`
 * / `badge.error` / `badge.ready` / `badge.idle`) with a native `StateDot`.
 * The duplicate header cancel button has been removed: `TurnDriver` drives
 * DSH's native turn lifecycle, so the composer's own Stop control cancels
 * active turns.
 *
 * @module all-agents-in-dsh/client/surfaces/session-badge
 */

import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidSessionStore } from '../store/session.js'
import { BotIcon } from '../ui/icons.js'
import { StateDot, type StateDotState } from '../ui/dsh-ui.js'
import type { T } from './surface-types.js'

/** Props of {@link SessionBadge}. */
export interface SessionBadgeProps {
  /** Per-Session read model for this Session. */
  readonly store: AaidSessionStore
  /** Namespace translator (`aaid`). */
  readonly t: T
}

interface BadgePresentation {
  readonly key: 'badge.running' | 'badge.ready' | 'badge.error' | 'badge.needsInput' | 'badge.idle'
  readonly dot: StateDotState
}

/**
 * Render the compact header status badge, or null before the first view.
 *
 * @param props - Session store and translator.
 * @returns the badge element.
 */
export function SessionBadge({ store, t }: SessionBadgeProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const view = state.view
  if (view === undefined) return null

  const active = isTurnActive(view.turnState)
  const needsInput = view.pending !== null
  let presentation: BadgePresentation
  if (needsInput) {
    presentation = { key: 'badge.needsInput', dot: 'warning' }
  } else if (active) {
    presentation = { key: 'badge.running', dot: 'ongoing' }
  } else if (view.turnState === 'failed' || (view.error !== undefined && view.turnState !== 'completed')) {
    presentation = { key: 'badge.error', dot: 'error' }
  } else if (view.turnState === 'completed' || view.started || view.bindingState === 'bound') {
    presentation = { key: 'badge.ready', dot: 'done' }
  } else {
    presentation = { key: 'badge.idle', dot: 'idle' }
  }
  const label = t(presentation.key)

  return (
    <span
      data-aaid-session-badge
      data-aaid-turn-state={view.turnState}
      {...(view.error === undefined || view.error === '' ? {} : { 'data-aaid-error': view.error })}
      style={{ display: 'inline-flex', alignItems: 'center' }}
    >
      <span className="aaid-badge" data-aaid-badge-state={presentation.key} title={label}>
        <BotIcon className="aaid-badge-identity" width={12} height={12} />
        <StateDot state={presentation.dot} />
        <span className="aaid-label">{label}</span>
      </span>
    </span>
  )
}
