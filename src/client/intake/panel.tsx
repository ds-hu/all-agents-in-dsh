/**
 * The agent-command panel: what the `+` entry opens.
 *
 * Paseo parity means the composer's own `+` button can reach the external agent's
 * command list. DSH's `+` opens the shipped command menu, and a client-only
 * command (a `commandUi` contribution) is the only kind of row that menu can carry
 * without a Host descriptor — so the `+` entry is one of those and this panel is
 * what it runs.
 *
 * Why a panel instead of re-opening the shipped `/` menu: the menu is a private
 * surface of the input shell (it renders its own rows, so this bundle can neither
 * annotate them nor keep them open after a pick). A `Modal` is the shipped dialog
 * primitive, so the panel still looks and behaves like the rest of the UI while
 * this bundle owns the rows — which is what makes the acceptance markers below
 * possible at all.
 *
 * The panel is a *view*: every state it renders is read from the projection, and
 * every gesture goes through {@link IntakeActions}, which is what puts the
 * reference into the composer.
 *
 * @module all-agents-in-dsh/client/intake/panel
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'
import { Modal, rankByName } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidCommandView } from '../../shared/control.js'
import type { SessionSeat } from '../slots.js'
import type { AaidClientStore } from '../store.js'
import type { IntakeActions } from './actions.js'
import { CommandGlyph, SkillGlyph } from './glyphs.js'
import type { IntakePanelState } from './ui-state.js'

/** Props of the panel: the session seat, the read model, the area's actions and the copy. */
export type AgentCommandPanelProps = SessionSeat & PropsLocale<'aaid.intake'> & {
  /** Read model that also owns the event stream. */
  readonly aaid: AaidClientStore
  /** Panel open/close state (written by the `+` entry). */
  readonly ui: IntakePanelState
  /** The area's behavior. */
  readonly intake: IntakeActions
}

/** What the catalog read is doing right now. */
type LoadState = 'idle' | 'loading' | 'ready'

/**
 * Render one Session's agent-command panel.
 *
 * Mounted into the composer's overlay list slot, so it exists for every Session
 * and renders nothing until that Session's panel is opened.
 *
 * @param props - session seat, read model, actions and copy.
 * @returns the dialog while open, otherwise null.
 */
export function AgentCommandPanel({ sessionId, aaid, ui, intake, t }: AgentCommandPanelProps) {
  const open = useSyncExternalStore(ui.subscribe, () => ui.isOpen(sessionId), () => false)
  const control = useSyncExternalStore(aaid.subscribe, () => aaid.control(sessionId), () => undefined)
  const session = useSyncExternalStore(aaid.subscribe, () => aaid.session(sessionId), () => undefined)
  const [query, setQuery] = useState('')
  const [load, setLoad] = useState<LoadState>('idle')
  const [highlight, setHighlight] = useState(0)
  const searchRef = useRef<HTMLInputElement>(null)

  const close = useCallback(() => { intake.close(sessionId) }, [intake, sessionId])

  useEffect(() => {
    if (!open) return
    // A fresh opening starts from a clean query and a clean read: the catalog may
    // have changed since the last time (the agent publishes commands per turn).
    setQuery('')
    setHighlight(0)
    setLoad('loading')
    const controller = new AbortController()
    void intake.load(sessionId, controller.signal).then(
      () => { if (!controller.signal.aborted) setLoad('ready') },
      () => { if (!controller.signal.aborted) setLoad('ready') },
    )
    searchRef.current?.focus()
    return () => { controller.abort() }
  }, [open, intake, sessionId])

  const rows = control?.commands ?? []
  const matches = useMemo(() => rankByName(rows, query), [rows, query])
  const highlighted = matches.length === 0 ? -1 : Math.min(highlight, matches.length - 1)

  const pick = useCallback((row: AaidCommandView) => { intake.pick(sessionId, row.name) }, [intake, sessionId])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (matches.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((current) => {
        const from = Math.min(current, matches.length - 1)
        return (from + step + matches.length) % matches.length
      })
      return
    }
    if (event.key === 'Enter') {
      const row = matches[highlighted]
      if (row === undefined) return
      event.preventDefault()
      pick(row)
    }
  }, [matches, highlighted, pick])

  if (!open) return null
  const started = session?.binding !== undefined
  const failed = control?.commandsStatus === 'error'
  return (
    <Modal
      open={open}
      onClose={close}
      title={t('panel.title')}
      closeLabel={t('panel.close')}
      description={t('panel.description')}
      footer={<span className="aaid-intake-count">{t('panel.count', { count: matches.length })}</span>}
    >
      <div className="aaid-intake-body" data-aaid-plus-agent-command="" data-aaid-command-list={sessionId}>
        {/* A native input, not the shared `Input` atom: the panel owns focus (it
            must land in the search box the moment the dialog opens) and the atom
            does not forward a ref. The stylesheet keeps the atom's own look. */}
        <input
          ref={searchRef}
          type="text"
          className="aaid-intake-search"
          data-aaid-intake-search=""
          value={query}
          placeholder={t('panel.search')}
          aria-label={t('panel.search')}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => { setQuery(event.target.value); setHighlight(0) }}
          onKeyDown={onKeyDown}
        />
        {matches.length > 0 ? (
          <ul className="aaid-intake-list" role="listbox" aria-label={t('panel.title')}>
            {matches.map((row, index) => (
              <li key={`${row.kind}:${row.name}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={index === highlighted}
                  className={index === highlighted ? 'aaid-intake-row aaid-intake-row-active' : 'aaid-intake-row'}
                  data-aaid-command-row=""
                  data-aaid-command-kind={row.kind}
                  data-aaid-command-name={row.name}
                  onMouseEnter={() => { setHighlight(index) }}
                  onClick={() => { pick(row) }}
                >
                  <span className="aaid-intake-row-glyph">
                    {row.kind === 'skill' ? <SkillGlyph size={14} /> : <CommandGlyph size={14} />}
                  </span>
                  <span className="aaid-intake-row-text">
                    <span className="aaid-intake-row-name">
                      /{row.name}
                      {row.argumentHint.length === 0 ? null : <span className="aaid-intake-row-hint">{row.argumentHint}</span>}
                    </span>
                    {row.description.length === 0 ? null : <span className="aaid-intake-row-detail">{row.description}</span>}
                  </span>
                  <span className="aaid-intake-row-kind">
                    {row.kind === 'skill' ? t('panel.kind.skill') : t('panel.kind.command')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : failed ? (
          <p className="aaid-intake-note aaid-intake-note-error" role="alert">
            {t('panel.error', { error: control?.commandsError ?? '' })}
          </p>
        ) : load === 'loading' ? (
          <p className="aaid-intake-note">{t('panel.loading')}</p>
        ) : !started ? (
          <p className="aaid-intake-note">{t('panel.notStarted')}</p>
        ) : (
          <p className="aaid-intake-note">{query.length === 0 ? t('panel.empty') : t('panel.noMatch')}</p>
        )}
      </div>
    </Modal>
  )
}
