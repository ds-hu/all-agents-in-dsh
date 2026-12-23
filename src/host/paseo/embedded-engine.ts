/**
 * Lifecycle manager for the single in-process embedded Paseo agent engine.
 *
 * Replaces the external daemon supervisor, CLI controller, multi-host pool,
 * URL/IPC target resolver, and credential lookup with one lazy-booted engine
 * backed by `lib/paseo-engine.mjs` and an isolated data directory under
 * `$DSH_HOME/all-agents-in-dsh/engine`.
 *
 * @module all-agents-in-dsh/host/paseo/embedded-engine
 */

import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import {
  connectionEvent,
  initialConnectionState,
  type ConnectionEvent,
  type ConnectionState,
} from '../../shared/state-machines.js'
import type {
  EmbeddedEngineLogger,
  EmbeddedPaseoEngine,
  EmbeddedPaseoEngineModule,
} from './engine-contract.js'
import { providerEntriesOf, type PaseoProviderEntry } from './model.js'

/** Single logical host id kept in bindings for compatibility with v2 files. */
export const DEFAULT_HOST_ID = 'default'

const CATALOG_TTL_MS = 10_000
const ENGINE_BUNDLE_URL = new URL('../../paseo-engine.mjs', import.meta.url)

/** User-facing failure with a stable code. */
export class EngineUnavailableError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'EngineUnavailableError'
  }
}

/** Snapshot of the single embedded engine's state. */
export interface EmbeddedEngineStatus {
  readonly state: ConnectionState
  readonly connected: boolean
  readonly version?: string
  readonly dataDir?: string
  readonly builtinPluginProviders?: readonly string[]
  readonly error?: string
}

/** Construction seams for {@link EmbeddedEngineRuntime}. */
export interface EmbeddedEngineRuntimeOptions {
  /** Override private data directory (defaults to `$DSH_HOME/all-agents-in-dsh/engine`). */
  readonly dataDir?: string
  /** Optional logger bridge into Host diagnostics. */
  readonly logger?: EmbeddedEngineLogger
  /** Override background refresh cadence (ms); `0` disables polling. */
  readonly backgroundRefreshIntervalMs?: number
  /** Test seam: supply a prebuilt engine or custom loader instead of `lib/paseo-engine.mjs`. */
  readonly loadEngine?: (dataDir: string) => Promise<EmbeddedPaseoEngine>
}

function defaultDataDir(): string {
  return dshHomePath('all-agents-in-dsh', 'engine')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Owns one embedded Paseo engine instance.
 * Construct (opens nothing) -> `open()` / `ensureReady()` -> `close()`.
 */
export class EmbeddedEngineRuntime {
  private engine: EmbeddedPaseoEngine | undefined
  private opening: Promise<EmbeddedPaseoEngine> | undefined
  private state: ConnectionState = initialConnectionState()
  private lastError: string | undefined
  private version: string | undefined
  private dataDir: string | undefined
  private builtinPluginProviders: readonly string[] | undefined
  private catalog: { readonly at: number; readonly entries: PaseoProviderEntry[] } | undefined
  private unsubscribeProviders: (() => void) | undefined
  private readonly listeners = new Set<(status: EmbeddedEngineStatus) => void>()
  private readonly providerListeners = new Set<() => void>()
  private disposed = false

  constructor(private readonly options: EmbeddedEngineRuntimeOptions = {}) {}

  /** Boot the embedded engine best-effort; records failure without throwing. */
  async open(): Promise<void> {
    this.disposed = false
    try {
      await this.ensureReady()
    } catch (error) {
      this.log('warn', `aaid: embedded engine start deferred: ${errorMessage(error)}`)
    }
  }

  /** Boot the embedded engine if needed; concurrent callers share one start. */
  async ensureReady(): Promise<EmbeddedPaseoEngine> {
    if (this.disposed) throw new EngineUnavailableError('the plugin is shutting down', 'DISPOSED')
    if (this.engine !== undefined && this.state === 'connected') return this.engine
    if (this.opening !== undefined) return await this.opening
    this.opening = this.start().finally(() => { this.opening = undefined })
    return await this.opening
  }

  /** Current status snapshot; never starts the engine. */
  status(): EmbeddedEngineStatus {
    return {
      state: this.state,
      connected: this.state === 'connected' && this.engine !== undefined,
      ...(this.version === undefined ? {} : { version: this.version }),
      ...(this.dataDir === undefined ? {} : { dataDir: this.dataDir }),
      ...(this.builtinPluginProviders === undefined ? {} : { builtinPluginProviders: this.builtinPluginProviders }),
      ...(this.lastError === undefined ? {} : { error: this.lastError }),
    }
  }

  /** Provider catalog snapshot (10 s TTL unless `force`; pushes keep it fresh). */
  async providers(force = false): Promise<PaseoProviderEntry[]> {
    if (!force && this.catalog !== undefined && Date.now() - this.catalog.at < CATALOG_TTL_MS) {
      return this.catalog.entries
    }
    const engine = await this.ensureReady()
    const entries = providerEntriesOf(await engine.providers(force))
    this.catalog = { at: Date.now(), entries }
    return entries
  }

  /** Observe state transitions (and provider refreshes). */
  onChange(listener: (status: EmbeddedEngineStatus) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Observe pushed provider catalog updates. */
  onProvidersChange(listener: () => void): () => void {
    this.providerListeners.add(listener)
    return () => { this.providerListeners.delete(listener) }
  }

  /** Close the embedded engine and clear listeners. Idempotent. */
  async close(): Promise<void> {
    this.disposed = true
    this.unsubscribeProviders?.()
    this.unsubscribeProviders = undefined
    const pending = this.opening
    if (pending !== undefined) {
      await pending.catch(() => undefined)
    }
    const current = this.engine
    this.engine = undefined
    this.catalog = undefined
    if (current !== undefined) {
      try { await current.dispose() } catch (error) {
        this.log('warn', `aaid: embedded engine dispose failed: ${errorMessage(error)}`)
      }
    }
    if (this.state !== 'disconnected') {
      for (const event of ['disconnect-requested', 'disconnected', 'reset'] as const) {
        if (this.drive(event)) break
      }
    }
    this.listeners.clear()
    this.providerListeners.clear()
  }

  private async start(): Promise<EmbeddedPaseoEngine> {
    const dir = this.options.dataDir ?? defaultDataDir()
    this.dataDir = dir
    this.drive('connect-requested')
    try {
      const engine = this.options.loadEngine !== undefined
        ? await this.options.loadEngine(dir)
        : await this.loadDefaultEngine(dir)
      if (this.disposed) {
        await engine.dispose().catch(() => undefined)
        throw new EngineUnavailableError('the plugin is shutting down', 'DISPOSED')
      }
      await engine.ready()
      this.engine = engine
      this.version = engine.version
      this.dataDir = engine.dataDir
      this.builtinPluginProviders = engine.builtinPluginProviders
      this.lastError = undefined
      this.unsubscribeProviders?.()
      this.unsubscribeProviders = engine.onProvidersChange((raw) => {
        const entries = providerEntriesOf(raw)
        if (entries.length === 0) return
        this.catalog = { at: Date.now(), entries }
        for (const listener of [...this.providerListeners]) {
          try { listener() } catch (error) { this.log('warn', `aaid: provider listener failed: ${errorMessage(error)}`) }
        }
      })
      this.drive('connect-succeeded')
      this.log('info', `aaid: embedded Paseo engine ${engine.version} ready (${dir}, plugins: ${engine.builtinPluginProviders.length})`)
      return engine
    } catch (error) {
      const message = errorMessage(error)
      this.lastError = message
      this.drive('connect-failed')
      this.log('error', `aaid: embedded engine start failed: ${message}`)
      throw error instanceof EngineUnavailableError
        ? error
        : new EngineUnavailableError(`Embedded Paseo engine failed to start: ${message}`, 'ENGINE_UNAVAILABLE')
    }
  }

  private async loadDefaultEngine(dataDir: string): Promise<EmbeddedPaseoEngine> {
    const mod = await import(ENGINE_BUNDLE_URL.href) as EmbeddedPaseoEngineModule
    return await mod.createEmbeddedPaseoEngine({
      dataDir,
      ...(this.options.logger === undefined ? {} : { logger: this.options.logger }),
      ...(this.options.backgroundRefreshIntervalMs === undefined
        ? {}
        : { backgroundRefreshIntervalMs: this.options.backgroundRefreshIntervalMs }),
    })
  }

  private drive(event: ConnectionEvent): boolean {
    const result = connectionEvent(this.state, event)
    if (!result.ok) {
      this.log('debug', `aaid: engine ignored ${event} in state ${this.state}`)
      return false
    }
    if (result.state === this.state) return false
    this.state = result.state
    this.emitStatus()
    return true
  }

  private emitStatus(): void {
    const snapshot = this.status()
    for (const listener of [...this.listeners]) {
      try { listener(snapshot) } catch (error) { this.log('warn', `aaid: engine status listener failed: ${errorMessage(error)}`) }
    }
  }

  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    try { this.options.logger?.add(level, message) } catch { /* diagnostics must not fail */ }
  }
}
