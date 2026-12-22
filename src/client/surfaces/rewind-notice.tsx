/**
 * Visible marker for a persisted external-agent rewind.
 *
 * DSH's log is append-only and has no truncation API, so the transcript keeps
 * every row. The external agent, however, now remembers only the prefix up to
 * `rewoundToTurn`; this dock row states that split instead of pretending the
 * DSH history was erased. It disappears when the binding records no rewind.
 *
 * @module all-agents-in-dsh/client/surfaces/rewind-notice
 */

import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidSessionStore } from '../store/session.js'
import type { T } from './surface-types.js'

/** Props of {@link RewindNotice}. */
export interface RewindNoticeProps {
  /** Per-Session read model. */
  readonly store: AaidSessionStore
  /** Namespace translator. */
  readonly t: T
}

/**
 * Render the rewind boundary marker.
 * @param props - Session store and translator.
 * @returns the marker, or null when no rewind is recorded.
 */
export function RewindNotice({ store, t }: RewindNoticeProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const turn = state.view?.rewoundToTurn
  if (turn === undefined) return null
  return (
    <div className="aaid-rewind-notice" data-aaid-rewind-notice data-aaid-rewind-turn={turn} role="status">
      <span aria-hidden="true">↩</span>
      <span>{t('rewind.notice', { turn })}</span>
    </div>
  )
}
