/**
 * The plugin's own small durable state.
 *
 * Deliberately *not* configuration: `Config` owns everything a profile patch
 * may set, and the settings page writes it through DSH's configuration editor.
 * This file is the plugin's working memory — the last catalog the daemon
 * reported (so a Host start with the daemon down still lists the agent's models)
 * and nothing a user would look for in a patch.
 *
 * Writes are atomic (temp file + rename) and tolerant: a corrupt file is
 * replaced, never fatal, because losing a cache must not take the plugin down.
 *
 * @module all-agents-in-dsh/host/state
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { STATE_DIRNAME } from '../shared/ids.js'
import type { AaidModelView, AaidModeView } from '../shared/api.js'
import type { AaidAgentBinding } from '../shared/events.js'
import type { DiagnosticLog } from './log.js'

/** Bumped when the file's shape changes incompatibly. */
const STATE_VERSION = 1

/** One agent's last-known catalog. */
export interface CachedAgentCatalog {
  readonly label?: string
  readonly description?: string
  readonly docsUrl?: string
  readonly models: readonly AaidModelView[]
  readonly modes: readonly AaidModeView[]
  readonly defaultModeId?: string | null
  readonly savedAt: number
}

/** One Session's recorded external agent, with the time it was last confirmed. */
export interface PersistedBinding extends AaidAgentBinding {
  readonly updatedAt: number
}

/** The on-disk document. */
export interface AaidStateFile {
  readonly version: number
  readonly catalog: Readonly<Record<string, CachedAgentCatalog>>
  /**
   * Which external agent each DSH Session opened.
   *
   * The Host's authority for "this Session already has an agent". It lives here
   * rather than in the Session log because the adapter needs the answer on the
   * first step of a resumed Session, before any log read would be legal, and
   * because losing it must never make a step fail — only open a new agent.
   */
  readonly bindings: Readonly<Record<string, PersistedBinding>>
}

/** Cap on remembered bindings; the oldest are dropped first. */
export const MAX_BINDINGS = 500

/** An empty document. */
export function emptyState(): AaidStateFile {
  return { version: STATE_VERSION, catalog: {}, bindings: {} }
}

/** Absolute path of the state file, or `undefined` when no DSH home is resolvable. */
export function stateFilePath(): string | undefined {
  try {
    return join(dshHomePath(STATE_DIRNAME), 'state.json')
  } catch {
    return undefined
  }
}

/**
 * Read the state document.
 *
 * @param log - diagnostics sink for an unreadable file.
 * @param path - explicit path, for tests.
 * @returns the document; an empty one when absent or unreadable.
 */
export async function readState(log: DiagnosticLog, path = stateFilePath()): Promise<AaidStateFile> {
  if (path === undefined) return emptyState()
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return emptyState()
    const version = (parsed as { version?: unknown }).version
    if (version !== STATE_VERSION) return emptyState()
    const catalog = (parsed as { catalog?: unknown }).catalog
    const bindings = (parsed as { bindings?: unknown }).bindings
    return {
      version: STATE_VERSION,
      catalog: typeof catalog === 'object' && catalog !== null ? catalog as Record<string, CachedAgentCatalog> : {},
      bindings: typeof bindings === 'object' && bindings !== null ? bindings as Record<string, PersistedBinding> : {},
    }
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code !== 'ENOENT') log.add('warn', `aaid: state file unreadable, starting empty: ${String(error)}`)
    return emptyState()
  }
}

/**
 * Replace the state document atomically.
 *
 * @param state - document to write.
 * @param log - diagnostics sink for a failed write.
 * @param path - explicit path, for tests.
 */
/** Monotone counter that keeps concurrent temporary files apart. */
let writeSequence = 0

/**
 * @returns the next temporary-file ordinal.
 */
function nextWriteSequence(): number {
  writeSequence += 1
  return writeSequence
}

export async function writeState(state: AaidStateFile, log: DiagnosticLog, path = stateFilePath()): Promise<void> {
  if (path === undefined) return
  // Unique per call, not just per process: the catalog persists on every push
  // while Session bindings persist on their own schedule, and two writers sharing
  // `${pid}.tmp` made the loser's rename fail with ENOENT after the winner moved
  // the file away.
  const temporary = `${path}.${process.pid}.${nextWriteSequence()}.tmp`
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
  } catch (error) {
    log.add('warn', `aaid: state file write failed: ${String(error)}`)
  }
}
