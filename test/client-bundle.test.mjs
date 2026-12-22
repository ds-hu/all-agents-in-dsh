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
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives/client',
  'zod',
])

const bundle = await readRepoFile('lib/client.js')

test('the bundle registers itself with the loader under its package name', () => {
  // The registry keys manifests by package name, so the id inside the envelope is
  // the load-bearing part; its position within the preamble is not.
  assert.ok(bundle.includes('window.__ModuleLoader__.load('), 'no loader envelope')
  assert.ok(bundle.includes('"all-agents-in-dsh"'), 'the envelope must carry the package name')
  assert.ok(bundle.includes('factory: (require) =>'), 'the envelope must hand the factory a require')
  // The footer closes the factory; the bundler may re-indent it and append a
  // sourcemap comment, so the check is on structure, not on whitespace.
  const normalized = bundle.replace(/\/\/# sourceMappingURL=.*$/m, '').replace(/\s+/g, ' ').trim()
  assert.ok(
    normalized.endsWith('return module.exports; } });'),
    JSON.stringify(normalized.slice(-90)),
  )
  const registeredAt = bundle.indexOf('__ModuleLoader__')
  assert.ok(registeredAt >= 0 && registeredAt < 4_000, 'the envelope must come first')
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
  // Whatever the bundle renders must come from the host's React, never a copy:
  // a second React would break hooks and render a second theme.
  const drawsJsx = /\bjsx(?:DEV)?\(/.test(bundle)
  if (drawsJsx) {
    assert.ok(
      required.has('react/jsx-runtime') || required.has('react'),
      'JSX in the bundle must resolve React through the host require table',
    )
  }
})

test('the bundle embeds the agent marks without naming a CDN host', () => {
  // Provenance URLs live only in the sync script / generated-file header;
  // the shipped bundle carries the SVG strings, never a CDN host name.
  for (const slug of ['claudecode-color', 'codex-color', 'cursor']) {
    assert.ok(bundle.includes(slug), `missing bundled mark ${slug}`)
  }
})

test('the bundle reaches DSH atoms through the single declared external', () => {
  // Client UI is DSH's, not a vendored copy: only the primitives package is
  // allowed, and store/dockkit packages stay out of the browser artifact.
  const banned = [
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-dockkit',
  ]
  const required = new Set([...bundle.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1]))
  for (const name of banned) {
    assert.ok(!required.has(name), `bundle must not require: ${name}`)
    assert.ok(!bundle.includes(name), `bundle text must not mention: ${name}`)
  }
  assert.ok(required.has('@deepseek-ai/dsh-client-ui-primitives/client'), 'native atoms resolve through the host')
})

test('the bundle is the new client tree, not the deleted v1', () => {
  assert.ok(bundle.includes('all-agents-in-dsh/ui'), 'missing AAID style marker (src/client/ui/styles.ts)')
  assert.ok(bundle.includes('composer.agent'), 'missing aaid locale key composer.agent (src/client/ui/locales.ts)')
})

test('no Node builtin leaks into the browser bundle', () => {
  assert.doesNotMatch(bundle, /require\(\s*["']node:/)
  assert.doesNotMatch(bundle, /from\s+["']node:/)
})

test('brand marks are vendored: no runtime CDN fetch in the bundle', () => {
  assert.ok(!bundle.includes('unpkg.com'), 'bundle must not reference unpkg.com')
  assert.ok(!bundle.includes('raw.githubusercontent.com'), 'bundle must not reference raw.githubusercontent.com')
  assert.ok(bundle.includes('claudecode-color'), 'bundled claudecode-color mark must ship in the bundle')
})

test('the artifact stays small enough to load synchronously', async () => {
  const info = await stat(join(ROOT, 'lib/client.js'))
  assert.ok(info.size > 0)
  assert.ok(info.size < 2 * 1024 * 1024, `${info.size} bytes`)
})
