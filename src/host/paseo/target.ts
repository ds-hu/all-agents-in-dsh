/**
 * Daemon address normalization and local-credential lookup.
 *
 * Paseo accepts several address spellings and authenticates a same-machine
 * client with a token file instead of a password. The plugin must read that file
 * itself: `@getpaseo/server` owns the helper, and pulling the whole daemon
 * implementation into a UI plugin for a 20-line file read would be the wrong
 * dependency direction.
 *
 * The format below is Paseo's own (`packages/server/src/server/local-credential.ts`):
 * `<paseoHome>/local-credential` holds one newline-terminated token, and
 * `<paseoHome>/paseo.pid` records the address the daemon listens on. The token
 * rotates on every daemon start, so it is re-read on every connect attempt
 * rather than cached.
 *
 * @module all-agents-in-dsh/host/paseo/target
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DaemonTransport } from './daemon-controller.js'
import { readDaemonRuntime, resolvePaseoHomeDir } from './daemon-files.js'

/** Paseo home directory: explicit setting, then `$PASEO_HOME`, then `~/.paseo`. */
export function resolvePaseoHome(configured: string, env: NodeJS.ProcessEnv = process.env): string {
  return resolvePaseoHomeDir(configured, env)
}

/** One resolved way to reach a daemon, chosen before the socket is opened. */
export interface ResolvedDaemonAddress {
  /** Connection string `createHostClient` dials. */
  readonly target: string
  /** How the address reaches the daemon (panel fact; never a credential). */
  readonly transport: DaemonTransport
  /** Human label safe to log (never contains a token). */
  readonly label: string
  /** Private owner IPC endpoint when this resolution selected it. */
  readonly ownerEndpoint?: string
  /**
   * Pre-IPC local credential for a supervisor that publishes no owner
   * endpoint. New daemons refuse it; the client only sends it when set.
   */
  readonly legacyLocalCredential?: string
}

/**
 * Resolve the address the plugin should dial for one configured target.
 *
 * Resolution order:
 *
 * 1. An explicit socket target (`unix://`, `pipe://`, absolute path) is
 *    already an owner endpoint; dial it as given.
 * 2. A remote `ws(s)://` URL is a remote daemon; a local credential never
 *    applies and only the configured token may authenticate it.
 * 3. A loopback TCP endpoint whose pid file publishes an `ownerEndpoint`
 *    for the same listen address is upgraded to that private IPC socket —
 *    the password-free local path Paseo 0.22 recommends.
 * 4. Otherwise the TCP endpoint stays TCP. A pre-IPC supervisor's
 *    `local-credential` is attached only when the pid file agrees on the
 *    address, so a stale token can never mask a wrong address.
 *
 * @param input - configured daemon address.
 * @param paseoHome - resolved Paseo home.
 * @returns the dial string plus the facts the daemon panel reports.
 */
export async function resolveDaemonAddress(input: string, paseoHome: string): Promise<ResolvedDaemonAddress> {
  const normalized = normalizeDaemonTarget(input)
  if (isSocketTarget(normalized)) {
    return { target: normalized, transport: 'owner-ipc', label: 'owner ipc' }
  }
  if (isRemoteTarget(normalized)) {
    return { target: normalized, transport: 'remote', label: normalized }
  }
  const runtime = await readDaemonRuntime(paseoHome)
  const listen = runtime.pid?.listen ?? null
  if (runtime.pidRunning && runtime.ownerEndpoint !== undefined && isLoopbackEndpoint(normalized)) {
    if (listen !== null && sameEndpoint(appendPortWhenBare(normalized), listen)) {
      return {
        target: ownerEndpointTarget(runtime.ownerEndpoint),
        transport: 'owner-ipc',
        label: 'owner ipc',
        ownerEndpoint: runtime.ownerEndpoint,
      }
    }
  }
  const legacy = readLocalCredential(paseoHome, normalized)
  return {
    target: normalized,
    transport: 'tcp',
    label: normalized,
    ...(legacy === undefined ? {} : { legacyLocalCredential: legacy }),
  }
}

/** Turn one owner endpoint path into a connection string the client accepts. */
function ownerEndpointTarget(endpoint: string): string {
  if (endpoint.startsWith('\\\\.\\pipe\\')) return `pipe://${endpoint}`
  if (endpoint.startsWith('unix://') || endpoint.startsWith('pipe://')) return endpoint
  return `unix://${endpoint}`
}

function isSocketTarget(target: string): boolean {
  return target.startsWith('unix://') || target.startsWith('pipe://') || target.startsWith('\\\\.\\pipe\\') || target.startsWith('/')
}

function isRemoteTarget(target: string): boolean {
  return /^wss?:\/\//i.test(target) && !isLoopbackEndpoint(target)
}

function isLoopbackEndpoint(target: string): boolean {
  const host = target.replace(/^\w+:\/\//, '').replace(/^\[|\]$/g, '').split(':')[0]?.toLowerCase() ?? ''
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0:0:0:0:0:0:0:1'
}

function appendPortWhenBare(target: string): string {
  return /^\d+$/.test(target) ? `127.0.0.1:${target}` : target
}

function sameEndpoint(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const lowered = value.trim().toLowerCase().replace(/^\w+:\/\//, '')
    return lowered
      .replace(/^\[?::1\]?/, 'localhost')
      .replace(/^127\.0\.0\.1(?=:)/, 'localhost')
      .replace(/^\[::1\](?=:)/, 'localhost')
      .replace(/\/.*$/, '')
  }
  return normalize(left) === normalize(right)
}

/**
 * Normalize a user-entered daemon address to a Paseo host target.
 *
 * @param input - `host:port`, `ws://`/`http://` URL, bare port, Unix path, or
 *   `unix://`/`pipe://` target.
 * @returns the target string `createHostClient` expects.
 * @throws {Error} when the value names no address the client can open.
 */
export function normalizeDaemonTarget(input: string): string {
  const trimmed = input.trim()
  if (trimmed.length === 0) throw new Error('Paseo daemon address is empty')
  if (trimmed.startsWith('unix://') || trimmed.startsWith('pipe://')) return trimmed
  if (trimmed.startsWith('\\\\.\\pipe\\')) return trimmed
  if (trimmed.startsWith('/')) return `unix://${trimmed}`
  if (/^\d+$/.test(trimmed)) return `127.0.0.1:${trimmed}`
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const url = new URL(trimmed)
    if (url.protocol === 'unix:') return `unix://${url.pathname}`
    if (url.protocol === 'ws:' || url.protocol === 'http:') return `ws://${url.host}`
    // TLS must survive normalization: downgrading `wss:` to a bare authority
    // would make a remote daemon look like a plaintext local one.
    if (url.protocol === 'wss:' || url.protocol === 'https:') return `wss://${url.host}`
    throw new Error(`unsupported daemon address protocol: ${url.protocol}`)
  }
  if (!trimmed.includes(':')) throw new Error(`daemon address must include a port: ${trimmed}`)
  return trimmed
}

/**
 * Read the local credential that authorizes this machine's daemon.
 *
 * The token is only used when the pid file agrees that the daemon listens on
 * the address we are about to dial; a stale token for a different instance
 * would otherwise turn a clear "wrong address" into an authentication failure.
 *
 * @param paseoHome - resolved Paseo home.
 * @param target - normalized host target.
 * @returns the token, or `undefined` when this home has none for that address.
 */
export function readLocalCredential(paseoHome: string, target: string): string | undefined {
  try {
    const lock = JSON.parse(readFileSync(join(paseoHome, 'paseo.pid'), 'utf8')) as { listen?: unknown }
    if (typeof lock.listen !== 'string') return undefined
    if (normalizeComparable(lock.listen) !== normalizeComparable(target)) return undefined
    const token = readFileSync(join(paseoHome, 'local-credential'), 'utf8').trim()
    return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined
  } catch {
    return undefined
  }
}

/** Compare two addresses the way Paseo does: loopback spellings are the same host. */
function normalizeComparable(target: string): string {
  const lowered = target.trim().toLowerCase()
  if (lowered.startsWith('tcp://')) return lowered.slice('tcp://'.length).replace(/^\[?::1\]?/, 'localhost')
  const endpoint = lowered.startsWith('ws://') ? lowered.slice('ws://'.length) : lowered
  const withoutPath = endpoint.replace(/\/.*$/, '')
  const withoutQuery = withoutPath.replace(/\?.*$/, '')
  return withoutQuery
    .replace(/^127\.0\.0\.1(?=:)/, 'localhost')
    .replace(/^\[::1\](?=:)/, 'localhost')
}
