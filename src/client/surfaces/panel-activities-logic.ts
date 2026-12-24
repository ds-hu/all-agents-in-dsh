/**
 * Pure projection helpers for AAID's `sessionPanelActivities` entries
 * (`aaid-background` and `aaid-subagents`).
 *
 * Kept React- and primitives-free so `tsconfig.test.json` compiles it for
 * direct `node:test` verification.
 *
 * @module all-agents-in-dsh/client/surfaces/panel-activities-logic
 */

import type { AaidBackgroundItemView, AaidSubagentRowView } from '../../shared/protocol.js'

/** Normalized activity status matching DSH `SessionPanelActivityItemStatus`. */
export type PanelActivityStatus =
  | 'running'
  | 'attention'
  | 'waiting'
  | 'done'
  | 'failed'
  | 'canceled'
  | 'inactive'

/** Structural view of one activity item passed to `sessionPanelActivities`. */
export interface PanelActivityItem {
  readonly id: string
  readonly status: PanelActivityStatus
  readonly text: string
  readonly time?: number | string | null
  readonly action?: { readonly kind: 'goto'; readonly onClick: () => void }
  readonly onStop?: () => Promise<boolean>
  readonly details?: {
    readonly title?: string
    readonly statusText?: string
    readonly description?: readonly string[]
  }
}

/** Structural subset of DSH's `sessions.list` snapshot needed for gating and dedupe. */
export interface SessionsListLikeSnapshot {
  readonly byId?: Readonly<Record<string, {
    readonly agentPreset?: string | null
    readonly projectionValues?: { readonly agentPreset?: string | null } | null
    readonly header?: { readonly agentPreset?: string | null } | null
  } | undefined>>
  readonly projectionsBySession?: Readonly<Record<string, {
    readonly values?: {
      readonly subagentCatalog?: readonly { readonly id?: unknown }[]
    } | null
  } | undefined>>
}

/** Structural translator shape. */
export type ActivityTranslate = (key: string, params?: Readonly<Record<string, string | number>>) => string

/**
 * Whether a session-list row is affirmatively an AAID session.
 * Native or unloaded rows return `false` so AAID never touches `hub.get()` for them.
 */
export function isAaidPresetRow(
  row: {
    readonly agentPreset?: string | null
    readonly projectionValues?: { readonly agentPreset?: string | null } | null
    readonly header?: { readonly agentPreset?: string | null } | null
  } | undefined,
): boolean {
  const projected = row?.projectionValues?.agentPreset
  const headerPreset = row?.header?.agentPreset
  const preset = projected !== undefined
    ? projected
    : headerPreset !== undefined
      ? headerPreset
      : row?.agentPreset
  return preset === 'aaid'
}

/**
 * Collect the child Session ids already published in DSH's native
 * `subagentCatalog` projection for `sessionId`.
 */
export function readNativeCatalogIds(
  snapshot: SessionsListLikeSnapshot | undefined,
  sessionId: string,
): ReadonlySet<string> {
  const catalog = snapshot?.projectionsBySession?.[sessionId]?.values?.subagentCatalog
  if (!Array.isArray(catalog) || catalog.length === 0) return EMPTY_IDS
  const ids = new Set<string>()
  for (const entry of catalog) {
    if (typeof entry?.id === 'string' && entry.id.length > 0) ids.add(entry.id)
  }
  return ids.size === 0 ? EMPTY_IDS : ids
}

const EMPTY_IDS: ReadonlySet<string> = new Set()

/**
 * Map a provider background/subagent status string onto DSH's closed
 * `SessionPanelActivityItemStatus` vocabulary.
 */
export function normalizeActivityStatus(
  raw: string | undefined,
  fallback: PanelActivityStatus = 'inactive',
): PanelActivityStatus {
  if (raw === undefined) return fallback
  switch (raw.trim().toLowerCase()) {
    case 'running':
    case 'stopping':
    case 'in_progress':
    case 'active':
      return 'running'
    case 'attention':
    case 'needs_input':
      return 'attention'
    case 'waiting':
    case 'pending':
    case 'queued':
      return 'waiting'
    case 'completed':
    case 'done':
    case 'succeeded':
      return 'done'
    case 'failed':
    case 'error':
      return 'failed'
    case 'canceled':
    case 'cancelled':
    case 'killed':
    case 'aborted':
      return 'canceled'
    default:
      return fallback
  }
}

/**
 * Stable cache key for the native catalog id set, used to avoid rebuilding
 * activity arrays when nothing changed.
 */
export function catalogKeyOf(ids: ReadonlySet<string>): string {
  if (ids.size === 0) return ''
  return [...ids].sort().join('\0')
}

/** Parse an ISO timestamp string to finite epoch milliseconds, else `undefined`. */
function parseStartedAtMs(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Project Paseo background work items into `sessionPanelActivities` rows.
 * Uses Paseo's `startedAt` when valid (leaving `time: undefined` otherwise so
 * DSH's `SessionPanelActivityHub` stamps a stable fallback timestamp), hides
 * stop controls when `canStop === false`, and avoids leaking raw `kind` values
 * as the hover card's lifecycle status text.
 */
export function backgroundActivityItems(
  items: readonly AaidBackgroundItemView[],
  options: {
    readonly stopHandler: (itemId: string) => () => Promise<boolean>
    readonly statusFallback?: string
  },
): PanelActivityItem[] {
  return items.map((item): PanelActivityItem => {
    const status = normalizeActivityStatus(item.status, 'running')
    const stoppable = (status === 'running' || status === 'attention' || status === 'waiting') && item.canStop !== false
    const time = parseStartedAtMs(item.startedAt)
    const descriptionLines: string[] = []
    if (item.description !== undefined && item.description !== '') {
      descriptionLines.push(item.description)
    } else if (item.command !== undefined && item.command !== '' && item.command !== item.title) {
      descriptionLines.push(item.command)
    }
    if (item.kind !== undefined && item.kind !== '' && item.kind !== item.title) {
      descriptionLines.push(item.kind)
    }
    const rawStatus = item.status?.trim()
    const isGenericRunning = status === 'running' && (rawStatus === undefined || rawStatus === '' || rawStatus.toLowerCase() === 'running')
    const statusText = isGenericRunning
      ? (options.statusFallback ?? rawStatus)
      : (rawStatus !== undefined && rawStatus !== '' ? rawStatus : options.statusFallback)
    return {
      id: item.id,
      status,
      text: item.title,
      ...(time === undefined ? {} : { time }),
      ...(stoppable ? { onStop: options.stopHandler(item.id) } : {}),
      details: {
        title: item.title,
        ...(statusText === undefined ? {} : { statusText }),
        ...(descriptionLines.length === 0 ? {} : { description: descriptionLines }),
      },
    }
  })
}

/**
 * Project AAID provider sub-agent rows into `sessionPanelActivities` rows,
 * skipping hidden rows and rows already mirrored into DSH's native
 * `subagentCatalog` (owned by `dsh-client-ui-subagent`).
 */
export function subagentActivityItems(
  rows: readonly AaidSubagentRowView[],
  options: {
    readonly nativeCatalogIds: ReadonlySet<string>
    readonly openActionFor: (row: AaidSubagentRowView) => { readonly kind: 'goto'; readonly onClick: () => void } | undefined
  },
): PanelActivityItem[] {
  const out: PanelActivityItem[] = []
  for (const row of rows) {
    if (row.hidden) continue
    if (row.childSessionId !== undefined && options.nativeCatalogIds.has(row.childSessionId)) continue
    const action = row.childSessionId === undefined ? undefined : options.openActionFor(row)
    const detailText = row.description ?? row.subtitle
    out.push({
      id: row.id,
      status: normalizeActivityStatus(row.status, 'inactive'),
      text: row.title ?? row.description ?? row.subtitle ?? row.paseoId,
      time: row.updatedAt,
      ...(action === undefined ? {} : { action }),
      details: {
        statusText: row.status,
        ...(detailText === undefined || detailText === null || detailText === '' ? {} : { description: [detailText] }),
      },
    })
  }
  return out
}
