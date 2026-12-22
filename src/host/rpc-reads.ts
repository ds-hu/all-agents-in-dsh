/**
 * Read-only RPC payloads (queue, background jobs, commands and provider
 * subagents). They depend on the Paseo adapter plus the binding store and
 * never mutate Session state, so they live outside the coordinator's write
 * path and are unit-testable with a structural adapter.
 *
 * @module all-agents-in-dsh/host/rpc-reads
 */
import type { AaidQueueRowView, AaidSubagentRowView } from '../shared/protocol.js'
import type { PaseoQueueItem, PaseoSubagentDescriptor } from './paseo/normalizer.js'
import type { BindingStore } from './store/bindings.js'
import { queueRowOf } from './rpc-views.js'

/** Structural adapter slice needed by the read payloads. */
export interface ReadAdapter {
  queue(agentId: string): Promise<{ items: readonly PaseoQueueItem[]; held: boolean }>
  background(agentId: string): Promise<readonly { id: string; title: string; description?: string; status?: string }[]>
  commands(agentId: string): Promise<{ commands: readonly { name: string; description: string; argumentHint: string }[]; error?: string }>
  subagents(agentId: string): Promise<readonly (PaseoSubagentDescriptor & { readonly archivedAt?: string | null })[]>
}
/** Logger slice: diagnostics only. */
export interface ReadLogger { add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void }
/** Optional mirror slice used by child close. */
export interface ReadMirror { closeSubagent(sessionId: string, childSessionId: string): Promise<void> }

/** Dependencies of the read payloads. */
export interface ReadDeps {
  readonly paseo: ReadAdapter
  readonly bindings: BindingStore
  readonly log: ReadLogger
  readonly mirror?: ReadMirror | undefined
}

/** Daemon queue plus whether it is held. */
export async function queuePayload(deps: ReadDeps, sessionId: string): Promise<{ queue: readonly AaidQueueRowView[]; held: boolean }> {
  const agentId = deps.bindings.get(sessionId)?.paseoAgentId
  if (agentId === null || agentId === undefined) return { queue: [], held: false }
  const snapshot = await deps.paseo.queue(agentId)
  return { queue: snapshot.items.map(queueRowOf), held: snapshot.held }
}

/** Background jobs of this agent, in adapter order. */
export async function backgroundPayload(deps: ReadDeps, sessionId: string): Promise<readonly { id: string; title: string; description?: string; status?: string }[]> {
  const agentId = deps.bindings.get(sessionId)?.paseoAgentId
  if (agentId === null || agentId === undefined) return []
  return await deps.paseo.background(agentId)
}

/** Provider commands/skills, with the loading/error state the client renders. */
export async function commandsPayload(deps: ReadDeps, sessionId: string): Promise<{ commands: readonly { name: string; description: string; argumentHint: string }[]; status: 'idle' | 'ready' | 'error'; error?: string }> {
  const agentId = deps.bindings.get(sessionId)?.paseoAgentId
  if (agentId === null || agentId === undefined) return { commands: [], status: 'idle' }
  try {
    const result = await deps.paseo.commands(agentId)
    return { commands: result.commands, status: 'ready', ...(result.error === undefined ? {} : { error: result.error }) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    deps.log.add('warn', `aaid: commands for ${sessionId} failed: ${message}`)
    return { commands: [], status: 'error', error: message }
  }
}

/** Provider subagent rows, joined with the mirrored child Session ids. */
export async function subagentsPayload(deps: ReadDeps, sessionId: string): Promise<readonly AaidSubagentRowView[]> {
  const binding = deps.bindings.get(sessionId)
  if (binding?.paseoAgentId === null || binding?.paseoAgentId === undefined) return []
  const rows = await deps.paseo.subagents(binding.paseoAgentId)
  return rows.map((d): AaidSubagentRowView => ({
    id: d.id, paseoId: d.id,
    ...(binding.subagents[d.id] === undefined ? {} : { childSessionId: binding.subagents[d.id] }),
    parentId: d.parentId ?? null, title: d.title ?? null, description: d.description ?? null, subtitle: d.subtitle ?? null,
    status: d.status, toolCallId: d.toolCallId ?? null, createdAt: d.createdAt, updatedAt: d.updatedAt,
    ...(d.archivedAt === null || d.archivedAt === undefined ? {} : { archived: true }), hidden: false,
  }))
}

/** Close one mirrored child, tolerating a mirror that is not attached or already gone. */
export async function closeChild(deps: ReadDeps, sessionId: string, childSessionId: string): Promise<void> {
  try { await deps.mirror?.closeSubagent(sessionId, childSessionId) } catch (error: unknown) {
    deps.log.add('warn', `aaid: could not close mirrored child ${childSessionId}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
