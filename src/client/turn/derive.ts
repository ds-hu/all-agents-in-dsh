/**
 * Deriving a Session from the external agent's own history.
 *
 * A derived AAID Session is *not* a DSH transcript fork. The DSH log of the
 * parent Session says nothing to a freshly opened external agent, so the fork has
 * to carry the provider's context instead: the Host asks the daemon for the
 * transcript tail (`forkContext`), and this module opens a new Session in the same
 * Workspace with the AAID preset, carrying that tail as its **draft**.
 *
 * Why a draft and not a sent prompt: a plugin has no public prompt-injection path,
 * and silently starting a turn for the person would spend their tokens on a
 * message they never wrote. A prefilled draft is the honest equivalent — they read
 * it, edit it, and press send.
 *
 * Why the shipped `startSession` instead of `sessions.create` + `openSession`:
 * only the Workspace navigation can initialize a draft, because the draft owner
 * needs the retained Session binding *during* the navigation that publishes it
 * (`dsh-client-ui-workspace/src/client/navigation.ts`, `prepareDraft`). Calling
 * `startSession` is that whole sequence — create in the current Session's
 * Workspace, apply the preset, initialize the draft, open it — through one public
 * service method, so nothing here reaches for a private registry.
 *
 * @module all-agents-in-dsh/client/turn/derive
 */

import type { Context } from '@deepseek-ai/cordis'
import { PRESET_ID } from '../../shared/ids.js'

/** Draft policy when the target Session already holds text. */
type DraftPolicy = 'replace' | 'append' | 'keep'

/** The subset of the Workspace navigation contract this module calls. */
interface WorkspaceNavigation {
  /**
   * Create a Session in a Workspace (or the inherited one) and open it.
   *
   * @param workspaceId - explicit target; omitted inherits the current Session's Workspace.
   * @param options - agent preset and initial draft content.
   */
  readonly startSession?: (
    workspaceId?: string,
    options?: {
      readonly agentPreset?: string
      readonly prompt?: string
      readonly whenDraftExists?: DraftPolicy
      readonly clearPreviousDraft?: boolean
    },
  ) => void
}

/** Outcome of one derive attempt. */
export type DeriveOutcome =
  /** The Session was created and opened; the draft is in its composer. */
  | { readonly ok: true }
  /** Nothing opened, for a reason worth showing next to the affordance. */
  | { readonly ok: false; readonly error: string }

/** Business face the turn tail injects into its rewind/fork row. */
export interface TurnDeriveFace {
  /**
   * Create the derived Session and put `prompt` in its composer draft.
   *
   * @param prompt - the provider transcript tail, already framed for the agent.
   * @returns whether a Session was opened.
   */
  readonly derive: (prompt: string) => DeriveOutcome
}

/**
 * Read the Workspace navigation service structurally.
 *
 * The browser half may only `require` the platform module table, and the
 * Workspace package is another feature package — so the service is reached as
 * `ctx.get('uiWorkspace')` and restated as the two methods called here, exactly
 * like `slotsOf` restates the slot registry.
 *
 * @param ctx - client root Context.
 * @returns the navigation face, or undefined when no Workspace plugin is loaded.
 */
function workspaceNavigationOf(ctx: Context): WorkspaceNavigation | undefined {
  const service = ctx.get('uiWorkspace') as Partial<WorkspaceNavigation> | undefined
  if (service === undefined) return undefined
  if (service.startSession !== undefined && typeof service.startSession !== 'function') return undefined
  return service
}

/**
 * Describe a thrown value without assuming it is an Error from this realm.
 *
 * @param cause - thrown value.
 * @returns a short message.
 */
function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Build the derive face for one plugin mount.
 *
 * @param ctx - client root Context.
 * @returns the face injected into the turn tail entry.
 */
export function createDeriveFace(ctx: Context): TurnDeriveFace {
  return {
    derive: (prompt) => {
      const startSession = workspaceNavigationOf(ctx)?.startSession
      if (startSession === undefined) {
        return { ok: false, error: 'the workspace navigation service is unavailable' }
      }
      try {
        // `append` rather than `replace`: a reusable blank Session may already
        // hold text the person typed, and a derivation must never delete it.
        startSession(undefined, {
          agentPreset: PRESET_ID,
          prompt,
          whenDraftExists: 'append',
        })
      } catch (cause) {
        return { ok: false, error: describe(cause) }
      }
      return { ok: true }
    },
  }
}
