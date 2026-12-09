/**
 * What an AAID Session writes into its **own** log beyond the plugin's records.
 *
 * Three structures exist in DSH that a first-party tool would write, and that an
 * external agent cannot write for itself because it has no DSH Session:
 *
 * * the native TODO checklist (`todo/write`), which the harness folds into the
 *   `todos` projection and its own checklist UI renders;
 * * the sub-agent catalog (`subagent/catalog`), which is how the transcript
 *   shows "this agent spawned children" as native rows.
 *
 * The per-turn usage and metric rows are deliberately *not* here: they are not
 * Session events, they describe one turn rather than the Session's structure, and
 * the turn bridge is what sees `turn_completed`. They are mapped in `turns.ts`.
 *
 * This module owns exactly those writes and the mapping into DSH's vocabulary.
 * It deliberately knows nothing about turns, permissions or the daemon: the turn
 * bridge decides *when* a structure changed, and this module decides *what the
 * Session log says about it*. That split is what keeps "the agent's plan changed"
 * from turning into another hundred lines inside `turns.ts`.
 *
 * Why the bridge must re-assert the TODO list: `dsh-tool-todo` clears the `todos`
 * projection on `turn/start` (a standing plan belongs to one turn). The external
 * agent's plan does not: it is state of the remote process and survives as long
 * as that process does. A step that did not re-assert it would leave the
 * checklist empty for the whole conversation while the agent still believes it
 * has a plan, so {@link SessionStructures.reassertTodos} is called at every step
 * start and the last known list is appended again.
 *
 * @module all-agents-in-dsh/host/session-structures
 */

import { createHash } from 'node:crypto'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import type { DiagnosticLog } from './log.js'
// Side-effect import: the two SessionEventMap merges this module writes through.
import './native-events.js'
import { externalCatalogEntry, todoWritePayload, type ExternalSubagentCatalogEvent, type TodoItem } from './native-events.js'
import type { PaseoSubagentDescriptor, PaseoTaskItem } from './paseo/model.js'

/** Agent shape this module needs; declared structurally so it owns no registry. */
interface AgentLike {
  readonly session?: Session
}

/** Everything the structure writer needs from the Host. */
export interface StructureEnvironment {
  readonly log: DiagnosticLog
  /** Live Agent lookup by Session id; the Session log is the write target. */
  readonly resolveAgent: (sessionId: string) => unknown
}

/**
 * Map the external agent's plan rows into DSH's checklist vocabulary.
 *
 * `activeForm` wins for the row text because that is the wording the provider
 * shows while the row is the active step ("Running tests" rather than "Run the
 * tests"); `text` is the fallback for providers that publish a plan without one.
 * Providers that report only `completed` (the ACP-plan shape) get the two-state
 * mapping DSH's three-state enum needs; providers that report a real status keep
 * it, so a row can stay `in_progress` across updates.
 *
 * @param items - plan rows as the daemon reported them.
 * @returns the checklist, in provider order.
 */
export function todoItemsOf(items: readonly PaseoTaskItem[]): TodoItem[] {
  const rows: TodoItem[] = []
  for (const item of items) {
    const content = (item.activeForm ?? item.text ?? '').trim()
    if (content.length === 0) continue
    rows.push({ content, status: todoStatusOf(item) })
  }
  return rows
}

/** Normalize one provider row's lifecycle into DSH's three states. */
function todoStatusOf(item: PaseoTaskItem): TodoItem['status'] {
  if (item.status === 'pending' || item.status === 'in_progress' || item.status === 'completed') return item.status
  return item.completed === true ? 'completed' : 'pending'
}

/** Stable short hash for one provider-side identity. */
function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 8)
}

/**
 * The catalog name of one mirrored external child.
 *
 * DSH requires `/^[a-z][a-z0-9-]{0,31}$/` and forbids `lead`, and the name must be
 * stable because it is the row's identity for a person scanning the transcript.
 * A provider id is opaque (`subagent-2f1c…`, a UUID, sometimes a path), so it is
 * hashed instead of sanitized: two ids that differ only in punctuation must not
 * collapse into one name.
 *
 * @param paseoSubagentId - provider-side id.
 * @returns a legal, stable agent name.
 */
export function mirroredSubagentName(paseoSubagentId: string): string {
  return `paseo-${shortHash(paseoSubagentId)}`
}

/**
 * The catalog child id of one mirrored external child.
 *
 * No DSH Session exists behind an external child, so this id is a synthetic
 * `SessionId`. It is derived from the provider id (not random) so a replay after a
 * reconnect produces the same identity, and it is restricted to `[a-z0-9-]` so it
 * can never be mistaken for a real Session path.
 *
 * @param paseoSubagentId - provider-side id.
 * @returns the branded child id.
 */
export function mirroredSubagentChildId(paseoSubagentId: string): SessionIdType {
  return SessionId(`paseo-subagent-${shortHash(paseoSubagentId)}`)
}

/**
 * Build one external catalog entry from a provider sub-agent descriptor.
 *
 * @param descriptor - provider sub-agent row.
 * @returns the payload to append, or undefined when the provider gave no id.
 */
export function subagentCatalogEntryOf(descriptor: PaseoSubagentDescriptor): ExternalSubagentCatalogEvent | undefined {
  const id = typeof descriptor.id === 'string' ? descriptor.id.trim() : ''
  if (id.length === 0) return undefined
  const label = typeof descriptor.title === 'string' ? descriptor.title.trim() : ''
  const createdAt = Number.isFinite(descriptor.createdAt) ? Math.trunc(descriptor.createdAt) : 0
  return externalCatalogEntry({
    childId: mirroredSubagentChildId(id),
    // `childCreatedAt` must be a non-negative integer; a provider that reports no
    // epoch (0) still needs a stable number, so ordering falls back to 0.
    childCreatedAt: Math.max(0, createdAt),
    name: mirroredSubagentName(id),
    ...(label.length === 0 ? {} : { label }),
  })
}

/** One remembered TODO snapshot. */
interface TodoSnapshot {
  /** Serialized list; equality of this string is the "nothing changed" test. */
  readonly key: string
  readonly items: readonly TodoItem[]
}

/**
 * Writes the native Session structures of one AAID conversation.
 *
 * One instance serves every Session; state is keyed by Session id and dropped
 * when the conversation closes, so a Host that has run for days does not
 * accumulate a checklist per Session it ever opened.
 */
export class SessionStructures {
  /** Last list each Session wrote, so an unchanged plan writes nothing. */
  private readonly lastTodos = new Map<string, TodoSnapshot>()

  constructor(private readonly env: StructureEnvironment) {}

  /**
   * Append the agent's current TODO list, unless it is the one already written.
   *
   * Empty lists are honored: a provider that clears its plan ("everything done")
   * must clear the checklist too. What is *not* honored is a list whose write
   * cannot reach a live Session — remembering it would leave the checklist
   * permanently empty, because the next step would compare the agent's list with
   * the remembered one and skip the write.
   *
   * @param sessionId - DSH Session that owns the conversation.
   * @param items - plan rows as the daemon reported them.
   * @returns whether a `todo/write` event was appended.
   */
  publishTodos(sessionId: string, items: readonly PaseoTaskItem[]): boolean {
    const todos = todoItemsOf(items)
    const key = JSON.stringify(todos)
    const previous = this.lastTodos.get(sessionId)
    if (previous !== undefined && previous.key === key) return false
    const session = this.sessionOf(sessionId)
    if (session === undefined) {
      this.env.log.add('debug', `aaid: no live Session ${sessionId} for todo/write (${todos.length} row(s))`)
      return false
    }
    if (!this.appendTodos(sessionId, session, todos)) return false
    this.lastTodos.set(sessionId, { key, items: todos })
    this.env.log.add('info', `aaid: todo/write for ${sessionId}: ${describeCounts(todos)}`)
    return true
  }

  /**
   * Re-append the last known list, called at the start of every step.
   *
   * DSH clears the `todos` projection on `turn/start`, so without this line the
   * native checklist would vanish on the second turn of a conversation whose
   * agent still reports the same plan.
   *
   * @param sessionId - DSH Session that owns the conversation.
   * @returns whether the list was re-appended.
   */
  reassertTodos(sessionId: string): boolean {
    const snapshot = this.lastTodos.get(sessionId)
    if (snapshot === undefined || snapshot.items.length === 0) return false
    const session = this.sessionOf(sessionId)
    if (session === undefined) return false
    if (!this.appendTodos(sessionId, session, snapshot.items)) return false
    this.env.log.add('debug', `aaid: re-asserted ${snapshot.items.length} todo row(s) for ${sessionId}`)
    return true
  }

  /**
   * Mirror provider-native sub-agents as native catalog rows.
   *
   * The catalog is identity-only (status lives in the mirrored track the control
   * plane renders), so an id is appended once. `mirrored` belongs to the live
   * `ExternalSession`: the row's durable copy is in the log, while this set is the
   * cheap "already wrote that one" memory for the current connection — after a
   * reconnect the session re-reads the provider list, and the set stops the second
   * copy from appearing.
   *
   * @param sessionId - DSH Session that owns the conversation.
   * @param descriptors - provider sub-agent rows.
   * @param mirrored - provider ids already written by this connection.
   * @returns how many entries were appended.
   */
  mirrorSubagents(sessionId: string, descriptors: readonly PaseoSubagentDescriptor[], mirrored: Set<string>): number {
    const session = this.sessionOf(sessionId)
    const fresh = descriptors.filter(descriptor => !mirrored.has(descriptor.id) && descriptor.id.length > 0)
    if (fresh.length === 0) return 0
    if (session === undefined) {
      this.env.log.add('debug', `aaid: no live Session ${sessionId} for subagent/catalog (${fresh.length} row(s))`)
      return 0
    }
    let written = 0
    for (const descriptor of fresh) {
      const entry = subagentCatalogEntryOf(descriptor)
      if (entry === undefined) continue
      if (!this.appendCatalog(sessionId, session, entry)) continue
      mirrored.add(descriptor.id)
      written += 1
    }
    if (written > 0) this.env.log.add('info', `aaid: mirrored ${written} provider sub-agent row(s) for ${sessionId}`)
    return written
  }

  /** Forget one Session's remembered structures (its conversation closed). */
  forget(sessionId: string): void {
    this.lastTodos.delete(sessionId)
  }

  /** Resolve the Session behind one live Agent. */
  private sessionOf(sessionId: string): Session | undefined {
    const agent = this.env.resolveAgent(sessionId) as AgentLike | undefined
    return agent?.session
  }

  /**
   * Append one `todo/write`, tolerating a Session that went away mid-step.
   *
   * @returns whether the log accepted it.
   */
  private appendTodos(sessionId: string, session: Session, todos: readonly TodoItem[]): boolean {
    try {
      session.append('todo/write', todoWritePayload(todos))
      return true
    } catch (error) {
      // A closed or still-creating Session rejects appends; the next step retries,
      // which is why the caller only remembers state after this returns true.
      this.env.log.add('debug', `aaid: todo/write rejected for ${sessionId}: ${String(error)}`)
      return false
    }
  }

  /**
   * Append one `subagent/catalog`, tolerating a Session that went away mid-turn.
   *
   * @returns whether the log accepted it.
   */
  private appendCatalog(sessionId: string, session: Session, entry: ExternalSubagentCatalogEvent): boolean {
    try {
      session.append('subagent/catalog', entry)
      return true
    } catch (error) {
      this.env.log.add('debug', `aaid: subagent/catalog rejected for ${sessionId}: ${String(error)}`)
      return false
    }
  }
}

/** One-line counts for a checklist, used only in diagnostics. */
function describeCounts(todos: readonly TodoItem[]): string {
  let pending = 0
  let active = 0
  let completed = 0
  for (const todo of todos) {
    if (todo.status === 'completed') completed += 1
    else if (todo.status === 'in_progress') active += 1
    else pending += 1
  }
  return `${pending} pending, ${active} in progress, ${completed} completed`
}
