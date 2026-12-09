/**
 * Browser-side wire client for the Host half's loopback routes.
 *
 * The browser half never speaks to a Paseo daemon: the Host owns the connection
 * and projects {@link AaidStatusView} / {@link AaidSessionView} over plain HTTP
 * plus one Server-Sent-Events stream. This module is the only place that knows
 * the route names and the JSON envelopes.
 *
 * Why the route constants are duplicated instead of imported: the Host half is
 * a Node module (`node:http`, `Buffer`, `undici`). Importing even a constant from
 * it would drag that graph into the browser bundle, so the routes are restated
 * here and pinned by a comment against the Host source of truth.
 *
 * Every parse is defensive: these are wire values, and a Host upgrade (or a
 * half-connected state) must degrade to "nothing rendered" rather than a
 * crash inside a chat row.
 *
 * @module all-agents-in-dsh/client/api
 */

import type {
  AaidAgentView,
  AaidModeView,
  AaidModelView,
  AaidSessionView,
  AaidStatusView,
  AaidThinkingOptionView,
} from '../shared/api.js'

/** Route prefix served by the Host half (mirrors `src/host/service.ts:41`). */
export const CLIENT_ROUTE_PREFIX = '/aaid'
/** Server-Sent-Events stream of status/session projections (`src/host/service.ts:42`). */
export const EVENTS_ROUTE = `${CLIENT_ROUTE_PREFIX}/events`
/** Current catalog + connection state (`src/host/service.ts:43`). */
export const STATUS_ROUTE = `${CLIENT_ROUTE_PREFIX}/status`
/** One Session's projection; 404 when the Session is not AAID (`src/host/service.ts:44`). */
export const SESSION_ROUTE = `${CLIENT_ROUTE_PREFIX}/session`
/** Connection and turn commands (`src/host/service.ts:45`). */
export const ACTION_ROUTE = `${CLIENT_ROUTE_PREFIX}/action`

/**
 * Commands the Host accepts on {@link ACTION_ROUTE}.
 *
 * Grouped by the surface that sends them: connection/turn commands (v0.1.0),
 * the composer seats (models, modes, thinking, feature controls, command list),
 * the queue/background docks, and the pending-interaction card. `forkContext`
 * is not a fork by itself: the browser creates the derived Session through the
 * shipped session service and carries the returned transcript tail as the draft.
 */
export type AaidAction =
  | 'refresh'
  | 'connect'
  | 'disconnect'
  | 'cancel'
  | 'setModel'
  | 'setMode'
  | 'setThinking'
  | 'setFeature'
  | 'loadCommands'
  | 'queueWithdraw'
  | 'queuePromote'
  | 'backgroundStop'
  | 'rewind'
  | 'hideSubagent'
  | 'answerPending'
  | 'forkContext'

/** One action's outcome; `error` is Host-authored English (the error-surface policy). */
export interface AaidActionResult {
  readonly ok: boolean
  readonly code?: string
  readonly error?: string
  /** Action-specific payload (`forkContext` returns its transcript tail here). */
  readonly value?: unknown
}

/**
 * Read one JSON body.
 *
 * A body that is not JSON yields `undefined` instead of throwing, so a route
 * change or a proxy error page degrades to "no data" for the caller.
 *
 * @param response - the finished fetch response.
 * @returns the parsed JSON value, or undefined when the body is not JSON.
 */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json() as unknown
  } catch {
    return undefined
  }
}

/** Whether a wire value is a plain object we can probe field by field. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read a non-empty string field. */
function stringField(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Read a string field, keeping the empty string (addresses may legitimately be blank). */
function rawStringField(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' ? value : undefined
}

/** Read a finite number field. */
function numberField(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Read a boolean field. */
function booleanField(source: Record<string, unknown>, key: string): boolean | undefined {
  const value = source[key]
  return typeof value === 'boolean' ? value : undefined
}

/**
 * Read one thinking option.
 *
 * @param value - wire value.
 * @returns the projection, or undefined when the entry is unusable.
 */
function parseThinkingOption(value: unknown): AaidThinkingOptionView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const name = stringField(value, 'name')
  if (id === undefined || name === undefined) return undefined
  const description = stringField(value, 'description')
  return { id, name, ...(description === undefined ? {} : { description }) }
}

/**
 * Read one advertised model.
 *
 * @param value - wire value.
 * @returns the projection, or undefined when the entry is unusable.
 */
function parseModel(value: unknown): AaidModelView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const name = stringField(value, 'name')
  if (id === undefined || name === undefined) return undefined
  const description = stringField(value, 'description')
  const legacy = booleanField(value, 'legacy')
  const contextWindowMaxTokens = numberField(value, 'contextWindowMaxTokens')
  const thinkingOptions = Array.isArray(value['thinkingOptions'])
    ? value['thinkingOptions'].map(parseThinkingOption).filter((option): option is AaidThinkingOptionView => option !== undefined)
    : undefined
  const defaultThinkingOptionId = stringField(value, 'defaultThinkingOptionId')
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    ...(legacy === undefined ? {} : { legacy }),
    ...(contextWindowMaxTokens === undefined ? {} : { contextWindowMaxTokens }),
    ...(thinkingOptions === undefined ? {} : { thinkingOptions }),
    ...(defaultThinkingOptionId === undefined ? {} : { defaultThinkingOptionId }),
  }
}

/**
 * Read one provider mode.
 *
 * @param value - wire value.
 * @returns the projection, or undefined when the entry is unusable.
 */
function parseMode(value: unknown): AaidModeView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const label = stringField(value, 'label')
  if (id === undefined || label === undefined) return undefined
  const description = stringField(value, 'description')
  const unattended = booleanField(value, 'unattended')
  return {
    id,
    label,
    ...(description === undefined ? {} : { description }),
    ...(unattended === undefined ? {} : { unattended }),
  }
}

/** The four readiness states an agent projection may carry. */
const AGENT_STATES = ['ready', 'loading', 'error', 'unavailable'] as const

/**
 * Narrow a wire readiness value.
 *
 * @param value - wire value.
 * @returns the readiness state; unknown values read as `unavailable` (never
 * offered as ready, which is the safe direction for a picker entry).
 */
function agentState(value: unknown): AaidAgentView['status'] {
  return AGENT_STATES.find(state => state === value) ?? 'unavailable'
}

/**
 * Read one agent projection.
 *
 * `kind` and `label` are the only fields the UI cannot invent; everything else
 * falls back to a harmless empty value.
 *
 * @param value - wire value.
 * @returns the projection, or undefined when the entry has no identity.
 */
function parseAgent(value: unknown): AaidAgentView | undefined {
  if (!isRecord(value)) return undefined
  const kind = stringField(value, 'kind')
  const label = stringField(value, 'label')
  if (kind === undefined || label === undefined) return undefined
  const provider = stringField(value, 'provider') ?? kind
  const description = stringField(value, 'description')
  const error = stringField(value, 'error')
  const docsUrl = stringField(value, 'docsUrl')
  const defaultModeId = rawStringField(value, 'defaultModeId')
  const iconSvg = stringField(value, 'iconSvg')
  return {
    kind,
    provider,
    label,
    ...(description === undefined ? {} : { description }),
    enabled: booleanField(value, 'enabled') ?? false,
    status: agentState(value['status']),
    ...(error === undefined ? {} : { error }),
    ...(docsUrl === undefined ? {} : { docsUrl }),
    models: Array.isArray(value['models'])
      ? value['models'].map(parseModel).filter((model): model is AaidModelView => model !== undefined)
      : [],
    modes: Array.isArray(value['modes'])
      ? value['modes'].map(parseMode).filter((mode): mode is AaidModeView => mode !== undefined)
      : [],
    ...(defaultModeId === undefined ? {} : { defaultModeId }),
    ...(iconSvg === undefined ? {} : { iconSvg }),
  }
}

/**
 * Parse the Host's status projection.
 *
 * @param value - wire value (`GET /aaid/status`, or an SSE payload).
 * @returns the projection, or undefined when the value is not one.
 */
export function parseStatus(value: unknown): AaidStatusView | undefined {
  if (!isRecord(value)) return undefined
  const connected = booleanField(value, 'connected')
  if (connected === undefined) return undefined
  const agents = Array.isArray(value['agents'])
    ? value['agents'].map(parseAgent).filter((agent): agent is AaidAgentView => agent !== undefined)
    : []
  const daemonVersion = stringField(value, 'daemonVersion')
  const error = stringField(value, 'error')
  const refreshedAt = numberField(value, 'refreshedAt')
  return {
    connected,
    daemonUrl: rawStringField(value, 'daemonUrl') ?? '',
    ...(daemonVersion === undefined ? {} : { daemonVersion }),
    ...(error === undefined ? {} : { error }),
    agents,
    diagnostics: Array.isArray(value['diagnostics'])
      ? value['diagnostics'].filter((line): line is string => typeof line === 'string')
      : [],
    ...(refreshedAt === undefined ? {} : { refreshedAt }),
  }
}

/** The three external-turn states a session projection may carry. */
const SESSION_STATES = ['idle', 'running', 'error'] as const

/**
 * Narrow a wire turn state.
 *
 * @param value - wire value.
 * @returns the state; unknown values read as `idle`.
 */
function sessionState(value: unknown): AaidSessionView['status'] {
  return SESSION_STATES.find(state => state === value) ?? 'idle'
}

/**
 * Read the live agent binding of one Session.
 *
 * @param value - wire value.
 * @returns the binding, or undefined when the Session has not opened an agent.
 */
function parseBinding(value: unknown): AaidSessionView['binding'] {
  if (!isRecord(value)) return undefined
  const provider = stringField(value, 'provider')
  const agentKind = stringField(value, 'agentKind')
  const model = stringField(value, 'model')
  if (provider === undefined || agentKind === undefined || model === undefined) return undefined
  const paseoAgentId = stringField(value, 'paseoAgentId')
  const modeId = rawStringField(value, 'modeId')
  const thinkingOptionId = rawStringField(value, 'thinkingOptionId')
  return {
    provider,
    agentKind,
    model,
    ...(paseoAgentId === undefined ? {} : { paseoAgentId }),
    ...(modeId === undefined ? {} : { modeId }),
    ...(thinkingOptionId === undefined ? {} : { thinkingOptionId }),
  }
}

/**
 * Parse one Session projection.
 *
 * @param value - wire value (`GET /aaid/session`, or an SSE payload).
 * @returns the projection, or undefined when the value is not one.
 */
export function parseSession(value: unknown): AaidSessionView | undefined {
  if (!isRecord(value)) return undefined
  const sessionId = stringField(value, 'sessionId')
  const aaid = booleanField(value, 'aaid')
  if (sessionId === undefined || aaid === undefined) return undefined
  const binding = parseBinding(value['binding'])
  const error = stringField(value, 'error')
  return {
    sessionId,
    aaid,
    ...(binding === undefined ? {} : { binding }),
    status: sessionState(value['status']),
    ...(error === undefined ? {} : { error }),
    pendingToolCalls: numberField(value, 'pendingToolCalls') ?? 0,
  }
}

/**
 * Fetch the current status projection.
 *
 * @returns the projection, or undefined when the route is missing or unparsable.
 */
export async function requestStatus(): Promise<AaidStatusView | undefined> {
  try {
    const response = await fetch(STATUS_ROUTE, { headers: { accept: 'application/json' } })
    if (!response.ok) return undefined
    return parseStatus(await readJson(response))
  } catch {
    return undefined
  }
}

/** One session lookup result: a live projection, proven-not-AAID, or a transient failure. */
export type AaidSessionLookup = AaidSessionView | 'absent' | undefined

/**
 * Fetch one Session projection.
 *
 * `absent` is a positive answer (the Host says this Session is not AAID) and is
 * cached by the caller; `undefined` is transient and worth retrying.
 *
 * @param sessionId - DSH Session identity.
 * @returns the lookup result.
 */
export async function requestSession(sessionId: string): Promise<AaidSessionLookup> {
  try {
    const query = new URLSearchParams({ sessionId })
    const response = await fetch(`${SESSION_ROUTE}?${query.toString()}`, { headers: { accept: 'application/json' } })
    if (response.status === 404) return 'absent'
    if (!response.ok) return undefined
    return parseSession(await readJson(response))
  } catch {
    return undefined
  }
}

/**
 * Send one command to the Host.
 *
 * @param action - the command to run.
 * @param body - extra fields the command reads (`sessionId`, `modeId`).
 * @returns the Host's outcome; transport failures become `{ok:false}` so callers
 * have one shape to handle.
 */
export async function requestAction(
  action: AaidAction,
  body: Readonly<Record<string, unknown>> = {},
): Promise<AaidActionResult> {
  try {
    const response = await fetch(ACTION_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action, ...body }),
    })
    const parsed = await readJson(response)
    if (!isRecord(parsed)) return { ok: false, error: `HTTP ${response.status}` }
    const code = stringField(parsed, 'code')
    const error = stringField(parsed, 'error')
    const value = parsed['value']
    return {
      ok: parsed['ok'] === true,
      ...(code === undefined ? {} : { code }),
      ...(error === undefined ? {} : { error }),
      ...(value === undefined ? {} : { value }),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
