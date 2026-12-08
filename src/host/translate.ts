/**
 * Pure translation: one Paseo timeline item → the pieces DSH stores.
 *
 * Nothing here touches the network, the Session or a clock, so every rule is
 * unit-testable from a fixture. The translation is deliberately lossy in one
 * direction only: fields the DSH cards do not draw are dropped from `meta`,
 * while the agent's own argument JSON is preserved verbatim for inspection.
 *
 * @module all-agents-in-dsh/host/translate
 */

import {
  EDIT_TOOL,
  FETCH_TOOL,
  GENERIC_TOOL,
  READ_TOOL,
  SEARCH_TOOL,
  SHELL_TOOL,
  TASK_TOOL,
  WRITE_TOOL,
  type AaidPlanItem,
  type AaidToolMeta,
  type AaidToolName,
} from '../shared/tools.ts'
import type { AaidNoticeKind, AaidNoticeLevel } from '../shared/events.ts'
import type { PasetoToolCallDetail, PaseoTaskItem, PaseoTimelineItem } from './paseo/model.ts'

/** Largest text field retained from one tool result (characters). */
export const MAX_FIELD_CHARS = 60_000

/** One external tool call, normalized for the DSH tool plane. */
export interface TranslatedToolCall {
  /** Paseo's call id, reused as the DSH `ToolCallId` so both sides correlate. */
  readonly callId: string
  /** Synthetic wire name that selects our tool card. */
  readonly name: AaidToolName
  /** The agent's own arguments, JSON-encoded, kept for the inspect view. */
  readonly argumentsJson: string
  /** Display payload carried on the DSH `tool/result` event. */
  readonly meta: AaidToolMeta
  /** Short model-facing text of the result; our adapter never reads it back. */
  readonly summary: string
  /** Whether the external call failed or was canceled. */
  readonly isError: boolean
  /** Lifecycle state reported by Paseo. */
  readonly status: 'running' | 'completed' | 'failed' | 'canceled'
}

/** Which tool card one detail variant maps to. */
function toolNameOf(detail: PasetoToolCallDetail): AaidToolName {
  switch (detail.type) {
    case 'shell': return SHELL_TOOL
    case 'read': return READ_TOOL
    case 'edit': return EDIT_TOOL
    case 'write': return WRITE_TOOL
    case 'search': return SEARCH_TOOL
    case 'fetch': return FETCH_TOOL
    case 'sub_agent':
    case 'worktree_setup': return TASK_TOOL
    default: return GENERIC_TOOL
  }
}

/** Read a string member from a detail bag. */
function textOf(detail: PasetoToolCallDetail, key: string): string | undefined {
  const value = detail[key]
  return typeof value === 'string' ? truncate(value) : undefined
}

/** Read a number member from a detail bag. */
function numberOf(detail: PasetoToolCallDetail, key: string): number | undefined {
  const value = detail[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Read a string array member from a detail bag. */
function stringsOf(detail: PasetoToolCallDetail, key: string): string[] | undefined {
  const value = detail[key]
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined
}

/** Clamp one retained text field. */
export function truncate(value: string): string {
  return value.length <= MAX_FIELD_CHARS
    ? value
    : `${value.slice(0, MAX_FIELD_CHARS)}\n… [truncated ${value.length - MAX_FIELD_CHARS} characters]`
}

/** Build the display payload and model-facing summary for one detail variant. */
function metaOf(item: PaseoTimelineItem, detail: PasetoToolCallDetail): { meta: AaidToolMeta; summary: string } {
  switch (detail.type) {
    case 'shell': {
      const command = textOf(detail, 'command') ?? ''
      const output = textOf(detail, 'output')
      const exitCode = numberOf(detail, 'exitCode')
      return {
        meta: {
          kind: 'shell',
          command,
          ...optional('cwd', textOf(detail, 'cwd')),
          ...optional('output', output),
          ...(detail['exitCode'] === null ? { exitCode: null } : optional('exitCode', exitCode)),
        },
        summary: exitCode !== undefined && exitCode !== 0 ? `exit ${exitCode}` : command,
      }
    }
    case 'read': {
      const filePath = textOf(detail, 'filePath') ?? ''
      const content = textOf(detail, 'content')
      return {
        meta: {
          kind: 'read',
          filePath,
          ...optional('offset', numberOf(detail, 'offset')),
          ...optional('limit', numberOf(detail, 'limit')),
          ...optional('content', content),
        },
        summary: filePath,
      }
    }
    case 'edit': {
      const filePath = textOf(detail, 'filePath') ?? ''
      return {
        meta: {
          kind: 'edit',
          filePath,
          ...optional('oldString', textOf(detail, 'oldString')),
          ...optional('newString', textOf(detail, 'newString')),
          ...optional('unifiedDiff', textOf(detail, 'unifiedDiff')),
        },
        summary: filePath,
      }
    }
    case 'write': {
      const filePath = textOf(detail, 'filePath') ?? ''
      return {
        meta: { kind: 'write', filePath, ...optional('content', textOf(detail, 'content')) },
        summary: filePath,
      }
    }
    case 'search': {
      const query = textOf(detail, 'query') ?? ''
      const filePaths = stringsOf(detail, 'filePaths')
      const webResults = Array.isArray(detail['webResults'])
        ? detail['webResults'].flatMap((entry) => {
            if (typeof entry !== 'object' || entry === null) return []
            const record = entry as { title?: unknown; url?: unknown }
            const title = typeof record.title === 'string' ? record.title : undefined
            const url = typeof record.url === 'string' ? record.url : undefined
            if (title === undefined && url === undefined) return []
            return [{ title: title ?? url ?? '', ...(url === undefined ? {} : { url }) }]
          })
        : undefined
      const hits = [
        ...(webResults ?? []),
        ...(filePaths ?? []).map(path => ({ title: path, path })),
      ]
      return {
        meta: {
          kind: 'search',
          query,
          ...optional('toolName', textOf(detail, 'toolName')),
          ...(hits.length === 0 ? {} : { hits }),
          ...optional('numFiles', numberOf(detail, 'numFiles')),
          ...optional('numMatches', numberOf(detail, 'numMatches')),
          ...optional('content', textOf(detail, 'content')),
        },
        summary: query,
      }
    }
    case 'fetch': {
      const url = textOf(detail, 'url') ?? ''
      return {
        meta: {
          kind: 'fetch',
          url,
          ...optional('code', numberOf(detail, 'code')),
          ...optional('codeText', textOf(detail, 'codeText')),
          ...optional('bytes', numberOf(detail, 'bytes')),
          ...optional('result', textOf(detail, 'result')),
        },
        summary: url,
      }
    }
    case 'sub_agent': {
      const description = textOf(detail, 'description')
      return {
        meta: {
          kind: 'task',
          ...optional('description', description),
          ...optional('subAgentType', textOf(detail, 'subAgentType')),
          ...optional('childSessionId', textOf(detail, 'childSessionId')),
          ...optional('log', textOf(detail, 'log')),
        },
        summary: description ?? item.name,
      }
    }
    case 'worktree_setup': {
      const worktreePath = textOf(detail, 'worktreePath') ?? ''
      const branchName = textOf(detail, 'branchName')
      return {
        meta: {
          kind: 'task',
          description: branchName === undefined ? worktreePath : `${branchName} → ${worktreePath}`,
          ...optional('log', textOf(detail, 'log')),
        },
        summary: worktreePath,
      }
    }
    case 'plan': {
      const text = textOf(detail, 'text') ?? ''
      return {
        meta: { kind: 'generic', toolName: item.name, label: 'Plan', text },
        summary: firstLine(text),
      }
    }
    case 'plain_text': {
      const text = textOf(detail, 'text') ?? ''
      return {
        meta: {
          kind: 'generic',
          toolName: item.name,
          ...optional('label', textOf(detail, 'label')),
          ...optional('text', text),
        },
        summary: firstLine(text) || (textOf(detail, 'label') ?? item.name),
      }
    }
    default: {
      const text = textOf(detail, 'text')
      const label = textOf(detail, 'label')
      return {
        meta: {
          kind: 'generic',
          toolName: item.name,
          ...optional('label', label),
          ...optional('text', text),
          input: itemInput(detail),
          output: itemOutput(detail),
        },
        summary: firstLine(text ?? '') || label || item.name,
      }
    }
  }
}

/** First non-empty line of a block of text, clamped for a row summary. */
export function firstLine(text: string): string {
  const line = text.split('\n').find(candidate => candidate.trim().length > 0) ?? ''
  return line.length > 160 ? `${line.slice(0, 160)}…` : line.trim()
}

/** The `input` bag of one unclassified detail, if it has one. */
function itemInput(detail: PasetoToolCallDetail): unknown {
  return detail['input']
}

/** The `output` bag of one unclassified detail, if it has one. */
function itemOutput(detail: PasetoToolCallDetail): unknown {
  return detail['output']
}

/**
 * Translate one Paseo `tool_call` item.
 *
 * @param item - timeline item whose `type` is `tool_call`.
 * @returns the normalized call, or `undefined` when the item names no call.
 */
export function translateToolCall(item: PaseoTimelineItem): TranslatedToolCall | undefined {
  const callId = typeof item.callId === 'string' && item.callId.length > 0 ? item.callId : undefined
  if (callId === undefined) return undefined
  const detail: PasetoToolCallDetail = item.detail !== undefined && typeof item.detail.type === 'string'
    ? item.detail
    : { type: 'unknown' }
  const status = item.status === 'running' || item.status === 'completed' || item.status === 'failed' || item.status === 'canceled'
    ? item.status
    : 'running'
  const { meta, summary } = metaOf(item, detail)
  const argumentsJson = JSON.stringify({
    ...(detail.type === 'shell' ? { command: meta.kind === 'shell' ? meta.command : '' } : {}),
    ...(detail.type === 'read' || detail.type === 'edit' || detail.type === 'write'
      ? { file_path: 'filePath' in meta ? meta.filePath : '' }
      : {}),
    ...(detail.type === 'search' ? { query: meta.kind === 'search' ? meta.query : '' } : {}),
    ...(detail.type === 'fetch' ? { url: meta.kind === 'fetch' ? meta.url : '' } : {}),
    // Everything else stays available for the inspect view.
    detail,
  })
  return {
    callId,
    name: toolNameOf(detail),
    argumentsJson,
    meta,
    summary: summary.length === 0 ? item.name : summary,
    isError: status === 'failed' || status === 'canceled',
    status,
  }
}

/**
 * Translate one Paseo `todo` item into the plan record's rows.
 *
 * @param items - provider task items.
 * @returns normalized rows; empty when the plan was cleared.
 */
export function translatePlan(items: readonly PaseoTaskItem[] | undefined): AaidPlanItem[] {
  if (items === undefined) return []
  return items.map((item) => {
    const status = item.status === 'pending' || item.status === 'in_progress' || item.status === 'completed'
      ? item.status
      : item.completed ? 'completed' : 'pending'
    return {
      text: typeof item.text === 'string' ? item.text : '',
      status,
      ...(typeof item.id === 'string' && item.id.length > 0 ? { id: item.id } : {}),
      ...(typeof item.activeForm === 'string' && item.activeForm.length > 0 ? { activeForm: item.activeForm } : {}),
    }
  }).filter(item => item.text.length > 0)
}

/** One notice translated from a timeline entry. */
export interface TranslatedNotice {
  readonly level: AaidNoticeLevel
  readonly kind: AaidNoticeKind
  readonly message: string
}

/**
 * Translate one `notification` timeline item.
 *
 * @param item - timeline item whose `type` is `notification`.
 * @returns the notice, or `undefined` when the item carries no message.
 */
export function translateNotification(item: PaseoTimelineItem): TranslatedNotice | undefined {
  const message = typeof item.message === 'string' ? item.message.trim() : ''
  if (message.length === 0) return undefined
  const level = item.level === 'error' || item.level === 'warning' ? item.level : 'info'
  return { level, kind: 'generic', message: truncate(message) }
}

/** Spread helper that keeps `undefined` out of optional properties. */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : { [key]: value } as { [P in K]?: V }
}
