/**
 * Slash isolation owns the staged verdict: a transient re-read of the host
 * services must not restore native sources while AAID controls are mounted.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { installSlashIsolation } from '../.tmp/test-client/client/isolation/slash.js'

function fakeTriggers() {
  const native = { trigger: '/', name: 'command', candidates: async () => [] }
  const original = [native]
  const live = { sources: original }
  const triggers = {
    live,
    registerSource(source) {
      live.sources.push(source)
      return () => {
        const at = live.sources.indexOf(source)
        if (at >= 0) live.sources.splice(at, 1)
      }
    },
  }
  return { triggers, original, native, live }
}

const aaidSource = { trigger: '/', name: 'aaid', candidates: async () => [] }

test('AAID staging installs only the AAID source; stand-down restores the exact array', () => {
  const { triggers, original, native, live } = fakeTriggers()
  const slash = installSlashIsolation({ triggers, aaidSource })
  slash.sync({ sessionId: 's1', isAaid: true })
  assert.notEqual(live.sources, original, 'the live slot is a new AAID-only array')
  assert.deepEqual(live.sources, [aaidSource])
  slash.sync(undefined)
  assert.equal(live.sources, original, 'the exact original array object is restored')
  assert.deepEqual(live.sources, [native], 'the AAID source registration is gone')
  slash.dispose()
})

test('non-AAID sync never touches the native roster', () => {
  const { triggers, original, live } = fakeTriggers()
  const slash = installSlashIsolation({ triggers, aaidSource })
  slash.sync({ sessionId: 's1', isAaid: false })
  assert.equal(live.sources, original)
  slash.dispose()
})
