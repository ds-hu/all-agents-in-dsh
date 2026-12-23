/**
 * Header session badge + turn cancel (`conversation.session.header.actions`).
 *
 * The badge names the Session's turn state (`badge.running` while a turn
 * is active, `badge.needsInput` while the agent waits on the person,
 * `badge.error` after a failed turn, `badge.ready` once bound/idle with a
 * live agent, otherwise `badge.idle`) with a matching status dot.
 *
 * The cancel icon button appears only while a turn is active. The wire
 * contract has no interrupt/cancel action and {@link AaidSessionStore}
 * exposes no interrupt wrapper today, so the owner passes `onCancel`
 * (which typically interrupts the turn at the DSH/host layer). If a
 * future store grows an `interrupt()`/`cancelTurn()` method it is used
 * when no `onCancel` prop is supplied. While a cancel is in flight the
 * button reads `badge.canceling` and refuses further presses; a rejected
 * cancel clears the busy state so the press can be retried.
 *
 * @module all-agents-in-dsh/client/surfaces/session-badge
 */

import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidSessionStore } from '../store/session.js'
import { BotIcon, StopIcon } from '../ui/icons.js'
import { IconButton } from '../ui/primitives.js'
import { StateDot, type StateDotState } from '../ui/dsh-ui.js'
import type { T } from './surface-types.js'

/** Props of {@link SessionBadge}. */
export interface SessionBadgeProps {
  /** Per-Session read model for this Session. */
  readonly store: AaidSessionStore
  /** Namespace translator (`aaid`). */
  readonly t: T
  /**
   * Cancel the running turn. Optional until the store exposes an
   * interrupt action; omit it and no cancel button is rendered.
   */
  readonly onCancel?: () => Promise<void>
}

/** Badge presentation for one derived session state. */
interface BadgePresentation {
  /** Locale key of the badge word. */
  readonly key: 'badge.running' | 'badge.ready' | 'badge.error' | 'badge.needsInput' | 'badge.idle'
  /** Status-dot state matching the word. */
  readonly dot: StateDotState
}

/**
 * Resolve the cancel action: the owner's `onCancel` prop first, otherwise
 * the store's `cancelTurn()` (`turn.cancel` RPC).
 *
 * @param store - Session store.
 * @param onCancel - owner-supplied cancel prop, when given.
 * @returns the cancel action.
 */
function cancelAction(
  store: AaidSessionStore,
  onCancel: (() => Promise<void>) | undefined,
): () => Promise<unknown> {
  if (onCancel !== undefined) return onCancel
  return async () => { await store.cancelTurn() }
}

/**
 * Render the header badge and, while a turn runs, its cancel button.
 *
 * @param props - Session store, translator and optional cancel owner.
 * @returns the badge (plus cancel button), or null before the first view.
 */
export function SessionBadge({ store, t, onCancel }: SessionBadgeProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const view = state.view
  const [canceling, setCanceling] = useState(false)

  if (view === undefined) return null

  const active = isTurnActive(view.turnState)
  const needsInput = view.pending !== null || state.pendingInteractions !== null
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
  const cancel = cancelAction(store, onCancel)

  /** Run the cancel once; a failure just re-arms the button. */
  const pressCancel = (): void => {
    if (cancel === undefined || canceling) return
    setCanceling(true)
    void cancel()
      .then(() => undefined, () => undefined)
      .finally(() => { setCanceling(false) })
  }

  return (
    <span
      data-aaid-session-badge
      data-aaid-turn-state={view.turnState}
      {...(view.error === undefined || view.error === '' ? {} : { 'data-aaid-error': view.error })}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
    >
      <span className="aaid-badge" data-aaid-badge-state={presentation.key} title={label}>
        <BotIcon className="aaid-badge-identity" width={12} height={12} />
        <StateDot state={presentation.dot} />
        <span className="aaid-label">{label}</span>
      </span>
      {active && cancel !== undefined && (
        <IconButton
          data-aaid-cancel
          label={canceling ? t('badge.canceling') : t('badge.cancel')}
          size="sm"
          disabled={canceling}
          onClick={pressCancel}
        >
          <StopIcon width={14} height={14} />
        </IconButton>
      )}
    </span>
  )
}
