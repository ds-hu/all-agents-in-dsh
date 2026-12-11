/**
 * The ACP fixture agent, driven over its real wire.
 *
 * The acceptance workflow trusts this fixture to prove that "a tool card appeared"
 * is a statement about this plugin rather than about a model's mood. That trust
 * only holds while the fixture really speaks ACP, so the test spawns it and
 * speaks the protocol at it: initialize, create a session, prompt it, and read the
 * notifications back.
 *
 * @module all-agents-in-dsh/test/acp-echo
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { ROOT } from './helpers.mjs'

/** Absolute path of the fixture. */
const AGENT = join(ROOT, 'test/fixtures/acp-echo/agent.mjs')

/**
 * Drive one fixture process.
 *
 * @param {(client: {request: Function, notify: Function, notifications: object[], asked: object[],
 *   setAnswerer: Function, stop: Function}) => Promise<void>} body test body.
 * @param {Record<string, string>} [env] - extra environment for the fixture.
 */
async function withAgent(body, env = {}) {
  const child = spawn(process.execPath, [AGENT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  })
  const notifications = []
  const pending = new Map()
  const asked = []
  let answerer = () => ({ outcome: { outcome: 'selected', optionId: 'deny' } })
  let sequence = 0
  let buffer = ''

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line.length > 0) {
        const message = JSON.parse(line)
        if (message.method === 'session/update') notifications.push(message.params)
        else if (message.method === 'session/request_permission') {
          // The fixture asks; the harness answers through whatever `answerer` the
          // test installed, so each test states the decision it is exercising.
          asked.push(message.params)
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answerer(message.params) })}\n`)
        } else if (message.id !== undefined && pending.has(message.id)) {
          const settle = pending.get(message.id)
          pending.delete(message.id)
          settle(message)
        }
      }
      index = buffer.indexOf('\n')
    }
  })

  /**
   * Send one JSON-RPC notification (no id, no answer). `session/cancel` is the only
   * notification in this protocol, and it is how an interrupt is delivered.
   *
   * @param method - ACP method name.
   * @param params - notification parameters.
   */
  const notify = (method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => {
      if (!pending.has(id)) return
      pending.delete(id)
      reject(new Error(`no answer to ${method}`))
    }, 5_000).unref()
  })

  let stopped = false
  const stop = () => {
    if (stopped) return Promise.resolve()
    stopped = true
    return new Promise((resolve) => {
      child.once('exit', resolve)
      child.stdin.end()
      // The child may already be gone or never answer; never keep the runner alive.
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref()
    })
  }

  try {
    await body({ request, notify, notifications, asked, setAnswerer: (next) => { answerer = next }, stop })
  } finally {
    await stop()
  }
}

test('the fixture completes the ACP handshake and creates a session', async () => {
  await withAgent(async ({ request }) => {
    const initialized = await request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    assert.equal(initialized.result.protocolVersion, 1)
    assert.equal(initialized.result.agentCapabilities.loadSession, false)

    const session = await request('session/new', { cwd: ROOT, mcpServers: [] })
    assert.match(session.result.sessionId, /^echo-\d+$/)
    assert.equal(session.result.modes.currentModeId, 'default')

    // The mode seat renders every published mode, its name and its description, so
    // the fixture has to publish both modes with both fields: an id-only list would
    // let a seat that fabricates labels pass the acceptance shot.
    const modes = session.result.modes.availableModes
    assert.deepEqual(modes.map(mode => mode.id), ['default', 'read-only'])
    for (const mode of modes) {
      assert.equal(typeof mode.name, 'string')
      assert.ok(mode.name.length > 0)
      assert.equal(typeof mode.description, 'string')
      assert.ok(mode.description.length > 0)
    }
  })
})

test('a plain prompt streams one assistant chunk and ends the turn', async () => {
  await withAgent(async ({ request, notifications, stop }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    const answered = await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'hello there' }],
    })
    assert.equal(answered.result.stopReason, 'end_turn')
    const chunks = notifications.filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
    assert.equal(chunks.length, 1)
    assert.equal(chunks[0].update.content.text, 'echo: hello there')
    // No tool call unless the prompt asks for one: that is what makes the shell
    // assertion in the acceptance run meaningful.
    assert.equal(notifications.filter(entry => entry.update.sessionUpdate === 'tool_call').length, 0)
  })
})

test('a prompt containing "shell" always yields one completed execute call', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'please run a shell command' }],
    })
    const started = notifications.filter(entry => entry.update.sessionUpdate === 'tool_call')
    const finished = notifications.filter(entry => entry.update.sessionUpdate === 'tool_call_update')
    assert.equal(started.length, 1)
    assert.equal(finished.length, 1)
    // The plugin's shell card is keyed on exactly these fields.
    assert.equal(started[0].update.kind, 'execute')
    assert.equal(typeof started[0].update.rawInput.command, 'string')
    assert.equal(finished[0].update.status, 'completed')
    assert.equal(finished[0].update.rawOutput.exitCode, 0)
  })
})

test('a prompt containing "plan" always yields one plan', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'make a plan' }],
    })
    const plans = notifications.filter(entry => entry.update.sessionUpdate === 'plan')
    assert.equal(plans.length, 1)
    assert.equal(plans[0].update.entries.length, 2)
    assert.equal(plans[0].update.entries[0].status, 'completed')
  })
})

test('a prompt that asks to write goes through a permission request', async () => {
  await withAgent(async ({ request, notifications, asked, setAnswerer }) => {
    setAnswerer(() => ({ outcome: { outcome: 'selected', optionId: 'allow-once' } }))
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'write notes.txt please' }],
    })
    assert.equal(asked.length, 1)
    // Exactly the vocabulary the plugin turns into an approval card.
    assert.equal(asked[0].options.length, 3)
    assert.deepEqual(asked[0].options.map(option => option.kind), ['allow_once', 'allow_always', 'reject_once'])
    assert.equal(typeof asked[0].toolCall.toolCallId, 'string')
    const text = notifications
      .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
      .map(entry => entry.update.content.text)
      .join('')
    assert.match(text, /permission: granted/)
    // The announcement before the question is what lets a card attach to it.
    const announced = notifications.filter(entry => entry.update.sessionUpdate === 'tool_call')
    assert.equal(announced.length, 1)
    assert.equal(announced[0].update.toolCallId, asked[0].toolCall.toolCallId)
  })
})

test('a denied permission is reported as denied and the turn still ends', async () => {
  await withAgent(async ({ request, notifications, setAnswerer }) => {
    setAnswerer(() => ({ outcome: { outcome: 'selected', optionId: 'deny' } }))
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    const answered = await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'write notes.txt please' }],
    })
    assert.equal(answered.result.stopReason, 'end_turn')
    const text = notifications
      .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
      .map(entry => entry.update.content.text)
      .join('')
    assert.match(text, /permission: denied/)
    const finished = notifications.filter(entry => entry.update.sessionUpdate === 'tool_call_update')
    assert.equal(finished[0].update.status, 'failed')
  })
})

test('initialize advertises the attachment capabilities the fixture honours', async () => {
  await withAgent(async ({ request }) => {
    const initialized = await request('initialize', { protocolVersion: 1 })
    // A client that gates attachments on this flag would never send an image if it
    // were false, so the attachment capability's precondition is asserted here.
    assert.equal(initialized.result.agentCapabilities.promptCapabilities.image, true)
    assert.equal(initialized.result.agentCapabilities.promptCapabilities.embeddedContext, true)
    assert.equal(initialized.result.agentInfo.version, '0.2.0')
  })
})

test('a prompt containing "commands" advertises the agent\'s own command list', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'show me your commands' }],
    })
    const updates = notifications.filter(entry => entry.update.sessionUpdate === 'available_commands_update')
    assert.equal(updates.length, 1)
    const names = updates[0].update.availableCommands.map(command => command.name)
    // Stable rows: two commands and one skill-shaped name (ACP has no skill flag).
    assert.deepEqual(names, ['review', 'test', 'skill:release-notes'])
    assert.equal(typeof updates[0].update.availableCommands[0].description, 'string')
    assert.equal(updates[0].update.availableCommands[0].input.hint, '<path>')
    const text = notifications
      .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
      .map(entry => entry.update.content.text)
      .join('')
    assert.match(text, /commands: 3 advertised/)
  })
})

test('image and file blocks are reported with their real payload size', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    // 40 bytes of "png": the marker must state 40, not restate the prompt.
    const payload = Buffer.alloc(40, 7)
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [
        { type: 'text', text: 'look at these attachments' },
        { type: 'image', mimeType: 'image/png', data: payload.toString('base64') },
        { type: 'resource_link', uri: 'file:///workspace/report.pdf', name: 'report.pdf', mimeType: 'application/pdf', size: 2048 },
      ],
    })
    const text = notifications
      .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
      .map(entry => entry.update.content.text)
      .join('')
    assert.match(text, /saw image image\/png 40 bytes/)
    assert.match(text, /saw file report\.pdf application\/pdf 2048 bytes/)
    assert.match(text, /attachments: 2 received/)
    // The text block is still echoed, so the row names the prompt it belongs to.
    assert.match(text, /echo: look at these attachments/)
  })
})

test('a prompt containing "todo" advances the same three-row plan twice', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'show the todo list' }],
    })
    const plans = notifications.filter(entry => entry.update.sessionUpdate === 'plan')
    assert.equal(plans.length, 2)
    const first = plans[0].update.entries
    const second = plans[1].update.entries
    assert.equal(first.length, 3)
    assert.equal(second.length, 3)
    // Same rows, advanced status: a projection that concatenated the updates would
    // render six rows, and one that ignored the second would keep row 1 in progress.
    assert.deepEqual(first.map(entry => entry.content), second.map(entry => entry.content))
    assert.equal(first[0].status, 'in_progress')
    assert.equal(second[0].status, 'completed')
    assert.equal(second[1].status, 'in_progress')
  }, { AAID_ECHO_TODO_HOLD_MS: '0' })
})

test('a prompt containing "usage" reports a context window and turn tokens', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    const answered = await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'report usage' }],
    })
    const usageUpdates = notifications.filter(entry => entry.update.sessionUpdate === 'usage_update')
    assert.equal(usageUpdates.length, 1)
    assert.equal(usageUpdates[0].update.size, 200_000)
    assert.equal(usageUpdates[0].update.used, 12_345)
    // Paseo reads the turn's token counts off the prompt response, not the update.
    assert.deepEqual(answered.result.usage, {
      totalTokens: 1_237,
      inputTokens: 800,
      outputTokens: 37,
      cachedReadTokens: 400,
      contextWindowMaxTokens: 200_000,
      contextWindowUsedTokens: 1_237,
    })
    // The acceptance shot compares the turn footer's text with these numbers, and the
    // client compacts anything at or above 1 000 ("1.2k", `src/client/turn/
    // turn-metrics.tsx:63-69`). A compacted count cannot be compared, so the fixture's
    // contract is that every count stays below the compaction threshold; raising one
    // silently turns `assert.turn-usage` into "some number appeared".
    // Only the fields the footer actually prints have to stay comparable; the
    // total is the daemon's own arithmetic and the native footer may compact it.
    const usage = answered.result.usage
    for (const field of ['inputTokens', 'outputTokens', 'cachedReadTokens']) {
      assert.ok(usage[field] < 1_000, `${field} must stay below 1 000 to keep the footer text exact`)
    }
    // The cached split is a part of the input, so the footer cannot read as more
    // input than the agent reported.
    assert.ok(usage.cachedReadTokens <= usage.inputTokens)
  })
})

test('a prompt containing "question" raises an ACP permission request of kind other', async () => {
  await withAgent(async ({ request, notifications, asked, setAnswerer }) => {
    setAnswerer(() => ({ outcome: { outcome: 'selected', optionId: 'allow-once' } }))
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'ask a question about the workspace' }],
    })
    assert.equal(asked.length, 1)
    // ACP has no question form: kind "other" is the only vocabulary, and the
    // plugin maps it to the question body of the pending card.
    assert.equal(asked[0].toolCall.kind, 'other')
    assert.equal(asked[0].options.length, 2)
    const text = notifications
      .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
      .map(entry => entry.update.content.text)
      .join('')
    assert.match(text, /question: granted/)
  })
})

test('a granted mode request switches the agent and announces the new mode', async () => {
  await withAgent(async ({ request, notifications, asked, setAnswerer }) => {
    setAnswerer(() => ({ outcome: { outcome: 'selected', optionId: 'allow-once' } }))
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'please switch mode to read-only' }],
    })
    assert.equal(asked.length, 1)
    assert.equal(asked[0].toolCall.kind, 'switch_mode')
    const modeUpdates = notifications.filter(entry => entry.update.sessionUpdate === 'current_mode_update')
    assert.equal(modeUpdates.length, 1)
    assert.equal(modeUpdates[0].update.currentModeId, 'read-only')
    const text = notifications
      .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
      .map(entry => entry.update.content.text)
      .join('')
    assert.match(text, /mode request: granted/)
    assert.match(text, /mode: read-only/)
  })
})

test('session/set_mode remembers the mode and announces it', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    await request('session/set_mode', { sessionId: result.sessionId, modeId: 'read-only' })
    const modeUpdates = notifications.filter(entry => entry.update.sessionUpdate === 'current_mode_update')
    assert.equal(modeUpdates.length, 1)
    assert.equal(modeUpdates[0].update.currentModeId, 'read-only')
    await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'which mode are you in' }],
    })
    const text = notifications
      .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
      .map(entry => entry.update.content.text)
      .join('')
    assert.match(text, /mode: read-only/)
  })
})

test('a prompt containing "slow" keeps its turn open', async () => {
  await withAgent(async ({ request, notifications }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    const started = Date.now()
    const answered = await request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'slow answer please' }],
    })
    assert.equal(answered.result.stopReason, 'end_turn')
    // The hold is what makes "a second prompt while the agent is busy" observable,
    // so a slow prompt that returns instantly is a broken precondition.
    assert.ok(Date.now() - started >= 250, 'slow trigger returned before its hold elapsed')
    assert.ok(notifications.some(entry => entry.update.sessionUpdate === 'agent_message_chunk'))
  }, { AAID_ECHO_SLOW_MS: '300' })
})

test('session/cancel during a slow turn answers cancelled instead of end_turn', async () => {
  await withAgent(async ({ request, notify }) => {
    await request('initialize', { protocolVersion: 1 })
    const { result } = await request('session/new', { cwd: ROOT, mcpServers: [] })
    const pending = request('session/prompt', {
      sessionId: result.sessionId,
      prompt: [{ type: 'text', text: 'slow answer please' }],
    })
    // Give the prompt time to enter its hold, then interrupt it the way a Stop does.
    await new Promise(resolve => setTimeout(resolve, 80))
    notify('session/cancel', { sessionId: result.sessionId })
    const answered = await pending
    assert.equal(answered.result.stopReason, 'cancelled')
  }, { AAID_ECHO_SLOW_MS: '600' })
})

test('an unknown method is refused instead of ignored', async () => {
  await withAgent(async ({ request }) => {
    const answered = await request('session/does_not_exist', {})
    assert.equal(answered.error.code, -32601)
  })
})

test('a prompt for an unknown session is a protocol error, not a hang', async () => {
  await withAgent(async ({ request }) => {
    await request('initialize', { protocolVersion: 1 })
    const answered = await request('session/prompt', { sessionId: 'nope', prompt: [] })
    assert.equal(answered.error.code, -32602)
  })
})

test('stdin closing ends the process', async () => {
  await withAgent(async ({ request, stop }) => {
    await request('initialize', { protocolVersion: 1 })
    const started = Date.now()
    await stop()
    assert.ok(Date.now() - started < 5_000)
  })
})
