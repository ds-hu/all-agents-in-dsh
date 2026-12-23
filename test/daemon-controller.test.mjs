/**
 * Unit tests for `DaemonController` concurrency guarding.
 * @module all-agents-in-dsh/test/daemon-controller
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DaemonController } from '../lib/host/paseo/daemon-controller.js'

test('DaemonController refuses a concurrent lifecycle verb while one is in flight', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aaid-daemon-mutex-'))
  let releaseFirst = () => {}
  const started = new Promise((resolve) => {
    const first = new Promise((done) => { releaseFirst = done })
    void resolve({ first })
  })
  let calls = 0
  try {
    const { first } = await started
    const controller = new DaemonController({
      home,
      bin: 'paseo',
      controlEnabled: true,
      timeoutMs: 5_000,
      run: async () => {
        calls += 1
        await first
        return { code: 1, stdout: '', stderr: 'stub exit', timedOut: false }
      },
    })
    const run1 = controller.run('start')
    // Yield so run1 enters the runner and holds the mutex.
    await new Promise((resolve) => setTimeout(resolve, 25))
    const run2 = await controller.run('start')
    assert.equal(run2.error, 'busy')
    assert.equal(calls, 1)
    releaseFirst()
    await run1
    controller.dispose()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
