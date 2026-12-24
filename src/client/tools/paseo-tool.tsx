/**
 * Generic tool card for `paseo_tool` calls (ENGINE-DESIGN §3.2 fallback rows:
 * `plain_text`, `unknown`, and any detail that failed native validation).
 *
 * Header: status dot/spinner, the tool name (meta `name`/`label`, else args
 * `name`, else the wire name), and a compact one-line JSON summary of the
 * args or the first result line. Expanded body: error identity on failure,
 * the call arguments as truncated JSON, then the result — meta
 * `input`/`output` when the Host kept them structured, else the raw detail,
 * else the verbatim result text. Everything renders as text nodes.
 *
 * @module all-agents-in-dsh/client/tools/paseo-tool
 */

import type { ReactNode } from 'react'
import { CodeBlock, JsonTree } from '../ui/dsh-ui.js'
import {
  PaseoToolCardShell,
  callArgsOf,
  callStateOf,
  firstLineOf,
  metaRecordOf,
  paseoJsonLabels,
  resultErrorOf,
  resultTextOf,
  summarizeJson,
  summarizeJsonLine,
  textOf,
  type PaseoToolViewProps,
} from './types.js'

/** Render structured values with native `JsonTree`, text with native `CodeBlock`. */
function StructuredValue({ value, label, t }: { readonly value: unknown; readonly label: string; readonly t: PaseoToolViewProps['t'] }): ReactNode {
  if (typeof value === 'object' && value !== null) {
    return <JsonTree data={value} label={label} labels={paseoJsonLabels(t)} copyable expandTopLevel />
  }
  return <CodeBlock code={summarizeJson(value, 8000)} copyLabel={t('terminal.copy')} copiedLabel={t('terminal.copied')} showHeader={false} />
}

/** Labeled section inside an expanded card body. */
function Section({ label, children }: { readonly label: string; readonly children?: ReactNode }): ReactNode {
  return (
    <div>
      <p className="aaid-note">{label}</p>
      {children}
    </div>
  )
}

/** Return non-blank string text, else `undefined`. */
function nonBlankText(value: unknown): string | undefined {
  const text = textOf(value)
  return text !== undefined && text.trim() !== '' ? text : undefined
}

/** Whether a fallback `meta.detail` value carries meaningful data beyond an empty `unknown` envelope. */
function hasDetailContent(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value !== 'object') return value !== ''
  if (Array.isArray(value)) return value.length > 0
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null)
  if (entries.length === 0) return false
  return !(entries.length === 1 && entries[0]?.[0] === 'kind' && entries[0]?.[1] === 'unknown')
}

/** Compact one-line summary for call arguments, suppressing empty `{}` / `null`. */
function summarizeUsefulArgs(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return undefined
  const line = summarizeJsonLine(value)
  return line === '' || line === 'null' || line === '{}' ? undefined : line
}

/**
 * Render one `paseo_tool` (generic) tool card.
 *
 * @param props - tool-view props (stage block, disclosure, translator).
 * @returns the collapsed-by-default generic card.
 */
export function PaseoToolView(props: PaseoToolViewProps): ReactNode {
  const { t } = props
  const state = callStateOf(props)
  const args = callArgsOf(props.block)
  const meta = metaRecordOf(props.block)
  const rawResultText = resultTextOf(props.block)
  const error = resultErrorOf(props.block)

  const title = nonBlankText(meta?.['label'])
    ?? nonBlankText(args?.['label'])
    ?? nonBlankText(meta?.['name'])
    ?? nonBlankText(args?.['name'])
    ?? (props.toolName !== '' && props.toolName !== 'paseo_tool' ? props.toolName : t('tool.generic'))

  const metaInput = meta?.['input'] !== null ? meta?.['input'] : undefined
  const metaOutput = meta?.['output'] !== null ? meta?.['output'] : undefined
  const metaDetail = hasDetailContent(meta?.['detail']) ? meta?.['detail'] : undefined
  const metaText = nonBlankText(meta?.['text'])
  const argsInput = args?.['input'] !== null ? args?.['input'] : undefined
  const argsText = nonBlankText(args?.['text'])
  // Suppress literal `"null"` emitted by older hosts when `meta.output` is explicitly `null`.
  const resultText = rawResultText !== undefined && rawResultText.trim() !== '' && !(rawResultText.trim() === 'null' && meta?.['output'] === null)
    ? rawResultText
    : undefined

  const structured = metaInput !== undefined || metaOutput !== undefined
  const bodyText = resultText ?? metaText ?? argsText
  const failed = state === 'failed' || state === 'canceled'

  const extraArgs = args === undefined
    ? undefined
    : Object.fromEntries(Object.entries(args).filter(([key, value]) => {
        if (key === 'name' || key === 'label') return false
        if (key === 'input' && metaInput !== undefined) return false
        if (key === 'text' && bodyText !== undefined) return false
        return value !== undefined && value !== null
      }))
  const hasExtraArgs = extraArgs !== undefined && Object.keys(extraArgs).length > 0
  const summaryArgs = argsInput !== undefined
    ? summarizeUsefulArgs(argsInput)
    : hasExtraArgs
      ? summarizeUsefulArgs(extraArgs)
      : undefined

  const summary = failed
    ? error?.reason ?? firstLineOf(resultText) ?? t('tool.failed')
    : firstLineOf(bodyText) ?? summaryArgs ?? (state === 'running' ? t('tool.running') : undefined)

  const expandable = hasExtraArgs || bodyText !== undefined || structured || metaDetail !== undefined || error !== undefined

  return (
    <PaseoToolCardShell
      kind="paseo_tool"
      props={props}
      state={state}
      title={title}
      summary={summary}
      expandable={expandable}
    >
      {failed && error !== undefined && (
        <Section label={t('tool.failed')}>
          <p className="aaid-error-text">{summarizeJson(error.reason ?? error.code ?? error.name, 2000)}</p>
        </Section>
      )}
      {hasExtraArgs && (
        <Section label={t('tool.args')}>
          <StructuredValue value={extraArgs} label={t('tool.args')} t={t} />
        </Section>
      )}
      {structured ? (
        <>
          {metaInput !== undefined && (
            <Section label={t('tool.input')}>
              <StructuredValue value={metaInput} label={t('tool.input')} t={t} />
            </Section>
          )}
          {metaOutput !== undefined && (
            <Section label={t('tool.output')}>
              <StructuredValue value={metaOutput} label={t('tool.output')} t={t} />
            </Section>
          )}
        </>
      ) : metaDetail !== undefined ? (
        <Section label={t('tool.detail')}>
          <StructuredValue value={metaDetail} label={t('tool.detail')} t={t} />
        </Section>
      ) : bodyText !== undefined ? (
        <StructuredValue value={bodyText} label={t('tool.output')} t={t} />
      ) : null}
    </PaseoToolCardShell>
  )
}
