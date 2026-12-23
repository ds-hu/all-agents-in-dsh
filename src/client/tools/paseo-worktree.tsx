/**
 * Tool card for `paseo_worktree_setup` calls (ENGINE-DESIGN §3.2).
 *
 * Header: status dot/spinner, localized title, and the branch name (falling
 * back to the worktree path). Expanded body: branch/path rows, the setup
 * log, and one row per setup command with its own status dot, exit code and
 * duration. Command rows come from the Host-attached meta (`commands[]`,
 * capped); the log falls back to the single result text block.
 *
 * @module all-agents-in-dsh/client/tools/paseo-worktree
 */

import type { ReactNode } from 'react'
import { StateDot, TerminalBlock, type StateDotState } from '../ui/dsh-ui.js'
import {
  PaseoToolCardShell,
  callArgsOf,
  callStateOf,
  firstLineOf,
  metaRecordOf,
  numberOf,
  paseoTerminalLabels,
  recordOf,
  resultTextOf,
  summarizeJson,
  textOf,
  type PaseoToolViewProps,
} from './types.js'

/** One recorded setup command (`{ index, command, cwd, log, status, exitCode, durationMs? }`). */
interface WorktreeCommand {
  readonly index: number
  readonly command: string
  readonly cwd: string
  readonly log: string
  readonly status: string
  readonly exitCode: number | null
  readonly durationMs?: number
}

/** Map one command status onto the shared status-dot language. */
function commandDot(status: string): StateDotState {
  switch (status) {
    case 'completed': return 'done'
    case 'failed': return 'error'
    case 'running': return 'ongoing'
    default: return 'idle'
  }
}

/**
 * Read the capped command list from result meta.
 *
 * @param meta - settled meta record.
 * @returns usable commands in meta order.
 */
function commandsOf(meta: Record<string, unknown> | undefined): readonly WorktreeCommand[] {
  const raw = meta?.['commands']
  if (!Array.isArray(raw)) return []
  const commands: WorktreeCommand[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const entry = recordOf(raw[index])
    if (entry === undefined) continue
    const command = textOf(entry['command'])
    if (command === undefined) continue
    const rawIndex = entry['index']
    const durationMs = numberOf(entry['durationMs'])
    const exitCode = numberOf(entry['exitCode'])
    commands.push({
      index: typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : index,
      command,
      cwd: textOf(entry['cwd']) ?? '',
      log: textOf(entry['log']) ?? '',
      status: textOf(entry['status']) ?? 'running',
      exitCode: exitCode === undefined ? null : Math.trunc(exitCode),
      ...(durationMs === undefined ? {} : { durationMs }),
    })
  }
  return commands
}

/**
 * Render one `paseo_worktree_setup` tool card.
 *
 * @param props - tool-view props (stage block, disclosure, translator).
 * @returns the collapsed-by-default worktree-setup card.
 */
export function PaseoWorktreeView(props: PaseoToolViewProps): ReactNode {
  const { t } = props
  const state = callStateOf(props)
  const args = callArgsOf(props.block)
  const meta = metaRecordOf(props.block)
  const resultText = resultTextOf(props.block)

  const worktreePath = textOf(meta?.['worktreePath']) ?? textOf(args?.['worktreePath'])
  const branchName = textOf(meta?.['branchName']) ?? textOf(args?.['branchName'])
  const log = resultText
  const commands = commandsOf(meta)
  const truncated = meta?.['truncated'] === true

  const failed = state === 'failed' || state === 'canceled'
  const summary = failed
    ? firstLineOf(resultText) ?? branchName ?? worktreePath ?? t('tool.failed')
    : branchName ?? worktreePath ?? (state === 'running' ? t('tool.running') : undefined)

  const expandable = worktreePath !== undefined || branchName !== undefined || log !== undefined || commands.length > 0

  return (
    <PaseoToolCardShell
      kind="paseo_worktree_setup"
      props={props}
      state={state}
      title={t('tool.worktreeSetup')}
      summary={summary}
      expandable={expandable}
    >
      {branchName !== undefined && <p className="aaid-note">{branchName}</p>}
      {worktreePath !== undefined && <p className="aaid-note">{worktreePath}</p>}
      {log !== undefined && (
        <TerminalBlock
          command={branchName ?? worktreePath ?? t('tool.worktreeSetup')}
          output={summarizeJson(log, 8000)}
          exitCode={failed ? 1 : 0}
          labels={paseoTerminalLabels(t)}
        />
      )}
      {commands.length > 0 && (
        <ul className="aaid-track-list">
          {commands.map(command => (
            <li key={command.index} className="aaid-track-row">
              <StateDot state={commandDot(command.status)} />
              <span className="aaid-label">{command.command}</span>
              {command.exitCode !== null && command.exitCode !== 0 && (
                <span className="aaid-error-text">{t('tool.exit', { code: command.exitCode })}</span>
              )}
              {command.durationMs !== undefined && (
                <span className="aaid-note">{`${Math.round(command.durationMs)}ms`}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {truncated && (
        <p className="aaid-note">
          {t('tool.truncated')}
        </p>
      )}
    </PaseoToolCardShell>
  )
}
