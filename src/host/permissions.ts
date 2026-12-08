/**
 * The permission bridge: an external agent's blocking question becomes a DSH
 * question card, and the human's click goes back to that agent.
 *
 * DSH already owns the UI for "the model needs your decision": `ask_user_question`
 * renders as a native card in the conversation, survives a reload, and its
 * answer path is the same one a first-party tool uses. Re-implementing an
 * approval card in the client would duplicate that and break the approval
 * chain's invariants, so the bridge only translates vocabulary:
 *
 * * Paseo's `actions[]` (each `allow`/`deny` with a label) become options;
 * * the chosen label maps back to its action id, which is what Paseo expects.
 *
 * "Always allow" is *not* invented here: when the agent's own provider offers a
 * persistent action it arrives as one more action, and choosing it is enough.
 * See `docs/ARCHITECTURE.md` ADR-006 for why DSH's `ctx.approval` is not used —
 * that chain answers a sandbox policy question, not an external agent's.
 *
 * @module all-agents-in-dsh/host/permissions
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { AskUserQuestionItem, AskUserQuestionOption } from '@deepseek-ai/dsh-user-questions'
import type { DiagnosticLog } from './log.js'
import type { PaseoPermissionAction, PaseoPermissionRequest, PaseoPermissionResponse } from './paseo/model.js'
import type { PermissionGate } from './turns.js'

/** Cap on the request payload shown inside the card. */
const MAX_DETAIL_CHARS = 4_000

/** Labels the card shows when a provider offers no deny action. */
const DENY_LABEL = 'Deny'
const ALLOW_LABEL = 'Allow'
const ALWAYS_LABEL = 'Always allow'

/** One agent lookup the gate needs, kept as a callback so this module owns no registry. */
export type AgentLookup = (sessionId: string) => Agent | undefined

/**
 * Translate external permission requests into native DSH questions.
 */
export class UserQuestionPermissionGate implements PermissionGate {
  constructor(
    private readonly ctx: Context,
    private readonly log: DiagnosticLog,
    private readonly resolveAgent: AgentLookup,
  ) {}

  /**
   * Ask the human and translate the answer.
   *
   * Never throws: a failed or canceled question becomes a deny with the reason,
   * because leaving an external agent blocked on a request nobody can answer is
   * worse than refusing it.
   *
   * @param sessionId - DSH Session that owns the external agent.
   * @param request - the external permission request.
   * @param signal - turn cancellation.
   * @returns the response to send back to Paseo.
   */
  async ask(sessionId: string, request: PaseoPermissionRequest, signal?: AbortSignal): Promise<PaseoPermissionResponse> {
    const agent: Agent | undefined = this.resolveAgent(sessionId)
    if (agent === undefined) {
      this.log.add('warn', `aaid: permission ${request.id} arrived with no live Session ${sessionId}`)
      return { behavior: 'deny', message: 'The Session that owns this agent is no longer open.', interrupt: true }
    }
    const actions = normaliseActions(request)
    const question = buildQuestion(request, actions)
    try {
      const answer = await this.ctx.userQuestions.ask({
        agent,
        questions: [question],
        ...(signal === undefined ? {} : { signal }),
      })
      return decisionFrom(answer.answers[0]?.selected, answer.answers[0]?.custom, actions)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log.add('warn', `aaid: permission question failed: ${message}`)
      return { behavior: 'deny', message: `No decision was recorded: ${message}`, interrupt: true }
    }
  }
}

/**
 * Guarantee at least one allow and one deny action to choose between.
 *
 * @param request - external request.
 * @returns the actions the card offers.
 */
export function normaliseActions(request: PaseoPermissionRequest): PaseoPermissionAction[] {
  const actions = (request.actions ?? []).filter(action => typeof action.label === 'string' && action.label.trim().length > 0)
  if (actions.length === 0) {
    return [
      { id: 'aaid-allow', label: ALLOW_LABEL, behavior: 'allow' },
      { id: 'aaid-deny', label: DENY_LABEL, behavior: 'deny' },
    ]
  }
  if (actions.some(action => action.behavior === 'allow') && actions.some(action => action.behavior === 'deny')) return actions
  return actions.some(action => action.behavior === 'allow')
    ? [...actions, { id: 'aaid-deny', label: DENY_LABEL, behavior: 'deny' }]
    : [...actions, { id: 'aaid-allow', label: ALLOW_LABEL, behavior: 'allow' }]
}

/**
 * Compose the native question for one external request.
 *
 * @param request - external request.
 * @param actions - offered actions, already normalised.
 * @returns one `ask_user_question` item.
 */
export function buildQuestion(request: PaseoPermissionRequest, actions: readonly PaseoPermissionAction[]): AskUserQuestionItem {
  const title = (request.title ?? '').trim()
  const heading = title.length > 0 ? title : `${request.provider}: ${request.name}`
  const detail = detailText(request)
  const options: AskUserQuestionOption[] = actions.map(action => ({ label: action.label }))
  const approve = actions.find(action => action.behavior === 'allow')?.label
  const reject = actions.find(action => action.behavior === 'deny')?.label
  const always = actions.find(action => action.behavior === 'allow' && isPersistent(action))?.label
  const useApprovalIntent = approve !== undefined && reject !== undefined
  return {
    id: request.id,
    question: heading,
    ...(detail.length === 0 ? {} : { detail }),
    header: heading.length <= 48 ? heading : `${heading.slice(0, 45)}…`,
    options,
    ...(useApprovalIntent && detail.length > 0
      ? {
          intent: {
            kind: 'approval' as const,
            approve: approve as string,
            reject: reject as string,
            ...(always === undefined ? {} : { always }),
          },
        }
      : {}),
  }
}

/**
 * Render the request body the card shows above the buttons.
 *
 * The ordering matters: `detail` is what Paseo's provider adapters fill in
 * (a `detail` is present for every ACP request), while `description` and `input`
 * are the vendor-SDK spellings some providers use. Rendering only the latter
 * would show an empty card for exactly the agents a person is most likely to
 * meet, so the readable detail wins whenever it exists.
 *
 * @param request - external request.
 * @returns readable detail, possibly empty.
 */
export function detailText(request: PaseoPermissionRequest): string {
  const rendered = request.detail === undefined ? '' : detailBody(request.detail)
  const description = typeof request.description === 'string' ? request.description.trim() : ''
  const input = request.input === undefined ? '' : safeJson(request.input)
  const parts = [rendered, description, input.length === 0 ? '' : `\`\`\`json\n${input}\n\`\`\``]
    .filter(part => part.length > 0)
  const text = parts.join('\n\n')
  return text.length <= MAX_DETAIL_CHARS ? text : `${text.slice(0, MAX_DETAIL_CHARS)}\n…`
}

/** Clamp one field of the rendered detail. */
function clip(value: string, limit = 900): string {
  const trimmed = value.trim()
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}\n…`
}

/**
 * Render one tool detail as the body a person can judge.
 *
 * This is deliberately shorter than the chat card's own rendering: a permission
 * prompt has to answer "what exactly am I approving" in the space of a question
 * card, so it shows the command or the path and drops everything optional.
 *
 * @param detail - the provider's structured tool detail.
 * @returns readable text; empty for a variant with nothing to show.
 */
export function detailBody(detail: NonNullable<PaseoPermissionRequest['detail']>): string {
  switch (detail.type) {
    case 'shell': {
      const header = detail.cwd === undefined ? '' : `# ${detail.cwd}\n`
      const output = detail.output === undefined || detail.output.trim().length === 0
        ? ''
        : `\n\n${clip(detail.output)}`
      return `${header}\`\`\`sh\n${clip(detail.command)}\n\`\`\`${output}`
    }
    case 'read': {
      const range = detail.offset === undefined ? '' : ` (from line ${detail.offset}${detail.limit === undefined ? '' : `, ${detail.limit} lines`})`
      return `Read \`${detail.filePath}\`${range}`
    }
    case 'edit':
    case 'write': {
      const diff = detail.type === 'edit'
        ? detail.unifiedDiff ?? diffBlock(detail.oldString, detail.newString)
        : detail.content === undefined ? '' : `\`\`\`\n${clip(detail.content)}\n\`\`\``
      return `Write \`${detail.filePath}\`${diff.length === 0 ? '' : `\n\n${diff}`}`
    }
    case 'search': {
      const scope = detail.toolName === undefined ? '' : ` (${detail.toolName})`
      return `Search${scope}: \`${detail.query}\``
    }
    case 'fetch':
      return `Fetch \`${detail.url}\`${detail.prompt === undefined ? '' : `\n\n${clip(detail.prompt)}`}`
    case 'sub_agent':
      return `Sub-agent${detail.subAgentType === undefined ? '' : ` (${detail.subAgentType})`}${detail.description === undefined ? '' : `\n\n${clip(detail.description)}`}`
    case 'worktree_setup':
      return `Worktree \`${detail.worktreePath}\`${detail.branchName.length === 0 ? '' : ` on ${detail.branchName}`}`
    case 'plain_text':
      return clip(detail.text ?? detail.label ?? '')
    default:
      return clip(safeJson(detail))
  }
}

/** Render an old/new pair as a compact diff block. */
function diffBlock(oldString: string | undefined, newString: string | undefined): string {
  const lines: string[] = []
  if (oldString !== undefined) for (const line of oldString.split('\n')) lines.push(`- ${line}`)
  if (newString !== undefined) for (const line of newString.split('\n')) lines.push(`+ ${line}`)
  return lines.length === 0 ? '' : `\`\`\`diff\n${clip(lines.join('\n'))}\n\`\`\``
}

/** Serialize an unknown payload without throwing. */
function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** Whether one allow action reads as a persistent grant. */
function isPersistent(action: PaseoPermissionAction): boolean {
  const id = action.id.toLowerCase()
  return id.includes('always') || /always/i.test(action.label)
}

/**
 * Map the human's selection back to a Paseo response.
 *
 * @param selected - selected option labels, if any.
 * @param custom - free text, if any.
 * @param actions - the offered actions.
 * @returns allow with the action id, or deny with a reason.
 */
export function decisionFrom(
  selected: readonly string[] | undefined,
  custom: string | undefined,
  actions: readonly PaseoPermissionAction[],
): PaseoPermissionResponse {
  const label = selected?.[0]
  const action = label === undefined ? undefined : actions.find(candidate => candidate.label === label)
  if (action === undefined) {
    const reason = custom?.trim()
    return {
      behavior: 'deny',
      message: reason !== undefined && reason.length > 0 ? reason : 'The request was dismissed without a decision.',
      interrupt: true,
    }
  }
  return action.behavior === 'allow'
    ? { behavior: 'allow', selectedActionId: action.id }
    : {
        behavior: 'deny',
        selectedActionId: action.id,
        message: custom?.trim() ?? `Denied via ${action.label}.`,
      }
}

/** Exported for the client's matching label constants. */
export const PERMISSION_LABELS = { allow: ALLOW_LABEL, deny: DENY_LABEL, always: ALWAYS_LABEL } as const
