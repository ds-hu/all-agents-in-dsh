/**
 * Preset-scoped entry for the rewrite: the AAID session listeners that turn
 * the DSH agent loop over to the external (Paseo) agent.
 *
 * This row is mounted only inside the `aaid` preset composition, so its
 * listeners are scope-filtered to AAID agents (any listener kept from an old
 * preset generation simply stops seeing agents after a switch — S2). Every
 * handler still re-checks the preset verdict and fails closed, so a standard
 * session is never touched: no `model/selection`, no drive, no wake (S49).
 *
 * The durable writes these listeners perform themselves are the silent route
 * selection (`aaid`/`default`, matching `model/selection`) and the
 * `user/message` mirror for a plain-text insertion routed mid-turn.
 * `preStep` captures `model.current()` *before* the `agent/pre-step`
 * waterfall runs and throws when nothing is selected (S19), so the selection
 * is bound at `agent/created` and re-asserted on inbox insertion/claim —
 * always before step preparation. It is per-agent and never touches the
 * process-wide default model (S47).
 *
 * This module mounts no tool executor and writes no `turn/*`, `system/message`
 * or `request/*` events. The turn driver behind `drivePreStep` owns every
 * event of a driven turn (S5, S10); the one `user/message` this module writes
 * is the mirror of a plain-text insertion it removed from the live inbox
 * before the native claim could see it.
 *
 * @module all-agents-in-dsh/preset/aaid-listeners
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, InboxTarget, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type { TurnDriveInput } from '../host/aaid-service.js'
import { SILENT_PROVIDER } from '../shared/ids.js'
import { presetVerdict } from '../shared/state-machines.js'
import { classifyMessageSource, messageHasForwardableContent } from '../host/runtime/input.js'

/** Cordis plugin name of this preset row. */
export const name = 'all-agents-in-dsh/preset-v2'

/** Only the Host service is required; every other service is probed fail-open. */
export const inject = ['aaid']

/** Silent model id bound for every AAID agent (paired with {@link SILENT_PROVIDER}). */
const SILENT_MODEL = 'default'

/**
 * Minimum gap between two idle-wake sends for one agent. A wake that cannot
 * make progress (driver delegating, loop erroring) must not spin the status
 * listener into a wake storm.
 */
const WAKE_DEBOUNCE_MS = 250

/**
 * Structural face of the `ctx.aaid` Host service this row needs. The real
 * class stays private to the Host half; a future `closeSession` is picked up
 * opportunistically when present.
 */
interface AaidPresetPort {
  drivePreStep(input: TurnDriveInput): Promise<'driven' | 'delegated'>
  interrupt(sessionId: string): Promise<void>
  closeSession?(sessionId: string): Promise<void>
  syncSubagents?(sessionId: string): Promise<void>
  closeSubagents?(sessionId: string): Promise<void>
  /** True only while a live turn driver owns this Session. */
  isDriving?(sessionId: string): boolean
  /** Route one inserted message into the running external turn. */
  forwardActive?(sessionId: string, message: UserMessage, behavior: 'steer' | 'queue'): Promise<boolean>
  /** Current deployment behavior; absent on older Host rows. */
  activeTurnBehavior?(): 'steer' | 'queue' | 'interrupt'
}

/** Structural face of the optional `agentPresets` registry (verdict probe). */
interface AgentPresetRegistryPort {
  composedPreset(ctx: Context): string | undefined
  presetForSession(session: Agent['session']): string | null
}

/**
 * Resolve the Host service structurally. Absent or shapeless service means
 * "no driver" — every listener then stays out of the way.
 *
 * @param ctx - the preset scope's context.
 * @returns the service port, or `undefined` when unavailable.
 */
function aaidService(ctx: Context): AaidPresetPort | undefined {
  const resolved: unknown = ctx.get('aaid')
  if (typeof resolved !== 'object' || resolved === null) return undefined
  const port = resolved as Partial<AaidPresetPort>
  return typeof port.drivePreStep === 'function' && typeof port.interrupt === 'function'
    ? (port as AaidPresetPort)
    : undefined
}

/**
 * Whether this agent belongs to the AAID preset. The composed preset of the
 * agent's live context is authoritative; the session projection and then the
 * header are fallbacks for a cold or registry-less resolve. Anything that
 * does not resolve to `'aaid'` — including `unknown` — is not ours.
 *
 * @param ctx - the preset scope's context.
 * @param agent - the agent the event is about.
 * @returns true only for an AAID-preset agent.
 */
function isAaidAgent(ctx: Context, agent: Agent): boolean {
  const raw: unknown = ctx.get('agentPresets')
  const registry = (typeof raw === 'object' && raw !== null ? raw : undefined) as AgentPresetRegistryPort | undefined
  const preset = registry?.composedPreset?.(agent.ctx)
    ?? registry?.presetForSession?.(agent.session)
    ?? agent.session.header.agentPreset
  return presetVerdict(preset) === 'aaid'
}

/**
 * Whether one inserted message is a human prompt the running Paseo turn can
 * reproduce, including its attachments.
 *
 * The driver extracts text, images, and files from the same message object,
 * so this gate only rejects injected sources and empty prompts. The native
 * claim path remains the fallback when no driver owns the Session.
 *
 * @param message - the message the inbox just inserted.
 * @returns true when the driver can forward it.
 */
function isForwardableMessage(message: UserMessage): boolean {
  const source = classifyMessageSource(message)
  if (source !== 'user' && source !== 'retry') return false
  return messageHasForwardableContent(message)
}

/**
 * Locate the pending list that currently holds one message. The inserted
 * event carries no target, so the listener captures it before removal and
 * restores to the same boundary on a failed forward.
 *
 * @param agent - the owning agent.
 * @param messageId - id of the inserted message.
 * @returns its pending list, or `undefined` when it was already claimed.
 */
function inboxTargetOf(agent: Agent, messageId: UserMessage['id']): InboxTarget | undefined {
  if (agent.inbox.nextStep.some(message => message.id === messageId)) return 'next-step'
  if (agent.inbox.nextTurn.some(message => message.id === messageId)) return 'next-turn'
  return undefined
}

/**
 * Build a session-scoped `keepNative` key so identical message ids in
 * different sessions can never shadow each other.
 */
function keepNativeKey(sessionId: string, messageId: UserMessage['id']): string {
  return `${sessionId}\0${String(messageId)}`
}

/**
 * Put a message back after a forward failed. The restored id is recorded so
 * the synchronous `inserted` event raised by this append cannot route it a
 * second time; the native claim path owns it from here.
 *
 * @param ctx - the preset scope's context (logging only).
 * @param agent - the owning agent.
 * @param message - the message to restore.
 * @param target - the pending list it came from.
 * @param keepNative - session-scoped keys that must never be routed again.
 */
function restoreInbox(ctx: Context, agent: Agent, message: UserMessage, target: InboxTarget, keepNative: Set<string>): void {
  const sessionId = String(agent.session.id)
  const id = String(message.id)
  const key = keepNativeKey(sessionId, message.id)
  keepNative.add(key)
  try {
    agent.inbox.append(target, message)
  } catch (error) {
    keepNative.delete(key)
    logWarning(ctx, `aaid: could not restore inbox message ${id}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Log a routing warning without assuming the logger is mounted. */
function logWarning(ctx: Context, message: string): void {
  try { const logger = ctx.logger?.('all-agents-in-dsh'); logger?.warn?.(message) } catch { /* diagnostics must not break routing */ }
}

/**
 * Route one live insertion into the running Paseo turn.
 *
 * Ordering is the duplicate guarantee: the message is removed from the DSH
 * inbox *synchronously* before any RPC, so the native claim path can never
 * deliver it; the visible `user/message` row is appended only after the
 * forward succeeds, so a restored message cannot leave a second row behind.
 * The same pipeline carries text, images, and files; `interrupt` cancels the
 * live turn and leaves the message for the next turn instead of forwarding it.
 *
 * @param ctx - the preset scope's context.
 * @param agent - the agent whose inbox changed.
 * @param message - the inserted message.
 * @param keepNative - ids restored after a failure (never routed again).
 */
async function routeInsertedMessage(ctx: Context, agent: Agent, message: UserMessage, keepNative: Set<string>): Promise<void> {
  const sessionId = String(agent.session.id)
  const id = String(message.id)
  if (keepNative.has(keepNativeKey(sessionId, message.id)) || !isAaidAgent(ctx, agent)) return
  const service = aaidService(ctx)
  const isDriving = service?.isDriving?.bind(service)
  const forwardActive = service?.forwardActive?.bind(service)
  if (service === undefined || isDriving === undefined || forwardActive === undefined) return
  if (!isDriving(sessionId)) return
  if (!isForwardableMessage(message)) return
  const behavior = service.activeTurnBehavior?.() ?? 'queue'
  // `interrupt` cancels the live turn and leaves this message pending; the
  // idle-wake path claims it as the first prompt of the next turn, so the
  // caller's text and attachments are never dropped or forwarded twice.
  if (behavior === 'interrupt') {
    try { await service.interrupt(sessionId) } catch (error) {
      logWarning(ctx, `aaid: interrupt before delivering ${id} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return
  }
  const target = inboxTargetOf(agent, message.id)
  if (target === undefined) return
  try {
    if (!agent.inbox.remove(message.id)) return
  } catch (error) {
    logWarning(ctx, `aaid: could not remove inbox message ${id}: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  try {
    const forwarded = await forwardActive(sessionId, message, behavior)
    if (!forwarded) {
      restoreInbox(ctx, agent, message, target, keepNative)
      return
    }
  } catch (error) {
    restoreInbox(ctx, agent, message, target, keepNative)
    logWarning(ctx, `aaid: ${behavior} forward failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  try {
    agent.session.append('user/message', message, { surfaceOp: 'append' })
  } catch (error) {
    // The prompt reached Paseo; only the local mirror failed. Never restore
    // here or the native claim path would append a second visible row.
    logWarning(ctx, `aaid: could not mirror forwarded message ${id}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Bind the silent `aaid`/`default` route for one agent, before any step can
 * prepare. `select` is a no-op when the recorded selection already matches,
 * so re-asserting on every inbox event costs nothing and writes no log spam.
 * Callers gate on {@link isAaidAgent} first — never for another preset.
 *
 * @param agent - the AAID agent to bind.
 */
function ensureSilentModel(agent: Agent): void {
  const current = agent.model.current()
  if (current?.provider === SILENT_PROVIDER && current.model === SILENT_MODEL) return
  agent.model.select({ provider: SILENT_PROVIDER, model: SILENT_MODEL })
}

/**
 * Register the AAID preset listeners on `ctx` and return their disposer.
 *
 * Listeners (all scope-filtered to this preset generation):
 * - `agent/created` (serial): bind the silent route — never drives a turn.
 * - `agent/inbox/inserted`, `agent/inbox/claimed` (emit): re-assert the
 *   silent route before step preparation captures `model.current()`; while a
 *   driver is live, a plain-text insertion is also steered/queued into Paseo
 *   and mirrored once (see `routeInsertedMessage`).
 * - `agent/pre-step` (waterfall, prepended): `drivePreStep`; `'driven'`
 *   answers an empty `enter`, `'delegated'` runs `next()`. Thrown errors
 *   propagate — the loop owns reporting (`agent/error`, `turn/end`).
 * - `agent/status` (emit): idle-wake fallback (see below).
 * - `agent/disposed` (emit): close/interrupt the Host-side session.
 *
 * Idle-wake: a driven turn ends through an empty `enter` at step 1, which
 * makes the loop close the turn and stop *without* re-checking the inbox —
 * a follow-up queued mid-drive is never claimed again. The status listener
 * is that re-entry point: when the agent goes `idle` with work still
 * pending, wake it with an invisible empty message. It lands behind the
 * real pending message (`next-turn` claims exactly one), carries no visible
 * content, and is debounced so a failing drive cannot loop the wake.
 *
 * @param ctx - the preset scope's context; its fiber owns the listeners.
 * @returns a disposer removing every listener.
 */
export function installAaidPreset(ctx: Context): () => void {
  /** Last idle-wake timestamp per session id; dies with this install. */
  const lastWakeAt = new Map<string, number>()
  /** Trailing wake timers ensuring a message arriving in the debounce window is never stranded. */
  const pendingWakeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Restored/failed `sessionId\0messageId` keys owned by the native claim path. */
  const keepNative = new Set<string>()
  const clearSessionKeepNative = (sessionId: string): void => {
    const prefix = `${sessionId}\0`
    for (const key of keepNative) {
      if (key.startsWith(prefix)) keepNative.delete(key)
    }
  }
  const clearWakeTimer = (sessionId: string): void => {
    const timer = pendingWakeTimers.get(sessionId)
    if (timer !== undefined) {
      clearTimeout(timer)
      pendingWakeTimers.delete(sessionId)
    }
  }
  const dispose = ctx.effect(() => {
    const offs: Array<() => boolean> = []

    // Bind the silent route on inbox insertion/claim (never on `agent/created`,
    // so switching presets or opening a fresh session leaves no stale selection).
    // `inserted` fires synchronously inside `send`, before `wakeDriver`;
    // `claimed` is belt-and-braces for a selection lost before the claim.
    // Neither may move the model for a non-AAID session.
    const ensureOnInbox = (agent: Agent): void => {
      if (isAaidAgent(ctx, agent)) ensureSilentModel(agent)
    }
    offs.push(ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      ensureOnInbox(agent)
      void routeInsertedMessage(ctx, agent, message, keepNative)
        .catch((error: unknown) => logWarning(ctx, `aaid: inbox routing failed for ${String(message.id)}: ${error instanceof Error ? error.message : String(error)}`))
    }))
    offs.push(ctx.on('agent/inbox/claimed', ({ agent, message }) => {
      keepNative.delete(keepNativeKey(String(agent.session.id), message.id))
      ensureOnInbox(agent)
    }))
    offs.push(ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      keepNative.delete(keepNativeKey(String(agent.session.id), message.id))
    }))

    offs.push(ctx.on(
      'agent/pre-step',
      async ({ agent, messages, turn, step, signal }, next): Promise<PreStepDecision> => {
        if (!isAaidAgent(ctx, agent)) return next()
        const service = aaidService(ctx)
        // No service, no drive. Continuations (step > 1) and claim-less
        // wakes stay on the native path; only a first step with claimed
        // input is a turn this driver owns (S7).
        if (service === undefined || step !== 1 || messages.length === 0) return next()
        const outcome = await service.drivePreStep({ agent, session: agent.session, messages, turn, step, signal })
        return outcome === 'driven' ? { kind: 'enter', messages: [] } : next()
      },
      { prepend: true },
    ))

    offs.push(ctx.on('agent/status', ({ agent, status }) => {
      if (status !== 'idle') return
      if (isAaidAgent(ctx, agent)) {
        // Reconcile mirrored subagents on every idle, not only when a wake is
        // needed: a turn that completed normally still has new children.
        try { void aaidService(ctx)?.syncSubagents?.(agent.session.id) } catch { /* fire-and-forget */ }
      }
      wakeIfStranded(ctx, agent, lastWakeAt, pendingWakeTimers)
    }))

    offs.push(ctx.on('agent/disposed', ({ agent }) => {
      const sessionId = String(agent.session.id)
      lastWakeAt.delete(sessionId)
      clearWakeTimer(sessionId)
      clearSessionKeepNative(sessionId)
      if (!isAaidAgent(ctx, agent)) return
      const service = aaidService(ctx)
      if (service === undefined) return
      // `closeSession` when the Host grows one; otherwise interrupt.
      const closing = typeof service.closeSession === 'function'
        ? service.closeSession(sessionId)
        : service.interrupt(sessionId)
      void closing.catch(() => undefined)
      void service.closeSubagents?.(sessionId).catch(() => undefined)
    }))

    return () => {
      for (const off of offs) off()
      for (const timer of pendingWakeTimers.values()) clearTimeout(timer)
      pendingWakeTimers.clear()
      keepNative.clear()
      lastWakeAt.clear()
    }
  }, 'aaid preset listeners')

  return () => { void dispose() }
}

/** Internal source kind for idle-wake sentinel messages (never rendered as user input). */
const WAKE_SOURCE_KIND = 'aaid-wake'

/**
 * Wake one idle AAID agent whose inbox still holds work the loop will never
 * claim again (see {@link installAaidPreset}). Sends one invisible empty
 * message tagged with `source.kind === 'aaid-wake'` — ignored by the driver's
 * input whitelist so it can never produce a bogus "no output" bubble — and
 * debounces repeats per session.
 *
 * @param ctx - the preset scope's context.
 * @param agent - the agent that just went idle.
 * @param lastWakeAt - per-session last-wake timestamps (this install's map).
 */
function wakeIfStranded(
  ctx: Context,
  agent: Agent,
  lastWakeAt: Map<string, number>,
  pendingWakeTimers: Map<string, ReturnType<typeof setTimeout>>,
): void {
  if (!isAaidAgent(ctx, agent) || aaidService(ctx) === undefined) return
  const sessionId = String(agent.session.id)
  const hasRealPending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
    .some((message) => classifyMessageSource(message) !== 'internal')
  if (!hasRealPending) {
    const existing = pendingWakeTimers.get(sessionId)
    if (existing !== undefined) {
      clearTimeout(existing)
      pendingWakeTimers.delete(sessionId)
    }
    return
  }
  const now = Date.now()
  const last = lastWakeAt.get(sessionId)
  if (last !== undefined && now - last < WAKE_DEBOUNCE_MS) {
    if (!pendingWakeTimers.has(sessionId)) {
      const delay = Math.max(1, WAKE_DEBOUNCE_MS - (now - last))
      const timer = setTimeout(() => {
        pendingWakeTimers.delete(sessionId)
        wakeIfStranded(ctx, agent, lastWakeAt, pendingWakeTimers)
      }, delay)
      timer.unref?.()
      pendingWakeTimers.set(sessionId, timer)
    }
    return
  }
  const existing = pendingWakeTimers.get(sessionId)
  if (existing !== undefined) {
    clearTimeout(existing)
    pendingWakeTimers.delete(sessionId)
  }
  lastWakeAt.set(sessionId, now)
  agent.send(createUserMessage({ content: [], source: { kind: WAKE_SOURCE_KIND } as unknown as UserMessage['source'] }), 'next-turn', true)
}
