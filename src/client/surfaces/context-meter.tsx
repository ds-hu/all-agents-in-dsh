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
import { HoverCard } from '../ui/dsh-ui.js'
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
  const radius = 5.5
  const circumference = 2 * Math.PI * radius
  const dash = (pct / 100) * circumference
  const percentText = t('context.percent', { percent: String(Math.round(pct)) })
  const cost = usage?.totalCostUsd
  const detail = (
    <div className="aaid-context-detail" data-aaid-context-detail>
      <div className="aaid-context-detail-head">
        <span>{t('context.details')}</span>
        <span className="aaid-context-detail-percent" data-aaid-context-percent>{percentText}</span>
      </div>
      <div className="aaid-context-detail-row"><span>{t('context.window')}</span><span>{text}</span></div>
      {cost === undefined ? null : <div className="aaid-context-detail-row"><span>{t('context.cost')}</span><span>${cost.toFixed(4)}</span></div>}
      {metrics.map((metric, index) => (
        <div className="aaid-context-detail-row" key={`${metric.label}-${String(index)}`} data-aaid-metric>
          <span>{metric.label}</span>
          <span data-aaid-metric-tone={metric.tone ?? 'default'}>{metric.value}</span>
        </div>
      ))}
    </div>
  )
  return (
    <div className="aaid-context-meter" data-aaid-context-meter title={title}>
      <HoverCard
        anchor={(
          <span className="aaid-context-anchor">
            <span
              className="aaid-context-ring"
              role="progressbar"
              aria-label={text}
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={Math.min(used, total)}
              aria-valuetext={text}
              data-aaid-context-bar
              data-aaid-context-tone={tone}
            >
              <svg viewBox="0 0 14 14" aria-hidden="true" width={14} height={14}>
                <circle className="aaid-context-ring-track" cx={7} cy={7} r={radius} fill="none" strokeWidth={2} />
                <circle
                  className="aaid-context-ring-fill"
                  cx={7}
                  cy={7}
                  r={radius}
                  fill="none"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeDasharray={`${dash} ${circumference}`}
                  transform="rotate(-90 7 7)"
                  data-aaid-context-fill
                  data-aaid-context-tone={tone}
                />
              </svg>
            </span>
            <span className="aaid-context-meter-text" data-aaid-context-text>{text}</span>
          </span>
        )}
        content={detail}
        openDelayMs={150}
        side="start"
        surface="theme"
        fitContent
      />
      {metrics.map((metric, index) => (
        <span key={`${metric.label}-${String(index)}`} className="aaid-metric" data-aaid-metric data-aaid-metric-tone={metric.tone ?? 'default'}>
          <span className="aaid-metric-label">{metric.label}</span>
          <span className="aaid-metric-value">{metric.value}</span>
        </span>
      ))}
    </div>
  )

}
