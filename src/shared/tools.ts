/**
 * The synthetic tool vocabulary: what a Paseo tool call looks like once it is a
 * DSH tool call.
 *
 * Two halves share this file by *type only*:
 * * the Host half builds these payloads from Paseo's `ToolCallDetail`;
 * * the browser half renders them through native-looking tool cards.
 *
 * Why synthetic names instead of the agent's own tool names: DSH's shipped
 * tool views are keyed by wire tool name, and a keyed entry REPLACES the shipped
 * renderer. Naming our calls `bash` or `edit` would silently shadow the native
 * card with our own approximation of it. A private namespace (`aaid_*`) keeps
 * the shipped views untouched and lets us own exactly the rows we draw.
 *
 * @module all-agents-in-dsh/shared/tools
 */

/** Wire name of a shell-command call. */
export const SHELL_TOOL = 'aaid_shell'
/** Wire name of a file-read call. */
export const READ_TOOL = 'aaid_read'
/** Wire name of a file-edit call. */
export const EDIT_TOOL = 'aaid_edit'
/** Wire name of a whole-file write call. */
export const WRITE_TOOL = 'aaid_write'
/** Wire name of a search call (content search, file glob, or web search). */
export const SEARCH_TOOL = 'aaid_search'
/** Wire name of a URL fetch call. */
export const FETCH_TOOL = 'aaid_fetch'
/** Wire name of a delegated sub-agent call. */
export const TASK_TOOL = 'aaid_task'
/** Wire name of a call whose detail Paseo could not classify. */
export const GENERIC_TOOL = 'aaid_tool'

/** Every synthetic wire name this plugin executes. */
export const AAID_TOOL_NAMES = [
  SHELL_TOOL,
  READ_TOOL,
  EDIT_TOOL,
  WRITE_TOOL,
  SEARCH_TOOL,
  FETCH_TOOL,
  TASK_TOOL,
  GENERIC_TOOL,
] as const

/** One synthetic wire name. */
export type AaidToolName = typeof AAID_TOOL_NAMES[number]

/** A shell command the external agent ran. */
export interface AaidShellMeta {
  readonly kind: 'shell'
  readonly command: string
  readonly cwd?: string
  readonly output?: string
  readonly exitCode?: number | null
}

/** A file the external agent read. */
export interface AaidReadMeta {
  readonly kind: 'read'
  readonly filePath: string
  readonly offset?: number
  readonly limit?: number
  readonly content?: string
}

/** A file the external agent changed. */
export interface AaidEditMeta {
  readonly kind: 'edit'
  readonly filePath: string
  readonly oldString?: string
  readonly newString?: string
  readonly unifiedDiff?: string
}

/** A file the external agent wrote whole. */
export interface AaidWriteMeta {
  readonly kind: 'write'
  readonly filePath: string
  readonly content?: string
}

/** One file the external agent's search matched. */
export interface AaidSearchHit {
  readonly title: string
  readonly url?: string
  readonly path?: string
}

/** A search the external agent ran (content, glob, or web). */
export interface AaidSearchMeta {
  readonly kind: 'search'
  readonly query: string
  /** Provider tool name when it is worth showing (`grep`, `glob`, `web_search`). */
  readonly toolName?: string
  readonly hits?: readonly AaidSearchHit[]
  readonly numFiles?: number
  readonly numMatches?: number
  readonly content?: string
}

/** A URL the external agent fetched. */
export interface AaidFetchMeta {
  readonly kind: 'fetch'
  readonly url: string
  readonly code?: number
  readonly codeText?: string
  readonly bytes?: number
  readonly result?: string
}

/** A sub-agent the external agent started. */
export interface AaidTaskMeta {
  readonly kind: 'task'
  readonly description?: string
  readonly subAgentType?: string
  readonly childSessionId?: string
  readonly log?: string
}

/** A call Paseo could not classify, or one with no dedicated card. */
export interface AaidGenericMeta {
  readonly kind: 'generic'
  readonly label?: string
  readonly text?: string
  readonly toolName?: string
  readonly input?: unknown
  readonly output?: unknown
}

/** The `meta` payload every synthetic tool result carries. */
export type AaidToolMeta =
  | AaidShellMeta
  | AaidReadMeta
  | AaidEditMeta
  | AaidWriteMeta
  | AaidSearchMeta
  | AaidFetchMeta
  | AaidTaskMeta
  | AaidGenericMeta

/** The wire name that carries one meta kind. */
export function toolNameForMetaKind(kind: AaidToolMeta['kind']): AaidToolName {
  switch (kind) {
    case 'shell': return SHELL_TOOL
    case 'read': return READ_TOOL
    case 'edit': return EDIT_TOOL
    case 'write': return WRITE_TOOL
    case 'search': return SEARCH_TOOL
    case 'fetch': return FETCH_TOOL
    case 'task': return TASK_TOOL
    case 'generic': return GENERIC_TOOL
  }
}

/** Narrow a tool result `meta` value to our vocabulary. */
export function isAaidToolMeta(value: unknown): value is AaidToolMeta {
  if (typeof value !== 'object' || value === null) return false
  const kind = (value as { kind?: unknown }).kind
  return kind === 'shell' || kind === 'read' || kind === 'edit' || kind === 'write'
    || kind === 'search' || kind === 'fetch' || kind === 'task' || kind === 'generic'
}
