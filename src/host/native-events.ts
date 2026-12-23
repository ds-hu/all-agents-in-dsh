/**
 * First-party Session events this plugin appends, declared here because this
 * package does not mount the packages that own them.
 *
 * `todo/write` is owned by `@deepseek-ai/dsh-tool-todo`; `subagent/catalog`
 * and `subagent/descriptor` are owned by `@deepseek-ai/dsh-subagent`. All
 * three are *known* DSH event types (`dsh-session/src/known-event-types.ts`),
 * so Sessions that log them reload cleanly.
 *
 * Shapes match `@deepseek-ai/dsh-subagent@0.3.0-rc.4` verbatim so they remain
 * compatible if both declarations ever appear in the same TypeScript program:
 *
 * * `todo/write`: `dsh-tool-todo/src/types.ts` — `{ todos: TodoItem[] }`.
 * * `subagent/catalog`: `dsh-subagent/src/catalog.ts` — v0/v1 (`one-shot`,
 *   `continuable`, v1 `unknown`), v2 (`external`), v3 (`continuable` /
 *   `external` with sibling-unique `name`).
 * * `subagent/descriptor`: `dsh-subagent/src/descriptor.ts` — v3 (`one-shot`
 *   | `continuable`).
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

/** Catalog payload version emitted by v3 entries (copy of `SUBAGENT_CATALOG_VERSION`). */
export const SUBAGENT_CATALOG_VERSION = 3

/** Descriptor payload version (copy of `SUBAGENT_DESCRIPTOR_VERSION`). */
export const SUBAGENT_DESCRIPTOR_VERSION = 3

type KnownCatalogMode =
  | { readonly mode: 'one-shot'; readonly label?: string }
  | { readonly mode: 'continuable'; readonly label: string }

/**
 * Full `subagent/catalog` union matching `dsh-subagent/src/catalog.ts` v0–v3.
 * Note: v3 has `continuable` and `external`; `one-shot` is recorded with v1.
 */
export type SubagentCatalogEvent =
  & {
    readonly childId: SessionId
    readonly childCreatedAt: number
  } & (
    | ({ readonly version: 0 } & KnownCatalogMode)
    | ({ readonly version: 1 } & (KnownCatalogMode | { readonly mode: 'unknown'; readonly label?: string }))
    | { readonly version: 2; readonly mode: 'external'; readonly label?: string }
    | ({ readonly version: 3; readonly name: string } & (
      | { readonly mode: 'continuable'; readonly label: string }
      | { readonly mode: 'external'; readonly label?: string }
    ))
  )

/** Named v3 external catalog arm (kept exported for compatibility). */
export type ExternalSubagentCatalogEvent = Extract<SubagentCatalogEvent, { readonly version: 3; readonly mode: 'external' }>

/** `subagent/descriptor` base fields matching `dsh-subagent/src/descriptor.ts`. */
interface SubagentDescriptorBase {
  readonly version: number
  readonly mode: 'one-shot' | 'continuable'
  readonly provider: string
}

/** One-shot child descriptor. */
export interface OneShotSubagentDescriptorData extends SubagentDescriptorBase {
  readonly mode: 'one-shot'
  readonly label?: string
}

/** Continuable child descriptor (optional historical composition fields omitted here). */
export interface ContinuableSubagentDescriptorData extends SubagentDescriptorBase {
  readonly mode: 'continuable'
  readonly label: string
}

/** Union matching `dsh-subagent/src/descriptor.ts` (current v3 writers). */
export type SubagentDescriptorData =
  | OneShotSubagentDescriptorData
  | ContinuableSubagentDescriptorData

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Whole-list TODO snapshot; the DSH projection folds it last-wins. */
    'todo/write': { todos: TodoItem[] }
    /** Parent-owned catalog entry for local (mirrored) or external children. */
    'subagent/catalog': SubagentCatalogEvent
    /** Child-owned durable identity/lifecycle descriptor. */
    'subagent/descriptor': SubagentDescriptorData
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
