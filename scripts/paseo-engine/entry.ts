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
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'

import { AgentManager } from '@paseo-internal/agent/agent-manager.js'
import { AgentStorage } from '@paseo-internal/agent/agent-storage.js'
import { ProviderSnapshotManager } from '@paseo-internal/agent/provider-snapshot-manager.js'
import { createAgentProviderRuntime } from '@paseo-internal/agent/provider-runtime.js'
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
import {
  createManagedProcessRegistry,
  createSystemManagedProcessTable,
} from '@paseo-internal/managed-processes/managed-processes.js'
import { terminateWithTreeKill } from '@paseo-utils/tree-kill.js'
import { featuresFromControls } from '@getpaseo/protocol/option-controls'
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
  EmbeddedProviderOverride,
  EmbeddedQueueErrorEvent,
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

const FORBIDDEN_OPTION_KEYS = new Set([
  'mcpServers',
  'mcpBaseUrl',
  'systemPrompt',
  'appendSystemPrompt',
  'paseoToolsEnabled',
  'paseoToolCatalogFactory',
  'orchestrationSkills',
  'autoApprove',
  'dangerouslySkipPermissions',
  'permissionModeOverride',
])

function stripForbiddenOptions(record: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (record === undefined) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (FORBIDDEN_OPTION_KEYS.has(key)) continue
    out[key] = value
  }
  return out
}

function sanitizeOverridesMap(
  overrides: Readonly<Record<string, EmbeddedProviderOverride>> | undefined,
): Record<string, unknown> | undefined {
  if (overrides === undefined) return undefined
  const out: Record<string, unknown> = {}
  for (const [id, entry] of Object.entries(overrides)) {
    if (typeof entry !== 'object' || entry === null) continue
    const cleanOptions = entry.options !== undefined ? stripForbiddenOptions(entry.options as Record<string, unknown>) : undefined
    out[id] = {
      ...entry,
      ...(cleanOptions === undefined ? {} : { options: cleanOptions }),
    }
  }
  return out
}

function redactLogText(input: string): string {
  return input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{12,}\b/g, 'gh_[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]')
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret)=)[^&\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(\b(?:api[_-]?key|password|secret|access[_-]?token|auth[_-]?token|authorization|cookie)\b["']?\s*[:=]\s*["']?)([^\s"',;}\]]+)/gi, '$1[REDACTED]')
}

/** Minimal pino-compatible logger forwarding redacted summaries to AAID's DiagnosticLog. */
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
    try { sink.add(level, `paseo-engine[${scope}]: ${redactLogText(message + detail)}`) } catch { /* logging must never fail */ }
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

function expandTilde(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/')) return join(homedir(), input.slice(2))
  return input
}

function normalizeCwd(input: string): string {
  return resolve(expandTilde(input))
}

function splitProviderAndModel(provider: string, explicitModel?: string | null): { provider: string; model?: string } {
  if (explicitModel && explicitModel.length > 0) return { provider, model: explicitModel }
  const slash = provider.indexOf('/')
  if (slash > 0 && slash < provider.length - 1) {
    return { provider: provider.slice(0, slash), model: provider.slice(slash + 1) }
  }
  return { provider }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms: ${label}`)), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/** Check whether an existing global OpenCode managed bridge conflicts with our bundled `state.mjs`. */
async function inspectOpenCodeManagedBridgeWarning(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const configDir = env['OPENCODE_CONFIG_DIR']
    ?? join(env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'opencode')
  const bridgeDir = join(configDir, 'plugins', 'paseo-managed-bridge')
  const installedStatePath = join(bridgeDir, 'state.mjs')
  let installedState: Buffer
  try {
    installedState = await readFile(installedStatePath)
  } catch {
    return undefined
  }
  let bundledState: Buffer
  try {
    bundledState = await readFile(new URL('./opencode-bridge/v2/state.mjs', import.meta.url))
  } catch {
    return undefined
  }
  if (installedState.equals(bundledState)) return undefined
  return [
    '  OpenCode managed bridge: OUTDATED state.mjs detected',
    `    Path: ${bridgeDir}`,
    '    Reason: an older Paseo version installed a different state.mjs; OpenCode v2 will refuse to update it automatically.',
    `    Fix: back up or remove "${bridgeDir}" and retry.`,
  ].join('\n')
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
  const managedProcesses = createManagedProcessRegistry({
    paseoHome: dataDir,
    processTable: createSystemManagedProcessTable(),
    terminateProcess: terminateWithTreeKill,
    logger,
  })
  const reapResult = await managedProcesses.reapStale().catch((error: unknown) => {
    logger.warn({ err: error }, 'failed to reap stale managed helper processes')
    return undefined
  })
  if (reapResult && (reapResult.checked > 0 || reapResult.errors.length > 0)) {
    logger.info(reapResult, 'managed helper process ledger reconciled')
  }

  const sanitizedOverrides = sanitizeOverridesMap(options.providerOverrides)
  const snapshotManagerOptions = {
    ...(options.runtimeSettings === undefined ? {} : { runtimeSettings: options.runtimeSettings as Record<string, unknown> }),
    ...(sanitizedOverrides === undefined ? {} : { providerOverrides: sanitizedOverrides }),
    managedProcesses,
    ...(refreshIntervalMs > 0 ? { backgroundRefresh: { intervalMs: refreshIntervalMs } } : {}),
  }

  const providerRuntime = options.openCodeBridge === false
    ? undefined
    : await createAgentProviderRuntime({
        paseoHome: dataDir,
        logger,
        snapshotManager: snapshotManagerOptions as Parameters<typeof createAgentProviderRuntime>[0]['snapshotManager'],
      })
  if (providerRuntime) {
    // Zero-injection guarantee: keep OpenCode bridge loopback + descendant adoption active
    // while advertising zero Paseo tools.
    providerRuntime.setPaseoToolCatalogFactory(() => null)
  }
  const providerSnapshotManager = providerRuntime
    ? providerRuntime.snapshotManager
    : new ProviderSnapshotManager({
        logger: logger.child({ module: 'provider-snapshot-manager' }),
        catalogCachePath: join(dataDir, 'cache', 'provider-catalogs.json'),
        ...(snapshotManagerOptions as Omit<ConstructorParameters<typeof ProviderSnapshotManager>[0], 'logger' | 'catalogCachePath'>),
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
  providerSnapshotManager.settlePluginProviders()

  const detachPersistence = attachAgentStoragePersistence(logger, agentManager, agentStorage)

  const queueListeners = new Set<(agentId: string) => void>()
  const queueErrorListeners = new Set<(event: EmbeddedQueueErrorEvent) => void>()
  const backgroundListeners = new Set<(agentId: string) => void>()
  const emitQueueError = (agentId: string, messageIds: readonly string[], error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error)
    for (const listener of [...queueErrorListeners]) {
      try { listener({ agentId, messageIds, error: message }) } catch { /* isolate listener */ }
    }
  }
  const watchReceipt = (agentId: string, messageId: string, receipt: { readonly dispatched: Promise<unknown> }): void => {
    void receipt.dispatched.catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortError') return
      logger.error({ err: error, agentId, messageIds: [messageId] }, 'queued agent message dispatch failed')
      emitQueueError(agentId, [messageId], error)
    })
  }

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
      emitQueueError(batch.recipientId, batch.messageIds, err)
    },
  })
  const unsubscribeQueueChange = agentMessages.onChange((recipientId) => {
    for (const listener of [...queueListeners]) {
      try { listener(recipientId) } catch { /* isolate listener */ }
    }
  })
  const unsubscribeBackgroundChange = agentManager.subscribe((event) => {
    if (event.type !== 'background_work') return
    for (const listener of [...backgroundListeners]) {
      try { listener(event.agentId) } catch { /* isolate listener */ }
    }
  }, { replayState: false })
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
        const stored = await agentStorage.get(agentId)
        if (stored && !stored.archivedAt && providerSnapshotManager.hasProvider(stored.provider)) {
          try {
            const commands = await agentManager.listDraftCommands({
              provider: stored.provider,
              cwd: stored.cwd,
              ...(stored.config?.model ? { model: stored.config.model } : {}),
              ...(stored.config?.modeId ? { modeId: stored.config.modeId } : {}),
              ...(stored.config?.thinkingOptionId ? { thinkingOptionId: stored.config.thinkingOptionId } : {}),
              ...(stored.config?.providerOptions ? { providerOptions: stored.config.providerOptions } : {}),
            })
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
      return await providerSnapshotManager.listModels({ provider: kind, wait: true })
    },
    async modes(kind) {
      assertOpen()
      return await providerSnapshotManager.listModes({ provider: kind, wait: true })
    },
    async controls(kind: string, draft: EmbeddedControlsDraft): Promise<EmbeddedControlsResult> {
      assertOpen()
      const cleanOptions = stripForbiddenOptions(draft.providerOptions)
      const cleanFeatures = stripForbiddenOptions(draft.featureValues)
      const folded = foldFeatureValues({
        provider: kind,
        cwd: normalizeCwd(draft.cwd),
        ...(draft.model === undefined ? {} : { model: draft.model }),
        ...(draft.modeId === undefined ? {} : { modeId: draft.modeId }),
        ...(draft.thinkingOptionId === undefined ? {} : { thinkingOptionId: draft.thinkingOptionId }),
        ...(cleanOptions === undefined ? {} : { providerOptions: cleanOptions }),
        ...(cleanFeatures === undefined ? {} : { featureValues: cleanFeatures }),
      })
      const resolved = await agentManager.listDraftControls(
        folded as Parameters<AgentManager['listDraftControls']>[0],
      )
      const controls = resolved.controls ?? []
      const resolvedOptions = resolved.options ?? {}
      return {
        controls,
        features: featuresFromControls({ controls, options: resolvedOptions }),
        options: resolvedOptions,
      }
    },
    async createAgent(input: EmbeddedCreateAgentInput): Promise<EmbeddedAgentHandle> {
      assertOpen()
      const parsed = splitProviderAndModel(input.agentKind, input.model)
      const cwd = normalizeCwd(input.cwd)
      const cleanOptions = stripForbiddenOptions(input.options)
      const cleanFeatures = stripForbiddenOptions(input.featureValues)
      const config = foldFeatureValues({
        provider: parsed.provider,
        cwd,
        ...(parsed.model === undefined ? {} : { model: parsed.model }),
        ...(input.modeId === undefined ? {} : { modeId: input.modeId }),
        ...(input.thinkingOptionId === undefined ? {} : { thinkingOptionId: input.thinkingOptionId }),
        ...(cleanOptions === undefined ? {} : { providerOptions: cleanOptions }),
        ...(cleanFeatures === undefined ? {} : { featureValues: cleanFeatures }),
      })
      let requestedMode = config.modeId
      let resolvedCreateConfig: Awaited<ReturnType<ProviderSnapshotManager['resolveCreateConfig']>>
      try {
        resolvedCreateConfig = await providerSnapshotManager.resolveCreateConfig({
          cwd: config.cwd,
          provider: config.provider,
          requestedMode,
          providerOptions: config.providerOptions,
          parent: null,
          unattended: false,
        })
      } catch (error) {
        // Recover from stale pre-0.10.0 `lastPicked` / binding mode ids cleanly instead of
        // permanently blocking session creation.
        if (requestedMode !== undefined && error instanceof Error && /Invalid mode '/.test(error.message)) {
          logger.warn({ provider: config.provider, requestedMode }, 'dropping invalid stored modeId; falling back to provider default')
          requestedMode = undefined
          resolvedCreateConfig = await providerSnapshotManager.resolveCreateConfig({
            cwd: config.cwd,
            provider: config.provider,
            requestedMode: undefined,
            providerOptions: config.providerOptions,
            parent: null,
            unattended: false,
          })
        } else {
          throw error
        }
      }
      // Fail closed when workspace-resource trust cannot be resolved or rejects.
      const approveProjectResources = options.resolveWorkspaceApproval
        ? await options.resolveWorkspaceApproval(cwd).catch(() => false)
        : false
      const safeProviderOptions = stripForbiddenOptions(resolvedCreateConfig.providerOptions as Record<string, unknown> | undefined) ?? {}
      const agent = await agentManager.createAgent(
        {
          ...config,
          modeId: resolvedCreateConfig.modeId,
          providerOptions: safeProviderOptions,
          // Guarantee zero Paseo prompt/MCP injection at the config level as well.
          mcpServers: undefined,
          systemPrompt: undefined,
        },
        undefined,
        {
          approveProjectResources,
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
      const live = snapshotOf(agentManager, agentId)
      if (live !== undefined) return live
      const stored = await agentStorage.get(agentId)
      if (!stored || stored.archivedAt) return undefined
      return buildStoredAgentPayload(
        stored,
        providerSnapshotManager.listRegisteredProviderIds(),
        (provider, own) => agentManager.effectiveOptionsFor(provider, own),
      )
    },
    async pendingPermissions(agentId: string): Promise<readonly unknown[]> {
      assertOpen()
      return agentManager.getPendingPermissions(agentId)
    },
    async timelineRows(agentId: string): Promise<readonly unknown[]> {
      assertOpen()
      return await agentManager.getTimelineRows(agentId)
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
      // Match real Paseo queue semantics:
      //   - Idle queue sends go through `agentMessages.sendDirect` so any previously
      //     `held` queue rows automatically reopen once the new turn starts.
      //   - Busy queue sends enqueue into `agentMessages` with `receipt.dispatched`
      //     monitored so failures surface instead of silently stalling.
      if (opts.activeTurnBehavior === 'queue') {
        try {
          const direct = await agentMessages.sendDirect(
            {
              recipientId: agentId,
              prompt: resolved.prompt,
              text,
              attachments: resolved.attachments,
              uploadedImages: resolved.uploadedImages,
              messageId,
              sessionMode: opts.sessionMode,
              activeTurnBehavior: 'queue',
              clearPendingPermissions: opts.clearPendingPermissions,
              unarchive: true,
            },
            (joined) => sendPreparedPromptToAgent({
              agentManager,
              agentStorage,
              agentId,
              prompt: joined.prompt,
              uploadedImages: joined.uploadedImages,
              idleOnly: true,
              activeTurnBehavior: 'queue',
              sessionMode: joined.sessionMode,
              clearPendingPermissions: opts.clearPendingPermissions,
              unarchive: joined.unarchive,
              runOptions: { clientMessageId: joined.messageId ?? messageId },
              logger: logger.child({ module: 'send' }),
            }),
          )
          if (direct.disposition === 'queued') {
            watchReceipt(agentId, messageId, direct.receipt)
            return { messageId, deliveryStatus: 'queued' }
          }
          return { messageId, deliveryStatus: direct.disposition }
        } catch (error) {
          if (!(error instanceof AgentTurnBusyError)) throw error
        }
        const receipt = await agentMessages.enqueue({
          recipientId: agentId,
          messageId,
          text,
          attachments: resolved.attachments,
          ...(opts.sessionMode === undefined ? {} : { sessionMode: opts.sessionMode }),
          ...(opts.clearPendingPermissions === undefined ? {} : { clearPendingPermissions: opts.clearPendingPermissions }),
        })
        watchReceipt(agentId, messageId, receipt)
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
      if (result.disposition === 'queued') {
        watchReceipt(agentId, messageId, result.receipt)
        return { messageId, deliveryStatus: 'queued' }
      }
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
      // Compatibility with @getpaseo/server@0.22.3 (individual setters) with explicit partial-failure context.
      const applied: string[] = []
      let lastNotice: unknown = null
      const runStep = async (field: string, action: () => Promise<unknown>): Promise<void> => {
        try {
          const notice = await action()
          if (notice !== undefined && notice !== null) lastNotice = notice
          applied.push(field)
        } catch (error) {
          if (applied.length > 0) {
            const detail = error instanceof Error ? error.message : String(error)
            throw new Error(`Failed setting ${field} after applying [${applied.join(', ')}]: ${detail}`, { cause: error })
          }
          throw error
        }
      }
      if (patch.modelId !== undefined) await runStep('modelId', () => agentManager.setAgentModel(agentId, patch.modelId!, opts))
      if (patch.modeId !== undefined && patch.modeId !== null) await runStep('modeId', () => agentManager.setAgentMode(agentId, patch.modeId!, opts))
      if (patch.thinkingOptionId !== undefined) await runStep('thinkingOptionId', () => agentManager.setAgentThinkingOption(agentId, patch.thinkingOptionId!, opts))
      if (patch.options !== undefined) await runStep('options', () => agentManager.setAgentOptions(agentId, patch.options!, opts))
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
    async draftCommands(provider, draft) {
      assertOpen()
      if (!provider || !draft.cwd || !draft.model) return { commands: [] }
      if (!providerSnapshotManager.hasProvider(provider)) return { commands: [] }
      try {
        const commands = await agentManager.listDraftCommands({
          provider,
          cwd: draft.cwd,
          model: draft.model,
          ...(draft.modeId ? { modeId: draft.modeId } : {}),
          ...(draft.thinkingOptionId ? { thinkingOptionId: draft.thinkingOptionId } : {}),
          ...(draft.options ? { providerOptions: draft.options } : {}),
        })
        return { commands }
      } catch (error) {
        return { commands: [], error: error instanceof Error ? error.message : String(error) }
      }
    },
    async queue(agentId) {
      assertOpen()
      return await makeHandle(agentId).queue.list()
    },
    onQueueChange(listener) {
      queueListeners.add(listener)
      return () => { queueListeners.delete(listener) }
    },
    onQueueError(listener) {
      queueErrorListeners.add(listener)
      return () => { queueErrorListeners.delete(listener) }
    },
    async withdrawQueued(agentId, messageId) {
      assertOpen()
      await makeHandle(agentId).queue.withdraw(messageId)
    },
    async promoteQueued(agentId, messageId, behavior) {
      assertOpen()
      await makeHandle(agentId).queue.promote(messageId, behavior)
    },
    async applyRuntimeConfig(input: { readonly providerOverrides?: Readonly<Record<string, EmbeddedProviderOverride>> }) {
      assertOpen()
      const state = providerSnapshotManager.applyMutableProviderConfig(
        (sanitizeOverridesMap(input.providerOverrides) ?? {}) as Parameters<ProviderSnapshotManager['applyMutableProviderConfig']>[0],
        { replace: true },
      )
      agentManager.updateProviderRegistry(state)
      handleProviderChange()
    },
    async providerDiagnostic(providerId: string): Promise<string> {
      assertOpen()
      const result = await providerSnapshotManager.getProviderDiagnostic(providerId)
      if (providerId !== 'opencode') return result.diagnostic
      const warning = await inspectOpenCodeManagedBridgeWarning(process.env)
      return warning ? `${result.diagnostic}\n${warning}` : result.diagnostic
    },
    async background(agentId) {
      assertOpen()
      return await makeHandle(agentId).backgroundWork.list()
    },
    onBackgroundChange(listener) {
      backgroundListeners.add(listener)
      return () => { backgroundListeners.delete(listener) }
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
      try {
        const result = await agentMessages.sendDirect(
          {
            recipientId: agentId,
            prompt: resolved.prompt,
            text: input.text,
            attachments: resolved.attachments,
            uploadedImages: resolved.uploadedImages,
            messageId,
            providerSwitch,
            activeTurnBehavior: input.activeTurnBehavior === 'queue' ? 'queue' : 'interrupt',
            unarchive: true,
          },
          () => startProviderSwitchTurn({
            agentManager,
            logger: logger.child({ module: 'switch-send' }),
            agentId,
            providerSwitch,
            prompt: resolved.prompt,
            uploadedImages: resolved.uploadedImages,
            messageId,
            interruptRunning: false,
          }).then((started) => ({
            ...started,
            _agentId: started.agent.id,
          })),
        )
        if (result.disposition === 'queued') {
          watchReceipt(agentId, messageId, result.receipt)
          return { agentId, messageId, deliveryStatus: 'queued' }
        }
        const switchedAgentId = (result as { _agentId?: string })._agentId ?? agentId
        return { agentId: switchedAgentId, messageId }
      } catch (error) {
        if (error instanceof AgentTurnBusyError && input.activeTurnBehavior === 'queue') {
          const receipt = await agentMessages.enqueue({
            recipientId: agentId,
            messageId,
            text: input.text,
            attachments: resolved.attachments,
            providerSwitch,
          })
          watchReceipt(agentId, messageId, receipt)
          return { agentId, messageId, deliveryStatus: 'queued' }
        }
        throw error
      }
    },
    async recentProviderSessions(providerId?: string, cwd?: string): Promise<readonly EmbeddedImportableSession[]> {
      assertOpen()
      // Paseo defaults to the newest 20 globally. Scope before truncation,
      // and match the ACP history scan ceiling for client-side pagination.
      const result = await agentManager.listImportableSessions({
        ...(providerId ? { providerFilter: new Set([providerId]) } : {}),
        ...(cwd ? { cwd, limit: 500 } : {}),
      })
      if (providerId && result.providerErrors.length > 0) {
        throw new Error(result.providerErrors[0]!.message)
      }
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
        cwd: cwd ? normalizeCwd(cwd) : process.cwd(),
        workspaceId: DEFAULT_WORKSPACE_ID,
      })
      return imported.id
    },
    async uploadFile(input: EmbeddedUploadFileInput): Promise<EmbeddedUploadedFile> {
      assertOpen()
      if (input.bytes.byteLength > MAX_UPLOAD_BYTES) {
        throw new Error(`Uploaded file exceeds ${MAX_UPLOAD_BYTES} bytes`)
      }
      // Match Paseo's FileUploadStore layout (`uploads/upload_<uuid>/<sanitized>`).
      const id = `upload_${randomUUID()}`
      const fileName = sanitizeFileName(input.fileName)
      const storedName = fileName.includes('.') ? fileName : `${fileName}${safeExt(input.fileName)}`
      const uploadDir = join(dataDir, 'uploads', id)
      await mkdir(uploadDir, { recursive: true })
      const filePath = join(uploadDir, storedName)
      await writeFile(filePath, input.bytes)
      return {
        id,
        fileName,
        mimeType: input.mimeType || 'application/octet-stream',
        size: input.bytes.byteLength,
        path: filePath,
      }
    },
    async deleteUpload(id: string): Promise<void> {
      assertOpen()
      if (!/^upload_[A-Za-z0-9-]+$/.test(id)) {
        throw new Error(`Refusing to delete invalid upload id: ${id}`)
      }
      const uploadsRoot = resolve(dataDir, 'uploads')
      const targetDir = resolve(uploadsRoot, id)
      if (!targetDir.startsWith(`${uploadsRoot}/`) && targetDir !== uploadsRoot) {
        throw new Error(`Refusing to delete upload outside uploads directory: ${id}`)
      }
      if (targetDir === uploadsRoot) {
        throw new Error('Refusing to delete uploads root directory')
      }
      await rm(targetDir, { recursive: true, force: true })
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
        unsubscribeQueueChange()
        unsubscribeBackgroundChange()
        agentManager.setQueuedFollowUpHook(null)
        await withTimeout(agentMessages.close(), AGENT_CLOSE_TIMEOUT_MS, 'close agent message delivery')
          .catch((error: unknown) => { logger.warn({ err: error }, 'agent message delivery did not close before timeout') })
        agentManager.prepareForShutdown()
        const openAgents = agentManager.listAgents()
        await Promise.allSettled(
          openAgents.map((agent) =>
            withTimeout(agentManager.closeAgent(agent.id), AGENT_CLOSE_TIMEOUT_MS, `close agent ${agent.id}`)
              .catch((error: unknown) => { logger.warn({ err: error, agentId: agent.id }, 'agent close timed out during shutdown') }),
          ),
        )
        let shutdownFlushTimedOut = false
        await withTimeout(agentManager.flushForShutdown(), AGENT_CLOSE_TIMEOUT_MS, 'flush agent shutdown tasks')
          .catch((error: unknown) => {
            shutdownFlushTimedOut = true
            logger.warn({ err: error }, 'agent shutdown tasks did not finish before provider shutdown')
          })
        detachPersistence()
        await agentStorage.flush().catch(() => undefined)
        if (providerRuntime) {
          await providerRuntime.shutdown().catch((error: unknown) => {
            logger.warn({ err: error }, 'provider runtime shutdown failed')
          })
        } else {
          await providerSnapshotManager.shutdown().catch((error: unknown) => {
            logger.warn({ err: error }, 'provider snapshot manager shutdown failed')
          })
        }
        if (shutdownFlushTimedOut) {
          await withTimeout(agentManager.flushForShutdown(), AGENT_CLOSE_TIMEOUT_MS, 'flush agent shutdown tasks after provider shutdown')
            .catch(() => undefined)
          await agentStorage.flush().catch(() => undefined)
        }
        await timeline.close().catch(() => undefined)
        database.close()
        providerListeners.clear()
        queueListeners.clear()
        queueErrorListeners.clear()
        backgroundListeners.clear()
      })()
      return disposePromise
    },
  }
}
