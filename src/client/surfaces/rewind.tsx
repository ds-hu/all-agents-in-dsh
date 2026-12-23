/**
 * Rewind capability gating and localized mode helpers shared by per-turn
 * assistant actions (`turn-actions.tsx`).
 *
 * Capability gating mirrors the Host's `rewindAllowed`: `conversation` needs
 * `supportsRewindConversation || supportsRewindBoth`, `files` needs
 * `supportsRewindFiles || supportsRewindBoth`, and `both` needs
 * `supportsRewindBoth || (conversation && files)`. When no per-mode detail
 * has been projected, every mode stays listed and the Host remains authoritative.
 *
 * @module all-agents-in-dsh/client/surfaces/rewind
 */

import type { T } from './surface-types.js'

/** One rewind scope the daemon can roll back to. */
export type RewindMode = 'conversation' | 'files' | 'both'

/** Rewind scopes in menu order (least destructive first). */
const REWIND_MODES: readonly RewindMode[] = ['conversation', 'files', 'both']

/** Per-mode capability flags mirroring `AaidProviderView`. */
export interface RewindCapabilities {
  /** Provider can rewind the conversation alone. */
  readonly supportsRewindConversation?: boolean
  /** Provider can rewind the workspace files alone. */
  readonly supportsRewindFiles?: boolean
  /** Provider can rewind conversation and files in one operation. */
  readonly supportsRewindBoth?: boolean
}

function modeAllowed(caps: RewindCapabilities, mode: RewindMode): boolean {
  switch (mode) {
    case 'conversation': return caps.supportsRewindConversation === true || caps.supportsRewindBoth === true
    case 'files': return caps.supportsRewindFiles === true || caps.supportsRewindBoth === true
    case 'both': return caps.supportsRewindBoth === true
      || (caps.supportsRewindConversation === true && caps.supportsRewindFiles === true)
  }
}

/** Visible modes for one rewind menu. */
export function visibleModes(canRewind: boolean, capabilities: RewindCapabilities | undefined): readonly RewindMode[] {
  if (!canRewind) return []
  if (capabilities === undefined) return REWIND_MODES
  return REWIND_MODES.filter((mode) => modeAllowed(capabilities, mode))
}

/** Localized label of one rewind mode. */
export function modeLabel(mode: RewindMode, t: T): string {
  switch (mode) {
    case 'conversation': return t('rewind.modeConversation')
    case 'files': return t('rewind.modeFiles')
    case 'both': return t('rewind.modeBoth')
  }
}

/** Localized hint of one rewind mode. */
export function modeHint(mode: RewindMode, t: T): string {
  switch (mode) {
    case 'conversation': return t('rewind.hintConversation')
    case 'files': return t('rewind.hintFiles')
    case 'both': return t('rewind.hintBoth')
  }
}
