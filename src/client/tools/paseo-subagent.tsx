/**
 * Tool card for `paseo_subagent` calls (ENGINE-DESIGN §3.2 `sub_agent`).
 *
 * Header: status dot/spinner, localized title, and the sub-agent's
 * description (falling back to its type, then the running/failed words).
 * Expanded body: the prompt-side description, the settled log/result text,
 * the child session id, and the capped action list (`toolName` + summary)
 * the Host attached as meta. All text renders as React text nodes.
 *
 * @module all-agents-in-dsh/client/tools/paseo-subagent
 */

import type { CSSProperties, ReactNode } from 'react'
import { StateDot } from '../ui/primitives.js'
import {
  PaseoToolCardShell,
  callArgsOf,
  callStateOf,
  firstLineOf,
  metaRecordOf,
  recordOf,
  resultTextOf,
  summarizeJson,
  textOf,
  type PaseoToolViewProps,
} from './types.js'

/** Monospace pre-wrap block for prompt/log text (inline: no CSS edits here). */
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

/** One recorded child action (`{ index, toolName, summary? }`). */
interface SubagentAction {
  readonly index: number
  readonly toolName: string
  readonly summary?: string
}

/**
 * Read the capped action list from result meta.
 *
 * @param meta - settled meta record.
 * @returns usable actions in meta order.
 */
function actionsOf(meta: Record<string, unknown> | undefined): readonly SubagentAction[] {
  const raw = meta?.['actions']
  if (!Array.isArray(raw)) return []
  const actions: SubagentAction[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const entry = recordOf(raw[index])
    if (entry === undefined) continue
    const toolName = textOf(entry['toolName'])
    if (toolName === undefined) continue
    const rawIndex = entry['index']
    const summary = textOf(entry['summary'])
    actions.push({
      index: typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : index,
      toolName,
      ...(summary === undefined ? {} : { summary }),
    })
  }
  return actions
}

/**
 * Render one `paseo_subagent` tool card.
 *
 * @param props - tool-view props (stage block, disclosure, translator).
 * @returns the collapsed-by-default sub-agent card.
 */
export function PaseoSubagentView(props: PaseoToolViewProps): ReactNode {
  const { t } = props
  const state = callStateOf(props)
  const args = callArgsOf(props.block)
  const meta = metaRecordOf(props.block)
  const resultText = resultTextOf(props.block)

  const description = textOf(meta?.['description']) ?? textOf(args?.['description'])
  const subAgentType = textOf(meta?.['subAgentType']) ?? textOf(args?.['subAgentType'])
  const childSessionId = textOf(meta?.['childSessionId']) ?? textOf(args?.['childSessionId'])
  const log = textOf(meta?.['log']) ?? resultText
  const actions = actionsOf(meta)

  const failed = state === 'failed' || state === 'canceled'
  const summary = failed
    ? firstLineOf(resultText) ?? description ?? subAgentType ?? t('tool.failed')
    : description ?? subAgentType ?? (state === 'running' ? t('tool.running') : undefined)

  const expandable = description !== undefined || log !== undefined || childSessionId !== undefined || actions.length > 0

  return (
    <PaseoToolCardShell
      kind="paseo_subagent"
      props={props}
      state={state}
      title={t('tool.subagent')}
      summary={summary}
      expandable={expandable}
    >
      {description !== undefined && (
        <Section label={description}>
          {/* TODO(locale): tool.prompt */}
          <p className="aaid-note">{t('tool.subagent')}</p>
          <pre style={PRE_STYLE}>{summarizeJson(description, 4000)}</pre>
        </Section>
      )}
      {subAgentType !== undefined && (
        <p className="aaid-note">
          {/* TODO(locale): tool.subagentType */}
          {subAgentType}
        </p>
      )}
      {log !== undefined && (
        <Section label={t('tool.subagent')}>
          <pre style={PRE_STYLE}>{summarizeJson(log, 8000)}</pre>
        </Section>
      )}
      {actions.length > 0 && (
        <ul className="aaid-track-list">
          {actions.map(action => (
            <li key={action.index} className="aaid-track-row">
              <StateDot state="done" />
              <span className="aaid-label">{action.toolName}</span>
              {action.summary !== undefined && <span className="aaid-note">{action.summary}</span>}
            </li>
          ))}
        </ul>
      )}
      {childSessionId !== undefined && <p className="aaid-note">{childSessionId}</p>}
    </PaseoToolCardShell>
  )
}
