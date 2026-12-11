/**
 * Vendor the original Lobe Icons brand marks at development time.
 *
 * Manual script (never run in CI): fetches the pinned
 * `@lobehub/icons-static-svg@1.107.0` SVGs from unpkg, validates that each
 * one only carries safe presentational SVG, and writes the shipped
 * `src/client/ui/agent-marks.generated.ts`. The client bundle embeds the
 * generated strings — it never fetches a CDN URL at runtime.
 *
 * Run: `npm run sync:agent-marks` (or `node scripts/sync-agent-marks.mjs`).
 *
 * @module all-agents-in-dsh/scripts/sync-agent-marks
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Pinned upstream package + version (never a floating range). */
const UPSTREAM_PACKAGE = '@lobehub/icons-static-svg'
const UPSTREAM_VERSION = '1.107.0'
const UPSTREAM_BASE = `https://unpkg.com/${UPSTREAM_PACKAGE}@${UPSTREAM_VERSION}/icons`

/** Slug -> render mode shipped by the client. Colored originals stay colored; monochrome originals mask via `currentColor`. */
const MARKS = [
  { slug: 'claudecode-color', mode: 'color' },
  { slug: 'codex-color', mode: 'color' },
  { slug: 'geminicli-color', mode: 'color' },
  { slug: 'codebuddy-color', mode: 'color' },
  { slug: 'antigravity-color', mode: 'color' },
  { slug: 'qwen-color', mode: 'color' },
  { slug: 'kiro-color', mode: 'color' },
  { slug: 'qoder-color', mode: 'color' },
  { slug: 'cursor', mode: 'mono' },
  { slug: 'opencode', mode: 'mono' },
  { slug: 'pi', mode: 'mono' },
  { slug: 'grok', mode: 'mono' },
]

/** Tags an embedded brand mark may use. Anything else is rejected and the sync fails loudly. */
const ALLOWED_TAGS = new Set([
  'svg', 'path', 'circle', 'rect', 'ellipse', 'line', 'polyline', 'polygon',
  'g', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask',
  'pattern', 'title', 'desc', 'filter', 'fegaussianblur', 'fecolormatrix',
  'fecomposite', 'femerge', 'femergenode', 'feoffset', 'feblend', 'feturbulence',
  'feflood', 'fedisplacementmap', 'fespecularlighting', 'fediffuselighting',
  'fedistantlight', 'fepointlight', 'fespotlight', 'feimage', 'fetile',
  'femorphology', 'feconvolvematrix', 'fetablevalues',
])

/** Attributes that must never appear (event handlers would execute; href/src could leave the document). */
const FORBIDDEN_ATTRIBUTE = /^(on[a-z]+|href|xlink:href|src|action|formaction|poster|background)$/i

/**
 * Validate one fetched SVG as safe to inline as a data-URI `<img>` or a CSS mask.
 *
 * @param slug - icon slug, for error messages.
 * @param svg - raw SVG text from upstream.
 * @throws when the SVG carries scripts, event handlers, external references, or unexpected tags.
 */
function validateSvg(slug, svg) {
  const text = String(svg)
  if (!/<svg[\s>]/.test(text)) throw new Error(`${slug}: response is not an <svg> document`)
  if (/<\s*script\b/i.test(text)) throw new Error(`${slug}: <script> is not allowed`)
  if (/<\s*(foreignObject|iframe|object|embed|link|meta|base|a|image|animate|set)\b/i.test(text)) {
    throw new Error(`${slug}: interactive/external SVG elements are not allowed`)
  }
  // The `xmlns="http://www.w3.org/2000/svg"` namespace declaration is inert
  // metadata, not a fetch target; every other absolute URL is rejected.
  const withoutNamespaces = text.replace(/xmlns(?::[A-Za-z0-9_-]+)?\s*=\s*"(?:[^"]*)"/gi, '')
  if (/https?:\/\//i.test(withoutNamespaces)) throw new Error(`${slug}: external URL is not allowed`)
  if (/\bjavascript\s*:/i.test(text)) throw new Error(`${slug}: javascript: URL is not allowed`)
  // `url(#fragment)` paints same-document gradients/clips and never leaves
  // the file; any other `url(...)` target is rejected.
  for (const match of text.matchAll(/url\(\s*([^)\s]+)\s*\)/gi)) {
    if (!/^#[\w-]+$/.test(match[1])) throw new Error(`${slug}: external CSS url() reference is not allowed`)
  }
  for (const match of text.matchAll(/<\s*\/?\s*([A-Za-z][\w:-]*)/g)) {
    const tag = match[1].toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) throw new Error(`${slug}: tag <${tag}> is not allowed`)
  }
  for (const match of text.matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=/g)) {
    if (FORBIDDEN_ATTRIBUTE.test(match[1])) {
      throw new Error(`${slug}: attribute ${match[1]} is not allowed`)
    }
  }
  // Event-handler attributes without a value assignment form are also covered above when `=` present; also scan bare ` on...`.
  if (/\son[a-z]+\s*=/i.test(text)) throw new Error(`${slug}: event handler attribute is not allowed`)
  if (/\son[a-z]+\s*>/i.test(text)) throw new Error(`${slug}: event handler attribute is not allowed`)
  return text.trim()
}

/**
 * Fetch one pinned icon.
 *
 * @param slug - icon slug.
 * @returns the fetched SVG text.
 */
async function fetchMark(slug) {
  const url = `${UPSTREAM_BASE}/${slug}.svg`
  const response = await fetch(url, { headers: { accept: 'image/svg+xml' } })
  if (!response.ok) throw new Error(`${slug}: GET ${url} answered ${String(response.status)}`)
  return response.text()
}

/** Repo root, so the output path works from any cwd. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_FILE = join(REPO_ROOT, 'src/client/ui/agent-marks.generated.ts')

async function main() {
  const assets = []
  for (const { slug, mode } of MARKS) {
    const svg = validateSvg(slug, await fetchMark(slug))
    assets.push({ slug, mode, svg, source: `${UPSTREAM_PACKAGE}@${UPSTREAM_VERSION}/${slug}` })
    console.log(`agent-marks: ${slug} (${mode}) ${String(svg.length)} chars`)
  }
  const lines = [
    '/**',
    ' * Generated by `scripts/sync-agent-marks.mjs` — do not edit by hand.',
    ` * Original brand marks vendored from ${UPSTREAM_PACKAGE}@${UPSTREAM_VERSION} (MIT, see NOTICE).`,
    ' * Fetched at development time from the pinned upstream URLs (see the sync',
    ' * script); the client embeds these strings and performs no runtime fetch.',
    ' *',
    ' * @module all-agents-in-dsh/client/ui/agent-marks.generated',
    ' */',
    '',
    '/** One vendored brand-mark asset. */',
    'export interface AgentMarkAsset {',
    '  /** Upstream Lobe Icons slug (e.g. `claudecode-color`). */',
    '  readonly slug: string',
    "  /** `color` renders as an isolated data-URI image; `mono` renders via CSS mask + `currentColor`. */",
    "  readonly mode: 'color' | 'mono'",
    '  /** Original SVG markup, validated by the sync script. */',
    '  readonly svg: string',
    '  /** Pinned upstream coordinate this asset was vendored from (package@version/slug, never a runtime URL). */',
    '  readonly source: string',
    '}',
    '',
    '/** Every vendored mark, in sync-script order. */',
    'export const AGENT_MARK_ASSETS: readonly AgentMarkAsset[] = [',
  ]
  for (const asset of assets) {
    lines.push(
      `  { slug: ${JSON.stringify(asset.slug)}, mode: ${JSON.stringify(asset.mode)}, svg: ${JSON.stringify(asset.svg)}, source: ${JSON.stringify(asset.source)} },`,
    )
  }
  lines.push(']', '')
  await mkdir(dirname(OUT_FILE), { recursive: true })
  await writeFile(OUT_FILE, `${lines.join('\n')}\n`, 'utf8')
  console.log(`agent-marks: wrote ${String(assets.length)} assets to ${OUT_FILE}`)
}

await main()
