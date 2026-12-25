/**
 * The single authoritative persistent store for the AAID rewrite.
 *
 * One in-memory document, one serial promise queue, one writer — the old
 * `state.json` double-write race (catalog and bindings each holding a startup
 * snapshot) is structurally impossible here. Storage is a JSON file at
 * `$DSH_HOME/all-agents-in-dsh/bindings.v2.json` (via `dshHomePath` from
 * `@deepseek-ai/dsh-home-paths`), written to `<path>.tmp` then atomically
 * renamed. The DSH `ctx.storage` hub is not used: it is a backend registry —
 * a KV unit exists only when a backend registers and the domain layer
 * mounts, neither guaranteed in every profile. The file form is
 * deterministic and needs no host service. The catalog is never stored
 * here, so no write can clobber bindings again.
 *
 * Failure policy is fail-open: missing → empty silently; corrupt, foreign
 * version, or failed write → empty/in-memory plus a logger warning. Loading
 * never throws. When no v2 file exists, a v1 `state.json` is migrated once
 * (see `migrateV1`); the legacy file is left untouched and never read again
 * after the v2 file exists.
 *
 * @module all-agents-in-dsh/host/store/bindings
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/** On-disk schema version written by this store. */
export const BINDINGS_VERSION = 2

/** Plugin state directory name under `$DSH_HOME`. */
const STATE_DIRNAME = 'all-agents-in-dsh'

/** Host id stamped on bindings migrated from v1, which recorded none. */
const MIGRATED_HOST_ID = 'default'

/** One completed DSH turn pinned to the Paseo message that ended it (fork/rewind seeding). */
export interface TurnBoundary {
  /** DSH turn number (`step/start.turn`) this boundary closes. */
  dshTurn: number
  /** DSH Session event sequence at turn end. */
  turnEndSeq: number
  /** Paseo message id that completed the turn. */
  paseoMessageId: string
  /** Opaque cursor identifying the boundary on the Paseo side. */
  boundaryCursor: string
}

/** Durable binding between one DSH Session and one Paseo agent. Nullables are `null`, never absent. */
export interface PersistedSessionBinding {
  /** Paseo daemon host this agent lives on (`default` for migrated v1 rows). */
  hostId: string
  /** Paseo-side agent identity; `null` until the agent has been opened. */
  paseoAgentId: string | null
  /** Paseo provider id (`codex`, `claude`, …). */
  agentKind: string
  /** Model id as the provider spells it; `null` until picked. */
  modelId: string | null
  /** Provider mode id; `null` when none applies. */
  modeId: string | null
  /** Thinking-option id; `null` when none applies. */
  thinkingOptionId: string | null
  /** Provider-specific agent options, opaque JSON keyed by option id. */
  options: Record<string, unknown>
  /** Whether the user locked this Session's choices against inheritance. */
  locked: boolean
  /** Provider subagent id → mirrored DSH child Session id. */
  subagents: Record<string, string>
  /** Completed-turn boundaries, oldest first, for fork/rewind seeding. */
  turnBoundaries: TurnBoundary[]
  /** Latest plan snapshot (`{id?,text,status,activeForm?}` items) replayed after restart; `null` if none yet. */
  lastTodos: readonly unknown[] | null
  /** Provider turn id of the last settled turn; `null` before the first settlement. */
  lastSettledTurnId?: string | null
  /** External agent id that owned `lastSettledTurnId` (prevents cross-agent collisions). */
  lastSettledAgentId?: string | null
  /** Monotonic identity generation incremented whenever the bound agent/provider changes. */
  bindingGeneration?: number
  /** Compact metadata of the most recent delivery intent (never holds message body). */
  lastDelivery?: PersistedDeliveryMeta | null
  /** Legacy plaintext handoff text (quarantined by TurnDriver; never auto-sent without confirmation). */
  seedPrompt?: string | null
  /** Structured fork-context reference replacing persistent plaintext `seedPrompt`. */
  pendingForkContext?: {
    readonly sourceSessionId: string
    readonly sourceAgentId: string
    readonly sourceTurn: number
    readonly sourceBoundarySeq: number
    readonly sourceMessageId: string
    readonly itemCount: number
    readonly confirmed: boolean
    readonly createdAt: number
  } | null
  /** Highest turn kept after a provider rewind; boundaries past it were dropped. */
  rewoundToTurn?: number | null
  /** Provider handoff queued for the next drive (mid-chat switch). */
  pendingSwitch?: PendingProviderSwitch | null
  /** Optional recovery status when persistence or external reattach requires attention. */
  recoveryStatus?: 'persist-failed' | 'missing' | 'archived' | null
  /** Source provider session identity when imported (prevents duplicate bindings across DSH sessions). */
  importedFrom?: { readonly providerId: string; readonly providerSessionId: string } | null
  /** Audit record of the last rewind operation (prevents blind retry and records scope/status). */
  lastRewind?: {
    readonly operationId: string
    readonly scope: 'conversation' | 'files' | 'both'
    readonly turn: number
    readonly baseRevision: number
    readonly status: 'committed' | 'persist-failed'
    readonly at: number
  } | null
  /** Monotonic per-binding revision bumped on every committed write (CAS / staleness guard). */
  revision?: number
  /** Wall-clock milliseconds of the last mutation of this record. */
  updatedAt: number
}

/** Compact durable delivery metadata (zero message body). */
export interface PersistedDeliveryMeta {
  readonly operationId: string
  readonly sourceMessageIds: readonly string[]
  readonly behavior: 'queue' | 'steer' | 'interrupt'
  readonly status: 'intent' | 'queued' | 'steered' | 'turn_started' | 'out_of_band' | 'settled' | 'unverified' | 'failed' | 'canceled'
  readonly bindingGeneration: number
  readonly agentId: string
  readonly receiptId?: string
  readonly createdAt: number
}

/** Error thrown when a critical binding mutation cannot be safely persisted. */
export class BindingPersistenceError extends Error {
  constructor(
    message: string,
    readonly code: 'READ_ONLY' | 'WRITE_FAILED' | 'STORE_CLOSED',
    override readonly cause?: unknown,
  ) {
    super(message)
    this.name = 'BindingPersistenceError'
  }
}

/** One queued provider handoff, applied by the next turn drive. */
export interface PendingProviderSwitch {
  readonly providerId: string
  readonly modelId: string | null
  readonly modeId: string | null
  readonly thinkingOptionId: string | null
}

/** The most recent agent/model/mode/thinking pick, inherited by blank Sessions. */
export interface LastPicked {
  /** Paseo provider id of the last pick. */
  agentKind: string
  /** Model id of the last pick; `null` when the provider default applies. */
  modelId: string | null
  /** Mode id of the last pick; `null` when none applies. */
  modeId: string | null
  /** Thinking-option id of the last pick; `null` when none applies. */
  thinkingOptionId: string | null
}

/** Per-provider last-picked state (persisted optionally inside v2). */
export interface ProviderLastPicked {
  modelId: string | null
  modeId: string | null
  thinkingOptionId: string | null
  thinkingByModel?: Record<string, string | null>
}

/** The version-2 on-disk document. No catalog snapshot is ever stored here. */
export interface BindingsDocument {
  /** Schema version; always {@link BINDINGS_VERSION}. */
  version: 2
  /** Session id → durable binding. */
  bindings: Record<string, PersistedSessionBinding>
  /** Last user pick inherited by new blank Sessions; `null` until the first pick. */
  lastPicked: LastPicked | null
  /** Optional per-provider last picks so switching agents does not overwrite other providers. */
  lastPickedByProvider?: Record<string, ProviderLastPicked>
}

/** Minimal diagnostics sink; the Host adapts its log to this shape. Must not throw. */
export interface BindingStoreLogger {
  /** Report a recoverable persistence problem. */
  warn(message: string): void
}

/** Construction seams for {@link BindingStore}; every field is optional. */
export interface BindingStoreOptions {
  /** V2 file path. Defaults to `$DSH_HOME/all-agents-in-dsh/bindings.v2.json`. */
  readonly path?: string
  /** Legacy v1 path read once when no v2 file exists. Defaults to `$DSH_HOME/all-agents-in-dsh/state.json`. */
  readonly legacyPath?: string
  /** Diagnostics sink for corrupt files and failed writes; omitted means silent. */
  readonly logger?: BindingStoreLogger
}

/** Payload pushed to {@link BindingStore.onChange} listeners after a commit. */
export interface BindingChange {
  /** Session whose binding changed; `null` for a `lastPicked`-only change. */
  readonly sessionId: string | null
  /** Post-commit binding snapshot; `undefined` after removal. */
  readonly binding: PersistedSessionBinding | undefined
  /** Post-commit last pick. */
  readonly lastPicked: LastPicked | null
}

/** @returns `true` when the value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @returns the value when it is a string, else `null`. */
function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Deep-clone a JSON-shaped value so callers cannot mutate the stored document. */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** @returns an empty v2 document. */
function emptyDocument(): BindingsDocument {
  return { version: 2, bindings: {}, lastPicked: null }
}

/**
 * Resolve a default path under `$DSH_HOME`.
 * @returns the absolute path, or `undefined` when no home is resolvable (in-memory only).
 */
function defaultStatePath(file: string): string | undefined {
  try { return join(dshHomePath(STATE_DIRNAME), file) } catch { return undefined }
}

/**
 * Validate one untrusted v2 binding.
 * @returns the sanitised binding, or `undefined` when it has no usable `agentKind` and must be dropped.
 */
function sanitizeBinding(value: unknown): PersistedSessionBinding | undefined {
  if (!isRecord(value) || typeof value['agentKind'] !== 'string' || value['agentKind'].length === 0) return undefined
  const turnBoundaries: TurnBoundary[] = []
  if (Array.isArray(value['turnBoundaries'])) {
    for (const e of value['turnBoundaries']) {
      if (!isRecord(e)) continue
      if (typeof e['dshTurn'] !== 'number' || typeof e['turnEndSeq'] !== 'number') continue
      if (typeof e['paseoMessageId'] !== 'string' || typeof e['boundaryCursor'] !== 'string') continue
      turnBoundaries.push({ dshTurn: e['dshTurn'], turnEndSeq: e['turnEndSeq'], paseoMessageId: e['paseoMessageId'], boundaryCursor: e['boundaryCursor'] })
    }
  }
  const subagents: Record<string, string> = {}
  if (isRecord(value['subagents'])) {
    for (const [k, v] of Object.entries(value['subagents'])) if (typeof v === 'string') subagents[k] = v
  }
  return {
    hostId: typeof value['hostId'] === 'string' && value['hostId'].length > 0 ? value['hostId'] : MIGRATED_HOST_ID,
    paseoAgentId: stringOrNull(value['paseoAgentId']), agentKind: value['agentKind'],
    modelId: stringOrNull(value['modelId']), modeId: stringOrNull(value['modeId']),
    thinkingOptionId: stringOrNull(value['thinkingOptionId']),
    options: isRecord(value['options']) ? cloneJson(value['options']) : {},
    locked: value['locked'] === true, subagents, turnBoundaries,
    lastTodos: Array.isArray(value['lastTodos']) ? cloneJson(value['lastTodos']) : null,
    ...(typeof value['lastSettledTurnId'] === 'string' && value['lastSettledTurnId'].length > 0 ? { lastSettledTurnId: value['lastSettledTurnId'] } : {}),
    ...(typeof value['lastSettledAgentId'] === 'string' && value['lastSettledAgentId'].length > 0 ? { lastSettledAgentId: value['lastSettledAgentId'] } : {}),
    ...(typeof value['bindingGeneration'] === 'number' && Number.isSafeInteger(value['bindingGeneration']) && value['bindingGeneration'] >= 0 ? { bindingGeneration: value['bindingGeneration'] } : {}),
    ...(isDeliveryMeta(value['lastDelivery']) ? { lastDelivery: value['lastDelivery'] } : {}),
    ...(value['recoveryStatus'] === 'persist-failed' || value['recoveryStatus'] === 'missing' || value['recoveryStatus'] === 'archived' ? { recoveryStatus: value['recoveryStatus'] } : {}),
    ...(isImportedFrom(value['importedFrom']) ? { importedFrom: value['importedFrom'] } : {}),
    ...(isLastRewind(value['lastRewind']) ? { lastRewind: value['lastRewind'] } : {}),
    ...(typeof value['revision'] === 'number' && Number.isSafeInteger(value['revision']) && value['revision'] >= 0 ? { revision: value['revision'] } : {}),
    ...(typeof value['seedPrompt'] === 'string' ? { seedPrompt: value['seedPrompt'] } : {}),
    ...(isPendingForkContext(value['pendingForkContext']) ? { pendingForkContext: value['pendingForkContext'] } : {}),
    ...(typeof value['rewoundToTurn'] === 'number' ? { rewoundToTurn: value['rewoundToTurn'] } : {}),
    ...(isPendingSwitch(value['pendingSwitch']) ? { pendingSwitch: value['pendingSwitch'] } : {}),
    updatedAt: typeof value['updatedAt'] === 'number' ? value['updatedAt'] : 0,
  }
}

/** Validate one untrusted `lastPicked`; returns `null` when absent or unusable. */
function sanitizeLastPicked(value: unknown): LastPicked | null {
  if (!isRecord(value) || typeof value['agentKind'] !== 'string' || value['agentKind'].length === 0) return null
  return { agentKind: value['agentKind'], modelId: stringOrNull(value['modelId']), modeId: stringOrNull(value['modeId']), thinkingOptionId: stringOrNull(value['thinkingOptionId']) }
}

/** Validate optional `lastPickedByProvider`; missing/corrupt entries are ignored silently. */
function sanitizeLastPickedByProvider(value: unknown): Record<string, ProviderLastPicked> {
  if (!isRecord(value)) return {}
  const out: Record<string, ProviderLastPicked> = {}
  for (const [providerId, raw] of Object.entries(value)) {
    if (providerId.length === 0 || !isRecord(raw)) continue
    const thinkingByModel: Record<string, string | null> = {}
    if (isRecord(raw['thinkingByModel'])) {
      for (const [modelId, effort] of Object.entries(raw['thinkingByModel'])) {
        if (modelId.length === 0) continue
        if (effort === null || typeof effort === 'string') thinkingByModel[modelId] = effort
      }
    }
    out[providerId] = {
      modelId: stringOrNull(raw['modelId']),
      modeId: stringOrNull(raw['modeId']),
      thinkingOptionId: stringOrNull(raw['thinkingOptionId']),
      ...(Object.keys(thinkingByModel).length === 0 ? {} : { thinkingByModel }),
    }
  }
  return out
}

/**
 * Convert one v1 binding (old `state.ts` shape: `provider` route, `agentKind`, `model`, optional
 * `paseoAgentId`/`cwd`/`modeId`/`thinkingOptionId`/`updatedAt`) to v2. `cwd` is dropped: the
 * Session header is the post-restart authority. Fields v1 lacked start empty.
 * @returns the v2 binding, or `undefined` when the record has no usable kind.
 */
function migrateV1(value: unknown): PersistedSessionBinding | undefined {
  if (!isRecord(value) || typeof value['agentKind'] !== 'string' || value['agentKind'].length === 0) return undefined
  return {
    hostId: MIGRATED_HOST_ID, paseoAgentId: stringOrNull(value['paseoAgentId']), agentKind: value['agentKind'],
    modelId: typeof value['model'] === 'string' && value['model'].length > 0 ? value['model'] : null,
    modeId: stringOrNull(value['modeId']), thinkingOptionId: stringOrNull(value['thinkingOptionId']),
    options: {}, locked: false, subagents: {}, turnBoundaries: [], lastTodos: null, lastSettledTurnId: null, seedPrompt: null, rewoundToTurn: null, pendingSwitch: null,
    updatedAt: typeof value['updatedAt'] === 'number' ? value['updatedAt'] : 0,
  }
}

/**
 * The plugin's one authoritative persistent store. Lifecycle: construct
 * (paths/logger only, no IO), `open()` once to load/migrate, read
 * synchronously from memory, mutate through the async methods. Mutations
 * serialise through a promise queue and persist before notify, so
 * subscribers never see undurable state and concurrent updates never lose.
 * `close()` drains the queue; the instance may be reopened afterwards.
 */
export class BindingStore {
  private doc: BindingsDocument = emptyDocument()
  private queue: Promise<void> = Promise.resolve()
  private opened = false
  private closed = false
  private migratedPending = false
  private loadV2Absent = false
  private readOnlyReason: 'corrupt' | 'future-version' | 'unreadable' | undefined
  private readonly globalListeners = new Set<(change: BindingChange) => void>()
  private readonly sessionListeners = new Map<string, Set<(b: PersistedSessionBinding | undefined) => void>>()
  private readonly legacyFilePath: string | undefined
  private readonly logger: BindingStoreLogger | undefined
  /** Absolute v2 file path, or `undefined` in memory-only mode. */
  readonly filePath: string | undefined

  /** @param options - injected paths and logger; all optional. */
  constructor(options: BindingStoreOptions = {}) {
    this.filePath = options.path ?? defaultStatePath('bindings.v2.json')
    this.legacyFilePath = options.legacyPath ?? defaultStatePath('state.json')
    this.logger = options.logger
  }

  /** Load (and migrate) the document. Idempotent while open. Never throws; corrupt/foreign → read-only empty + warning. */
  async open(): Promise<void> {
    if (this.opened) return
    this.closed = false
    this.readOnlyReason = undefined
    this.doc = await this.loadV2() ?? await this.loadV1Migrated() ?? emptyDocument()
    this.opened = true
    if (this.migratedPending && this.readOnlyReason === undefined) {
      this.migratedPending = false
      await this.persist(this.doc)
    }
  }

  /** Whether writes are refused because the existing file is corrupt, unreadable, or from a newer schema version. */
  get isReadOnly(): boolean {
    return this.readOnlyReason !== undefined
  }

  /** Drain queued mutations and release subscribers. Further mutations warn-drop until reopened. */
  async close(): Promise<void> {
    await this.queue
    this.opened = false
    this.closed = true
    this.globalListeners.clear()
    this.sessionListeners.clear()
  }

  /** @returns an independent copy of one binding, or `undefined` when unbound. */
  get(sessionId: string): PersistedSessionBinding | undefined {
    const b = this.doc.bindings[sessionId]
    return b === undefined ? undefined : cloneJson(b)
  }

  /** @returns an independent copy of every binding, keyed by Session id. */
  list(): Record<string, PersistedSessionBinding> {
    return cloneJson(this.doc.bindings)
  }

  /** @returns an independent copy of the last pick, or `null` when nothing was picked. */
  lastPicked(): LastPicked | null {
    return this.doc.lastPicked === null ? null : cloneJson(this.doc.lastPicked)
  }

  /** @returns an independent copy of the last pick recorded for one provider, or `null`. */
  lastPickedFor(agentKind: string): ProviderLastPicked | null {
    const entry = this.doc.lastPickedByProvider?.[agentKind]
    return entry === undefined ? null : cloneJson(entry)
  }

  /** @returns an independent copy of every provider's last pick map. */
  lastPickedMap(): Record<string, ProviderLastPicked> {
    return this.doc.lastPickedByProvider === undefined ? {} : cloneJson(this.doc.lastPickedByProvider)
  }

  /** Replace one binding wholesale (cloned) and bump `revision`. */
  upsert(sessionId: string, value: PersistedSessionBinding): Promise<void> {
    return this.enqueue(sessionId, (doc) => {
      const prevRevision = doc.bindings[sessionId]?.revision ?? 0
      const copy = cloneJson(value)
      if (typeof copy.updatedAt !== 'number') copy.updatedAt = Date.now()
      copy.revision = Math.max(prevRevision + 1, typeof copy.revision === 'number' ? copy.revision : 1)
      doc.bindings[sessionId] = copy
      return true
    })
  }

  /** Shallow-merge into an existing binding, bump `revision` and stamp `updatedAt`; missing binding is a no-op. */
  patch(sessionId: string, partial: Partial<PersistedSessionBinding>): Promise<void> {
    return this.enqueue(sessionId, (doc) => {
      const current = doc.bindings[sessionId]
      if (current === undefined) return false
      const nextRevision = (current.revision ?? 0) + 1
      doc.bindings[sessionId] = { ...current, ...cloneJson(partial), revision: nextRevision, updatedAt: Date.now() }
      return true
    })
  }

  /** @returns whether a binding was actually removed. */
  async remove(sessionId: string): Promise<boolean> {
    let removed = false
    await this.enqueue(sessionId, (doc) => {
      if (doc.bindings[sessionId] === undefined) return false
      delete doc.bindings[sessionId]
      removed = true
      return true
    })
    return removed
  }

  /** Remember the latest user pick globally and per provider (plus per-model thinking effort). */
  rememberPicked(value: LastPicked): Promise<void> {
    return this.enqueue(null, (doc) => {
      if (value.agentKind.trim().length === 0) return false
      const copy = cloneJson(value)
      doc.lastPicked = copy
      const byProvider = doc.lastPickedByProvider ?? (doc.lastPickedByProvider = {})
      const prev = byProvider[copy.agentKind]
      const thinkingByModel = prev?.thinkingByModel === undefined ? {} : { ...prev.thinkingByModel }
      if (typeof copy.modelId === 'string' && copy.modelId.length > 0) {
        thinkingByModel[copy.modelId] = copy.thinkingOptionId
      }
      byProvider[copy.agentKind] = {
        modelId: copy.modelId,
        modeId: copy.modeId,
        thinkingOptionId: copy.thinkingOptionId,
        ...(Object.keys(thinkingByModel).length === 0 ? {} : { thinkingByModel }),
      }
      return true
    }, { critical: false })
  }

  /** Record a mirrored subagent (paseo id → child Session id). No-op when the parent is unbound. */
  setSubagent(sessionId: string, paseoSubagentId: string, dshChildSessionId: string): Promise<void> {
    return this.enqueue(sessionId, (doc) => {
      const current = doc.bindings[sessionId]
      if (current === undefined) return false
      current.subagents[paseoSubagentId] = dshChildSessionId
      current.revision = (current.revision ?? 0) + 1
      current.updatedAt = Date.now()
      return true
    })
  }

  /** Forget one mirrored subagent. No-op when unbound or the id is unknown. */
  removeSubagent(sessionId: string, paseoSubagentId: string): Promise<void> {
    return this.enqueue(sessionId, (doc) => {
      const current = doc.bindings[sessionId]
      if (current === undefined || current.subagents[paseoSubagentId] === undefined) return false
      delete current.subagents[paseoSubagentId]
      current.revision = (current.revision ?? 0) + 1
      current.updatedAt = Date.now()
      return true
    })
  }

  /** Append one completed-turn boundary (oldest first). No-op when unbound. */
  appendTurnBoundary(sessionId: string, boundary: TurnBoundary): Promise<void> {
    return this.enqueue(sessionId, (doc) => {
      const current = doc.bindings[sessionId]
      if (current === undefined) return false
      current.turnBoundaries.push(cloneJson(boundary))
      current.revision = (current.revision ?? 0) + 1
      current.updatedAt = Date.now()
      return true
    })
  }

  /** Record the provider turn id of the last settlement (no-op when unbound). */
  setLastSettledTurn(sessionId: string, turnId: string | null): Promise<void> {
    return this.enqueue(sessionId, (doc) => {
      const current = doc.bindings[sessionId]
      if (current === undefined) return false
      current.lastSettledTurnId = turnId === null || turnId.length === 0 ? null : turnId
      current.revision = (current.revision ?? 0) + 1
      current.updatedAt = Date.now()
      return true
    })
  }

  /** Replace the plan snapshot replayed after restart (`null` clears). No-op when unbound. */
  setLastTodos(sessionId: string, todos: readonly unknown[] | null): Promise<void> {
    return this.enqueue(sessionId, (doc) => {
      const current = doc.bindings[sessionId]
      if (current === undefined) return false
      current.lastTodos = todos === null ? null : cloneJson([...todos])
      current.revision = (current.revision ?? 0) + 1
      current.updatedAt = Date.now()
      return true
    })
  }

  /** Resolve once every mutation queued so far has been persisted. */
  async flush(): Promise<void> { await this.queue }

  /**
   * Subscribe to every committed change (`null` session id for `lastPicked`-only).
   * Fires once per commit, after the write, with post-commit snapshots.
   * @returns an unsubscribe function.
   */
  onChange(listener: (change: BindingChange) => void): () => void {
    this.globalListeners.add(listener)
    return () => { this.globalListeners.delete(listener) }
  }

  /**
   * Subscribe to committed changes for one Session only.
   * @returns an unsubscribe function; the listener gets `undefined` after removal.
   */
  onSessionChange(sessionId: string, listener: (binding: PersistedSessionBinding | undefined) => void): () => void {
    let set = this.sessionListeners.get(sessionId)
    if (set === undefined) { set = new Set(); this.sessionListeners.set(sessionId, set) }
    set.add(listener)
    const captured = set
    return () => { captured.delete(listener); if (captured.size === 0) this.sessionListeners.delete(sessionId) }
  }

  /**
   * Serialise one candidate → persist → commit → notify cycle. Invocation order
   * is the commit order; a failing cycle never mutates `this.doc` and never
   * breaks subsequent items in the queue. Critical writes throw on disk or
   * read-only failure; non-critical selection memory warns instead.
   */
  private enqueue(sessionId: string | null, mutate: (doc: BindingsDocument) => boolean, opts: { readonly critical?: boolean } = {}): Promise<void> {
    const critical = opts.critical !== false
    const task = this.queue.then(async () => {
      if (this.closed || !this.opened) {
        const msg = 'aaid: binding mutation dropped; store is not open'
        this.logger?.warn(msg)
        if (critical) throw new BindingPersistenceError(msg, 'STORE_CLOSED')
        return
      }
      if (this.readOnlyReason !== undefined) {
        const msg = `aaid: refusing to overwrite bindings file (${this.readOnlyReason})`
        this.logger?.warn(msg)
        if (critical) throw new BindingPersistenceError(msg, 'READ_ONLY')
        return
      }
      const candidate = cloneJson(this.doc)
      let changed: boolean
      try { changed = mutate(candidate) } catch (error) {
        this.logger?.warn(`aaid: binding mutation failed: ${String(error)}`)
        if (critical) throw error
        return
      }
      if (!changed) return
      try {
        await this.persist(candidate)
      } catch (error) {
        if (critical) throw new BindingPersistenceError(`aaid: bindings file write failed: ${String(error)}`, 'WRITE_FAILED', error)
        return
      }
      this.doc = candidate
      this.notify(sessionId)
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  /** Push post-commit snapshots to subscribers; a throwing listener is warned and isolated. */
  private notify(sessionId: string | null): void {
    const raw = sessionId === null ? undefined : this.doc.bindings[sessionId]
    const snapshot = raw === undefined ? undefined : cloneJson(raw)
    for (const listener of [...this.globalListeners]) {
      try {
        listener({ sessionId, binding: snapshot === undefined ? undefined : cloneJson(snapshot), lastPicked: this.doc.lastPicked === null ? null : cloneJson(this.doc.lastPicked) })
      } catch (error) { this.logger?.warn(`aaid: binding change listener failed: ${String(error)}`) }
    }
    if (sessionId === null) return
    const listeners = this.sessionListeners.get(sessionId)
    if (listeners === undefined) return
    for (const listener of [...listeners]) {
      try { listener(snapshot === undefined ? undefined : cloneJson(snapshot)) }
      catch (error) { this.logger?.warn(`aaid: binding change listener failed: ${String(error)}`) }
    }
  }

  /**
   * Write the candidate document atomically (`<path>.tmp` + rename). Queue-only
   * (plus once at migration), so the temp name cannot collide. On failure,
   * cleans up the temp file, warns, and rethrows so callers never publish an
   * unpersisted binding as committed.
   */
  private async persist(doc: BindingsDocument): Promise<void> {
    if (this.filePath === undefined) return
    const temporary = `${this.filePath}.tmp`
    try {
      await mkdir(dirname(this.filePath), { recursive: true })
      await writeFile(temporary, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
      await rename(temporary, this.filePath)
    } catch (error) {
      this.logger?.warn(`aaid: bindings file write failed: ${String(error)}`)
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }

  /** @returns the v2 document, or `null` (absent sets `loadV2Absent`; corrupt/foreign enters read-only mode so writes never overwrite it). */
  private async loadV2(): Promise<BindingsDocument | null> {
    this.loadV2Absent = false
    if (this.filePath === undefined) { this.loadV2Absent = true; return null }
    let text: string
    try { text = await readFile(this.filePath, 'utf8') } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') this.loadV2Absent = true
      else {
        this.readOnlyReason = 'unreadable'
        this.logger?.warn(`aaid: bindings file unreadable, opening read-only: ${String(error)}`)
      }
      return null
    }
    let parsed: unknown
    try { parsed = JSON.parse(text) as unknown } catch (error) {
      this.readOnlyReason = 'corrupt'
      this.logger?.warn(`aaid: bindings file corrupt, opening read-only to protect existing data: ${String(error)}`)
      return null
    }
    if (!isRecord(parsed) || parsed['version'] !== BINDINGS_VERSION) {
      this.readOnlyReason = 'future-version'
      this.logger?.warn('aaid: bindings file has an unrecognised version, opening read-only to protect existing data')
      return null
    }
    const bindings: Record<string, PersistedSessionBinding> = {}
    if (isRecord(parsed['bindings'])) {
      for (const [id, raw] of Object.entries(parsed['bindings'])) {
        const binding = sanitizeBinding(raw)
        if (binding !== undefined) bindings[id] = binding
      }
    }
    const lastPickedByProvider = sanitizeLastPickedByProvider(parsed['lastPickedByProvider'])
    return {
      version: 2,
      bindings,
      lastPicked: sanitizeLastPicked(parsed['lastPicked']),
      ...(Object.keys(lastPickedByProvider).length === 0 ? {} : { lastPickedByProvider }),
    }
  }

  /** Migrate v1 `state.json` when v2 was absent; sets `migratedPending` so `open()` persists v2. */
  private async loadV1Migrated(): Promise<BindingsDocument | null> {
    if (!this.loadV2Absent || this.legacyFilePath === undefined) return null
    let parsed: unknown
    try { parsed = JSON.parse(await readFile(this.legacyFilePath, 'utf8')) as unknown } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') this.logger?.warn(`aaid: legacy state file unreadable, starting empty: ${String(error)}`)
      return null
    }
    if (!isRecord(parsed) || parsed['version'] !== 1) {
      this.logger?.warn('aaid: legacy state file has an unrecognised version, starting empty')
      return null
    }
    const bindings: Record<string, PersistedSessionBinding> = {}
    if (isRecord(parsed['bindings'])) {
      for (const [id, raw] of Object.entries(parsed['bindings'])) {
        const binding = migrateV1(raw)
        if (binding !== undefined) bindings[id] = binding
      }
    }
    this.migratedPending = true
    return { version: 2, bindings, lastPicked: null }
  }
}

function isPendingForkContext(value: unknown): value is NonNullable<PersistedSessionBinding['pendingForkContext']> {
  if (!isRecord(value)) return false
  return typeof value['sourceSessionId'] === 'string' && value['sourceSessionId'].length > 0
    && typeof value['sourceAgentId'] === 'string' && value['sourceAgentId'].length > 0
    && typeof value['sourceTurn'] === 'number' && Number.isSafeInteger(value['sourceTurn']) && value['sourceTurn'] >= 1
    && typeof value['sourceBoundarySeq'] === 'number' && Number.isSafeInteger(value['sourceBoundarySeq']) && value['sourceBoundarySeq'] >= 0
    && typeof value['sourceMessageId'] === 'string' && value['sourceMessageId'].length > 0
    && typeof value['itemCount'] === 'number' && Number.isSafeInteger(value['itemCount']) && value['itemCount'] >= 0
    && typeof value['confirmed'] === 'boolean'
    && typeof value['createdAt'] === 'number'
}

/** Validate a persisted pending handoff without trusting its shape. */
function isPendingSwitch(value: unknown): value is PendingProviderSwitch {
  if (!isRecord(value)) return false
  return typeof value['providerId'] === 'string'
    && (value['modelId'] === null || typeof value['modelId'] === 'string')
    && (value['modeId'] === null || typeof value['modeId'] === 'string')
    && (value['thinkingOptionId'] === null || typeof value['thinkingOptionId'] === 'string')
}

const DELIVERY_STATUSES = new Set([
  'intent', 'queued', 'steered', 'turn_started', 'out_of_band', 'settled', 'unverified', 'failed', 'canceled',
])

function isImportedFrom(value: unknown): value is { readonly providerId: string; readonly providerSessionId: string } {
  if (!isRecord(value)) return false
  return typeof value['providerId'] === 'string' && value['providerId'].length > 0
    && typeof value['providerSessionId'] === 'string' && value['providerSessionId'].length > 0
}

function isLastRewind(value: unknown): value is NonNullable<PersistedSessionBinding['lastRewind']> {
  if (!isRecord(value)) return false
  return typeof value['operationId'] === 'string' && value['operationId'].length > 0
    && (value['scope'] === 'conversation' || value['scope'] === 'files' || value['scope'] === 'both')
    && typeof value['turn'] === 'number' && Number.isSafeInteger(value['turn']) && value['turn'] >= 1
    && typeof value['baseRevision'] === 'number' && Number.isSafeInteger(value['baseRevision']) && value['baseRevision'] >= 0
    && (value['status'] === 'committed' || value['status'] === 'persist-failed')
    && typeof value['at'] === 'number'
}

/** Validate compact durable delivery metadata (never permits message body fields). */
function isDeliveryMeta(value: unknown): value is PersistedDeliveryMeta {
  if (!isRecord(value)) return false
  return typeof value['operationId'] === 'string'
    && Array.isArray(value['sourceMessageIds'])
    && value['sourceMessageIds'].every((id) => typeof id === 'string')
    && (value['behavior'] === 'queue' || value['behavior'] === 'steer' || value['behavior'] === 'interrupt')
    && typeof value['status'] === 'string' && DELIVERY_STATUSES.has(value['status'])
    && typeof value['bindingGeneration'] === 'number' && Number.isSafeInteger(value['bindingGeneration']) && value['bindingGeneration'] >= 0
    && typeof value['agentId'] === 'string'
    && typeof value['createdAt'] === 'number'
    && (value['receiptId'] === undefined || typeof value['receiptId'] === 'string')
}
