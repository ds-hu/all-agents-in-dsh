#!/usr/bin/env node
/**
 * Ask the Codex app-server for one answer, the way Paseo does.
 *
 * WHY THIS EXISTS: a turn under the real daemon sat silent for four minutes with
 * no error and no events, while `codex exec` answered in two seconds with the
 * same `$CODEX_HOME`. The difference is the *protocol*: Paseo runs
 * `codex app-server` and drives it over NDJSON JSON-RPC (`initialize` →
 * `getUserSavedConfig` / `config/read` / `model/list` → `thread/start` →
 * `turn/start`), so a CLI that works in one-shot mode can still stall here. This
 * script performs exactly that exchange with every request bounded, prints each
 * response and each notification, and exits non-zero on the first stall — which
 * turns "the browser shows no activity" into a named step.
 *
 * It is a CI diagnostic, not part of the plugin.
 *
 * CONTRACT:
 *   node scripts/ci/codex-app-server-smoke.mjs [--model <id>] [--timeout <ms>]
 *
 * Reads `$CODEX_HOME` (already prepared by `prepare-home.mjs`), the gateway key
 * from `$OPENAI_API_KEY`, and the workspace from `--cwd` (default: the current
 * directory). Nothing is printed that could contain the key.
 *
 * @module all-agents-in-dsh/scripts/ci/codex-app-server-smoke
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Default bound for a single request. */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** Default bound for the whole script. */
const DEFAULT_TOTAL_TIMEOUT_MS = 180_000

/** Codex's default effort when the config names none; Paseo normalises the same way. */
const DEFAULT_EFFORT = 'medium'

/** Read `--flag value` pairs. */
function parseArgs(argv) {
  const options = { model: null, cwd: process.cwd(), timeout: DEFAULT_REQUEST_TIMEOUT_MS }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (value === undefined) throw new Error(`missing value for ${flag}`)
    index += 1
    switch (flag) {
      case '--model':
        options.model = value
        break
      case '--cwd':
        options.cwd = value
        break
      case '--timeout':
        options.timeout = Number(value)
        break
      default:
        throw new Error(`unknown flag ${flag}`)
    }
  }
  return options
}

/** Minimal NDJSON JSON-RPC client over a child's stdio. */
class AppServer {
  #child
  #nextId = 1
  #pending = new Map()
  #notifications = []
  #buffer = ''
  #closed = false

  constructor(child) {
    this.#child = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => this.#onData(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => {
      for (const line of chunk.split('\n')) {
        if (line.trim() !== '') console.log(`[codex stderr] ${line}`)
      }
    })
    child.on('exit', (code, signal) => {
      this.#closed = true
      for (const [, entry] of this.#pending) entry.reject(new Error(`codex app-server exited (code ${code}, signal ${signal})`))
      this.#pending.clear()
    })
  }

  /** Parse one chunk into complete JSON lines. */
  #onData(chunk) {
    this.#buffer += chunk
    let newline = this.#buffer.indexOf('\n')
    while (newline !== -1) {
      const line = this.#buffer.slice(0, newline).trim()
      this.#buffer = this.#buffer.slice(newline + 1)
      if (line !== '') this.#onLine(line)
      newline = this.#buffer.indexOf('\n')
    }
  }

  /** Route one message to its waiter or to the notification log. */
  #onLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      console.log(`[codex stdout] ${line}`)
      return
    }
    if (typeof message.id === 'number' && this.#pending.has(message.id)) {
      const entry = this.#pending.get(message.id)
      this.#pending.delete(message.id)
      if (message.error) entry.reject(new Error(`RPC error: ${JSON.stringify(message.error)}`))
      else entry.resolve(message.result)
      return
    }
    if (typeof message.method === 'string') {
      this.#notifications.push(message.method)
      // Server-initiated requests (approvals) must be answered or the turn waits
      // forever — which is exactly the failure this script is meant to recognise.
      if (typeof message.id === 'number') {
        console.log(`[codex request] ${message.method} ${JSON.stringify(message.params).slice(0, 400)}`)
        this.#write({ jsonrpc: '2.0', id: message.id, result: { decision: 'declined' } })
        return
      }
      console.log(`[codex event] ${message.method} ${JSON.stringify(message.params).slice(0, 300)}`)
      return
    }
    console.log(`[codex message] ${line.slice(0, 400)}`)
  }

  /** Write one frame. */
  #write(message) {
    this.#child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  /**
   * Send one request and wait for its response.
   *
   * @param {string} method - JSON-RPC method.
   * @param {unknown} params - request params.
   * @param {number} timeoutMs - bound for this request.
   * @returns {Promise<unknown>} the result.
   */
  request(method, params, timeoutMs) {
    if (this.#closed) return Promise.reject(new Error('codex app-server is not running'))
    const id = this.#nextId++
    console.log(`--> ${method} ${JSON.stringify(params ?? {}).slice(0, 300)}`)
    this.#write({ jsonrpc: '2.0', id, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`${method} did not answer within ${timeoutMs}ms`))
      }, timeoutMs)
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
    })
  }

  /** Notifications seen so far. */
  get notifications() {
    return [...this.#notifications]
  }
}

/** Read the model the prepared Codex config names. */
function configuredModel() {
  const home = process.env.CODEX_HOME
  if (home === undefined || home === '') return null
  const path = join(home, 'config.toml')
  if (!existsSync(path)) return null
  const match = /^model\s*=\s*"([^"]+)"/m.exec(readFileSync(path, 'utf8'))
  return match === null ? null : match[1]
}

/** Wait for a turn to finish, bounded, printing whatever arrives. */
async function waitForTurn(server, threadId, totalTimeoutMs) {
  const started = Date.now()
  let sawTurnStart = false
  while (Date.now() - started < totalTimeoutMs) {
    await new Promise(resolve => setTimeout(resolve, 500))
    const seen = server.notifications
    if (!sawTurnStart && seen.some(name => name.includes('turn/started') || name.includes('turn_started'))) sawTurnStart = true
    const finished = seen.find(name => name.includes('turn/completed') || name.includes('turn_completed') || name.includes('turn/failed'))
    if (finished !== undefined) return { finished, sawTurnStart, elapsedMs: Date.now() - started }
    if (seen.some(name => name.includes('error'))) return { finished: null, sawTurnStart, elapsedMs: Date.now() - started }
  }
  return { finished: null, sawTurnStart, elapsedMs: Date.now() - started, timedOut: true }
}

/** Main. */
async function main() {
  const options = parseArgs(process.argv.slice(2))
  const model = options.model ?? configuredModel()
  const key = process.env.OPENAI_API_KEY
  console.log(`codex-smoke: CODEX_HOME=${process.env.CODEX_HOME ?? '<unset>'} model=${model ?? '<none>'} key=${key ? 'present' : 'MISSING'}`)

  const child = spawn('codex', ['app-server'], {
    cwd: options.cwd,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const server = new AppServer(child)
  const started = Date.now()

  try {
    await server.request(
      'initialize',
      { clientInfo: { name: 'all-agents-in-dsh-smoke', title: 'AAID smoke', version: '0.0.0' }, capabilities: { experimentalApi: true } },
      options.timeout,
    )
    console.log('initialize: ok')

    // Paseo reads these three before it can start a thread; a stall here hangs
    // the turn before any model request is made.
    for (const method of ['getUserSavedConfig', 'config/read', 'model/list']) {
      try {
        const result = await server.request(method, {}, options.timeout)
        console.log(`${method}: ok ${JSON.stringify(result).slice(0, 300)}`)
      } catch (error) {
        console.log(`${method}: failed (${String(error?.message ?? error)})`)
      }
    }

    const threadResult = await server.request('thread/start', {
      model: model ?? undefined,
      cwd: options.cwd,
      config: { approval_policy: 'on-request', sandbox_mode: 'read-only' },
    }, options.timeout)
    const threadId = threadResult?.thread?.id
    if (typeof threadId !== 'string') throw new Error(`thread/start returned no thread id: ${JSON.stringify(threadResult).slice(0, 300)}`)
    console.log(`thread/start: ok (${threadId})`)

    await server.request('turn/start', {
      threadId,
      model: model ?? undefined,
      effort: DEFAULT_EFFORT,
      serviceTier: 'default',
      cwd: options.cwd,
      input: [{ type: 'text', text: 'Reply with exactly AAID_SMOKE_OK and nothing else.' }],
    }, options.timeout)

    const outcome = await waitForTurn(server, threadId, DEFAULT_TOTAL_TIMEOUT_MS)
    console.log(`turn: ${JSON.stringify(outcome)}`)
    if (outcome.finished === null) {
      console.log('::error title=codex-app-server-stalled::the app-server accepted the turn but never finished it')
      process.exitCode = 1
      return
    }
    if (!outcome.finished.includes('completed')) {
      console.log('::error title=codex-app-server-failed::the app-server reported a failed turn')
      process.exitCode = 1
      return
    }
    console.log(`codex app-server: ok in ${Date.now() - started}ms`)
  } catch (error) {
    console.log(`::error title=codex-app-server-smoke::${String(error?.message ?? error)}`)
    process.exitCode = 1
  } finally {
    try {
      child.stdin.end()
    } catch {}
    child.kill('SIGKILL')
  }
}

await main()
