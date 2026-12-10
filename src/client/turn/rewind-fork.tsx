/**
 * Rewind and fork, from one finished turn.
 *
 * Both actions start from the same boundary: the message that closes this turn in
 * the *external agent's* transcript. They differ in what they do with it:
 *
 * * **rewind** asks the daemon to roll the agent's conversation and/or the
 *   workspace files back to that message. DSH keeps its own transcript — the
 *   person is not losing their history, only the agent's memory of it — which the
 *   mode menu states in one line, because a destructive action that looks like it
 *   erased the chat would be alarming.
 * * **fork** reads the provider transcript tail up to that message and opens a new
 *   AAID Session whose composer draft carries it (see `derive.ts`). Nothing is
 *   sent: the person reads the carried context, edits it if they want, and submits
 *   it themselves.
 *
 * Seat: `conversation.chat.turnTail`, one row per finished turn, above the shipped
 * hover-revealed icon row. The row is deliberately text (not icons): both actions
 * are unusual enough that they must be readable before hover.
 *
 * The daemon names its boundaries with its own message ids, which the Host does not
 * project yet (see `boundary.ts`). Without one, rewind cannot name a cut point, so
 * the mode menu still opens and says so instead of disappearing: a person who came
 * looking for rewind learns why it is not offered.
 *
 * @module all-agents-in-dsh/client/turn/rewind-fork
 */

import { useId, useState } from 'react'
import { IconBranchOutlineRegular, IconChevronLeftOutlineRegular, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidClientStore } from '../store.js'
import { REWIND_MODES, isFinishedTurn, providerMessageOf, type RewindMode, type TurnBoundary } from './boundary.js'
import type { TurnDeriveFace } from './derive.js'
import { useAaidActions, useAaidControl } from './hooks.js'
import { TURN_NS } from './locales.js'

/** Props of the rewind/fork row: the turn, the store, the derive face and `t`. */
export type RewindForkProps = {
  /** DSH Session identity the tail renders for. */
  readonly sessionId: string
  /** The finished turn this row belongs to. */
  readonly turn: TurnBoundary
  /** Shared read model (projection + action channel). */
  readonly aaid: AaidClientStore
  /** Creates the derived Session and fills its draft. */
  readonly derive: TurnDeriveFace['derive']
} & PropsLocale<typeof TURN_NS>

/** The transcript tail the Host returned for a fork. */
interface ForkContext {
  /** Framed provider transcript, ready to become the derived draft. */
  readonly text: string
  /** How many timeline items the tail summarizes. */
  readonly itemCount: number
}

/**
 * Read the fork context out of an action result.
 *
 * `AaidActionResult.value` is `unknown` by design (the wire is JSON), so the shape
 * is probed here rather than trusted.
 *
 * @param value - action result payload.
 * @returns the tail, or undefined when the payload is not one.
 */
function forkContextOf(value: unknown): ForkContext | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const text = record['text']
  if (typeof text !== 'string') return undefined
  const count = record['itemCount']
  return { text, itemCount: typeof count === 'number' && Number.isFinite(count) ? count : 0 }
}

/**
 * Render the rewind and fork affordances of one finished turn.
 *
 * @param props - turn boundary, Session seat, store, derive face and translator.
 * @returns the row, or null when the session is not AAID, the turn is unfinished,
 * or the agent cannot rewind or fork at all.
 */
export function RewindFork({ sessionId, turn, aaid, derive, t }: RewindForkProps) {
  const control = useAaidControl(aaid, sessionId)
  const { busy, error, act } = useAaidActions(aaid)
  const [menuOpen, setMenuOpen] = useState(false)
  const [deriving, setDeriving] = useState(false)
  const [localError, setLocalError] = useState<string | undefined>(undefined)
  // A Host that predates these two actions answers UNKNOWN_ACTION. The affordance
  // then removes itself instead of leaving a button that can never work.
  const [unsupported, setUnsupported] = useState(false)
  const reasonId = useId()
  if (control === undefined || unsupported || !isFinishedTurn(turn)) return null
  if (!control.canRewind && !control.canFork) return null
  // The daemon takes its own message id. Without one, rewinding would cut at a
  // boundary the agent never had: the modes stay visible but inert, and the menu
  // carries the reason.
  const messageId = providerMessageOf(control, turn.turn)
  const available = messageId !== undefined
  const rewinding = busy.has('rewind')
  const forking = busy.has('fork') || deriving
  const chooserItems = REWIND_MODES.map((mode: RewindMode) => ({
    id: mode,
    // Destructive in different degrees: the two modes that drop conversation are
    // red, the file-only rollback is not (its files are recoverable by the agent).
    danger: mode !== 'files',
    // The modes stay listed while the cut point is unknown: the menu is also the
    // place that says the agent has not reported one.
    disabled: !available,
    label: (
      <span className="aaid-rewind-item">
        <span>{t(`rewind.mode.${mode}`)}</span>
        <span className="aaid-rewind-hint">{t(`rewind.hint.${mode}`)}</span>
      </span>
    ),
  }))
  const rewind = (mode: string): void => {
    setMenuOpen(false)
    if (messageId === undefined) return
    void act('rewind', 'rewind', { sessionId, messageId, mode }).then((result) => {
      if (result.ok || result.code !== 'UNKNOWN_ACTION') return
      console.warn('all-agents-in-dsh: this Host does not implement rewind; hiding the turn-tail affordance')
      setUnsupported(true)
    })
  }
  const fork = (): void => {
    setLocalError(undefined)
    setDeriving(true)
    void (async () => {
      const result = await act(
        'fork',
        'forkContext',
        messageId === undefined ? { sessionId } : { sessionId, messageId },
      )
      if (!result.ok) {
        setDeriving(false)
        if (result.code === 'UNKNOWN_ACTION') {
          console.warn('all-agents-in-dsh: this Host does not implement forkContext; hiding the turn-tail affordance')
          setUnsupported(true)
        }
        return
      }
      const context = forkContextOf(result.value)
      if (context === undefined || context.itemCount === 0) {
        setDeriving(false)
        setLocalError(t('fork.empty'))
        return
      }
      const outcome = derive(`${t('fork.preamble')}\n\n${context.text}`)
      if (!outcome.ok) {
        setDeriving(false)
        setLocalError(t('fork.failed', { error: outcome.error }))
        return
      }
      // The derived Session is opening, which replaces this view. The row stays busy
      // so it cannot be pressed twice before it unmounts, but the flag is released
      // once navigation has clearly not happened (a Workspace with no directory to
      // inherit makes the shipped navigation decline, which it reports itself).
      window.setTimeout(() => { setDeriving(false) }, 4_000)
    })()
  }
  const failure = localError ?? (error === undefined ? undefined : t('action.failed', { error }))
  return (
    <div className="aaid-tailact" data-aaid-rewind>
      {control.canRewind && (
        <Menu
          open={menuOpen}
          onClose={() => { setMenuOpen(false) }}
          onSelect={rewind}
          side="top"
          align="start"
          portal
          compact
          items={chooserItems}
          footer={available
            ? [{ type: 'label', id: 'note', text: t('rewind.note') }]
            : [
              { type: 'label', id: 'unavailable', text: t('rewind.unavailable') },
              { type: 'label', id: 'note', text: t('rewind.note') },
            ]}
          anchor={(
            <button
              type="button"
              className="aaid-tailact-button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              data-unavailable={available ? undefined : true}
              aria-describedby={available ? undefined : reasonId}
              disabled={rewinding}
              onClick={() => { setMenuOpen(current => !current) }}
            >
              <IconChevronLeftOutlineRegular size={14} />
              <span>{t('rewind.action')}</span>
            </button>
          )}
        />
      )}
      {control.canFork && (
        <Tooltip label={t('fork.action')} side="top">
          <button
            type="button"
            className="aaid-tailact-button"
            aria-label={t('fork.action')}
            disabled={forking}
            onClick={fork}
          >
            <IconBranchOutlineRegular size={14} />
            <span>{t('fork.action')}</span>
          </button>
        </Tooltip>
      )}
      {forking && <span className="aaid-tailact-busy">{t('fork.busy')}</span>}
      {/* The trigger stays clickable (its menu lists the modes and the reason); the
          explanation rides along as its description for anyone who never opens it. */}
      {control.canRewind && !available && (
        <span id={reasonId} className="aaid-turn-visually-hidden">{t('rewind.unavailable')}</span>
      )}
      {failure !== undefined && <p className="aaid-turn-error">{failure}</p>}
    </div>
  )
}
