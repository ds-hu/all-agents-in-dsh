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
import type {
  AaidBackgroundItemView,
  AaidCommandView,
  AaidFeatureOptionView,
  AaidFeatureValueView,
  AaidPendingOptionView,
  AaidPendingQuestionView,
  AaidPendingView,
  AaidQueueItemView,
  AaidSessionControlView,
  AaidSubagentView,
  AaidTurnBoundaryView,
  AaidTurnMetricView,
  AaidUsageView,
} from '../shared/control.js'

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
/** Read an array field, or an empty array when the field is not a list. */
function arrayOf<T>(value: unknown, each: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return []
  const rows: T[] = []
  for (const entry of value) {
    const parsed = each(entry)
    if (parsed !== undefined) rows.push(parsed)
  }
  return rows
}

/** Read one feature option. */
function parseFeatureOption(value: unknown): AaidFeatureOptionView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const label = stringField(value, 'label')
  if (id === undefined || label === undefined) return undefined
  const description = stringField(value, 'description')
  return { id, label, ...(description === undefined ? {} : { description }) }
}

/**
 * Read one provider feature control.
 *
 * A control whose value is neither a boolean nor a string is skipped rather than
 * coerced: a chip that renders an unknown state as "off" would let the person tap
 * it and silently write the opposite of what the agent has.
 */
function parseFeature(value: unknown): AaidFeatureValueView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const label = stringField(value, 'label')
  const kind = value['kind']
  const raw = value['value']
  if (id === undefined || label === undefined) return undefined
  if (kind !== 'toggle' && kind !== 'select') return undefined
  if (typeof raw !== 'boolean' && typeof raw !== 'string' && raw !== null) return undefined
  const description = stringField(value, 'description')
  const tooltip = stringField(value, 'tooltip')
  const icon = stringField(value, 'icon')
  const options = kind === 'select' ? arrayOf(value['options'], parseFeatureOption) : undefined
  return {
    id,
    kind,
    label,
    value: raw,
    ...(description === undefined ? {} : { description }),
    ...(tooltip === undefined ? {} : { tooltip }),
    ...(icon === undefined ? {} : { icon }),
    ...(options === undefined ? {} : { options }),
  }
}

/** Read one agent command or skill. */
function parseCommand(value: unknown): AaidCommandView | undefined {
  if (!isRecord(value)) return undefined
  const name = stringField(value, 'name')
  if (name === undefined) return undefined
  const kind = value['kind'] === 'skill' ? 'skill' : 'command'
  return {
    name,
    description: stringField(value, 'description') ?? '',
    argumentHint: stringField(value, 'argumentHint') ?? '',
    kind,
  }
}

/** Read one queued prompt. */
function parseQueueItem(value: unknown): AaidQueueItemView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  if (id === undefined) return undefined
  const sender = value['sender']
  const state = value['state']
  const senderLabel = stringField(value, 'senderLabel')
  return {
    id,
    seq: numberField(value, 'seq') ?? 0,
    text: rawStringField(value, 'text') ?? '',
    sender: sender === 'user' || sender === 'agent' || sender === 'notification' ? sender : 'other',
    held: value['held'] === true,
    state: state === 'dispatching' ? 'dispatching' : 'queued',
    ...(senderLabel === undefined ? {} : { senderLabel }),
  }
}

/** Read one provider sub-agent row. */
function parseSubagent(value: unknown): AaidSubagentView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  if (id === undefined) return undefined
  const status = value['status']
  const title = stringField(value, 'title')
  const description = stringField(value, 'description')
  const subtitle = stringField(value, 'subtitle')
  const parentId = stringField(value, 'parentId')
  const toolCallId = stringField(value, 'toolCallId')
  return {
    id,
    status: status === 'completed' || status === 'failed' || status === 'canceled' ? status : 'running',
    createdAt: numberField(value, 'createdAt') ?? 0,
    updatedAt: numberField(value, 'updatedAt') ?? 0,
    hidden: value['hidden'] === true,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(parentId === undefined ? {} : { parentId }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
  }
}

/** Read one background task. */
function parseBackground(value: unknown): AaidBackgroundItemView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const title = stringField(value, 'title')
  if (id === undefined || title === undefined) return undefined
  const description = stringField(value, 'description')
  const status = stringField(value, 'status')
  return {
    id,
    title,
    ...(description === undefined ? {} : { description }),
    ...(status === undefined ? {} : { status }),
  }
}

/** Read one usage block. */
function parseUsage(value: unknown): AaidUsageView | undefined {
  if (!isRecord(value)) return undefined
  const usage: AaidUsageView = {
    ...(numberField(value, 'inputTokens') === undefined ? {} : { inputTokens: numberField(value, 'inputTokens') }),
    ...(numberField(value, 'cachedInputTokens') === undefined ? {} : { cachedInputTokens: numberField(value, 'cachedInputTokens') }),
    ...(numberField(value, 'outputTokens') === undefined ? {} : { outputTokens: numberField(value, 'outputTokens') }),
    ...(numberField(value, 'totalCostUsd') === undefined ? {} : { totalCostUsd: numberField(value, 'totalCostUsd') }),
    ...(numberField(value, 'contextWindowMaxTokens') === undefined ? {} : { contextWindowMaxTokens: numberField(value, 'contextWindowMaxTokens') }),
    ...(numberField(value, 'contextWindowUsedTokens') === undefined ? {} : { contextWindowUsedTokens: numberField(value, 'contextWindowUsedTokens') }),
  }
  return Object.keys(usage).length === 0 ? undefined : usage
}

/** Read one turn metric row. */
function parseMetric(value: unknown): AaidTurnMetricView | undefined {
  if (!isRecord(value)) return undefined
  const label = stringField(value, 'label')
  const text = stringField(value, 'value')
  if (label === undefined || text === undefined) return undefined
  const tone = value['tone']
  return {
    label,
    value: text,
    ...(tone === 'ok' || tone === 'warning' || tone === 'danger' || tone === 'default' ? { tone } : {}),
  }
}

/** Read one turn boundary. */
function parseTurnBoundary(value: unknown): AaidTurnBoundaryView | undefined {
  if (!isRecord(value)) return undefined
  const turn = numberField(value, 'turn')
  const messageId = stringField(value, 'messageId')
  if (turn === undefined || messageId === undefined) return undefined
  return { turn, messageId }
}

/** Read one pending option. */
function parsePendingOption(value: unknown): AaidPendingOptionView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const label = stringField(value, 'label')
  if (id === undefined || label === undefined) return undefined
  const description = stringField(value, 'description')
  const tone = value['tone']
  return {
    id,
    label,
    ...(description === undefined ? {} : { description }),
    tone: tone === 'allow' || tone === 'deny' || tone === 'always' ? tone : 'neutral',
  }
}

/** Read one pending question. */
function parsePendingQuestion(value: unknown): AaidPendingQuestionView | undefined {
  if (!isRecord(value)) return undefined
  const id = stringField(value, 'id')
  const question = stringField(value, 'question')
  if (id === undefined || question === undefined) return undefined
  const header = stringField(value, 'header')
  const detail = stringField(value, 'detail')
  return {
    id,
    question,
    ...(header === undefined ? {} : { header }),
    ...(detail === undefined ? {} : { detail }),
    ...(value['multiSelect'] === true ? { multiSelect: true } : {}),
    optionIds: arrayOf(value['optionIds'], entry => (typeof entry === 'string' ? entry : undefined)),
  }
}

/**
 * Read the interaction the agent is blocked on.
 *
 * A pending view with no usable option is dropped: the card would render a
 * permission request the person cannot answer, and the Host's fallback card is
 * the honest thing to show instead.
 */
function parsePending(value: unknown): AaidPendingView | null {
  if (!isRecord(value)) return null
  const requestId = stringField(value, 'requestId')
  const title = stringField(value, 'title')
  if (requestId === undefined || title === undefined) return null
  const options = arrayOf(value['options'], parsePendingOption)
  if (options.length === 0) return null
  const kind = value['kind']
  const description = stringField(value, 'description')
  const detail = stringField(value, 'detail')
  const planMarkdown = stringField(value, 'planMarkdown')
  const toolName = stringField(value, 'toolName')
  const warning = value['warning']
  const subject = value['subject']
  const questions = value['questions']
  return {
    requestId,
    kind: kind === 'plan' || kind === 'question' || kind === 'mode' || kind === 'other' ? kind : 'tool',
    title,
    options,
    ...(description === undefined ? {} : { description }),
    ...(detail === undefined ? {} : { detail }),
    ...(planMarkdown === undefined ? {} : { planMarkdown }),
    ...(toolName === undefined ? {} : { toolName }),
    ...(isRecord(warning)
      ? {
        warning: {
          label: stringField(warning, 'label') ?? '',
          title: stringField(warning, 'title') ?? '',
          detail: stringField(warning, 'detail') ?? '',
        },
      }
      : {}),
    ...(isRecord(subject) && stringField(subject, 'name') !== undefined
      ? {
        subject: {
          name: stringField(subject, 'name') ?? '',
          ...(stringField(subject, 'icon') === undefined ? {} : { icon: stringField(subject, 'icon') ?? '' }),
        },
      }
      : {}),
    ...(Array.isArray(questions) ? { questions: arrayOf(questions, parsePendingQuestion) } : {}),
  }
}

/**
 * Read one Session's control projection.
 *
 * Fields the composer cannot work without (`started`, `currentModel`) decide
 * whether the projection is usable at all; everything else defaults to the
 * empty/neutral value, so a Host that starts sending a field later does not need
 * a client change, and a field the Host drops cannot crash a seat.
 *
 * @param value - wire value.
 * @returns the projection, or undefined when the value is not a control view.
 */
export function parseControl(value: unknown): AaidSessionControlView | undefined {
  if (!isRecord(value)) return undefined
  const started = booleanField(value, 'started')
  const currentModel = rawStringField(value, 'currentModel')
  if (started === undefined || currentModel === undefined) return undefined
  const thinkingOptionId = rawStringField(value, 'currentThinkingOptionId')
  const modeId = rawStringField(value, 'currentModeId')
  const commandsError = stringField(value, 'commandsError')
  const usage = parseUsage(value['usage'])
  const error = stringField(value, 'error')
  const pending = parsePending(value['pending'])
  const status = value['commandsStatus']
  return {
    started,
    currentModel,
    ...(thinkingOptionId === undefined ? {} : { currentThinkingOptionId: thinkingOptionId }),
    ...(modeId === undefined ? {} : { currentModeId: modeId }),
    features: arrayOf(value['features'], parseFeature),
    thinkingOptions: arrayOf(value['thinkingOptions'], parseThinkingOption),
    commands: arrayOf(value['commands'], parseCommand),
    commandsStatus:
      status === 'loading' || status === 'ready' || status === 'error' ? status : 'idle',
    ...(commandsError === undefined ? {} : { commandsError }),
    queue: arrayOf(value['queue'], parseQueueItem),
    queueHeld: value['queueHeld'] === true,
    subagents: arrayOf(value['subagents'], parseSubagent),
    background: arrayOf(value['background'], parseBackground),
    ...(usage === undefined ? {} : { usage }),
    metrics: arrayOf(value['metrics'], parseMetric),
    ...(Array.isArray(value['turnBoundaries'])
      ? { turnBoundaries: arrayOf(value['turnBoundaries'], parseTurnBoundary) }
      : {}),
    pending,
    canRewind: value['canRewind'] === true,
    canFork: value['canFork'] === true,
    ...(error === undefined ? {} : { error }),
  }
}

export function parseSession(value: unknown): AaidSessionView | undefined {
  if (!isRecord(value)) return undefined
  const sessionId = stringField(value, 'sessionId')
  const aaid = booleanField(value, 'aaid')
  if (sessionId === undefined || aaid === undefined) return undefined
  const binding = parseBinding(value['binding'])
  const error = stringField(value, 'error')
  // Every native seat reads this: without it the composer shows the AAID branch
  // but has no model, mode, queue or pending card to draw.
  const control = parseControl(value['control'])
  return {
    sessionId,
    aaid,
    ...(binding === undefined ? {} : { binding }),
    status: sessionState(value['status']),
    ...(error === undefined ? {} : { error }),
    pendingToolCalls: numberField(value, 'pendingToolCalls') ?? 0,
    ...(control === undefined ? {} : { control }),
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
