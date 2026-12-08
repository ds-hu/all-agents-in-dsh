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
 * @param {(client: {request: Function, notifications: object[], waitFor: Function, stop: Function}) => Promise<void>} body
 *   test body.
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
    await body({ request, notifications, asked, setAnswerer: (next) => { answerer = next }, stop })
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
