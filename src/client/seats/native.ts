/**
 * Structural faces of the shipped services the composer seats borrow.
 *
 * Why restated here instead of imported: the browser bundle may `require` only
 * the platform table (`react`, `cordis`, the design system, the slot registry,
 * the store), and every one of these services lives in a feature package
 * (`dsh-client-ui-model-selection`, `dsh-api-session-controller`,
 * `dsh-permission-presets`, `dsh-client-ui-commands`). Their *types* are also
 * unavailable at build time — only some of those packages are devDependencies —
 * so a structural face is the only honest declaration the compiler can check.
 *
 * The faces are deliberately minimal: each one states exactly the members this
 * area calls. A shipped package that grows a member changes nothing here; one
 * that renames a member this area calls fails at the call site, not silently at
 * runtime, because {@link directoryOf} and friends probe the shape before use.
 *
 * @module all-agents-in-dsh/client/seats/native
 */

import type { Context } from '@deepseek-ai/cordis'

/** One selectable reasoning effort of an exact model route. */
export interface NativeReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** One model of the shared catalog, as the model-selection entry publishes it. */
export interface NativeCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: {
    readonly efforts: readonly NativeReasoningEffort[]
    readonly defaultEffort?: string
  }
}

/** One provider route with its successfully loaded models. */
export interface NativeProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly NativeCatalogModel[]
}

/** One provider whose catalog read failed; the other groups stay usable. */
export interface NativeCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** A provider + model (+ effort) selection, the directory's own vocabulary. */
export interface NativeSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** One Session's shared model directory snapshot. */
export interface NativeDirectoryState {
  /** Saved selection, retained even when its provider or model leaves the catalog. */
  readonly current: NativeSelection | null
  /** Whether the current selection is present in the available catalog. */
  readonly routable: boolean | null
  /** Last successful load. */
  readonly groups: readonly NativeProviderGroup[]
  /** Provider-local failures of the last load. */
  readonly failures: readonly NativeCatalogFailure[]
  /** Lifecycle of the in-flight operation. */
  readonly status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  /** Selection submitted by the latest `select` until it settles. */
  readonly pending: NativeSelection | null
  /** Whole-request or selection failure text. */
  readonly error: string | null
}

/** Outcome of one directory write. */
export type NativeOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/** One Session's model directory; disposed with that Session's scope. */
export interface NativeDirectory {
  readonly store: {
    subscribe(listener: () => void): () => void
    getSnapshot(): NativeDirectoryState
  }
  /** Ensure the shared catalog is loaded. */
  load(): Promise<unknown>
  /** Write one selection through the shared Session model selection. */
  select(selection: NativeSelection): Promise<NativeOutcome | undefined>
}

/** The `modelDirectories` service face. */
export interface NativeDirectories {
  directoryFor(sessionId: string): NativeDirectory
}

/** One Session command line's outcome, as the session face reports it. */
export interface SessionCommandResult {
  readonly ok: boolean
  readonly value?: { readonly matched?: boolean }
  readonly error?: { readonly code?: string; readonly message?: string }
}

/** The live half of a materialized Session (`sessions.binding(id).session`). */
export interface SessionLiveFace {
  command(line: string): Promise<SessionCommandResult>
}

/** The `sessions` service face, narrowed to what the seats need. */
export interface SessionsFace {
  binding(sessionId: string): { readonly session?: SessionLiveFace } | undefined
}

/** One process permission preset, as the Host publishes it. */
export interface PermissionPresetView {
  /** Stable option value: a configured preset key, live `auto`, or derived `custom`. */
  readonly value: string
  /** The display label. */
  readonly name: string
  /** One user-facing sentence on what the value means. */
  readonly description?: string
}

/** The complete process permission catalog. */
export interface PermissionCatalogView {
  readonly options: readonly PermissionPresetView[]
}

/** The permission Remote namespace's read endpoint. */
export interface PermissionPresetsRemote {
  readonly permissionPresets: {
    catalog(): Promise<
      | { readonly ok: true; readonly value: PermissionCatalogView }
      | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
    >
  }
}

/** Confirmation copy a popup row may carry before its pick runs. */
export interface SelectConfirmationView {
  readonly title: string
  readonly description: string
  readonly acknowledgeLabel: string
  readonly cancelLabel: string
  readonly confirmLabel: string
}

/** One row of a `popupSelect` command shell. */
export interface SelectOptionView {
  readonly id: string
  readonly label: string
  /** Short marker rendered as a superscript beside the label. */
  readonly badge?: string
  readonly detail?: string
  /** Equal group names share a sticky heading. */
  readonly group?: { readonly name: string; readonly label: string }
  /** The row a blind accept gesture picks. */
  readonly active?: boolean
  /** In-page risk gate owned by the popup shell. */
  readonly confirmation?: SelectConfirmationView
}

/** The session context a command callback receives. */
export interface CommandSessionContext {
  readonly sessionId: string
}

/** The `popupSelect` behavior this area registers. */
export interface PopupSelectView {
  readonly kind: 'popupSelect'
  readonly searchMode?: 'substring' | 'fuzzy-label'
  searchLabels?(): {
    readonly placeholder: string
    readonly empty: string
    readonly noResults: string
  }
  options(session: CommandSessionContext, signal: AbortSignal): Promise<readonly SelectOptionView[]>
  onSelect(option: SelectOptionView, session: CommandSessionContext): void | Promise<void>
}

/** One client-owned slash command. */
export interface CommandContributionView {
  readonly name: string
  label?(): string
  description?(): string
  available(session: CommandSessionContext): boolean
  readonly ui: PopupSelectView
}

/** The `commandUi` service face, narrowed to registration. */
export interface CommandRegistryFace {
  register(contribution: CommandContributionView): () => void
}

/**
 * Read one service off the context and prove it has the members this area uses.
 *
 * @param ctx - client context.
 * @param name - service name.
 * @param probe - names of the members the caller will call.
 * @returns the service, or undefined when absent or not yet complete.
 */
function serviceOf<T extends object>(ctx: Context, name: string, probe: readonly string[]): T | undefined {
  const candidate = ctx.get(name) as Record<string, unknown> | undefined
  if (candidate === undefined || candidate === null) return undefined
  for (const member of probe) {
    if (typeof candidate[member] !== 'function') return undefined
  }
  return candidate as unknown as T
}

/**
 * The shared model directory service, when this build has one.
 *
 * Absence is a supported state: a deployment without the model-selection plugin
 * still gets a working AAID chip *after* the conversation starts (every write
 * then goes through the Host), and the native branch degrades to a disabled
 * chip instead of crashing the composer.
 *
 * @param ctx - client context.
 * @returns the service face, or undefined.
 */
export function directoriesOf(ctx: Context): NativeDirectories | undefined {
  return serviceOf<NativeDirectories>(ctx, 'modelDirectories', ['directoryFor'])
}

/**
 * One Session's model directory, tolerating the scope's own guard.
 *
 * `directoryFor` resolves through the Session scope and throws for a Session
 * that has no scope yet (a freshly created, not-yet-materialized row). That is a
 * transient state the next render retries, not an error worth surfacing.
 *
 * @param ctx - client context.
 * @param sessionId - DSH Session identity.
 * @returns the directory, or undefined.
 */
export function directoryOf(ctx: Context, sessionId: string): NativeDirectory | undefined {
  const service = directoriesOf(ctx)
  if (service === undefined) return undefined
  try {
    return service.directoryFor(sessionId)
  } catch {
    return undefined
  }
}

/**
 * The `sessions` service, narrowed to the binding lookup.
 *
 * @param ctx - client context.
 * @returns the service face, or undefined.
 */
export function sessionsOf(ctx: Context): SessionsFace | undefined {
  return serviceOf<SessionsFace>(ctx, 'sessions', ['binding'])
}

/**
 * The permission Remote namespace.
 *
 * @param ctx - client context.
 * @returns the remote face, or undefined.
 */
export function permissionRemoteOf(ctx: Context): PermissionPresetsRemote | undefined {
  const remote = ctx.get('remote') as { readonly permissionPresets?: unknown } | undefined
  if (remote === undefined || remote === null) return undefined
  const namespace = remote.permissionPresets
  if (namespace === undefined || namespace === null) return undefined
  if (typeof (namespace as { catalog?: unknown }).catalog !== 'function') return undefined
  return remote as PermissionPresetsRemote
}

/**
 * The client command registry.
 *
 * @param ctx - client context.
 * @returns the service face, or undefined when this build ships no command UI.
 */
export function commandsOf(ctx: Context): CommandRegistryFace | undefined {
  return serviceOf<CommandRegistryFace>(ctx, 'commandUi', ['register'])
}

/**
 * The live half of one Session, when it is materialized.
 *
 * @param service - the `sessions` service.
 * @param sessionId - DSH Session identity.
 * @returns the live face, or undefined before the Session has a binding.
 */
export function liveSessionOf(service: SessionsFace, sessionId: string): SessionLiveFace | undefined {
  try {
    return service.binding(sessionId)?.session
  } catch {
    return undefined
  }
}
