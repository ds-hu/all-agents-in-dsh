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
  readonly applyRuntimeConfig?: (providerOverrides: AaidSettingsView['providerOverrides']) => Promise<void>
  readonly save?: (settings: Record<string, unknown>) => Promise<void>
  readonly view: () => AaidSettingsView
}

/** Applies a partial settings view and resolves with the resulting view. */
export class HostSettingsController {
  constructor(private readonly deps: HostSettingsDeps) {}

  /**
   * Apply settings strictly in order:
   * validate -> try-apply runtime -> persist -> reconcile/broadcast catalog.
   * On runtime or persist failure, rolls back state (and runtime) cleanly.
   */
  async apply(patch: Partial<AaidSettingsView>): Promise<AaidSettingsView> {
    const previousState = structuredClone(this.deps.settings.state)
    const effects = this.deps.settings.apply(patch)
    if (!effects.changed) return this.deps.view()
    const restoreMemory = (): void => {
      const target = this.deps.settings.state as unknown as Record<string, unknown>
      for (const key of Object.keys(target)) {
        if (!(key in previousState)) delete target[key]
      }
      Object.assign(target, structuredClone(previousState))
    }
    if (effects.runtime && this.deps.applyRuntimeConfig !== undefined) {
      try {
        await this.deps.applyRuntimeConfig(this.deps.settings.state.providerOverrides)
      } catch (error: unknown) {
        restoreMemory()
        const message = errorMessage(error)
        this.deps.log.add('warn', `aaid: failed to apply provider overrides: ${message}`)
        throw new Error(`Could not apply provider configuration: ${message}`, { cause: error })
      }
    }
    const persist = this.deps.save ?? saveSettings
    try {
      await persist(this.deps.settings.persisted())
    } catch (error: unknown) {
      const persistMessage = errorMessage(error)
      restoreMemory()
      if (effects.runtime && this.deps.applyRuntimeConfig !== undefined) {
        try {
          await this.deps.applyRuntimeConfig(previousState.providerOverrides)
        } catch (rollbackError: unknown) {
          const rollbackMessage = errorMessage(rollbackError)
          this.deps.log.add('error', `aaid: settings persist failed and runtime rollback failed (inconsistent state): ${persistMessage}; rollback: ${rollbackMessage}`)
          throw new Error(`Settings could not be persisted and runtime rollback failed (state inconsistent): ${persistMessage}`, { cause: error })
        }
      }
      this.deps.log.add('warn', `aaid: settings persist failed; rolled back changes: ${persistMessage}`)
      throw new Error(`Could not persist settings; rolled back changes: ${persistMessage}`, { cause: error })
    }
    if (effects.catalog || effects.runtime) this.deps.catalog.reconcile()
    return this.deps.view()
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
