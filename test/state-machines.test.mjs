/**
 * Pure state-machine tables.
 *
 * Every machine is asserted exhaustively: for every state × event either
 * the transition is legal (and lands in the union) or it returns
 * `{ ok: false, code: 'ILLEGAL_TRANSITION' }`. On top of the tables: the
 * semantic pins (abort/error reachable from every active turn state,
 * no `streaming → idle` skip, no double interaction resolution), the
 * preset-verdict matrix, and a seeded 500-step random walk per machine.
 *
 * @module all-agents-in-dsh/test/state-machines
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CONNECTION_EVENTS,
  CONNECTION_STATES,
  CONNECTION_TRANSITIONS,
  INTERACTION_EVENTS,
  INTERACTION_STATES,
  INTERACTION_TRANSITIONS,
  SESSION_BINDING_EVENTS,
  SESSION_BINDING_STATES,
  SESSION_BINDING_TRANSITIONS,
  TURN_ACTIVE_STATES,
  TURN_EVENTS,
  TURN_STATES,
  TURN_TERMINAL_STATES,
  TURN_TRANSITIONS,
  canCall,
  connectionEvent,
  initialConnectionState,
  initialInteractionState,
  initialSessionBindingState,
  initialTurnState,
  interactionEvent,
  isAaidPreset,
  isBound,
  isConnectionState,
  isInteractionLive,
  isInteractionState,
  isPresetVerdict,
  isSessionBindingState,
  isTurnActive,
  isTurnState,
  isTurnTerminal,
  presetVerdict,
  sessionBindingEvent,
  tableTargetsValid,
  turnEvent,
} from '../lib/shared/state-machines.js'

/** Assert one machine's full state × event matrix against its table. */
function assertExhaustive({ states, events, table, transition, name }) {
  assert.equal(tableTargetsValid(table, states), true, `${name}: table targets must be known states`)
  for (const state of states) {
    for (const event of events) {
      const expected = table[state]?.[event] ?? table['*']?.[event]
      const result = transition(state, event)
      if (expected === undefined) {
        assert.deepEqual(result, { ok: false, code: 'ILLEGAL_TRANSITION' }, `${name}: ${state} + ${event} must be illegal`)
      } else {
        assert.deepEqual(result, { ok: true, state: expected }, `${name}: ${state} + ${event}`)
        assert.ok(states.includes(result.state), `${name}: ${state} + ${event} stays in union`)
      }
    }
  }
}

test('connection machine: exhaustive table', () => {
  assertExhaustive({
    states: CONNECTION_STATES, events: CONNECTION_EVENTS,
    table: CONNECTION_TRANSITIONS, transition: connectionEvent, name: 'connection',
  })
  assert.equal(initialConnectionState(), 'disconnected')
  assert.equal(canCall('connected'), true)
  for (const s of CONNECTION_STATES) assert.equal(canCall(s), s === 'connected', s)
  // Spotlight pins.
  assert.equal(connectionEvent('disconnected', 'connect-requested').state, 'connecting')
  assert.deepEqual(connectionEvent('connected', 'connect-succeeded'), { ok: false, code: 'ILLEGAL_TRANSITION' })
  assert.equal(connectionEvent('connected', 'lost').state, 'reconnecting')
  assert.equal(connectionEvent('failed', 'retry').state, 'connecting')
})

test('binding machine: exhaustive table, create-fail is recoverable', () => {
  assertExhaustive({
    states: SESSION_BINDING_STATES, events: SESSION_BINDING_EVENTS,
    table: SESSION_BINDING_TRANSITIONS, transition: sessionBindingEvent, name: 'binding',
  })
  assert.equal(initialSessionBindingState(), 'unbound')
  assert.equal(isBound('bound'), true)
  assert.equal(isBound('failed'), false)
  // Old bug #5: a failed open must not lock the Session — retry is legal.
  assert.equal(sessionBindingEvent('creating', 'create-failed').state, 'failed')
  assert.equal(sessionBindingEvent('failed', 'create-requested').state, 'creating')
  assert.equal(sessionBindingEvent('detached', 'attach-requested').state, 'creating')
})

test('turn machine: exhaustive table, abort/error from every active state', () => {
  assertExhaustive({
    states: TURN_STATES, events: TURN_EVENTS,
    table: TURN_TRANSITIONS, transition: turnEvent, name: 'turn',
  })
  assert.equal(initialTurnState(), 'idle')
  for (const state of TURN_ACTIVE_STATES) {
    assert.equal(turnEvent(state, 'abort-requested').state, 'aborted', `${state} abort`)
    assert.equal(turnEvent(state, 'error').state, 'failed', `${state} error`)
    assert.equal(isTurnActive(state), true, state)
    assert.equal(isTurnTerminal(state), false, state)
  }
  for (const state of TURN_TERMINAL_STATES) {
    assert.equal(isTurnTerminal(state), true, state)
    assert.equal(turnEvent(state, 'abort-requested').ok, false, `${state} cannot re-abort`)
    assert.equal(turnEvent(state, 'error').ok, false, `${state} cannot re-fail`)
    assert.equal(turnEvent(state, 'reset').state, 'idle', `${state} reset`)
  }
  assert.equal(isTurnActive('idle'), false)
  // Spotlight pins: no settlement skip, happy path walks the whole chain.
  assert.equal(turnEvent('streaming', 'reset').ok, false)
  assert.equal(turnEvent('idle', 'opened').state, 'opening')
  assert.equal(turnEvent('opening', 'sent').state, 'sending')
  assert.equal(turnEvent('sending', 'stream-started').state, 'streaming')
  assert.equal(turnEvent('streaming', 'tool-wait').state, 'awaiting-tools')
  assert.equal(turnEvent('awaiting-tools', 'tool-done').state, 'streaming')
  assert.equal(turnEvent('streaming', 'stream-ended').state, 'settling')
  assert.equal(turnEvent('settling', 'completed').state, 'completed')
  assert.equal(turnEvent('completed', 'reset').state, 'idle')
})

test('interaction machine: exhaustive table, resolving twice is illegal', () => {
  assertExhaustive({
    states: INTERACTION_STATES, events: INTERACTION_EVENTS,
    table: INTERACTION_TRANSITIONS, transition: interactionEvent, name: 'interaction',
  })
  assert.equal(initialInteractionState(), 'none')
  assert.equal(isInteractionLive('queued'), true)
  assert.equal(isInteractionLive('showing'), true)
  assert.equal(isInteractionLive('answered'), false)
  assert.equal(interactionEvent('showing', 'answered').state, 'answered')
  for (const terminal of ['answered', 'cancelled', 'expired']) {
    assert.equal(interactionEvent(terminal, 'answered').ok, false, `${terminal} cannot re-answer`)
    assert.equal(interactionEvent(terminal, 'cancelled').ok, false, terminal)
    assert.equal(interactionEvent(terminal, 'reset').state, 'none', terminal)
  }
})

test('preset verdict matrix incl. undefined/empty/whitespace', () => {
  const cases = [
    ['aaid', 'aaid'],
    ['standard', 'other'],
    ['ptc', 'other'],
    ['minimal', 'other'],
    ['my-custom-preset', 'other'],
    ['AAID', 'other'],
    [' aaid ', 'other'],
    [undefined, 'unknown'],
    ['', 'unknown'],
    ['   ', 'unknown'],
    ['\t\n ', 'unknown'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(presetVerdict(input), expected, JSON.stringify(input))
    assert.equal(isAaidPreset(presetVerdict(input)), expected === 'aaid', JSON.stringify(input))
    assert.equal(isPresetVerdict(presetVerdict(input)), true, JSON.stringify(input))
  }
  assert.equal(isPresetVerdict('bogus'), false)
  assert.equal(isPresetVerdict(undefined), false)
})

test('runtime state guards accept only union members', () => {
  for (const s of CONNECTION_STATES) assert.equal(isConnectionState(s), true, s)
  for (const s of SESSION_BINDING_STATES) assert.equal(isSessionBindingState(s), true, s)
  for (const s of TURN_STATES) assert.equal(isTurnState(s), true, s)
  for (const s of INTERACTION_STATES) assert.equal(isInteractionState(s), true, s)
  for (const bad of ['', 'bogus', undefined, null, 42, {}]) {
    assert.equal(isConnectionState(bad), false, String(bad))
    assert.equal(isSessionBindingState(bad), false, String(bad))
    assert.equal(isTurnState(bad), false, String(bad))
    assert.equal(isInteractionState(bad), false, String(bad))
  }
})

/** Deterministic LCG (Numerical Recipes constants) — no Math.random. */
function makeLcg(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** 500 random events; illegal ones are expected and must be `{ok:false}`. */
function randomWalk({ events, transition, initial, guard, name }) {
  const rng = makeLcg(0xaa1d)
  let state = initial()
  let legal = 0
  for (let step = 0; step < 500; step += 1) {
    const event = events[Math.floor(rng() * events.length)]
    const result = transition(state, event)
    if (result.ok) {
      legal += 1
      state = result.state
    } else {
      assert.deepEqual(result, { ok: false, code: 'ILLEGAL_TRANSITION' }, `${name} step ${step}`)
    }
    assert.equal(guard(state), true, `${name} step ${step}: ${state} left the union`)
  }
  assert.ok(legal > 0, `${name}: walk never moved`)
  return legal
}

test('500-step seeded random walks stay inside every union', () => {
  const walks = [
    randomWalk({ events: CONNECTION_EVENTS, transition: connectionEvent, initial: initialConnectionState, guard: isConnectionState, name: 'connection' }),
    randomWalk({ events: SESSION_BINDING_EVENTS, transition: sessionBindingEvent, initial: initialSessionBindingState, guard: isSessionBindingState, name: 'binding' }),
    randomWalk({ events: TURN_EVENTS, transition: turnEvent, initial: initialTurnState, guard: isTurnState, name: 'turn' }),
    randomWalk({ events: INTERACTION_EVENTS, transition: interactionEvent, initial: initialInteractionState, guard: isInteractionState, name: 'interaction' }),
  ]
  // The walks must actually exercise legal transitions, not just reject.
  for (const legal of walks) assert.ok(legal >= 20, `only ${legal} legal steps`)
})

test('transitions never throw on garbage input', () => {
  for (const fn of [connectionEvent, sessionBindingEvent, turnEvent, interactionEvent]) {
    assert.doesNotThrow(() => fn('bogus-state', 'bogus-event'))
    assert.equal(fn('bogus-state', 'bogus-event').ok, false)
  }
})
