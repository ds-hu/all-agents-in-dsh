/**
 * The two first-party Session events this plugin appends, declared here because
 * this package does not depend on the packages that own them.
 *
 * `todo/write` is declared by `@deepseek-ai/dsh-tool-todo` and `subagent/catalog`
 * by `@deepseek-ai/dsh-subagent`. Both are *known* DSH event types
 * (`dsh-session/src/known-event-types.ts`), so a Session that logs them restores
 * normally — unlike an unknown type, which makes the log refuse to reload. What
 * the AAID Host lacks is only the TypeScript declaration: importing either
 * package just for its `declare module` block would put a plugin this bundle
 * never mounts into its dependency graph (and its loader rows into the profile's
 * scope), so the shapes are copied instead.
 *
 * **The shapes below are copies and must track the installed DSH.**
 * Originally verified against `0.2.2-rc.5`; maintained against `0.3.0-rc.4`:
 *
 * * `todo/write`: `dsh-tool-todo/src/types.ts` — `{ todos: TodoItem[] }`, with
 *   `TodoItem = { content: string; status: 'pending' | 'in_progress' | 'completed' }`.
 *   The list is a whole-list snapshot (last write wins); the projection is cleared
 *   by `turn/start`, which is why the bridge re-asserts a known list at step start.
 * * `subagent/catalog`: `dsh-subagent/src/catalog.ts` — `SUBAGENT_CATALOG_VERSION = 3`,
 *   and the external variant is
 *   `{ version: 3, childId: SessionId, childCreatedAt: number, mode: 'external', label?: string, name: string }`.
 *   The projection validates every entry against a **strict** zod object
 *   (`externalCatalogSchema`), so an extra key, a missing `name`, or a `name` that
 *   fails `/^[a-z][a-z0-9-]{0,31}$/` (or equals `lead`) makes the entry — and with
 *   it the parent Session's projection fold — throw.
 *
 * @module all-agents-in-dsh/host/native-events
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One entry of the native TODO checklist (copy of `dsh-tool-todo`'s `TodoItem`). */
export interface TodoItem {
  /** Backtick-free imperative line shown in the checklist row. */
  content: string
  /** Lifecycle state; `in_progress` marks the row being worked on now. */
  status: 'pending' | 'in_progress' | 'completed'
}

/** Catalog payload version this module emits (copy of `SUBAGENT_CATALOG_VERSION`). */
export const SUBAGENT_CATALOG_VERSION = 3

/**
 * One parent-owned catalog entry for a sub-agent that runs outside DSH
 * (copy of the `version: 3` + `mode: 'external'` arm of `SubagentCatalogEvent`).
 */
export interface ExternalSubagentCatalogEvent {
  /** Payload version; the name was added in v3. */
  readonly version: typeof SUBAGENT_CATALOG_VERSION
  /** Child identity. No DSH Session exists behind an external child. */
  readonly childId: SessionId
  /** Discovery epoch milliseconds, used only for ordering. */
  readonly childCreatedAt: number
  /** The child runs in the provider's own process, not as a DSH sub-agent Session. */
  readonly mode: 'external'
  /** Optional creation label the provider supplied. */
  readonly label?: string
  /** Sibling-unique name; must pass DSH's agent-name rule. */
  readonly name: string
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Whole-list TODO snapshot; the DSH projection folds it last-wins. */
    'todo/write': { todos: TodoItem[] }
    /**
     * Parent-owned catalog entry. Narrowed to the external variant on purpose:
     * this Host only ever mirrors provider-native children, never local ones, so
     * declaring the local arms would invite writing an entry it cannot back with a
     * Session.
     */
    'subagent/catalog': ExternalSubagentCatalogEvent
  }
}

/**
 * Build the `todo/write` payload.
 *
 * @param todos - complete checklist, already mapped to DSH's vocabulary.
 * @returns the event payload.
 */
export function todoWritePayload(todos: readonly TodoItem[]): { todos: TodoItem[] } {
  return { todos: todos.map(todo => ({ content: todo.content, status: todo.status })) }
}

/**
 * Build one external `subagent/catalog` payload.
 *
 * @param input - identity of the mirrored child.
 * @returns the event payload, ready to append.
 */
export function externalCatalogEntry(input: {
  readonly childId: SessionId
  readonly childCreatedAt: number
  readonly name: string
  readonly label?: string | undefined
}): ExternalSubagentCatalogEvent {
  return {
    version: SUBAGENT_CATALOG_VERSION,
    childId: input.childId,
    childCreatedAt: input.childCreatedAt,
    mode: 'external',
    ...(input.label === undefined || input.label.length === 0 ? {} : { label: input.label }),
    name: input.name,
  }
}
