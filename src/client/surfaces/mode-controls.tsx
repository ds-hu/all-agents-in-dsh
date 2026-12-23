/**
 * Composer mode + provider feature controls (`conversation.input.left`).
 *
 * The mode chip lists the selected provider's modes (from the catalog);
 * below the `composer.featureSection` heading it offers the provider's
 * feature controls from `view.controls` — toggles flip immediately,
 * selects open a small menu. Every write goes through the Session store
 * (`setMode` / `setOption`, or `setDraftPicks` before the first prompt,
 * when there is no agent process to apply a live change to).
 *
 * Renders nothing when the provider exposes no modes and the Session
 * projects no controls, so the left cluster stays stock for providers
 * without either. The mode is disabled before the Session started (the
 * daemon applies modes to a running process; the draft pick carries the
 * choice instead — see `composer.hintStartedMode`) and everything is
 * disabled while a turn runs or the binding is creating.
 *
 * @module all-agents-in-dsh/client/surfaces/mode-controls
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidControlView, AaidModeView } from '../../shared/protocol.js'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidCatalogView } from '../store/global.js'
import type { AaidSessionStore } from '../store/session.js'
import {
  IconCheckOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconUserOutlineRegular,
  Menu,
  MenuGroup,
  MenuItemButton,
  RiskConfirmation,
} from '../ui/dsh-ui.js'
import { Chip } from '../ui/primitives.js'
import type { T } from './surface-types.js'

/** Props of {@link ModeControls}. */
export interface ModeControlsProps {
  /** Per-Session read model + action wrappers for this Session. */
  readonly store: AaidSessionStore
  /** Provider catalog (modes of the selected provider) from the global store. */
  readonly catalog: AaidCatalogView
  /** Namespace translator (`aaid`). */
  readonly t: T
}

/** Minimal shape of a store write reply this surface handles. */
interface WriteOutcome {
  readonly ok: boolean
  readonly error?: string
}

/**
 * Read an unknown thrown value as a message.
 *
 * @param error - anything thrown or rejected.
 * @returns the message text.
 */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : String(error)
}

/**
 * The provider a Session is bound/picked to, from the catalog.
 *
 * @param catalog - provider catalog from the global store.
 * @param providerId - bound or draft-picked provider id, when known.
 * @returns the catalog row, or undefined before the catalog lands.
 */
function providerOf(catalog: AaidCatalogView, providerId: string | undefined): AaidCatalogView['providers'][number] | undefined {
  if (providerId === undefined) return undefined
  return catalog.providers.find((provider) => provider.id === providerId)
}

/**
 * Render the mode chip and the provider feature controls.
 *
 * @param props - Session store, catalog and translator.
 * @returns the mode/feature cluster, or null when there is nothing to offer.
 */
export function ModeControls({ store, catalog, t }: ModeControlsProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const view = state.view
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [modeOpen, setModeOpen] = useState(false)
  const [switchOpen, setSwitchOpen] = useState(false)
  const [switchNotice, setSwitchNotice] = useState<string | undefined>(undefined)
  const [switchTarget, setSwitchTarget] = useState<AaidCatalogView['providers'][number] | undefined>(undefined)
  const [switchAcknowledged, setSwitchAcknowledged] = useState(false)
  const [openControlId, setOpenControlId] = useState<string | undefined>(undefined)

  const provider = providerOf(
    catalog,
    view?.binding?.providerId ?? view?.draft?.providerId,
  ) ?? catalog.providers.find((candidate) => candidate.enabled && candidate.status === 'ready')
  const modes = provider?.modes ?? []
  const controls = view?.controls ?? []
  const started = view?.started ?? false
  // Before the first prompt the daemon has applied no mode yet, so the
  // chip names the draft pick, else the provider's declared default.
  const currentModeId =
    view?.currentModeId ??
    view?.binding?.modeId ??
    view?.draft?.modeId ??
    provider?.defaultModeId ??
    null
  const currentMode: AaidModeView | undefined = modes.find((mode) => mode.id === currentModeId)
  const locked =
    view !== undefined &&
    (view.bindingState === 'creating' || view.bindingState === 'detached' || isTurnActive(view.turnState))
  const disabledAll = locked || busy || view === undefined
  // Modes apply to a running process only; pre-start the pick is a draft
  // pick, so the mode rows stay selectable there but label the limit.
  const modeDisabled = disabledAll
  const currentProviderId = view?.binding?.providerId ?? view?.draft?.providerId
  const switchTargets = catalog.providers.filter((candidate) =>
    candidate.id !== currentProviderId && candidate.enabled && candidate.status === 'ready')
  const canSwitch = view?.canSwitchProvider === true && switchTargets.length > 0 && !locked

  // Close open menus when a lock engages (turn starts elsewhere).
  useEffect(() => {
    if (
      view !== undefined &&
      (view.bindingState === 'creating' || view.bindingState === 'detached' || isTurnActive(view.turnState))
    ) {
      setModeOpen(false)
      setOpenControlId(undefined)
    }
  }, [view])

  /** Run one store write, keeping its failure inline. */
  const runWrite = (
    task: () => Promise<WriteOutcome>,
    failureText: (message: string) => string,
  ): void => {
    setBusy(true)
    setFailure(undefined)
    void task().then(
      (response) => {
        if (!response.ok) setFailure(failureText(response.error ?? ''))
      },
      (cause: unknown) => { setFailure(failureText(messageOf(cause))) },
    ).finally(() => { setBusy(false) })
  }

  /** Pick one mode (`null` clears to the provider default). */

  const pickMode = (modeId: string | null): void => {
    if (view === undefined || provider === undefined) return
    if (started) {
      runWrite(
        () => store.setMode(modeId),
        (message) => t('composer.modeFailed', { message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({ providerId: provider.id, modeId }),
      (message) => t('composer.modeFailed', { message }),
    )
  }

  /** Flip one toggle control immediately. */

  const flipControl = (control: AaidControlView, next: boolean): void => {
    if (view === undefined || provider === undefined) return
    if (started) {
      runWrite(
        () => store.setOption(control.id, next),
        (message) => t('composer.featureFailure', { name: control.label, message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({
        providerId: provider.id,
        options: { [control.id]: next },
      }),
      (message) => t('composer.featureFailure', { name: control.label, message }),
    )
  }

  /** Pick one option of a select control (`null` clears). */

  const pickOption = (control: AaidControlView, value: string | null): void => {
    if (view === undefined || provider === undefined) return
    if (started) {
      runWrite(
        () => store.setOption(control.id, value),
        (message) => t('composer.featureFailure', { name: control.label, message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({
        providerId: provider.id,
        options: { [control.id]: value },
      }),
      (message) => t('composer.featureFailure', { name: control.label, message }),
    )
  }

  if ((modes.length === 0 && controls.length === 0 && !canSwitch) || view === undefined) return null

  const modeLabel = currentMode?.label ?? t('composer.mode')
  const modeTitle = locked
    ? t('composer.locked')
    : started || modes.length === 0
      ? undefined
      : t('composer.hintStartedMode')

  return (
    <span
      className="aaid-mode-controls"
      data-aaid-mode-controls
      data-aaid-mode={currentModeId ?? ''}
      role="group"
      aria-label={t('composer.mode')}
    >
      {canSwitch && (
        <Menu
          portal
          side="top"
          align="start"
          autoFocus
          open={switchOpen}
          onClose={() => { setSwitchOpen(false) }}
          anchor={(
            <Chip
              label={t('composer.switchProvider')}
              value={provider?.label ?? view.binding?.providerId ?? ''}
              icon={<IconUserOutlineRegular size={16} />}
              open={switchOpen}
              title={t('composer.switchProviderHint')}
              aria-label={t('composer.switchProvider')}
              onClick={() => { setSwitchOpen(!switchOpen) }}
            />
          )}
        >
          <MenuGroup label={t('composer.switchProvider')}>
            {switchTargets.map((candidate) => (
              <MenuItemButton
                key={candidate.id}
                onSelect={() => {
                  setSwitchOpen(false)
                  setSwitchNotice(undefined)
                  setSwitchAcknowledged(false)
                  setSwitchTarget(candidate)
                }}
              >
                <span className="aaid-menu-item-body">
                  <span className="aaid-menu-item-title">{candidate.label}</span>
                  <span className="aaid-menu-item-hint">{t('composer.switchProviderHint')}</span>
                </span>
              </MenuItemButton>
            ))}
          </MenuGroup>
        </Menu>
      )}
      {switchNotice === undefined ? null : (
        <span className="aaid-handoff-banner" data-aaid-handoff role="status">{switchNotice}</span>
      )}
      {switchTarget === undefined ? null : (
        <RiskConfirmation
          open
          title={t('composer.switchTitle')}
          description={t('composer.switchDescription', { provider: switchTarget.label })}
          acknowledgeLabel={t('composer.switchAcknowledge')}
          cancelLabel={t('common.cancel')}
          closeLabel={t('common.close')}
          confirmLabel={t('composer.switchConfirm')}
          acknowledged={switchAcknowledged}
          onAcknowledgedChange={setSwitchAcknowledged}
          onCancel={() => { setSwitchTarget(undefined) }}
          onConfirm={() => {
            const target = switchTarget
            setSwitchTarget(undefined)
            setBusy(true)
            setFailure(undefined)
            void store.switchProvider(target.id).then(
              (response) => {
                if (response.ok) setSwitchNotice(t('composer.switchQueued', { provider: target.label }))
                else setFailure(t('composer.switchFailed', { message: response.error ?? '' }))
              },
              (cause: unknown) => { setFailure(t('composer.switchFailed', { message: messageOf(cause) })) },
            ).finally(() => { setBusy(false) })
          }}
        />
      )}
      {modes.length > 0 && (
        <Menu
          portal
          side="top"
          align="start"
          autoFocus
          open={modeOpen}
          onClose={() => { setModeOpen(false) }}
          anchor={(
            <Chip
              label={currentMode?.label ?? t('composer.mode')}
              icon={<IconSlidersTwoOutlineRegular size={16} />}
              open={modeOpen}
              disabled={modeDisabled}
              title={modeTitle}
              aria-label={t('composer.modeSeat', { name: modeLabel })}
              onClick={() => { setModeOpen(!modeOpen) }}
            />
          )}
        >
          <MenuGroup label={t('composer.mode')}>
            {modes.map((mode) => (
              <span key={mode.id} data-aaid-mode-option={mode.id} style={{ display: 'contents' }}>
                <MenuItemButton
                  disabled={modeDisabled}
                  onSelect={() => { setModeOpen(false); pickMode(mode.id) }}
                >
                  <span className="aaid-menu-row-content">
                    <span className="aaid-menu-item-body">
                      <span className="aaid-menu-item-title">
                        {mode.label}
                        {mode.unattended === true && (
                          <span className="aaid-menu-item-hint">{t('composer.permFullAccess')}</span>
                        )}
                      </span>
                      {mode.description !== undefined && (
                        <span className="aaid-menu-item-hint">{mode.description}</span>
                      )}
                    </span>
                    {mode.id === currentModeId && (
                      <span className="aaid-menu-item-check"><IconCheckOutlineRegular size={14} /></span>
                    )}
                  </span>
                </MenuItemButton>
              </span>
            ))}
            {started && currentModeId !== null && (
              <MenuItemButton
                separatorBefore
                disabled={modeDisabled}
                onSelect={() => { setModeOpen(false); pickMode(null) }}
              >
                <span className="aaid-menu-item-title">{t('composer.thinkingDefault')}</span>
              </MenuItemButton>
            )}
            {!started && (
              <MenuItemButton disabled onSelect={() => undefined}>
                <span className="aaid-menu-item-hint">{t('composer.hintStartedMode')}</span>
              </MenuItemButton>
            )}
          </MenuGroup>
        </Menu>
      )}
      {controls.length > 0 && (
        <>
          <span className="aaid-mode-heading">{t('composer.featureSection')}</span>
          {controls.map((control) => {
            if (control.kind === 'toggle') {
              const on = control.value === true
              return (
                <span
                  key={control.id}
                  data-aaid-feature={control.id}
                  data-aaid-feature-value={on ? 'true' : 'false'}
                  title={control.tooltip ?? control.description}
                >
                  <Chip
                    label={control.label}
                    value={on ? t('composer.featureToggle', { name: control.label }) : undefined}
                    chevron={false}
                    disabled={disabledAll}
                    onClick={() => { flipControl(control, !on) }}
                    aria-label={t('composer.featureToggle', { name: control.label })}
                  />
                </span>
              )
            }
            const options = control.options ?? []
            const current = options.find((option) => option.id === control.value)
            const open = openControlId === control.id
            return (
              <Menu
                key={control.id}
                portal
                side="top"
                align="start"
                autoFocus
                open={open}
                onClose={() => { setOpenControlId(undefined) }}
                anchor={(
                  <Chip
                    label={control.label}
                    value={current?.label ?? (control.value === null || control.value === undefined ? t('composer.thinkingDefault') : String(control.value))}
                    open={open}
                    disabled={disabledAll}
                    title={control.tooltip ?? control.description}
                    onClick={() => { setOpenControlId(open ? undefined : control.id) }}
                  />
                )}
              >
                <MenuGroup label={t('composer.featureSection')}>
                  {options.length === 0 && (
                    <MenuItemButton disabled onSelect={() => undefined}>
                      <span className="aaid-menu-item-title">{t('composer.emptyModels')}</span>
                    </MenuItemButton>
                  )}
                  {options.map((option) => (
                    <span key={option.id} data-aaid-feature-option={option.id} style={{ display: 'contents' }}>
                      <MenuItemButton
                        disabled={disabledAll}
                        onSelect={() => { setOpenControlId(undefined); pickOption(control, option.id) }}
                      >
                        <span className="aaid-menu-row-content">
                          <span className="aaid-menu-item-body">
                            <span className="aaid-menu-item-title">{option.label}</span>
                            {option.description !== undefined && (
                              <span className="aaid-menu-item-hint">{option.description}</span>
                            )}
                          </span>
                          {option.id === control.value && (
                            <span className="aaid-menu-item-check"><IconCheckOutlineRegular size={14} /></span>
                          )}
                        </span>
                      </MenuItemButton>
                    </span>
                  ))}
                  <MenuItemButton
                    separatorBefore
                    disabled={disabledAll}
                    onSelect={() => { setOpenControlId(undefined); pickOption(control, null) }}
                  >
                    <span className="aaid-menu-row-content">
                      <span className="aaid-menu-item-title">{t('composer.thinkingDefault')}</span>
                      {control.value === null && (
                        <span className="aaid-menu-item-check"><IconCheckOutlineRegular size={14} /></span>
                      )}
                    </span>
                  </MenuItemButton>
                </MenuGroup>
              </Menu>
            )
          })}
        </>
      )}
      {failure !== undefined && (
        <span className="aaid-error-text" role="alert">{failure}</span>
      )}
    </span>
  )
}
