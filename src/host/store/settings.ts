/**
 * Durable settings document of one AAID installation.
 *
 * The deployment row remains the source of **defaults**: a profile patch can
 * pin a daemon URL or a provider list. The settings page owns the **user
 * overrides**, which live beside the binding store in
 * `$DSH_HOME/all-agents-in-dsh/settings.v1.json`. Keeping overrides out of the
 * profile patch is deliberate: a Loader config edit remounts the plugin row
 * (and would drop every live AAID turn), while a private file is applied before
 * the first connection and survives a restart.
 *
 * Failure policy mirrors the binding store: a missing file is empty, and a
 * corrupt or foreign-version file is ignored with a warning. Writes are
 * `<path>.tmp` then atomic rename, so a crash never leaves half a document.
 *
 * @module all-agents-in-dsh/host/store/settings
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { AaidSettingsView } from '../../shared/protocol.js'

/** On-disk schema version written by this store. */
const SETTINGS_VERSION = 1

/** Plugin state directory name under `$DSH_HOME`. */
const STATE_DIRNAME = 'all-agents-in-dsh'

/** File name of the settings document. */
const SETTINGS_FILE = 'settings.v1.json'

/** Shape written to disk; `settings` is a partial view so a future field is optional on read. */
interface SettingsDocument {
  version: number
  settings: Partial<AaidSettingsView>
}

/** Resolve the settings path, or `undefined` when no DSH home can be resolved. */
function settingsPath(): string | undefined {
  try { return join(dshHomePath(STATE_DIRNAME), SETTINGS_FILE) } catch { return undefined }
}

/**
 * Read the persisted user overrides.
 *
 * @returns the stored settings, or `undefined` when none are readable.
 */
export async function loadSettings(): Promise<Partial<AaidSettingsView> | undefined> {
  const path = settingsPath()
  if (path === undefined) return undefined
  let text: string
  try { text = await readFile(path, 'utf8') } catch { return undefined }
  try {
    const parsed = JSON.parse(text) as Partial<SettingsDocument>
    if (parsed.version !== SETTINGS_VERSION || typeof parsed.settings !== 'object' || parsed.settings === null || Array.isArray(parsed.settings)) return undefined
    return parsed.settings
  } catch { return undefined }
}

/**
 * Persist a complete settings snapshot atomically.
 *
 * @param settings - the current persisted projection.
 */
export async function saveSettings(settings: Record<string, unknown>): Promise<void> {
  const path = settingsPath()
  if (path === undefined) throw new Error('no writable DSH home')
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify({ version: SETTINGS_VERSION, settings }, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

