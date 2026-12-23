/**
 * Shared props and JSON helpers for the five `paseo_*` tool cards.
 *
 * The props restate the DSH `tool.call.toolview` entry contract
 * (`ToolCallOwnerProps & PropsLocale<'aaid'>`) structurally, exactly as the
 * retired `tool-views.tsx` did: the shipped owner types live in
 * `@deepseek-ai/dsh-client-ui-tool`, which a bundle may not value-import, and
 * the banned-import rule for this surface admits only `../ui/*` and `react`.
 * The `t` seat is typed from the local `AaidKey` union because the
 * `LocaleNamespaceMap` merge is declared in `client/index.tsx` (outside this
 * surface's edit scope); the runtime seat is the same function either way.
 *
 * Block shapes follow the native records (`StartedToolCall.argsRaw`,
 * `ToolResultNode.content` / `.meta` / `.isError` / `.error`): while running
 * the card reads its identity from the JSON `argsRaw` string; once settled it
 * reads the result meta the Host attached (ENGINE-DESIGN §3.2) with the single
 * text block as fallback. Nothing here trusts a provider shape — every read
 * goes through the narrowing helpers below.
 *
 * @module all-agents-in-dsh/client/tools/types
 */

import { createElement } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { StateDot, type StateDotState } from '../ui/dsh-ui.js'
import type { JsonTreeLabels, MarkdownLabels, TerminalBlockLabels } from '../ui/dsh-ui.js'
import { ChevronDownIcon, ChevronRightIcon } from '../ui/icons.js'
import { Spinner } from '../ui/primitives.js'
import type { AaidKey } from '../ui/locales.js'

/** Namespace translator seat handed to every registered tool view. */
export type AaidTranslate = (key: AaidKey, params?: Record<string, unknown>) => string

/** Disclosure state the Tool layer hands to a card (initially collapsed). */
export interface PaseoToolDisclosure {
  /** Whether the card body is currently expanded. */
  readonly expanded: boolean
  /** Whether this disclosure is expanded. */
  readonly setExpanded: (open: boolean) => void
  /** Flip the expanded state. */
  readonly toggle: () => void
}

/** Hook the Tool layer supplies: one initially-collapsed disclosure per call. */
export type PaseoUseDisclosure = () => PaseoToolDisclosure

/** Lifecycle stage of the call material being rendered. */
export type PaseoToolPhase = 'preparing' | 'start' | 'result'

/**
 * Structural face of the stage block the Tool layer admits.
 *
 * `preparing`/`start` blocks carry `argsRaw` (raw JSON arguments string);
 * `result` blocks carry `content` (text blocks), `meta`, `isError` and the
 * optional `error` identity. Fields are read defensively because the block is
 * `unknown` to this bundle by design.
 */
export interface PaseoToolBlock {
  /** Raw JSON arguments string (present on start/preparing blocks). */
  readonly argsRaw?: unknown
  /** Result content blocks (present on result blocks). */
  readonly content?: unknown
  /** Host-attached presentation meta (present on result blocks). */
  readonly meta?: unknown
  /** Whether the settled result reports a failure. */
  readonly isError?: unknown
  /** Failure identity (`{ name, code, reason? }`) on an error result. */
  readonly error?: unknown
}

/**
 * Props of every `paseo_*` tool card: the Tool layer's `tool.call.toolview`
 * owner share plus the `aaid` locale seat.
 */
export interface PaseoToolViewProps {
  /** Wire tool name that selected this card (`paseo_subagent`, …). */
  readonly toolName: string
  /** Call identity, stable across the call's phases. */
  readonly callId: string
  /** Lifecycle stage of the call material being rendered. */
  readonly phase: PaseoToolPhase
  /** The stage's admitted block (arguments while running, result once settled). */
  readonly block: PaseoToolBlock
  /** Session working directory (path context for summaries). */
  readonly cwd?: string | undefined
  /** Absolute home directory, so `cwd` collapses to `~` like the shipped cards. */
  readonly home?: string | undefined
  /** Open one file in the editor surface. */
  readonly openFile?: ((path: string) => void) | undefined
  /** Inspect this call in the trajectory view when available. */
  readonly inspect?: (() => void) | undefined
  /** Row disclosure bound to this call (collapsed by default). */
  readonly useDisclosure: PaseoUseDisclosure
  /** Namespace translator for the `aaid` dictionary. */
  readonly t: AaidTranslate
}

/** Component type of one registered `paseo_*` tool view. */
export type PaseoToolViewComponent = ComponentType<PaseoToolViewProps>

/** The five Paseo-only wire names this surface registers. */
export type PaseoToolWireName = 'paseo_subagent' | 'paseo_worktree_setup' | 'paseo_plan' | 'paseo_mcp' | 'paseo_tool'

/** Settled lifecycle state derived from the block, for dots and summaries. */
export type PaseoCallState = 'running' | 'completed' | 'failed' | 'canceled'

/**
 * Read a plain object from wire data.
 *
 * @param value - candidate value.
 * @returns the record, or `undefined` when the value is not a plain object.
 */
export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * Read a non-empty string.
 *
 * @param value - candidate value.
 * @returns the string, or `undefined` when absent, non-string, or empty.
 */
export function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * Read a finite number.
 *
 * @param value - candidate value.
 * @returns the number, or `undefined` when absent or non-finite.
 */
export function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Parse a raw JSON arguments string into an object.
 *
 * @param raw - the `argsRaw` string from a start/result block.
 * @returns the parsed record, or `undefined` when unparsable or not an object.
 */
export function argsRecordOf(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined
  try {
    return recordOf(JSON.parse(raw) as unknown)
  } catch {
    return undefined
  }
}

/**
 * Read the arguments of the current stage: `block.argsRaw` on a start block,
 * or `block.call.argsRaw` paired onto a settled result block.
 *
 * @param block - the stage's admitted block.
 * @returns the parsed argument record, or `undefined` before dispatch.
 */
export function callArgsOf(block: PaseoToolBlock): Record<string, unknown> | undefined {
  const direct = argsRecordOf(block.argsRaw)
  if (direct !== undefined) return direct
  const call = recordOf(recordOf(block)?.['call'])
  return argsRecordOf(call?.['argsRaw'])
}

/**
 * Read the Host-attached presentation meta of a settled call.
 *
 * @param block - the stage's admitted block.
 * @returns the meta record, or `undefined` while running / when absent.
 */
export function metaRecordOf(block: PaseoToolBlock): Record<string, unknown> | undefined {
  return recordOf(block.meta)
}

/** Failure identity carried on an error result block. */
export interface PaseoResultError {
  /** Error class name (e.g. `ToolError`, `AbortError`). */
  readonly name: string
  /** Stable machine code (e.g. `tool_failed`, `interrupted`). */
  readonly code: string
  /** Human-readable reason, when the provider supplied one. */
  readonly reason?: string
}

/**
 * Read the failure identity of a settled block.
 *
 * @param block - the stage's admitted block.
 * @returns the error identity, or `undefined` when none was recorded.
 */
export function resultErrorOf(block: PaseoToolBlock): PaseoResultError | undefined {
  const error = recordOf(block.error)
  if (error === undefined) return undefined
  const name = textOf(error['name']) ?? ''
  const code = textOf(error['code']) ?? ''
  const reason = textOf(error['reason'])
  return { name, code, ...(reason === undefined ? {} : { reason }) }
}

/**
 * Flatten a settled block's text content.
 *
 * @param block - the stage's admitted block.
 * @returns the joined text blocks, or `undefined` when there is no text.
 */
export function resultTextOf(block: PaseoToolBlock): string | undefined {
  const content = block.content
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

/**
 * The first non-blank line of a block of text, trimmed.
 *
 * @param value - text to scan.
 * @returns the first usable line, or `undefined` when none exists.
 */
export function firstLineOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const line = value.split('\n').find(entry => entry.trim() !== '')
  return line === undefined ? undefined : line.trim()
}

/**
 * Derive the settled lifecycle state of one call from its props.
 *
 * @param props - card props.
 * @returns `running` before a result lands; then `canceled` for an
 * interrupted error, `failed` for an error result, else `completed`.
 */
export function callStateOf(props: PaseoToolViewProps): PaseoCallState {
  if (props.phase !== 'result') return 'running'
  const error = resultErrorOf(props.block)
  if (error !== undefined && (error.code === 'interrupted' || error.code === 'canceled')) return 'canceled'
  return props.block.isError === true ? 'failed' : 'completed'
}

/**
 * Summarize an unknown JSON value as compact display text within a budget.
 *
 * Strings pass through verbatim (they are usually already display text);
 * everything else is pretty-printed with 2-space indent so the collapsed
 * header and expanded body stay readable. Over-long output is cut at
 * `maxChars` with a `… [truncated N characters]` tail naming the dropped
 * count. Cycles and other unserializable values degrade to
 * `[unserializable]` instead of throwing. `undefined` reads as empty.
 *
 * @param value - the value to summarize.
 * @param maxChars - character budget (default 4000; clamped at 0).
 * @returns display text no longer than the budget plus the truncation tail.
 */
export function summarizeJson(value: unknown, maxChars = 4000): string {
  const budget = Math.max(0, maxChars)
  let text: string
  if (value === undefined) {
    text = ''
  } else if (typeof value === 'string') {
    text = value
  } else {
    try {
      text = JSON.stringify(value, null, 2) ?? ''
    } catch {
      text = '[unserializable]'
    }
  }
  if (text.length <= budget) return text
  return `${text.slice(0, budget)}\n… [truncated ${text.length - budget} characters]`
}

/**
 * Compact one-line JSON for a collapsed header summary: no indentation, and
 * newlines collapsed so the summary stays on one line.
 *
 * @param value - the value to summarize.
 * @param maxChars - character budget (default 160).
 * @returns one-line display text within the budget.
 */
export function summarizeJsonLine(value: unknown, maxChars = 160): string {
  let text: string
  if (value === undefined) {
    text = ''
  } else if (typeof value === 'string') {
    text = value
  } else {
    try {
      text = JSON.stringify(value) ?? ''
    } catch {
      text = '[unserializable]'
    }
  }
  const flat = text.replace(/\s*\n\s*/g, ' ').trim()
  const budget = Math.max(0, maxChars)
  return flat.length <= budget ? flat : `${flat.slice(0, budget)}…`
}

/** Props of the shared {@link PaseoToolCardShell} chrome. */
export interface PaseoToolCardShellProps {
  /** Stable card kind for the DOM hook (`data-aaid-tool-kind`). */
  readonly kind: PaseoToolWireName
  /** Header title (localized kind label or tool name). */
  readonly title: string
  /** One-line header summary beside the title. */
  readonly summary?: string | undefined
  /** Settled lifecycle state (drives the dot and error tone). */
  readonly state: PaseoCallState
  /** Whether the expanded body holds anything worth showing. */
  readonly expandable: boolean
  /** Body content rendered while expanded. */
  readonly children?: ReactNode
  /** Card props carrying the disclosure hook. */
  readonly props: PaseoToolViewProps
}

/** Map a call state onto the shared status-dot language. */
function shellDotState(state: PaseoCallState): StateDotState {
  switch (state) {
    case 'running': return 'ongoing'
    case 'completed': return 'done'
    case 'failed': return 'error'
    case 'canceled': return 'warning'
  }
}

/** Shared native `MarkdownLabels` for `paseo_plan` cards. */
export function paseoMarkdownLabels(t: AaidTranslate): MarkdownLabels {
  return {
    code: { copyLabel: t('terminal.copy'), copiedLabel: t('terminal.copied') },
    footnotes: t('tool.detail'),
  }
}

/** Shared native `TerminalBlockLabels` for `paseo_worktree_setup` cards. */
export function paseoTerminalLabels(t: AaidTranslate): TerminalBlockLabels {
  return {
    commandLine: line => line,
    signal: signal => t('terminal.signal', { signal }),
    exitCode: code => t('terminal.exitCode', { code }),
    noExitCode: t('terminal.noExitCode'),
    running: t('terminal.running'),
    failed: t('terminal.failed'),
    done: t('terminal.done'),
    copy: t('terminal.copy'),
    copied: t('terminal.copied'),
    noOutput: t('terminal.noOutput'),
    collapseAria: t('terminal.collapse'),
    collapse: t('terminal.collapse'),
    expandAria: hidden => t('terminal.expand', { count: hidden }),
    expand: hidden => t('terminal.expand', { count: hidden }),
  }
}

/** Shared native `JsonTreeLabels` for `paseo_mcp` and `paseo_tool` cards. */
export function paseoJsonLabels(t: AaidTranslate): JsonTreeLabels {
  const copy = t('common.copy')
  const copied = t('terminal.copied')
  return {
    copyValue: copy,
    copyJson: copy,
    copyPath: copy,
    copyPrettyJson: copy,
    copyCompactJson: copy,
    copied,
    copyFailed: t('tool.failed'),
    collapseNode: t('terminal.collapse'),
    expandNode: t('tool.detail'),
    copyButtonTitle: action => action,
  }
}

/**
 * Shared collapsed-by-default card chrome for every `paseo_*` view: a header
 * row (status dot or spinner, title, one-line summary, chevron) that toggles
 * the body on click. The header is a real `<button>` so keyboard activation
 * (Enter/Space) works without extra wiring; the disclosure comes from the
 * Tool layer's `useDisclosure` hook, which starts collapsed and subscribes to
 * enclosing-turn resets.
 *
 * @param shell - see {@link PaseoToolCardShellProps}.
 * @returns the card element.
 */
export function PaseoToolCardShell({ kind, title, summary, state, expandable, children, props }: PaseoToolCardShellProps): ReactNode {
  const disclosure = props.useDisclosure()
  const open = expandable && disclosure.expanded
  const running = state === 'running'
  const failed = state === 'failed' || state === 'canceled'
  const dotLabel = running
    ? props.t('tool.running')
    : failed
      ? props.t('tool.failed')
      : props.t('badge.ready')
  return createElement(
    'div',
    { className: 'aaid-card-body', 'data-aaid-tool-kind': kind, 'data-aaid-tool-state': state },
    createElement(
      'button',
      {
        type: 'button',
        className: 'aaid-track-head',
        'aria-expanded': expandable ? open : undefined,
        disabled: !expandable,
        onClick: expandable ? disclosure.toggle : undefined,
      },
      createElement('span', { className: 'aaid-icon', 'aria-hidden': true },
        running
          ? createElement(Spinner, { label: props.t('tool.running') })
          : createElement(StateDot, { state: shellDotState(state), label: dotLabel })),
      createElement('span', { className: 'aaid-track-title aaid-label' }, title),
      summary !== undefined && summary !== ''
        ? createElement(
            'span',
            {
              className: 'aaid-track-count',
              'data-aaid-tone': failed ? 'error' : undefined,
              title: summary,
            },
            summary,
          )
        : null,
      expandable
        ? createElement('span', { className: 'aaid-icon', 'aria-hidden': true },
            open
              ? createElement(ChevronDownIcon, { width: 14, height: 14 })
              : createElement(ChevronRightIcon, { width: 14, height: 14 }))
        : null,
    ),
    open ? createElement('div', { className: 'aaid-card-body' }, children) : null,
  )
}
