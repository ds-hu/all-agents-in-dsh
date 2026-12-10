/**
 * The approval bridge: an external agent's blocking request becomes a native
 * interaction, and the human's choice goes back to that agent.
 *
 * Two surfaces can settle a request, in this order:
 *
 * 1. **The control plane's pending card.** The request is published as an
 *    {@link AaidPendingView} through `control.setPending` and answered through the
 *    `PendingInteractionPort` — the AAID client renders it with the same aliases,
 *    buttons and detail panel DSH's own approval card uses, and the answer arrives
 *    over `/aaid/action` (`answerPending`). This is the primary path: it can show an
 *    agent's plan, a question form and a tool approval in one vocabulary without
 *    re-implementing three DSH cards.
 * 2. **DSH's own question card**, as a fallback when no browser claims the request
 *    in time. `ctx.userQuestions.ask({ intent:{kind:'approval'} })` is answered by
 *    whichever client is attached, so a headless or half-loaded browser still gets
 *    a decision instead of leaving the external agent blocked forever.
 *
 * Why the requests are queued per Session: `control.setPending` holds **one** view
 * per Session, and a provider can raise several requests for parallel tool calls
 * (Claude Code does). Publishing the second would overwrite the first, so exactly
 * one request per Session is on the wire at a time, in arrival order — which is
 * also the only order a person can answer in.
 *
 * Why v0.1.0's card is now the fallback rather than the only path: see
 * `docs/ARCHITECTURE.md` ADR-006. DSH's `ctx.approval` chain is still not used —
 * it answers the sandbox policy question and requires an open DSH turn
 * (`approval/asked` is turn-enclosed), while an external request is usually raised
 * *between* steps, when the harness has already closed the step that asked.
 *
 * @module all-agents-in-dsh/host/approvals
 */

import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionIntent,
  AskUserQuestionItem,
  AskUserQuestionOption,
} from '@deepseek-ai/dsh-user-questions'
import type { AaidPendingAnswer, AaidPendingOptionView, AaidPendingQuestionView, AaidPendingView } from '../shared/control.js'
import type { PendingInteractionPort } from './control.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoPermissionAction, PaseoPermissionRequest, PaseoPermissionResponse } from './paseo/model.js'
import type { PermissionGate } from './turns.js'

/** Cap on the request payload shown inside a card. */
const MAX_DETAIL_CHARS = 4_000

/** Labels the card shows when a provider offers no deny action. */
const DENY_LABEL = 'Deny'
const ALLOW_LABEL = 'Allow'

/**
 * How long the control plane's card may hold a request before the native question
 * card takes over.
 *
 * A person reading a plan needs time, so this is not a UI timeout — it is the
 * point after which "nobody is attached" is the more likely explanation than "still
 * deciding". Headless runs (CI, a `dsh` session with no browser) never publish at
 * all, so they reach the fallback immediately and do not pay for it.
 */
export const DEFAULT_ANSWER_TIMEOUT_MS = 120_000

/** One question of the provider's own form, kept next to its option ids. */
export interface PendingQuestionSpec {
  readonly id: string
  readonly question: string
  readonly header?: string
  readonly detail?: string
  readonly multiSelect: boolean
  /** Options in provider order, with the ids the view offers for them. */
  readonly options: readonly { readonly id: string; readonly label: string }[]
}

/**
 * Everything the bridge needs from the Host.
 *
 * The bridge owns no registry and no Context on purpose: it is the one place that
 * turns a provider request into a decision, so it must be exercisable with plain
 * callbacks.
 */
export interface ApprovalEnvironment {
  readonly log: DiagnosticLog
  /** Publish (or clear) the interaction the Session is blocked on. */
  readonly setPending: (sessionId: string, view: AaidPendingView | null) => void
  /** Live DSH Agent behind one Session, for the native fallback card. */
  readonly resolveAgent: (sessionId: string) => Agent | undefined
  /** Ask DSH's own question card. */
  readonly askNative: (input: {
    agent: Agent
    questions: AskUserQuestionItem[]
    signal?: AbortSignal | undefined
  }) => Promise<AskUserQuestionAnswer>
  /**
   * Whether a browser is attached right now.
   *
   * When nobody is listening, waiting out {@link DEFAULT_ANSWER_TIMEOUT_MS} per
   * request would stall every headless turn for two minutes, so the bridge asks the
   * Host instead of assuming.
   */
  readonly browserAttached: () => boolean
  /** Deadline before the fallback card takes over; `0` waits for the browser forever. */
  readonly answerTimeoutMs?: number | undefined
}

/** One caller waiting for one request's decision. */
interface QueuedRequest {
  readonly request: PaseoPermissionRequest
  readonly signal: AbortSignal | undefined
  readonly resolve: (response: PaseoPermissionResponse) => void
}

/** The published request, with the callbacks that end its wait. */
interface PublishedRequest {
  readonly requestId: string
  /** The browser answered. */
  readonly answer: (answer: AaidPendingAnswer) => void
  /** The wait ended without an answer; the message becomes the denial reason. */
  readonly abandon: (message: string) => void
}

/** What one wait produced. */
type WaitOutcome =
  | { readonly kind: 'answer'; readonly answer: AaidPendingAnswer }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'aborted'; readonly message: string }

/**
 * The bridge object itself: the {@link PermissionGate} the turn pump asks and the
 * {@link PendingInteractionPort} the control plane answers through.
 *
 * One instance serves every Session; per-Session state is keyed by Session id and
 * dropped when that queue drains.
 */
export class ApprovalBridge implements PermissionGate, PendingInteractionPort {
  /** Requests waiting for their turn, in arrival order, per Session. */
  private readonly queues = new Map<string, QueuedRequest[]>()
  /** Sessions whose queue is currently being drained. */
  private readonly draining = new Set<string>()
  /** The one published request per Session, if any. */
  private readonly published = new Map<string, PublishedRequest>()
  /** Sessions whose conversation closed; they must not publish anything new. */
  private readonly closed = new Set<string>()
  private disposed = false

  constructor(private readonly env: ApprovalEnvironment) {}

  /**
   * Ask the human to settle one external request.
   *
   * Never throws: a failed, canceled or unanswered request becomes a deny with the
   * reason, because leaving an external agent blocked on a decision nobody can make
   * is worse than refusing it.
   *
   * @param sessionId - DSH Session that owns the external agent.
   * @param request - the external request.
   * @param signal - turn cancellation.
   * @returns the response to send back to the daemon.
   */
  ask(sessionId: string, request: PaseoPermissionRequest, signal?: AbortSignal): Promise<PaseoPermissionResponse> {
    if (this.disposed) {
      return Promise.resolve(deny('The AAID bridge is shutting down.', true))
    }
    this.closed.delete(sessionId)
    return new Promise<PaseoPermissionResponse>((resolve) => {
      const queue = this.queues.get(sessionId) ?? []
      queue.push({ request, signal, resolve })
      this.queues.set(sessionId, queue)
      if (queue.length > 1) {
        this.env.log.add(
          'info',
          `aaid: queued permission ${request.id} for ${sessionId} behind ${queue.length - 1} open request(s)`,
        )
      }
      void this.drain(sessionId)
    })
  }

  /**
   * Answer the published request of one Session.
   *
   * A stale answer (the card the person clicked belongs to a request that already
   * timed out) is ignored rather than applied: the provider has moved on, and
   * answering the *current* request with it would approve something nobody read.
   *
   * @param sessionId - Session whose request is being answered.
   * @param pending - the published view, as the control plane knows it.
   * @param answer - the browser's answer.
   */
  answer(sessionId: string, pending: AaidPendingView, answer: AaidPendingAnswer): Promise<void> {
    const published = this.published.get(sessionId)
    if (published === undefined || published.requestId !== pending.requestId) {
      // Reporting success here lied: the caller cleared the pending view, the card
      // closed, and the request the person meant to answer went on waiting for the
      // deadline. A refusal keeps the card open and is the only outcome that lets the
      // next attempt aim at the request that is actually waiting.
      const waiting = published === undefined ? 'nothing' : published.requestId
      this.env.log.add(
        'warn',
        `aaid: refused answer for ${pending.requestId} on ${sessionId}: ${waiting} is the request waiting`,
      )
      throw new Error(`this request is no longer waiting (${waiting === 'nothing' ? 'the Host settled it' : `${waiting} is waiting`})`)
    }
    this.env.log.add(
      'info',
      `aaid: permission ${pending.requestId} answered from the browser (option ${answer.optionId}) for ${sessionId}`,
    )
    published.answer(answer)
    return Promise.resolve()
  }

  /** Deny everything still waiting and refuse new requests (bridge teardown). */
  dispose(): void {
    this.disposed = true
    for (const [sessionId, published] of [...this.published.entries()]) {
      published.abandon('The AAID bridge is shutting down.')
      this.published.delete(sessionId)
      this.env.setPending(sessionId, null)
    }
    for (const [sessionId, queue] of [...this.queues.entries()]) {
      for (const entry of queue) entry.resolve(deny('The AAID bridge is shutting down.', true))
      this.queues.delete(sessionId)
    }
  }

  /**
   * Deny whatever one Session still has open (its conversation closed).
   *
   * @param sessionId - Session being closed.
   */
  forget(sessionId: string): void {
    this.closed.add(sessionId)
    const published = this.published.get(sessionId)
    if (published !== undefined) {
      published.abandon('The Session that owns this agent is no longer open.')
      this.published.delete(sessionId)
      this.env.setPending(sessionId, null)
    }
    const queue = this.queues.get(sessionId)
    if (queue !== undefined) {
      for (const entry of queue) entry.resolve(deny('The Session that owns this agent is no longer open.', true))
      this.queues.delete(sessionId)
    }
  }

  /** Settle one Session's queued requests one at a time. */
  private async drain(sessionId: string): Promise<void> {
    if (this.draining.has(sessionId)) return
    this.draining.add(sessionId)
    try {
      while (!this.disposed) {
        const queue = this.queues.get(sessionId)
        const next = queue?.[0]
        if (queue === undefined || next === undefined) break
        const response = await this.settle(sessionId, next)
        queue.shift()
        next.resolve(response)
      }
    } finally {
      this.draining.delete(sessionId)
      if ((this.queues.get(sessionId)?.length ?? 0) === 0) this.queues.delete(sessionId)
    }
  }

  /**
   * Produce the decision for one request: published card first, native card second.
   *
   * @param sessionId - Session that owns the agent.
   * @param entry - the queued request.
   * @returns the response to send back to the daemon.
   */
  private async settle(sessionId: string, entry: QueuedRequest): Promise<PaseoPermissionResponse> {
    const { request, signal } = entry
    if (this.closed.has(sessionId)) {
      // The conversation was torn down while this request waited its turn; nothing
      // can answer it now, and publishing it would resurrect a closed Session's card.
      return deny('The Session that owns this agent is no longer open.', true)
    }
    const actions = normaliseActions(request)
    const questions = questionSpecsOf(request)
    if (signal?.aborted === true) {
      this.env.log.add('info', `aaid: permission ${request.id} abandoned: the turn was interrupted`)
      return deny('The turn was interrupted.', true)
    }
    if (!this.env.browserAttached()) {
      this.env.log.add('debug', `aaid: no browser attached, asking the native card for ${request.id}`)
      return this.askNative(sessionId, entry, actions, questions)
    }
    const view = pendingViewOf(request, actions, questions)
    const outcome = await this.waitForBrowser(sessionId, entry, view)
    switch (outcome.kind) {
      case 'answer':
        return answerToResponse(actions, questions, outcome.answer)
      case 'aborted':
        return deny(outcome.message, true)
      case 'timeout':
        this.env.log.add(
          'info',
          `aaid: no browser answer for ${request.id} within ${this.timeoutMs()}ms, falling back to the native card`,
        )
        return this.askNative(sessionId, entry, actions, questions)
    }
  }

  /** Publish one request and wait for the browser, a deadline, or the turn ending. */
  private waitForBrowser(sessionId: string, entry: QueuedRequest, view: AaidPendingView): Promise<WaitOutcome> {
    return new Promise<WaitOutcome>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      /** Withdraw the published view; safe to call once, from `finish` only. */
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        entry.signal?.removeEventListener('abort', onAbort)
        if (this.published.get(sessionId)?.requestId === view.requestId) this.published.delete(sessionId)
        this.env.setPending(sessionId, null)
      }
      const finish = (outcome: WaitOutcome): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve(outcome)
      }
      const onAbort = (): void => {
        finish({ kind: 'aborted', message: 'The turn was interrupted.' })
      }
      this.published.set(sessionId, {
        requestId: view.requestId,
        answer: answer => finish({ kind: 'answer', answer }),
        abandon: message => finish({ kind: 'aborted', message }),
      })
      // Publish before arming the deadline: a browser that is watching must see the
      // request even when the deadline is 0 (wait forever).
      this.env.setPending(sessionId, view)
      const timeoutMs = this.timeoutMs()
      if (timeoutMs > 0) timer = setTimeout(() => finish({ kind: 'timeout' }), timeoutMs)
      if (entry.signal === undefined) return
      if (entry.signal.aborted) {
        finish({ kind: 'aborted', message: 'The turn was interrupted.' })
        return
      }
      entry.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** Ask DSH's own card, as the fallback path. */
  private async askNative(
    sessionId: string,
    entry: QueuedRequest,
    actions: readonly PaseoPermissionAction[],
    questions: readonly PendingQuestionSpec[],
  ): Promise<PaseoPermissionResponse> {
    const agent = this.env.resolveAgent(sessionId)
    if (agent === undefined) {
      this.env.log.add('warn', `aaid: permission ${entry.request.id} has no live Session ${sessionId} to ask`)
      return deny('The Session that owns this agent is no longer open.', true)
    }
    try {
      const answer = await this.env.askNative({
        agent,
        questions: nativeQuestionsOf(entry.request, actions, questions),
        ...(entry.signal === undefined ? {} : { signal: entry.signal }),
      })
      return nativeResponseOf(actions, questions, answer)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.env.log.add('warn', `aaid: permission question failed: ${message}`)
      return deny(`No decision was recorded: ${message}`, true)
    }
  }

  /** Effective deadline in milliseconds. */
  private timeoutMs(): number {
    const configured = this.env.answerTimeoutMs
    if (configured === undefined) return DEFAULT_ANSWER_TIMEOUT_MS
    return Number.isFinite(configured) && configured > 0 ? Math.trunc(configured) : 0
  }
}

/* -------------------------------------------------------------------------- */
/* Pure translation helpers                                                    */
/* -------------------------------------------------------------------------- */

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
 * Compose the native question for one external request (the fallback card).
 *
 * @param request - external request.
 * @param actions - offered actions, already normalised.
 * @returns one `ask_user_question` item.
 */
export function buildQuestion(request: PaseoPermissionRequest, actions: readonly PaseoPermissionAction[]): AskUserQuestionItem {
  const heading = headingOf(request)
  const detail = detailText(request)
  const options: AskUserQuestionOption[] = actions.map(action => ({ label: action.label }))
  const approve = actions.find(action => action.behavior === 'allow')
  const reject = actions.find(action => action.behavior === 'deny')
  const always = actions.find(action => action.behavior === 'allow' && isPersistent(action))
  // The approval intent requires both labels *and* a body to judge; a bare
  // Allow/Deny pair falls back to the generic option list.
  const intent: AskUserQuestionIntent | undefined =
    approve === undefined || reject === undefined || detail.length === 0
      ? undefined
      : {
          kind: 'approval',
          approve: approve.label,
          reject: reject.label,
          ...(always === undefined ? {} : { always: always.label }),
        }
  return {
    id: request.id,
    question: heading,
    ...(detail.length === 0 ? {} : { detail }),
    header: heading.length <= 48 ? heading : `${heading.slice(0, 45)}…`,
    options,
    ...(intent === undefined ? {} : { intent }),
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
 * prompt has to answer "what exactly am I approving" in the space of one card, so
 * it shows the command or the path and drops everything optional.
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
 * Map a native question answer back to a Paseo response for an approval request.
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
  const typed = typedText(custom)
  if (action === undefined) {
    return deny(typed ?? 'The request was dismissed without a decision.', true)
  }
  return action.behavior === 'allow'
    ? { behavior: 'allow', selectedActionId: action.id }
    : {
        behavior: 'deny',
        selectedActionId: action.id,
        message: typed ?? `Denied via ${action.label}.`,
      }
}

/** The heading of one request, in the wording a person recognises. */
function headingOf(request: PaseoPermissionRequest): string {
  const title = typeof request.title === 'string' ? request.title.trim() : ''
  if (title.length > 0) return title
  return `${request.provider}: ${request.name}`
}

/**
 * Read the provider's own question form out of a request.
 *
 * Two providers put the form in different places (Claude Code in `input.questions`,
 * Codex in `metadata.questions`), so both are tried before falling back to "this is
 * an approval with buttons". A form that does not parse is treated as absent: a
 * half-rendered question is worse than the generic card.
 *
 * @param request - external request.
 * @returns the questions, empty when the request is not a form.
 */
export function questionSpecsOf(request: PaseoPermissionRequest): PendingQuestionSpec[] {
  const raw = arrayAt(request.input, 'questions') ?? arrayAt(request.metadata, 'questions')
  if (raw === undefined) return []
  const specs: PendingQuestionSpec[] = []
  raw.forEach((entry, index) => {
    if (typeof entry !== 'object' || entry === null) return
    const candidate = entry as {
      id?: unknown
      question?: unknown
      header?: unknown
      detail?: unknown
      multiSelect?: unknown
      options?: unknown
    }
    const question = typeof candidate.question === 'string' ? candidate.question.trim() : ''
    if (question.length === 0) return
    const id = typeof candidate.id === 'string' && candidate.id.length > 0 ? candidate.id : `q${index}`
    const options: { id: string; label: string }[] = []
    if (Array.isArray(candidate.options)) {
      candidate.options.forEach((option, optionIndex) => {
        const label = typeof option === 'string'
          ? option
          : typeof option === 'object' && option !== null && typeof (option as { label?: unknown }).label === 'string'
            ? (option as { label: string }).label
            : ''
        if (label.trim().length === 0) return
        options.push({ id: `${id}#${optionIndex}`, label })
      })
    }
    specs.push({
      id,
      question,
      ...(typeof candidate.header === 'string' && candidate.header.trim().length > 0 ? { header: candidate.header.trim() } : {}),
      ...(typeof candidate.detail === 'string' && candidate.detail.trim().length > 0 ? { detail: candidate.detail.trim() } : {}),
      multiSelect: candidate.multiSelect === true,
      options,
    })
  })
  return specs
}

/** Read an array field out of an unknown payload. */
function arrayAt(value: unknown, key: string): unknown[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = (value as Record<string, unknown>)[key]
  return Array.isArray(candidate) ? candidate : undefined
}

/**
 * Build the control plane's view of one request.
 *
 * The view is a *fact* translation, not a design: heading, body, monospace detail,
 * subject and the provider's own buttons with their behavior. Risk labels are not
 * invented here — a warning strip the provider did not ask for would train people
 * to ignore the real ones.
 *
 * @param request - external request.
 * @param actions - offered actions, already normalised.
 * @param questions - the provider's question form, when it has one.
 * @returns the published view.
 */
export function pendingViewOf(
  request: PaseoPermissionRequest,
  actions: readonly PaseoPermissionAction[],
  questions: readonly PendingQuestionSpec[],
): AaidPendingView {
  const kind = kindOf(request)
  const planMarkdown = planTextOf(request)
  const description = typeof request.description === 'string' ? request.description.trim() : ''
  const subject = subjectOf(request)
  // A plan-review request carries its body as the plan itself; repeating it as the
  // monospace detail would render the same markdown twice.
  const detail = planMarkdown !== undefined && request.detail === undefined ? '' : detailOf(request)
  return {
    requestId: request.id,
    kind,
    title: headingOf(request),
    ...(description.length === 0 ? {} : { description }),
    ...(detail.length === 0 ? {} : { detail }),
    ...(planMarkdown === undefined ? {} : { planMarkdown }),
    toolName: request.name,
    ...(subject === undefined ? {} : { subject }),
    options: optionsOf(actions, questions),
    ...(questions.length === 0 ? {} : { questions: questionViewsOf(questions) }),
  }
}

/** The view's interaction kind, in the browser's smaller vocabulary. */
function kindOf(request: PaseoPermissionRequest): AaidPendingView['kind'] {
  switch (request.kind) {
    case 'tool':
    case 'plan':
    case 'question':
    case 'mode':
      return request.kind
    default:
      return 'other'
  }
}

/** The plan body of a plan-review request, when it has one. */
function planTextOf(request: PaseoPermissionRequest): string | undefined {
  const metadata = typeof request.metadata === 'object' && request.metadata !== null
    ? (request.metadata as { planText?: unknown }).planText
    : undefined
  if (typeof metadata === 'string' && metadata.trim().length > 0) return metadata
  const input = typeof request.input === 'object' && request.input !== null
    ? (request.input as { plan?: unknown }).plan
    : undefined
  if (typeof input === 'string' && input.trim().length > 0) return input
  if (request.detail?.type === 'plan' && request.detail.text.trim().length > 0) return request.detail.text
  return undefined
}

/** The monospace detail the card shows, without repeating the description. */
function detailOf(request: PaseoPermissionRequest): string {
  const rendered = request.detail === undefined ? '' : detailBody(request.detail)
  if (rendered.length > 0) return rendered
  if (request.input === undefined) return ''
  const input = safeJson(request.input)
  return input.length <= MAX_DETAIL_CHARS ? input : `${input.slice(0, MAX_DETAIL_CHARS)}\n…`
}

/** The thing the request is about, when the provider named it. */
function subjectOf(request: PaseoPermissionRequest): { name: string; icon?: string } | undefined {
  const detail = request.detail
  if (detail === undefined) return undefined
  switch (detail.type) {
    case 'read':
    case 'edit':
    case 'write':
      return { name: detail.filePath, icon: 'file' }
    case 'shell':
      return { name: detail.command, icon: 'terminal' }
    case 'fetch':
      return { name: detail.url, icon: 'globe' }
    case 'search':
      return { name: detail.query, icon: 'search' }
    default:
      return undefined
  }
}

/** The view's buttons: the provider's actions, or the form's options. */
function optionsOf(
  actions: readonly PaseoPermissionAction[],
  questions: readonly PendingQuestionSpec[],
): AaidPendingOptionView[] {
  if (questions.length > 0) {
    return questions.flatMap(spec => spec.options.map(option => ({
      id: option.id,
      label: option.label,
      tone: 'neutral' as const,
    })))
  }
  return actions.map(action => ({
    id: action.id,
    label: action.label,
    tone: toneOf(action),
  }))
}

/** Presentation intent of one action, from its behavior and wording. */
function toneOf(action: PaseoPermissionAction): AaidPendingOptionView['tone'] {
  if (action.behavior === 'allow') return isPersistent(action) ? 'always' : 'allow'
  if (action.behavior === 'deny') return 'deny'
  return 'neutral'
}

/** The view's question list, with offsets into the flat option list. */
function questionViewsOf(questions: readonly PendingQuestionSpec[]): AaidPendingQuestionView[] {
  return questions.map(spec => ({
    id: spec.id,
    question: spec.question,
    ...(spec.header === undefined ? {} : { header: spec.header }),
    ...(spec.detail === undefined ? {} : { detail: spec.detail }),
    ...(spec.multiSelect ? { multiSelect: true } : {}),
    optionIds: spec.options.map(option => option.id),
  }))
}

/**
 * Map the browser's answer back to the provider's response.
 *
 * @param actions - offered actions.
 * @param questions - the provider's question form.
 * @param answer - what the human chose.
 * @returns the response to send back to the daemon.
 */
export function answerToResponse(
  actions: readonly PaseoPermissionAction[],
  questions: readonly PendingQuestionSpec[],
  answer: AaidPendingAnswer,
): PaseoPermissionResponse {
  if (questions.length > 0) {
    const updated = answersOf(questions, answer)
    if (updated !== undefined) return { behavior: 'allow', updatedInput: { answers: updated } }
    const single = actions.find(action => action.id === answer.optionId)
    if (single !== undefined) return decisionFrom([single.label], answer.text, actions)
    return deny(typedText(answer.text) ?? 'The request was dismissed without an answer.', true)
  }
  const action = actions.find(candidate => candidate.id === answer.optionId)
  if (action === undefined) {
    return deny(typedText(answer.text) ?? 'The request was dismissed without a decision.', true)
  }
  if (action.behavior === 'allow') return { behavior: 'allow', selectedActionId: action.id }
  return {
    behavior: 'deny',
    selectedActionId: action.id,
    message: typedText(answer.text) ?? `Denied via ${action.label}.`,
  }
}

/**
 * Turn the browser's per-question selections into the provider's `answers` map.
 *
 * Keys are the question headings, which is what the ACP question implementations
 * read back (`questions[].header`); a form without headings falls back to the
 * question id, which is also what providers echo.
 *
 * @returns the answers map, or undefined when nothing was answered.
 */
function answersOf(
  questions: readonly PendingQuestionSpec[],
  answer: AaidPendingAnswer,
): Record<string, string | string[]> | undefined {
  const selections = answer.selections
  const answers: Record<string, string | string[]> = {}
  for (const spec of questions) {
    const chosen = selections?.[spec.id]
    if (chosen === undefined || chosen.length === 0) continue
    const labels = chosen
      .map((optionId) => spec.options.find(option => option.id === optionId)?.label)
      .filter((label): label is string => label !== undefined)
    if (labels.length === 0) continue
    answers[spec.header ?? spec.id] = labels.length === 1 && !spec.multiSelect ? labels.join('') : labels
  }
  if (Object.keys(answers).length > 0) return answers
  // A single-select form answered by clicking one option sends only `optionId`;
  // a free-text answer sends only `text`. Both name the same one question.
  const only = questions.length === 1 ? questions[0] : undefined
  if (only === undefined) return undefined
  const label = only.options.find(option => option.id === answer.optionId)?.label
  const text = answer.text?.trim()
  if (label !== undefined) {
    answers[only.header ?? only.id] = label
    return answers
  }
  if (text !== undefined && text.length > 0) {
    answers[only.header ?? only.id] = text
    return answers
  }
  return undefined
}

/**
 * Build the native question card items for the fallback path.
 *
 * A form keeps its own questions and options (a person answering "which provider"
 * must not be shown Allow/Deny); anything else becomes the approval card v0.1.0
 * used.
 *
 * @param request - external request.
 * @param actions - offered actions.
 * @param questions - the provider's question form.
 * @returns the items to ask.
 */
export function nativeQuestionsOf(
  request: PaseoPermissionRequest,
  actions: readonly PaseoPermissionAction[],
  questions: readonly PendingQuestionSpec[],
): AskUserQuestionItem[] {
  if (questions.length === 0) return [buildQuestion(request, actions)]
  return questions.map(spec => ({
    id: spec.id,
    question: spec.question,
    ...(spec.header === undefined ? {} : { header: spec.header }),
    ...(spec.detail === undefined ? {} : { detail: spec.detail }),
    ...(spec.multiSelect ? { multiSelect: true } : {}),
    ...(spec.options.length === 0 ? {} : { options: spec.options.map(option => ({ label: option.label })) }),
  }))
}

/**
 * Map the native card's answer back to the provider's response.
 *
 * @param actions - offered actions.
 * @param questions - the provider's question form.
 * @param answer - the native answer.
 * @returns the response to send back to the daemon.
 */
export function nativeResponseOf(
  actions: readonly PaseoPermissionAction[],
  questions: readonly PendingQuestionSpec[],
  answer: AskUserQuestionAnswer,
): PaseoPermissionResponse {
  if (questions.length === 0) {
    const first = answer.answers[0]
    return decisionFrom(first?.selected, first?.custom, actions)
  }
  const answers: Record<string, string | string[]> = {}
  for (const item of answer.answers) {
    const spec = questions.find(candidate => candidate.id === item.id)
    const key = spec?.header ?? spec?.id ?? item.id
    const custom = item.custom?.trim()
    if (item.selected.length === 0) {
      if (custom !== undefined && custom.length > 0) answers[key] = custom
      continue
    }
    const single = item.selected.length === 1 && custom === undefined
    answers[key] = single ? item.selected.join('') : item.selected
  }
  if (Object.keys(answers).length === 0) return deny('The request was dismissed without an answer.', true)
  return { behavior: 'allow', updatedInput: { answers } }
}

/** One deny response. */
function deny(message: string, interrupt: boolean): PaseoPermissionResponse {
  return { behavior: 'deny', message, interrupt }
}

/** The human's own words, when they actually typed any. */
function typedText(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text === undefined || text.length === 0 ? undefined : text
}
