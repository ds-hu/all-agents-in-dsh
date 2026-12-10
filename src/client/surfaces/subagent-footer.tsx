/**
 * Provider sub-agent footer: the external agent's own sub-agents, as rows.
 *
 * Renders `view.subagents` from the Session store — never fabricated rows:
 * a row exists only when the Host mirrored one, and the footer disappears
 * entirely when the store reports none (including before the first view
 * lands). Mirrored rows whose DSH child Session exists open that child on
 * click; rows without a mirror are display-only, so a click does nothing
 * rather than opening a Session that does not exist.
 *
 * Each row carries a per-row menu with the two managed actions the wire
 * contract offers — detach and archive — which call the store wrappers
 * directly (the surface never fetches). The menu is offered only for
 * Paseo-managed rows: detach/archive act on a managed Paseo agent, and
 * the protocol's `subagents.detach`/`subagents.archive` dispatch is not
 * served for provider-native rows yet. A failure is shown inline under
 * the footer and clears on the next attempt.
 *
 * Cell: `conversation.session.header.actions.subagent.footer` (inside the
 * shipped catalog dropdown, below the native tree).
 *
 * @module all-agents-in-dsh/client/surfaces/subagent-footer
 */

import { useState } from 'react'
import type { ReactNode } from 'react'
import type { AaidSubagentRowView } from '../../shared/protocol.js'
import type { AaidSessionStore } from '../store/session.js'
import { Menu, MenuItem, StateDot, type AaidStateDotState } from '../ui/primitives.js'
import { SubagentIcon } from '../ui/icons.js'
import type { T } from './surface-types.js'

/** Props of {@link SubagentFooter}. */
export interface SubagentFooterProps {
  /** Per-Session read model + action wrappers for this Session. */
  readonly store: AaidSessionStore
  /** Namespace translator (`aaid`). */
  readonly t: T
  /** Open a mirrored child Session (main view or side pane, owner's call). */
  readonly onOpen: (childSessionId: string) => void
}

/**
 * Map one provider status onto the kit's status-dot language.
 *
 * @param status - provider lifecycle state.
 * @returns the dot state.
 */
function dotState(status: AaidSubagentRowView['status']): AaidStateDotState {
  switch (status) {
    case 'running': return 'ongoing'
    case 'completed': return 'done'
    case 'failed': return 'error'
    case 'canceled': return 'idle'
  }
}

/**
 * Localized word for one provider status (also the dot's accessible name).
 *
 * `subagent.statusRunning` exists; the other three statuses have no key
 * yet, so they fall back to English words until their keys land.
 *
 * @param status - provider lifecycle state.
 * @param t - namespace translator.
 * @returns the status word.
 */
function statusWord(status: AaidSubagentRowView['status'], t: T): string {
  switch (status) {
    case 'running': return t('subagent.statusRunning')
    case 'completed': return t('subagent.statusCompleted') // TODO(locale): subagent.statusCompleted
    case 'failed': return t('subagent.statusFailed') // TODO(locale): subagent.statusFailed
    case 'canceled': return t('subagent.statusCanceled') // TODO(locale): subagent.statusCanceled
  }
}

/**
 * The row's primary line: provider title, else subtitle, else the id.
 *
 * Provider text is display-only and never re-derived, so a title that is
 * empty or blank falls through. The last resort is `row.id` — the
 * provider-side identity `subagentsPayload` sets alongside `paseoId` —
 * never a fabricated "untitled" label.
 *
 * @param row - provider sub-agent row.
 * @returns the label to draw.
 */
function rowLabel(row: AaidSubagentRowView): string {
  const title = row.title?.trim()
  if (title !== undefined && title !== '') return title
  const subtitle = row.subtitle?.trim()
  if (subtitle !== undefined && subtitle !== '') return subtitle
  return row.id
}

/**
 * Provider/kind meta of one row, when the wire carries it.
 *
 * The protocol row has no provider field today (the normalizer keeps one,
 * `provider`, and `managed` marks Paseo-managed continuable children), so
 * this reads `mode`/`managed` only: `continuable` rows are the managed
 * kind, `one-shot` rows are read-only mirrors.
 *
 * @param row - provider sub-agent row.
 * @param t - namespace translator.
 * @returns the meta text, or undefined when the row carries no kind info.
 */
function rowMeta(row: AaidSubagentRowView, t: T): string | undefined {
  if (row.mode === 'continuable' || row.managed === true) return t('subagent.kindManaged') // TODO(locale): subagent.kindManaged
  if (row.mode === 'one-shot') return t('subagent.kindOneShot') // TODO(locale): subagent.kindOneShot
  return undefined
}

/**
 * Render the provider sub-agent rows.
 *
 * @param props - Session store, translator and the open-child callback.
 * @returns the footer, or null while every row is hidden or none exist.
 */
export function SubagentFooter(props: SubagentFooterProps): ReactNode {
  const { store, t, onOpen } = props
  const [busyId, setBusyId] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const rows = store.getSnapshot().view?.subagents?.filter((row) => !row.hidden) ?? []
  if (rows.length === 0) return null

  /**
   * Run one managed action (detach/archive) for one row.
   *
   * The store wrapper never rejects (failures come back as an `ok: false`
   * envelope and are also recorded on the store), so a rejection here can
   * only be a programming error — it still surfaces inline instead of
   * unmounting the footer.
   *
   * @param row - the row the action targets (`row.id` is the sub-agent id
   *   the `subagents.detach`/`subagents.archive` actions take).
   * @param action - which store action to call.
   */
  const run = (row: AaidSubagentRowView, action: 'detach' | 'archive'): void => {
    setError(undefined)
    setBusyId(row.id)
    void (async () => {
      try {
        const response = action === 'detach' ? await store.subagentDetach(row.id) : await store.subagentArchive(row.id)
        if (!response.ok) setError(response.error)
      } catch (cause) {
        setError(cause instanceof Error && cause.message !== '' ? cause.message : 'internal error')
      } finally {
        setBusyId(undefined)
      }
    })()
  }

  return (
    <div className="aaid-track" data-aaid-subagents role="group" aria-label={t('subagent.title')}>
      <div className="aaid-track-head">
        <SubagentIcon width={14} height={14} />
        <span className="aaid-track-title">{t('subagent.title')}</span>
        <span className="aaid-track-count">{rows.length}</span>
      </div>
      <ul className="aaid-track-list">
        {rows.map((row) => {
          const label = rowLabel(row)
          const word = statusWord(row.status, t)
          const meta = rowMeta(row, t)
          const childSessionId = row.childSessionId?.trim()
          const openable = childSessionId !== undefined && childSessionId !== ''
          const managed = row.managed === true || row.mode === 'continuable'
          return (
            <li key={row.id} className="aaid-track-row" data-aaid-subagent-row data-aaid-status={row.status}>
              <StateDot state={dotState(row.status)} label={word} />
              <button
                type="button"
                className="aaid-btn"
                data-aaid-variant="ghost"
                data-aaid-size="sm"
                disabled={!openable}
                title={openable ? childSessionId : label}
                aria-label={openable ? label : undefined}
                onClick={() => { if (openable) onOpen(childSessionId) }}
              >
                <span className="aaid-label">{label}</span>
              </button>
              <span className="aaid-badge" data-aaid-badge>{word}</span>
              {meta !== undefined && <span className="aaid-note">{meta}</span>}
              {openable && <span className="aaid-note">{childSessionId}</span>}
              {managed && (
                <Menu
                  placement="bottom-end"
                  trigger={(
                    <button
                      type="button"
                      className="aaid-iconbtn"
                      aria-label={t('subagent.menu')} // TODO(locale): subagent.menu
                      title={t('subagent.menu')}
                      disabled={busyId === row.id}
                    >
                      <SubagentIcon width={14} height={14} />
                    </button>
                  )}
                >
                  <MenuItem
                    label={t('subagent.detach')}
                    disabled={busyId === row.id}
                    onSelect={() => { run(row, 'detach') }}
                  />
                  <MenuItem
                    label={t('subagent.archive')}
                    disabled={busyId === row.id}
                    onSelect={() => { run(row, 'archive') }}
                  />
                </Menu>
              )}
            </li>
          )
        })}
      </ul>
      {error !== undefined && (
        <p className="aaid-error-text" role="alert">
          {t('subagent.failed', { message: error })} {/* TODO(locale): subagent.failed */}
        </p>
      )}
    </div>
  )
}
