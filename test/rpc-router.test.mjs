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

/** Default fake Paseo port for router tests. */
function hostPaseo(extras) {
  return extras.paseo ?? {}
}

/** A host double exposing exactly the router's port. */
function hostWith(current, extras = {}) {
  const patches = []
  const upserts = []
  const remembered = []
  const byProvider = { ...(extras.lastPickedByProvider ?? {}) }
  const views = extras.views ?? { s: { sessionId: 's', bindingState: 'bound' } }
  const bindings = {
    get: (id) => (id === 's' ? current : undefined),
    list: () => ({ ...(extras.otherBindings ?? {}), ...(current === undefined ? {} : { s: current }) }),
    patch: async (id, patch) => { patches.push([id, patch]); Object.assign(current, patch) },
    upsert: async (id, value) => { upserts.push([id, value]) },
    rememberPicked: async (value) => { remembered.push(value) },
    removeSubagent: async () => undefined,
    lastPicked: () => extras.lastPicked ?? null,
    lastPickedFor: (id) => byProvider[id] ?? null,
    lastPickedMap: () => ({ ...byProvider }),
  }
  const providerList = Object.values(extras.providers ?? {})
  const host = {
    bindings,
    paseoCatalog: {
      agent: (id) => extras.providers?.[id],
      snapshot: () => ({
        providers: providerList,
        offeredKinds: extras.offeredKinds ?? providerList.map((p) => p.kind ?? p.id),
      }),
    },
    readDeps: extras.readDeps ?? { paseo: hostPaseo(extras), bindings, log: { add: () => undefined } },
    paseo: hostPaseo(extras),
    settings: { state: { allowMidChatProviderSwitch: true, defaultAgent: extras.defaultAgent, defaultModes: extras.defaultModes } },
    log: { add: () => undefined, entriesList: () => [] },
    ctx: { get: (name) => extras.ports?.[name] },
    isDriving: extras.isDriving ?? (() => false),
    getSession: (id) => views[id],
    onBindingChange: () => undefined,
  }
  return { router: new AaidRpcRouter(host), host, patches, upserts, remembered }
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
    providers: { claude: { id: 'claude', enabled: true, status: 'ready', models: [{ id: 'sonnet', thinkingOptions: [{ id: 'high', name: 'High' }], defaultThinkingOptionId: 'high' }], modes: [{ id: 'plan' }], defaultModeId: 'plan' } },
  })
  await router.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'claude', modelId: 'sonnet' })
  assert.deepEqual(patches.at(-1)[1], {
    pendingSwitch: { providerId: 'claude', modelId: 'sonnet', modeId: 'plan', thinkingOptionId: 'high' },
  })
  assert.equal(current.agentKind, 'codex')
})

test('fork composes a native child at the boundary and stores structured pendingForkContext without plaintext seedPrompt', async () => {
  const current = binding({ options: { legacy: true }, subagents: { sub1: 'c1' }, lastTodos: [{ content: 'old', status: 'pending' }] })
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
  const { router, upserts } = hostWith(current, {
    ports,
    paseo: { buildForkContext: async () => ({ text: 'history A+B', itemCount: 2 }) },
  })
  const reply = await router.dispatch({ action: 'fork.context', sessionId: 's', turn: 2 })
  assert.match(reply.sessionId, /^session-/)
  assert.equal(forked.options.at, 42)
  assert.equal(forked.options.meta.parentSession, 's')
  assert.equal(forked.options.meta.agentPreset, 'aaid')
  assert.equal(forked.options.meta.cwd, '/workspace')
  assert.equal(created.options.mode, 'create')
  const child = upserts.at(-1)[1]
  assert.equal(child.paseoAgentId, null)
  assert.equal(child.pendingSwitch, null)
  assert.equal(child.seedPrompt, null, 'persistent plaintext seedPrompt must not be written')
  assert.deepEqual(child.options, {})
  assert.deepEqual(child.subagents, {})
  assert.equal(child.lastTodos, null)
  assert.equal(child.bindingGeneration, 0)
  assert.deepEqual(child.turnBoundaries, [])
  assert.equal(child.pendingForkContext.sourceSessionId, 's')
  assert.equal(child.pendingForkContext.sourceAgentId, 'agent-1')
  assert.equal(child.pendingForkContext.sourceMessageId, 'msg-2')
  assert.equal(child.pendingForkContext.itemCount, 2)
  assert.equal(child.pendingForkContext.confirmed, true)
})

test('PR 15: fork failure never leaves an empty child session and switchProvider supports explicit cancel', async () => {
  let observeCalls = 0
  let createCalls = 0
  const { router } = hostWith(binding(), {
    ports: {
      sessionQuery: { observeSession: async () => { observeCalls += 1; return {} } },
      agents: { createFromData: async () => { createCalls += 1 } },
    },
    paseo: { buildForkContext: async () => { throw new Error('source unreadable') } },
  })
  const reply = await router.dispatch({ action: 'fork.context', sessionId: 's', turn: 2 })
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'CONFLICT')
  assert.equal(observeCalls, 0)
  assert.equal(createCalls, 0)

  const cur = binding({ pendingSwitch: { providerId: 'claude', modelId: 'sonnet', modeId: null, thinkingOptionId: null } })
  const { router: cancelRouter } = hostWith(cur)
  const cancelled = await cancelRouter.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'claude', cancel: true })
  assert.equal(cancelled.ok, undefined)
  assert.equal(cur.pendingSwitch, null)
})

test('unbound session.get inherits remembered provider/model/thinking read-only without persisting', async () => {
  const codexProvider = {
    kind: 'codex',
    id: 'codex',
    enabled: true,
    status: 'ready',
    models: [
      { id: 'gpt-5', name: 'GPT-5', isDefault: true, thinkingOptions: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultThinkingOptionId: 'low' },
    ],
    modes: [{ id: 'default', label: 'Default' }],
    defaultModeId: 'default',
  }
  const { router, upserts } = hostWith(undefined, {
    providers: { codex: codexProvider },
    lastPicked: { agentKind: 'codex', modelId: 'gpt-5', modeId: 'default', thinkingOptionId: 'high' },
    lastPickedByProvider: {
      codex: { modelId: 'gpt-5', modeId: 'default', thinkingOptionId: 'high', thinkingByModel: { 'gpt-5': 'high' } },
    },
  })
  const reply = await router.dispatch({ action: 'session.get', sessionId: 'blank' })
  assert.equal(upserts.length, 0)
  assert.equal(reply.session.draft.providerId, 'codex')
  assert.equal(reply.session.currentModel, 'gpt-5')
  assert.equal(reply.session.currentThinkingOptionId, 'high')
  assert.deepEqual(reply.session.thinkingOptions, [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }])
})

test('applyDraftPicks does not leak model or thinking across providers and restores target memory', async () => {
  const current = binding({ paseoAgentId: null, agentKind: 'claude', modelId: 'opus-4', modeId: 'plan', thinkingOptionId: 'max' })
  const codexProvider = {
    kind: 'codex',
    id: 'codex',
    enabled: true,
    status: 'ready',
    models: [
      { id: 'gpt-5', name: 'GPT-5', isDefault: true, thinkingOptions: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultThinkingOptionId: 'low' },
    ],
    modes: [{ id: 'auto', label: 'Auto' }],
    defaultModeId: 'auto',
  }
  const { router, upserts } = hostWith(current, {
    providers: { codex: codexProvider },
    lastPickedByProvider: {
      codex: { modelId: 'gpt-5', modeId: 'auto', thinkingOptionId: 'high', thinkingByModel: { 'gpt-5': 'high' } },
    },
  })
  await router.dispatch({ action: 'session.draftPicks', sessionId: 's', picks: { providerId: 'codex' } })
  assert.equal(upserts.at(-1)[1].agentKind, 'codex')
  assert.equal(upserts.at(-1)[1].modelId, 'gpt-5')
  assert.equal(upserts.at(-1)[1].modeId, 'auto')
  assert.equal(upserts.at(-1)[1].thinkingOptionId, 'high')
})

test('switchProvider restores target provider remembered model and thinking when omitted', async () => {
  const current = binding()
  const claudeProvider = {
    kind: 'claude',
    id: 'claude',
    enabled: true,
    status: 'ready',
    models: [
      { id: 'haiku', name: 'Haiku' },
      { id: 'opus-4', name: 'Opus 4', thinkingOptions: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultThinkingOptionId: 'low' },
    ],
    modes: [{ id: 'plan', label: 'Plan' }],
    defaultModeId: 'plan',
  }
  const { router, patches } = hostWith(current, {
    providers: { claude: claudeProvider },
    lastPickedByProvider: {
      claude: { modelId: 'opus-4', modeId: 'plan', thinkingOptionId: 'high', thinkingByModel: { 'opus-4': 'high' } },
    },
  })
  await router.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'claude' })
  assert.deepEqual(patches.at(-1)[1], {
    pendingSwitch: { providerId: 'claude', modelId: 'opus-4', modeId: 'plan', thinkingOptionId: 'high' },
  })
})

test('background.get and background.stop strip wire/stopToken, and session.get hydrates active background items', async () => {
  const current = binding()
  const wireItem = {
    id: 'bg-1',
    title: 'sleep 30',
    kind: 'shell',
    status: 'running',
    command: 'sleep 30',
    startedAt: '2026-12-24T12:00:00.000Z',
    canStop: true,
    wire: { id: 'bg-1', stopToken: 'secret-tok' },
  }
  const stopped = []
  let active = [wireItem]
  const paseo = {
    background: async () => active,
    stopBackground: async (_agentId, item) => { stopped.push(item); active = [] },
  }
  const { router } = hostWith(current, { paseo })

  const sessionReply = await router.dispatch({ action: 'session.get', sessionId: 's' })
  assert.equal(sessionReply.session.background.length, 1)
  assert.equal('wire' in sessionReply.session.background[0], false)
  assert.equal(sessionReply.session.background[0].startedAt, '2026-12-24T12:00:00.000Z')
  assert.equal(sessionReply.session.background[0].canStop, true)

  const getReply = await router.dispatch({ action: 'background.get', sessionId: 's' })
  assert.deepEqual(getReply.background, [{
    id: 'bg-1',
    title: 'sleep 30',
    status: 'running',
    kind: 'shell',
    command: 'sleep 30',
    startedAt: '2026-12-24T12:00:00.000Z',
    canStop: true,
  }])

  const stopReply = await router.dispatch({ action: 'background.stop', sessionId: 's', backgroundItemId: 'bg-1' })
  assert.equal(stopped.length, 1)
  assert.equal(stopped[0].wire.stopToken, 'secret-tok')
  assert.deepEqual(stopReply.background, [])
})

test('commands.get serves cached draftCommands for unbound sessions and preserves kind', async () => {
  const current = binding({ paseoAgentId: null, agentKind: 'codex', modelId: 'gpt-5', modeId: 'default' })
  let calls = 0
  const paseo = {
    draftCommands: async () => {
      calls += 1
      return {
        commands: [
          { name: 'review', description: 'Review diff', argumentHint: '<path>', kind: 'command' },
          { name: 'skill:release-notes', description: 'Notes', argumentHint: '', kind: 'skill' },
        ],
      }
    },
  }
  const readDeps = {
    paseo,
    bindings: { get: (id) => (id === 's' ? current : undefined) },
    log: { add: () => undefined },
    draftCommandTarget: () => ({ provider: 'codex', cwd: '/workspace', model: 'gpt-5', modeId: 'default' }),
  }
  const { router } = hostWith(current, { paseo, readDeps })
  const first = await router.dispatch({ action: 'commands.get', sessionId: 's' })
  const second = await router.dispatch({ action: 'commands.get', sessionId: 's' })
  assert.equal(calls, 1, 'second draft lookup should hit the 30s TTL cache')
  assert.equal(first.status, 'ready')
  assert.deepEqual(first.commands, second.commands)
  assert.deepEqual(first.commands.map((c) => [c.name, c.kind]), [
    ['review', 'command'],
    ['skill:release-notes', 'skill'],
  ])
})

test('R5: switchProvider is rejected when allowMidChatProviderSwitch is false and clears stale pendingSwitch', async () => {
  const current = binding({
    pendingSwitch: { providerId: 'claude', modelId: 'sonnet', modeId: null, thinkingOptionId: null },
  })
  const { router, host, patches } = hostWith(current, {
    providers: { claude: { id: 'claude', enabled: true, status: 'ready', models: [{ id: 'sonnet' }], modes: [], defaultModeId: null } },
  })
  host.settings.state.allowMidChatProviderSwitch = false
  const reply = await router.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'claude' })
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'FORBIDDEN')
  assert.equal(current.pendingSwitch, null)
  assert.equal(current.agentKind, 'codex')
  assert.deepEqual(patches.at(-1)[1], { pendingSwitch: null })
})

test('R5: draftPicks is rejected on an already-bound session without mutating binding', async () => {
  const current = binding({ paseoAgentId: 'agent-live', agentKind: 'codex', modelId: 'gpt-5' })
  const { router, upserts } = hostWith(current, {
    providers: { claude: { id: 'claude', enabled: true, status: 'ready', models: [{ id: 'sonnet' }], modes: [] } },
  })
  const reply = await router.dispatch({
    action: 'session.draftPicks',
    sessionId: 's',
    picks: { providerId: 'claude', modelId: 'sonnet', cwd: '/evil' },
  })
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'CONFLICT')
  assert.equal(upserts.length, 0)
  assert.equal(current.agentKind, 'codex')
})

test('native preset and mirrored subagent sessions reject writes with zero engine calls', async () => {
  let engineCalls = 0
  const paseo = {
    applyConfig: async () => { engineCalls += 1 },
    archiveProviderSubagents: async () => { engineCalls += 1 },
    unarchiveAgent: async () => { engineCalls += 1 },
    subagents: async () => [{ id: 'owned-sub' }],
  }
  const current = binding({ subagents: { 'owned-sub': 'child-1' } })
  const { router } = hostWith(current, {
    paseo,
    ports: {
      agents: {
        get: (id) => (id === 's' ? { ctx: {}, session: { header: { agentPreset: 'standard', origin: 'user' } } } : undefined),
      },
      agentPresets: { composedPreset: () => 'standard', presetForSession: () => 'standard' },
    },
  })
  const r1 = await router.dispatch({ action: 'session.setModel', sessionId: 's', modelId: 'gpt-6' })
  assert.equal(r1.ok, false)
  assert.equal(r1.code, 'FORBIDDEN')
  assert.equal(engineCalls, 0)

  const { router: subRouter } = hostWith(current, {
    paseo,
    ports: {
      agents: {
        get: (id) => (id === 's' ? { ctx: {}, session: { header: { agentPreset: 'aaid', origin: 'subagent' } } } : undefined),
      },
      agentPresets: { composedPreset: () => 'aaid', presetForSession: () => 'aaid' },
    },
  })
  const r2 = await subRouter.dispatch({ action: 'session.setModel', sessionId: 's', modelId: 'gpt-6' })
  assert.equal(r2.ok, false)
  assert.equal(r2.code, 'FORBIDDEN')
  assert.equal(engineCalls, 0)

  // Foreign subagent id on AAID session must be rejected before calling engine.
  const { router: aaidRouter } = hostWith(current, {
    paseo,
    ports: {
      agents: {
        get: (id) => (id === 's' ? { ctx: {}, session: { header: { agentPreset: 'aaid', origin: 'user' } } } : undefined),
      },
      agentPresets: { composedPreset: () => 'aaid', presetForSession: () => 'aaid' },
    },
  })
  const r3 = await aaidRouter.dispatch({ action: 'subagents.archive', sessionId: 's', subagentId: 'foreign-sub' })
  assert.equal(r3.ok, false)
  assert.equal(r3.code, 'FORBIDDEN')
  assert.equal(engineCalls, 0)
  const r4 = await aaidRouter.dispatch({ action: 'subagents.unarchive', sessionId: 's', subagentId: 'foreign-sub' })
  assert.equal(r4.ok, false)
  assert.equal(r4.code, 'FORBIDDEN')
  assert.equal(engineCalls, 0)
})

test('concurrent setModel and switchProvider only commit matching revision', async () => {
  const current = binding({ revision: 1 })
  let releaseConfig
  const configWait = new Promise((resolve) => { releaseConfig = resolve })
  const { router } = hostWith(current, {
    paseo: {
      applyConfig: async () => { await configWait },
      queue: async () => ({ items: [], held: false }),
    },
    providers: { claude: { id: 'claude', enabled: true, status: 'ready', models: [{ id: 'sonnet' }], modes: [] } },
  })
  const modelPromise = router.dispatch({ action: 'session.setModel', sessionId: 's', modelId: 'gpt-6' })
  await new Promise((resolve) => setImmediate(resolve))
  const switchReply = await router.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'claude' })
  assert.equal(switchReply.ok, undefined)
  // Simulate BindingStore revision bump from switchProvider.
  current.revision = 2
  releaseConfig()
  const modelReply = await modelPromise
  assert.equal(modelReply.ok, false)
  assert.equal(modelReply.code, 'CONFLICT')
  assert.equal(current.modelId, 'gpt-5', 'stale setModel must not overwrite revision 2')
})

test('PR 07: queue withdraw/promote check live queue and never auto-upgrade steer to interrupt', async () => {
  const current = binding()
  let items = [
    { id: 'B', seq: 1, text: 'msg-B', sender: 'user', held: false, state: 'queued' },
    { id: 'C', seq: 2, text: 'msg-C', sender: 'user', held: false, state: 'queued' },
  ]
  const promoted = []
  const withdrawn = []
  const paseo = {
    queue: async () => ({ held: false, items }),
    agentControl: async () => ({ capabilities: { supportsActiveTurnSteering: false } }),
    withdrawQueued: async (_agentId, id) => {
      withdrawn.push(id)
      items = items.filter((row) => row.id !== id)
    },
    promoteQueued: async (_agentId, id, behavior) => {
      promoted.push({ id, behavior })
    },
  }
  const { router } = hostWith(current, { paseo })

  // Withdraw B succeeds once; a second/late request for B is rejected as Conflict.
  const w1 = await router.dispatch({ action: 'queue.withdraw', sessionId: 's', queueItemId: 'B' })
  assert.deepEqual(w1.queue.map((r) => r.id), ['C'])
  const w2 = await router.dispatch({ action: 'queue.withdraw', sessionId: 's', queueItemId: 'B' })
  assert.equal(w2.ok, false)
  assert.equal(w2.code, 'CONFLICT')

  // Promoting C with steer when provider lacks steering must REJECT instead of auto-interrupting.
  const pSteer = await router.dispatch({ action: 'queue.promote', sessionId: 's', queueItemId: 'C', behavior: 'steer' })
  assert.equal(pSteer.ok, false)
  assert.equal(pSteer.code, 'CONFLICT')
  assert.equal(promoted.length, 0)

  // Explicit interrupt succeeds when requested by the caller.
  const pInterrupt = await router.dispatch({ action: 'queue.promote', sessionId: 's', queueItemId: 'C', behavior: 'interrupt' })
  assert.equal(pInterrupt.ok, undefined)
  assert.deepEqual(promoted, [{ id: 'C', behavior: 'interrupt' }])
  assert.deepEqual(withdrawn, ['B'])
})

test('PR 10: priority order, forbidden cwd option, thinking re-resolve on model switch, and partial applyConfig reconciliation', async () => {
  const codexProvider = {
    kind: 'codex', id: 'codex', enabled: true, status: 'ready',
    models: [
      { id: 'gpt-5', name: 'GPT-5', thinkingOptions: [{ id: 'high', name: 'High' }], defaultThinkingOptionId: 'high' },
      { id: 'gpt-mini', name: 'GPT-mini', thinkingOptions: [{ id: 'low', name: 'Low' }], defaultThinkingOptionId: 'low' },
    ],
    modes: [{ id: 'default', label: 'Default' }], defaultModeId: 'default',
  }
  const disabledProvider = {
    kind: 'disabled-agent', id: 'disabled-agent', enabled: false, status: 'ready',
    models: [{ id: 'm1', name: 'M1' }], modes: [],
  }
  // Global lastPicked wins over defaultAgent only when offered; disabled provider is never restored.
  const { router: blankRouter } = hostWith(undefined, {
    providers: { codex: codexProvider, 'disabled-agent': disabledProvider },
    offeredKinds: ['codex'],
    lastPicked: { agentKind: 'disabled-agent', modelId: 'm1', modeId: null, thinkingOptionId: null },
    defaultAgent: 'codex',
  })
  const blankView = await blankRouter.dispatch({ action: 'session.get', sessionId: 'blank' })
  assert.equal(blankView.session.draft.providerId, 'codex', 'disabled lastPicked must fall back to offered defaultAgent')

  // Forbidden cwd option rejected.
  const current = binding({ thinkingOptionId: 'high', options: { keep: false, empty: '', explicitNull: null } })
  let liveSnapshot = { model: 'gpt-mini', currentModeId: 'default', thinkingOptionId: 'low', options: { keep: false, empty: '' } }
  let failPartial = false
  const { router } = hostWith(current, {
    providers: { codex: codexProvider },
    paseo: {
      applyConfig: async () => {
        if (failPartial) throw new Error('Failed setting modeId after applying [modelId]: mode denied')
      },
      agentControl: async () => liveSnapshot,
    },
  })
  const badOpt = await router.dispatch({ action: 'session.setOption', sessionId: 's', controlId: 'cwd', value: '/etc' })
  assert.equal(badOpt.ok, false)
  assert.equal(badOpt.code, 'FORBIDDEN')

  // Switching model re-resolves stale thinkingOptionId (`high` -> `low`).
  await router.dispatch({ action: 'session.setModel', sessionId: 's', modelId: 'gpt-mini' })
  assert.equal(current.modelId, 'gpt-mini')
  assert.equal(current.thinkingOptionId, 'low')

  // Partial applyConfig failure reconciles binding from live core state instead of pre-failure snapshot.
  current.modelId = 'gpt-5'
  current.thinkingOptionId = 'high'
  failPartial = true
  const partialReply = await router.dispatch({ action: 'session.setMode', sessionId: 's', modeId: 'plan' })
  assert.equal(partialReply.ok, false)
  assert.equal(current.modelId, 'gpt-mini', 'binding must reflect live model that succeeded before modeId failed')
  assert.equal(current.thinkingOptionId, 'low')
})

test('PR 13: import.recent filters by cwd and paginates without preview body', async () => {
  const entries = [
    { providerId: 'codex', providerLabel: 'Codex', providerSessionId: 'p1', cwd: '/repo-a', title: 'A1', firstPromptPreview: 'secret-1', lastPromptPreview: 'secret-2', lastActivityAt: '2026-12-20T00:00:00.000Z' },
    { providerId: 'codex', providerLabel: 'Codex', providerSessionId: 'p2', cwd: '/repo-b', title: 'B1', firstPromptPreview: 'secret-3', lastActivityAt: '2026-12-21T00:00:00.000Z' },
    { providerId: 'codex', providerLabel: 'Codex', providerSessionId: 'p3', cwd: '/repo-a', title: 'A2', lastPromptPreview: 'secret-4', lastActivityAt: '2026-12-22T00:00:00.000Z' },
  ]
  const { router } = hostWith(undefined, {
    ports: { agents: { get: () => ({ session: { header: { cwd: '/repo-a', agentPreset: 'aaid' } } }) } },
    offeredKinds: ['codex'],
    paseo: { recentProviderSessions: async () => entries },
  })
  const reply = await router.dispatch({ action: 'import.recent', sessionId: 's', providerId: 'codex', cwd: '/repo-b', offset: 1, limit: 1 })
  assert.equal(reply.sessions.length, 1)
  assert.equal(reply.sessions[0].providerSessionId, 'p3')
  assert.equal('firstPromptPreview' in reply.sessions[0], false)
  assert.equal('lastPromptPreview' in reply.sessions[0], false)
})

test('PR 13: import.apply validates ownership, workspace, dedupe, atomic upsert, history visibility, and detach rollback', async () => {
  const entries = [
    { providerId: 'codex', providerLabel: 'Codex', providerSessionId: 'ext-1', cwd: '/ws-a', title: 'Chat 1', lastActivityAt: '2026-12-22T00:00:00.000Z' },
    { providerId: 'codex', providerLabel: 'Codex', providerSessionId: 'ext-other', cwd: '/ws-b', title: 'Other WS', lastActivityAt: '2026-12-22T00:00:00.000Z' },
  ]
  const livePorts = {
    agents: { get: (id) => (id === 's' ? { ctx: {}, session: { header: { agentPreset: 'aaid', origin: 'user', cwd: '/ws-a' } } } : undefined) },
    agentPresets: { composedPreset: () => 'aaid', presetForSession: () => 'aaid' },
  }

  // Already bound session rejects import.
  let importCalls = 0
  const { router: boundRouter } = hostWith(binding({ paseoAgentId: 'live-1' }), {
    ports: livePorts, offeredKinds: ['codex'],
    paseo: {
      recentProviderSessions: async () => entries,
      importProviderSession: async () => { importCalls += 1; return 'new-1' },
    },
  })
  const rBound = await boundRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'ext-1' })
  assert.equal(rBound.ok, false)
  assert.equal(rBound.code, 'CONFLICT')
  assert.equal(importCalls, 0)

  // Already bound in another session dedupes without double-import.
  const { router: dedupeRouter } = hostWith(binding({ paseoAgentId: null }), {
    ports: livePorts, offeredKinds: ['codex'],
    otherBindings: { other: binding({ paseoAgentId: 'agent-other', importedFrom: { providerId: 'codex', providerSessionId: 'ext-1' } }) },
    paseo: {
      recentProviderSessions: async () => entries,
      importProviderSession: async () => { importCalls += 1; return 'new-2' },
    },
  })
  const rDup = await dedupeRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'ext-1' })
  assert.equal(rDup.ok, false)
  assert.equal(rDup.code, 'CONFLICT')
  assert.match(rDup.error, /other/)
  assert.equal(importCalls, 0)

  // Cross-workspace and missing candidates rejected before import.
  const { router: wsRouter } = hostWith(binding({ paseoAgentId: null }), {
    ports: livePorts, offeredKinds: ['codex'],
    paseo: {
      recentProviderSessions: async () => entries,
      importProviderSession: async () => { importCalls += 1; return 'new-3' },
    },
  })
  const rWs = await wsRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'ext-other' })
  assert.equal(rWs.ok, false)
  assert.equal(rWs.code, 'FORBIDDEN')
  const rMissing = await wsRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'nope' })
  assert.equal(rMissing.ok, false)
  assert.equal(rMissing.code, 'BAD_REQUEST')
  assert.equal(importCalls, 0)

  // Atomic single upsert + history unavailable notice (zero send/tool side effects).
  let sendCalls = 0
  let receivedCwd
  const current = binding({ paseoAgentId: null, options: { old: true } })
  const { router: okRouter, patches, upserts } = hostWith(current, {
    ports: livePorts, offeredKinds: ['codex'],
    paseo: {
      recentProviderSessions: async () => entries,
      importProviderSession: async (_p, _id, cwd) => { importCalls += 1; receivedCwd = cwd; return 'imported-1' },
      agentControl: async () => ({ model: 'gpt-5', currentModeId: 'default', thinkingOptionId: 'low', options: {} }),
      timelineRows: async () => { throw new Error('history locked') },
      send: async () => { sendCalls += 1 },
    },
  })
  const rOk = await okRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'ext-1' })
  assert.equal(rOk.ok, undefined)
  assert.equal(receivedCwd, '/ws-a')
  assert.equal(patches.length, 0, 'import must commit in one upsert instead of multi-step patch')
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0][1].paseoAgentId, 'imported-1')
  assert.deepEqual(upserts[0][1].importedFrom, { providerId: 'codex', providerSessionId: 'ext-1' })
  assert.equal(rOk.historyVisible, false)
  assert.equal(rOk.notice, '已连接，早期内容不可见')
  assert.equal(sendCalls, 0)

  // Binding upsert failure detaches temp handle without archiving/deleting vendor history.
  let detached = null
  let archived = 0
  const { router: failRouter, host: failHost } = hostWith(binding({ paseoAgentId: null }), {
    ports: livePorts, offeredKinds: ['codex'],
    paseo: {
      recentProviderSessions: async () => entries,
      importProviderSession: async () => 'temp-agent',
      detachAgent: async (id) => { detached = id },
      archiveAgent: async () => { archived += 1 },
    },
  })
  failHost.bindings.upsert = async () => { throw new Error('disk full') }
  const rFail = await failRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'ext-1' })
  assert.equal(rFail.ok, false)
  assert.equal(detached, 'temp-agent')
  assert.equal(archived, 0, 'rollback must never archive/destroy vendor session history')

  // Concurrent double-click import for the same external session rejects the second call.
  let releaseImport
  const importGate = new Promise((resolve) => { releaseImport = resolve })
  const { router: raceRouter } = hostWith(binding({ paseoAgentId: null }), {
    ports: livePorts, offeredKinds: ['codex'],
    paseo: {
      recentProviderSessions: async () => entries,
      importProviderSession: async () => { await importGate; return 'race-agent' },
    },
  })
  const p1 = raceRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'ext-1' })
  await new Promise((resolve) => setImmediate(resolve))
  const p2 = await raceRouter.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'ext-1' })
  assert.equal(p2.ok, false)
  assert.equal(p2.code, 'CONFLICT')
  releaseImport()
  const r1 = await p1
  assert.equal(r1.ok, undefined)
})

test('PR 14: rewind enforces exact per-scope capabilities, blocks conflicts, preserves conversation on files-only, and freezes on persist failure', async () => {
  const fullCaps = { supportsRewindConversation: true, supportsRewindFiles: true, supportsRewindBoth: true }
  const makeCurrent = () => binding({
    revision: 3,
    turnBoundaries: [
      { dshTurn: 1, turnEndSeq: 10, paseoMessageId: 'msg-1', boundaryCursor: 'msg-1' },
      { dshTurn: 2, turnEndSeq: 20, paseoMessageId: 'msg-2', boundaryCursor: 'msg-2' },
      { dshTurn: 3, turnEndSeq: 30, paseoMessageId: 'msg-3', boundaryCursor: 'msg-3' },
    ],
    lastTodos: [{ content: 'step C', status: 'pending' }],
    lastSettledTurnId: 'turn-3',
    lastSettledAgentId: 'agent-1',
    rewoundToTurn: null,
  })

  // Missing capabilities reject rewind.
  let rewindCalls = 0
  const { router: noCapsRouter } = hostWith(makeCurrent(), {
    providers: { codex: { id: 'codex', enabled: true, status: 'ready', models: [], modes: [] } },
    paseo: { rewind: async () => { rewindCalls += 1 } },
  })
  const rNoCaps = await noCapsRouter.dispatch({ action: 'rewind.apply', sessionId: 's', turn: 2, scope: 'conversation' })
  assert.equal(rNoCaps.ok, false)
  assert.equal(rNoCaps.code, 'CONFLICT')
  assert.equal(rewindCalls, 0)

  // conv && files without both must reject `both`.
  const { router: fakeBothRouter } = hostWith(makeCurrent(), {
    providers: {
      codex: {
        id: 'codex', enabled: true, status: 'ready', models: [], modes: [],
        capabilities: { supportsRewindConversation: true, supportsRewindFiles: true, supportsRewindBoth: false },
      },
    },
    paseo: { rewind: async () => { rewindCalls += 1 } },
  })
  const rFakeBoth = await fakeBothRouter.dispatch({ action: 'rewind.apply', sessionId: 's', turn: 2, scope: 'both' })
  assert.equal(rFakeBoth.ok, false)
  assert.equal(rFakeBoth.code, 'CONFLICT')
  assert.equal(rewindCalls, 0)

  // Conflicts block rewind: active drive, pending switch, pending permission, queued item, running background task.
  for (const [label, opts] of [
    ['driving', { isDriving: () => true }],
    ['pendingSwitch', { bindingPatch: { pendingSwitch: { providerId: 'claude', modelId: null, modeId: null, thinkingOptionId: null } } }],
    ['pendingPermission', { paseo: { pendingPermissions: async () => [{ id: 'perm-1' }] } }],
    ['queued', { paseo: { queue: async () => ({ held: false, items: [{ id: 'q1' }] }) } }],
    ['background', { paseo: { background: async () => [{ id: 'bg1', status: 'running' }] } }],
  ]) {
    const cur = makeCurrent()
    if (opts.bindingPatch) Object.assign(cur, opts.bindingPatch)
    const { router } = hostWith(cur, {
      providers: { codex: { id: 'codex', enabled: true, status: 'ready', models: [], modes: [], capabilities: fullCaps } },
      isDriving: opts.isDriving,
      paseo: { rewind: async () => { rewindCalls += 1 }, ...(opts.paseo ?? {}) },
    })
    const res = await router.dispatch({ action: 'rewind.apply', sessionId: 's', turn: 2, scope: 'files' })
    assert.equal(res.ok, false, `${label} must block rewind`)
    assert.equal(res.code, 'CONFLICT', `${label} must return CONFLICT`)
  }
  assert.equal(rewindCalls, 0)

  // Files-only rewind preserves all conversation boundaries, todos, and settled turn metadata.
  const filesCur = makeCurrent()
  const filesScopes = []
  const { router: filesRouter } = hostWith(filesCur, {
    providers: { codex: { id: 'codex', enabled: true, status: 'ready', models: [], modes: [], capabilities: fullCaps } },
    paseo: { rewind: async (_a, msgId, scope) => { filesScopes.push([msgId, scope]) } },
  })
  const rFiles = await filesRouter.dispatch({ action: 'rewind.apply', sessionId: 's', turn: 2, scope: 'files' })
  assert.equal(rFiles.ok, undefined)
  assert.deepEqual(filesScopes, [['msg-2', 'files']])
  assert.equal(filesCur.turnBoundaries.length, 3, 'files-only rewind must preserve all boundaries')
  assert.deepEqual(filesCur.lastTodos, [{ content: 'step C', status: 'pending' }])
  assert.equal(filesCur.lastSettledTurnId, 'turn-3')
  assert.equal(filesCur.lastSettledAgentId, 'agent-1')
  assert.equal(filesCur.rewoundToTurn, null)
  assert.equal(filesCur.lastRewind.scope, 'files')
  assert.equal(filesCur.lastRewind.turn, 2)
  assert.equal(filesCur.lastRewind.status, 'committed')

  // Conversation rewind truncates boundaries past turn 2, clears todos & settled ids.
  const convCur = makeCurrent()
  const { router: convRouter } = hostWith(convCur, {
    providers: { codex: { id: 'codex', enabled: true, status: 'ready', models: [], modes: [], capabilities: fullCaps } },
    paseo: { rewind: async () => undefined },
  })
  const rConv = await convRouter.dispatch({ action: 'rewind.apply', sessionId: 's', turn: 2, scope: 'conversation' })
  assert.equal(rConv.ok, undefined)
  assert.deepEqual(convCur.turnBoundaries.map((b) => b.dshTurn), [1, 2])
  assert.equal(convCur.rewoundToTurn, 2)
  assert.equal(convCur.lastTodos, null)
  assert.equal(convCur.lastSettledTurnId, null)
  assert.equal(convCur.lastSettledAgentId, null)
  assert.equal(convCur.lastRewind.scope, 'conversation')

  // Timeout/error on file rewind never auto-retries.
  let fileAttempts = 0
  const { router: timeoutRouter } = hostWith(makeCurrent(), {
    providers: { codex: { id: 'codex', enabled: true, status: 'ready', models: [], modes: [], capabilities: fullCaps } },
    paseo: { rewind: async () => { fileAttempts += 1; throw new Error('timed out') } },
  })
  const rTimeout = await timeoutRouter.dispatch({ action: 'rewind.apply', sessionId: 's', turn: 2, scope: 'files' })
  assert.equal(rTimeout.ok, false)
  assert.equal(fileAttempts, 1, 'file rewind must never auto-retry on timeout')

  // Core rewind success + binding write failure freezes sending with persist-failed.
  const freezeCur = makeCurrent()
  let patchCount = 0
  const { router: freezeRouter, host: freezeHost } = hostWith(freezeCur, {
    providers: { codex: { id: 'codex', enabled: true, status: 'ready', models: [], modes: [], capabilities: fullCaps } },
    paseo: { rewind: async () => undefined },
  })
  const origPatch = freezeHost.bindings.patch
  freezeHost.bindings.patch = async (id, patch) => {
    patchCount += 1
    if (patchCount === 1) throw new Error('disk full')
    return origPatch(id, patch)
  }
  const rFreeze = await freezeRouter.dispatch({ action: 'rewind.apply', sessionId: 's', turn: 2, scope: 'both' })
  assert.equal(rFreeze.ok, false)
  assert.equal(rFreeze.code, 'CONFLICT')
  assert.equal(freezeCur.recoveryStatus, 'persist-failed')
  assert.equal(freezeCur.lastRewind.status, 'persist-failed')
})

test('changing agent on a fork retains the confirmed history reference without copying prompt text', async () => {
  const pendingForkContext = { sourceTurn: 2, sourceAgentId: 'p', confirmed: true, itemCount: 3 }
  const { router, upserts } = hostWith(binding({ paseoAgentId: null, pendingForkContext, seedPrompt: 'legacy' }))
  await router.applyDraftPicks('s', { providerId: 'claude', modelId: 'sonnet' })
  assert.deepEqual(upserts[0][1].pendingForkContext, pendingForkContext)
  assert.equal(upserts[0][1].seedPrompt, undefined)
})

test('stale cancellation never deletes a different pending switch', async () => {
  const current = binding({ pendingSwitch: { providerId: 'claude' } })
  const { router } = hostWith(current)
  const reply = await router.dispatch({ action: 'session.switchProvider', sessionId: 's', providerId: 'cursor', cancel: true })
  assert.equal(reply.code, 'CONFLICT')
  assert.equal(current.pendingSwitch.providerId, 'claude')
})

test('resume rechecks the DSH workspace after async discovery before opening an agent', async () => {
  let cwd = '/repo'
  let opened = false
  const { router } = hostWith(undefined, {
    ports: { agents: { get: () => ({ session: { header: { agentPreset: 'aaid', cwd } } }) } },
    offeredKinds: ['codex'],
    paseo: {
      recentProviderSessions: async (providerId, workspace) => {
        assert.equal(workspace, '/repo')
        cwd = '/changed'
        return [{ providerId, providerSessionId: 'p1', cwd: '/repo' }]
      },
      importProviderSession: async () => { opened = true },
    },
  })
  const result = await router.dispatch({ action: 'import.apply', sessionId: 's', providerId: 'codex', providerSessionId: 'p1' })
  assert.equal(result.code, 'CONFLICT')
  assert.equal(opened, false)
})
