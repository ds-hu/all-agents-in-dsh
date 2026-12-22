/**
 * Paseo host-pool contract (`src/host/paseo/host-pool.ts`).
 *
 * `PaseoHostPool` hard-codes `createHostClient` from `@getpaseo/client/node`:
 * there is no injected client factory, and Node 22's `test.mock.module`
 * needs `--experimental-test-module-mocks`, which the `npm test` script does
 * not pass. A real dial is therefore not fakeable this phase (see the
 * skipped case below). What *is* pinned here without ever opening a socket:
 * target/address resolution, the connection state machine the pool drives,
 * dispose semantics, the error paths that resolve before any dial
 * (unknown host, disposed, un-normalizable address), and — as a source pin
 * in the style of `config.test.mjs` — the credential priority order.
 *
 * @module all-agents-in-dsh/test/host-pool
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  DEFAULT_HOST_ID,
  PaseoHostPool,
  PaseoUnavailableError,
} from '../lib/host/paseo/host-pool.js'
import { connectionEvent, initialConnectionState } from '../lib/shared/state-machines.js'

/** Pool over a loopback target that these tests never dial (see header). */
function makePool(config = {}, extra = {}) {
  return new PaseoHostPool({ config: { daemonUrl: '127.0.0.1:6767', ...config }, ...extra })
}

/** Recording diagnostics sink satisfying the pool logger port. */
function makeLogger() {
  const lines = []
  return { lines, add: (level, message) => { lines.push({ level, message }) } }
}

/** Assert `promise` rejects with a PaseoUnavailableError carrying `code`. */
async function rejectsWithCode(promise, code, hostId = undefined) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof PaseoUnavailableError, `expected PaseoUnavailableError, got ${error}`)
    assert.equal(error.code, code)
    if (hostId !== undefined) assert.equal(error.hostId, hostId)
    return true
  })
}

test('the default host id and error shape are stable', () => {
  assert.equal(DEFAULT_HOST_ID, 'default')
  const error = new PaseoUnavailableError('nope', 'DAEMON_UNREACHABLE', 'host-1')
  assert.ok(error instanceof Error)
  assert.equal(error.name, 'PaseoUnavailableError')
  assert.equal(error.code, 'DAEMON_UNREACHABLE')
  assert.equal(error.hostId, 'host-1')
  assert.equal(new PaseoUnavailableError('x', 'DISPOSED').hostId, undefined)
})

test('a fresh pool reports disconnected with no hosts until reconciled', async () => {
  const pool = makePool()
  assert.deepEqual(pool.status(), { state: 'disconnected', connected: false, hosts: [] })
  // address() reconciles the configured targets into the pool (no dial).
  assert.equal(pool.address(), '127.0.0.1:6767')
  assert.deepEqual(pool.status().hosts, [
    { hostId: 'default', target: '127.0.0.1:6767', transport: 'none', state: 'disconnected', connected: false },
  ])
  await pool.close()
})

test('addresses are normalized and extra hosts get stable ids', async () => {
  const pool = makePool({ daemonUrl: 'ws://127.0.0.1:6767/path', hosts: ['localhost:6867'] })
  assert.equal(pool.address(), '127.0.0.1:6767')
  assert.equal(pool.address('host-1'), 'localhost:6867')
  assert.deepEqual(pool.status().hosts.map((h) => h.hostId), ['default', 'host-1'])
  assert.equal(pool.status().connected, false)
  await pool.close()
})

test('duplicate targets (after normalization) collapse to one host', async () => {
  const pool = makePool({ hosts: ['ws://127.0.0.1:6767'] })
  pool.address()
  assert.equal(pool.status().hosts.length, 1)
  await pool.close()
})

test('an un-normalizable address is kept raw in status instead of throwing', async () => {
  const pool = makePool({ daemonUrl: 'localhost' })
  assert.equal(pool.address(), 'localhost')
  assert.equal(pool.status().hosts[0].target, 'localhost')
  await pool.close()
})

test('a volatile daemonUrl is re-read on every reconcile', async () => {
  let current = '127.0.0.1:6767'
  const pool = makePool({ daemonUrl: { get: () => current } })
  assert.equal(pool.address(), '127.0.0.1:6767')
  current = '127.0.0.1:6867'
  assert.equal(pool.address(), '127.0.0.1:6867')
  assert.equal(pool.status().hosts[0].target, '127.0.0.1:6867')
  await pool.close()
})

test('the connection machine the pool drives follows the legal lifecycle', () => {
  let state = initialConnectionState()
  assert.equal(state, 'disconnected')
  const walk = [
    ['connect-requested', 'connecting'],
    ['connect-failed', 'failed'],
    ['retry', 'connecting'],
    ['connect-succeeded', 'connected'],
    ['lost', 'reconnecting'],
    ['connect-succeeded', 'connected'],
    ['disconnect-requested', 'disconnected'],
    ['reset', 'disconnected'],
  ]
  for (const [event, expected] of walk) {
    const result = connectionEvent(state, event)
    assert.ok(result.ok, `${state} + ${event} should be legal`)
    state = result.state
    assert.equal(state, expected)
  }
  // Illegal jumps are rejected, never coerced.
  assert.deepEqual(connectionEvent('disconnected', 'connect-succeeded'), { ok: false, code: 'ILLEGAL_TRANSITION' })
  assert.deepEqual(connectionEvent('connected', 'connect-requested'), { ok: false, code: 'ILLEGAL_TRANSITION' })
})

test('unknown hosts fail before any dial, with UNKNOWN_HOST', async () => {
  let fetched = 0
  const pool = makePool({}, { fetchCredentials: () => { fetched += 1; return undefined } })
  pool.address()
  await rejectsWithCode(pool.ensureConnected('missing'), 'UNKNOWN_HOST', 'missing')
  await rejectsWithCode(pool.client('missing'), 'UNKNOWN_HOST', 'missing')
  await rejectsWithCode(pool.providers('missing'), 'UNKNOWN_HOST', 'missing')
  assert.throws(() => pool.address('missing'), (error) => {
    assert.ok(error instanceof PaseoUnavailableError)
    assert.equal(error.code, 'UNKNOWN_HOST')
    return true
  })
  assert.equal(fetched, 0, 'no credential was resolved for a host that does not exist')
  await pool.close()
})

test('an un-normalizable target fails as DAEMON_UNREACHABLE without dialing', async () => {
  // 'localhost' has no port: normalizeDaemonTarget throws inside dial()
  // before createHostClient is reached, so this never opens a socket.
  const pool = makePool({ daemonUrl: 'localhost' })
  pool.address()
  const states = []
  pool.onChange((status) => { states.push(status.state) })
  await rejectsWithCode(pool.ensureConnected(), 'DAEMON_UNREACHABLE', 'default')
  assert.deepEqual(states, ['connecting', 'failed'], 'disconnected -> connecting -> failed')
  const status = pool.status()
  assert.equal(status.state, 'failed')
  assert.equal(status.connected, false)
  assert.match(status.hosts[0].error, /must include a port/)
  await pool.close()
})

test('open() never throws for an unreachable host; it stays failed with a retry', async () => {
  const pool = makePool({ daemonUrl: 'localhost' })
  await pool.open()
  assert.equal(pool.status().state, 'failed')
  assert.match(pool.status().hosts[0].error, /must include a port/)
  await pool.close()
})

test('close() is idempotent, clears the pool, and rejects later calls as DISPOSED', async () => {
  const pool = makePool()
  pool.address()
  await pool.close()
  await pool.close()
  assert.deepEqual(pool.status(), { state: 'disconnected', connected: false, hosts: [] })
  await rejectsWithCode(pool.client(), 'DISPOSED')
  await rejectsWithCode(pool.ensureConnected(), 'DISPOSED')
  await pool.close()
})

test('a closed pool can be reopened via open()', async () => {
  // Bad target again: reopening re-runs reconcile + the failing dial path,
  // which is caught by open() — still no socket.
  const pool = makePool({ daemonUrl: 'localhost' })
  await pool.close()
  await pool.open()
  assert.equal(pool.status().state, 'failed')
  await pool.close()
})

test('onChange fires on reconcile removal and stops after unsubscribe', async () => {
  let current = '127.0.0.1:6767'
  const pool = makePool({ daemonUrl: { get: () => current } })
  pool.address()
  const seen = []
  const unsubscribe = pool.onChange((status) => { seen.push(status.hosts.length) })
  current = '127.0.0.1:6867'
  pool.address()
  assert.equal(seen.length, 1, 'removing the stale host notifies listeners')
  unsubscribe()
  current = '127.0.0.1:6967'
  pool.address()
  assert.equal(seen.length, 1, 'unsubscribed listeners are not called again')
  await pool.close()
})

test('a throwing change listener is isolated and logged, never propagated', async () => {
  let current = '127.0.0.1:6767'
  const logger = makeLogger()
  const pool = makePool({ daemonUrl: { get: () => current } }, { logger })
  pool.address()
  pool.onChange(() => { throw new Error('listener exploded') })
  current = '127.0.0.1:6867'
  assert.doesNotThrow(() => pool.address())
  assert.ok(logger.lines.some((l) => l.level === 'warn' && /change listener failed/.test(l.message)))
  await pool.close()
})

test('credential priority is fetcher -> env -> AAID_PASEO_TOKEN -> local file (source pin)', () => {
  // Behavioural pinning needs a dial (resolvePassword is private and only
  // its outcome reaches createHostClient), which is not fakeable this phase
  // — see the skipped case below. Pin the resolution order in source, the
  // same technique config.test.mjs uses for its env contract.
  const source = readFileSync(new URL('../src/host/paseo/host-pool.ts', import.meta.url), 'utf8')
  const start = source.indexOf('private async resolvePassword')
  assert.notEqual(start, -1, 'resolvePassword exists')
  const block = source.slice(start, source.indexOf('private subscribeProviders', start))
  const order = ['this.options.fetchCredentials', 'daemonPasswordEnv', 'AAID_PASEO_TOKEN', 'local credential file']
  const positions = order.map((token) => block.indexOf(token))
  for (const [i, token] of order.entries()) {
    assert.notEqual(positions[i], -1, `${token} is consulted`)
    if (i > 0) assert.ok(positions[i] > positions[i - 1], `${token} is consulted after ${order[i - 1]}`)
  }
  // The last resort is not a password value: it is the token read from the
  // pid-guarded local credential file, handed to the client as an explicit
  // legacy option (Paseo 0.22 moved it off a per-attempt callback).
  assert.match(source, /const legacyLocalCredential = resolved.legacyLocalCredential/)
  assert.match(source, /legacyLocalCredential === undefined \? \{\} : \{ legacyLocalCredential \}/)
})

test('dialing with credentials in fetcher/env/local-file order', {
  skip: 'PaseoHostPool hard-codes createHostClient (@getpaseo/client/node) with no injected factory; '
    + 'node:test mock.module requires --experimental-test-module-mocks, which the npm test script does not pass. '
    + 'Unskip once the pool accepts an injected client factory (or the test script gains the flag).',
}, () => {})
