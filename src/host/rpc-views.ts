/**
 * Pure read-model builders shared by the RPC dispatcher and the SSE frame
 * writer. Keeping them out of the service module makes the wire vocabulary
 * testable without a live daemon and stops the coordinator from growing a
 * second presentation layer.
 *
 * @module all-agents-in-dsh/host/rpc-views
 */
import type {
  AaidControlView, AaidProviderView, AaidQueueRowView, AaidRememberedPickView, AaidSessionView, AaidTodoRowView,
} from '../shared/protocol.js'
import { resolveModelForProvider } from '../shared/model-selection.js'
import type { PaseoCatalogProviderView, PaseoCatalogSnapshot } from './paseo/catalog.js'
import type { PaseoQueueItem } from './paseo/normalizer.js'
import type { PersistedSessionBinding } from './store/bindings.js'

/** Map one catalog provider to its wire view (rewind flags from capabilities). */
export function providerViewOf(p: PaseoCatalogProviderView): AaidProviderView {
  return {
    id: p.kind, label: p.label, ...(p.description === undefined ? {} : { description: p.description }),
    enabled: p.enabled, status: p.status, ...(p.error === undefined ? {} : { error: p.error }),
    ...(p.docsUrl === undefined ? {} : { docsUrl: p.docsUrl }),
    models: p.models, modes: p.modes, ...(p.defaultModeId === undefined ? {} : { defaultModeId: p.defaultModeId }),
    ...(p.iconSvg === undefined ? {} : { iconSvg: p.iconSvg }),
    supportsRewindConversation: p.capabilities.supportsRewindConversation,
    supportsRewindFiles: p.capabilities.supportsRewindFiles,
    supportsRewindBoth: p.capabilities.supportsRewindBoth,
  }
}

/** `catalog.get` / SSE `catalog` payload from a catalog snapshot. */
export function catalogPayloadOf(snapshot: PaseoCatalogSnapshot): { providers: readonly AaidProviderView[]; refreshedAt?: number } {
  return { providers: snapshot.providers.map(providerViewOf), ...(snapshot.refreshedAt === undefined ? {} : { refreshedAt: snapshot.refreshedAt }) }
}

/** Map one daemon queue item to its wire row. */
export function queueRowOf(item: PaseoQueueItem): AaidQueueRowView {
  return { id: item.id, seq: item.seq, text: item.text, sender: item.sender, ...(item.senderLabel === undefined ? {} : { senderLabel: item.senderLabel }), held: item.held, state: item.state }
}

/** Whether provider capabilities directly support one rewind scope (never fakes `both` or implies sub-scopes). */
export function rewindAllowed(caps: PaseoCatalogProviderView['capabilities'], scope: 'conversation' | 'files' | 'both'): boolean {
  if (scope === 'conversation') return caps.supportsRewindConversation === true
  if (scope === 'files') return caps.supportsRewindFiles === true
  return caps.supportsRewindBoth === true
}

/** Rewind/fork flags shared by the full view and the incremental patch. */
export function rewindFlagsOf(caps: { readonly supportsRewindConversation?: boolean; readonly supportsRewindFiles?: boolean; readonly supportsRewindBoth?: boolean } | undefined, forked: boolean): { canRewind: boolean; canFork: boolean } {
  return {
    canRewind: caps !== undefined && (caps.supportsRewindConversation === true || caps.supportsRewindFiles === true || caps.supportsRewindBoth === true),
    canFork: forked,
  }
}

/** Map a persisted native checklist to the protocol's row vocabulary. */
export function todoRowsOf(value: readonly unknown[] | null): AaidTodoRowView[] {
  if (!Array.isArray(value)) return []
  const rows: AaidTodoRowView[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const content = (entry as { content?: unknown }).content
    const status = (entry as { status?: unknown }).status
    if (typeof content !== 'string' || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) continue
    // A settled checklist has no live row: the harness treats an unfinished
    // row as pending, which is also what the native dock contract asserts.
    rows.push({ content, status: status === 'in_progress' ? 'pending' : status })
  }
  return rows
}

/** Validate one stored provider-option value for the control view. */
export function optionValue(value: unknown): boolean | string | null | undefined {
  return typeof value === 'boolean' || typeof value === 'string' || value === null ? value : undefined
}

/** Optional defaults hydrated into an unbound blank Session view (read-only). */
export interface UnboundSessionDefaults {
  readonly draft?: AaidSessionView['draft']
  readonly currentModel?: string
  readonly currentModeId?: string | null
  readonly currentThinkingOptionId?: string | null
  readonly thinkingOptions?: AaidSessionView['thinkingOptions']
  readonly rememberedByProvider?: Readonly<Record<string, AaidRememberedPickView>>
}

/** The canonical empty view for a Session that has no binding yet. */
export function unboundSessionView(sessionId: string, defaults?: UnboundSessionDefaults): AaidSessionView {
  return {
    sessionId, preset: 'aaid', bindingState: 'unbound', turnState: 'idle', started: false,
    currentModel: defaults?.currentModel ?? '',
    ...(defaults?.draft === undefined ? {} : { draft: defaults.draft }),
    ...(defaults?.currentModeId === undefined ? {} : { currentModeId: defaults.currentModeId }),
    ...(defaults?.currentThinkingOptionId === undefined ? {} : { currentThinkingOptionId: defaults.currentThinkingOptionId }),
    ...(defaults?.rememberedByProvider === undefined || Object.keys(defaults.rememberedByProvider).length === 0
      ? {}
      : { rememberedByProvider: defaults.rememberedByProvider }),
    controls: [], thinkingOptions: defaults?.thinkingOptions ?? [], queue: [], queueHeld: false, subagents: [], background: [], pending: null, todos: [], turnBoundaries: [], canRewind: false, canFork: false, canSwitchProvider: false,
  }
}

/** Optional live runtime overrides fed into the unified snapshot builder. */
export interface SessionSnapshotExtras {
  readonly epoch?: number
  readonly revision?: number
  readonly turnState?: AaidSessionView['turnState']
  readonly error?: string
}

/** Full wire view of a bound Session, from its durable binding, catalog row, and live runtime state. */
export function sessionViewOf(
  sessionId: string,
  binding: PersistedSessionBinding,
  provider: PaseoCatalogProviderView | undefined,
  allowMidChatProviderSwitch: boolean,
  rememberedByProvider?: Readonly<Record<string, AaidRememberedPickView>>,
  extras?: SessionSnapshotExtras,
): AaidSessionView {
  const caps = provider?.capabilities
  const effectiveModel = resolveModelForProvider(provider, binding.modelId)
  const controls: readonly AaidControlView[] = (provider?.controls ?? []).map((c) => {
    const hasExplicit = Object.hasOwn(binding.options, c.key)
    const explicit = hasExplicit ? optionValue(binding.options[c.key]) : undefined
    const value = explicit !== undefined ? explicit : (c.defaultValue ?? null)
    return {
      id: c.key, kind: c.type, label: c.label,
      ...(c.description === undefined ? {} : { description: c.description }),
      ...(c.tooltip === undefined ? {} : { tooltip: c.tooltip }),
      ...(c.icon === undefined ? {} : { icon: c.icon }),
      value,
      ...(c.choices === undefined ? {} : { options: c.choices.map((ch) => ({ id: ch.value, label: ch.label, ...(ch.description === undefined ? {} : { description: ch.description }) })) }),
    }
  })
  return {
    sessionId, preset: 'aaid',
    ...(extras?.epoch === undefined ? {} : { epoch: extras.epoch }),
    ...(extras?.revision === undefined ? {} : { revision: extras.revision }),
    bindingState: binding.paseoAgentId === null ? 'unbound' : 'bound',
    binding: { providerId: binding.agentKind, modelId: binding.modelId ?? '', modeId: binding.modeId, thinkingOptionId: binding.thinkingOptionId, ...(binding.paseoAgentId === null ? {} : { paseoAgentId: binding.paseoAgentId }) },
    ...(rememberedByProvider === undefined || Object.keys(rememberedByProvider).length === 0 ? {} : { rememberedByProvider }),
    turnState: extras?.turnState ?? 'idle', started: binding.paseoAgentId !== null, currentModel: binding.modelId ?? effectiveModel?.id ?? '',
    currentThinkingOptionId: binding.thinkingOptionId, currentModeId: binding.modeId,
    controls, thinkingOptions: effectiveModel?.thinkingOptions ?? [],
    queue: [], queueHeld: false, subagents: [], background: [], pending: null,
    todos: todoRowsOf(binding.lastTodos),
    turnBoundaries: binding.turnBoundaries.map((b) => ({ dshTurn: b.dshTurn, turnEndSeq: b.turnEndSeq })),
    ...(binding.rewoundToTurn === null || binding.rewoundToTurn === undefined ? {} : { rewoundToTurn: binding.rewoundToTurn }),
    ...rewindFlagsOf(caps, binding.paseoAgentId !== null),
    handoff: binding.pendingSwitch ? {
      providerId: binding.pendingSwitch.providerId, modelId: binding.pendingSwitch.modelId ?? null,
    } : null,
    forkFromTurn: binding.pendingForkContext?.sourceTurn ?? null,
    canSteer: caps?.supportsActiveTurnSteering === true,
    canImport: binding.paseoAgentId === null && !binding.pendingForkContext && !binding.pendingSwitch,
    canSwitchProvider: allowMidChatProviderSwitch && binding.paseoAgentId !== null,
    ...(extras?.error === undefined ? {} : { error: extras.error }),
  }
}
