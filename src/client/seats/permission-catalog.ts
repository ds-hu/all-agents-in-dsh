/**
 * Process permission catalog for the seats' native branch.
 *
 * Why this area keeps a reader of its own: the shipped permission chip owns one
 * too, but it lives inside that package. When this plugin shadows the
 * `conversation.input.permission` seat it replaces the chip for *every*
 * conversation, so it owes non-AAID Sessions the same options the shipped entry
 * would have drawn. The catalog is process-wide and changes only when a plugin
 * contributes presets, so one reader per plugin apply serves every Session.
 *
 * The reader is deliberately small: last complete value wins, a failed read
 * keeps the last good value (a picker that empties itself on one network blip is
 * worse than a slightly stale list), and the invalidation event the Host emits
 * after a contribution change triggers a re-read.
 *
 * @module all-agents-in-dsh/client/seats/permission-catalog
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PermissionPresetView } from './native.js'
import { permissionRemoteOf } from './native.js'

/** What the mode seat's native branch renders from. */
export interface PresetCatalogState {
  /** Last complete catalog, or null before one succeeds. */
  readonly value: readonly PermissionPresetView[] | null
  /** Lifecycle of the in-flight read. */
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  /** Why the last read failed, when it did. */
  readonly error: string | null
}

/** One latest-result-wins catalog reader shared by every mounted seat. */
export class PresetCatalog {
  private current: PresetCatalogState = { value: null, status: 'idle', error: null }

  private readonly listeners = new Set<() => void>()

  private inflight: Promise<void> | undefined

  private stopInvalidation: (() => void) | undefined

  private disposed = false

  /**
   * @param ctx - client root context (the Remote service is read lazily, so a
   * connection that appears after mount still works).
   */
  constructor(private readonly ctx: Context) {}

  /** Subscribe to catalog changes (`useSyncExternalStore` contract). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Read the current catalog snapshot (`useSyncExternalStore` contract). */
  readonly getSnapshot = (): PresetCatalogState => this.current

  /**
   * Start the first read and subscribe to invalidations.
   *
   * Idempotent: every mounted seat calls it, the work happens once. Called from
   * an effect rather than during render because it touches the network.
   */
  start(): void {
    if (this.disposed || this.inflight !== undefined) return
    this.watch()
    void this.load()
  }

  /**
   * Re-read the catalog, keeping the last good value until a new one lands.
   *
   * @returns the settled state (never rejects: the failure is published).
   */
  async load(): Promise<void> {
    if (this.disposed) return
    if (this.inflight !== undefined) return this.inflight
    const remote = permissionRemoteOf(this.ctx)
    if (remote === undefined) {
      this.publish({ value: this.current.value, status: 'error', error: 'the permission catalog remote is unavailable' })
      return
    }
    // One read at a time: a second caller joins the in-flight operation instead
    // of racing it, which is why the settle step may clear the slot
    // unconditionally (nobody else can have replaced it meanwhile). The slot is
    // filled before the loading state is published, so a listener that reacts to
    // it (a mounted seat calling `start()`) joins this read rather than starting
    // another.
    const operation = remote.permissionPresets.catalog()
      .then((result) => {
        if (this.disposed) return
        if (!result.ok) {
          this.publish({ value: this.current.value, status: 'error', error: `${result.error.code}: ${result.error.message}` })
          return
        }
        this.publish({ value: result.value.options, status: 'ready', error: null })
      })
      .catch((error: unknown) => {
        if (this.disposed) return
        this.publish({ value: this.current.value, status: 'error', error: error instanceof Error ? error.message : String(error) })
      })
    const settled = operation.finally(() => { this.inflight = undefined })
    this.inflight = settled
    this.publish({ value: this.current.value, status: 'loading', error: null })
    return settled
  }

  /** Drop listeners and the invalidation subscription. */
  dispose(): void {
    this.disposed = true
    this.stopInvalidation?.()
    this.stopInvalidation = undefined
    this.listeners.clear()
  }

  /** Follow the Host's payload-free "catalog changed" event, when this build emits one. */
  private watch(): void {
    const remote = this.ctx.get('remote') as { $on?: unknown } | undefined
    const on = remote?.$on
    if (typeof on !== 'function') return
    try {
      const stop = on.call(remote, 'permission-presets/catalog-changed', () => { void this.load() }) as unknown
      if (typeof stop === 'function') this.stopInvalidation = stop as () => void
    } catch {
      // An older Remote host without the event still gets the first read; the
      // chip is usable, just not live.
    }
  }

  /** Publish one settled state to every mounted seat. */
  private publish(next: PresetCatalogState): void {
    if (this.disposed) return
    this.current = next
    for (const listener of [...this.listeners]) listener()
  }
}
