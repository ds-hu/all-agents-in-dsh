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
  const resultText = resultTextOf(props.block)
  const error = resultErrorOf(props.block)

  const name = textOf(meta?.['name']) ?? textOf(meta?.['label']) ?? textOf(args?.['name']) ?? props.toolName
  const title = name !== '' ? name : t('tool.generic')

  const metaInput = meta?.['input']
  const metaOutput = meta?.['output']
  const metaDetail = meta?.['detail']
  const metaText = textOf(meta?.['text'])
  const structured = metaInput !== undefined || metaOutput !== undefined
  const bodyText = resultText ?? metaText
  const failed = state === 'failed' || state === 'canceled'

  const summary = failed
    ? error?.reason ?? firstLineOf(resultText) ?? t('tool.failed')
    : firstLineOf(bodyText) ?? summarizeJsonLine(args) ?? (state === 'running' ? t('tool.running') : undefined)

  const expandable = args !== undefined || bodyText !== undefined || structured || metaDetail !== undefined || error !== undefined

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
      {args !== undefined && (
        <Section label={t('tool.args')}>
          <StructuredValue value={args} label={t('tool.args')} t={t} />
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
