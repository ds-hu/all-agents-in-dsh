#!/usr/bin/env node
/**
 * A deterministic ACP agent for the acceptance workflow.
 *
 * WHY THIS EXISTS: the end-to-end run must prove that this plugin projects a real
 * external agent's turn into DSH's native surfaces — tool cards, plan rows, the
 * todo dock, the command menu, usage, approvals — without depending on a vendor
 * CLI, a model gateway, or a network. Codex and Claude Code are exercised too, but
 * they make the assertion "was a shell card rendered" a statement about a model's
 * mood. This agent makes it a statement about our own code: every behaviour below
 * is selected by a word in the prompt, so the same input always produces the same
 * screenshot.
 *
 * It speaks the Agent Client Protocol over stdio (newline-delimited JSON-RPC),
 * which is the same wire Paseo's `acp` provider uses, so it exercises the real
 * path: Paseo spawns it, Paseo's ACP client maps its updates to a timeline, and
 * this plugin maps that timeline to DSH events.
 *
 * Protocol surface implemented on purpose — nothing more:
 *   initialize · session/new · session/prompt · session/set_mode · session/close
 *   notifications: session/update (agent_message_chunk, tool_call,
 *   tool_call_update, plan, available_commands_update, usage_update,
 *   current_mode_update), session/cancel
 *   agent→client: session/request_permission
 *
 * The trigger table lives in README.md beside this file; keep the two in sync.
 * Two properties are load-bearing for the lane:
 *
 * 1. **Determinism.** Nothing is random and nothing depends on wall-clock time.
 *    The only tunable is simulated latency (`AAID_ECHO_DELAY_MS`,
 *    `AAID_ECHO_SLOW_MS`, `AAID_ECHO_TODO_HOLD_MS`), and zero is the default for
 *    all but the slow path, so a unit test sees instant answers.
 * 2. **Honest protocol shape.** No private `_meta` side channels: every behaviour
 *    is a standard ACP update, because the point is to prove the plugin handles
 *    the protocol a real agent speaks.
 *
 * Usage: `node agent.mjs` (Paseo sets the cwd; stdin/stdout are the wire).
 */

import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

/** Milliseconds of simulated latency before a reply, to keep the UI honest. */
const REPLY_DELAY_MS = Number.parseInt(process.env['AAID_ECHO_DELAY_MS'] ?? '0', 10) || 0

/**
 * How long a `slow` prompt keeps its turn open.
 *
 * The queue capability needs a turn that is still running while a second prompt is
 * typed; `AAID_ECHO_DELAY_MS` (1.2 s in CI) is far too short to type one. Twenty-five
 * seconds is short enough to keep the run bounded and long enough for a real keyboard
 * to send a follow-up and for the queue row to be read, and the environment can
 * shrink or grow it. The hold happens after the answer text is emitted, so the
 * interrupt and cancel paths still observe a running turn immediately.
 */
const SLOW_HOLD_MS = Math.min(
  Number.parseInt(process.env['AAID_ECHO_SLOW_MS'] ?? '25000', 10) || 25_000,
  120_000,
)

/**
 * How long the `todo` trigger waits between its two plan updates.
 *
 * The dock shows what the *last* plan update said, so a second update that lands
 * immediately would make "the projection follows updates" unobservable. A short
 * hold keeps the first (in-progress) state on screen long enough to be captured.
 */
const TODO_HOLD_MS = Math.min(
  Number.parseInt(process.env['AAID_ECHO_TODO_HOLD_MS'] ?? '2500', 10) || 2_500,
  30_000,
)

/**
 * How long a permission request waits for the client before answering "cancelled".
 *
 * The person on the other side of a screenshot needs time to look at the card, but
 * a CI job must not hang forever if nothing is listening.
 */
const PERMISSION_TIMEOUT_MS = Number.parseInt(process.env['AAID_ECHO_PERMISSION_TIMEOUT_MS'] ?? '120000', 10) || 120_000

/**
 * Fixture-only pause-gate control channel (never exposed to product code).
 *
 * When `AAID_ECHO_CONTROL_DIR` is set, the fixture records reached gates to
 * `<dir>/events.jsonl`. Gates listed in `AAID_ECHO_PAUSE_GATES` (comma-
 * separated: `session_ready`, `received`, `first_frame`, `permission_request`,
 * `terminal`) wait until a matching release file appears in `<dir>`:
 * `release-<gate>`, `release-<gate>-<seq>`, or `release-all`.
 */
const CONTROL_DIR = process.env['AAID_ECHO_CONTROL_DIR']?.trim() || ''
const PAUSE_GATES = new Set(
  (process.env['AAID_ECHO_PAUSE_GATES'] ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(Boolean),
)
const GATE_TIMEOUT_MS = Math.min(
  Number.parseInt(process.env['AAID_ECHO_GATE_TIMEOUT_MS'] ?? '30000', 10) || 30_000,
  120_000,
)
let gateSequence = 0

if (CONTROL_DIR !== '') {
  try { mkdirSync(CONTROL_DIR, { recursive: true }) } catch { /* surface on write */ }
}

async function checkpoint(gate, extra = {}) {
  if (CONTROL_DIR === '') return
  gateSequence += 1
  const seq = gateSequence
  try {
    appendFileSync(
      join(CONTROL_DIR, 'events.jsonl'),
      `${JSON.stringify({ gate, seq, at: Date.now(), ...extra })}\n`,
      'utf8',
    )
  } catch (error) {
    log(`failed to record gate ${gate}: ${String(error)}`)
  }
  if (!PAUSE_GATES.has(gate)) return
  const targets = [
    join(CONTROL_DIR, `release-${gate}-${seq}`),
    join(CONTROL_DIR, `release-${gate}`),
    join(CONTROL_DIR, 'release-all'),
  ]
  const deadline = Date.now() + GATE_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (targets.some(target => existsSync(target))) return
    await wait(20)
  }
  throw new Error(`control gate "${gate}" (#${seq}) timed out after ${GATE_TIMEOUT_MS}ms`)
}

/** Longest prompt text echoed back, so a huge prompt cannot bloat the timeline. */
const MAX_ECHO_CHARS = 200

/**
 * The context window this fixture claims, used by the `usage` trigger.
 *
 * Two round numbers instead of the gateway's real 300 000: a screenshot should make
 * it obvious the numbers came from the fixture.
 */
const USAGE_WINDOW = { size: 200_000, used: 12_345 }

/**
 * Token accounting reported on the prompt response for the `usage` trigger.
 *
 * ACP's `Usage` requires the totals; `cachedReadTokens` maps to the plugin's
 * `cachedInputTokens`, which is the one number a person sees in a turn footer.
 *
 * Every count is below 1 000 on purpose: the client's metrics row compacts
 * thousands ("1.2k" for 1 200), and a compacted number cannot be compared with the
 * agent's count, so the acceptance assertion would degrade to "some number". Three
 * small counts keep the footer's text exactly equal to what the agent reported.
 */
const USAGE_TOKENS = { totalTokens: 1_237, inputTokens: 800, outputTokens: 37, cachedReadTokens: 400, contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 1_237 }

/** One method this agent answers. */
const METHODS = {
  initialize: 'initialize',
  newSession: 'session/new',
  prompt: 'session/prompt',
  setMode: 'session/set_mode',
  setModel: 'session/set_model',
  closeSession: 'session/close',
  cancel: 'session/cancel',
}

/** Only stderr is safe for logging: stdout is the protocol. */
function log(message) {
  process.stderr.write(`[acp-echo] ${message}\n`)
}

/** Write one JSON-RPC message. */
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

/** Answer one request. */
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

/** Fail one request. */
function fail(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

/** Send one `session/update` notification. */
function update(sessionId, payload) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: payload } })
}

/** Clamp a string for display. */
function clamp(text) {
  const trimmed = text.trim()
  return trimmed.length <= MAX_ECHO_CHARS ? trimmed : `${trimmed.slice(0, MAX_ECHO_CHARS)}…`
}

/** Join the text blocks of one ACP prompt. */
function promptText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

/**
 * Read the non-text content blocks of one ACP prompt.
 *
 * WHY DESCRIBE THEM INSTEAD OF USING THEM: the capability under test is "an
 * attachment the person added reaches the agent". The fixture cannot read an image,
 * but it can report *what it received* — kind, mime type and the real payload size —
 * and that sentence in the answer is the evidence. The size comes from decoding the
 * base64 the client sent, so a marker that says 40 bytes proves 40 bytes arrived
 * rather than restating whatever the prompt claimed.
 *
 * @param blocks - `session/prompt` content blocks.
 * @returns one description line per attachment block.
 */
function describeAttachments(blocks) {
  if (!Array.isArray(blocks)) return []
  const lines = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'image') {
      const bytes = Buffer.from(String(block.data ?? ''), 'base64').length
      lines.push(`saw image ${String(block.mimeType ?? 'unknown')} ${bytes} bytes`)
      continue
    }
    if (block.type === 'resource_link') {
      const name = String(block.name ?? block.title ?? block.uri ?? 'unnamed')
      const mime = String(block.mimeType ?? 'unknown-mime')
      const size = Number.isFinite(block.size) ? ` ${block.size} bytes` : ''
      lines.push(`saw file ${name} ${mime}${size}`)
      continue
    }
    if (block.type === 'resource') {
      const resource = block.resource ?? {}
      const name = String(resource.uri ?? 'unnamed')
      const mime = String(resource.mimeType ?? 'unknown-mime')
      const bytes = typeof resource.text === 'string'
        ? Buffer.byteLength(resource.text, 'utf8')
        : Buffer.from(String(resource.blob ?? ''), 'base64').length
      lines.push(`saw file ${name} ${mime} ${bytes} bytes`)
    }
  }
  return lines
}

/** Sessions this process created, keyed by id. */
const sessions = new Map()

/** Monotone message counter, so chunk ids are stable within a session. */
let messageSequence = 0

/** Requests this agent sent to the client and has not heard back about. */
const outgoing = new Map()

/** Monotone request id for agent→client requests. */
let requestSequence = 0

/**
 * Ask the client one question and wait for its answer.
 *
 * @param method - ACP method name.
 * @param params - request parameters.
 * @returns the response result.
 */
function request(method, params) {
  requestSequence += 1
  const id = `agent-${requestSequence}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      outgoing.delete(id)
      reject(new Error(`${method} timed out`))
    }, PERMISSION_TIMEOUT_MS)
    timer.unref?.()
    outgoing.set(id, {
      settle: (message) => {
        clearTimeout(timer)
        if (message.error !== undefined) reject(new Error(String(message.error.message)))
        else resolve(message.result)
      },
    })
    send({ jsonrpc: '2.0', id, method, params })
  })
}

/** Delay a reply, so the UI has a chance to show a running agent. */
function wait(ms = REPLY_DELAY_MS) {
  return ms <= 0 ? Promise.resolve() : new Promise(resolve => setTimeout(resolve, ms))
}

/** Answer `initialize` with the version the client asked for. */
function handleInitialize(id, params) {
  const requested = params?.protocolVersion
  reply(id, {
    protocolVersion: typeof requested === 'number' ? requested : 1,
    agentCapabilities: {
      // No session/load: this fixture cannot restore history, and claiming it
      // would make Paseo probe a code path we do not implement.
      loadSession: false,
      ...(process.env.AAID_ECHO_HISTORY ? { sessionCapabilities: { list: {}, resume: {} } } : {}),
      // The attachment capability is declared because the fixture really does read
      // image/resource blocks out of `session/prompt` and report them. A client
      // that gates attachments on this flag must see `true` here to send any.
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
    },
    authMethods: [],
    agentInfo: { name: 'AAID ACP echo fixture', version: '0.2.0' },
  })
}

/** Create one session. */
async function handleNewSession(id, params) {
  const sessionId = `echo-${sessions.size + 1}`
  sessions.set(sessionId, { cwd: params?.cwd ?? process.cwd(), canceled: false, mode: 'default' })
  await checkpoint('session_ready', { sessionId })
  reply(id, {
    sessionId,
    modes: {
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Default', description: 'Answers every prompt.' },
        { id: 'read-only', name: 'Read only', description: 'Answers without touching the workspace.' },
      ],
    },
  })
}

/** Emit the assistant text for one prompt. */
function emitText(sessionId, text) {
  messageSequence += 1
  update(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    messageId: `msg-${messageSequence}`,
    content: { type: 'text', text },
  })
}

/** Emit one execute tool call and its result. */
function emitShellCall(sessionId, command) {
  const toolCallId = `call-${sessionId}-${messageSequence}`
  const rawInput = { command, cwd: sessions.get(sessionId)?.cwd ?? process.cwd() }
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: 'Run a command',
    kind: 'execute',
    status: 'in_progress',
    rawInput,
  })
  update(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: 'completed',
    rawInput,
    rawOutput: { exitCode: 0, output: `$ ${command}\nfixture output` },
  })
}

/** Emit one generic ACP tool call with no content/output (exercises `unknown` + `output: null`). */
function emitUnknownTool(sessionId) {
  messageSequence += 1
  const toolCallId = `unknown-${sessionId}-${messageSequence}`
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: 'probe_custom_tool',
    kind: 'other',
    status: 'in_progress',
    rawInput: { probe: true },
  })
  update(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: 'completed',
  })
}

/**
 * Ask the client for permission to write a file, and report what it decided.
 *
 * @param sessionId - session the request belongs to.
 * @returns a stable word for the decision: `granted`, `denied` or `cancelled`.
 */
async function askPermission(sessionId) {
  messageSequence += 1
  const toolCallId = `perm-${sessionId}-${messageSequence}`
  const toolCall = {
    toolCallId,
    title: 'Write notes.txt',
    kind: 'edit',
    status: 'pending',
    rawInput: { path: 'notes.txt', content: 'AAID fixture line\n' },
  }
  // The tool call is announced before the question so a client that only renders
  // cards from tool calls still has one to attach the approval to.
  update(sessionId, { sessionUpdate: 'tool_call', ...toolCall })
  await checkpoint('permission_request', { sessionId, toolCallId })
  try {
    const answer = await request('session/request_permission', {
      sessionId,
      toolCall,
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    })
    const outcome = answer?.outcome
    if (outcome?.outcome === 'cancelled') {
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
      return 'cancelled'
    }
    const optionId = typeof outcome?.optionId === 'string' ? outcome.optionId : ''
    if (optionId.startsWith('allow')) {
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'completed',
        rawOutput: { path: 'notes.txt', written: true },
      })
      return optionId === 'allow-always' ? 'granted (always)' : 'granted'
    }
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { denied: true } })
    return 'denied'
  } catch (error) {
    log(`permission request failed: ${String(error)}`)
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
    return 'cancelled'
  }
}

/**
 * Ask the client one interaction that is *not* a plain tool permission.
 *
 * ACP has exactly one agent→client request: `session/request_permission`. Its
 * `toolCall.kind` is the only vocabulary the protocol offers for saying what kind
 * of decision this is, so:
 * * `other` is how a question is carried (there is no question form in ACP);
 * * `switch_mode` is how a mode change is carried;
 * * `edit` is how a file write is carried.
 *
 * The fixture uses those three so the plugin's pending-interaction projection can
 * be driven for every kind it claims to render. The mapping is documented in
 * README.md: a "question" that arrives as a permission request is the protocol's
 * limit, not a shortcut the fixture invented.
 *
 * @param sessionId - session the request belongs to.
 * @param request - what to ask: `question` or `mode`.
 * @returns a stable word for the decision: `granted`, `denied` or `cancelled`.
 */
async function askInteraction(sessionId, kind) {
  messageSequence += 1
  const toolCallId = `ask-${sessionId}-${messageSequence}`
  const toolCall = kind === 'mode'
    ? {
        toolCallId,
        title: 'Switch to read-only mode',
        kind: 'switch_mode',
        status: 'pending',
        rawInput: { requestedModeId: 'read-only', previousModeId: sessions.get(sessionId)?.mode ?? 'default' },
      }
    : {
        toolCallId,
        title: 'Which file should the fixture inspect?',
        kind: 'other',
        status: 'pending',
        rawInput: { question: 'Which file should the fixture inspect?', options: ['notes.txt', 'README.md'] },
      }
  update(sessionId, { sessionUpdate: 'tool_call', ...toolCall })
  await checkpoint('permission_request', { sessionId, toolCallId, kind })
  try {
    const answer = await request('session/request_permission', {
      sessionId,
      toolCall,
      options: [
        { optionId: 'allow-once', name: kind === 'mode' ? 'Switch mode' : 'Answer', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    })
    const outcome = answer?.outcome
    if (outcome?.outcome === 'cancelled') {
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
      return 'cancelled'
    }
    const optionId = typeof outcome?.optionId === 'string' ? outcome.optionId : ''
    const granted = optionId.startsWith('allow')
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: granted ? 'completed' : 'failed',
      rawOutput: granted ? { answered: true } : { denied: true },
    })
    return granted ? 'granted' : 'denied'
  } catch (error) {
    log(`${kind} request failed: ${String(error)}`)
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
    return 'cancelled'
  }
}

/** Emit one plan with two steps. */
function emitPlan(sessionId) {
  messageSequence += 1
  update(sessionId, {
    sessionUpdate: 'plan',
    entries: [
      { content: 'inspect the working tree', status: 'completed', priority: 'high' },
      { content: 'report what the fixture did', status: 'pending', priority: 'medium' },
    ],
  })
}

/**
 * Emit one plan, then the same plan advanced, so the surface must follow updates.
 *
 * The two snapshots share the same three rows on purpose: a projection that folded
 * the second update into the first would show duplicated or stale rows, and a
 * projection that ignored the second would keep the first row in progress. Both
 * are visible in the screenshot.
 *
 * @param sessionId - session the plan belongs to.
 */
function emitTodoProgress(sessionId) {
  const rows = progress => [
    { content: 'inspect the working tree', status: progress === 0 ? 'in_progress' : 'completed', priority: 'high' },
    { content: 'run the fixture command', status: progress === 1 ? 'in_progress' : 'pending', priority: 'high' },
    { content: 'report what the fixture did', status: 'pending', priority: 'medium' },
  ]
  messageSequence += 1
  update(sessionId, { sessionUpdate: 'plan', entries: rows(0) })
  return wait(TODO_HOLD_MS).then(() => {
    update(sessionId, { sessionUpdate: 'plan', entries: rows(1) })
  })
}

/**
 * Advertise the agent's own slash commands.
 *
 * ACP carries commands as `{name, description, input.hint}` and nothing else: there
 * is no field that marks a row as a skill, so a skill is advertised as a command
 * whose name carries the `skill:` prefix. Paseo therefore reports every one of these
 * rows with `kind: "command"`; a real "skill" row comes from Codex, which has a
 * provider-side skill catalog. The fixture's job is the *list*: two ordinary
 * commands and one skill-looking row, so the `/` projection has stable rows to show.
 *
 * @param sessionId - session the list belongs to.
 */
function emitCommands(sessionId) {
  update(sessionId, {
    sessionUpdate: 'available_commands_update',
    availableCommands: [
      {
        name: 'review',
        description: 'Review the current workspace diff and report findings',
        input: { hint: '<path>' },
      },
      {
        name: 'test',
        description: 'Run the fixture test suite and report the result',
        input: { hint: '' },
      },
      {
        name: 'skill:release-notes',
        description: 'Write release notes for the changes in this workspace',
        input: { hint: '' },
      },
    ],
  })
}

/** Report token usage for the current context window. */
function emitUsage(sessionId) {
  update(sessionId, {
    sessionUpdate: 'usage_update',
    size: USAGE_WINDOW.size,
    used: USAGE_WINDOW.used,
  })
}

/**
 * Answer one prompt with deterministic content.
 *
 * The trigger table (README.md) is checked in a fixed order: the more specific
 * words first, so `mode-switch` is not swallowed by `mode` and `todo` not by `plan`.
 */
async function handlePrompt(id, params) {
  const sessionId = params?.sessionId
  if (typeof sessionId !== 'string' || !sessions.has(sessionId)) {
    fail(id, -32602, `unknown session: ${String(sessionId)}`)
    return
  }
  const session = sessions.get(sessionId)
  session.canceled = false
  const text = promptText(params?.prompt)
  const lowered = text.toLowerCase()
  const attachments = describeAttachments(params?.prompt)
  await checkpoint('received', { sessionId, hasAttachments: attachments.length > 0 })

  await wait()
  if (session.canceled) {
    await checkpoint('terminal', { sessionId, stopReason: 'cancelled' })
    reply(id, { stopReason: 'cancelled' })
    return
  }

  // The reply always names the input, so a screenshot proves which prompt produced
  // which bubble, and a regression in forwarding shows up as a mismatch.
  // A prompt that asks to write is the one that must go through approval, exactly
  // as a vendor agent would before touching the workspace.
  await checkpoint('first_frame', { sessionId })
  if (lowered.includes('permission') || (lowered.includes('write') && !lowered.includes('read-only'))) {
    const decision = await askPermission(sessionId)
    emitText(sessionId, `permission: ${decision}`)
    if (decision === 'cancelled') {
      await checkpoint('terminal', { sessionId, stopReason: 'cancelled' })
      reply(id, { stopReason: 'cancelled' })
      return
    }
  } else {
    emitText(sessionId, `${sessionId === "history-1" ? "resumed " : ""}echo: ${clamp(text)}`)
  }
  // Attachment evidence goes right after the echo, so one answer row shows both the
  // prompt the person typed and what the agent actually received.
  for (const line of attachments) emitText(sessionId, `\n${line}`)
  if (attachments.length > 0) emitText(sessionId, `\nattachments: ${attachments.length} received`)
  if (lowered.includes('commands')) {
    emitCommands(sessionId)
    emitText(sessionId, '\ncommands: 3 advertised (2 commands, 1 skill)')
  }
  if (lowered.includes('todo')) await emitTodoProgress(sessionId)
  else if (lowered.includes('plan')) emitPlan(sessionId)
  if (lowered.includes('shell')) emitShellCall(sessionId, 'git status --short')
  if (lowered.includes('unknown-tool')) emitUnknownTool(sessionId)
  if (lowered.includes('usage')) emitUsage(sessionId)
  if (lowered.includes('mode-switch') || lowered.includes('switch mode')) {
    const decision = await askInteraction(sessionId, 'mode')
    emitText(sessionId, `\nmode request: ${decision}`)
    if (decision === 'granted') {
      session.mode = 'read-only'
      update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: 'read-only' })
      emitText(sessionId, '\nmode: read-only')
    }
    if (decision === 'cancelled') {
      reply(id, { stopReason: 'cancelled' })
      return
    }
  } else if (lowered.includes('mode')) {
    emitText(sessionId, `\nmode: ${session.mode}`)
  }
  if (lowered.includes('question')) {
    const decision = await askInteraction(sessionId, 'question')
    emitText(sessionId, `\nquestion: ${decision}`)
    if (decision === 'cancelled') {
      reply(id, { stopReason: 'cancelled' })
      return
    }
  }
  if (lowered.includes('slow')) await wait(SLOW_HOLD_MS)

  await wait()
  const usage = lowered.includes('usage') ? { usage: USAGE_TOKENS } : {}
  const stopReason = session.canceled ? 'cancelled' : 'end_turn'
  await checkpoint('terminal', { sessionId, stopReason })
  reply(id, { stopReason, ...usage })
}

/** Apply one mode change and tell the client it happened. */
function handleSetMode(id, params) {
  const session = sessions.get(params?.sessionId)
  const modeId = typeof params?.modeId === 'string' ? params.modeId : ''
  if (session !== undefined && modeId !== '') session.mode = modeId
  // The notification goes out BEFORE the reply: a client that awaits the reply
  // and then reads its notification buffer must not race the parser, and a mode
  // announcement that arrives after the acknowledgement is a different fact.
  if (session !== undefined && modeId !== '') {
    update(params.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: modeId })
  }
  if (id !== undefined) reply(id, {})
}

/** Handle one parsed wire message. */
function handle(message) {
  const { id, method, params } = message ?? {}
  // A message with an id and no method is the answer to something this agent
  // asked: deliver it, never treat it as a request.
  if (method === undefined && id !== undefined && outgoing.has(id)) {
    const pending = outgoing.get(id)
    outgoing.delete(id)
    pending.settle(message)
    return
  }
  const isRequest = id !== undefined && id !== null
  switch (method) {
    case METHODS.initialize:
      handleInitialize(id, params)
      return
    case 'session/list':
      reply(id, { sessions: process.env.AAID_ECHO_HISTORY ? [
        { sessionId: 'history-1', cwd: process.env.AAID_ECHO_HISTORY, title: 'Earlier conversation', updatedAt: '2026-12-10T12:00:00Z' },
        { sessionId: 'history-2', cwd: process.env.AAID_ECHO_HISTORY + '/other', title: 'Other workspace', updatedAt: '2026-12-11T12:00:00Z' },
      ] : [] })
      return
    case 'session/resume':
      if (!process.env.AAID_ECHO_HISTORY || params?.sessionId !== 'history-1') return fail(id, -32602, 'Unknown session')
      sessions.set('history-1', { cwd: params.cwd, canceled: false, mode: 'default' })
      reply(id, {})
      return
    case METHODS.newSession:
      void handleNewSession(id, params)
      return
    case METHODS.prompt:
      void handlePrompt(id, params)
      return
    case METHODS.setMode:
      handleSetMode(id, params)
      return
    case METHODS.setModel: {
      const session = sessions.get(params?.sessionId)
      if (session !== undefined) session.model = params?.modelId
      if (isRequest) reply(id, {})
      return
    }
    case METHODS.closeSession:
      if (typeof params?.sessionId === 'string') sessions.delete(params.sessionId)
      if (isRequest) reply(id, {})
      return
    case METHODS.cancel: {
      // `session/cancel` is a notification: it must not be answered.
      const session = sessions.get(params?.sessionId)
      if (session !== undefined) session.canceled = true
      return
    }
    default:
      if (isRequest) fail(id, -32601, `method not found: ${String(method)}`)
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })
input.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed.length === 0) return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    log('ignoring a line that is not JSON')
    return
  }
  // Batches are legal JSON-RPC; this fixture answers each element individually.
  for (const item of Array.isArray(message) ? message : [message]) handle(item)
})
input.on('close', () => {
  log('stdin closed, exiting')
  process.exit(0)
})

log('ready')
