/**
 * The composer's permission/mode seat: one chip, two sources.
 *
 * Both branches answer the same question — "what may this conversation do
 * without asking me?" — but the answer comes from different places:
 *
 * * **AAID conversations** show the external agent's own mode (Paseo calls it a
 *   mode; Claude and Codex both expose read-only / workspace-write / full-access
 *   style modes per agent). The daemon applies a mode to a *running* process, so
 *   the seat is disabled until the first prompt opens the agent, and modes the
 *   provider flags as unattended need the same explicit acknowledgement the
 *   shipped full-access preset does.
 * * **Every other conversation** gets the shipped permission presets: same
 *   catalog, same labels, same risk gates, written through `/permission` the way
 *   the shipped chip does. This branch exists because the slot is a *single* —
 *   shadowing it would otherwise replace a shipped control in every DSH
 *   conversation, not only in the ones this plugin owns.
 *
 * @module all-agents-in-dsh/client/seats/mode-seat
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { Menu, RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AaidAgentView, AaidModeView } from '../../shared/api.js'
import { Glyph } from '../icons.js'
import type { AaidClientStore } from '../store.js'
import { seatStateOf } from './aaid-state.js'
import type { ProjectionHook } from './contracts.js'
import { SeatGlyph, type SeatGlyphSlot } from './glyphs.js'
import { useAaidSession } from './hooks.js'
import type { SeatTranslate } from './locales.js'
import type { PermissionPresetView, SessionLiveFace } from './native.js'
import type { PresetCatalog } from './permission-catalog.js'
import { messageOf, writeMode, type WriteResult } from './writes.js'

/** Stable empty catalog, so an absent status does not re-create the array. */
const EMPTY_AGENTS: readonly AaidAgentView[] = []

/** Preset whose pick needs the explicit risk gate (mirrors the shipped constant). */
const FULL_ACCESS_PRESET = 'danger-full-access'

/** Experimental review preset; also gated. */
const AUTO_REVIEW_PRESET = 'auto'

/** Built-in preset labels, used when the Host has not renamed the preset. */
const BUILT_IN_PRESETS: ReadonlyMap<string, PresetLabel> = new Map<string, PresetLabel>([
  ['read-only', { key: 'preset.readOnly', english: 'Read Only', glyph: 'permissionReadOnly' }],
  ['workspace-write', { key: 'preset.workspaceWrite', english: 'Workspace Write', glyph: 'permissionWorkspaceWrite' }],
  [FULL_ACCESS_PRESET, { key: 'preset.fullAccess', english: 'Full access', glyph: 'permissionFullAccess' }],
  [AUTO_REVIEW_PRESET, { key: 'preset.auto.label', english: 'Auto review', glyph: 'permissionAutoReview' }],
])

/** One built-in preset's product presentation. */
interface PresetLabel {
  /** Dictionary key of the product label. */
  readonly key: 'preset.readOnly' | 'preset.workspaceWrite' | 'preset.fullAccess' | 'preset.auto.label'
  /** The English product label, which is what a Host-renamed preset must not equal. */
  readonly english: string
  /** Glyph slot of the preset art. */
  readonly glyph: SeatGlyphSlot
}

/** What the seat is asking the person to acknowledge before a write. */
type Confirmation =
  | { readonly kind: 'mode'; readonly mode: AaidModeView }
  | { readonly kind: 'preset'; readonly preset: string }

/** Props the registration supplies (framework standard kit + injected faces). */
export interface ModeSeatProps {
  /** Session identity (standard kit). */
  readonly sessionId: string
  /** Owner prop: the composer refuses changes while a turn is submitting. */
  readonly locked: boolean
  /** Seat translator (`aaid.seats`). */
  readonly t: SeatTranslate
  /** Shared AAID read model. */
  readonly aaid: AaidClientStore
  /** Session projection hook (standard kit). */
  readonly useProjection: ProjectionHook
  /** Process permission catalog reader shared by every mounted seat. */
  readonly presets: PresetCatalog
  /** Write one permission preset through the Session's own `/permission` line. */
  readonly submitPreset: (preset: string) => Promise<void>
}

/**
 * Convert a conventional kebab-case preset name into title case.
 *
 * Hosts may contribute presets with their own keys; the shipped entry renders
 * those in title case rather than as raw machine values, and a chip that spelled
 * `my-sandbox` differently in each branch would look broken.
 *
 * @param name - host-supplied preset label or key.
 * @returns the title-cased conventional name, or a non-kebab label unchanged.
 */
function displayPresetName(name: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name
  return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/**
 * Render one permission preset under its product label.
 *
 * @param preset - catalog entry.
 * @param t - seat translator.
 * @returns the label.
 */
function presetLabel(preset: PermissionPresetView, t: SeatTranslate): string {
  if (preset.value === AUTO_REVIEW_PRESET) return t('preset.auto.label')
  const builtIn = BUILT_IN_PRESETS.get(preset.value)
  if (builtIn !== undefined && (preset.name === preset.value || preset.name === builtIn.english)) {
    return t(builtIn.key)
  }
  return displayPresetName(preset.name)
}

/**
 * Render the mode seat.
 *
 * @param props - session seat, store, inject faces and locale seat.
 * @returns the chip and its menu, or null when the native branch has nothing to show yet.
 */
export function ModeSeat(props: ModeSeatProps) {
  const { sessionId, locked, t, aaid, useProjection, presets, submitPreset } = props
  const view = useAaidSession(aaid, sessionId)
  const agents = useSyncExternalStore(
    aaid.subscribe,
    () => aaid.getSnapshot().status?.agents,
    () => undefined,
  ) ?? EMPTY_AGENTS
  // Read unconditionally: the projection hook's call order must not depend on
  // which branch this Session turns out to be, and an AAID Session simply has no
  // permission projection to read.
  const permission = useProjection('permissions')
  const subscribeCatalog = useCallback((listener: () => void) => presets.subscribe(listener), [presets])
  const readCatalog = useCallback(() => presets.getSnapshot(), [presets])
  const catalog = useSyncExternalStore(subscribeCatalog, readCatalog, () => undefined)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [pick, setPick] = useState<string | null>(null)

  useEffect(() => {
    // One process-wide read, shared by every mounted seat; the reader is
    // idempotent so a conversation switch does not refetch.
    presets.start()
  }, [presets])

  useEffect(() => {
    // A locked composer (turn submitting) closes whatever was open; the trigger
    // is disabled meanwhile, so the state follows.
    if (locked) setOpen(false)
  }, [locked])

  const control = view?.control
  const state = seatStateOf({ view, control, native: undefined, agents })
  // The Host only projects AAID Sessions, but the flag is the authoritative word:
  // a Session it reports as non-AAID must keep the shipped permission chip.
  const aaidBranch = view !== undefined && view.aaid
  const close = useCallback(() => { setOpen(false) }, [])
  const modes: readonly AaidModeView[] = state.agent?.modes ?? []
  // Before the first prompt the daemon has applied no mode yet, so the agent's
  // declared default is what the first message will run under.
  const currentMode = modes.find(mode => mode.id === state.modeId)
    ?? modes.find(mode => mode.id === state.agent?.defaultModeId)
  // A confirmation is as blocking as a write: the chip must not reopen the menu
  // behind the dialog (the shipped permission chip applies the same rule).
  const chipBusy = busy || confirmation !== null

  /** Translate one AAID write failure into copy this seat owns. */
  const failureText = (reason: 'no-directory' | 'rejected', message?: string): string =>
    t('mode.failure', { message: message ?? t('model.state.noDirectory') })

  const runModeWrite = (modeId: string): void => {
    setBusy(true)
    setFailure(null)
    void writeMode(
      { sessionId, started: state.started, directory: undefined, send: (action, body) => aaid.act(action, body) },
      modeId,
    ).then(
      (result: WriteResult) => {
        if (result.ok) {
          setOpen(false)
          return
        }
        setFailure(failureText(result.failure.reason, result.failure.message))
      },
      (error: unknown) => { setFailure(failureText('rejected', messageOf(error))) },
    ).finally(() => { setBusy(false) })
  }

  const runPresetWrite = (preset: string): void => {
    setBusy(true)
    setFailure(null)
    // Show the pick while the Host applies it: the projection that carries the
    // new value arrives on the next event, and a chip that lagged behind the
    // click would look unresponsive.
    setPick(preset)
    void submitPreset(preset).then(
      () => { setOpen(false) },
      (error: unknown) => { setFailure(t('mode.failure', { message: messageOf(error) })) },
    ).finally(() => {
      setBusy(false)
      setPick(null)
    })
  }

  /** Ask for acknowledgement when the target raises the conversation's risk floor. */
  const chooseMode = (mode: AaidModeView): void => {
    setOpen(false)
    if (mode.id === currentMode?.id) return
    if (mode.unattended === true) {
      setAcknowledged(false)
      setConfirmation({ kind: 'mode', mode })
      return
    }
    runModeWrite(mode.id)
  }

  /** Preset picks route the two gated values through the same confirmation. */
  const choosePreset = (preset: string): void => {
    setOpen(false)
    if (preset === permission?.currentValue) return
    if (preset === FULL_ACCESS_PRESET || preset === AUTO_REVIEW_PRESET) {
      setAcknowledged(false)
      setConfirmation({ kind: 'preset', preset })
      return
    }
    runPresetWrite(preset)
  }

  if (!aaidBranch && (permission === undefined || catalog === undefined || catalog.value === null)) {
    // The shipped chip renders nothing until it can name the current mode; a
    // chip that guessed would mis-state the sandbox the conversation runs under.
    return null
  }

  const permissionOptions = catalog?.value ?? []
  const currentPresetValue = pick !== null && permissionOptions.some(option => option.value === pick)
    ? pick
    : permission?.currentValue ?? ''
  const currentPreset = permissionOptions.find(option => option.value === currentPresetValue)

  const items: MenuEntry[] = []
  const actions = new Map<string, () => void>()
  let triggerLabel = ''
  let triggerIcon: ReactNode = null
  let chipDisabled = locked || chipBusy
  let chipTitle: string | undefined = locked ? t('seat.locked') : undefined

  if (failure !== null) {
    items.push({ type: 'label', id: 'failure', text: failure })
  }

  if (aaidBranch) {
    if (state.agent === undefined) {
      triggerLabel = t('mode.state.loading')
      chipDisabled = true
      chipTitle = t('mode.state.loading')
      items.push({ type: 'label', id: 'loading', text: t('mode.state.loading') })
    } else if (modes.length === 0) {
      triggerLabel = t('mode.none')
      chipDisabled = true
      chipTitle = t('mode.state.empty')
      items.push({ type: 'label', id: 'empty', text: t('mode.state.empty') })
    } else {
      triggerLabel = currentMode?.label ?? state.agent.label
      // The daemon applies a mode to a live process; before the first prompt
      // there is no process to apply it to, so the rows state that instead of
      // failing when picked.
      const selectable = state.started && !locked && !chipBusy
      if (!state.started) chipTitle = t('mode.hint.started')
      for (const mode of modes) {
        const id = mode.id
        if (selectable) actions.set(id, () => { chooseMode(mode) })
        items.push({
          id,
          disabled: !selectable,
          label: (
            <span className="aaid-seat-menu-row" data-aaid-mode-row={mode.id}>
              <span className="aaid-seat-menu-line">
                <span className="aaid-seat-menu-name">{mode.label}</span>
                {mode.unattended === true
                  ? <span className="aaid-seat-menu-badge-text">{t('mode.unattended.badge')}</span>
                  : null}
              </span>
              {mode.description === undefined
                ? null
                : <span className="aaid-seat-menu-hint">{mode.description}</span>}
            </span>
          ),
        })
      }
    }
  } else {
    for (const option of permissionOptions) {
      const builtIn = BUILT_IN_PRESETS.get(option.value)
      const label = presetLabel(option, t)
      const id = option.value
      if (!locked && !chipBusy) actions.set(id, () => { choosePreset(option.value) })
      items.push({
        id,
        icon: builtIn === undefined ? undefined : <SeatGlyph slot={builtIn.glyph} size={16} />,
        disabled: locked || chipBusy,
        label: (
          <span className="aaid-seat-menu-row" data-aaid-mode-row={option.value}>
            <span className="aaid-seat-menu-line">
              <span className="aaid-seat-menu-name">{label}</span>
              {option.value === AUTO_REVIEW_PRESET
                ? <span className="aaid-seat-menu-badge-text">{t('preset.auto.badge')}</span>
                : null}
            </span>
            {option.value === AUTO_REVIEW_PRESET
              ? <span className="aaid-seat-menu-hint">{t('preset.auto.description')}</span>
              : option.description === undefined
                ? null
                : <span className="aaid-seat-menu-hint">{option.description}</span>}
          </span>
        ),
      })
    }
    triggerLabel = currentPreset === undefined
      ? displayPresetName(currentPresetValue)
      : presetLabel(currentPreset, t)
    const builtInCurrent = BUILT_IN_PRESETS.get(currentPresetValue)
    if (builtInCurrent !== undefined) triggerIcon = <SeatGlyph slot={builtInCurrent.glyph} size={16} />
  }

  const toggle = (): void => {
    if (open) {
      setOpen(false)
      return
    }
    setFailure(null)
    setOpen(true)
  }

  const confirmationMode = confirmation?.kind === 'mode' ? confirmation.mode : undefined
  const confirmationPreset = confirmation?.kind === 'preset' ? confirmation.preset : undefined
  const isAutoReview = confirmationPreset === AUTO_REVIEW_PRESET

  return (
    <>
      <Menu
        open={open}
        autoFocus
        portal
        dense
        side="top"
        align="end"
        className="aaid-seat-menu"
        items={items}
        selectedId={aaidBranch ? currentMode?.id : permission?.currentValue}
        onSelect={(id: string) => { actions.get(id)?.() }}
        onClose={close}
        anchor={(
          <button
            type="button"
            className="aaid-seat-chip aaid-seat-chip-mode"
            data-aaid-mode-seat={aaidBranch ? currentMode?.id ?? '' : currentPresetValue}
            aria-label={t('mode.seat', { name: triggerLabel })}
            aria-haspopup="menu"
            aria-expanded={open}
            title={chipTitle}
            disabled={chipDisabled}
            onClick={toggle}
          >
            {triggerIcon === null ? null : <span className="aaid-seat-chip-icon" aria-hidden>{triggerIcon}</span>}
            <span className="aaid-seat-chip-label">{triggerLabel}</span>
            <span className="aaid-seat-chip-chevron" data-open={open ? 'true' : undefined} aria-hidden>
              <Glyph slot="chevronDown" size={12} />
            </span>
          </button>
        )}
      />
      {confirmation === null
        ? null
        : (
          <RiskConfirmation
            open
            title={confirmationMode !== undefined
              ? t('mode.unattended.confirm.title')
              : isAutoReview ? t('preset.auto.confirm.title') : t('preset.confirm.title')}
            description={confirmationMode !== undefined
              ? t('mode.unattended.confirm.description')
              : isAutoReview ? t('preset.auto.confirm.description') : t('preset.confirm.description')}
            acknowledgeLabel={confirmationMode !== undefined
              ? t('mode.unattended.confirm.acknowledge')
              : isAutoReview ? t('preset.auto.confirm.acknowledge') : t('preset.confirm.acknowledge')}
            cancelLabel={t('seat.cancel')}
            closeLabel={t('seat.close')}
            confirmLabel={confirmationMode !== undefined
              ? t('mode.unattended.confirm.enable')
              : isAutoReview ? t('preset.auto.confirm.enable') : t('preset.confirm.enable')}
            acknowledged={acknowledged}
            disabled={locked}
            onAcknowledgedChange={setAcknowledged}
            onCancel={() => {
              setAcknowledged(false)
              setConfirmation(null)
            }}
            onConfirm={() => {
              setAcknowledged(false)
              setConfirmation(null)
              if (confirmationMode !== undefined) runModeWrite(confirmationMode.id)
              else if (confirmationPreset !== undefined) runPresetWrite(confirmationPreset)
            }}
          />
        )}
    </>
  )
}

/**
 * Read one Session's live command face from the injected submit closure.
 *
 * Exported for the registration site only: the seat never needs the service, it
 * needs the one verb.
 *
 * @param live - the Session's live face, when materialized.
 * @param preset - preset value to write.
 * @returns the command outcome; throws when the Host has no `/permission`.
 */
export async function submitPermission(live: SessionLiveFace | undefined, preset: string): Promise<void> {
  if (live === undefined) throw new Error('this session is not materialized yet')
  const result = await live.command(`/permission ${preset}`)
  if (!result.ok) throw new Error(`permission switch failed: ${result.error?.code ?? 'unknown'}: ${result.error?.message ?? ''}`)
  if (result.value?.matched === false) throw new Error('the host offers no /permission command')
}
