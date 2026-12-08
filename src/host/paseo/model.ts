/**
 * The Paseo vocabulary this bundle consumes, imported from the protocol package
 * rather than re-declared.
 *
 * Why import instead of hand-rolling structural mirrors: the daemon's wire
 * shapes are a moving target (tool-call detail gained variants twice in the
 * versions this plugin targets), and a mirror that drifts turns a schema change
 * into a silent `undefined` at runtime. `@getpaseo/protocol` is already a direct
 * dependency, so the honest thing is to reuse its types and keep this module as
 * the single place that names them.
 *
 * What does stay local: the *guards and normalizers* that make a value safe to
 * drive UI from. The protocol types describe what a well-behaved daemon sends;
 * these helpers decide what this plugin does with anything else.
 *
 * @module all-agents-in-dsh/host/paseo/model
 */

import type {
  AgentMode,
  AgentModelDefinition,
  AgentPermissionAction,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentSelectOption,
  AgentStreamEvent,
  AgentTaskItem,
  AgentTimelineItem,
  AgentUsage,
  ProviderSnapshotEntry,
  ToolCallDetail,
  ToolCallTimelineItem,
} from '@getpaseo/protocol/agent-types'

export type {
  AgentMode,
  AgentModelDefinition,
  AgentPermissionAction,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentSelectOption,
  AgentStreamEvent,
  AgentTaskItem,
  AgentTimelineItem,
  AgentUsage,
  ProviderSnapshotEntry,
  ToolCallDetail,
  ToolCallTimelineItem,
}

/** The plugin's name for a provider catalog entry. */
export type PaseoProviderEntry = ProviderSnapshotEntry

/** The plugin's name for one provider mode. */
export type PaseoMode = AgentMode

/** The plugin's name for one provider model. */
export type PaseoModelDefinition = AgentModelDefinition

/** The plugin's name for one selectable option (alias kept for call sites). */
export type PaseoSelectOption = AgentSelectOption

/** The plugin's name for one usage report. */
export type PaseoUsage = AgentUsage

/** The plugin's name for one plan row. */
export type PaseoTaskItem = AgentTaskItem

/** The plugin's name for one tool-call detail. */
export type PasetoToolCallDetail = ToolCallDetail

/** The plugin's name for one tool-call timeline entry. */
export type PaseoToolCallItem = ToolCallTimelineItem

/** The plugin's name for one timeline entry. */
export type PaseoTimelineItem = AgentTimelineItem

/** The plugin's name for one live agent event. */
export type PaseoStreamEvent = AgentStreamEvent

/** The plugin's name for one permission request. */
export type PaseoPermissionRequest = AgentPermissionRequest

/** The plugin's name for one permission action. */
export type PaseoPermissionAction = AgentPermissionAction

/** The plugin's name for one permission response. */
export type PaseoPermissionResponse = AgentPermissionResponse

/** The agent snapshot subset this plugin drives its binding from. */
export interface PaseoAgentSnapshot {
  readonly id: string
  readonly provider: string
  readonly cwd: string
  readonly model: string | null
  readonly status: 'initializing' | 'idle' | 'running' | 'error' | 'closed'
  readonly currentModeId?: string | null
  readonly thinkingOptionId?: string | null
  readonly archivedAt?: string | null
}

/** Narrow unknown to a non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read a string field, or `undefined`. */
export function stringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined
  const candidate = value[key]
  return typeof candidate === 'string' ? candidate : undefined
}

/** Read a number field, or `undefined`. */
export function numberField(value: unknown, key: string): number | undefined {
  if (!isRecord(value)) return undefined
  const candidate = value[key]
  return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : undefined
}

/** Read an array field, or `undefined`. */
export function arrayField<T = unknown>(value: unknown, key: string): readonly T[] | undefined {
  if (!isRecord(value)) return undefined
  const candidate = value[key]
  return Array.isArray(candidate) ? candidate as T[] : undefined
}

/**
 * Read the provider entries out of a provider-snapshot response.
 *
 * The daemon answers either `{providers: [...]}` or a bare array depending on
 * the endpoint and version, so both are accepted and anything else is empty.
 *
 * @param payload - raw response body.
 * @returns provider entries, empty when the payload has none.
 */
export function providerEntriesOf(payload: unknown): PaseoProviderEntry[] {
  if (Array.isArray(payload)) return payload.filter(isProviderEntry)
  const entries = arrayField(payload, 'providers') ?? arrayField(payload, 'entries')
  return entries === undefined ? [] : entries.filter(isProviderEntry)
}

/** Whether one value is a provider entry. */
function isProviderEntry(value: unknown): value is PaseoProviderEntry {
  return isRecord(value) && typeof value['provider'] === 'string'
}

/** Read the model list out of a provider-models response. */
export function modelListOf(payload: unknown): PaseoModelDefinition[] {
  if (Array.isArray(payload)) return payload.filter(isModelDefinition)
  const models = arrayField(payload, 'models')
  return models === undefined ? [] : models.filter(isModelDefinition)
}

/** Whether one value is a model definition. */
function isModelDefinition(value: unknown): value is PaseoModelDefinition {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['label'] === 'string'
}

/** Read the mode list out of a provider-modes response. */
export function modeListOf(payload: unknown): PaseoMode[] {
  if (Array.isArray(payload)) return payload.filter(isMode)
  const modes = arrayField(payload, 'modes')
  return modes === undefined ? [] : modes.filter(isMode)
}

/** Whether one value is a provider mode. */
function isMode(value: unknown): value is PaseoMode {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['label'] === 'string'
}

/**
 * Read one agent snapshot out of a handle's `current()`/`refresh()` result.
 *
 * @param value - handle snapshot or raw agent payload.
 * @returns the fields this plugin drives, or `undefined` when identity is missing.
 */
export function agentSnapshotOf(value: unknown): PaseoAgentSnapshot | undefined {
  const source = isRecord(value) && isRecord(value['agent']) ? value['agent'] : value
  if (!isRecord(source)) return undefined
  const id = stringField(source, 'id')
  if (id === undefined) return undefined
  const status = stringField(source, 'status')
  return {
    id,
    provider: stringField(source, 'provider') ?? '',
    cwd: stringField(source, 'cwd') ?? '',
    model: stringField(source, 'model') ?? null,
    status: status === 'initializing' || status === 'idle' || status === 'running' || status === 'error' || status === 'closed'
      ? status
      : 'idle',
    currentModeId: stringField(source, 'currentModeId') ?? null,
    thinkingOptionId: stringField(source, 'thinkingOptionId') ?? null,
    archivedAt: stringField(source, 'archivedAt') ?? null,
  }
}

/** Read a list of agent snapshots out of a fetch-agents response. */
export function agentListOf(value: unknown): PaseoAgentSnapshot[] {
  const list = Array.isArray(value) ? value : arrayField(value, 'agents')
  if (list === undefined) return []
  return list.flatMap((entry) => {
    const snapshot = agentSnapshotOf(entry)
    return snapshot === undefined ? [] : [snapshot]
  })
}

/** Whether one event is a timeline frame carrying an item. */
export function isTimelineEvent(event: PaseoStreamEvent): event is Extract<PaseoStreamEvent, { type: 'timeline' }> {
  return event.type === 'timeline'
}
