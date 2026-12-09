/**
 * View models of the model seat's menu — the pure half.
 *
 * Why separate from the component: this module decides *what the menu says* for
 * two very different sources (the external agent catalog, and the shipped model
 * directory every non-AAID conversation uses) and it must stay free of state so
 * the rules can be read and reasoned about in one place. The component owns the
 * open/pane/busy state and the writes; this module only turns a snapshot into
 * rows plus the actions those rows run.
 *
 * Two decisions worth stating:
 *
 * * **Panes, not submenus.** The primitive menu's nested card opens to the right
 *   of the parent row, which on a 390px-wide viewport runs off-screen when the
 *   composer chip sits near the right edge. Both branches therefore drill in
 *   place: the same list is re-filled with the next level and a back row, which
 *   is also what the shipped model chip does.
 * * **`selectedId` carries the check.** The primitive marks the row whose id
 *   equals `selectedId`, so each pane names the row that is *currently in use* —
 *   the running agent in the root pane, the running model inside an agent, the
 *   running level inside the effort pane. No row has to fake a check glyph, and
 *   a row that is not the current one cannot be mistaken for it.
 *
 * @module all-agents-in-dsh/client/seats/model-menu
 */

import type { ReactNode } from 'react'
import type { MenuEntry, MenuItem, MenuLabel } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AaidAgentView, AaidThinkingOptionView } from '../../shared/api.js'
import { Glyph } from '../icons.js'
import type { AaidSeatState } from './aaid-state.js'
import { SeatGlyph } from './glyphs.js'
import type { SeatTranslate } from './locales.js'
import type { NativeCatalogModel, NativeDirectoryState, NativeSelection } from './native.js'

/** Which level of the menu is showing. */
export type ModelPane =
  | { readonly kind: 'root' }
  | { readonly kind: 'agent'; readonly agentKind: string }
  | { readonly kind: 'thinking' }
  | { readonly kind: 'efforts'; readonly provider: string; readonly modelId: string; readonly modelName: string }

/** Root pane of both branches; also the pane every open starts from. */
export const ROOT_PANE: ModelPane = { kind: 'root' }

/** One row of a drilled level list (a thinking level or a native effort). */
interface LevelRow {
  /** Level id, or null for the source's default. */
  readonly id: string | null
  /** Display name. */
  readonly name: string
  /** Supporting sentence, when the source publishes one. */
  readonly description?: string
}

/** One rendered menu: rows, the marked row, the row actions and the chip text. */
export interface ModelMenuView {
  readonly items: readonly MenuEntry[]
  /** Row id the primitive marks as selected (the value in use). */
  readonly selectedId: string | undefined
  /** Row id → what picking it does. */
  readonly actions: ReadonlyMap<string, () => void>
  /** Chip text. */
  readonly triggerLabel: string
  /** Effort value shown beside the chip text, when the model has levels. */
  readonly triggerEffort: string | undefined
}

/**
 * Wrap arbitrary content as a non-interactive menu row.
 *
 * Why the cast: the primitive's heading entry (`{type:'label', text:string}`)
 * renders `text` as the row's children — its only use of the field — which is
 * exactly the slot these rows need (a pinned child slot, a failure notice, a
 * loading line). Its type predates that use, so the cast is confined here
 * instead of being repeated at every call site.
 *
 * @param id - stable row key.
 * @param content - the row body.
 * @returns a heading entry that renders `content`.
 */
function contentRow(id: string, content: ReactNode): MenuLabel {
  return { type: 'label', id, text: content as unknown as string }
}

/**
 * Pinned rows below the list: the `conversation.input.model.options` child.
 *
 * The child slot usually holds one shipped control (the Agent Teams switch). It
 * is rendered through the menu's footer so the card keeps its hairline and the
 * row stays visible while a long model list scrolls — the same placement the
 * shipped entry gives it.
 *
 * @param optionsRow - rendered child slot, or null when the slot has no occupant.
 * @returns the footer rows (empty when there is nothing to pin).
 */
export function optionsFooter(optionsRow: ReactNode): readonly MenuEntry[] {
  if (optionsRow === null || optionsRow === undefined) return []
  return [contentRow('options', optionsRow)]
}

/**
 * Row id of one agent.
 *
 * @param agentKind - Paseo provider id.
 * @returns the row id.
 */
function agentRowId(agentKind: string): string {
  return `agent|${agentKind}`
}

/**
 * Row id of one model inside its agent.
 *
 * @param agentKind - agent that serves the model.
 * @param modelId - model id.
 * @returns the row id.
 */
function modelRowId(agentKind: string, modelId: string): string {
  return `model|${agentKind}|${modelId}`
}

/**
 * Row id of one thinking level.
 *
 * @param optionId - level id, or null for the model's default.
 * @returns the row id.
 */
function thinkingRowId(optionId: string | null): string {
  return `thinking|${optionId ?? ''}`
}

/**
 * Row id of one model route of the shipped catalog.
 *
 * @param provider - provider route id.
 * @param modelId - model id.
 * @returns the row id.
 */
function routeRowId(provider: string, modelId: string): string {
  return `route|${provider}|${modelId}`
}

/**
 * Row id of one reasoning effort of a model route.
 *
 * @param provider - provider route id.
 * @param modelId - model id.
 * @param effortId - effort id, or null for the route's default.
 * @returns the row id.
 */
function effortRowId(provider: string, modelId: string, effortId: string | null): string {
  return `effort|${provider}|${modelId}|${effortId ?? ''}`
}

/**
 * Display name of one thinking level.
 *
 * @param options - levels of the current model.
 * @param optionId - selected level, or undefined/null for the default.
 * @param t - seat translator.
 * @returns the level's name, or the default caption.
 */
function levelName(
  options: readonly AaidThinkingOptionView[],
  optionId: string | undefined | null,
  t: SeatTranslate,
): string {
  if (optionId === undefined || optionId === null) return t('model.thinking.default')
  return options.find(option => option.id === optionId)?.name ?? optionId
}

/**
 * Display name of one native reasoning effort.
 *
 * @param model - catalog model, whose reasoning metadata carries the names.
 * @param effortId - selected effort, or undefined for the route default.
 * @param t - seat translator.
 * @returns the effort's name, or the default caption.
 */
function effortName(model: NativeCatalogModel | undefined, effortId: string | undefined, t: SeatTranslate): string {
  if (effortId === undefined) return t('model.thinking.default')
  return model?.reasoning?.efforts.find(effort => effort.id === effortId)?.name ?? effortId
}

/**
 * Why one agent row is not usable, if it is not.
 *
 * @param agent - catalog entry.
 * @param state - derived seat state.
 * @param t - seat translator.
 * @returns the short hint, or undefined for a usable row.
 */
function agentHint(agent: AaidAgentView, state: AaidSeatState, t: SeatTranslate): string | undefined {
  if (agent.status === 'loading') return t('model.hint.loading')
  if (agent.status === 'error') return t('model.hint.failed')
  if (agent.status === 'unavailable' || agent.models.length === 0) return t('model.hint.unavailable')
  // A started conversation owns its agent process; the Paseo daemon cannot swap
  // it, so another agent is not a choice, only a future conversation's choice.
  if (state.started && agent.kind !== state.agentKind) return t('model.hint.newSession')
  return undefined
}

/** Input of {@link buildAaidModelMenu}. */
export interface AaidModelMenuInput {
  /** Enabled catalog agents, in catalog order (not-ready ones render as hints). */
  readonly agents: readonly AaidAgentView[]
  /** Derived agent/model/level state of this Session. */
  readonly state: AaidSeatState
  /** Levels offered by the current model. */
  readonly thinking: readonly AaidThinkingOptionView[]
  /** Level that is in use; undefined/null means the model default. */
  readonly thinkingOptionId: string | undefined
  /** Which pane is showing. */
  readonly pane: ModelPane
  /** Seat translator. */
  readonly t: SeatTranslate
  /** Whether a write is in flight (rows refuse input). */
  readonly busy: boolean
  /** Last failure to render inside the menu. */
  readonly failure: string | null
  /** Drill into one agent's model list. */
  readonly onDrillAgent: (agentKind: string) => void
  /** Drill into the thinking levels. */
  readonly onDrillThinking: () => void
  /** Go back to the root pane. */
  readonly onBack: () => void
  /** Pick a model of one agent. */
  readonly onPickModel: (agentKind: string, modelId: string) => void
  /** Pick one thinking level (null = the model default). */
  readonly onPickThinking: (optionId: string | null) => void
}

/**
 * Build the AAID branch's menu.
 *
 * @param input - catalog, state, pane and callbacks.
 * @returns the rows, the marked row, the row actions and the chip text.
 */
export function buildAaidModelMenu(input: AaidModelMenuInput): ModelMenuView {
  const { agents, state, thinking, t, busy, failure, pane } = input
  const items: MenuEntry[] = []
  const actions = new Map<string, () => void>()
  if (failure !== null) {
    items.push(contentRow('failure', <span className="aaid-seat-menu-error">{failure}</span>))
  }

  let selectedId: string | undefined
  if (pane.kind === 'agent') {
    const agent = agents.find(candidate => candidate.kind === pane.agentKind)
    if (pane.agentKind === state.agentKind && state.modelId !== undefined) {
      selectedId = modelRowId(pane.agentKind, state.modelId)
    }
    actions.set('back', input.onBack)
    items.push(backRow('back', t))
    items.push({ type: 'label', id: 'agent-heading', text: agent?.label ?? pane.agentKind })
    if (agent === undefined || agent.models.length === 0) {
      items.push(contentRow('empty', <span className="aaid-seat-menu-hint">{t('model.state.empty')}</span>))
    } else {
      for (const model of agent.models) {
        const id = modelRowId(pane.agentKind, model.id)
        if (!busy) actions.set(id, () => { input.onPickModel(pane.agentKind, model.id) })
        items.push({
          id,
          disabled: busy,
          label: (
            <span className="aaid-seat-menu-row" data-aaid-model-row={`${pane.agentKind}|${model.id}`}>
              <span className="aaid-seat-menu-line">
                <span className="aaid-seat-menu-name">{model.name}</span>
                {model.legacy === true && <Tag tone="neutral" className="aaid-seat-menu-badge">{t('model.hint.legacy')}</Tag>}
              </span>
              {model.description === undefined
                ? null
                : <span className="aaid-seat-menu-hint">{model.description}</span>}
            </span>
          ),
        })
      }
    }
  } else if (pane.kind === 'thinking') {
    actions.set('back', input.onBack)
    items.push(backRow('back', t))
    items.push({ type: 'label', id: 'thinking-heading', text: t('model.section.thinking') })
    const current = input.thinkingOptionId ?? null
    selectedId = thinkingRowId(current)
    const levels: readonly LevelRow[] = [
      { id: null, name: t('model.thinking.default') },
      ...thinking.map((level): LevelRow => ({ id: level.id, name: level.name, description: level.description })),
    ]
    for (const level of levels) {
      const id = thinkingRowId(level.id)
      if (!busy) actions.set(id, () => { input.onPickThinking(level.id) })
      items.push({
        id,
        disabled: busy,
        label: (
          <span className="aaid-seat-menu-row" data-aaid-model-row={`thinking|${level.id ?? ''}`}>
            <span className="aaid-seat-menu-line">
              <span className="aaid-seat-menu-name">{level.name}</span>
            </span>
            {level.description === undefined
              ? null
              : <span className="aaid-seat-menu-hint">{level.description}</span>}
          </span>
        ),
      })
    }
  } else {
    if (agents.length === 0) {
      items.push(contentRow('loading', <span className="aaid-seat-menu-hint">{t('model.state.loading')}</span>))
    } else {
      items.push({ type: 'label', id: 'agents-heading', text: t('model.section.agent') })
    }
    if (state.agentKind !== undefined) selectedId = agentRowId(state.agentKind)
    for (const agent of agents) {
      const id = agentRowId(agent.kind)
      const hint = agentHint(agent, state, t)
      const usable = hint === undefined
      if (usable && !busy) actions.set(id, () => { input.onDrillAgent(agent.kind) })
      items.push({
        id,
        icon: <Glyph slot="agent" size={16} />,
        disabled: !usable || busy,
        label: (
          <span className="aaid-seat-menu-row" data-aaid-model-agent={agent.kind}>
            <span className="aaid-seat-menu-line">
              <span className="aaid-seat-menu-name">{agent.label}</span>
              {hint === undefined ? null : <span className="aaid-seat-menu-badge-text">{hint}</span>}
              {usable
                ? <span className="aaid-seat-menu-chevron" aria-hidden><SeatGlyph slot="chevronRight" size={12} /></span>
                : null}
            </span>
          </span>
        ),
      })
    }
    if (thinking.length > 0) {
      const id = 'thinking-cell'
      if (!busy) actions.set(id, input.onDrillThinking)
      items.push({
        id,
        disabled: busy,
        label: (
          <span className="aaid-seat-menu-row">
            <span className="aaid-seat-menu-line">
              <span className="aaid-seat-menu-name">{t('model.section.thinking')}</span>
              <span className="aaid-seat-menu-value">{levelName(thinking, input.thinkingOptionId, t)}</span>
              <span className="aaid-seat-menu-chevron" aria-hidden><SeatGlyph slot="chevronRight" size={12} /></span>
            </span>
          </span>
        ),
      })
    }
  }

  const agentLabel = state.agent?.label ?? state.agentKind ?? t('model.unknownAgent')
  const modelLabel = state.model?.name ?? state.modelId
  const triggerLabel = modelLabel === undefined
    ? `${agentLabel} · ${t('model.state.loading')}`
    : `${agentLabel} · ${modelLabel}`
  const triggerEffort = thinking.length === 0
    ? undefined
    : levelName(thinking, input.thinkingOptionId, t)
  return { items, selectedId, actions, triggerLabel, triggerEffort }
}

/** Input of {@link buildNativeModelMenu}. */
export interface NativeModelMenuInput {
  /** Snapshot of the shared model directory. */
  readonly native: NativeDirectoryState | undefined
  /** Which pane is showing. */
  readonly pane: ModelPane
  /** Seat translator. */
  readonly t: SeatTranslate
  /** Whether a selection is in flight. */
  readonly busy: boolean
  /** Last failure to render inside the menu. */
  readonly failure: string | null
  /** Go back to the root pane. */
  readonly onBack: () => void
  /** Pick one route + model + effort. */
  readonly onPick: (selection: NativeSelection) => void
  /** Drill into one model's reasoning efforts. */
  readonly onDrillEfforts: (row: { readonly provider: string; readonly modelId: string; readonly modelName: string }) => void
  /** Hand the conversation to the shipped `/model` picker. */
  readonly onMore: () => void
}

/**
 * Build the native branch's menu.
 *
 * This is the chip every **non-AAID** conversation sees, so it deliberately
 * mirrors the shipped entry's shape: provider groups as headings, one row per
 * model, the current model marked, reasoning levels one level deeper, and a
 * trailing way into the full picker for everything this lighter menu leaves out
 * (search, badges, the shipped card's own refinements).
 *
 * @param input - directory snapshot, pane and callbacks.
 * @returns the rows, the marked row, the row actions and the chip text.
 */
export function buildNativeModelMenu(input: NativeModelMenuInput): ModelMenuView {
  const { native, t, busy, failure, pane } = input
  const items: MenuEntry[] = []
  const actions = new Map<string, () => void>()
  if (failure !== null) {
    items.push(contentRow('failure', <span className="aaid-seat-menu-error">{failure}</span>))
  }

  const current = native?.current ?? null
  let selectedId: string | undefined
  if (pane.kind === 'efforts') {
    const group = native?.groups.find(candidate => candidate.id === pane.provider)
    const model = group?.models.find(candidate => candidate.id === pane.modelId)
    if (current !== null && current.provider === pane.provider && current.model === pane.modelId) {
      selectedId = effortRowId(pane.provider, pane.modelId, current.reasoningEffort ?? null)
    }
    actions.set('back', input.onBack)
    items.push(backRow('back', t))
    items.push({ type: 'label', id: 'model-heading', text: pane.modelName })
    const efforts: readonly LevelRow[] = [
      { id: null, name: t('model.thinking.default') },
      ...(model?.reasoning?.efforts ?? []).map((effort): LevelRow => ({
        id: effort.id,
        name: effort.name,
        description: effort.description,
      })),
    ]
    for (const effort of efforts) {
      const id = effortRowId(pane.provider, pane.modelId, effort.id)
      if (!busy) {
        actions.set(id, () => {
          input.onPick({
            provider: pane.provider,
            model: pane.modelId,
            ...(effort.id === null ? {} : { reasoningEffort: effort.id }),
          })
        })
      }
      items.push({
        id,
        disabled: busy,
        label: (
          <span className="aaid-seat-menu-row" data-aaid-model-row={`${pane.provider}|${pane.modelId}|${effort.id ?? ''}`}>
            <span className="aaid-seat-menu-line">
              <span className="aaid-seat-menu-name">{effort.name}</span>
            </span>
            {effort.description === undefined
              ? null
              : <span className="aaid-seat-menu-hint">{effort.description}</span>}
          </span>
        ),
      })
    }
  } else {
    if (native === undefined) {
      items.push(contentRow('no-directory', <span className="aaid-seat-menu-hint">{t('model.state.noDirectory')}</span>))
    } else if (native.groups.length === 0) {
      items.push(contentRow('empty', (
        <span className="aaid-seat-menu-hint">
          {native.status === 'loading' ? t('model.state.loading') : t('model.state.empty')}
        </span>
      )))
    } else {
      if (current !== null) selectedId = routeRowId(current.provider, current.model)
      for (const group of native.groups) {
        items.push({ type: 'label', id: `group|${group.id}`, text: group.name })
        for (const model of group.models) {
          const id = routeRowId(group.id, model.id)
          const hasEfforts = (model.reasoning?.efforts.length ?? 0) > 0
          if (!busy) {
            actions.set(id, () => {
              if (hasEfforts) {
                input.onDrillEfforts({ provider: group.id, modelId: model.id, modelName: model.name })
                return
              }
              input.onPick({ provider: group.id, model: model.id })
            })
          }
          const isCurrent = current !== null && current.provider === group.id && current.model === model.id
          const effort = isCurrent && hasEfforts ? effortName(model, current.reasoningEffort, t) : undefined
          items.push({
            id,
            disabled: busy,
            label: (
              <span className="aaid-seat-menu-row" data-aaid-model-row={`${group.id}|${model.id}`}>
                <span className="aaid-seat-menu-line">
                  <span className="aaid-seat-menu-name">{model.name}</span>
                  {effort === undefined ? null : <span className="aaid-seat-menu-value">{effort}</span>}
                  {hasEfforts
                    ? <span className="aaid-seat-menu-chevron" aria-hidden><SeatGlyph slot="chevronRight" size={12} /></span>
                    : null}
                </span>
                {model.description === undefined
                  ? null
                  : <span className="aaid-seat-menu-hint">{model.description}</span>}
              </span>
            ),
          })
        }
      }
      for (const failed of native.failures) {
        items.push(contentRow(`failure|${failed.id}`, (
          <span className="aaid-seat-menu-hint">{failed.name}: {failed.message}</span>
        )))
      }
    }
    actions.set('more', input.onMore)
    items.push({ type: 'separator', id: 'more-separator' })
    items.push({ id: 'more', label: t('model.more') })
  }

  const model = current === null || native === undefined
    ? undefined
    : native.groups.find(group => group.id === current.provider)?.models.find(candidate => candidate.id === current.model)
  const effort = current === null || model?.reasoning === undefined
    ? undefined
    : effortName(model, current.reasoningEffort, t)
  return {
    items,
    selectedId,
    actions,
    triggerLabel: nativeTriggerLabel(native, t),
    triggerEffort: effort,
  }
}

/**
 * Chip text of the native branch.
 *
 * @param native - directory snapshot.
 * @param t - seat translator.
 * @returns the current model's display name, or the state the chip is in.
 */
export function nativeTriggerLabel(native: NativeDirectoryState | undefined, t: SeatTranslate): string {
  if (native === undefined) return t('model.state.noDirectory')
  const current = native.current
  if (current === null) {
    return native.status === 'error' ? t('model.hint.failed') : t('model.state.loading')
  }
  const model = native.groups.find(group => group.id === current.provider)?.models.find(candidate => candidate.id === current.model)
  return model?.name ?? current.model
}

/**
 * One back row, shared by both branches and every drilled pane.
 *
 * @param id - row key (the caller registers the matching action).
 * @param t - seat translator.
 * @returns the row.
 */
function backRow(id: string, t: SeatTranslate): MenuItem {
  return {
    id,
    label: (
      <span className="aaid-seat-menu-row">
        <span className="aaid-seat-menu-line">
          <span className="aaid-seat-menu-back">{`‹ ${t('seat.back')}`}</span>
        </span>
      </span>
    ),
  }
}
