/**
 * Plugin-owned durable Session records.
 *
 * DSH persists a Session as an append-only event log whose **unknown** event
 * types are rejected on restore unless they are ignorable plugin records. A
 * third-party plugin therefore may not declare new `SessionEventMap` members
 * (those are reserved for the harness): it writes
 * `appendPluginRecord(session, 'plugin:<owner>/<name>', payload)` instead, and
 * every restore path admits it because the persisted event carries
 * `ignorable: true`.
 *
 * These records are **not** model-visible: no surface op, no derived message.
 * The external agent never sees them. They exist so the browser can replay what
 * the external agent did in its own process — plan updates, provider notices,
 * the open agent binding — with the same durability as native rows.
 *
 * Whole-value convention: `binding` and `plan` replace the previous value of the
 * same record type, so an update-only history still folds to the right state.
 * `notice` is append-only.
 *
 * @module all-agents-in-dsh/shared/events
 */

/** Record type of the Session ↔ external-agent binding. */
export const BINDING_RECORD = 'plugin:all-agents-in-dsh/binding'

/** Record type of the external agent's plan snapshot. */
export const PLAN_RECORD = 'plugin:all-agents-in-dsh/plan'

/** Record type of one notice about the external agent or its connection. */
export const NOTICE_RECORD = 'plugin:all-agents-in-dsh/notice'

/** Record type of one external turn's outcome (usage and stop reason). */
export const TURN_RECORD = 'plugin:all-agents-in-dsh/turn'

/** Severity used by both chat rows and settings diagnostics. */
export type AaidNoticeLevel = 'info' | 'warning' | 'error'

/** What a notice is about; the browser picks presentation from it. */
export type AaidNoticeKind = 'connection' | 'permission' | 'model' | 'mode' | 'thinking' | 'generic'

/** One checklist row of the external agent's plan. */
export interface AaidPlanItem {
  /** Provider-stable item identity when the agent supplies one. */
  readonly id?: string
  /** Row text; `activeForm` is the in-progress wording when the agent supplies one. */
  readonly text: string
  /** Provider-reported status, normalized. */
  readonly status: 'pending' | 'in_progress' | 'completed'
  /** Wording shown while this row is the active step. */
  readonly activeForm?: string
}

/** Binding between one DSH Session and one external agent process. */
export interface AaidAgentBinding {
  /** Stable DSH provider route (`aaid-codex`). */
  readonly provider: string
  /** Paseo provider id behind the route (`codex`). */
  readonly agentKind: string
  /** Model id as the Paseo provider spells it. */
  readonly model: string
  /** Paseo-side agent identity, useful in diagnostics and for daemon-side cleanup. */
  readonly paseoAgentId?: string
  /** Working directory the external agent was opened in. */
  readonly cwd?: string
  /** Live provider mode (Paseo `modeId`), when the provider exposes modes. */
  readonly modeId?: string | null
  /** Live thinking option, when the provider exposes one. */
  readonly thinkingOptionId?: string | null
}

/** Payload of {@link BINDING_RECORD}. */
export interface AaidBindingRecord {
  /** `opened` created the binding, `changed` mutated it, `closed` released it. */
  readonly phase: 'opened' | 'changed' | 'closed'
  /** Binding payload; absent for `closed`. */
  readonly binding?: AaidAgentBinding
}

/** Payload of {@link PLAN_RECORD}: the complete plan after one update. */
export interface AaidPlanRecord {
  /** Complete plan after the update. */
  readonly items: readonly AaidPlanItem[]
  /** Paseo-side agent identity that produced it. */
  readonly paseoAgentId?: string
}

/** Payload of {@link NOTICE_RECORD}: one notice about the external agent. */
export interface AaidNoticeRecord {
  readonly level: AaidNoticeLevel
  readonly kind: AaidNoticeKind
  /** The external agent's own wording or our diagnostic, already user-facing. */
  readonly message: string
}

/** Payload of {@link TURN_RECORD}: one completed external turn. */
export interface AaidTurnRecord {
  /** External turn identity from Paseo. */
  readonly turnId?: string
  /** Uncached input tokens, when the provider reported usage. */
  readonly inputTokens?: number
  /** Cache-read input tokens, when the provider reported them. */
  readonly cachedInputTokens?: number
  /** Output tokens, when the provider reported them. */
  readonly outputTokens?: number
  /** Provider-reported total cost in USD, when the provider reported it. */
  readonly totalCostUsd?: number
  /** Stop reason as Paseo named it (`completed`, `canceled`, `failed`). */
  readonly outcome: 'completed' | 'canceled' | 'failed'
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Session ↔ external-agent binding, whole-value replace. */
    'plugin:all-agents-in-dsh/binding': AaidBindingRecord
    /** External agent's plan snapshot, whole-value replace. */
    'plugin:all-agents-in-dsh/plan': AaidPlanRecord
    /** One notice about the external agent or its connection, append-only. */
    'plugin:all-agents-in-dsh/notice': AaidNoticeRecord
    /** One completed external turn's usage and outcome. */
    'plugin:all-agents-in-dsh/turn': AaidTurnRecord
  }
}
