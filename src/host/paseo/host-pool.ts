/**
 * Multi-host Paseo daemon connection pool (REFACTOR_PLAN Phase 1 item 2).
 * Owns one connection per target (`config.daemonUrl` + `config.hosts`),
 * replacing the retired single-host `link.ts` dial. Dial, provider
 * subscription and failure wording were ported from it before removal.
 * Credentials per attempt (secret never logged): injected
 * `fetchCredentials` (service layer adapts `ctx.credentials`, S43) →
 * configured env (`daemonPasswordEnv`, default `PASEO_PASSWORD`) →
 * `AAID_PASEO_TOKEN` → local file via `target.ts` `readLocalCredential`,
 * re-read every attempt (token rotates on daemon start).
 * State uses only `src/shared/state-machines.ts` `ConnectionState` /
 * `connectionEvent`, one machine per host; illegal events are ignored.
 * @module all-agents-in-dsh/host/paseo/host-pool
 */
import { createPaseoApi } from '@getpaseo/client'
import type { PaseoApi } from '@getpaseo/client'
import { createHostClient } from '@getpaseo/client/node'
import { connectionEvent, initialConnectionState, type ConnectionEvent, type ConnectionState } from '../../shared/state-machines.js'
import { providerEntriesOf, type PaseoProviderEntry } from './model.js'
import type { DaemonTransport } from './daemon-controller.js'
import { normalizeDaemonTarget, resolveDaemonAddress, resolvePaseoHome } from './target.js'
import { appendFileSync } from 'node:fs'

/** Low-level client type, derived from its factory (package exports no class). */
export type PaseoDaemonClient = ReturnType<typeof createHostClient>
/** Host id of the primary daemon; `config.hosts` entries are `host-1`, … */
export const DEFAULT_HOST_ID = 'default'
const CONNECT_TIMEOUT_MS = 15_000
const CATALOG_TTL_MS = 10_000
const BASE_RETRY_DELAY_MS = 1_000
const MAX_RETRY_DELAY_MS = 30_000

/** Deployment config; structurally the Host `Config` (`src/host/config.ts`). */
export interface PaseoHostPoolConfig {
  /** Primary daemon address (`Volatile.get()` or plain string); re-read per attempt. */
  readonly daemonUrl: string | { get(): string }
  /** Additional daemon addresses; empty pools only `daemonUrl`. */
  readonly hosts?: readonly string[]
  /** Env var holding the daemon password; empty/omitted means `PASEO_PASSWORD`. */
  readonly daemonPasswordEnv?: string
  /** Paseo home (`get()` or plain); re-read per attempt. Empty resolves `$PASEO_HOME`, then `~/.paseo`. */
  readonly paseoHome?: string | { get(): string }
}
/** Diagnostics sink (Host `DiagnosticLog` satisfies it). Must not throw. */
export interface PaseoHostPoolLogger { add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void }
/** Highest-priority credential source; `undefined`/throw falls through. */
export type PaseoCredentialFetcher = (hostId: string) => string | undefined | Promise<string | undefined>
/** Construction seams for {@link PaseoHostPool}; every port is injected. */
export interface PaseoHostPoolOptions {
  readonly config: PaseoHostPoolConfig
  readonly logger?: PaseoHostPoolLogger
  readonly fetchCredentials?: PaseoCredentialFetcher
}
/** User-facing failure with a stable code (ported from the retired link). */
export class PaseoUnavailableError extends Error {
  constructor(message: string, readonly code: string, readonly hostId?: string) {
    super(message)
    this.name = 'PaseoUnavailableError'
  }
}
/** Snapshot of one pooled daemon connection. */
export interface PaseoHostStatus {
  readonly hostId: string
  readonly target: string
  readonly transport: DaemonTransport
  readonly state: ConnectionState
  readonly connected: boolean
  readonly version?: string
  readonly error?: string
}
/** Snapshot of the whole pool, handed to `onChange` listeners. */
export interface PaseoPoolStatus {
  readonly state: ConnectionState
  readonly connected: boolean
  readonly hosts: readonly PaseoHostStatus[]
}
/** Connected daemon for the client adapter: raw client + API facade, one socket. */
export interface PaseoHostConnection {
  readonly hostId: string
  readonly target: string
  /** How this socket reached the daemon (owner IPC, local TCP, or remote). */
  readonly transport: DaemonTransport
  readonly client: PaseoDaemonClient
  readonly api: PaseoApi
  readonly version?: string
}
/** Mutable per-host record; public surface only hands out snapshots. */
interface HostRecord {
  readonly hostId: string
  /** Normalized address from config; the identity `reconcile()` compares. */
  readonly configuredTarget: string
  /** Last resolved dial target (the owner endpoint for local IPC). */
  target: string
  /** Transport selected by the last resolution (reported by the daemon panel). */
  transport: DaemonTransport
  state: ConnectionState
  client: PaseoDaemonClient | undefined
  api: PaseoApi | undefined
  version: string | undefined
  lastError: string | undefined
  catalog: { readonly at: number; readonly entries: PaseoProviderEntry[] } | undefined
  attempt: Promise<void> | undefined
  unsubscribeConnection: (() => void) | undefined
  unsubscribeProviders: (() => void) | undefined
  retryTimer: ReturnType<typeof setTimeout> | undefined
  failures: number
}
function readString(value: string | { get(): string }): string {
  return typeof value === 'string' ? value : value.get()
}
/** Bound one connect attempt (ported from the retired link); caller closes client on timeout. */
async function withDeadline(attempt: Promise<void>, timeoutMs: number): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), timeoutMs) })
  try {
    const outcome = await Promise.race([
      attempt.then(() => 'connected' as const, (e: unknown) => (e instanceof Error ? e.message : String(e))),
      expired,
    ])
    return outcome === 'connected' ? undefined : outcome === 'timeout' ? `no answer within ${timeoutMs} ms` : outcome
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
/** Append one pool lifecycle line to the optional acceptance trace file; never throws. */
function trace(message: string): void {
  const file = process.env['AAID_TRACE_FILE']
  if (file === undefined || file.length === 0) return
  try { appendFileSync(file, `${new Date().toISOString()} pid=${process.pid} pool ${message}\n`) } catch { /* diagnostic only */ }
}

/** Owns all Paseo daemon connections. Construct (opens nothing) → `open()` → `close()`; reopenable. */
export class PaseoHostPool {
  private readonly hosts = new Map<string, HostRecord>()
  private readonly listeners = new Set<(status: PaseoPoolStatus) => void>()
  private disposed = false
  constructor(private readonly options: PaseoHostPoolOptions) { trace('constructed') }
  /** Dial every configured host best-effort; unreachable hosts stay `failed` + retry, never throws. */
  async open(): Promise<void> {
    trace('open')
    this.disposed = false
    this.reconcile()
    await Promise.allSettled([...this.hosts.values()].map(async (host) => {
      try { await this.ensureConnected(host.hostId) } catch (e) {
        this.log('debug', `paseo[${host.hostId}]: initial connect deferred: ${errorMessage(e)}`)
      }
    }))
  }
  /** Disconnect all hosts, stop retries, clear listeners. Idempotent. */
  async close(): Promise<void> {
    trace(`close stack=${new Error('close').stack?.split('\n').slice(1, 4).join(' | ')}`)
    this.disposed = true
    const records = [...this.hosts.values()]
    await Promise.all(records.map(async (h) => { this.clearRetry(h); await this.teardown(h) }))
    this.hosts.clear()
    this.listeners.clear()
  }
  /**
   * Connect one host if needed; concurrent callers share one attempt.
   * @throws {PaseoUnavailableError} `DISPOSED`|`UNKNOWN_HOST`|`DAEMON_UNREACHABLE`.
   */
  async ensureConnected(hostId: string = DEFAULT_HOST_ID): Promise<void> {
    if (this.disposed) throw new PaseoUnavailableError('the plugin is shutting down', 'DISPOSED')
    this.reconcile()
    const host = this.requireHost(hostId)
    if (host.client !== undefined && host.state === 'connected') return
    if (host.attempt !== undefined) { await host.attempt; return }
    if (host.client !== undefined && host.state === 'reconnecting') { await this.waitForReconnect(host); return }
    host.attempt = this.dial(host).finally(() => { host.attempt = undefined })
    await host.attempt
  }
  /** Current pool snapshot; never dials. */
  status(): PaseoPoolStatus {
    const hosts = [...this.hosts.values()].map(hostStatus)
    const primary = hosts.find((h) => h.hostId === DEFAULT_HOST_ID) ?? hosts[0]
    return { state: primary?.state ?? initialConnectionState(), connected: hosts.some((h) => h.connected), hosts }
  }
  /** Provider catalog of one host (10s reuse unless `force`; pushes refresh it). */
  async providers(hostId: string = DEFAULT_HOST_ID, force = false): Promise<PaseoProviderEntry[]> {
    this.reconcile()
    const host = this.requireHost(hostId)
    if (!force && host.catalog !== undefined && Date.now() - host.catalog.at < CATALOG_TTL_MS) return host.catalog.entries
    await this.ensureConnected(hostId)
    const entries = providerEntriesOf(await this.requireApi(host).providers.snapshot())
    host.catalog = { at: Date.now(), entries }
    return entries
  }
  /** Connected handle for one host, dialling if needed — client-adapter entry door. */
  async client(hostId: string = DEFAULT_HOST_ID): Promise<PaseoHostConnection> {
    await this.ensureConnected(hostId)
    const host = this.requireHost(hostId)
    return {
      hostId: host.hostId, target: host.target, transport: host.transport,
      client: this.requireClient(host), api: this.requireApi(host),
      ...(host.version === undefined ? {} : { version: host.version }),
    }
  }
  /** Observe pool changes; fresh snapshot per change, listener failures isolated. */
  onChange(listener: (status: PaseoPoolStatus) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  /** Normalized target of one host. @throws {PaseoUnavailableError} `UNKNOWN_HOST`. */
  address(hostId: string = DEFAULT_HOST_ID): string {
    this.reconcile()
    return this.requireHost(hostId).target
  }
  /** Match host map to current (possibly volatile) config; idempotent, run at every entry point. */
  private reconcile(): void {
    const wanted = new Map(this.configuredTargets().map((e) => [e.hostId, e.target]))
    for (const [hostId, host] of [...this.hosts]) {
      if (wanted.get(hostId) === host.configuredTarget) continue
      this.hosts.delete(hostId)
      this.clearRetry(host)
      void this.teardown(host)
      this.changed()
    }
    for (const [hostId, target] of wanted) {
      if (!this.hosts.has(hostId)) this.hosts.set(hostId, newHost(hostId, target))
    }
  }
  private configuredTargets(): { readonly hostId: string; readonly target: string }[] {
    const raw = [readString(this.options.config.daemonUrl), ...(this.options.config.hosts ?? [])]
    const seen = new Set<string>()
    const targets: { hostId: string; target: string }[] = []
    raw.forEach((value, i) => {
      const target = normalizeOrRaw(value)
      if (seen.has(target)) return
      seen.add(target)
      targets.push({ hostId: i === 0 ? DEFAULT_HOST_ID : `host-${i}`, target })
    })
    return targets
  }
  /** One connect attempt: address check, credentials, dial, subscriptions. */
  private async dial(host: HostRecord): Promise<void> {
    this.clearRetry(host)
    await this.teardown(host)
    const configuredHome = this.options.config.paseoHome
    const paseoHome = resolvePaseoHome(typeof configuredHome === 'string' ? configuredHome : configuredHome?.get() ?? '')
    let resolved: Awaited<ReturnType<typeof resolveDaemonAddress>>
    try {
      resolved = await resolveDaemonAddress(host.target, paseoHome)
    } catch (error) {
      const failure = errorMessage(error)
      host.lastError = failure
      this.drive(host, 'connect-requested')
      this.drive(host, 'connect-failed')
      this.log('error', `paseo[${host.hostId}]: bad daemon address: ${failure}`)
      this.scheduleRetry(host)
      throw this.unreachable(host, host.target, failure)
    }
    const target = resolved.target
    host.target = target
    host.transport = resolved.transport
    this.drive(host, 'connect-requested')
    const password = await this.resolvePassword(host)
    this.log('info', `paseo[${host.hostId}]: connecting to ${resolved.label} (home ${paseoHome}, credentials: ${password.source})`)
    // 0.22 renamed the lazy local-credential callback to an explicit legacy token:
    // the daemon advertises an owner IPC socket now, and a token is read only for
    // a pre-IPC supervisor whose pid file still publishes `listen` alone.
    const legacyLocalCredential = resolved.legacyLocalCredential
    const client = createHostClient(target, {
      clientId: `all-agents-in-dsh-${process.pid}-${host.hostId}-${Date.now().toString(36)}`,
      clientType: 'cli',
      appVersion: 'all-agents-in-dsh',
      // Paseo 0.22 gates subagent archive on this advertised capability; the
      // plugin implements the operation, so it must declare it or the daemon
      // rejects the RPC as unsupported.
      capabilities: { provider_subagent_archive: true },
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      reconnect: { enabled: true, baseDelayMs: BASE_RETRY_DELAY_MS, maxDelayMs: MAX_RETRY_DELAY_MS },
      ...(password.value === undefined ? {} : { password: password.value }),
      ...(legacyLocalCredential === undefined ? {} : { legacyLocalCredential }),
    })
    let failure: string | undefined
    try {
      failure = await withDeadline(client.connect(), CONNECT_TIMEOUT_MS)
    } catch (error) {
      failure = errorMessage(error)
    }
    if (this.disposed || this.hosts.get(host.hostId) !== host) {
      await client.close().catch(() => {})
      throw new PaseoUnavailableError('the plugin is shutting down', 'DISPOSED', host.hostId)
    }
    if (failure !== undefined) {
      await client.close().catch(() => {})
      host.lastError = failure
      this.drive(host, 'connect-failed')
      this.log('error', `paseo[${host.hostId}]: connect failed: ${failure}`)
      this.scheduleRetry(host)
      throw this.unreachable(host, target, failure)
    }
    host.client = client
    host.api = createPaseoApi(client)
    host.unsubscribeConnection = client.subscribeConnectionStatus((s) => {
      this.onSocketStatus(host, s.status, s.status === 'disconnected' ? s.reason : undefined)
    })
    this.subscribeProviders(host)
    host.version = client.getLastServerInfoMessage()?.version ?? undefined
    host.lastError = undefined
    host.failures = 0
    this.drive(host, 'connect-succeeded')
    this.log('info', `paseo[${host.hostId}]: connected (daemon ${host.version ?? 'unknown version'})`)
  }
  private unreachable(host: HostRecord, target: string, failure: string): PaseoUnavailableError {
    return new PaseoUnavailableError(
      `Cannot reach the Paseo daemon at ${target}: ${failure}. Start it with \`paseo daemon start\` and check the address in the plugin settings.`,
      'DAEMON_UNREACHABLE', host.hostId,
    )
  }
  /** Fetcher → configured env → `AAID_PASEO_TOKEN` → local file (client callback). */
  private async resolvePassword(host: HostRecord): Promise<{ value: string | undefined; source: string }> {
    const fetcher = this.options.fetchCredentials
    const fetched = fetcher === undefined
      ? undefined
      : await Promise.resolve(fetcher(host.hostId)).catch((e: unknown) => {
        this.log('warn', `paseo[${host.hostId}]: credential fetcher failed: ${errorMessage(e)}`)
        return undefined
      })
    if (fetched !== undefined && fetched.length > 0) return { value: fetched, source: 'credentials' }
    const name = (this.options.config.daemonPasswordEnv ?? '').trim() || 'PASEO_PASSWORD'
    const fromEnv = readEnvPassword(name)
    if (fromEnv !== undefined) return { value: fromEnv, source: `environment (${name})` }
    const fromToken = readEnvPassword('AAID_PASEO_TOKEN')
    if (fromToken !== undefined) return { value: fromToken, source: 'environment (AAID_PASEO_TOKEN)' }
    return { value: undefined, source: 'local credential file' }
  }
  /** Follow pushed provider snapshots so the cached catalog tracks lazy discovery. */
  private subscribeProviders(host: HostRecord): void {
    host.unsubscribeProviders?.()
    host.unsubscribeProviders = undefined
    if (host.api === undefined) return
    try {
      host.unsubscribeProviders = host.api.providers.subscribe((update) => {
        const entries = providerEntriesOf(update)
        if (entries.length === 0) return
        host.catalog = { at: Date.now(), entries }
        this.changed()
      })
    } catch (error) {
      this.log('warn', `paseo[${host.hostId}]: provider subscription failed: ${errorMessage(error)}`)
    }
  }
  private onSocketStatus(host: HostRecord, status: string, reason: string | undefined): void {
    const live = host.state === 'connected' || host.state === 'reconnecting'
    if (status === 'connected') {
      host.lastError = undefined
      host.failures = 0
      this.drive(host, 'connect-succeeded')
    } else if (status === 'connecting') {
      this.drive(host, 'connect-requested')
    } else {
      if (reason !== undefined) host.lastError = reason
      this.drive(host, live ? 'lost' : 'disconnected')
    }
  }
  /** Bounded wait for an internally-reconnecting socket; timeout → teardown + retry. */
  private async waitForReconnect(host: HostRecord): Promise<void> {
    const client = this.requireClient(host)
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          reject(this.unreachable(host, host.target, 'reconnect timed out'))
        }, CONNECT_TIMEOUT_MS)
        const unsub = client.subscribeConnectionStatus((s) => {
          if (s.status !== 'connected' || settled) return
          settled = true
          clearTimeout(timer)
          unsub()
          resolve()
        })
      })
    } catch (error) {
      host.lastError = errorMessage(error)
      this.drive(host, 'connect-failed')
      await this.teardown(host)
      this.scheduleRetry(host)
      throw error instanceof PaseoUnavailableError ? error : this.unreachable(host, host.target, errorMessage(error))
    }
  }
  /** Background redial with exponential backoff (1s doubling to 30s). */
  private scheduleRetry(host: HostRecord): void {
    if (this.disposed || host.retryTimer !== undefined || this.hosts.get(host.hostId) !== host) return
    const delay = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * 2 ** host.failures)
    host.failures += 1
    host.retryTimer = setTimeout(() => {
      host.retryTimer = undefined
      if (this.disposed || this.hosts.get(host.hostId) !== host) return
      host.attempt = this.dial(host).finally(() => { host.attempt = undefined })
      void host.attempt.catch(() => undefined)
    }, delay)
    host.retryTimer.unref?.()
  }
  private clearRetry(host: HostRecord): void {
    if (host.retryTimer !== undefined) { clearTimeout(host.retryTimer); host.retryTimer = undefined }
  }
  /** Unsubscribe and close one host's socket/API; idempotent. */
  private async teardown(host: HostRecord): Promise<void> {
    const { client, api } = host
    host.client = undefined
    host.api = undefined
    host.unsubscribeConnection?.()
    host.unsubscribeConnection = undefined
    host.unsubscribeProviders?.()
    host.unsubscribeProviders = undefined
    host.catalog = undefined
    try { await api?.dispose() } catch (e) { this.log('debug', `paseo[${host.hostId}]: api dispose failed: ${errorMessage(e)}`) }
    try { await client?.close() } catch (e) { this.log('debug', `paseo[${host.hostId}]: socket close failed: ${errorMessage(e)}`) }
    if (host.state !== 'disconnected') {
      for (const event of ['disconnect-requested', 'disconnected', 'reset'] as const) {
        if (this.drive(host, event)) break
      }
    }
  }
  /** Apply one machine event; returns whether state changed. */
  private drive(host: HostRecord, event: ConnectionEvent): boolean {
    const result = connectionEvent(host.state, event)
    if (!result.ok) {
      this.log('debug', `paseo[${host.hostId}]: ignored ${event} in state ${host.state}`)
      return false
    }
    if (result.state === host.state) return false
    host.state = result.state
    this.changed()
    return true
  }
  private requireHost(hostId: string): HostRecord {
    const host = this.hosts.get(hostId)
    if (host === undefined) {
      throw new PaseoUnavailableError(
        `No Paseo daemon is configured with id "${hostId}". Check the hosts in the plugin settings.`,
        'UNKNOWN_HOST', hostId,
      )
    }
    return host
  }
  private requireClient(host: HostRecord): PaseoDaemonClient {
    if (host.client === undefined) throw new PaseoUnavailableError('the Paseo daemon is not connected', 'DAEMON_NOT_CONNECTED', host.hostId)
    return host.client
  }
  private requireApi(host: HostRecord): PaseoApi {
    if (host.api === undefined) throw new PaseoUnavailableError('the Paseo daemon is not connected', 'DAEMON_NOT_CONNECTED', host.hostId)
    return host.api
  }
  private changed(): void {
    const snapshot = this.status()
    for (const listener of [...this.listeners]) {
      try { listener(snapshot) } catch (e) { this.log('warn', `paseo: change listener failed: ${errorMessage(e)}`) }
    }
  }
  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    try { this.options.logger?.add(level, message) } catch { /* diagnostics must not break connections */ }
  }
}
function newHost(hostId: string, target: string): HostRecord {
  return {
    hostId, configuredTarget: target, target, transport: 'none', state: initialConnectionState(),
    client: undefined, api: undefined, version: undefined, lastError: undefined,
    catalog: undefined, attempt: undefined, unsubscribeConnection: undefined,
    unsubscribeProviders: undefined, retryTimer: undefined, failures: 0,
  }
}
function hostStatus(host: HostRecord): PaseoHostStatus {
  return {
    hostId: host.hostId, target: host.target, transport: host.transport, state: host.state,
    connected: host.state === 'connected' && host.client !== undefined,
    ...(host.version === undefined ? {} : { version: host.version }),
    ...(host.lastError === undefined ? {} : { error: host.lastError }),
  }
}
function normalizeOrRaw(value: string): string {
  try { return normalizeDaemonTarget(value) } catch { return value }
}
function readEnvPassword(name: string): string | undefined {
  const value = process.env[name]
  return value === undefined || value.length === 0 ? undefined : value
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
