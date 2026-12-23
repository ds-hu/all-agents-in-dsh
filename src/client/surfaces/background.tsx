/**
 * Background pill: the tasks the external agent reports running, as one
 * composer chip (CLIENT-PLAN §5).
 *
 * A background task is a *state*, not a turn event: the pill costs no
 * vertical space while idle and hides entirely when none are reported.
 * Opened, it lists title / status / description with a two-press stop
 * (arm, then confirm — the old pill's rule, so one stray click never kills
 * a task). Actions go through `store.backgroundStop`; failures land inline.
 *
 * @module all-agents-in-dsh/client/surfaces/background
 */

import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidBackgroundItemView } from '../../shared/protocol.js'
import type { AaidSessionStore } from '../store/session.js'
import { Chip, Popover, Spinner } from '../ui/primitives.js'
import { Button, StateDot } from '../ui/dsh-ui.js'
import { StopIcon, TimerIcon } from '../ui/icons.js'

/** Translator of the `aaid` namespace; structural so this file has no cross-file race with `types.ts`. */
type T = (key: string, params?: Record<string, string | number>) => string

/** Props of {@link BackgroundPill}. */
export interface BackgroundPillProps {
  /** Per-Session read model (background slice + stop action). */
  readonly store: AaidSessionStore
  /** Namespace translator. */
  readonly t: T
}

/** How long an armed stop row waits for its confirming press. */
const ARM_MS = 3000

/**
 * Displayable message for a thrown value.
 * @param error - caught value. @returns a non-empty message.
 */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'internal error'
}

/**
 * One background row: title, status/description detail, and the two-press
 * stop (first press arms with the confirm label, second press stops).
 * @param props - item, armed/busy flags, translator and the stop callback.
 * @returns the list item.
 */
function BackgroundRow(props: {
  readonly item: AaidBackgroundItemView
  readonly armed: boolean
  readonly busy: boolean
  readonly t: T
  readonly onStop: (item: AaidBackgroundItemView) => void
}): ReactNode {
  const { item, armed, busy, t, onStop } = props
  const detail = item.status ?? item.description
  return (
    <li className="aaid-track-row" data-aaid-background-row={item.id}>
      <StateDot state="ongoing" />
      <span className="aaid-label" title={item.title}>{item.title}</span>
      {detail !== undefined && detail !== '' && <span className="aaid-note">{detail}</span>}
      {/* AaidBackgroundItemView carries no startedAt yet; the TimerIcon slot is labeled for when elapsed lands. */}
      <span className="aaid-note" title={t('background.elapsed')} aria-label={t('background.elapsed')}><TimerIcon width={12} height={12} /></span>
      {busy ? (
        <Spinner label={t('state.loading')} />
      ) : (
        <Button
          variant={armed ? 'primary' : 'ghost'}
          size="sm"
          icon={<StopIcon width={12} height={12} />}
          aria-label={t('composer.backgroundStop', { title: item.title })}
          onClick={() => { onStop(item) }}
        >
          {armed ? t('composer.backgroundConfirm') : t('composer.backgroundStop', { title: item.title })}
        </Button>
      )}
    </li>
  )
}

/**
 * Render the background pill for the staged Session.
 *
 * Hides while no task is reported. The chip shows the `composer.backgroundCount`
 * label; the popover lists the tasks. Stop is two-press: the first press arms
 * the row (label flips to `composer.backgroundConfirm` for {@link ARM_MS}),
 * the second sends `store.backgroundStop`. Failures surface as
 * `composer.backgroundFailed` inside the popover.
 *
 * @param props - store + translator. @returns the pill, or null while empty.
 */
export function BackgroundPill({ store, t }: BackgroundPillProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  // The background slice is filled lazily by the session refresh; a dock can
  // render one frame before that lands, so read an absent slice as empty.
  const items = state.background ?? []
  const [open, setOpen] = useState(false)
  const [armedId, setArmedId] = useState<string | undefined>(undefined)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | undefined>(undefined)

  if (items.length === 0) return null
  if (armedId !== undefined && !items.some((item) => item.id === armedId)) setArmedId(undefined)
  const countLabel = t('composer.backgroundCount', { count: items.length })

  /**
   * Stop one task, two presses: the first arms the row for {@link ARM_MS},
   * the second sends the stop.
   * @param item - target background item.
   */
  const pressStop = (item: AaidBackgroundItemView): void => {
    if (armedId !== item.id) {
      setArmedId(item.id)
      window.setTimeout(() => { setArmedId((current) => (current === item.id ? undefined : current)) }, ARM_MS)
      return
    }
    setArmedId(undefined)
    setBusyIds((current) => new Set(current).add(item.id))
    setError(undefined)
    void store.backgroundStop(item.id)
      .then((response) => {
        if (!response.ok) setError(t('composer.backgroundFailed', { message: response.error }))
      })
      .catch((cause: unknown) => { setError(t('composer.backgroundFailed', { message: messageOf(cause) })) })
      .finally(() => {
        setBusyIds((current) => {
          const next = new Set(current)
          next.delete(item.id)
          return next
        })
      })
  }

  return (
    <span data-aaid-background>
      <Popover
        trigger={<Chip label={t('composer.background')} value={String(items.length)} aria-label={countLabel} title={countLabel} />}
        open={open}
        onOpenChange={setOpen}
        placement="bottom-start"
        label={t('composer.background')}
      >
        <div className="aaid-card-body">
          <p className="aaid-note">{t('composer.background')}</p>
          <ul className="aaid-track-list" aria-label={t('composer.background')}>
            {items.map((item) => (
              <BackgroundRow
                key={item.id}
                item={item}
                armed={armedId === item.id}
                busy={busyIds.has(item.id)}
                t={t}
                onStop={pressStop}
              />
            ))}
          </ul>
          {error !== undefined && <p className="aaid-error-text" role="alert">{error}</p>}
        </div>
      </Popover>
    </span>
  )
}
