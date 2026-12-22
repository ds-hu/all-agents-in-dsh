/**
 * The `todos` projection for the AAID preset scope.
 *
 * DSH's shipped todo dock reads the `todos` session projection, and that unit
 * is registered by the `tool-todo` row. The AAID preset deliberately mounts no
 * tool rows — the external agent brings its own tools — so the projection is
 * missing in this scope and the dock renders nothing even though the Host
 * writes native `todo/write` snapshots. This row restores only the projection:
 * no `todo_write` tool, no harness reminder, nothing the external agent sees.
 *
 * The fold mirrors `@deepseek-ai/dsh-tool-todo`: latest whole-list snapshot,
 * cleared by the next `turn/start`; the finished checklist stays visible after
 * a turn ends.
 *
 * @module all-agents-in-dsh/preset/todo-projection
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo/client'

/** Cordis plugin name of this row. */
export const name = 'all-agents-in-dsh/preset/todo-projection'

/** The preset scope supplies the session projection registry. */
export const inject = ['sessionProjections']

/** Wire shape of one checklist row. */
const todoItemSchema = z.object({
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
})

/** Whole-list snapshot or the pre-first-write `null`. */
const todosSchema = z.union([z.array(todoItemSchema), z.null()])

/**
 * Register the projection-only todo unit.
 *
 * @param ctx - the preset scope's context; its lifetime owns the registration.
 */
export function apply(ctx: Context): void {
  const projections = ctx.get('sessionProjections')
  if (projections === undefined) {
    ctx.logger?.warn?.('all-agents-in-dsh/preset/todo-projection: sessionProjections is not loaded')
    return
  }
  void projections.register<'todos', TodoItem[] | null>({
    key: 'todos',
    stateSchema: todosSchema,
    init: () => null,
    apply: (state, event) => {
      if (event.type === 'todo/write') return event.data.todos
      if (event.type === 'turn/start') return null
      return state
    },
    wire: { viewSchema: todosSchema, view: (state) => state, summary: false },
    stateVersion: 2,
  })
}
