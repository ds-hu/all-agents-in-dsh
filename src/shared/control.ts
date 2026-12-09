/**
 * The per-Session *control* projection: everything the native composer and the
 * projection cards need to show and to change the external agent's own knobs.
 *
 * Why this is separate from {@link AaidStatusView}: the catalog describes what
 * the *installation* can offer (agents, their models and modes), while this
 * describes what *this one Session* is doing right now — the selected model and
 * thinking level, the agent's provider feature controls and their live values,
 * the agent's own slash commands, its queued prompts, its provider-native
 * sub-agents, its background tasks, the token usage it last reported, and one
 * pending interaction (permission/plan/question/mode) waiting for an answer.
 *
 * The browser half renders these through DSH's own surfaces: the model and
 * permission seats, `todo/write` and `subagent/catalog` session events, the
 * approval card and the composer dock. Nothing here is Paseo-shaped; it is the
 * smallest vocabulary that lets a native control speak for an external agent.
 *
 * @module all-agents-in-dsh/shared/control
 */

import type { AaidThinkingOptionView } from './api.js'

/** One provider feature control value, as the agent snapshot reports it. */
export interface AaidFeatureValueView {
  /** Provider-defined control id (`plan_mode`, …). */
  readonly id: string
  /** Control shape: a boolean toggle or a one-of-many select. */
  readonly kind: 'toggle' | 'select'
  /** Row label supplied by the provider. */
  readonly label: string
  /** Optional explanation. */
  readonly description?: string
  /** Optional tooltip copy. */
  readonly tooltip?: string
  /** Current value: a boolean for `toggle`, an option id (or null) for `select`. */
  readonly value: boolean | string | null
  /** Choices for `select`, labelled by the provider. */
  readonly options?: readonly AaidFeatureOptionView[]
  /** Icon name supplied by the provider (rendered when the shell knows it). */
  readonly icon?: string
}

/** One choice of a `select` feature control. */
export interface AaidFeatureOptionView {
  readonly id: string
  readonly label: string
  readonly description?: string
}

/** One slash command or skill the external agent itself publishes. */
export interface AaidCommandView {
  /** Command name without the leading slash. */
  readonly name: string
  /** Provider-supplied description. */
  readonly description: string
  /** Argument hint shown after the name (`<file>`, …). */
  readonly argumentHint: string
  /** Whether this row is a command or a skill (Paseo surfaces both in one list). */
  readonly kind: 'command' | 'skill'
}

/** One prompt waiting in the daemon's queue for this agent. */
export interface AaidQueueItemView {
  /** Wire id; used by withdraw/promote. */
  readonly id: string
  /** Monotonic arrival order. */
  readonly seq: number
  /** Prompt text as it will be sent. */
  readonly text: string
  /** Who queued it: a person, another agent, or an agent notification. */
  readonly sender: 'user' | 'agent' | 'notification' | 'other'
  /** Display name of a non-user sender. */
  readonly senderLabel?: string
  /** Whether a Stop paused the queue (`held` rows wait for the next prompt). */
  readonly held: boolean
  /** `queued` has not started dispatching; `dispatching` is on its way out. */
  readonly state: 'queued' | 'dispatching'
}

/** One provider-native sub-agent the external agent spawned. */
export interface AaidSubagentView {
  /** Provider-side id. */
  readonly id: string
  /** Parent-side id when this sub-agent is nested under another one. */
  readonly parentId?: string | null
  /** Provider title (never parsed; display only). */
  readonly title?: string | null
  /** Secondary description supplied by the provider. */
  readonly description?: string | null
  /** Provider-authored subtitle; clients must not re-derive it. */
  readonly subtitle?: string | null
  /** Lifecycle state. */
  readonly status: 'running' | 'completed' | 'failed' | 'canceled'
  /** Tool-call id that spawned it, so the transcript row can link back. */
  readonly toolCallId?: string | null
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds. */
  readonly updatedAt: number
  /** Whether the person hid this row from the mirrored track. */
  readonly hidden: boolean
}

/** One background task the agent reports it is running. */
export interface AaidBackgroundItemView {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status?: string
}

/** Token accounting the agent reported for its last turn. */
export interface AaidUsageView {
  readonly inputTokens?: number
  readonly cachedInputTokens?: number
  readonly outputTokens?: number
  readonly totalCostUsd?: number
  readonly contextWindowMaxTokens?: number
  readonly contextWindowUsedTokens?: number
}

/** One finished turn's boundary in the external agent's own transcript. */
export interface AaidTurnBoundaryView {
  /** 1-based turn number, the same number the chat turn-tail owner props carry. */
  readonly turn: number
  /** Provider-side message id of the message that closes that turn. */
  readonly messageId: string
}

/** One provider-owned metric row for a turn footer. */
export interface AaidTurnMetricView {
  readonly label: string
  readonly value: string
  readonly tone?: 'default' | 'ok' | 'warning' | 'danger'
}

/** One button of a pending interaction. */
export interface AaidPendingOptionView {
  /** Provider action id, or a synthetic id for plan/question flows. */
  readonly id: string
  /** Button label as the native card renders it. */
  readonly label: string
  /** Optional explanation line. */
  readonly description?: string
  /** Presentation intent: the card styles the first allow/reject/always specially. */
  readonly tone: 'allow' | 'deny' | 'always' | 'neutral'
}

/** One question of an agent-initiated question form. */
export interface AaidPendingQuestionView {
  readonly id: string
  readonly question: string
  readonly header?: string
  readonly detail?: string
  /** Whether several options may be selected at once. */
  readonly multiSelect?: boolean
  /** Offsets into {@link AaidPendingView.options} for this question. */
  readonly optionIds: readonly string[]
}

/** One interaction the external agent is blocked on. */
export interface AaidPendingView {
  /** Request id used when answering. */
  readonly requestId: string
  /** What the agent is asking for; decides which native card renders it. */
  readonly kind: 'tool' | 'plan' | 'question' | 'mode' | 'other'
  /** One-line heading. */
  readonly title: string
  /** Body copy. */
  readonly description?: string
  /** Monospace detail (command line, diff, …). */
  readonly detail?: string
  /** Plan markdown for `kind: 'plan'`. */
  readonly planMarkdown?: string
  /** Tool name, when the request is a tool call. */
  readonly toolName?: string
  /** Risk label the native card shows as a warning strip. */
  readonly warning?: { readonly label: string; readonly title: string; readonly detail: string }
  /** Subject of the request (file path, command, …). */
  readonly subject?: { readonly name: string; readonly icon?: string }
  /** Offerable answers, in provider order. */
  readonly options: readonly AaidPendingOptionView[]
  /** Questions for `kind: 'question'`; absent for approvals. */
  readonly questions?: readonly AaidPendingQuestionView[]
}

/** Everything one AAID Session's native controls read. */
export interface AaidSessionControlView {
  /**
   * Whether the first prompt already reached the agent.
   *
   * After that point the agent process owns the conversation and cannot be
   * swapped: the model seat offers this agent's models only, and picking another
   * agent has to become a new Session (Paseo refuses the same switch at runtime).
   */
  readonly started: boolean
  /** Model id currently selected for this Session. */
  readonly currentModel: string
  /** Thinking level currently selected, when the model has levels. */
  readonly currentThinkingOptionId?: string | null
  /** Mode id currently selected, when the agent exposes modes. */
  readonly currentModeId?: string | null
  /** Provider feature controls and their live values (empty before the agent opens). */
  readonly features: readonly AaidFeatureValueView[]
  /** Thinking levels offered by the current model. */
  readonly thinkingOptions: readonly AaidThinkingOptionView[]
  /** Slash commands and skills the agent itself publishes. */
  readonly commands: readonly AaidCommandView[]
  /** Lifecycle of the command list (it is fetched on demand). */
  readonly commandsStatus: 'idle' | 'loading' | 'ready' | 'error'
  /** Why the last command fetch failed. */
  readonly commandsError?: string
  /** Prompts waiting in the daemon's queue. */
  readonly queue: readonly AaidQueueItemView[]
  /** Whether a Stop paused the queue. */
  readonly queueHeld: boolean
  /** Provider-native sub-agents, freshly listed. */
  readonly subagents: readonly AaidSubagentView[]
  /** Background tasks the agent reports. */
  readonly background: readonly AaidBackgroundItemView[]
  /** Usage of the last completed turn, when the agent reports any. */
  readonly usage?: AaidUsageView
  /** Provider metric rows of the last completed turn. */
  readonly metrics: readonly AaidTurnMetricView[]
  /**
   * Rewind/fork cut points, ascending. These are the *provider's* message ids, so
   * the browser cannot derive them from DSH message ids; absent when the Host did
   * not observe them (a Session resumed mid-history, or an older daemon).
   */
  readonly turnBoundaries?: readonly AaidTurnBoundaryView[]
  /** The interaction the agent is waiting on, when there is one. */
  readonly pending: AaidPendingView | null
  /** Whether the agent supports rewinding its conversation to a message. */
  readonly canRewind: boolean
  /** Whether a derived (forked) Session can be created from a message. */
  readonly canFork: boolean
  /** Last failure of a control action, user-facing (kept until the next success). */
  readonly error?: string
}

/** Action names the browser may send to `/aaid/action`. */
export type AaidActionName =
  | 'refresh'
  | 'connect'
  | 'disconnect'
  | 'cancel'
  | 'setMode'
  | 'setModel'
  | 'setThinking'
  | 'setFeature'
  | 'loadCommands'
  | 'queueWithdraw'
  | 'queuePromote'
  | 'rewind'
  | 'fork'
  | 'backgroundStop'
  | 'answerPending'
  | 'hideSubagent'

/** Body of `answerPending`: the chosen option plus any typed question answers. */
export interface AaidPendingAnswer {
  /** Id of the chosen {@link AaidPendingOptionView}. */
  readonly optionId: string
  /** Free-form text for a question form's "other" answer. */
  readonly text?: string
  /** Selected option ids per question, for multi-select forms. */
  readonly selections?: Readonly<Record<string, readonly string[]>>
}

/** Result of `fork`: the derived Session the browser should open. */
export interface AaidForkResult {
  /** DSH Session identity of the new AAID Session. */
  readonly sessionId: string
}
