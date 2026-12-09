/**
 * Pure derivations behind the AAID branch of the composer seats.
 *
 * Why this is its own module: the model seat, the mode seat, the feature
 * controls and the `/agent` command all have to answer the same question — "what
 * is this Session actually running, and what may I change without breaking it" —
 * and they must answer it identically, or the chip would name one agent while
 * the command writes to another. Keeping the mapping in one pure function makes
 * it testable without React and keeps the components to rendering.
 *
 * The one rule that shapes all of it: **before the first prompt the Session has
 * no external agent process**. `control.started` flips when that process exists
 * (the Host records its daemon id). Before that moment the DSH model route
 * (`aaid-<kind>`) plus the shared model directory decide what the first step
 * opens; after it, the daemon owns the agent and only its own models can be
 * swapped. {@link seatStateOf} reads whichever of the two is authoritative right
 * now instead of guessing from a timestamp.
 *
 * @module all-agents-in-dsh/client/seats/aaid-state
 */

import type { AaidAgentView, AaidModelView, AaidSessionView, AaidThinkingOptionView } from '../../shared/api.js'
import type { AaidSessionControlView } from '../../shared/control.js'
import { agentKindOf } from '../../shared/ids.js'
import type { NativeDirectoryState } from './native.js'

/** Which agent and selections this Session is on right now. */
export interface AaidSeatState {
  /** Whether the external agent process exists (the first prompt opened it). */
  readonly started: boolean
  /** Agent kind driving the Session, or undefined before the catalog arrives. */
  readonly agentKind: string | undefined
  /** Catalog entry of that agent, when the catalog has loaded. */
  readonly agent: AaidAgentView | undefined
  /** Selected model id. */
  readonly modelId: string | undefined
  /** Selected model entry of the current agent, when known. */
  readonly model: AaidModelView | undefined
  /** Selected thinking level; undefined means "the model's default". */
  readonly thinkingOptionId: string | undefined
  /** Selected agent mode id, when the agent exposes modes. */
  readonly modeId: string | undefined
}

/**
 * Agents a person may switch to: enabled and fully announced.
 *
 * `enabled` is the deployment's switch; `ready` means the daemon answered with a
 * model list. Both matter — offering an agent that cannot be opened turns a pick
 * into a failure notice.
 *
 * @param agents - catalog agents.
 * @returns the switchable entries, in catalog order.
 */
export function readyAgents(agents: readonly AaidAgentView[]): readonly AaidAgentView[] {
  return agents.filter(agent => agent.enabled && agent.status === 'ready' && agent.models.length > 0)
}

/**
 * Derive the Session's current agent and selections.
 *
 * @param input - projection, control projection, native directory snapshot, catalog.
 * @returns the derived seat state.
 */
export function seatStateOf(input: {
  readonly view: AaidSessionView | undefined
  readonly control: AaidSessionControlView | undefined
  readonly native: NativeDirectoryState | undefined
  readonly agents: readonly AaidAgentView[]
}): AaidSeatState {
  const { control, native, agents } = input
  const binding = input.view?.binding
  // `control.started` is the Host's own marker; the persisted agent id is the
  // same fact and is available one projection frame earlier, so a reload does
  // not flash the pre-start menu over a conversation that already started.
  const started = control?.started ?? (binding?.paseoAgentId !== undefined)
  const route = native?.current ?? null
  const routeKind = route === null ? undefined : agentKindOf(route.provider)
  // Pre-start the route is authoritative (it is what the next step will open);
  // post-start the binding is, because the route can no longer change the agent.
  // The Host sends an empty kind for an AAID Session that has not chosen its agent
  // yet (its route is still the deployment default), so the empty string means
  // "no agent", never an agent named ''.
  const boundKind = binding?.agentKind === '' ? undefined : binding?.agentKind
  const agentKind = started ? boundKind : routeKind ?? boundKind
  const agent = agents.find(candidate => candidate.kind === agentKind)
  const fromRoute = !started && routeKind !== undefined && routeKind === agentKind
  const modelId = started
    ? control?.currentModel ?? binding?.model
    : fromRoute ? route?.model : binding?.model
  const thinkingOptionId = started
    ? control?.currentThinkingOptionId ?? binding?.thinkingOptionId ?? undefined
    : fromRoute ? route?.reasoningEffort : binding?.thinkingOptionId ?? undefined
  const model = agent?.models.find(candidate => candidate.id === modelId)
  const modeId = started
    ? control?.currentModeId ?? binding?.modeId ?? undefined
    : binding?.modeId ?? undefined
  return {
    started,
    agentKind,
    agent,
    modelId,
    model,
    thinkingOptionId: thinkingOptionId ?? undefined,
    modeId,
  }
}

/**
 * Thinking levels offered by the current model.
 *
 * Post-start the Host's control projection carries the live list (the daemon is
 * the only one that knows which levels the running model really takes);
 * pre-start the catalog's model entry is the source, since no process exists yet.
 *
 * @param state - derived seat state.
 * @param control - the Session's control projection.
 * @returns the levels, least to greatest (possibly empty).
 */
export function thinkingOptionsOf(
  state: AaidSeatState,
  control: AaidSessionControlView | undefined,
): readonly AaidThinkingOptionView[] {
  if (state.started && control !== undefined && control.thinkingOptions.length > 0) {
    return control.thinkingOptions
  }
  return state.model?.thinkingOptions ?? []
}
