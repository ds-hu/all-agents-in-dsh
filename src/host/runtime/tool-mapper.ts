/**
 * Pure mapping from one Paseo `tool_call` entry to the DSH tool plane (ENGINE-DESIGN §3):
 * wire name, `tool/call` arguments, the assistant `tool-call` block, and the settled
 * `tool/result` payload. Native names reuse DSH's own cards, so their args/meta must satisfy
 * the card models exactly; anything that cannot degrades at call time to `paseo_tool` with the
 * raw detail, and a result with no valid meta keeps the native name + raw text. Malformed
 * detail never throws — only settling a `running` item throws. No `aaid_*` name is emitted.
 * @module all-agents-in-dsh/host/runtime/tool-mapper
 */
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolCallBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEventMap, SurfaceIntent } from '@deepseek-ai/dsh-session'
import { arrayField, booleanField, isRecord, mcpIdentityOf, numberField, stringField, type PaseoMcpIdentity, type PaseoToolCallTimelineEntry } from '../paseo/normalizer.js'
/** One normalized tool-call entry plus the `failed` payload the normalizer leaves to the caller. */
export type ToolCallTimelineItem = PaseoToolCallTimelineEntry & { readonly error?: unknown }
/** The eight wire names DSH's native tool cards own. */
export type NativeToolWireName = 'bash' | 'read' | 'edit' | 'write' | 'grep' | 'glob' | 'web_search' | 'web_fetch'
/** The five Paseo-only wire names, rendered by AAID's own tool views. */
export type PaseoToolWireName = 'paseo_subagent' | 'paseo_worktree_setup' | 'paseo_plan' | 'paseo_mcp' | 'paseo_tool'
/** Every wire name this mapper can emit. */
export type ToolWireName = NativeToolWireName | PaseoToolWireName
/** The one assistant-message block carrying a call: `{type:'tool-call',id,name,arguments}`, arguments a JSON string. */
export type ToolContentBlock = ToolCallBlock
/** Failure identity carried outside the message on an error `tool/result` (only when `isError`). */
export interface ToolResultErrorInfo { readonly name: string; readonly code: string; readonly reason?: string }
/** One settled tool result before it is wrapped in an event. */
export interface MappedToolResult {
  /** Single text block of the result message (real output, never a summary). */
  readonly text: string
  /** Card payload; absent when no valid meta exists (generic card shows the text). */
  readonly meta?: Record<string, unknown>
  readonly isError: boolean
  readonly error?: ToolResultErrorInfo
}
/** Payload of a `tool/result` session event. */
export type ToolResultData = SessionEventMap['tool/result']
/** Append-ready event: pass `data`/`options` straight to `session.append('tool/result', data, options)`. */
export interface ToolResultAppend { readonly data: ToolResultData; readonly options: SurfaceIntent<'tool/result'> }
/** Largest retained text field from one tool result (characters). */
export const MAX_FIELD_CHARS = 60_000
/** Byte ceiling for a serialized `tool/result.meta` (256 KiB). */
export const MAX_META_BYTES = 256 * 1024
/** Entry cap for retained meta arrays (`commands`, `files`, `paths`, `lines`, …). */
export const MAX_ARRAY_ITEMS = 200
/** Replacement for a cyclic or otherwise unserializable value inside meta. */
const UNSERIALIZABLE = '[unserializable]'
const metaEncoder = new TextEncoder()
/** A JSON value sanitized for `Session.append` (lossless, acyclic, strings clamped). */
type JsonMeta = string | number | boolean | null | JsonMeta[] | { [key: string]: JsonMeta }
/** Text plus (optional) card meta for one settled detail, before status/error mapping. */
interface Built { readonly text: string; readonly meta?: Record<string, JsonMeta> }
/**
 * Clamp one retained text field to `maxChars`, noting how many characters were dropped.
 * @param value - the field to clamp. @param maxChars - character budget (default {@link MAX_FIELD_CHARS}).
 * @returns the clamped field.
 */
export function truncateField(value: string, maxChars: number = MAX_FIELD_CHARS): string {
  const cap = Math.max(0, maxChars)
  return value.length <= cap ? value : `${value.slice(0, cap)}\n… [truncated ${value.length - cap} characters]`
}
/** Whether clamping would change this field. */
const isCut = (value: string): boolean => value.length > MAX_FIELD_CHARS
/** First non-empty line of a block of text, trimmed, at most 160 characters (the `bash` description). */
function firstLine(text: string): string {
  const line = text.split('\n').find(candidate => candidate.trim().length > 0) ?? ''
  return line.trim().slice(0, 160)
}
/** The `bash` description: first non-empty command line, non-empty for any validated command. */
const shellDescription = (command: string): string => firstLine(command) || 'shell command'
/** A finite integer of at least 1 (a line offset/limit), or `undefined`. */
const posInt = (value: number | undefined): number | undefined => value !== undefined && Number.isInteger(value) && value >= 1 ? value : undefined
/** A finite integer of at least 0, or `undefined`. */
const nonNegInt = (value: number | undefined): number | undefined => value !== undefined && Number.isInteger(value) && value >= 0 ? value : undefined
/** Whether a maybe-absent string is present and not all whitespace. */
const nonBlank = (value: string | undefined): boolean => value !== undefined && value.trim() !== ''
/** Truncated finite integer, or `undefined` (bad index fallbacks). */
const intOr = (value: number | undefined, fallback: number): number => value !== undefined && Number.isFinite(value) ? Math.trunc(value) : fallback
/** Cap an array at {@link MAX_ARRAY_ITEMS}, reporting whether anything was dropped. */
function capList<T>(items: readonly T[]): { readonly items: T[]; readonly capped: boolean } {
  return items.length > MAX_ARRAY_ITEMS ? { items: items.slice(0, MAX_ARRAY_ITEMS), capped: true } : { items: [...items], capped: false }
}
/**
 * Sanitize an unknown payload into a lossless JSON value: strings clamped, non-finite numbers
 * to `null`, cycles/functions to `[unserializable]`, depth bounded. Only route for kept
 * `unknown`s (`input`/`output`, raw fallback detail) entering meta.
 */
function toJson(value: unknown, seen: Set<object> = new Set(), depth = 0): JsonMeta {
  if (value === null) return null
  switch (typeof value) {
    case 'string': return truncateField(value)
    case 'number': return Number.isFinite(value) ? value : null
    case 'boolean': return value
    case 'bigint': return String(value)
    case 'object': break
    default: return UNSERIALIZABLE
  }
  if (seen.has(value) || depth > 32) return UNSERIALIZABLE
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map(entry => toJson(entry, seen, depth + 1))
    const out: { [key: string]: JsonMeta } = {}
    for (const [key, entry] of Object.entries(value)) if (entry !== undefined) out[key] = toJson(entry, seen, depth + 1)
    return out
  } finally { seen.delete(value) }
}
/** Sanitize an unknown payload into a lossless JSON value: strings clamped, non-finite numbers to `null`, cycles/functions to `[unserializable]`, depth bounded. */
function toJson(value: unknown, seen: Set<object> = new Set(), depth = 0): JsonMeta {
  if (value === null) return null
  switch (typeof value) {
    case 'string': return truncateField(value)
    case 'number': return Number.isFinite(value) ? value : null
    case 'boolean': return value
    case 'bigint': return String(value)
    case 'object': break
    default: return UNSERIALIZABLE
  }
  if (seen.has(value) || depth > 32) return UNSERIALIZABLE
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map(entry => toJson(entry, seen, depth + 1))
    const out: { [key: string]: JsonMeta } = {}
    for (const [key, entry] of Object.entries(value)) if (entry !== undefined) out[key] = toJson(entry, seen, depth + 1)
    return out
  } finally { seen.delete(value) }
}
/** Trimmed non-empty provider tool name, or `undefined`. */
function toolNameOf(item: ToolCallTimelineItem): string | undefined {
  if (typeof item.name !== 'string') return undefined
  const trimmed = item.name.trim()
  return trimmed === '' ? undefined : truncateField(trimmed)
}
/** JSON-stringify an unknown payload for display text; unserializable → `[unserializable]`, absent/null → empty. */
function stringifyUnknown(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try { return JSON.stringify(value) ?? UNSERIALIZABLE } catch { return UNSERIALIZABLE }
}
/** Shrink a sanitized meta value to per-string/array caps (one budget pass). */
function shrink(value: JsonMeta, stringCap: number, arrayCap: number): JsonMeta {
  if (typeof value === 'string') return value.length <= stringCap ? value : value.slice(0, stringCap)
  if (Array.isArray(value)) return value.slice(0, arrayCap).map(entry => shrink(entry, stringCap, arrayCap))
  if (typeof value === 'object' && value !== null) {
    const out: { [key: string]: JsonMeta } = {}
    for (const [key, entry] of Object.entries(value)) out[key] = shrink(entry, stringCap, arrayCap)
    return out
  }
  return value
}
/** Enforce the 256 KiB ceiling on meta by shrinking caps; `undefined` (omit meta) if still oversized. */
function enforceBudget(meta: Record<string, JsonMeta>): Record<string, JsonMeta> | undefined {
  let current: Record<string, JsonMeta> = meta
  for (const [stringCap, arrayCap] of [[8192, 100], [2048, 50], [512, 20], [128, 10], [32, 5], [8, 2]] as const) {
    let json: string | undefined
    try { json = JSON.stringify(current) } catch { return undefined }
    if (json === undefined) return undefined
    if (metaEncoder.encode(json).length <= MAX_META_BYTES) return current
    current = shrink(current, stringCap, arrayCap) as Record<string, JsonMeta>
  }
  try {
    const json = JSON.stringify(current)
    return json !== undefined && metaEncoder.encode(json).length <= MAX_META_BYTES ? current : undefined
  } catch { return undefined }
}
/** Wrap a built result with its meta budget enforced (oversized meta omitted, text kept). */
function withMeta(built: Built): { readonly text: string; readonly meta?: Record<string, JsonMeta> } {
  if (built.meta === undefined) return { text: built.text }
  const meta = enforceBudget(built.meta)
  return meta === undefined ? { text: built.text } : { text: built.text, meta }
}
/** The detail as a loose record plus its variant tag (`kind` normalized, `type` raw protocol). */
interface View { readonly rec: Record<string, unknown> | undefined; readonly kind: string | undefined }
/** Read the detail record and variant tag without trusting either shape. */
function viewOf(item: ToolCallTimelineItem): View {
  const rec = isRecord(item.detail) ? item.detail : undefined
  return { rec, kind: rec === undefined ? undefined : stringField(rec, 'kind') ?? stringField(rec, 'type') }
}
/** String field of the detail, or empty (the normalizer already defaults scalars). */
const textOf = (rec: Record<string, unknown> | undefined, key: string): string => stringField(rec, key) ?? ''
/** MCP identity of the item (item field first, then defensively the detail), or `undefined`. */
const mcpOf = (item: ToolCallTimelineItem): PaseoMcpIdentity | undefined => mcpIdentityOf(item)
/** Which native search card a `search` detail belongs to, by `toolName`/`mode`/`webResults`. */
function searchKindOf(rec: Record<string, unknown> | undefined): 'grep' | 'glob' | 'web_search' | undefined {
  const toolName = stringField(rec, 'toolName'); const mode = stringField(rec, 'mode')
  const webResults = arrayField(rec, 'webResults')
  if (toolName === 'web_search' || (webResults !== undefined && webResults.length > 0)) return 'web_search'
  if (toolName === 'grep' || toolName === 'glob') return toolName
  if (mode === 'content') return 'grep'
  if (mode === 'files_with_matches') return 'glob'
  if (mode === 'count') return undefined
  const filePaths = arrayField(rec, 'filePaths')
  // Bare `search`: paths without content read as a glob, content as a grep.
  if (filePaths !== undefined && filePaths.length > 0 && stringField(rec, 'content') === undefined) return 'glob'
  return stringField(rec, 'content') !== undefined ? 'grep' : undefined
}
/** The native detail kind when its required argument is present, else `undefined` (degrade to `paseo_tool`). */
function nativeKindOf(item: ToolCallTimelineItem): NativeToolWireName | undefined {
  const { rec, kind } = viewOf(item)
  if (rec === undefined) return undefined
  switch (kind) {
    case 'shell': return nonBlank(stringField(rec, 'command')) ? 'bash' : undefined
    case 'read': return nonBlank(stringField(rec, 'filePath')) ? 'read' : undefined
    case 'edit': return nonBlank(stringField(rec, 'filePath')) ? 'edit' : undefined
    case 'write': return nonBlank(stringField(rec, 'filePath')) ? 'write' : undefined
    case 'fetch': return nonBlank(stringField(rec, 'url')) ? 'web_fetch' : undefined
    case 'search': {
      const sk = searchKindOf(rec)
      if (sk === undefined) return undefined
      const query = stringField(rec, 'query')
      // The grep card rejects only an empty pattern; glob/web cards reject blank queries.
      return sk === 'grep' ? query !== undefined && query !== '' ? 'grep' : undefined : nonBlank(query) ? sk : undefined
    }
    default: return undefined
  }
}
/**
 * The wire name for one tool call, chosen once at commit time and never changed on
 * settlement: MCP identity first, then the native detail table, Paseo-only names, `paseo_tool`.
 * @param item - normalized tool-call entry. @returns the wire name.
 */
export function mappedToolName(item: ToolCallTimelineItem): ToolWireName {
  if (mcpOf(item) !== undefined) return 'paseo_mcp'
  const native = nativeKindOf(item)
  if (native !== undefined) return native
  switch (viewOf(item).kind) {
    case 'worktree_setup': return 'paseo_worktree_setup'
    case 'sub_agent': return 'paseo_subagent'
    case 'plan': return 'paseo_plan'
    default: return 'paseo_tool'
  }
}
/**
 * The exact `tool/call` arguments object for the wire name {@link mappedToolName} chooses.
 * A native detail missing a required argument degrades here too, to `{ name, input: detail }`.
 * @param item - normalized tool-call entry. @returns the arguments object (always JSON-serializable).
 */
export function toolCallArguments(item: ToolCallTimelineItem): Record<string, unknown> {
  const { rec, kind } = viewOf(item); const mcp = mcpOf(item)
  if (mcp !== undefined) {
    const args: Record<string, unknown> = { server: truncateField(mcp.server), tool: truncateField(mcp.tool) }
    if (kind === 'unknown' && rec !== undefined && rec['input'] !== undefined) args['input'] = toJson(rec['input'])
    return args
  }
  const native = nativeKindOf(item)
  if (native !== undefined && rec !== undefined) {
    switch (native) {
      case 'bash': {
        const command = textOf(rec, 'command'); const cwd = stringField(rec, 'cwd')
        return { command: truncateField(command), description: shellDescription(command), ...(cwd ? { workdir: truncateField(cwd) } : {}) }
      }
      case 'read': {
        const offset = posInt(numberField(rec, 'offset')); const limit = posInt(numberField(rec, 'limit'))
        return { file_path: truncateField(textOf(rec, 'filePath')), ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }) }
      }
      case 'edit': {
        const replaceAll = booleanField(rec, 'replace_all') ?? booleanField(rec, 'replaceAll')
        return { file_path: truncateField(textOf(rec, 'filePath')), old_string: truncateField(textOf(rec, 'oldString')), new_string: truncateField(textOf(rec, 'newString')), ...(replaceAll === undefined ? {} : { replace_all: replaceAll }) }
      }
      case 'write': return { file_path: truncateField(textOf(rec, 'filePath')), content: truncateField(textOf(rec, 'content')) }
      case 'grep': case 'glob': return { pattern: truncateField(textOf(rec, 'query')) }
      case 'web_search': return { queries: [truncateField(textOf(rec, 'query'))] }
      case 'web_fetch': return { url: truncateField(textOf(rec, 'url')) }
    }
  }
  switch (kind) {
    case 'worktree_setup': return { worktreePath: truncateField(textOf(rec, 'worktreePath')), branchName: truncateField(textOf(rec, 'branchName')) }
    case 'sub_agent': {
      const args: Record<string, unknown> = {}
      for (const key of ['subAgentType', 'description', 'childSessionId']) { const v = stringField(rec, key); if (v) args[key] = truncateField(v) }
      return args
    }
    case 'plan': return { text: truncateField(textOf(rec, 'text')) }
    case 'plain_text': {
      const args: Record<string, unknown> = {}
      const name = toolNameOf(item)
      if (name !== undefined) args['name'] = name
      for (const key of ['label', 'text']) {
        const v = stringField(rec, key)
        if (v !== undefined && v.trim() !== '') args[key] = truncateField(v)
      }
      return args
    }
    case 'unknown': {
      const args: Record<string, unknown> = {}
      const name = toolNameOf(item)
      if (name !== undefined) args['name'] = name
      const input = rec?.['input']
      if (input !== undefined && input !== null) args['input'] = toJson(input)
      return args
    }
    default: return { name: toolNameOf(item) ?? '', input: rec === undefined ? {} : toJson(rec) }
  }
}
/**
 * The wire pair for `tool/call`: mapped name plus JSON-stringified arguments. Always valid
 * JSON — the client card models parse this string.
 * @param item - normalized tool-call entry. @returns `{ name, arguments }`.
 */
export function toolCallWire(item: ToolCallTimelineItem): { name: ToolWireName; arguments: string } {
  const name = mappedToolName(item)
  try { return { name, arguments: JSON.stringify(toolCallArguments(item)) ?? '{}' } } catch { return { name, arguments: '{}' } }
}
/**
 * The assistant-message content for this call: exactly one `tool-call` block correlating by
 * branded call id, so derived history pairs with the `tool/call` + `tool/result` card.
 * @param item - normalized tool-call entry. @returns a one-block content array.
 */
export function toolCallContent(item: ToolCallTimelineItem): ToolContentBlock[] {
  const wire = toolCallWire(item)
  return [{ type: 'tool-call', id: ToolCallId(item.callId), name: wire.name, arguments: wire.arguments }]
}
/** Raw provider output plus the trailing exit marker the terminal card parses; meta carries the cwd. */
function shellResult(rec: Record<string, unknown> | undefined): Built {
  const rawExit = rec?.['exitCode']
  const exit = typeof rawExit === 'number' && Number.isFinite(rawExit) ? Math.trunc(rawExit) : null
  const cwd = stringField(rec, 'cwd')
  return { text: `${truncateField(textOf(rec, 'output'))}\n[exit code: ${exit === null ? 'null' : exit}]`, meta: cwd ? { cwd: truncateField(cwd) } : {} }
}
/**
 * The card-pinned envelope `<path>…</path>\n<type>file</type>\n<content>\n…\n</content>` plus
 * line meta: strictly increasing 1-based numbers from the detail offset; `totalLines` from the
 * retained line count (Paseo has no true total — documented approximation, risk R6).
 */
function readResult(rec: Record<string, unknown> | undefined): Built {
  const filePath = truncateField(textOf(rec, 'filePath')); const content = textOf(rec, 'content')
  const offset = posInt(numberField(rec, 'offset')) ?? 1
  const lines = capList(content === '' ? [] : content.split('\n')).items.map((line, index) => ({ number: offset + index, text: truncateField(line) }))
  return { text: `<path>${filePath}</path>\n<type>file</type>\n<content>\n${truncateField(content)}\n</content>`, meta: { path: filePath, offset, lines, totalLines: offset + lines.length - 1 } }
}
/** `Applied <path>` / `Wrote <path>` text (unused by the diff card) plus the pinned `diffs` meta. */
function diffResult(rec: Record<string, unknown> | undefined, mode: 'edit' | 'write'): Built {
  const filePath = truncateField(textOf(rec, 'filePath'))
  if (mode === 'edit') {
    const oldString = stringField(rec, 'oldString')
    return { text: `Applied ${filePath}`, meta: { path: filePath, diffs: [{ path: filePath, oldText: oldString === undefined ? null : truncateField(oldString), newText: truncateField(textOf(rec, 'newString')) }] } }
  }
  return { text: `Wrote ${filePath}`, meta: { path: filePath, diffs: [{ path: filePath, oldText: null, newText: truncateField(textOf(rec, 'content')) }] } }
}
/** Parse raw grep content into `path:line[:text]` groups; `undefined` when any line does not parse. */
function parseGrep(content: string): { files: { path: string; matches: { lineNumber: number; line: string }[] }[]; total: number; capped: boolean } | undefined {
  if (content === '') return { files: [], total: 0, capped: false }
  const rawLines = content.split('\n')
  if (rawLines[rawLines.length - 1] === '') rawLines.pop()
  const files: { path: string; matches: { lineNumber: number; line: string }[] }[] = []
  const byPath = new Map<string, { path: string; matches: { lineNumber: number; line: string }[] }>()
  let total = 0
  for (const line of rawLines) {
    const m = /^(.+):(\d+):(.*)$/.exec(line) ?? /^(.+):(\d+)$/.exec(line)
    if (m === null || m[1] === undefined) return undefined
    const lineNumber = Number.parseInt(m[2] ?? '', 10)
    if (!Number.isInteger(lineNumber) || lineNumber < 1) return undefined
    let group = byPath.get(m[1])
    if (group === undefined) { group = { path: m[1], matches: [] }; byPath.set(m[1], group); files.push(group) }
    group.matches.push({ lineNumber, line: truncateField(m[3] ?? '') }); total += 1
  }
  const capped = files.length > MAX_ARRAY_ITEMS || files.some(f => f.matches.length > MAX_ARRAY_ITEMS)
  return { files: files.slice(0, MAX_ARRAY_ITEMS).map(f => ({ path: truncateField(f.path), matches: f.matches.slice(0, MAX_ARRAY_ITEMS) })), total, capped }
}
/** Grep result: raw provider text; `matches` meta only when the content parses as groups. */
function grepResult(rec: Record<string, unknown> | undefined): Built {
  const content = textOf(rec, 'content'); const parsed = parseGrep(content)
  return { text: truncateField(content), ...(parsed === undefined ? {} : { meta: { truncated: booleanField(rec, 'truncated') === true || parsed.capped || isCut(content), total: parsed.total, shape: 'matches' as const, files: parsed.files } }) }
}
/** Glob result: newline-joined paths plus `paths` meta; `total` prefers the provider count. */
function globResult(rec: Record<string, unknown> | undefined): Built {
  const paths = (arrayField(rec, 'filePaths') ?? []).filter((e): e is string => typeof e === 'string').map(e => truncateField(e))
  const capped = capList(paths)
  return { text: truncateField(paths.join('\n')), meta: { truncated: booleanField(rec, 'truncated') === true || capped.capped, total: nonNegInt(numberField(rec, 'numFiles')) ?? paths.length, shape: 'paths' as const, paths: capped.items } }
}
/** Web-search result: one `title — url` line per source (else answer/content), plus sources meta. */
function webSearchResult(rec: Record<string, unknown> | undefined): Built {
  const sources = (arrayField(rec, 'webResults') ?? []).flatMap((entry) => {
    if (!isRecord(entry)) return []
    const url = stringField(entry, 'url'); if (url === undefined) return []
    const title = stringField(entry, 'title')
    return [{ url: truncateField(url), ...(title === undefined ? {} : { title: truncateField(title) }) }]
  })
  const capped = capList(sources); const answer = stringField(rec, 'answer')
  const text = sources.length > 0 ? truncateField(sources.map(s => ('title' in s && s.title ? `${s.title} — ${s.url}` : s.url)).join('\n')) : truncateField(answer ?? textOf(rec, 'content'))
  return { text, meta: { sources: capped.items, truncated: booleanField(rec, 'truncated') === true || capped.capped, ...(answer ? { answer: truncateField(answer) } : {}) } }
}
/** Web-fetch result: fetched body (else status text), plus url/integer-status meta. */
function webFetchResult(rec: Record<string, unknown> | undefined): Built {
  const body = stringField(rec, 'result') ?? stringField(rec, 'codeText') ?? ''; const code = numberField(rec, 'code')
  return { text: truncateField(body), meta: { url: truncateField(textOf(rec, 'url')), statusCode: code !== undefined && Number.isInteger(code) ? code : 0, truncated: booleanField(rec, 'truncated') === true || isCut(body) } }
}
/** Worktree-setup result: log text plus the full per-command record (capped). */
function worktreeResult(rec: Record<string, unknown> | undefined): Built {
  const commands = (arrayField(rec, 'commands') ?? []).flatMap((entry, index) => {
    if (!isRecord(entry)) return []
    const status = stringField(entry, 'status'); const rawExit = entry['exitCode']; const durationMs = numberField(entry, 'durationMs')
    return [{ index: intOr(numberField(entry, 'index'), index), command: truncateField(textOf(entry, 'command')), cwd: truncateField(textOf(entry, 'cwd')), log: truncateField(textOf(entry, 'log')), status: status === 'completed' || status === 'failed' ? status : 'running', exitCode: typeof rawExit === 'number' && Number.isFinite(rawExit) ? Math.trunc(rawExit) : null, ...(durationMs === undefined ? {} : { durationMs }) }]
  })
  const capped = capList(commands); const log = textOf(rec, 'log')
  return { text: truncateField(log), meta: { worktreePath: truncateField(textOf(rec, 'worktreePath')), branchName: truncateField(textOf(rec, 'branchName')), commands: capped.items, truncated: booleanField(rec, 'truncated') === true || capped.capped || isCut(log) } }
}
/** Sub-agent result: log (else description) text plus identity fields and capped actions. */
function subAgentResult(rec: Record<string, unknown> | undefined): Built {
  const meta: Record<string, JsonMeta> = {}
  for (const key of ['childSessionId', 'subAgentType', 'description']) { const v = stringField(rec, key); if (v !== undefined) meta[key] = truncateField(v) }
  const log = stringField(rec, 'log'); if (log !== undefined) meta['log'] = truncateField(log)
  const actions = arrayField(rec, 'actions')
  if (actions !== undefined) {
    const rows = actions.flatMap((entry, index) => {
      if (!isRecord(entry)) return []
      const toolName = stringField(entry, 'toolName'); if (toolName === undefined) return []
      const summary = stringField(entry, 'summary')
      return [{ index: intOr(numberField(entry, 'index'), index), toolName: truncateField(toolName), ...(summary === undefined ? {} : { summary: truncateField(summary) }) }]
    })
    meta['actions'] = capList(rows).items
  }
  return { text: truncateField(log ?? stringField(rec, 'description') ?? ''), meta }
}
/** Plan result: the plan text as both body and meta. */
function planResult(rec: Record<string, unknown> | undefined): Built { const text = truncateField(textOf(rec, 'text')); return { text, meta: { text } } }
/** Plain-text result: text (else label), plus tool name and labeled detail record. */
function plainTextResult(item: ToolCallTimelineItem, rec: Record<string, unknown> | undefined): Built {
  const name = toolNameOf(item)
  const label = stringField(rec, 'label'); const text = stringField(rec, 'text')
  return {
    text: truncateField(text ?? label ?? ''),
    meta: {
      ...(name === undefined ? {} : { name }),
      ...(label === undefined ? {} : { label: truncateField(label) }),
      ...(text === undefined ? {} : { text: truncateField(text) }),
      detail: { type: 'plain_text' },
    },
  }
}
/** Unknown-detail result: stringified non-null output plus tool name and non-null structured payload. */
function unknownResult(item: ToolCallTimelineItem, rec: Record<string, unknown> | undefined): Built {
  const name = toolNameOf(item)
  const hasInput = rec !== undefined && rec['input'] !== undefined && rec['input'] !== null
  const hasOutput = rec !== undefined && rec['output'] !== undefined && rec['output'] !== null
  return {
    text: truncateField(stringifyUnknown(rec?.['output'])),
    meta: {
      ...(name === undefined ? {} : { name }),
      detail: rec === undefined ? {} : toJson(rec),
      ...(hasInput ? { input: toJson(rec['input']) } : {}),
      ...(hasOutput ? { output: toJson(rec['output']) } : {}),
    },
  }
}
/** MCP result: stringified non-null output (unknown detail) or whole detail, plus MCP identity and non-null payload. */
function mcpResult(item: ToolCallTimelineItem, rec: Record<string, unknown> | undefined, kind: string | undefined): Built {
  const mcp = mcpOf(item)
  const rawOutput = kind === 'unknown' ? rec?.['output'] : rec
  const hasInput = rec !== undefined && rec['input'] !== undefined && rec['input'] !== null
  const hasOutput = rawOutput !== undefined && rawOutput !== null
  return {
    text: truncateField(stringifyUnknown(rawOutput)),
    meta: {
      mcp: { server: truncateField(mcp?.server ?? ''), tool: truncateField(mcp?.tool ?? '') },
      ...(hasInput ? { input: toJson(rec['input']) } : {}),
      ...(hasOutput ? { output: toJson(rawOutput) } : {}),
    },
  }
}
/** Degraded result no native/Paseo row claimed: one summary line plus the sanitized raw detail. */
function fallbackResult(item: ToolCallTimelineItem, rec: Record<string, unknown> | undefined): Built {
  const name = toolNameOf(item) ?? ''
  return { text: truncateField(firstLine(stringifyUnknown(rec)) || name), meta: { name, detail: rec === undefined ? {} : toJson(rec) } }
}
/** Text plus meta for the item's mapped wire name (status-independent). */
function buildResult(item: ToolCallTimelineItem): Built {
  const { rec, kind } = viewOf(item)
  if (mcpOf(item) !== undefined) return mcpResult(item, rec, kind)
  const native = nativeKindOf(item)
  if (native !== undefined && rec !== undefined) {
    switch (native) {
      case 'bash': return shellResult(rec)
      case 'read': return readResult(rec)
      case 'edit': return diffResult(rec, 'edit')
      case 'write': return diffResult(rec, 'write')
      case 'grep': return grepResult(rec)
      case 'glob': return globResult(rec)
      case 'web_search': return webSearchResult(rec)
      case 'web_fetch': return webFetchResult(rec)
    }
  }
  switch (kind) {
    case 'worktree_setup': return worktreeResult(rec)
    case 'sub_agent': return subAgentResult(rec)
    case 'plan': return planResult(rec)
    case 'plain_text': return plainTextResult(item, rec)
    case 'unknown': return unknownResult(item, rec)
    default: return fallbackResult(item, rec)
  }
}
/**
 * Map a settled (`completed`/`failed`/`canceled`) call to its result: real provider text
 * (never a summary), card meta when valid, error identity for failures. `running` never settles here.
 * @param item - normalized tool-call entry with a settled status. @returns the mapped result.
 * @throws when the item is still `running`.
 */
export function toolResultFor(item: ToolCallTimelineItem): MappedToolResult {
  if (item.status === 'running') throw new Error(`tool-mapper: refusing to settle running tool call ${item.callId}`)
  const { text, meta } = withMeta(buildResult(item)); const metaPart = meta === undefined ? {} : { meta }
  if (item.status === 'failed') {
    const reason = item.error === undefined || item.error === null ? '' : stringifyUnknown(item.error)
    return { text, ...metaPart, isError: true, error: { name: 'ToolError', code: 'tool_failed', ...(reason === '' ? {} : { reason: truncateField(reason) }) } }
  }
  if (item.status === 'canceled') return { text, ...metaPart, isError: true, error: { name: 'AbortError', code: 'interrupted', reason: 'tool call canceled by provider' } }
  return { text, ...metaPart, isError: false }
}
/**
 * Pure aborted/cancelled settlement for a call that will never report again (turn abort,
 * provider cancellation): the detail's own text/meta under `AbortError`/`interrupted`.
 * @param item - normalized tool-call entry, any status.
 * @param status - `aborted` (no reason) or `canceled` (provider-cancel reason). @returns the mapped error result.
 */
export function mapToolResult(item: ToolCallTimelineItem, status: 'aborted' | 'canceled'): MappedToolResult {
  const { text, meta } = withMeta(buildResult(item))
  return { text, ...(meta === undefined ? {} : { meta }), isError: true, error: status === 'canceled' ? { name: 'AbortError', code: 'interrupted', reason: 'tool call canceled by provider' } : { name: 'AbortError', code: 'interrupted' } }
}
/**
 * Build the append-ready `tool/result` event for one call at its own step: the
 * `createToolResultMessage` payload, optional error identity and budget-enforced meta,
 * plus `{ surfaceOp: 'append' }`. A still-`running` item settles as aborted.
 * @param item - normalized tool-call entry. @param turn - owning DSH turn number.
 * @param step - the step that committed this call (not the currently open step).
 * @returns `{ data, options }` for `session.append('tool/result', data, options)`.
 */
export function createToolResultEvent(item: ToolCallTimelineItem, turn: number, step: number): ToolResultAppend {
  const result = item.status === 'running' ? mapToolResult(item, 'aborted') : toolResultFor(item)
  const message = createToolResultMessage({ callId: ToolCallId(item.callId), content: [{ type: 'text', text: result.text }], isError: result.isError })
  const data: ToolResultData = { turn, step, message, ...(result.error === undefined ? {} : { error: result.error }), ...(result.meta === undefined ? {} : { meta: result.meta as unknown as NonNullable<ToolResultData['meta']> }) }
  return { data, options: { surfaceOp: 'append' } }
}
