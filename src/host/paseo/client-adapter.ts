/**
 * Direct in-process adapter over the embedded Paseo agent engine.
 *
 * Replaces the WebSocket/IPC RPC adapter with direct calls into
 * {@link EmbeddedEngineRuntime}, keeping the exact surface consumed by
 * `TurnDriver`, `SubagentMirror`, `rpc-reads.ts` and `rpc-router.ts`.
 *
 * @module all-agents-in-dsh/host/paseo/client-adapter
 */

import type { AgentProviderNotice } from '@getpaseo/protocol/agent-types'
import type { AgentConfigApply } from '@getpaseo/protocol/messages'
import type {
  EmbeddedAgentHandle,
  EmbeddedControlsResult,
  EmbeddedPaseoEngine,
} from './engine-contract.js'
import { EngineUnavailableError, type EmbeddedEngineRuntime } from './embedded-engine.js'
import {
  agentControlOf, agentSnapshotOf, backgroundListOf, commandListOf, modeListOf, modelListOf,
  queueSnapshotOf, stringField, subagentListOf,
  type PaseoAgentCommand, type PaseoAgentControlSnapshot, type PaseoAgentSnapshot,
  type PaseoBackgroundItem, type PaseoMode, type PaseoModelDefinition,
  type PaseoPermissionResponse, type PaseoProviderEntry, type PaseoQueueSnapshot,
  type PaseoSendOptions, type PaseoSendReceipt, type PaseoSubagentDescriptor,
  type PaseoUploadedFile,
} from './model.js'

/** Minimal engine-runtime surface needed; {@link EmbeddedEngineRuntime} satisfies it. */
export interface PaseoEnginePort {
  ensureReady(): Promise<EmbeddedPaseoEngine>
  providers(force?: boolean): Promise<PaseoProviderEntry[]>
}

/** Diagnostics sink. Must not throw. */
export interface PaseoAdapterLogger {
  add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

/** Construction seams for {@link PaseoClientAdapter}. */
export interface PaseoClientAdapterOptions {
  readonly engine: PaseoEnginePort | EmbeddedEngineRuntime
  readonly logger?: PaseoAdapterLogger
}

/** Stable failure codes exposed to the coordinator and RPC router. */
export type PaseoRpcErrorCode = 'NOT_CONNECTED' | 'UNKNOWN_AGENT' | 'STALE_AGENT_HANDLE' | 'PROVIDER_SWITCH_FAILED' | 'PROVIDER_SWITCH_START_FAILED' | 'RPC_FAILED'

/** The single error type adapter callers see; `operation` names the failed call. */
export class PaseoRpcError extends Error {
  constructor(message: string, readonly code: string, readonly operation: string, readonly agentId?: string, override readonly cause?: unknown) {
    super(message)
    this.name = 'PaseoRpcError'
  }
}

/** Create one external agent. */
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

/** Draft config for {@link PaseoClientAdapter.controls}. */
export interface PaseoControlsDraft {
  readonly cwd: string
  readonly model?: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly providerOptions?: Record<string, unknown>
  readonly featureValues?: Record<string, unknown>
}

/** Provider-switch handoff input. */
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

/** Normalized switch result. */
export interface PaseoSwitchProviderResult {
  readonly agentId?: string
  readonly messageId?: string
  readonly deliveryStatus?: 'queued'
}

/** One prompt attachment written into the embedded engine's uploads directory. */
export interface PaseoUploadFileInput {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

function classify(error: unknown, operation: string, agentId?: string): PaseoRpcError {
  if (error instanceof PaseoRpcError) return error
  if (error instanceof EngineUnavailableError) {
    return new PaseoRpcError(error.message, 'NOT_CONNECTED', operation, agentId, error)
  }
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  if (name === 'AgentProviderSwitchStartError') return new PaseoRpcError(message, 'PROVIDER_SWITCH_START_FAILED', operation, agentId, error)
  if (name === 'AgentProviderSwitchError') return new PaseoRpcError(message, 'PROVIDER_SWITCH_FAILED', operation, agentId, error)
  if (/unknown agent|no such agent|agent not found|not held by this|archived/i.test(message)) {
    return new PaseoRpcError(message, 'UNKNOWN_AGENT', operation, agentId, error)
  }
  return new PaseoRpcError(message, 'RPC_FAILED', operation, agentId, error)
}

/** Agent operations backed directly by the embedded Paseo engine. */
export class PaseoClientAdapter {
  private readonly enginePort: PaseoEnginePort
  private readonly logger: PaseoAdapterLogger | undefined
  private readonly handles = new Map<string, EmbeddedAgentHandle>()
  private handleEngine: EmbeddedPaseoEngine | undefined

  constructor(options: PaseoClientAdapterOptions) {
    this.enginePort = options.engine
    this.logger = options.logger
  }

  /** Provider catalog of the embedded engine (TTL-cached unless `force`). */
  async providers(force = false): Promise<PaseoProviderEntry[]> {
    return this.run('providers', undefined, async () => await this.enginePort.providers(force))
  }

  /** Models for one kind, falling back to the snapshot copy. */
  async models(kind: string): Promise<PaseoModelDefinition[]> {
    return this.run('models', undefined, async () => {
      const snapshot = await this.enginePort.providers().catch((): PaseoProviderEntry[] => [])
      const fallback = snapshot.find((e) => e.provider === kind)?.models ?? []
      try {
        const engine = await this.enginePort.ensureReady()
        const models = modelListOf(await engine.models(kind))
        if (models.length > 0) return models
      } catch (error) {
        this.log('debug', `paseo: listModels(${kind}) failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      return fallback
    })
  }

  /** Modes for one kind, falling back to the snapshot copy. */
  async modes(kind: string): Promise<PaseoMode[]> {
    return this.run('modes', undefined, async () => {
      const snapshot = await this.enginePort.providers().catch((): PaseoProviderEntry[] => [])
      const fallback = snapshot.find((e) => e.provider === kind)?.modes ?? []
      try {
        const engine = await this.enginePort.ensureReady()
        const modes = modeListOf(await engine.modes(kind))
        if (modes.length > 0) return modes
      } catch (error) {
        this.log('debug', `paseo: listModes(${kind}) failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      return fallback
    })
  }

  /** Draft-agent feature controls + resolved options. */
  async controls(kind: string, draft: PaseoControlsDraft): Promise<EmbeddedControlsResult> {
    return this.run('controls', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      return await engine.controls(kind, draft)
    })
  }

  /** Open one external agent; handle is cached for subsequent calls. */
  async createAgent(input: PaseoCreateAgentInput): Promise<EmbeddedAgentHandle> {
    return this.run('createAgent', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      this.syncHandleEngine(engine)
      const handle = await engine.createAgent(input)
      this.handles.set(handle.id, handle)
      return handle
    })
  }

  /** Snapshot by id, or `undefined` when missing. */
  async agent(agentId: string): Promise<PaseoAgentSnapshot | undefined> {
    try {
      const engine = await this.enginePort.ensureReady()
      const current = await engine.agentSnapshot(agentId)
      return current === undefined ? undefined : agentSnapshotOf(current)
    } catch (error) {
      if (error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT') return undefined
      throw error
    }
  }

  /** Snapshot plus provider knobs/usage for the composer controls. */
  async agentControl(agentId: string): Promise<PaseoAgentControlSnapshot | undefined> {
    try {
      const engine = await this.enginePort.ensureReady()
      const current = await engine.agentSnapshot(agentId)
      return current === undefined ? undefined : agentControlOf(current)
    } catch (error) {
      if (error instanceof PaseoRpcError && error.code === 'UNKNOWN_AGENT') return undefined
      throw error
    }
  }

  /** Read-only list of live pending permission requests reported by the core. */
  async pendingPermissions(agentId: string): Promise<readonly unknown[]> {
    return this.run('pendingPermissions', agentId, async () => {
      const engine = await this.enginePort.ensureReady()
      if (typeof engine.pendingPermissions !== 'function') return []
      return await engine.pendingPermissions(agentId)
    })
  }

  /** Read-only list of stored timeline rows reported by the core (zero side effects). */
  async timelineRows(agentId: string): Promise<readonly unknown[]> {
    return this.run('timelineRows', agentId, async () => {
      const engine = await this.enginePort.ensureReady()
      if (typeof engine.timelineRows !== 'function') return []
      return await engine.timelineRows(agentId)
    })
  }

  /** Attach to an existing agent held by the embedded engine. */
  async attachAgent(agentId: string): Promise<EmbeddedAgentHandle> {
    return this.resolveHandle(agentId, 'attachAgent')
  }

  /** Return a live handle, evicting and throwing `UNKNOWN_AGENT` if gone/archived. */
  async resolveHandle(agentId: string, operation = 'resolveHandle'): Promise<EmbeddedAgentHandle> {
    return this.run(operation, agentId, async () => {
      const engine = await this.enginePort.ensureReady()
      this.syncHandleEngine(engine)
      const cached = this.handles.get(agentId)
      if (cached !== undefined) return cached
      const handle = await engine.getHandle(agentId)
      if (handle === undefined) {
        throw new PaseoRpcError(
          `The external agent ${agentId} is not held by this Host; send a prompt to reopen it.`,
          'UNKNOWN_AGENT',
          operation,
          agentId,
        )
      }
      this.handles.set(agentId, handle)
      return handle
    })
  }

  private syncHandleEngine(engine: EmbeddedPaseoEngine): void {
    if (this.handleEngine === engine) return
    this.handleEngine = engine
    this.handles.clear()
  }

  /** Alias of {@link resolveHandle} used by `TurnDriver`. */
  ensureHandle(agentId: string, operation?: string): Promise<EmbeddedAgentHandle> {
    return this.resolveHandle(agentId, operation)
  }

  /** Forget one cached handle. */
  forgetHandle(agentId: string): void { this.handles.delete(agentId) }

  /** Forget all cached handles. */
  clearHandles(): void { this.handles.clear() }

  /** Send one prompt directly to the embedded engine. */
  async send(agentId: string, text: string, opts: PaseoSendOptions = {}): Promise<PaseoSendReceipt> {
    return this.run('send', agentId, async () => {
      await this.resolveHandle(agentId, 'send')
      const engine = await this.enginePort.ensureReady()
      const receipt = await engine.send(agentId, text, opts)
      return {
        ...(receipt.messageId === undefined ? {} : { messageId: receipt.messageId }),
        ...(receipt.deliveryStatus === undefined ? {} : { deliveryStatus: receipt.deliveryStatus }),
      }
    })
  }

  /** Cancel the active turn; idle agents are a no-op. */
  async cancel(agentId: string): Promise<void> {
    return this.run('cancel', agentId, async () => {
      await this.resolveHandle(agentId, 'cancel')
      await (await this.enginePort.ensureReady()).cancel(agentId)
    })
  }

  /** Switch model (`null` clears to provider default). */
  async setModel(agentId: string, model: string | null): Promise<void> {
    await this.applyConfig(agentId, { modelId: model })
  }

  /** Switch mode. */
  async setMode(agentId: string, modeId: string): Promise<void> {
    await this.applyConfig(agentId, { modeId })
  }

  /** Switch thinking level (`null` clears). */
  async setThinking(agentId: string, thinkingOptionId: string | null): Promise<void> {
    await this.applyConfig(agentId, { thinkingOptionId })
  }

  /** Patch provider options. */
  async setOptions(agentId: string, patch: Record<string, unknown>): Promise<void> {
    return this.run('setOptions', agentId, async () => {
      await (await this.resolveHandle(agentId, 'setOptions')).setOptions(patch)
    })
  }

  /** Write one provider feature control by key. */
  async setOption(agentId: string, key: string, value: unknown): Promise<void> {
    return this.setOptions(agentId, { [key]: value })
  }

  /** Apply a whole config bundle (atomic when supported by the installed Paseo version). */
  async applyConfig(agentId: string, config: AgentConfigApply, expectedProvider?: string): Promise<AgentProviderNotice | null> {
    return this.run('applyConfig', agentId, async () => {
      await this.resolveHandle(agentId, 'applyConfig')
      const engine = await this.enginePort.ensureReady()
      return await engine.applyConfig(agentId, {
        ...(config.modelId === undefined ? {} : { modelId: config.modelId }),
        ...(config.modeId === undefined ? {} : { modeId: config.modeId }),
        ...(config.thinkingOptionId === undefined ? {} : { thinkingOptionId: config.thinkingOptionId }),
        ...(config.options === undefined ? {} : { options: config.options as Record<string, unknown> }),
      }, expectedProvider)
    })
  }

  /** Answer one pending permission/question request. */
  async respondToPermission(agentId: string, requestId: string, response: PaseoPermissionResponse): Promise<void> {
    return this.run('respondToPermission', agentId, async () => {
      await (await this.resolveHandle(agentId, 'respondToPermission')).respondToPermission({ requestId, response })
    })
  }

  /** Slash commands/skills published by the external agent itself. */
  async commands(agentId: string): Promise<{ commands: PaseoAgentCommand[]; error?: string }> {
    return this.run('commands', agentId, async () => {
      const result = await (await this.resolveHandle(agentId, 'commands')).commands()
      const error = stringField(result, 'error')
      return { commands: commandListOf(result), ...(error === undefined || error.length === 0 ? {} : { error }) }
    })
  }

  /** Slash commands/skills for a draft provider config before an agent is started. */
  async draftCommands(
    agentKind: string,
    draft: { readonly cwd: string; readonly model?: string; readonly modeId?: string; readonly thinkingOptionId?: string; readonly options?: Record<string, unknown> },
  ): Promise<{ commands: PaseoAgentCommand[]; error?: string }> {
    return this.run('draftCommands', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      const result = await engine.draftCommands(agentKind, draft)
      const error = stringField(result, 'error')
      return { commands: commandListOf(result), ...(error === undefined || error.length === 0 ? {} : { error }) }
    })
  }

  /** Queued prompts and held flag. */
  async queue(agentId: string): Promise<PaseoQueueSnapshot> {
    return this.run('queue', agentId, async () => queueSnapshotOf(await (await this.resolveHandle(agentId, 'queue')).queue.list()))
  }

  /** Withdraw one queued prompt. */
  async withdrawQueued(agentId: string, messageId: string): Promise<void> {
    return this.run('withdrawQueued', agentId, async () => {
      await (await this.resolveHandle(agentId, 'withdrawQueued')).queue.withdraw(messageId)
    })
  }

  /** Promote one queued prompt (`steer` or `interrupt`). */
  async promoteQueued(agentId: string, messageId: string, behavior: 'interrupt' | 'steer'): Promise<void> {
    return this.run('promoteQueued', agentId, async () => {
      await (await this.resolveHandle(agentId, 'promoteQueued')).queue.promote(messageId, behavior)
    })
  }

  /** Background tasks the agent reports. */
  async background(agentId: string): Promise<PaseoBackgroundItem[]> {
    return this.run('background', agentId, async () => backgroundListOf(await (await this.resolveHandle(agentId, 'background')).backgroundWork.list()))
  }

  /** Stop one background task. */
  async stopBackground(agentId: string, item: PaseoBackgroundItem): Promise<void> {
    return this.run('stopBackground', agentId, async () => {
      await (await this.resolveHandle(agentId, 'stopBackground')).backgroundWork.stop(item.wire)
    })
  }

  /** Provider-native subagents (including archived rows). */
  async subagents(agentId: string): Promise<PaseoSubagentDescriptor[]> {
    return this.run('subagents', agentId, async () => {
      await this.resolveHandle(agentId, 'subagents')
      const engine = await this.enginePort.ensureReady()
      return subagentListOf(await engine.subagents(agentId, { includeArchived: true }))
    })
  }

  /** Archive one or more provider subagents under a parent. */
  async archiveProviderSubagents(parentAgentId: string, subagentIds: readonly string[]): Promise<void> {
    return this.run('archiveProviderSubagents', parentAgentId, async () => {
      await this.resolveHandle(parentAgentId, 'archiveProviderSubagents')
      await (await this.enginePort.ensureReady()).archiveProviderSubagents(parentAgentId, subagentIds)
    })
  }

  /** Restore one archived provider agent. */
  async unarchiveAgent(agentId: string): Promise<void> {
    return this.run('unarchiveAgent', agentId, async () => {
      await (await this.enginePort.ensureReady()).unarchiveAgent(agentId)
      this.handles.delete(agentId)
    })
  }

  /** Recent local provider sessions available for import. */
  async recentProviderSessions(providerId?: string, cwd?: string): Promise<readonly { providerId: string; providerLabel: string; providerSessionId: string; cwd: string; title?: string | null; firstPromptPreview?: string | null; lastPromptPreview?: string | null; lastActivityAt: string }[]> {
    return this.run('recentProviderSessions', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      return await engine.recentProviderSessions(providerId, cwd)
    })
  }

  /** Import one provider session and return its new agent id. */
  async importProviderSession(providerId: string, providerSessionId: string, cwd?: string): Promise<string | undefined> {
    return this.run('importProviderSession', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      return await engine.importProviderSession(providerId, providerSessionId, cwd)
    })
  }

  /** Raw provider timeline for one mirrored subagent. */
  async fetchProviderSubagentTimeline(parentAgentId: string, subagentId: string): Promise<unknown> {
    return this.run('fetchProviderSubagentTimeline', parentAgentId, async () => {
      await this.resolveHandle(parentAgentId, 'fetchProviderSubagentTimeline')
      return await (await this.enginePort.ensureReady()).fetchProviderSubagentTimeline(parentAgentId, subagentId)
    })
  }

  /** Detach the live runtime for one agent (storage preserved). */
  async detachAgent(agentId: string): Promise<void> {
    return this.run('detachAgent', agentId, async () => {
      const handle = await this.resolveHandle(agentId, 'detachAgent')
      try { await handle.detach() } finally { this.handles.delete(agentId) }
    })
  }

  /** Archive one agent. */
  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    return this.run('archiveAgent', agentId, async () => {
      const handle = await this.resolveHandle(agentId, 'archiveAgent')
      try { return await handle.archive() } finally { this.handles.delete(agentId) }
    })
  }

  /** Rewind conversation and/or files to one completed message. */
  async rewind(agentId: string, messageId: string, mode: 'conversation' | 'files' | 'both'): Promise<void> {
    return this.run('rewind', agentId, async () => {
      await this.resolveHandle(agentId, 'rewind')
      await (await this.enginePort.ensureReady()).rewind(agentId, messageId, mode)
    })
  }

  /** Build the transcript handoff text for a forked conversation. */
  async buildForkContext(agentId: string, messageId?: string): Promise<{ text: string; itemCount: number }> {
    return this.run('buildForkContext', agentId, async () => {
      await this.resolveHandle(agentId, 'buildForkContext')
      return await (await this.enginePort.ensureReady()).buildForkContext(agentId, messageId)
    })
  }

  /** Subscribe to provider-subagent upserts across the embedded engine. */
  onProviderSubagentUpdate(handler: (parentAgentId: string) => void): () => void {
    let disposed = false
    let unsubscribe: (() => void) | undefined
    void this.enginePort.ensureReady().then((engine) => {
      if (disposed) return
      unsubscribe = engine.onProviderSubagentUpdate(handler)
    }).catch((error: unknown) => {
      this.log('debug', `paseo: provider subagent subscription failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }

  /** Persist an uploaded prompt attachment under `<dataDir>/uploads/`. */
  async uploadFile(input: PaseoUploadFileInput): Promise<PaseoUploadedFile> {
    return this.run('uploadFile', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      return await engine.uploadFile(input)
    })
  }

  /** Delete an unused temporary upload strictly inside `<dataDir>/uploads/`. */
  async deleteUpload(id: string): Promise<void> {
    return this.run('deleteUpload', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      if (typeof engine.deleteUpload !== 'function') return
      await engine.deleteUpload(id)
    })
  }

  /** Collect Paseo's diagnostic report for one provider id. */
  async providerDiagnostic(providerId: string): Promise<string> {
    return this.run('providerDiagnostic', undefined, async () => {
      const engine = await this.enginePort.ensureReady()
      return await engine.providerDiagnostic(providerId)
    })
  }

  /** Switch provider with handoff context. */
  async switchProvider(agentId: string, input: PaseoSwitchProviderInput): Promise<PaseoSwitchProviderResult> {
    return this.run('switchProvider', agentId, async () => {
      await this.resolveHandle(agentId, 'switchProvider')
      const result = await (await this.enginePort.ensureReady()).switchProvider(agentId, input)
      this.handles.delete(agentId)
      return result
    })
  }

  private async run<T>(operation: string, agentId: string | undefined, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (error) {
      const rpcError = classify(error, operation, agentId)
      this.log('warn', `paseo: ${operation} failed (${rpcError.code}): ${rpcError.message}`)
      throw rpcError
    }
  }

  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    try { this.logger?.add(level, message) } catch { /* diagnostics must not break calls */ }
  }
}
