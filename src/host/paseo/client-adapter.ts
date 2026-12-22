/**
 * RPC adapter over one pooled Paseo daemon (Phase 1 item 2). Every method dials via
 * `PaseoHostPool.ensureConnected()` and, for agent-scoped calls,
 * `resolveHandle()`: cached hit when the socket is unchanged, otherwise
 * `agents.ref().refresh()` re-attach (post-restart `UNKNOWN_AGENT` fix);
 * failed attach evicts + throws `UNKNOWN_AGENT`. Normalizers are reused
 * from `./model.ts`. All failures become {@link PaseoRpcError} with stable
 * codes; credentials are never logged or exposed (the pool owns them).
 * @module all-agents-in-dsh/host/paseo/client-adapter
 */
import { DaemonRpcError } from '@getpaseo/client'
import type { PaseoAgentHandle, PaseoProviderControlsResult } from '@getpaseo/client'
import type { AgentProviderNotice } from '@getpaseo/protocol/agent-types'
import type { AgentConfigApply } from '@getpaseo/protocol/messages'
import { DEFAULT_HOST_ID, PaseoUnavailableError } from './host-pool.js'
import type { PaseoDaemonClient, PaseoHostConnection, PaseoHostPool, PaseoHostPoolLogger } from './host-pool.js'
import {
  agentControlOf, agentSnapshotOf, backgroundListOf, commandListOf, isRecord, modeListOf, modelListOf, numberField,
  queueSnapshotOf, stringField, subagentListOf, uploadedFileOf,
  type PaseoAgentCommand, type PaseoAgentSnapshot, type PaseoBackgroundItem, type PaseoMode,
  type PaseoAgentControlSnapshot, type PaseoModelDefinition, type PaseoPermissionResponse, type PaseoProviderEntry, type PaseoQueueSnapshot,
  type PaseoSendOptions, type PaseoSendReceipt, type PaseoSubagentDescriptor, type PaseoUploadedFile,
} from './model.js'

/** Minimal pool surface needed; `PaseoHostPool` satisfies it structurally. */
export interface PaseoClientPool {
  ensureConnected(hostId?: string): Promise<void>
  client(hostId?: string): Promise<PaseoHostConnection>
  providers(hostId?: string, force?: boolean): Promise<PaseoProviderEntry[]>
}
/** Construction seams: injected pool, optional logger, optional host (default `default`). */
export interface PaseoClientAdapterOptions {
  readonly pool: PaseoClientPool | PaseoHostPool
  readonly logger?: PaseoHostPoolLogger
  readonly hostId?: string
}
/** Stable failure codes: `NOT_CONNECTED|UNKNOWN_AGENT|STALE_AGENT_HANDLE|PROVIDER_SWITCH_FAILED|RPC_FAILED` (or daemon code). */
export type PaseoRpcErrorCode = 'NOT_CONNECTED' | 'UNKNOWN_AGENT' | 'STALE_AGENT_HANDLE' | 'PROVIDER_SWITCH_FAILED' | 'RPC_FAILED'
/** The one error type adapter callers see; `operation` names the failed RPC. */
export class PaseoRpcError extends Error {
  constructor(message: string, readonly code: string, readonly operation: string, readonly agentId?: string, override readonly cause?: unknown) {
    super(message)
    this.name = 'PaseoRpcError'
  }
}
/** Create one external agent (mirrors legacy `CreateExternalAgentInput`). */
export interface PaseoCreateAgentInput {
  readonly agentKind: string
  readonly cwd: string
  readonly model?: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly title?: string
  readonly options?: Record<string, unknown>
  readonly featureValues?: Record<string, unknown>
}
/** Draft config for {@link PaseoClientAdapter.controls} (protocol `draftConfig`). */
export interface PaseoControlsDraft {
  readonly cwd: string
  readonly model?: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly providerOptions?: Record<string, unknown>
  readonly featureValues?: Record<string, unknown>
}
/**
 * Provider-switch handoff input. `attachments` is typed loosely on purpose:
 * the protocol attachment union is not re-exported by `@getpaseo/client`,
 * so the value is cast structurally at the call site (documented gap).
 */
export interface PaseoSwitchProviderInput {
  readonly provider: string
  readonly model?: string | null
  readonly modeId?: string | null
  readonly thinkingOptionId?: string | null
  readonly providerOptions?: Record<string, unknown>
  readonly text: string
  readonly messageId?: string
  readonly images?: readonly { data: string; mimeType: string }[]
  readonly attachments?: readonly unknown[]
  readonly activeTurnBehavior?: 'queue'
}
/** Normalized switch result: new agent id when known, `queued` when deferred. */
export interface PaseoSwitchProviderResult {
  readonly agentId?: string
  readonly messageId?: string
  readonly deliveryStatus?: 'queued'
}
/** One prompt attachment to stream to the daemon (`uploadFile`). */
export interface PaseoUploadFileInput {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}
/** Translate any SDK/pool failure into `PaseoRpcError` (old link classification, centralized). */
function classify(error: unknown, operation: string, agentId?: string): PaseoRpcError {
  if (error instanceof PaseoRpcError) return error
  if (error instanceof PaseoUnavailableError) {
    const code = error.code === 'UNKNOWN_AGENT' ? 'UNKNOWN_AGENT'
      : error.code === 'STALE_AGENT_HANDLE' ? 'STALE_AGENT_HANDLE'
      : error.code === 'DAEMON_UNREACHABLE' || error.code === 'DAEMON_NOT_CONNECTED' || error.code === 'DISPOSED' ? 'NOT_CONNECTED'
      : 'RPC_FAILED'
    return new PaseoRpcError(error.message, code, operation, agentId, error)
  }
  if (error instanceof DaemonRpcError) {
    return new PaseoRpcError(error.userMessage || error.message, error.code ?? 'RPC_FAILED', operation, agentId, error)
  }
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  if (name === 'DaemonConnectionError') return new PaseoRpcError(message, 'NOT_CONNECTED', operation, agentId, error)
  if (name === 'AgentProviderSwitchError') return new PaseoRpcError(message, 'PROVIDER_SWITCH_FAILED', operation, agentId, error)
  if (/unknown agent|no such agent|agent not found|not held by this/i.test(message)) {
    return new PaseoRpcError(message, 'UNKNOWN_AGENT', operation, agentId, error)
  }
  return new PaseoRpcError(message, 'RPC_FAILED', operation, agentId, error)
}
/** Agent RPCs over one pooled host; every method dials + resolves handles first. */
export class PaseoClientAdapter {
  private readonly pool: PaseoClientPool
  private readonly logger: PaseoHostPoolLogger | undefined
  private readonly hostId: string
  private readonly handles = new Map<string, { readonly client: PaseoDaemonClient; readonly handle: PaseoAgentHandle }>()
  constructor(options: PaseoClientAdapterOptions) {
    this.pool = options.pool
    this.logger = options.logger
    this.hostId = options.hostId ?? DEFAULT_HOST_ID
  }
  /** Provider catalog of the bound host (pool-cached; `force` re-asks). */
  async providers(force = false): Promise<PaseoProviderEntry[]> {
    return this.run('providers', undefined, async () => {
      await this.pool.ensureConnected(this.hostId)
      return this.pool.providers(this.hostId, force)
    })
  }
  /** Models for one kind, falling back to the snapshot copy (old link semantics). */
  async models(kind: string): Promise<PaseoModelDefinition[]> {
    return this.run('models', undefined, async () => {
      await this.pool.ensureConnected(this.hostId)
      const snapshot = await this.pool.providers(this.hostId).catch((): PaseoProviderEntry[] => [])
      const fallback = snapshot.find((e) => e.provider === kind)?.models ?? []
      try {
        const { api } = await this.pool.client(this.hostId)
        const models = modelListOf(await api.providers.listModels(kind))
        if (models.length > 0) return models
      } catch (error) {
        this.log('debug', `paseo[${this.hostId}]: listModels(${kind}) failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      return fallback
    })
  }
  /** Modes for one kind, falling back to the snapshot copy (old link semantics). */
  async modes(kind: string): Promise<PaseoMode[]> {
    return this.run('modes', undefined, async () => {
      await this.pool.ensureConnected(this.hostId)
      const snapshot = await this.pool.providers(this.hostId).catch((): PaseoProviderEntry[] => [])
      const fallback = snapshot.find((e) => e.provider === kind)?.modes ?? []
      try {
        const { api } = await this.pool.client(this.hostId)
        const modes = modeListOf(await api.providers.listModes(kind))
        if (modes.length > 0) return modes
      } catch (error) {
        this.log('debug', `paseo[${this.hostId}]: listModes(${kind}) failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      return fallback
    })
  }
  /** Draft-agent feature controls + resolved options via low-level `listProviderControls` (raw payload type). */
  async controls(kind: string, draft: PaseoControlsDraft): Promise<PaseoProviderControlsResult> {
    return this.run('controls', undefined, async () => {
      const { client } = await this.connection()
      return client.listProviderControls({
        provider: kind, cwd: draft.cwd,
        ...(draft.model === undefined ? {} : { model: draft.model }),
        ...(draft.modeId === undefined ? {} : { modeId: draft.modeId }),
        ...(draft.thinkingOptionId === undefined ? {} : { thinkingOptionId: draft.thinkingOptionId }),
        ...(draft.providerOptions === undefined ? {} : { providerOptions: draft.providerOptions }),
        ...(draft.featureValues === undefined ? {} : { featureValues: draft.featureValues }),
      })
    })
  }
  /** Open one external agent; handle is cached for later resolves. */
  async createAgent(input: PaseoCreateAgentInput): Promise<PaseoAgentHandle> {
    return this.run('createAgent', undefined, async () => {
      const { api, client } = await this.connection()
      const handle = await api.agents.create({
        config: {
          provider: input.model === undefined || input.model.length === 0 ? input.agentKind : `${input.agentKind}/${input.model}`,
          ...(input.modeId === undefined ? {} : { modeId: input.modeId }),
          ...(input.thinkingOptionId === undefined ? {} : { thinkingOptionId: input.thinkingOptionId }),
          ...(input.options === undefined ? {} : { options: input.options }),
          ...(input.featureValues === undefined ? {} : { featureValues: input.featureValues }),
        },
        cwd: input.cwd,
        ...(input.title === undefined ? {} : { title: input.title }),
        metadata: { 'all-agents-in-dsh': true },
      })
      this.handles.set(handle.id, { client, handle })
      return handle
    })
  }
  /** Snapshot by id, or `undefined` when the daemon no longer has it (not an error). */
  async agent(agentId: string): Promise<PaseoAgentSnapshot | undefined> {
    try {
      const handle = await this.resolveHandle(agentId, 'agent')
      const current = handle.current()
      if (current !== null && current !== undefined) return agentSnapshotOf(current)
      const refreshed = await handle.refresh().catch(() => null)
      return refreshed === null || refreshed === undefined ? undefined : agentSnapshotOf(refreshed.agent)
    } catch (error) {
      if (error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT') return undefined
      throw error
    }
  }
  /** Snapshot plus the provider knobs/usage the native seats read. */
  async agentControl(agentId: string): Promise<PaseoAgentControlSnapshot | undefined> {
    try {
      const handle = await this.resolveHandle(agentId, 'agentControl')
      const refreshed = await handle.refresh().catch(() => null)
      const current = refreshed?.agent ?? handle.current()
      return agentControlOf(current)
    } catch (error) {
      if (error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT') return undefined
      throw error
    }
  }
  /** Attach to an agent this process may have lost (post-restart); see `resolveHandle`. */
  async attachAgent(agentId: string): Promise<PaseoAgentHandle> {
    return this.resolveHandle(agentId, 'attachAgent')
  }
  /**
   * Live handle: cached when the socket is unchanged, else `ref().refresh()`
   * re-attach (evict + `UNKNOWN_AGENT` on failure/archived).
   */
  async resolveHandle(agentId: string, operation = 'resolveHandle'): Promise<PaseoAgentHandle> {
    return this.run(operation, agentId, async () => {
      const { client, api } = await this.connection()
      const cached = this.handles.get(agentId)
      if (cached !== undefined && cached.client === client) return cached.handle
      if (cached !== undefined) this.handles.delete(agentId)
      const handle = api.agents.ref(agentId)
      const refreshed = await handle.refresh().catch(() => null)
      const snapshot = refreshed === null ? undefined : agentSnapshotOf(refreshed.agent)
      if (snapshot === undefined || (snapshot.archivedAt !== null && snapshot.archivedAt !== undefined)) {
        this.handles.delete(agentId)
        throw new PaseoRpcError(
          `The external agent ${agentId} is not held by this Host; send a prompt to reopen it.`,
          'UNKNOWN_AGENT', operation, agentId,
        )
      }
      this.handles.set(agentId, { client, handle })
      return handle
    })
  }
  /** Alias of `resolveHandle` (turn-driver vocabulary). */
  ensureHandle(agentId: string, operation?: string): Promise<PaseoAgentHandle> {
    return this.resolveHandle(agentId, operation)
  }
  /** Forget one cached handle (e.g. after detach/archive/switch/provider handoff). */
  forgetHandle(agentId: string): void { this.handles.delete(agentId) }
  /** Forget every cached handle (e.g. after the pool reports a reconnect). */
  clearHandles(): void { this.handles.clear() }
  /** Send one prompt (images/attachments/activeTurnBehavior via `opts`); returns the daemon receipt. */
  async send(agentId: string, text: string, opts: PaseoSendOptions = {}): Promise<PaseoSendReceipt> {
    return this.run('send', agentId, async () => {
      await this.resolveHandle(agentId, 'send')
      const { client } = await this.connection()
      return client.sendAgentMessage(agentId, text, opts)
    })
  }
  /** Interrupt the current turn; idle agents are a no-op. */
  async cancel(agentId: string): Promise<void> {
    return this.run('cancel', agentId, async () => {
      await this.resolveHandle(agentId, 'cancel')
      await (await this.connection()).client.cancelAgent(agentId)
    })
  }
  /** Switch model (`null` clears to provider default). */
  async setModel(agentId: string, model: string | null): Promise<void> {
    return this.run('setModel', agentId, async () => {
      await this.resolveHandle(agentId, 'setModel')
      await (await this.connection()).client.setAgentModel(agentId, model)
    })
  }
  /** Switch mode. */
  async setMode(agentId: string, modeId: string): Promise<void> {
    return this.run('setMode', agentId, async () => {
      await this.resolveHandle(agentId, 'setMode')
      await (await this.connection()).client.setAgentMode(agentId, modeId)
    })
  }
  /** Switch thinking level (`null` clears). */
  async setThinking(agentId: string, thinkingOptionId: string | null): Promise<void> {
    return this.run('setThinking', agentId, async () => {
      await this.resolveHandle(agentId, 'setThinking')
      await (await this.connection()).client.setAgentThinkingOption(agentId, thinkingOptionId)
    })
  }
  /** Patch provider options (top-level keys replace; `null` removes a key). */
  async setOptions(agentId: string, patch: Record<string, unknown>): Promise<void> {
    return this.run('setOptions', agentId, async () => {
      await (await this.resolveHandle(agentId, 'setOptions')).setOptions(patch)
    })
  }
  /** Write one provider feature control by key (old link `setOption`, via options). */
  async setOption(agentId: string, key: string, value: unknown): Promise<void> {
    return this.setOptions(agentId, { [key]: value })
  }
  /** Apply a whole config bundle in one request; returns the provider notice, if any. */
  async applyConfig(agentId: string, config: AgentConfigApply, expectedProvider?: string): Promise<AgentProviderNotice | null> {
    return this.run('applyConfig', agentId, async () => {
      await this.resolveHandle(agentId, 'applyConfig')
      return (await this.connection()).client.applyAgentConfig(
        agentId,
        config,
        expectedProvider === undefined ? undefined : { expectedProvider },
      )
    })
  }
  /** Settle one permission request the agent raised. */
  async respondToPermission(agentId: string, requestId: string, response: PaseoPermissionResponse): Promise<void> {
    return this.run('respondToPermission', agentId, async () => {
      await (await this.resolveHandle(agentId, 'respondToPermission')).respondToPermission({ requestId, response })
    })
  }
  /** Slash commands/skills the agent publishes, plus any provider-reported error. */
  async commands(agentId: string): Promise<{ commands: PaseoAgentCommand[]; error?: string }> {
    return this.run('commands', agentId, async () => {
      const result = await (await this.resolveHandle(agentId, 'commands')).commands()
      const error = stringField(result, 'error')
      return { commands: commandListOf(result), ...(error === undefined || error.length === 0 ? {} : { error }) }
    })
  }
  /** Queued prompts and the paused flag. */
  async queue(agentId: string): Promise<PaseoQueueSnapshot> {
    return this.run('queue', agentId, async () => queueSnapshotOf(await (await this.resolveHandle(agentId, 'queue')).queue.list()))
  }
  /** Withdraw one queued prompt (the person cancelled it). */
  async withdrawQueued(agentId: string, messageId: string): Promise<void> {
    return this.run('withdrawQueued', agentId, async () => { await (await this.resolveHandle(agentId, 'withdrawQueued')).queue.withdraw(messageId) })
  }
  /** Promote one queued prompt: interrupt the running turn or steer into it. */
  async promoteQueued(agentId: string, messageId: string, behavior: 'interrupt' | 'steer'): Promise<void> {
    return this.run('promoteQueued', agentId, async () => { await (await this.resolveHandle(agentId, 'promoteQueued')).queue.promote(messageId, behavior) })
  }
  /** Background tasks the agent reports it is running. */
  async background(agentId: string): Promise<PaseoBackgroundItem[]> {
    return this.run('background', agentId, async () => backgroundListOf(await (await this.resolveHandle(agentId, 'background')).backgroundWork.list()))
  }
  /** Stop one background task (item carries the stop token). */
  async stopBackground(agentId: string, item: PaseoBackgroundItem): Promise<void> {
    return this.run('stopBackground', agentId, async () => { await (await this.resolveHandle(agentId, 'stopBackground')).backgroundWork.stop(item.wire) })
  }
  /** Provider-native sub-agents of one agent. */
  async subagents(agentId: string): Promise<PaseoSubagentDescriptor[]> {
    return this.run('subagents', agentId, async () => {
      await this.resolveHandle(agentId, 'subagents')
      // Include archived rows so the footer can offer a restore action instead
      // of making an archived subagent silently disappear.
      return subagentListOf(await (await this.connection()).client.listProviderSubagents(agentId, { includeArchived: true }))
    })
  }
  /** Archive one or more provider subagents under a parent (batch, atomic on the daemon). */
  async archiveProviderSubagents(parentAgentId: string, subagentIds: readonly string[]): Promise<void> {
    return this.run('archiveProviderSubagents', parentAgentId, async () => {
      await this.resolveHandle(parentAgentId, 'archiveProviderSubagents')
      await (await this.connection()).client.archiveProviderSubagents(parentAgentId, { subagentIds: [...subagentIds] })
    })
  }
  /** Restore one archived provider agent (the subagent's own agent id). */
  async unarchiveAgent(agentId: string): Promise<void> {
    return this.run('unarchiveAgent', agentId, async () => {
      await (await this.connection()).client.unarchiveAgent(agentId)
      this.handles.delete(agentId)
    })
  }
  /** Recent provider sessions available for import (optionally one provider). */
  async recentProviderSessions(providerId?: string): Promise<readonly { providerId: string; providerLabel: string; providerSessionId: string; cwd: string; title?: string | null; firstPromptPreview?: string | null; lastPromptPreview?: string | null; lastActivityAt: string }[]> {
    return this.run('recentProviderSessions', undefined, async () => {
      const { client } = await this.connection()
      const payload = await client.fetchRecentProviderSessions(providerId === undefined ? {} : { providers: [providerId] })
      return payload.entries.map((entry) => ({
        providerId: entry.providerId,
        providerLabel: entry.providerLabel,
        providerSessionId: entry.providerHandleId,
        cwd: entry.cwd,
        ...(entry.title === null ? {} : { title: entry.title }),
        ...(entry.firstPromptPreview === null ? {} : { firstPromptPreview: entry.firstPromptPreview }),
        ...(entry.lastPromptPreview === null ? {} : { lastPromptPreview: entry.lastPromptPreview }),
        lastActivityAt: entry.lastActivityAt,
      }))
    })
  }

  /** Import one provider session as a new Paseo agent and return its id. */
  async importProviderSession(providerId: string, providerSessionId: string, cwd?: string): Promise<string | undefined> {
    return this.run('importProviderSession', undefined, async () => {
      const { client } = await this.connection()
      const agent = await client.importAgent({
        provider: providerId,
        sessionId: providerSessionId,
        ...(cwd === undefined ? {} : { cwd }),
      } as unknown as Parameters<PaseoDaemonClient['importAgent']>[0])
      const id = agent?.id
      return typeof id === 'string' && id.length > 0 ? id : undefined
    })
  }

  /** Raw provider timeline for one mirrored subagent; the mirror normalizes it structurally. */
  async fetchProviderSubagentTimeline(parentAgentId: string, subagentId: string): Promise<unknown> {
    return this.run('fetchProviderSubagentTimeline', parentAgentId, async () => {
      await this.resolveHandle(parentAgentId, 'fetchProviderSubagentTimeline')
      return (await this.connection()).client.fetchProviderSubagentTimeline(parentAgentId, subagentId)
    })
  }
  /** Detach this client from the agent; the agent keeps running on the daemon. */
  async detachAgent(agentId: string): Promise<void> {
    return this.run('detachAgent', agentId, async () => {
      const handle = await this.resolveHandle(agentId, 'detachAgent')
      try { await handle.detach() } finally { this.handles.delete(agentId) }
    })
  }
  /** Archive the agent on the daemon; returns the archive timestamp. */
  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    return this.run('archiveAgent', agentId, async () => {
      const handle = await this.resolveHandle(agentId, 'archiveAgent')
      try { return await handle.archive() } finally { this.handles.delete(agentId) }
    })
  }
  /** Rewind conversation and/or files to one message. */
  async rewind(agentId: string, messageId: string, mode: 'conversation' | 'files' | 'both'): Promise<void> {
    return this.run('rewind', agentId, async () => {
      await this.resolveHandle(agentId, 'rewind')
      await (await this.connection()).client.rewindAgent(agentId, messageId, mode)
    })
  }
  /** Transcript tail the daemon builds for a derived conversation (old `forkContext`). */
  async buildForkContext(agentId: string, messageId?: string): Promise<{ text: string; itemCount: number }> {
    return this.run('buildForkContext', agentId, async () => {
      await this.resolveHandle(agentId, 'buildForkContext')
      const payload = await (await this.connection()).client.buildAgentForkContext(
        agentId, messageId === undefined ? {} : { boundaryMessageId: messageId },
      )
      const attachment = isRecord(payload) ? payload['attachment'] : undefined
      return {
        text: isRecord(attachment) ? stringField(attachment, 'text') ?? '' : '',
        itemCount: isRecord(payload) ? numberField(payload, 'itemCount') ?? 0 : 0,
      }
    })
  }

  /**
   * Subscribe to provider-subagent upserts for a parent agent.
   *
   * Paseo only emits `agent.provider_subagents.update` after the session
   * observes that event, so the adapter owns both the observation and the
   * listener; the returned disposer releases them together.
   *
   * @param handler - called with the parent agent id of each update.
   * @returns disposer; safe to call before the daemon connection resolves.
   */
  onProviderSubagentUpdate(handler: (parentAgentId: string) => void): () => void {
    let disposed = false
    let release: (() => Promise<void>) | undefined
    let unsubscribe: (() => void) | undefined
    void this.connection().then(({ client }) => {
      if (disposed) return
      const feed = client.observeEvents(['agent.provider_subagents.update'] as never)
      release = () => feed.release()
      unsubscribe = feed.subscribe({
        // `snapshot` fires on first accept and after every reconnect; the
        // mirror treats it as a full resync because individual timeline
        // frames may have been missed while the socket was down.
        snapshot: () => { handler('*') },
        update: (message: unknown) => {
          const payload = isRecord(message) ? message['payload'] : undefined
          if (!isRecord(payload)) return
          if (payload['kind'] === 'upsert') {
            const subagent = payload['subagent']
            const parent = isRecord(subagent) ? subagent['parentAgentId'] : undefined
            if (typeof parent === 'string' && parent.length > 0) handler(parent)
            return
          }
          if (payload['kind'] === 'remove') {
            const parent = payload['parentAgentId']
            if (typeof parent === 'string' && parent.length > 0) handler(parent)
            return
          }
          // `timeline` frames are already folded by the periodic reconcile;
          // waking it on each frame would refetch the whole list per token.
        },
      })
      void feed.ready.catch((error: unknown) => {
        this.log('debug', `paseo[${this.hostId}]: provider subagent observation failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }).catch((error: unknown) => {
      this.log('debug', `paseo[${this.hostId}]: provider subagent subscription failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return () => {
      disposed = true
      unsubscribe?.()
      if (release !== undefined) void release().catch(() => undefined)
    }
  }

  /** Upload one prompt attachment to the daemon's filesystem (streamed, not path-referenced). */
  async uploadFile(input: PaseoUploadFileInput): Promise<PaseoUploadedFile> {
    return this.run('uploadFile', undefined, async () => uploadedFileOf(await (await this.connection()).client.uploadFile(input)))
  }
  /**
   * Provider handoff carrying one prompt; evicts the cached handle on
   * success (new provider session — next resolve re-attaches). Attachments
   * are cast structurally here (see `PaseoSwitchProviderInput` gap note).
   */
  async switchProvider(agentId: string, input: PaseoSwitchProviderInput): Promise<PaseoSwitchProviderResult> {
    return this.run('switchProvider', agentId, async () => {
      await this.resolveHandle(agentId, 'switchProvider')
      const { client } = await this.connection()
      const options = {
        ...input,
        images: input.images === undefined ? undefined : [...input.images],
        attachments: input.attachments === undefined ? undefined : [...input.attachments],
      } as unknown as Parameters<PaseoDaemonClient['switchAgentProvider']>[1]
      const result = await client.switchAgentProvider(agentId, options)
      this.handles.delete(agentId)
      const receipt = result as unknown as { messageId?: string }
      return {
        ...(result.agent?.id === undefined ? {} : { agentId: result.agent.id }),
        ...(receipt.messageId === undefined ? {} : { messageId: receipt.messageId }),
        ...(result.deliveryStatus === undefined ? {} : { deliveryStatus: result.deliveryStatus }),
      }
    })
  }
  /** Dial via the pool and return the live connection for one RPC. */
  private async connection(): Promise<PaseoHostConnection> {
    await this.pool.ensureConnected(this.hostId)
    return this.pool.client(this.hostId)
  }
  /** Run one RPC, translating failures into `PaseoRpcError` (warn-logged). */
  private async run<T>(operation: string, agentId: string | undefined, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (error) {
      const rpcError = classify(error, operation, agentId)
      this.log('warn', `paseo[${this.hostId}] rpc ${operation} failed (${rpcError.code}): ${rpcError.message}`)
      throw rpcError
    }
  }
  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    try { this.logger?.add(level, message) } catch { /* diagnostics must not break RPCs */ }
  }
}

