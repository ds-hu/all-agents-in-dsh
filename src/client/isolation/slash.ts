/**
 * Slash isolation: while a session is AAID, the composer's `/` menu and `+`
 * button belong to the external agent's commands and skills; every other
 * session passes through untouched, and non-`/` sources (such as `@`) stay
 * intact for every session.
 *
 * DSH's composer `+` button hardcodes `inputTriggers.toggleSource('command')`
 * (`dsh-client-ui-conversation/src/client/apply.ts`), and input-trigger sources
 * are registered globally with no per-session availability seam. Therefore,
 * instead of replacing `InputTriggerService.live.sources` (which breaks `+`
 * and drops `@` sources), we wrap every live `trigger === '/'` source object
 * in place (adapted from `ref/dsh-ntr/src/client/slash-isolation.ts`):
 *
 * - the `command` source (or first `/` source if upstream renames it) answers
 *   AAID sessions with the agent's commands and skills;
 * - every other `/` source (such as DSH's `skill` source) returns `[]` for AAID
 *   sessions so no host command or Office skill leaks into the menu;
 * - `matchEnter` / `matchSpace` return `undefined` so `/command ...` travels
 *   verbatim to the external agent instead of being claimed by DSH;
 * - `warm` / `lexicon` / `header` stand down for AAID sessions;
 * - non-AAID sessions call the untouched originals immediately.
 *
 * Fail-open by design: if `live.sources` is absent, isolation logs once and
 * leaves DSH's own sources untouched. A cross-instance symbol marker ensures
 * plugin reloads cleanly unwind previous wrappers before installing new ones.
 */

import type { StagedVerdict } from '../verdict.ts'

/** One command or skill row consumed by {@link filterAndRankCommands}. */
export interface SlashCommandEntry {
  readonly name: string
  readonly description?: string
  readonly argumentHint?: string
  readonly kind?: 'command' | 'skill'
}

/** One menu row returned to DSH's `InputTriggerService`. */
export interface SlashCandidate {
  readonly label?: string
  readonly icon?: unknown
  readonly section?: string
  readonly name: string
  readonly description?: string
  readonly hint?: string
}

/** Session descriptor DSH passes to trigger source hooks. */
export interface SlashSession {
  readonly sessionId: string
}

/** Request descriptor DSH passes to `candidates`. */
export interface SlashCandidateRequest {
  readonly query?: string
  readonly position?: 'leading' | 'inline'
  readonly signal?: AbortSignal
}

/** Pick descriptor DSH passes to `onPick`. */
export interface SlashPick {
  readonly candidate?: { readonly name?: string }
  readonly session?: SlashSession
}

/** One registered trigger source, narrowed to the hooks isolation wraps. */
export interface SlashSourceLike {
  readonly trigger: string
  readonly name: string
  candidates?: (session: SlashSession, req?: SlashCandidateRequest) => Promise<readonly SlashCandidate[]>
  matchEnter?: (session: SlashSession, line: string, signal: AbortSignal, envelope: { attachments: number }) => Promise<unknown>
  matchSpace?: (session: SlashSession, token: string) => unknown
  onPick?: (pick: SlashPick) => unknown
  warm?: (session: SlashSession) => void
  lexicon?: (session: SlashSession) => readonly string[] | undefined
  header?: (session: SlashSession, req: { query: string }) => readonly unknown[] | undefined
  [key: string]: unknown
}

/** The input-triggers service face, probed structurally for its private array. */
export interface SlashTriggers {
  registerSource(source: SlashSourceLike): () => void
  /** Private in DSH (`private readonly live`): read structurally, never assumed. */
  readonly live?: { readonly sources?: unknown } | undefined
}

type Contributions = ReadonlyMap<string, {
  ui?: { kind?: string }
  available?(session: SlashSession): boolean
  label?(): string
  description?(): string
  icon?: unknown
}>

/** DSH 0.3 keeps registrations under live, 0.4 exposes them on CommandUi. */
export interface CommandUi {
  live?: { contributions?: Contributions }
  contributions?: Contributions
  t?(key: string): string
}

export interface SlashIsolationOptions {
  commandUi?(): CommandUi | undefined
  /** The live `inputTriggers` service (`ctx.inputTriggers`). */
  triggers: SlashTriggers
  /** Whether `sessionId` currently runs the AAID preset (never fetches). */
  isAaid(sessionId: string): boolean
  /** Agent command/skill candidates for an AAID session. */
  candidates(sessionId: string, req?: SlashCandidateRequest): Promise<readonly SlashCandidate[]>
  /** Fail-open reports; the "absent private field" line is emitted once. */
  logger?(line: string): void
}

export interface SlashIsolation {
  /** Scan and wrap any live `/` sources, and publish the staged diagnostic state. */
  sync(staged: StagedVerdict | undefined): void
  /** Restore every wrapped source owned by this instance. Idempotent. */
  dispose(): void
}

/** The private field path this wrapper reads: `InputTriggerService.live.sources`. */
const LIVE_SOURCES = 'live.sources'

/** Cross-instance marker so reloads unwind prior wrappers before re-wrapping. */
const WRAP_MARKER = Symbol.for('aaid.slash-isolation')

interface WrapMarker {
  readonly owner: object
  restore(): void
}

const NO_MATCH = Number.NEGATIVE_INFINITY

function boundaryBonus(name: string, index: number): number {
  return index === 0 || name.charAt(index - 1) === '-' || name.charAt(index - 1) === '_' ? 8 : 0
}

/** Ordered-subsequence alignment score matching DSH's native `rankByName`. */
function alignmentScore(name: string, query: string): number | undefined {
  if (query.length > name.length) return undefined
  let previous = new Array<number>(name.length).fill(NO_MATCH)
  for (let index = 0; index < name.length; index++) {
    if (name.charAt(index) === query.charAt(0)) previous[index] = 1 + boundaryBonus(name, index) - index
  }
  for (let queryIndex = 1; queryIndex < query.length; queryIndex++) {
    const current = new Array<number>(name.length).fill(NO_MATCH)
    let left = NO_MATCH
    let leftLeft = NO_MATCH
    let bestGapped = NO_MATCH
    for (let index = 0; index < name.length; index++) {
      const prior = previous[index] ?? NO_MATCH
      if (leftLeft !== NO_MATCH) bestGapped = Math.max(bestGapped, leftLeft + index - 2)
      if (name.charAt(index) === query.charAt(queryIndex)) {
        const bonus = 1 + boundaryBonus(name, index)
        let score = NO_MATCH
        if (left !== NO_MATCH) score = left + bonus + 4
        if (bestGapped !== NO_MATCH) score = Math.max(score, bestGapped + bonus + 1 - index)
        current[index] = score
      }
      leftLeft = left
      left = prior
    }
    previous = current
  }
  let best = NO_MATCH
  for (const score of previous) best = Math.max(best, score)
  return best === NO_MATCH ? undefined : best
}

/** Normalize one command/skill name: trim whitespace and drop leading slashes. */
function normalizeCommandName(raw: string): string {
  return raw.trim().replace(/^\/+/, '')
}

/**
 * Filter, deduplicate, and rank agent commands + skills for DSH's `/` menu.
 * Commands rank ahead of skills when the query is empty or ties; hint-bearing
 * rows are omitted in `inline` position (matching DSH's native menu contract).
 */
export function filterAndRankCommands(
  commands: readonly SlashCommandEntry[],
  query = '',
  position?: 'leading' | 'inline',
): SlashCandidate[] {
  const q = query.trim().replace(/^\/+/, '').toLowerCase()
  const seen = new Set<string>()
  const ranked: Array<{ candidate: SlashCandidate; order: number; kindRank: number; prefix: boolean; score: number }> = []
  let order = 0
  for (const command of commands) {
    if (command === null || typeof command !== 'object') continue
    const name = typeof command.name === 'string' ? normalizeCommandName(command.name) : ''
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    const positionIndex = order
    order += 1
    const description = typeof command.description === 'string' && command.description.trim() !== ''
      ? command.description.trim()
      : undefined
    const hint = typeof command.argumentHint === 'string' && command.argumentHint.trim() !== ''
      ? command.argumentHint.trim()
      : undefined
    if (position === 'inline' && hint !== undefined) continue
    const kindRank = command.kind === 'skill' ? 1 : 0
    const candidate: SlashCandidate = {
      name,
      ...(description !== undefined ? { description } : {}),
      ...(hint !== undefined ? { hint } : {}),
    }
    if (q === '') {
      ranked.push({ candidate, order: positionIndex, kindRank, prefix: true, score: 0 })
      continue
    }
    const lower = name.toLowerCase()
    const score = alignmentScore(lower, q)
    if (score === undefined) continue
    ranked.push({ candidate, order: positionIndex, kindRank, prefix: lower.startsWith(q), score })
  }
  if (q === '') {
    ranked.sort((left, right) => left.kindRank - right.kindRank || left.order - right.order)
    return ranked.map(entry => entry.candidate)
  }
  ranked.sort((left, right) =>
    Number(right.prefix) - Number(left.prefix)
    || right.score - left.score
    || left.kindRank - right.kindRank
    || left.order - right.order)
  return ranked.map(entry => entry.candidate)
}

/**
 * Publish the wrapper's state for diagnostics and native-UI acceptance.
 * @param state - `active` while AAID wraps `/` sources for the staged session.
 */
const publishState = (state: 'active' | 'inactive'): void => {
  try {
    if (typeof document === 'undefined') return
    document.documentElement.dataset['aaidSlash'] = state
  } catch {
    // Diagnostics must never break the composer.
  }
}

const readLiveSources = (triggers: SlashTriggers): unknown => {
  try {
    return (triggers as { live?: { sources?: unknown } }).live?.sources
  } catch {
    return undefined
  }
}

const sessionIdOf = (session: SlashSession | undefined): string | undefined =>
  typeof session?.sessionId === 'string' && session.sessionId !== '' ? session.sessionId : undefined

/**
 * Wrap every live `trigger === '/'` source in place so AAID sessions see the
 * agent's commands and skills through both `/` and the composer `+` button
 * (`toggleSource('command')`), while preserving `@` and all non-`/` sources.
 */
export function installSlashIsolation(options: SlashIsolationOptions): SlashIsolation {
  const { triggers, logger } = options
  const owner = {}
  const owned = new Set<SlashSourceLike>()
  let servingCommand: SlashSourceLike | undefined
  let loggedAbsent = false
  let disposed = false

  const sayAbsent = (): void => {
    if (loggedAbsent) return
    loggedAbsent = true
    logger?.(
      `slash isolation unavailable: InputTriggerService.${LIVE_SOURCES} is absent; `
      + 'DSH slash commands stay in charge for AAID sessions',
    )
  }

  const isAaidSession = (session: SlashSession | undefined): boolean => {
    const sessionId = sessionIdOf(session)
    if (sessionId === undefined) return false
    try {
      return options.isAaid(sessionId) === true
    } catch {
      return false
    }
  }

  const wrap = (source: SlashSourceLike): boolean => {
    if (owned.has(source)) return true
    const existing = (source as unknown as Record<symbol, WrapMarker | undefined>)[WRAP_MARKER]
    try {
      existing?.restore()
    } catch {
      // Replacing a broken prior wrapper is safer than leaving it installed.
    }
    if (typeof source.candidates !== 'function') {
      logger?.(`slash source "${source.name}" has no candidates hook; left alone`)
      return false
    }

    const originals = {
      candidates: source.candidates,
      matchEnter: source.matchEnter,
      matchSpace: source.matchSpace,
      onPick: source.onPick,
      warm: source.warm,
      lexicon: source.lexicon,
      header: source.header,
    }
    const hadOwn = new Map<keyof typeof originals, boolean>()
    for (const key of Object.keys(originals) as Array<keyof typeof originals>) {
      hadOwn.set(key, Object.prototype.hasOwnProperty.call(source, key))
    }
    const patched: Array<{ key: keyof typeof originals; wrapper: unknown }> = []

    // A provider may also publish /file. Only delegate the exact native row
    // produced for this session, never a provider command with the same name.
    const files = new WeakMap<object, string>()
    const candidates: NonNullable<SlashSourceLike['candidates']> = async (session, req) => {
      if (!isAaidSession(session)) return originals.candidates!.call(source, session, req)
      const sessionId = sessionIdOf(session)
      if (sessionId === undefined || source !== servingCommand) return []
      const rows = await options.candidates(sessionId, req).catch(() => [])
      if (source.name !== 'command' || !originals.onPick || req?.signal?.aborted) return rows
      try {
        const ui = options.commandUi?.()
        const file = (ui?.contributions ?? ui?.live?.contributions)?.get('file')
        if (file?.ui?.kind !== 'action' || !file.available?.(session)) return rows
        const label = file.label?.() ?? 'File'
        const query = req?.query?.trim().toLowerCase()
        if (query && !('file ' + label.toLowerCase()).includes(query)) return rows
        const item: SlashCandidate = {
          name: 'file', label, description: file.description?.(), icon: file.icon,
          section: query ? undefined : ui?.t?.('section.add'),
        }
        files.set(item, sessionId)
        const section = query ? undefined : ui?.t?.('section.commands')
        return [item, ...(section ? rows.map(row => ({ ...row, section })) : rows)]
      } catch {
        return rows
      }
    }
    source.candidates = candidates
    patched.push({ key: 'candidates', wrapper: candidates })

    if (typeof originals.matchEnter === 'function') {
      const matchEnter: NonNullable<SlashSourceLike['matchEnter']> = async (session, line, signal, envelope) => {
        if (isAaidSession(session)) return undefined
        return originals.matchEnter!.call(source, session, line, signal, envelope)
      }
      source.matchEnter = matchEnter
      patched.push({ key: 'matchEnter', wrapper: matchEnter })
    }
    if (typeof originals.matchSpace === 'function') {
      const matchSpace: NonNullable<SlashSourceLike['matchSpace']> = (session, token) => {
        if (isAaidSession(session)) return undefined
        return originals.matchSpace!.call(source, session, token)
      }
      source.matchSpace = matchSpace
      patched.push({ key: 'matchSpace', wrapper: matchSpace })
    }
    if (typeof originals.onPick === 'function') {
      const onPick: NonNullable<SlashSourceLike['onPick']> = (pick) => {
        if (!isAaidSession(pick?.session)) return originals.onPick!.call(source, pick)
        if (pick.session && pick.candidate && files.get(pick.candidate) === pick.session.sessionId) {
          return originals.onPick!.call(source, pick)
        }
        const name = typeof pick?.candidate?.name === 'string' ? normalizeCommandName(pick.candidate.name) : ''
        if (name === '') return undefined
        return { text: `/${name} ` }
      }
      source.onPick = onPick
      patched.push({ key: 'onPick', wrapper: onPick })
    }
    if (typeof originals.warm === 'function') {
      const warm: NonNullable<SlashSourceLike['warm']> = (session) => {
        if (isAaidSession(session)) return
        originals.warm!.call(source, session)
      }
      source.warm = warm
      patched.push({ key: 'warm', wrapper: warm })
    }
    if (typeof originals.lexicon === 'function') {
      const lexicon: NonNullable<SlashSourceLike['lexicon']> = (session) => {
        if (isAaidSession(session)) return undefined
        return originals.lexicon!.call(source, session)
      }
      source.lexicon = lexicon
      patched.push({ key: 'lexicon', wrapper: lexicon })
    }
    if (typeof originals.header === 'function') {
      const header: NonNullable<SlashSourceLike['header']> = (session, req) => {
        if (isAaidSession(session)) return undefined
        return originals.header!.call(source, session, req)
      }
      source.header = header
      patched.push({ key: 'header', wrapper: header })
    }

    const slots = source as unknown as Record<string, unknown>
    const restore = (): void => {
      for (const { key, wrapper } of patched) {
        if (slots[key] !== wrapper) continue
        const original = originals[key]
        if (original !== undefined) slots[key] = original
        else if (hadOwn.get(key) === false) delete slots[key]
        else slots[key] = undefined
      }
    }

    ;(source as unknown as Record<symbol, WrapMarker>)[WRAP_MARKER] = { owner, restore }
    owned.add(source)
    return true
  }

  return {
    sync(staged: StagedVerdict | undefined): void {
      if (disposed) return
      const live = readLiveSources(triggers)
      if (!Array.isArray(live)) {
        sayAbsent()
        publishState('inactive')
        return
      }
      const sources = live as SlashSourceLike[]
      servingCommand = sources.find(source => source?.trigger === '/' && source.name === 'command')
        ?? sources.find(source => source?.trigger === '/')
      let inForce = false
      for (const source of sources) {
        if (source === null || typeof source !== 'object' || source.trigger !== '/') continue
        try {
          if (wrap(source)) inForce = true
        } catch (error) {
          logger?.(`could not wrap slash source "${String(source.name)}": ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      publishState(staged?.isAaid === true && inForce ? 'active' : 'inactive')
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      publishState('inactive')
      for (const source of owned) {
        const marker = (source as unknown as Record<symbol, WrapMarker | undefined>)[WRAP_MARKER]
        if (marker?.owner !== owner) continue
        try {
          marker.restore()
        } catch {
          // Disposal must never throw.
        }
        ;(source as unknown as Record<symbol, WrapMarker | undefined>)[WRAP_MARKER] = undefined
      }
      owned.clear()
      servingCommand = undefined
    },
  }
}
