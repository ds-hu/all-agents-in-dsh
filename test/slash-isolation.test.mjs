/**
 * Slash isolation wraps live `/` sources in place so both `/` and DSH's
 * composer `+` button (`toggleSource('command')`) serve the agent's commands
 * and skills on AAID sessions, while preserving `@` and native sessions.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { filterAndRankCommands, installSlashIsolation } from '../.tmp/test-client/client/isolation/slash.js'

function fakeTriggers() {
  const command = {
    trigger: '/',
    name: 'command',
    candidates: async () => [{ name: 'native-cmd' }],
    matchEnter: async () => ({ claim: { name: 'native-cmd' } }),
    matchSpace: () => ({ claim: { name: 'native-cmd' } }),
    onPick: () => ({ text: '/native-cmd ' }),
    warm: () => {},
    lexicon: () => ['native-cmd'],
    header: () => [{ title: 'DSH' }],
  }
  const skill = {
    trigger: '/',
    name: 'skill',
    candidates: async () => [{ name: 'office-skill' }],
    onPick: () => ({ text: 'use office-skill' }),
  }
  const mention = {
    trigger: '@',
    name: 'reference',
    candidates: async () => [{ name: 'README.md' }],
  }
  const original = [command, skill, mention]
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
  return { triggers, original, command, skill, mention, live }
}

test('in-place wrapping keeps live.sources, command name, and @ intact while isolating AAID sessions', async () => {
  const { triggers, original, command, skill, mention, live } = fakeTriggers()
  const nativeCandidates = command.candidates
  const nativeMentionCandidates = mention.candidates
  const slash = installSlashIsolation({
    triggers,
    isAaid: (sessionId) => sessionId === 'aaid-1',
    candidates: async (_sessionId, req) => filterAndRankCommands([
      { name: '/review', description: 'Review diff', argumentHint: '<path>', kind: 'command' },
      { name: 'test', description: 'Run tests', kind: 'command' },
      { name: 'skill:release-notes', description: 'Release notes', kind: 'skill' },
    ], req?.query ?? '', req?.position),
  })

  slash.sync({ sessionId: 'aaid-1', isAaid: true })

  assert.equal(live.sources, original, 'live.sources array identity stays intact')
  assert.equal(command.name, 'command', 'command source keeps its name for the composer + button')
  assert.equal(mention.candidates, nativeMentionCandidates, '@ mention source is untouched')
  assert.notEqual(command.candidates, nativeCandidates, 'command source is wrapped in place')

  // AAID session gets agent commands + skills through `command`, silenced `skill`, passthrough enter/space.
  const rows = await command.candidates({ sessionId: 'aaid-1' }, { query: '', position: 'leading' })
  assert.deepEqual(rows.map((r) => r.name), ['review', 'test', 'skill:release-notes'])
  assert.deepEqual(await skill.candidates({ sessionId: 'aaid-1' }, { query: '' }), [])
  assert.equal(await command.matchEnter({ sessionId: 'aaid-1' }, '/review src', new AbortController().signal, { attachments: 0 }), undefined)
  assert.equal(command.matchSpace({ sessionId: 'aaid-1' }, '/review'), undefined)
  assert.deepEqual(command.onPick({ session: { sessionId: 'aaid-1' }, candidate: { name: '/review' } }), { text: '/review ' })
  assert.equal(command.lexicon({ sessionId: 'aaid-1' }), undefined)
  assert.equal(command.header({ sessionId: 'aaid-1' }, { query: '' }), undefined)

  // Non-AAID session passes through untouched.
  assert.deepEqual(await command.candidates({ sessionId: 'std-1' }, { query: '' }), [{ name: 'native-cmd' }])
  assert.deepEqual(await skill.candidates({ sessionId: 'std-1' }, { query: '' }), [{ name: 'office-skill' }])
  assert.deepEqual(await command.matchEnter({ sessionId: 'std-1' }, '/native-cmd', new AbortController().signal, { attachments: 0 }), { claim: { name: 'native-cmd' } })
  assert.deepEqual(command.onPick({ session: { sessionId: 'std-1' }, candidate: { name: 'native-cmd' } }), { text: '/native-cmd ' })
  assert.deepEqual(command.lexicon({ sessionId: 'std-1' }), ['native-cmd'])
  assert.deepEqual(command.header({ sessionId: 'std-1' }, { query: '' }), [{ title: 'DSH' }])

  // Dispose restores exact originals.
  slash.dispose()
  assert.equal(command.candidates, nativeCandidates)
})

test('filterAndRankCommands normalizes names, dedupes, ranks prefix hits, and hides hints inline', () => {
  const rows = [
    { name: 'skill:release-notes', description: 'Notes', kind: 'skill' },
    { name: '/review', description: 'Review', argumentHint: '<path>', kind: 'command' },
    { name: 'review', description: 'Duplicate', kind: 'command' },
    { name: 'rev-check', description: 'Check', kind: 'command' },
    { name: 'test', description: 'Run tests', kind: 'command' },
  ]
  assert.deepEqual(
    filterAndRankCommands(rows, '', 'leading').map((r) => r.name),
    ['review', 'rev-check', 'test', 'skill:release-notes'],
  )
  assert.deepEqual(
    filterAndRankCommands(rows, 'rev', 'leading').map((r) => r.name),
    ['review', 'rev-check'],
  )
  assert.deepEqual(
    filterAndRankCommands(rows, '', 'inline').map((r) => r.name),
    ['rev-check', 'test', 'skill:release-notes'],
  )
})

test('absent live.sources fails open without throwing and logs once', () => {
  const logs = []
  const triggers = { registerSource: () => () => {} }
  const slash = installSlashIsolation({
    triggers,
    isAaid: () => true,
    candidates: async () => [],
    logger: (line) => logs.push(line),
  })
  slash.sync({ sessionId: 'aaid-1', isAaid: true })
  slash.sync({ sessionId: 'aaid-1', isAaid: true })
  assert.equal(logs.length, 1)
  slash.dispose()
})

test('PR 11: late-registered / source is wrapped, original this is preserved, and 2 reloads restore cleanly', async () => {
  const { triggers, command } = fakeTriggers()
  command.tag = 'orig-this'
  const origFn = command.candidates
  command.candidates = async function () {
    return [{ name: this.tag }]
  }
  const boundOrig = command.candidates

  const first = installSlashIsolation({ triggers, isAaid: (id) => id === 'aaid-1', candidates: async () => [{ name: 'ext' }] })
  first.sync({ sessionId: 'aaid-1', isAaid: true })
  const late = { trigger: '/', name: 'late-skill', candidates: async () => [{ name: 'late-native' }] }
  const lateOrig = late.candidates
  triggers.registerSource(late)
  first.sync({ sessionId: 'aaid-1', isAaid: true })

  // Non-AAID preserves `this`.
  assert.deepEqual(await command.candidates({ sessionId: 'std-1' }, { query: '' }), [{ name: 'orig-this' }])
  assert.deepEqual(await late.candidates({ sessionId: 'aaid-1' }, { query: '' }), [])

  // Reload 2x: disposing second restores the exact original functions.
  const second = installSlashIsolation({ triggers, isAaid: (id) => id === 'aaid-1', candidates: async () => [{ name: 'ext2' }] })
  second.sync({ sessionId: 'aaid-1', isAaid: true })
  assert.deepEqual(await command.candidates({ sessionId: 'aaid-1' }, { query: '' }), [{ name: 'ext2' }])
  first.dispose()
  second.dispose()
  assert.equal(command.candidates, boundOrig)
  assert.equal(late.candidates, lateOrig)
  void origFn
})

test('only the native file action opens the picker, even when a provider has /file', async () => {
  const { command, triggers } = fakeTriggers()
  const session = { sessionId: 's' }
  const file = { ui: { kind: 'action' }, label: () => '文件', available: () => true }
  const slash = installSlashIsolation({
    triggers, isAaid: () => true,
    commandUi: () => ({ live: { contributions: new Map([['file', file], ['goal', file]]) } }),
    candidates: async () => [{ name: 'file' }],
  })
  slash.sync({ ...session, isAaid: true })
  const rows = await command.candidates(session)
  assert.equal(rows.length, 2)
  assert.deepEqual(command.onPick({ session, candidate: rows[0] }), { text: '/native-cmd ' })
  assert.deepEqual(command.onPick({ session, candidate: rows[1] }), { text: '/file ' })
  file.available = () => false
  assert.deepEqual(await command.candidates(session), [{ name: 'file' }])
  slash.dispose()
})
