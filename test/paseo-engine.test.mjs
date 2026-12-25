/**
 * Integration & zero-injection verification for `lib/paseo-engine.mjs`.
 *
 * Exercises the real bundled Paseo core end-to-end against the deterministic
 * ACP echo fixture (`test/fixtures/acp-echo/agent.mjs`), verifying:
 *   1. Forbidden daemon/native/skill subsystems are omitted from the bundle;
 *   2. Only loopback `127.0.0.1` ephemeral ports are opened (for OpenCodeBridge)
 *      with zero Paseo tool injection and clean auth enforcement;
 *   3. `createAgent` with explicit `model` (including slash-containing model ids)
 *      and stale `modeId` fallback work cleanly (R1, R9);
 *   4. Streaming turns, tool calls, plans, usage, commands, and permission allow/deny
 *      work end-to-end through the real `GenericACPAgentClient`;
 *   5. Queue lifecycle: busy enqueue, live `onQueueChange`, withdraw, cancel -> `held`,
 *      and idle `sendDirect` reopening `held` rows (R2);
 *   6. `applyConfig`, `uploadFile` layout, >5 MB image rejection (R8),
 *      `providerDiagnostic` including stale OpenCode `state.mjs` warning (R10),
 *      hot `applyRuntimeConfig` (R3), and `dispose()` persistence + offline snapshot (R4, R5).
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { importLegacyPaseoConfig } from '../lib/host/paseo/provider-config.js'

const ENGINE_URL = new URL('../lib/paseo-engine.mjs', import.meta.url)
const META_URL = new URL('../lib/paseo-engine.meta.json', import.meta.url)
const ACP_ECHO_PATH = fileURLToPath(new URL('./fixtures/acp-echo/agent.mjs', import.meta.url))

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const result = await predicate()
    if (result) return result
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`)
}

test('embedded engine bundle omits forbidden daemon/native/skill subsystems', async () => {
  const meta = JSON.parse(await readFile(META_URL, 'utf8'))
  assert.equal(typeof meta.paseoVersion, 'string')
  assert.equal(meta.paseoVersion, meta.protocolVersion)
  assert.ok(meta.bundleBytes > 0)
  assert.ok(meta.builtinPluginProviders.includes('antigravity-provider'))
  assert.ok(meta.builtinPluginProviders.includes('muse-provider'))
  assert.ok(meta.builtinPluginProviders.length >= 7)
  assert.equal(existsSync(new URL('../lib/paseo-engine.mjs.map', import.meta.url)), false, 'default build must omit 13 MB sourcemap from npm tarball')

  const code = await readFile(ENGINE_URL, 'utf8')
  for (const forbidden of ['node-pty', 'sherpa-onnx-node', 'orchestration-skills', 'cloudflared-tunnel', 'tailscale-funnel', 'worktree-include', 'paseo-tools.js', '@getpaseo/client', '@getpaseo/relay']) {
    assert.equal(code.includes(`"${forbidden}"`), false, `engine bundle must not require "${forbidden}"`)
  }
})

test('embedded engine boots with loopback-only OpenCodeBridge, zero injection, and never touches HOME skills', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'aaid-engine-smoke-'))
  const fakeHome = join(sandbox, 'home')
  const fakeXdg = join(sandbox, 'xdg')
  const dataDir = join(sandbox, 'engine')
  const prevHome = process.env.HOME
  const prevXdg = process.env.XDG_CONFIG_HOME
  const origListen = net.Server.prototype.listen
  const listenTargets = []
  const openedServers = []
  net.Server.prototype.listen = function patchedListen(...args) {
    openedServers.push(this)
    listenTargets.push([args[0], args[1]])
    return origListen.apply(this, args)
  }
  const logs = []
  try {
    process.env.HOME = fakeHome
    process.env.XDG_CONFIG_HOME = fakeXdg
    // Create a fake stale managed bridge state.mjs to verify diagnostic detection (R10).
    const bridgeDir = join(fakeXdg, 'opencode', 'plugins', 'paseo-managed-bridge')
    await mkdir(bridgeDir, { recursive: true })
    await writeFile(join(bridgeDir, 'state.mjs'), '// stale state module\n', 'utf8')

    const mod = await import(ENGINE_URL.href)
    assert.equal(typeof mod.createEmbeddedPaseoEngine, 'function')

    const engine = await mod.createEmbeddedPaseoEngine({
      dataDir,
      backgroundRefreshIntervalMs: 0,
      logger: { add: (level, message) => { logs.push({ level, message }) } },
    })
    try {
      await engine.ready()
      assert.deepEqual(engine.zeroInjectionPolicy, {
        paseoToolsEnabled: false,
        mcpInjected: false,
        appendSystemPrompt: '',
        orchestrationSkills: false,
      })
      assert.equal(engine.dataDir, dataDir)
      assert.ok(existsSync(join(dataDir, 'paseo.db')), 'paseo.db should be created in isolated dataDir')

      // Only the internal OpenCode loopback bridge may bind (127.0.0.1 ephemeral port 0).
      assert.equal(listenTargets.length, 1, `expected only OpenCodeBridge loopback listener, got: ${JSON.stringify(listenTargets)}`)
      assert.equal(listenTargets[0][0], 0, 'OpenCodeBridge must bind ephemeral port 0, never fixed daemon port 6767')
      assert.equal(listenTargets[0][1], '127.0.0.1', 'OpenCodeBridge must bind strictly to 127.0.0.1')

      // Unauthorized request to OpenCodeBridge must be rejected with 401.
      const addr = openedServers[0].address()
      assert.ok(addr && typeof addr === 'object')
      const unauth = await fetch(`http://127.0.0.1:${addr.port}/_internal/opencode/tools`)
      assert.equal(unauth.status, 401)

      const providers = await engine.providers(false)
      const ids = new Set(providers.map((entry) => entry.provider))
      for (const expected of ['claude', 'codex', 'opencode', 'pi']) {
        assert.ok(ids.has(expected), `missing built-in provider ${expected}; got ${[...ids].join(', ')}`)
      }

      const opencodeDiag = await engine.providerDiagnostic('opencode')
      assert.match(opencodeDiag, /OUTDATED state\.mjs detected/, 'opencode diagnostic must surface stale managed bridge state.mjs')

      const recent = await engine.recentProviderSessions('__nonexistent_provider__')
      assert.deepEqual(recent, [])

      // Assert zero skill directories and zero ~/.paseo directory were created inside HOME.
      for (const rel of ['.paseo', '.agents/skills', '.claude/skills', '.codex/skills', '.gemini/config/skills']) {
        const target = join(fakeHome, rel)
        if (existsSync(target)) {
          const entries = await readdir(target)
          assert.deepEqual(entries, [], `unexpected files written to ${rel}: ${entries.join(', ')}`)
        }
      }
    } finally {
      await engine.dispose()
      await engine.dispose()
    }
    assert.equal(openedServers[0].listening, false, 'OpenCodeBridge server must close on dispose()')
  } finally {
    net.Server.prototype.listen = origListen
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prevXdg
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('embedded engine executes real ACP echo scenarios (model split, tools, permissions, queue/held, diagnostics, persistence)', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'aaid-engine-acp-'))
  const dataDir = join(sandbox, 'engine')
  const workspace = join(sandbox, 'workspace')
  await mkdir(workspace, { recursive: true })
  const mod = await import(ENGINE_URL.href)
  const overrides = {
    'acp-echo': {
      extends: 'acp',
      label: 'ACP Echo',
      command: [process.execPath, ACP_ECHO_PATH],
      env: { AAID_ECHO_SLOW_MS: '1800', AAID_ECHO_TODO_HOLD_MS: '150' },
    },
  }

  let engine = await mod.createEmbeddedPaseoEngine({
    dataDir,
    backgroundRefreshIntervalMs: 0,
    openCodeBridge: false,
    providerOverrides: overrides,
    resolveWorkspaceApproval: async (cwd) => cwd === workspace,
  })
  let agentId
  try {
    await engine.ready()
    await engine.providers(true)
    const acpEntry = await waitFor(async () => {
      const list = await engine.providers(false)
      return list.find((entry) => entry.provider === 'acp-echo' && entry.status === 'ready')
    }, 15_000, 'acp-echo ready')
    assert.ok(acpEntry.modes.some((m) => m.id === 'default'))
    assert.ok(acpEntry.modes.some((m) => m.id === 'read-only'))

    // R1: createAgent with explicit model (including slash-containing model id) must NOT concatenate provider/model.
    const handle = await engine.createAgent({
      agentKind: 'acp-echo',
      cwd: workspace,
      model: 'vendor/model-x',
      modeId: 'default',
    })
    agentId = handle.id

    // R9: stale modeId must gracefully fall back instead of throwing Invalid mode.
    const fallbackHandle = await engine.createAgent({
      agentKind: 'acp-echo',
      cwd: workspace,
      model: 'gemini-helium',
      modeId: 'legacy-removed-mode',
    })
    assert.ok(fallbackHandle.id)
    await fallbackHandle.detach()

    // R9: uploadFile uses Paseo's uploads/upload_<uuid>/<name> layout; deleteUpload stays inside uploads/.
    const uploaded = await engine.uploadFile({
      fileName: 'note.txt',
      mimeType: 'text/plain',
      bytes: new TextEncoder().encode('hello'),
    })
    assert.match(uploaded.id, /^upload_/)
    assert.match(uploaded.path, /uploads[/\\]upload_/)
    assert.equal(existsSync(uploaded.path), true)
    await assert.rejects(() => engine.deleteUpload('../agents'), /invalid upload id/i)
    await engine.deleteUpload(uploaded.id)
    assert.equal(existsSync(uploaded.path), false)

    // Collect live timeline events.
    const events = []
    const sub = handle.timeline.subscribe((frame) => { events.push(frame.event) })
    await sub.ready

    // Streaming + tool call + plan + usage + commands.
    const startCount = events.length
    const send1 = await engine.send(agentId, 'hello shell plan usage commands', { activeTurnBehavior: 'queue' })
    assert.equal(send1.deliveryStatus, 'turn_started')
    await waitFor(
      () => events.slice(startCount).some((e) => e.type === 'turn_completed'),
      15_000,
      'first turn completion',
    )
    const turn1 = events.slice(startCount)
    assert.ok(turn1.some((e) => e.type === 'timeline' && e.item?.type === 'assistant_message' && e.item.text.includes('echo:')))
    assert.ok(turn1.some((e) => e.type === 'timeline' && e.item?.type === 'tool_call'))
    assert.ok(turn1.some((e) => e.type === 'timeline' && e.item?.type === 'todo'))

    // Permission allow path.
    const permStart = events.length
    await engine.send(agentId, 'permission write notes.txt', { activeTurnBehavior: 'queue' })
    const permReq = await waitFor(
      () => events.slice(permStart).find((e) => e.type === 'permission_requested'),
      10_000,
      'permission request',
    )
    const livePending = await engine.pendingPermissions(agentId)
    assert.ok(Array.isArray(livePending) && livePending.some((p) => p.id === permReq.request.id), 'pendingPermissions must report live unresolved request')
    await engine.respondToPermission(agentId, permReq.request.id, { behavior: 'allow', selectedActionId: 'allow-once' })
    assert.deepEqual(await engine.pendingPermissions(agentId), [])
    await waitFor(
      () => events.slice(permStart).some((e) => e.type === 'turn_completed'),
      10_000,
      'permission turn completed',
    )
    assert.ok(events.slice(permStart).some((e) => e.type === 'timeline' && e.item?.type === 'assistant_message' && e.item.text.includes('permission: granted')))

    // R11: applyConfig switches mode on the running ACP session.
    await engine.applyConfig(agentId, { modeId: 'read-only' }, 'acp-echo')
    const afterMode = await engine.agentSnapshot(agentId)
    assert.equal(afterMode.currentModeId, 'read-only')

    // R8: images > 5 MB are rejected clearly when native resizing is excluded.
    await assert.rejects(
      () => engine.send(agentId, 'oversized image', {
        images: [{ data: Buffer.alloc(6 * 1024 * 1024).toString('base64'), mimeType: 'image/png' }],
      }),
      /5 MB/,
    )

    // R2: queue enqueue while running, onQueueChange push, withdraw, cancel -> held, idle sendDirect -> reopen held.
    const queueNotifications = []
    const offQueue = engine.onQueueChange((id) => queueNotifications.push(id))
    const slowStart = events.length
    await engine.send(agentId, 'slow initial', { activeTurnBehavior: 'queue' })
    await waitFor(async () => (await engine.agentSnapshot(agentId))?.status === 'running', 5_000, 'slow turn running')

    const q1 = await engine.send(agentId, 'queued-remove-me', { activeTurnBehavior: 'queue' })
    assert.equal(q1.deliveryStatus, 'queued')
    const q2 = await engine.send(agentId, 'queued-keep-me', { activeTurnBehavior: 'queue' })
    assert.equal(q2.deliveryStatus, 'queued')

    const listed = await engine.queue(agentId)
    assert.equal(listed.items.length, 2)
    assert.ok(queueNotifications.includes(agentId))

    await engine.withdrawQueued(agentId, q1.messageId)
    const afterWithdraw = await engine.queue(agentId)
    assert.equal(afterWithdraw.items.length, 1)
    assert.equal(afterWithdraw.items[0].id, q2.messageId)

    // Cancel pauses the queue (`held: true`).
    await engine.cancel(agentId)
    await waitFor(
      () => events.slice(slowStart).some((e) => e.type === 'turn_canceled' || e.type === 'turn_completed' || e.type === 'turn_failed'),
      10_000,
      'canceled turn settled',
    )
    const heldSnapshot = await engine.queue(agentId)
    assert.equal(heldSnapshot.held, true, 'cancel must hold queued follow-ups')

    // Idle send via sendDirect must reopen the held queue and drain `q2` afterwards!
    const reopenStart = events.length
    const reopenReceipt = await engine.send(agentId, 'reopen-prompt', { activeTurnBehavior: 'queue' })
    assert.equal(reopenReceipt.deliveryStatus, 'turn_started')
    await waitFor(async () => (await engine.queue(agentId)).items.length === 0, 15_000, 'held queue reopened and drained')
    await waitFor(
      () => events.slice(reopenStart).some((e) => e.type === 'timeline' && e.item?.type === 'assistant_message' && e.item.text.includes('queued-keep-me')),
      15_000,
      'drained held follow-up reply',
    )
    offQueue()

    // R10: providerDiagnostic works for custom ACP provider.
    const diag = await engine.providerDiagnostic('acp-echo')
    assert.match(diag, /ACP Echo/)

    // R3: applyRuntimeConfig registers a new custom provider live.
    await engine.applyRuntimeConfig({
      providerOverrides: {
        ...overrides,
        'acp-echo-live': {
          extends: 'acp',
          label: 'ACP Echo Live',
          command: [process.execPath, ACP_ECHO_PATH],
        },
      },
    })
    const afterReload = await engine.providers(false)
    assert.ok(afterReload.some((entry) => entry.provider === 'acp-echo-live'))

    await sub.release()
  } finally {
    await engine.dispose()
  }

  // R4 + R5 + R6: reopen against the same dataDir; persisted agent snapshot & commands fallback cleanly.
  engine = await mod.createEmbeddedPaseoEngine({
    dataDir,
    backgroundRefreshIntervalMs: 0,
    openCodeBridge: false,
    providerOverrides: overrides,
  })
  try {
    await engine.ready()
    const stored = await engine.agentSnapshot(agentId)
    assert.ok(stored, 'reopened engine must expose persisted agentSnapshot without loading into memory')
    assert.equal(stored.id, agentId)
    assert.equal(stored.provider, 'acp-echo')
  } finally {
    await engine.dispose()
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('importLegacyPaseoConfig reads only provider overrides and ignores daemon secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aaid-legacy-paseo-'))
  try {
    const configPath = join(dir, 'config.json')
    const original = JSON.stringify({
      daemon: { password: 'super-secret-password', relay: { token: 'relay-secret' } },
      providers: {
        opencode: { command: ['/opt/opencode', '--flag'], env: { OPENCODE_CONFIG_CONTENT: '{}' } },
        'my-acp': { extends: 'acp', label: 'My ACP', command: ['node', 'agent.mjs'] },
        bad: { command: { mode: 'append', args: ['--x'] } },
      },
    }, null, 2)
    await writeFile(configPath, original, 'utf8')
    const result = await importLegacyPaseoConfig(dir)
    assert.equal(result.sourcePath, configPath)
    assert.deepEqual(result.importedProviders, ['opencode', 'my-acp'])
    assert.deepEqual(result.skippedProviders, ['bad'])
    assert.deepEqual(result.providerOverrides.opencode.command, ['/opt/opencode', '--flag'])
    assert.equal(result.providerOverrides['my-acp'].extends, 'acp')
    assert.equal(JSON.stringify(result).includes('super-secret-password'), false)
    assert.equal(JSON.stringify(result).includes('relay-secret'), false)
    assert.equal(await readFile(configPath, 'utf8'), original, 'legacy config must never be modified')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('zero-injection sentinel: user HOME skills, MCP config, and AGENTS.md are untouched and openCodeBridge:false opens zero listeners', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'aaid-engine-sentinel-'))
  const fakeHome = join(sandbox, 'home')
  const fakeXdg = join(sandbox, 'xdg')
  const workspace = join(sandbox, 'workspace')
  const dataDir = join(sandbox, 'engine')
  const prevHome = process.env.HOME
  const prevXdg = process.env.XDG_CONFIG_HOME
  const sentinels = [
    [join(fakeHome, '.agents/skills/user-skill/SKILL.md'), '# user skill\n'],
    [join(fakeHome, '.claude/skills/user-skill/SKILL.md'), '# user claude skill\n'],
    [join(fakeHome, '.codex/config.toml'), 'model = "user-model"\n'],
    [join(fakeXdg, 'opencode/opencode.json'), '{"mcp":{}}\n'],
    [join(workspace, 'AGENTS.md'), '# project instructions\n'],
  ]
  const origListen = net.Server.prototype.listen
  const listeners = []
  net.Server.prototype.listen = function patchedListen(...args) {
    listeners.push([args[0], args[1]])
    return origListen.apply(this, args)
  }
  try {
    for (const [file, content] of sentinels) {
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(file, content, 'utf8')
    }
    process.env.HOME = fakeHome
    process.env.XDG_CONFIG_HOME = fakeXdg
    const mod = await import(ENGINE_URL.href)
    const engine = await mod.createEmbeddedPaseoEngine({
      dataDir,
      backgroundRefreshIntervalMs: 0,
      openCodeBridge: false,
      providerOverrides: {
        'acp-echo': {
          extends: 'acp',
          label: 'ACP Echo',
          command: [process.execPath, ACP_ECHO_PATH],
          options: { systemPrompt: 'INJECT', mcpServers: { bad: {} }, paseoToolsEnabled: true },
        },
      },
    })
    try {
      await engine.ready()
      await engine.providers(true)
      const acpEntry = await waitFor(async () => {
        const list = await engine.providers(false)
        return list.find((entry) => entry.provider === 'acp-echo' && entry.status === 'ready')
      }, 15_000, 'acp-echo sentinel ready')
      assert.ok(acpEntry)
      const handle = await engine.createAgent({
        agentKind: 'acp-echo',
        cwd: workspace,
        options: {
          systemPrompt: 'INJECT_PROMPT',
          appendSystemPrompt: 'INJECT_APPEND',
          mcpServers: { rogue: { command: 'node' } },
          paseoToolsEnabled: true,
          dangerouslySkipPermissions: true,
        },
      })
      const events = []
      const sub = handle.timeline.subscribe((frame) => { events.push(frame.event) })
      await sub.ready
      // Exact text preservation: whitespace, blank line, Chinese, code block, zero wrapper.
      const exactPrompt = '  第一行\n\n```js\nconst x = 1\n```  '
      await engine.send(handle.id, exactPrompt, { activeTurnBehavior: 'queue' })
      await waitFor(() => events.some((e) => e.type === 'turn_completed'), 10_000, 'sentinel prompt completed')
      const replyText = events
        .filter((e) => e.type === 'timeline' && e.item?.type === 'assistant_message')
        .map((e) => e.item.text)
        .join('')
      assert.match(replyText, /echo: 第一行\n\n```js\nconst x = 1\n```/)
      assert.equal(/INJECT_PROMPT|INJECT_APPEND|paseoToolsEnabled/.test(replyText), false)
      await sub.release()
      assert.equal(listeners.length, 0, 'openCodeBridge: false must open zero listeners')
    } finally {
      await engine.dispose()
    }
    for (const [file, content] of sentinels) {
      assert.equal(await readFile(file, 'utf8'), content, `sentinel modified: ${file}`)
    }
  } finally {
    net.Server.prototype.listen = origListen
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prevXdg
    await rm(sandbox, { recursive: true, force: true })
  }
})
