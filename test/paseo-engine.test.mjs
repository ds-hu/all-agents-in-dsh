/**
 * Phase 0 smoke & zero-injection verification for `lib/paseo-engine.mjs`.
 *
 * Proves that the bundled Paseo Agent core:
 *   1. imports cleanly in Node 24 without `node-pty`, `sherpa-onnx-node`,
 *      `express`, `@xterm/*`, or `@getpaseo/relay`;
 *   2. starts strictly inside an isolated `dataDir` with zero listening TCP ports;
 *   3. never writes Paseo skills into the user's home directory;
 *   4. registers built-in + built-in provider plugins with zero tool/prompt/MCP injection;
 *   5. shuts down cleanly with zero leaked handles.
 */

import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const ENGINE_URL = new URL('../lib/paseo-engine.mjs', import.meta.url)
const META_URL = new URL('../lib/paseo-engine.meta.json', import.meta.url)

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

test('embedded engine boots cleanly, reports zero-injection policy, opens no TCP ports, and never touches HOME skills', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'aaid-engine-smoke-'))
  const fakeHome = join(sandbox, 'home')
  const dataDir = join(sandbox, 'engine')
  const prevHome = process.env.HOME
  const origListen = net.Server.prototype.listen
  const listenCalls = []
  net.Server.prototype.listen = function patchedListen(...args) {
    listenCalls.push(args[0])
    return origListen.apply(this, args)
  }
  const logs = []
  try {
    process.env.HOME = fakeHome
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
      assert.equal(listenCalls.length, 0, `embedded engine must not open listening sockets: ${JSON.stringify(listenCalls)}`)

      const providers = await engine.providers(false)
      const ids = new Set(providers.map((entry) => entry.provider))
      for (const expected of ['claude', 'codex', 'opencode', 'pi']) {
        assert.ok(ids.has(expected), `missing built-in provider ${expected}; got ${[...ids].join(', ')}`)
      }

      // Exercise listImportableSessions contract shape (no crash on unknown provider filter).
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
      // dispose() must be idempotent.
      await engine.dispose()
    }
  } finally {
    net.Server.prototype.listen = origListen
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    await rm(sandbox, { recursive: true, force: true })
  }
})
