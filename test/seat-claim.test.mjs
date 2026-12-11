/**
 * Seat claims (`src/client/isolation/model-seat.tsx`) and slash isolation
 * (`src/client/isolation/slash.ts`), exercised against structural fakes of
 * the DSH slot registry and the input-trigger service.
 *
 * The fake registry models the desktop runner's rank rewrite: registrations
 * are appended in order and the LAST one wins a single cell, whatever rank
 * was declared. That is exactly the behaviour the claim's verify/retake loop
 * exists for.
 *
 * @module all-agents-in-dsh/test/seat-claim
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_SEAT_CLAIMS,
  MODEL_SEAT_KEY,
  PERMISSION_SEAT_KEY,
  createSeatClaim,
  installSeatGate,
} from '../.tmp/test-client/client/isolation/model-seat.js'
import { installSlashIsolation } from '../.tmp/test-client/client/isolation/slash.js'

/**
 * A fake slot registry: `inject` runs the callback immediately (the slot is
 * assumed declared); winner = last registration in the cell.
 */
function fakeSlots() {
  const cells = new Map()
  const registrations = []
  const disposers = []
  const entriesOf = (key) => cells.get(key) ?? []
  return {
    registrations,
    disposers,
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
      registrations.push({ key: options.name, priority: options.priority, component })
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
    entriesOfSlot(key) {
      const list = entriesOf(key)
      const head = list[list.length - 1]
      return head === undefined ? [] : [head]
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

test('first sync registers at priority -1 and wins the cell', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  assert.equal(slots.registrations.length, 1)
  assert.equal(slots.registrations[0].key, MODEL_SEAT_KEY)
  assert.equal(slots.registrations[0].priority, -1)
  assert.equal(claim.holding, true)
  assert.equal(slots.entriesOfSlot(MODEL_SEAT_KEY)[0].component, slots.registrations[0].component)
})

test('re-sync while active never double-registers', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  claim.sync(true)
  claim.sync(true)
  assert.equal(slots.registrations.length, 1)
  assert.equal(claim.holding, true)
})

test('a rival registration on top is retook by re-registering', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  const ours = slots.registrations[0].component
  // A rival lands later and wins under the runner's last-wins rule.
  slots.register({ name: MODEL_SEAT_KEY, priority: 0 }, () => null)
  assert.notEqual(slots.entriesOfSlot(MODEL_SEAT_KEY)[0].component, ours)
  claim.sync(true)
  assert.equal(slots.registrations.length, 3) // ours + rival + retake
  assert.equal(claim.holding, true)
  assert.notEqual(slots.entriesOfSlot(MODEL_SEAT_KEY)[0].component, ours)
})

test('stand-down disposes every installed entry', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  claim.sync(false)
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(claim.holding, false)
  // Stand-down again: no-op, no extra disposals.
  const disposed = slots.disposers.length
  claim.sync(false)
  assert.equal(slots.disposers.length, disposed)
})

test('dispose is idempotent and retires the claim', () => {
  const { slots, claim } = fakeClaim()
  claim.sync(true)
  claim.dispose()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  claim.dispose()
  claim.sync(true) // no resurrection after dispose
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(slots.registrations.length, 1)
})

test('retakes are bounded at MAX_SEAT_CLAIMS and reported', () => {
  const { slots, diags, claim } = fakeClaim()
  claim.sync(true)
  // A rival that lands on top after every registration of ours.
  slots.register({ name: MODEL_SEAT_KEY, priority: 999 }, () => null)
  const originalRegister = slots.register.bind(slots)
  slots.register = (options, component) => {
    const dispose = originalRegister(options, component)
    if (options.name === MODEL_SEAT_KEY) {
      originalRegister({ name: MODEL_SEAT_KEY, priority: 999 }, () => null)
    }
    return dispose
  }
  claim.sync(true)
  assert.equal(claim.holding, false)
  assert.ok(
    diags.some((line) => line.includes(`gave up after ${MAX_SEAT_CLAIMS} retakes`)),
    diags.join('\n'),
  )
  // Our initial registration + 1 retake registration per attempt cap.
  assert.ok(slots.registrations.length >= MAX_SEAT_CLAIMS)
})

test('a custom maxClaims bounds the retakes', () => {
  const { slots, claim } = fakeClaim({ maxClaims: 2 })
  claim.sync(true)
  slots.register({ name: MODEL_SEAT_KEY, priority: 999 }, () => null)
  const originalRegister = slots.register.bind(slots)
  slots.register = (options, component) => {
    const dispose = originalRegister(options, component)
    if (options.name === MODEL_SEAT_KEY) originalRegister({ name: MODEL_SEAT_KEY, priority: 999 }, () => null)
    return dispose
  }
  const before = slots.registrations.length
  claim.sync(true)
  assert.equal(claim.holding, false)
  // Exactly 2 retake registrations (plus the rival's on-top entries).
  const ours = slots.registrations.slice(before).filter((r) => r.priority < 0)
  assert.equal(ours.length, 2)
})

test('without entriesOfSlot the claim trusts its registration', () => {
  const slots = fakeSlots()
  delete slots.entriesOfSlot
  const claim = createSeatClaim({
    slots, slotKey: MODEL_SEAT_KEY, occupant: emptyOccupant, inject: emptyInject,
  })
  claim.sync(true)
  assert.equal(claim.holding, true)
  claim.sync(true)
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

  // Occupants are empty fragments in both seats.
  for (const key of [MODEL_SEAT_KEY, PERMISSION_SEAT_KEY]) {
    const entry = slots.entriesOfSlot(key)[0]
    assert.equal(entry.component({}).type, Symbol.for('react.fragment'))
  }

  gate.sync() // still AAID: no double registration
  assert.equal(slots.count(MODEL_SEAT_KEY), 1)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 1)

  verdict = { sessionId: 'native-2', isAaid: false }
  gate.sync()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
  assert.equal(slots.count(PERMISSION_SEAT_KEY), 0)

  verdict = undefined
  gate.sync()
  assert.equal(slots.count(MODEL_SEAT_KEY), 0)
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
  const hostCommand = { trigger: '/', name: 'command', candidates: async () => [] }
  const hostSkill = { trigger: '/', name: 'skill', candidates: async () => [] }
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

const aaidSource = { trigger: '/', name: 'aaid', candidates: async () => [] }
const AAID_VERDICT = { sessionId: 's-aaid', isAaid: true }

function fakeSlash(overrides = {}) {
  const triggers = fakeTriggers()
  const logs = []
  const isolation = installSlashIsolation({
    triggers,
    aaidSource,
    logger: (line) => logs.push(line),
    ...overrides,
  })
  return { triggers, logs, isolation }
}

test('slash wrapper hides non-AAID sources while staged AAID', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync(AAID_VERDICT)
  assert.notEqual(triggers.live.sources, original)
  assert.deepEqual([...triggers.live.sources], [aaidSource])
  assert.ok(triggers.registered.includes(aaidSource))
})

test('stand-down restores the exact original array object', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync(AAID_VERDICT)
  isolation.sync({ sessionId: 's-native', isAaid: false })
  assert.equal(triggers.live.sources, original)
  // Our source was unregistered: the original array holds only host sources.
  assert.deepEqual([...original], [triggers.hostCommand, triggers.hostSkill])
})

test('nested sync while active is a no-op (no double wrap)', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync(AAID_VERDICT)
  const wrapped = triggers.live.sources
  isolation.sync(AAID_VERDICT)
  isolation.sync(AAID_VERDICT)
  assert.equal(triggers.live.sources, wrapped)
  assert.equal(triggers.registered.length, 1)
  isolation.sync({ sessionId: 's-native', isAaid: false })
  assert.equal(triggers.live.sources, original)
})

test('re-activation after stand-down wraps again cleanly', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync(AAID_VERDICT)
  isolation.sync(undefined)
  assert.equal(triggers.live.sources, original)
  isolation.sync(AAID_VERDICT)
  assert.deepEqual([...triggers.live.sources], [aaidSource])
  isolation.sync(undefined)
  assert.equal(triggers.live.sources, original)
  assert.deepEqual([...original], [triggers.hostCommand, triggers.hostSkill])
})

test('dispose is idempotent and restores exactly once', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync(AAID_VERDICT)
  isolation.dispose()
  assert.equal(triggers.live.sources, original)
  isolation.dispose()
  assert.equal(triggers.live.sources, original)
  isolation.sync(AAID_VERDICT) // retired: no resurrection
  assert.equal(triggers.live.sources, original)
})

test('a native verdict never touches the live array', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync({ sessionId: 's-native', isAaid: false })
  isolation.sync(undefined)
  assert.equal(triggers.live.sources, original)
  assert.equal(triggers.registered.length, 0)
})

test('the staged verdict is authoritative; no second host read can stand it down', () => {
  const { triggers, isolation } = fakeSlash()
  const original = triggers.live.sources
  isolation.sync({ sessionId: 'someone-else', isAaid: true })
  assert.deepEqual([...triggers.live.sources], [aaidSource])
  isolation.sync(undefined)
  assert.equal(triggers.live.sources, original)
})

test('an absent live.sources logs once and passes through', () => {
  const logs = []
  const triggers = { live: {}, registerSource: () => () => {} }
  const isolation = installSlashIsolation({
    triggers,
    aaidSource,
    logger: (line) => logs.push(line),
  })
  isolation.sync(AAID_VERDICT)
  isolation.sync(AAID_VERDICT)
  assert.equal(logs.length, 1)
  assert.ok(logs[0].includes('live.sources'))
  assert.equal(triggers.live.sources, undefined)
  isolation.dispose() // must not throw
})

test('a frozen live object passes through and logs once', () => {
  const logs = []
  const triggers = {
    live: Object.freeze({ sources: [{ trigger: '/', name: 'command' }] }),
    registerSource: () => () => {},
  }
  const isolation = installSlashIsolation({
    triggers,
    aaidSource,
    logger: (line) => logs.push(line),
  })
  isolation.sync(AAID_VERDICT)
  assert.equal(triggers.live.sources[0].name, 'command')
  assert.equal(logs.length, 1)
})
