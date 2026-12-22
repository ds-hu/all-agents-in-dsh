/**
 * Read-only view of one machine's Paseo daemon runtime files.
 *
 * The plugin deliberately does **not** depend on `@getpaseo/server`: that
 * package owns the daemon implementation, and a UI plugin needs only four
 * small files under the Paseo home — `paseo.pid` (supervisor identity,
 * listen address, owner IPC endpoint), `worker-owner-endpoint.json` (the
 * pre-IPC-supervisor compatibility record), `config.json` (the address a
 * fresh start would use, and the log path), and the daemon log itself.
 * Re-implementing those parsers here keeps the runtime dependency graph
 * small and replaces an unverified "read the CLI status output" probe with
 * a cheap file read plus one socket connect.
 *
 * Format references:
 * `ref/paseo/packages/server/src/server/pid-lock.ts`,
 * `worker-owner-endpoint.ts`, `daemon-config-layout.ts`.
 *
 * @module all-agents-in-dsh/host/paseo/daemon-files
 */

import { readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir, uptime } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { DEFAULT_PASEO_HOME_DIRNAME } from '../../shared/ids.js'

/** Supervisor record stored in `paseo.pid`. */
export interface PaseoPidRecord {
  readonly pid: number
  readonly startedAt: string
  readonly hostname: string
  readonly uid: number
  readonly listen: string | null
  readonly ownerEndpoint?: string
  readonly serverId?: string | null
  readonly desktopManaged?: boolean
  readonly bootId?: string
}

/** Compatibility record a supervised 0.22 worker publishes for a pre-IPC supervisor. */
export interface PaseoWorkerOwnerRecord {
  readonly pid: number
  readonly supervisorPid: number
  readonly serverId: string
  readonly ownerEndpoint: string
  readonly startedAt: string
  readonly bootId?: string
}

/** Everything the daemon panel and target resolver read before dialling. */
export interface PaseoDaemonRuntime {
  /** Resolved Paseo home. */
  readonly home: string
  /** Parsed supervisor record, `undefined` when the file is absent or invalid. */
  readonly pid: PaseoPidRecord | undefined
  /** Whether the supervisor process named by the record still runs this boot. */
  readonly pidRunning: boolean
  /** Private owner IPC endpoint, from the pid file or the worker compatibility record. */
  readonly ownerEndpoint: string | undefined
  /** Where {@link ownerEndpoint} came from (for the panel and diagnostics). */
  readonly ownerEndpointSource: 'pid' | 'worker-record' | undefined
  /** Address a fresh `paseo daemon start` would bind (config.json, else the default). */
  readonly configuredListen: string
  /** Absolute daemon log path. */
  readonly logPath: string
  /** Whether `config.json` exists and parsed as an object. */
  readonly configReadable: boolean
}

/** Default loopback address Paseo binds when `config.json` says nothing. */
export const DEFAULT_DAEMON_LISTEN = '127.0.0.1:6767'

/** Default daemon log filename inside the Paseo home. */
const DEFAULT_LOG_FILENAME = 'daemon.log'

/** `os.uptime()` has second resolution; anything older than boot minus this is a prior boot. */
const BOOT_INSTANT_TOLERANCE_MS = 5_000

let cachedBootId: string | null | undefined

/**
 * Identity of the current Linux boot, `null` elsewhere.
 *
 * A wall-clock boot instant alone cannot invalidate a pid file after a VM
 * pause; the kernel's boot id can.
 */
function currentBootId(): string | null {
  if (cachedBootId === undefined) {
    try {
      cachedBootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null
    } catch {
      cachedBootId = null
    }
  }
  return cachedBootId
}

/** Whether a stamped record was written during the current boot. */
function writtenDuringThisBoot(stamp: { readonly startedAt: string; readonly bootId?: string }): boolean {
  const thisBoot = currentBootId()
  if (stamp.bootId !== undefined && stamp.bootId.length > 0 && thisBoot !== null) return stamp.bootId === thisBoot
  const stamped = Date.parse(stamp.startedAt)
  if (Number.isNaN(stamped)) return false
  return stamped >= Date.now() - uptime() * 1000 - BOOT_INSTANT_TOLERANCE_MS
}

/** Whether a PID names a live process this user may signal (EPERM means it exists). */
export function isProcessRunning(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Whether a parsed record names a process still running from the current boot. */
export function isStampedProcessRunning(stamp: {
  readonly pid: number
  readonly startedAt: string
  readonly bootId?: string
}): boolean {
  return writtenDuringThisBoot(stamp) && isProcessRunning(stamp.pid)
}

/**
 * Resolve the Paseo home: explicit setting, then `$PASEO_HOME`, then `~/.paseo`.
 *
 * @param configured - value of the deployment setting (may be empty).
 * @param env - process environment (injectable for tests).
 * @returns an absolute path without a trailing separator.
 */
export function resolvePaseoHomeDir(configured: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = configured.trim()
  if (explicit.length > 0) return resolve(explicit)
  const fromEnv = env['PASEO_HOME']?.trim()
  if (fromEnv !== undefined && fromEnv.length > 0) return resolve(fromEnv)
  return join(homedir(), DEFAULT_PASEO_HOME_DIRNAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Parse `paseo.pid`; tolerates a partially written or foreign file. */
function parsePidRecord(raw: unknown): PaseoPidRecord | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw['pid'] !== 'number' || !Number.isSafeInteger(raw['pid']) || raw['pid'] <= 0) return undefined
  if (typeof raw['startedAt'] !== 'string' || typeof raw['hostname'] !== 'string') return undefined
  if (typeof raw['uid'] !== 'number' || !Number.isFinite(raw['uid'])) return undefined
  if (raw['listen'] !== null && typeof raw['listen'] !== 'string') return undefined
  const ownerEndpoint = optionalString(raw['ownerEndpoint'])
  const bootId = optionalString(raw['bootId'])
  return {
    pid: raw['pid'],
    startedAt: raw['startedAt'],
    hostname: raw['hostname'],
    uid: raw['uid'],
    listen: raw['listen'] as string | null,
    ...(ownerEndpoint === undefined ? {} : { ownerEndpoint }),
    ...(raw['serverId'] === null || typeof raw['serverId'] === 'string' ? { serverId: raw['serverId'] as string | null } : {}),
    ...(typeof raw['desktopManaged'] === 'boolean' ? { desktopManaged: raw['desktopManaged'] } : {}),
    ...(bootId === undefined ? {} : { bootId }),
  }
}

/** Parse `worker-owner-endpoint.json`; absent fields mean a foreign record. */
function parseWorkerRecord(raw: unknown): PaseoWorkerOwnerRecord | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw['pid'] !== 'number' || typeof raw['supervisorPid'] !== 'number') return undefined
  if (typeof raw['serverId'] !== 'string' || typeof raw['ownerEndpoint'] !== 'string') return undefined
  if (typeof raw['startedAt'] !== 'string') return undefined
  const bootId = optionalString(raw['bootId'])
  return {
    pid: raw['pid'],
    supervisorPid: raw['supervisorPid'],
    serverId: raw['serverId'],
    ownerEndpoint: raw['ownerEndpoint'],
    startedAt: raw['startedAt'],
    ...(bootId === undefined ? {} : { bootId }),
  }
}

function safeRead(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

/** The first address of a comma-separated Paseo listen string. */
function mainListenAddress(listen: string): string {
  return listen.split(',', 1)[0]?.trim() ?? listen
}

/**
 * Read the daemon runtime files of one home.
 *
 * Every failure degrades to "no fact" rather than throwing: a missing home
 * is simply a stopped daemon, and a foreign record is ignored exactly as the
 * daemon's own readers do.
 *
 * @param home - resolved Paseo home.
 * @returns the facts the panel and the target resolver need.
 */
export async function readDaemonRuntime(home: string): Promise<PaseoDaemonRuntime> {
  const pidText = safeRead(join(home, 'paseo.pid'))
  const pid = parsePidRecord(parseJson(pidText))
  const pidRunning = pid !== undefined && isStampedProcessRunning(pid)
  const config = parseJson(safeRead(join(home, 'config.json')))
  const configRecord = isRecord(config) ? config : undefined
  const daemon = configRecord?.['daemon']
  const listenValue = isRecord(daemon) ? daemon['listen'] : undefined
  const configuredListen = typeof listenValue === 'string' && listenValue.trim().length > 0
    ? mainListenAddress(listenValue)
    : DEFAULT_DAEMON_LISTEN
  const log = configRecord?.['log']
  const file = isRecord(log) ? log['file'] : undefined
  const configuredLog = isRecord(file) ? optionalString(file['path']) : undefined
  const logPath = configuredLog === undefined
    ? join(home, DEFAULT_LOG_FILENAME)
    : isAbsolute(configuredLog) ? configuredLog : resolve(home, configuredLog)

  let ownerEndpoint = pid?.ownerEndpoint
  let ownerEndpointSource: PaseoDaemonRuntime['ownerEndpointSource'] = ownerEndpoint === undefined ? undefined : 'pid'
  if (ownerEndpoint === undefined && pidRunning && pid !== undefined && pid.listen !== null && pid.serverId !== undefined && pid.serverId !== null) {
    const worker = parseWorkerRecord(parseJson(safeRead(join(home, 'worker-owner-endpoint.json'))))
    if (
      worker !== undefined
      && worker.supervisorPid === pid.pid
      && worker.serverId === pid.serverId
      && isStampedProcessRunning(worker)
    ) {
      ownerEndpoint = worker.ownerEndpoint
      ownerEndpointSource = 'worker-record'
    }
  }

  return {
    home,
    pid,
    pidRunning,
    ownerEndpoint,
    ownerEndpointSource,
    configuredListen,
    logPath,
    configReadable: configRecord !== undefined,
  }
}

/**
 * Read the tail of the daemon log.
 *
 * The file is read as a bounded byte window and split into lines, so a
 * multi-gigabyte log never enters memory whole.
 *
 * @param logPath - absolute log path from {@link readDaemonRuntime}.
 * @param limit - maximum lines to return (1–2000).
 * @returns redacted tail lines, oldest first; an empty list when unreadable.
 */
export async function tailDaemonLog(logPath: string, limit: number): Promise<readonly string[]> {
  const maxLines = Math.min(2000, Math.max(1, Math.floor(limit)))
  const maxBytes = 512 * 1024
  let content: string
  try {
    const handle = await open(logPath, 'r')
    try {
      const { size } = await handle.stat()
      const length = Math.min(size, maxBytes)
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, Math.max(0, size - length))
      content = buffer.toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    return []
  }
  const lines = content.split(/\r?\n/)
  // A bounded window may start mid-line; drop the partial first line unless we read from 0.
  const start = lines.length > 0 && !content.startsWith('\n') ? 1 : 0
  const tail = lines.slice(start).filter(line => line.length > 0)
  return tail.slice(-maxLines).map(redactSecrets)
}

/**
 * Redact credential-bearing values from one log line.
 *
 * Daemon logs may echo a pairing URL or an environment value; the GUI only
 * ever displays the redacted form.
 *
 * @param line - raw log line.
 * @returns the line with tokens, passwords, and pairing secrets masked.
 */
export function redactSecrets(line: string): string {
  return line
    .replace(/((?:password|token|secret|authorization|api[_-]?key)\s*[=:]\s*)([^\s,;"']+)/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1***')
    .replace(/([?&](?:password|token|key|secret)=)[^&\s]+/gi, '$1***')
    .replace(/(relay:\/\/[^\s?#]+#connect=)[^\s]+/gi, '$1***')
    .replace(/\blocal-credential:?\s+[A-Za-z0-9_-]{43}\b/g, 'local-credential: ***')
}
