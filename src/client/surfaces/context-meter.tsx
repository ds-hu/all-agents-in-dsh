/**
 * Compact context-window meter for the composer dock.
 *
 * Shows the last completed turn's context usage (`context.used` with
 * locale-grouped token counts) and a thin progress bar. Renders nothing
 * until the store reports both a used count and a positive window total,
 * so the dock never shows a meter with nothing behind it.
 *
 * Cell: `conversation.input.dock` (beside the queue/background tracks).
 *
 * @module all-agents-in-dsh/client/surfaces/context-meter
 */

import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidSessionStore } from '../store/session.js'
import type { T } from './surface-types.js'

/** Props of {@link ContextMeter}. */
export interface ContextMeterProps {
  /** Per-Session read model + action wrappers for this Session. */
  readonly store: AaidSessionStore
  /** Namespace translator (`aaid`). */
  readonly t: T
}

/**
 * Format a token count with locale grouping (`1,234,567`).
 *
 * @param value - raw token count.
 * @returns grouped decimal text.
 */
function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value)
}

/**
 * Render the used/total text and thin progress bar for the last turn.
 *
 * @param props - Session store and translator.
 * @returns the meter, or null when no usage/total is known yet.
 */
export function ContextMeter({ store, t }: ContextMeterProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const usage = state.usage ?? state.view?.usage
  const used = usage?.contextWindowUsedTokens
  const total = usage?.contextWindowMaxTokens
  if (used === undefined || total === undefined || total <= 0) return null

  const text = t('context.used', { used: formatCount(used), total: formatCount(total) })
  const pct = Math.min(100, Math.max(0, (used / total) * 100))

  return (
    <div className="aaid-track" data-aaid-context-meter style={{ maxWidth: 220 }}>
      <div className="aaid-track-head">
        <span className="aaid-track-count" title={text}>{text}</span>
      </div>
      <div
        role="progressbar"
        aria-label={text}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(used, total)}
        aria-valuetext={text}
        data-aaid-context-bar
        style={{
          marginTop: 4,
          height: 4,
          width: '100%',
          borderRadius: 999,
          background: 'var(--dsw-alias-border-l2, #ddd)',
          overflow: 'hidden',
        }}
      >
        <div
          data-aaid-context-fill
          style={{
            width: `${pct}%`,
            height: '100%',
            borderRadius: 999,
            background:
              pct >= 90
                ? 'var(--dsw-alias-state-error-primary, #c0392b)'
                : pct >= 75
                  ? 'var(--dsw-alias-state-warn-primary, #d9930d)'
                  : 'var(--dsw-alias-state-business-primary, #3b82f6)',
          }}
        />
      </div>
    </div>
  )
}
