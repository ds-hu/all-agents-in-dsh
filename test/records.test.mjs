/**
 * Plugin-record vocabulary and the diagnostics ring.
 *
 * Plugin records are the one durable channel this bundle writes into a Session:
 * they must sit in the `plugin:` namespace (anything else would be a new event
 * type the rest of the harness has to tolerate) and they must be stable, because
 * a record type is what a reloaded Session matches on.
 *
 * @module all-agents-in-dsh/test/records
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BINDING_RECORD,
  NOTICE_RECORD,
  PLAN_RECORD,
  TURN_RECORD,
} from '../lib/shared/events.js'
import { DiagnosticLog } from '../lib/host/log.js'

test('every record type sits in the plugin namespace', () => {
  const records = [BINDING_RECORD, NOTICE_RECORD, PLAN_RECORD, TURN_RECORD]
  for (const record of records) {
    assert.match(record, /^plugin:all-agents-in-dsh\/[a-z]+$/)
  }
  assert.equal(new Set(records).size, records.length)
})

test('the record names are the ones Sessions on disk already carry', () => {
  // Renaming these orphans existing Sessions; a migration must come with the change.
  assert.equal(BINDING_RECORD, 'plugin:all-agents-in-dsh/binding')
  assert.equal(PLAN_RECORD, 'plugin:all-agents-in-dsh/plan')
  assert.equal(NOTICE_RECORD, 'plugin:all-agents-in-dsh/notice')
  assert.equal(TURN_RECORD, 'plugin:all-agents-in-dsh/turn')
})

test('the diagnostics ring is bounded and keeps the newest lines', () => {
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
  log.add('error', 'b')
  assert.equal(log.revision, start + 2)
  assert.equal(log.list().length, 2)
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

test('an unattached ring records lines without a sink', () => {
  const log = new DiagnosticLog(10)
  log.add('info', 'nobody is listening')
  assert.equal(log.list().length, 1)
})
