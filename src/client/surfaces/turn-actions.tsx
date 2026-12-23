/**
 * Per-turn Rewind and Fork controls in `conversation.chat.assistant-actions`.
 *
 * Matches DSH's native `MessageIconActions` row (28px ghost icon buttons with
 * bottom `Tooltip`, `data-unavailable` when no persisted boundary matches the
 * turn, and `data-action-ongoing` while a menu/modal/request is active so
 * hover-only historical rows stay revealed).
 *
 * Resolves the owning `dshTurn` straight from `useChat` (`turn-tail` node
 * whose `closing.finalNode.messageId === messageId`) — zero DOM scraping.
 *
 * @module all-agents-in-dsh/client/surfaces/turn-actions
 */

import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidSessionStore } from '../store/session.js'
import {
  Button,
  IconBranchOutlineRegular,
  Menu,
  MenuItemButton,
  Modal,
  RiskConfirmation,
  Tooltip,
} from '../ui/dsh-ui.js'
import { RewindIcon } from '../ui/icons.js'
import {
  modeHint,
  modeLabel,
  visibleModes,
  type RewindCapabilities,
  type RewindMode,
} from './rewind.js'
import type { T } from './surface-types.js'
import {
  boundaryForTurn,
  turnOfAssistantMessage,
  type ChatSnapshotLike,
} from './turn-actions-logic.js'

/** Selector hook supplied by DSH's session standard kit. */
export type UseChatLike = <R>(selector: (snapshot: ChatSnapshotLike) => R) => R

/** Shared props for both per-turn assistant actions. */
export interface TurnActionProps {
  readonly messageId?: string
  readonly useChat?: UseChatLike
  readonly store: AaidSessionStore
  readonly getCapabilities?: (providerId: string | undefined) => RewindCapabilities | undefined
  readonly onOpenSession?: (sessionId: string) => void
  readonly t: T
}

function messageOf(cause: unknown): string {
  if (cause instanceof Error && cause.message !== '') return cause.message
  if (typeof cause === 'string' && cause !== '') return cause
  return 'internal error'
}

function resolveTurn(useChat: UseChatLike | undefined, messageId: string | undefined): number | undefined {
  if (useChat === undefined) return undefined
  return useChat(snapshot => turnOfAssistantMessage(snapshot, messageId)?.turn)
}

/**
 * Per-turn Rewind action (`conversation.chat.assistant-actions`, order 19).
 * Hidden when the bound provider supports no rewind scopes.
 */
export function AaidRewindAction({ messageId, useChat, store, getCapabilities, t }: TurnActionProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const turn = resolveTurn(useChat, messageId)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmMode, setConfirmMode] = useState<RewindMode | undefined>(undefined)
  const [acknowledged, setAcknowledged] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const view = state.view
  if (view === undefined || turn === undefined) return null
  const providerId = view.binding?.providerId ?? view.draft?.providerId
  const modes = visibleModes(view.canRewind, getCapabilities?.(providerId))
  if (modes.length === 0) return null

  const boundary = boundaryForTurn(view, turn)
  const active = isTurnActive(view.turnState)
  const unavailable = boundary === undefined || active
  const label = unavailable
    ? (active ? t('composer.locked') : t('rewind.unavailable'))
    : t('rewind.action')
  const ongoing = menuOpen || confirmMode !== undefined || busy

  const confirm = (): void => {
    if (confirmMode === undefined || busy || boundary === undefined) return
    const mode = confirmMode
    setError(undefined)
    setBusy(true)
    void store.applyRewind(turn, mode).then(
      (response) => {
        setBusy(false)
        if (response.ok) setConfirmMode(undefined)
        else setError(response.error)
      },
      (cause: unknown) => {
        setBusy(false)
        setError(messageOf(cause))
      },
    )
  }

  return (
    <span
      className="aaid-turn-action-wrap"
      data-aaid-rewind
      data-aaid-turn={turn}
      data-action-ongoing={ongoing ? '' : undefined}
    >
      {unavailable ? (
        <Tooltip label={label} side="bottom" openOnClick portal>
          <button
            type="button"
            className="aaid-turn-action"
            aria-label={t('rewind.action')}
            aria-disabled="true"
            data-unavailable="true"
          >
            <RewindIcon width={15} height={15} />
          </button>
        </Tooltip>
      ) : (
        <Menu
          portal
          side="top"
          align="start"
          autoFocus
          open={menuOpen}
          onClose={() => { setMenuOpen(false) }}
          anchor={(
            <button
              type="button"
              className="aaid-turn-action"
              aria-label={t('rewind.action')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title={t('rewind.action')}
              disabled={busy}
              onClick={() => { setMenuOpen(!menuOpen) }}
            >
              <RewindIcon width={15} height={15} />
            </button>
          )}
        >
          {modes.map((mode) => (
            <MenuItemButton
              key={mode}
              onSelect={() => {
                setMenuOpen(false)
                setError(undefined)
                setAcknowledged(false)
                setConfirmMode(mode)
              }}
            >
              <span className="aaid-menu-item-body">
                <span className="aaid-menu-item-title">{modeLabel(mode, t)}</span>
                <span className="aaid-menu-item-hint">{modeHint(mode, t)}</span>
              </span>
            </MenuItemButton>
          ))}
        </Menu>
      )}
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
      {error !== undefined && (
        <span className="aaid-error-text aaid-turn-action-error" role="alert">
          {t('rewind.failed', { message: error })}
        </span>
      )}
    </span>
  )
}

/**
 * Per-turn Fork action (`conversation.chat.assistant-actions`, order 20).
 * Replaces DSH's native branch button on AAID sessions so forks always keep
 * the `aaid` preset and provider handoff `seedPrompt`.
 */
export function AaidForkAction({ messageId, useChat, store, onOpenSession, t }: TurnActionProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const turn = resolveTurn(useChat, messageId)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const view = state.view
  if (view === undefined || turn === undefined) return null
  const boundary = boundaryForTurn(view, turn)
  const active = isTurnActive(view.turnState)
  const unavailable = !view.canFork || boundary === undefined || active
  const label = unavailable
    ? (active ? t('composer.locked') : t('fork.unavailable'))
    : t('fork.action')
  const ongoing = confirming || busy

  const confirm = (): void => {
    if (busy || unavailable) return
    setError(undefined)
    setBusy(true)
    void store.forkContext(turn).then(
      (response) => {
        setBusy(false)
        if (!response.ok) {
          setError(response.error)
          return
        }
        setConfirming(false)
        if (response.value.sessionId !== undefined) onOpenSession?.(response.value.sessionId)
      },
      (cause: unknown) => {
        setBusy(false)
        setError(messageOf(cause))
      },
    )
  }

  return (
    <span
      className="aaid-turn-action-wrap"
      data-action-ongoing={ongoing ? '' : undefined}
    >
      <Tooltip label={label} side="bottom" openOnClick={unavailable} portal>
        <button
          type="button"
          className="aaid-turn-action"
          data-aaid-fork
          data-aaid-turn={turn}
          aria-label={t('fork.action')}
          aria-disabled={unavailable || undefined}
          data-unavailable={unavailable || undefined}
          disabled={busy}
          onClick={unavailable ? undefined : () => { setError(undefined); setConfirming(true) }}
        >
          <IconBranchOutlineRegular size={16} />
        </button>
      </Tooltip>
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
    </span>
  )
}
