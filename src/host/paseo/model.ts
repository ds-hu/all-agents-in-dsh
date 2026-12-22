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
  AgentFeature,
  AgentMode,
  AgentModelDefinition,
  AgentOptionControl,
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
import type {
  PaseoAgentBackgroundWorkItem,
  PaseoAgentSendOptions,
} from '@getpaseo/client'
import { capabilitiesOf, controlListOf } from './normalizer.js'
import type { PaseoCapabilities } from './normalizer.js'

export type {
  AgentFeature,
  AgentMode,
  AgentModelDefinition,
  AgentOptionControl,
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

/**
 * One agent's full control snapshot: identity plus the provider's own knobs.
 *
 * `features` carry the control descriptions AND their current values, so the
 * composer can draw a provider toggle (Codex's plan mode, for instance) without a
 * second request; `usage` is the last turn's token accounting.
 */
export interface PaseoAgentControlSnapshot extends PaseoAgentSnapshot {
  /** Provider feature controls with live values (empty when the provider has none). */
  readonly features: readonly AgentFeature[]
  /** Provider option controls with their live values. */
  readonly controls: readonly AgentOptionControl[]
  /** The provider options the agent runs with (feature control keys live here). */
  readonly options: Readonly<Record<string, unknown>>
  /** Usage reported for the last completed turn. */
  readonly usage?: PaseoAgentUsage
  /** Background-work summary the snapshot carries (`{count, runningCount}`). */
  readonly backgroundCount?: number
  /** Live turn marker: whether the agent is currently running a turn. */
  readonly running: boolean
  /** Provider capability flags projected with the snapshot (0.22 keeps them on `agent_update`). */
  readonly capabilities: PaseoCapabilities
}

/** The plugin's name for one usage report. */
export type PaseoAgentUsage = AgentUsage

/** One command or skill the agent itself publishes. */
export interface PaseoAgentCommand {
  readonly name: string
  readonly description: string
  readonly argumentHint: string
  readonly kind: 'command' | 'skill'
}

/** One queued prompt as the daemon reports it. */
export interface PaseoQueueItem {
  readonly id: string
  readonly seq: number
  readonly text: string
  readonly sender: 'user' | 'agent' | 'notification' | 'other'
  readonly senderLabel?: string
  readonly held: boolean
  readonly state: 'queued' | 'dispatching'
}

/** The agent's queue plus its paused flag. */
export interface PaseoQueueSnapshot {
  readonly held: boolean
  readonly items: readonly PaseoQueueItem[]
}

/** One background task the agent reports. */
export interface PaseoBackgroundItem {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status?: string
  /** The daemon's own item, kept for the stop call (it carries the stop token). */
  readonly wire: PaseoAgentBackgroundWorkItem
}

/** One provider-native sub-agent. */
export interface PaseoSubagentDescriptor {
  readonly id: string
  readonly parentId?: string | null
  readonly title?: string | null
  readonly description?: string | null
  readonly subtitle?: string | null
  readonly status: 'running' | 'completed' | 'failed' | 'canceled'
  readonly toolCallId?: string | null
  readonly createdAt: number
  readonly updatedAt: number
  /** Provider archive stamp; present rows are restorable with `unarchiveAgent`. */
  readonly archivedAt?: string | null
}

/** One uploaded prompt attachment on the daemon's filesystem. */
export interface PaseoUploadedFile {
  readonly id: string
  readonly fileName: string
  readonly mimeType: string
  readonly size: number
  readonly path: string
}

/** Send options the plugin passes through to the daemon. */
export type PaseoSendOptions = PaseoAgentSendOptions

/** What the daemon answered for one send: delivery state and the wire id. */
export interface PaseoSendReceipt {
  readonly deliveryStatus?: 'queued'
  readonly activeTurnBehavior?: 'interrupt' | 'steer' | 'queue'
  readonly guidance?: string
  readonly messageId?: string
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

/**
 * Read the command list out of a `handle.commands()` payload.
 *
 * Paseo merges commands and skills into one list and marks each with `kind`; a
 * provider that omits it is treated as a command, matching the daemon's own
 * default.
 *
 * @param payload - `list_commands_response` payload.
 * @returns the rows, skipping anything without a usable name.
 */
export function commandListOf(payload: unknown): PaseoAgentCommand[] {
  const rows = arrayField(payload, 'commands') ?? []
  return rows.flatMap((row) => {
    if (!isRecord(row)) return []
    const name = stringField(row, 'name')
    if (name === undefined || name.length === 0) return []
    const kind = stringField(row, 'kind')
    return [{
      name,
      description: stringField(row, 'description') ?? '',
      argumentHint: stringField(row, 'argumentHint') ?? '',
      kind: kind === 'skill' ? 'skill' : 'command',
    } satisfies PaseoAgentCommand]
  })
}

/**
 * Read one queued prompt.
 *
 * @param value - raw queue item.
 * @returns the row, or `undefined` when it has no id or text.
 */
function queueItemOf(value: unknown): PaseoQueueItem | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  if (id === undefined) return undefined
  const senderValue = value['sender']
  const senderKind = isRecord(senderValue) ? stringField(senderValue, 'kind') : undefined
  const sender = senderKind === 'user'
    ? 'user'
    : senderKind === 'agent_message'
      ? 'agent'
      : senderKind === 'agent_notification'
        ? 'notification'
        : 'other'
  const label = isRecord(senderValue) ? stringField(senderValue, 'title') : undefined
  const state = stringField(value, 'state')
  return {
    id,
    seq: numberField(value, 'seq') ?? 0,
    text: stringField(value, 'text') ?? '',
    sender,
    ...(label === undefined ? {} : { senderLabel: label }),
    held: value['held'] === true,
    state: state === 'dispatching' ? 'dispatching' : 'queued',
  }
}

/**
 * Read one queue listing (`{held, items}`).
 *
 * @param payload - `listAgentQueue` result.
 * @returns the paused flag plus the ordered rows.
 */
export function queueSnapshotOf(payload: unknown): PaseoQueueSnapshot {
  const items = Array.isArray(payload)
    ? payload
    : arrayField(payload, 'items') ?? []
  const held = isRecord(payload) && payload['held'] === true
  const rows = items.flatMap((item) => {
    const row = queueItemOf(item)
    return row === undefined ? [] : [row]
  })
  return { held, items: rows.sort((left, right) => left.seq - right.seq) }
}

/**
 * Read the background-task list.
 *
 * Paseo's item carries `kind`, an optional `command` and a `stopToken`; the view
 * keeps one readable title and the raw item for the stop call.
 *
 * @param payload - `listAgentBackgroundWork` result.
 * @returns readable rows, skipping entries without an id.
 */
export function backgroundListOf(payload: unknown): PaseoBackgroundItem[] {
  const items = Array.isArray(payload)
    ? payload
    : arrayField(payload, 'items') ?? []
  return items.flatMap((value) => {
    if (!isRecord(value)) return []
    const id = stringField(value, 'id')
    if (id === undefined) return []
    const description = stringField(value, 'description')
    const command = stringField(value, 'command')
    const kind = stringField(value, 'kind') ?? 'task'
    const title = description !== undefined && description.length > 0
      ? description
      : command !== undefined && command.length > 0
        ? command
        : kind
    return [{
      id,
      title,
      ...(description === undefined ? {} : { description }),
      ...(kind === undefined ? {} : { status: kind }),
      wire: value as unknown as PaseoAgentBackgroundWorkItem,
    } satisfies PaseoBackgroundItem]
  })
}

/** Convert one ISO timestamp to epoch milliseconds, or 0 when unparseable. */
function epochOf(value: unknown): number {
  const text = typeof value === 'string' ? value : undefined
  if (text === undefined) return 0
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Read provider-native sub-agent descriptors out of a list response.
 *
 * @param payload - `listProviderSubagents` result.
 * @returns descriptors, skipping rows without an id.
 */
export function subagentListOf(payload: unknown): PaseoSubagentDescriptor[] {
  const rows = Array.isArray(payload)
    ? payload
    : arrayField(payload, 'subagents') ?? []
  return rows.flatMap((value) => {
    if (!isRecord(value)) return []
    const id = stringField(value, 'id')
    if (id === undefined) return []
    const status = stringField(value, 'status')
    return [{
      id,
      parentId: stringField(value, 'parentSubagentId') ?? null,
      title: stringField(value, 'title') ?? null,
      description: stringField(value, 'description') ?? null,
      subtitle: stringField(value, 'subtitle') ?? null,
      status: status === 'completed' || status === 'failed' || status === 'canceled' ? status : 'running',
      toolCallId: stringField(value, 'toolCallId') ?? null,
      createdAt: epochOf(value['createdAt']),
      updatedAt: epochOf(value['updatedAt']),
    } satisfies PaseoSubagentDescriptor]
  })
}

/**
 * Read the uploaded-file record out of a `file.upload.response` payload.
 *
 * @param payload - upload result.
 * @returns the record; throws when the daemon reported a failure, so the caller
 *   can surface one readable reason.
 */
export function uploadedFileOf(payload: unknown): PaseoUploadedFile {
  const file = isRecord(payload) ? payload['file'] : undefined
  if (!isRecord(file)) {
    const reason = isRecord(payload) ? stringField(payload, 'error') : undefined
    throw new Error(reason === undefined || reason.length === 0 ? 'the daemon did not accept the upload' : reason)
  }
  return {
    id: stringField(file, 'id') ?? '',
    fileName: stringField(file, 'fileName') ?? '',
    mimeType: stringField(file, 'mimeType') ?? 'application/octet-stream',
    size: numberField(file, 'size') ?? 0,
    path: stringField(file, 'path') ?? '',
  }
}

/**
 * Read one agent's control snapshot (identity, knobs, usage, background count).
 *
 * @param value - handle snapshot or raw agent payload.
 * @returns the snapshot, or `undefined` when identity is missing.
 */
export function usageOf(value: unknown): PaseoAgentUsage | undefined {
  if (!isRecord(value)) return undefined
  const usage: PaseoAgentUsage = {
    ...(numberField(value, 'inputTokens') === undefined ? {} : { inputTokens: numberField(value, 'inputTokens') }),
    ...(numberField(value, 'cachedInputTokens') === undefined ? {} : { cachedInputTokens: numberField(value, 'cachedInputTokens') }),
    ...(numberField(value, 'outputTokens') === undefined ? {} : { outputTokens: numberField(value, 'outputTokens') }),
    ...(numberField(value, 'totalCostUsd') === undefined ? {} : { totalCostUsd: numberField(value, 'totalCostUsd') }),
    ...(numberField(value, 'contextWindowMaxTokens') === undefined ? {} : { contextWindowMaxTokens: numberField(value, 'contextWindowMaxTokens') }),
    ...(numberField(value, 'contextWindowUsedTokens') === undefined ? {} : { contextWindowUsedTokens: numberField(value, 'contextWindowUsedTokens') }),
  }
  return Object.keys(usage).length === 0 ? undefined : usage
}

export function agentControlOf(value: unknown): PaseoAgentControlSnapshot | undefined {
  const base = agentSnapshotOf(value)
  if (base === undefined) return undefined
  const source = isRecord(value) && isRecord(value['agent']) ? value['agent'] : value
  if (!isRecord(source)) return undefined
  const features = arrayField<AgentFeature>(source, 'features') ?? []
  const options = source['options']
  const usage = usageOf(source['lastUsage'])
  const backgroundWork = source['backgroundWork']
  return {
    ...base,
    features,
    controls: controlListOf(source),
    capabilities: capabilitiesOf(source),
    options: isRecord(options) ? options : {},
    running: base.status === 'running',
    ...(usage === undefined ? {} : { usage }),
    ...(isRecord(backgroundWork) && typeof backgroundWork['count'] === 'number'
      ? { backgroundCount: backgroundWork['count'] }
      : {}),
  }
}
