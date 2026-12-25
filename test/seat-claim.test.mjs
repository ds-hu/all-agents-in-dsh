/**
 * Seat claims (`src/client/isolation/model-seat.tsx`) and slash isolation
 * (`src/client/isolation/slash.ts`), exercised against structural fakes of
 * the DSH slot registry and the input-trigger service.
 *
 * DSH 0.3 honors declared priority on single slots (lowest wins; shipped
 * occupants use priority `0`), so seat claims register once at `SEAT_PRIORITY`
 * (`-1`) and release cleanly on stand-down or dispose.
 *
 * @module all-agents-in-dsh/test/seat-claim
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MODEL_SEAT_KEY,
  PERMISSION_SEAT_KEY,
  SEAT_PRIORITY,
  createSeatClaim,
  installSeatGate,
} from '../.tmp/test-client/client/isolation/model-seat.js'
import { installSlashIsolation } from '../.tmp/test-client/client/isolation/slash.js'

/**
 * A fake slot registry: `inject` runs the callback immediately (the slot is
 * assumed declared) and tracks active entries by slot key.
 */
function fakeSlots() {
  const cells = new Map()
  const registrations = []
  const disposers = []
  const entriesOf = (key) => cells.get(key) ?? []
  return {
    registrations,
    disposers,
    entriesOf,
    inject(key, callback) {
      const produced = callback()
      const list = Array.isArray(produced) ? produced : [produced]
      return () => {
        for (const dispose of list) dispose()
      }
    },
    register(options, component) {
      const entry = { component, options }
      const list = entriesOf(options.name)
      list.push(entry)
      cells.set(options.name, list)
      registrations.push({ key: options.name, options, component })
      let disposed = false
      const dispose = () => {
        if (disposed) return
        disposed = true
        disposers.push(options.name)
        const at = list.indexOf(entry)
        if (at >= 0) list.splice(at, 1)
      }
      return dispose
    },
    count(key) {
      return entriesOf(key).length
    },
  }
}

const emptyOccupant = () => null
const emptyInject = () => ({})

function fakeClaim(overrides = {}) {
  const slots = fakeSlots()
  const diags = []
  const claim = createSeatClaim({
    slots,
    slotKey: MODEL_SEAT_KEY,
    occupant: emptyOccupant,
    inject: emptyInject,
    onDiag: (line) => diags.push(line),
    ...overrides,
  })
  return { slots, diags, claim }
}

test('first sync registers once at SEAT_PRIORITY (-1) and marks holding', () => {
  const { slots, diags, claim } = fakeClaim()
  assert.equal(SEAT_PRIORITY, -1)
  claim.sync(true)
  assert.equal(slots.registrations.length, 1)
  assert.equal(slots.registrations[0].key, MODEL_SEAT_KEY)
  assert.equal(slots.registrations[0].options.priority, SEAT_PRIORITY)
  assert.equal(claim.holding, true)
  assert.ok(diags.some((line) => line.includes('claimed at priority -1')))
})

test('re-sync while active never double-registers', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  claim.sync(true)
  claim.sync(true)
  assert.equal(slots.registrations.length, 1)
  assert.equal(claim.holding, true)
})

test('registration failure releases holding state and reports diagnostics', () => {
  const slots = fakeSlots()
  slots.register = () => {
    throw new Error('duplicate priority')
  }
  const diags = []
  const claim = createSeatClaim({
    slots,
    slotKey: MODEL_SEAT_KEY,
    occupant: emptyOccupant,
    inject: emptyInject,
    onDiag: (line) => diags.push(line),
  })
  claim.sync(true)
  assert.equal(claim.holding, false)
  assert.ok(diags.some((line) => line.includes('duplicate priority')))
})

test('stand-down disposes the installed entry and is idempotent', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  claim.sync(false)
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(claim.holding, false)
  const disposed = slots.disposers.length
  claim.sync(false)
  assert.equal(slots.disposers.length, disposed)
})

test('dispose is idempotent and retires the claim', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  claim.dispose()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(claim.holding, false)
  claim.dispose()
  claim.sync(true)
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(slots.registrations.length, 1)
})

test('the seat gate claims both seats only while staged AAID', () => {
  const slots = fakeSlots()
  let verdict = { sessionId: 'native-1', isAaid: false }
  const gate = installSeatGate({ slots, verdict: () => verdict })
  gate.sync()
  assert.equal(slots.registrations.length, 0, 'native sessions must register nothing')

  verdict = { sessionId: 'aaid-1', isAaid: true }
  gate.sync()
  assert.equal(slots.count(MODEL_SEAT_KEY), 1)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 1)

  for (const key of [MODEL_SEAT_KEY, PERMISSION_SEAT_KEY]) {
    const entry = slots.entriesOf(key)[0]
    assert.equal(entry.options.priority, SEAT_PRIORITY)
    assert.equal(entry.component({}).type, Symbol.for('react.fragment'))
  }

  gate.sync()
  assert.equal(slots.count(MODEL_SEAT_KEY), 1)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 1)

  verdict = { sessionId: 'native-2', isAaid: false }
  gate.sync()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)

  verdict = undefined
  gate.sync()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)
})

test('the seat gate forwards custom modelOccupant, modelInject, and modelLocale', () => {
  const slots = fakeSlots()
  const modelOccupant = () => 'custom-model-picker'
  const modelInject = (sessionId) => ({ sessionId, picked: true })
  const gate = installSeatGate({
    slots,
    verdict: () => ({ sessionId: 'aaid-1', isAaid: true }),
    modelOccupant,
    modelInject,
    modelLocale: 'aaid',
  })
  gate.sync()

  const modelEntry = slots.entriesOf(MODEL_SEAT_KEY)[0]
  assert.equal(modelEntry.component, modelOccupant)
  assert.equal(modelEntry.options.inject, modelInject)
  assert.equal(modelEntry.options.locale, 'aaid')
  assert.equal(modelEntry.options.priority, SEAT_PRIORITY)

  const permissionEntry = slots.entriesOf(PERMISSION_SEAT_KEY)[0]
  assert.notEqual(permissionEntry.component, modelOccupant)
  assert.equal(permissionEntry.component({}).type, Symbol.for('react.fragment'))
})

test('the seat gate dispose releases both seats and is idempotent', () => {
  const slots = fakeSlots()
  const gate = installSeatGate({ slots, verdict: () => ({ sessionId: 'a1', isAaid: true }) })
  gate.sync()
  gate.dispose()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)
  gate.dispose()
  gate.sync()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
})

// ---- Slash isolation ---------------------------------------------------

/** A fake InputTriggerService: `live.sources` is the private array. */
function fakeTriggers() {
  const hostCommand = { trigger: '/', name: 'command', candidates: async () => [{ name: 'native-cmd' }] }
  const hostSkill = { trigger: '/', name: 'skill', candidates: async () => [{ name: 'native-skill' }] }
  const live = { sources: [hostCommand, hostSkill] }
  const registered = []
  return {
    live,
    hostCommand,
    hostSkill,
    registered,
    registerSource(source) {
      registered.push(source)
      live.sources.push(source)
      return () => {
        const at = live.sources.indexOf(source)
        if (at >= 0) live.sources.splice(at, 1)
      }
    },
  }
}

const AAID_VERDICT = { sessionId: 's-aaid', isAaid: true }

function fakeSlash(overrides = {}) {
  const triggers = fakeTriggers()
  const logs = []
  const isolation = installSlashIsolation({
    triggers,
    isAaid: (sessionId) => sessionId === 's-aaid',
    candidates: async () => [{ name: 'agent-cmd' }],
    logger: (line) => logs.push(line),
    ...overrides,
  })
  return { triggers, logs, isolation }
}

test('slash wrapper wraps live / sources in place without replacing the array', async () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  const origCmd = triggers.hostCommand.candidates
  const origSkill = triggers.hostSkill.candidates
  isolation.sync(AAID_VERDICT)
  assert.equal(triggers.live.sources, original)
  assert.equal(triggers.registered.length, 0)
  assert.notEqual(triggers.hostCommand.candidates, origCmd)
  assert.notEqual(triggers.hostSkill.candidates, origSkill)
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-aaid' }, { query: '' }), [{ name: 'agent-cmd' }])
  assert.deepEqual(await triggers.hostSkill.candidates({ sessionId: 's-aaid' }, { query: '' }), [])
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-native' }, { query: '' }), [{ name: 'native-cmd' }])
  assert.deepEqual(await triggers.hostSkill.candidates({ sessionId: 's-native' }, { query: '' }), [{ name: 'native-skill' }])
})

test('stand-down keeps the exact array object and native sessions still pass through', async () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync(AAID_VERDICT)
  isolation.sync({ sessionId: 's-native', isAaid: false })
  assert.equal(triggers.live.sources, original)
  assert.deepEqual([...original], [triggers.hostCommand, triggers.hostSkill])
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-native' }, { query: '' }), [{ name: 'native-cmd' }])
})

test('nested sync while active is a no-op (no double wrap)', () => {
  const { triggers, isolation } = fakeSlash()
  isolation.sync(AAID_VERDICT)
  const wrappedCmd = triggers.hostCommand.candidates
  const wrappedSkill = triggers.hostSkill.candidates
  isolation.sync(AAID_VERDICT)
  isolation.sync(AAID_VERDICT)
  assert.equal(triggers.hostCommand.candidates, wrappedCmd)
  assert.equal(triggers.hostSkill.candidates, wrappedSkill)
  assert.equal(triggers.registered.length, 0)
})

test('re-activation after dispose wraps again cleanly and restores originals', async () => {
  const { triggers, isolation } = fakeSlash()
  const origCmd = triggers.hostCommand.candidates
  isolation.sync(AAID_VERDICT)
  isolation.dispose()
  assert.equal(triggers.hostCommand.candidates, origCmd)
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-aaid' }, { query: '' }), [{ name: 'native-cmd' }])

  const next = installSlashIsolation({
    triggers,
    isAaid: (sessionId) => sessionId === 's-aaid',
    candidates: async () => [{ name: 'reloaded-cmd' }],
  })
  next.sync(AAID_VERDICT)
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-aaid' }, { query: '' }), [{ name: 'reloaded-cmd' }])
  next.dispose()
  assert.equal(triggers.hostCommand.candidates, origCmd)
})

test('dispose is idempotent and restores exactly once', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  const origCmd = triggers.hostCommand.candidates
  isolation.sync(AAID_VERDICT)
  isolation.dispose()
  assert.equal(triggers.live.sources, original)
  assert.equal(triggers.hostCommand.candidates, origCmd)
  isolation.dispose()
  isolation.sync(AAID_VERDICT)
  assert.equal(triggers.hostCommand.candidates, origCmd)
})

test('a native session passes straight through even while sources are wrapped', async () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync({ sessionId: 's-native', isAaid: false })
  isolation.sync(undefined)
  assert.equal(triggers.live.sources, original)
  assert.equal(triggers.registered.length, 0)
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-native' }, { query: '' }), [{ name: 'native-cmd' }])
})

test('a second instance unwinds the prior instance wrappers via the symbol marker', async () => {
  const { triggers, isolation } = fakeSlash()
  const origCmd = triggers.hostCommand.candidates
  isolation.sync(AAID_VERDICT)
  const replacement = installSlashIsolation({
    triggers,
    isAaid: (sessionId) => sessionId === 's-aaid',
    candidates: async () => [{ name: 'v2-cmd' }],
  })
  replacement.sync(AAID_VERDICT)
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-aaid' }, { query: '' }), [{ name: 'v2-cmd' }])
  isolation.dispose()
  assert.deepEqual(await triggers.hostCommand.candidates({ sessionId: 's-aaid' }, { query: '' }), [{ name: 'v2-cmd' }])
  replacement.dispose()
  assert.equal(triggers.hostCommand.candidates, origCmd)
})

test('an absent live.sources logs once and passes through', () => {
  const logs = []
  const triggers = { live: {}, registerSource: () => () => {} }
  const isolation = installSlashIsolation({
    triggers,
    isAaid: () => true,
    candidates: async () => [],
    logger: (line) => logs.push(line),
  })
  isolation.sync(AAID_VERDICT)
  isolation.sync(AAID_VERDICT)
  assert.equal(logs.length, 1)
  assert.ok(logs[0].includes('live.sources'))
  assert.equal(triggers.live.sources, undefined)
  isolation.dispose()
})

test('a source without candidates is skipped and logged', () => {
  const logs = []
  const triggers = {
    live: Object.freeze({ sources: [{ trigger: '/', name: 'command' }] }),
    registerSource: () => () => {},
  }
  const isolation = installSlashIsolation({
    triggers,
    isAaid: () => true,
    candidates: async () => [],
    logger: (line) => logs.push(line),
  })
  isolation.sync(AAID_VERDICT)
  assert.equal(triggers.live.sources[0].name, 'command')
  assert.equal(logs.length, 1)
})

test('PR 11: 100 cycles of native -> AAID -> unknown -> native leave zero leaked seat registrations', () => {
  const slots = fakeSlots()
  let current = { sessionId: 'n-1', isAaid: false }
  const gate = installSeatGate({
    slots,
    verdict: () => current,
  })
  for (let i = 0; i < 100; i += 1) {
    current = { sessionId: `n-${i}`, isAaid: false }
    gate.sync()
    assert.equal(slots.count(MODEL_SEAT_KEY), 0)
    assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)
    current = { sessionId: `a-${i}`, isAaid: true }
    gate.sync()
    assert.equal(slots.count(MODEL_SEAT_KEY), 1)
    assert.equal(slots.count(PERMISSION_SEAT_KEY), 1)
    current = undefined // unknown verdict must immediately release seat claims
    gate.sync()
    assert.equal(slots.count(MODEL_SEAT_KEY), 0)
    assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)
    current = { sessionId: `n2-${i}`, isAaid: false }
    gate.sync()
    assert.equal(slots.count(MODEL_SEAT_KEY), 0)
    assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)
  }
  gate.dispose()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)
})
