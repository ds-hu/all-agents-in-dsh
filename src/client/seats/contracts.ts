/**
 * Prop faces the composer seats read from the framework.
 *
 * Why declared here: the registry's own types (`PropsRuntime<'conversation.input.model'>`
 * and friends) come from `@deepseek-ai/dsh-client-ui-conversation`, a feature
 * package this bundle may not depend on at runtime. The registry calls every
 * slot component with a wider set of members than any one seat reads, and the
 * repo's slot facade deliberately types registrations structurally — so each
 * seat states the members it actually uses, and a member that disappears from
 * the framework fails here instead of at render time.
 *
 * @module all-agents-in-dsh/client/seats/contracts
 */

import type { ReactNode } from 'react'

/**
 * Render one declared child slot.
 *
 * The seat forwards `conversation.input.model.options` when the renderer hands it
 * this prop — which happens only for an entry that declared the child itself, and
 * a shadowing entry cannot (see `index.ts`). The owner share is `object` because
 * the registry types it from the child slot's own declaration, which lives in a
 * feature package this bundle may not import; each seat states its share as an
 * annotated literal instead, so the shape is still checked.
 */
export type RenderSlotLike = (name: string, owner: object) => ReactNode

/** The composer's programmatic draft writer (`inputActions` standard prop). */
export interface InputActionsLike {
  /** Replace the whole draft; the caret lands at the end. */
  setDraft(text: string): void
}

/**
 * The session projection hook (`useProjection` standard prop).
 *
 * Narrowed to the one key the seats read: the permission projection is a
 * current-value-only fact, which is all a chip needs to label itself.
 */
export interface ProjectionHook {
  (key: 'permissions'): { readonly currentValue: string } | undefined
}

/** Owner props the model seat declares for its `options` child. */
export type ModelOptionsOwnerProps = {
  /** Whether the child must refuse input (composer busy or menu closing). */
  readonly locked: boolean
  /** Close the menu and return focus to the trigger. */
  readonly dismiss: () => void
  /** Surface one failure inside the surface the child lives in. */
  readonly reportFailure: (message: string) => void
}

/** The part of the composer's input projection a control outside a seat reads. */
export interface InputPhaseState {
  /**
   * Submit plane: `plain` while idle, otherwise a command is being checked or a
   * message is in flight — the states in which the composer itself is read-only.
   */
  readonly phase: 'plain' | 'adjudicating' | 'claimed' | 'submitting' | 'sending'
}

/**
 * The `useInput` standard prop, narrowed to the submit plane.
 *
 * Controls in the composer's left cluster receive no `locked` owner prop (the
 * list slot declares no owner share), so they read the same input projection the
 * composer uses to disable its own editor, which keeps them disabled exactly
 * when the send button is.
 */
export type InputPhaseHook = <T>(selector: (state: InputPhaseState) => T) => T
