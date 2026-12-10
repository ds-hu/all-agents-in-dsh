/**
 * The staged-session verdict (`src/client/verdict.ts`): pure logic over the
 * rc.5 session-list snapshot, exercised here with hand-built snapshots.
 *
 * Loaded straight from the TypeScript source (Node's type stripping): the
 * client cutover that wires these modules into the bundle has not landed yet,
 * so there is no built artifact to import.
 *
 * @module all-agents-in-dsh/test/verdict
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AAID_PRESET_ID,
  rowAgentPreset,
  stagedIsAaid,
  stagedSessionOf,
  stagedVerdict,
} from '../.tmp/test-client/client/verdict.js'

const row = (overrides = {}) => ({
  projectionValues: { agentPreset: 'standard' },
  retainedBy: { mainView: 0 },
  ...overrides,
})

test('AAID_PRESET_ID is the preset id the session list reports', () => {
  assert.equal(AAID_PRESET_ID, 'aaid')
})

test('rowAgentPreset reads projectionValues.agentPreset first', () => {
  assert.equal(rowAgentPreset(row({ projectionValues: { agentPreset: 'aaid' } })), 'aaid')
  assert.equal(rowAgentPreset(row({ projectionValues: { agentPreset: null } })), null)
})

test('rowAgentPreset falls back to the top-level agentPreset', () => {
  assert.equal(rowAgentPreset({ agentPreset: 'aaid' }), 'aaid')
  assert.equal(rowAgentPreset({ agentPreset: null }), null)
  assert.equal(
    rowAgentPreset({ agentPreset: 'aaid', projectionValues: { agentPreset: 'standard' } }),
    'standard',
  )
})

test('rowAgentPreset is undefined (not loaded) for silent rows', () => {
  assert.equal(rowAgentPreset(undefined), undefined)
  assert.equal(rowAgentPreset({}), undefined)
  assert.equal(rowAgentPreset({ projectionValues: {} }), undefined)
  assert.equal(rowAgentPreset({ projectionValues: null }), undefined)
})

test('an undefined snapshot stages nothing', () => {
  assert.equal(stagedSessionOf(undefined), undefined)
  assert.equal(stagedVerdict(undefined), undefined)
  assert.equal(stagedIsAaid(undefined), false)
})

test('the main-view row is staged (retainedBy.mainView > 0)', () => {
  const snapshot = {
    ids: ['s-native', 's-aaid'],
    byId: {
      's-native': row({ retainedBy: { mainView: 1 } }),
      's-aaid': row({ projectionValues: { agentPreset: 'aaid' } }),
    },
  }
  assert.equal(stagedSessionOf(snapshot).sessionId, 's-native')
  assert.deepEqual(stagedVerdict(snapshot), { sessionId: 's-native', isAaid: false })
})

test('an AAID main-view row verdicts AAID', () => {
  const snapshot = {
    ids: ['s1'],
    byId: { s1: row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 2 } }) },
  }
  assert.deepEqual(stagedVerdict(snapshot), { sessionId: 's1', isAaid: true })
  assert.equal(stagedIsAaid(snapshot), true)
})

test('no main-view row stands down (no main view)', () => {
  const snapshot = {
    ids: ['s1', 's2'],
    byId: {
      s1: row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 0 } }),
      s2: row({ retainedBy: {} }),
    },
  }
  assert.equal(stagedSessionOf(snapshot), undefined)
  assert.equal(stagedVerdict(snapshot), undefined)
})

test('ids order breaks ties between retained rows (ring of rows)', () => {
  const snapshot = {
    ids: ['second', 'first'],
    byId: {
      first: row({ retainedBy: { mainView: 1 } }),
      second: row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 1 } }),
    },
  }
  // Display order wins over byId key order: 'second' is listed first.
  assert.equal(stagedSessionOf(snapshot).sessionId, 'second')
  assert.equal(stagedVerdict(snapshot).isAaid, true)
})

test('byId rows outside ids are still candidates (retained-scope rows)', () => {
  const snapshot = {
    ids: ['listed'],
    byId: {
      listed: row({ retainedBy: { mainView: 0 } }),
      unlisted: row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 1 } }),
    },
  }
  assert.equal(stagedSessionOf(snapshot).sessionId, 'unlisted')
  assert.equal(stagedVerdict(snapshot).isAaid, true)
})

test('a null preset is a definitive non-AAID answer, never a fallback', () => {
  const snapshot = {
    ids: ['s1'],
    byId: { s1: row({ projectionValues: { agentPreset: null }, retainedBy: { mainView: 1 } }) },
  }
  assert.deepEqual(stagedVerdict(snapshot), { sessionId: 's1', isAaid: false })
  // The caller-held presetOf must not override a loaded null.
  assert.equal(stagedVerdict(snapshot, () => true).isAaid, false)
})

test('an undefined preset falls back to presetOf, never guesses', () => {
  const snapshot = {
    ids: ['s1'],
    byId: { s1: { retainedBy: { mainView: 1 } } },
  }
  assert.deepEqual(stagedVerdict(snapshot), { sessionId: 's1', isAaid: false })
  assert.equal(stagedVerdict(snapshot, () => true).isAaid, true)
  assert.equal(stagedVerdict(snapshot, () => undefined).isAaid, false)
  assert.equal(stagedVerdict(snapshot, (id) => id === 's1').isAaid, true)
})

test('a subagent origin stands down even on an AAID preset', () => {
  const snapshot = {
    ids: ['child'],
    byId: {
      child: row({
        origin: 'subagent',
        projectionValues: { agentPreset: 'aaid' },
        retainedBy: { mainView: 1 },
      }),
    },
  }
  const staged = stagedSessionOf(snapshot)
  assert.equal(staged.sessionId, 'child')
  assert.equal(staged.subagent, true)
  assert.equal(stagedVerdict(snapshot), undefined)
  assert.equal(stagedIsAaid(snapshot), false)
})

test('an explicit current id wins over the main-view ring', () => {
  const snapshot = {
    ids: ['ring-aaid'],
    current: 'picked-native',
    byId: {
      'ring-aaid': row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 1 } }),
      'picked-native': row({ retainedBy: { mainView: 0 } }),
    },
  }
  assert.equal(stagedSessionOf(snapshot).sessionId, 'picked-native')
  assert.equal(stagedVerdict(snapshot).isAaid, false)
})

test('currentSessionId overrides snapshot.current and the ring', () => {
  const snapshot = {
    ids: ['ring'],
    current: 'snapshot-current',
    byId: {
      ring: row({ retainedBy: { mainView: 1 } }),
      'snapshot-current': row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 1 } }),
      adapter: row({ projectionValues: { agentPreset: 'aaid' } }),
    },
  }
  assert.equal(stagedSessionOf(snapshot, 'adapter').sessionId, 'adapter')
  assert.equal(stagedVerdict(snapshot, undefined, 'adapter').isAaid, true)
})

test('a current id with no row stands down (never guesses subagent)', () => {
  const snapshot = {
    ids: ['ring-aaid'],
    byId: {
      'ring-aaid': row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 1 } }),
    },
  }
  assert.equal(stagedSessionOf(snapshot, 'missing'), undefined)
  assert.equal(stagedVerdict(snapshot, undefined, 'missing'), undefined)
  assert.equal(stagedIsAaid(snapshot, undefined, 'missing'), false)
})

test('snapshot.currentAddress marks a subagent route from current', () => {
  const snapshot = {
    ids: ['s1'],
    current: 's1',
    currentAddress: { childId: 'c1' },
    byId: { s1: row({ projectionValues: { agentPreset: 'aaid' } }) },
  }
  assert.equal(stagedSessionOf(snapshot).subagent, true)
  assert.equal(stagedVerdict(snapshot), undefined)
})

test('snapshot phase does not affect the verdict', () => {
  const snapshot = {
    phase: 'ready',
    ids: ['s1'],
    byId: { s1: row({ projectionValues: { agentPreset: 'aaid' }, retainedBy: { mainView: 1 } }) },
  }
  assert.equal(stagedVerdict(snapshot).isAaid, true)
})
