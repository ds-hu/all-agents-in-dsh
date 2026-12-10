/**
 * Composer agent/model + thinking chips (`conversation.input.right`).
 *
 * One chip names the bound agent and its model; its menu lists every
 * catalog provider (disabled unless enabled + `ready` with models) and,
 * below a separator, the selected provider's models. The second chip
 * picks the thinking level of the current model.
 *
 * Writes go through the Session store only (no fetching here):
 *
 * * started Session — `setModel` / `setThinking` act on the live agent;
 * * not started yet — there is no agent process to talk to, so the pick
 *   is recorded with `setDraftPicks` and applied when the Session binds.
 *
 * Once started the agent is locked: other providers' rows are disabled
 * and carry the `composer.hintStarted` hint, because the daemon cannot
 * swap a running agent. While the binding is creating or a turn is
 * running, every control is disabled. Failures render inline under the
 * chips (`composer.*Failed` with the store's message).
 *
 * @module all-agents-in-dsh/client/surfaces/composer-controls
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidModelView, AaidProviderView } from '../../shared/protocol.js'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidCatalogView } from '../store/global.js'
import type { AaidSessionStore } from '../store/session.js'
import { AgentIcon, ThinkingIcon } from '../ui/icons.js'
import { Chip, Menu, MenuHeading, MenuItem, MenuSeparator, Spinner } from '../ui/primitives.js'
import type { T } from './surface-types.js'

/** Props of {@link ComposerControls}. */
export interface ComposerControlsProps {
  /** Per-Session read model + action wrappers for this Session. */
  readonly store: AaidSessionStore
  /** Provider catalog (agents/models) from the global store. */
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
 * First model a provider pick commits (skipping legacy rows when possible).
 *
 * @param provider - catalog provider row.
 * @returns the first usable model, or undefined when the provider has none.
 */
function firstModel(provider: AaidProviderView): AaidModelView | undefined {
  return provider.models.find((model) => !model.legacy) ?? provider.models[0]
}

/**
 * Render the agent/model chip and the thinking chip for the composer.
 *
 * @param props - Session store, catalog and translator.
 * @returns the two chips in one fragment, or a spinner before the first view.
 */
export function ComposerControls({ store, catalog, t }: ComposerControlsProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const view = state.view
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [agentOpen, setAgentOpen] = useState(false)
  const [thinkingOpen, setThinkingOpen] = useState(false)

  const providers = catalog.providers
  const boundProviderId = view?.binding?.providerId ?? view?.draft?.providerId
  const selectedProvider =
    providers.find((provider) => provider.id === boundProviderId) ??
    providers.find((provider) => provider.enabled && provider.status === 'ready') ??
    providers[0]
  const started = view?.started ?? false
  const currentModelId = view?.currentModel || view?.binding?.modelId || view?.draft?.modelId || ''
  const currentModel = selectedProvider?.models.find((model) => model.id === currentModelId)
  const agentLabel = selectedProvider?.label ?? boundProviderId ?? t('composer.agent')
  const modelLabel = currentModel?.name ?? (currentModelId.length > 0 ? currentModelId : t('composer.model'))
  const thinkingOptions =
    view !== undefined && view.thinkingOptions.length > 0
      ? view.thinkingOptions
      : currentModel?.thinkingOptions ?? []
  const currentThinkingId =
    view?.currentThinkingOptionId ?? view?.binding?.thinkingOptionId ?? view?.draft?.thinkingOptionId ?? null
  const currentThinkingName =
    thinkingOptions.find((option) => option.id === currentThinkingId)?.name ??
    (currentThinkingId === null || currentThinkingId === undefined ? t('composer.thinkingDefault') : currentThinkingId)
  const locked =
    view !== undefined &&
    (view.bindingState === 'creating' || isTurnActive(view.turnState))
  const disabledAll = locked || busy || view === undefined

  // A lock that engages while a menu is open (turn starts elsewhere) must
  // not leave the menu floating over a disabled trigger.
  useEffect(() => {
    if (view !== undefined && (view.bindingState === 'creating' || isTurnActive(view.turnState))) {
      setAgentOpen(false)
      setThinkingOpen(false)
    }
  }, [view])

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
    // the chips appear with the first `session.get` reply.
    return (
      <span data-aaid-composer-loading>
        <Spinner label={t('state.loading')} />
      </span>
    )
  }

  const lockTitle = locked ? t('composer.locked') : started ? t('composer.hintStarted') : undefined

  return (
    <span
      data-aaid-composer-controls
      data-aaid-provider={selectedProvider?.id ?? ''}
      data-aaid-model={currentModelId}
      style={{ display: 'contents' }}
    >
      <Menu
        placement="top-end"
        open={agentOpen}
        onOpenChange={setAgentOpen}
        trigger={(
          <Chip
            label={agentLabel}
            value={modelLabel}
            icon={<AgentIcon width={16} height={16} />}
            open={agentOpen}
            disabled={disabledAll}
            title={lockTitle}
            aria-label={t('composer.modelSeat', { name: `${agentLabel} · ${modelLabel}` })}
          />
        )}
      >
        <MenuHeading>{t('composer.agent')}</MenuHeading>
        {providers.length === 0 && (
          <MenuItem disabled label={t('composer.hintUnavailable')} />
        )}
        {providers.map((provider) => {
          const otherStarted = started && provider.id !== selectedProvider?.id
          const usable = provider.enabled && provider.status === 'ready' && provider.models.length > 0
          const hint = otherStarted
            ? t('composer.hintStarted')
            : !provider.enabled || provider.status !== 'ready'
              ? provider.error ?? t('composer.hintUnavailable')
              : provider.models.length === 0
                ? t('composer.emptyModels')
                : provider.description
          return (
            <span key={provider.id} data-aaid-provider-option={provider.id} style={{ display: 'contents' }}>
              <MenuItem
                label={provider.label}
                hint={hint}
                checked={provider.id === selectedProvider?.id}
                disabled={disabledAll || !usable || otherStarted}
                onSelect={() => { pickProvider(provider) }}
              />
            </span>
          )
        })}
        <MenuSeparator />
        <MenuHeading>{t('composer.model')}</MenuHeading>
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
        {started && (
          <MenuItem disabled label={t('composer.hintStarted')} />
        )}
      </Menu>
      {thinkingOptions.length > 0 && (
        <Menu
          placement="top-end"
          open={thinkingOpen}
          onOpenChange={setThinkingOpen}
          trigger={(
            <Chip
              label={t('composer.thinking')}
              value={currentThinkingName}
              icon={<ThinkingIcon width={16} height={16} />}
              open={thinkingOpen}
              disabled={disabledAll}
              title={lockTitle}
            />
          )}
        >
          <MenuHeading>{t('composer.thinking')}</MenuHeading>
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
        </Menu>
      )}
      {(busy || state.phase === 'loading') && <Spinner label={t('state.loading')} />}
      {failure !== undefined && (
        <span className="aaid-error-text" role="alert">{failure}</span>
      )}
    </span>
  )
}
