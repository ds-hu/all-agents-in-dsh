/**
 * Shared prop types for the AAID client surfaces.
 *
 * Every surface receives the same namespace translator from the plugin
 * entry (`ctx.locale` for the `aaid` namespace) instead of importing a
 * locale hook, so surfaces stay pure functions of their props and the
 * wiring layer owns subscription/registration.
 *
 * @module all-agents-in-dsh/client/surfaces/surface-types
 */

/**
 * Namespace translator handed to every surface.
 *
 * Mirrors the host locale surface: `key` is a dotted `aaid` dictionary key
 * and `params` fills `{placeholder}` interpolations. Surfaces must only
 * pass keys that exist in `ui/locales.ts`; a gap is marked inline with
 * `// TODO(locale): <key>` and falls back to English until the key lands.
 */
export type T = (key: string, params?: Readonly<Record<string, string | number>>) => string
