/**
 * The `ctx.aaid` service face, and nothing else.
 *
 * The AAID agent preset runs in its own scope and may not import the Host's
 * implementation: a preset is a *composition*, and reaching into another half's
 * internals from one is exactly the coupling this bundle exists to avoid. A
 * structural face plus a module augmentation lets the preset say `ctx.aaid`
 * while keeping the real class private to the Host half.
 *
 * @module all-agents-in-dsh/host/context
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AaidSessionView, AaidStatusView } from '../shared/api.js'

/** What the preset half is allowed to call. */
export interface AaidHostFace {
  /**
   * Install this bundle's tool executor in the calling scope.
   *
   * Called by the preset row, which is the only scope where the synthetic tool
   * names must resolve to external-call settlement.
   *
   * @param ctx - the preset scope's context.
   * @returns the registration disposer (also owned by the scope's lifetime).
   */
  installToolExecutor(ctx: Context): () => void
  /** Current connection and catalog projection. */
  status(): AaidStatusView
  /** One Session's projection, or `undefined` when it is not an AAID Session. */
  sessionView(sessionId: string): AaidSessionView | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Present when the AAID Host half is loaded. */
    aaid: AaidHostFace
  }
}
