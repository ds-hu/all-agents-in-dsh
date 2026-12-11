/**
 * Tool card for `paseo_plan` calls (ENGINE-DESIGN §3.2 `plan`).
 *
 * The plan text (args `text`, else meta `text`, else the result text block)
 * is markdown-ish: `#` headings render as quiet section lines and list
 * lines (`-`, `*`, `1.`, optionally `[x]` / `[ ]` / `[~]`) become steps with
 * done markers. The header shows `plan.progress` once any step parses;
 * otherwise it falls back to the first usable line. Nothing is injected as
 * HTML — every line is a React text node.
 *
 * @module all-agents-in-dsh/client/tools/paseo-plan
 */

import type { ReactNode } from 'react'
import { CheckIcon } from '../ui/icons.js'
import { StateDot } from '../ui/primitives.js'
import type { AaidStateDotState } from '../ui/primitives.js'
import {
  PaseoToolCardShell,
  callArgsOf,
  callStateOf,
  firstLineOf,
  metaRecordOf,
  resultTextOf,
  textOf,
  type PaseoToolViewProps,
} from './types.js'

/** Lifecycle of one parsed plan step. */
type PlanStepStatus = 'done' | 'active' | 'pending'

/** One parsed plan line: a heading label or a step. */
interface PlanLine {
  readonly heading?: string
  readonly text?: string
  readonly status?: PlanStepStatus
}

/** List marker plus an optional checkbox, capturing the remaining text. */
const STEP_LINE = /^\s*(?:[-*+•]|\d+[.)])\s+(?:\[(x|X|✓|~|>| |\u00a0?)\]\s*)?(.*)$/

/**
 * Classify one raw plan line.
 *
 * @param raw - one line of plan text.
 * @returns the heading/step model, or `undefined` for a blank line.
 */
function planLineOf(raw: string): PlanLine | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const heading = /^#{1,6}\s+(.*)$/.exec(trimmed)
  if (heading?.[1]) return { heading: heading[1] }
  const step = STEP_LINE.exec(trimmed)
  if (step?.[2] !== undefined && step[2].trim() !== '') {
    const box = step[1]
    const status: PlanStepStatus = box === 'x' || box === 'X' || box === '✓'
      ? 'done'
      : box === '~' || box === '>'
        ? 'active'
        : 'pending'
    return { text: step[2].trim(), status }
  }
  if (trimmed.startsWith('✓') || trimmed.startsWith('[x]') || trimmed.startsWith('[X]')) {
    return { text: trimmed.replace(/^[✓[]xX\]?\s*/i, '').trim(), status: 'done' }
  }
  return { text: trimmed, status: 'pending' }
}

/**
 * Parse plan text into heading/step lines.
 *
 * @param text - raw plan text.
 * @returns the parsed lines in order.
 */
function planLinesOf(text: string | undefined): readonly PlanLine[] {
  if (text === undefined) return []
  const lines: PlanLine[] = []
  for (const raw of text.split('\n')) {
    const line = planLineOf(raw)
    if (line !== undefined) lines.push(line)
  }
  return lines
}

/** Map a step status onto the shared status-dot language. */
function stepDot(status: PlanStepStatus): AaidStateDotState {
  switch (status) {
    case 'done': return 'success'
    case 'active': return 'ongoing'
    case 'pending': return 'idle'
  }
}

/**
 * Render one `paseo_plan` tool card.
 *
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
  const lines = planLinesOf(text)
  const steps = lines.filter(line => line.text !== undefined)
  const done = steps.filter(step => step.status === 'done').length

  const failed = state === 'failed' || state === 'canceled'
  const summary = failed
    ? firstLineOf(resultText) ?? t('tool.failed')
    : steps.length > 0
      ? t('plan.progress', { done, total: steps.length })
      : firstLineOf(text) ?? (state === 'running' ? t('tool.running') : undefined)

  return (
    <PaseoToolCardShell
      kind="paseo_plan"
      props={props}
      state={state}
      title={t('tool.plan')}
      summary={summary}
      expandable={lines.length > 0}
    >
      {steps.length > 0 && (
        <p className="aaid-note">{t('plan.progress', { done, total: steps.length })}</p>
      )}
      <div>
        {lines.map((line, index) => line.heading !== undefined ? (
          <p key={index} className="aaid-track-title">{line.heading}</p>
        ) : (
          <div key={index} className="aaid-track-row">
            <StateDot state={stepDot(line.status ?? 'pending')} />
            {line.status === 'done' && (
              <span className="aaid-icon" aria-hidden>
                <CheckIcon width={12} height={12} />
              </span>
            )}
            <span className="aaid-label">{line.text}</span>
          </div>
        ))}
      </div>
    </PaseoToolCardShell>
  )
}
