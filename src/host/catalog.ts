/**
 * The agent catalog: which external agents this installation offers, what each
 * one can do, and how a Paseo provider becomes a DSH provider route.
 *
 * The daemon is the only source of truth. This module caches what it last said
 * (in memory, then on disk) so a Host start with the daemon down still renders
 * the model list a Session was using, instead of emptying every picker.
 *
 * @module all-agents-in-dsh/host/catalog
 */

import type { AaidAgentView, AaidModelView, AaidModeView, AaidStatusView } from '../shared/api.js'
import { providerRouteFor } from '../shared/ids.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoLink } from './paseo/link.js'
import type { PaseoModelDefinition, PaseoMode, PaseoProviderEntry } from './paseo/model.js'
import { readState, writeState, type CachedAgentCatalog, type AaidStateFile } from './state.js'

/** How long a live catalog is trusted before the settings page re-asks the daemon. */
const LIVE_TTL_MS = 30_000

/** Context window assumed when a provider reports none; DSH compaction needs a number. */
export const FALLBACK_CONTEXT_WINDOW = 200_000

/** One resolved agent: the browser view plus what the adapter needs. */
export interface ResolvedAgent {
  readonly kind: string
  readonly provider: string
  readonly label: string
  readonly status: 'ready' | 'loading' | 'error' | 'unavailable'
  readonly error?: string
  readonly models: readonly PaseoModelDefinition[]
  readonly modes: readonly PaseoMode[]
  readonly defaultModeId?: string | null
}

/** The catalog's public surface. */
export class AgentCatalog {
  private state: AaidStateFile = { version: 1, catalog: {}, bindings: {} }
  private live: { at: number; entries: PaseoProviderEntry[] } | undefined
  private loading: Promise<void> | undefined
  private ready: Promise<void> | undefined

  constructor(
    private readonly link: PaseoLink,
    private readonly log: DiagnosticLog,
    private readonly enabledKinds: () => readonly string[],
  ) {}

  /** Load the persisted cache once, at Host start. */
  async load(): Promise<void> {
    this.state = await readState(this.log)
  }

  /** Subscribe to link changes so the settings page can be refreshed. */
  onChange(listener: () => void): () => void {
    return this.link.onChange(listener)
  }

  /**
   * Refresh the live catalog from the daemon.
   *
   * @param force - ignore the reuse window.
   */
  async refresh(force = false): Promise<void> {
    if (!force && this.live !== undefined && Date.now() - this.live.at < LIVE_TTL_MS) return
    this.loading ??= this.refreshOnce(force).finally(() => {
      this.loading = undefined
    })
    await this.loading
  }

  /**
   * Accept entries the link already holds, without a round trip.
   *
   * The daemon pushes a fresh snapshot whenever discovery advances, and the link
   * caches it; forwarding it here keeps the projection live and lets the route
   * sync see models as soon as the daemon knows them.
   *
   * @param entries - entries from the link's cache or a push.
   */
  accept(entries: readonly PaseoProviderEntry[]): void {
    if (entries.length === 0) return
    this.live = { at: Date.now(), entries: [...entries] }
    void this.persist(entries).catch((error: unknown) => {
      this.log.add('debug', `aaid: catalog persist failed: ${String(error)}`)
    })
  }

  /**
   * Pull the link's current entries into the projection.
   *
   * @returns the entries that were applied (possibly none).
   */
  absorb(): readonly PaseoProviderEntry[] {
    const entries = this.link.cachedProviders()
    if (entries === undefined || entries.length === 0) return []
    this.accept(entries)
    return entries
  }

  /** Resolve one agent kind from the live catalog, then the cache. */
  agent(kind: string): ResolvedAgent | undefined {
    const entry = this.live?.entries.find(candidate => candidate.provider === kind)
    const cached = this.state.catalog[kind]
    if (entry === undefined && cached === undefined) return undefined
    const liveModels = entry?.models ?? []
    const liveModes = entry?.modes ?? []
    return {
      kind,
      provider: providerRouteFor(kind),
      label: entry?.label ?? cached?.label ?? kind,
      status: entry?.status ?? 'unavailable',
      ...(entry?.error === undefined ? {} : { error: entry.error }),
      models: liveModels.length > 0 ? liveModels : cachedModelsOf(kind, cached?.models ?? []),
      modes: liveModes.length > 0 ? liveModes : cachedModesOf(cached?.modes ?? []),
      ...(entry?.defaultModeId === undefined && cached?.defaultModeId === undefined
        ? {}
        : { defaultModeId: entry?.defaultModeId ?? cached?.defaultModeId }),
    }
  }

  /** Every agent kind the deployment offers: enabled list, else every ready one. */
  offeredKinds(): string[] {
    const enabled = this.enabledKinds()
    if (enabled.length > 0) return [...enabled]
    return (this.live?.entries ?? [])
      .filter(entry => entry.status === 'ready' && entry.enabled)
      .map(entry => entry.provider)
  }

  /** Every offered agent, resolved. */
  offered(): ResolvedAgent[] {
    return this.offeredKinds().flatMap((kind) => {
      const resolved = this.agent(kind)
      return resolved === undefined ? [] : [resolved]
    })
  }

  /** Every agent the daemon knows, whether or not it is enabled, for the settings page. */
  all(): AaidAgentView[] {
    const seen = new Set<string>()
    const views: AaidAgentView[] = []
    for (const entry of this.live?.entries ?? []) {
      seen.add(entry.provider)
      views.push(this.viewOf(entry.provider, entry))
    }
    for (const kind of Object.keys(this.state.catalog)) {
      if (seen.has(kind)) continue
      views.push(this.viewOf(kind, undefined))
    }
    return views.sort((left, right) => left.label.localeCompare(right.label))
  }

  /** The status payload the settings page and SSE subscribers read. */
  status(diagnostics: readonly string[]): AaidStatusView {
    const connected = this.link.connectionState === 'connected'
    return {
      connected,
      daemonUrl: this.link.address,
      ...(this.link.version === undefined ? {} : { daemonVersion: this.link.version }),
      ...(this.link.error === undefined && connected
        ? {}
        : { error: this.link.error ?? 'The Paseo daemon connection was lost.' }),
      agents: this.all(),
      diagnostics,
      ...(this.live === undefined ? {} : { refreshedAt: this.live.at }),
    }
  }

  /** Render one agent view from a live entry and/or the cache. */
  private viewOf(kind: string, entry: PaseoProviderEntry | undefined): AaidAgentView {
    const resolved = this.agent(kind)
    const cached = this.state.catalog[kind]
    const enabled = this.enabledKinds()
    return {
      kind,
      provider: providerRouteFor(kind),
      label: entry?.label ?? cached?.label ?? kind,
      ...(entry?.description === undefined ? {} : { description: entry.description }),
      enabled: enabled.length === 0 ? entry?.status === 'ready' : enabled.includes(kind),
      status: entry?.status ?? 'unavailable',
      ...(entry?.error === undefined ? {} : { error: entry.error }),
      ...(entry?.docsUrl === undefined ? {} : { docsUrl: entry.docsUrl }),
      models: (resolved?.models ?? []).map(modelView),
      modes: (resolved?.modes ?? []).map(modeView),
      ...(resolved?.defaultModeId === undefined ? {} : { defaultModeId: resolved.defaultModeId }),
      ...(entry?.iconSvg === undefined ? {} : { iconSvg: entry.iconSvg }),
    }
  }

  /** Ask the daemon once and persist what it said. */
  private async refreshOnce(force: boolean): Promise<void> {
    try {
      const entries = await this.link.providers(force)
      this.live = { at: Date.now(), entries }
      await this.persist(entries)
    } catch (error) {
      this.log.add('warn', `aaid: catalog refresh failed: ${String(error)}`)
    }
  }

  /**
   * Wait for the daemon's provider discovery, then publish what it found.
   *
   * Called once per connection in the background: discovery spawns every vendor
   * CLI, so the first snapshot is legitimately `loading`, and only a later push
   * or this call turns the picker's `aaid-*` routes into usable ones.
   *
   * Deduplicated: the connection, a model listing and the settings page's refresh
   * all want the same answer and the daemon only needs to be asked once.
   *
   * @param timeoutMs - how long the daemon may take; the shared attempt keeps the longest.
   */
  async waitReady(timeoutMs?: number): Promise<void> {
    this.ready ??= this.link.providersReady(timeoutMs)
      .then((entries) => {
        this.accept(entries)
      })
      .catch((error: unknown) => {
        this.log.add('warn', `aaid: provider discovery did not finish: ${String(error)}`)
      })
      .finally(() => {
        this.ready = undefined
      })
    await this.ready
  }

  /** Store the catalog slice this plugin needs, so a later start can fall back. */
  private async persist(entries: readonly PaseoProviderEntry[]): Promise<void> {
    const catalog: Record<string, CachedAgentCatalog> = { ...this.state.catalog }
    for (const entry of entries) {
      if (entry.status !== 'ready') continue
      catalog[entry.provider] = {
        ...(entry.label === undefined ? {} : { label: entry.label }),
        ...(entry.description === undefined ? {} : { description: entry.description }),
        ...(entry.docsUrl === undefined ? {} : { docsUrl: entry.docsUrl }),
        models: (entry.models ?? []).map(modelView),
        modes: (entry.modes ?? []).map(modeView),
        ...(entry.defaultModeId === undefined ? {} : { defaultModeId: entry.defaultModeId }),
        savedAt: Date.now(),
      }
    }
    this.state = { ...this.state, catalog }
    await writeState(this.state, this.log)
  }
}

/** Rehydrate cached model views as the provider's own model shape. */
function cachedModelsOf(kind: string, models: readonly AaidModelView[]): PaseoModelDefinition[] {
  return models.map(model => ({
    provider: kind,
    id: model.id,
    label: model.name,
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.legacy === true ? { legacy: true } : {}),
    ...(model.contextWindowMaxTokens === undefined ? {} : { contextWindowMaxTokens: model.contextWindowMaxTokens }),
    ...(model.thinkingOptions === undefined || model.thinkingOptions.length === 0
      ? {}
      : {
          thinkingOptions: model.thinkingOptions.map(option => ({
            id: option.id,
            label: option.name,
            ...(option.description === undefined ? {} : { description: option.description }),
          })),
        }),
    ...(model.defaultThinkingOptionId === undefined ? {} : { defaultThinkingOptionId: model.defaultThinkingOptionId }),
  }))
}

/** Rehydrate cached mode views as the provider's own mode shape. */
function cachedModesOf(modes: readonly AaidModeView[]): PaseoMode[] {
  return modes.map(mode => ({
    id: mode.id,
    label: mode.label,
    ...(mode.description === undefined ? {} : { description: mode.description }),
  }))
}

/** Map a provider model definition to the browser view. */
function modelView(model: PaseoModelDefinition): AaidModelView {
  return {
    id: model.id,
    name: model.label,
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.legacy === true ? { legacy: true } : {}),
    ...(model.contextWindowMaxTokens === undefined ? {} : { contextWindowMaxTokens: model.contextWindowMaxTokens }),
    ...(model.thinkingOptions === undefined
      ? {}
      : {
          thinkingOptions: model.thinkingOptions.map(option => ({
            id: option.id,
            name: option.label,
            ...(option.description === undefined ? {} : { description: option.description }),
          })),
        }),
    ...(model.defaultThinkingOptionId === undefined ? {} : { defaultThinkingOptionId: model.defaultThinkingOptionId }),
  }
}

/** Map a provider mode to the browser view. */
function modeView(mode: PaseoMode): AaidModeView {
  return {
    id: mode.id,
    label: mode.label,
    ...(mode.description === undefined ? {} : { description: mode.description }),
    ...(mode.isUnattended === true ? { unattended: true } : {}),
  }
}
