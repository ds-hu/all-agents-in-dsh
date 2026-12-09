/**
 * The client-side `/agent` command.
 *
 * Why a client command and not a Host one: the picker's rows are the *browser's*
 * view of the agent catalog (which agents are enabled, which models the daemon
 * announced, which one is in use). A Host command would have to serialize that
 * catalog back over the wire and could not open a popup. `commandUi` exists for
 * exactly this — a slash entry whose behavior lives entirely on the client — and
 * it fails loud at registration if a Host command ever takes the same name, so
 * this cannot silently shadow a future built-in.
 *
 * The command answers a question the model chip cannot: "which agent am I even
 * talking to?". It lists the enabled agents grouped by name, every model of the
 * agent that may still change, and writes through the same two paths the chip
 * uses (see `writes.ts`): pre-start the pick retargets the DSH model route, which
 * is what decides the agent the first prompt opens; afterwards only the running
 * agent's models remain selectable, because the daemon cannot swap a live agent.
 *
 * @module all-agents-in-dsh/client/seats/agent-command
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { AaidAgentView } from '../../shared/api.js'
import type { AaidClientStore } from '../store.js'
import { readyAgents } from './aaid-state.js'
import { NS, type SeatTranslate } from './locales.js'
import {
  commandsOf,
  directoryOf,
  type CommandContributionView,
  type CommandSessionContext,
  type SelectOptionView,
} from './native.js'
import { writeModel } from './writes.js'

/** Command name (without the leading slash). */
export const AGENT_COMMAND = 'agent'

/** One row's resolved write target. */
interface AgentPick {
  readonly agentKind: string
  readonly modelId: string
}

/**
 * Register the `/agent` command.
 *
 * @param ctx - client root context.
 * @param store - shared projection store.
 */
export function registerAgentCommand(ctx: Context, store: AaidClientStore): void {
  const t: SeatTranslate = ctx.locale.bind(NS)
  // Row ids are opaque: the map is rebuilt on every `options()` pass and read by
  // `onSelect`, so a model id containing the separator could never be mis-parsed.
  const picks = new Map<string, AgentPick>()

  /** Enabled catalog agents, in catalog order. */
  const agentsOf = (): readonly AaidAgentView[] => readyAgents(store.getSnapshot().status?.agents ?? [])

  /**
   * Which agent drives one Session right now.
   *
   * @param sessionId - DSH Session identity.
   * @returns the agent kind, or undefined before the first projection.
   */
  const agentKindOfSession = (sessionId: string): { readonly kind: string | undefined; readonly started: boolean } => {
    const view = store.session(sessionId)
    const control = store.control(sessionId)
    const started = control?.started ?? view?.binding?.paseoAgentId !== undefined
    return { kind: view?.binding?.agentKind, started }
  }

  const contribution: CommandContributionView = {
    name: AGENT_COMMAND,
    label: () => t('command.label'),
    description: () => t('command.description'),
    available: (session: CommandSessionContext) => {
      if (store.session(session.sessionId)?.aaid !== true) return false
      return agentsOf().length > 0
    },
    ui: {
      kind: 'popupSelect',
      searchMode: 'fuzzy-label',
      searchLabels: () => ({
        placeholder: t('command.search.placeholder'),
        empty: t('command.search.empty'),
        noResults: t('command.search.noResults'),
      }),
      options: (session: CommandSessionContext): Promise<readonly SelectOptionView[]> => {
        picks.clear()
        const view = store.session(session.sessionId)
        const control = store.control(session.sessionId)
        const started = control?.started ?? view?.binding?.paseoAgentId !== undefined
        const currentKind = view?.binding?.agentKind
        const currentModel = started ? control?.currentModel ?? view?.binding?.model : view?.binding?.model
        const rows: SelectOptionView[] = []
        for (const agent of agentsOf()) {
          // A started conversation owns its agent process; offering another agent
          // would produce a pick that can only fail.
          if (started && agent.kind !== currentKind) continue
          for (const model of agent.models) {
            const id = `${agent.kind}|${model.id}`
            picks.set(id, { agentKind: agent.kind, modelId: model.id })
            // Post-start every row changes only the model, so the popup says that
            // once per row instead of leaving the agent grouping unexplained.
            const detail = model.description ?? (started ? t('command.started') : undefined)
            rows.push({
              id,
              label: model.name,
              group: { name: agent.kind, label: agent.label },
              ...(detail === undefined ? {} : { detail }),
              ...(model.legacy === true ? { badge: t('command.badge.legacy') } : {}),
              ...(agent.kind === currentKind && model.id === currentModel ? { active: true } : {}),
            })
          }
        }
        return Promise.resolve(rows)
      },
      onSelect: async (option: SelectOptionView, session: CommandSessionContext): Promise<void> => {
        const pick = picks.get(option.id)
        if (pick === undefined) throw new Error(`unknown agent option ${option.id}`)
        const state = agentKindOfSession(session.sessionId)
        const result = await writeModel({
          sessionId: session.sessionId,
          started: state.started,
          directory: directoryOf(ctx, session.sessionId),
          send: (action, body) => store.act(action, body),
        }, pick)
        if (!result.ok) {
          throw new Error(result.failure.reason === 'no-directory'
            ? 'the Session has no model directory to retarget'
            : result.failure.message ?? 'the change was rejected')
        }
      },
    },
  }

  ctx.inject(['commandUi'], (scoped) => {
    const commands = commandsOf(scoped)
    if (commands === undefined) return
    scoped.effect(() => commands.register(contribution), 'all-agents-in-dsh: /agent command')
  })
}
