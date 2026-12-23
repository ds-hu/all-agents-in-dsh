/**
 * Composer agent/model + thinking trigger (`conversation.input.right`).
 *
 * One native 28px trigger names the bound agent (original brand mark,
 * ellipsised model, thinking caption, chevron). Its menu is a compact
 * drill-in: root rows `模型 -> …`, `思考强度 -> …`, `智能体 -> …` swap the
 * same panel to a section with a back row. Once the Session has started the
 * agent is locked by the daemon, so the agent row and every other provider
 * are not rendered at all — only model and thinking remain pickable.
 *
 * Writes go through the Session store only (no fetching here):
 *
 * * started Session — `setModel` / `setThinking` act on the live agent;
 * * not started yet — there is no agent process to talk to, so the pick
 *   is recorded with `setDraftPicks` and applied when the Session binds.
 *
 * While the binding is creating or a turn is running, the trigger is
 * disabled. Failures render inline under the trigger (`composer.*Failed`
 * with the store's message).
 *
 * @module all-agents-in-dsh/client/surfaces/composer-controls
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidModelView, AaidProviderView } from '../../shared/protocol.js'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidCatalogView } from '../store/global.js'
import type { AaidSessionStore } from '../store/session.js'
import { AgentMark } from '../ui/agent-icon.js'
import { ChevronDownIcon, ChevronLeftIcon } from '../ui/icons.js'
import { Menu, MenuItem, MenuValueRow, Spinner } from '../ui/primitives.js'
import type { T } from './surface-types.js'

/** Props of {@link ComposerControls}. */
export interface ComposerControlsProps {
  /** Per-Session read model + action wrappers for this Session. */
  readonly store: AaidSessionStore
  /** Provider catalog (agents/models) from the global store. */
  readonly catalog: AaidCatalogView
  /** Owner lock flag from `conversation.input.model`. */
  readonly locked?: boolean
  /** Namespace translator (`aaid`). */
  readonly t: T
}

/** Minimal shape of a store write reply this surface handles. */
interface WriteOutcome {
  readonly ok: boolean
  readonly error?: string
}

/** Drill-in section currently swapped into the composer menu panel. */
type MenuSection = 'root' | 'model' | 'thinking' | 'agent'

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
 * First model a provider pick commits (skipping legacy rows when possible).
 *
 * @param provider - catalog provider row.
 * @returns the first usable model, or undefined when the provider has none.
 */
function firstModel(provider: AaidProviderView): AaidModelView | undefined {
  return provider.models.find((model) => !model.legacy) ?? provider.models[0]
}

/**
 * Render the composer agent/model/thinking trigger for the composer.
 *
 * @param props - Session store, catalog and translator.
 * @returns the trigger in one fragment, or a spinner before the first view.
 */
export function ComposerControls({ store, catalog, locked: ownerLocked = false, t }: ComposerControlsProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const view = state.view
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [section, setSection] = useState<MenuSection>('root')
  const panelRef = useRef<HTMLDivElement>(null)

  const providers = catalog.providers
  const boundProviderId = view?.binding?.providerId ?? view?.draft?.providerId
  const boundProvider = providers.find((provider) => provider.id === boundProviderId)
  const selectedProvider =
    boundProvider ??
    providers.find((provider) => provider.enabled && provider.status === 'ready') ??
    providers[0]
  // Trigger identity resolves from the bound provider first, so a catalog
  // reshuffle can never show another provider's brand on this Session.
  const triggerProvider = boundProvider ?? selectedProvider
  const started = view?.started ?? false
  const currentModelId = view?.currentModel || view?.binding?.modelId || view?.draft?.modelId || ''
  const currentModel = selectedProvider?.models.find((model) => model.id === currentModelId)
  const agentLabel = selectedProvider?.label ?? boundProviderId ?? t('composer.agent')
  const modelLabel = currentModel?.name ?? (currentModelId.length > 0 ? currentModelId : t('composer.model'))
  const thinkingOptions =
    view !== undefined && view.thinkingOptions.length > 0
      ? view.thinkingOptions
      : currentModel?.thinkingOptions ?? []
  const hasThinking = thinkingOptions.length > 0
  const currentThinkingId =
    view?.currentThinkingOptionId ?? view?.binding?.thinkingOptionId ?? view?.draft?.thinkingOptionId ?? null
  const currentThinkingName =
    thinkingOptions.find((option) => option.id === currentThinkingId)?.name ??
    (currentThinkingId === null || currentThinkingId === undefined ? t('composer.thinkingDefault') : currentThinkingId)
  const locked =
    ownerLocked ||
    (view !== undefined &&
      (view.bindingState === 'creating' || isTurnActive(view.turnState)))
  const disabledAll = locked || busy || view === undefined

  // A lock that engages while the menu is open (turn starts elsewhere) must
  // not leave the menu floating over a disabled trigger. Starting also
  // removes the agent section, so a drilled-in agent section closes too.
  useEffect(() => {
    if (ownerLocked || (view !== undefined && (view.bindingState === 'creating' || isTurnActive(view.turnState)))) {
      setOpen(false)
      setSection('root')
    }
  }, [ownerLocked, view])

  useEffect(() => {
    if (started && section === 'agent') {
      setSection('root')
    }
  }, [started, section])

  // Closing the panel always returns the drill-in to the root rows.
  useEffect(() => {
    if (!open) setSection('root')
  }, [open])

  /** Swap the panel to a section and land focus on its back row. */
  const drillTo = (next: MenuSection): void => {
    setSection(next)
    requestAnimationFrame(() => {
      panelRef.current?.querySelector<HTMLElement>('[data-aaid-menu-back] [role="menuitem"]')?.focus()
    })
  }

  /**
   * Run one store write, keeping its failure where the pick happened.
   *
   * @param task - store action; @param failureText - inline error builder.
   */
  const runWrite = (task: () => Promise<WriteOutcome>, failureText: (message: string) => string): void => {
    setBusy(true)
    setFailure(undefined)
    void task().then(
      (response) => {
        if (!response.ok) setFailure(failureText(response.error ?? ''))
      },
      (cause: unknown) => { setFailure(failureText(messageOf(cause))) },
    ).finally(() => { setBusy(false) })
  }

  /** Pick one provider (draft picks pre-start; started = bound provider only). */

  const pickProvider = (provider: AaidProviderView): void => {
    const model = firstModel(provider)
    if (model === undefined || view === undefined) return
    if (started) {
      if (provider.id !== selectedProvider?.id) return
      runWrite(
        () => store.setModel(model.id, model.defaultThinkingOptionId),
        (message) => t('composer.modelFailed', { message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({
        providerId: provider.id,
        modelId: model.id,
        thinkingOptionId: model.defaultThinkingOptionId ?? null,
      }),
      (message) => t('composer.agentFailed', { message }),
    )
  }

  /** Pick one model of the selected provider (with its catalog default thinking). */

  const pickModel = (model: AaidModelView): void => {
    if (view === undefined || selectedProvider === undefined) return
    if (started) {
      runWrite(
        () => store.setModel(model.id, model.defaultThinkingOptionId),
        (message) => t('composer.modelFailed', { message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({
        providerId: selectedProvider.id,
        modelId: model.id,
        thinkingOptionId: model.defaultThinkingOptionId ?? null,
      }),
      (message) => t('composer.modelFailed', { message }),
    )
  }

  /**
   * Pick one thinking level (`null` = the model's default).
   *
   * @param optionId - thinking option id, or null for the default.
   */
  const pickThinking = (optionId: string | null): void => {
    if (view === undefined || selectedProvider === undefined) return
    if (started) {
      runWrite(
        () => store.setThinking(optionId),
        (message) => t('composer.failed', { message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({ providerId: selectedProvider.id, thinkingOptionId: optionId }),
      (message) => t('composer.failed', { message }),
    )
  }

  if (view === undefined) {
    // No view yet: nothing honest to name. The spinner carries the state;
    // the trigger appears with the first `session.get` reply.
    return (
      <span data-aaid-composer-loading>
        <Spinner label={t('state.loading')} />
      </span>
    )
  }

  const lockTitle = locked ? t('composer.locked') : started ? t('composer.agentLocked') : undefined

  const backRow = (title: string): ReactNode => (
    <span data-aaid-menu-back style={{ display: 'contents' }}>
      <MenuItem closeOnSelect={false} onSelect={() => { drillTo('root') }} className="aaid-menu-back-row" title={t('composer.menuBack')}>
        <span className="aaid-menu-item-icon" aria-hidden="true"><ChevronLeftIcon width={14} height={14} /></span>
        <span className="aaid-menu-item-body">
          <span className="aaid-menu-item-title">{title}</span>
        </span>
      </MenuItem>
    </span>
  )

  const modelSection = (
    <>
      {backRow(t('composer.model'))}
      {(selectedProvider?.models ?? []).length === 0 && (
        <MenuItem disabled label={t('composer.emptyModels')} />
      )}
      {(selectedProvider?.models ?? []).map((model) => (
        <span key={model.id} data-aaid-model-option={model.id} style={{ display: 'contents' }}>
          <MenuItem
            label={model.name}
            hint={model.description}
            checked={model.id === currentModelId}
            disabled={disabledAll || selectedProvider?.status !== 'ready'}
            onSelect={() => { pickModel(model) }}
          />
        </span>
      ))}
    </>
  )

  const thinkingSection = (
    <>
      {backRow(t('composer.thinking'))}
      <MenuItem
        label={t('composer.thinkingDefault')}
        checked={currentThinkingId === null}
        disabled={disabledAll}
        onSelect={() => { pickThinking(null) }}
      />
      {thinkingOptions.map((option) => (
        <span key={option.id} data-aaid-thinking-option={option.id} style={{ display: 'contents' }}>
          <MenuItem
            label={option.name}
            hint={option.description}
            checked={option.id === currentThinkingId}
            disabled={disabledAll}
            onSelect={() => { pickThinking(option.id) }}
          />
        </span>
      ))}
    </>
  )

  const readyProviders = providers.filter((provider) => provider.enabled && provider.status === 'ready' && provider.models.length > 0)
  const unavailableProviders = providers.filter((provider) => !(provider.enabled && provider.status === 'ready' && provider.models.length > 0))
  const orderedProviders = [...readyProviders, ...unavailableProviders]

  const agentSection = started ? null : (
    <>
      {backRow(t('composer.agentPick', { count: readyProviders.length }))}
      {providers.length === 0 && (
        <MenuItem disabled label={t('composer.hintUnavailable')} />
      )}
      {orderedProviders.map((provider) => {
        const usable = provider.enabled && provider.status === 'ready' && provider.models.length > 0
        const hint = !provider.enabled || provider.status !== 'ready'
          ? provider.error ?? t('composer.hintUnavailable')
          : provider.models.length === 0
            ? t('composer.emptyModels')
            : provider.description
        return (
          <span key={provider.id} data-aaid-provider-option={provider.id} style={{ display: 'contents' }}>
            <MenuItem
              label={provider.label}
              hint={hint}
              icon={<AgentMark provider={provider} size={16} />}
              checked={provider.id === selectedProvider?.id}
              disabled={disabledAll || !usable}
              onSelect={() => { pickProvider(provider) }}
            />
          </span>
        )
      })}
    </>
  )

  const rootSection = (
    <>
      <MenuValueRow label={t('composer.model')} value={modelLabel} onSelect={() => { drillTo('model') }} />
      {hasThinking && (
        <MenuValueRow label={t('composer.thinking')} value={currentThinkingName} onSelect={() => { drillTo('thinking') }} />
      )}
      {!started && (
        <MenuValueRow label={t('composer.agent')} value={agentLabel} onSelect={() => { drillTo('agent') }} />
      )}
    </>
  )

  return (
    <span
      data-aaid-composer-controls
      data-aaid-provider={selectedProvider?.id ?? ''}
      data-aaid-model={currentModelId}
      data-aaid-thinking={currentThinkingId ?? ''}
      data-aaid-started={started ? 'true' : 'false'}
      style={{ display: 'contents' }}
    >
      <Menu
        placement="top-end"
        open={open}
        onOpenChange={setOpen}
        panelRef={panelRef}
        trigger={(
          <button
            type="button"
            className="aaid-chip aaid-composer-trigger"
            data-aaid-composer-trigger
            disabled={disabledAll}
            title={lockTitle}
            aria-label={t('composer.agentSeat', { name: hasThinking ? `${agentLabel} · ${modelLabel} · ${t('composer.thinking')}: ${currentThinkingName}` : `${agentLabel} · ${modelLabel}` })}
          >
            <span className="aaid-chip-icon">
              <AgentMark provider={triggerProvider} size={16} />
            </span>
            <span className="aaid-label aaid-composer-agent-name">{agentLabel}</span>
            <span className="aaid-composer-trigger-model">{modelLabel}</span>
            {hasThinking && (
              <span className="aaid-composer-thinking-caption">{currentThinkingName}</span>
            )}
            <span className="aaid-chip-chevron" data-aaid-open={open ? 'true' : 'false'}>
              <ChevronDownIcon width={12} height={12} />
            </span>
          </button>
        )}
      >
        {/* The panel carries the active section hook; sections swap in place. */}
        <span data-aaid-menu-section={section} style={{ display: 'contents' }}>
          {section === 'root' && rootSection}
          {section === 'model' && modelSection}
          {section === 'thinking' && thinkingSection}
          {section === 'agent' && agentSection}
        </span>
      </Menu>
      {(busy || state.phase === 'loading') && <Spinner label={t('state.loading')} />}
      {failure !== undefined && (
        <span className="aaid-error-text" role="alert">{failure}</span>
      )}
    </span>
  )
}
