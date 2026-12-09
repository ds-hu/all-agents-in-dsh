/**
 * The composer's model seat: one chip, two sources.
 *
 * DSH renders exactly one `conversation.input.model` entry per conversation
 * (the slot is a *single*), so a plugin that shadows it with a lower rank
 * replaces the shipped model chip **everywhere**, including conversations that
 * have nothing to do with an external agent. This component therefore has two
 * honest branches:
 *
 * * **AAID conversations** show the external agent plus its model — the pair the
 *   session is really running — and write through the Host (started) or through
 *   the shared model directory (pre-start, where the DSH request itself is what
 *   opens the agent).
 * * **Every other conversation** gets an equivalent chip over the same shared
 *   model directory the shipped entry renders from: provider groups, the current
 *   model marked, reasoning one level deeper, and a trailing row into the shipped
 *   `/model` picker for everything this lighter menu deliberately leaves out.
 *
 * The seat also forwards the `conversation.input.model.options` child slot when the
 * renderer hands it one (see `index.ts` for why a shadowing entry cannot declare
 * that slot, and therefore why the child may legitimately be absent here).
 *
 * @module all-agents-in-dsh/client/seats/model-seat
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { Menu, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AaidAgentView } from '../../shared/api.js'
import { Glyph } from '../icons.js'
import type { AaidClientStore } from '../store.js'
import { seatStateOf, thinkingOptionsOf } from './aaid-state.js'
import type { InputActionsLike, ModelOptionsOwnerProps, RenderSlotLike } from './contracts.js'
import { SeatGlyph } from './glyphs.js'
import { useAaidSession, useNativeDirectory } from './hooks.js'
import type { SeatTranslate } from './locales.js'
import {
  ROOT_PANE,
  buildAaidModelMenu,
  buildNativeModelMenu,
  optionsFooter,
  type ModelPane,
} from './model-menu.js'
import type { NativeDirectory, NativeSelection } from './native.js'
import { messageOf, writeModel, writeNativeSelection, writeThinking, type WriteResult } from './writes.js'

/** Stable empty catalog, so an absent status does not re-create the array. */
const EMPTY_AGENTS: readonly AaidAgentView[] = []

/** Props the registration supplies (framework standard kit + injected faces). */
export interface ModelSeatProps {
  /** Session identity (standard kit). */
  readonly sessionId: string
  /** Owner prop: the composer refuses changes while a turn is submitting. */
  readonly locked: boolean
  /** Seat translator (`aaid.seats`). */
  readonly t: SeatTranslate
  /** Shared AAID read model. */
  readonly aaid: AaidClientStore
  /** This Session's shared model directory, resolved on every render. */
  readonly nativeDirectory: () => NativeDirectory | undefined
  /** Composer draft writer (standard kit); used by the native branch's escape hatch. */
  readonly inputActions: InputActionsLike | undefined
  /** Run one composer command line (fallback when the draft cannot be written). */
  readonly sendCommand: ((line: string) => void) | undefined
  /** Render the declared `options` child slot (absent on a renderer without children). */
  readonly renderSlot?: RenderSlotLike
}

/**
 * Render the model seat.
 *
 * @param props - session seat, store, inject faces and locale seat.
 * @returns the chip and, while open, its menu.
 */
export function ModelSeat(props: ModelSeatProps) {
  const { sessionId, locked, t, aaid, nativeDirectory, inputActions, sendCommand, renderSlot } = props
  const directory = nativeDirectory()
  const view = useAaidSession(aaid, sessionId)
  const native = useNativeDirectory(directory)
  const agents = useSyncExternalStore(
    aaid.subscribe,
    () => aaid.getSnapshot().status?.agents,
    () => undefined,
  ) ?? EMPTY_AGENTS
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<ModelPane>(ROOT_PANE)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    // A composer that locks (a turn is submitting) must not leave a menu open
    // over it; the trigger is disabled meanwhile, so the state follows.
    if (locked) setOpen(false)
    // One line per transition, on the browser console: a picker that closes by
    // itself is indistinguishable from one that never opened, and the composer's own
    // lock is the only reason this seat closes a menu the person did not dismiss.
    console.info(`aaid seat: model locked=${String(locked)} open=${String(open)}`)
  }, [locked, open])

  const control = view?.control
  const state = seatStateOf({ view, control, native, agents })
  const thinking = thinkingOptionsOf(state, control)
  // The Host only projects AAID Sessions, but the flag is the authoritative word:
  // a Session it reports as non-AAID must keep the native chip.
  const aaidBranch = view !== undefined && view.aaid
  const pending = busy || native?.status === 'selecting'
  const close = useCallback(() => { setOpen(false) }, [])

  /** Translate one write failure into copy this seat owns. */
  const failureText = (reason: 'no-directory' | 'rejected', message?: string): string =>
    reason === 'no-directory'
      ? t('model.failure.preStart')
      : t('model.failure', { message: message ?? '' })

  /** Run one write, keeping the menu open so a failure is visible where the pick happened. */
  const runWrite = (task: () => Promise<WriteResult>): void => {
    setBusy(true)
    setFailure(null)
    // One line per write on the browser console: a refused selection is otherwise
    // indistinguishable from a click that never landed.
    void task().then(
      (result) => {
        if (result.ok) {
          console.info('aaid seat: write ok')
          setOpen(false)
          return
        }
        console.info(`aaid seat: write failed ${result.failure.reason} ${result.failure.message ?? ''}`)
        setFailure(failureText(result.failure.reason, result.failure.message))
      },
      (error: unknown) => {
        console.info(`aaid seat: write threw ${messageOf(error)}`)
        setFailure(failureText('rejected', messageOf(error)))
      },
    ).finally(() => { setBusy(false) })
  }

  const pickModel = (agentKind: string, modelId: string): void => {
    console.info(`aaid seat: pick ${agentKind}/${modelId} started=${String(state.started)} directory=${String(directory !== undefined)}`)
    runWrite(() => writeModel(
      { sessionId, started: state.started, directory, send: (action, body) => aaid.act(action, body) },
      { agentKind, modelId },
    ))
  }

  const pickThinking = (optionId: string | null): void => {
    runWrite(() => writeThinking(
      { sessionId, started: state.started, directory, send: (action, body) => aaid.act(action, body) },
      optionId,
      native?.current ?? null,
    ))
  }

  const pickSelection = (selection: NativeSelection): void => {
    runWrite(() => writeNativeSelection(directory, selection))
  }

  /** Hand the rest of model selection to the shipped picker. */
  const openMore = (): void => {
    setOpen(false)
    if (inputActions !== undefined) {
      try {
        inputActions.setDraft('/model ')
        return
      } catch {
        // A composer that refuses programmatic drafts still has its command line.
      }
    }
    sendCommand?.('/model')
  }

  const menu = aaidBranch
    ? buildAaidModelMenu({
      agents: agents.filter(agent => agent.enabled),
      state,
      thinking,
      thinkingOptionId: state.thinkingOptionId,
      pane,
      t,
      busy: pending,
      failure,
      onDrillThinking: () => { setPane({ kind: 'thinking' }) },
      onBack: () => { setPane(ROOT_PANE) },
      onPickModel: pickModel,
      onPickThinking: pickThinking,
    })
    : buildNativeModelMenu({
      native,
      pane,
      t,
      busy: pending,
      failure,
      onBack: () => { setPane(ROOT_PANE) },
      onPick: pickSelection,
      onDrillEfforts: (row) => {
        setPane({ kind: 'efforts', provider: row.provider, modelId: row.modelId, modelName: row.modelName })
      },
      onMore: openMore,
    })

  // The renderer only hands out `renderSlot` to an entry that declared the child
  // in its own `children` table, and one key cannot be declared twice (the
  // registry throws), so a shadowing entry cannot render a child the shadowed
  // entry declared — see the registration comment in `index.ts`. The guard keeps
  // the seat honest in both worlds: with a declaration the child appears in the
  // menu footer, without one the seat renders exactly as if the slot were empty.
  const optionsOwner: ModelOptionsOwnerProps = {
    locked: locked || pending,
    dismiss: close,
    reportFailure: (message: string) => { setFailure(message) },
  }
  const optionsSlot = renderSlot === undefined
    ? null
    : renderSlot('conversation.input.model.options', optionsOwner)

  const toggle = (): void => {
    if (open) {
      setOpen(false)
      return
    }
    setFailure(null)
    setPane(ROOT_PANE)
    setOpen(true)
  }

  return (
    <Menu
      open={open}
      autoFocus
      portal
      dense
      side="top"
      align="end"
      className="aaid-seat-menu"
      items={menu.items}
      selectedId={menu.selectedId}
      footer={optionsFooter(optionsSlot)}
      onSelect={(id: string) => { menu.actions.get(id)?.() }}
      onClose={close}
      anchor={(
        <button
          type="button"
          className="aaid-seat-chip aaid-seat-chip-model"
          data-aaid-model-seat={aaidBranch ? state.modelId ?? '' : undefined}
          data-aaid-native-seat={aaidBranch ? undefined : native?.current?.model ?? ''}
          aria-label={t('model.seat', { name: menu.triggerLabel })}
          aria-haspopup="menu"
          aria-expanded={open}
          title={locked ? t('seat.locked') : undefined}
          disabled={locked || pending}
          onClick={toggle}
        >
          <span className="aaid-seat-chip-icon" aria-hidden><SeatGlyph slot="data" size={16} /></span>
          <span className="aaid-seat-chip-label">{menu.triggerLabel}</span>
          {menu.triggerEffort === undefined
            ? null
            : <span className="aaid-seat-chip-effort">{menu.triggerEffort}</span>}
          {pending
            ? <StateDot state="ongoing" />
            : (
              <span className="aaid-seat-chip-chevron" data-open={open ? 'true' : undefined} aria-hidden>
                <Glyph slot="chevronDown" size={12} />
              </span>
            )}
        </button>
      )}
    />
  )
}
