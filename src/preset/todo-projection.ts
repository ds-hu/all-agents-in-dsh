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
import { appendFileSync } from 'node:fs'
import { z } from 'zod'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo/client'

/** Cordis plugin name of this row. */
export const name = 'all-agents-in-dsh/preset/todo-projection'

/** Append one projection-row line to the optional acceptance trace; never throws. */
function trace(message: string): void {
  const file = process.env['AAID_TRACE_FILE']
  if (file === undefined || file.length === 0) return
  try { appendFileSync(file, `${new Date().toISOString()} pid=${process.pid} todo-projection ${message}\n`) } catch { /* diagnostic only */ }
}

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
  trace('apply')
  const projections = ctx.get('sessionProjections')
  if (projections === undefined) {
    trace('sessionProjections missing')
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
  }).then(
    () => { trace('registered') },
    (error: unknown) => { trace(`register failed: ${error instanceof Error ? error.message : String(error)}`) },
  )
}
