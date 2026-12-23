/**
 * Settings-page mutations and their side effects.
 *
 * @module all-agents-in-dsh/host/host-settings
 */
import type { AaidSettingsView } from '../shared/protocol.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalog } from './paseo/catalog.js'
import type { SettingsStore } from './settings-store.js'
import { saveSettings } from './store/settings.js'

/** Construction seams for {@link HostSettingsController}. */
export interface HostSettingsDeps {
  readonly settings: SettingsStore
  readonly log: DiagnosticLog
  readonly catalog: PaseoCatalog
  readonly view: () => AaidSettingsView
}

/** Applies a partial settings view and resolves with the resulting view. */
export class HostSettingsController {
  constructor(private readonly deps: HostSettingsDeps) {}

  /** Apply, persist when changed, and reconcile the catalog when needed. */
  async apply(patch: Partial<AaidSettingsView>): Promise<AaidSettingsView> {
    const effects = this.deps.settings.apply(patch)
    if (!effects.changed) return this.deps.view()
    if (effects.catalog) this.deps.catalog.reconcile()
    try {
      await saveSettings(this.deps.settings.persisted())
    } catch (error: unknown) {
      this.deps.log.add('warn', `aaid: settings applied for this run but not persisted: ${errorMessage(error)}`)
    }
    return this.deps.view()
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
