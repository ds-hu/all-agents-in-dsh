/**
 * Local Paseo daemon control: observe the machine's daemon and run the
 * read-restart lifecycle verbs through the installed `paseo` CLI.
 *
 * The controller never speaks the lifecycle protocol itself. Starting a
 * supervisor means spawning the CLI with the right home, and the CLI already
 * owns readiness waiting, Desktop-managed refusal, and detached process
 * hygiene; re-implementing that would give the plugin two sources of truth
 * about one daemon. What the controller *does* own is the safe envelope:
 *
 * * a bounded, quiet probe built from `paseo.pid` + one socket connect;
 * * a whitelist of verbs (`start`, `stop`, `restart`, `reload`), never a
 *   free-form command;
 * * a hard timeout and a bounded output tail, redacted before it reaches a
 *   log or the browser;
 * * refusal of `stop`/`restart` for a Desktop-managed supervisor, because the
 *   Desktop owns that daemon's lifecycle;
 * * post-verb readiness polling so the view it returns is the state the user
 *   can act on, not the state before the CLI exited.
 *
 * @module all-agents-in-dsh/host/paseo/daemon-controller
 */

import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import type { AaidDaemonActionView, AaidDaemonView } from '../../shared/protocol.js'
import {
  readDaemonRuntime,
  redactSecrets,
  tailDaemonLog,
  type PaseoDaemonRuntime,
} from './daemon-files.js'

/** The four lifecycle verbs this plugin exposes. */
export type DaemonVerb = 'start' | 'stop' | 'restart' | 'reload'

/** Where the live connection reached the daemon (used by the panel). */
export type DaemonTransport = 'owner-ipc' | 'tcp' | 'remote' | 'none'

/** Connection facts the controller merges into the view. */
export interface DaemonConnectionFacts {
  readonly version?: string
  readonly transport: DaemonTransport
}

/** Diagnostics sink; the Host log satisfies it and must not throw. */
export interface DaemonControllerLogger {
  add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

/** Construction seams for {@link DaemonController}. */
export interface DaemonControllerOptions {
  /** Resolved Paseo home. */
  readonly home: string
  /** `paseo` executable (absolute path or `PATH` name). */
  readonly bin: string
  /** Whether the GUI may run verbs. Off still serves the read model. */
  readonly controlEnabled: boolean
  /** Longest one verb may run. */
  readonly timeoutMs: number
  readonly logger?: DaemonControllerLogger
  /** Live connection facts, read on every view. */
  readonly connection?: () => DaemonConnectionFacts
  /** Injected clock (tests). */
  readonly now?: () => number
  /** Injected CLI runner (tests); defaults to spawning {@link DaemonControllerOptions.bin}. */
  readonly run?: (args: readonly string[], timeoutMs: number) => Promise<DaemonRunResult>
}

/** Outcome of one CLI invocation. */
export interface DaemonRunResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

/** Readiness poll cadence after a verb. */
const READY_POLL_MS = 250

/** Output kept from one CLI invocation (bytes), so a chatty failure cannot fill memory. */
const OUTPUT_LIMIT = 64 * 1024

/** Socket connect timeout for the liveness probe. */
const PROBE_TIMEOUT_MS = 750

/** A supervisor that published no listen address for longer than this is not "starting". */
const STARTING_GRACE_MS = 60_000

/**
 * Probe whether something accepts connections on one Paseo listen address.
 *
 * A local daemon may listen on TCP (`host:port`) or a Unix socket path; the
 * Paseo CLI also accepts `unix://`/`pipe://` spellings. The probe only
 * answers "is a socket there", never authenticates.
 *
 * @param listen - Paseo listen address string.
 * @returns whether a connection was accepted within {@link PROBE_TIMEOUT_MS}.
 */
export function probeListenAddress(listen: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    const target = listen.trim()
    const socket = target.startsWith('\\\\.\\pipe\\') || target.startsWith('pipe://') || target.startsWith('/') || target.startsWith('unix://')
      ? connect({ path: target.replace(/^(?:unix|pipe):\/\//, '') })
      : connect(parseTcpTarget(target))
    socket.setTimeout(PROBE_TIMEOUT_MS)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

/** Split `host:port` with IPv6 brackets; fall back to loopback. */
function parseTcpTarget(listen: string): { host: string; port: number } {
  const withoutScheme = listen.replace(/^\w+:\/\//, '')
  const lastColon = withoutScheme.lastIndexOf(':')
  if (lastColon === -1) return { host: '127.0.0.1', port: 6767 }
  const host = withoutScheme.slice(0, lastColon).replace(/^\[|\]$/g, '')
  const port = Number(withoutScheme.slice(lastColon + 1))
  return {
    host: host.length === 0 ? '127.0.0.1' : host,
    port: Number.isSafeInteger(port) && port > 0 ? port : 6767,
  }
}

/** Stable refusal reason codes; the client localizes them. */
/** One CLI run through the default spawner. */
function runCli(bin: string, args: readonly string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<DaemonRunResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const child = spawn(bin, [...args], { stdio: ['ignore', 'pipe', 'pipe'], env })
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    }
    const append = (current: string, chunk: Buffer): string => {
      if (current.length >= OUTPUT_LIMIT) return current
      const next = current + chunk.toString('utf8')
      return next.length > OUTPUT_LIMIT ? next.slice(0, OUTPUT_LIMIT) : next
    }
    child.stdout?.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk) })
    child.stderr?.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk) })
    child.once('error', (error) => {
      stderr += `\n${error.message}`
      finish(null)
    })
    child.once('close', (code) => { finish(code) })
    timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => { child.kill('SIGKILL') }, 2_000).unref?.()
    }, timeoutMs)
    timer.unref?.()
  })
}

/** Last meaningful line of a CLI failure, already redacted. */
function failureDetail(result: DaemonRunResult): string {
  if (result.timedOut) return 'the command did not finish before the control timeout'
  const text = `${result.stderr}\n${result.stdout}`.trim()
  const line = text.split(/\r?\n/).map(part => part.trim()).filter(part => part.length > 0).pop()
  return line === undefined ? `the command exited with code ${String(result.code)}` : redactSecrets(line)
}

/** Human-facing summary of a verb, derived from the CLI's JSON or the probe. */
function summarise(action: DaemonVerb, runtime: PaseoDaemonRuntime): string {
  switch (action) {
    case 'start': return runtime.pidRunning ? `daemon is running (pid ${String(runtime.pid?.pid ?? 'unknown')})` : 'daemon did not report ready'
    case 'stop': return runtime.pidRunning ? 'daemon is still running' : 'daemon stopped'
    case 'restart': return runtime.pidRunning ? `daemon restarted (pid ${String(runtime.pid?.pid ?? 'unknown')})` : 'daemon did not come back'
    case 'reload': return 'configuration reloaded'
  }
}

/**
 * Observe and control one machine's Paseo daemon.
 *
 * Construction reads nothing; every call re-reads the runtime files, so a
 * daemon started or stopped by another tool is visible immediately.
 */
export class DaemonController {
  private lastAction: AaidDaemonActionView | undefined
  private readonly listeners = new Set<(view: AaidDaemonView) => void>()
  private watching: ReturnType<typeof setInterval> | undefined
  private cached: AaidDaemonView | undefined
  private cachedKey: string | undefined
  private inFlight: DaemonVerb | undefined
  private disposed = false
  private readonly now: () => number

  constructor(private readonly options: DaemonControllerOptions) {
    this.now = options.now ?? (() => Date.now())
  }

  /** Resolved Paseo home this controller manages. */
  get home(): string { return this.options.home }

  /**
   * Read the daemon view. Never throws: an unreadable home is a stopped
   * daemon and a failed probe is `unreachable` with the reason recorded.
   *
   * @returns the current local daemon view.
   */
  async probe(): Promise<AaidDaemonView> {
    const runtime = await readDaemonRuntime(this.options.home)
    const view = await this.viewOf(runtime)
    this.cached = view
    this.cachedKey = this.viewKey(view)
    return view
  }

  /** Run one lifecycle verb under the configured policy, mutex and timeout. */
  async run(action: DaemonVerb): Promise<AaidDaemonView> {
    if (this.inFlight !== undefined) {
      this.options.logger?.add('warn', `aaid daemon: refused concurrent ${action} while ${this.inFlight} is running`)
      return { ...(await this.probe()), error: 'busy' }
    }
    const before = await readDaemonRuntime(this.options.home)
    const refusal = this.refusal(action, before)
    if (refusal !== undefined) {
      this.options.logger?.add('warn', `aaid daemon: refused ${action} (${refusal}) in ${this.options.home}`)
      return { ...(await this.probe()), error: refusal }
    }
    this.inFlight = action
    try {
      const startedAt = this.now()
      const args = ['--json', 'daemon', action, '--home', this.options.home]
      this.options.logger?.add('info', `aaid daemon: ${action} (home ${this.options.home})`)
      const result = await (this.options.run?.(args, this.options.timeoutMs)
        ?? runCli(this.options.bin, args, this.options.timeoutMs, { ...process.env, PASEO_HOME: this.options.home }))
      // A failed verb is still a fact the panel shows; readiness polling only runs after a clean exit.
      if (result.timedOut || result.code !== 0) {
        this.record(action, false, startedAt, failureDetail(result))
        const view = await this.probe()
        return { ...view, lastAction: this.lastAction, error: failureDetail(result) }
      }
      const ready = await this.waitFor(action, before.pid?.pid, startedAt + this.options.timeoutMs)
      const after = await readDaemonRuntime(this.options.home)
      const ok = action === 'reload' ? true : ready
      const message = summarise(action, after)
      this.record(action, ok, startedAt, message)
      const view = await this.probe()
      this.emit(view)
      return view
    } finally {
      this.inFlight = undefined
    }
  }

  /** Bounded, redacted tail of the daemon log. */
  async logs(limit: number): Promise<readonly string[]> {
    const runtime = await readDaemonRuntime(this.options.home)
    return await tailDaemonLog(runtime.logPath, limit)
  }

  /**
   * Start emitting changed views every `intervalMs`.
   *
   * The interval is unref'd so a plugin load never keeps the process alive.
   */
  watch(intervalMs = 10_000): void {
    if (this.watching !== undefined) return
    this.watching = setInterval(() => {
      if (this.disposed) return
      void this.probe().then(view => this.emit(view)).catch((error: unknown) => {
        this.options.logger?.add('debug', `aaid daemon: probe failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }, Math.max(2_000, intervalMs))
    this.watching.unref?.()
  }

  /** Observe views that changed since the previous emission. */
  onChange(listener: (view: AaidDaemonView) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Stop watching and drop listeners. Idempotent. */
  dispose(): void {
    this.disposed = true
    if (this.watching !== undefined) clearInterval(this.watching)
    this.watching = undefined
    this.listeners.clear()
  }

  /** Emit only when a meaningful field changed. */
  private emit(view: AaidDaemonView): void {
    const key = this.viewKey(view)
    if (key === this.cachedKey) return
    this.cachedKey = key
    this.cached = view
    for (const listener of this.listeners) {
      try {
        listener(view)
      } catch (error) {
        this.options.logger?.add('warn', `aaid daemon: change listener failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private viewKey(view: AaidDaemonView): string {
    return [
      view.localState, view.pid ?? '', view.listen ?? '', view.ownerEndpoint ?? '', view.desktopManaged ? '1' : '0',
      view.transport, view.version ?? '', view.error ?? '', view.configuredListen, view.control.canStart ? '1' : '0',
      view.control.canStop ? '1' : '0', view.control.canReload ? '1' : '0', view.control.reason ?? '',
      view.lastAction?.at ?? 0, view.lastAction?.ok === true ? '1' : '0',
    ].join('|')
  }

  private refusal(action: DaemonVerb, runtime: PaseoDaemonRuntime): string | undefined {
    if (!this.options.controlEnabled) return 'disabled'
    if (runtime.pidRunning && runtime.pid?.desktopManaged === true && (action === 'stop' || action === 'restart')) return 'desktop-managed'
    if (action !== 'start' && !runtime.pidRunning) return 'not-running'
    if ((action === 'restart' || action === 'reload') && runtime.pidRunning && runtime.pid?.listen === null) return 'not-ready'
    return undefined
  }

  private record(action: DaemonVerb, ok: boolean, startedAt: number, message: string): void {
    this.lastAction = { action, ok, at: this.now(), durationMs: Math.max(0, this.now() - startedAt), message: redactSecrets(message) }
    this.options.logger?.add(ok ? 'info' : 'warn', `aaid daemon: ${action} ${ok ? 'succeeded' : 'failed'} in ${String(this.lastAction.durationMs)} ms: ${this.lastAction.message}`)
  }

  /** Poll until the verb's intended state is observable or the deadline passes. */
  private async waitFor(action: DaemonVerb, beforePid: number | undefined, deadline: number): Promise<boolean> {
    while (this.now() <= deadline) {
      const runtime = await readDaemonRuntime(this.options.home)
      if (action === 'start' && runtime.pidRunning && runtime.pid?.listen !== null) return true
      if (action === 'restart' && runtime.pidRunning && runtime.pid?.listen !== null && runtime.pid?.pid !== beforePid) return true
      if (action === 'stop' && !runtime.pidRunning) return true
      if (action === 'reload' && runtime.pidRunning) return true
      await new Promise(resolve => setTimeout(resolve, READY_POLL_MS))
    }
    return false
  }

  private async viewOf(runtime: PaseoDaemonRuntime): Promise<AaidDaemonView> {
    let localState: AaidDaemonView['localState']
    let error: string | undefined
    if (!runtime.pidRunning) {
      localState = 'stopped'
    } else if (runtime.pid?.listen === null || runtime.pid?.listen === undefined) {
      const age = runtime.pid === undefined ? Number.POSITIVE_INFINITY : Date.now() - Date.parse(runtime.pid.startedAt)
      localState = Number.isFinite(age) && age <= STARTING_GRACE_MS ? 'starting' : 'not_ready'
    } else {
      const reachable = await probeListenAddress(runtime.pid.listen)
      localState = reachable ? 'running' : 'unreachable'
      if (!reachable) error = `no socket answered at ${runtime.pid.listen}`
    }
    const facts = this.options.connection?.() ?? { transport: 'none' as const }
    const desktopManaged = runtime.pid?.desktopManaged === true
    const serverId = runtime.pid?.serverId
    const control = this.controlOf(localState, desktopManaged)
    return {
      home: runtime.home,
      pid: runtime.pid?.pid ?? null,
      startedAt: runtime.pid?.startedAt ?? null,
      listen: runtime.pid?.listen ?? null,
      ...(runtime.ownerEndpoint === undefined ? {} : { ownerEndpoint: runtime.ownerEndpoint }),
      ...(serverId === null || serverId === undefined ? {} : { serverId }),
      hostname: runtime.pid?.hostname ?? null,
      configuredListen: runtime.configuredListen,
      localState,
      desktopManaged,
      ...(facts.version === undefined ? {} : { version: facts.version }),
      logPath: runtime.logPath,
      transport: facts.transport,
      control,
      ...(error === undefined ? {} : { error }),
      ...(this.lastAction === undefined ? {} : { lastAction: this.lastAction }),
    }
  }

  private controlOf(localState: AaidDaemonView['localState'], desktopManaged: boolean): AaidDaemonView['control'] {
    if (!this.options.controlEnabled) return { canStart: false, canStop: false, canRestart: false, canReload: false, reason: 'disabled' }
    const running = localState === 'running'
    const ready = running || localState === 'unreachable'
    if (desktopManaged) return { canStart: false, canStop: false, canRestart: false, canReload: ready, ...(ready ? {} : { reason: 'not-ready' }) }
    if (!running) {
      return {
        canStart: localState === 'stopped',
        canStop: false,
        canRestart: false,
        canReload: false,
        ...(localState === 'stopped' ? {} : { reason: localState === 'starting' ? 'not-ready' : 'not-running' }),
      }
    }
    return { canStart: false, canStop: true, canRestart: true, canReload: true }
  }
}
