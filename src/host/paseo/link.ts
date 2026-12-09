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
 *   the only one that can authenticate with the same-machine credential file,
 *   and the only one with `cancelAgent`/`setAgentModel`/`setAgentMode`.
 * * `createPaseoApi()` — the handle facade around that *same* client, so agent
 *   creation, timeline subscription and permission replies stay the official
 *   code path instead of a reimplementation.
 *
 * @module all-agents-in-dsh/host/paseo/link
 */

import { createPaseoApi } from '@getpaseo/client'
import type { PaseoAgentHandle, PaseoApi } from '@getpaseo/client'
import { createHostClient } from '@getpaseo/client/node'
import type { AgentStreamEvent } from '@getpaseo/protocol/agent-types'
import type { DiagnosticLog } from '../log.js'
import {
  agentControlOf,
  agentSnapshotOf,
  backgroundListOf,
  commandListOf,
  modelListOf,
  modeListOf,
  providerEntriesOf,
  queueSnapshotOf,
  subagentListOf,
  isRecord,
  numberField,
  stringField,
  uploadedFileOf,
  type PaseoAgentCommand,
  type PaseoAgentControlSnapshot,
  type PaseoBackgroundItem,
  type PaseoModelDefinition,
  type PaseoMode,
  type PaseoPermissionResponse,
  type PaseoProviderEntry,
  type PaseoQueueSnapshot,
  type PaseoSendOptions,
  type PaseoSendReceipt,
  type PaseoSubagentDescriptor,
  type PaseoUploadedFile,
} from './model.js'
import { normalizeDaemonTarget, readLocalCredential, resolvePaseoHome } from './target.js'

/** How long the daemon may spend discovering providers before we accept a partial catalogue. */
const PROVIDER_READY_TIMEOUT_MS = 90_000

/** The concrete client type, derived from its factory (the package exports no class). */
type DaemonClient = ReturnType<typeof createHostClient>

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

/** One wrapper frame of a timeline subscription that is not a conversation event. */
export interface PaseoTimelineControl {
  readonly type: string
  readonly error?: string
}

/** Why one connect attempt failed, in a form the settings page can show. */
export class PaseoUnavailableError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'PaseoUnavailableError'
  }
}

/** A subscription returned by {@link PaseoLink.subscribe}. */
export interface PaseoSubscription {
  /** Resolves once the daemon accepted the subscription; rejects when it did not. */
  readonly ready: Promise<void>
  /** Release the subscription. Releasing twice is a no-op. */
  release(): void
}

/**
 * Bound one connect attempt.
 *
 * The daemon client is created with `reconnect`, so its own `connect()` keeps
 * retrying in the background instead of rejecting when the daemon is gone — an
 * unbounded await that left a prompt waiting minutes for a daemon that was never
 * coming back (acceptance run 31: the send was still pending while the page showed
 * an outage). The caller closes the client when this returns a message, which also
 * stops that internal retry loop.
 *
 * @param attempt - the client's connect promise.
 * @param timeoutMs - hard ceiling for the attempt.
 * @returns the failure message, or `undefined` once connected.
 */
async function withDeadline(attempt: Promise<void>, timeoutMs: number): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  try {
    const outcome = await Promise.race([
      attempt.then(() => 'connected' as const, (error: unknown) => (error instanceof Error ? error.message : String(error))),
      expired,
    ])
    return outcome === 'connected' ? undefined
      : outcome === 'timeout' ? `no answer within ${timeoutMs} ms` : outcome
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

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
  private unsubscribeProviders: (() => void) | undefined
  private disposed = false

  /**
   * @param endpoint - live settings, read per connect attempt.
   * @param log - diagnostics sink.
   */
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

  /** The address this link serves, for diagnostics only. */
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
    this.unsubscribeProviders?.()
    this.unsubscribeProviders = undefined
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
   * @returns provider entries; empty when the daemon is unreachable.
   */
  async providers(force = false): Promise<PaseoProviderEntry[]> {
    const now = Date.now()
    if (!force && this.catalog !== undefined && now - this.catalog.at < CATALOG_TTL_MS) {
      return this.catalog.entries
    }
    await this.ensureConnected()
    const payload = await this.requireApi().providers.snapshot()
    const entries = providerEntriesOf(payload)
    this.catalog = { at: now, entries }
    return entries
  }

  /**
   * The provider entries last received, without asking the daemon.
   *
   * The daemon pushes `providers_snapshot_update` while it spawns the CLIs to
   * discover their models, so the pushed copy is strictly newer than the one an
   * `snapshot()` call returns. Readers that only render (the status projection,
   * the route sync) use this instead of paying for a round trip.
   *
   * @returns the cached entries, or `undefined` before the first push/snapshot.
   */
  cachedProviders(): readonly PaseoProviderEntry[] | undefined {
    return this.catalog?.entries
  }

  /**
   * Wait until the daemon's lazy provider discovery has finished.
   *
   * Discovery is what turns a provider from `loading` into `ready` with models,
   * and it takes as long as the vendor CLIs take to start. The plugin therefore
   * treats the pushed/cached entries as current and uses this only to know when
   * waiting is over; the result is stored exactly like a push.
   *
   * @param timeoutMs - how long the daemon may take before answering with what it has.
   * @returns provider entries after discovery.
   */
  async providersReady(timeoutMs = PROVIDER_READY_TIMEOUT_MS): Promise<PaseoProviderEntry[]> {
    await this.ensureConnected()
    const payload = await this.requireApi().providers.waitForReady({ timeoutMs })
    const entries = providerEntriesOf(payload)
    this.catalog = { at: Date.now(), entries }
    this.changed()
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
      const models = modelListOf(await this.requireApi().providers.listModels(agentKind))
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
      const modes = modeListOf(await this.requireApi().providers.listModes(agentKind))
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
    const handle = await this.requireApi().agents.create({
      config: {
        provider: input.model === undefined || input.model.length === 0
          ? input.agentKind
          : `${input.agentKind}/${input.model}`,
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
    const refreshed = await handle.refresh().catch(() => null)
    if (refreshed === null) return undefined
    const snapshot = agentSnapshotOf(refreshed.agent)
    if (snapshot === undefined || (snapshot.archivedAt !== null && snapshot.archivedAt !== undefined)) return undefined
    this.handles.set(agentId, handle)
    return handle
  }

  /** Read one agent snapshot by id, when this Host still holds its handle. */
  async agent(agentId: string): Promise<PaseoAgentSnapshot | undefined> {
    const handle = this.handles.get(agentId)
    if (handle === undefined) return undefined
    const current = handle.current()
    if (current !== null && current !== undefined) return agentSnapshotOf(current)
    const refreshed = await handle.refresh().catch(() => null)
    return refreshed === null || refreshed === undefined ? undefined : agentSnapshotOf(refreshed.agent)
  }

  /**
   * Subscribe to one agent's live timeline.
   *
   * The SDK's high-level subscription is used (not the raw `agent_stream` wire
   * frames) because it owns connection scoping and reports readiness: awaiting
   * `ready` is what guarantees no live event is missed between create and
   * subscribe.
   *
   * @param handle - live agent handle.
   * @param onEvent - receives each conversation event.
   * @param onControl - receives wrapper frames (replacement, rewind, restored, error).
   * @returns a release handle whose `ready` settles when the daemon accepted it.
   */
  subscribe(
    handle: PaseoAgentHandle,
    onEvent: (event: AgentStreamEvent) => void,
    onControl: (frame: PaseoTimelineControl) => void,
  ): PaseoSubscription {
    // The SDK has already unwrapped the wire `agent_stream` message: the callback
    // receives `{agentId, event}` where `event` is the conversation event, and a
    // control frame looks the same except for its type. Reading that shape as if it
    // were still the raw frame silently dropped every event (`turn_started`,
    // `timeline`, `turn_completed`), which is why a turn ran to completion in the
    // daemon while the browser waited forever. Both shapes are accepted so a
    // transport that does hand over raw frames keeps working.
    const subscription = handle.timeline.subscribe((frame) => {
      const record = frame as unknown as {
        type?: string
        payload?: { event?: AgentStreamEvent }
        event?: AgentStreamEvent & { error?: string }
      }
      const event = record.type === 'agent_stream' && record.payload?.event !== undefined
        ? record.payload.event
        : record.event
      if (event === undefined) return
      const type = (event as { type?: string }).type
      if (type === 'replacement' || type === 'rewind' || type === 'subscription_restored' || type === 'error') {
        const error = (event as { error?: string }).error
        onControl({ type: type ?? 'unknown', ...(error === undefined ? {} : { error }) })
        return
      }
      onEvent(event)
    })
    return {
      ready: subscription.ready,
      release: () => {
        void subscription.release().catch(() => {})
      },
    }
  }

  /**
   * Send one user prompt to an agent.
   *
   * The send re-dials instead of writing into a dead socket: every other call on
   * this class connects first, and skipping that here made a prompt sent while
   * the daemon was down disappear into the client's retry queue — the turn sat in
   * front of a spinner for minutes and only failed once the daemon came back,
   * which is not what "the agent is unreachable" should look like. A handle from
   * a dropped connection is refused rather than reused, because the daemon mints
   * a new one when it comes back and a stale handle would target an agent that no
   * longer exists there.
   *
   * @param handle - the agent handle this Session opened.
   * @param text - the user prompt text.
   * @throws {PaseoUnavailableError} when the daemon cannot be reached, or when the
   *   handle belongs to a connection that has since been dropped.
   */
  async send(handle: PaseoAgentHandle, text: string, options: PaseoSendOptions = {}): Promise<PaseoSendReceipt> {
    await this.ensureConnected()
    if (this.handles.get(handle.id) !== handle) {
      throw new PaseoUnavailableError(
        'the Paseo daemon connection was lost; send the prompt again to reopen the agent',
        'STALE_AGENT_HANDLE',
      )
    }
    // The receipt is what tells the composer its prompt was queued rather than
    // delivered (`deliveryStatus: 'queued'`), so the low-level send that returns
    // one is used instead of the fire-and-forget handle call.
    const receipt = await this.requireClient().sendAgentMessage(handle.id, text, options)
    this.changed()
    return receipt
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

  /** One connect attempt, including the reconnect subscription. */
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
    let failure: string | undefined
    try {
      failure = await withDeadline(client.connect(), CONNECT_TIMEOUT_MS)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (failure !== undefined) {
      await client.close().catch(() => {})
      this.lastError = failure
      this.setState('disconnected')
      this.log.add('error', `paseo: connect failed: ${failure}`)
      throw new PaseoUnavailableError(
        `Cannot reach the Paseo daemon at ${target}: ${failure}. Start it with \`paseo daemon start\` and check the address in the plugin settings.`,
        'DAEMON_UNREACHABLE',
      )
    }
    this.client = client
    this.api = createPaseoApi(client)
    this.unsubscribeConnection = client.subscribeConnectionStatus((status) => {
      switch (status.status) {
        case 'connected':
          this.lastError = undefined
          this.setState('connected')
          return
        case 'connecting':
          this.setState('connecting')
          return
        case 'disconnected':
          this.lastError = status.reason ?? this.lastError
          this.setState('disconnected')
          return
        default:
          this.setState('disconnected')
      }
    })
    this.subscribeProviders()
    this.serverVersion = client.getLastServerInfoMessage()?.version ?? undefined
    this.lastError = undefined
    this.setState('connected')
    this.log.add('info', `paseo: connected (daemon ${this.serverVersion ?? 'unknown version'})`)
  }

  /**
   * Follow the daemon's provider snapshot.
   *
   * Without this the catalogue is whatever the first `snapshot()` call returned —
   * providers still `loading`, no models — because discovery finishes later and
   * is *pushed*, never polled for. That made the model picker offer no agent at
   * all until something else happened to ask again, and made `/aaid/status` lie
   * about a daemon that had long been ready.
   */
  private subscribeProviders(): void {
    this.unsubscribeProviders?.()
    this.unsubscribeProviders = undefined
    const api = this.api
    if (api === undefined) return
    try {
      this.unsubscribeProviders = api.providers.subscribe((update) => {
        const entries = providerEntriesOf(update)
        if (entries.length === 0) return
        this.catalog = { at: Date.now(), entries }
        this.changed()
      })
    } catch (error) {
      this.log.add('warn', `paseo: provider subscription failed: ${String(error)}`)
    }
  }

  /** Move to a new state and notify observers. */
  private setState(state: PaseoConnectionState): void {
    if (this.state === state) return
    this.state = state
    this.changed()
  }

  /** Notify every observer, isolating failures. */
  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        this.log.add('warn', `paseo: change listener failed: ${String(error)}`)
      }
    }
  }

  /** The connected client, or a user-facing failure. */
  // ---------------------------------------------------------------------------
  // Control surface (v0.2.0)
  //
  // One method per knob the native composer projects. They stay thin: each asks
  // the daemon through the SDK's own handle facade where one exists (the facade
  // owns request correlation, reconnect and provider notices), and the caller
  // owns caching, view mapping and what a failure means for the chat.
  // ---------------------------------------------------------------------------

  /**
   * The slash commands and skills the agent itself publishes.
   *
   * The provider answers from the live session, so this sees built-in and
   * bundled entries that no directory scan can find; a provider that cannot
   * answer reports that in the payload's own `error` rather than rejecting.
   *
   * @param agentId - live agent identity.
   * @returns provider commands (empty when it publishes none) and any provider error.
   */
  async commands(agentId: string): Promise<{ commands: PaseoAgentCommand[]; error?: string }> {
    await this.ensureConnected()
    const result = await this.handleOf(agentId).commands()
    const error = stringField(result, 'error')
    return {
      commands: commandListOf(result),
      ...(error === undefined || error.length === 0 ? {} : { error }),
    }
  }

  /**
   * Write one provider feature control (`plan_mode`, …).
   *
   * Controls are the provider's description of its own top-level option keys, so
   * the write goes through the agent's options rather than a bespoke call: the
   * daemon patches the key and the provider accepts or rejects it live.
   *
   * @param agentId - live agent identity.
   * @param key - provider option key the control reads and writes.
   * @param value - the control's new value.
   */
  async setOption(agentId: string, key: string, value: unknown): Promise<void> {
    await this.ensureConnected()
    await this.handleOf(agentId).setOptions({ [key]: value })
    this.changed()
  }

  /** The agent's queued prompts and the paused flag. */
  async queue(agentId: string): Promise<PaseoQueueSnapshot> {
    await this.ensureConnected()
    return queueSnapshotOf(await this.handleOf(agentId).queue.list())
  }

  /** Withdraw one queued prompt (the person cancelled it). */
  async withdrawQueued(agentId: string, messageId: string): Promise<void> {
    await this.ensureConnected()
    await this.handleOf(agentId).queue.withdraw(messageId)
    this.changed()
  }

  /** Promote one queued prompt: interrupt the running turn, steer into it, or leave it queued. */
  async promoteQueued(agentId: string, messageId: string, behavior: 'interrupt' | 'steer' | 'queue'): Promise<void> {
    await this.ensureConnected()
    await this.handleOf(agentId).queue.promote(messageId, behavior)
    this.changed()
  }

  /** Background tasks the agent reports it is running. */
  async background(agentId: string): Promise<PaseoBackgroundItem[]> {
    await this.ensureConnected()
    return backgroundListOf(await this.handleOf(agentId).backgroundWork.list())
  }

  /** Stop one background task the agent reported. */
  async stopBackground(agentId: string, item: PaseoBackgroundItem): Promise<void> {
    await this.ensureConnected()
    await this.handleOf(agentId).backgroundWork.stop(item.wire)
    this.changed()
  }

  /** Provider-native sub-agents of one agent. */
  async subagents(agentId: string): Promise<PaseoSubagentDescriptor[]> {
    await this.ensureConnected()
    return subagentListOf(await this.requireClient().listProviderSubagents(agentId))
  }

  /** Rewind the agent's conversation and/or files to one message. */
  async rewind(agentId: string, messageId: string, mode: 'conversation' | 'files' | 'both'): Promise<void> {
    await this.ensureConnected()
    await this.requireClient().rewindAgent(agentId, messageId, mode)
    this.changed()
  }

  /**
   * The transcript tail the daemon builds for a derived conversation.
   *
   * Paseo's own "fork chat from here" is this call plus a fresh agent whose first
   * prompt carries the returned attachment; the DSH side additionally opens a new
   * Session for the derived conversation.
   *
   * @param agentId - live agent identity.
   * @param messageId - message the derived conversation starts after.
   * @returns the attachment text and how many timeline items it summarizes.
   */
  async forkContext(agentId: string, messageId?: string): Promise<{ text: string; itemCount: number }> {
    await this.ensureConnected()
    const payload = await this.requireClient().buildAgentForkContext(
      agentId,
      messageId === undefined ? {} : { boundaryMessageId: messageId },
    )
    const attachment = isRecord(payload) ? payload['attachment'] : undefined
    return {
      text: isRecord(attachment) ? stringField(attachment, 'text') ?? '' : '',
      itemCount: isRecord(payload) ? numberField(payload, 'itemCount') ?? 0 : 0,
    }
  }

  /**
   * Upload one prompt attachment to the daemon.
   *
   * Files must live on the daemon's own filesystem for the agent to read them, so
   * a DSH attachment is streamed over rather than referenced by path: the two
   * halves may run as different users even on one machine.
   */
  async uploadFile(input: { fileName: string; mimeType: string; bytes: Uint8Array }): Promise<PaseoUploadedFile> {
    await this.ensureConnected()
    const result = await this.requireClient().uploadFile(input)
    return uploadedFileOf(result)
  }

  /**
   * One agent's snapshot extended with the control data the native seats read.
   *
   * The base snapshot already carries the selected model/mode/thinking ids and
   * the provider's own feature values, so a single refresh feeds every control.
   */
  async agentControl(agentId: string): Promise<PaseoAgentControlSnapshot | undefined> {
    const handle = this.handles.get(agentId) ?? (await this.attachAgent(agentId))
    if (handle === undefined) return undefined
    const refreshed = await handle.refresh().catch(() => null)
    const current = refreshed?.agent ?? handle.current()
    return agentControlOf(current)
  }

  /** One live handle by id, or a user-facing failure when this Host lost it. */
  private handleOf(agentId: string): PaseoAgentHandle {
    const handle = this.handles.get(agentId)
    if (handle === undefined) {
      throw new PaseoUnavailableError(
        `The external agent ${agentId} is not held by this Host; send a prompt to reopen it.`,
        'UNKNOWN_AGENT',
      )
    }
    return handle
  }

  private requireClient(): DaemonClient {  private requireClient(): DaemonClient {
    if (this.client === undefined) {
      throw new PaseoUnavailableError('the Paseo daemon is not connected', 'DAEMON_NOT_CONNECTED')
    }
    return this.client
  }

  /** The connected API facade, or a user-facing failure. */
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
  return value === undefined || value.length === 0 ? undefined : value
}
