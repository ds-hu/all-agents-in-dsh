/**
 * Wire vocabulary between the Host half and the browser half.
 *
 * The browser half never talks to a Paseo daemon: the Host owns the connection
 * and projects a small, stable view of it. These types are that view. They are
 * plain JSON — no dates, no class instances — so the same shapes serve HTTP
 * responses, Server-Sent-Events frames and unit tests.
 *
 * @module all-agents-in-dsh/shared/api
 */

import type { AaidSessionControlView } from './control.js'

/** One model a Paseo provider currently advertises. */
export interface AaidModelView {
  /** Model id handed back in `GenerateOptions.model`. */
  readonly id: string
  /** Human-readable name for selectors. */
  readonly name: string
  /** Optional distinction from otherwise similar models. */
  readonly description?: string
  /** Previous-release model: pickers fold it behind the current ones. */
  readonly legacy?: boolean
  /** Provider-reported context capacity. */
  readonly contextWindowMaxTokens?: number
  /** Selectable thinking levels, least to greatest. */
  readonly thinkingOptions?: readonly AaidThinkingOptionView[]
  /** Thinking level used when the caller omits one. */
  readonly defaultThinkingOptionId?: string
}

/** One selectable thinking level of a model. */
export interface AaidThinkingOptionView {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** One provider mode (Paseo `AgentMode`), when the provider exposes modes. */
export interface AaidModeView {
  readonly id: string
  readonly label: string
  readonly description?: string
  /** Whether this mode runs without stopping for approvals. */
  readonly unattended?: boolean
}

/** One external agent this installation offers, as the settings page sees it. */
export interface AaidAgentView {
  /** Paseo provider id (`codex`, `claude`, …) and the suffix of the provider route. */
  readonly kind: string
  /** DSH provider route the model picker groups under. */
  readonly provider: string
  /** Display name of the agent. */
  readonly label: string
  /** What the agent is, from the daemon's provider manifest. */
  readonly description?: string
  /** Whether the user enabled it in the plugin configuration. */
  readonly enabled: boolean
  /** Whether the daemon can drive it right now. */
  readonly status: 'ready' | 'loading' | 'error' | 'unavailable'
  /** Why it is not ready, from the daemon. */
  readonly error?: string
  /** Where to set the agent's own credentials up. */
  readonly docsUrl?: string
  /** Models the agent advertises (empty while unavailable). */
  readonly models: readonly AaidModelView[]
  /** Provider modes. */
  readonly modes: readonly AaidModeView[]
  /** Mode used when a Session opens this agent without choosing one. */
  readonly defaultModeId?: string | null
  /** Inline brand mark supplied by the daemon's provider manifest. */
  readonly iconSvg?: string
}

/** Connection and catalog state: everything the settings page needs at once. */
export interface AaidStatusView {
  /** Whether the Host is connected to the daemon right now. */
  readonly connected: boolean
  /** Daemon address as configured. */
  readonly daemonUrl: string
  /** Daemon-reported version, when connected. */
  readonly daemonVersion?: string
  /** Last connection or refresh failure, user-facing. */
  readonly error?: string
  /** Every agent the daemon knows, whether or not the user enabled it. */
  readonly agents: readonly AaidAgentView[]
  /** Newest-last diagnostics ring, bounded by the Host. */
  readonly diagnostics: readonly string[]
  /** Epoch milliseconds of the last successful catalog refresh. */
  readonly refreshedAt?: number
}

/** Per-Session state the session header and chat rows render. */
export interface AaidSessionView {
  /**
   * Native-control projection: what the composer seats, docks and cards render
   * and what they may change. Absent only for a Session the Host has not
   * resolved yet.
   */
  readonly control?: AaidSessionControlView
  /** DSH Session identity. */
  readonly sessionId: string
  /** Whether this Session runs under the AAID agent preset. */
  readonly aaid: boolean
  /** Live binding, when the Session has opened an external agent. */
  readonly binding?: {
    readonly provider: string
    readonly agentKind: string
    readonly model: string
    readonly paseoAgentId?: string
    readonly modeId?: string | null
    readonly thinkingOptionId?: string | null
  }
  /** External turn state. */
  readonly status: 'idle' | 'running' | 'error'
  /** Last failure, user-facing. */
  readonly error?: string
  /** Number of tool results currently waiting for their DSH tool call. */
  readonly pendingToolCalls: number
}

/** One Server-Sent-Event frame. */
export type AaidEvent =
  | { readonly type: 'status'; readonly payload: AaidStatusView }
  | { readonly type: 'session'; readonly payload: AaidSessionView }

/** The status frame a new SSE subscriber receives first. */
export interface AaidSnapshotFrame {
  readonly type: 'snapshot'
  readonly status: AaidStatusView
}

/** JSON envelope of every non-streaming Host response. */
export type AaidResponse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly error: string }
