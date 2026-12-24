/**
 * Pure model/mode/thinking resolution shared by Host and Client so defaults,
 * per-provider memory, and per-model thinking effort stay consistent across
 * `session.get`, `applyDraftPicks`, `switchProvider`, `ensureBinding`, and
 * `ComposerControls`.
 *
 * @module all-agents-in-dsh/shared/model-selection
 */

import type { AaidModelView, AaidProviderView, AaidRememberedPickView } from './protocol.js'

/** Minimal provider shape required for selection resolution. */
export interface ModelSelectionProvider {
  readonly models: readonly AaidModelView[]
  readonly modes: readonly { readonly id: string }[]
  readonly defaultModeId?: string | null
}

/** Resolved validated defaults ready for a draft binding or UI preview. */
export interface ResolvedDraftDefaults {
  readonly modelId: string | null
  readonly modeId: string | null
  readonly thinkingOptionId: string | null
}

/**
 * Provider's declared default model: `isDefault === true`, else the first
 * non-legacy row, else `models[0]`.
 */
export function defaultModelOf(provider: Pick<AaidProviderView, 'models'> | undefined): AaidModelView | undefined {
  const models = provider?.models ?? []
  return models.find((model) => model.isDefault === true)
    ?? models.find((model) => model.legacy !== true)
    ?? models[0]
}

/**
 * Resolve the active model against the live catalog, falling back to the
 * provider default whenever the preferred id is absent or stale.
 */
export function resolveModelForProvider(
  provider: Pick<AaidProviderView, 'models'> | undefined,
  preferredModelId?: string | null,
): AaidModelView | undefined {
  if (provider === undefined) return undefined
  if (typeof preferredModelId === 'string' && preferredModelId.length > 0) {
    const matched = provider.models.find((model) => model.id === preferredModelId)
    if (matched !== undefined) return matched
  }
  return defaultModelOf(provider)
}

/**
 * Resolve a model's thinking effort against its advertised `thinkingOptions`.
 *
 * Distinguishes `undefined` (no preference recorded → catalog default) from
 * `null` (user explicitly chose the default option). Stale ids fall back to
 * `model.defaultThinkingOptionId ?? null`.
 */
export function resolveThinkingForModel(
  model: AaidModelView | undefined,
  preferredThinkingId?: string | null,
): string | null {
  const options = model?.thinkingOptions ?? []
  if (options.length === 0) return null
  if (preferredThinkingId === null) return null
  if (typeof preferredThinkingId === 'string' && preferredThinkingId.length > 0) {
    if (options.some((option) => option.id === preferredThinkingId)) return preferredThinkingId
  }
  const fallback = model?.defaultThinkingOptionId
  return typeof fallback === 'string' && options.some((option) => option.id === fallback) ? fallback : null
}

/** Validate a preferred mode id against the provider's modes list. */
export function resolveModeForProvider(
  provider: ModelSelectionProvider | undefined,
  preferredModeId?: string | null,
  fallbackModeId?: string | null,
): string | null {
  if (provider === undefined) return null
  const modes = provider.modes
  const has = (id: string | null | undefined): id is string =>
    typeof id === 'string' && id.length > 0 && modes.some((mode) => mode.id === id)
  if (has(preferredModeId)) return preferredModeId
  if (has(fallbackModeId)) return fallbackModeId
  if (has(provider.defaultModeId)) return provider.defaultModeId
  return modes[0]?.id ?? null
}

/**
 * Resolve validated `{ modelId, modeId, thinkingOptionId }` from a provider's
 * live catalog and its optional remembered pick.
 */
export function resolveDraftDefaults(input: {
  readonly provider: ModelSelectionProvider | undefined
  readonly remembered?: AaidRememberedPickView | null
  readonly fallbackModeId?: string | null
}): ResolvedDraftDefaults {
  const model = resolveModelForProvider(input.provider, input.remembered?.modelId)
  const modeId = resolveModeForProvider(input.provider, input.remembered?.modeId, input.fallbackModeId)
  let thinkingPref: string | null | undefined
  if (model !== undefined && input.remembered?.thinkingByModel !== undefined && Object.hasOwn(input.remembered.thinkingByModel, model.id)) {
    thinkingPref = input.remembered.thinkingByModel[model.id]
  } else if (model !== undefined && input.remembered?.modelId === model.id) {
    thinkingPref = input.remembered.thinkingOptionId
  } else {
    thinkingPref = undefined
  }
  return {
    modelId: model?.id ?? null,
    modeId,
    thinkingOptionId: resolveThinkingForModel(model, thinkingPref),
  }
}
