/**
 * Shared helpers for the dependency-free test suite.
 *
 * The suite runs against the **built** output (`lib/`), not the sources: what
 * ships is what CI can break silently (declaration emit, path rewriting, the
 * bundle's `require` table), so the tests exercise that artifact.
 *
 * @module all-agents-in-dsh/test/helpers
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Repository root, derived from this file's location. */
export const ROOT = new URL('../', import.meta.url).pathname

/**
 * Read one repository file as UTF-8 text.
 *
 * @param relative - path from the repository root.
 * @returns file contents.
 */
export async function readRepoFile(relative) {
  return readFile(join(ROOT, relative), 'utf8')
}

/**
 * Run one callback with an isolated, disposable `$DSH_HOME`.
 *
 * The plugin derives its state path from the DSH home; isolating it keeps the
 * tests from touching a developer's real profile.
 *
 * @param {(context: { home: string }) => Promise<void>} body - test body.
 */
export async function withTempDshHome(body) {
  const previous = process.env['DSH_HOME']
  const home = await mkdtemp(join(tmpdir(), 'aaid-test-'))
  process.env['DSH_HOME'] = home
  try {
    await body({ home })
  } finally {
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
}

/**
 * Run one callback with an isolated, disposable directory.
 *
 * @param {(dir: string) => Promise<void>} body - test body.
 */
export async function withTempDir(body) {
  const dir = await mkdtemp(join(tmpdir(), 'aaid-fixture-'))
  try {
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
