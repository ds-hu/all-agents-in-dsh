/**
 * Provider feature controls in the composer's left cluster.
 *
 * External agents expose a small set of their own switches and one-of-many
 * choices next to their permission modes — Codex's `plan_mode`, a review depth,
 * a provider's own sandbox flag. v0.2.0 projects them as
 * {@link AaidFeatureValueView} rows and this area draws them where DSH keeps
 * composer accessories: an entry in `conversation.input.left`, so they sit with
 * the attach and Plan controls instead of crowding the model chip.
 *
 * Why a list entry and not a seat: `left` is a *list*, so this cannot shadow a
 * shipped control, only add one. It renders nothing at all when the agent
 * publishes no controls (and before the agent exists), which keeps the left
 * cluster identical to stock for every other conversation.
 *
 * @module all-agents-in-dsh/client/seats/feature-controls
 */

import { useCallback, useState } from 'react'
import { Menu, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AaidFeatureValueView } from '../../shared/control.js'
import type { InputPhaseHook } from './contracts.js'
import { SeatGlyph } from './glyphs.js'
import { useAaidSession } from './hooks.js'
import type { SeatTranslate } from './locales.js'
import type { AaidClientStore } from '../store.js'
import { messageOf, writeFeature } from './writes.js'

/** Stable empty list, so an absent control projection does not re-create it. */
const EMPTY_FEATURES: readonly AaidFeatureValueView[] = []

/** Props the registration supplies (framework standard kit + injected faces). */
export interface FeatureControlsProps {
  /** Session identity (standard kit). */
  readonly sessionId: string
  /** Seat translator (`aaid.seats`). */
  readonly t: SeatTranslate
  /** Shared AAID read model. */
  readonly aaid: AaidClientStore
  /** Composer input projection (standard kit), read for its submit plane. */
  readonly useInput: InputPhaseHook
}

/** One write failure, kept until the next attempt. */
interface FeatureFailure {
  readonly featureId: string
  readonly message: string
}

/**
 * Render the provider's feature controls.
 *
 * @param props - session seat, store and locale seat.
 * @returns the control row, or null when this Session exposes no controls.
 */
export function FeatureControls({ sessionId, t, aaid, useInput }: FeatureControlsProps) {
  const view = useAaidSession(aaid, sessionId)
  // The left cluster gets no owner `locked`, so the composer's own submit plane
  // stands in: a switch that wrote while a message was in flight would race the
  // Host's turn handling for no benefit.
  const phase = useInput(state => state.phase)
  const [pending, setPending] = useState<string | null>(null)
  const [failure, setFailure] = useState<FeatureFailure | null>(null)
  const [openFeature, setOpenFeature] = useState<string | null>(null)
  const features = view?.control?.features ?? EMPTY_FEATURES
  const started = view?.control?.started ?? false

  const close = useCallback(() => { setOpenFeature(null) }, [])

  if (view === undefined || features.length === 0) return null

  const write = (feature: AaidFeatureValueView, value: boolean | string | null): void => {
    setPending(feature.id)
    setFailure(null)
    void writeFeature(
      { sessionId, started, directory: undefined, send: (action, body) => aaid.act(action, body) },
      feature.id,
      value,
    ).then(
      (result) => {
        if (!result.ok) {
          setFailure({ featureId: feature.id, message: result.failure.message ?? '' })
          return
        }
        setOpenFeature(null)
      },
      (error: unknown) => { setFailure({ featureId: feature.id, message: messageOf(error) }) },
    ).finally(() => { setPending(null) })
  }

  const composerBusy = phase !== 'plain'
  const busy = pending !== null

  return (
    <div className="aaid-seat-features" role="group" aria-label={t('feature.section')}>
      {features.map((feature) => {
        const disabled = composerBusy || busy || pending === feature.id
        if (feature.kind === 'toggle') {
          return (
            <span
              key={feature.id}
              className="aaid-seat-feature"
              data-aaid-feature={feature.id}
              data-aaid-feature-value={feature.value === true ? 'true' : 'false'}
              data-pending={pending === feature.id ? 'true' : undefined}
              title={feature.tooltip ?? feature.description}
            >
              <span className="aaid-seat-feature-label">{feature.label}</span>
              <Switch
                checked={feature.value === true}
                onChange={(next: boolean) => { write(feature, next) }}
                label={t('feature.toggle', { name: feature.label })}
                disabled={disabled}
              />
            </span>
          )
        }
        const options = feature.options ?? []
        const current = options.find(option => option.id === feature.value)
        const actions = new Map<string, () => void>()
        const items = options.map((option) => {
          if (!disabled) actions.set(option.id, () => { write(feature, option.id) })
          return {
            id: option.id,
            disabled,
            label: (
              <span className="aaid-seat-menu-row" data-aaid-feature-option={option.id}>
                <span className="aaid-seat-menu-line">
                  <span className="aaid-seat-menu-name">{option.label}</span>
                </span>
                {option.description === undefined
                  ? null
                  : <span className="aaid-seat-menu-hint">{option.description}</span>}
              </span>
            ),
          }
        })
        return (
          <Menu
            key={feature.id}
            open={openFeature === feature.id}
            autoFocus
            portal
            dense
            side="top"
            className="aaid-seat-menu"
            items={items}
            selectedId={typeof feature.value === 'string' ? feature.value : undefined}
            onSelect={(id: string) => { actions.get(id)?.() }}
            onClose={close}
            anchor={(
              <button
                type="button"
                className="aaid-seat-chip"
                data-aaid-feature={feature.id}
                data-aaid-feature-value={typeof feature.value === 'string' ? feature.value : ''}
                data-pending={pending === feature.id ? 'true' : undefined}
                aria-label={t('feature.choose', { name: feature.label })}
                aria-haspopup="menu"
                aria-expanded={openFeature === feature.id}
                title={feature.tooltip ?? feature.description}
                disabled={disabled}
                onClick={() => {
                  setFailure(null)
                  setOpenFeature(openFeature === feature.id ? null : feature.id)
                }}
              >
                <span className="aaid-seat-chip-label">{feature.label}</span>
                <span className="aaid-seat-chip-effort">{current?.label ?? String(feature.value ?? '')}</span>
                {pending === feature.id
                  ? <StateDot state="ongoing" />
                  : (
                    <span className="aaid-seat-chip-chevron" data-open={openFeature === feature.id ? 'true' : undefined} aria-hidden>
                      <SeatGlyph slot="chevronRight" size={12} />
                    </span>
                  )}
              </button>
            )}
          />
        )
      })}
      {failure === null
        ? null
        : (
          <span className="aaid-seat-feature-error" role="status">
            {t('feature.failure', {
              name: features.find(feature => feature.id === failure.featureId)?.label ?? failure.featureId,
              message: failure.message,
            })}
          </span>
        )}
    </div>
  )
}
