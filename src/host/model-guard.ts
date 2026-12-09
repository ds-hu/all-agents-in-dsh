/**
 * The `/model` fence for AAID Sessions.
 *
 * A DSH model seat is a *route* picker: every provider this Host registers is a
 * route (`aaid-codex`, `aaid-claude`, …), and picking another route is how the
 * harness changes agents. For an AAID conversation that is fatal, because the
 * external agent process owns the history: a different agent would answer with
 * none of it. The seat also offers models that belong to a different agent, for
 * the same reason — it lists what the providers publish.
 *
 * Three things can write `model/selection`, and this module is the backstop for
 * the ones that do not go through the control plane:
 *
 * * the composer's model seat (`agent.model.select`), and
 * * a restored or inherited selection from a previous turn.
 *
 * The rule is narrow on purpose:
 *
 * 1. A selection that names this conversation's own route but **another model** is
 *    a legitimate switch and is forwarded to the daemon (calling it a fence is why
 *    the module also owns this half: the daemon is the only authority on which
 *    models an agent accepts, so a model id from a stale catalog is refused there
 *    and reverted here).
 * 2. A selection that names **another route** — another `aaid-*` agent or any
 *    non-AAID provider — is corrected back to the bound route and reported.
 * 3. Nothing happens before the conversation starts: until the first prompt the
 *    agent is not open yet, the person is still choosing, and the next step applies
 *    the choice when it opens the agent.
 *
 * Deliberately Cordis-free: the subscription arrives as `onSessionEvent` and every
 * effect as a typed callback, so the rules can be exercised without a Context and
 * this module never learns how the control plane or the sink work. It also means
 * the Host decides *which* events it sees, keeping the fence independent of how
 * DSH exposes them today.
 *
 * @module all-agents-in-dsh/host/model-guard
 */

import type { AaidAgentBinding } from '../shared/events.js'
import type { DiagnosticLog } from './log.js'

/**
 * The slice of DSH's Agent model port this fence needs.
 *
 * Declared structurally instead of importing `Model`: the port is one method, and a
 * structural face keeps this module free of the Agent type's module augmentations
 * (the ones that exist only when a newer `dsh-agent` is the loaded one).
 */
export interface ModelPort {
  /** Record a complete selection for the next model step (equal selections no-op). */
  select(selection: { readonly provider: string; readonly model: string }): void
}

/**
 * One recorded model selection, as this module reads it.
 *
 * `provider`/`model` are the whole decision surface; the reasoning effort is not
 * a route and is applied by the next step's options, so it is carried along only
 * for diagnostics.
 */
export interface GuardSelection {
  readonly provider: string
  readonly model: string
}

/** Everything the fence needs from the Host. */
export interface ModelGuardDeps {
  readonly log: DiagnosticLog
  /** Binding of one Session, or undefined when the Session is not an AAID one. */
  readonly bindingOf: (sessionId: string) => AaidAgentBinding | undefined
  /** The live Agent's durable model port, used to re-assert the bound selection. */
  readonly modelOf: (sessionId: string) => ModelPort | undefined
  /** Ask the control plane to switch this conversation's model on the agent. */
  readonly selectAgentModel: (sessionId: string, model: string) => Promise<void>
  /** Report a correction to the person (level/kind are the Host's call). */
  readonly notice: (sessionId: string, message: string) => void
  /**
   * Subscribe to committed Session events.
   *
   * @param listener - called after the log accepted the event, with its raw data.
   * @returns the disposal function.
   */
  readonly onSessionEvent: (
    listener: (sessionId: string, type: string, data: unknown) => void,
  ) => () => void
}

/** Read the provider/model pair out of an unknown event payload. */
function selectionOf(data: unknown): GuardSelection | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const candidate = data as { provider?: unknown; model?: unknown }
  const provider = typeof candidate.provider === 'string' ? candidate.provider : ''
  const model = typeof candidate.model === 'string' ? candidate.model : ''
  if (provider.length === 0 || model.length === 0) return undefined
  return { provider, model }
}

/**
 * Mount the fence.
 *
 * @param deps - Host callbacks described by {@link ModelGuardDeps}.
 * @returns the disposal function; the guard does nothing after it runs.
 */
export function mountModelGuard(deps: ModelGuardDeps): () => void {
  /**
   * Last bogus selection reported per Session.
   *
   * Without it a UI that re-sends the same selection (a re-render, a double click)
   * would append a corrective event and a notice row per attempt, and the
   * transcript would fill with identical lines.
   */
  const reported = new Map<string, string>()
  let disposed = false

  /**
   * Forward one legitimate model switch and undo it when the agent refuses.
   *
   * The daemon is asked rather than trusted: a model id from a catalog cached
   * before the provider changed is only known to be invalid once the agent says so.
   */
  const forward = async (sessionId: string, model: string): Promise<void> => {
    try {
      await deps.selectAgentModel(sessionId, model)
      reported.delete(sessionId)
    } catch (error) {
      if (disposed) return
      deps.log.add('warn', `aaid: the agent refused model ${model} for ${sessionId}: ${describe(error)}`)
      const binding = deps.bindingOf(sessionId)
      const port = deps.modelOf(sessionId)
      // Reverting only helps when the refused id is *not* what the binding already
      // claims: otherwise the selection and the binding agree, and re-appending it
      // would be a no-op that hides the real mismatch (a stale binding, which the
      // next step's reconcile repairs).
      if (binding !== undefined && port !== undefined && binding.model !== model) {
        port.select({ provider: binding.provider, model: binding.model })
      }
      deps.notice(
        sessionId,
        `\`${model}\` is not available from ${binding?.agentKind ?? 'this agent'}; the conversation stays on `
        + `${binding === undefined ? 'its current model' : `\`${binding.model}\``}.`,
      )
    }
  }

  const dispose = deps.onSessionEvent((sessionId, type, data) => {
    if (disposed || type !== 'model/selection') return
    const selection = selectionOf(data)
    if (selection === undefined) return
    const binding = deps.bindingOf(sessionId)
    // Not an AAID Session, or nothing opened yet: neither is this fence's business.
    if (binding === undefined || binding.paseoAgentId === undefined) return
    if (selection.provider === binding.provider) {
      if (selection.model === binding.model) return
      void forward(sessionId, selection.model)
      return
    }
    const port = deps.modelOf(sessionId)
    if (port === undefined) return
    const key = `${selection.provider}\u0000${selection.model}`
    if (reported.get(sessionId) === key) return
    reported.set(sessionId, key)
    deps.log.add(
      'info',
      `aaid: corrected model selection ${selection.provider}/${selection.model} → ${binding.provider}/${binding.model} for ${sessionId}`,
    )
    // Re-assert through the Agent's own port: it appends the same `model/selection`
    // event any other selection would, so the projection, the composer and the next
    // step all read one truth. The corrective names the bound route, which is how
    // this listener sees its own write and ignores it.
    port.select({ provider: binding.provider, model: binding.model })
    deps.notice(
      sessionId,
      `This conversation runs on ${binding.agentKind} (\`${binding.model}\`) and an agent cannot change `
      + `mid-conversation. Start a new conversation, or fork this one, to use ${labelOf(selection.provider)}.`,
    )
  })

  return () => {
    disposed = true
    reported.clear()
    dispose()
  }
}

/**
 * Name a route the way a person would recognise it.
 *
 * @param provider - registered route id.
 * @returns the agent kind behind an `aaid-*` route, else the raw id.
 */
function labelOf(provider: string): string {
  return provider.startsWith('aaid-') ? provider.slice('aaid-'.length) : `\`${provider}\``
}

/** One-line description of an unknown failure. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
