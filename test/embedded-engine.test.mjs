/**
 * Lifecycle & adapter contract for the single in-process embedded Paseo engine
 * (`EmbeddedEngineRuntime` + `PaseoClientAdapter`).
 *
 * Uses a fake `EmbeddedPaseoEngine` so these tests remain fast and hermetic.
 *
 * @module all-agents-in-dsh/test/embedded-engine
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { EmbeddedEngineRuntime, EngineUnavailableError } from '../lib/host/paseo/embedded-engine.js'
import { PaseoClientAdapter, PaseoRpcError } from '../lib/host/paseo/client-adapter.js'

function fakeEngine(overrides = {}) {
  let providerListener
  let disposed = 0
  const calls = []
  const handle = {
    id: 'agent-1',
    timeline: { subscribe: () => ({ ready: Promise.resolve(), release: async () => {} }) },
    current: () => ({ id: 'agent-1', provider: 'claude', status: 'idle', cwd: '/repo' }),
    refresh: async () => ({ agent: { id: 'agent-1' } }),
    setOptions: async (patch) => { calls.push(['setOptions', patch]) },
    respondToPermission: async (input) => { calls.push(['respondToPermission', input]) },
    commands: async () => ({ commands: [{ name: '/help', description: 'Help', argumentHint: '', kind: 'command' }] }),
    queue: {
      list: async () => ({ held: true, items: [{ id: 'q1', seq: 1, text: 'hi', sender: 'user', held: true, state: 'queued' }] }),
      withdraw: async (id) => { calls.push(['withdraw', id]) },
      promote: async (id, behavior) => { calls.push(['promote', id, behavior]) },
    },
    backgroundWork: {
      list: async () => [{ id: 'bg1', kind: 'shell', title: 'dev server' }],
      stop: async (item) => { calls.push(['stopBackground', item]) },
    },
    detach: async () => { calls.push(['detach']) },
    archive: async () => { calls.push(['archive']); return { archivedAt: '2026-01-01T00:00:00Z' } },
  }
  const engine = {
    version: '0.22.3',
    dataDir: '/tmp/aaid-test-engine',
    builtinPluginProviders: ['antigravity-provider', 'muse-provider'],
    zeroInjectionPolicy: {
      paseoToolsEnabled: false,
      mcpInjected: false,
      appendSystemPrompt: '',
      orchestrationSkills: false,
    },
    ready: async () => {},
    providers: async (force) => {
      calls.push(['providers', force])
      return [{ provider: 'claude', label: 'Claude', status: 'ready', enabled: true, models: [], modes: [] }]
    },
    onProvidersChange: (listener) => {
      providerListener = listener
      return () => { providerListener = undefined }
    },
    models: async () => [],
    modes: async () => [],
    controls: async () => ({ controls: [], features: [], options: {} }),
    createAgent: async (input) => { calls.push(['createAgent', input]); return handle },
    getHandle: async (id) => (id === 'agent-1' ? handle : undefined),
    agentSnapshot: async (id) => (id === 'agent-1' ? handle.current() : undefined),
    send: async (id, text, opts) => { calls.push(['send', id, text, opts]); return { messageId: 'm1', deliveryStatus: opts?.activeTurnBehavior === 'queue' ? 'queued' : 'turn_started' } },
    cancel: async (id) => { calls.push(['cancel', id]) },
    applyConfig: async (id, patch, expected) => { calls.push(['applyConfig', id, patch, expected]); return null },
    respondToPermission: async () => {},
    commands: async () => ({ commands: [] }),
    queue: async () => ({ held: false, items: [] }),
    withdrawQueued: async () => {},
    promoteQueued: async () => {},
    background: async () => [],
    stopBackground: async () => {},
    subagents: async (id, opts) => { calls.push(['subagents', id, opts]); return [] },
    archiveProviderSubagents: async () => {},
    unarchiveAgent: async () => {},
    fetchProviderSubagentTimeline: async () => ({ rows: [] }),
    onProviderSubagentUpdate: () => () => {},
    rewind: async (id, messageId, mode) => { calls.push(['rewind', id, messageId, mode]) },
    buildForkContext: async (id, messageId) => { calls.push(['buildForkContext', id, messageId]); return { text: 'summary', itemCount: 2 } },
    switchProvider: async (id, input) => { calls.push(['switchProvider', id, input]); return { agentId: id, messageId: 'm2' } },
    recentProviderSessions: async () => [],
    importProviderSession: async () => undefined,
    uploadFile: async (input) => ({ id: 'f1', fileName: input.fileName, mimeType: input.mimeType, size: input.bytes.byteLength, path: '/tmp/f1' }),
    detachAgent: async () => {},
    archiveAgent: async () => ({ archivedAt: '2026-01-01T00:00:00Z' }),
    dispose: async () => { disposed += 1 },
    ...overrides,
  }
  return {
    engine,
    handle,
    calls,
    emitProviders: (entries) => { providerListener?.(entries) },
    disposedCount: () => disposed,
  }
}

test('EmbeddedEngineRuntime shares one boot across concurrent callers, caches catalog, forwards pushes, and closes cleanly', async () => {
  const fixture = fakeEngine()
  let loads = 0
  const statuses = []
  let providerPushes = 0
  const runtime = new EmbeddedEngineRuntime({
    dataDir: '/tmp/aaid-test-engine',
    loadEngine: async () => {
      loads += 1
      await Promise.resolve()
      return fixture.engine
    },
  })
  runtime.onChange((status) => statuses.push(status))
  runtime.onProvidersChange(() => { providerPushes += 1 })

  const [a, b] = await Promise.all([runtime.ensureReady(), runtime.ensureReady()])
  assert.equal(a, b)
  assert.equal(loads, 1)
  assert.equal(runtime.status().connected, true)
  assert.equal(runtime.status().version, '0.22.3')
  assert.deepEqual(runtime.status().builtinPluginProviders, ['antigravity-provider', 'muse-provider'])

  // First read populates TTL cache; second read skips engine call; force bypasses it.
  const first = await runtime.providers(false)
  const second = await runtime.providers(false)
  assert.equal(first.length, 1)
  assert.equal(second.length, 1)
  assert.equal(fixture.calls.filter(([name]) => name === 'providers').length, 1)
  await runtime.providers(true)
  assert.equal(fixture.calls.filter(([name]) => name === 'providers').length, 2)

  // Provider push updates cache and notifies provider listeners without emitting status churn.
  const statusCountBeforePush = statuses.length
  fixture.emitProviders([{ provider: 'codex', label: 'Codex', status: 'ready', enabled: true, models: [], modes: [] }])
  assert.equal(providerPushes, 1)
  assert.equal(statuses.length, statusCountBeforePush, 'provider push must not emit status change')
  assert.equal((await runtime.providers(false))[0].provider, 'codex')

  // Close is idempotent and subsequent ensureReady fails with DISPOSED.
  await runtime.close()
  await runtime.close()
  assert.equal(fixture.disposedCount(), 1)
  assert.equal(runtime.status().connected, false)
  await assert.rejects(() => runtime.ensureReady(), (error) => error instanceof EngineUnavailableError && error.code === 'DISPOSED')
  assert.ok(statuses.some((s) => s.state === 'connected'))
})

test('EmbeddedEngineRuntime records start failure and allows retry', async () => {
  let attempt = 0
  const fixture = fakeEngine()
  const runtime = new EmbeddedEngineRuntime({
    dataDir: '/tmp/aaid-retry-engine',
    loadEngine: async () => {
      attempt += 1
      if (attempt === 1) throw new Error('sqlite busy')
      return fixture.engine
    },
  })
  await assert.rejects(() => runtime.ensureReady(), (error) => error instanceof EngineUnavailableError && error.code === 'ENGINE_UNAVAILABLE')
  assert.equal(runtime.status().state, 'failed')
  assert.match(runtime.status().error ?? '', /sqlite busy/)

  const engine = await runtime.ensureReady()
  assert.equal(engine, fixture.engine)
  assert.equal(runtime.status().connected, true)
  assert.equal(runtime.status().error, undefined)
  await runtime.close()
})

test('EmbeddedEngineRuntime.close awaits in-flight start and disposes the late engine', async () => {
  let resolveLoad
  const fixture = fakeEngine()
  const runtime = new EmbeddedEngineRuntime({
    dataDir: '/tmp/aaid-race-engine',
    loadEngine: () => new Promise((resolve) => { resolveLoad = () => resolve(fixture.engine) }),
  })
  const startPromise = runtime.ensureReady()
  const closePromise = runtime.close()
  resolveLoad()
  await assert.rejects(() => startPromise, (error) => error instanceof EngineUnavailableError && error.code === 'DISPOSED')
  await closePromise
  assert.equal(fixture.disposedCount(), 1)
  assert.equal(runtime.status().connected, false)
})

test('PaseoClientAdapter evicts cached handles when engine instance changes and classifies post-commit switch errors', async () => {
  const first = fakeEngine()
  const second = fakeEngine({
    getHandle: async () => undefined,
    switchProvider: async () => {
      const err = new Error('turn 1 rejected')
      err.name = 'AgentProviderSwitchStartError'
      throw err
    },
  })
  let current = first.engine
  const adapter = new PaseoClientAdapter({
    engine: {
      ensureReady: async () => current,
      providers: async (force) => current.providers(force),
    },
  })
  const handle = await adapter.resolveHandle('agent-1')
  assert.equal(handle.id, 'agent-1')
  current = second.engine
  await assert.rejects(
    () => adapter.resolveHandle('agent-1'),
    (error) => error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT',
  )
  await assert.rejects(
    () => adapter.switchProvider('agent-1', { provider: 'codex', text: 'hi' }),
    (error) => error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT',
  )

  const committed = fakeEngine({
    switchProvider: async () => {
      const err = new Error('turn 1 rejected')
      err.name = 'AgentProviderSwitchStartError'
      throw err
    },
  })
  const adapter2 = new PaseoClientAdapter({
    engine: {
      ensureReady: async () => committed.engine,
      providers: async (force) => committed.engine.providers(force),
    },
  })
  await assert.rejects(
    () => adapter2.switchProvider('agent-1', { provider: 'codex', text: 'hi' }),
    (error) => error instanceof PaseoRpcError && error.code === 'PROVIDER_SWITCH_START_FAILED',
  )
})

test('PaseoClientAdapter routes calls directly to the embedded engine and classifies unknown agents', async () => {
  const fixture = fakeEngine()
  const runtime = new EmbeddedEngineRuntime({
    dataDir: '/tmp/aaid-adapter-engine',
    loadEngine: async () => fixture.engine,
  })
  const adapter = new PaseoClientAdapter({ engine: runtime })

  await assert.rejects(
    () => adapter.resolveHandle('missing-agent'),
    (error) => error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT',
  )

  const handle = await adapter.createAgent({ agentKind: 'claude', cwd: '/repo', model: 'sonnet' })
  assert.equal(handle.id, 'agent-1')

  const receiptQueued = await adapter.send('agent-1', 'hello', { activeTurnBehavior: 'queue' })
  assert.deepEqual(receiptQueued, { messageId: 'm1', deliveryStatus: 'queued' })
  const receiptStarted = await adapter.send('agent-1', 'world', { activeTurnBehavior: 'steer' })
  assert.deepEqual(receiptStarted, { messageId: 'm1' })

  await adapter.applyConfig('agent-1', { modelId: 'opus', modeId: 'plan' }, 'claude')
  await adapter.rewind('agent-1', 'm1', 'both')
  const fork = await adapter.buildForkContext('agent-1', 'm1')
  assert.deepEqual(fork, { text: 'summary', itemCount: 2 })
  await adapter.subagents('agent-1')
  assert.ok(fixture.calls.some(([name, id, opts]) => name === 'subagents' && id === 'agent-1' && opts?.includeArchived === true))

  await runtime.close()
})

test('EmbeddedEngineRuntime.close awaits in-flight start and disposes the late engine', async () => {
  let resolveLoad
  const fixture = fakeEngine()
  const runtime = new EmbeddedEngineRuntime({
    dataDir: '/tmp/aaid-race-engine',
    loadEngine: () => new Promise((resolve) => { resolveLoad = () => resolve(fixture.engine) }),
  })
  const startPromise = runtime.ensureReady()
  const closePromise = runtime.close()
  resolveLoad()
  await assert.rejects(() => startPromise, (error) => error instanceof EngineUnavailableError && error.code === 'DISPOSED')
  await closePromise
  assert.equal(fixture.disposedCount(), 1)
  assert.equal(runtime.status().connected, false)
})

test('PaseoClientAdapter evicts cached handles when engine instance changes and classifies post-commit switch errors', async () => {
  const first = fakeEngine()
  const second = fakeEngine({
    getHandle: async () => undefined,
    switchProvider: async () => {
      const err = new Error('turn 1 rejected')
      err.name = 'AgentProviderSwitchStartError'
      throw err
    },
  })
  let current = first.engine
  const adapter = new PaseoClientAdapter({
    engine: {
      ensureReady: async () => current,
      providers: async (force) => current.providers(force),
    },
  })
  const handle = await adapter.resolveHandle('agent-1')
  assert.equal(handle.id, 'agent-1')
  current = second.engine
  await assert.rejects(
    () => adapter.resolveHandle('agent-1'),
    (error) => error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT',
  )
  await assert.rejects(
    () => adapter.switchProvider('agent-1', { provider: 'codex', text: 'hi' }),
    (error) => error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT',
  )

  const committed = fakeEngine({
    switchProvider: async () => {
      const err = new Error('turn 1 rejected')
      err.name = 'AgentProviderSwitchStartError'
      throw err
    },
  })
  const adapter2 = new PaseoClientAdapter({
    engine: {
      ensureReady: async () => committed.engine,
      providers: async (force) => committed.engine.providers(force),
    },
  })
  await assert.rejects(
    () => adapter2.switchProvider('agent-1', { provider: 'codex', text: 'hi' }),
    (error) => error instanceof PaseoRpcError && error.code === 'PROVIDER_SWITCH_START_FAILED',
  )
})
