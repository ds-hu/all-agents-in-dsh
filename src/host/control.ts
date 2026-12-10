/**
 * The per-Session control plane: the Host side of every native control.
 *
 * One responsibility: turn the daemon's own vocabulary (models, modes, thinking
 * levels, provider feature controls, slash commands, the prompt queue, background
 * tasks, provider-native sub-agents, usage) into the small view the browser
 * seats, docks and cards render, and route the browser's intents back to the SDK.
 *
 * Why this is its own module instead of growing `turns.ts`: a turn is a *stream
 * of events for one model call*, while these are *session-lifetime knobs*. The
 * turn registry opens and closes agents; this plane only ever talks to a live
 * agent id, which keeps every action independent of where a turn happens to be.
 *
 * Caching rules, all deliberate:
 * * the agent snapshot (feature values, usage) is re-read after every action and
 *   on demand — it is one cheap daemon round trip;
 * * slash commands, the queue, background tasks and sub-agents are read on demand
 *   and cached with a short generation stamp, because each costs a provider round
 *   trip and the composer asks on every open;
 * * nothing is cached across a lost connection: a reconnect drops every cache, so
 *   a stale row can never be shown as if the agent still offered it.
 *
 * @module all-agents-in-dsh/host/control
 */

import type {
  AaidCommandView,
  AaidTurnBoundaryView,
  AaidForkResult,
  AaidPendingAnswer,
  AaidPendingView,
  AaidSessionControlView,
  AaidSubagentView,
  AaidTurnMetricView,
  AaidUsageView,
} from '../shared/control.js'
import type { AaidAgentView } from '../shared/api.js'
import type { AaidAgentBinding } from '../shared/events.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoLink } from './paseo/link.js'
import type {
  PaseoAgentCommand,
  PaseoAgentControlSnapshot,
  PaseoAgentUsage,
  PaseoBackgroundItem,
  PaseoQueueSnapshot,
  PaseoSubagentDescriptor,
} from './paseo/model.js'

/** One readable line for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** How long a command list stays usable before the next open refetches it. */
const COMMANDS_TTL_MS = 10 * 60_000

/** How long a queue/background/sub-agent list stays usable. */
const LIST_TTL_MS = 15_000

/** The essentials the plane needs from the rest of the Host. */
export interface ControlEnvironment {
  readonly link: PaseoLink
  readonly log: DiagnosticLog
  /** Current binding of one Session, or undefined when it has none. */
  bindingOf(sessionId: string): AaidAgentBinding | undefined
  /** Catalog entry of one agent kind. */
  agentOf(kind: string): AaidAgentView | undefined
  /** Ask the browser views to re-read this Session's projection. */
  publish(sessionId: string): void
}

/**
 * Where a pending interaction is answered.
 *
 * The approval bridge owns the wire request and its fallbacks, so the plane only
 * forwards the browser's answer; the plane never guesses what a permission reply
 * should look like.
 */
export interface PendingInteractionPort {
  answer(sessionId: string, pending: AaidPendingView, answer: AaidPendingAnswer): Promise<void>
}

/** One cached list with the generation it was read at. */
interface CacheEntry<T> {
  readonly at: number
  readonly value: T
}

/** The command cache also remembers the fetch lifecycle the picker renders. */
interface CommandEntry {
  readonly at: number
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly rows: readonly AaidCommandView[]
  readonly error?: string
}

/** Collect the fields the shared view needs from a snapshot. */
function usageViewOf(usage: PaseoAgentUsage | undefined): AaidUsageView | undefined {
  if (usage === undefined) return undefined
  return {
    ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.cachedInputTokens === undefined ? {} : { cachedInputTokens: usage.cachedInputTokens }),
    ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    ...(usage.totalCostUsd === undefined ? {} : { totalCostUsd: usage.totalCostUsd }),
    ...(usage.contextWindowMaxTokens === undefined ? {} : { contextWindowMaxTokens: usage.contextWindowMaxTokens }),
    ...(usage.contextWindowUsedTokens === undefined ? {} : { contextWindowUsedTokens: usage.contextWindowUsedTokens }),
  }
}

/** Map one provider command row into the wire view. */
function commandViewOf(command: PaseoAgentCommand): AaidCommandView {
  return {
    name: command.name,
    description: command.description,
    argumentHint: command.argumentHint,
    kind: command.kind,
  }
}

/** Map one provider sub-agent descriptor into the wire view. */
function subagentViewOf(descriptor: PaseoSubagentDescriptor, hidden: ReadonlySet<string>): AaidSubagentView {
  return {
    id: descriptor.id,
    parentId: descriptor.parentId ?? null,
    title: descriptor.title ?? null,
    description: descriptor.description ?? null,
    subtitle: descriptor.subtitle ?? null,
    status: descriptor.status,
    toolCallId: descriptor.toolCallId ?? null,
    createdAt: descriptor.createdAt,
    updatedAt: descriptor.updatedAt,
    hidden: hidden.has(descriptor.id),
  }
}

/**
 * Session-lifetime controls for every AAID Session.
 *
 * One instance per Host: the caches are keyed by Session, and the plane is
 * stateless with respect to DSH itself, which is what lets the service publish a
 * projection without knowing where it came from.
 */
export class AgentControlPlane {
  private readonly snapshots = new Map<string, CacheEntry<PaseoAgentControlSnapshot>>()
  private readonly commands = new Map<string, CommandEntry>()
  private readonly queues = new Map<string, CacheEntry<PaseoQueueSnapshot>>()
  private readonly backgrounds = new Map<string, CacheEntry<readonly PaseoBackgroundItem[]>>()
  private readonly subagents = new Map<string, CacheEntry<readonly PaseoSubagentDescriptor[]>>()
  private readonly hidden = new Map<string, Set<string>>()
  private readonly pending = new Map<string, AaidPendingView>()
  private readonly usage = new Map<string, AaidUsageView>()
  private readonly metrics = new Map<string, readonly AaidTurnMetricView[]>()
  private readonly boundaries = new Map<string, readonly AaidTurnBoundaryView[]>()
  private readonly errors = new Map<string, string>()
  private readonly commandLoads = new Map<string, Promise<void>>()
  private port: PendingInteractionPort | undefined

  constructor(private readonly env: ControlEnvironment) {}

  /** Install the answerer for pending interactions (the approval bridge owns it). */
  bindPendingPort(port: PendingInteractionPort): void {
    this.port = port
  }

  /**
   * Drop every cache: a lost connection invalidates the agent's own state.
   *
   * Called from the service's connection handling; keeping a stale queue or a
   * stale mode list after a reconnect is exactly how a control starts lying.
   */
  reset(): void {
    this.snapshots.clear()
    this.commands.clear()
    this.queues.clear()
    this.backgrounds.clear()
    this.subagents.clear()
    this.commandLoads.clear()
  }

  /** Forget one Session's projection (Session closed, or rebound). */
  forget(sessionId: string): void {
    this.snapshots.delete(sessionId)
    this.commands.delete(sessionId)
    this.queues.delete(sessionId)
    this.backgrounds.delete(sessionId)
    this.subagents.delete(sessionId)
    this.hidden.delete(sessionId)
    this.pending.delete(sessionId)
    this.usage.delete(sessionId)
    this.metrics.delete(sessionId)
    this.boundaries.delete(sessionId)
    this.errors.delete(sessionId)
    this.commandLoads.delete(sessionId)
  }

  /**
   * The projection one Session's native controls render.
   *
   * @param sessionId - DSH Session identity.
   * @returns the control view, or undefined when the Session is not AAID.
   */
  view(sessionId: string, fallback?: AaidAgentBinding): AaidSessionControlView | undefined {
    // A Session that has not sent its first prompt has no Turn record yet, and yet
    // the composer still has to render the agent's controls: the pre-start view
    // passes the route the Session is on, which is the plugin's own provider (so
    // the Session IS an AAID one) but not yet an opened agent process.
    const recorded = this.env.bindingOf(sessionId)
    const binding: AaidAgentBinding | undefined = recorded ?? fallback
    if (binding === undefined) return undefined
    const agent = this.env.agentOf(binding.agentKind)
    const snapshot = this.snapshots.get(sessionId)?.value
    const commands = this.commands.get(sessionId)
    const queue = this.queues.get(sessionId)?.value
    const background = this.backgrounds.get(sessionId)?.value ?? []
    const subagents = this.subagents.get(sessionId)?.value ?? []
    const hidden = this.hidden.get(sessionId) ?? new Set<string>()
    const usage = this.usage.get(sessionId) ?? usageViewOf(snapshot?.usage)
    const error = this.errors.get(sessionId)
    return {
      // A persisted agent id is the honest "the conversation started" marker:
      // the agent is opened at the first step, and it survives a DSH restart,
      // unlike an in-memory flag.
      started: binding.paseoAgentId !== undefined,
      currentModel: this.modelOf(sessionId) ?? binding.model,
      currentThinkingOptionId: this.thinkingOf(sessionId) ?? null,
      currentModeId: this.modeOf(sessionId) ?? null,
      features: (snapshot?.features ?? []).map(feature => ({
        id: feature.id,
        kind: feature.type,
        label: feature.label,
        ...(feature.description === undefined ? {} : { description: feature.description }),
        ...(feature.tooltip === undefined ? {} : { tooltip: feature.tooltip }),
        value: feature.value,
        ...(feature.type === 'select'
          ? {
            options: feature.options.map(option => ({
              id: option.id,
              label: option.label,
              ...(option.description === undefined ? {} : { description: option.description }),
            })),
          }
          : {}),
        ...(feature.icon === undefined ? {} : { icon: feature.icon }),
      })),
      thinkingOptions: agent?.models?.find(model => model.id === (this.modelOf(sessionId) ?? binding.model))?.thinkingOptions ?? [],
      commands: commands?.rows ?? [],
      commandsStatus: commands?.status ?? 'idle',
      ...(commands?.error === undefined ? {} : { commandsError: commands.error }),
      queue: (queue?.items ?? []).map(item => ({
        id: item.id,
        seq: item.seq,
        text: item.text,
        sender: item.sender,
        ...(item.senderLabel === undefined ? {} : { senderLabel: item.senderLabel }),
        held: item.held,
        state: item.state,
      })),
      queueHeld: queue?.held ?? false,
      subagents: subagents.map(descriptor => subagentViewOf(descriptor, hidden)),
      background: background.map(item => ({
        id: item.id,
        title: item.title,
        ...(item.description === undefined ? {} : { description: item.description }),
        ...(item.status === undefined ? {} : { status: item.status }),
      })),
      ...(usage === undefined ? {} : { usage }),
      metrics: this.metrics.get(sessionId) ?? [],
      ...(this.boundaries.has(sessionId) ? { turnBoundaries: this.boundaries.get(sessionId) ?? [] } : {}),
      pending: this.pending.get(sessionId) ?? null,
      canRewind: agent?.status === 'ready',
      canFork: agent?.status === 'ready',
      ...(error === undefined ? {} : { error }),
    }
  }

  /** Current model of one Session: the binding's, or the catalog's first. */
  private modelOf(sessionId: string): string | undefined {
    const binding = this.env.bindingOf(sessionId)
    if (binding === undefined) return undefined
    const snapshot = this.snapshots.get(sessionId)?.value
    const fromSnapshot = snapshot?.model
    if (fromSnapshot !== null && fromSnapshot !== undefined && fromSnapshot.length > 0) return fromSnapshot
    const agent = this.env.agentOf(binding.agentKind)
    return agent?.models?.[0]?.id
  }

  /** Current mode of one Session, read from the live snapshot first. */
  private modeOf(sessionId: string): string | null | undefined {
    const snapshot = this.snapshots.get(sessionId)?.value
    return snapshot?.currentModeId ?? undefined
  }

  /** Current thinking level, read from the live snapshot first. */
  private thinkingOf(sessionId: string): string | null | undefined {
    const snapshot = this.snapshots.get(sessionId)?.value
    return snapshot?.thinkingOptionId ?? undefined
  }

  /**
   * Re-read everything cheap for one Session: the agent snapshot, the queue, the
   * background tasks and the provider sub-agents.
   *
   * Fire-and-forget from projection refreshes; every failure is recorded on the
   * view instead of thrown, because a control that cannot read a list still has
   * to render the controls that do work.
   *
   * @param sessionId - DSH Session identity.
   */
  async refresh(sessionId: string): Promise<void> {
    const agentId = this.env.bindingOf(sessionId)?.paseoAgentId
    if (agentId === undefined) return
    try {
      const snapshot = await this.env.link.agentControl(agentId)
      if (snapshot !== undefined) this.snapshots.set(sessionId, { at: Date.now(), value: snapshot })
      this.errors.delete(sessionId)
    } catch (error) {
      this.noteError(sessionId, 'the agent state could not be read', error)
      return
    }
    await Promise.all([
      this.refreshQueue(sessionId, agentId),
      this.refreshBackground(sessionId, agentId),
      this.refreshSubagents(sessionId, agentId),
    ])
    this.env.publish(sessionId)
  }

  /** Re-read the queue when its cache is older than the list TTL. */
  private async refreshQueue(sessionId: string, agentId: string, force = false): Promise<void> {
    const cached = this.queues.get(sessionId)
    if (!force && cached !== undefined && Date.now() - cached.at < LIST_TTL_MS) return
    try {
      const value = await this.env.link.queue(agentId)
      this.queues.set(sessionId, { at: Date.now(), value })
      // The queue track is drawn from this list, so "no track" has two very different
      // causes: the daemon never queued the prompt, or this read lost it. One debug line
      // per read separates them without touching the projection.
      this.env.log.add('debug', `aaid: queue for ${agentId}: ${String(value.items.length)} item(s), held=${String(value.held)}`)
    } catch (error) {
      this.env.log.add('debug', `aaid: queue read failed for ${agentId}: ${errorMessage(error)}`)
    }
  }

  /** Re-read the background tasks when their cache is older than the list TTL. */
  private async refreshBackground(sessionId: string, agentId: string, force = false): Promise<void> {
    const cached = this.backgrounds.get(sessionId)
    if (!force && cached !== undefined && Date.now() - cached.at < LIST_TTL_MS) return
    try {
      this.backgrounds.set(sessionId, { at: Date.now(), value: await this.env.link.background(agentId) })
    } catch (error) {
      this.env.log.add('debug', `aaid: background read failed for ${agentId}: ${errorMessage(error)}`)
    }
  }

  /** Re-read the provider sub-agents when their cache is older than the list TTL. */
  private async refreshSubagents(sessionId: string, agentId: string, force = false): Promise<void> {
    const cached = this.subagents.get(sessionId)
    if (!force && cached !== undefined && Date.now() - cached.at < LIST_TTL_MS) return
    try {
      const rows = await this.env.link.subagents(agentId)
      this.subagents.set(sessionId, { at: Date.now(), value: rows })
    } catch (error) {
      // Older daemons or providers without child sessions answer nothing useful;
      // an empty list is the honest projection, not an error row.
      this.env.log.add('debug', `aaid: sub-agent read failed for ${agentId}: ${errorMessage(error)}`)
      this.subagents.set(sessionId, { at: Date.now(), value: [] })
    }
  }

  /**
   * Load the agent's slash commands and skills.
   *
   * @param sessionId - DSH Session identity.
   * @param force - refetch even when the cache is fresh (a `/` menu open).
   */
  async loadCommands(sessionId: string, force = false): Promise<void> {
    const agentId = this.env.bindingOf(sessionId)?.paseoAgentId
    if (agentId === undefined) {
      // Nothing has started an agent for this Session yet, so there is no catalog to
      // read — but answering "ready, zero rows" caches that emptiness, and the panel
      // then stays blank for a Session that is about to have commands. The state goes
      // back to `idle`, which is what "not asked yet" means, and the next open retries.
      this.commands.delete(sessionId)
      this.env.log.add('debug', `aaid: command catalog for ${sessionId} is not readable yet (no agent is bound)`)
      this.env.publish(sessionId)
      return
    }
    const cached = this.commands.get(sessionId)
    if (!force && cached !== undefined && cached.status === 'ready' && Date.now() - cached.at < COMMANDS_TTL_MS) return
    if (this.commandLoads.has(sessionId)) return this.commandLoads.get(sessionId)
    this.commands.set(sessionId, { at: Date.now(), status: 'loading', rows: cached?.rows ?? [] })
    this.env.publish(sessionId)
    const load = (async () => {
      try {
        const result = await this.env.link.commands(agentId)
        // The panel draws its rows from this list, so an empty panel and a catalog the
        // agent never published look the same on screen; the log separates them.
        this.env.log.add('debug', `aaid: command catalog for ${agentId}: ${String(result.commands.length)} row(s)`
          + `${result.error === undefined ? '' : `, error: ${result.error}`}`)
        this.commands.set(sessionId, {
          at: Date.now(),
          status: 'ready',
          rows: result.commands.map(commandViewOf),
          ...(result.error === undefined ? {} : { error: result.error }),
        })
      } catch (error) {
        this.commands.set(sessionId, {
          at: Date.now(),
          status: 'error',
          rows: cached?.rows ?? [],
          error: errorMessage(error),
        })
      } finally {
        this.commandLoads.delete(sessionId)
        this.env.publish(sessionId)
      }
    })()
    this.commandLoads.set(sessionId, load)
    return load
  }

  /** Switch the current model inside the same agent. */
  async setModel(sessionId: string, modelId: string): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    await this.env.link.setModel(agentId, modelId)
    await this.refreshSnapshot(sessionId, agentId)
    this.env.publish(sessionId)
  }

  /** Switch the current thinking level inside the same agent. */
  async setThinking(sessionId: string, thinkingOptionId: string | null): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    if (thinkingOptionId === null) {
      // A null effort means "the model's default": the daemon expresses that by
      // removing the key, which is the same call with a null id.
      await this.env.link.setOption(agentId, 'thinkingOptionId', null)
    } else {
      await this.env.link.setThinking(agentId, thinkingOptionId)
    }
    await this.refreshSnapshot(sessionId, agentId)
    this.env.publish(sessionId)
  }

  /** Switch the agent's mode (its own permission/behavior mode). */
  async setMode(sessionId: string, modeId: string): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    await this.env.link.setMode(agentId, modeId)
    await this.refreshSnapshot(sessionId, agentId)
    this.env.publish(sessionId)
  }

  /** Write one provider feature control (`plan_mode`, …). */
  async setFeature(sessionId: string, featureId: string, value: unknown): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    await this.env.link.setOption(agentId, featureId, value)
    await this.refreshSnapshot(sessionId, agentId)
    this.env.publish(sessionId)
  }

  /** Withdraw one queued prompt. */
  async withdrawQueued(sessionId: string, messageId: string): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    await this.env.link.withdrawQueued(agentId, messageId)
    await this.refreshQueue(sessionId, agentId, true)
    this.env.publish(sessionId)
  }

  /** Promote one queued prompt with the requested behavior. */
  async promoteQueued(sessionId: string, messageId: string, behavior: 'interrupt' | 'steer'): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    await this.env.link.promoteQueued(agentId, messageId, behavior)
    await this.refreshQueue(sessionId, agentId, true)
    this.env.publish(sessionId)
  }

  /** Stop one background task. */
  async stopBackground(sessionId: string, taskId: string): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    const rows = this.backgrounds.get(sessionId)?.value
      ?? (await this.env.link.background(agentId).catch(() => []))
    const item = rows.find(row => row.id === taskId)
    if (item === undefined) throw new Error(`the agent no longer reports a background task ${taskId}`)
    await this.env.link.stopBackground(agentId, item)
    await this.refreshBackground(sessionId, agentId, true)
    this.env.publish(sessionId)
  }

  /** Rewind the agent to one of its own messages. */
  async rewind(sessionId: string, messageId: string, mode: 'conversation' | 'files' | 'both'): Promise<void> {
    const agentId = this.requireAgent(sessionId)
    await this.env.link.rewind(agentId, messageId, mode)
    this.env.publish(sessionId)
  }

  /**
   * The context attachment a derived Session starts from.
   *
   * The DSH side owns the readable history, so a fork is a *new* Session whose
   * first prompt carries this transcript tail — exactly Paseo's own fork behavior
   * without the daemon having to carry the DSH log.
   *
   * @param sessionId - Session being forked.
   * @param messageId - message to fork after, when the person picked one.
   */
  async forkContext(sessionId: string, messageId?: string): Promise<{ text: string; itemCount: number }> {
    const agentId = this.requireAgent(sessionId)
    return this.env.link.forkContext(agentId, messageId)
  }

  /** Hide one mirrored sub-agent row (the mirror's own "detach"). */
  hideSubagent(sessionId: string, subagentId: string): void {
    const hidden = this.hidden.get(sessionId) ?? new Set<string>()
    hidden.add(subagentId)
    this.hidden.set(sessionId, hidden)
    this.env.publish(sessionId)
  }

  /** Answer the pending interaction of one Session. */
  async answerPending(sessionId: string, answer: AaidPendingAnswer): Promise<void> {
    const pending = this.pending.get(sessionId)
    if (pending === undefined) {
      // Nothing to answer: say so in the diagnostics, because the browser's own card can
      // still be on screen for a request the Host already settled, and a silent refusal
      // looks like a click that did nothing.
      this.env.log.add('warn', `aaid: answer dropped for ${sessionId}: no pending interaction is published`)
      throw new Error('this Session has no pending interaction')
    }
    const port = this.port
    if (port === undefined) throw new Error('the approval bridge is not mounted')
    this.env.log.add('info', `aaid: answer ${String(answer.optionId)} for ${pending.requestId} on ${sessionId}`)
    await port.answer(sessionId, pending, answer)
    this.pending.delete(sessionId)
    this.env.publish(sessionId)
  }

  /** Publish (or clear) the interaction the agent is blocked on. */
  setPending(sessionId: string, pending: AaidPendingView | null): void {
    if (pending === null) this.pending.delete(sessionId)
    else this.pending.set(sessionId, pending)
    this.env.publish(sessionId)
  }

  /** Record the usage of the last finished turn (the turn registry reports it). */
  setUsage(sessionId: string, usage: PaseoAgentUsage | undefined): void {
    const view = usageViewOf(usage)
    if (view === undefined) this.usage.delete(sessionId)
    else this.usage.set(sessionId, view)
  }

  /** Record the provider-side cut points a rewind or fork may target. */
  setTurnBoundaries(sessionId: string, rows: readonly AaidTurnBoundaryView[]): void {
    if (rows.length === 0) this.boundaries.delete(sessionId)
    else this.boundaries.set(sessionId, [...rows])
  }

  /** Record the provider metric rows of the last finished turn. */
  setMetrics(sessionId: string, rows: readonly AaidTurnMetricView[]): void {
    if (rows.length === 0) this.metrics.delete(sessionId)
    else this.metrics.set(sessionId, rows)
  }

  /** Forget a failure after a successful action. */
  clearError(sessionId: string): void {
    if (this.errors.delete(sessionId)) this.env.publish(sessionId)
  }

  /** Re-read the agent snapshot after an action that changed it. */
  private async refreshSnapshot(sessionId: string, agentId: string): Promise<void> {
    const snapshot = await this.env.link.agentControl(agentId)
    if (snapshot !== undefined) this.snapshots.set(sessionId, { at: Date.now(), value: snapshot })
  }

  /** The agent id of one Session, or a readable failure when there is none yet. */
  private requireAgent(sessionId: string): string {
    const agentId = this.env.bindingOf(sessionId)?.paseoAgentId
    if (agentId === undefined) {
      throw new Error('this conversation has not opened its agent yet; send a prompt first')
    }
    return agentId
  }

  /** Record one readable failure on the Session projection. */
  private noteError(sessionId: string, message: string, error: unknown): void {
    this.errors.set(sessionId, `${message}: ${errorMessage(error)}`)
    this.env.publish(sessionId)
  }

  /** Expose the pending view for the approval bridge (request correlation). */
  pendingOf(sessionId: string): AaidPendingView | undefined {
    return this.pending.get(sessionId)
  }

  /** Type marker for the fork result the service returns to the browser. */
  static forkResult(sessionId: string): AaidForkResult {
    return { sessionId }
  }
}
