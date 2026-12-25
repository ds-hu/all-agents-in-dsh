/**
 * Read-only RPC payloads (queue, background jobs, commands and provider
 * subagents). They depend on the Paseo adapter plus the binding store and
 * never mutate Session state, so they live outside the coordinator's write
 * path and are unit-testable with a structural adapter.
 *
 * @module all-agents-in-dsh/host/rpc-reads
 */
import type { AaidBackgroundItemView, AaidCommandView, AaidQueueRowView, AaidSubagentRowView } from '../shared/protocol.js'
import type { PaseoBackgroundItem, PaseoQueueItem, PaseoSubagentDescriptor } from './paseo/normalizer.js'
import type { BindingStore } from './store/bindings.js'
import { queueRowOf } from './rpc-views.js'

/** Draft command lookup target for an unbound session. */
export interface DraftCommandTarget {
  readonly provider: string
  readonly cwd: string
  readonly model: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly options?: Record<string, unknown>
}

/** Structural adapter slice needed by the read payloads. */
export interface ReadAdapter {
  queue(agentId: string): Promise<{ items: readonly PaseoQueueItem[]; held: boolean }>
  background(agentId: string): Promise<readonly PaseoBackgroundItem[]>
  commands(agentId: string): Promise<{ commands: readonly AaidCommandView[]; error?: string }>
  draftCommands?(
    agentKind: string,
    draft: { readonly cwd: string; readonly model?: string; readonly modeId?: string; readonly thinkingOptionId?: string; readonly options?: Record<string, unknown> },
  ): Promise<{ commands: readonly AaidCommandView[]; error?: string }>
  subagents(agentId: string): Promise<readonly (PaseoSubagentDescriptor & { readonly archivedAt?: string | null })[]>
}
/** Logger slice: diagnostics only. */
export interface ReadLogger { add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void }
/** Optional mirror slice used by child close. */
export interface ReadMirror { closeSubagent(sessionId: string, childSessionId: string): Promise<void> }

/** Dependencies of the read payloads. */
export interface ReadDeps {
  readonly paseo: ReadAdapter
  readonly bindings: BindingStore
  readonly log: ReadLogger
  readonly mirror?: ReadMirror | undefined
  readonly draftCommandTarget?: (sessionId: string) => DraftCommandTarget | undefined
}

const DRAFT_COMMANDS_TTL_MS = 30_000
const DRAFT_COMMANDS_CACHE_LIMIT = 64

interface CachedDraftCommands {
  readonly at: number
  readonly value: { commands: readonly AaidCommandView[]; status: 'ready'; error?: string }
}

const draftCacheByAdapter = new WeakMap<object, Map<string, CachedDraftCommands>>()
const draftInFlightByAdapter = new WeakMap<object, Map<string, Promise<{ commands: readonly AaidCommandView[]; status: 'idle' | 'ready' | 'error'; error?: string }>>>()

function draftCacheFor(adapter: object): Map<string, CachedDraftCommands> {
  let cache = draftCacheByAdapter.get(adapter)
  if (cache === undefined) {
    cache = new Map()
    draftCacheByAdapter.set(adapter, cache)
  }
  return cache
}

function draftInFlightFor(adapter: object): Map<string, Promise<{ commands: readonly AaidCommandView[]; status: 'idle' | 'ready' | 'error'; error?: string }>> {
  let inFlight = draftInFlightByAdapter.get(adapter)
  if (inFlight === undefined) {
    inFlight = new Map()
    draftInFlightByAdapter.set(adapter, inFlight)
  }
  return inFlight
}

/**
 * Project one normalized Paseo background item onto the browser view,
 * explicitly stripping `wire` (and its stop token).
 */
export function backgroundViewOf(item: PaseoBackgroundItem): AaidBackgroundItemView {
  return {
    id: item.id,
    title: item.title,
    ...(item.description === undefined ? {} : { description: item.description }),
    ...(item.status === undefined ? {} : { status: item.status }),
    ...(item.kind === undefined ? {} : { kind: item.kind }),
    ...(item.command === undefined ? {} : { command: item.command }),
    ...(item.startedAt === undefined ? {} : { startedAt: item.startedAt }),
    ...(item.canStop === undefined ? {} : { canStop: item.canStop }),
  }
}

/** Daemon queue plus whether it is held. */
export async function queuePayload(deps: ReadDeps, sessionId: string): Promise<{ queue: readonly AaidQueueRowView[]; held: boolean }> {
  const agentId = deps.bindings.get(sessionId)?.paseoAgentId
  if (agentId === null || agentId === undefined) return { queue: [], held: false }
  const snapshot = await deps.paseo.queue(agentId)
  return { queue: snapshot.items.map(queueRowOf), held: snapshot.held }
}

/** Deduplicate background items by id (keeping the highest wire `version` when present) and strip `wire`/`stopToken`. */
export function backgroundListViewOf(items: readonly PaseoBackgroundItem[]): readonly AaidBackgroundItemView[] {
  const byId = new Map<string, { readonly item: PaseoBackgroundItem; readonly version: number | undefined }>()
  for (const item of items) {
    const rawVersion = (item.wire as { version?: unknown } | undefined)?.version
    const version = typeof rawVersion === 'number' && Number.isFinite(rawVersion) ? rawVersion : undefined
    const prev = byId.get(item.id)
    if (prev === undefined || (version !== undefined && (prev.version === undefined || version >= prev.version))) {
      byId.set(item.id, { item, version })
    }
  }
  return [...byId.values()].map(({ item }) => backgroundViewOf(item))
}

/** Background jobs of this agent, deduped and projected without `wire`/`stopToken`. */
export async function backgroundPayload(deps: ReadDeps, sessionId: string): Promise<readonly AaidBackgroundItemView[]> {
  const agentId = deps.bindings.get(sessionId)?.paseoAgentId
  if (agentId === null || agentId === undefined) return []
  return backgroundListViewOf(await deps.paseo.background(agentId))
}

/** Provider commands/skills, with the loading/error state the client renders. */
export async function commandsPayload(deps: ReadDeps, sessionId: string): Promise<{ commands: readonly AaidCommandView[]; status: 'idle' | 'ready' | 'error'; error?: string }> {
  const agentId = deps.bindings.get(sessionId)?.paseoAgentId
  if (agentId === null || agentId === undefined) {
    return await draftCommandsPayload(deps, sessionId)
  }
  try {
    const result = await deps.paseo.commands(agentId)
    return { commands: result.commands, status: 'ready', ...(result.error === undefined ? {} : { error: result.error }) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    deps.log.add('warn', `aaid: commands for ${sessionId} failed: ${message}`)
    return { commands: [], status: 'error', error: message }
  }
}

async function draftCommandsPayload(
  deps: ReadDeps,
  sessionId: string,
): Promise<{ commands: readonly AaidCommandView[]; status: 'idle' | 'ready' | 'error'; error?: string }> {
  if (deps.paseo.draftCommands === undefined || deps.draftCommandTarget === undefined) {
    return { commands: [], status: 'idle' }
  }
  const target = deps.draftCommandTarget(sessionId)
  if (target === undefined || target.provider.length === 0 || target.cwd.length === 0 || target.model.length === 0) {
    return { commands: [], status: 'idle' }
  }
  const key = JSON.stringify([target.provider, target.cwd, target.model, target.modeId ?? '', target.thinkingOptionId ?? '', target.options ?? null])
  const cache = draftCacheFor(deps.paseo)
  const hit = cache.get(key)
  if (hit !== undefined && Date.now() - hit.at < DRAFT_COMMANDS_TTL_MS) return hit.value
  const inFlight = draftInFlightFor(deps.paseo)
  const existing = inFlight.get(key)
  if (existing !== undefined) return await existing
  const draft = {
    cwd: target.cwd,
    model: target.model,
    ...(target.modeId === undefined ? {} : { modeId: target.modeId }),
    ...(target.thinkingOptionId === undefined ? {} : { thinkingOptionId: target.thinkingOptionId }),
    ...(target.options === undefined ? {} : { options: target.options }),
  }
  const task = deps.paseo.draftCommands(target.provider, draft).then((result) => {
    const value = { commands: result.commands, status: 'ready' as const, ...(result.error === undefined ? {} : { error: result.error }) }
    if (result.error === undefined || result.commands.length > 0) {
      if (cache.size >= DRAFT_COMMANDS_CACHE_LIMIT) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(key, { at: Date.now(), value })
    }
    return value
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    deps.log.add('warn', `aaid: draft commands for ${sessionId} failed: ${message}`)
    return { commands: [] as readonly AaidCommandView[], status: 'error' as const, error: message }
  }).finally(() => {
    if (inFlight.get(key) === task) inFlight.delete(key)
  })
  inFlight.set(key, task)
  return await task
}

/** Provider subagent rows, joined with the mirrored child Session ids. */
export async function subagentsPayload(deps: ReadDeps, sessionId: string): Promise<readonly AaidSubagentRowView[]> {
  const binding = deps.bindings.get(sessionId)
  if (binding?.paseoAgentId === null || binding?.paseoAgentId === undefined) return []
  const rows = await deps.paseo.subagents(binding.paseoAgentId)
  return rows.map((d): AaidSubagentRowView => ({
    id: d.id, paseoId: d.id,
    ...(binding.subagents[d.id] === undefined ? {} : { childSessionId: binding.subagents[d.id] }),
    parentId: d.parentId ?? null, title: d.title ?? null, description: d.description ?? null, subtitle: d.subtitle ?? null,
    status: d.status, toolCallId: d.toolCallId ?? null, createdAt: d.createdAt, updatedAt: d.updatedAt,
    ...(d.archivedAt === null || d.archivedAt === undefined ? {} : { archived: true }), hidden: false,
  }))
}

/** Close one mirrored child, tolerating a mirror that is not attached or already gone. */
export async function closeChild(deps: ReadDeps, sessionId: string, childSessionId: string): Promise<void> {
  try { await deps.mirror?.closeSubagent(sessionId, childSessionId) } catch (error: unknown) {
    deps.log.add('warn', `aaid: could not close mirrored child ${childSessionId}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
