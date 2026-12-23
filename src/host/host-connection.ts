/**
 * Embedded engine and catalog directory of one AAID Host.
 *
 * Thin wrapper forwarding engine lifecycle notifications to the SSE stream
 * and exposing `ensureReady()` and `refreshCatalog(force?)`.
 *
 * @module all-agents-in-dsh/host/host-connection
 */
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalog, PaseoCatalogListener, PaseoCatalogSnapshot } from './paseo/catalog.js'
import type { EmbeddedEngineRuntime, EmbeddedEngineStatus } from './paseo/embedded-engine.js'
import type { HostStream } from './host-stream.js'

/** Construction seams for {@link HostConnection}. */
export interface HostConnectionDeps {
  readonly engine: EmbeddedEngineRuntime
  readonly catalog: PaseoCatalog
  readonly log: DiagnosticLog
  readonly stream: HostStream
}

/** Embedded-engine state and catalog refresh coordinator. */
export class HostConnection {
  private unsubscribeEngine: (() => void) | undefined

  constructor(private readonly deps: HostConnectionDeps) {}

  /** Current embedded-engine status snapshot. */
  get status(): EmbeddedEngineStatus {
    return this.deps.engine.status()
  }

  /** Current catalog snapshot. */
  get catalog(): PaseoCatalogSnapshot {
    return this.deps.catalog.snapshot()
  }

  /** Observe embedded-engine status changes. */
  onConnectionChange(listener: (status: EmbeddedEngineStatus) => void): () => void {
    return this.deps.engine.onChange(listener)
  }

  /** Observe published catalog snapshots. */
  onCatalogChange(listener: PaseoCatalogListener): () => void {
    return this.deps.catalog.onChange(listener)
  }

  /** Forward engine state transitions into the SSE connection frame. */
  subscribe(): void {
    this.unsubscribeEngine?.()
    this.unsubscribeEngine = this.deps.engine.onChange((status) => this.deps.stream.publishConnection(status))
  }

  /** Publish the current catalog snapshot (deduped by wire payload). */
  emitCatalog(): void {
    this.deps.stream.publishCatalog(this.deps.catalog.snapshot())
  }

  /** Boot the embedded engine (if needed) and refresh the catalog. */
  async ensureReady(forceCatalog = false): Promise<void> {
    await this.deps.engine.ensureReady()
    await this.deps.catalog.refresh(undefined, forceCatalog).catch((error: unknown) => {
      this.deps.log.add('debug', `aaid: catalog refresh failed: ${errorMessage(error)}`)
    })
  }

  /** Force a fresh scan of installed local agent CLIs. */
  async refreshCatalog(): Promise<PaseoCatalogSnapshot> {
    await this.deps.engine.ensureReady()
    return await this.deps.catalog.refresh(undefined, true)
  }

  /** Release the status subscription (the engine itself is closed by the lifecycle). */
  close(): void {
    this.unsubscribeEngine?.()
    this.unsubscribeEngine = undefined
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
