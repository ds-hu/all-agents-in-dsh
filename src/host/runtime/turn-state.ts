/**
 * Pure delivery record & turn state machine for `TurnDriver`.
 *
 * Isolates every transition rule (preparing → awaiting_receipt → running /
 * queued / awaiting_reply / chaining / canceling / unverified → settled /
 * error) so tests can exhaustively assert state × event behavior without I/O.
 *
 * Message bodies are NEVER stored in delivery records — only operation ids,
 * source message ids, behavior, receipt metadata, and identity generation.
 *
 * @module all-agents-in-dsh/host/runtime/turn-state
 */

import type { TurnState } from '../../shared/state-machines.js'
import type { EmbeddedSendReceipt } from '../paseo/engine-contract.js'

/** Detailed internal delivery/turn lifecycle phase owned by one driver. */
export type TurnPhase =
  | 'idle'
  | 'preparing'
  | 'awaiting_receipt'
  | 'running'
  | 'queued'
  | 'awaiting_reply'
  | 'chaining'
  | 'canceling'
  | 'unverified'
  | 'settled'
  | 'error'

/** Persisted/compact delivery status (contains no message body). */
export type DeliveryStatus =
  | 'intent'
  | 'queued'
  | 'steered'
  | 'turn_started'
  | 'out_of_band'
  | 'settled'
  | 'unverified'
  | 'failed'
  | 'canceled'

/** Compact delivery record linked to one external submission (zero message text). */
export interface DeliveryRecord {
  readonly operationId: string
  readonly sourceMessageIds: readonly string[]
  readonly behavior: 'queue' | 'steer' | 'interrupt'
  readonly deliveryStatus: DeliveryStatus
  readonly bindingGeneration: number
  readonly agentId: string
  readonly receiptId?: string
  readonly createdAt: number
}

/** Explicit side-effect intents returned by {@link transitionTurn}. */
export type TurnAction =
  | { readonly type: 'record_delivery'; readonly status: DeliveryStatus; readonly receiptId?: string }
  | { readonly type: 'subscribe' }
  | { readonly type: 'submit' }
  | { readonly type: 'buffer_early_frame' }
  | { readonly type: 'flush_early_frames' }
  | { readonly type: 'project_frame' }
  | { readonly type: 'pause_idle_timer' }
  | { readonly type: 'resume_idle_timer' }
  | { readonly type: 'request_cancel_once' }
  | { readonly type: 'verify_core'; readonly reason: string }
  | { readonly type: 'settle_segment'; readonly turnId?: string }
  | { readonly type: 'settle_turn'; readonly turnId?: string }
  | { readonly type: 'cancel_turn'; readonly reason: string }
  | { readonly type: 'fail_turn'; readonly reason: string }
  | { readonly type: 'cleanup' }
  | { readonly type: 'ignore'; readonly reason: string }

/** Immutable snapshot of one turn machine's control state. */
export interface TurnMachineState {
  readonly phase: TurnPhase
  readonly bindingGeneration: number
  readonly agentId: string
  readonly activeTurnId: string | undefined
  readonly settledTurnIds: ReadonlySet<string>
  readonly pendingPermissions: number
  readonly cancelRequested: boolean
  readonly earlyFrameCount: number
  readonly ignoredFrameCount: number
  readonly unverifiedReason: string | undefined
}

/** Every event fed into {@link transitionTurn}. */
export type TurnMachineEvent =
  | { readonly type: 'claim'; readonly bindingGeneration: number; readonly agentId: string }
  | { readonly type: 'subscription_ready' }
  | { readonly type: 'subscription_failed'; readonly reason: string }
  | {
      readonly type: 'receipt'
      readonly status: EmbeddedSendReceipt['deliveryStatus'] | 'started'
      readonly receiptId?: string
    }
  | { readonly type: 'frame_arrived'; readonly bindingGeneration: number; readonly agentId: string }
  | { readonly type: 'turn_started'; readonly turnId?: string }
  | { readonly type: 'permission_requested'; readonly pendingCount: number }
  | { readonly type: 'permission_resolved'; readonly pendingCount: number }
  | {
      readonly type: 'turn_completed'
      readonly bindingGeneration: number
      readonly agentId: string
      readonly turnId?: string
      readonly nextTurnPending: boolean
    }
  | {
      readonly type: 'turn_failed'
      readonly bindingGeneration: number
      readonly agentId: string
      readonly turnId?: string
      readonly reason: string
    }
  | {
      readonly type: 'turn_canceled'
      readonly bindingGeneration: number
      readonly agentId: string
      readonly turnId?: string
      readonly reason: string
      readonly nextTurnPending: boolean
    }
  | { readonly type: 'cancel_requested'; readonly reason: string }
  | { readonly type: 'cancel_unconfirmed'; readonly reason: string }
  | { readonly type: 'stream_disconnected'; readonly receiptKnown: boolean; readonly reason: string }
  | { readonly type: 'idle_timeout'; readonly reason: string }

/** Result of one pure state transition. */
export interface TurnTransitionResult {
  readonly state: TurnMachineState
  readonly actions: readonly TurnAction[]
}

/** Build the scoped dedupe key `(bindingGeneration, agentId, turnId)`. */
export function scopedTurnKey(bindingGeneration: number, agentId: string, turnId: string): string {
  return `${bindingGeneration}\0${agentId}\0${turnId}`
}

/** Normalize a provider turn id; empty or non-string values become `undefined`. */
export function normalizeTurnId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

/** Create the initial idle state for one session drive. */
export function initialTurnMachineState(
  bindingGeneration: number,
  agentId: string,
  settledTurnIds: ReadonlySet<string> = new Set(),
): TurnMachineState {
  return {
    phase: 'idle',
    bindingGeneration,
    agentId,
    activeTurnId: undefined,
    settledTurnIds,
    pendingPermissions: 0,
    cancelRequested: false,
    earlyFrameCount: 0,
    ignoredFrameCount: 0,
    unverifiedReason: undefined,
  }
}

/** Map internal phase onto the wire `TurnState` enum from `shared/state-machines.ts`. */
export function toWireTurnState(phase: TurnPhase): TurnState {
  switch (phase) {
    case 'idle':
    case 'queued':
      return 'idle'
    case 'preparing':
      return 'opening'
    case 'awaiting_receipt':
      return 'sending'
    case 'running':
    case 'chaining':
      return 'streaming'
    case 'awaiting_reply':
      return 'awaiting-tools'
    case 'canceling':
      return 'settling'
    case 'settled':
      return 'completed'
    case 'unverified':
    case 'error':
      return 'failed'
  }
}

function isActivePhase(phase: TurnPhase): boolean {
  return phase === 'preparing'
    || phase === 'awaiting_receipt'
    || phase === 'running'
    || phase === 'awaiting_reply'
    || phase === 'chaining'
    || phase === 'canceling'
}

function isTerminalPhase(phase: TurnPhase): boolean {
  return phase === 'settled' || phase === 'error' || phase === 'unverified' || phase === 'queued'
}

function checkOwnerAndTurn(
  state: TurnMachineState,
  bindingGeneration: number,
  agentId: string,
  rawTurnId: string | undefined,
): 'accept' | 'stale' | 'mismatch' {
  if (bindingGeneration !== state.bindingGeneration || agentId !== state.agentId) return 'stale'
  const turnId = normalizeTurnId(rawTurnId)
  if (turnId === undefined) return 'accept'
  if (state.settledTurnIds.has(scopedTurnKey(bindingGeneration, agentId, turnId))) return 'stale'
  if (state.activeTurnId !== undefined && state.activeTurnId !== turnId) return 'mismatch'
  return 'accept'
}

function withSettled(state: TurnMachineState, turnId: string | undefined): ReadonlySet<string> {
  if (turnId === undefined) return state.settledTurnIds
  const next = new Set(state.settledTurnIds)
  next.add(scopedTurnKey(state.bindingGeneration, state.agentId, turnId))
  return next
}

/**
 * Pure turn/delivery transition function. Never throws and never performs I/O.
 */
export function transitionTurn(state: TurnMachineState, event: TurnMachineEvent): TurnTransitionResult {
  switch (event.type) {
    case 'claim': {
      if (state.phase !== 'idle') {
        return { state, actions: [{ type: 'ignore', reason: `cannot claim from ${state.phase}` }] }
      }
      return {
        state: {
          ...state,
          phase: 'preparing',
          bindingGeneration: event.bindingGeneration,
          agentId: event.agentId,
          activeTurnId: undefined,
          pendingPermissions: 0,
          cancelRequested: false,
          earlyFrameCount: 0,
          unverifiedReason: undefined,
        },
        actions: [{ type: 'record_delivery', status: 'intent' }, { type: 'subscribe' }],
      }
    }
    case 'subscription_ready': {
      if (state.phase !== 'preparing') {
        return { state, actions: [{ type: 'ignore', reason: `unexpected subscription_ready in ${state.phase}` }] }
      }
      return {
        state: { ...state, phase: 'awaiting_receipt' },
        actions: [{ type: 'submit' }],
      }
    }
    case 'subscription_failed': {
      if (!isActivePhase(state.phase)) {
        return { state, actions: [{ type: 'ignore', reason: `unexpected subscription_failed in ${state.phase}` }] }
      }
      return {
        state: { ...state, phase: 'error' },
        actions: [
          { type: 'record_delivery', status: 'failed' },
          { type: 'fail_turn', reason: event.reason },
          { type: 'cleanup' },
        ],
      }
    }
    case 'receipt': {
      if (state.phase !== 'awaiting_receipt') {
        return { state, actions: [{ type: 'ignore', reason: `late/unexpected receipt in ${state.phase}` }] }
      }
      if (event.status === 'queued') {
        return {
          state: { ...state, phase: 'queued' },
          actions: [{ type: 'record_delivery', status: 'queued', ...(event.receiptId === undefined ? {} : { receiptId: event.receiptId }) }, { type: 'cleanup' }],
        }
      }
      if (event.status === 'out_of_band') {
        return {
          state: { ...state, phase: 'settled' },
          actions: [
            { type: 'record_delivery', status: 'out_of_band', ...(event.receiptId === undefined ? {} : { receiptId: event.receiptId }) },
            { type: 'flush_early_frames' },
            { type: 'settle_turn' },
            { type: 'cleanup' },
          ],
        }
      }
      const deliveryStatus: DeliveryStatus = event.status === 'steered' ? 'steered' : 'turn_started'
      return {
        state: { ...state, phase: 'running' },
        actions: [
          { type: 'record_delivery', status: deliveryStatus, ...(event.receiptId === undefined ? {} : { receiptId: event.receiptId }) },
          { type: 'flush_early_frames' },
        ],
      }
    }
    case 'frame_arrived': {
      if (event.bindingGeneration !== state.bindingGeneration || event.agentId !== state.agentId) {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: 'stale frame ownership' }],
        }
      }
      if (state.phase === 'awaiting_receipt') {
        return {
          state: { ...state, earlyFrameCount: state.earlyFrameCount + 1 },
          actions: [{ type: 'buffer_early_frame' }],
        }
      }
      if (isTerminalPhase(state.phase) || state.phase === 'idle') {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: `frame after ${state.phase}` }],
        }
      }
      return { state, actions: [{ type: 'project_frame' }] }
    }
    case 'turn_started': {
      if (state.phase === 'awaiting_receipt' || state.phase === 'chaining' || state.phase === 'running' || state.phase === 'awaiting_reply') {
        const nextTurnId = normalizeTurnId(event.turnId) ?? state.activeTurnId
        const nextPhase: TurnPhase = state.phase === 'awaiting_reply' ? 'awaiting_reply' : 'running'
        const actions: TurnAction[] = []
        if (state.phase === 'awaiting_receipt') actions.push({ type: 'flush_early_frames' })
        if (state.phase === 'chaining') actions.push({ type: 'resume_idle_timer' })
        return { state: { ...state, phase: nextPhase, activeTurnId: nextTurnId }, actions }
      }
      return {
        state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
        actions: [{ type: 'ignore', reason: `turn_started ignored in ${state.phase}` }],
      }
    }
    case 'permission_requested': {
      if (state.phase !== 'running' && state.phase !== 'awaiting_reply' && state.phase !== 'chaining') {
        return { state, actions: [{ type: 'ignore', reason: `permission_requested ignored in ${state.phase}` }] }
      }
      const actions: TurnAction[] = []
      if (state.phase !== 'awaiting_reply') actions.push({ type: 'pause_idle_timer' })
      actions.push({ type: 'project_frame' })
      return {
        state: { ...state, phase: 'awaiting_reply', pendingPermissions: Math.max(1, event.pendingCount) },
        actions,
      }
    }
    case 'permission_resolved': {
      if (state.phase !== 'awaiting_reply') {
        return { state, actions: [{ type: 'ignore', reason: `permission_resolved ignored in ${state.phase}` }] }
      }
      const remaining = Math.max(0, event.pendingCount)
      if (remaining > 0) {
        return {
          state: { ...state, pendingPermissions: remaining },
          actions: [{ type: 'project_frame' }],
        }
      }
      return {
        state: { ...state, phase: 'running', pendingPermissions: 0 },
        actions: [{ type: 'resume_idle_timer' }, { type: 'project_frame' }],
      }
    }
    case 'turn_completed': {
      if (isTerminalPhase(state.phase) || state.phase === 'idle') {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: `turn_completed ignored in ${state.phase}` }],
        }
      }
      const ownership = checkOwnerAndTurn(state, event.bindingGeneration, event.agentId, event.turnId)
      if (ownership === 'stale') {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: 'stale/duplicate turn_completed' }],
        }
      }
      if (ownership === 'mismatch') {
        return {
          state: { ...state, phase: 'unverified', unverifiedReason: '交付状态待核对' },
          actions: [{ type: 'verify_core', reason: '交付状态待核对' }],
        }
      }
      const settledId = normalizeTurnId(event.turnId) ?? state.activeTurnId
      const settledTurnIds = withSettled(state, settledId)
      if (event.nextTurnPending) {
        return {
          state: {
            ...state,
            phase: 'chaining',
            activeTurnId: undefined,
            settledTurnIds,
            pendingPermissions: 0,
            cancelRequested: false,
          },
          actions: [{ type: 'settle_segment', ...(settledId === undefined ? {} : { turnId: settledId }) }],
        }
      }
      return {
        state: {
          ...state,
          phase: 'settled',
          settledTurnIds,
          pendingPermissions: 0,
        },
        actions: [
          { type: 'record_delivery', status: 'settled' },
          { type: 'settle_turn', ...(settledId === undefined ? {} : { turnId: settledId }) },
          { type: 'cleanup' },
        ],
      }
    }
    case 'turn_failed': {
      if (isTerminalPhase(state.phase) || state.phase === 'idle') {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: `turn_failed ignored in ${state.phase}` }],
        }
      }
      const ownership = checkOwnerAndTurn(state, event.bindingGeneration, event.agentId, event.turnId)
      if (ownership === 'stale') {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: 'stale/duplicate turn_failed' }],
        }
      }
      if (ownership === 'mismatch') {
        return {
          state: { ...state, phase: 'unverified', unverifiedReason: '交付状态待核对' },
          actions: [{ type: 'verify_core', reason: '交付状态待核对' }],
        }
      }
      const failedId = normalizeTurnId(event.turnId) ?? state.activeTurnId
      return {
        state: { ...state, phase: 'error', settledTurnIds: withSettled(state, failedId), pendingPermissions: 0 },
        actions: [
          { type: 'record_delivery', status: 'failed' },
          { type: 'fail_turn', reason: event.reason },
          { type: 'cleanup' },
        ],
      }
    }
    case 'turn_canceled': {
      if (isTerminalPhase(state.phase) || state.phase === 'idle') {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: `turn_canceled ignored in ${state.phase}` }],
        }
      }
      const ownership = checkOwnerAndTurn(state, event.bindingGeneration, event.agentId, event.turnId)
      if (ownership === 'stale') {
        return {
          state: { ...state, ignoredFrameCount: state.ignoredFrameCount + 1 },
          actions: [{ type: 'ignore', reason: 'stale/duplicate turn_canceled' }],
        }
      }
      if (ownership === 'mismatch') {
        return {
          state: { ...state, phase: 'unverified', unverifiedReason: '交付状态待核对' },
          actions: [{ type: 'verify_core', reason: '交付状态待核对' }],
        }
      }
      const canceledId = normalizeTurnId(event.turnId) ?? state.activeTurnId
      const settledTurnIds = withSettled(state, canceledId)
      if (event.nextTurnPending) {
        return {
          state: {
            ...state,
            phase: 'chaining',
            activeTurnId: undefined,
            settledTurnIds,
            pendingPermissions: 0,
            cancelRequested: false,
          },
          actions: [{ type: 'settle_segment', ...(canceledId === undefined ? {} : { turnId: canceledId }) }],
        }
      }
      return {
        state: { ...state, phase: 'settled', settledTurnIds, pendingPermissions: 0 },
        actions: [
          { type: 'record_delivery', status: 'canceled' },
          { type: 'cancel_turn', reason: event.reason },
          { type: 'cleanup' },
        ],
      }
    }
    case 'cancel_requested': {
      if (isTerminalPhase(state.phase) || state.phase === 'idle') {
        return { state, actions: [{ type: 'ignore', reason: `cancel ignored in ${state.phase}` }] }
      }
      if (state.cancelRequested) {
        return { state, actions: [{ type: 'ignore', reason: 'cancel already requested once' }] }
      }
      return {
        state: { ...state, phase: 'canceling', cancelRequested: true },
        actions: [{ type: 'request_cancel_once' }, { type: 'cancel_turn', reason: event.reason }],
      }
    }
    case 'cancel_unconfirmed': {
      if (state.phase !== 'canceling') {
        return { state, actions: [{ type: 'ignore', reason: `cancel_unconfirmed ignored in ${state.phase}` }] }
      }
      return {
        state: { ...state, phase: 'unverified', unverifiedReason: '正在核对' },
        actions: [{ type: 'verify_core', reason: '正在核对' }],
      }
    }
    case 'stream_disconnected': {
      if (!isActivePhase(state.phase)) {
        return { state, actions: [{ type: 'ignore', reason: `stream_disconnected ignored in ${state.phase}` }] }
      }
      if (!event.receiptKnown) {
        return {
          state: { ...state, phase: 'unverified', unverifiedReason: event.reason },
          actions: [{ type: 'verify_core', reason: event.reason }],
        }
      }
      return {
        state: { ...state, phase: 'error' },
        actions: [
          { type: 'record_delivery', status: 'failed' },
          { type: 'fail_turn', reason: event.reason },
          { type: 'cleanup' },
        ],
      }
    }
    case 'idle_timeout': {
      if (state.phase !== 'running' && state.phase !== 'chaining') {
        return { state, actions: [{ type: 'ignore', reason: `idle_timeout ignored in ${state.phase}` }] }
      }
      return {
        state: { ...state, phase: 'canceling', cancelRequested: true },
        actions: [{ type: 'request_cancel_once' }, { type: 'fail_turn', reason: event.reason }, { type: 'cleanup' }],
      }
    }
  }
}
