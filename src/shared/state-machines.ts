/**
 * Explicit state machines for the rewritten AAID plugin.
 *
 * Every cross-cutting lifecycle — Paseo connection, Session binding, one
 * external turn, one pending interaction — is a discriminated union plus a
 * pure transition function, so overlapping booleans can never disagree.
 * Transitions never throw: an illegal (state, event) pair returns
 * `{ ok: false, code: 'ILLEGAL_TRANSITION' }` and callers handle it.
 *
 * The `*_TRANSITIONS` tables are exported so tests can assert the full
 * state × event matrix exhaustively instead of sampling.
 *
 * @module all-agents-in-dsh/shared/state-machines
 */

/** Result of one transition attempt; failures carry a stable code. */
export type TransitionResult<S> =
  | { readonly ok: true; readonly state: S }
  | { readonly ok: false; readonly code: 'ILLEGAL_TRANSITION' }

/** Shared failure value; frozen inside {@link TransitionResult} at call sites via `illegal()`. */
const ILLEGAL: TransitionResult<never> = { ok: false, code: 'ILLEGAL_TRANSITION' }

function illegal(): TransitionResult<never> {
  return ILLEGAL
}

/** True when the value lies in the given state list (runtime guard for stored state). */
function isIn(value: unknown, list: readonly string[]): boolean {
  return typeof value === 'string' && list.includes(value)
}

/** Ordered `from –event→ to` strings for one table (`'*'` is a wildcard row). */
export type TransitionTable = Readonly<Record<string, Readonly<Record<string, string>>>>

/** The union of states a transition lands in for `(state, event)` in a table. */
export function lookupTransition(table: TransitionTable, state: string, event: string): string | undefined {
  return table[state]?.[event] ?? table['*']?.[event]
}

/** Assert every target of a table is a known state (used by tests, cheap at runtime). */
export function tableTargetsValid(table: TransitionTable, states: readonly string[]): boolean {
  for (const row of Object.values(table)) {
    for (const target of Object.values(row)) {
      if (!states.includes(target)) return false
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// Connection to the Paseo daemon.
// ---------------------------------------------------------------------------

/** Lifecycle of the Host's connection to one Paseo daemon. */
export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'failed'

/** Events that drive {@link ConnectionState}. */
export type ConnectionEvent =
  | 'connect-requested'
  | 'connect-succeeded'
  | 'connect-failed'
  | 'disconnect-requested'
  | 'disconnected'
  | 'lost'
  | 'retry'
  | 'reset'

/** Every connection state, in lifecycle order. */
export const CONNECTION_STATES: readonly ConnectionState[] = [
  'disconnected', 'connecting', 'connected', 'reconnecting', 'failed',
]

/** Every connection event. */
export const CONNECTION_EVENTS: readonly ConnectionEvent[] = [
  'connect-requested', 'connect-succeeded', 'connect-failed', 'disconnect-requested',
  'disconnected', 'lost', 'retry', 'reset',
]

/** Legal connection transitions; no `*` row — every source is spelled out. */
export const CONNECTION_TRANSITIONS: TransitionTable = {
  disconnected: { 'connect-requested': 'connecting', reset: 'disconnected' },
  connecting: {
    'connect-succeeded': 'connected',
    'connect-failed': 'failed',
    'disconnect-requested': 'disconnected',
    disconnected: 'disconnected',
    lost: 'disconnected',
  },
  connected: {
    lost: 'reconnecting',
    'disconnect-requested': 'disconnected',
    disconnected: 'disconnected',
  },
  reconnecting: {
    'connect-succeeded': 'connected',
    'connect-failed': 'failed',
    'disconnect-requested': 'disconnected',
    disconnected: 'disconnected',
    lost: 'reconnecting',
  },
  failed: {
    retry: 'connecting',
    'connect-requested': 'connecting',
    reset: 'disconnected',
    disconnected: 'disconnected',
  },
}

/** Initial connection state. */
export function initialConnectionState(): ConnectionState {
  return 'disconnected'
}

/** Pure connection transition. */
export function connectionEvent(state: ConnectionState, event: ConnectionEvent): TransitionResult<ConnectionState> {
  const next = lookupTransition(CONNECTION_TRANSITIONS, state, event) as ConnectionState | undefined
  return next === undefined ? illegal() : { ok: true, state: next }
}

/** Whether an RPC may be issued in this state (`connected` is the only callable state). */
export function canCall(state: ConnectionState): boolean {
  return state === 'connected'
}

// ---------------------------------------------------------------------------
// Session binding: DSH Session <-> one external (Paseo) agent.
// ---------------------------------------------------------------------------

/** Lifecycle of one Session's binding to an external agent. */
export type SessionBindingState = 'unbound' | 'creating' | 'bound' | 'detached' | 'failed'

/** Events that drive {@link SessionBindingState}. */
export type SessionBindingEvent =
  | 'create-requested'
  | 'create-succeeded'
  | 'create-failed'
  | 'attach-requested'
  | 'attach-succeeded'
  | 'attach-failed'
  | 'detach-requested'
  | 'detached'
  | 'reset'

/** Every binding state. */
export const SESSION_BINDING_STATES: readonly SessionBindingState[] = [
  'unbound', 'creating', 'bound', 'detached', 'failed',
]

/** Every binding event. */
export const SESSION_BINDING_EVENTS: readonly SessionBindingEvent[] = [
  'create-requested', 'create-succeeded', 'create-failed', 'attach-requested',
  'attach-succeeded', 'attach-failed', 'detach-requested', 'detached', 'reset',
]

/** Legal binding transitions. `detached` is not terminal: re-attach is first-class. */
export const SESSION_BINDING_TRANSITIONS: TransitionTable = {
  unbound: { 'create-requested': 'creating', 'attach-requested': 'creating', reset: 'unbound' },
  creating: {
    'create-succeeded': 'bound',
    'attach-succeeded': 'bound',
    'create-failed': 'failed',
    'attach-failed': 'failed',
    'detach-requested': 'detached',
    detached: 'detached',
  },
  bound: { 'detach-requested': 'detached', detached: 'detached', reset: 'unbound' },
  detached: {
    'attach-requested': 'creating',
    'detach-requested': 'detached',
    detached: 'detached',
    reset: 'unbound',
  },
  failed: {
    'create-requested': 'creating',
    'attach-requested': 'creating',
    reset: 'unbound',
  },
}

/** Initial binding state for a Session the Host has never resolved. */
export function initialSessionBindingState(): SessionBindingState {
  return 'unbound'
}

/** Pure binding transition. */
export function sessionBindingEvent(
  state: SessionBindingState,
  event: SessionBindingEvent,
): TransitionResult<SessionBindingState> {
  const next = lookupTransition(SESSION_BINDING_TRANSITIONS, state, event) as SessionBindingState | undefined
  return next === undefined ? illegal() : { ok: true, state: next }
}

/** Whether the Session currently owns a live external agent. */
export function isBound(state: SessionBindingState): boolean {
  return state === 'bound'
}

// ---------------------------------------------------------------------------
// One external turn.
// ---------------------------------------------------------------------------

/** Lifecycle of one external-agent turn as the Host drives it. */
export type TurnState =
  | 'idle'
  | 'opening'
  | 'sending'
  | 'streaming'
  | 'awaiting-tools'
  | 'settling'
  | 'completed'
  | 'aborted'
  | 'failed'

/** Events that drive {@link TurnState}. */
export type TurnEvent =
  | 'opened'
  | 'sent'
  | 'stream-started'
  | 'tool-wait'
  | 'tool-done'
  | 'stream-ended'
  | 'completed'
  | 'abort-requested'
  | 'error'
  | 'reset'

/** Every turn state, in lifecycle order. */
export const TURN_STATES: readonly TurnState[] = [
  'idle', 'opening', 'sending', 'streaming', 'awaiting-tools', 'settling', 'completed', 'aborted', 'failed',
]

/** Every turn event. */
export const TURN_EVENTS: readonly TurnEvent[] = [
  'opened', 'sent', 'stream-started', 'tool-wait', 'tool-done',
  'stream-ended', 'completed', 'abort-requested', 'error', 'reset',
]

/** Turn states that are doing work (abort/error are legal from all of these). */
export const TURN_ACTIVE_STATES: readonly TurnState[] = [
  'opening', 'sending', 'streaming', 'awaiting-tools', 'settling',
]

/** Terminal turn states; only `reset` leaves them (back to `idle` for the next turn). */
export const TURN_TERMINAL_STATES: readonly TurnState[] = ['completed', 'aborted', 'failed']

/**
 * Legal turn transitions. The interrupt edges —
 * `abort-requested → aborted` and `error → failed` — are spelled out for
 * every *active* state (a wildcard row would wrongly abort a terminal
 * turn); only terminal states accept `reset`. `streaming → idle` is
 * deliberately absent: a turn settles before it ends, never skips it.
 */
export const TURN_TRANSITIONS: TransitionTable = {
  idle: { opened: 'opening', reset: 'idle' },
  opening: {
    sent: 'sending',
    'abort-requested': 'aborted', error: 'failed',
  },
  sending: {
    'stream-started': 'streaming',
    'abort-requested': 'aborted', error: 'failed',
  },
  streaming: {
    'tool-wait': 'awaiting-tools',
    'stream-ended': 'settling',
    'completed': 'settling',
    'abort-requested': 'aborted', error: 'failed',
  },
  'awaiting-tools': {
    'tool-done': 'streaming',
    'abort-requested': 'aborted', error: 'failed',
  },
  settling: {
    completed: 'completed',
    'abort-requested': 'aborted', error: 'failed',
  },
  completed: { reset: 'idle' },
  aborted: { reset: 'idle' },
  failed: { reset: 'idle' },
}

/** Initial turn state. */
export function initialTurnState(): TurnState {
  return 'idle'
}

/** Pure turn transition. */
export function turnEvent(state: TurnState, event: TurnEvent): TransitionResult<TurnState> {
  const next = lookupTransition(TURN_TRANSITIONS, state, event) as TurnState | undefined
  return next === undefined ? illegal() : { ok: true, state: next }
}

/** Whether the turn is still doing work. */
export function isTurnActive(state: TurnState): boolean {
  return TURN_ACTIVE_STATES.includes(state)
}

/** Whether the turn has reached a terminal state. */
export function isTurnTerminal(state: TurnState): boolean {
  return TURN_TERMINAL_STATES.includes(state)
}

// ---------------------------------------------------------------------------
// One pending interaction (permission / plan / question / mode).
// ---------------------------------------------------------------------------

/** Lifecycle of one agent-initiated interaction waiting for the user. */
export type InteractionState = 'none' | 'queued' | 'showing' | 'answered' | 'cancelled' | 'expired'

/** Events that drive {@link InteractionState}. */
export type InteractionEvent = 'raised' | 'shown' | 'answered' | 'cancelled' | 'expired' | 'reset'

/** Every interaction state. */
export const INTERACTION_STATES: readonly InteractionState[] = [
  'none', 'queued', 'showing', 'answered', 'cancelled', 'expired',
]

/** Every interaction event. */
export const INTERACTION_EVENTS: readonly InteractionEvent[] = [
  'raised', 'shown', 'answered', 'cancelled', 'expired', 'reset',
]

/** Legal interaction transitions. Resolving twice is illegal: terminal states accept only `reset`. */
export const INTERACTION_TRANSITIONS: TransitionTable = {
  none: { raised: 'queued', reset: 'none' },
  queued: { shown: 'showing', cancelled: 'cancelled', expired: 'expired', reset: 'none' },
  showing: { answered: 'answered', cancelled: 'cancelled', expired: 'expired', reset: 'none' },
  answered: { reset: 'none' },
  cancelled: { reset: 'none' },
  expired: { reset: 'none' },
}

/** Initial interaction state. */
export function initialInteractionState(): InteractionState {
  return 'none'
}

/** Pure interaction transition. */
export function interactionEvent(state: InteractionState, event: InteractionEvent): TransitionResult<InteractionState> {
  const next = lookupTransition(INTERACTION_TRANSITIONS, state, event) as InteractionState | undefined
  return next === undefined ? illegal() : { ok: true, state: next }
}

/** Whether an interaction is live (queued to be shown, or currently shown). */
export function isInteractionLive(state: InteractionState): boolean {
  return state === 'queued' || state === 'showing'
}

// ---------------------------------------------------------------------------
// Preset verdict: is this Session ours?
// ---------------------------------------------------------------------------

/** Verdict on a Session's `agentPreset` projection. */
export type PresetVerdict = 'aaid' | 'other' | 'unknown'

/** The AAID preset id is {@link PRESET_ID} in `ids.ts` (`'aaid'`); compared literally here to keep this module dependency-free. */
const AAID_PRESET = 'aaid'

/**
 * Pure preset verdict from the native `agentPreset` projection.
 *
 * `'aaid'` → this Session is ours. Any other non-empty string → a native
 * or custom preset (`'other'`): never claim it. `undefined`, `''` and
 * whitespace-only mean the projection has not resolved yet (`'unknown'`):
 * callers must fail open (render nothing, fetch nothing) until it does.
 */
export function presetVerdict(agentPreset: string | undefined): PresetVerdict {
  if (agentPreset === undefined || agentPreset.trim() === '') return 'unknown'
  return agentPreset === AAID_PRESET ? 'aaid' : 'other'
}

/** Whether a verdict means "ours". */
export function isAaidPreset(verdict: PresetVerdict): boolean {
  return verdict === 'aaid'
}

/** Runtime guards so persisted state can be validated without casts. */
export const isConnectionState = (value: unknown): value is ConnectionState => isIn(value, CONNECTION_STATES)
export const isSessionBindingState = (value: unknown): value is SessionBindingState => isIn(value, SESSION_BINDING_STATES)
export const isTurnState = (value: unknown): value is TurnState => isIn(value, TURN_STATES)
export const isInteractionState = (value: unknown): value is InteractionState => isIn(value, INTERACTION_STATES)
export const isPresetVerdict = (value: unknown): value is PresetVerdict => value === 'aaid' || value === 'other' || value === 'unknown'
