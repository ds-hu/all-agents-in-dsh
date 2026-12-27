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
import { installSeatGate, type SeatSlots } from './isolation/model-seat.js'
import { filterAndRankCommands, installSlashIsolation, type CommandUi, type SlashCommandEntry, type SlashIsolation, type SlashTriggers } from './isolation/slash.js'
import { isAaidPresetRow, type SessionsListLikeSnapshot } from './surfaces/panel-activities-logic.js'
import { slotsOf, type SlotComponent, type SlotRegisterOptions } from './slots.js'
import { AaidGlobalStore, type AaidCatalogView } from './store/global.js'
import { AaidSessionStoreHub } from './store/hub.js'
import { AaidClientTransport, type AaidClientConnection } from './store/transport.js'
import { AaidApprovalPanel, selectAaidApproval } from './surfaces/approval-panel.js'
import { ComposerControls } from './surfaces/composer-controls.js'
import { ContextMeter } from './surfaces/context-meter.js'
import { ModeControls } from './surfaces/mode-controls.js'
import { QueueDock } from './surfaces/queue-dock.js'
import { registerAaidPanelActivities } from './surfaces/panel-activities.js'
import { SessionBadge } from './surfaces/session-badge.js'
import { HandoffNotice } from './surfaces/handoff-notice.js'
import { RewindNotice } from './surfaces/rewind-notice.js'
import { AaidForkAction, AaidRewindAction, type UseChatLike } from './surfaces/turn-actions.js'
import { findHostBranchButton } from './surfaces/turn-actions-logic.js'
import { SettingsBundlePage, SettingsEntry } from './surfaces/settings-entry.js'
import { IconLayersOutlineRegular } from './ui/dsh-ui.js'
import { SidebarAgent } from './surfaces/sidebar-agent.js'
import { AAID_TOOL_VIEWS } from './tools/index.js'
import { NS, en, zh, type AaidKey } from './ui/locales.js'
import { injectAaidStyles } from './ui/styles.js'
import type { StagedVerdict } from './verdict.js'
import type { AaidRpcValue } from '../shared/protocol.js'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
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

/** Root marker toggled while an AAID Session is staged (scopes native branch hiding). */
const AAID_SESSION_ATTR = 'data-aaid-session'

const setSessionScopeMarker = (active: boolean): void => {
  if (typeof document === 'undefined') return
  document.documentElement.toggleAttribute(AAID_SESSION_ATTR, active)
}

let probedBranchLabels = false
const probeHostBranchLabels = (): void => {
  if (probedBranchLabels || typeof document === 'undefined') return
  if (document.querySelector('[data-turn-tail]') === null) return
  probedBranchLabels = true
  if (findHostBranchButton(document) === null) {
    console.warn('all-agents-in-dsh: native branch button aria-label did not match; duplicate branch icon may appear on AAID sessions')
  }
}

/**
 * Resolve the rewind capabilities for one provider id from the global catalog.
 */
function capabilitiesForProvider(global: AaidGlobalStore, providerId: string | undefined) {
  if (providerId === undefined) return undefined
  const provider = global.getSnapshot().catalog?.providers.find((p) => p.id === providerId)
  if (provider === undefined) return undefined
  return {
    supportsRewindConversation: provider.supportsRewindConversation,
    supportsRewindFiles: provider.supportsRewindFiles,
    supportsRewindBoth: provider.supportsRewindBoth,
  }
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

  const seatSlots: SeatSlots = {
    inject: (key, callback) => slots.inject(key, callback),
    register: (options, component) =>
      slots.register(options as unknown as SlotRegisterOptions, component as SlotComponent),
  }

  const tOf = (props: Record<string, unknown>): SurfaceT => {
    const t = props['t']
    return typeof t === 'function' ? (t as SurfaceT) : fallbackT
  }

  // `conversation.input.model` occupant: mounts AAID's agent/model/thinking
  // picker straight in the native model seat instead of blanking it.
  const ModelSeatOccupant = (props: unknown): ReactNode => {
    const record = (props ?? {}) as Record<string, unknown>
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : undefined
    const locked = record['locked'] === true
    const snapshot = useSyncExternalStore(global.subscribe, global.getSnapshot, global.getSnapshot)
    if (sessionId === undefined) return null
    const store = hub.get(sessionId)
    const catalog: AaidCatalogView = snapshot.catalog ?? { providers: [] }
    return <ComposerControls key={sessionId} store={store} catalog={catalog} locked={locked} t={tOf(record)} />
  }

  const verdictOf = stagedVerdictSource(ctx)
  const seatGate = installSeatGate({
    slots: seatSlots,
    verdict: verdictOf,
    modelOccupant: ModelSeatOccupant,
    modelInject: (sessionId) => ({
      sessionId: typeof sessionId === 'string' ? sessionId : undefined,
      t: fallbackT,
    }),
    modelLocale: NS,
    onDiag: (line) => { ctx.logger?.warn?.(`all-agents-in-dsh: ${line}`) },
  })

  // Slash isolation wraps live `/` sources in place so both `/` and the
  // composer `+` button (`toggleSource('command')`) show the agent's commands
  // and skills on AAID sessions while leaving `@` and native sessions intact.
  const COMMANDS_CACHE_TTL_MS = 15_000
  const commandCache = new Map<string, { readonly at: number; readonly key: string; readonly commands: readonly SlashCommandEntry[] }>()
  const commandInFlight = new Map<string, { readonly key: string; readonly gen: number; readonly promise: Promise<readonly SlashCommandEntry[]> }>()
  let commandGen = 0
  const clearCommandCache = (): void => {
    commandGen += 1
    commandCache.clear()
    commandInFlight.clear()
  }
  const isAaidSession = (sessionId: string): boolean => {
    const staged = verdictOf()
    if (staged?.sessionId === sessionId) return staged.isAaid === true
    try {
      const sessions = ctx.get('sessions') as { list?: { getSnapshot?: () => SessionsListLikeSnapshot | undefined } } | undefined
      return isAaidPresetRow(sessions?.list?.getSnapshot?.()?.byId?.[sessionId])
    } catch {
      return false
    }
  }
  const commandCacheKeyFor = (sessionId: string): string => {
    try {
      const view = hub.get(sessionId).getSnapshot().view
      const binding = view?.binding
      const draft = view?.draft
      return [
        binding?.paseoAgentId ?? '',
        binding?.providerId ?? draft?.providerId ?? '',
        binding?.modelId ?? draft?.modelId ?? view?.currentModel ?? '',
        binding?.modeId ?? draft?.modeId ?? view?.currentModeId ?? '',
        binding?.thinkingOptionId ?? draft?.thinkingOptionId ?? view?.currentThinkingOptionId ?? '',
      ].join('\0')
    } catch {
      return ''
    }
  }
  const loadAgentCommands = async (sessionId: string, signal?: AbortSignal): Promise<readonly SlashCommandEntry[]> => {
    if (signal?.aborted === true) return []
    const key = commandCacheKeyFor(sessionId)
    const cached = commandCache.get(sessionId)
    if (cached !== undefined && cached.key === key && cached.commands.length > 0 && Date.now() - cached.at < COMMANDS_CACHE_TTL_MS) {
      return cached.commands
    }
    const gen = commandGen
    const existing = commandInFlight.get(sessionId)
    if (existing !== undefined && existing.key === key && existing.gen === gen) return await existing.promise
    let promise!: Promise<readonly SlashCommandEntry[]>
    promise = (async (): Promise<readonly SlashCommandEntry[]> => {
      try {
        const response = await transport.call(
          'commands.get',
          { sessionId } as unknown as AaidRpcValue<'commands.get'>,
          signal === undefined ? undefined : { signal },
        )
        if (signal?.aborted === true || gen !== commandGen || commandCacheKeyFor(sessionId) !== key) return []
        if (!response.ok || response.value.status !== 'ready') return []
        const commands = response.value.commands
        if (commands.length > 0 && response.value.error === undefined) {
          commandCache.set(sessionId, { at: Date.now(), key, commands })
        }
        return commands
      } catch {
        return []
      }
    })().finally(() => {
      if (commandInFlight.get(sessionId)?.promise === promise) commandInFlight.delete(sessionId)
    })
    commandInFlight.set(sessionId, { key, gen, promise })
    return await promise
  }

  let slash: SlashIsolation | undefined
  ctx.inject(['inputTriggers'], (scope) => {
    const triggers = slashTriggersOf(scope)
    if (triggers === undefined) return
    const isolation = installSlashIsolation({
      triggers,
      isAaid: isAaidSession,
      commandUi: () => scope.get('commandUi') as unknown as CommandUi | undefined,
      candidates: async (sessionId, req) => filterAndRankCommands(await loadAgentCommands(sessionId, req?.signal), req?.query ?? '', req?.position),
      logger: (line) => { ctx.logger?.warn?.(`all-agents-in-dsh: ${line}`) },
    })
    slash = isolation
    // The gate may already have evaluated before the service arrived; apply
    // the current verdict once now, then ride every later gate evaluation.
    isolation.sync(verdictOf())
    scope.effect(() => () => {
      if (slash === isolation) slash = undefined
      clearCommandCache()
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
    setSessionScopeMarker(false)
    clearCommandCache()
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
    setSessionScopeMarker(true)
    probeHostBranchLabels()
    global.retain()
    const store = hub.get(sessionId)
    store.attach(sessionId)

    const sessionInject = (id: string) => ({
      store: hub.get(id),
      sessionId: id,
      t: fallbackT,
    })

    const ModeEntry = (props: Record<string, unknown>): ReactNode => {
      const snapshot = useSyncExternalStore(global.subscribe, global.getSnapshot, global.getSnapshot)
      const catalog: AaidCatalogView = snapshot.catalog ?? { providers: [] }
      return <ModeControls store={store} catalog={catalog} t={tOf(props)} />
    }

    /** Open a Session or SubagentAddress through the shell's navigation service or the fallback event. */
    const openNativeSession = (target: unknown): void => {
      const workspace = ctx.get('uiWorkspace') as unknown as
        | { openSession?: (target: unknown) => void }
        | undefined
      if (typeof workspace?.openSession === 'function') {
        workspace.openSession(target)
        return
      }
      ctx.logger?.warn?.('all-agents-in-dsh: uiWorkspace.openSession unavailable; falling back to compatibility event')
      const detail = typeof target === 'string'
        ? target
        : (target as { readonly childSessionId?: string } | undefined)?.childSessionId
      if (detail !== undefined) {
        window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail }))
      }
    }

    const RewindActionEntry = (props: Record<string, unknown>): ReactNode => {
      useSyncExternalStore(global.subscribe, global.getSnapshot, global.getSnapshot)
      return (
        <AaidRewindAction
          messageId={typeof props['messageId'] === 'string' ? props['messageId'] : undefined}
          useChat={typeof props['useChat'] === 'function' ? (props['useChat'] as UseChatLike) : undefined}
          store={store}
          getCapabilities={(providerId) => capabilitiesForProvider(global, providerId)}
          t={tOf(props)}
        />
      )
    }

    const ForkActionEntry = (props: Record<string, unknown>): ReactNode => (
      <AaidForkAction
        messageId={typeof props['messageId'] === 'string' ? props['messageId'] : undefined}
        useChat={typeof props['useChat'] === 'function' ? (props['useChat'] as UseChatLike) : undefined}
        store={store}
        onOpenSession={openNativeSession}
        t={tOf(props)}
      />
    )

    const registerSession = (
      slotName: string,
      id: string,
      component: SlotComponent,
      injectFn: (sessionId: string) => object = sessionInject,
      order?: number,
    ): void => {
      disposers.push(ctx.effect(
        () => slots.inject(slotName, () => slots.register(
          { name: slotName, id, locale: NS, inject: injectFn, ...(order === undefined ? {} : { order }) },
          component,
        )),
        `all-agents-in-dsh: ${slotName}#${id}`,
      ))
    }

    registerSession('conversation.input.left', 'aaid-mode', ModeEntry as unknown as SlotComponent)
    registerSession('conversation.input.dock', 'aaid-rewind-notice', RewindNotice as unknown as SlotComponent, sessionInject, 10)
    registerSession('conversation.input.dock', 'aaid-handoff', HandoffNotice as unknown as SlotComponent, sessionInject, 15)
    registerSession('conversation.input.dock', 'aaid-queue', QueueDock as unknown as SlotComponent, sessionInject, 20)
    registerSession('conversation.session.header.actions', 'aaid-badge', SessionBadge as unknown as SlotComponent)
    registerSession('conversation.composer.dock', 'aaid-meter', ContextMeter as unknown as SlotComponent, sessionInject, 10)
    registerSession('conversation.chat.assistant-actions', 'aaid-rewind', RewindActionEntry as unknown as SlotComponent, sessionInject, 19)
    registerSession('conversation.chat.assistant-actions', 'aaid-fork', ForkActionEntry as unknown as SlotComponent, sessionInject, 20)

    // Composer-chain takeover for `aaid-perm:*` tool-approval questions,
    // delegating rendering to DSH's shared `conversation.approval.card` factory.
    disposers.push(ctx.effect(
      () => slots.inject('conversation.composer', () => slots.register(
        {
          name: 'conversation.composer',
          priority: -1,
          locale: NS,
          select: (owner: object) => selectAaidApproval(owner as { readonly pendingInteraction?: unknown }),
        },
        AaidApprovalPanel as unknown as SlotComponent,
      )),
      'all-agents-in-dsh: approval composer card',
    ))

    disposers.push(...registerAaidPanelActivities({
      ctx,
      slots,
      hub,
      t: fallbackT,
      openChild: openNativeSession,
    }))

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
