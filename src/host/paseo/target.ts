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
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Paseo home directory: explicit setting, then `$PASEO_HOME`, then `~/.paseo`. */
export function resolvePaseoHome(configured: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = configured.trim()
  if (explicit.length > 0) return explicit
  const fromEnv = env['PASEO_HOME']?.trim()
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  return join(homedir(), '.paseo')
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
    if (url.protocol === 'ws:' || url.protocol === 'wss:' || url.protocol === 'http:' || url.protocol === 'https:') {
      return url.host
    }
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
