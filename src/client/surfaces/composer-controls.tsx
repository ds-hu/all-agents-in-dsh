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

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidModelView, AaidProviderView } from '../../shared/protocol.js'
import { resolveDraftDefaults, resolveModelForProvider, resolveThinkingForModel } from '../../shared/model-selection.js'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidCatalogView } from '../store/global.js'
import type { AaidSessionStore } from '../store/session.js'
import { AgentMark } from '../ui/agent-icon.js'
import {
  Input,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  Menu,
  MenuItemButton,
} from '../ui/dsh-ui.js'
import { ResumeSession } from './resume-session.js'
import { Spinner } from '../ui/primitives.js'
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

  const [resume, setResume] = useState(false)
  const [query, setQuery] = useState('')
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
  const explicitModelId = view?.currentModel || view?.binding?.modelId || view?.draft?.modelId || ''
  const rememberedForSelected = selectedProvider !== undefined ? view?.rememberedByProvider?.[selectedProvider.id] : undefined
  const currentModel = resolveModelForProvider(
    selectedProvider,
    explicitModelId.length > 0 ? explicitModelId : rememberedForSelected?.modelId,
  )
  const currentModelId = currentModel?.id ?? explicitModelId
  const agentLabel = selectedProvider?.label ?? boundProviderId ?? t('composer.agent')
  const modelLabel = currentModel?.name ?? (currentModelId.length > 0 ? currentModelId : t('composer.model'))
  const thinkingOptions =
    currentModel?.thinkingOptions !== undefined && currentModel.thinkingOptions.length > 0
      ? currentModel.thinkingOptions
      : view?.thinkingOptions ?? []
  const hasThinking = thinkingOptions.length > 0
  const explicitThinking =
    view?.currentThinkingOptionId !== undefined
      ? view.currentThinkingOptionId
      : view?.binding?.thinkingOptionId !== undefined
        ? view.binding.thinkingOptionId
        : view?.draft?.thinkingOptionId !== undefined
          ? view.draft.thinkingOptionId
          : undefined
  const rememberedThinking =
    currentModel !== undefined && rememberedForSelected?.thinkingByModel !== undefined && Object.hasOwn(rememberedForSelected.thinkingByModel, currentModel.id)
      ? rememberedForSelected.thinkingByModel[currentModel.id]
      : undefined
  const currentThinkingId = currentModel !== undefined
    ? resolveThinkingForModel(currentModel, explicitThinking !== undefined ? explicitThinking : rememberedThinking)
    : explicitThinking ?? null
  const currentThinkingName =
    thinkingOptions.find((option) => option.id === currentThinkingId)?.name ??
    (currentThinkingId === null || currentThinkingId === undefined ? t('composer.thinkingDefault') : currentThinkingId)
  const locked =
    ownerLocked ||
    (view !== undefined &&
      (view.bindingState === 'creating' || !!view.handoff || isTurnActive(view.turnState)))
  const disabledAll = locked || busy || view === undefined

  // A lock that engages while the menu is open (turn starts elsewhere) must
  // not leave the menu floating over a disabled trigger. Starting also
  // removes the agent section, so a drilled-in agent section closes too.
  useEffect(() => {
    if (ownerLocked || (view !== undefined && (view.bindingState === 'creating' || !!view.handoff || isTurnActive(view.turnState)))) {
      setOpen(false)
      setResume(false)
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
    setQuery('')
    setSection(next)
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-aaid-menu-section] [data-aaid-menu-back] [role="menuitem"]')?.focus()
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

  /** Pick one provider, restoring its last-used model/mode/thinking when still valid. */

  const pickProvider = (provider: AaidProviderView): void => {
    if (view === undefined) return
    const resolved = resolveDraftDefaults({
      provider,
      remembered: view.rememberedByProvider?.[provider.id] ?? null,
    })
    if (resolved.modelId === null) return
    if (started) {
      if (provider.id !== selectedProvider?.id) return
      runWrite(
        () => store.setModel(resolved.modelId!, resolved.thinkingOptionId),
        (message) => t('composer.modelFailed', { message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({
        providerId: provider.id,
        modelId: resolved.modelId!,
        modeId: resolved.modeId,
        thinkingOptionId: resolved.thinkingOptionId,
      }),
      (message) => t('composer.agentFailed', { message }),
    )
  }

  /** Pick one model of the selected provider, restoring its remembered thinking effort if any. */

  const pickModel = (model: AaidModelView): void => {
    if (view === undefined || selectedProvider === undefined) return
    const remembered = view.rememberedByProvider?.[selectedProvider.id]
    const preferredThinking =
      remembered?.thinkingByModel !== undefined && Object.hasOwn(remembered.thinkingByModel, model.id)
        ? remembered.thinkingByModel[model.id]
        : undefined
    const thinkingOptionId = resolveThinkingForModel(model, preferredThinking)
    if (started) {
      runWrite(
        () => store.setModel(model.id, thinkingOptionId),
        (message) => t('composer.modelFailed', { message }),
      )
      return
    }
    runWrite(
      () => store.setDraftPicks({
        providerId: selectedProvider.id,
        modelId: model.id,
        thinkingOptionId,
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
      <MenuItemButton
        icon={<IconChevronLeftOutlineRegular size={14} />}
        onSelect={() => { drillTo('root') }}
      >
        <span className="aaid-menu-back-row">
          <span className="aaid-menu-item-title">{title}</span>
        </span>
      </MenuItemButton>
    </span>
  )

  const checkMark = (selected: boolean): ReactNode =>
    selected ? <span className="aaid-menu-item-check"><IconCheckOutlineRegular size={14} /></span> : null

  const valueRow = (label: string, value: string, target: MenuSection): ReactNode => (
    <MenuItemButton onSelect={() => { drillTo(target) }}>
      <span className="aaid-menu-value-row">
        <span className="aaid-menu-item-body">
          <span className="aaid-menu-item-title">{label}</span>
        </span>
        <span className="aaid-menu-value">{value}</span>
        <span className="aaid-menu-value-chevron" aria-hidden="true">
          <IconChevronRightOutlineRegular size={14} />
        </span>
      </span>
    </MenuItemButton>
  )

  const match = (...fields: (string | undefined)[]): boolean =>
    fields.some(field => field?.toLowerCase().includes(query.trim().toLowerCase()))
  const models = (selectedProvider?.models ?? []).filter(model => match(model.name, model.id, model.description))
  const search = (count: number): ReactNode => count < 6 ? null : (
    <span className="aaid-picker-search" onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) event.stopPropagation()
    }}>
      <Input type="search" aria-label={t('composer.search')} placeholder={t('composer.search')}
        value={query} onChange={event => setQuery(event.target.value)} />
    </span>
  )
  const modelSection = (
    <>
      {backRow(t('composer.model'))}
      {search(selectedProvider?.models.length ?? 0)}
      {models.length === 0 && (
        <MenuItemButton disabled onSelect={() => undefined}>
          <span className="aaid-menu-item-title">{t(query ? 'composer.noMatch' : 'composer.emptyModels')}</span>
        </MenuItemButton>
      )}
      {models.map((model) => (
        <span key={model.id} data-aaid-model-option={model.id} style={{ display: 'contents' }}>
          <MenuItemButton
            disabled={disabledAll || selectedProvider?.status !== 'ready'}
            onSelect={() => { setOpen(false); pickModel(model) }}
          >
            <span className="aaid-menu-row-content">
              <span className="aaid-menu-item-body">
                <span className="aaid-menu-item-title">{model.name}</span>
                {model.description !== undefined && (
                  <span className="aaid-menu-item-hint">{model.description}</span>
                )}
              </span>
              {checkMark(model.id === currentModelId)}
            </span>
          </MenuItemButton>
        </span>
      ))}
    </>
  )

  const thinkingSection = (
    <>
      {backRow(t('composer.thinking'))}
      <MenuItemButton
        disabled={disabledAll}
        onSelect={() => { setOpen(false); pickThinking(null) }}
      >
        <span className="aaid-menu-row-content">
          <span className="aaid-menu-item-body">
            <span className="aaid-menu-item-title">{t('composer.thinkingDefault')}</span>
          </span>
          {checkMark(currentThinkingId === null)}
        </span>
      </MenuItemButton>
      {thinkingOptions.map((option) => (
        <span key={option.id} data-aaid-thinking-option={option.id} style={{ display: 'contents' }}>
          <MenuItemButton
            disabled={disabledAll}
            onSelect={() => { setOpen(false); pickThinking(option.id) }}
          >
            <span className="aaid-menu-row-content">
              <span className="aaid-menu-item-body">
                <span className="aaid-menu-item-title">{option.name}</span>
                {option.description !== undefined && (
                  <span className="aaid-menu-item-hint">{option.description}</span>
                )}
              </span>
              {checkMark(option.id === currentThinkingId)}
            </span>
          </MenuItemButton>
        </span>
      ))}
    </>
  )

  const readyProviders = providers.filter((provider) => provider.enabled && provider.status === 'ready' && provider.models.length > 0)
  const unavailableProviders = providers.filter((provider) => !(provider.enabled && provider.status === 'ready' && provider.models.length > 0))
  const orderedProviders = [...readyProviders, ...unavailableProviders].filter(p => match(p.label, p.id, p.description))

  const agentSection = started ? null : (
    <>
      {backRow(t('composer.agentPick', { count: readyProviders.length }))}
      {search(providers.length)}
      {orderedProviders.length === 0 && (
        <MenuItemButton disabled onSelect={() => undefined}>
          <span className="aaid-menu-item-title">{t(query ? 'composer.noMatch' : 'composer.hintUnavailable')}</span>
        </MenuItemButton>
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
            <MenuItemButton
              icon={<AgentMark provider={provider} size={16} />}
              disabled={disabledAll || !usable}
              onSelect={() => { setOpen(false); pickProvider(provider) }}
            >
              <span className="aaid-menu-row-content">
                <span className="aaid-menu-item-body">
                  <span className="aaid-menu-item-title">{provider.label}</span>
                  {hint !== undefined && (
                    <span className="aaid-menu-item-hint">{hint}</span>
                  )}
                </span>
                {checkMark(provider.id === selectedProvider?.id)}
              </span>
            </MenuItemButton>
          </span>
        )
      })}
    </>
  )

  const rootSection = (
    <>
      {valueRow(t('composer.model'), modelLabel, 'model')}
      {hasThinking && valueRow(t('composer.thinking'), currentThinkingName, 'thinking')}
      {!started && valueRow(t('composer.agent'), agentLabel, 'agent')}
      {!started && view.canImport !== false && selectedProvider?.enabled && selectedProvider.status === 'ready' && (
        <MenuItemButton onSelect={() => { setOpen(false); setResume(true) }}>
          <span data-aaid-resume-open>{t('resume.title', { agent: agentLabel })}</span>
        </MenuItemButton>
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
        portal
        side="top"
        align="end"
        autoFocus
        open={open}
        onClose={() => { setOpen(false) }}
        anchor={(
          <button
            type="button"
            className="aaid-chip aaid-composer-trigger"
            data-aaid-composer-trigger
            disabled={disabledAll}
            title={lockTitle}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={t('composer.agentSeat', { name: hasThinking ? `${agentLabel} · ${modelLabel} · ${t('composer.thinking')}: ${currentThinkingName}` : `${agentLabel} · ${modelLabel}` })}
            onClick={() => { setOpen(!open) }}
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
              <IconChevronDownOutlineRegular size={12} />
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
      {resume && !started && selectedProvider && (
        <ResumeSession key={selectedProvider.id} provider={selectedProvider} store={store} t={t} close={() => setResume(false)} />
      )}
      {(busy || state.phase === 'loading') && <Spinner label={t('state.loading')} />}
      {failure !== undefined && (
        <span className="aaid-error-text" role="alert">{failure}</span>
      )}
    </span>
  )
}
