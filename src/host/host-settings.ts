/**
 * Settings-page mutations and their side effects.
 *
 * `SettingsStore` owns validation and the plain state; this controller owns
 * what a committed change triggers (daemon controller rebuild, catalog
 * re-filter, persistence, reconnect). Keeping it here means the coordinator
 * only forwards the RPC call.
 *
 * @module all-agents-in-dsh/host/host-settings
 */
import type { AaidSettingsView } from '../shared/protocol.js'
import type { DaemonRuntime } from './daemon-runtime.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalog } from './paseo/catalog.js'
import type { SettingsStore } from './settings-store.js'
import { saveSettings } from './store/settings.js'

/** Construction seams for {@link HostSettingsController}; all reads stay live. */
export interface HostSettingsDeps {
  readonly settings: SettingsStore
  readonly log: DiagnosticLog
  readonly daemon: DaemonRuntime
  readonly catalog: PaseoCatalog
  readonly ensureConnected: () => Promise<void>
  readonly view: () => AaidSettingsView
}

/** Applies a partial settings view and resolves with the resulting view. */
export class HostSettingsController {
  constructor(private readonly deps: HostSettingsDeps) {}

  /** Apply, persist when changed, and trigger the effects the store reports. */
  async apply(patch: Partial<AaidSettingsView>): Promise<AaidSettingsView> {
    const effects = this.deps.settings.apply(patch)
    if (!effects.changed) return this.deps.view()
    if (effects.connection) this.deps.daemon.rebuild()
    if (effects.catalog) this.deps.catalog.reconcile()
    try {
      await saveSettings(this.deps.settings.persisted())
    } catch (error: unknown) {
      this.deps.log.add('warn', `aaid: settings applied for this run but not persisted: ${errorMessage(error)}`)
    }
    if (effects.connection) {
      this.deps.catalog.reconcile()
      void this.deps.ensureConnected().catch((error: unknown) => this.deps.log.add('debug', `aaid: settings reconnect failed: ${errorMessage(error)}`))
    }
    return this.deps.view()
  }
}

/** Human-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
