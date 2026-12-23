/**
 * Tool card for `paseo_plan` calls (reuses DSH's native `MarkdownText`).
 * @module all-agents-in-dsh/client/tools/paseo-plan
 */

import type { ReactNode } from 'react'
import { MarkdownText } from '../ui/dsh-ui.js'
import {
  PaseoToolCardShell,
  callArgsOf,
  callStateOf,
  firstLineOf,
  metaRecordOf,
  paseoMarkdownLabels,
  resultTextOf,
  textOf,
  type PaseoToolViewProps,
} from './types.js'

/**
 * Render one `paseo_plan` tool card using DSH's native `MarkdownText`.
 * @param props - tool-view props (stage block, disclosure, translator).
 * @returns the collapsed-by-default plan card.
 */
export function PaseoPlanView(props: PaseoToolViewProps): ReactNode {
  const { t } = props
  const state = callStateOf(props)
  const args = callArgsOf(props.block)
  const meta = metaRecordOf(props.block)
  const resultText = resultTextOf(props.block)

  const text = textOf(args?.['text']) ?? textOf(meta?.['text']) ?? resultText
  const failed = state === 'failed' || state === 'canceled'
  const summary = failed
    ? firstLineOf(resultText) ?? t('tool.failed')
    : firstLineOf(text) ?? (state === 'running' ? t('tool.running') : undefined)

  return (
    <PaseoToolCardShell
      kind="paseo_plan"
      props={props}
      state={state}
      title={t('tool.plan')}
      summary={summary}
      expandable={text !== undefined && text.trim().length > 0}
    >
      {text !== undefined && text.trim().length > 0 && (
        <MarkdownText text={text} variant="compact" labels={paseoMarkdownLabels(t)} omitHtml />
      )}
    </PaseoToolCardShell>
  )
}
