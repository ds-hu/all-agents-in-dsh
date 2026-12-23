/**
 * The published shape of the package.
 *
 * Every assertion here corresponds to a bug that ships silently: a missing
 * `exports` subpath makes the Loader unable to resolve the preset, a `files` glob
 * that misses an asset makes the plugin page render without its detail image, and
 * a patch row naming a package that is not an export makes the profile fail to
 * boot with a message that does not mention this plugin at all.
 *
 * @module all-agents-in-dsh/test/packaging
 */

import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { ROOT, readRepoFile } from './helpers.mjs'

/** The parsed manifest. */
const manifest = JSON.parse(await readRepoFile('package.json'))

/**
 * Read the `- id:` rows of one patch file.
 *
 * The patch files are declarative YAML with a deliberately small shape, so the
 * tests read them with a 15-line scanner instead of adding a YAML dependency to
 * the published package.
 *
 * @param {string} text - patch file contents.
 * @returns {Array<{id: string, name: string}>} rows in file order.
 */
function patchRows(text) {
  const rows = []
  let current
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '')
    const id = /^\s*-\s*id:\s*(\S+)\s*$/.exec(line)
    if (id !== null) {
      current = { id: id[1], name: '' }
      rows.push(current)
      continue
    }
    const name = /^\s+name:\s*(.+?)\s*$/.exec(line)
    if (name !== null && current !== undefined && current.name === '') {
      current.name = name[1].replace(/^['"]|['"]$/g, '')
    }
  }
  return rows
}

test('the package is the unscoped name the user installs', () => {
  assert.equal(manifest.name, 'all-agents-in-dsh')
  assert.equal(manifest.type, 'module')
  // The release line this manifest belongs to. Bumping the major/minor is a
  // deliberate act: it changes the acceptance document's title and the tag the
  // publish workflow expects, so the test names the line instead of allowing any.
  // A patch release stays on the line, which is why the patch is not pinned here.
  // v0.10.0 embeds Paseo's pure Agent core in-process (`lib/paseo-engine.mjs`)
  // with zero manual daemon setup and zero default tool/prompt/skill injection.
  assert.match(manifest.version, /^0\.10\./)
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.private, undefined)
})

test('every entry point the Loader needs is an export', () => {
  const exports = manifest.exports ?? {}
  for (const subpath of ['.', './preset', './client', './icon', './package.json']) {
    assert.ok(subpath in exports, `missing export ${subpath}`)
  }
  // Client bundles are resolved by the browser module registry, so the client
  // export must be reachable without a condition the loader does not send.
  const client = exports['./client']
  assert.ok(typeof client === 'string' || typeof client['default'] === 'string', JSON.stringify(client))
})

test('both locale documents are reachable through the exports map', async () => {
  const exports = manifest.exports ?? {}
  const localeSubpaths = Object.keys(exports).filter(path => path.startsWith('./locale/'))
  assert.ok(localeSubpaths.length > 0, 'the locale directory must be exported')
  const wildcard = localeSubpaths.includes('./locale/*.json')
  const covered = (language) => wildcard
    || localeSubpaths.includes(`./locale/${language}.json`)
    || (localeSubpaths.includes('./locale/*') )
  for (const language of ['en', 'zh']) {
    assert.ok(covered(language), `locale/${language}.json is not exported`)
    const info = await stat(join(ROOT, `locale/${language}.json`))
    assert.equal(info.isFile(), true, `locale/${language}.json`)
  }
})

test('the bundle patch list names files that exist', async () => {
  const patches = manifest.dsh?.bundle?.patch
  assert.ok(Array.isArray(patches))
  assert.ok(patches.includes('./cordis.patch.yml'))
  assert.ok(patches.some(path => path.includes('presets/')))
  for (const patch of patches) {
    const info = await stat(join(ROOT, patch))
    assert.equal(info.isFile(), true, patch)
  }
})

test('the host patch row inserts exactly this package', async () => {
  const rows = patchRows(await readRepoFile('cordis.patch.yml'))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'all-agents-in-dsh')
  assert.doesNotMatch(await readRepoFile('cordis.patch.yml'), /^\s*config:/m,
    'the row must not carry config; that is deployment-owned')
})

test('the preset patch declares the AAID preset and its tool plane', async () => {
  const patch = await readRepoFile('presets/aaid.patch.yml')
  assert.match(patch, /id:\s*aaid\b/)
  const rows = patchRows(patch)
  const names = rows.map(row => row.name)
  assert.deepEqual(names, [
    '@deepseek-ai/dsh-agent-preset',
    // An empty scoped skill registry: it makes the browser's skill list resolve
    // inside this preset (so DSH's packaged office skills never reach an AAID
    // conversation's `/` menu) without mounting any DSH provider.
    '@deepseek-ai/dsh-skill',
    '@deepseek-ai/dsh-persona',
    'all-agents-in-dsh/preset',
  ])
  // A preset row name resolves against the profile's installed packages, never
  // against this patch file, so the tool plane must be an exported subpath.
  for (const name of names) {
    if (!name.startsWith('all-agents-in-dsh')) continue
    const subpath = `.${name.slice('all-agents-in-dsh'.length)}`
    assert.ok(subpath in (manifest.exports ?? {}), `${name} needs export ${subpath}`)
  }
})

test('the preset deliberately ships no tool rows of its own', async () => {
  const patch = await readRepoFile('presets/aaid.patch.yml')
  // The executor is installed in-process by the preset plugin; listing tool rows
  // would add a second, competing executor to the same scope.
  const names = patchRows(patch).map(row => row.name)
  for (const name of names) assert.doesNotMatch(name, /(^|\/)tool-/)
  // Comments are allowed to name the absent rows (that is the rationale); the
  // declarative part of the file is what must not contain them.
  const declarative = patch.split('\n').map(line => line.replace(/#.*$/, '')).join('\n')
  assert.doesNotMatch(declarative, /dsh-tool-/)
  assert.doesNotMatch(declarative, /agent-instructions|compaction-basic|command-compact|plan-mode/)
})

test('the client bundle metadata matches the shipped artifact', () => {
  const client = manifest.dsh?.client
  assert.ok(client !== undefined)
  assert.equal(client.platform, 'web')
  assert.ok(Array.isArray(client.inject))
  assert.ok(client.inject.length > 0)
  // The runtime dependency of a client plugin is the file the Loader loads.
  const clientExport = manifest.exports['./client']
  const clientTarget = typeof clientExport === 'string' ? clientExport : clientExport.default
  assert.ok(String(clientTarget).includes('lib/client'), String(clientTarget))
})

test('the locale documents point at detail pages that are shipped', async () => {
  for (const [language, detail] of [['en', 'docs/DETAIL.md'], ['zh', 'docs/DETAIL.zh.md']]) {
    const locale = JSON.parse(await readRepoFile(`locale/${language}.json`))
    assert.equal(typeof locale.meta?.title, 'string')
    assert.equal(typeof locale.meta?.description, 'string')
    assert.equal(locale.meta.detail, detail, language)
    const detailBody = await readRepoFile(detail)
    assert.match(detailBody, /!\[[^\]]*\]\(preview\.(?:png|jpe?g|webp|svg)\)/, `${detail} must embed its preview`)
    assert.ok(manifest.files.includes('docs/*.md'))
    assert.ok(manifest.files.includes('docs/*.jpg'))
  }
})

test('the plugin icon is a shipped raster image within the registry limit', async () => {
  // The manifest admits SVG, PNG, JPEG and WebP; this icon is the artwork itself, so
  // it ships as a PNG and the registry reads it back as a data URL.
  assert.equal(manifest.icon, 'icon.png')
  assert.equal(manifest.exports['./icon'], './icon.png')
  const info = await stat(join(ROOT, 'icon.png'))
  assert.ok(info.size > 0 && info.size <= 256 * 1024, `${info.size} bytes`)
  const bytes = await readFile(join(ROOT, 'icon.png'))
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
})

test('the tarball globs cover every runtime artifact', async () => {
  for (const required of ['lib', 'presets', 'locale', 'cordis.patch.yml', 'icon.png', 'LICENSE', 'LICENSES', 'NOTICE']) {
    assert.ok(manifest.files.includes(required), required)
  }
  for (const built of [
    'lib/index.js',
    'lib/client.js',
    'lib/preset/index.js',
    'lib/paseo-engine.mjs',
    'lib/paseo-engine.meta.json',
    'lib/opencode-bridge/bridge-plugin.bundle.mjs',
    'lib/opencode-bridge/v2/bridge-plugin.bundle.mjs',
    'lib/opencode-bridge/v2/state.mjs',
    'LICENSES/Apache-2.0.txt',
  ]) {
    const info = await stat(join(ROOT, built))
    assert.equal(info.isFile(), true, built)
  }
})

test('the engine range admits the DSH release this plugin was built against', () => {
  const engines = manifest.engines ?? {}
  assert.match(engines.node ?? '', /\^24\.22\.3/)
  assert.equal(engines.dsh, '^0.3.0-rc.4')
})

test('Paseo is bundled at build time, not shipped as a heavy runtime dependency', () => {
  const dependencies = manifest.dependencies ?? {}
  const devDependencies = manifest.devDependencies ?? {}
  assert.equal(dependencies['@getpaseo/client'], undefined)
  assert.equal(devDependencies['@getpaseo/client'], undefined)
  assert.equal(dependencies['@getpaseo/server'], undefined)
  assert.equal(dependencies['@getpaseo/protocol'], undefined)
  assert.ok('@getpaseo/server' in devDependencies)
  assert.ok('@getpaseo/protocol' in devDependencies)
  assert.ok('esbuild' in devDependencies)
  assert.ok('@anthropic-ai/claude-agent-sdk' in dependencies)
  // DSH services are the host's, so they stay peer/optional.
  assert.equal(dependencies['@deepseek-ai/dsh-tools'], undefined)
})

test('the acceptance run stays out of the main CI line', async () => {
  // The acceptance lane starts real vendor CLIs, a model gateway and a browser.
  // That is the right cost for a deliberate "prove it works" run and the wrong
  // cost for every push, so the two lanes must not become one.
  const ci = await readRepoFile('.github/workflows/ci.yml')
  // Comment lines may name the other lane (the header explains why it is separate);
  // what must not exist is a job, step or trigger that reaches it.
  const executable = ci
    .split('\n')
    .filter(line => !line.trimStart().startsWith('#'))
    .join('\n')
  for (const forbidden of ['acceptance', 'playwright', 'paseo daemon', 'AAID_LLM_API_KEY', 'workflow_run']) {
    assert.equal(executable.includes(forbidden), false, `ci.yml must not mention ${forbidden}`)
  }
  // …while the acceptance lane exists on its own triggers, including the manual one.
  const acceptance = await readRepoFile('.github/workflows/acceptance.yml')
  assert.match(acceptance, /^name: acceptance$/m)
  assert.match(acceptance, /workflow_dispatch:/)
  assert.match(acceptance, /scripts\/e2e\/screenshots\.mjs/)
  assert.match(acceptance, /acceptance\/matrix\.json/)
})
