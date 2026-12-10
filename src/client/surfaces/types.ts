/**
 * Shared prop types of the AAID composer/header surfaces.
 *
 * Surfaces receive the translator from the plugin entry (bound to the
 * single `aaid` locale namespace) instead of importing a concrete
 * translator, so every surface stays testable with a stub dictionary.
 *
 * @module all-agents-in-dsh/client/surfaces/types
 */

import type { AaidKey } from '../ui/locales.js'

/**
 * Locale translator for the `aaid` namespace: resolve `key`, substituting
 * `{name}` placeholders from `params`.
 */
export type AaidT = (key: AaidKey, params?: Readonly<Record<string, string | number>>) => string
