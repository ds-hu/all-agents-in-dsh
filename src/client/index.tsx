/**
 * Browser half of All Agents in DSH (the rewrite's cutover entry).
 *
 * One Cordis client plugin, invisible on native sessions and complete on
 * AAID sessions (CLIENT-PLAN). The gate follows the STAGED session
 * (`./gate.ts` -> `./verdict.ts`): every AAID-only registration below is
 * installed while the staged verdict is AAID and disposed the moment it is
 * not, so a native conversation always falls through to the shipped
 * occupants -- no AAID text, no empty cells, no `/api/aaid/*` traffic.
 *
 * Wiring owned here:
 *
 * * the `aaid` locale dictionaries + the single UI stylesheet, each in both
 *   directions through `ctx.effect`;
 * * one {@link AaidClientTransport} over `ctx.connection`, one
 *   {@link AaidGlobalStore} started for the plugin's lifetime, and one
 *   {@link AaidSessionStoreHub} handing out per-Session stores;
 * * the seat gate (`conversation.input.model` / `.permission` empty claims)
 *   and the slash isolation, both synced on every gate evaluation;
 * * the session-scoped surfaces (composer, mode, meter, badge, rewind,
 *   fork, queue/background, subagent activity, tool cards), all registered
 *   through the slots facade inside `ctx.effect`, with `inject(sessionId)`
 *   handing each its store;
 * * the root-scoped settings section (`settings.section`) and native plugin
 *   bundle configuration page (`plugins.bundle.config`), not gated.
 *
 * @module all-agents-in-dsh/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { useEffect, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { stagedVerdictSource } from './gate.js'
import { installSeatGate, type SeatEntry, type SeatSlots } from './isolation/model-seat.js'
import { installSlashIsolation, type SlashIsolation, type SlashTriggers } from './isolation/slash.js'
import { slotsOf, type SlotComponent, type SlotRegisterOptions } from './slots.js'
import { AaidGlobalStore, type AaidCatalogView } from './store/global.js'
import { AaidSessionStoreHub } from './store/hub.js'
import { AaidClientTransport, type AaidClientConnection } from './store/transport.js'
import { BackgroundPill } from './surfaces/background.js'
import { ComposerControls } from './surfaces/composer-controls.js'
import { ContextMeter } from './surfaces/context-meter.js'
import { ModeControls } from './surfaces/mode-controls.js'
import { QueueDock } from './surfaces/queue-dock.js'
import { InteractionCard } from './surfaces/interaction-card.js'
import { ForkButton, RewindMenu, type RewindMode } from './surfaces/rewind.js'
import { SessionBadge } from './surfaces/session-badge.js'
import { RewindNotice } from './surfaces/rewind-notice.js'
import { SettingsBundlePage, SettingsEntry } from './surfaces/settings-entry.js'
import { IconLayersOutlineRegular } from './ui/dsh-ui.js'
import { SidebarAgent } from './surfaces/sidebar-agent.js'
import { AAID_TOOL_VIEWS } from './tools/index.js'
import { NS, en, zh, type AaidKey } from './ui/locales.js'
import { injectAaidStyles } from './ui/styles.js'
import type { StagedVerdict } from './verdict.js'
import type { AaidRpcValue, AaidSessionView } from '../shared/protocol.js'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy owned by the All-Agents-in-DSH browser half. */
    aaid: AaidKey
  }
}

/** Cordis plugin name of the browser half. */
export const name = 'all-agents-in-dsh/client'

/**
 * Browser services this half needs.
 *
 * `slots`/`locale` are hard requirements (no surfaces without them);
 * `connection` backs the transport; `sessions`/`uiSession` feed the staged
 * verdict gate. `inputTriggers` is optional-by-probe: slash isolation is
 * installed only when the service exists and never blocks the rest.
 */
export const inject = ['slots', 'locale', 'connection', 'sessions', 'uiSession']

/** Event dispatched when a subagent row asks to open its child Session. */
const OPEN_SESSION_EVENT = 'aaid:open-session'

/** Namespace translator shape the surfaces consume. */
type SurfaceT = (key: string, params?: Readonly<Record<string, string | number>>) => string

/** The `inputTriggers` face slash isolation needs, when the host exposes it. */
function slashTriggersOf(ctx: Context): SlashTriggers | undefined {
  try {
    const service = ctx.get('inputTriggers') as SlashTriggers | undefined
    if (service === undefined || typeof service.registerSource !== 'function') return undefined
    return service
  } catch {
    return undefined
  }
}

/**
 * The latest completed-turn boundary a header action may name, read off the
 * session view. The host projects completed-turn boundaries oldest first;
 * the last one is the rewind/fork target. The legacy `turn` field is kept as
 * a tolerant fallback. Callers hide rewind/fork rather than guessing a turn
 * the daemon would refuse when neither source yields a valid turn.
 */
function latestTurnOf(view: AaidSessionView): number | undefined {
  const boundaries = view.turnBoundaries
  if (Array.isArray(boundaries)) {
    const turn = boundaries[boundaries.length - 1]?.dshTurn
    if (typeof turn === 'number' && Number.isInteger(turn) && turn >= 1) return turn
  }
  const legacy = (view as unknown as { readonly turn?: unknown }).turn
  return typeof legacy === 'number' && Number.isInteger(legacy) && legacy >= 1 ? legacy : undefined
}

/**
 * Register this bundle's browser surfaces.
 *
 * @param ctx - client root context.
 */
/** The settings navigation glyph: DSH's own layers product icon. */
function AaidSettingsIcon({ size }: { readonly size: number }): ReactNode {
  return <IconLayersOutlineRegular size={size} />
}

export function apply(ctx: Context): void {
  ctx.effect(() => injectAaidStyles(), 'all-agents-in-dsh: ui styles')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'all-agents-in-dsh: dictionaries')

  // Fallback `t` for inject faces: the slot kit's bound `aaid` translator.
  // The kit also seats `t` on props at render; this keeps inject-only
  // consumers (and wrappers reading props defensively) resolving the same way.
  const boundT = ctx.locale.bind(NS) as unknown as SurfaceT
  const fallbackT: SurfaceT = (key, params) => boundT(key, params)

  const connection = ctx.get('connection') as unknown as AaidClientConnection | undefined
  if (connection === undefined || typeof connection.rpc?.call !== 'function') {
    // No transport, no stores: stand down quietly instead of mounting
    // surfaces against a dead read model.
    return
  }
  const transport = new AaidClientTransport({ connection })
  const global = new AaidGlobalStore(transport)
  const hub = new AaidSessionStoreHub(transport)
  // The global store is demand-driven: AAID staging and the settings section
  // retain it; a native Session leaves `/api/aaid` untouched.
  ctx.effect(
    () => () => {
      global.stop()
      hub.disposeAll()
    },
    'all-agents-in-dsh: stores',
  )

  const slots = slotsOf(ctx)
  if (slots === undefined) return

  // The slots facade types `register` structurally (no `entriesOfSlot`);
  // the seat gate verifies its winner through it, so hand over the real
  // registry face the gate probes when the host exposes it.
  const rawSlots = ctx.get('slots') as unknown as Record<string, unknown> | undefined
  const seatSlots: SeatSlots = {
    inject: (key, callback) => slots.inject(key, callback),
    register: (options, component) =>
      slots.register(options as unknown as SlotRegisterOptions, component as SlotComponent),
    ...(typeof rawSlots?.['entriesOfSlot'] === 'function'
      ? {
          entriesOfSlot: (key: string) =>
            (rawSlots['entriesOfSlot'] as (k: string) => readonly SeatEntry[])(key),
        }
      : {}),
    ...(typeof rawSlots?.['spec'] === 'function'
      ? {
          spec: (key: string) =>
            (rawSlots['spec'] as (k: string) => { kind?: string } | undefined)(key),
        }
      : {}),
  }

  const verdictOf = stagedVerdictSource(ctx)
  const seatGate = installSeatGate({
    slots: seatSlots,
    verdict: verdictOf,
    onDiag: (line) => { ctx.logger?.warn?.(`all-agents-in-dsh: ${line}`) },
  })

  // Slash isolation is fail-open and never blocks the rest. The trigger
  // service may compose after this plugin, so install through a reactive
  // `ctx.inject` scope instead of probing once at apply time; a missing
  // service simply means DSH's own sources stay in charge.
  let slash: SlashIsolation | undefined
  ctx.inject(['inputTriggers'], (scope) => {
    const triggers = slashTriggersOf(scope)
    if (triggers === undefined) return
    const isolation = installSlashIsolation({
      triggers,
      aaidSource: {
        trigger: '/',
        name: 'aaid',
        candidates: async (session: { readonly sessionId: string }) => {
          try {
            const response = await transport.call('commands.get', { sessionId: session.sessionId } as unknown as AaidRpcValue<'commands.get'>)
            if (!response.ok || response.value.status !== 'ready') return []
            const seen = new Set<string>()
            const rows: Array<{ readonly name: string; readonly description?: string; readonly hint?: string }> = []
            for (const command of response.value.commands) {
              const name = command.name.trim()
              if (name === '' || seen.has(name)) continue
              seen.add(name)
              rows.push({
                name,
                ...(command.description !== '' ? { description: command.description } : {}),
                ...(command.argumentHint !== '' ? { hint: command.argumentHint } : {}),
              })
            }
            return rows
          } catch {
            return []
          }
        },
        onPick: (pick: { readonly candidate: { readonly name: string } }) => ({ text: '/' + pick.candidate.name }),
      },
      logger: (line) => { ctx.logger?.warn?.(`all-agents-in-dsh: ${line}`) },
    })
    slash = isolation
    // The gate may already have evaluated before the service arrived; apply
    // the current verdict once now, then ride every later gate evaluation.
    isolation.sync(verdictOf())
    scope.effect(() => () => {
      if (slash === isolation) slash = undefined
      isolation.dispose()
    }, 'all-agents-in-dsh: slash isolation')
  })

  // ---- Gated AAID surfaces ----------------------------------------------
  // Mounted exactly while the staged verdict is AAID; every registration is
  // owned by `ctx.effect` + `slots.inject` and collected in `disposers`,
  // which stand-down drains completely. `mountedFor` + the `evaluating`
  // guard make a verdict storm idempotent: repeated evaluations for the
  // same session never double-register, and a re-entrant evaluation (a
  // disposal that synchronously re-notifies) is dropped, not nested.
  let mountedFor: string | undefined
  let evaluating = false
  const disposers: Array<() => void> = []

  const unmount = (): void => {
    mountedFor = undefined
    global.release()
    while (disposers.length > 0) {
      try {
        disposers.pop()?.()
      } catch {
        // Disposal must never throw.
      }
    }
  }

  const mount = (sessionId: string): void => {
    mountedFor = sessionId
    global.retain()
    const store = hub.get(sessionId)
    // Single-flight per store; the hub instance is shared by every surface
    // of this Session, so the first attach wins and later ones are no-ops.
    // Detach happens only at plugin teardown via `hub.disposeAll` in the
    // stores effect -- a surface unmount/re-mount cycle must not close the
    // shared subscription under its siblings.
    store.attach(sessionId)

    // Inject face: ONLY the per-Session store + id + fallback `t`. Catalog
    // and global state belong to the wrappers below, which subscribe to the
    // global store live instead of freezing a snapshot at inject time.
    const sessionInject = (id: string) => ({
      store: hub.get(id),
      sessionId: id,
      t: fallbackT,
    })

    const tOf = (props: Record<string, unknown>): SurfaceT => {
      const t = props['t']
      return typeof t === 'function' ? (t as SurfaceT) : fallbackT
    }

    // Composer/mode wrappers: subscribe to the GLOBAL store and hand the
    // surface the live catalog (empty providers until the first load lands,
    // never `undefined` -- the surfaces require a catalog value).
    const ComposerEntry = (props: Record<string, unknown>): ReactNode => {
      const snapshot = useSyncExternalStore(global.subscribe, global.getSnapshot, global.getSnapshot)
      const catalog: AaidCatalogView = snapshot.catalog ?? { providers: [] }
      return <ComposerControls store={store} catalog={catalog} t={tOf(props)} />
    }
    const ModeEntry = (props: Record<string, unknown>): ReactNode => {
      const snapshot = useSyncExternalStore(global.subscribe, global.getSnapshot, global.getSnapshot)
      const catalog: AaidCatalogView = snapshot.catalog ?? { providers: [] }
      return <ModeControls store={store} catalog={catalog} t={tOf(props)} />
    }

    // Rewind and fork are SEPARATE seats, each subscribing to the session
    // store live for its gate (`canRewind`/`canFork`), provider capability
    // flags (from the global catalog), and the latest turn boundary.
    const capabilitiesOf = (view: {
      readonly binding?: { readonly providerId?: string }
      readonly draft?: { readonly providerId?: string }
    }) => {
      const providerId = view.binding?.providerId ?? view.draft?.providerId
      if (providerId === undefined) return undefined
      const provider = global.getSnapshot().catalog?.providers.find((p) => p.id === providerId)
      if (provider === undefined) return undefined
      return {
        supportsRewindConversation: provider.supportsRewindConversation,
        supportsRewindFiles: provider.supportsRewindFiles,
        supportsRewindBoth: provider.supportsRewindBoth,
      }
    }

    const RewindEntry = (props: Record<string, unknown>): ReactNode => {
      const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      // Capability flags ride the global catalog; subscribe so a catalog
      // refresh re-gates the menu without a remount.
      useSyncExternalStore(global.subscribe, global.getSnapshot, global.getSnapshot)
      const view = state.view
      if (view === undefined) return null
      const turn = latestTurnOf(view)
      const capabilities = capabilitiesOf(view)
      return (
        <RewindMenu
          canRewind={view.canRewind}
          {...(capabilities === undefined ? {} : { capabilities })}
          onRewind={async (mode: RewindMode) => {
            if (turn === undefined) throw new Error('no completed-turn boundary')
            const response = await store.applyRewind(turn, mode)
            if (!response.ok) throw new Error(response.error)
          }}
          t={tOf(props)}
        />
      )
    }

    /** Open a Session through the shell's navigation service or the fallback event. */
    const openNativeSession = (childSessionId: string): void => {
      const workspace = ctx.get('uiWorkspace') as unknown as
        | { openSession?: (target: unknown) => void }
        | undefined
      if (typeof workspace?.openSession === 'function') {
        workspace.openSession(childSessionId)
        return
      }
      window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: childSessionId }))
    }

    const ForkEntry = (props: Record<string, unknown>): ReactNode => {
      const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      const view = state.view
      if (view === undefined) return null
      const turn = latestTurnOf(view)
      return (
        <ForkButton
          canFork={view.canFork && turn !== undefined}
          turn={turn ?? 0}
          onFork={async (forkTurn: number) => {
            const response = await store.forkContext(forkTurn)
            if (!response.ok) throw new Error(response.error)
            if (response.value.sessionId !== undefined) openNativeSession(response.value.sessionId)
          }}
          t={tOf(props)}
        />
      )
    }

    /** Open a mirrored child Session through the shell's navigation service or the shell event. */
    const openChild = (childSessionId: string): void => {
      const workspace = ctx.get('uiWorkspace') as unknown as
        | { openSession?: (target: unknown) => void }
        | undefined
      if (typeof workspace?.openSession === 'function') {
        workspace.openSession(childSessionId)
        return
      }
      window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: childSessionId }))
    }

    const registerSession = (
      slotName: string,
      id: string,
      component: SlotComponent,
      injectFn: (sessionId: string) => object = sessionInject,
    ): void => {
      disposers.push(ctx.effect(
        () => slots.inject(slotName, () => slots.register(
          { name: slotName, id, locale: NS, inject: injectFn },
          component,
        )),
        `all-agents-in-dsh: ${slotName}#${id}`,
      ))
    }

    registerSession('conversation.input.right', 'aaid-composer', ComposerEntry as unknown as SlotComponent)
    registerSession('conversation.input.left', 'aaid-mode', ModeEntry as unknown as SlotComponent)
    registerSession('conversation.input.dock', 'aaid-meter', ContextMeter as unknown as SlotComponent)
    registerSession('conversation.input.dock', 'aaid-rewind-notice', RewindNotice as unknown as SlotComponent)
    registerSession('conversation.session.header.actions', 'aaid-badge', SessionBadge as unknown as SlotComponent, (id) => ({
      ...sessionInject(id),
      onCancel: (): Promise<unknown> => hub.get(id).cancelTurn(),
    }))
    registerSession('conversation.session.header.actions', 'aaid-rewind', RewindEntry as unknown as SlotComponent)
    registerSession('conversation.session.header.actions', 'aaid-fork', ForkEntry as unknown as SlotComponent)
    registerSession('conversation.composer.dock', 'aaid-interaction', InteractionCard as unknown as SlotComponent)
    registerSession('conversation.composer.dock', 'aaid-queue', QueueDock as unknown as SlotComponent)
    registerSession('conversation.composer.dock', 'aaid-background', BackgroundPill as unknown as SlotComponent)

    // DSH 0.3 removed the header `subagent.footer` sub-slot. Provider
    // sub-agents are reported through `sessionPanelActivities` instead, which
    // owns the island icon, the ordered activity section and row navigation.
    // Guard strictly on `agentPreset === 'aaid'` so native Sessions never
    // trigger `hub.get()` or `/api/aaid` traffic, keep `onClick` references
    // stable per child id (the host compares them by identity), and never
    // throw into the host Session panel effect.
    const isAaidSessionId = (sessionId: string): boolean => {
      try {
        const list = (ctx.get('sessions') as { list?: { getSnapshot?: () => { byId?: Readonly<Record<string, { projectionValues?: { agentPreset?: unknown }; header?: { agentPreset?: unknown } }>> } } } | undefined)?.list
        const row = list?.getSnapshot?.()?.byId?.[sessionId]
        const preset = row?.projectionValues?.agentPreset ?? row?.header?.agentPreset
        return preset === 'aaid'
      } catch {
        return false
      }
    }
    const normalizeActivityStatus = (raw: string): 'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive' => {
      switch (raw) {
        case 'running': return 'running'
        case 'attention': return 'attention'
        case 'waiting': case 'pending': return 'waiting'
        case 'completed': case 'done': return 'done'
        case 'failed': case 'error': return 'failed'
        case 'canceled': case 'cancelled': return 'canceled'
        default: return 'inactive'
      }
    }
    const clickHandlers = new Map<string, () => void>()
    const openActionFor = (childSessionId: string): { kind: 'goto'; onClick: () => void } => {
      let onClick = clickHandlers.get(childSessionId)
      if (onClick === undefined) {
        onClick = () => { openChild(childSessionId) }
        clickHandlers.set(childSessionId, onClick)
      }
      return { kind: 'goto', onClick }
    }
    ctx.inject(['sessionPanelActivities'], (panelScope) => {
      const activities = (panelScope as unknown as {
        sessionPanelActivities: {
          register(activity: {
            id: string
            order: number
            title: () => string
            observe: (sessionId: string) => {
              getSnapshot: () => readonly {
                id: string
                status: 'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive'
                text: string
                time?: number | string | null
                action?: { kind: 'goto'; onClick: () => void }
                details?: { statusText?: string; description?: readonly string[] }
              }[]
              subscribe: (listener: () => void) => () => void
            }
          }): () => void
        }
      }).sessionPanelActivities
      disposers.push(panelScope.effect(() => activities.register({
        id: 'aaid-subagents',
        order: 210,
        title: () => fallbackT('subagent.title'),
        observe: (sessionId: string) => {
          if (!isAaidSessionId(sessionId)) {
            return { getSnapshot: () => [], subscribe: () => () => undefined }
          }
          const store = hub.get(sessionId)
          let lastGood: readonly {
            id: string
            status: 'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive'
            text: string
            time?: number | string | null
            action?: { kind: 'goto'; onClick: () => void }
            details?: { statusText?: string; description?: readonly string[] }
          }[] = []
          return {
            getSnapshot: () => {
              try {
                lastGood = store.getSnapshot().subagents.map((row) => ({
                  id: row.id,
                  status: normalizeActivityStatus(row.status),
                  text: row.title ?? row.description ?? row.subtitle ?? row.paseoId,
                  time: row.updatedAt,
                  ...(row.childSessionId === undefined ? {} : {
                    action: openActionFor(row.childSessionId),
                  }),
                  ...((row.description ?? row.subtitle) === undefined ? {} : {
                    details: { statusText: row.status, description: [row.description ?? row.subtitle ?? ''] },
                  }),
                }))
              } catch {
                // Keep the last valid list; never throw into the host panel effect.
              }
              return lastGood
            },
            subscribe: store.subscribe,
          }
        },
      }), 'all-agents-in-dsh: subagent activity'))
    })

    disposers.push(ctx.effect(
      () => slots.inject('tool.call.toolview', function* () {
        for (const [wireName, component] of Object.entries(AAID_TOOL_VIEWS)) {
          yield slots.register(
            { name: 'tool.call.toolview', key: wireName, locale: NS },
            component as unknown as SlotComponent,
          )
        }
      }),
      'all-agents-in-dsh: tool cards',
    ))
  }

  const evaluateGate = (): void => {
    if (evaluating) return
    evaluating = true
    try {
      let verdict: StagedVerdict | undefined
      try {
        verdict = verdictOf()
      } catch {
        verdict = undefined
      }
      seatGate.sync()
      slash?.sync(verdict)
      if (verdict?.isAaid === true) {
        if (mountedFor !== verdict.sessionId) {
          unmount()
          mount(verdict.sessionId)
        }
      } else if (mountedFor !== undefined) {
        unmount()
      }
    } finally {
      evaluating = false
    }
  }

  const unsubscribe = verdictOf.subscribe(evaluateGate)
  ctx.effect(
    () => {
      evaluateGate()
      return () => {
        unmount()
        try {
          unsubscribe()
        } catch {
          // Disposal must never throw.
        }
        seatGate.dispose()
        slash?.dispose()
      }
    },
    'all-agents-in-dsh: staged gate',
  )

  // Root sidebar seat: every Session row is offered the marker, and the
  // component renders only when that row's preset is AAID. It therefore
  // needs the session-list service but never the AAID transport, so a
  // native Session opens no `/api/aaid` connection just by having rows.
  ctx.effect(
    () => slots.inject('sidebar.session.row.leading', () => slots.register(
      {
        name: 'sidebar.session.row.leading',
        id: 'aaid-sidebar-agent',
        locale: NS,
        inject: () => ({ sessions: ctx.get('sessions'), t: fallbackT }),
      } as unknown as SlotRegisterOptions,
      SidebarAgent as unknown as SlotComponent,
    )),
    'all-agents-in-dsh: sidebar marker',
  )

  // Root settings section: NOT gated (connection-wide, like the shipped
  // settings rows) and NOT in the gated `disposers` array -- stand-down must
  // never tear it down. Owned by its own `ctx.effect`; the card asks native
  // plugin navigation for the bundle page instead of opening a local modal.
  // Reads the global store; `t` arrives via the locale seat with the bound
  // fallback from inject.
  // Native Plugins page body for this bundle. DSH draws the page chrome and
  // navigation; the body is the same `SettingsPage` the settings card opens.
  ctx.effect(
    () => slots.inject('plugins.bundle.config', () => slots.register(
      {
        name: 'plugins.bundle.config',
        key: 'all-agents-in-dsh',
        locale: NS,
        inject: () => ({ store: global, transport, t: fallbackT }),
      } as unknown as SlotRegisterOptions,
      SettingsBundlePage as unknown as SlotComponent,
    )),
    'all-agents-in-dsh: plugins bundle config',
  )

  ctx.effect(
    () => slots.inject('settings.section', () => slots.register(
      // A root section without a label is not projected into the settings
      // nav, so the card could never be reached from the dialog. The narrow
      // structural facade does not model `label`; the host registry reads it.
      {
        name: 'settings.section',
        id: 'aaid-settings',
        label: () => fallbackT('settings.title'),
        locale: NS,
        inject: () => ({
          store: global,
          transport,
          t: fallbackT,
          onOpen: () => {
            const navigation = ctx.get('pluginNavigation') as { openBundle?(packageName: string): void } | undefined
            navigation?.openBundle?.('all-agents-in-dsh')
          },
        }),
      } as unknown as SlotRegisterOptions,
      SettingsEntry as unknown as SlotComponent,
    )),
    'all-agents-in-dsh: settings section',
  )

  ctx.effect(
    () => slots.inject('settings.section.icon', () => slots.register(
      { name: 'settings.section.icon', id: 'aaid-settings' } as unknown as SlotRegisterOptions,
      AaidSettingsIcon as unknown as SlotComponent,
    )),
    'all-agents-in-dsh: settings section icon',
  )
}
