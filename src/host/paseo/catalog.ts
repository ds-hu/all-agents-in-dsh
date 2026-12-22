/**
 * Paseo provider catalog (REFACTOR_PLAN Phase 1 item 2): the daemon's provider
 * snapshot, normalized to plain JSON and cached in memory for a short TTL.
 *
 * The catalog owns no socket and writes no disk: the pool dials, subscribes to
 * pushed provider snapshots, and forwards every change through `onChange`;
 * this module only re-reads `pool.providers()`, normalizes via
 * {@link providerEntriesOf}, and shapes the result for pickers/settings. When
 * the daemon is unreachable the last good snapshot is served with
 * `stale: true` — `refresh()` never throws for a down daemon.
 *
 * Offered agents follow `enabledAgentsMode`, re-read from `config` on every
 * build (never cached at construction, so a `.volatile()` settings change
 * re-filters immediately via {@link PaseoCatalog.reconcile}):
 * - `'all-ready'`: every provider the daemon reports `ready`.
 * - `'selected'`: exactly `enabledAgents`. An empty list offers NONE — it
 *   never falls back to all-ready (the old empty→all bug, pinned here).
 *
 * Snapshots are plain JSON (no class instances, no functions), deep-frozen,
 * and stable: the same daemon entries + config build a deep-equal snapshot
 * (no wall-clock field; `refreshedAt` is the last successful fetch time).
 *
 * @module all-agents-in-dsh/host/paseo/catalog
 */

import { DEFAULT_HOST_ID, type PaseoPoolStatus } from './host-pool.js'
import {
  capabilitiesOf,
  controlListOf,
  providerEntriesOf,
  type PaseoCapabilities,
  type PaseoOptionControl,
  type PaseoProviderEntry,
} from './normalizer.js'
import type { AaidModeView, AaidModelView, AaidThinkingOptionView } from '../../shared/protocol.js'
import type { ConnectionState } from '../../shared/state-machines.js'

/** Follow-up read while a provider catalog probe is still settling. */
const PASEO_CATALOG_SETTLE_RETRY_MS = 2_000

/** How long a live per-host catalog is trusted before `refresh()` re-asks the pool. */
const PASEO_CATALOG_TTL_MS = 20_000

/** Provider health as the daemon reports it. */
export type PaseoCatalogProviderStatus = 'ready' | 'loading' | 'error' | 'unavailable'

/** One selectable choice of a `select` control (daemon order preserved). */
export interface PaseoCatalogControlChoiceView {
  readonly value: string
  readonly label: string
  readonly description?: string
}

/** One provider feature control (`controls[]` on the snapshot entry, normalized). */
export interface PaseoCatalogControlView {
  readonly key: string
  readonly type: 'toggle' | 'select'
  readonly label: string
  readonly description?: string
  readonly tooltip?: string
  readonly icon?: string
  readonly defaultValue?: boolean | string
  readonly choices?: readonly PaseoCatalogControlChoiceView[]
  readonly desktopTrigger?: 'icon' | 'label'
}

/** One provider (agent kind) as this installation sees it; plain JSON. */
export interface PaseoCatalogProviderView {
  /** Paseo provider id (`codex`, `claude`, …) — the agent `kind`. */
  readonly kind: string
  /** Host that reported this provider (first host, by hostId order, wins on duplicates). */
  readonly hostId: string
  readonly label: string
  readonly description?: string
  readonly status: PaseoCatalogProviderStatus
  /** Daemon reports it `ready` and enabled: it can be driven right now. */
  readonly ready: boolean
  /** Offered under the current `enabledAgentsMode`/`enabledAgents` (see module doc). */
  readonly enabled: boolean
  readonly error?: string
  readonly docsUrl?: string
  readonly iconSvg?: string
  readonly defaultModeId?: string | null
  readonly models: readonly AaidModelView[]
  readonly modes: readonly AaidModeView[]
  /** Provider feature controls; empty when the snapshot entry carries none. */
  readonly controls: readonly PaseoCatalogControlView[]
  /** Capability flags resolved to booleans; absent junk reads as all-`false`. */
  readonly capabilities: PaseoCapabilities
}

/** One daemon host in a snapshot: pool status plus last successful catalog read. */
export interface PaseoCatalogHostView {
  readonly hostId: string
  readonly target: string
  readonly state: ConnectionState
  readonly connected: boolean
  readonly version?: string
  readonly error?: string
  /** Epoch ms of the last successful `providers()` read for this host. */
  readonly refreshedAt?: number
}

/** Immutable catalog snapshot; plain JSON, deep-frozen before it leaves this module. */
export interface PaseoCatalogSnapshot {
  readonly hosts: readonly PaseoCatalogHostView[]
  /** Every provider any host reported, deduplicated by kind and sorted by kind. */
  readonly providers: readonly PaseoCatalogProviderView[]
  /**
   * Kinds currently offered: all-ready → ready kinds (sorted); selected →
   * exactly `enabledAgents` (config order, empty offers none).
   */
  readonly offeredKinds: readonly string[]
  /** `true` when not freshly confirmed: last refresh failed, never succeeded, or no host connected. */
  readonly stale: boolean
  /** Epoch ms of the newest successful per-host read; absent before the first success. */
  readonly refreshedAt?: number
  /** First failure of the last refresh round, user-facing; absent when it fully succeeded. */
  readonly error?: string
}

/** Compact status projection (pool state + snapshot freshness) for banners/settings. */
export interface PaseoCatalogStatusView {
  readonly state: ConnectionState
  readonly connected: boolean
  readonly stale: boolean
  readonly error?: string
  readonly refreshedAt?: number
  readonly offeredKinds: readonly string[]
}

/** Change listener; receives the newly published snapshot. Failures are isolated. */
export type PaseoCatalogListener = (snapshot: PaseoCatalogSnapshot) => void

/** Diagnostics sink (Host `DiagnosticLog` satisfies it). Must not throw. */
export interface PaseoCatalogLogger {
  add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

/**
 * Pool port: the subset of `PaseoHostPool` the catalog needs (structurally
 * satisfied by the real pool). `providers()` may throw `PaseoUnavailableError`.
 */
export interface PaseoCatalogPoolPort {
  providers(hostId?: string, force?: boolean): Promise<readonly PaseoProviderEntry[]>
  onChange(listener: (status: PaseoPoolStatus) => void): () => void
  status(): PaseoPoolStatus
}

/**
 * Config port: structurally the Host `Config` slice this catalog reads.
 * `enabledAgents` may be a plain list or a `.volatile()` reference (`get()`);
 * either way it is re-read on every build, never cached at construction.
 */
export interface PaseoCatalogConfig {
  readonly enabledAgentsMode: 'all-ready' | 'selected'
  readonly enabledAgents: readonly string[] | { get(): readonly string[] }
}

/** Construction ports for {@link PaseoCatalog}; every dependency is injected. */
export interface PaseoCatalogPorts {
  readonly pool: PaseoCatalogPoolPort
  readonly config: PaseoCatalogConfig
  readonly logger?: PaseoCatalogLogger
  /** Clock seam for tests; defaults to `Date.now`. */
  readonly now?: () => number
}

/** Successful per-host read kept for the TTL window and for stale serving. */
interface HostCacheEntry {
  readonly at: number
  readonly entries: readonly PaseoProviderEntry[]
}

/** Empty pool status used when the port has nothing to report yet. */
const EMPTY_POOL_STATUS: PaseoPoolStatus = { state: 'disconnected', connected: false, hosts: [] }

/**
 * Provider catalog over a {@link PaseoCatalogPoolPort}. Construct (reads
 * nothing) → `open()` (subscribes once) → `refresh()`/`snapshot()` → `close()`.
 * Reopenable after `close()`; the in-memory cache survives.
 */
export class PaseoCatalog {
  private readonly cache = new Map<string, HostCacheEntry>()
  private readonly listeners = new Set<PaseoCatalogListener>()
  private unsubscribePool: (() => void) | undefined
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private inflight: Promise<PaseoCatalogSnapshot> | undefined
  private lastError: string | undefined
  private published: PaseoCatalogSnapshot

  constructor(private readonly ports: PaseoCatalogPorts) {
    this.published = freezeSnapshot(this.build())
  }

  /** Subscribe once to pool changes (which include pushed provider snapshots). Idempotent. */
  open(): void {
    if (this.unsubscribePool !== undefined) return
    // The pool already subscribes to daemon provider pushes and forwards them
    // via onChange, so no second provider subscription is needed here.
    this.unsubscribePool = this.ports.pool.onChange((status) => {
      this.onPoolChanged(status)
    })
  }

  /** Unsubscribe from the pool and drop catalog listeners. Idempotent; cache is kept. */
  close(): void {
    this.unsubscribePool?.()
    this.unsubscribePool = undefined
    this.clearSettleRetry()
    this.listeners.clear()
  }

  /** Observe published snapshots; fires only when the snapshot actually changes. */
  onChange(listener: PaseoCatalogListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Re-read providers from the pool and publish the rebuilt snapshot.
   *
   * Without `hostId`, every host the pool reports is refreshed (the default
   * host when the pool reports none yet); hosts inside {@link PASEO_CATALOG_TTL_MS}
   * are served from cache unless `force`. Concurrent calls share one round.
   * An unreachable daemon never throws: the stale snapshot is published with
   * `stale: true` and `error` set, and that snapshot is returned.
   *
   * @param hostId - pool host id; omitted means all known hosts.
   * @param force - ignore the TTL window (also passed through to the pool).
   */
  async refresh(hostId?: string, force = false): Promise<PaseoCatalogSnapshot> {
    if (this.inflight !== undefined) return this.inflight
    const run = this.refreshOnce(hostId, force)
    this.inflight = run.finally(() => {
      this.inflight = undefined
    })
    return this.inflight
  }

  /**
   * Rebuild from cached entries + current config and publish if changed.
   *
   * Call after a settings write (`enabledAgents*`): re-filtering is immediate
   * and no daemon round trip happens. Returns the published snapshot.
   */
  reconcile(): PaseoCatalogSnapshot {
    return this.publish(freezeSnapshot(this.build()))
  }

  /** Current snapshot, rebuilt from cache + live config + pool status (never dials). */
  snapshot(): PaseoCatalogSnapshot {
    return freezeSnapshot(this.build())
  }

  /** Compact status: pool connection state plus snapshot freshness/offer list. */
  status(): PaseoCatalogStatusView {
    const pool = this.safePoolStatus()
    const snapshot = this.snapshot()
    return {
      state: pool.state,
      connected: pool.connected,
      stale: snapshot.stale,
      offeredKinds: snapshot.offeredKinds,
      ...(snapshot.error === undefined ? {} : { error: snapshot.error }),
      ...(snapshot.refreshedAt === undefined ? {} : { refreshedAt: snapshot.refreshedAt }),
    }
  }

  /** Offered providers only (see `snapshot.offeredKinds`), in snapshot order. */
  providers(): readonly PaseoCatalogProviderView[] {
    const snapshot = this.snapshot()
    const offered = new Set(snapshot.offeredKinds)
    return snapshot.providers.filter((provider) => offered.has(provider.kind))
  }

  /** One daemon-known provider by kind, offered or not; `undefined` when unknown. */
  agent(kind: string): PaseoCatalogProviderView | undefined {
    return this.snapshot().providers.find((provider) => provider.kind === kind)
  }

  /** Models of one provider; empty when the kind is unknown. */
  models(kind: string): readonly AaidModelView[] {
    return this.agent(kind)?.models ?? []
  }

  /** Modes of one provider; empty when the kind is unknown. */
  modes(kind: string): readonly AaidModeView[] {
    return this.agent(kind)?.modes ?? []
  }

  /** Feature controls of one provider; empty when the kind is unknown. */
  controls(kind: string): readonly PaseoCatalogControlView[] {
    return this.agent(kind)?.controls ?? []
  }

  /** One refresh round; per-host failures degrade to stale cache, never throw. */
  private async refreshOnce(hostId: string | undefined, force: boolean): Promise<PaseoCatalogSnapshot> {
    const known = this.safePoolStatus().hosts.map((host) => host.hostId)
    const targets = hostId !== undefined ? [hostId] : known.length > 0 ? known : [DEFAULT_HOST_ID]
    const now = this.now()
    const due = targets.filter((id) => {
      if (force) return true
      const cached = this.cache.get(id)
      return cached === undefined || now - cached.at >= PASEO_CATALOG_TTL_MS
    })
    if (due.length === 0) return this.publish(freezeSnapshot(this.build()))
    let firstError: string | undefined
    await Promise.all(due.map(async (id) => {
      try {
        const entries = providerEntriesOf(await this.ports.pool.providers(id, force))
        this.cache.set(id, { at: this.now(), entries })
        this.log('debug', `aaid: catalog host ${id}: ${entries.map((entry) => `${entry.provider}=${entry.status}${entry.enabled === false ? '(disabled)' : ''}${entry.error === undefined ? '' : `(${entry.error})`}`).join(', ') || '(no providers)'}`)
      } catch (error) {
        const message = errorMessage(error)
        if (firstError === undefined) firstError = message
        this.log('warn', `aaid: catalog refresh for host ${id} failed: ${message}`)
      }
    }))
    this.lastError = firstError
    const snapshot = this.publish(freezeSnapshot(this.build()))
    this.scheduleSettleRetry()
    return snapshot
  }

  /** Pure build: cache + live config + live pool status → plain-JSON snapshot. */
  private build(): PaseoCatalogSnapshot {
    const poolStatus = this.safePoolStatus()
    const raw: { hostId: string; entry: PaseoProviderEntry; ready: boolean }[] = []
    const seen = new Set<string>()
    for (const hostId of [...this.cache.keys()].sort(compareStrings)) {
      for (const entry of this.cache.get(hostId)?.entries ?? []) {
        if (seen.has(entry.provider)) continue
        seen.add(entry.provider)
        raw.push({ hostId, entry, ready: entry.status === 'ready' && entry.enabled !== false })
      }
    }
    raw.sort((left, right) => compareStrings(left.entry.provider, right.entry.provider))
    const offeredKinds = this.offeredKindsOf(raw)
    const offered = new Set(offeredKinds)
    const providers = raw.map(({ hostId, entry, ready }): PaseoCatalogProviderView => ({
      kind: entry.provider,
      hostId,
      label: entry.label ?? entry.provider,
      ...(entry.description === undefined ? {} : { description: entry.description }),
      status: entry.status,
      ready,
      enabled: offered.has(entry.provider),
      ...(entry.error === undefined ? {} : { error: entry.error }),
      ...(entry.docsUrl === undefined ? {} : { docsUrl: entry.docsUrl }),
      ...(entry.iconSvg === undefined ? {} : { iconSvg: entry.iconSvg }),
      ...(entry.defaultModeId === undefined ? {} : { defaultModeId: entry.defaultModeId }),
      models: (entry.models ?? []).map(modelViewOf),
      modes: (entry.modes ?? []).map(modeViewOf),
      controls: controlListOf(entry).map(controlViewOf),
      capabilities: capabilitiesOf(entry),
    }))
    const refreshedAt = this.newestCacheAt()
    const stale = this.lastError !== undefined
      || refreshedAt === undefined
      || (poolStatus.hosts.length > 0 && !poolStatus.connected)
    return {
      hosts: this.hostViews(poolStatus),
      providers,
      offeredKinds,
      stale,
      ...(refreshedAt === undefined ? {} : { refreshedAt }),
      ...(this.lastError === undefined ? {} : { error: this.lastError }),
    }
  }

  /**
   * Offered kinds for the current config. `'selected'` returns exactly
   * `enabledAgents` (deduplicated, config order) — empty means NONE and never
   * falls back to all-ready. `'all-ready'` returns the ready kinds, sorted.
   */
  private offeredKindsOf(raw: readonly { entry: PaseoProviderEntry; ready: boolean }[]): readonly string[] {
    if (this.configMode() === 'selected') return dedupe(this.enabledAgents())
    return raw.filter((row) => row.ready).map((row) => row.entry.provider)
  }

  /** Host views: pool-reported hosts plus cache-only hosts, sorted by hostId. */
  private hostViews(poolStatus: PaseoPoolStatus): readonly PaseoCatalogHostView[] {
    const byId = new Map<string, PaseoCatalogHostView>()
    for (const host of poolStatus.hosts) {
      const cached = this.cache.get(host.hostId)
      byId.set(host.hostId, {
        hostId: host.hostId,
        target: host.target,
        state: host.state,
        connected: host.connected,
        ...(host.version === undefined ? {} : { version: host.version }),
        ...(host.error === undefined ? {} : { error: host.error }),
        ...(cached === undefined ? {} : { refreshedAt: cached.at }),
      })
    }
    for (const [hostId, cached] of this.cache) {
      if (byId.has(hostId)) continue
      byId.set(hostId, {
        hostId, target: '', state: 'disconnected', connected: false, refreshedAt: cached.at,
      })
    }
    return [...byId.values()].sort((left, right) => compareStrings(left.hostId, right.hostId))
  }

  /** Pool change: reconnect → refresh (TTL-guarded); disconnect → republish as stale. */
  private onPoolChanged(status: PaseoPoolStatus): void {
    if (status.connected) {
      // Paseo pushes provider snapshots as their catalog probes settle. The TTL
      // must not swallow those pushes: a provider stuck at `loading` otherwise
      // stays disabled in the UI until a manual refresh.
      void this.refresh(undefined, true).catch((error: unknown) => {
        this.log('warn', `aaid: catalog refresh after reconnect failed: ${errorMessage(error)}`)
      })
    } else {
      this.publish(freezeSnapshot(this.build()))
    }
  }

  /** One follow-up read when any provider is still probing; stops once nothing is loading. */
  private scheduleSettleRetry(): void {
    if (this.settleTimer !== undefined || !this.ports.pool.status().connected) return
    const loading = [...this.cache.values()].some((entry) => entry.entries.some((provider) => provider.status === 'loading'))
    if (!loading) return
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined
      void this.refresh(undefined, true).catch((error: unknown) => {
        this.log('debug', `aaid: catalog settle retry failed: ${errorMessage(error)}`)
      })
    }, PASEO_CATALOG_SETTLE_RETRY_MS)
  }

  /** Release the follow-up timer (close/reopen). */
  private clearSettleRetry(): void {
    if (this.settleTimer === undefined) return
    clearTimeout(this.settleTimer)
    this.settleTimer = undefined
  }

  /** Store + notify when `next` differs from the last published snapshot (JSON-deep-equal). */
  private publish(next: PaseoCatalogSnapshot): PaseoCatalogSnapshot {
    if (JSON.stringify(next) === JSON.stringify(this.published)) return this.published
    this.published = next
    for (const listener of [...this.listeners]) {
      try {
        listener(next)
      } catch (error) {
        this.log('warn', `aaid: catalog listener failed: ${errorMessage(error)}`)
      }
    }
    return next
  }

  private configMode(): 'all-ready' | 'selected' {
    return this.ports.config.enabledAgentsMode === 'selected' ? 'selected' : 'all-ready'
  }

  /** Live enabled list (volatile `get()` or plain array); never cached across builds. */
  private enabledAgents(): readonly string[] {
    const value = this.ports.config.enabledAgents
    if (typeof (value as { get?: unknown }).get === 'function') {
      return (value as { get(): readonly string[] }).get()
    }
    return value as readonly string[]
  }

  private newestCacheAt(): number | undefined {
    let newest: number | undefined
    for (const cached of this.cache.values()) {
      if (newest === undefined || cached.at > newest) newest = cached.at
    }
    return newest
  }

  private safePoolStatus(): PaseoPoolStatus {
    try {
      return this.ports.pool.status()
    } catch {
      return EMPTY_POOL_STATUS
    }
  }

  private now(): number {
    return this.ports.now?.() ?? Date.now()
  }

  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    try {
      this.ports.logger?.add(level, message)
    } catch { /* diagnostics must not break the catalog */ }
  }
}

/** Deterministic codepoint order (stable snapshots across locales). */
function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/** Deduplicate preserving first occurrence (config order for `selected`). */
function dedupe(kinds: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const kind of kinds) {
    if (kind.length === 0 || seen.has(kind)) continue
    seen.add(kind)
    out.push(kind)
  }
  return out
}

/** Deep-freeze a built snapshot so callers cannot mutate shared state. */
function freezeSnapshot(snapshot: PaseoCatalogSnapshot): PaseoCatalogSnapshot {
  deepFreeze(snapshot)
  return snapshot
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== 'object') return
  for (const child of Object.values(value)) deepFreeze(child)
  Object.freeze(value)
}

/** Map one daemon model definition to the browser/catalog view. */
function modelViewOf(model: PaseoProviderEntry['models'] extends readonly (infer M)[] | undefined ? M : never): AaidModelView {
  return {
    id: model.id,
    name: model.label,
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.legacy === true ? { legacy: true } : {}),
    ...(model.isDefault === true ? { isDefault: true } : {}),
    ...(model.contextWindowMaxTokens === undefined ? {} : { contextWindowMaxTokens: model.contextWindowMaxTokens }),
    ...(model.thinkingOptions === undefined
      ? {}
      : {
          thinkingOptions: model.thinkingOptions.map((option): AaidThinkingOptionView => ({
            id: option.id,
            name: option.label,
            ...(option.description === undefined ? {} : { description: option.description }),
          })),
        }),
    ...(model.defaultThinkingOptionId === undefined ? {} : { defaultThinkingOptionId: model.defaultThinkingOptionId }),
  }
}

/** Map one provider mode to the catalog view. */
function modeViewOf(mode: NonNullable<PaseoProviderEntry['modes']>[number]): AaidModeView {
  return {
    id: mode.id,
    label: mode.label,
    ...(mode.description === undefined ? {} : { description: mode.description }),
    ...(mode.isUnattended === true ? { unattended: true } : {}),
  }
}

/** Map one option control to the catalog view. */
function controlViewOf(control: PaseoOptionControl): PaseoCatalogControlView {
  const common = {
    key: control.key,
    label: control.label,
    ...(control.description === undefined ? {} : { description: control.description }),
    ...(control.tooltip === undefined ? {} : { tooltip: control.tooltip }),
    ...(control.icon === undefined ? {} : { icon: control.icon }),
  }
  if (control.type === 'toggle') {
    return {
      ...common,
      type: 'toggle',
      ...(control.defaultValue === undefined ? {} : { defaultValue: control.defaultValue }),
    }
  }
  return {
    ...common,
    type: 'select',
    choices: control.choices.map((choice) => ({
      value: choice.value,
      label: choice.label,
      ...(choice.description === undefined ? {} : { description: choice.description }),
    })),
    ...(control.defaultValue === undefined ? {} : { defaultValue: control.defaultValue }),
    ...(control.desktopTrigger === undefined ? {} : { desktopTrigger: control.desktopTrigger }),
  }
}

/** User-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
