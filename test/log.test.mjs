/**
 * The bounded diagnostic ring (`src/host/log.ts`, built to `lib/host/log.js`).
 *
 * Ported from the surviving `DiagnosticLog` cases in `test/records.test.mjs`
 * (bounded/newest-kept, monotone revision, mirror sink, unattached ring,
 * bad mirror path), extended with the new pull API: `since(revision)`
 * returns exactly the retained newer entries and flags when the caller
 * missed evicted lines. Nothing here broadcasts; `add` only appends.
 *
 * @module all-agents-in-dsh/test/log
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DiagnosticLog } from '../lib/host/log.js'

test('the ring is bounded and keeps the newest lines', () => {
  const log = new DiagnosticLog(3)
  for (const message of ['one', 'two', 'three', 'four']) log.add('info', message)
  const lines = log.list()
  assert.equal(lines.length, 3)
  assert.match(lines[0], /two$/)
  assert.match(lines[2], /four$/)
})

test('the ring reports a monotone revision so a poller can skip unchanged state', () => {
  const log = new DiagnosticLog()
  const start = log.revision
  log.add('warn', 'a')
  const mid = log.since(start)
  assert.equal(mid.revision, start + 1)
  assert.equal(mid.entries.length, 1)
  assert.equal(mid.entries[0].message, 'a')
  assert.equal(mid.truncated, false)
  log.add('error', 'b')
  assert.equal(log.revision, start + 2)
  assert.equal(log.list().length, 2)
  // A poller holding the old revision sees exactly what is new.
  const pull = log.since(mid.revision)
  assert.equal(pull.entries.length, 1)
  assert.equal(pull.entries[0].message, 'b')
  assert.equal(pull.entries[0].level, 'error')
  assert.equal(pull.revision, start + 2)
})

test('since(0) returns everything retained, oldest first, with revisions', () => {
  const log = new DiagnosticLog(10)
  log.add('info', 'first')
  log.add('debug', 'second')
  const pull = log.since(0)
  assert.equal(pull.truncated, false)
  assert.deepEqual(pull.entries.map((e) => e.message), ['first', 'second'])
  assert.deepEqual(pull.entries.map((e) => e.revision), [1, 2])
  assert.equal(pull.entries[0].line, `${pull.entries[0].at} info first`)
  // A revision at the head pulls nothing.
  assert.deepEqual(log.since(log.revision).entries, [])
})

test('since() flags truncation when the caller missed evicted lines', () => {
  const log = new DiagnosticLog(2)
  log.add('info', 'one')
  log.add('info', 'two')
  log.add('info', 'three')
  log.add('info', 'four')
  // Revision 1 was evicted; a caller still holding it missed lines.
  const missed = log.since(1)
  assert.equal(missed.truncated, true)
  assert.deepEqual(missed.entries.map((e) => e.message), ['three', 'four'])
  // A caller at the retained boundary missed nothing.
  assert.equal(log.since(3).truncated, false)
})

test('a mirrored sink receives the level and message unchanged', () => {
  const seen = []
  const log = new DiagnosticLog(10)
  // The sink is attached rather than constructed: the plugin builds its log in a
  // field initialiser, before a live context exists to send lines to.
  log.attach((level, message) => seen.push([level, message]))
  log.add('debug', 'detail')
  assert.deepEqual(seen, [['debug', 'detail']])
})

test('a throwing sink is swallowed and the line is still recorded', () => {
  const log = new DiagnosticLog(10)
  log.attach(() => { throw new Error('sink broke') })
  assert.doesNotThrow(() => log.add('error', 'still works'))
  assert.equal(log.list().length, 1)
  assert.match(log.list()[0], /error still works$/)
})

test('an unattached ring records lines without a sink', () => {
  const log = new DiagnosticLog(10)
  log.add('info', 'nobody is listening')
  assert.equal(log.list().length, 1)
})

test('list() returns the formatted lines the old callers expect', () => {
  const log = new DiagnosticLog(10)
  log.add('warn', 'careful')
  const [line] = log.list()
  assert.match(line, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z warn careful$/)
  assert.equal(log.entriesList()[0].line, line)
})

test('the file mirror survives a bad path and records the lines it accepts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aaid-log-'))
  try {
    const file = join(dir, 'host.log')
    const log = new DiagnosticLog()
    log.attachFile(file)
    log.add('info', 'first line')
    log.add('warn', 'second line')
    const written = await readFile(file, 'utf8')
    assert.match(written, /# all-agents-in-dsh diagnostics/)
    assert.match(written, /info first line/)
    assert.match(written, /warn second line/)
    // A directory that does not exist must disable the mirror, not throw: the
    // diagnostic output can never be allowed to break a conversation.
    const broken = new DiagnosticLog()
    broken.attachFile(join(dir, 'missing-directory', 'host.log'))
    assert.doesNotThrow(() => broken.add('error', 'still works'))
    assert.equal(broken.list().length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('secret markers are redacted before reaching ring, entries, or file mirror', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aaid-log-redact-'))
  try {
    const file = join(dir, 'host.log')
    const log = new DiagnosticLog(10)
    log.attachFile(file)
    log.add('warn', 'auth Bearer secretTok123456 sk-testsecret9999 ghp_abcdefghijklmno https://x/?token=myqtok password=hunter2 api_key: myapikey99')
    const combined = `${log.list().join('\n')}\n${await readFile(file, 'utf8')}`
    for (const secret of ['secretTok123456', 'sk-testsecret9999', 'ghp_abcdefghijklmno', 'myqtok', 'hunter2', 'myapikey99']) {
      assert.equal(combined.includes(secret), false, `diagnostic leaked secret marker: ${secret}`)
    }
    assert.match(combined, /\[REDACTED\]/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
