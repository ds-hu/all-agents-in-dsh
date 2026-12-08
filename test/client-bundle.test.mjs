/**
 * The browser artifact's ABI.
 *
 * The client bundle is not an ES module and not a plain script: DSH's lazy module
 * loader calls a factory with a fixed `require` table. Getting the envelope wrong
 * fails at *load* time in the user's browser, where no CI log reaches, so the
 * envelope, the external table and the absence of Node builtins are all pinned.
 *
 * @module all-agents-in-dsh/test/client-bundle
 */

import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { ROOT, readRepoFile } from './helpers.mjs'

/** Host-provided modules the bundle may require; anything else must be inlined. */
const PLATFORM_REQUIRES = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-dockkit',
  'zod',
])

const bundle = await readRepoFile('lib/client.js')

test('the bundle registers itself with the loader under its package name', () => {
  assert.ok(
    bundle.includes('window.__ModuleLoader__.load({ id: "all-agents-in-dsh", factory: (require) => {'),
    'the banner must carry the package name the registry keys manifests by',
  )
  assert.ok(bundle.trimEnd().endsWith('return module.exports; } });'))
})

test('the bundle is CommonJS throughout', () => {
  assert.doesNotMatch(bundle, /^\s*import\s+[^(]/m, 'no ESM import statements may survive')
  assert.doesNotMatch(bundle, /^\s*export\s+(default|const|function|class|\{)/m, 'no ESM export statements may survive')
  assert.doesNotMatch(bundle, /\bimport\.meta\b/, 'import.meta has no meaning inside the loader factory')
})

test('every require resolves through the platform table', () => {
  const required = new Set([...bundle.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1]))
  for (const name of required) {
    assert.ok(PLATFORM_REQUIRES.has(name), `unexpected require: ${name}`)
  }
  assert.ok(required.has('react'), 'the bundle must take React from the host, not bundle its own copy')
})

test('no Node builtin leaks into the browser bundle', () => {
  assert.doesNotMatch(bundle, /require\(\s*["']node:/)
  assert.doesNotMatch(bundle, /from\s+["']node:/)
})

test('the artifact stays small enough to load synchronously', async () => {
  const info = await stat(join(ROOT, 'lib/client.js'))
  assert.ok(info.size > 0)
  assert.ok(info.size < 2 * 1024 * 1024, `${info.size} bytes`)
})
