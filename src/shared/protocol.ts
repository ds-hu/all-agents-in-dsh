/**
 * Host↔Client wire contract: RPC requests/responses and SSE stream frames.
 *
 * This module is the single source of truth for every action name and
 * payload shape crossing between the DSH Host half and the browser half.
 * It deliberately does not import the legacy `api.ts`/`control.ts` views;
 * the shapes below are the clean v2 vocabulary (old endpoints keep
 * working in parallel until the rewrite lands).
 *
 * Runtime validators (`isAaidRpcRequest`, `isAaidRpcResponse`,
 * `isAaidStreamFrame`) are the trust boundary: untrusted JSON is checked
 * against the same constants the types are built from, so a malformed
 * frame is rejected ({@link BAD_REQUEST} at the RPC layer, dropped on
 * the stream) instead of being coerced or throwing into the void.
 *
 * @module all-agents-in-dsh/shared/protocol
 */

import type { ConnectionState, InteractionState, SessionBindingState, TurnState } from './state-machines.js'

// ---------------------------------------------------------------------------
// Actions and error codes.
// ---------------------------------------------------------------------------

/** Every RPC action name, centralized so Host and Client cannot drift. */
export const AAID_ACTIONS = {
  StatusGet: 'status.get',
  CatalogGet: 'catalog.get',
  SettingsGet: 'settings.get',
  SettingsSet: 'settings.set',
  HostConnect: 'host.connect',
  HostDisconnect: 'host.disconnect',
  HostsList: 'hosts.list',
  SessionGet: 'session.get',
  SessionDraftPicks: 'session.draftPicks',
  SessionSetModel: 'session.setModel',
  SessionSetThinking: 'session.setThinking',
  SessionSetMode: 'session.setMode',
  SessionSetOption: 'session.setOption',
  TurnCancel: 'turn.cancel',
  QueueGet: 'queue.get',
  QueueWithdraw: 'queue.withdraw',
  QueuePromote: 'queue.promote',
  BackgroundGet: 'background.get',
  BackgroundStop: 'background.stop',
  CommandsGet: 'commands.get',
  SubagentsGet: 'subagents.get',
  SubagentsDetach: 'subagents.detach',
  SubagentsArchive: 'subagents.archive',
  SubagentsUnarchive: 'subagents.unarchive',
  RewindApply: 'rewind.apply',
  ForkContext: 'fork.context',
  PendingAnswer: 'pending.answer',
  LogsGet: 'logs.get',
  ImportRecent: 'import.recent',
  ImportApply: 'import.apply',
  DaemonGet: 'daemon.get',
  DaemonStart: 'daemon.start',
  DaemonStop: 'daemon.stop',
  DaemonRestart: 'daemon.restart',
  DaemonReload: 'daemon.reload',
  DaemonLogs: 'daemon.logs',
  SessionSwitchProvider: 'session.switchProvider',
  CredentialStatus: 'credential.status',
  CredentialSet: 'credential.set',
  CredentialClear: 'credential.clear',
} as const

/** One RPC action name. */
export type AaidAction = typeof AAID_ACTIONS[keyof typeof AAID_ACTIONS]

/** Every action name, for exhaustive dispatch and tests. */
export const AAID_ACTION_LIST: readonly AaidAction[] = Object.values(AAID_ACTIONS)

/** Stable error codes of the RPC failure envelope. */
export const AAID_ERROR_CODES = {
  NotConnected: 'NOT_CONNECTED',
  UnknownSession: 'UNKNOWN_SESSION',
  UnknownAgent: 'UNKNOWN_AGENT',
  BadRequest: 'BAD_REQUEST',
  Forbidden: 'FORBIDDEN',
  Conflict: 'CONFLICT',
  Internal: 'INTERNAL',
} as const

/** One stable RPC error code. */
export type AaidErrorCode = typeof AAID_ERROR_CODES[keyof typeof AAID_ERROR_CODES]

/** Every error code. */
export const AAID_ERROR_CODE_LIST: readonly AaidErrorCode[] = Object.values(AAID_ERROR_CODES)

// ---------------------------------------------------------------------------
// Shared views (clean v2 shapes; plain JSON, no dates, no class instances).
// ---------------------------------------------------------------------------

/** One model a Paseo provider advertises. */
export interface AaidModelView {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly legacy?: boolean
  readonly contextWindowMaxTokens?: number
  readonly thinkingOptions?: readonly AaidThinkingOptionView[]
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

/** One provider feature control and its live value. */
export interface AaidControlView {
  /** Provider-defined control id (`plan_mode`, …). */
  readonly id: string
  readonly kind: 'toggle' | 'select'
  readonly label: string
  readonly description?: string
  readonly tooltip?: string
  /** Boolean for `toggle`; option id or `null` for `select`. */
  readonly value: boolean | string | null
  readonly options?: readonly AaidControlOptionView[]
  readonly icon?: string
}

/** One choice of a `select` control. */
export interface AaidControlOptionView {
  readonly id: string
  readonly label: string
  readonly description?: string
}

/** One external agent (provider) this installation offers. */
export interface AaidProviderView {
  /** Paseo provider id (`codex`, `claude`, …). */
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly enabled: boolean
  readonly status: 'ready' | 'loading' | 'error' | 'unavailable'
  readonly error?: string
  readonly docsUrl?: string
  readonly models: readonly AaidModelView[]
  readonly modes: readonly AaidModeView[]
  readonly defaultModeId?: string | null
  readonly iconSvg?: string
  /** Rewind capability flags of this provider (`false` hides the rewind UI). */
  readonly supportsRewindConversation?: boolean
  readonly supportsRewindFiles?: boolean
  readonly supportsRewindBoth?: boolean
}

/** Connection + catalog state for the settings page and banners. */
export interface AaidStatusView {
  readonly connection: ConnectionState
  readonly connected: boolean
  readonly daemonUrl: string
  readonly daemonVersion?: string
  readonly error?: string
  readonly providers: readonly AaidProviderView[]
  readonly diagnostics: readonly string[]
  readonly refreshedAt?: number
}

/** One control verb the local Daemon currently offers (and why it does not). */
export interface AaidDaemonControlView {
  readonly canStart: boolean
  readonly canStop: boolean
  readonly canRestart: boolean
  readonly canReload: boolean
  /** Present when at least one verb is refused; localized by the caller. */
  readonly reason?: string
}

/** Result of the last control verb this plugin ran against the local Daemon. */
export interface AaidDaemonActionView {
  readonly action: 'start' | 'stop' | 'restart' | 'reload'
  readonly ok: boolean
  readonly at: number
  readonly durationMs: number
  readonly message: string
}

/**
 * Read model of the *local* Paseo daemon this DSH installation may manage.
 *
 * It is deliberately independent of the connection snapshot: a daemon that is
 * down still has a pid file, a home, a configured listen address, and possibly
 * a Desktop supervisor, and those facts decide whether the GUI may start it.
 */
/** Credential-reference state; never carries the secret itself. */
export interface AaidCredentialView {
  /** Configured reference or record key. */
  readonly ref: string
  /** Whether the seam currently resolves a value. */
  readonly configured: boolean
  /** Whether this Host can write the value. */
  readonly writable: boolean
  /** Which key space `ref` names. */
  readonly kind: 'record' | 'reference' | 'none'
}

export interface AaidDaemonView {
  /** Resolved Paseo home directory. */
  readonly home: string
  /** Supervisor PID from `paseo.pid`, `null` when stopped. */
  readonly pid: number | null
  /** ISO start instant from `paseo.pid`. */
  readonly startedAt: string | null
  /** Listen address published by the supervisor, when it reached ready. */
  readonly listen: string | null
  /** Private owner IPC endpoint, when the daemon publishes one. */
  readonly ownerEndpoint?: string
  readonly serverId?: string
  readonly hostname?: string | null
  /** Address `config.json` would listen on after a fresh start. */
  readonly configuredListen: string
  /** Local lifecycle phase; `unreachable` means a pid exists but no socket answers. */
  readonly localState: 'running' | 'starting' | 'not_ready' | 'stopped' | 'unreachable'
  /** A Desktop-managed supervisor: the CLI must not start or stop it. */
  readonly desktopManaged: boolean
  /** Daemon version the running connection reported, when connected. */
  readonly version?: string
  /** Absolute path of the daemon log this plugin reads for the log dock. */
  readonly logPath: string
  /** How the live connection reached the daemon. */
  readonly transport: 'owner-ipc' | 'tcp' | 'remote' | 'none'
  readonly control: AaidDaemonControlView
  /** Last failed probe/verb, if any. */
  readonly error?: string
  /** Last control verb result, retained across reloads until the next verb. */
  readonly lastAction?: AaidDaemonActionView
}

/** Plugin settings the settings page reads and writes. */
export interface AaidSettingsView {
  readonly daemonUrl: string
  /** Paseo home directory the local daemon and CLI use. */
  readonly paseoHome: string
  /** Absolute CLI path or `PATH` name used for daemon control. */
  readonly daemonBin: string
  /** Whether the GUI may start/stop/restart/reload the local daemon. */
  readonly daemonControlEnabled: boolean
  /** Longest time one control verb may take before it is reported as timed out. */
  readonly daemonControlTimeoutMs: number
  /** Name of the `ctx.credentials` record holding the daemon token. */
  readonly credentialRef: string
  /** Whether that credential record currently resolves to a value (never the value). */
  readonly credentialConfigured: boolean
  /** Extra daemon hosts for multi-host setups. */
  readonly hosts?: readonly AaidHostView[]
  readonly enabledAgentsMode: 'all-ready' | 'selected'
  readonly enabledAgents: readonly string[]
  readonly defaultAgent?: string
  readonly defaultModes?: Readonly<Record<string, string>>
  readonly activeTurnBehavior: 'steer' | 'queue' | 'interrupt'
  readonly allowMidChatProviderSwitch: boolean
  readonly connectOnStart: boolean
  readonly turnIdleTimeoutMs: number
}

/** One configured daemon host. */
export interface AaidHostView {
  readonly id: string
  readonly label?: string
  readonly url: string
  readonly connected: boolean
  readonly version?: string
  readonly error?: string
}

/** Picks made before the first prompt (draft binding; applied at create). */
export interface AaidDraftPicks {
  readonly providerId: string
  readonly modelId?: string
  readonly thinkingOptionId?: string | null
  readonly modeId?: string | null
  /** Provider feature values chosen upfront (`controlId` → value). */
  readonly options?: Readonly<Record<string, boolean | string | null>>
  readonly cwd?: string
}

/** Token accounting of the last completed turn. */
export interface AaidUsageView {
  readonly inputTokens?: number
  readonly cachedInputTokens?: number
  readonly outputTokens?: number
  readonly totalCostUsd?: number
  readonly contextWindowMaxTokens?: number
  readonly contextWindowUsedTokens?: number
  /** Provider metric rows of the last completed turn, already formatted. */
  readonly metrics?: readonly AaidMetricView[]
}

/** One provider-owned metric row for a turn footer / popover. */
export interface AaidMetricView {
  readonly label: string
  readonly value: string
  readonly tone?: 'default' | 'ok' | 'warning' | 'danger'
}

/** One prompt waiting in the daemon queue for this agent. */
export interface AaidQueueRowView {
  readonly id: string
  readonly seq: number
  readonly text: string
  readonly sender: 'user' | 'agent' | 'notification' | 'other'
  readonly senderLabel?: string
  readonly held: boolean
  readonly state: 'queued' | 'dispatching'
}

/** One background task the agent reports it is running. */
export interface AaidBackgroundItemView {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status?: string
}

/** One sub-agent row (provider-native or Paseo-managed, mirrored). */
export interface AaidSubagentRowView {
  readonly id: string
  /** Paseo sub-agent id. */
  readonly paseoId: string
  /** DSH child Session id once mirrored, when known. */
  readonly childSessionId?: string
  readonly parentId?: string | null
  readonly title?: string | null
  readonly description?: string | null
  readonly subtitle?: string | null
  readonly status: 'running' | 'completed' | 'failed' | 'canceled'
  /** `one-shot` (read-only mirror) or `continuable` (interactive child). */
  readonly mode?: 'one-shot' | 'continuable'
  readonly managed?: boolean
  readonly toolCallId?: string | null
  readonly createdAt: number
  readonly updatedAt: number
  /** Archived in the provider's subagent store (restorable). */
  readonly archived?: boolean
  readonly hidden: boolean
}

/** One button of a pending interaction. */
export interface AaidPendingOptionView {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly tone: 'allow' | 'deny' | 'always' | 'neutral'
}

/** One question of an agent-initiated question form. */
export interface AaidPendingQuestionView {
  readonly id: string
  readonly question: string
  readonly header?: string
  readonly detail?: string
  readonly multiSelect?: boolean
  readonly optionIds: readonly string[]
}

/** One interaction the external agent is blocked on. */
export interface AaidPendingView {
  readonly requestId: string
  readonly kind: 'tool' | 'plan' | 'question' | 'mode' | 'other'
  readonly title: string
  readonly description?: string
  readonly detail?: string
  readonly planMarkdown?: string
  readonly toolName?: string
  readonly warning?: { readonly label: string; readonly title: string; readonly detail: string }
  readonly subject?: { readonly name: string; readonly icon?: string }
  readonly options: readonly AaidPendingOptionView[]
  readonly questions?: readonly AaidPendingQuestionView[]
  readonly interactionState?: InteractionState
}

/** One completed-turn boundary the browser may target for rewind/fork. */
export interface AaidTurnBoundaryView {
  readonly dshTurn: number
  readonly turnEndSeq: number
}

/** Everything one Session's controls read (live view; patches carry subsets). */
export interface AaidSessionView {
  readonly sessionId: string
  readonly preset: 'aaid'
  readonly bindingState: SessionBindingState
  /** Live binding, when the Session has opened an external agent. */
  readonly binding?: {
    readonly providerId: string
    readonly paseoAgentId?: string
    readonly modelId: string
    readonly modeId?: string | null
    readonly thinkingOptionId?: string | null
    readonly cwd?: string
  }
  readonly draft?: AaidDraftPicks
  readonly turnState: TurnState
  readonly started: boolean
  readonly currentModel: string
  readonly currentThinkingOptionId?: string | null
  readonly currentModeId?: string | null
  /** Provider feature controls and their live values. */
  readonly controls: readonly AaidControlView[]
  readonly thinkingOptions: readonly AaidThinkingOptionView[]
  readonly queue: readonly AaidQueueRowView[]
  readonly queueHeld: boolean
  readonly subagents: readonly AaidSubagentRowView[]
  readonly background: readonly AaidBackgroundItemView[]
  readonly usage?: AaidUsageView
  readonly pending: AaidPendingView | null
  /** Completed-turn boundaries, oldest first; the client targets the latest for rewind/fork. */
  /** Latest whole-list checklist from the agent's native `todo/write` snapshots. */
  readonly todos: readonly AaidTodoRowView[]
  readonly turnBoundaries: readonly AaidTurnBoundaryView[]
  /** Last turn the external agent was rewound to; DSH keeps its own transcript. */
  readonly rewoundToTurn?: number
  readonly canRewind: boolean
  readonly canFork: boolean
  /** Whether this Session may hand its conversation to another provider now. */
  readonly canSwitchProvider: boolean
  readonly error?: string
}

/** One native checklist row. */
export interface AaidTodoRowView {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

/** One recent provider Session offered for import. */
export interface AaidRecentSessionView {
  readonly providerId: string
  readonly providerSessionId: string
  readonly title?: string
  readonly cwd?: string
  readonly updatedAt?: number
}

// ---------------------------------------------------------------------------
// RPC: request union, response envelope.
// ---------------------------------------------------------------------------

/** Shared request envelope fields. */
interface AaidRpcRequestBase {
  /** Client-generated id echoed back in the response (when present). */
  readonly requestId?: string
}

/** Request — connection-widereads with no payload. */
export type AaidRpcRequest =
  | ({ readonly action: typeof AAID_ACTIONS.StatusGet } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.CatalogGet } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SettingsGet } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SettingsSet; readonly settings: Partial<AaidSettingsView> } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.HostConnect; readonly hostId?: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.HostDisconnect; readonly hostId?: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.HostsList } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SessionGet; readonly sessionId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.TurnCancel; readonly sessionId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SessionDraftPicks; readonly sessionId: string; readonly picks: AaidDraftPicks } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SessionSetModel; readonly sessionId: string; readonly modelId: string; readonly thinkingOptionId?: string | null } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SessionSetThinking; readonly sessionId: string; readonly thinkingOptionId: string | null } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SessionSetMode; readonly sessionId: string; readonly modeId: string | null } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SessionSetOption; readonly sessionId: string; readonly controlId: string; readonly value: boolean | string | null } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.QueueGet; readonly sessionId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.QueueWithdraw; readonly sessionId: string; readonly queueItemId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.QueuePromote; readonly sessionId: string; readonly queueItemId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.BackgroundGet; readonly sessionId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.BackgroundStop; readonly sessionId: string; readonly backgroundItemId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.CommandsGet; readonly sessionId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SubagentsGet; readonly sessionId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SubagentsDetach; readonly sessionId: string; readonly subagentId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SubagentsArchive; readonly sessionId: string; readonly subagentId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SubagentsUnarchive; readonly sessionId: string; readonly subagentId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.RewindApply; readonly sessionId: string; readonly turn: number; readonly scope?: 'conversation' | 'files' | 'both' } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.ForkContext; readonly sessionId: string; readonly turn: number } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.PendingAnswer; readonly sessionId: string; readonly requestId: string; readonly optionId: string; readonly text?: string; readonly selections?: Readonly<Record<string, readonly string[]>> } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.LogsGet; readonly limit?: number; readonly level?: 'debug' | 'info' | 'warning' | 'error' } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.ImportRecent; readonly providerId?: string; readonly limit?: number } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.ImportApply; readonly sessionId: string; readonly providerId: string; readonly providerSessionId: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.DaemonGet } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.DaemonStart } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.DaemonStop } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.DaemonRestart } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.DaemonReload } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.DaemonLogs; readonly limit?: number } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.SessionSwitchProvider; readonly sessionId: string; readonly providerId: string; readonly modelId?: string; readonly modeId?: string | null } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.CredentialStatus } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.CredentialSet; readonly value: string } & AaidRpcRequestBase)
  | ({ readonly action: typeof AAID_ACTIONS.CredentialClear } & AaidRpcRequestBase)

/** Payload returned per action (`AaidRpcResponseFor<T>` resolves the value type). */
export interface AaidRpcPayloads {
  'status.get': AaidStatusView
  'catalog.get': { readonly providers: readonly AaidProviderView[]; readonly refreshedAt?: number }
  'settings.get': AaidSettingsView
  'settings.set': AaidSettingsView
  'host.connect': AaidStatusView
  'host.disconnect': AaidStatusView
  'hosts.list': { readonly hosts: readonly AaidHostView[] }
  'session.get': { readonly session: AaidSessionView }
  'turn.cancel': { readonly session: AaidSessionView }
  'session.draftPicks': { readonly session: AaidSessionView }
  'session.setModel': { readonly session: AaidSessionView }
  'session.setThinking': { readonly session: AaidSessionView }
  'session.setMode': { readonly session: AaidSessionView }
  'session.setOption': { readonly session: AaidSessionView }
  'queue.get': { readonly queue: readonly AaidQueueRowView[]; readonly held: boolean }
  'queue.withdraw': { readonly queue: readonly AaidQueueRowView[]; readonly held: boolean }
  'queue.promote': { readonly queue: readonly AaidQueueRowView[]; readonly held: boolean }
  'background.get': { readonly background: readonly AaidBackgroundItemView[] }
  'background.stop': { readonly background: readonly AaidBackgroundItemView[] }
  'commands.get': { readonly commands: readonly AaidCommandView[]; readonly status: 'idle' | 'loading' | 'ready' | 'error'; readonly error?: string }
  'subagents.get': { readonly subagents: readonly AaidSubagentRowView[] }
  'subagents.detach': { readonly subagents: readonly AaidSubagentRowView[] }
  'subagents.archive': { readonly subagents: readonly AaidSubagentRowView[] }
  'subagents.unarchive': { readonly subagents: readonly AaidSubagentRowView[] }
  'rewind.apply': { readonly session: AaidSessionView }
  'fork.context': { readonly sessionId: string }
  'pending.answer': { readonly session: AaidSessionView }
  'logs.get': { readonly lines: readonly string[] }
  'import.recent': { readonly sessions: readonly AaidRecentSessionView[] }
  'import.apply': { readonly session: AaidSessionView }
  'daemon.get': AaidDaemonView
  'daemon.start': AaidDaemonView
  'daemon.stop': AaidDaemonView
  'daemon.restart': AaidDaemonView
  'daemon.reload': AaidDaemonView
  'daemon.logs': { readonly lines: readonly string[] }
  'session.switchProvider': { readonly session: AaidSessionView }
  'credential.status': AaidCredentialView
  'credential.set': AaidCredentialView
  'credential.clear': AaidCredentialView
}

/** One slash command or skill the external agent publishes. */
export interface AaidCommandView {
  readonly name: string
  readonly description: string
  readonly argumentHint: string
  readonly kind: 'command' | 'skill'
}

/** Success value type for one action (`T` is an {@link AaidAction}). */
export type AaidRpcValue<A extends AaidAction> = AaidRpcPayloads[A]

/** RPC response for one action: success value or stable-code failure. */
export type AaidRpcResponseFor<A extends AaidAction> =
  | { readonly ok: true; readonly action: A; readonly requestId?: string; readonly epoch?: number; readonly value: AaidRpcValue<A> }
  | { readonly ok: false; readonly action: A; readonly requestId?: string; readonly code: AaidErrorCode; readonly error: string }

/** RPC response envelope (any action). */
export type AaidRpcResponse = AaidRpcResponseFor<AaidAction>

/** Build a success envelope. */
export function rpcOk<A extends AaidAction>(action: A, value: AaidRpcValue<A>, requestId?: string, epoch?: number): AaidRpcResponseFor<A> {
  return {
    ok: true,
    action,
    ...(requestId === undefined ? {} : { requestId }),
    ...(epoch === undefined ? {} : { epoch }),
    value,
  }
}

/** Build a failure envelope with a stable error code. */
export function rpcErr<A extends AaidAction>(action: A, code: AaidErrorCode, error: string, requestId?: string): AaidRpcResponseFor<A> {
  return requestId === undefined ? { ok: false, action, code, error } : { ok: false, action, code, error, requestId }
}

// ---------------------------------------------------------------------------
// SSE stream frames.
// ---------------------------------------------------------------------------

/** Every SSE frame type. */
export const AAID_STREAM_TYPES = {
  Ready: 'ready',
  Connection: 'connection',
  Catalog: 'catalog',
  Daemon: 'daemon',
  SessionPatch: 'session-patch',
  Pending: 'pending',
  Queue: 'queue',
  Background: 'background',
  Subagents: 'subagents',
  Usage: 'usage',
  Log: 'log',
  Banner: 'banner',
} as const

/** One SSE frame type. */
export type AaidStreamType = typeof AAID_STREAM_TYPES[keyof typeof AAID_STREAM_TYPES]

/** Every frame type. */
export const AAID_STREAM_TYPE_LIST: readonly AaidStreamType[] = Object.values(AAID_STREAM_TYPES)

/** Envelope shared by every frame. */
interface AaidStreamFrameBase {
  /** Monotonic per-connection sequence; gaps mean "resync via `* .get`". */
  readonly seq: number
}

/** Stream is ready; carries the initial snapshot (status + catalog). */
export interface AaidReadyFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Ready
  /** Plugin activation epoch; a client that sees a new one resyncs every view. */
  readonly epoch: number
  readonly status: AaidStatusView
  readonly catalog?: AaidRpcPayloads['catalog.get']
  readonly daemon?: AaidDaemonView
}

/** Connection state changed (connect/disconnect/reconnect). */
export interface AaidConnectionFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Connection
  readonly connection: ConnectionState
  readonly connected: boolean
  readonly error?: string
}

/** Catalog refreshed (providers/models/modes/controls). */
export interface AaidCatalogFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Catalog
  readonly providers: readonly AaidProviderView[]
  readonly refreshedAt?: number
}

/** Local daemon state changed (probe, start, stop, restart, reload). */
export interface AaidDaemonFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Daemon
  readonly daemon: AaidDaemonView
}

/** Partial Session patch — never a full snapshot; `null` clears a field. */
export interface AaidSessionPatchFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.SessionPatch
  readonly sessionId: string
  readonly patch: Partial<AaidSessionView>
}

/** Pending interaction changed for one Session (`null` = cleared). */
export interface AaidPendingFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Pending
  readonly sessionId: string
  readonly pending: AaidPendingView | null
}

/** Queue snapshot for one Session (the queue is small; sent whole). */
export interface AaidQueueFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Queue
  readonly sessionId: string
  readonly queue: readonly AaidQueueRowView[]
  readonly held: boolean
}

/** Background work snapshot for one Session. */
export interface AaidBackgroundFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Background
  readonly sessionId: string
  readonly background: readonly AaidBackgroundItemView[]
}

/** Sub-agent rows snapshot for one Session. */
export interface AaidSubagentsFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Subagents
  readonly sessionId: string
  readonly subagents: readonly AaidSubagentRowView[]
}

/** Usage of the last completed turn for one Session. */
export interface AaidUsageFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Usage
  readonly sessionId: string
  readonly usage: AaidUsageView
}

/** One diagnostic log line (bounded; never a full-history broadcast). */
export interface AaidLogFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Log
  readonly level: 'debug' | 'info' | 'warning' | 'error'
  readonly message: string
}

/** User-facing banner (connection lost, provider handoff, …). */
export interface AaidBannerFrame extends AaidStreamFrameBase {
  readonly type: typeof AAID_STREAM_TYPES.Banner
  readonly level: 'info' | 'warning' | 'error'
  readonly message: string
}

/** One SSE frame. Session-scoped frames carry `sessionId`. */
export type AaidStreamFrame =
  | AaidReadyFrame
  | AaidConnectionFrame
  | AaidCatalogFrame
  | AaidDaemonFrame
  | AaidSessionPatchFrame
  | AaidPendingFrame
  | AaidQueueFrame
  | AaidBackgroundFrame
  | AaidSubagentsFrame
  | AaidUsageFrame
  | AaidLogFrame
  | AaidBannerFrame

// ---------------------------------------------------------------------------
// Runtime validators (the trust boundary for untrusted JSON).
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** True when `value` is a known action name. */
export function isAaidAction(value: unknown): value is AaidAction {
  return typeof value === 'string' && (AAID_ACTION_LIST as readonly string[]).includes(value)
}

/** True when `value` is a known error code. */
export function isAaidErrorCode(value: unknown): value is AaidErrorCode {
  return typeof value === 'string' && (AAID_ERROR_CODE_LIST as readonly string[]).includes(value)
}

/** True when `value` is a known frame type. */
export function isAaidStreamType(value: unknown): value is AaidStreamType {
  return typeof value === 'string' && (AAID_STREAM_TYPE_LIST as readonly string[]).includes(value)
}

/**
 * Required string payload fields per action. Actions not listed need no
 * session-scoped field; `commands.get`/`queue.get`/… still require
 * `sessionId` (listed). `settings.set` requires a `settings` record.
 */
const REQUIRED_STRING_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'session.get': ['sessionId'],
  'turn.cancel': ['sessionId'],
  'session.draftPicks': ['sessionId'],
  'session.setModel': ['sessionId', 'modelId'],
  'session.setThinking': ['sessionId'],
  'session.setMode': ['sessionId'],
  'session.setOption': ['sessionId', 'controlId'],
  'queue.get': ['sessionId'],
  'queue.withdraw': ['sessionId', 'queueItemId'],
  'queue.promote': ['sessionId', 'queueItemId'],
  'background.get': ['sessionId'],
  'background.stop': ['sessionId', 'backgroundItemId'],
  'commands.get': ['sessionId'],
  'subagents.get': ['sessionId'],
  'subagents.detach': ['sessionId', 'subagentId'],
  'subagents.archive': ['sessionId', 'subagentId'],
  'subagents.unarchive': ['sessionId', 'subagentId'],
  'fork.context': ['sessionId'],
  'pending.answer': ['sessionId', 'requestId', 'optionId'],
  'import.apply': ['sessionId', 'providerId', 'providerSessionId'],
  'session.switchProvider': ['sessionId', 'providerId'],
  'credential.set': ['value'],
}

/** Action-specific required payload fields (for the validator + tests). */
export const REQUIRED_FIELDS_BY_ACTION: Readonly<Record<string, readonly string[]>> = REQUIRED_STRING_FIELDS

/**
 * Validate an untrusted RPC request: known action, optional string
 * `requestId`, and every required payload field present with the right
 * primitive type. Unknown extra fields are ignored (forward-compatible).
 */
export function isAaidRpcRequest(value: unknown): value is AaidRpcRequest {
  if (!isRecord(value)) return false
  if (!isAaidAction(value.action)) return false
  if (value.requestId !== undefined && !isNonEmptyString(value.requestId)) return false
  for (const field of REQUIRED_STRING_FIELDS[value.action] ?? []) {
    if (!isNonEmptyString(value[field])) return false
  }
  if (value.action === AAID_ACTIONS.SettingsSet && !isRecord(value.settings)) return false
  if (value.action === AAID_ACTIONS.SessionDraftPicks && !isRecord(value.picks)) return false
  if (value.action === AAID_ACTIONS.RewindApply && !(typeof value.turn === 'number' && Number.isInteger(value.turn) && value.turn >= 1)) return false
  if (value.action === AAID_ACTIONS.ForkContext && !(typeof value.turn === 'number' && Number.isInteger(value.turn) && value.turn >= 1)) return false
  if (value.action === AAID_ACTIONS.SessionSetThinking && value.thinkingOptionId !== null && typeof value.thinkingOptionId !== 'string') return false
  if (value.action === AAID_ACTIONS.SessionSetMode && value.modeId !== null && typeof value.modeId !== 'string') return false
  if (value.action === AAID_ACTIONS.SessionSetOption && !(typeof value.value === 'boolean' || typeof value.value === 'string' || value.value === null)) return false
  return true
}

/**
 * Validate an untrusted RPC response envelope: known action, boolean
 * `ok`, and — per branch — a `value`, or a known `code` plus string
 * `error`. Payload internals are the caller's view, not re-validated here.
 */
export function isAaidRpcResponse(value: unknown): value is AaidRpcResponse {
  if (!isRecord(value)) return false
  if (!isAaidAction(value.action)) return false
  if (value.requestId !== undefined && !isNonEmptyString(value.requestId)) return false
  if (value.ok === true) return 'value' in value
  if (value.ok === false) return isAaidErrorCode(value.code) && isNonEmptyString(value.error)
  return false
}

/** Frame types that must carry a `sessionId`. */
const SESSION_SCOPED_TYPES: readonly AaidStreamType[] = [
  AAID_STREAM_TYPES.SessionPatch,
  AAID_STREAM_TYPES.Pending,
  AAID_STREAM_TYPES.Queue,
  AAID_STREAM_TYPES.Background,
  AAID_STREAM_TYPES.Subagents,
  AAID_STREAM_TYPES.Usage,
]

/** Session-scoped frame types (for tests and the client store). */
export const SESSION_SCOPED_STREAM_TYPES: readonly AaidStreamType[] = SESSION_SCOPED_TYPES

/**
 * Validate an untrusted stream frame: known type, integer `seq >= 0`,
 * `sessionId` on session-scoped frames, and the minimal payload field
 * per type present (records/arrays). Deep view internals are not
 * re-validated — the frame envelope is the trust boundary here.
 */
export function isAaidStreamFrame(value: unknown): value is AaidStreamFrame {
  if (!isRecord(value)) return false
  if (!isAaidStreamType(value.type)) return false
  if (!(typeof value.seq === 'number' && Number.isInteger(value.seq) && value.seq >= 0)) return false
  if (SESSION_SCOPED_TYPES.includes(value.type as AaidStreamType) && !isNonEmptyString(value.sessionId)) return false
  switch (value.type) {
    case AAID_STREAM_TYPES.Ready:
      return isRecord(value.status) && typeof value.epoch === 'number' && Number.isInteger(value.epoch) && value.epoch >= 0
    case AAID_STREAM_TYPES.Connection:
      return isNonEmptyString(value.connection) && typeof value.connected === 'boolean'
    case AAID_STREAM_TYPES.Catalog:
      return Array.isArray(value.providers)
    case AAID_STREAM_TYPES.Daemon:
      return isRecord(value.daemon)
    case AAID_STREAM_TYPES.SessionPatch:
      return isRecord(value.patch)
    case AAID_STREAM_TYPES.Pending:
      return value.pending === null || isRecord(value.pending)
    case AAID_STREAM_TYPES.Queue:
      return Array.isArray(value.queue) && typeof value.held === 'boolean'
    case AAID_STREAM_TYPES.Background:
    case AAID_STREAM_TYPES.Subagents:
      return Array.isArray(value[value.type === AAID_STREAM_TYPES.Background ? 'background' : 'subagents'])
    case AAID_STREAM_TYPES.Usage:
      return isRecord(value.usage)
    case AAID_STREAM_TYPES.Log:
    case AAID_STREAM_TYPES.Banner:
      return isNonEmptyString(value.level) && isNonEmptyString(value.message)
    default:
      return false
  }
}

/** Whether a frame belongs to one Session (has a `sessionId`). */
export function isSessionScopedFrame(frame: AaidStreamFrame): boolean {
  return SESSION_SCOPED_TYPES.includes(frame.type)
}
