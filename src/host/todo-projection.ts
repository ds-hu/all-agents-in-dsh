/**
 * Register the `todos` session projection for AAID sessions.
 *
 * DSH's shipped todo dock reads the `todos` projection, registered by the
 * `tool-todo` row. The AAID preset deliberately mounts no DSH tool rows, so
 * that unit does not exist in its sessions and the dock renders nothing even
 * though the Host writes native `todo/write` snapshots.
 *
 * The registration lives on the Host scope (not the preset scope) because the
 * Session Controller publishes projection baselines and live frames from the
 * Host registry; a preset-scoped registration is readable on demand but never
 * reaches the browser. It is projection-only: no `todo_write` tool and no
 * harness reminder, so the external agent still sees none of DSH's tools.
 *
 * The fold mirrors `@deepseek-ai/dsh-tool-todo`: latest whole-list snapshot,
 * cleared by the next `turn/start`; the finished checklist stays visible after
 * a turn ends.
 *
 * @module all-agents-in-dsh/host/todo-projection
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo/client'

/** Wire shape of one checklist row. */
const todoItemSchema = z.object({
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
})

/** Whole-list snapshot or the pre-first-write `null`. */
const todosSchema = z.union([z.array(todoItemSchema), z.null()])

/**
 * Register the projection-only todo unit on the Host scope.
 *
 * @param ctx - the Host context; its lifetime owns the registration.
 * @param onError - reports a registration failure without failing the Host.
 */
export function registerTodoProjection(ctx: Context, onError: (error: unknown) => void): void {
  ctx.inject(['sessionProjections'], (scope) => {
    void scope.sessionProjections.register<'todos', TodoItem[] | null>({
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
    }).catch(onError)
  })
}
