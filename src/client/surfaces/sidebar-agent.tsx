/**
 * Leading marker for a Session row that runs the AAID preset.
 *
 * Root-scoped list seat: the workspace renders it for every Session row, so
 * the component itself must stand down for native rows. It reads the rc.5
 * session-list snapshot by id (never "some AAID session exists") and renders
 * only for `agentPreset === 'aaid'`. No transport is opened here: a sidebar
 * marker must not turn a native Session into an AAID network consumer.
 *
 * @module all-agents-in-dsh/client/surfaces/sidebar-agent
 */

import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { rowAgentPreset, type SessionsSnapshot } from '../verdict.js'
import { BotIcon } from '../ui/icons.js'
import type { AaidT } from './settings-types.js'

/** Structural session-list observable; a missing service stands down. */
interface SessionsLike {
  readonly list?: {
    subscribe(listener: () => void): () => void
    getSnapshot(): SessionsSnapshot | undefined
  }
}

/** Props injected into the sidebar row seat. */
export interface SidebarAgentProps {
  /** Owner prop supplied by the workspace for this row. */
  readonly sessionId?: string
  readonly sessions?: SessionsLike
  readonly t?: AaidT
}

/** No-op subscription for a host that does not expose `sessions`. */
const noSubscribe = (): (() => void) => () => undefined

/**
 * Render the AAID marker for one row, or nothing for a native row.
 * @param props - owner session id + session-list service + translator.
 * @returns marker element or `null`.
 */
export function SidebarAgent({ sessionId, sessions, t }: SidebarAgentProps): ReactNode {
  const list = sessions?.list
  const snapshot = useSyncExternalStore(
    list?.subscribe ?? noSubscribe,
    () => list?.getSnapshot(),
    () => undefined,
  )
  const isAaid = sessionId !== undefined && rowAgentPreset(snapshot?.byId?.[sessionId]) === 'aaid'
  if (!isAaid) return null
  const label = t?.('sidebar.agent') ?? 'External agent session'
  return (
    <span
      className="aaid-sidebar-agent"
      data-aaid-sidebar-agent
      data-aaid-sidebar-preset="aaid"
      role="img"
      aria-label={label}
      title={label}
    >
      <BotIcon width={14} height={14} aria-hidden />
    </span>
  )
}
