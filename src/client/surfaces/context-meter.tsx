/**
 * Compact context-occupancy ring for `conversation.composer.dock` (the bottom
 * info row below the composer card, beside native `ActivityPill` / `UsagePill`
 * and DSH's own `ContextMeter`).
 *
 * Matches the native `ContextMeter` resting silhouette (14px SVG ring + `xx%`
 * tabular reading, no card chrome, no always-visible `used / total` slab) and
 * opens a portaled click dialog with exact token counts, progress bar, cost,
 * and provider metric rows. We intentionally do NOT synthesize fake DSH
 * system/tools/messages breakdown buckets.
 *
 * Preserves `data-aaid-context-meter` and `data-aaid-context-bar`
 * (`role="progressbar"`, `aria-valuenow`/`aria-valuemax`) on the resting ring
 * so acceptance checks read exact counts without clicking open the popover.
 *
 * @module all-agents-in-dsh/client/surfaces/context-meter
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AaidSessionStore } from '../store/session.js'
import { Tooltip, useDismissOnOutsidePointer } from '../ui/dsh-ui.js'
import type { T } from './surface-types.js'

/** Props of {@link ContextMeter}. */
export interface ContextMeterProps {
  /** Per-Session read model + action wrappers for this Session. */
  readonly store: AaidSessionStore
  /** Namespace translator (`aaid`). */
  readonly t: T
}

/** Ring geometry matches DSH's native `ContextMeter`: 14px viewBox, 2px stroke. */
const RADIUS = 5.5
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
const PANEL_WIDTH = 264

function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value)
}

function formatCompact(value: number): string {
  if (value < 1_000) return String(Math.round(value))
  if (value < 1_000_000) {
    const k = value / 1_000
    return `${k >= 100 ? String(Math.round(k)) : String(Math.round(k * 10) / 10)}K`
  }
  const m = value / 1_000_000
  return `${m >= 100 ? String(Math.round(m)) : String(Math.round(m * 10) / 10)}M`
}

function placeAbove(trigger: HTMLElement): CSSProperties {
  const rect = trigger.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(PANEL_WIDTH, vw - 24)
  const left = Math.max(12, Math.min(rect.left, vw - width - 12))
  if (rect.top >= vh - rect.bottom) {
    return { position: 'fixed', left, maxHeight: Math.max(0, rect.top - 20), bottom: Math.max(12, vh - rect.top + 8), width, zIndex: 1100 }
  }
  return { position: 'fixed', left, maxHeight: Math.max(0, vh - rect.bottom - 20), top: Math.min(rect.bottom + 8, vh - 48), width, zIndex: 1100 }
}

/**
 * Render the compact context-occupancy ring and its click-open detail dialog.
 *
 * @param props - Session store and translator.
 * @returns the dock entry, or null when no usage/metrics are reported yet.
 */
export function ContextMeter({ store, t }: ContextMeterProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const usage = state.usage ?? state.view?.usage
  const used = usage?.contextWindowUsedTokens
  const total = usage?.contextWindowMaxTokens
  const metrics = usage?.metrics ?? []
  const hasWindow = used !== undefined && total !== undefined && total > 0
  const tokens = [
    ['input', usage?.inputTokens], ['cached', usage?.cachedInputTokens], ['output', usage?.outputTokens],
  ] as const
  const available = hasWindow || metrics.length > 0 || usage?.totalCostUsd !== undefined || tokens.some(([, value]) => value !== undefined)

  const [open, setOpen] = useState(false)
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({ position: 'fixed', zIndex: 1100 })
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  useDismissOnOutsidePointer(rootRef, open && available, setOpen, panelRef)

  useEffect(() => {
    if (!available && open) setOpen(false)
  }, [available, open])

  const updatePosition = useCallback((): void => {
    const el = triggerRef.current ?? rootRef.current
    if (el !== null) setPanelStyle(placeAbove(el))
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, updatePosition])

  if (!available) return null

  const cost = usage?.totalCostUsd
  const details = <>
    {tokens.map(([key, count]) => count === undefined ? null : (
      <div className="aaid-context-detail-row" key={key} data-aaid-tokens={key}>
        <span>{t('context.' + key)}</span><span>{formatCount(count)}</span>
      </div>
    ))}
    {cost !== undefined && <div className="aaid-context-detail-row">
      <span>{t('context.cost')}</span><span>${cost.toFixed(4)}</span>
    </div>}
    {metrics.map((metric, index) => (
      <div className="aaid-context-detail-row" key={index} data-aaid-metric>
        <span>{metric.label}</span>
        <span className="aaid-metric-value" data-aaid-metric-tone={metric.tone ?? 'default'}>{metric.value}</span>
      </div>
    ))}
  </>
  if (!hasWindow) {
    const first = metrics[0]
    const metricLabel = first ? `${first.label}: ${first.value}` : t('context.usage')
    const metricSummary = metrics.map(m => `${m.label}: ${m.value}`).join(' · ') || metricLabel
    return (
      <span ref={rootRef} className="aaid-context-meter aaid-context-metrics" data-aaid-context-meter data-aaid-metric-only>
        <Tooltip label={metricSummary} side="top" delayMs={200} disabled={open} portal>
          <button
            ref={triggerRef}
            type="button"
            className="aaid-context-trigger"
            aria-label={metricSummary}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => { setOpen(value => !value) }}
          >
            <span className="aaid-context-meter-text">{metricLabel}</span>
          </button>
        </Tooltip>
        {open && typeof document !== 'undefined' && createPortal(
          <div ref={panelRef} className="aaid-context-panel" style={panelStyle} role="dialog" aria-label={t('context.usage')} data-aaid-context-detail>
            <div className="aaid-context-detail-head">
              <span>{t('context.usage')}</span>
            </div>
            {details}
          </div>,
          document.body,
        )}
      </span>
    )
  }

  const pct = Math.min(100, Math.max(0, (used / total) * 100))
  const roundedPct = Math.round(pct)
  const percentText = t('context.percent', { percent: String(roundedPct) })
  const exactText = t('context.used', { used: formatCount(used), total: formatCount(total) })
  const compactText = `${percentText} · ${formatCompact(used)} / ${formatCompact(total)}`
  const tone = pct >= 90 ? 'error' : pct >= 75 ? 'warning' : 'normal'
  const dash = (pct / 100) * CIRCUMFERENCE

  return (
    <span ref={rootRef} className="aaid-context-meter" data-aaid-context-meter>
      <Tooltip label={`${exactText} (${percentText})`} side="top" delayMs={200} disabled={open} portal>
        <button
          ref={triggerRef}
          type="button"
          className="aaid-context-trigger"
          aria-label={exactText}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => { setOpen(value => !value) }}
        >
          <span
            className="aaid-context-ring"
            role="progressbar"
            aria-label={exactText}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={Math.min(used, total)}
            aria-valuetext={exactText}
            data-aaid-context-bar
            data-aaid-context-tone={tone}
          >
            <svg viewBox="0 0 14 14" aria-hidden="true" width={14} height={14}>
              <circle className="aaid-context-ring-track" cx={7} cy={7} r={RADIUS} fill="none" strokeWidth={2} />
              <circle
                className="aaid-context-ring-fill"
                cx={7}
                cy={7}
                r={RADIUS}
                fill="none"
                strokeWidth={2}
                strokeLinecap="round"
                strokeDasharray={`${dash} ${CIRCUMFERENCE}`}
                transform="rotate(-90 7 7)"
                data-aaid-context-fill
                data-aaid-context-tone={tone}
              />
            </svg>
          </span>
          <span className="aaid-context-meter-text" data-aaid-context-text>{percentText}</span>
        </button>
      </Tooltip>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={panelRef}
          className="aaid-context-panel"
          style={panelStyle}
          role="dialog"
          aria-label={t('context.details')}
          data-aaid-context-detail
        >
          <div className="aaid-context-detail-head">
            <span>{t('context.details')}</span>
            <span className="aaid-context-detail-percent" data-aaid-context-percent>{percentText}</span>
          </div>
          <div className="aaid-context-meter-bar" aria-hidden="true">
            <span
              className="aaid-context-meter-fill"
              data-aaid-context-tone={tone}
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="aaid-context-detail-row">
            <span>{t('context.window')}</span>
            <span title={compactText}>{exactText}</span>
          </div>
          <div className="aaid-context-detail-row">
            <span>{t('context.remaining')}</span><span>{formatCount(Math.max(0, total - used))}</span>
          </div>
          {details}
        </div>,
        document.body,
      )}
    </span>
  )
}
