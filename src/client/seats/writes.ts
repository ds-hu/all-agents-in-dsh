/**
 * The seats' two write paths: through the Host for a started conversation, and
 * through the shared model directory for one that has not started yet.
 *
 * Why two paths and not one: before the first prompt there is no external agent
 * process, so the Host's `setModel`/`setThinking` actions have nothing to talk to
 * — they answer `NO_AGENT` by design. What decides the first step's agent and
 * model is the DSH request itself: the provider route (`aaid-<kind>`) picks the
 * agent and `options.model` / `options.reasoningEffort` pick the model, both read
 * from the Session's shared model selection. So the pre-start path *is* a model
 * selection write, and using the Host action for it would be a guaranteed
 * failure with a confusing message.
 *
 * Every write funnels through {@link writeModel} and friends so the three seats
 * and the `/agent` command cannot drift on this rule, and so a caller only has
 * to translate two failure shapes into copy.
 *
 * @module all-agents-in-dsh/client/seats/writes
 */

import type { AaidAction, AaidActionResult } from '../api.js'
import { providerRouteFor } from '../../shared/ids.js'
import type { NativeDirectory, NativeSelection } from './native.js'

/** Everything a write needs to know about the Session it writes to. */
export interface WriteTarget {
  /** DSH Session identity. */
  readonly sessionId: string
  /** Whether the external agent process exists already. */
  readonly started: boolean
  /** This Session's shared model directory, when the build ships one. */
  readonly directory: NativeDirectory | undefined
  /** Host action sender (the shared client store's `act`). */
  readonly send: (action: AaidAction, body: Record<string, unknown>) => Promise<AaidActionResult>
}

/** Why a write did not happen. */
export interface WriteFailure {
  /**
   * `no-directory`: pre-start write with no model-selection plugin installed, so
   * the route cannot be pointed anywhere. `rejected`: the Host or the daemon
   * refused, with a message worth showing.
   */
  readonly reason: 'no-directory' | 'rejected'
  /** Host-authored failure text; absent for `no-directory`. */
  readonly message?: string
}

/** Outcome of one write. */
export type WriteResult = { readonly ok: true } | { readonly ok: false; readonly failure: WriteFailure }

const OK: WriteResult = { ok: true }

/**
 * Turn one Host action result into a write result.
 *
 * @param result - the Host's answer.
 * @returns success, or the rejection with the Host's readable text.
 */
function settle(result: AaidActionResult): WriteResult {
  if (result.ok) return OK
  const message = result.error ?? result.code ?? 'the Host rejected the change'
  return { ok: false, failure: { reason: 'rejected', message } }
}

/**
 * Point the Session's shared model selection at one route + model.
 *
 * @param directory - this Session's model directory.
 * @param selection - route and model to select.
 * @returns success, or the refusal.
 */
async function selectNative(directory: NativeDirectory, selection: NativeSelection): Promise<WriteResult> {
  const outcome = await directory.select(selection)
  // `undefined` means a newer selection won the race; the seat's projection will
  // catch up, so this is not a failure the person should see.
  if (outcome === undefined || outcome.ok) return OK
  return { ok: false, failure: { reason: 'rejected', message: `${outcome.error.code}: ${outcome.error.message}` } }
}

/**
 * Write one selection through the shared model directory.
 *
 * This is the native branch's only write path: a conversation that is not an
 * AAID one still selects its model through the same directory, and the shipped
 * `/model` picker, the chip and the DSH request all read that one fact.
 *
 * @param directory - this Session's model directory, when the build has one.
 * @param selection - route, model and optional effort.
 * @returns success, or the failure to render.
 */
export async function writeNativeSelection(
  directory: NativeDirectory | undefined,
  selection: NativeSelection,
): Promise<WriteResult> {
  if (directory === undefined) return { ok: false, failure: { reason: 'no-directory' } }
  return selectNative(directory, selection)
}

/**
 * Switch the model — and, before the conversation starts, the agent with it.
 *
 * @param target - the Session and its write faces.
 * @param choice - agent kind and model id.
 * @returns success, or the failure to render.
 */
export async function writeModel(
  target: WriteTarget,
  choice: { readonly agentKind: string; readonly modelId: string },
): Promise<WriteResult> {
  if (target.started) {
    return settle(await target.send('setModel', { sessionId: target.sessionId, modelId: choice.modelId }))
  }
  if (target.directory === undefined) {
    return { ok: false, failure: { reason: 'no-directory' } }
  }
  return selectNative(target.directory, {
    provider: providerRouteFor(choice.agentKind),
    model: choice.modelId,
  })
}

/**
 * Switch the thinking level of the current model.
 *
 * @param target - the Session and its write faces.
 * @param optionId - level id, or null for the model's default.
 * @param current - the current selection, needed for the pre-start route write.
 * @returns success, or the failure to render.
 */
export async function writeThinking(
  target: WriteTarget,
  optionId: string | null,
  current: NativeSelection | null,
): Promise<WriteResult> {
  if (target.started) {
    return settle(await target.send('setThinking', { sessionId: target.sessionId, thinkingOptionId: optionId }))
  }
  if (target.directory === undefined) {
    return { ok: false, failure: { reason: 'no-directory' } }
  }
  if (current === null) {
    return { ok: false, failure: { reason: 'rejected', message: 'the Session has no model selection yet' } }
  }
  return selectNative(target.directory, {
    provider: current.provider,
    model: current.model,
    ...(optionId === null ? {} : { reasoningEffort: optionId }),
  })
}

/**
 * Switch the agent's own mode.
 *
 * Only meaningful after the agent exists: the daemon applies modes to a running
 * process, and the Host has no pre-start mode channel (the creation payload's
 * mode comes from the deployment's default-mode setting).
 *
 * @param target - the Session and its write faces.
 * @param modeId - mode id from the agent catalog.
 * @returns success, or the failure to render.
 */
export async function writeMode(target: WriteTarget, modeId: string): Promise<WriteResult> {
  return settle(await target.send('setMode', { sessionId: target.sessionId, modeId }))
}

/**
 * Write one provider feature control.
 *
 * @param target - the Session and its write faces.
 * @param featureId - provider-defined control id (`plan_mode`, …).
 * @param value - boolean for a toggle, option id for a select.
 * @returns success, or the failure to render.
 */
export async function writeFeature(
  target: WriteTarget,
  featureId: string,
  value: boolean | string | null,
): Promise<WriteResult> {
  return settle(await target.send('setFeature', { sessionId: target.sessionId, featureId, value }))
}

/**
 * Read an unknown thrown value as a message.
 *
 * @param error - anything thrown or rejected.
 * @returns the message text.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
