/**
 * "Same agent and model as last time": a new AAID conversation starts on the
 * external agent the person used last, without opening the picker.
 *
 * Paseo's own behaviour is the requirement here: a fresh conversation inherits the
 * previously chosen provider + model, and each provider remembers its own model. In
 * DSH a brand-new Session starts on the deployment's default model — an ordinary
 * chat model this plugin cannot serve — so an AAID conversation would begin on a
 * route that is not an external agent at all and the person would have to pick one
 * every time. This module closes that gap at the only correct seam: the shared model
 * directory every model-selection entry renders from, so the composer chip, the
 * `/model` popup and the Host selection all agree.
 *
 * Deliberately conservative:
 *
 * * only a **blank** Session (no first message) is touched, so an existing
 *   conversation's model is never rewritten;
 * * only a Session whose recorded Agent preset is {@link PRESET_ID};
 * * only while the current selection is *not* an AAID route, so a person's explicit
 *   choice — and a selection that already landed — is never overridden;
 * * one attempt per Session, with the attempt recorded even on failure, so a Host
 *   that rejects the selection cannot be hammered in a loop.
 *
 * The remembered pair is persisted per browser, because a reload must not forget
 * which agent the person is working with. It is recorded whenever an AAID route is
 * observed on any Session, which covers both an inherited selection and one the
 * person picked by hand.
 *
 * @module all-agents-in-dsh/shared/inherit-selection
 */

import { PRESET_ID, agentKindOf } from './ids.js'

/** One provider + model pair, shaped like the shared model directory's selection. */
export interface SelectionPair {
  readonly provider: string
  readonly model: string
}

/** The storage key the remembered pair lives under. */
export const STORAGE_KEY = 'all-agents-in-dsh:last-selection'

/** Minimal view of a Session row this decision needs. */
export interface SessionRowView {
  readonly id: string
  readonly blank: boolean
  /** Projection values the Host publishes for the row (`agentPreset` names the preset). */
  readonly projectionValues?: Readonly<Record<string, unknown>>
}

/**
 * Read the Agent preset id a Session row carries.
 *
 * @param row - Session row.
 * @returns the preset id, or `undefined` when the row has none yet.
 */
export function presetOfRow(row: SessionRowView): string | undefined {
  const value = row.projectionValues?.['agentPreset']
  return typeof value === 'string' ? value : undefined
}

/**
 * Whether this row is a blank AAID conversation.
 *
 * @param row - Session row.
 * @returns true when the row may inherit a selection.
 */
export function isInheritable(row: SessionRowView): boolean {
  return row.blank && presetOfRow(row) === PRESET_ID
}

/**
 * Decide whether one Session should inherit a remembered selection.
 *
 * Kept pure so the rule is testable without a browser: the interesting cases are
 * "already on an AAID route", "nothing remembered", "not blank" and "already
 * attempted".
 *
 * @param input - current selection on the Session, remembered pair and attempt state.
 * @returns the pair to select, or `undefined` when nothing should happen.
 */
export function pickInheritedSelection(input: {
  readonly current: SelectionPair | null
  readonly remembered: SelectionPair | undefined
  readonly attempted: boolean
  readonly inheritable: boolean
}): SelectionPair | undefined {
  if (!input.inheritable) return undefined
  if (input.attempted) return undefined
  if (input.remembered === undefined) return undefined
  if (input.current !== null && agentKindOf(input.current.provider) !== undefined) return undefined
  if (input.remembered.provider === input.current?.provider && input.remembered.model === input.current?.model) return undefined
  return input.remembered
}

/**
 * Parse a stored pair, tolerating anything else in the slot.
 *
 * @param raw - raw `localStorage` value.
 * @returns the pair, or `undefined` when absent or malformed.
 */
export function parseSelection(raw: string | null): SelectionPair | undefined {
  if (raw === null || raw.length === 0) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const provider = (parsed as { provider?: unknown }).provider
    const model = (parsed as { model?: unknown }).model
    if (typeof provider !== 'string' || typeof model !== 'string') return undefined
    if (agentKindOf(provider) === undefined || model.length === 0) return undefined
    return { provider, model }
  } catch {
    return undefined
  }
}

/** Storage the module writes through, injectable so tests need no browser. */
export interface SelectionStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * Read the remembered pair from storage.
 *
 * @param storage - storage (may be `undefined` when the browser blocks it).
 * @returns the pair, or `undefined`.
 */
export function readRemembered(storage: SelectionStorage | undefined): SelectionPair | undefined {
  if (storage === undefined) return undefined
  try {
    return parseSelection(storage.getItem(STORAGE_KEY))
  } catch {
    return undefined
  }
}

/**
 * Remember one AAID pair for the next blank conversation.
 *
 * @param storage - storage (may be `undefined`).
 * @param selection - the pair to remember.
 */
export function writeRemembered(storage: SelectionStorage | undefined, selection: SelectionPair): void {
  if (storage === undefined) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(selection))
  } catch {
    // A blocked storage (private mode, quota) only costs the inheritance.
  }
}

/** The slice of the shared model directory this module calls. */
export interface DirectoryLike {
  readonly store: { getSnapshot(): { current: SelectionPair | null } }
  select(selection: SelectionPair): Promise<unknown>
}

/** The slice of the client sessions service this module reads. */
export interface SessionsLike {
  readonly list: {
    getSnapshot(): { ids: readonly string[]; byId: Readonly<Record<string, SessionRowView>> }
    subscribe(listener: () => void): () => void
  }
  binding(id: string): unknown
}

/** The slice of the model-directory resolver this module calls. */
export interface DirectoriesLike {
  directoryFor(id: string): DirectoryLike
}

/** Everything one mount needs, so the wiring stays replaceable in tests. */
export interface InheritanceDeps {
  readonly sessions: SessionsLike
  readonly directories: DirectoriesLike
  readonly storage: SelectionStorage | undefined
  /** Reports a failed selection; the mounting code logs it. */
  readonly onError?: (message: string) => void
}

/**
 * Apply the inheritance rule whenever the Session list changes.
 *
 * Two directions, deliberately asymmetric:
 *
 * * **learn** from the most recent conversation that already runs on an external
 *   agent. The list is in Host order (newest activity first), so the first row that
 *   carries an AAID route is "the agent the person is working with" — taking the pair
 *   from *any* row instead lets a stale conversation overwrite what a fresh one just
 *   taught the plugin (which is exactly how a codex-first acceptance run remembered
 *   claude).
 * * **teach** only a blank Session whose preset is AAID and whose selection is not
 *   already an external-agent route, once.
 *
 * @param deps - services and storage.
 * @returns an unsubscribe function.
 */
export function watchInheritance(deps: InheritanceDeps): () => void {
  const attempted = new Set<string>()

  const directoryOf = (id: string): DirectoryLike | undefined => {
    try {
      return deps.directories.directoryFor(id)
    } catch {
      // The directory resolves through the Session scope; a row that has no scope
      // yet is retried on its next list change.
      return undefined
    }
  }

  const learn = (ids: readonly string[]): void => {
    for (const id of ids) {
      const directory = directoryOf(id)
      if (directory === undefined) continue
      const current = directory.store.getSnapshot().current
      if (current === null || agentKindOf(current.provider) === undefined) continue
      const remembered = readRemembered(deps.storage)
      if (remembered?.provider === current.provider && remembered.model === current.model) return
      writeRemembered(deps.storage, current)
      return
    }
  }

  const teach = (row: SessionRowView): void => {
    if (attempted.has(row.id) || !isInheritable(row)) return
    const directory = directoryOf(row.id)
    if (directory === undefined) return
    const choice = pickInheritedSelection({
      current: directory.store.getSnapshot().current,
      remembered: readRemembered(deps.storage),
      attempted: attempted.has(row.id),
      inheritable: true,
    })
    if (choice === undefined) return
    attempted.add(row.id)
    void directory.select(choice).catch((error: unknown) => {
      deps.onError?.(`inheriting ${choice.provider}/${choice.model} failed: ${String(error)}`)
    })
  }

  const evaluate = (): void => {
    const list = deps.sessions.list.getSnapshot()
    const rows = list.ids.flatMap((id) => {
      const row = list.byId[id]
      return row === undefined ? [] : [row]
    })
    learn(list.ids)
    for (const row of rows) teach(row)
  }

  evaluate()
  return deps.sessions.list.subscribe(evaluate)
}
