#!/usr/bin/env node
/**
 * A deterministic ACP agent for the acceptance workflow.
 *
 * WHY THIS EXISTS: the end-to-end run must prove that this plugin projects a real
 * external agent's *turn* into DSH's native chat — including tool cards and plan
 * rows — without depending on a vendor CLI, a model gateway, or a network. Codex
 * and Claude Code are exercised too, but they make the assertion "was a shell
 * card rendered" a statement about a model's mood. This agent makes it a
 * statement about our own code: for a prompt containing `shell` it always emits
 * one execute tool call, and for `plan` it always emits a plan.
 *
 * It speaks the Agent Client Protocol over stdio (newline-delimited JSON-RPC),
 * which is the same wire Paseo's `acp` provider uses, so it exercises the real
 * path: Paseo spawns it, Paseo's ACP client maps its updates to a timeline, and
 * this plugin maps that timeline to DSH events.
 *
 * Protocol surface implemented on purpose — nothing more:
 *   initialize · session/new · session/prompt · session/set_mode · session/close
 *   notifications: session/update (agent_message_chunk, tool_call,
 *   tool_call_update, plan), session/cancel
 *   agent→client: session/request_permission
 *
 * Everything it emits is derived from the prompt text, so the same input always
 * produces the same screenshot. The permission path is included on purpose: it is
 * the one interaction that blocks on a human, and a fixture that never asks
 * cannot prove the approval card is reachable.
 *
 * Usage: `node agent.mjs` (Paseo sets the cwd; stdin/stdout are the wire).
 */

import { createInterface } from 'node:readline'

/** Milliseconds of simulated latency before a reply, to keep the UI honest. */
const REPLY_DELAY_MS = Number.parseInt(process.env['AAID_ECHO_DELAY_MS'] ?? '0', 10) || 0

/**
 * How long a permission request waits for the client before answering "cancelled".
 *
 * The person on the other side of a screenshot needs time to look at the card, but
 * a CI job must not hang forever if nothing is listening.
 */
const PERMISSION_TIMEOUT_MS = Number.parseInt(process.env['AAID_ECHO_PERMISSION_TIMEOUT_MS'] ?? '120000', 10) || 120_000

/** Longest prompt text echoed back, so a huge prompt cannot bloat the timeline. */
const MAX_ECHO_CHARS = 200

/** One method this agent answers. */
const METHODS = {
  initialize: 'initialize',
  newSession: 'session/new',
  prompt: 'session/prompt',
  setMode: 'session/set_mode',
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
function wait() {
  return REPLY_DELAY_MS <= 0 ? Promise.resolve() : new Promise(resolve => setTimeout(resolve, REPLY_DELAY_MS))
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
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
    },
    authMethods: [],
    agentInfo: { name: 'AAID ACP echo fixture', version: '0.1.0' },
  })
}

/** Create one session. */
function handleNewSession(id, params) {
  const sessionId = `echo-${sessions.size + 1}`
  sessions.set(sessionId, { cwd: params?.cwd ?? process.cwd(), canceled: false })
  reply(id, {
    sessionId,
    modes: {
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'read-only', name: 'Read only' },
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

/** Answer one prompt with deterministic content. */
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

  await wait()
  if (session.canceled) {
    reply(id, { stopReason: 'cancelled' })
    return
  }

  // The reply always names the input, so a screenshot proves which prompt produced
  // which bubble, and a regression in forwarding shows up as a mismatch.
  // A prompt that asks to write is the one that must go through approval, exactly
  // as a vendor agent would before touching the workspace.
  if (lowered.includes('permission') || lowered.includes('write')) {
    const decision = await askPermission(sessionId)
    emitText(sessionId, `permission: ${decision}`)
    if (decision === 'cancelled') {
      reply(id, { stopReason: 'cancelled' })
      return
    }
  } else {
    emitText(sessionId, `echo: ${clamp(text)}`)
  }
  if (lowered.includes('shell')) emitShellCall(sessionId, 'git status --short')
  if (lowered.includes('plan')) emitPlan(sessionId)

  await wait()
  reply(id, { stopReason: session.canceled ? 'cancelled' : 'end_turn' })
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
    case METHODS.newSession:
      handleNewSession(id, params)
      return
    case METHODS.prompt:
      void handlePrompt(id, params)
      return
    case METHODS.setMode:
      if (isRequest) reply(id, {})
      return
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
