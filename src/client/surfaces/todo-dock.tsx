/**
 * Checklist dock for AAID Sessions.
 *
 * DSH's shipped todo dock reads the `todos` session projection, whose live
 * frames never reach this profile's browser even though the Host folds them
 * (verified on the acceptance lane). The Host therefore carries the same
 * checklist in the Session view and this dock renders it above the composer,
 * using the transcript's own `todo/write` snapshots: no extra stream, no
 * client-side folding.
 *
 * @module all-agents-in-dsh/client/surfaces/todo-dock
 */

import type { ReactNode } from 'react'
import { useState, useSyncExternalStore } from 'react'
import type { AaidTodoRowView } from '../../shared/protocol.js'
import type { AaidSessionStore } from '../store/session.js'

/** Props injected into the dock seat. */
export interface TodoDockProps {
  readonly store: AaidSessionStore
  readonly t: (key: string, values?: Readonly<Record<string, string | number>>) => string
}

/** One status mark. */
function StatusMark({ status }: { readonly status: AaidTodoRowView['status'] }): ReactNode {
  return (
    <span className="aaid-todo-mark" data-aaid-todo-status={status} aria-hidden="true">
      {status === 'completed' ? '✓' : status === 'in_progress' ? '•' : ''}
    </span>
  )
}

/** Render the latest checklist, or nothing before the agent writes one. */
export function TodoDock({ store, t }: TodoDockProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [open, setOpen] = useState(true)
  const todos = state.view?.todos ?? []
  if (todos.length === 0) return null
  const done = todos.filter((todo) => todo.status === 'completed').length
  return (
    <section className="aaid-todo-dock" data-testid="todo-panel" aria-label={t('todo.title')}>
      <header className="aaid-todo-header">
        <button type="button" className="aaid-todo-toggle" aria-expanded={open} onClick={() => { setOpen(!open) }}>
          <span className="aaid-todo-title">{t('todo.title')}</span>
          <span className="aaid-todo-progress">{t('todo.progress', { done, total: todos.length })}</span>
        </button>
      </header>
      {open && (
        <ul className="aaid-todo-list">
          {todos.map((todo, index) => (
            <li key={`${index}:${todo.content}`} className="aaid-todo-row" data-status={todo.status} data-aaid-todo-state={todo.status}>
              <StatusMark status={todo.status} />
              <span className="aaid-todo-content">{todo.content}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
