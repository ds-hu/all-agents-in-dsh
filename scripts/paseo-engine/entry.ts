/**
 * Single adapter entry point bundling Paseo's pure Agent core into
 * `lib/paseo-engine.mjs` via `scripts/build-paseo-engine.mjs`.
 *
 * Excluded by construction (never imported, hard-checked by the bundler):
 *   - bootstrap / Express / HTTP / WebSocket / Owner IPC / Relay / Web UI
 *   - orchestration-skills / bundled Paseo skills
 *   - Paseo MCP server & tool catalog (paseoToolsEnabled: false, mcpBaseUrl: null)
 *   - terminal-worker (node-pty / @xterm/*)
 *   - speech (sherpa-onnx-node)
 *   - git-metadata / worktree / FileObserver / Schedule / Tunnel / BrowserTools
 *
 * Keeping every `@paseo-internal/*` reference inside this file means updating
 * Paseo only requires bumping `@getpaseo/server` + `@getpaseo/protocol` and
 * running `npm run build`.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

import { AgentManager } from '@paseo-internal/agent/agent-manager.js'
import { AgentStorage } from '@paseo-internal/agent/agent-storage.js'
import { ProviderSnapshotManager } from '@paseo-internal/agent/provider-snapshot-manager.js'
import { createStoredAgentTimeline, timelineSchema } from '@paseo-internal/agent/timeline/index.js'
import {
  agentMessageQueueSchema,
  createAgentMessageDelivery,
  createSqliteAgentMessageQueueStore,
} from '@paseo-internal/agent/agent-messages/index.js'
import { resolveAgentPrompt } from '@paseo-internal/agent/prompt-attachments.js'
import {
  AgentTurnBusyError,
  sendPreparedPromptToAgent,
  sendPromptToAgent,
  waitForAgentRunStartWithTimeout,
  waitForQueuedRunStart,
} from '@paseo-internal/agent/agent-prompt.js'
import { runQueuedProviderSwitch, startProviderSwitchTurn } from '@paseo-internal/agent/provider-switch-turn.js'
import { buildAgentForkContextAttachment } from '@paseo-internal/agent/activity-curator.js'
import {
  buildStoredAgentPayload,
  toAgentPayload,
  toRecentProviderSessionDescriptorPayload,
} from '@paseo-internal/agent/agent-projections.js'
import { foldFeatureValues } from '@paseo-internal/agent/option-controls.js'
import { openDaemonDatabase } from '@paseo-internal/database/index.js'
import { attachAgentStoragePersistence } from '@paseo-internal/persistence-hooks.js'
import { PASEO_ENGINE_VERSION } from 'virtual:paseo-daemon-version'
import { BUILTIN_PROVIDER_PLUGIN_IDS, loadBuiltinProviderRegistrations } from 'virtual:paseo-builtin-providers'
import { setEmbeddedPaseoHome } from 'virtual:paseo-home-override'

import type {
  EmbeddedAgentHandle,
  EmbeddedConfigPatch,
  EmbeddedControlsDraft,
  EmbeddedControlsResult,
  EmbeddedCreateAgentInput,
  EmbeddedEngineLogger,
  EmbeddedImportableSession,
  EmbeddedPaseoEngine,
  EmbeddedPaseoEngineOptions,
  EmbeddedSendOptions,
  EmbeddedSendReceipt,
  EmbeddedSwitchProviderInput,
  EmbeddedSwitchProviderResult,
  EmbeddedTimelineFrame,
  EmbeddedTimelineSubscription,
  EmbeddedUploadedFile,
  EmbeddedUploadFileInput,
} from '../../src/host/paseo/engine-contract.js'

const DEFAULT_BACKGROUND_REFRESH_MS = 10 * 60 * 1_000
const DEFAULT_WORKSPACE_ID = 'dsh-local'
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const AGENT_CLOSE_TIMEOUT_MS = 10_000

/** Minimal pino-compatible logger forwarding directly to AAID's DiagnosticLog. */
function createLogger(sink: EmbeddedEngineLogger | undefined, bindings: Record<string, unknown> = {}) {
  const scope = typeof bindings['module'] === 'string'
    ? bindings['module']
    : typeof bindings['component'] === 'string'
      ? bindings['component']
      : 'engine'
  const emit = (level: 'debug' | 'info' | 'warn' | 'error', args: unknown[]): void => {
    if (sink === undefined) return
    let meta: Record<string, unknown> | undefined
    let message = ''
    if (args.length >= 2 && typeof args[0] === 'object' && args[0] !== null && typeof args[1] === 'string') {
      meta = args[0] as Record<string, unknown>
      message = args[1]
    } else if (args.length >= 1 && typeof args[0] === 'string') {
      message = args[0]
    } else if (args.length >= 1 && args[0] instanceof Error) {
      message = args[0].message
    } else {
      return
    }
    const err = meta?.['err']
    const detail = err instanceof Error ? `: ${err.message}` : ''
    try { sink.add(level, `paseo-engine[${scope}]: ${message}${detail}`) } catch { /* logging must never fail */ }
  }
  const logger = {
    level: 'info',
    trace: (...args: unknown[]) => emit('debug', args),
    debug: (...args: unknown[]) => emit('debug', args),
    info: (...args: unknown[]) => emit('info', args),
    warn: (...args: unknown[]) => emit('warn', args),
    error: (...args: unknown[]) => emit('error', args),
    fatal: (...args: unknown[]) => emit('error', args),
    silent: () => {},
    isLevelEnabled: (lvl: string) => lvl !== 'trace',
    child: (extra: Record<string, unknown>) => createLogger(sink, { ...bindings, ...extra }),
  }
  return logger
}

function sanitizeFileName(name: string): string {
  const base = basename(name || 'attachment').replace(/[^\w.\-()+ ]+/g, '_')
  return base.length > 0 ? base.slice(0, 160) : 'attachment'
}

function safeExt(name: string): string {
  const ext = extname(name).toLowerCase()
  return /^\.[a-z0-9]{1,12}$/.test(ext) ? ext : ''
}

function formatProviderModel(agentKind: string, model: string | undefined): string {
  return model && model.length > 0 && !agentKind.includes('/') ? `${agentKind}/${model}` : agentKind
}

function splitProviderAndModel(provider: string, explicitModel?: string | null): { provider: string; model?: string } {
  if (explicitModel && explicitModel.length > 0) return { provider, model: explicitModel }
  const slash = provider.indexOf('/')
  if (slash > 0 && slash < provider.length - 1) {
    return { provider: provider.slice(0, slash), model: provider.slice(slash + 1) }
  }
  return { provider }
}

/** Reject any malformed uploaded attachment shape before entering Paseo. */
function normalizeAttachments(raw: readonly unknown[] | undefined): Array<Record<string, unknown>> | undefined {
  if (!raw || raw.length === 0) return undefined
  return raw.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
}

/** Extract provider/model/config snapshot using Paseo's own projection helper. */
function snapshotOf(agentManager: AgentManager, agentId: string): unknown | undefined {
  const agent = agentManager.getAgent(agentId)
  if (!agent) return undefined
  return toAgentPayload(agent)
}

function hasApplyAgentConfig(manager: unknown): manager is {
  applyAgentConfig(agentId: string, patch: Record<string, unknown>, options?: { expectedProvider?: string }): Promise<unknown>
} {
  return typeof (manager as { applyAgentConfig?: unknown }).applyAgentConfig === 'function'
}

export { PASEO_ENGINE_VERSION, BUILTIN_PROVIDER_PLUGIN_IDS as BUILTIN_PROVIDER_PLUGINS }

/** Create and initialize one isolated, zero-injection embedded Paseo engine. */
export async function createEmbeddedPaseoEngine(options: EmbeddedPaseoEngineOptions): Promise<EmbeddedPaseoEngine> {
  const dataDir = options.dataDir
  const logger = createLogger(options.logger)
  setEmbeddedPaseoHome(dataDir)
  await mkdir(dataDir, { recursive: true })
  await mkdir(join(dataDir, 'agents'), { recursive: true })
  await mkdir(join(dataDir, 'cache'), { recursive: true })
  await mkdir(join(dataDir, 'uploads'), { recursive: true })

  // Only timeline + message queue schemas: no MCP server, no access, no subscriptions tables.
  const database = openDaemonDatabase({
    path: join(dataDir, 'paseo.db'),
    modules: [timelineSchema, agentMessageQueueSchema],
    logger: logger.child({ module: 'database' }),
  })
  const timeline = createStoredAgentTimeline(database)
  const queueStore = createSqliteAgentMessageQueueStore(database)
  const agentStorage = new AgentStorage(join(dataDir, 'agents'), logger)
  await agentStorage.initialize()

  const refreshIntervalMs = options.backgroundRefreshIntervalMs ?? DEFAULT_BACKGROUND_REFRESH_MS
  const providerSnapshotManager = new ProviderSnapshotManager({
    logger: logger.child({ module: 'provider-snapshot-manager' }),
    catalogCachePath: join(dataDir, 'cache', 'provider-catalogs.json'),
    ...(refreshIntervalMs > 0 ? { backgroundRefresh: { intervalMs: refreshIntervalMs } } : {}),
  })

  const pluginRegistrations = loadBuiltinProviderRegistrations(logger)
  const initialState = providerSnapshotManager.getAgentManagerProviderState()

  // HARD ZERO-INJECTION CONFIGURATION:
  // No Paseo tools, no MCP server, no plugin sessions, no terminal manager, no appended system prompt.
  const agentManager = new AgentManager({
    clients: initialState.clients,
    providerDefinitions: initialState.providerDefinitions,
    registry: agentStorage,
    timeline,
    terminalManager: null,
    mcpBaseUrl: undefined,
    paseoToolsEnabled: false,
    paseoToolCatalogFactory: undefined,
    pluginSessions: undefined,
    pluginLifecycle: undefined,
    appendSystemPrompt: '',
    resolvePaseoToolPolicy: () => ({ enabled: false }),
    logger: logger.child({ module: 'agent-manager' }),
  })

  // Register the 7 built-in provider plugins (antigravity, fx, goose, hermes, hoplite, mistral-vibe, muse).
  // Usage sources, tunnels and worktree plugins are intentionally dropped at registration time.
  if (pluginRegistrations.length > 0) {
    agentManager.updateProviderRegistry(
      providerSnapshotManager.replacePluginProviders(pluginRegistrations),
    )
  }

  const detachPersistence = attachAgentStoragePersistence(logger, agentManager, agentStorage)

  const agentMessages = createAgentMessageDelivery({
    store: queueStore,
    paseoHome: dataDir,
    recipientStatus: async (agentId) => {
      const record = await agentStorage.get(agentId)
      if (!record) return { status: 'deleted' }
      return {
        status: record.archivedAt ? 'archived' : 'active',
        ...(record.archivedQueueIds?.length ? { clearedMessageIds: record.archivedQueueIds } : {}),
      }
    },
    onClearedMessageIdsPurged: (agentId, purgedIds) => agentManager.removeArchivedQueueIds(agentId, purgedIds),
    readHistory: async (agentId) => await agentManager.getTimeline(agentId),
    tryRunOutOfBand: (request, onAccepted) => agentManager.tryRunOutOfBand(
      request.recipientId,
      request.prompt,
      {
        clientMessageId: request.messageIds[0],
        ...(request.uploadedImages.length > 0 ? { uploadedImages: request.uploadedImages } : {}),
        ...(request.uploadedImagesByMessageId.size > 0
          ? { uploadedImagesByMessageId: request.uploadedImagesByMessageId }
          : {}),
      },
      onAccepted,
    ),
    isRunning: (agentId) => agentManager.hasInFlightRun(agentId),
    canSteer: (agentId) => agentManager.canSteer(agentId),
    hasPendingPermission: (agentId) => agentManager.hasPendingPermissions(agentId),
    subscribe: (listener) => agentManager.subscribe((event) => {
      if (event.type === 'agent_state') listener(event.agent.id)
    }, { replayState: false }),
    onStop: (notify) => agentManager.onStop(notify),
    onFollowUpCleared: (agentId) => agentManager.releasePendingTurnClaim(agentId),
    dispatch: async (batch) => {
      const sendLogger = logger.child({ module: 'queue-dispatch' })
      const send = {
        agentManager,
        agentStorage,
        agentId: batch.recipientId,
        prompt: batch.prompt,
        ...(batch.uploadedImages.length > 0 ? { uploadedImages: batch.uploadedImages } : {}),
        ...(batch.uploadedImagesByMessageId.size > 0
          ? { uploadedImagesByMessageId: batch.uploadedImagesByMessageId }
          : {}),
        activeTurnBehavior: batch.activeTurnBehavior,
        idleOnly: batch.idleOnly,
        admit: batch.admit,
        clearPendingPermissions: batch.clearPendingPermissions,
        unarchive: batch.unarchive,
        logger: sendLogger,
      }
      const dispatched = batch.providerSwitch
        ? await runQueuedProviderSwitch({
            ...send,
            providerSwitch: batch.providerSwitch,
            messageId: batch.messageIds[0] ?? randomUUID(),
          })
        : await sendPreparedPromptToAgent({
            ...send,
            replaceRunning: batch.replaceRunning,
            sessionMode: batch.sessionMode,
            runOptions: { clientMessageId: batch.messageIds[0] },
          })
      if (dispatched.disposition === 'turn_started') {
        await waitForQueuedRunStart(agentManager, batch.recipientId, dispatched.started)
      }
      return dispatched.disposition
    },
    awaitStart: (agentId, started) => waitForAgentRunStartWithTimeout(agentManager, agentId, started),
    onError: (err, batch) => {
      logger.error({ err, agentId: batch.recipientId, messageIds: batch.messageIds }, 'agent message delivery failed')
    },
  })
  agentManager.setQueuedFollowUpHook({
    hasReadyFollowUp: (agentId) => agentMessages.hasReadyFollowUp(agentId),
    onForegroundTurnFinalized: (agentId) => agentMessages.notifyTurnEnded(agentId),
  })
  await agentMessages.start()

  const providerListeners = new Set<(entries: unknown[]) => void>()
  const handleProviderChange = (): void => {
    void providerSnapshotManager.listProviders({ wait: false }).then((entries) => {
      for (const listener of [...providerListeners]) {
        try { listener(entries) } catch { /* isolate listener */ }
      }
    }).catch(() => undefined)
  }
  providerSnapshotManager.on('change', handleProviderChange)

  let disposed = false
  let disposePromise: Promise<void> | undefined
  const assertOpen = (): void => {
    if (disposed) throw new Error('embedded Paseo engine has been disposed')
  }

  /** Build a live handle wrapper around one Paseo agent id. */
  function makeHandle(agentId: string): EmbeddedAgentHandle {
    const handle: EmbeddedAgentHandle = {
      id: agentId,
      timeline: {
        subscribe(listener: (frame: EmbeddedTimelineFrame) => void): EmbeddedTimelineSubscription {
          const unsubscribe = agentManager.subscribe((event) => {
            if (event.type === 'agent_stream' && event.agentId === agentId) {
              listener({ agentId, event: event.event })
            } else if (event.type === 'timeline_retirement' && event.agentId === agentId) {
              listener({ agentId, event: { type: 'rewind' } })
            }
          }, { agentId, replayState: false })
          return {
            ready: Promise.resolve(),
            release: async () => { unsubscribe() },
          }
        },
      },
      current: () => snapshotOf(agentManager, agentId),
      refresh: async () => {
        const snap = snapshotOf(agentManager, agentId)
        if (snap !== undefined) return { agent: snap }
        const stored = await agentStorage.get(agentId)
        if (!stored || stored.archivedAt) {
          throw new Error(`Unknown agent: ${agentId}`)
        }
        return {
          agent: buildStoredAgentPayload(
            stored,
            providerSnapshotManager.listRegisteredProviderIds(),
            (provider, own) => agentManager.effectiveOptionsFor(provider, own),
          ),
        }
      },
      setOptions: async (patch) => {
        await agentManager.setAgentOptions(agentId, patch)
      },
      respondToPermission: async ({ requestId, response }) => {
        await agentManager.respondToPermission(agentId, requestId, response)
      },
      commands: async () => {
        const live = agentManager.getAgent(agentId)
        if (live?.session?.listCommands) {
          try {
            const commands = await live.session.listCommands()
            return { commands }
          } catch (error) {
            return { commands: [], error: error instanceof Error ? error.message : String(error) }
          }
        }
        if (live) {
          try {
            const commands = await agentManager.listDraftCommands(live.config)
            return { commands }
          } catch (error) {
            return { commands: [], error: error instanceof Error ? error.message : String(error) }
          }
        }
        return { commands: [] }
      },
      queue: {
        list: async () => {
          const snapshot = await agentMessages.list(agentId)
          return {
            held: snapshot.held,
            items: snapshot.items.map((item) => ({
              id: item.id,
              seq: item.seq,
              text: item.text,
              sender: item.source?.kind === 'agent-message'
                ? { kind: 'agent_message', ...(item.source.title ? { title: item.source.title } : {}) }
                : item.source?.kind === 'agent-notification'
                  ? { kind: 'agent_notification', ...(item.source.title ? { title: item.source.title } : {}) }
                  : { kind: 'user' },
              held: item.held,
              state: item.state,
            })),
          }
        },
        withdraw: async (messageId) => {
          await agentMessages.withdraw(agentId, messageId)
        },
        promote: async (messageId, behavior) => {
          await agentMessages.promote(agentId, messageId, behavior)
        },
      },
      backgroundWork: {
        list: async () => agentManager.listAgentBackgroundWork(agentId),
        stop: async (item) => {
          const record = item as { id?: string; itemId?: string; stopToken?: string }
          const itemId = typeof record.itemId === 'string' ? record.itemId : typeof record.id === 'string' ? record.id : ''
          if (!itemId) throw new Error('background item is missing id')
          if (typeof record.stopToken !== 'string' || record.stopToken.length === 0) {
            throw new Error('background item is missing stopToken')
          }
          await agentManager.stopAgentBackgroundWork({
            agentId,
            itemId,
            stopToken: record.stopToken,
            canManageAutomation: false,
          })
        },
      },
      detach: async () => {
        await agentManager.closeAgent(agentId)
      },
      archive: async () => {
        const archivedAt = new Date().toISOString()
        await agentManager.archiveAgent(agentId, archivedAt)
        return { archivedAt }
      },
    }
    return handle
  }

  return {
    version: PASEO_ENGINE_VERSION,
    dataDir,
    builtinPluginProviders: BUILTIN_PROVIDER_PLUGIN_IDS,
    zeroInjectionPolicy: {
      paseoToolsEnabled: false,
      mcpInjected: false,
      appendSystemPrompt: '',
      orchestrationSkills: false,
    },
    async ready(): Promise<void> {
      assertOpen()
    },
    async providers(force = false) {
      assertOpen()
      if (force) {
        await providerSnapshotManager.refreshSettingsSnapshot().catch((error: unknown) => {
          logger.warn({ err: error }, 'provider catalog refresh failed')
        })
      }
      return await providerSnapshotManager.listProviders({ wait: false })
    },
    onProvidersChange(listener) {
      providerListeners.add(listener as (entries: unknown[]) => void)
      return () => { providerListeners.delete(listener as (entries: unknown[]) => void) }
    },
    async models(kind) {
      assertOpen()
      return await providerSnapshotManager.listModels({ provider: kind, wait: false })
    },
    async modes(kind) {
      assertOpen()
      return await providerSnapshotManager.listModes({ provider: kind, wait: false })
    },
    async controls(kind: string, draft: EmbeddedControlsDraft): Promise<EmbeddedControlsResult> {
      assertOpen()
      const resolved = await agentManager.listDraftControls({
        provider: kind,
        cwd: draft.cwd,
        ...(draft.model === undefined ? {} : { model: draft.model }),
        ...(draft.modeId === undefined ? {} : { modeId: draft.modeId }),
        ...(draft.thinkingOptionId === undefined ? {} : { thinkingOptionId: draft.thinkingOptionId }),
        ...(draft.providerOptions === undefined ? {} : { providerOptions: draft.providerOptions }),
      } as Parameters<AgentManager['listDraftControls']>[0])
      return {
        controls: resolved.controls ?? [],
        features: [],
        options: resolved.options ?? {},
      }
    },
    async createAgent(input: EmbeddedCreateAgentInput): Promise<EmbeddedAgentHandle> {
      assertOpen()
      const parsed = splitProviderAndModel(formatProviderModel(input.agentKind, input.model), input.model)
      const config = foldFeatureValues({
        provider: parsed.provider,
        cwd: input.cwd,
        ...(parsed.model === undefined ? {} : { model: parsed.model }),
        ...(input.modeId === undefined ? {} : { modeId: input.modeId }),
        ...(input.thinkingOptionId === undefined ? {} : { thinkingOptionId: input.thinkingOptionId }),
        ...(input.options === undefined ? {} : { providerOptions: input.options }),
        ...(input.featureValues === undefined ? {} : { featureValues: input.featureValues }),
      })
      const resolvedCreateConfig = await providerSnapshotManager.resolveCreateConfig({
        cwd: config.cwd,
        provider: config.provider,
        requestedMode: config.modeId,
        providerOptions: config.providerOptions,
        parent: null,
        unattended: false,
      })
      const agent = await agentManager.createAgent(
        {
          ...config,
          modeId: resolvedCreateConfig.modeId,
          providerOptions: resolvedCreateConfig.providerOptions,
          // Guarantee zero Paseo prompt/MCP injection at the config level as well.
          mcpServers: undefined,
          systemPrompt: undefined,
        },
        undefined,
        {
          approveProjectResources: true,
          labels: {},
          metadata: { 'all-agents-in-dsh': true },
          initialTitle: input.title ?? null,
          workspaceId: DEFAULT_WORKSPACE_ID,
          background: false,
        },
      )
      return makeHandle(agent.id)
    },
    async getHandle(agentId: string): Promise<EmbeddedAgentHandle | undefined> {
      assertOpen()
      if (agentManager.getAgent(agentId)) return makeHandle(agentId)
      const stored = await agentStorage.get(agentId)
      if (!stored || stored.archivedAt) return undefined
      return makeHandle(agentId)
    },
    async agentSnapshot(agentId: string): Promise<unknown | undefined> {
      assertOpen()
      return snapshotOf(agentManager, agentId)
    },
    async send(agentId: string, text: string, opts: EmbeddedSendOptions = {}): Promise<EmbeddedSendReceipt> {
      assertOpen()
      const attachments = normalizeAttachments(opts.attachments) as Parameters<typeof resolveAgentPrompt>[0]['attachments']
      const resolved = await resolveAgentPrompt({
        paseoHome: dataDir,
        text,
        images: opts.images ? [...opts.images] : undefined,
        attachments,
        logger: logger.child({ module: 'prompt' }),
      })
      const messageId = opts.messageId ?? randomUUID()
      // `sendPromptToAgent` maps every non-'steer' behavior to 'interrupt'.
      // Use `idleOnly: true` atomically and enqueue on `AgentTurnBusyError` so
      // a turn starting between check and dispatch can never be interrupted.
      if (opts.activeTurnBehavior === 'queue') {
        if (!agentManager.hasInFlightRun(agentId)) {
          try {
            const dispatched = await sendPreparedPromptToAgent({
              agentManager,
              agentStorage,
              agentId,
              prompt: resolved.prompt,
              uploadedImages: resolved.uploadedImages,
              idleOnly: true,
              sessionMode: opts.sessionMode,
              clearPendingPermissions: opts.clearPendingPermissions,
              runOptions: { clientMessageId: messageId },
              logger: logger.child({ module: 'send' }),
            })
            return { messageId, deliveryStatus: dispatched.disposition }
          } catch (error) {
            if (!(error instanceof AgentTurnBusyError)) throw error
          }
        }
        await agentMessages.enqueue({
          recipientId: agentId,
          messageId,
          text,
          attachments: resolved.attachments,
          ...(opts.sessionMode === undefined ? {} : { sessionMode: opts.sessionMode }),
          ...(opts.clearPendingPermissions === undefined ? {} : { clearPendingPermissions: opts.clearPendingPermissions }),
        })
        return { messageId, deliveryStatus: 'queued' }
      }
      const result = await sendPromptToAgent({
        agentMessages,
        agentManager,
        agentStorage,
        agentId,
        prompt: resolved.prompt,
        text,
        attachments: resolved.attachments,
        uploadedImages: resolved.uploadedImages,
        messageId,
        sessionMode: opts.sessionMode,
        activeTurnBehavior: opts.activeTurnBehavior === 'steer' ? 'steer' : 'interrupt',
        clearPendingPermissions: opts.clearPendingPermissions,
        runOptions: { clientMessageId: messageId },
        logger: logger.child({ module: 'send' }),
      })
      return {
        messageId,
        deliveryStatus: result.disposition,
      }
    },
    async cancel(agentId: string): Promise<void> {
      assertOpen()
      await agentManager.cancelAgentRun(agentId)
    },
    async applyConfig(agentId: string, patch: EmbeddedConfigPatch, expectedProvider?: string) {
      assertOpen()
      const opts = expectedProvider === undefined ? undefined : { expectedProvider }
      if (hasApplyAgentConfig(agentManager)) {
        return (await agentManager.applyAgentConfig(agentId, patch as Record<string, unknown>, opts)) as Awaited<ReturnType<EmbeddedPaseoEngine['applyConfig']>>
      }
      // Compatibility with @getpaseo/server@0.22.3 (individual setters).
      let lastNotice: unknown = null
      if (patch.modelId !== undefined) await agentManager.setAgentModel(agentId, patch.modelId, opts)
      if (patch.modeId !== undefined && patch.modeId !== null) lastNotice = await agentManager.setAgentMode(agentId, patch.modeId, opts)
      if (patch.thinkingOptionId !== undefined) lastNotice = await agentManager.setAgentThinkingOption(agentId, patch.thinkingOptionId, opts)
      if (patch.options !== undefined) await agentManager.setAgentOptions(agentId, patch.options, opts)
      return (lastNotice ?? null) as Awaited<ReturnType<EmbeddedPaseoEngine['applyConfig']>>
    },
    async respondToPermission(agentId, requestId, response) {
      assertOpen()
      await agentManager.respondToPermission(agentId, requestId, response)
    },
    async commands(agentId) {
      assertOpen()
      return await makeHandle(agentId).commands()
    },
    async queue(agentId) {
      assertOpen()
      return await makeHandle(agentId).queue.list()
    },
    async withdrawQueued(agentId, messageId) {
      assertOpen()
      await makeHandle(agentId).queue.withdraw(messageId)
    },
    async promoteQueued(agentId, messageId, behavior) {
      assertOpen()
      await makeHandle(agentId).queue.promote(messageId, behavior)
    },
    async background(agentId) {
      assertOpen()
      return await makeHandle(agentId).backgroundWork.list()
    },
    async stopBackground(agentId, item) {
      assertOpen()
      await makeHandle(agentId).backgroundWork.stop(item)
    },
    async subagents(agentId, opts) {
      assertOpen()
      return await agentManager.listProviderSubagents(agentId, { includeArchived: opts?.includeArchived ?? true })
    },
    async archiveProviderSubagents(parentAgentId, subagentIds) {
      assertOpen()
      await agentManager.archiveProviderSubagents(parentAgentId, { subagentIds: [...subagentIds] })
    },
    async unarchiveAgent(agentId) {
      assertOpen()
      await agentManager.unarchiveSnapshot(agentId)
    },
    async fetchProviderSubagentTimeline(parentAgentId, subagentId) {
      assertOpen()
      return await agentManager.fetchProviderSubagentTimeline(parentAgentId, subagentId)
    },
    onProviderSubagentUpdate(handler) {
      assertOpen()
      return agentManager.subscribe((event) => {
        if (event.type !== 'provider_subagent') return
        const sub = event.event as { parentAgentId?: string; subagent?: { parentAgentId?: string } }
        const parent = sub.parentAgentId ?? sub.subagent?.parentAgentId
        if (typeof parent === 'string' && parent.length > 0) handler(parent)
      })
    },
    async rewind(agentId, messageId, mode) {
      assertOpen()
      await agentManager.rewind(agentId, messageId, mode)
    },
    async buildForkContext(agentId, messageId) {
      assertOpen()
      const rows = await agentManager.getTimelineRows(agentId)
      const live = agentManager.getAgent(agentId)
      const result = buildAgentForkContextAttachment({
        rows,
        boundaryMessageId: messageId ?? null,
        agentTitle: live?.config?.title ?? null,
        cwd: live?.cwd ?? null,
      })
      return {
        text: result.attachment.text ?? '',
        itemCount: result.itemCount,
      }
    },
    async switchProvider(agentId: string, input: EmbeddedSwitchProviderInput): Promise<EmbeddedSwitchProviderResult> {
      assertOpen()
      const resolved = await resolveAgentPrompt({
        paseoHome: dataDir,
        text: input.text,
        images: input.images ? [...input.images] : undefined,
        attachments: normalizeAttachments(input.attachments) as Parameters<typeof resolveAgentPrompt>[0]['attachments'],
        logger: logger.child({ module: 'switch-provider' }),
      })
      const messageId = input.messageId ?? randomUUID()
      const providerSwitch = {
        provider: input.provider,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.modeId === undefined ? {} : { modeId: input.modeId }),
        ...(input.thinkingOptionId === undefined ? {} : { thinkingOptionId: input.thinkingOptionId }),
        ...(input.providerOptions === undefined ? {} : { providerOptions: input.providerOptions }),
      }
      if (input.activeTurnBehavior === 'queue' && agentManager.hasInFlightRun(agentId)) {
        await agentMessages.enqueue({
          recipientId: agentId,
          messageId,
          text: input.text,
          attachments: resolved.attachments,
          providerSwitch,
        })
        return { agentId, messageId, deliveryStatus: 'queued' }
      }
      try {
        const result = await startProviderSwitchTurn({
          agentManager,
          logger: logger.child({ module: 'switch-send' }),
          agentId,
          providerSwitch,
          prompt: resolved.prompt,
          uploadedImages: resolved.uploadedImages,
          messageId,
          interruptRunning: false,
        })
        return { agentId: result.agent.id, messageId }
      } catch (error) {
        if (error instanceof AgentTurnBusyError && input.activeTurnBehavior === 'queue') {
          await agentMessages.enqueue({
            recipientId: agentId,
            messageId,
            text: input.text,
            attachments: resolved.attachments,
            providerSwitch,
          })
          return { agentId, messageId, deliveryStatus: 'queued' }
        }
        throw error
      }
    },
    async recentProviderSessions(providerId?: string): Promise<readonly EmbeddedImportableSession[]> {
      assertOpen()
      const result = await agentManager.listImportableSessions(
        providerId ? { providerFilter: new Set([providerId]) } : {},
      )
      return result.sessions.map((entry) => {
        const label = providerSnapshotManager.getProviderLabel(entry.provider)
        const wire = toRecentProviderSessionDescriptorPayload(entry, { providerLabel: label })
        return {
          providerId: wire.providerId,
          providerLabel: wire.providerLabel,
          providerSessionId: wire.providerHandleId,
          cwd: wire.cwd,
          title: wire.title,
          firstPromptPreview: wire.firstPromptPreview,
          lastPromptPreview: wire.lastPromptPreview,
          lastActivityAt: wire.lastActivityAt,
        }
      })
    },
    async importProviderSession(providerId, providerSessionId, cwd) {
      assertOpen()
      const imported = await agentManager.importProviderSession({
        provider: providerId,
        providerHandleId: providerSessionId,
        cwd: cwd ?? process.cwd(),
        workspaceId: DEFAULT_WORKSPACE_ID,
      })
      return imported.id
    },
    async uploadFile(input: EmbeddedUploadFileInput): Promise<EmbeddedUploadedFile> {
      assertOpen()
      if (input.bytes.byteLength > MAX_UPLOAD_BYTES) {
        throw new Error(`Uploaded file exceeds ${MAX_UPLOAD_BYTES} bytes`)
      }
      const id = randomUUID()
      const fileName = sanitizeFileName(input.fileName)
      const storedName = `${id}${safeExt(fileName)}`
      const uploadsDir = join(dataDir, 'uploads')
      await mkdir(uploadsDir, { recursive: true })
      const filePath = join(uploadsDir, storedName)
      await writeFile(filePath, input.bytes)
      return {
        id,
        fileName,
        mimeType: input.mimeType || 'application/octet-stream',
        size: input.bytes.byteLength,
        path: filePath,
      }
    },
    async detachAgent(agentId) {
      assertOpen()
      await makeHandle(agentId).detach()
    },
    async archiveAgent(agentId) {
      assertOpen()
      return await makeHandle(agentId).archive()
    },
    async dispose(): Promise<void> {
      if (disposePromise !== undefined) return disposePromise
      disposed = true
      disposePromise = (async () => {
        providerSnapshotManager.off('change', handleProviderChange)
        detachPersistence()
        agentManager.setQueuedFollowUpHook(null)
        await agentMessages.close().catch(() => undefined)
        agentManager.prepareForShutdown()
        const openAgents = agentManager.listAgents()
        await Promise.allSettled(
          openAgents.map((agent) =>
            Promise.race([
              agentManager.closeAgent(agent.id),
              new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, AGENT_CLOSE_TIMEOUT_MS)
                timer.unref?.()
              }),
            ]),
          ),
        )
        await agentManager.flushForShutdown().catch(() => undefined)
        await providerSnapshotManager.shutdown().catch(() => undefined)
        await timeline.close().catch(() => undefined)
        database.close()
        providerListeners.clear()
      })()
      return disposePromise
    },
  }
}
