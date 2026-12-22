/**
 * Compact context-window meter for the composer dock.
 *
 * Shows the last completed turn's context usage (`context.used` with
 * locale-grouped token counts) as an inline reading: a thin 56px bar plus
 * one ellipsised line, no card chrome, right-aligned in the full-width dock
 * row above the composer card. The full reading stays in
 * `title`/`aria-valuetext`, so truncation never hides the numbers. Renders
 * nothing until the store reports both a used count and a positive window
 * total, so the dock never shows a meter with nothing behind it.
 *
 * Cell: `conversation.input.dock` (the full-width seat above the composer
 * card, shared with the shipped todo dock).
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
  const metrics = usage?.metrics ?? []
  if ((used === undefined || total === undefined || total <= 0) && metrics.length === 0) return null
  if (used === undefined || total === undefined || total <= 0) {
    return (
      <div className="aaid-context-meter aaid-context-metrics" data-aaid-context-meter data-aaid-metric-only title={metrics.map(m => `${m.label}: ${m.value}`).join(' · ')}>
        {metrics.map((metric, index) => (
          <span key={`${metric.label}-${String(index)}`} className="aaid-metric" data-aaid-metric data-aaid-metric-tone={metric.tone ?? 'default'}>
            <span className="aaid-metric-label">{metric.label}</span>
            <span className="aaid-metric-value">{metric.value}</span>
          </span>
        ))}
      </div>
    )
  }

  const text = t('context.used', { used: formatCount(used), total: formatCount(total) })
  const metricText = metrics.map(m => `${m.label}: ${m.value}`).join(' · ')
  const title = metricText.length === 0 ? text : `${text} · ${metricText}`
  const pct = Math.min(100, Math.max(0, (used / total) * 100))
  const tone = pct >= 90 ? 'error' : pct >= 75 ? 'warning' : 'normal'

  return (
    <div className="aaid-context-meter" data-aaid-context-meter title={title}>
      <span
        className="aaid-context-meter-bar"
        role="progressbar"
        aria-label={text}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(used, total)}
        aria-valuetext={text}
        data-aaid-context-bar
      >
        <span
          className="aaid-context-meter-fill"
          data-aaid-context-fill
          data-aaid-context-tone={tone}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="aaid-context-meter-text">{text}</span>
      {metrics.map((metric, index) => (
        <span key={`${metric.label}-${String(index)}`} className="aaid-metric" data-aaid-metric data-aaid-metric-tone={metric.tone ?? 'default'}>
          <span className="aaid-metric-label">{metric.label}</span>
          <span className="aaid-metric-value">{metric.value}</span>
        </span>
      ))}
    </div>
  )
}
