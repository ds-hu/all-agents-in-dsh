/**
 * Wire the "same agent and model as last time" rule into the browser context.
 *
 * The rule itself lives in `shared/inherit-selection.ts` (it is pure and unit
 * tested); this module only supplies what a browser has: the client services and
 * `localStorage`, plus the optional-dependency handling that keeps the rest of the
 * browser half working on a DSH build without the model-selection plugin.
 *
 * @module all-agents-in-dsh/client/inherit-selection
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  watchInheritance,
  type DirectoriesLike,
  type SelectionStorage,
  type SessionsLike,
} from '../shared/inherit-selection.js'

/**
 * `localStorage` if the browser exposes a writable one.
 *
 * A blocked storage (private mode, quota, hardened settings) must only cost the
 * inheritance, never the badge or the settings page.
 *
 * @returns storage, or `undefined`.
 */
export function browserStorage(): SelectionStorage | undefined {
  try {
    const candidate = (globalThis as { localStorage?: SelectionStorage }).localStorage
    if (candidate === undefined) return undefined
    const probe = 'all-agents-in-dsh:probe'
    candidate.setItem(probe, '1')
    candidate.getItem(probe)
    return candidate
  } catch {
    return undefined
  }
}

/**
 * Mount the inheritance rule when the model-selection services exist.
 *
 * @param ctx - client root context.
 * @param log - diagnostics sink.
 * @returns a disposer, or `undefined` when the services are absent.
 */
export function mountInheritance(
  ctx: Context,
  log: (level: 'info' | 'warn', message: string) => void,
): (() => void) | undefined {
  const storage = browserStorage()
  let dispose: (() => void) | undefined
  ctx.inject(['sessions', 'modelDirectories'], (scope) => {
    const services = scope as unknown as { sessions: SessionsLike; modelDirectories: DirectoriesLike }
    dispose = watchInheritance({
      sessions: services.sessions,
      directories: services.modelDirectories,
      storage,
      onError: (message) => { log('warn', message) },
    })
    log('info', 'model selection is inherited by new AAID conversations')
  })
  return () => { dispose?.() }
}
