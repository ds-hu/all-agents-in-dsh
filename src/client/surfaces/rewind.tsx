/**
 * Rewind and fork, from one finished turn.
 *
 * Both actions start from the same boundary: the message that closes this
 * turn in the *external agent's* transcript. Rewind asks the daemon to
 * roll the agent's conversation and/or the workspace files back to that
 * point (DSH keeps its own transcript — only the agent's memory of it is
 * dropped, which the confirmation states in one line, because a
 * destructive action that looks like it erased the chat would be
 * alarming). Fork derives a new Session from that boundary; nothing is
 * sent by this surface itself.
 *
 * Capability gating mirrors the Host's `rewindAllowed` exactly, so the
 * menu never offers a mode the daemon will refuse: `conversation` needs
 * `supportsRewindConversation || supportsRewindBoth`, `files` needs
 * `supportsRewindFiles || supportsRewindBoth`, and `both` needs
 * `supportsRewindBoth || (conversation && files)`. The view's `canRewind`
 * is the coarse gate (any of the three flags); when no *specific* mode
 * detail has been projected, every mode whose capability cannot be ruled
 * out stays listed and the Host's own check remains the final word.
 * Unsupported modes are hidden, never disabled into a dead row.
 *
 * The confirmation modal carries the per-mode hint (`rewind.hintConversation`,
 * `rewind.hintFiles`, `rewind.hintBoth`, plus the `rewind.note` line and the
 * rewind/fork failure keys) and a destructive button.
 * There is no timeout anywhere: DSH's transcript is append-only, so the
 * rewind cannot be undone by waiting either.
 *
 * @module all-agents-in-dsh/client/surfaces/rewind
 */

import { useState } from 'react'
import type { ReactNode } from 'react'
import type { AaidProviderView } from '../../shared/protocol.js'
import { Menu, MenuItem } from '../ui/primitives.js'
import { Button, Modal, RiskConfirmation } from '../ui/dsh-ui.js'
import { ForkIcon, RewindIcon } from '../ui/icons.js'
import type { T } from './surface-types.js'

/** One rewind scope the daemon can roll back to. */
export type RewindMode = 'conversation' | 'files' | 'both'

/** Rewind scopes in menu order (least destructive first). */
const REWIND_MODES: readonly RewindMode[] = ['conversation', 'files', 'both']

/**
 * Per-mode capability flags, restated from {@link AaidProviderView} so
 * the menu can gate each mode independently of the coarse `canRewind`.
 */
export interface RewindCapabilities {
  /** Provider can rewind the conversation alone. */
  readonly supportsRewindConversation?: boolean
  /** Provider can rewind the workspace files alone. */
  readonly supportsRewindFiles?: boolean
  /** Provider can rewind conversation and files in one operation. */
  readonly supportsRewindBoth?: boolean
}

/** Props of {@link RewindMenu}. */
export interface RewindMenuProps {
  /** Coarse gate from the Session view (`canRewind`): any rewind supported. */
  readonly canRewind: boolean
  /**
   * Per-mode capability detail, when projected (the bound provider's
   * `supportsRewind*` flags). Omit to fall back to the coarse gate only.
   * Unsupported modes are hidden entirely.
   */
  readonly capabilities?: RewindCapabilities
  /** Apply the rewind at `mode`; rejects with the failure to show inline. */
  readonly onRewind: (mode: RewindMode) => Promise<void>
  /** Namespace translator (`aaid`). */
  readonly t: T
}

/** Props of {@link ForkButton}. */
export interface ForkButtonProps {
  /** Coarse gate from the Session view (`canFork`). */
  readonly canFork: boolean
  /** 1-based boundary turn to fork from. */
  readonly turn: number
  /** Fork a new Session from `turn`; rejects with the failure to show inline. */
  readonly onFork: (turn: number) => Promise<void>
  /** Namespace translator (`aaid`). */
  readonly t: T
}

/**
 * Whether capability flags allow one rewind mode.
 *
 * Mirrors the Host's `rewindAllowed`: `both` is available when the
 * provider advertises it directly *or* advertises the conversation and
 * files scopes separately.
 *
 * @param caps - per-mode capability flags.
 * @param mode - the scope in question.
 * @returns true when the provider can perform that scope.
 */
function modeAllowed(caps: RewindCapabilities, mode: RewindMode): boolean {
  switch (mode) {
    case 'conversation': return caps.supportsRewindConversation === true || caps.supportsRewindBoth === true
    case 'files': return caps.supportsRewindFiles === true || caps.supportsRewindBoth === true
    case 'both': return caps.supportsRewindBoth === true
      || (caps.supportsRewindConversation === true && caps.supportsRewindFiles === true)
  }
}

/**
 * Visible modes for one rewind menu.
 *
 * With per-mode detail, every unsupported mode is hidden. Without it the
 * coarse `canRewind` is all we know, so all three modes stay listed and
 * the Host's own capability check refuses an unsupported one inline —
 * hiding a supported mode on a guess would be worse.
 *
 * @param canRewind - the view's coarse gate.
 * @param capabilities - per-mode detail, when projected.
 * @returns the modes to offer, in menu order.
 */
export function visibleModes(canRewind: boolean, capabilities: RewindCapabilities | undefined): readonly RewindMode[] {
  if (!canRewind) return []
  if (capabilities === undefined) return REWIND_MODES
  return REWIND_MODES.filter((mode) => modeAllowed(capabilities, mode))
}

/**
 * Localized label of one rewind mode.
 *
 * @param mode - the rewind scope.
 * @param t - namespace translator.
 * @returns the mode label.
 */
export function modeLabel(mode: RewindMode, t: T): string {
  switch (mode) {
    case 'conversation': return t('rewind.modeConversation')
    case 'files': return t('rewind.modeFiles')
    case 'both': return t('rewind.modeBoth')
  }
}

/**
 * Localized hint of one rewind mode (the confirmation's one line).
 *
 * All three hints live in `ui/locales.ts` (`rewind.hintConversation`,
 * `rewind.hintFiles`, `rewind.hintBoth`).
 *
 * @param mode - the rewind scope.
 * @param t - namespace translator.
 * @returns the hint line.
 */
export function modeHint(mode: RewindMode, t: T): string {
  switch (mode) {
    case 'conversation': return t('rewind.hintConversation')
    case 'files': return t('rewind.hintFiles')
    case 'both': return t('rewind.hintBoth')
  }
}

/**
 * Readable failure text of a rejected action.
 *
 * @param cause - the rejection value.
 * @returns a non-empty message (never fabricated beyond "internal error").
 */
function messageOf(cause: unknown): string {
  if (cause instanceof Error && cause.message !== '') return cause.message
  if (typeof cause === 'string' && cause !== '') return cause
  return 'internal error'
}

/**
 * Header button opening the capability-gated rewind menu.
 *
 * Choosing a mode opens the confirmation modal (destructive button, the
 * mode's hint line, no timeout); the confirmed action runs and settles
 * back to the button, with failures shown inline under it. The whole
 * surface is null while `canRewind` is false or no mode is supported.
 *
 * @param props - coarse gate, optional per-mode detail, action and `t`.
 * @returns the button (+ menu/modal), or null when rewind is unavailable.
 */
export function RewindMenu(props: RewindMenuProps): ReactNode {
  const { canRewind, capabilities, onRewind, t } = props
  const [confirmMode, setConfirmMode] = useState<RewindMode | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [acknowledged, setAcknowledged] = useState(false)
  const modes = visibleModes(canRewind, capabilities)
  if (modes.length === 0) return null

  /** Confirm the pending mode: run it, then close on success only. */
  const confirm = (): void => {
    if (confirmMode === undefined || busy) return
    const mode = confirmMode
    setError(undefined)
    setBusy(true)
    void onRewind(mode).then(
      () => { setBusy(false); setConfirmMode(undefined) },
      (cause: unknown) => { setBusy(false); setError(messageOf(cause)) },
    )
  }

  return (
    <span data-aaid-rewind>
      <Menu
        placement="bottom-end"
        trigger={(
          <Button
            className="aaid-header-action"
            variant="ghost"
            size="sm"
            icon={<RewindIcon width={14} height={14} />}
            title={t('rewind.action')}
            aria-label={t('rewind.action')}
          >
            <span className="aaid-label">{t('rewind.action')}</span>
          </Button>
        )}
      >
        {modes.map((mode) => (
          <MenuItem
            key={mode}
            label={modeLabel(mode, t)}
            hint={modeHint(mode, t)}
            onSelect={() => { setError(undefined); setAcknowledged(false); setConfirmMode(mode) }}
          />
        ))}
      </Menu>
      <RiskConfirmation
        open={confirmMode !== undefined}
        title={t('rewind.action')}
        description={confirmMode === undefined ? t('rewind.note') : `${modeHint(confirmMode, t)} ${t('rewind.note')}`}
        acknowledgeLabel={t('rewind.acknowledge')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('common.close')}
        confirmLabel={confirmMode === undefined ? t('rewind.action') : modeLabel(confirmMode, t)}
        acknowledged={acknowledged}
        disabled={busy}
        onAcknowledgedChange={setAcknowledged}
        onCancel={() => { if (!busy) setConfirmMode(undefined) }}
        onConfirm={confirm}
      />
      {error !== undefined && confirmMode !== undefined && (
        <p className="aaid-error-text" role="alert">{t('rewind.failed', { message: error })}</p>
      )}
      {error !== undefined && confirmMode === undefined && (
        <p className="aaid-error-text" role="alert">
          {t('rewind.failed', { message: error })}
        </p>
      )}
    </span>
  )
}

/**
 * Header button deriving a new Session from one finished turn.
 *
 * Clicking asks for confirmation first (fork is not destructive, but it
 * does open a new Session, so a stray click should not spawn one). The
 * confirmed fork runs `onFork(turn)`; failures stay inline under the
 * button. Null while `canFork` is false.
 *
 * @param props - coarse gate, boundary turn, action and `t`.
 * @returns the button (+ confirm modal), or null when fork is unavailable.
 */
export function ForkButton(props: ForkButtonProps): ReactNode {
  const { canFork, turn, onFork, t } = props
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  if (!canFork) return null

  /** Confirm the fork: run it, then close on success only. */
  const confirm = (): void => {
    if (busy) return
    setError(undefined)
    setBusy(true)
    void onFork(turn).then(
      () => { setBusy(false); setConfirming(false) },
      (cause: unknown) => { setBusy(false); setError(messageOf(cause)) },
    )
  }

  return (
    <span data-aaid-fork>
      <Button
        className="aaid-header-action"
        variant="ghost"
        size="sm"
        icon={<ForkIcon width={14} height={14} />}
        title={t('fork.action')}
        aria-label={t('fork.action')}
        disabled={busy}
        onClick={() => { setError(undefined); setConfirming(true) }}
      >
        <span className="aaid-label">{t('fork.action')}</span>
      </Button>
      <Modal
        open={confirming}
        title={t('fork.action')}
        closeLabel={t('common.close')}
        onClose={() => { if (!busy) setConfirming(false) }}
        footer={(
          <>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { setConfirming(false) }}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="sm" disabled={busy} onClick={confirm}>
              {t('fork.action')}
            </Button>
          </>
        )}
      >
        <p className="aaid-note">{t('fork.confirm')}</p>
        {error !== undefined && (
          <p className="aaid-error-text" role="alert">
            {t('fork.failed', { message: error })}
          </p>
        )}
      </Modal>
      {error !== undefined && !confirming && (
        <p className="aaid-error-text" role="alert">
          {t('fork.failed', { message: error })}
        </p>
      )}
    </span>
  )
}
