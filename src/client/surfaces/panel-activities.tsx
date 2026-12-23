/**
 * Session-panel activities owned by AAID:
 *
 * * `aaid-background` (order 310, beside native `background-jobs` at 300):
 *   replaces the retired composer-dock `BackgroundPill`. DSH's `ActivitySection`
 *   provides the live elapsed timer, relative end time, hover details, and
 *   two-press `onStop` confirmation.
 * * `aaid-subagents` (order 210, beside native `subagents` at 200):
 *   shows only provider sub-agent rows NOT already mirrored into DSH's native
 *   `subagentCatalog` projection (mirrored children belong to
 *   `dsh-client-ui-subagent`), and wires the `detach` / `archive` / `unarchive`
 *   RPCs through `conversation.session.panel.activity.item.actions`.
 *
 * Every observer checks `agentPreset === 'aaid'` strictly before touching
 * `hub.get()`, so native Sessions never open `/api/aaid` traffic.
 *
 * @module all-agents-in-dsh/client/surfaces/panel-activities
 */

import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { AaidBackgroundItemView, AaidSubagentRowView } from '../../shared/protocol.js'
import type { SlotComponent, SlotRegisterOptions } from '../slots.js'
import type { AaidSessionStoreHub } from '../store/hub.js'
import type { AaidSessionStore } from '../store/session.js'
import {
  IconAgentsOutlineRegular,
  IconArchiveOutlineRegular,
  IconRightUpOutlineRegular,
  IconTerminalOutlineRegular,
  IconUnarchiveOutlineRegular,
  Tooltip,
} from '../ui/dsh-ui.js'
import { NS } from '../ui/locales.js'
import {
  backgroundActivityItems,
  catalogKeyOf,
  isAaidPresetRow,
  readNativeCatalogIds,
  subagentActivityItems,
  type ActivityTranslate,
  type PanelActivityItem,
  type SessionsListLikeSnapshot,
} from './panel-activities-logic.js'

/** Activity id for Paseo background work items. */
export const AAID_BACKGROUND_ACTIVITY_ID = 'aaid-background'
/** Activity id for unmirrored provider sub-agent rows. */
export const AAID_SUBAGENT_ACTIVITY_ID = 'aaid-subagents'

const EMPTY_ITEMS: readonly PanelActivityItem[] = []
const noSubscribe = (): (() => void) => () => undefined

/** Narrow `sessions.list` shape read from the browser context. */
interface SessionsServiceLike {
  readonly list?: {
    getSnapshot?: () => SessionsListLikeSnapshot | undefined
    subscribe?: (listener: () => void) => () => void
  }
}

/** Narrow `sessionPanelActivities` registry face. */
interface SessionPanelActivitiesLike {
  register(activity: {
    id: string
    order: number
    title: () => string
    observe: (sessionId: string) => {
      getSnapshot: () => readonly PanelActivityItem[]
      subscribe: (listener: () => void) => () => void
    }
  }): () => void
}

/** Narrow `slots` face used to register icons and row actions. */
interface SlotsLike {
  inject(key: string, callback: () => (() => void) | Iterable<() => void>): () => void
  register(options: SlotRegisterOptions, component: SlotComponent): () => void
}

/** Native child address passed to `uiWorkspace.openSession`. */
export interface SubagentAddressLike {
  readonly parentSessionId: string
  readonly childSessionId: string
  readonly mode: 'one-shot' | 'continuable'
}

/** Dependencies required to mount AAID's session-panel activities. */
export interface RegisterPanelActivitiesDeps {
  readonly ctx: Context
  readonly slots: SlotsLike
  readonly hub: AaidSessionStoreHub
  readonly t: ActivityTranslate
  readonly openChild: (target: SubagentAddressLike | string) => void
}

function BackgroundActivityIcon(): ReactNode {
  return <IconTerminalOutlineRegular size={16} />
}

function SubagentActivityIcon(): ReactNode {
  return <IconAgentsOutlineRegular size={16} />
}

interface SubagentRowActionsProps {
  readonly itemId: string
  readonly store?: AaidSessionStore
  readonly t?: ActivityTranslate
}

/**
 * Row-end controls for unmirrored provider sub-agents: archive/restore and
 * detach. Uses native `Tooltip` and real `<button>` elements matching
 * `dsh-client-ui-subagent/src/client/SubagentRowActions.tsx`.
 */
function AaidSubagentRowActions({ itemId, store, t }: SubagentRowActionsProps): ReactNode {
  const [busy, setBusy] = useState(false)
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => store?.getSnapshot(),
    () => undefined,
  )
  if (store === undefined || t === undefined) return null
  const row = snapshot?.subagents.find(candidate => candidate.id === itemId)
  if (row === undefined) return null

  const run = (task: () => Promise<unknown>): void => {
    if (busy) return
    setBusy(true)
    void task().then(() => undefined, () => undefined).finally(() => { setBusy(false) })
  }
  const archived = row.archived === true
  const archiveLabel = archived ? t('subagent.unarchive') : t('subagent.archive')
  const detachLabel = t('subagent.detach')

  return (
    <span className="aaid-activity-actions" data-aaid-subagent-actions={itemId}>
      <Tooltip label={archiveLabel} delayMs={500} side="bottom" align="end" portal disabled={busy}>
        <button
          type="button"
          className="aaid-activity-action"
          aria-label={archiveLabel}
          title={busy ? archiveLabel : undefined}
          disabled={busy}
          data-aaid-subagent-action={archived ? 'unarchive' : 'archive'}
          onClick={() => { run(() => archived ? store.subagentUnarchive(row.id) : store.subagentArchive(row.id)) }}
        >
          {archived ? <IconUnarchiveOutlineRegular size={14} /> : <IconArchiveOutlineRegular size={14} />}
        </button>
      </Tooltip>
      <Tooltip label={detachLabel} delayMs={500} side="bottom" align="end" portal disabled={busy}>
        <button
          type="button"
          className="aaid-activity-action"
          aria-label={detachLabel}
          title={busy ? detachLabel : undefined}
          disabled={busy}
          data-aaid-subagent-action="detach"
          onClick={() => { run(() => store.subagentDetach(row.id)) }}
        >
          <IconRightUpOutlineRegular size={14} />
        </button>
      </Tooltip>
    </span>
  )
}

/**
 * Register `aaid-background` and deduplicated `aaid-subagents` activities,
 * plus their keyed panel icons and subagent row controls. Returns disposers
 * owned by the caller's gated mount cycle.
 */
export function registerAaidPanelActivities(deps: RegisterPanelActivitiesDeps): Array<() => void> {
  const { ctx, slots, hub, t, openChild } = deps
  const disposers: Array<() => void> = []

  const readSessionsList = (): SessionsListLikeSnapshot | undefined => {
    try {
      const sessions = ctx.get('sessions') as SessionsServiceLike | undefined
      return sessions?.list?.getSnapshot?.()
    } catch {
      return undefined
    }
  }

  const subscribeSessionsList = (listener: () => void): (() => void) => {
    try {
      const sessions = ctx.get('sessions') as SessionsServiceLike | undefined
      return sessions?.list?.subscribe?.(listener) ?? (() => undefined)
    } catch {
      return () => undefined
    }
  }

  const isAaidSessionId = (sessionId: string): boolean => {
    return isAaidPresetRow(readSessionsList()?.byId?.[sessionId])
  }

  const localeRevision = (): number => {
    try {
      const locale = ctx.get('locale') as { getSnapshot?: () => { revision?: number } } | undefined
      return typeof locale?.getSnapshot?.()?.revision === 'number' ? (locale.getSnapshot?.()?.revision ?? -1) : -1
    } catch {
      return -1
    }
  }

  const subscribeLocale = (listener: () => void): (() => void) => {
    try {
      const locale = ctx.get('locale') as { subscribe?: (cb: () => void) => () => void } | undefined
      return locale?.subscribe?.(listener) ?? (() => undefined)
    } catch {
      return () => undefined
    }
  }

  disposers.push(ctx.effect(
    () => slots.inject('conversation.session.panel.activity.icon', () => [
      slots.register({ name: 'conversation.session.panel.activity.icon', key: AAID_BACKGROUND_ACTIVITY_ID }, BackgroundActivityIcon as unknown as SlotComponent),
      slots.register({ name: 'conversation.session.panel.activity.icon', key: AAID_SUBAGENT_ACTIVITY_ID }, SubagentActivityIcon as unknown as SlotComponent),
    ]),
    'all-agents-in-dsh: activity icons',
  ))

  disposers.push(ctx.effect(
    () => slots.inject('conversation.session.panel.activity.item.actions', () => slots.register({
      name: 'conversation.session.panel.activity.item.actions',
      key: AAID_SUBAGENT_ACTIVITY_ID,
      locale: NS,
      inject: (sessionId: string) => isAaidSessionId(sessionId) ? { store: hub.get(sessionId), t } : {},
    }, AaidSubagentRowActions as unknown as SlotComponent)),
    'all-agents-in-dsh: subagent row actions',
  ))

  ctx.inject(['sessionPanelActivities'], (panelScope) => {
    const activities = (panelScope as unknown as { sessionPanelActivities: SessionPanelActivitiesLike }).sessionPanelActivities

    disposers.push(panelScope.effect(() => activities.register({
      id: AAID_BACKGROUND_ACTIVITY_ID,
      order: 310,
      title: () => t('composer.background'),
      observe: (sessionId: string) => {
        if (!isAaidSessionId(sessionId)) {
          return { getSnapshot: () => EMPTY_ITEMS, subscribe: noSubscribe }
        }
        const store = hub.get(sessionId)
        const stopHandlers = new Map<string, () => Promise<boolean>>()
        const stopHandler = (itemId: string): () => Promise<boolean> => {
          let handler = stopHandlers.get(itemId)
          if (handler === undefined) {
            handler = async () => (await store.backgroundStop(itemId)).ok
            stopHandlers.set(itemId, handler)
          }
          return handler
        }
        let cachedRows: readonly AaidBackgroundItemView[] | undefined
        let cachedRevision = -1
        let cached: readonly PanelActivityItem[] = EMPTY_ITEMS
        return {
          getSnapshot: () => {
            try {
              const rows = store.getSnapshot().background
              const revision = localeRevision()
              if (rows !== cachedRows || revision !== cachedRevision) {
                cachedRows = rows
                cachedRevision = revision
                cached = rows.length === 0
                  ? EMPTY_ITEMS
                  : backgroundActivityItems(rows, { stopHandler, statusFallback: t('tool.running') })
              }
            } catch {
              // Keep the last valid snapshot; never throw into the host panel effect.
            }
            return cached
          },
          subscribe: (listener) => {
            const offs = [store.subscribe(listener), subscribeLocale(listener)]
            return () => { for (const off of offs) off() }
          },
        }
      },
    }), 'all-agents-in-dsh: background activity'))

    disposers.push(panelScope.effect(() => activities.register({
      id: AAID_SUBAGENT_ACTIVITY_ID,
      order: 210,
      title: () => t('subagent.title'),
      observe: (sessionId: string) => {
        if (!isAaidSessionId(sessionId)) {
          return { getSnapshot: () => EMPTY_ITEMS, subscribe: noSubscribe }
        }
        const store = hub.get(sessionId)
        const clickHandlers = new Map<string, { readonly kind: 'goto'; readonly onClick: () => void }>()
        const openActionFor = (row: AaidSubagentRowView): { readonly kind: 'goto'; readonly onClick: () => void } | undefined => {
          const childSessionId = row.childSessionId
          if (childSessionId === undefined) return undefined
          const mode = row.mode === 'continuable' ? 'continuable' : 'one-shot'
          const key = `${childSessionId}:${mode}`
          let action = clickHandlers.get(key)
          if (action === undefined) {
            action = { kind: 'goto', onClick: () => { openChild({ parentSessionId: sessionId, childSessionId, mode }) } }
            clickHandlers.set(key, action)
          }
          return action
        }
        let cachedRows: readonly AaidSubagentRowView[] | undefined
        let cachedCatalogKey = ''
        let cachedRevision = -1
        let cached: readonly PanelActivityItem[] = EMPTY_ITEMS
        return {
          getSnapshot: () => {
            try {
              const rows = store.getSnapshot().subagents
              const nativeCatalogIds = readNativeCatalogIds(readSessionsList(), sessionId)
              const nativeKey = catalogKeyOf(nativeCatalogIds)
              const revision = localeRevision()
              if (rows !== cachedRows || nativeKey !== cachedCatalogKey || revision !== cachedRevision) {
                cachedRows = rows
                cachedCatalogKey = nativeKey
                cachedRevision = revision
                cached = rows.length === 0
                  ? EMPTY_ITEMS
                  : subagentActivityItems(rows, { nativeCatalogIds, openActionFor })
              }
            } catch {
              // Keep the last valid snapshot; never throw into the host panel effect.
            }
            return cached
          },
          subscribe: (listener) => {
            const offs = [
              store.subscribe(listener),
              subscribeSessionsList(listener),
              subscribeLocale(listener),
            ]
            return () => { for (const off of offs) off() }
          },
        }
      },
    }), 'all-agents-in-dsh: subagent activity'))
  })

  return disposers
}
