/**
 * Turn metrics: what the external agent reported about the turn that just ended.
 *
 * The shipped turn tail already carries DSH's own accounting (time, token usage
 * panel). This row adds only what the DSH side cannot know: the provider's own
 * metric rows (cost, cached tokens, model-specific counters — the daemon owns
 * their vocabulary, so they are rendered as reported) plus the token and cost
 * summary of the last completed turn.
 *
 * Seat: `conversation.chat.turnTail`, so the row belongs to one finished turn and
 * inherits the tail's own spacing. The projection holds the *last completed*
 * turn's figures rather than a per-turn record, so the row renders only under the
 * newest turn; everywhere else it draws nothing, which also keeps non-AAID
 * Sessions and quiet turns untouched.
 *
 * Typography follows the native action row beside it: tertiary information size,
 * tabular figures for the counters, tone only where the provider flagged one.
 *
 * @module all-agents-in-dsh/client/turn/turn-metrics
 */

import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidTurnMetricView, AaidUsageView } from '../../shared/control.js'
import type { AaidClientStore } from '../store.js'
import { isFinishedTurn, type TurnBoundary } from './boundary.js'
import { useAaidControl } from './hooks.js'
import { TURN_NS } from './locales.js'

/**
 * Structural subset of the Chat snapshot this row reads.
 *
 * Restated instead of imported so the row depends on one field: the ascending
 * Turn order, which is what tells a turn tail whether it closes the newest turn.
 */
interface ChatTimelineLike {
  readonly timeline: { readonly turnOrder: readonly number[] }
}

/** The standard `useChat` seat, narrowed to the selector this row needs. */
type ChatSelector = <T>(selector: (snapshot: ChatTimelineLike) => T) => T

/** Props of the metrics row: one Session's seat, the turn, the store and `t`. */
export type TurnMetricsProps = {
  /** DSH Session identity the tail renders for. */
  readonly sessionId: string
  /** The turn this tail closes. */
  readonly turn: TurnBoundary
  /** Shared read model. */
  readonly aaid: AaidClientStore
  /** Chat selector hook supplied by the renderer as a standard prop. */
  readonly useChat: ChatSelector
} & PropsLocale<typeof TURN_NS>

/** Metric tones, most severe last. */
const TONE_ORDER: readonly NonNullable<AaidTurnMetricView['tone']>[] = ['default', 'ok', 'warning', 'danger']

/**
 * The most severe tone any row reported.
 *
 * One combined line cannot colour individual values without turning quiet
 * metadata into an alarm surface, so the line takes the worst tone and stays
 * neutral otherwise.
 *
 * @param metrics - provider metric rows.
 * @returns the line tone.
 */
function worstTone(metrics: readonly AaidTurnMetricView[]): NonNullable<AaidTurnMetricView['tone']> {
  let worst = 0
  for (const metric of metrics) {
    const rank = TONE_ORDER.indexOf(metric.tone ?? 'default')
    if (rank > worst) worst = rank
  }
  return TONE_ORDER[worst] ?? 'default'
}

/**
 * Compact token count in the shipped `12.3K` / `1.2M` shape.
 *
 * @param value - non-negative token count.
 * @param t - namespace translator.
 * @returns the display string.
 */
function compactTokens(value: number, t: TurnMetricsProps['t']): string {
  if (value < 1_000) return String(value)
  const million = value >= 1_000_000
  const scaled = million ? value / 1_000_000 : value / 1_000
  const rounded = scaled >= 100 ? String(Math.round(scaled)) : String(Math.round(scaled * 10) / 10)
  return t(million ? 'metrics.m' : 'metrics.k', { value: rounded })
}

/**
 * Token and cost summary of the last completed turn.
 *
 * @param usage - usage the agent reported, when it reported any.
 * @param t - namespace translator.
 * @returns the joined summary, or undefined when nothing is worth drawing.
 */
function usageSummary(usage: AaidUsageView | undefined, t: TurnMetricsProps['t']): string | undefined {
  if (usage === undefined) return undefined
  const parts: string[] = []
  if (usage.inputTokens !== undefined) parts.push(t('metrics.in', { value: compactTokens(usage.inputTokens, t) }))
  if (usage.cachedInputTokens !== undefined && usage.cachedInputTokens > 0) {
    parts.push(t('metrics.cached', { value: compactTokens(usage.cachedInputTokens, t) }))
  }
  if (usage.outputTokens !== undefined) parts.push(t('metrics.out', { value: compactTokens(usage.outputTokens, t) }))
  if (usage.totalCostUsd !== undefined) {
    // Four decimals below one currency unit: a single short turn routinely costs
    // a fraction of a cent, and "0.00" would report every cheap turn as free.
    const digits = Math.abs(usage.totalCostUsd) >= 1 ? 2 : 4
    parts.push(t('metrics.cost', { value: `$${usage.totalCostUsd.toFixed(digits)}` }))
  }
  return parts.length === 0 ? undefined : parts.join(t('metrics.separator'))
}

/**
 * Render one turn's provider metrics.
 *
 * The projection carries the *last completed* turn's numbers, not a per-turn
 * record, so the row is anchored to the newest turn only: under an older tail the
 * same figures would claim to belong to a turn they never measured. While a turn
 * is running its predecessor is no longer the newest, so nothing renders until
 * that turn finishes and its own numbers arrive.
 *
 * @param props - Session seat, turn, store, Chat selector and translator.
 * @returns the row, or null when there are no metrics or this is not the newest turn.
 */
export function TurnMetrics({ sessionId, turn, aaid, useChat, t }: TurnMetricsProps) {
  const control = useAaidControl(aaid, sessionId)
  const newest = useChat(snapshot => snapshot.timeline.turnOrder.at(-1) === turn.turn)
  if (control === undefined || !newest || !isFinishedTurn(turn)) return null
  const provider = control.metrics
    .map(metric => `${metric.label} ${metric.value}`)
    .join(t('metrics.separator'))
  const usage = usageSummary(control.usage, t)
  if (provider === '' && usage === undefined) return null
  return (
    <div
      className="aaid-metrics"
      data-aaid-metrics
      data-tone={worstTone(control.metrics)}
      role="group"
      aria-label={t('metrics.aria')}
    >
      {provider !== '' && <span>{provider}</span>}
      {usage !== undefined && <span className="aaid-metrics-usage">{usage}</span>}
    </div>
  )
}
