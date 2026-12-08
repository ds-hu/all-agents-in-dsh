/**
 * Keyed tool-call cards for the synthetic `aaid_*` tool names.
 *
 * DSH's tool layer dispatches `tool.call.toolview` by wire tool name: the shipped
 * cards own the harness's own tools, and this bundle owns exactly the eight
 * synthetic names its Host half executes. Keying our own namespace (instead of
 * reusing `bash`/`edit`) is what keeps the shipped renderers intact.
 *
 * Each card is assembled from the same primitives the shipped cards use —
 * `DisclosureRow` for the 24px summary row, `TerminalBlock` / `ReadBlock` /
 * `DiffBlock` / `SearchBlock` / `WebBlock` / `JsonBlock` / `CodeBlock` for the
 * body — so a call made by an external agent reads like a call made by DSH
 * itself. All display values come from the result's `meta` (the Host attaches
 * one per call) with the result text as a fallback; nothing is inferred from the
 * agent's own tool names.
 *
 * @module all-agents-in-dsh/client/tool-views
 */

import { useMemo, type ReactNode } from 'react'
import {
  CodeBlock,
  DiffBlock,
  DisclosureRow,
  JsonBlock,
  ReadBlock,
  SearchBlock,
  TerminalBlock,
  WebBlock,
  type DiffBlockLabels,
  type DiffHunk,
  type ReadBlockLabels,
  type ReadBlockLine,
  type SearchBlockLabels,
  type TerminalBlockLabels,
  type WebBlockLabels,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { SHELL_TOOL, isAaidToolMeta, type AaidToolMeta } from '../shared/tools.js'
import { Glyph, type GlyphSlot } from './icons.js'

/** Disclosure state the Tool layer hands to a card. */
export interface ToolDisclosure {
  readonly expanded: boolean
  readonly toggle: () => void
}

/**
 * Structural face of the props the Tool layer passes to a keyed tool view.
 *
 * The shipped owner type lives in `@deepseek-ai/dsh-client-ui-tool`, which a
 * bundle may not value-import; this bundle only reads these fields, so the face
 * is restated (and kept minimal on purpose — a new Tool-layer prop stays usable
 * because this type simply ignores it).
 */
export interface ToolViewStandardProps {
  /** Wire tool name that selected this card. */
  readonly toolName: string
  /** Call identity, stable across the call's phases. */
  readonly callId: string
  /** Lifecycle stage of the call material being rendered. */
  readonly phase: 'preparing' | 'start' | 'result'
  /** The stage's admitted block (arguments while running, result once settled). */
  readonly block: unknown
  /** Session working directory, used as the terminal prompt context. */
  readonly cwd?: string | undefined
  /** Absolute home directory, so `cwd` collapses to `~` like the shipped cards. */
  readonly home?: string | undefined
  /** Open one file in the editor surface. */
  readonly openFile?: ((path: string) => void) | undefined
  /** Row disclosure bound to this call. */
  readonly useDisclosure: () => ToolDisclosure
}

/** Full props of one card: the Tool layer's share plus the `aaid` locale seat. */
export type ToolViewProps = ToolViewStandardProps & PropsLocale<'aaid'>

/** Wire-name-independent card kind; also the `data-aad-tool` hook value. */
type ToolCardKind = 'shell' | 'read' | 'edit' | 'write' | 'search' | 'fetch' | 'task' | 'generic'

/** Lifecycle state shown through `data-aad-tool-status`. */
type ToolCardStatus = 'running' | 'completed' | 'failed' | 'canceled'

/** Everything the summary row and the body need for one call stage. */
interface CallModel {
  readonly kind: ToolCardKind
  readonly title: string
  readonly summary: string
  readonly tone: 'normal' | 'error'
  readonly icon: GlyphSlot
  readonly body: ReactNode | null
}

/**
 * Map a synthetic wire name onto the card kind.
 *
 * @param toolName - wire tool name that selected this card.
 * @returns the kind; unknown names fall back to the generic card.
 */
function toolCardKind(toolName: string): ToolCardKind {
  switch (toolName) {
    case 'aaid_shell': return 'shell'
    case 'aaid_read': return 'read'
    case 'aaid_edit': return 'edit'
    case 'aaid_write': return 'write'
    case 'aaid_search': return 'search'
    case 'aaid_fetch': return 'fetch'
    case 'aaid_task': return 'task'
    default: return 'generic'
  }
}

/** Read a plain object from wire data. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Read a non-empty string. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Read a finite number. */
function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Read a running call's arguments.
 *
 * A dispatched call carries its complete arguments as raw JSON before the Host
 * has attached any presentation meta, which is the only source that can name the
 * command, path or query while the call is still running.
 *
 * @param props - card props.
 * @returns the parsed argument object, or undefined before dispatch / when unparsable.
 */
function argsOf(props: ToolViewProps): Record<string, unknown> | undefined {
  const block = recordOf(props.block)
  if (block === undefined) return undefined
  const raw = block['argsRaw']
  if (typeof raw !== 'string' || raw === '') return undefined
  try {
    return recordOf(JSON.parse(raw) as unknown)
  } catch {
    return undefined
  }
}

/**
 * Read the first usable string argument among candidate keys.
 *
 * @param args - parsed arguments.
 * @param keys - candidate keys, most specific first.
 * @returns the value, or undefined when none is usable.
 */
function argText(args: Record<string, unknown> | undefined, ...keys: readonly string[]): string | undefined {
  if (args === undefined) return undefined
  for (const key of keys) {
    const value = textOf(args[key])
    if (value !== undefined) return value
  }
  return undefined
}

/**
 * Read the Host-attached presentation meta of a settled call.
 *
 * @param block - the stage's admitted block.
 * @returns the meta, or undefined while running / when absent.
 */
function metaOf(block: unknown): AaidToolMeta | undefined {
  const record = recordOf(block)
  if (record === undefined) return undefined
  const meta = record['meta']
  return isAaidToolMeta(meta) ? meta : undefined
}

/** Whether a settled block reports a failed call. */
function isErrorBlock(block: unknown): boolean {
  return recordOf(block)?.['isError'] === true
}

/**
 * Whether a settled block was interrupted rather than failing on its own.
 *
 * DSH marks a tool result cut short by a canceled turn with
 * `error.code === 'interrupted'`; the value is read structurally because the
 * shipped block type is not the version this bundle compiles against.
 *
 * @param block - the stage's admitted block.
 * @returns whether the call was canceled mid-flight.
 */
function isInterruptedBlock(block: unknown): boolean {
  const error = recordOf(recordOf(block)?.['error'])
  return error?.['code'] === 'interrupted' || error?.['code'] === 'canceled'
}

/**
 * Flatten a settled block's text content.
 *
 * @param block - the stage's admitted block.
 * @returns the joined text blocks, or undefined when there is no text.
 */
function blockText(block: unknown): string | undefined {
  const record = recordOf(block)
  if (record === undefined) return undefined
  const content = record['content']
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const entry of content) {
    const item = recordOf(entry)
    if (item === undefined) continue
    if (item['type'] === 'text') {
      const text = textOf(item['text'])
      if (text !== undefined) parts.push(text)
    }
  }
  return parts.length === 0 ? undefined : parts.join('\n')
}

/** The first line of a failure, for the red collapsed summary. */
function firstLine(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const line = value.split('\n').find(entry => entry.trim() !== '')
  return line === undefined ? undefined : line.trim()
}

/**
 * Labels of a newer terminal surface than the build types describe.
 *
 * Newer DSH adds a status pill for a missing exit code and names each prompt
 * word for assistive technology. The newest primitive CALLS the second one, so a
 * build-time-only label set would throw at render time on such a Host; the extra
 * keys are therefore always supplied, and older primitives ignore them.
 */
type TerminalLabelsRuntime = TerminalBlockLabels & {
  /** Status pill text when the call settled without an exit code. */
  readonly noExitCode?: string
  /** Accessible name of one prompt word, given its 1-based position. */
  readonly commandLine?: (index: number) => string
}

/**
 * Toolbar labels a newer code surface reads.
 *
 * The shared banner of the newer read/diff blocks prefers a language id, then
 * this `Code` label, and names its wrap toggle through the other two. Older
 * primitives never read them, so they are additive only.
 */
interface ToolbarLabelExtras {
  /** Fallback banner heading when the content has no language. */
  readonly codeLabel?: string
  /** Wrap-toggle label while lines wrap. */
  readonly wrapLabel?: string
  /** Wrap-toggle label while lines do not wrap. */
  readonly unwrapLabel?: string
}

/**
 * Compose the toolbar extras for one translator.
 *
 * @param t - namespace translator.
 * @returns the additive toolbar labels.
 */
function toolbarExtras(t: ToolViewProps['t']): ToolbarLabelExtras {
  return {
    codeLabel: t('tool.code'),
    wrapLabel: t('tool.wrap'),
    unwrapLabel: t('tool.unwrap'),
  }
}

/** Localized chrome for {@link TerminalBlock}. */
function terminalLabels(t: ToolViewProps['t']): TerminalLabelsRuntime {
  return {
    signal: signal => t('tool.signal', { signal }),
    exitCode: code => t('tool.exit', { code }),
    noExitCode: t('tool.noExitCode'),
    running: t('tool.running'),
    failed: t('tool.failedState'),
    done: t('tool.doneState'),
    copy: t('tool.copy'),
    copied: t('tool.copied'),
    noOutput: t('tool.noOutput'),
    commandLine: index => t('tool.commandLine', { index }),
    collapseAria: t('tool.collapseAria'),
    collapse: t('tool.collapse'),
    expandAria: hidden => t('tool.expandAria', { count: hidden }),
    expand: hidden => t('tool.expand', { count: hidden }),
  }
}

/** Localized chrome for {@link ReadBlock}. */
function readLabels(t: ToolViewProps['t']): ReadBlockLabels & ToolbarLabelExtras {
  return {
    ...toolbarExtras(t),
    window: (shown, total) => t('tool.window', { shown, total }),
    copy: t('tool.copy'),
    copied: t('tool.copied'),
    collapseAria: t('tool.collapseAria'),
    expandAria: hidden => t('tool.expandAria', { count: hidden }),
    collapse: t('tool.collapse'),
    expand: hidden => t('tool.expand', { count: hidden }),
  }
}

/** Localized chrome for {@link DiffBlock}. */
function diffLabels(t: ToolViewProps['t']): DiffBlockLabels & ToolbarLabelExtras {
  return {
    ...toolbarExtras(t),
    copy: t('tool.copy'),
    copied: t('tool.copied'),
    collapseAria: t('tool.collapseAria'),
    expandAria: hidden => t('tool.expandAria', { count: hidden }),
    collapse: t('tool.collapse'),
    expand: hidden => t('tool.expand', { count: hidden }),
    files: count => t('tool.files', { count }),
  }
}

/** Localized chrome for {@link SearchBlock}. */
function searchLabels(t: ToolViewProps['t']): SearchBlockLabels {
  return {
    pathsSummary: (shown, total) => t('tool.pathsSummary', { shown, total }),
    matchesSummary: (shown, total, files) => t('tool.matchesSummary', { shown, total, files }),
    copy: t('tool.copy'),
    copied: t('tool.copied'),
    noResults: t('tool.noResults'),
    collapseAria: t('tool.collapseAria'),
    expandAria: hidden => t('tool.expandAria', { count: hidden }),
    collapse: t('tool.collapse'),
    expand: hidden => t('tool.expand', { count: hidden }),
  }
}

/** Localized chrome for {@link WebBlock}. */
function webLabels(t: ToolViewProps['t']): WebBlockLabels {
  return {
    noResults: t('tool.noResults'),
    sourcesTruncated: t('tool.truncatedSources'),
    http: t('tool.http'),
    contentTruncated: t('tool.truncatedContent'),
    markdown: {
      code: { copyLabel: t('tool.copy'), copiedLabel: t('tool.copied') },
      footnotes: t('tool.footnotes'),
    },
  }
}

/** Copy-button labels for the plain code surface. */
function codeLabels(t: ToolViewProps['t']): { readonly copyLabel: string; readonly copiedLabel: string } {
  return { copyLabel: t('tool.copy'), copiedLabel: t('tool.copied') }
}

/** @see JsonBlock's `truncatedLabel`. */
function truncatedLabel(t: ToolViewProps['t']): (total: number) => string {
  return total => t('tool.truncated', { count: total })
}

/**
 * Read the file window out of a read result.
 *
 * The Host sends the window's text plus its 1-based start line; the block keeps
 * the file's own numbering so a window into line 400 still shows 400+.
 *
 * @param content - window text.
 * @param offset - first line number of the window.
 * @returns numbered lines.
 */
function readLines(content: string | undefined, offset: number | undefined): ReadBlockLine[] {
  if (content === undefined) return []
  const first = offset ?? 1
  return content.split('\n').map((line, index) => ({ number: first + index, text: line }))
}

/** One provider search hit, normalized. */
interface SearchHit {
  readonly title: string
  readonly url?: string
  readonly path?: string
}

/**
 * Normalize the hits of a search result.
 *
 * @param meta - the call's presentation meta.
 * @returns usable hits in provider order.
 */
function searchHits(meta: AaidToolMeta): readonly SearchHit[] {
  if (meta.kind !== 'search') return []
  const raw = meta.hits
  if (!Array.isArray(raw)) return []
  const hits: SearchHit[] = []
  for (const entry of raw) {
    const record = recordOf(entry)
    if (record === undefined) continue
    const title = textOf(record['title'])
    const url = textOf(record['url'])
    const path = textOf(record['path'])
    if (title === undefined && url === undefined && path === undefined) continue
    hits.push({
      title: title ?? url ?? path ?? '',
      ...(url === undefined ? {} : { url }),
      ...(path === undefined ? {} : { path }),
    })
  }
  return hits
}

/** A sub-agent call's one-line identity. */
function taskSummary(meta: AaidToolMeta, t: ToolViewProps['t']): string | undefined {
  if (meta.kind !== 'task') return undefined
  const parts = [textOf(meta.description), textOf(meta.subAgentType)].filter((part): part is string => part !== undefined)
  return parts.length === 0 ? undefined : parts.join(' · ')
}

/** Whether a settled search produced link-shaped hits worth a web card. */
function isWebSearch(hits: readonly SearchHit[]): boolean {
  return hits.length > 0 && hits.every(hit => hit.url !== undefined)
}

/**
 * Build the shell card.
 *
 * @param props - card props.
 * @param meta - settled meta, when the call has one.
 * @param settled - whether the call has produced a result.
 * @param failed - whether the result is an error.
 * @param resultText - flattened result text.
 * @returns the summary row model.
 */
function shellModel(
  props: ToolViewProps,
  meta: AaidToolMeta | undefined,
  settled: boolean,
  failed: boolean,
  resultText: string | undefined,
): CallModel {
  const shell = meta !== undefined && meta.kind === 'shell' ? meta : undefined
  const command = (shell === undefined ? undefined : textOf(shell.command))
    ?? argText(argsOf(props), 'command', 'cmd')
    ?? ''
  const output = resultText ?? (shell === undefined ? undefined : textOf(shell.output))
  const exitCode = shell === undefined ? undefined : numberOf(shell.exitCode)
  const errorSummary = failed ? firstLine(output) : undefined
  const running = !settled
  const summary = errorSummary ?? (command !== '' ? command : running ? props.t('tool.running') : props.t('tool.noOutput'))
  return {
    kind: 'shell',
    title: props.t('tool.shell'),
    summary,
    tone: failed ? 'error' : 'normal',
    icon: 'shell',
    body: settled || command !== ''
      ? (
          <TerminalBlock
            command={command}
            cwd={shell === undefined ? props.cwd : textOf(shell.cwd) ?? props.cwd}
            home={props.home}
            output={output}
            exitCode={exitCode === 0 ? undefined : exitCode}
            running={running}
            labels={terminalLabels(props.t)}
          />
        )
      : null,
  }
}

/** Build the read card. */
function readModel(
  props: ToolViewProps,
  meta: AaidToolMeta | undefined,
  settled: boolean,
  resultText: string | undefined,
): CallModel {
  const read = meta !== undefined && meta.kind === 'read' ? meta : undefined
  const filePath = (read === undefined ? undefined : textOf(read.filePath))
    ?? argText(argsOf(props), 'filePath', 'path')
  const content = (read === undefined ? undefined : textOf(read.content)) ?? (settled ? resultText : undefined)
  const lines = readLines(content, read === undefined ? undefined : numberOf(read.offset))
  return {
    kind: 'read',
    title: props.t('tool.read'),
    summary: filePath ?? (settled ? props.t('tool.noOutput') : props.t('tool.running')),
    tone: 'normal',
    icon: 'read',
    body: lines.length === 0
      ? null
      : (
          <ReadBlock
            label={filePath}
            lines={lines}
            totalLines={lines.length}
            labels={readLabels(props.t)}
          />
        ),
  }
}

/** Build the edit card (also used by whole-file writes). */
function editModel(
  props: ToolViewProps,
  meta: AaidToolMeta | undefined,
  settled: boolean,
  failed: boolean,
  resultText: string | undefined,
  whole: boolean,
): CallModel {
  const edit = meta !== undefined && (meta.kind === 'edit' || meta.kind === 'write') ? meta : undefined
  const filePath = (edit === undefined ? undefined : textOf(edit.filePath))
    ?? argText(argsOf(props), 'filePath', 'path')
  let body: ReactNode | null = null
  if (edit !== undefined && edit.kind === 'write') {
    const written = textOf(edit.content)
    if (written !== undefined) {
      const diffs: DiffHunk[] = [{ path: filePath ?? '', oldText: null, newText: written }]
      body = <DiffBlock diffs={diffs} labels={diffLabels(props.t)} />
    }
  } else if (edit !== undefined) {
    const before = typeof edit.oldString === 'string' ? edit.oldString : undefined
    const after = typeof edit.newString === 'string' ? edit.newString : undefined
    const unified = textOf(edit.unifiedDiff)
    if (before !== undefined || after !== undefined) {
      const diffs: DiffHunk[] = [{ path: filePath ?? '', oldText: before ?? null, newText: after ?? '' }]
      body = <DiffBlock diffs={diffs} labels={diffLabels(props.t)} />
    } else if (unified !== undefined) {
      body = <CodeBlock code={unified} lang="diff" {...codeLabels(props.t)} />
    }
  }
  if (body === null && settled && resultText !== undefined) {
    body = <CodeBlock code={resultText} {...codeLabels(props.t)} />
  }
  const summary = failed ? firstLine(resultText) ?? filePath : filePath
  return {
    kind: whole ? 'write' : 'edit',
    title: whole ? props.t('tool.write') : props.t('tool.edit'),
    summary: summary ?? (settled ? props.t('tool.noOutput') : props.t('tool.running')),
    tone: failed ? 'error' : 'normal',
    icon: 'edit',
    body,
  }
}

/** Build the search card (content search, glob, or web search). */
function searchModel(
  props: ToolViewProps,
  meta: AaidToolMeta | undefined,
  settled: boolean,
  failed: boolean,
  resultText: string | undefined,
): CallModel {
  const search = meta !== undefined && meta.kind === 'search' ? meta : undefined
  const query = (search === undefined ? undefined : textOf(search.query))
    ?? argText(argsOf(props), 'query', 'pattern', 'glob')
  const hits = search === undefined ? [] : searchHits(search)
  const counted = search === undefined ? undefined : numberOf(search.numMatches) ?? numberOf(search.numFiles)
  const summary = failed
    ? firstLine(resultText) ?? query
    : query === undefined
      ? settled ? props.t('tool.noResults') : props.t('tool.running')
      : counted === undefined ? query : `${query} · ${props.t('tool.results', { count: counted })}`

  let body: ReactNode | null = null
  if (isWebSearch(hits)) {
    body = (
      <WebBlock
        kind="search"
        labels={webLabels(props.t)}
        sources={hits.map(hit => ({ url: hit.url ?? '', title: hit.title }))}
        truncated={false}
      />
    )
  } else if (hits.length > 0) {
    body = (
      <SearchBlock
        kind="paths"
        labels={searchLabels(props.t)}
        paths={hits.map(hit => hit.path ?? hit.title)}
        truncated={false}
        total={hits.length}
      />
    )
  } else if (resultText !== undefined) {
    body = <CodeBlock code={resultText} {...codeLabels(props.t)} />
  }
  return {
    kind: 'search',
    title: props.t('tool.search'),
    summary: summary ?? props.t('tool.running'),
    tone: failed ? 'error' : 'normal',
    icon: 'search',
    body,
  }
}

/** Build the fetch card. */
function fetchModel(
  props: ToolViewProps,
  meta: AaidToolMeta | undefined,
  settled: boolean,
  failed: boolean,
  resultText: string | undefined,
): CallModel {
  const fetchMeta = meta !== undefined && meta.kind === 'fetch' ? meta : undefined
  const url = (fetchMeta === undefined ? undefined : textOf(fetchMeta.url))
    ?? argText(argsOf(props), 'url')
  const statusCode = fetchMeta === undefined ? undefined : numberOf(fetchMeta.code)
  return {
    kind: 'fetch',
    title: props.t('tool.fetch'),
    summary: failed
      ? firstLine(resultText) ?? url ?? props.t('tool.failed')
      : url ?? (settled ? props.t('tool.noOutput') : props.t('tool.running')),
    tone: failed ? 'error' : 'normal',
    icon: 'fetch',
    body: settled && url !== undefined
      ? <WebBlock kind="fetch" labels={webLabels(props.t)} url={url} statusCode={statusCode ?? 0} truncated={false} />
      : null,
  }
}

/** Build the sub-agent card. */
function taskModel(
  props: ToolViewProps,
  meta: AaidToolMeta | undefined,
  settled: boolean,
  failed: boolean,
  resultText: string | undefined,
): CallModel {
  const task = meta !== undefined && meta.kind === 'task' ? meta : undefined
  const description = argText(argsOf(props), 'description', 'prompt', 'task')
  const log = (task === undefined ? undefined : textOf(task.log)) ?? (settled ? resultText : undefined)
  const childSessionId = task === undefined ? undefined : textOf(task.childSessionId)
  return {
    kind: 'task',
    title: props.t('tool.task'),
    summary: failed
      ? firstLine(resultText) ?? taskSummary(meta ?? { kind: 'generic' }, props.t) ?? description ?? props.t('tool.failed')
      : taskSummary(meta ?? { kind: 'generic' }, props.t) ?? description ?? (settled ? props.t('tool.noOutput') : props.t('tool.running')),
    tone: failed ? 'error' : 'normal',
    icon: 'task',
    body: log === undefined && childSessionId === undefined
      ? null
      : (
          <>
            {log === undefined ? null : <CodeBlock code={log} {...codeLabels(props.t)} />}
            {childSessionId === undefined
              ? null
              : <p className="aaid-tool-note">{childSessionId}</p>}
          </>
        ),
  }
}

/** Build the fallback card used for unclassified calls. */
function genericModel(
  props: ToolViewProps,
  meta: AaidToolMeta | undefined,
  settled: boolean,
  failed: boolean,
  resultText: string | undefined,
): CallModel {
  const generic = meta !== undefined && meta.kind === 'generic' ? meta : undefined
  const label = generic === undefined ? undefined : textOf(generic.label) ?? textOf(generic.toolName)
  const description = generic === undefined ? undefined : textOf(generic.text)
  const body: ReactNode[] = []
  if (generic !== undefined && generic.input !== undefined) {
    body.push(<JsonBlock key="input" label={props.t('tool.input')} payload={generic.input} defaultOpen truncatedLabel={truncatedLabel(props.t)} />)
  }
  if (generic !== undefined && generic.output !== undefined) {
    body.push(<JsonBlock key="output" label={props.t('tool.output')} payload={generic.output} defaultOpen truncatedLabel={truncatedLabel(props.t)} />)
  }
  const verbatim = resultText ?? description
  if (verbatim !== undefined && generic?.input === undefined && generic?.output === undefined) {
    body.push(<CodeBlock key="text" code={verbatim} {...codeLabels(props.t)} />)
  }
  return {
    kind: 'generic',
    title: label ?? props.t('tool.generic'),
    summary: failed
      ? firstLine(resultText) ?? description ?? props.t('tool.failed')
      : description ?? label ?? (settled ? props.t('tool.noOutput') : props.t('tool.running')),
    tone: failed ? 'error' : 'normal',
    icon: 'generic',
    body: body.length === 0 ? null : <>{body}</>,
  }
}

/**
 * Build the card model for one tool stage.
 *
 * @param props - card props.
 * @returns the summary row model; the body is null when there is nothing to show.
 */
function describeCall(props: ToolViewProps): CallModel {
  const settled = props.phase === 'result'
  const meta = settled ? metaOf(props.block) : undefined
  const failed = settled && isErrorBlock(props.block)
  const resultText = settled ? blockText(props.block) : undefined
  if (meta !== undefined) {
    switch (meta.kind) {
      case 'shell': return shellModel(props, meta, settled, failed, resultText)
      case 'read': return readModel(props, meta, settled, resultText)
      case 'write': return editModel(props, meta, settled, failed, resultText, true)
      case 'edit': return editModel(props, meta, settled, failed, resultText, false)
      case 'search': return searchModel(props, meta, settled, failed, resultText)
      case 'fetch': return fetchModel(props, meta, settled, failed, resultText)
      case 'task': return taskModel(props, meta, settled, failed, resultText)
      case 'generic': return genericModel(props, meta, settled, failed, resultText)
    }
  }
  // Arguments-only stage (or a result without meta): render a running shell row
  // for a shell-named call so the row never disappears; everything else falls
  // back to the generic card, keeping the name-derived kind so the acceptance
  // hook still reports what kind of call is running.
  if (props.toolName === SHELL_TOOL) return shellModel(props, undefined, settled, failed, resultText)
  return { ...genericModel(props, undefined, settled, failed, resultText), kind: toolCardKind(props.toolName) }
}

/**
 * Render one keyed tool view.
 *
 * @param props - Tool layer share plus locale seat.
 * @returns the native-styled card for this call stage.
 */
export function AaidToolView(props: ToolViewProps) {
  const { useDisclosure, t } = props
  const disclosure = useDisclosure()
  const model = useMemo(
    () => describeCall(props),
    // The card reads exactly these fields; keying the memo on their values keeps
    // a streamed transcript from rebuilding every row on unrelated churn.
    [props.block, props.phase, props.toolName, props.cwd, props.home, t],
  )
  const expandable = model.body !== null
  const settled = props.phase === 'result'
  const status: ToolCardStatus = !settled
    ? 'running'
    : isInterruptedBlock(props.block) ? 'canceled' : isErrorBlock(props.block) ? 'failed' : 'completed'
  return (
    <div className="aaid-tool" data-aad-tool={model.kind} data-aad-tool-status={status}>
      <DisclosureRow
        icon={<Glyph slot={model.icon} size={14} />}
        title={model.title}
        open={expandable && disclosure.expanded}
        expandable={expandable}
        onToggle={disclosure.toggle}
        expandOnRowClick
        previewChevron
        collapsedContent={(
          <>
            <span className="aaid-tool-sep" aria-hidden />
            <span className="aaid-tool-summary" data-tone={model.tone}>{model.summary}</span>
          </>
        )}
      >
        {model.body === null ? null : <div className="aaid-tool-body">{model.body}</div>}
      </DisclosureRow>
    </div>
  )
}
