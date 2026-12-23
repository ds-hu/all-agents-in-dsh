/**
 * The staged-session verdict: which conversation the composer is staged on,
 * and whether that conversation runs the AAID preset.
 *
 * Pure and structural (no React, no imports). Slot registration in DSH is
 * process-global while `conversation.input.model` / `.permission` render for
 * whichever conversation the composer is staged on, so every AAID-only
 * registration must follow the STAGED session — never "some AAID session is
 * open". A gate that cannot answer stands down (`undefined` / `false`) so a
 * native session always falls through to the shipped occupants.
 *
 * DSH session-list snapshot shape only (verified against `0.3.0-rc.4`):
 * `{ ids?, byId?, phase?, current?, currentAddress? }`. The preset rides
 * `row.projectionValues.agentPreset` (fallback: top-level `row.agentPreset`);
 * the staged row is the one with `retainedBy.mainView > 0` (the same rule
 * `dsh-client-ui-session` uses to pick its main view); `origin === 'subagent'`
 * marks an addressed child route this plugin must not drive.
 */

/** The AAID agent preset's id, as the session list reports it. */
export const AAID_PRESET_ID = 'aaid'

/** One session-list row, narrowed to what the verdict reads. */
export interface SessionRow {
  id?: string
  /**
   * Fallback preset spelling (older runtimes). `null` means "loaded, no
   * preset selected"; `undefined` means "not loaded yet".
   */
  agentPreset?: string | null
  /** rc.5: folded session projections; `agentPreset` is `string | null | undefined`. */
  projectionValues?: { agentPreset?: string | null } | null | undefined
  /** rc.5: per-surface retain counts; `mainView > 0` marks the staged session. */
  retainedBy?: { mainView?: number } | null | undefined
  /** `"subagent"` marks addressed subagent rows. */
  origin?: string
}

/** The rc.5 session-list snapshot, narrowed to what the verdict reads. */
export interface SessionsSnapshot {
  /** Row ids in display order: a tie-break hint, never the candidate set. */
  ids?: readonly string[]
  /** Rows by session id; a superset of `ids` (catalog/retained-scope rows included). */
  byId?: Readonly<Record<string, SessionRow | undefined>>
  phase?: string
  /** The host-selected session id, when the runtime exposes one. */
  current?: string
  /** Set when `current` is an addressed subagent route. */
  currentAddress?: unknown
}

/** The session the composer is currently staged on. */
export interface StagedSession {
  sessionId: string
  row?: SessionRow
  /** Addressed subagent route: not a conversation this plugin may drive. */
  subagent: boolean
}

/** Staged session id + AAID verdict (`undefined` verdict = stand down). */
export interface StagedVerdict {
  sessionId: string
  isAaid: boolean
}

/**
 * The preset the row records: `projectionValues.agentPreset` first, falling
 * back to the top-level `agentPreset`. `undefined` = not loaded yet (never
 * guess); `null` = loaded, no preset selected (definitely not AAID).
 */
export function rowAgentPreset(row: SessionRow | undefined): string | null | undefined {
  const projected = row?.projectionValues?.agentPreset
  return projected !== undefined ? projected : row?.agentPreset
}

/**
 * Which session the composer is staged on.
 *
 * Order: the exact current id (`currentSessionId` — read from
 * `uiSession.adapter.current` by the caller — else `snapshot.current`), then
 * the `retainedBy.mainView > 0` row. A current id with NO row in `byId` stands
 * down (`undefined`): the selection may be a subagent address, and guessing
 * "not a subagent" would install AAID chrome on a route we must not drive.
 *
 * The main-view walk orders candidates by `ids` display order first (several
 * retained rows in multi-view layouts: the first shown wins), then the
 * remaining `byId` keys in key order — `byId`, NOT `ids`, is the candidate
 * set, since retained-scope/catalog rows carry no `ids` entry.
 */
export function stagedSessionOf(
  snapshot: SessionsSnapshot | undefined,
  currentSessionId?: string,
): StagedSession | undefined {
  if (snapshot === undefined) return undefined
  const byId = snapshot.byId ?? {}
  const currentId = currentSessionId ?? snapshot.current
  if (currentId !== undefined) {
    const row = byId[currentId]
    if (row === undefined) return undefined
    const fromSnapshotCurrent = currentSessionId === undefined
    return {
      sessionId: currentId,
      row,
      subagent: row.origin === 'subagent'
        || (fromSnapshotCurrent && snapshot.currentAddress !== undefined),
    }
  }
  const order = new Map<string, number>()
  for (const [index, id] of (snapshot.ids ?? []).entries()) {
    if (!order.has(id)) order.set(id, index)
  }
  const rank = (id: string): number => order.get(id) ?? Number.MAX_SAFE_INTEGER
  // `sort` is stable, so equal ranks keep `byId` key order.
  const candidates = Object.keys(byId).sort((a, b) => rank(a) - rank(b))
  const sessionId = candidates.find((id) => (byId[id]?.retainedBy?.mainView ?? 0) > 0)
  if (sessionId === undefined) return undefined
  const row = byId[sessionId]
  return { sessionId, row, subagent: row?.origin === 'subagent' }
}

/**
 * Whether the staged session runs the AAID preset. `presetOf` is the
 * caller-held fallback verdict (used only when the row's preset is still
 * `undefined`); `null`/other presets are definitive "not AAID" answers, and
 * an absent or subagent staged session is always `false`.
 */
export function stagedIsAaid(
  snapshot: SessionsSnapshot | undefined,
  presetOf?: (sessionId: string) => boolean | undefined,
  currentSessionId?: string,
): boolean {
  return stagedVerdict(snapshot, presetOf, currentSessionId)?.isAaid === true
}

/**
 * Staged main-view session id + AAID verdict. `undefined` when nothing is
 * staged (list not loaded, no main-view row, current id without a row) or the
 * staged route is an addressed subagent session — callers stand down.
 */
export function stagedVerdict(
  snapshot: SessionsSnapshot | undefined,
  presetOf?: (sessionId: string) => boolean | undefined,
  currentSessionId?: string,
): StagedVerdict | undefined {
  const staged = stagedSessionOf(snapshot, currentSessionId)
  if (staged === undefined || staged.subagent) return undefined
  const listed = rowAgentPreset(staged.row)
  const isAaid = listed !== undefined
    ? listed === AAID_PRESET_ID
    : presetOf?.(staged.sessionId) === true
  return { sessionId: staged.sessionId, isAaid }
}
