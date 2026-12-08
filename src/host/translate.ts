/**
 * Pure translation: one Paseo timeline entry → the pieces DSH stores.
 *
 * Nothing here touches the network, the Session or a clock, so every rule is
 * unit-testable from a fixture. The translation is deliberately lossy in one
 * direction only: fields the DSH cards do not draw are dropped from `meta`,
 * while the agent's own argument JSON is preserved for the inspect view.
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
  type AaidToolMeta,
  type AaidToolName,
} from '../shared/tools.js'
import type { AaidNoticeKind, AaidNoticeLevel, AaidPlanItem } from '../shared/events.js'
import type {
  PasetoToolCallDetail,
  PaseoTaskItem,
  PaseoTimelineItem,
  PasetoToolCallItem,
} from './paseo/model.js'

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

/** Clamp one retained text field. */
export function truncate(value: string): string {
  return value.length <= MAX_FIELD_CHARS
    ? value
    : `${value.slice(0, MAX_FIELD_CHARS)}\n… [truncated ${value.length - MAX_FIELD_CHARS} characters]`
}

/** First non-empty line of a block of text, clamped for a row summary. */
export function firstLine(text: string): string {
  const line = text.split('\n').find(candidate => candidate.trim().length > 0) ?? ''
  const trimmed = line.trim()
  return trimmed.length > 160 ? `${trimmed.slice(0, 160)}…` : trimmed
}

/** Build the display payload and row summary for one detail variant. */
function metaOf(item: PasetoToolCallItem): { meta: AaidToolMeta; summary: string } {
  const detail = item.detail
  switch (detail.type) {
    case 'shell': {
      const output = detail.output === undefined ? undefined : truncate(detail.output)
      return {
        meta: {
          kind: 'shell',
          command: truncate(detail.command),
          ...(detail.cwd === undefined ? {} : { cwd: detail.cwd }),
          ...(output === undefined ? {} : { output }),
          ...(detail.exitCode === undefined ? {} : { exitCode: detail.exitCode }),
        },
        summary: detail.exitCode !== null && detail.exitCode !== undefined && detail.exitCode !== 0
          ? `exit ${detail.exitCode}`
          : firstLine(detail.command),
      }
    }
    case 'read': {
      return {
        meta: {
          kind: 'read',
          filePath: detail.filePath,
          ...(detail.content === undefined ? {} : { content: truncate(detail.content) }),
          ...(detail.offset === undefined ? {} : { offset: detail.offset }),
          ...(detail.limit === undefined ? {} : { limit: detail.limit }),
        },
        summary: detail.filePath,
      }
    }
    case 'edit': {
      return {
        meta: {
          kind: 'edit',
          filePath: detail.filePath,
          ...(detail.oldString === undefined ? {} : { oldString: truncate(detail.oldString) }),
          ...(detail.newString === undefined ? {} : { newString: truncate(detail.newString) }),
          ...(detail.unifiedDiff === undefined ? {} : { unifiedDiff: truncate(detail.unifiedDiff) }),
        },
        summary: detail.filePath,
      }
    }
    case 'write': {
      return {
        meta: {
          kind: 'write',
          filePath: detail.filePath,
          ...(detail.content === undefined ? {} : { content: truncate(detail.content) }),
        },
        summary: detail.filePath,
      }
    }
    case 'search': {
      const hits = [
        ...(detail.webResults ?? []).map(result => ({ title: result.title, url: result.url })),
        ...(detail.filePaths ?? []).map(path => ({ title: path, path })),
      ]
      return {
        meta: {
          kind: 'search',
          query: detail.query,
          ...(detail.toolName === undefined ? {} : { toolName: detail.toolName }),
          ...(hits.length === 0 ? {} : { hits }),
          ...(detail.numFiles === undefined ? {} : { numFiles: detail.numFiles }),
          ...(detail.numMatches === undefined ? {} : { numMatches: detail.numMatches }),
          ...(detail.content === undefined ? {} : { content: truncate(detail.content) }),
        },
        summary: firstLine(detail.query),
      }
    }
    case 'fetch': {
      return {
        meta: {
          kind: 'fetch',
          url: detail.url,
          ...(detail.code === undefined ? {} : { code: detail.code }),
          ...(detail.codeText === undefined ? {} : { codeText: detail.codeText }),
          ...(detail.bytes === undefined ? {} : { bytes: detail.bytes }),
          ...(detail.result === undefined ? {} : { result: truncate(detail.result) }),
        },
        summary: detail.url,
      }
    }
    case 'sub_agent': {
      return {
        meta: {
          kind: 'task',
          ...(detail.description === undefined ? {} : { description: detail.description }),
          ...(detail.subAgentType === undefined ? {} : { subAgentType: detail.subAgentType }),
          ...(detail.childSessionId === undefined ? {} : { childSessionId: detail.childSessionId }),
          ...(detail.log === undefined ? {} : { log: truncate(detail.log) }),
        },
        summary: detail.description ?? item.name,
      }
    }
    case 'worktree_setup': {
      return {
        meta: {
          kind: 'task',
          description: `${detail.branchName} → ${detail.worktreePath}`,
          log: truncate(detail.log),
        },
        summary: detail.worktreePath,
      }
    }
    case 'plan': {
      return {
        meta: { kind: 'generic', toolName: item.name, label: 'Plan', text: truncate(detail.text) },
        summary: firstLine(detail.text),
      }
    }
    case 'plain_text': {
      return {
        meta: {
          kind: 'generic',
          toolName: item.name,
          ...(detail.label === undefined ? {} : { label: detail.label }),
          ...(detail.text === undefined ? {} : { text: truncate(detail.text) }),
        },
        summary: firstLine(detail.text ?? '') || detail.label || item.name,
      }
    }
    default: {
      return {
        meta: { kind: 'generic', toolName: item.name, input: detail.input, output: detail.output },
        summary: item.name,
      }
    }
  }
}

/** The agent's own arguments, JSON-encoded for the inspect view. */
function argumentsOf(item: PasetoToolCallItem): string {
  const detail = item.detail
  const bag: Record<string, unknown> = {}
  switch (detail.type) {
    case 'shell': bag['command'] = detail.command; break
    case 'read':
    case 'edit':
    case 'write': bag['file_path'] = detail.filePath; break
    case 'search': bag['query'] = detail.query; break
    case 'fetch': bag['url'] = detail.url; break
    default: break
  }
  bag['detail'] = detail
  try {
    return JSON.stringify(bag)
  } catch {
    return JSON.stringify({ name: item.name })
  }
}

/**
 * Translate one Paseo `tool_call` entry.
 *
 * @param item - timeline entry whose `type` is `tool_call`.
 * @returns the normalized call.
 */
export function translateToolCall(item: PasetoToolCallItem): TranslatedToolCall {
  const { meta, summary } = metaOf(item)
  return {
    callId: item.callId,
    name: toolNameOf(item.detail),
    argumentsJson: argumentsOf(item),
    meta,
    summary: summary.length === 0 ? item.name : summary,
    isError: item.status === 'failed' || item.status === 'canceled',
    status: item.status,
  }
}

/**
 * Translate one Paseo `todo` entry into plan rows.
 *
 * @param items - provider task items.
 * @returns normalized rows; empty when the plan was cleared.
 */
export function translatePlan(items: readonly PaseoTaskItem[] | undefined): AaidPlanItem[] {
  if (items === undefined) return []
  return items.flatMap((item) => {
    const text = typeof item.text === 'string' ? item.text.trim() : ''
    if (text.length === 0) return []
    const status = item.status === 'pending' || item.status === 'in_progress' || item.status === 'completed'
      ? item.status
      : item.completed ? 'completed' : 'pending'
    return [{
      text,
      status,
      ...(item.id === undefined || item.id.length === 0 ? {} : { id: item.id }),
      ...(item.activeForm === undefined || item.activeForm.length === 0 ? {} : { activeForm: item.activeForm }),
    }]
  })
}

/** One notice translated from a timeline entry. */
export interface TranslatedNotice {
  readonly level: AaidNoticeLevel
  readonly kind: AaidNoticeKind
  readonly message: string
}

/**
 * Translate one `notification` timeline entry.
 *
 * @param level - provider-reported level.
 * @param message - provider-reported text.
 * @returns the notice, or `undefined` when the message is empty.
 */
export function translateNotification(level: string, message: string): TranslatedNotice | undefined {
  const text = message.trim()
  if (text.length === 0) return undefined
  return {
    level: level === 'error' || level === 'warning' ? level : 'info',
    kind: 'generic',
    message: truncate(text),
  }
}

/**
 * Summarize one non-text timeline entry for the debug log.
 *
 * @param item - any timeline entry.
 * @returns a short diagnostic label.
 */
export function timelineLabel(item: PaseoTimelineItem): string {
  return item.type
}
