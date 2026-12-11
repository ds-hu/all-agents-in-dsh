/**
 * Original brand marks for catalog agents.
 *
 * Colored assets keep their original gradients/filters: they render as an
 * isolated `<img src="data:image/svg+xml,…">` inside a subtle rounded/ring
 * tile so a white tile (Codex) stays visible on a light theme. Monochrome
 * assets render through a CSS mask in `currentColor`, so they follow the
 * native label tokens like every other glyph. Unknown providers fall back
 * to the catalog `iconSvg` (also masked monochrome), then to `BotIcon`.
 *
 * The SVGs themselves are vendored by `scripts/sync-agent-marks.mjs` into
 * `agent-marks.generated.ts`; this module performs no network fetch.
 *
 * @module all-agents-in-dsh/client/ui/agent-icon
 */

import type { CSSProperties, ReactNode } from 'react'
import type { AaidProviderView } from '../../shared/protocol.js'
import { AGENT_MARK_ASSETS } from './agent-marks.generated.js'
import type { AgentMarkAsset } from './agent-marks.generated.js'
import { BotIcon } from './icons.js'

/** Where a rendered mark came from (the acceptance contract asserts this). */
export type AgentMarkSource = 'bundled' | 'catalog' | 'fallback'

/** Provider id (Paseo kind) -> bundled slug. Ids not listed here fall back cleanly. */
const PROVIDER_SLUGS: Readonly<Record<string, string>> = {
  claude: 'claudecode-color',
  'claude-acp': 'claudecode-color',
  codex: 'codex-color',
  'codex-acp': 'codex-color',
  gemini: 'geminicli-color',
  geminicli: 'geminicli-color',
  codebuddy: 'codebuddy-color',
  'codebuddy-code': 'codebuddy-color',
  agy: 'antigravity-color',
  antigravity: 'antigravity-color',
  qwen: 'qwen-color',
  kiro: 'kiro-color',
  qoder: 'qoder-color',
  cursor: 'cursor',
  opencode: 'opencode',
  pi: 'pi',
  grok: 'grok',
}

const ASSETS_BY_SLUG: ReadonlyMap<string, AgentMarkAsset> = new Map(
  AGENT_MARK_ASSETS.map((asset) => [asset.slug, asset]),
)

/**
 * Provider label aliases consulted only when the exact id misses.
 *
 * Keys are normalized (lowercase, spaces/dashes/underscores folded to a
 * single space boundary) so `Claude Code`, `claude-code` and `opencode`
 * resolve; matching is whole-token, never substring, so `pi` can never
 * claim a label that merely contains those letters.
 */
const LABEL_SLUGS: Readonly<Record<string, string>> = {
  claude: 'claudecode-color',
  'claude code': 'claudecode-color',
  'claude acp': 'claudecode-color',
  codex: 'codex-color',
  'codex acp': 'codex-color',
  gemini: 'geminicli-color',
  'gemini cli': 'geminicli-color',
  geminicli: 'geminicli-color',
  codebuddy: 'codebuddy-color',
  'codebuddy code': 'codebuddy-color',
  agy: 'antigravity-color',
  antigravity: 'antigravity-color',
  qwen: 'qwen-color',
  kiro: 'kiro-color',
  qoder: 'qoder-color',
  cursor: 'cursor',
  opencode: 'opencode',
  pi: 'pi',
  grok: 'grok',
}

/** Normalize a provider id/label for alias lookup. */
function normalizeAlias(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, ' ')
}

/** Memoized `data:image/svg+xml,` URI per SVG string (menu re-renders reuse it). */
const DATA_URI_CACHE = new Map<string, string>()

/**
 * Encode an SVG string as a `data:image/svg+xml,` URI for an isolated `<img>`,
 * reusing the cached encoding for repeat renders of the same mark.
 *
 * @param svg - original SVG markup.
 * @returns the data URI.
 */
function svgDataUri(svg: string): string {
  const cached = DATA_URI_CACHE.get(svg)
  if (cached !== undefined) return cached
  const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`
  DATA_URI_CACHE.set(svg, uri)
  return uri
}

/**
 * The bundled mark for one provider, or undefined when the provider is unknown.
 *
 * @param provider - catalog provider (or just its id).
 * @returns the vendored asset, or undefined.
 */
export function agentMarkFor(provider: AaidProviderView | string | undefined | null): AgentMarkAsset | undefined {
  const id = typeof provider === 'string' ? provider : provider?.id
  if (id !== undefined && id.length > 0) {
    const slug = PROVIDER_SLUGS[id]
    if (slug !== undefined) return ASSETS_BY_SLUG.get(slug)
  }
  // Exact-id lookup missed: fall back to the human label, whole-token only.
  const label = typeof provider === 'object' && provider !== null ? provider.label : undefined
  const aliasSource = label !== undefined && label.trim().length > 0 ? label : id
  if (aliasSource === undefined || aliasSource.trim().length === 0) return undefined
  const aliasSlug = LABEL_SLUGS[normalizeAlias(aliasSource)]
  return aliasSlug === undefined ? undefined : ASSETS_BY_SLUG.get(aliasSlug)
}



/** Props of {@link AgentMark}. */
export interface AgentMarkProps {
  /** Catalog provider whose brand mark is drawn. */
  readonly provider?: AaidProviderView | string
  /** Rendered mark edge in px (default 16). */
  readonly size?: number
}

/**
 * One agent's brand mark: bundled original color/mono asset, then the
 * catalog `iconSvg`, then the generic bot glyph. Decorative (`aria-hidden`);
 * the adjacent text carries the name.
 *
 * @param props - provider and optional size.
 * @returns the mark element.
 */
export function AgentMark({ provider, size = 16 }: AgentMarkProps): ReactNode {
  const asset = agentMarkFor(provider)
  const markStyle: CSSProperties = { width: size, height: size }
  if (asset !== undefined) {
    if (asset.mode === 'color') {
      return (
        <span
          className="aaid-agent-mark aaid-agent-mark-color"
          data-aaid-agent-icon={asset.slug}
          data-aaid-agent-icon-source="bundled"
          aria-hidden="true"
          style={markStyle}
        >
          <img className="aaid-agent-mark-img" src={svgDataUri(asset.svg)} alt="" draggable={false} />
        </span>
      )
    }
    return (
      <span
        className="aaid-agent-mark aaid-agent-mark-mono"
        data-aaid-agent-icon={asset.slug}
        data-aaid-agent-icon-source="bundled"
        aria-hidden="true"
        style={{ ...markStyle, WebkitMaskImage: `url("${svgDataUri(asset.svg)}")`, maskImage: `url("${svgDataUri(asset.svg)}")` } as CSSProperties}
      />
    )
  }
  const catalogSvg = typeof provider === 'object' && provider !== null ? provider.iconSvg : undefined
  if (catalogSvg !== undefined && catalogSvg.trim().length > 0) {
    return (
      <span
        className="aaid-agent-mark aaid-agent-mark-mono"
        data-aaid-agent-icon=""
        data-aaid-agent-icon-source="catalog"
        aria-hidden="true"
        style={{ ...markStyle, WebkitMaskImage: `url("${svgDataUri(catalogSvg)}")`, maskImage: `url("${svgDataUri(catalogSvg)}")` } as CSSProperties}
      />
    )
  }
  return (
    <span
      className="aaid-agent-mark aaid-agent-mark-fallback"
      data-aaid-agent-icon=""
      data-aaid-agent-icon-source="fallback"
      aria-hidden="true"
      style={markStyle}
    >
      <BotIcon width={size} height={size} />
    </span>
  )
}
