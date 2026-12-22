/**
 * Daemon address and credential handling.
 *
 * These two functions decide whether a misconfiguration reads as "the daemon is
 * down" or "your token is stale", which is the difference between a user fixing
 * the setting and a user giving up. Each case is pinned here.
 *
 * @module all-agents-in-dsh/test/target
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { readLocalCredential, resolvePaseoHome, normalizeDaemonTarget } from '../lib/host/paseo/target.js'
import { withTempDir } from './helpers.mjs'

test('an explicit Paseo home wins over the environment', () => {
  assert.equal(resolvePaseoHome(' /srv/paseo ', { PASEO_HOME: '/env/paseo' }), '/srv/paseo')
})

test('the environment fills in a blank setting', () => {
  assert.equal(resolvePaseoHome('   ', { PASEO_HOME: '/env/paseo' }), '/env/paseo')
})

test('the default home is used when nothing is configured', () => {
  const home = resolvePaseoHome('', {})
  assert.match(home, /\.paseo$/)
})

test('host:port addresses pass through unchanged', () => {
  assert.equal(normalizeDaemonTarget('127.0.0.1:6767'), '127.0.0.1:6767')
  assert.equal(normalizeDaemonTarget('localhost:6867'), 'localhost:6867')
  assert.equal(normalizeDaemonTarget(' 192.168.1.4:6767 '), '192.168.1.4:6767')
})

test('URL spellings reduce plaintext to an authority and keep TLS explicit', () => {
  assert.equal(normalizeDaemonTarget('ws://127.0.0.1:6767'), '127.0.0.1:6767')
  assert.equal(normalizeDaemonTarget('http://127.0.0.1:6767/path?x=1'), '127.0.0.1:6767')
  // `wss://` stays encrypted; the scheme's default port is dropped.
  assert.equal(normalizeDaemonTarget('wss://example.test:443'), 'wss://example.test')
  assert.equal(normalizeDaemonTarget('wss://example.test:8443'), 'wss://example.test:8443')
})

test('a bare port means loopback', () => {
  assert.equal(normalizeDaemonTarget('6767'), '127.0.0.1:6767')
})

test('socket targets keep their scheme', () => {
  assert.equal(normalizeDaemonTarget('/tmp/paseo.sock'), 'unix:///tmp/paseo.sock')
  assert.equal(normalizeDaemonTarget('unix:///tmp/paseo.sock'), 'unix:///tmp/paseo.sock')
  // An explicitly written target is handed to the client verbatim.
  assert.equal(normalizeDaemonTarget('unix://tmp/paseo.sock'), 'unix://tmp/paseo.sock')
  assert.equal(normalizeDaemonTarget('pipe://paseo'), 'pipe://paseo')
})

test('input the client cannot open fails loudly', () => {
  assert.throws(() => normalizeDaemonTarget(''), /empty/)
  assert.throws(() => normalizeDaemonTarget('localhost'), /port/)
  assert.throws(() => normalizeDaemonTarget('ftp://host:21'), /protocol/)
})

test('a credential is read only when the pid file agrees with the address', async () => {
  await withTempDir(async (home) => {
    const token = 'A'.repeat(43)
    await writeFile(join(home, 'local-credential'), `${token}\n`)
    await writeFile(join(home, 'paseo.pid'), JSON.stringify({ listen: '127.0.0.1:6767' }))
    assert.equal(readLocalCredential(home, '127.0.0.1:6767'), token)
    // Loopback spellings describe the same daemon.
    assert.equal(readLocalCredential(home, 'localhost:6767'), token)
    // A different port is a different daemon: the token must not be reused.
    assert.equal(readLocalCredential(home, '127.0.0.1:6867'), undefined)
  })
})

test('a malformed credential is ignored rather than sent', async () => {
  await withTempDir(async (home) => {
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'local-credential'), 'short-token\n')
    await writeFile(join(home, 'paseo.pid'), JSON.stringify({ listen: '127.0.0.1:6767' }))
    assert.equal(readLocalCredential(home, '127.0.0.1:6767'), undefined)
  })
})

test('a missing pid file or token is not an error', async () => {
  await withTempDir(async (home) => {
    assert.equal(readLocalCredential(home, '127.0.0.1:6767'), undefined)
    await writeFile(join(home, 'paseo.pid'), 'not json')
    assert.equal(readLocalCredential(home, '127.0.0.1:6767'), undefined)
  })
})
