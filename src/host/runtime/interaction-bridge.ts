/**
 * The host interaction bridge: one Paseo permission request becomes one DSH user question, and the
 * answer becomes the daemon response. Every request travels
 * `ctx.userQuestions.ask({ agent, questions, signal })` — the live `Agent` is mandatory, without
 * it the web answerer returns `NO_PROVIDER`. No timer lives here: the old 120 s card-switch and
 * the `conversation.approval.detail` hijack are gone; a request settles only by an answer, by the
 * turn `signal` aborting, by {@link InteractionBridge.cancel}, or by {@link InteractionBridge.close}.
 * Requests queue serially per Session in arrival order (one card at a time). Four-way routing:
 * question form → native QuestionComposer items; two-action plan → `plan-review` intent;
 * reducible tool permission → `approval` intent (`aaid-perm:…`, native factory card, no `callId`);
 * anything else → generic `aaid-choice:…` question for the client composer-chain card.
 * @module all-agents-in-dsh/host/runtime/interaction-bridge
 */
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { AskUserQuestionAnswer, AskUserQuestionItem, AskUserQuestionOption } from '@deepseek-ai/dsh-user-questions'
import type { PaseoPermissionResponse } from '../paseo/model.js'
import type { PaseoPermissionActionRow, PaseoPermissionRequestRow, PaseoToolCallDetail } from '../paseo/normalizer.js'

/** Cap on the payload rendered inside one card. */
const MAX_DETAIL_CHARS = 4_000
/** One `ask` call, narrowed to what the bridge sends. */
export interface InteractionAskRequest { readonly agent: Agent; readonly questions: AskUserQuestionItem[]; readonly signal?: AbortSignal }
/** Minimal logger shape; the plugin's `DiagnosticLog` satisfies it. */
export interface InteractionLogger { add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void }
/** Everything the bridge needs from the Host. */
export interface InteractionBridgeOptions {
  /** DSH context; only `ctx.userQuestions.ask` is used. */
  readonly ctx: { readonly userQuestions: { ask(request: InteractionAskRequest): Promise<AskUserQuestionAnswer> } }
  readonly logger: InteractionLogger
  /** Fallback live-agent lookup when a caller passes no (or a stale) agent. */
  readonly agentFor?: ((sessionId: string) => Agent | undefined) | undefined
}
/** One caller parked behind the per-Session queue. */
interface QueuedEntry { readonly request: PaseoPermissionRequestRow; readonly agent: Agent | undefined; readonly signal: AbortSignal; readonly resolve: (r: PaseoPermissionResponse) => void }
/** Per-Session queue state; dropped wholesale when it drains. */
interface SessionQueue { readonly entries: QueuedEntry[]; draining: boolean; controller: AbortController | undefined; cancelReason: string | undefined }
/** One provider question, with the derived ask id the client echoes back. */
interface QuestionSpec { readonly askId: string; readonly providerId: string; readonly question: string; readonly header?: string | undefined; readonly detail?: string | undefined; readonly multiSelect: boolean; readonly options: readonly AskUserQuestionOption[] }
/** A classified request, ready to ask and to decode. */
interface Prepared { readonly route: 'question' | 'plan' | 'tool' | 'generic'; readonly questions: AskUserQuestionItem[]; readonly actions: readonly PaseoPermissionActionRow[]; readonly specs: readonly QuestionSpec[] }

/** Bridges Paseo permission requests onto DSH user questions; one instance serves every Session. */
export class InteractionBridge {
  private readonly queues = new Map<string, SessionQueue>()
  private closed = false
  constructor(private readonly options: InteractionBridgeOptions) {}

  /**
   * Settle one external request with the human. Never rejects: abort, cancel, a missing live
   * agent, or a failed ask all resolve to a deny, because leaving the daemon blocked is worse.
   * @param sessionId - DSH Session owning the external agent.
   * @param request - the normalized permission request.
   * @param agent - the live DSH Agent `ask` must be scoped to.
   * @param signal - turn cancellation; aborting cancels the active ask.
   * @returns the response to send back to the daemon.
   */
  handleRequest(sessionId: string, request: PaseoPermissionRequestRow, agent: Agent, signal: AbortSignal): Promise<PaseoPermissionResponse> {
    if (this.closed) return Promise.resolve(deny('The AAID bridge is shutting down.', true))
    if (signal.aborted) return Promise.resolve(deny('The turn was interrupted.', true))
    return new Promise<PaseoPermissionResponse>((resolve) => {
      const queue = this.queueOf(sessionId)
      queue.entries.push({ request, agent, signal, resolve })
      if (queue.entries.length > 1) this.options.logger.add('info', `aaid: queued permission ${request.id} for ${sessionId} behind ${queue.entries.length - 1} open request(s)`)
      void this.drain(sessionId)
    })
  }

  /**
   * Cancel one Session's open interaction: abort the active ask and deny every queued request.
   * The Session accepts new requests afterwards (turn abort / session close).
   * @param sessionId - Session to cancel.
   * @param reason - denial message for the daemon (default: turn interrupted).
   */
  cancel(sessionId: string, reason?: string): void {
    const queue = this.queues.get(sessionId)
    if (queue === undefined) return
    queue.cancelReason = reason ?? 'The turn was interrupted.'
    queue.controller?.abort()
    for (const entry of queue.entries.splice(1)) entry.resolve(deny(queue.cancelReason, true))
  }

  /**
   * Requests still open for one Session, active first, in arrival order.
   * @param sessionId - Session to inspect.
   * @returns snapshot of the queued (including active) request rows.
   */
  pending(sessionId: string): readonly PaseoPermissionRequestRow[] {
    return (this.queues.get(sessionId)?.entries ?? []).map(entry => entry.request)
  }

  /** Abort every open ask, deny everything queued, refuse new requests. */
  close(): void {
    this.closed = true
    for (const sessionId of [...this.queues.keys()]) this.cancel(sessionId, 'The AAID bridge is shutting down.')
    this.queues.clear()
  }

  /** Get or create the queue of one Session. */
  private queueOf(sessionId: string): SessionQueue {
    let queue = this.queues.get(sessionId)
    if (queue === undefined) { queue = { entries: [], draining: false, controller: undefined, cancelReason: undefined }; this.queues.set(sessionId, queue) }
    return queue
  }

  /** Settle the Session's queue one request at a time, in arrival order. */
  private async drain(sessionId: string): Promise<void> {
    const queue = this.queueOf(sessionId)
    if (queue.draining) return
    queue.draining = true
    try {
      for (;;) {
        const entry = queue.entries[0]
        if (entry === undefined) break
        entry.resolve(await this.settle(sessionId, queue, entry))
        queue.entries.shift()
      }
    } finally {
      queue.draining = false; queue.controller = undefined
      if (queue.entries.length === 0) this.queues.delete(sessionId)
    }
  }

  /** Ask the human about one queued entry and decode the answer. */
  private async settle(sessionId: string, queue: SessionQueue, entry: QueuedEntry): Promise<PaseoPermissionResponse> {
    const { request, signal } = entry
    if (signal.aborted) return deny(queue.cancelReason ?? 'The turn was interrupted.', true)
    // The passed agent wins; `agentFor` only fills a gap. `ask` validates liveness itself
    // (CALLER_NOT_LIVE) — a stale agent lands in the catch below as a deny, not a hang.
    const agent = entry.agent ?? this.options.agentFor?.(sessionId)
    if (agent === undefined) {
      this.options.logger.add('warn', `aaid: permission ${request.id} has no live agent for ${sessionId} to ask`)
      return deny('The Session that owns this agent is no longer open.', true)
    }
    const prepared = classify(request)
    const controller = new AbortController()
    queue.controller = controller; queue.cancelReason = undefined
    const onAbort = (): void => controller.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const answer = await raceAbort(this.options.ctx.userQuestions.ask({ agent, questions: prepared.questions, signal: controller.signal }), controller.signal)
      return decode(request, prepared, answer)
    } catch (error) {
      if (controller.signal.aborted) return deny(queue.cancelReason ?? 'The turn was interrupted.', true)
      const message = error instanceof Error ? error.message : String(error)
      this.options.logger.add('warn', `aaid: permission ${request.id} ask failed: ${message}`)
      return deny(`No decision was recorded: ${message}`, true)
    } finally {
      signal.removeEventListener('abort', onAbort)
      if (queue.controller === controller) queue.controller = undefined
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Classification                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Route one request to its question shape. Intent routes are validated against the same rules
 * `ask()` enforces; a failed check degrades to the generic question instead of throwing.
 */
function classify(request: PaseoPermissionRequestRow): Prepared {
  const actions = usableActions(request)
  const specs = questionSpecsOf(request)
  if (request.kind === 'question' || (request.kind === 'other' && specs.length > 0)) {
    const covered = specs.length > 0 ? specs : [freeTextSpec(request)]
    return { route: 'question', actions, specs: covered, questions: covered.map(spec => questionItemOf(spec)) }
  }
  if (request.kind === 'plan') {
    const pair = planPairOf(actions); const plan = planTextOf(request)
    if (pair !== undefined && plan !== undefined) {
      const questions: AskUserQuestionItem[] = [{ id: `aaid-plan:${request.id}`, question: headingOf(request), detail: plan, options: actions.map(a => ({ label: a.label })), intent: { kind: 'plan-review', approve: pair.approve.label } }]
      if (intentValid(questions)) return { route: 'plan', actions, specs, questions }
    }
  }
  if (request.kind === 'tool') {
    const pair = approvalPairOf(actions)
    const detail = detailText(request)
    const subject = subjectOf(request)
    if (pair !== undefined && detail.trim().length > 0) {
      const questions: AskUserQuestionItem[] = [{
        id: `aaid-perm:${request.id}`,
        question: headingOf(request),
        detail,
        options: actions.map(a => ({ label: a.label })),
        intent: {
          kind: 'approval',
          approve: pair.approve.label,
          reject: pair.reject.label,
          ...(pair.remember === undefined ? {} : {
            remember: { approve: pair.remember.approve.label, reject: pair.remember.reject.label },
          }),
          ...(subject === undefined ? {} : { subject }),
        },
      }]
      if (intentValid(questions)) return { route: 'tool', actions, specs, questions }
    }
  }
  return { route: 'generic', actions, specs, questions: [genericItemOf(request, actions)] }
}

const PERSISTENT_ACTION_RE = /\b(?:always|remember|persist)\b|始终|总是|记住/i

function isPersistentAction(action: PaseoPermissionActionRow): boolean {
  return PERSISTENT_ACTION_RE.test(action.label) || PERSISTENT_ACTION_RE.test(action.id)
}

/**
 * Extract the exact 2-option (`allow` + `deny`) or 4-option (`allow` + `deny`
 * + `remember.allow` + `remember.deny`) pair required by `dsh-user-questions`
 * for `intent.kind === 'approval'`. Any other shape (such as ACP's 3-option
 * allow-once / always-allow / deny) returns `undefined` so `classify()` falls
 * back safely to the generic question flow instead of failing `BAD_INTENT`.
 */
function approvalPairOf(actions: readonly PaseoPermissionActionRow[]): {
  approve: PaseoPermissionActionRow
  reject: PaseoPermissionActionRow
  remember?: { approve: PaseoPermissionActionRow; reject: PaseoPermissionActionRow }
} | undefined {
  const allows = actions.filter(a => a.behavior === 'allow')
  const denies = actions.filter(a => a.behavior === 'deny')
  if (actions.length === 2 && allows.length === 1 && denies.length === 1) {
    const approve = allows[0]; const reject = denies[0]
    if (approve === undefined || reject === undefined) return undefined
    return { approve, reject }
  }
  if (actions.length === 4 && allows.length === 2 && denies.length === 2) {
    const allowRemember = allows.find(isPersistentAction) ?? allows[1]
    const allowOnce = allows.find(a => a !== allowRemember)
    const denyRemember = denies.find(isPersistentAction) ?? denies[1]
    const denyOnce = denies.find(a => a !== denyRemember)
    if (allowOnce === undefined || allowRemember === undefined || denyOnce === undefined || denyRemember === undefined) return undefined
    return { approve: allowOnce, reject: denyOnce, remember: { approve: allowRemember, reject: denyRemember } }
  }
  return undefined
}

/** The generic composer-chain question: provider labels verbatim, payload in `detail`. */
function genericItemOf(request: PaseoPermissionRequestRow, actions: readonly PaseoPermissionActionRow[]): AskUserQuestionItem {
  const heading = headingOf(request)
  return { id: `aaid-choice:${request.id}`, question: heading, header: heading.length <= 48 ? heading : `${heading.slice(0, 45)}…`, detail: genericDetailOf(request), ...(actions.length === 0 ? {} : { options: actions.map(a => ({ label: a.label })) }) }
}

/** Mirror of the service-side intent rules; false means "ask generically". */
function intentValid(questions: readonly AskUserQuestionItem[]): boolean {
  if (questions.length !== 1) return false
  const question = questions[0]; const intent = question?.intent
  if (question === undefined || intent === undefined) return false
  if (typeof question.detail !== 'string' || question.detail.trim().length === 0 || question.multiSelect === true) return false
  const labels = intent.kind === 'approval'
    ? [intent.approve, intent.reject, ...(intent.remember === undefined ? [] : [intent.remember.approve, intent.remember.reject])]
    : [intent.approve]
  if (new Set(labels).size !== labels.length) return false
  const options = question.options ?? []
  if (!labels.every(label => options.some(option => option.label === label))) return false
  return intent.kind === 'plan-review' || options.length === labels.length
}

/** One approve + one deny pair from exactly two actions (plan review). */
function planPairOf(actions: readonly PaseoPermissionActionRow[]): { approve: PaseoPermissionActionRow; reject: PaseoPermissionActionRow } | undefined {
  if (actions.length !== 2) return undefined
  const approve = actions.find(a => a.behavior === 'allow' && (a.intent === 'implement' || a.intent === 'implement_resume')) ?? actions.find(a => a.behavior === 'allow')
  const reject = actions.find(a => a.behavior === 'deny')
  return approve === undefined || reject === undefined || approve.label === reject.label ? undefined : { approve, reject }
}

/** Provider actions with a usable label, in provider order (deduplicated by label). */
function usableActions(request: PaseoPermissionRequestRow): PaseoPermissionActionRow[] {
  const seen = new Set<string>()
  return (request.actions ?? []).filter((action) => { const label = action.label.trim(); if (label.length === 0 || seen.has(label)) return false; seen.add(label); return true })
}

/* -------------------------------------------------------------------------- */
/* Answer decoding                                                             */
/* -------------------------------------------------------------------------- */

/** Map a DSH answer back to the exact daemon response for its route. */
function decode(request: PaseoPermissionRequestRow, prepared: Prepared, answer: AskUserQuestionAnswer): PaseoPermissionResponse {
  return prepared.route === 'question' ? decodeQuestions(request, prepared.specs, answer) : decodeAction(request, prepared, answer)
}

/** Question form → `allow` with answers keyed by header (else provider id). */
function decodeQuestions(request: PaseoPermissionRequestRow, specs: readonly QuestionSpec[], answer: AskUserQuestionAnswer): PaseoPermissionResponse {
  const answers: Record<string, string | string[]> = {}
  for (const item of answer.answers) {
    const spec = specs.find(candidate => candidate.askId === item.id)
    const key = spec?.header ?? spec?.providerId ?? item.id
    const custom = typedText(item.custom)
    if (item.selected.length === 0) { if (custom !== undefined) answers[key] = custom; continue }
    answers[key] = item.selected.length === 1 && spec?.multiSelect !== true && custom === undefined ? item.selected.join('') : custom === undefined ? [...item.selected] : [...item.selected, custom]
  }
  if (Object.keys(answers).length === 0) return deny('The request was dismissed without an answer.', true)
  return { behavior: 'allow', updatedInput: { ...(request.input ?? {}), answers } }
}

/** Action-bearing routes (plan/tool/generic) → the provider action behind the chosen label. */
function decodeAction(request: PaseoPermissionRequestRow, prepared: Prepared, answer: AskUserQuestionAnswer): PaseoPermissionResponse {
  const item = answer.answers.find(candidate => candidate.id === prepared.questions[0]?.id) ?? answer.answers[0]
  const label = item?.selected[0]; const custom = typedText(item?.custom)
  const action = label === undefined ? undefined : prepared.actions.find(candidate => candidate.label === label)
  if (action !== undefined) {
    // The normalized action id IS the provider's `optionId` (ACP included).
    return action.behavior === 'allow'
      ? { behavior: 'allow', selectedActionId: action.id }
      : { behavior: 'deny', selectedActionId: action.id, message: custom ?? `Denied via ${action.label}.` }
  }
  if (custom !== undefined) {
    // Free text with nothing to select is the answer itself; typed text in place of a choice refuses.
    return prepared.actions.length === 0 ? { behavior: 'allow', updatedInput: { ...(request.input ?? {}), feedback: custom } } : deny(custom, true)
  }
  return deny('The request was dismissed without a decision.', true)
}

/** One deny response. */
function deny(message: string, interrupt: boolean): PaseoPermissionResponse { return { behavior: 'deny', message, interrupt } }
/** The human's own words, when they actually typed any. */
function typedText(value: string | undefined): string | undefined { const text = value?.trim(); return text === undefined || text.length === 0 ? undefined : text }
/** Race an ask against the bridge abort controller so `cancel()` settles even if an answerer ignores the signal. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then((v) => { signal.removeEventListener('abort', onAbort); resolve(v) }, (e: unknown) => { signal.removeEventListener('abort', onAbort); reject(e) })
  })
}

/* -------------------------------------------------------------------------- */
/* Request reading (provider question form, plan body, rendered detail)       */
/* -------------------------------------------------------------------------- */

/** The heading a person recognises: the provider title, else `provider: name`. */
function headingOf(request: PaseoPermissionRequestRow): string { const title = request.title?.trim() ?? ''; return title.length > 0 ? title : request.provider.length > 0 ? `${request.provider}: ${request.name}` : request.name }
/** One DSH item per provider question; empty `options` stays free-text. */
function questionItemOf(spec: QuestionSpec): AskUserQuestionItem {
  return { id: spec.askId, question: spec.question, ...(spec.header === undefined ? {} : { header: spec.header }), ...(spec.detail === undefined ? {} : { detail: spec.detail }), ...(spec.multiSelect ? { multiSelect: true } : {}), ...(spec.options.length === 0 ? {} : { options: spec.options.map(o => ({ ...o })) }) }
}
/** A synthesized free-text spec for a `question` request with no parseable form. */
function freeTextSpec(request: PaseoPermissionRequestRow): QuestionSpec { return { askId: `${request.id}#q0`, providerId: 'q0', question: request.description?.trim() || headingOf(request), multiSelect: false, options: [] } }

/**
 * Read the provider's question form (`input.questions`, else `metadata.questions`). Unparseable
 * rows are dropped; a form that fully fails to parse reads as absent (generic card then applies).
 */
function questionSpecsOf(request: PaseoPermissionRequestRow): QuestionSpec[] {
  const raw = arrayAt(request.input, 'questions') ?? arrayAt(request.metadata, 'questions')
  if (raw === undefined) return []
  const specs: QuestionSpec[] = []
  raw.forEach((entry, index) => {
    if (typeof entry !== 'object' || entry === null) return
    const c = entry as { id?: unknown; question?: unknown; header?: unknown; detail?: unknown; multiSelect?: unknown; options?: unknown }
    const question = typeof c.question === 'string' ? c.question.trim() : ''
    if (question.length === 0) return
    const providerId = typeof c.id === 'string' && c.id.length > 0 ? c.id : `q${index}`
    specs.push({ askId: `${request.id}#${providerId}`, providerId, question, header: typeof c.header === 'string' && c.header.trim().length > 0 ? c.header.trim() : undefined, detail: typeof c.detail === 'string' && c.detail.trim().length > 0 ? c.detail.trim() : undefined, multiSelect: c.multiSelect === true, options: optionListOf(c.options) })
  })
  return specs
}

/** Provider options as DSH options, descriptions preserved. */
function optionListOf(value: unknown): AskUserQuestionOption[] {
  if (!Array.isArray(value)) return []
  const options: AskUserQuestionOption[] = []
  for (const option of value) {
    if (typeof option === 'string') { if (option.trim().length > 0) options.push({ label: option }); continue }
    if (typeof option !== 'object' || option === null) continue
    const label = (option as { label?: unknown }).label
    if (typeof label !== 'string' || label.trim().length === 0) continue
    const description = (option as { description?: unknown }).description
    options.push(typeof description === 'string' && description.trim().length > 0 ? { label, description: description.trim() } : { label })
  }
  return options
}

/** Read an array field out of an unknown payload. */
function arrayAt(value: unknown, key: string): unknown[] | undefined { if (typeof value !== 'object' || value === null) return undefined; const c = (value as Record<string, unknown>)[key]; return Array.isArray(c) ? c : undefined }
/** Read a non-empty string field out of a record payload. */
function stringAt(value: unknown, key: string): string | undefined { if (typeof value !== 'object' || value === null) return undefined; const c = (value as Record<string, unknown>)[key]; return typeof c === 'string' && c.trim().length > 0 ? c.trim() : undefined }
/** The plan markdown (`metadata.planText` → `input.plan` → plan detail → description). */
function planTextOf(request: PaseoPermissionRequestRow): string | undefined {
  return stringAt(request.metadata, 'planText') ?? stringAt(request.input, 'plan') ?? (request.detail?.kind === 'plan' && request.detail.text.trim().length > 0 ? request.detail.text : undefined) ?? stringAt(request, 'description')
}
/** The readable body an approver judges: rendered detail, then description, then input JSON. */
function detailText(request: PaseoPermissionRequestRow): string {
  const input = request.input === undefined ? '' : safeJson(request.input)
  const parts = [request.detail === undefined ? '' : detailBody(request.detail), request.description?.trim() ?? '', input.length === 0 ? '' : `\`\`\`json\n${input}\n\`\`\``].filter(p => p.length > 0)
  const text = parts.join('\n\n')
  return text.length <= MAX_DETAIL_CHARS ? text : `${text.slice(0, MAX_DETAIL_CHARS)}\n…`
}
/** The generic card's payload: the plan markdown first when the body does not already carry it. */
function genericDetailOf(request: PaseoPermissionRequestRow): string {
  const body = detailText(request); const plan = planTextOf(request)
  const text = plan === undefined || body.includes(plan.slice(0, 200)) ? body : `${plan}\n\n${body}`
  return text.length <= MAX_DETAIL_CHARS ? text : `${text.slice(0, MAX_DETAIL_CHARS)}\n…`
}
/** Clamp one field of the rendered detail. */
function clip(value: string, limit = 900): string { const t = value.trim(); return t.length <= limit ? t : `${t.slice(0, limit)}\n…` }
/** Serialize an unknown payload without throwing. */
function safeJson(value: unknown): string { try { return JSON.stringify(value, null, 2) } catch { return String(value) } }
/** Render an old/new pair as a compact diff block. */
function diffBlock(oldString: string | undefined, newString: string | undefined): string {
  const lines: string[] = []
  if (oldString !== undefined) for (const line of oldString.split('\n')) lines.push(`- ${line}`)
  if (newString !== undefined) for (const line of newString.split('\n')) lines.push(`+ ${line}`)
  return lines.length === 0 ? '' : `\`\`\`diff\n${clip(lines.join('\n'))}\n\`\`\``
}
/** Render one normalized tool detail as the body a person can judge. */
function detailBody(detail: PaseoToolCallDetail): string {
  switch (detail.kind) {
    case 'shell': { const h = detail.cwd === undefined ? '' : `# ${detail.cwd}\n`; const o = detail.output === undefined || detail.output.trim().length === 0 ? '' : `\n\n${clip(detail.output)}`; return `${h}\`\`\`sh\n${clip(detail.command)}\n\`\`\`${o}` }
    case 'read': { const r = detail.offset === undefined ? '' : ` (from line ${detail.offset}${detail.limit === undefined ? '' : `, ${detail.limit} lines`})`; return `Read \`${detail.filePath}\`${r}` }
    case 'edit': case 'write': { const diff = detail.kind === 'edit' ? detail.unifiedDiff ?? diffBlock(detail.oldString, detail.newString) : detail.content === undefined ? '' : `\`\`\`\n${clip(detail.content)}\n\`\`\``; return `Write \`${detail.filePath}\`${diff.length === 0 ? '' : `\n\n${diff}`}` }
    case 'search': return `Search${detail.toolName === undefined ? '' : ` (${detail.toolName})`}: \`${detail.query}\``
    case 'fetch': return `Fetch \`${detail.url}\`${detail.prompt === undefined ? '' : `\n\n${clip(detail.prompt)}`}`
    case 'sub_agent': return `Sub-agent${detail.subAgentType === undefined ? '' : ` (${detail.subAgentType})`}${detail.description === undefined ? '' : `\n\n${clip(detail.description)}`}`
    case 'worktree_setup': return `Worktree \`${detail.worktreePath}\`${detail.branchName.length === 0 ? '' : ` on ${detail.branchName}`}`
    case 'plain_text': return clip(detail.text ?? detail.label ?? '')
    case 'plan': return clip(detail.text)
    default: {
      const payload: Record<string, unknown> = {}
      if (detail.input !== undefined && detail.input !== null) payload['input'] = detail.input
      if (detail.output !== undefined && detail.output !== null) payload['output'] = detail.output
      return Object.keys(payload).length === 0 ? '' : clip(safeJson(payload))
    }
  }
}
/**
 * The thing the request is about, when the provider named it (approval `subject`).
 * Intentionally omits `icon`: DSH's `ApprovalCard` renders `subject.icon` as an
 * `<img src>`, so bare symbolic names like `'file'` would produce broken images.
 */
function subjectOf(request: PaseoPermissionRequestRow): { name: string } | undefined {
  const detail = request.detail
  if (detail === undefined) return undefined
  switch (detail.kind) {
    case 'read': case 'edit': case 'write': return { name: detail.filePath }
    case 'shell': return { name: detail.command }
    case 'fetch': return { name: detail.url }
    case 'search': return { name: detail.query }
    default: return undefined
  }
}
