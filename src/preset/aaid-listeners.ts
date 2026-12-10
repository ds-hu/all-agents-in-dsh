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
 * The one durable write these listeners perform themselves is the silent
 * route selection (`aaid`/`default`, matching
 * `model/selection`): `preStep` captures `model.current()` *before* the
 * `agent/pre-step` waterfall runs and throws when nothing is selected
 * (S19), so the selection is bound at `agent/created` and re-asserted on
 * inbox insertion/claim — always before step preparation. It is per-agent
 * and never touches the process-wide default model (S47).
 *
 * This module mounts no tool executor and writes no `user/message`,
 * `turn/*`, `system/message` or `request/*` events: the turn driver behind
 * `drivePreStep` owns every event of a driven turn (S5, S10).
 *
 * @module all-agents-in-dsh/preset/aaid-listeners
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { TurnDriveInput } from '../host/aaid-service.js'
import { SILENT_PROVIDER } from '../shared/ids.js'
import { presetVerdict } from '../shared/state-machines.js'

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
 *   silent route before step preparation captures `model.current()`.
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
  const dispose = ctx.effect(() => {
    const offs: Array<() => boolean> = []

    // Serial + awaited: binding here covers resumed agents that already hold
    // queued input before any inbox event can fire (S19).
    offs.push(ctx.on('agent/created', ({ agent }): undefined => {
      if (!isAaidAgent(ctx, agent) || aaidService(ctx) === undefined) return undefined
      ensureSilentModel(agent)
      return undefined
    }))

    // `inserted` fires synchronously inside `send`, before `wakeDriver`;
    // `claimed` is belt-and-braces for a selection lost before the claim.
    // Neither may move the model for a non-AAID session.
    const ensureOnInbox = (agent: Agent): void => {
      if (isAaidAgent(ctx, agent)) ensureSilentModel(agent)
    }
    offs.push(ctx.on('agent/inbox/inserted', ({ agent }) => ensureOnInbox(agent)))
    offs.push(ctx.on('agent/inbox/claimed', ({ agent }) => ensureOnInbox(agent)))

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
      wakeIfStranded(ctx, agent, lastWakeAt)
    }))

    offs.push(ctx.on('agent/disposed', ({ agent }) => {
      const sessionId = agent.session.id
      lastWakeAt.delete(sessionId)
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

    return () => { for (const off of offs) off() }
  }, 'aaid preset listeners')

  return () => { void dispose() }
}

/**
 * Wake one idle AAID agent whose inbox still holds work the loop will never
 * claim again (see {@link installAaidPreset}). Sends one invisible empty
 * message — no visible content, no `user/message` write from this row — and
 * debounces repeats per session.
 *
 * @param ctx - the preset scope's context.
 * @param agent - the agent that just went idle.
 * @param lastWakeAt - per-session last-wake timestamps (this install's map).
 */
function wakeIfStranded(ctx: Context, agent: Agent, lastWakeAt: Map<string, number>): void {
  if (!isAaidAgent(ctx, agent) || aaidService(ctx) === undefined) return
  if (agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0) return
  const now = Date.now()
  const last = lastWakeAt.get(agent.session.id)
  if (last !== undefined && now - last < WAKE_DEBOUNCE_MS) return
  lastWakeAt.set(agent.session.id, now)
  agent.send(createUserMessage({ content: [], source: { kind: 'user' } }), 'next-turn', true)
}
