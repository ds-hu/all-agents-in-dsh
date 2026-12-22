/**
 * Router commands that only the wire calls: draft picks, the opt-in provider
 * handoff and native fork composition. These never open a daemon; the fake
 * host records the writes and timeline edges the wire contract promises.
 *
 * @module all-agents-in-dsh/test/rpc-router
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { AaidRpcRouter } from '../lib/host/rpc-router.js'

/** One durable binding fixture. */
function binding(overrides = {}) {
  return {
    hostId: 'default', paseoAgentId: 'agent-1', agentKind: 'codex', modelId: 'gpt-5',
    modeId: null, thinkingOptionId: null, options: {}, locked: false, subagents: {},
    turnBoundaries: [{ dshTurn: 2, turnEndSeq: 42, paseoMessageId: 'msg-2' }],
    lastTodos: null, updatedAt: 1, ...overrides,
  }
}

/** A host double exposing exactly the router's port. */
function hostWith(current, extras = {}) {
  const patches = []
  const upserts = []
  const views = { s: { sessionId: 's', bindingState: 'bound' } }
  const bindings = {
    get: (id) => (id === 's' ? current : undefined),
    patch: async (id, patch) => { patches.push([id, patch]); Object.assign(current, patch) },
    upsert: async (id, value) => { upserts.push([id, value]) },
    rememberPicked: async () => undefined,
    removeSubagent: async () => undefined,
    lastPicked: () => null,
  }
  const host = {
    bindings,
    paseoCatalog: {
      agent: (id) => extras.providers?.[id],
      snapshot: () => ({ providers: [] }),
    },
    paseo: {},
    settings: { state: { allowMidChatProviderSwitch: true } },
    log: { add: () => undefined, entriesList: () => [] },
    ctx: { get: (name) => extras.ports?.[name] },
    isDriving: () => false,
    getSession: (id) => views[id],
    onBindingChange: () => undefined,
  }
  return { router: new AaidRpcRouter(host), host, patches, upserts }
}

test('an unbound provider pick writes directly and clears any handoff', async () => {
  const current = binding({ paseoAgentId: null, turnBoundaries: [] })
  const { router, patches } = hostWith(current, {
    providers: { claude: { id: 'claude', enabled: true, status: 'ready', models: [{ id: 'sonnet' }], modes: [], defaultModeId: null } },
  })
  const reply = await router.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'claude' })
  assert.equal(reply.session.sessionId, 's')
  assert.equal(patches.at(-1)[1].agentKind, 'claude')
  assert.equal(patches.at(-1)[1].modelId, 'sonnet')
  assert.equal(patches.at(-1)[1].pendingSwitch, null)
})

test('a bound provider pick stages a handoff instead of switching a hidden turn', async () => {
  const current = binding()
  const { router, patches } = hostWith(current, {
    providers: { claude: { id: 'claude', enabled: true, status: 'ready', models: [{ id: 'sonnet', defaultThinkingOptionId: 'high' }], modes: [{ id: 'plan' }], defaultModeId: 'plan' } },
  })
  await router.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'claude', modelId: 'sonnet' })
  assert.deepEqual(patches.at(-1)[1], {
    pendingSwitch: { providerId: 'claude', modelId: 'sonnet', modeId: 'plan', thinkingOptionId: 'high' },
  })
  assert.equal(current.agentKind, 'codex')
})

test('fork composes a native child at the boundary and seeds the next prompt', async () => {
  const current = binding()
  let forked = null
  let created = null
  const ports = {
    sessionQuery: {
      observeSession: async () => ({
        header: { cwd: '/workspace' },
        data: { fork: async (childId, options) => { forked = { childId, options }; return { id: childId } } },
      }),
    },
    agents: { createFromData: async (data, options) => { created = { data, options } } },
    agentPresets: { resolve: async () => ({ id: 'aaid' }), mount: async () => undefined },
  }
  const { router, upserts } = hostWith(current, { ports })
  const reply = await router.dispatch({ action: 'fork.context', sessionId: 's', turn: 2 })
  assert.match(reply.sessionId, /^session-/)
  assert.equal(forked.options.at, 42)
  assert.equal(forked.options.meta.parentSession, 's')
  assert.equal(forked.options.meta.agentPreset, 'aaid')
  assert.equal(forked.options.meta.cwd, '/workspace')
  assert.equal(created.options.mode, 'create')
  assert.equal(upserts.at(-1)[1].paseoAgentId, null)
  assert.equal(upserts.at(-1)[1].pendingSwitch, null)
  assert.deepEqual(upserts.at(-1)[1].turnBoundaries, [])
})
