/**
 * Real DSH child sessions for Paseo's provider-native subagents.
 *
 * Replaces the old `mode: 'external'` rows: each provider child becomes a real Session through
 * `ctx.agents.create`, with `subagent/descriptor` in the child and `subagent/catalog` in the direct
 * parent, then its provider timeline is projected as ordinary `assistant/message`, `tool/call`, and
 * `tool/result` events. Header tree, main view, and sidebar see a genuine child.
 *
 * Shapes follow PHASE0 S12-S14 exactly: one-shot writes catalog v1 + descriptor v3; continuable
 * writes catalog v3 + descriptor v3. Both schemas are strict, so status/timestamps stay on the
 * provider descriptor instead of being invented as extra fields. Paseo provider subagents are
 * observation-only, so no `followUp` exists; {@link SubagentMirror.openChild} only navigates.
 *
 * Fail-open: missing services, provider errors, and malformed rows are logged and skipped, never
 * turned into a catalog row the mirror cannot back with a real child.
 *
 * @module all-agents-in-dsh/host/runtime/subagent-mirror
 */

import { randomUUID } from 'node:crypto'
import type { Agent, AgentHandle, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import { AssistantStreamAccumulator, createAssistantMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { AssistantStreamRecord, ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import type { BindingStore, PersistedSessionBinding } from '../store/bindings.js'
import { arrayField, isRecord, numberField, stringField, timelineItemOf } from '../paseo/normalizer.js'
import type { PaseoSubagentDescriptor, PaseoTimelineEntry } from '../paseo/normalizer.js'
import { createToolResultEvent, toolCallContent, toolCallWire } from './tool-mapper.js'

/** Descriptor version, plus the two catalog versions this mirror writes. */
const DESCRIPTOR_VERSION = 3
const CATALOG_VERSION = 3
const ONE_SHOT_CATALOG_VERSION = 1
/** Creator name recorded when Paseo does not report one. */
const MIRROR_PROVIDER = 'paseo'
/** Silent DSH route stamped on mirrored assistant messages. */
const SILENT_SOURCE = { provider: 'aaid', model: 'default' } as const
/** Default provider polling cadence while the parent turn is active. */
const DEFAULT_POLL_INTERVAL_MS = 1_500
/** Minimal logger shape; the plugin's `DiagnosticLog` satisfies it. */
export interface SubagentMirrorLogger {
  add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}
/** Structural host context; services are probed through `get()` (or direct fields for fakes). */
export interface SubagentMirrorContext {
  get?(name: string): unknown
  readonly agents?: unknown
  readonly subagents?: unknown
  readonly sessionPersistence?: unknown
}
/** The public registry methods used by the mirror; `ctx.agents` satisfies it structurally. */
export interface AgentRegistryPort {
  create(options: CreateAgentOptions): Promise<AgentHandle>
  get(id: SessionId): Agent | undefined
}
/** One provider descriptor, plus the mirror-only continuation hint (Paseo defaults to one-shot). */
export type MirrorSubagentDescriptor = PaseoSubagentDescriptor & { readonly mode?: 'one-shot' | 'continuable'; readonly parentSubagentId?: string | null }
/** One timeline row, with the provider sequence when the adapter preserves it. */
export interface MirrorTimelineRow {
  readonly item: PaseoTimelineEntry
  readonly seq?: number
  readonly timestamp?: string
}
/** A normalized item or an explicitly sequenced row. */
export type MirrorTimelineItem = PaseoTimelineEntry | MirrorTimelineRow
/** Timeline response accepted from the adapter: a bare list or the daemon's row envelope. */
export type MirrorTimelineResult =
  | readonly MirrorTimelineItem[]
  | {
    readonly rows?: readonly MirrorTimelineItem[]
    readonly items?: readonly MirrorTimelineItem[]
    readonly timeline?: readonly MirrorTimelineItem[]
    readonly payload?: unknown
  }
/** Provider operations the mirror needs; a Paseo client adapter adapts to this. */
export interface SubagentMirrorAdapter {
  subagents(parentAgentId: string): Promise<readonly MirrorSubagentDescriptor[]>
  fetchProviderSubagentTimeline(parentAgentId: string, paseoSubagentId: string): Promise<MirrorTimelineResult>
  /** Optional push wake-up: called when the daemon reports a provider-subagent upsert. */
  onProviderSubagentUpdate?(handler: (parentAgentId: string) => void): () => void
}
/** Construction options for {@link SubagentMirror}. */
export interface SubagentMirrorOptions {
  readonly ctx: SubagentMirrorContext
  readonly adapter: SubagentMirrorAdapter
  readonly bindings: BindingStore
  readonly logger: SubagentMirrorLogger
  /** Poll cadence; defaults to 1500 ms and is clamped to at least 250 ms. */
  readonly pollIntervalMs?: number
}
/** Descriptor payloads copied from `dsh-subagent/src/descriptor.ts` (v3). */
export type OneShotDescriptorEvent = { readonly version: typeof DESCRIPTOR_VERSION; readonly mode: 'one-shot'; readonly provider: string; readonly label?: string }
export type ContinuableDescriptorEvent = { readonly version: typeof DESCRIPTOR_VERSION; readonly mode: 'continuable'; readonly provider: string; readonly label: string }
export type MirrorDescriptorEvent = OneShotDescriptorEvent | ContinuableDescriptorEvent
/** Catalog payloads copied from `dsh-subagent/src/catalog.ts` (v1 one-shot, v3 continuable). */
export type OneShotCatalogEvent = { readonly version: typeof ONE_SHOT_CATALOG_VERSION; readonly childId: SessionId; readonly childCreatedAt: number; readonly mode: 'one-shot'; readonly label?: string }
export type ContinuableCatalogEvent = { readonly version: typeof CATALOG_VERSION; readonly childId: SessionId; readonly childCreatedAt: number; readonly mode: 'continuable'; readonly label: string; readonly name: string }
export type MirrorCatalogEvent = OneShotCatalogEvent | ContinuableCatalogEvent
/** Per-child dedupe sets and the next synthetic step. */
interface ProjectionState { readonly messages: Set<string>; readonly reasoning: Set<string>; readonly tools: Map<string, { readonly step: number; resultAppended: boolean }>; nextStep: number }

/** One child owned by this Host. */
interface ChildState { readonly paseoId: string; readonly childSessionId: SessionId; readonly projection: ProjectionState; agent: Agent | undefined; handle: AgentHandle | undefined }

/** One parent Session's mirror state. */
interface ParentState {
  readonly parentSessionId: string
  readonly paseoAgentId: string
  readonly children: Map<string, ChildState>
  timer: ReturnType<typeof setInterval> | undefined
  refreshing: Promise<void> | undefined
  unsubscribePush: (() => void) | undefined
}

/**
 * Mirrors Paseo provider subagents as real DSH child sessions. One instance is process-wide; this
 * owner creates every child through the public registry and disposes it when the parent closes.
 */
export class SubagentMirror {
  private readonly parents = new Map<string, ParentState>()
  private readonly pollIntervalMs: number
  private closed = false
  private subagentsWarned = false

  /** @param options - host context, Paseo adapter, binding store, diagnostics, and cadence. */
  constructor(private readonly options: SubagentMirrorOptions) {
    this.pollIntervalMs = Math.max(250, Math.floor(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS))
  }

  /**
   * Reconcile one parent with its provider's subagents: create missing real children, reuse persisted
   * mappings, project timelines with dedupe, and poll until the parent idles or {@link close} runs.
   * @param parentAgent - exact live parent Agent (its Session receives catalog rows).
   * @param binding - durable parent binding; `paseoAgentId` and `subagents` drive reconciliation.
   */
  async sync(parentAgent: Agent, binding: PersistedSessionBinding): Promise<void> {
    if (this.closed || binding.paseoAgentId === null) return
    const state = this.stateOf(parentAgent, binding.paseoAgentId)
    this.mergeMappings(state, binding)
    if (state.refreshing !== undefined) return void await state.refreshing
    state.refreshing = this.refresh(state, parentAgent).catch(error => this.log('warn', `aaid: subagent sync failed: ${describe(error)}`))
    try { await state.refreshing } finally { state.refreshing = undefined }
    this.ensurePolling(state, parentAgent)
  }

  /**
   * Locate the live child mirrored for one provider subagent; a cold mapping returns `undefined`.
   * @param parentAgent - the child's durable parent Agent.
   * @param paseoSubagentId - provider subagent identity.
   * @returns the live child Agent, or `undefined` when unmapped or not resident.
   */
  openChild(parentAgent: Agent, paseoSubagentId: string): Agent | undefined {
    const child = this.parents.get(parentAgent.session.id)?.children.get(paseoSubagentId)
    if (child?.agent !== undefined) return child.agent
    const mapped = this.mappedChildId(parentAgent.session.id, paseoSubagentId)
    return mapped === undefined ? undefined : this.registry()?.get(SessionId(mapped))
  }

  /**
   * Stop polling, dispose every owned child, and clear the tree; the durable mapping is retained.
   * @param sessionId - DSH parent Session id.
   */
  async close(sessionId: string): Promise<void> {
    const state = this.parents.get(sessionId)
    if (state === undefined) return
    this.parents.delete(sessionId)
    this.stopTimer(state)
    state.unsubscribePush?.()
    state.unsubscribePush = undefined
    const children = [...state.children.values()]
    state.children.clear()
    for (const child of children) {
      const handle = child.handle
      child.handle = undefined
      child.agent = undefined
      if (handle === undefined) continue
      try { await handle.dispose() } catch (error) {
        this.log('warn', `aaid: failed to dispose mirrored child ${child.childSessionId}: ${describe(error)}`)
      }
    }
  }

  /** Stop every tree and refuse later syncs (Host shutdown / plugin unload). */
  async dispose(): Promise<void> {
    this.closed = true
    await Promise.all([...this.parents.keys()].map(id => this.close(id)))
  }

  /** Get or create one parent's state, resetting when its Paseo agent changed. */
  private stateOf(parentAgent: Agent, paseoAgentId: string): ParentState {
    const sessionId = parentAgent.session.id
    const existing = this.parents.get(sessionId)
    if (existing !== undefined && existing.paseoAgentId === paseoAgentId) return existing
    if (existing !== undefined) void this.close(sessionId)
    const state: ParentState = { parentSessionId: sessionId, paseoAgentId, children: new Map(), timer: undefined, refreshing: undefined, unsubscribePush: undefined }
    this.parents.set(sessionId, state)
    return state
  }

  /** Fold persisted mappings into memory without creating or rewriting anything. */
  private mergeMappings(state: ParentState, binding: PersistedSessionBinding): void {
    for (const [paseoId, childId] of Object.entries(binding.subagents)) {
      if (state.children.has(paseoId)) continue
      state.children.set(paseoId, { paseoId, childSessionId: SessionId(childId), projection: freshProjection(), agent: undefined, handle: undefined })
    }
  }

  /** One reconcile pass: create missing children, then project every live child's timeline. */
  private async refresh(state: ParentState, parentAgent: Agent): Promise<void> {
    const registry = this.registry()
    if (registry === undefined) return void this.log('warn', 'aaid: subagent mirror skipped: no ctx.agents registry')
    if (!this.persistenceAvailable()) return void this.log('warn', 'aaid: subagent mirror skipped: sessionPersistence is not mounted')
    if (this.subagentsService() === undefined && !this.subagentsWarned) {
      this.subagentsWarned = true
      this.log('debug', 'aaid: ctx.subagents is absent; mirrored provider children are manual (read-only) sessions')
    }
    const binding = this.options.bindings.get(state.parentSessionId)
    if (binding === undefined) return
    this.mergeMappings(state, binding)
    let descriptors: readonly MirrorSubagentDescriptor[]
    try { descriptors = await this.options.adapter.subagents(state.paseoAgentId) } catch (error) {
      this.log('warn', `aaid: provider subagent list failed for ${state.paseoAgentId}: ${describe(error)}`)
      return
    }
    if (!Array.isArray(descriptors)) return
    await this.createMissing(state, parentAgent, descriptors)
    for (const descriptor of descriptors) {
      const child = state.children.get(descriptor.id)
      if (child === undefined) continue
      const agent = child.agent ?? registry.get(child.childSessionId)
      if (agent === undefined) continue
      child.agent = agent
      await this.projectTimeline(state, child)
    }
  }

  /** Create every unmapped descriptor whose direct parent is already live. */
  private async createMissing(state: ParentState, parentAgent: Agent, descriptors: readonly MirrorSubagentDescriptor[]): Promise<void> {
    const remaining = new Set(descriptors.filter(descriptor => !state.children.has(descriptor.id)))
    while (remaining.size > 0) {
      let progress = false
      for (const descriptor of [...remaining]) {
        const parentId = descriptor.parentId ?? descriptor.parentSubagentId
        const directParent = parentId === undefined || parentId === null ? parentAgent : state.children.get(parentId)?.agent
        if (directParent === undefined) continue
        const child = await this.createChild(state, directParent, descriptor)
        remaining.delete(descriptor)
        progress = true
        if (child !== undefined) state.children.set(descriptor.id, child)
      }
      if (!progress) {
        for (const descriptor of remaining) this.log('debug', `aaid: provider subagent ${descriptor.id} has no live mirrored parent ${String(descriptor.parentId)}`)
        break
      }
    }
  }

  /** Create one real child and write its descriptor/catalog facts transactionally. */
  private async createChild(state: ParentState, directParent: Agent, descriptor: MirrorSubagentDescriptor): Promise<ChildState | undefined> {
    const registry = this.registry()
    if (registry === undefined || this.options.bindings.get(state.parentSessionId) === undefined) return undefined
    const sessionId = SessionId(randomUUID())
    const cwd = directParent.session.header.cwd
    const preset = directParent.session.header.agentPreset
    const options: CreateAgentOptions = {
      sessionId,
      agentOptions: { provider: SILENT_SOURCE.provider, model: SILENT_SOURCE.model },
      meta: {
        origin: 'subagent',
        parentSession: directParent.session.id,
        delegationDepth: depthOf(directParent) + 1,
        ...(cwd === undefined ? {} : { cwd }),
        ...(preset === undefined ? {} : { agentPreset: preset }),
      },
    }
    let handle: AgentHandle
    try { handle = await registry.create(options) } catch (error) {
      this.log('warn', `aaid: failed to create mirrored child for ${descriptor.id}: ${describe(error)}`)
      return undefined
    }
    const mode: 'one-shot' | 'continuable' = descriptor.mode === 'continuable' ? 'continuable' : 'one-shot'
    const label = labelOf(descriptor)
    const provider = nonBlank(descriptor.provider) ? descriptor.provider : MIRROR_PROVIDER
    const childSessionId = handle.agent.session.id
    try {
      appendLogEvent(handle.agent.session, 'subagent/descriptor', descriptorEventOf(mode, provider, label))
      appendLogEvent(handle.agent.session, 'session/title' as never, { title: label, messageSeqs: [], source: { kind: 'user' } } as never)
      await this.options.bindings.setSubagent(state.parentSessionId, descriptor.id, childSessionId)
      appendLogEvent(directParent.session, 'subagent/catalog', catalogEventOf(mode, childSessionId, handle.agent.session.header.createdAt, label, nameOf(directParent.session, descriptor.id)))
    } catch (error) {
      this.log('warn', `aaid: failed to publish mirrored child ${descriptor.id}: ${describe(error)}`)
      await this.options.bindings.removeSubagent(state.parentSessionId, descriptor.id).catch(() => undefined)
      await handle.dispose().catch(() => undefined)
      return undefined
    }
    return { paseoId: descriptor.id, childSessionId, projection: freshProjection(), agent: handle.agent, handle }
  }

  /** Fetch and append one child's delta timeline, swallowing per-child failures. */
  private async projectTimeline(state: ParentState, child: ChildState): Promise<void> {
    let result: MirrorTimelineResult
    try { result = await this.options.adapter.fetchProviderSubagentTimeline(state.paseoAgentId, child.paseoId) } catch (error) {
      this.log('debug', `aaid: timeline fetch failed for subagent ${child.paseoId}: ${describe(error)}`)
      return
    }
    if (child.agent === undefined) return
    for (const row of timelineRowsOf(result)) {
      try { this.projectItem(child, row) } catch (error) {
        this.log('debug', `aaid: malformed timeline item for subagent ${child.paseoId}: ${describe(error)}`)
      }
    }
  }

  /** Append one normalized provider item to the child log, deduplicated by message/call id. */
  private projectItem(child: ChildState, row: MirrorTimelineRow): void {
    const agent = child.agent
    if (agent === undefined) return
    const session = agent.session
    const item = row.item
    switch (item.kind) {
      case 'assistant_message': {
        if (item.text.length === 0) return
        const key = item.messageId ?? seqKey('a', row.seq) ?? `a:text:${item.text}`
        if (!mark(child.projection.messages, key)) return
        this.appendAssistant(session, contentOf(item.text), child.projection.nextStep++)
        return
      }
      case 'reasoning': {
        if (item.text.length === 0) return
        const key = seqKey('r', row.seq) ?? `r:text:${item.text}`
        if (!mark(child.projection.reasoning, key)) return
        this.appendAssistant(session, [{ type: 'reasoning', text: item.text }], child.projection.nextStep++)
        return
      }
      case 'tool_call': {
        const existing = child.projection.tools.get(item.callId)
        if (existing === undefined) {
          const step = child.projection.nextStep++
          this.appendAssistant(session, toolCallContent(item), step)
          const wire = toolCallWire(item)
          session.append('tool/call', { turn: 1, step, callId: ToolCallId(item.callId), name: wire.name, arguments: wire.arguments })
          const entry = { step, resultAppended: item.status !== 'running' }
          child.projection.tools.set(item.callId, entry)
          if (item.status !== 'running') this.appendToolResult(session, item, step)
          return
        }
        if (existing.resultAppended || item.status === 'running') return
        existing.resultAppended = true
        this.appendToolResult(session, item, existing.step)
        return
      }
      default:
        // user_message/error/notification/todo/compaction/plugin/provider_switch are bookkeeping,
        // not assistant output; the provider descriptor and status remain the authority for them.
        return
    }
  }

  /** Append one assistant message with a durable stream for text/reasoning content. */
  private appendAssistant(session: Session, content: readonly ContentBlock[], step: number): void {
    session.append('assistant/message', {
      turn: 1,
      step,
      message: createAssistantMessage({ content, source: SILENT_SOURCE }),
      stream: [...streamOf(content)],
    }, { surfaceOp: 'append' })
  }

  /** Settle one mirrored tool call at the step that opened it. */
  private appendToolResult(session: Session, item: Extract<PaseoTimelineEntry, { kind: 'tool_call' }>, step: number): void {
    const result = createToolResultEvent(item, 1, step)
    session.append('tool/result', result.data, result.options)
  }

  /** Resolve one optional host service through `get()` or a direct fake field. */
  private service(name: 'agents' | 'subagents' | 'sessionPersistence'): unknown {
    const ctx = this.options.ctx
    if (typeof ctx.get === 'function') {
      try { return ctx.get(name) } catch { return undefined }
    }
    return ctx[name]
  }

  /** Resolve the live registry port, or `undefined` when the service is absent. */
  private registry(): AgentRegistryPort | undefined {
    const value = this.service('agents')
    return isRecord(value) && typeof value['create'] === 'function' && typeof value['get'] === 'function'
      ? value as unknown as AgentRegistryPort
      : undefined
  }

  private persistenceAvailable(): boolean {
    return this.service('sessionPersistence') !== undefined
  }

  private subagentsService(): unknown {
    return this.service('subagents')
  }

  private mappedChildId(parentSessionId: string, paseoSubagentId: string): string | undefined {
    return this.options.bindings.get(parentSessionId)?.subagents[paseoSubagentId]
  }

  /** Start the provider poll loop once per parent Session. */
  private ensurePolling(state: ParentState, parentAgent: Agent): void {
    if (this.closed) return
    if (state.unsubscribePush === undefined && this.options.adapter.onProviderSubagentUpdate !== undefined) {
      state.unsubscribePush = this.options.adapter.onProviderSubagentUpdate((parentAgentId) => {
        if (this.closed) return
        if (parentAgentId === '*' ) {
          // Reconnect snapshot: reconcile every resident parent once.
          for (const current of [...this.parents.values()]) {
            const live = this.registry()?.get(SessionId(current.parentSessionId))
            const currentBinding = this.options.bindings.get(current.parentSessionId)
            if (live !== undefined && currentBinding !== undefined) {
              void this.sync(live, currentBinding).catch(error => this.log('debug', `aaid: subagent resync failed: ${describe(error)}`))
            }
          }
          return
        }
        if (parentAgentId !== state.paseoAgentId) return
        const current = this.options.bindings.get(state.parentSessionId)
        if (current === undefined) return
        void this.sync(parentAgent, current).catch(error => this.log('debug', `aaid: subagent push failed: ${describe(error)}`))
      })
    }
    if (state.timer !== undefined) return
    state.timer = setInterval(() => {
      if (this.closed || this.parents.get(state.parentSessionId) !== state || !turnActive(parentAgent)) {
        this.stopTimer(state)
        return
      }
      const binding = this.options.bindings.get(state.parentSessionId)
      if (binding === undefined) { this.stopTimer(state); return }
      void this.sync(parentAgent, binding).catch(error => this.log('debug', `aaid: subagent poll failed: ${describe(error)}`))
    }, this.pollIntervalMs)
    state.timer.unref?.()
  }

  private stopTimer(state: ParentState): void {
    if (state.timer === undefined) return
    clearInterval(state.timer)
    state.timer = undefined
  }

  /** Log through the injected sink and never let diagnostics break reconciliation. */
  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    try { this.options.logger.add(level, message) } catch { /* best-effort */ }
  }
}

/** A fresh projection: nothing appended yet, first step is 1. */
function freshProjection(): ProjectionState {
  return { messages: new Set(), reasoning: new Set(), tools: new Map(), nextStep: 1 }
}
/** Insert one dedupe key; `true` only for the first insertion. */
function mark(set: Set<string>, key: string): boolean {
  if (set.has(key)) return false
  set.add(key)
  return true
}
/** Stable sequence dedupe key, or `undefined` without a usable seq. */
function seqKey(prefix: string, seq: number | undefined): string | undefined {
  return seq === undefined ? undefined : `${prefix}:seq:${seq}`
}

/** One text content block. */
const contentOf = (text: string): ContentBlock[] => [{ type: 'text', text }]

/** Build the compact durable stream for text/reasoning blocks; tool-only messages stream nothing. */
function streamOf(content: readonly ContentBlock[]): readonly AssistantStreamRecord[] {
  const accumulator = new AssistantStreamAccumulator()
  const time = Date.now()
  let index = 0
  for (const block of content) {
    if (block.type === 'text') accumulator.push({ time, chunk: { type: 'text-delta', index, text: block.text } })
    else if (block.type === 'reasoning') accumulator.push({ time, chunk: { type: 'reasoning-delta', index, text: block.text } })
    else continue
    index += 1
  }
  return accumulator.snapshot()
}

/** Read a descriptor's best available display label. */
function labelOf(descriptor: MirrorSubagentDescriptor): string {
  for (const candidate of [descriptor.title, descriptor.subtitle, descriptor.description]) {
    if (nonBlank(candidate)) return candidate.trim().slice(0, 120)
  }
  return descriptor.provider === undefined ? 'Subagent' : `${descriptor.provider} subagent`
}

/** Whether a maybe-absent string is present and not all whitespace. */
const nonBlank = (value: string | null | undefined): value is string => typeof value === 'string' && value.trim().length > 0

/** Read an agent's durable delegation depth; the header is the authoritative floor. */
function depthOf(agent: Agent): number {
  const depth = agent.session.header.delegationDepth
  return depth !== undefined && Number.isSafeInteger(depth) && depth >= 0 ? depth : 0
}

/** Whether the parent's turn is active (unknown status is treated as active for test doubles). */
function turnActive(agent: Agent): boolean {
  const status: unknown = agent.status
  return status === undefined || status === 'running'
}

/** Build the exact v3 descriptor payload for one child mode. */
function descriptorEventOf(mode: 'one-shot' | 'continuable', provider: string, label: string): MirrorDescriptorEvent {
  if (mode === 'continuable') return { version: DESCRIPTOR_VERSION, mode, provider, label }
  return { version: DESCRIPTOR_VERSION, mode, provider, ...(label.length === 0 ? {} : { label }) }
}

/** Build the exact catalog payload: v3 continuable, v1 one-shot (v3 has no one-shot arm). */
function catalogEventOf(mode: 'one-shot' | 'continuable', childId: SessionId, childCreatedAt: number, label: string, name: string): MirrorCatalogEvent {
  if (mode === 'continuable') return { version: CATALOG_VERSION, childId, childCreatedAt, mode, label, name }
  return { version: ONE_SHOT_CATALOG_VERSION, childId, childCreatedAt, mode: 'one-shot', ...(label.length === 0 ? {} : { label }) }
}

/**
 * Append one log-only subagent fact. `native-events.ts` globally augments `subagent/catalog` with
 * the old external-only arm, and `subagent/descriptor` has no local declaration; the exact v1/v3
 * payloads are verified copies, so this one narrow cast crosses the stale augmentation while
 * `Session.append` still snapshots and JSON-validates.
 */
function appendLogEvent(session: Session, type: 'subagent/descriptor' | 'subagent/catalog', data: MirrorDescriptorEvent | MirrorCatalogEvent): void {
  const append = session.append as unknown as (this: Session, type: string, data: unknown) => unknown
  append.call(session, type, data)
}

/** Collect sibling names already recorded in one direct parent's catalog. */
function catalogNamesOf(session: Session): Set<string> {
  const names = new Set<string>()
  const snapshot = (session as unknown as { snapshotEvents?: () => readonly { type: string; data: unknown }[] }).snapshotEvents
  if (typeof snapshot !== 'function') return names
  try {
    for (const event of snapshot.call(session)) {
      if (event.type === 'subagent/catalog' && isRecord(event.data) && typeof event.data['name'] === 'string') names.add(event.data['name'])
    }
  } catch { /* a narrow fake may not expose history; names stay unique within this process */ }
  return names
}

/** Generate a valid DSH agent name unique among one direct parent's children. */
function nameOf(parentSession: Session, paseoSubagentId: string): string {
  const used = catalogNamesOf(parentSession)
  const slug = paseoSubagentId.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '') || 'agent'
  const base = `sub-${slug}`.slice(0, 32)
  if (!used.has(base)) return base
  for (let ordinal = 2; ; ordinal += 1) {
    const suffix = `-${String(ordinal)}`
    const candidate = `${base.slice(0, 32 - suffix.length)}${suffix}`
    if (!used.has(candidate)) return candidate
  }
}

/** Normalize whatever the adapter returned into timeline rows. */
function timelineRowsOf(value: unknown): MirrorTimelineRow[] {
  if (Array.isArray(value)) return value.flatMap(entriesOf)
  if (!isRecord(value)) return []
  const rows = arrayField<unknown>(value, 'rows') ?? arrayField<unknown>(value, 'items') ?? arrayField<unknown>(value, 'timeline')
  if (rows !== undefined) return rows.flatMap(entriesOf)
  return value['payload'] === undefined ? [] : timelineRowsOf(value['payload'])
}

/** Parse one entry that is either a `{item,seq}` row or a bare normalized item. */
function entriesOf(entry: unknown): MirrorTimelineRow[] {
  const wrapped = isRecord(entry) && 'item' in entry ? entry : undefined
  const item = timelineItemOf(wrapped === undefined ? entry : wrapped['item'])
  if (item === undefined) return []
  const seq = wrapped === undefined ? undefined : numberField(wrapped, 'seq')
  const timestamp = wrapped === undefined ? undefined : stringField(wrapped, 'timestamp')
  return [{ item, ...(seq !== undefined && Number.isSafeInteger(seq) && seq >= 0 ? { seq } : {}), ...(timestamp === undefined ? {} : { timestamp }) }]
}

/** Render an unknown failure as one readable line. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
