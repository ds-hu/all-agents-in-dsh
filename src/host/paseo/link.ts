/**
 * The plugin's one Paseo connection.
 *
 * Responsibilities are deliberately narrow: own the WebSocket, expose the
 * catalog and the agent lifecycle, and translate failures into a state the
 * settings page can explain. Turn semantics (what an agent event *means* for a
 * DSH Session) live in `../turns.ts`; the adapter only starts and stops things
 * through this door.
 *
 * Two client surfaces are used on purpose:
 * * `createHostClient()` from `@getpaseo/client/node` — the low-level client,
 *   the only one that can authenticate with the same-machine credential file and
 *   the only one with `cancelAgent`/`setAgentModel`/`setAgentMode`.
 * * `createPaseoApi()` — the handle facade around that *same* client, so agent
 *   creation, timeline subscription and permission replies stay the official
 *   code path instead of a reimplementation.
 *
 * @module all-agents-in-dsh/host/paseo/link
 */

import { createPaseoApi } from '@getpaseo/client'
import type { PaseoAgentHandle, PaseoApi, PaseoProviderModelsResult, PaseoProviderSnapshotResult } from '@getpaseo/client'
import { createHostClient } from '@getpaseo/client/node'
import type { DaemonClient } from '@getpaseo/client/node'
import type { DiagnosticLog } from '../log.ts'
import {
  modelListOf,
  modeListOf,
  providerEntriesOf,
  type PaseoAgentSnapshot,
  type PaseoModelDefinition,
  type PaseoMode,
  type PaseoPermissionResponse,
  type PaseoProviderEntry,
} from './model.ts'
import { normalizeDaemonTarget, readLocalCredential, resolvePaseoHome } from './target.ts'

/** What the link currently knows about its socket. */
export type PaseoConnectionState = 'disconnected' | 'connecting' | 'connected'

/** Values re-read on every connect attempt, so a settings edit takes effect at once. */
export interface PaseoEndpoint {
  readonly daemonUrl: string
  readonly paseoHome: string
  readonly passwordEnv: string
}

/** One agent the plugin wants opened on the daemon. */
export interface CreateExternalAgentInput {
  readonly agentKind: string
  readonly cwd: string
  readonly model?: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly title?: string
}

/** Why one connect attempt failed, in a form the settings page can show. */
export class PaseoUnavailableError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'PaseoUnavailableError'
  }
}

/** A subscription returned by {@link PaseoLink.subscribe}; releasing twice is a no-op. */
export interface PaseoSubscription {
  /** Resolves once the daemon accepted the subscription; rejects when it did not. */
  readonly ready: Promise<void>
  /** Release the subscription. */
  release(): void
}

/** The daemon's callback signature for one unwrapped live event. */
export type PaseoEventHandler = (event: unknown) => void

/** Hard ceiling on one connect attempt, so a hung socket cannot block a turn forever. */
const CONNECT_TIMEOUT_MS = 15_000

/** How long the catalog may be reused before a settings page refresh re-asks the daemon. */
const CATALOG_TTL_MS = 10_000

/**
 * One process-wide daemon connection shared by every Session.
 *
 * The link is lazy: constructing it opens nothing. `ensureConnected()` is the
 * only entry point that dials, and concurrent callers share one attempt.
 */
export class PaseoLink {
  private client: DaemonClient | undefined
  private api: PaseoApi | undefined
  private connectAttempt: Promise<void> | undefined
  private state: PaseoConnectionState = 'disconnected'
  private lastError: string | undefined
  private serverVersion: string | undefined
  private catalog: { at: number; entries: PaseoProviderEntry[] } | undefined
  private readonly listeners = new Set<() => void>()
  private readonly handles = new Map<string, PaseoAgentHandle>()
  private unsubscribeConnection: (() => void) | undefined
  private disposed = false

  constructor(
    private readonly endpoint: () => PaseoEndpoint,
    private readonly log: DiagnosticLog,
  ) {}

  /** Current socket state. */
  get connectionState(): PaseoConnectionState {
    return this.state
  }

  /** Last connect failure, cleared by a successful connect. */
  get error(): string | undefined {
    return this.lastError
  }

  /** Version the daemon reported in its handshake, when known. */
  get version(): string | undefined {
    return this.serverVersion
  }

  /** Observe state, catalog and error changes. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The machines this link serves, for diagnostics only. */
  get address(): string {
    const configured = this.endpoint().daemonUrl
    try {
      return normalizeDaemonTarget(configured)
    } catch {
      return configured
    }
  }

  /**
   * Connect if not already connected.
   *
   * @throws {PaseoUnavailableError} when the daemon cannot be reached or rejects
   *   the credential; the message is user-facing.
   */
  async ensureConnected(): Promise<void> {
    if (this.disposed) throw new PaseoUnavailableError('the plugin is shutting down', 'DISPOSED')
    if (this.client !== undefined && this.state === 'connected') return
    this.connectAttempt ??= this.dial().finally(() => {
      this.connectAttempt = undefined
    })
    await this.connectAttempt
  }

  /** Close the socket and forget every handle. */
  async disconnect(): Promise<void> {
    const client = this.client
    const api = this.api
    this.client = undefined
    this.api = undefined
    this.handles.clear()
    this.unsubscribeConnection?.()
    this.unsubscribeConnection = undefined
    this.catalog = undefined
    this.setState('disconnected')
    try {
      await api?.dispose()
    } catch (error) {
      this.log.add('debug', `paseo: api dispose failed: ${String(error)}`)
    }
    try {
      await client?.close()
    } catch (error) {
      this.log.add('debug', `paseo: socket close failed: ${String(error)}`)
    }
  }

  /** Release everything; the link cannot be reused afterwards. */
  async dispose(): Promise<void> {
    this.disposed = true
    await this.disconnect()
    this.listeners.clear()
  }

  /**
   * Ask the daemon for its provider catalog.
   *
   * @param force - bypass the short reuse window (settings page refresh).
   * @returns provider entries; an empty array when the daemon is unreachable.
   */
  async providers(force = false): Promise<PaseoProviderEntry[]> {
    const now = Date.now()
    if (!force && this.catalog !== undefined && now - this.catalog.at < CATALOG_TTL_MS) {
      return this.catalog.entries
    }
    await this.ensureConnected()
    const payload = await this.requireApi().providers.snapshot()
    const entries = providerEntriesOf(payload satisfies PaseoProviderSnapshotResult)
    this.catalog = { at: now, entries }
    return entries
  }

  /**
   * List models for one agent kind, falling back to the snapshot's copy.
   *
   * @param agentKind - Paseo provider id.
   * @returns models in the daemon's preferred order.
   */
  async models(agentKind: string): Promise<PaseoModelDefinition[]> {
    const snapshotModels = (await this.providers()).find(entry => entry.provider === agentKind)?.models ?? []
    try {
      await this.ensureConnected()
      const payload: PaseoProviderModelsResult = await this.requireApi().providers.listModels(agentKind)
      const models = modelListOf(payload)
      if (models.length > 0) return models
    } catch (error) {
      this.log.add('debug', `paseo: listModels(${agentKind}) failed: ${String(error)}`)
    }
    return snapshotModels
  }

  /**
   * List modes for one agent kind, falling back to the snapshot's copy.
   *
   * @param agentKind - Paseo provider id.
   * @returns provider modes, empty when it has none.
   */
  async modes(agentKind: string): Promise<PaseoMode[]> {
    const snapshotModes = (await this.providers()).find(entry => entry.provider === agentKind)?.modes ?? []
    try {
      await this.ensureConnected()
      const payload = await this.requireApi().providers.listModes(agentKind)
      const modes = modeListOf(payload)
      if (modes.length > 0) return modes
    } catch (error) {
      this.log.add('debug', `paseo: listModes(${agentKind}) failed: ${String(error)}`)
    }
    return snapshotModes
  }

  /**
   * Open one external agent process on the daemon.
   *
   * @param input - agent kind, working directory, optional model/mode/thinking.
   * @returns the live handle, cached by agent id for later lookups.
   */
  async createAgent(input: CreateExternalAgentInput): Promise<PaseoAgentHandle> {
    await this.ensureConnected()
    const api = this.requireApi()
    const handle = await api.agents.create({
      config: {
        provider: input.model === undefined ? input.agentKind : `${input.agentKind}/${input.model}`,
        ...(input.modeId === undefined ? {} : { modeId: input.modeId }),
        ...(input.thinkingOptionId === undefined ? {} : { thinkingOptionId: input.thinkingOptionId }),
      },
      cwd: input.cwd,
      ...(input.title === undefined ? {} : { title: input.title }),
      // Data plugins store on the agent: how a later Host start finds the agent
      // that belongs to a Session instead of opening a second one.
      metadata: { 'all-agents-in-dsh': true },
    })
    this.handles.set(handle.id, handle)
    return handle
  }

  /**
   * Attach to an agent this plugin opened earlier (a resumed Session).
   *
   * @param agentId - Paseo agent identity from the Session's binding record.
   * @returns the handle, or `undefined` when the daemon no longer has it.
   */
  async attachAgent(agentId: string): Promise<PaseoAgentHandle | undefined> {
    const cached = this.handles.get(agentId)
    if (cached !== undefined) {
      await cached.refresh().catch(() => null)
      return cached
    }
    await this.ensureConnected()
    const handle = this.requireApi().agents.ref(agentId)
    const snapshot = await handle.refresh().catch(() => null)
    if (snapshot === null || snapshot.agent.archivedAt !== null) return undefined
    this.handles.set(agentId, handle)
    return handle
  }

  /** Read one agent snapshot by id. */
  async agent(agentId: string): Promise<PaseoAgentSnapshot | undefined> {
    const handle = this.handles.get(agentId)
    if (handle !== undefined) {
      const snapshot = handle.current()
      if (snapshot !== null) return toSnapshot(snapshot)
    }
    const refreshed = await handle?.refresh().catch(() => null)
    return refreshed === undefined || refreshed === null ? undefined : toSnapshot(refreshed.agent)
  }

  /**
   * Subscribe to one agent's live timeline.
   *
   * @param handle - live agent handle.
   * @param onEvent - receives each unwrapped `AgentStreamEvent`; wrapper frames
   *   (replacement, rewind, restored, error) are reported through `onControl`.
   * @param onControl - wrapper frames and subscription failures.
   * @returns a release handle whose `ready` settles when the daemon accepted it.
   */
  subscribe(
    handle: PaseoAgentHandle,
    onEvent: PaseoEventHandler,
    onControl: (frame: { type: string; payload?: unknown }) => void,
  ): PaseoSubscription {
    const subscription = handle.timeline.subscribe((frame) => {
      const record = frame as unknown as { type?: string; event?: { type?: string }; payload?: unknown }
      if (record.type === 'agent_stream') {
        const event = (frame as unknown as { event?: unknown }).event
        if (event !== undefined) onEvent(event)
        return
      }
      onControl({ type: record.type ?? 'unknown', ...(record.payload === undefined ? {} : { payload: record.payload }) })
    })
    return {
      ready: subscription.ready,
      release: () => {
        void subscription.release?.()
      },
    }
  }

  /** Send one user prompt to an agent. */
  async send(handle: PaseoAgentHandle, text: string): Promise<void> {
    await handle.send(text)
  }

  /** Interrupt the agent's current turn. Idle agents are a no-op. */
  async cancel(agentId: string): Promise<void> {
    await this.requireClient().cancelAgent(agentId)
    this.changed()
  }

  /** Switch the live agent's model. */
  async setModel(agentId: string, model: string): Promise<void> {
    await this.requireClient().setAgentModel(agentId, model)
    this.changed()
  }

  /** Switch the live agent's mode. */
  async setMode(agentId: string, modeId: string): Promise<void> {
    await this.requireClient().setAgentMode(agentId, modeId)
    this.changed()
  }

  /** Switch the live agent's thinking level. */
  async setThinking(agentId: string, thinkingOptionId: string): Promise<void> {
    await this.requireClient().setAgentThinkingOption(agentId, thinkingOptionId)
    this.changed()
  }

  /** Settle one permission request the agent raised. */
  async respondToPermission(agentId: string, requestId: string, response: PaseoPermissionResponse): Promise<void> {
    await this.requireApi().agents.ref(agentId).respondToPermission({ requestId, response })
    this.changed()
  }

  /**
   * Wait until the daemon finished its lazy provider discovery.
   *
   * @param timeoutMs - give up after this long; discovery is best-effort.
   */
  async waitForProviders(timeoutMs = 20_000): Promise<void> {
    await this.ensureConnected()
    try {
      await this.requireApi().providers.waitForReady({ timeoutMs })
    } catch (error) {
      this.log.add('warn', `paseo: provider discovery did not finish in ${timeoutMs}ms: ${String(error)}`)
    }
  }

  /** Drop the cached catalog, so the next read asks the daemon. */
  invalidateCatalog(): void {
    this.catalog = undefined
    this.changed()
  }

  private async dial(): Promise<void> {
    const endpoint = this.endpoint()
    const target = normalizeDaemonTarget(endpoint.daemonUrl)
    const paseoHome = resolvePaseoHome(endpoint.paseoHome)
    this.setState('connecting')
    this.log.add('info', `paseo: connecting to ${target} (home ${paseoHome})`)
    const password = readPassword(process.env, endpoint.passwordEnv)
    const client = createHostClient(target, {
      clientId: `all-agents-in-dsh-${process.pid}-${Date.now().toString(36)}`,
      clientType: 'cli',
      appVersion: 'all-agents-in-dsh',
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      reconnect: { enabled: true, baseDelayMs: 1_000, maxDelayMs: 30_000 },
      ...(password === undefined ? {} : { password }),
      // Re-read every attempt: Paseo rotates the token on each daemon start.
      localCredential: () => readLocalCredential(paseoHome, target),
    })
    try {
      await client.connect()
    } catch (error) {
      await client.close().catch(() => {})
      const message = error instanceof Error ? error.message : String(error)
      this.lastError = message
      this.setState('disconnected')
      this.log.add('error', `paseo: connect failed: ${message}`)
      throw new PaseoUnavailableError(
        `Cannot reach the Paseo daemon at ${target}: ${message}. Start it with \`paseo daemon start\` and check the address in the plugin settings.`,
        'DAEMON_UNREACHABLE',
      )
    }
    this.client = client
    this.api = createPaseoApi(client)
    this.unsubscribeConnection = client.subscribeConnectionStatus((status) => {
      const state = status.status
      if (state === 'connected') {
        this.lastError = undefined
        this.setState('connected')
      } else if (state === 'reconnecting') {
        this.setState('connecting')
      } else {
        this.setState('disconnected')
      }
    })
    this.serverVersion = client.getLastServerInfoMessage()?.version
    this.lastError = undefined
    this.setState('connected')
    this.log.add('info', `paseo: connected (daemon ${this.serverVersion ?? 'unknown version'})`)
  }

  private setState(state: PaseoConnectionState): void {
    if (this.state === state) return
    this.state = state
    this.changed()
  }

  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        this.log.add('warn', `paseo: change listener failed: ${String(error)}`)
      }
    }
  }

  private requireClient(): DaemonClient {
    if (this.client === undefined) {
      throw new PaseoUnavailableError('the Paseo daemon is not connected', 'DAEMON_NOT_CONNECTED')
    }
    return this.client
  }

  private requireApi(): PaseoApi {
    if (this.api === undefined) {
      throw new PaseoUnavailableError('the Paseo daemon is not connected', 'DAEMON_NOT_CONNECTED')
    }
    return this.api
  }
}

/** Read a password from the configured environment variable, ignoring blanks. */
function readPassword(env: NodeJS.ProcessEnv, variable: string): string | undefined {
  const name = variable.trim()
  if (name.length === 0) return undefined
  const value = env[name]
  return value !== undefined && value.length > 0 ? value : undefined
}

/** Narrow a handle snapshot to the structural shape the plugin consumes. */
function toSnapshot(snapshot: unknown): PaseoAgentSnapshot | undefined {
  const record = snapshot as { id?: unknown; provider?: unknown; cwd?: unknown; status?: unknown }
  if (typeof record?.id !== 'string') return undefined
  return {
    id: record.id,
    provider: typeof record.provider === 'string' ? record.provider : '',
    cwd: typeof record.cwd === 'string' ? record.cwd : '',
    model: typeof (snapshot as { model?: unknown }).model === 'string'
      ? (snapshot as { model: string }).model
      : null,
    status: typeof record.status === 'string'
      ? record.status as PaseoAgentSnapshot['status']
      : 'idle',
    ...(snapshot as Record<string, unknown>)['currentModeId'] === undefined
      ? {}
      : { currentModeId: (snapshot as { currentModeId: string | null }).currentModeId },
  }
}
