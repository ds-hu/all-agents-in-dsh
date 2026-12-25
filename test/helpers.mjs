/**
 * Shared helpers for the dependency-free test suite.
 *
 * The suite runs against the **built** output (`lib/`), not the sources: what
 * ships is what CI can break silently (declaration emit, path rewriting, the
 * bundle's `require` table), so the tests exercise that artifact.
 *
 * @module all-agents-in-dsh/test/helpers
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Repository root, derived from this file's location. */
export const ROOT = new URL('../', import.meta.url).pathname

/**
 * Read one repository file as UTF-8 text.
 *
 * @param relative - path from the repository root.
 * @returns file contents.
 */
export async function readRepoFile(relative) {
  return readFile(join(ROOT, relative), 'utf8')
}

/**
 * Run one callback with an isolated, disposable `$DSH_HOME`.
 *
 * The plugin derives its state path from the DSH home; isolating it keeps the
 * tests from touching a developer's real profile.
 *
 * @param {(context: { home: string }) => Promise<void>} body - test body.
 */
export async function withTempDshHome(body) {
  const previous = process.env['DSH_HOME']
  const home = await mkdtemp(join(tmpdir(), 'aaid-test-'))
  process.env['DSH_HOME'] = home
  try {
    await body({ home })
  } finally {
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
}

/**
 * Run one callback with an isolated, disposable directory.
 *
 * @param {(dir: string) => Promise<void>} body - test body.
 */
export async function withTempDir(body) {
  const dir = await mkdtemp(join(tmpdir(), 'aaid-fixture-'))
  try {
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Deterministic fake clock for tests that previously relied on wall-clock sleeps.
 *
 * @param {number} [startMs=1_700_000_000_000] - initial epoch ms.
 */
export function createFakeClock(startMs = 1_700_000_000_000) {
  let current = startMs
  let nextId = 1
  const timers = new Map()

  const schedule = (fn, delayMs, repeat) => {
    const id = nextId++
    const delay = Math.max(0, Number.isFinite(delayMs) ? Math.floor(delayMs) : 0)
    timers.set(id, { id, fn, at: current + delay, interval: repeat ? Math.max(1, delay) : null })
    return {
      id,
      unref() { return this },
      ref() { return this },
    }
  }

  const clear = (handle) => {
    if (handle && typeof handle === 'object' && 'id' in handle) timers.delete(handle.id)
    else if (typeof handle === 'number') timers.delete(handle)
  }

  const runDue = (target) => {
    for (;;) {
      const due = [...timers.values()]
        .filter((timer) => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (due === undefined) break
      current = due.at
      if (due.interval === null) timers.delete(due.id)
      else due.at += due.interval
      due.fn()
    }
    current = target
  }

  return {
    now: () => current,
    setTimeout: (fn, ms = 0) => schedule(fn, ms, false),
    clearTimeout: clear,
    setInterval: (fn, ms = 0) => schedule(fn, ms, true),
    clearInterval: clear,
    /** Advance the clock by `ms` and fire due timers at their scheduled timestamps. */
    advance(ms) {
      runDue(current + Math.max(0, Math.floor(ms)))
    },
    /** Fire any timer scheduled for `<= now`. */
    flush: () => runDue(current),
    /** Pending timer count (leak check). */
    get pendingCount() { return timers.size },
  }
}

/**
 * Create a pause-gate barrier supporting the five verification checkpoints:
 * `subscribed`, `received`, `first_frame`, `permission_request`, `terminal`.
 *
 * @param {readonly string[]} [pausedGates] - gates that block until `release()`.
 */
export function createGateController(pausedGates = []) {
  const paused = new Set(pausedGates)
  const reached = []
  const gateWaiters = new Map()
  const releaseWaiters = new Map()
  const released = new Set()

  const ensureList = (map, key) => {
    let list = map.get(key)
    if (list === undefined) { list = []; map.set(key, list) }
    return list
  }

  return {
    reached,
    async hit(gate, detail) {
      reached.push({ gate, detail })
      for (const resolve of ensureList(gateWaiters, gate).splice(0)) resolve({ gate, detail })
      if (!paused.has(gate) || released.has(gate)) return
      await new Promise((resolve) => { ensureList(releaseWaiters, gate).push(resolve) })
    },
    waitFor(gate) {
      const existing = reached.find((entry) => entry.gate === gate)
      if (existing !== undefined) return Promise.resolve(existing)
      return new Promise((resolve) => { ensureList(gateWaiters, gate).push(resolve) })
    },
    release(gate) {
      released.add(gate)
      for (const resolve of ensureList(releaseWaiters, gate).splice(0)) resolve()
    },
    releaseAll() {
      for (const gate of paused) this.release(gate)
      for (const gate of [...releaseWaiters.keys()]) this.release(gate)
    },
    resetGate(gate) { released.delete(gate) },
  }
}

/**
 * Collect DSH session events, assistant-stream frames, turnState transitions,
 * usage/todos updates, binding boundary writes, and visible messages in exact
 * chronological order.
 */
export function createDshEventCollector({
  sessionId = 'sess-1',
  agentId = 'agent-1',
  agentKind = 'codex',
  cwd = '/workspace',
  bindingOverrides = {},
} = {}) {
  const timeline = []
  const events = []
  const frames = []
  const turnStates = []
  const todos = []
  const usages = []
  const boundaryWrites = []
  const logs = []
  const permissionAsks = []
  const record = (kind, payload) => { timeline.push({ seq: timeline.length, kind, payload }) }

  const binding = {
    hostId: 'default',
    paseoAgentId: agentId,
    agentKind,
    modelId: null,
    modeId: null,
    thinkingOptionId: null,
    options: {},
    locked: false,
    subagents: {},
    turnBoundaries: [],
    lastTodos: null,
    lastSettledTurnId: null,
    seedPrompt: null,
    rewoundToTurn: null,
    pendingSwitch: null,
    updatedAt: 1,
    ...bindingOverrides,
  }

  const bindings = {
    get: (id) => (id === sessionId ? binding : undefined),
    list: () => ({ [sessionId]: binding }),
    patch: async (_id, patch) => {
      Object.assign(binding, patch)
      record('binding.patch', patch)
    },
    upsert: async (_id, value) => {
      Object.assign(binding, value)
      record('binding.upsert', value)
    },
    setLastTodos: async (_id, next) => {
      binding.lastTodos = next
      record('binding.todos', next)
    },
    setLastSettledTurn: async (_id, turnId) => {
      binding.lastSettledTurnId = turnId
      record('binding.settledTurn', turnId)
    },
    appendTurnBoundary: async (_id, entry) => {
      binding.turnBoundaries.push(entry)
      boundaryWrites.push(entry)
      record('boundary.write', entry)
    },
    rememberPicked: async (pick) => { record('binding.remember', pick) },
    removeSubagent: async (_id, subagentId) => { delete binding.subagents[subagentId] },
    setSubagent: async (_id, subagentId, childId) => { binding.subagents[subagentId] = childId },
    lastPicked: () => null,
    lastPickedFor: () => null,
    lastPickedMap: () => ({}),
  }

  const session = {
    id: sessionId,
    header: { cwd, agentPreset: 'aaid', createdAt: 1 },
    get seq() { return events.length },
    events,
    snapshotEvents: () => events,
    append(type, data, options) {
      const entry = {
        seq: events.length,
        type,
        data,
        ...(options === undefined ? {} : { surfaceOp: options.surfaceOp }),
      }
      events.push(entry)
      record('session.append', { type, seq: entry.seq, surfaceOp: options?.surfaceOp })
      if (options?.surfaceOp === 'append' && (type === 'user/message' || type === 'assistant/message')) {
        record('visible.message', { type, seq: entry.seq, data })
      }
      return entry
    },
  }

  const ctx = {
    get: () => undefined,
    events: {
      dispatch() {
        return [(_carrier, _name, payload) => {
          frames.push(payload.frame)
          record('stream.frame', payload.frame.type)
        }]
      },
    },
    logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
  }

  const visibleMessages = () => events.filter(
    (entry) => entry.surfaceOp === 'append' && (entry.type === 'user/message' || entry.type === 'assistant/message'),
  )

  return {
    sessionId,
    agent: { id: sessionId, session },
    session,
    ctx,
    binding,
    bindings,
    timeline,
    events,
    frames,
    turnStates,
    todos,
    usages,
    boundaryWrites,
    logs,
    permissionAsks,
    visibleMessages,
    record,
    driverCallbacks: {
      onTodos: (sid, next) => { todos.push({ sid, todos: next }); record('onTodos', next) },
      onUsage: (sid, usage) => { usages.push({ sid, usage }); record('onUsage', usage) },
      onTurnState: (sid, turnState, error) => {
        turnStates.push({ sid, turnState, ...(error === undefined ? {} : { error }) })
        record('onTurnState', { turnState, ...(error === undefined ? {} : { error }) })
      },
    },
    logger: { add: (level, message) => { logs.push({ level, message }); record('log', { level, message }) } },
  }
}

/**
 * Orchestratable fake Paseo adapter + live handle with pause gates and exact
 * operation counters (`sends`, `subscribes`, `releases`, `permissionResponses`).
 */
export function createOrchestratableEngine({
  agentId = 'agent-1',
  pausedGates = [],
  sendReceipt = () => ({ deliveryStatus: 'started', messageId: `msg-${Date.now()}` }),
  switchReceipt = () => ({ agentId, deliveryStatus: 'started', messageId: `sw-${Date.now()}` }),
  collector,
} = {}) {
  const gates = createGateController(pausedGates)
  const subscribers = new Set()
  const sends = []
  const switches = []
  const cancels = []
  const permissionResponses = []
  const configCalls = []
  const trace = []
  let subscribeCount = 0
  let releaseCount = 0
  let openSubscriptions = 0
  let nextSeq = 1
  const record = (kind, payload) => {
    const entry = { index: trace.length, kind, payload }
    trace.push(entry)
    collector?.record?.(`engine.${kind}`, payload)
  }

  const pushFrame = (event) => {
    record('emit', event.type)
    for (const listener of [...subscribers]) listener({ agentId, event })
  }

  const handle = {
    id: agentId,
    timeline: {
      subscribe(listener) {
        subscribeCount += 1
        openSubscriptions += 1
        subscribers.add(listener)
        record('subscribe', { subscribeCount, openSubscriptions })
        let released = false
        const ready = gates.hit('subscribed', { subscribeCount })
        return {
          ready,
          async release() {
            if (released) return
            released = true
            releaseCount += 1
            openSubscriptions = Math.max(0, openSubscriptions - 1)
            subscribers.delete(listener)
            record('release', { releaseCount, openSubscriptions })
          },
        }
      },
    },
  }

  const adapter = {
    ensureHandle: async (id) => {
      record('ensureHandle', id)
      return handle
    },
    createAgent: async (input) => {
      record('createAgent', input)
      return handle
    },
    send: async (id, text, opts) => {
      const call = { id, text, opts, seq: nextSeq++ }
      sends.push(call)
      record('send', call)
      await gates.hit('received', call)
      return await sendReceipt(call, { emit: pushFrame, gates })
    },
    switchProvider: async (id, input) => {
      const call = { id, input, seq: nextSeq++ }
      switches.push(call)
      record('switchProvider', call)
      await gates.hit('received', call)
      return await switchReceipt(call, { emit: pushFrame, gates })
    },
    cancel: async (id) => {
      cancels.push(id)
      record('cancel', id)
    },
    respondToPermission: async (id, requestId, response) => {
      const entry = { id, requestId, response }
      permissionResponses.push(entry)
      record('permission.respond', entry)
    },
    agentControl: async () => undefined,
    applyConfig: async (id, patch, expectedProvider) => {
      const entry = { id, patch, expectedProvider }
      configCalls.push(entry)
      record('applyConfig', entry)
      return null
    },
    uploadFile: async (input) => {
      record('uploadFile', { fileName: input.fileName, bytes: input.bytes.byteLength })
      return {
        id: `upload_${nextSeq++}`,
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.bytes.byteLength,
        path: `/tmp/uploads/${input.fileName}`,
      }
    },
    deleteUpload: async (id) => {
      record('deleteUpload', { id })
    },
  }

  return {
    agentId,
    gates,
    handle,
    adapter,
    sends,
    switches,
    cancels,
    permissionResponses,
    configCalls,
    trace,
    get subscribeCount() { return subscribeCount },
    get releaseCount() { return releaseCount },
    get openSubscriptions() { return openSubscriptions },
    emit: pushFrame,
    async emitWithGate(gate, event) {
      await gates.hit(gate, { eventType: event.type })
      pushFrame(event)
    },
  }
}
