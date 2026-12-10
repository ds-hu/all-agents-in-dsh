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

import type { CSSProperties, ReactNode } from 'react'
import {
  PaseoToolCardShell,
  callArgsOf,
  callStateOf,
  firstLineOf,
  metaRecordOf,
  resultErrorOf,
  resultTextOf,
  summarizeJson,
  summarizeJsonLine,
  textOf,
  type PaseoToolViewProps,
} from './types.js'

/** Monospace pre-wrap block for args/result JSON and text (inline: no CSS edits here). */
const PRE_STYLE: CSSProperties = {
  margin: 0,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  maxHeight: 320,
  overflowY: 'auto',
  fontFamily: 'var(--ds-font-family-code, ui-monospace, monospace)',
  fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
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
        <Section label={t('tool.generic')}>
          {/* TODO(locale): tool.args */}
          <pre style={PRE_STYLE}>{summarizeJson(args, 4000)}</pre>
        </Section>
      )}
      {structured ? (
        <>
          {metaInput !== undefined && (
            <Section label={t('tool.generic')}>
              {/* TODO(locale): tool.input */}
              <pre style={PRE_STYLE}>{summarizeJson(metaInput, 4000)}</pre>
            </Section>
          )}
          {metaOutput !== undefined && (
            <Section label={t('tool.generic')}>
              {/* TODO(locale): tool.output */}
              <pre style={PRE_STYLE}>{summarizeJson(metaOutput, 8000)}</pre>
            </Section>
          )}
        </>
      ) : metaDetail !== undefined ? (
        <Section label={t('tool.generic')}>
          {/* TODO(locale): tool.detail */}
          <pre style={PRE_STYLE}>{summarizeJson(metaDetail, 8000)}</pre>
        </Section>
      ) : bodyText !== undefined ? (
        <pre style={PRE_STYLE}>{summarizeJson(bodyText, 8000)}</pre>
      ) : null}
    </PaseoToolCardShell>
  )
}
