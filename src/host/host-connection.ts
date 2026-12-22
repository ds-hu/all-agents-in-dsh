/**
 * Connection and catalog directory of one AAID Host.
 *
 * Owns the pool reopen/close bookkeeping, the pool subscription that feeds
 * connection frames, and the dial-plus-refresh path. The coordinator delegates
 * `ensureConnected`/`disconnect` here so it never has to remember whether the
 * pool was closed or which snapshot was published last.
 *
 * @module all-agents-in-dsh/host/host-connection
 */
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalog, PaseoCatalogListener, PaseoCatalogSnapshot } from './paseo/catalog.js'
import type { PaseoClientAdapter } from './paseo/client-adapter.js'
import { DEFAULT_HOST_ID, type PaseoHostPool, type PaseoPoolStatus } from './paseo/host-pool.js'
import type { HostStream } from './host-stream.js'

/** Construction seams for {@link HostConnection}. */
export interface HostConnectionDeps {
  readonly pool: PaseoHostPool
  readonly paseo: PaseoClientAdapter
  readonly catalog: PaseoCatalog
  readonly log: DiagnosticLog
  readonly stream: HostStream
}

/** Pool/catalog directory plus the connection frame publisher. */
export class HostConnection {
  private poolClosed = false
  private unsubscribePool: (() => void) | undefined

  constructor(private readonly deps: HostConnectionDeps) {}

  /** Current pool snapshot. */
  get status(): PaseoPoolStatus {
    return this.deps.pool.status()
  }

  /** Current catalog snapshot. */
  get catalog(): PaseoCatalogSnapshot {
    return this.deps.catalog.snapshot()
  }

  /** Subscribe to pool changes; returns an unsubscribe function. */
  onConnectionChange(listener: (status: PaseoPoolStatus) => void): () => void {
    return this.deps.pool.onChange(listener)
  }

  /** Subscribe to published catalog snapshots; returns an unsubscribe function. */
  onCatalogChange(listener: PaseoCatalogListener): () => void {
    return this.deps.catalog.onChange(listener)
  }

  /** Follow pool changes into the SSE connection frame (replaces any previous subscription). */
  subscribe(): void {
    this.unsubscribePool?.()
    this.unsubscribePool = this.deps.pool.onChange((status) => this.deps.stream.publishConnection(status))
  }

  /** Publish the current catalog snapshot (the stream dedupes unchanged payloads). */
  emitCatalog(): void {
    this.deps.stream.publishCatalog(this.deps.catalog.snapshot())
  }

  /** Dial one host (reopening the pool after a disconnect) and refresh the catalog. */
  async ensureConnected(hostId: string = DEFAULT_HOST_ID): Promise<void> {
    if (this.poolClosed) {
      this.poolClosed = false
      await this.deps.pool.open()
      this.subscribe()
      this.deps.stream.resetConnectionKey()
      this.deps.stream.publishConnection(this.deps.pool.status())
    }
    await this.deps.pool.ensureConnected(hostId)
    await this.deps.catalog.refresh(hostId).catch((error: unknown) => this.deps.log.add('debug', `aaid: catalog refresh failed: ${errorMessage(error)}`))
  }

  /** Close every daemon connection; only the primary host supports this today. */
  async disconnect(hostId: string | undefined): Promise<void> {
    if (hostId !== undefined && hostId !== DEFAULT_HOST_ID) {
      this.deps.log.add('warn', `aaid: per-host disconnect for ${hostId} is not supported by the pool yet; left connected`)
      return
    }
    await this.deps.pool.close().catch((error: unknown) => this.deps.log.add('debug', `aaid: pool close failed: ${errorMessage(error)}`))
    this.poolClosed = true
    this.deps.paseo.clearHandles()
    this.deps.catalog.close()
    this.deps.stream.resetConnectionKey()
    this.deps.stream.publishConnection(this.deps.pool.status())
    this.deps.log.add('info', 'aaid: disconnected from the Paseo daemon(s)')
  }

  /** Release the pool subscription (the pool itself is closed by the lifecycle). */
  close(): void {
    this.unsubscribePool?.()
    this.unsubscribePool = undefined
  }
}

/** Human-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
