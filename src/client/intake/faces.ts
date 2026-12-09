/**
 * Structural faces of the composer services the intake area talks to.
 *
 * The browser half may only `require` the platform table, and most of the
 * services used here are owned by feature packages that are not part of it
 * (`dsh-client-ui-input-trigger`, `dsh-client-ui-commands`, the session
 * controller). Those packages are not dependencies of this one either, so their
 * types are not importable. Each service is still reachable as a Cordis service
 * and each one is only *consumed* through a handful of members, so — exactly like
 * `client/slots.ts` — the consumed subset is restated here and validated at the
 * point of use.
 *
 * Every face stays a subset by construction: a member this bundle does not call
 * is not declared, and a face that fails its own shape check is treated as
 * absent rather than trusted (`undefined` handling at the call sites), so a DSH
 * line that renames a service degrades to "this surface is not mounted" instead
 * of throwing inside a menu open.
 *
 * Why structural types and not a `declare module '@deepseek-ai/cordis'`
 * augmentation: an augmentation would claim these services exist even on a
 * platform that does not provide them, and would collide with the real packages
 * the moment the build starts installing them.
 *
 * @module all-agents-in-dsh/client/intake/faces
 */

import type { ComponentType } from 'react'
import type { Context } from '@deepseek-ai/cordis'

/**
 * Glyph props every candidate icon accepts.
 *
 * Mirrors the shared icon set's own props so one component can serve both, and
 * marks the two fields `| undefined` for exact-optional forwarding.
 */
export interface AaidGlyphProps {
  /** Square edge in px; the menu passes its own size. */
  readonly size?: number | undefined
  /** Extra class for layout placement. */
  readonly className?: string | undefined
}

/**
 * One menu row of a trigger source.
 *
 * A subset of the shipped candidate: identity (`name`), the three display fields
 * this bundle fills, and `section`, which lets a source title its own block
 * without the menu rendering its raw source name as an untranslated heading.
 */
export interface AaidTriggerCandidate {
  /** Identity and pick payload. */
  readonly name: string
  /** Row title; the name itself when absent. */
  readonly label?: string
  /** Secondary line under the title. */
  readonly description?: string
  /** Leading glyph: a shipped icon token or a component. */
  readonly icon?: ComponentType<AaidGlyphProps>
  /** Heading shared by adjacent rows of this source. */
  readonly section?: string
}

/** What a candidate request carries (the query and its cancellation). */
export interface AaidCandidateRequest {
  /** Text between the trigger character and the caret. */
  readonly query: string
  /** Superseded when the query changes or the menu closes. */
  readonly signal: AbortSignal
}

/** The session projection a source callback receives (only identity is read). */
export interface AaidTriggerSession {
  /** DSH Session identity. */
  readonly sessionId: string
}

/**
 * What a pick asks the composer to do.
 *
 * The two outcomes this bundle ever returns: insert plain text at the token
 * (the pipeline executes it through its own scoped event, span CAS included), or
 * decline. A `claim` outcome would run a DSH command, which is exactly what an
 * external agent's command must not do.
 */
export type AaidPickOutcome = { readonly text: string } | 'handled' | undefined

/**
 * One trigger source, restated.
 *
 * `onPick` receives the whole shipped pick object; this face declares only the
 * field it reads so the parameter stays structurally compatible.
 */
export interface AaidTriggerSource {
  /** Trigger character this source binds to. */
  readonly trigger: '/' | '@'
  /** Unique source name within that trigger. */
  readonly name: string
  /** Group order in the menu (lower renders earlier). */
  readonly order?: number
  /** Candidate rows for one session and query. */
  candidates(session: AaidTriggerSession, req: AaidCandidateRequest): Promise<readonly AaidTriggerCandidate[]>
  /** Settle one pick. */
  onPick(pick: { readonly candidate: AaidTriggerCandidate }): AaidPickOutcome
  /** Fire-and-forget prewarm when the session scope comes alive. */
  warm?(session: AaidTriggerSession): void
}

/** The `inputTriggers` slice this bundle registers against. */
export interface AaidInputTriggersFacade {
  /**
   * Register one source.
   *
   * @param source - the source to append to the roster.
   * @returns its disposer; a reload must run it, or a second source with the
   * same name throws on the next registration.
   */
  registerSource(source: AaidTriggerSource): () => void
}

/** A bare-invocation action owned by the client half. */
export interface AaidActionSpec {
  /** Discriminator of the action kind. */
  readonly kind: 'action'
  /** Run the action for one session. */
  run(session: AaidTriggerSession): void
}

/** One client-owned command, restated to the subset this bundle contributes. */
export interface AaidCommandContribution {
  /** Command name without the leading slash; unique across contributions and the host catalog. */
  readonly name: string
  /** Localized row title, read on every candidate pass. */
  label?(): string
  /** Localized row description. */
  description?(): string
  /** Row glyph. */
  readonly icon?: ComponentType<AaidGlyphProps>
  /** Capability filter, called with a fresh projection per candidate pass. */
  available(session: AaidTriggerSession): boolean
  /** What a bare invocation does. */
  readonly ui: AaidActionSpec
}

/** The `commandUi` slice this bundle registers against. */
export interface AaidCommandUiFacade {
  /**
   * Register one client command.
   *
   * @param contribution - the contribution; a duplicate name throws.
   * @returns its disposer.
   */
  register(contribution: AaidCommandContribution): () => void
}

/** The `sessions` slice this bundle needs: one id → one scope context. */
export interface AaidSessionsFacade {
  /**
   * Resolve one Session's scope context.
   *
   * @param id - DSH Session identity.
   * @returns the scope context, or undefined when the Session is not retained.
   */
  scope(id: string): Context | undefined
}

/** The published composer state this bundle reads (the fields the insert needs). */
export interface AaidInputState {
  /** Clipboard-text projection of the editor document. */
  readonly draft: string
  /** Monotonic editor revision; the insert's span CAS compares against it. */
  readonly draftRev: number
  /**
   * Submit-plane phase. Anything but `plain` means the editor is read-only, so an
   * insert would be refused by the shell anyway — reading it first turns that into
   * a message instead of a silent no-op.
   */
  readonly phase: string
}

/** One Session's composer, restated to the members the insert path calls. */
export interface AaidSessionInput {
  /** The published state store. */
  readonly state: { getSnapshot(): AaidInputState }
  /** Return the keyboard to the composer. */
  focus(): void
  /** Surface a notice on this composer. */
  notify(level: 'info' | 'error', text: string): void
}

/** The `conversation` slice this bundle needs. */
export interface AaidConversationFacade {
  /** Per-session composer resolution. */
  readonly input: {
    /**
     * Resolve one Session's composer.
     *
     * @param actx - that Session's scope context.
     * @returns the composer facade.
     * @throws when the Session is not retained or its shell was never assembled.
     */
    for(actx: Context): AaidSessionInput
  }
}

/**
 * Read the trigger registry off the Cordis context.
 *
 * @param ctx - browser-half plugin context.
 * @returns the facade, or undefined when the input shell is not mounted.
 */
export function inputTriggersOf(ctx: Context): AaidInputTriggersFacade | undefined {
  const service = ctx.get('inputTriggers') as Partial<AaidInputTriggersFacade> | undefined
  if (service === undefined || typeof service.registerSource !== 'function') return undefined
  return service as AaidInputTriggersFacade
}

/**
 * Read the command registry off the Cordis context.
 *
 * @param ctx - browser-half plugin context.
 * @returns the facade, or undefined when no command shell is mounted.
 */
export function commandUiOf(ctx: Context): AaidCommandUiFacade | undefined {
  const service = ctx.get('commandUi') as Partial<AaidCommandUiFacade> | undefined
  if (service === undefined || typeof service.register !== 'function') return undefined
  return service as AaidCommandUiFacade
}

/**
 * Read the session directory off the Cordis context.
 *
 * @param ctx - browser-half plugin context.
 * @returns the facade, or undefined when no session controller is mounted.
 */
export function sessionsOf(ctx: Context): AaidSessionsFacade | undefined {
  const service = ctx.get('sessions') as Partial<AaidSessionsFacade> | undefined
  if (service === undefined || typeof service.scope !== 'function') return undefined
  return service as AaidSessionsFacade
}

/**
 * Read the conversation service off the Cordis context.
 *
 * @param ctx - browser-half plugin context.
 * @returns the facade, or undefined when no conversation is mounted.
 */
export function conversationInputOf(ctx: Context): AaidConversationFacade | undefined {
  const service = ctx.get('conversation') as Partial<AaidConversationFacade> | undefined
  if (service?.input === undefined || typeof service.input.for !== 'function') return undefined
  return service as AaidConversationFacade
}
