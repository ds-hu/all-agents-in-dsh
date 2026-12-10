/**
 * Tool card for `paseo_mcp` calls (ENGINE-DESIGN §3.1/§3.2: MCP identity is
 * checked before the detail type).
 *
 * Header: status dot/spinner, `server: tool` identity from args/meta `mcp`,
 * falling back to the localized MCP title. Expanded body: input JSON (meta
 * `input`, else args minus the identity fields), output JSON (meta
 * `output`, else the result text), and — on failure — the recorded error
 * identity plus reason. JSON renders through `summarizeJson`, truncated.
 *
 * @module all-agents-in-dsh/client/tools/paseo-mcp
 */

import type { CSSProperties, ReactNode } from 'react'
import {
  PaseoToolCardShell,
  callArgsOf,
  callStateOf,
  firstLineOf,
  metaRecordOf,
  recordOf,
  resultErrorOf,
  resultTextOf,
  summarizeJson,
  summarizeJsonLine,
  textOf,
  type PaseoToolViewProps,
} from './types.js'

/** Monospace pre-wrap block for input/output JSON (inline: no CSS edits here). */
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
 * The MCP identity of one call: meta `mcp` first, then the args fields.
 *
 * @param args - parsed call arguments.
 * @param meta - settled meta record.
 * @returns `{ server, tool }` with whichever parts are known.
 */
function identityOf(
  args: Record<string, unknown> | undefined,
  meta: Record<string, unknown> | undefined,
): { readonly server?: string; readonly tool?: string } {
  const mcp = recordOf(meta?.['mcp'])
  const server = textOf(mcp?.['server']) ?? textOf(args?.['server'])
  const tool = textOf(mcp?.['tool']) ?? textOf(args?.['tool'])
  return {
    ...(server === undefined ? {} : { server }),
    ...(tool === undefined ? {} : { tool }),
  }
}

/**
 * Render one `paseo_mcp` tool card.
 *
 * @param props - tool-view props (stage block, disclosure, translator).
 * @returns the collapsed-by-default MCP card.
 */
export function PaseoMcpView(props: PaseoToolViewProps): ReactNode {
  const { t } = props
  const state = callStateOf(props)
  const args = callArgsOf(props.block)
  const meta = metaRecordOf(props.block)
  const resultText = resultTextOf(props.block)
  const error = resultErrorOf(props.block)

  const { server, tool } = identityOf(args, meta)
  const title = server !== undefined || tool !== undefined
    ? `${server ?? ''}: ${tool ?? ''}`.replace(/^:\s*|:\s*$/g, '') || t('tool.mcp')
    : t('tool.mcp')

  const input = meta?.['input'] !== undefined
    ? meta['input']
    : args === undefined
      ? undefined
      : Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'server' && key !== 'tool'))
  const output = meta?.['output'] !== undefined && meta['output'] !== null ? meta['output'] : resultText

  const failed = state === 'failed' || state === 'canceled'
  const summary = failed
    ? error?.reason ?? firstLineOf(resultText) ?? t('tool.failed')
    : summarizeJsonLine({ ...(server === undefined ? {} : { server }), ...(tool === undefined ? {} : { tool }) }) !== ''
      ? `${server ?? ''} ${tool ?? ''}`.trim() || undefined
      : state === 'running' ? t('tool.running') : undefined

  const expandable = input !== undefined || output !== undefined || error !== undefined

  return (
    <PaseoToolCardShell
      kind="paseo_mcp"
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
      {failed && error === undefined && resultText !== undefined && (
        <p className="aaid-error-text">{firstLineOf(resultText)}</p>
      )}
      {input !== undefined && (
        <Section label={t('tool.mcp')}>
          {/* TODO(locale): tool.input */}
          <pre style={PRE_STYLE}>{summarizeJson(input, 4000)}</pre>
        </Section>
      )}
      {output !== undefined && (
        <Section label={t('tool.mcp')}>
          {/* TODO(locale): tool.output */}
          <pre style={PRE_STYLE}>{summarizeJson(output, 8000)}</pre>
        </Section>
      )}
      {failed && resultText !== undefined && output !== resultText && (
        <pre style={PRE_STYLE}>{summarizeJson(resultText, 8000)}</pre>
      )}
    </PaseoToolCardShell>
  )
}
