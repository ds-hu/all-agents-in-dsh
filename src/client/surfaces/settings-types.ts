/**
 * Shared prop types for the AAID settings surfaces (`settings.tsx`).
 *
 * Structural on purpose: the rewrite's translator is the `aaid` namespace
 * dictionary (`ui/locales.ts` — `AaidKey`), not the platform slots
 * `PropsLocale`, which stays empty for this namespace until cutover wiring
 * merges it. Typing `t` against `AaidKey` makes every call site in the
 * settings surface fail to compile against a key that does not exist.
 *
 * @module all-agents-in-dsh/client/surfaces/settings-types
 */

import type { AaidGlobalStore } from '../store/global.js'
import type { AaidKey } from '../ui/locales.js'
import type { AaidCredentialView, AaidSettingsView } from '../../shared/protocol.js'

/**
 * Translate function of the `aaid` namespace: a dictionary key plus optional
 * `{name}` template params, always returning a string.
 */
export type AaidT = (key: AaidKey, params?: Readonly<Record<string, unknown>>) => string

/** Props of the compact `settings.section` card. */
export interface SettingsSectionProps {
  /** Connection-wide read model (status/catalog/connection actions). */
  readonly store: AaidGlobalStore
  /** Namespace translator. */
  readonly t: AaidT
  /** Open the bundle's native Plugins page, when the shell exposes navigation. */
  readonly onOpen?: () => void
}

/** Props of the full settings page. */
export interface SettingsPageProps {
  /** Connection-wide read model (status/catalog for providers/diagnostics). */
  readonly store: AaidGlobalStore
  /** Persisted settings, once loaded; `undefined` while loading. */
  readonly settings: AaidSettingsView | undefined
  /** Persist the patched fields; rejects on failure (shown inline). */
  readonly onSave: (patch: Partial<AaidSettingsView>) => Promise<void>
  /** Credential presence for the configured ref/record key. */
  readonly credential?: AaidCredentialView
  /** Store a new secret; resolves to the refreshed presence view. */
  readonly onCredentialSet?: (value: string) => Promise<AaidCredentialView>
  /** Remove the stored secret; resolves to the refreshed presence view. */
  readonly onCredentialClear?: () => Promise<AaidCredentialView>
  /** Namespace translator. */
  readonly t: AaidT
}
