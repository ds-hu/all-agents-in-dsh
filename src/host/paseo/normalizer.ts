/**
 * Single normalized view of the Paseo wire vocabulary (>= 0.20.x). Pure: no I/O, no DSH imports.
 * Every reader tolerates junk — wrong-typed fields are ignored, rows without identity are
 * dropped, unknown enums fall back to documented defaults — and never throws on malformed
 * input, so a separate daemon on its own cadence degrades to "not shown", not a crash.
 * Timeline/tool values are discriminated unions tagged with `kind`. On protocol 0.20.2 the
 * MCP identity (`{server, tool}`) rides on the tool-call *item*, not the detail; it is read
 * from the item first and defensively from a detail object too. No detail variant is invented.
 * @module all-agents-in-dsh/host/paseo/normalizer
 */
import type { AgentFeature, AgentMode, AgentModelDefinition, AgentOptionChoice, AgentOptionControl, AgentSelectOption, AgentStreamEvent, AgentTaskItem, AgentTimelineItem, AgentUsage, ProviderSnapshotEntry, ToolCallDetail, ToolCallTimelineItem } from '@getpaseo/protocol/agent-types'
import type { AgentBackgroundWorkItemPayload, UsageReport, UsageReportEntry } from '@getpaseo/protocol/messages'
export type { AgentCapabilityFlags, AgentFeature, AgentMode, AgentModelDefinition, AgentOptionChoice, AgentOptionControl, AgentPermissionAction, AgentPermissionRequest, AgentSelectOption, AgentStreamEvent, AgentTaskItem, AgentTimelineItem, AgentUsage, ProviderSnapshotEntry, ToolCallDetail, ToolCallTimelineItem } from '@getpaseo/protocol/agent-types'
export type { AgentBackgroundWorkItemPayload, ProviderSubagentDescriptorPayload, UsageReport, UsageReportEntry } from '@getpaseo/protocol/messages'
/** Plugin names for the protocol types below. */
export type PaseoProviderEntry = ProviderSnapshotEntry
export type PaseoMode = AgentMode
export type PaseoModelDefinition = AgentModelDefinition
export type PaseoSelectOption = AgentSelectOption
export type PaseoUsage = AgentUsage
export type PaseoTaskItem = AgentTaskItem
export type PaseoOptionControl = AgentOptionControl
export type PaseoOptionChoice = AgentOptionChoice
export type PaseoBackgroundWorkWire = AgentBackgroundWorkItemPayload
export type PaseoSubagentWire = import('@getpaseo/protocol/messages').ProviderSubagentDescriptorPayload
export type PaseoUsageReport = UsageReport
export type PaseoUsageReportEntry = UsageReportEntry
/** MCP identity of a tool call: which server, which tool on it. */
export interface PaseoMcpIdentity { readonly server: string; readonly tool: string }
/** Capability flags resolved to booleans; absent/non-boolean junk reads as `false` (rewind trio included). */
export interface PaseoCapabilities {
  readonly supportsStreaming: boolean; readonly supportsSessionPersistence: boolean; readonly supportsSessionListing: boolean
  readonly supportsDynamicModes: boolean; readonly supportsMcpServers: boolean; readonly supportsReasoningStream: boolean
  readonly supportsToolInvocations: boolean; readonly supportsRewindConversation: boolean; readonly supportsRewindFiles: boolean; readonly supportsRewindBoth: boolean
  /** Whether the provider accepts a mid-turn steer instead of replacing the turn (0.22). */
  readonly supportsActiveTurnSteering?: boolean
}
/** Which rewind surfaces a provider offers: both, one, or none. */
export type PaseoRewindSurface = 'both' | 'conversation' | 'files' | null
/** Normalized `shell` detail. */ export interface ShellToolDetail { readonly kind: 'shell'; readonly command: string; readonly cwd?: string; readonly output?: string; readonly exitCode?: number | null }
/** Normalized `read` detail. */ export interface ReadToolDetail { readonly kind: 'read'; readonly filePath: string; readonly content?: string; readonly offset?: number; readonly limit?: number }
/** Normalized `edit` detail. */ export interface EditToolDetail { readonly kind: 'edit'; readonly filePath: string; readonly oldString?: string; readonly newString?: string; readonly unifiedDiff?: string }
/** Normalized `write` detail. */ export interface WriteToolDetail { readonly kind: 'write'; readonly filePath: string; readonly content?: string }
/** Normalized `search` detail. */ export interface SearchToolDetail { readonly kind: 'search'; readonly query: string; readonly toolName?: 'search' | 'grep' | 'glob' | 'web_search'; readonly content?: string; readonly filePaths?: string[]; readonly webResults?: { title: string; url: string }[]; readonly annotations?: string[]; readonly numFiles?: number; readonly numMatches?: number; readonly durationMs?: number; readonly truncated?: boolean; readonly mode?: 'content' | 'files_with_matches' | 'count' }
/** Normalized `fetch` detail. */ export interface FetchToolDetail { readonly kind: 'fetch'; readonly url: string; readonly prompt?: string; readonly result?: string; readonly code?: number; readonly codeText?: string; readonly bytes?: number; readonly durationMs?: number }
/** Normalized `worktree_setup` detail. */ export interface WorktreeSetupToolDetail { readonly kind: 'worktree_setup'; readonly worktreePath: string; readonly branchName: string; readonly log: string; readonly commands: { index: number; command: string; cwd: string; log: string; status: 'running' | 'completed' | 'failed'; exitCode: number | null; durationMs?: number }[]; readonly truncated?: boolean }
/** Normalized `sub_agent` detail. */ export interface SubAgentToolDetail { readonly kind: 'sub_agent'; readonly subAgentType?: string; readonly description?: string; readonly childSessionId?: string; readonly log?: string; readonly actions?: { index: number; toolName: string; summary?: string }[] }
/** Normalized `plain_text` detail. */ export interface PlainTextToolDetail { readonly kind: 'plain_text'; readonly label?: string; readonly text?: string; readonly icon?: string }
/** Normalized `plan` detail. */ export interface PlanToolDetail { readonly kind: 'plan'; readonly text: string }
/** Normalized `unknown` detail: raw payload kept verbatim. */ export interface UnknownToolDetail { readonly kind: 'unknown'; readonly input: unknown; readonly output: unknown }
/** Every `ToolCallDetail` variant, normalized and tagged with `kind`. */
export type PaseoToolCallDetail = ShellToolDetail | ReadToolDetail | EditToolDetail | WriteToolDetail | SearchToolDetail | FetchToolDetail | WorktreeSetupToolDetail | SubAgentToolDetail | PlainTextToolDetail | PlanToolDetail | UnknownToolDetail
/** One normalized `tool_call` timeline entry (MCP identity surfaces here, per 0.20.2). */
export interface PaseoToolCallTimelineEntry { readonly kind: 'tool_call'; readonly callId: string; readonly name: string; readonly status: 'running' | 'completed' | 'failed' | 'canceled'; readonly detail: PaseoToolCallDetail; readonly mcp?: PaseoMcpIdentity; readonly metadata?: Record<string, unknown> }
/** One uploaded image on a `user_message` entry. */
export interface PaseoUploadedImage { readonly id: string; readonly fileName: string; readonly mimeType: string; readonly size: number; readonly path: string }
/** Every `AgentTimelineItem` kind, normalized and tagged with `kind`. */
export type PaseoTimelineEntry =
  | { readonly kind: 'user_message'; readonly text: string; readonly messageId?: string; readonly clientMessageId?: string; readonly images?: PaseoUploadedImage[] }
  | { readonly kind: 'assistant_message'; readonly text: string; readonly messageId?: string } | { readonly kind: 'reasoning'; readonly text: string }
  | PaseoToolCallTimelineEntry | { readonly kind: 'todo'; readonly items: PaseoTaskItem[] } | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'notification'; readonly level: 'info' | 'warning' | 'error'; readonly message: string }
  | { readonly kind: 'compaction'; readonly status: 'loading' | 'completed'; readonly trigger?: 'auto' | 'manual'; readonly preTokens?: number }
  | { readonly kind: 'plugin'; readonly id: string; readonly pluginId: string; readonly pluginKind: string; readonly version: number; readonly data: unknown }
  | { readonly kind: 'provider_switch'; readonly fromProvider: string; readonly toProvider: string; readonly fromModel?: string | null; readonly toModel?: string | null; readonly fromSessionId?: string | null; readonly toSessionId?: string | null; readonly context?: { readonly includedItems: number; readonly truncated: boolean; readonly charCount: number; readonly budgetChars: number } }
/** Agent snapshot subset the binding is driven from. */
export interface PaseoAgentSnapshot {
  readonly id: string; readonly provider: string; readonly cwd: string; readonly model: string | null
  readonly status: 'initializing' | 'idle' | 'running' | 'error' | 'closed'
  readonly currentModeId?: string | null; readonly thinkingOptionId?: string | null; readonly archivedAt?: string | null
}
/** Full control snapshot: identity plus features (with live values), controls, capabilities, usage. */
export interface PaseoAgentControlSnapshot extends PaseoAgentSnapshot {
  readonly features: readonly AgentFeature[]; readonly controls: readonly PaseoOptionControl[]; readonly options: Readonly<Record<string, unknown>>
  readonly capabilities: PaseoCapabilities; readonly usage?: PaseoUsage; readonly backgroundCount?: number; readonly running: boolean
}
/** One normalized permission action. */
export interface PaseoPermissionActionRow { readonly id: string; readonly label: string; readonly behavior: 'allow' | 'deny'; readonly variant?: 'primary' | 'secondary' | 'danger'; readonly intent?: 'implement' | 'implement_resume' | 'dismiss' }
/** One permission request, normalized (detail already normalized). */
export interface PaseoPermissionRequestRow {
  readonly id: string; readonly provider: string; readonly name: string; readonly kind: 'tool' | 'plan' | 'question' | 'mode' | 'other'
  readonly title?: string; readonly description?: string; readonly input?: Record<string, unknown>; readonly detail?: PaseoToolCallDetail
  readonly actions?: PaseoPermissionActionRow[]; readonly metadata?: Record<string, unknown>
}
/** One command or skill the agent publishes. */
export interface PaseoAgentCommand { readonly name: string; readonly description: string; readonly argumentHint: string; readonly kind: 'command' | 'skill' }
/** One queued prompt as the daemon reports it. */
export interface PaseoQueueItem { readonly id: string; readonly seq: number; readonly text: string; readonly sender: 'user' | 'agent' | 'notification' | 'other'; readonly senderLabel?: string; readonly held: boolean; readonly state: 'queued' | 'dispatching' }
/** The agent's queue plus its paused flag. */
export interface PaseoQueueSnapshot { readonly held: boolean; readonly items: readonly PaseoQueueItem[] }
/** One background task; `wire` is the daemon item kept for the stop call. */
export interface PaseoBackgroundItem { readonly id: string; readonly title: string; readonly description?: string; readonly status?: string; readonly kind?: string; readonly command?: string; readonly startedAt?: string; readonly canStop?: boolean; readonly wire: PaseoBackgroundWorkWire }
/** One provider-native sub-agent descriptor. */
export interface PaseoSubagentDescriptor { readonly id: string; readonly parentId?: string | null; readonly parentAgentId?: string | null; readonly provider?: string; readonly title?: string | null; readonly description?: string | null; readonly subtitle?: string | null; readonly cwd?: string | null; readonly status: 'running' | 'completed' | 'failed' | 'canceled'; readonly toolCallId?: string | null; readonly createdAt: number; readonly updatedAt: number }
/** One uploaded prompt attachment on the daemon's filesystem. */
export interface PaseoUploadedFile { readonly id: string; readonly fileName: string; readonly mimeType: string; readonly size: number; readonly path: string }
/** Narrow unknown to a non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
/** Read a string field, or `undefined`. */
export function stringField(value: unknown, key: string): string | undefined { if (!isRecord(value)) return undefined; const c = value[key]; return typeof c === 'string' ? c : undefined }
/** Read a finite number field, or `undefined`. */
export function numberField(value: unknown, key: string): number | undefined { if (!isRecord(value)) return undefined; const c = value[key]; return typeof c === 'number' && Number.isFinite(c) ? c : undefined }
/** Read a boolean field, or `undefined`. */
export function booleanField(value: unknown, key: string): boolean | undefined { if (!isRecord(value)) return undefined; const c = value[key]; return typeof c === 'boolean' ? c : undefined }
/** Read an array field, or `undefined`. */
export function arrayField<T = unknown>(value: unknown, key: string): readonly T[] | undefined { if (!isRecord(value)) return undefined; const c = value[key]; return Array.isArray(c) ? c as T[] : undefined }
/** String entries of an array field (non-strings dropped). */
function stringListField(value: unknown, key: string): string[] | undefined { const l = arrayField<unknown>(value, key); return l === undefined ? undefined : l.filter((e): e is string => typeof e === 'string') }
/** Unwrap a `{agent: {...}}` handle envelope, else the value itself. */
function agentSourceOf(value: unknown): unknown { return isRecord(value) && isRecord(value['agent']) ? value['agent'] : value }
/** Provider entries from a snapshot in either envelope (`{providers}`/`{entries}`/bare array, optionally `{snapshot}` nested). */
export function providerEntriesOf(payload: unknown): PaseoProviderEntry[] {
  if (Array.isArray(payload)) return payload.filter(isProviderEntry)
  const nested = isRecord(payload) && isRecord(payload['snapshot']) ? payload['snapshot'] : payload
  const entries = arrayField(nested, 'providers') ?? arrayField(nested, 'entries')
  return entries === undefined ? [] : entries.filter(isProviderEntry)
}
function isProviderEntry(value: unknown): value is PaseoProviderEntry { return isRecord(value) && typeof value['provider'] === 'string' }
/** Model list from a provider-models response; keeps only rows with id + label. */
export function modelListOf(payload: unknown): PaseoModelDefinition[] { if (Array.isArray(payload)) return payload.filter(isModelDefinition); const m = arrayField(payload, 'models'); return m === undefined ? [] : m.filter(isModelDefinition) }
function isModelDefinition(value: unknown): value is PaseoModelDefinition { return isRecord(value) && typeof value['id'] === 'string' && typeof value['label'] === 'string' }
/** Mode list from a provider-modes response; keeps only rows with id + label. */
export function modeListOf(payload: unknown): PaseoMode[] { if (Array.isArray(payload)) return payload.filter(isMode); const m = arrayField(payload, 'modes'); return m === undefined ? [] : m.filter(isMode) }
function isMode(value: unknown): value is PaseoMode { return isRecord(value) && typeof value['id'] === 'string' && typeof value['label'] === 'string' }
/** Option-control list (`{controls}` envelope or bare array), dropping broken rows. */
export function controlListOf(payload: unknown): PaseoOptionControl[] { const l = Array.isArray(payload) ? payload : arrayField(payload, 'controls') ?? []; return l.flatMap((r) => { const c = optionControlOf(r); return c === undefined ? [] : [c] }) }
/** Normalize one option control: toggle/select only, usable key + label required; select choices filtered likewise. */
function optionControlOf(value: unknown): PaseoOptionControl | undefined {
  if (!isRecord(value)) return undefined
  const type = stringField(value, 'type'); const key = stringField(value, 'key'); const label = stringField(value, 'label')
  if ((type !== 'toggle' && type !== 'select') || key === undefined || label === undefined) return undefined
  const common = { ...pickFields(value, ['description', 'tooltip', 'icon'], [], []) }
  if (type === 'toggle') { const d = booleanField(value, 'defaultValue'); return { type, key, label, ...common, ...(d === undefined ? {} : { defaultValue: d }) } }
  const raw = arrayField<unknown>(value, 'choices'); if (raw === undefined) return undefined
  const choices: PaseoOptionChoice[] = raw.flatMap((c) => { if (!isRecord(c)) return []; const v = stringField(c, 'value'); const l = stringField(c, 'label'); return v === undefined || l === undefined ? [] : [{ value: v, label: l, ...pickFields(c, ['description'], [], []) }] })
  const trigger = stringField(value, 'desktopTrigger'); const d = stringField(value, 'defaultValue')
  return { type, key, label, ...common, choices, ...(trigger === 'icon' || trigger === 'label' ? { desktopTrigger: trigger } : {}), ...(d === undefined ? {} : { defaultValue: d }) }
}
/** Resolve capability flags to booleans (from the flags object or a snapshot's `capabilities`); junk reads as `false`. */
export function capabilitiesOf(value: unknown): PaseoCapabilities {
  const s = isRecord(value) && isRecord(value['capabilities']) ? value['capabilities'] : value
  const f = (k: string): boolean => booleanField(s, k) ?? false
  return { supportsStreaming: f('supportsStreaming'), supportsSessionPersistence: f('supportsSessionPersistence'), supportsSessionListing: f('supportsSessionListing'), supportsDynamicModes: f('supportsDynamicModes'), supportsMcpServers: f('supportsMcpServers'), supportsReasoningStream: f('supportsReasoningStream'), supportsToolInvocations: f('supportsToolInvocations'), supportsRewindConversation: f('supportsRewindConversation'), supportsRewindFiles: f('supportsRewindFiles'), supportsRewindBoth: f('supportsRewindBoth'), supportsActiveTurnSteering: f('supportsActiveTurnSteering') }
}
/** Which rewind surfaces the flags offer (`both` flag, or conversation+files together, covers both). */
export function rewindSurfaceOf(c: PaseoCapabilities): PaseoRewindSurface { if (c.supportsRewindBoth || (c.supportsRewindConversation && c.supportsRewindFiles)) return 'both'; if (c.supportsRewindConversation) return 'conversation'; if (c.supportsRewindFiles) return 'files'; return null }
/** Agent snapshot; `undefined` without id. Unknown status reads as idle. */
export function agentSnapshotOf(value: unknown): PaseoAgentSnapshot | undefined {
  const s = agentSourceOf(value); if (!isRecord(s)) return undefined
  const id = stringField(s, 'id'); if (id === undefined) return undefined
  const status = stringField(s, 'status')
  return { id, provider: stringField(s, 'provider') ?? '', cwd: stringField(s, 'cwd') ?? '', model: stringField(s, 'model') ?? null, status: status === 'initializing' || status === 'idle' || status === 'running' || status === 'error' || status === 'closed' ? status : 'idle', currentModeId: stringField(s, 'currentModeId') ?? null, thinkingOptionId: stringField(s, 'thinkingOptionId') ?? null, archivedAt: stringField(s, 'archivedAt') ?? null }
}
/** Agent snapshot list (bare array or `{agents}`), dropping rows without identity. */
export function agentListOf(value: unknown): PaseoAgentSnapshot[] { const l = Array.isArray(value) ? value : arrayField(value, 'agents'); if (l === undefined) return []; return l.flatMap((e) => { const s = agentSnapshotOf(e); return s === undefined ? [] : [s] }) }
/** Per-turn usage: `inputTokens` is the full input count (`cachedInputTokens` its subset) — no separate uncached bucket. */
export function usageOf(value: unknown): PaseoUsage | undefined {
  if (!isRecord(value)) return undefined
  const keys = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalCostUsd', 'contextWindowMaxTokens', 'contextWindowUsedTokens'] as const
  const usage: Record<string, number> = {}
  for (const k of keys) { const v = numberField(value, k); if (v !== undefined) usage[k] = v }
  // ACP's `usage_update` carries the context window as `size`/`used`; some
  // Paseo routes forward those two names verbatim, so accept both spellings.
  const max = numberField(value, 'contextWindowMaxTokens') ?? numberField(value, 'size')
  const used = numberField(value, 'contextWindowUsedTokens') ?? numberField(value, 'used')
  if (max !== undefined) usage.contextWindowMaxTokens = max
  if (used !== undefined) usage.contextWindowUsedTokens = used
  return Object.keys(usage).length === 0 ? undefined : usage as unknown as PaseoUsage
}
/** Control snapshot: identity + features/controls/capabilities/options/usage/background count. */
export function agentControlOf(value: unknown): PaseoAgentControlSnapshot | undefined {
  const base = agentSnapshotOf(value); if (base === undefined) return undefined
  const s = agentSourceOf(value); if (!isRecord(s)) return undefined
  const usage = usageOf(s['lastUsage']); const bw = s['backgroundWork']
  return { ...base, features: arrayField<AgentFeature>(s, 'features') ?? [], controls: controlListOf(s), options: isRecord(s['options']) ? s['options'] : {}, capabilities: capabilitiesOf(s), running: base.status === 'running', ...(usage === undefined ? {} : { usage }), ...(isRecord(bw) && typeof bw['count'] === 'number' ? { backgroundCount: bw['count'] } : {}) }
}
/** Whether one event is a timeline frame carrying an item. */
export function isTimelineEvent(event: AgentStreamEvent): event is Extract<AgentStreamEvent, { type: 'timeline' }> { return event.type === 'timeline' }
/** MCP identity (`{server, tool}`) from a tool-call item first, then defensively from its detail; `undefined` when absent/malformed. */
export function mcpIdentityOf(value: unknown): PaseoMcpIdentity | undefined {
  if (!isRecord(value)) return undefined
  const direct = mcpPairOf(value['mcp']); if (direct !== undefined) return direct
  const detail = value['detail']
  if (isRecord(detail)) { const n = mcpPairOf(detail['mcp']); if (n !== undefined) return n; if (stringField(detail, 'type') === 'mcp') return mcpPairOf(detail) }
  return undefined
}
/** Read a `{server, tool}` pair, or `undefined` when either half is missing/non-string. */
function mcpPairOf(value: unknown): PaseoMcpIdentity | undefined { if (!isRecord(value)) return undefined; const server = stringField(value, 'server'); const tool = stringField(value, 'tool'); return server === undefined || tool === undefined ? undefined : { server, tool } }
/** Copy present optional fields (string/number/boolean kinds only) from a detail row. */
function pickFields(row: Record<string, unknown>, strings: string[], numbers: string[], booleans: string[]): Record<string, unknown> {
  const p: Record<string, unknown> = {}
  for (const k of strings) { const v = stringField(row, k); if (v !== undefined) p[k] = v }
  for (const k of numbers) { const v = numberField(row, k); if (v !== undefined) p[k] = v }
  for (const k of booleans) { const v = booleanField(row, k); if (v !== undefined) p[k] = v }
  return p
}
/** Normalize one `ToolCallDetail` to its `kind`-tagged form; unknown/missing `type` on a record becomes `unknown` (raw kept); non-records yield `undefined`. */
export function toolCallDetailOf(value: unknown): PaseoToolCallDetail | undefined {
  if (!isRecord(value)) return undefined
  switch (stringField(value, 'type')) {
    case 'shell': { const e = value['exitCode']; return { kind: 'shell', command: stringField(value, 'command') ?? '', ...pickFields(value, ['cwd', 'output'], [], []), ...(typeof e === 'number' && Number.isFinite(e) ? { exitCode: e } : e === null ? { exitCode: null } : {}) } as ShellToolDetail }
    case 'read': return { kind: 'read', filePath: stringField(value, 'filePath') ?? '', ...pickFields(value, ['content'], ['offset', 'limit'], []) } as ReadToolDetail
    case 'edit': return { kind: 'edit', filePath: stringField(value, 'filePath') ?? '', ...pickFields(value, ['oldString', 'newString', 'unifiedDiff'], [], []) } as EditToolDetail
    case 'write': return { kind: 'write', filePath: stringField(value, 'filePath') ?? '', ...pickFields(value, ['content'], [], []) } as WriteToolDetail
    case 'search': {
      const tn = stringField(value, 'toolName'); const mode = stringField(value, 'mode')
      const wr = arrayField<unknown>(value, 'webResults')?.flatMap((r) => { if (!isRecord(r)) return []; const t = stringField(r, 'title'); const u = stringField(r, 'url'); return t === undefined || u === undefined ? [] : [{ title: t, url: u }] })
      const fp = stringListField(value, 'filePaths'); const an = stringListField(value, 'annotations')
      return { kind: 'search', query: stringField(value, 'query') ?? '', ...(tn === 'search' || tn === 'grep' || tn === 'glob' || tn === 'web_search' ? { toolName: tn } : {}), ...pickFields(value, ['content'], ['numFiles', 'numMatches', 'durationMs'], ['truncated']), ...(fp === undefined ? {} : { filePaths: fp }), ...(an === undefined ? {} : { annotations: an }), ...(wr === undefined ? {} : { webResults: wr }), ...(mode === 'content' || mode === 'files_with_matches' || mode === 'count' ? { mode } : {}) } as SearchToolDetail
    }
    case 'fetch': return { kind: 'fetch', url: stringField(value, 'url') ?? '', ...pickFields(value, ['prompt', 'result', 'codeText'], ['code', 'bytes', 'durationMs'], []) } as FetchToolDetail
    case 'worktree_setup': {
      const commands = (arrayField<unknown>(value, 'commands') ?? []).flatMap((r, i) => { if (!isRecord(r)) return []; const st = stringField(r, 'status'); const e = r['exitCode']; return [{ index: numberField(r, 'index') ?? i, command: stringField(r, 'command') ?? '', cwd: stringField(r, 'cwd') ?? '', log: stringField(r, 'log') ?? '', status: st === 'completed' || st === 'failed' ? st : 'running', exitCode: typeof e === 'number' && Number.isFinite(e) ? e : null, ...pickFields(r, [], ['durationMs'], []) }] })
      return { kind: 'worktree_setup', worktreePath: stringField(value, 'worktreePath') ?? '', branchName: stringField(value, 'branchName') ?? '', log: stringField(value, 'log') ?? '', commands, ...pickFields(value, [], [], ['truncated']) } as WorktreeSetupToolDetail
    }
    case 'sub_agent': {
      const actions = arrayField<unknown>(value, 'actions')?.flatMap((r, i) => { if (!isRecord(r)) return []; const t = stringField(r, 'toolName'); return t === undefined ? [] : [{ index: numberField(r, 'index') ?? i, toolName: t, ...pickFields(r, ['summary'], [], []) }] })
      return { kind: 'sub_agent', ...pickFields(value, ['subAgentType', 'description', 'childSessionId', 'log'], [], []), ...(actions === undefined ? {} : { actions }) } as SubAgentToolDetail
    }
    case 'plain_text': return { kind: 'plain_text', ...pickFields(value, ['label', 'text', 'icon'], [], []) } as PlainTextToolDetail
    case 'plan': return { kind: 'plan', text: stringField(value, 'text') ?? '' }
    default: return { kind: 'unknown', input: value['input'], output: value['output'] }
  }
}
/** Normalize one plan row; text-less rows are dropped by the caller. */
function taskItemOf(value: unknown): PaseoTaskItem | undefined {
  if (!isRecord(value)) return undefined
  const text = stringField(value, 'text'); if (text === undefined || text.length === 0) return undefined
  const status = stringField(value, 'status')
  return { text, completed: booleanField(value, 'completed') ?? status === 'completed', ...pickFields(value, ['id', 'activeForm'], [], []), ...(status === 'pending' || status === 'in_progress' || status === 'completed' ? { status } : {}) }
}
/** Normalize one `AgentTimelineItem` to its `kind`-tagged form; junk/unknown `type` yields `undefined` (caller drops it). */
export function timelineItemOf(value: unknown): PaseoTimelineEntry | undefined {
  if (!isRecord(value)) return undefined
  switch (stringField(value, 'type')) {
    case 'user_message': { const images = arrayField<unknown>(value, 'images')?.flatMap((r) => { if (!isRecord(r)) return []; const id = stringField(r, 'id'); return id === undefined ? [] : [{ id, fileName: stringField(r, 'fileName') ?? '', mimeType: stringField(r, 'mimeType') ?? '', size: numberField(r, 'size') ?? 0, path: stringField(r, 'path') ?? '' }] }); return { kind: 'user_message', text: stringField(value, 'text') ?? '', ...pickFields(value, ['messageId', 'clientMessageId'], [], []), ...(images === undefined ? {} : { images }) } }
    case 'assistant_message': return { kind: 'assistant_message', text: stringField(value, 'text') ?? '', ...pickFields(value, ['messageId'], [], []) }
    case 'reasoning': return { kind: 'reasoning', text: stringField(value, 'text') ?? '' }
    case 'tool_call': {
      const callId = stringField(value, 'callId'); if (callId === undefined) return undefined
      const status = stringField(value, 'status'); const mcp = mcpIdentityOf(value)
      const detail = toolCallDetailOf(value['detail']) ?? { kind: 'unknown', input: value['detail'], output: undefined } satisfies UnknownToolDetail
      return { kind: 'tool_call', callId, name: stringField(value, 'name') ?? '', status: status === 'completed' || status === 'failed' || status === 'canceled' ? status : 'running', detail, ...(mcp === undefined ? {} : { mcp }), ...(isRecord(value['metadata']) ? { metadata: value['metadata'] } : {}) }
    }
    case 'todo': return { kind: 'todo', items: (arrayField<unknown>(value, 'items') ?? []).flatMap((r) => { const t = taskItemOf(r); return t === undefined ? [] : [t] }) }
    case 'error': return { kind: 'error', message: stringField(value, 'message') ?? '' }
    case 'notification': { const l = stringField(value, 'level'); return { kind: 'notification', level: l === 'warning' || l === 'error' ? l : 'info', message: stringField(value, 'message') ?? '' } }
    case 'compaction': { const st = stringField(value, 'status'); const tr = stringField(value, 'trigger'); return { kind: 'compaction', status: st === 'loading' ? 'loading' : 'completed', ...(tr === 'auto' || tr === 'manual' ? { trigger: tr } : {}), ...pickFields(value, [], ['preTokens'], []) } }
    case 'plugin': return { kind: 'plugin', id: stringField(value, 'id') ?? '', pluginId: stringField(value, 'pluginId') ?? '', pluginKind: stringField(value, 'kind') ?? '', version: numberField(value, 'version') ?? 0, data: value['data'] }
    case 'provider_switch': { const c = value['context']; return { kind: 'provider_switch', fromProvider: stringField(value, 'fromProvider') ?? '', toProvider: stringField(value, 'toProvider') ?? '', fromModel: stringField(value, 'fromModel') ?? null, toModel: stringField(value, 'toModel') ?? null, fromSessionId: stringField(value, 'fromSessionId') ?? null, toSessionId: stringField(value, 'toSessionId') ?? null, ...(isRecord(c) ? { context: { includedItems: numberField(c, 'includedItems') ?? 0, truncated: booleanField(c, 'truncated') ?? false, charCount: numberField(c, 'charCount') ?? 0, budgetChars: numberField(c, 'budgetChars') ?? 0 } } : {}) } }
    default: return undefined
  }
}
/** Timeline list (bare array or `{items}`/`{timeline}` envelope), dropping junk rows. */
export function timelineListOf(payload: unknown): PaseoTimelineEntry[] { const l = Array.isArray(payload) ? payload : arrayField(payload, 'items') ?? arrayField(payload, 'timeline') ?? []; return l.flatMap((r) => { const t = timelineItemOf(r); return t === undefined ? [] : [t] }) }
/** Permission request (or a `{request}` envelope); `undefined` without id + name. Unknown kind reads as `other`. */
export function permissionRequestOf(value: unknown): PaseoPermissionRequestRow | undefined {
  const s = isRecord(value) && isRecord(value['request']) ? value['request'] : value; if (!isRecord(s)) return undefined
  const id = stringField(s, 'id'); const name = stringField(s, 'name'); if (id === undefined || name === undefined) return undefined
  const kind = stringField(s, 'kind'); const detail = toolCallDetailOf(s['detail'])
  const actions = arrayField<unknown>(s, 'actions')?.flatMap((r) => { if (!isRecord(r)) return []; const aid = stringField(r, 'id'); const label = stringField(r, 'label'); const b = stringField(r, 'behavior'); if (aid === undefined || label === undefined || (b !== 'allow' && b !== 'deny')) return []; const v = stringField(r, 'variant'); const it = stringField(r, 'intent'); return [{ id: aid, label, behavior: b, ...(v === 'primary' || v === 'secondary' || v === 'danger' ? { variant: v } : {}), ...(it === 'implement' || it === 'implement_resume' || it === 'dismiss' ? { intent: it } : {}) } satisfies PaseoPermissionActionRow] })
  return { id, name, provider: stringField(s, 'provider') ?? '', kind: kind === 'tool' || kind === 'plan' || kind === 'question' || kind === 'mode' ? kind : 'other', ...pickFields(s, ['title', 'description'], [], []), ...(isRecord(s['input']) ? { input: s['input'] } : {}), ...(isRecord(s['metadata']) ? { metadata: s['metadata'] } : {}), ...(detail === undefined ? {} : { detail }), ...(actions === undefined ? {} : { actions }) } as PaseoPermissionRequestRow
}
/** Command list; a row omitting `kind` is treated as a command, rows without a name are dropped. */
export function commandListOf(payload: unknown): PaseoAgentCommand[] { const rows = arrayField(payload, 'commands') ?? []; return rows.flatMap((r) => { if (!isRecord(r)) return []; const n = stringField(r, 'name'); return n === undefined || n.length === 0 ? [] : [{ name: n, description: stringField(r, 'description') ?? '', argumentHint: stringField(r, 'argumentHint') ?? '', kind: stringField(r, 'kind') === 'skill' ? 'skill' : 'command' } satisfies PaseoAgentCommand] }) }
/** One queued prompt; `undefined` when it has no id. */
function queueItemOf(value: unknown): PaseoQueueItem | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id'); if (id === undefined) return undefined
  const sv = value['sender']; const sk = isRecord(sv) ? stringField(sv, 'kind') : undefined
  const sender = sk === 'user' ? 'user' : sk === 'agent_message' ? 'agent' : sk === 'agent_notification' ? 'notification' : 'other'
  const label = isRecord(sv) ? stringField(sv, 'title') : undefined; const state = stringField(value, 'state')
  return { id, seq: numberField(value, 'seq') ?? 0, text: stringField(value, 'text') ?? '', sender, ...(label === undefined ? {} : { senderLabel: label }), held: value['held'] === true, state: state === 'dispatching' ? 'dispatching' : 'queued' }
}
/** Queue listing (`{held, items}` or bare array), ordered by `seq`. */
export function queueSnapshotOf(payload: unknown): PaseoQueueSnapshot { const items = Array.isArray(payload) ? payload : arrayField(payload, 'items') ?? []; const held = isRecord(payload) && payload['held'] === true; const rows = items.flatMap((i) => { const r = queueItemOf(i); return r === undefined ? [] : [r] }); return { held, items: rows.sort((a, b) => a.seq - b.seq) } }
/** Background-task list, keeping each wire item (with its stop token) for the stop call. */
export function backgroundListOf(payload: unknown): PaseoBackgroundItem[] {
  const items = Array.isArray(payload) ? payload : arrayField(payload, 'items') ?? []
  return items.flatMap((value) => {
    if (!isRecord(value)) return []
    const id = stringField(value, 'id'); if (id === undefined) return []
    const description = stringField(value, 'description'); const command = stringField(value, 'command'); const kind = stringField(value, 'kind') ?? 'task'
    const title = description !== undefined && description.length > 0 ? description : command !== undefined && command.length > 0 ? command : kind
    const rawStatus = stringField(value, 'status')
    const status = rawStatus !== undefined && rawStatus.length > 0 ? rawStatus : 'running'
    const canStop = booleanField(value, 'canStop')
    return [{ id, title, ...(description === undefined ? {} : { description }), status, kind, ...pickFields(value, ['command', 'startedAt'], [], []), ...(canStop === undefined ? {} : { canStop }), wire: value as unknown as PaseoBackgroundWorkWire } satisfies PaseoBackgroundItem]
  })
}
/** ISO timestamp to epoch ms, or 0 when unparseable. */
function epochOf(value: unknown): number { const t = typeof value === 'string' ? value : undefined; if (t === undefined) return 0; const p = Date.parse(t); return Number.isFinite(p) ? p : 0 }
/** One provider subagent descriptor; `undefined` without an id. Unknown status reads as running. */
export function subagentOf(value: unknown): PaseoSubagentDescriptor | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id'); if (id === undefined) return undefined
  const status = stringField(value, 'status')
  return { id, parentId: stringField(value, 'parentSubagentId') ?? null, parentAgentId: stringField(value, 'parentAgentId') ?? null, ...pickFields(value, ['provider'], [], []), title: stringField(value, 'title') ?? null, description: stringField(value, 'description') ?? null, subtitle: stringField(value, 'subtitle') ?? null, cwd: stringField(value, 'cwd') ?? null, status: status === 'completed' || status === 'failed' || status === 'canceled' ? status : 'running', toolCallId: stringField(value, 'toolCallId') ?? null, createdAt: epochOf(value['createdAt']), updatedAt: epochOf(value['updatedAt']), archivedAt: stringField(value, 'archivedAt') ?? null } as PaseoSubagentDescriptor
}
/** Provider subagent descriptors out of a list response. */
export function subagentListOf(payload: unknown): PaseoSubagentDescriptor[] { const rows = Array.isArray(payload) ? payload : arrayField(payload, 'subagents') ?? []; return rows.flatMap((v) => { const d = subagentOf(v); return d === undefined ? [] : [d] }) }
/** Uploaded-file record from a `file.upload.response` payload; throws the daemon's reason (deliberately the one throwing reader). */
export function uploadedFileOf(payload: unknown): PaseoUploadedFile {
  const file = isRecord(payload) ? payload['file'] : undefined
  if (!isRecord(file)) { const reason = isRecord(payload) ? stringField(payload, 'error') : undefined; throw new Error(reason === undefined || reason.length === 0 ? 'the daemon did not accept the upload' : reason) }
  return { id: stringField(file, 'id') ?? '', fileName: stringField(file, 'fileName') ?? '', mimeType: stringField(file, 'mimeType') ?? 'application/octet-stream', size: numberField(file, 'size') ?? 0, path: stringField(file, 'path') ?? '' }
}
/** Normalize one account usage report; `undefined` without a known status (available/unavailable/error/not_fetched). */
export function usageReportOf(value: unknown): PaseoUsageReport | undefined { if (!isRecord(value)) return undefined; const s = stringField(value, 'status'); return s === 'available' || s === 'unavailable' || s === 'error' || s === 'not_fetched' ? value as unknown as PaseoUsageReport : undefined }
/** Normalize one usage report entry; `undefined` without id or a normalizable report. */
export function usageReportEntryOf(value: unknown): PaseoUsageReportEntry | undefined { if (!isRecord(value) || stringField(value, 'id') === undefined || usageReportOf(value['report']) === undefined) return undefined; return value as unknown as PaseoUsageReportEntry }
/** Usage report entries from a list response (bare array or `{reports}`/`{entries}`/`{items}`). */
export function usageReportListOf(payload: unknown): PaseoUsageReportEntry[] { const l = Array.isArray(payload) ? payload : arrayField(payload, 'reports') ?? arrayField(payload, 'entries') ?? arrayField(payload, 'items') ?? []; return l.flatMap((r) => { const e = usageReportEntryOf(r); return e === undefined ? [] : [e] }) }
