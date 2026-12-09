/**
 * Durability: what an AAID Session writes into its own log.
 *
 * Two different things are persisted for two different readers.
 *
 * * **The Host** needs to know which external agent a Session already opened,
 *   on the first step after a restart. That answer lives in the plugin's state
 *   file ({@link file://./state.ts}) — the adapter must be able to ask before it
 *   is legal to read the Session log, and losing it must degrade to "open a new
 *   agent", never to a failed step.
 * * **The browser** needs durable rows: the plan the external agent keeps
 *   updating, the notices it raised (mode and model switches, errors), and one
 *   summary row per finished turn. Those are written as *plugin records* on the
 *   Session, which is the only way a third party may add an ignorable event: a
 *   bare `session.append()` of an unrecognized type makes the Session refuse to
 *   reload.
 *
 * @module all-agents-in-dsh/host/sink
 */

import { randomUUID } from 'node:crypto'
import { appendPluginRecord } from '@deepseek-ai/dsh-session'
// Side-effect import: the PluginRecordMap merge that types `appendPluginRecord`.
import './records.js'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  BINDING_RECORD,
  NOTICE_RECORD,
  PLAN_RECORD,
  TURN_RECORD,
  type AaidAgentBinding,
  type AaidNoticeKind,
  type AaidNoticeLevel,
  type AaidPlanItem,
} from '../shared/events.js'
import type { AaidTurnBoundaryView, AaidTurnMetricView } from '../shared/control.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoUsage } from './paseo/model.js'
import { MAX_BINDINGS, writeState, type AaidStateFile, type PersistedBinding } from './state.js'
import type { TurnSink } from './turns.js'

/** Agent shape this sink needs; declared structurally to keep imports honest. */
interface AgentLike {
  readonly session?: Session
}

/** How long state-file writes are coalesced. */
const FLUSH_DELAY_MS = 400

/**
 * The control plane's per-turn projections, as the sink sees them.
 *
 * Kept as an optional port because they are the one thing here that is *not*
 * durable: usage and metric rows describe the last finished turn and live in the
 * control plane's memory, so the sink forwards them instead of appending anything.
 * A Host that mounts no control plane (a unit test) simply omits them.
 */
export interface TurnProjectionPort {
  /** Record the last finished turn's usage. */
  setUsage(sessionId: string, usage: PaseoUsage | undefined): void
  /** Record the provider's metric rows for the last finished turn. */
  setMetrics(sessionId: string, rows: readonly AaidTurnMetricView[]): void
  /** Record the provider-side cut points a rewind or fork may target. */
  setTurnBoundaries(sessionId: string, rows: readonly AaidTurnBoundaryView[]): void
}

/**
 * Writes the durable projection of one AAID conversation.
 */
export class SessionSink implements TurnSink {
  private bindings: Record<string, PersistedBinding>
  private catalog: AaidStateFile['catalog']
  private flushTimer: NodeJS.Timeout | undefined

  /**
   * @param state - the document loaded at Host start.
   * @param log - diagnostics sink for failed appends and writes.
   * @param resolveAgent - live Agent lookup by Session id.
   * @param onSessionChanged - notifies the browser that a Session's projection changed.
   * @param projection - the control plane's footer projection, when one is mounted.
   */
  constructor(
    state: AaidStateFile,
    private readonly log: DiagnosticLog,
    private readonly resolveAgent: (sessionId: string) => unknown,
    private readonly onSessionChanged: (sessionId: string) => void,
    private readonly projection?: TurnProjectionPort | undefined,
  ) {
    this.bindings = { ...state.bindings }
    this.catalog = state.catalog
  }

  /**
   * Adopt the document read at Host start.
   *
   * @param state - freshly read state file.
   */
  replaceState(state: AaidStateFile): void {
    this.bindings = { ...state.bindings }
    this.catalog = state.catalog
  }

  /** The binding recorded for one Session, if any. */
  lastBinding(sessionId: string): AaidAgentBinding | undefined {
    const entry = this.bindings[sessionId]
    if (entry === undefined) return undefined
    const { updatedAt: _updatedAt, ...binding } = entry
    return binding
  }

  /** Every Session this Host currently remembers a binding for. */
  bindingCount(): number {
    return Object.keys(this.bindings).length
  }

  /** Append a binding record and remember the binding for the next step. */
  publishBinding(sessionId: string, phase: 'opened' | 'changed' | 'closed', binding?: AaidAgentBinding): void {
    const previous = this.lastBinding(sessionId)
    const current = binding ?? previous
    if (current !== undefined && phase !== 'closed') {
      if (previous === undefined || !sameBinding(previous, current)) {
        this.bindings[sessionId] = { ...current, updatedAt: Date.now() }
        this.trim()
        this.schedulePersist()
      }
    }
    if (phase === 'closed') {
      delete this.bindings[sessionId]
      this.schedulePersist()
    }
    this.append(sessionId, BINDING_RECORD, {
      phase,
      ...(current === undefined ? {} : { binding: current }),
    })
  }

  /** Append a plan snapshot; the newest one is what the plan row renders. */
  publishPlan(sessionId: string, items: readonly AaidPlanItem[], paseoAgentId?: string): void {
    this.append(sessionId, PLAN_RECORD, {
      planId: randomUUID(),
      ...(paseoAgentId === undefined ? {} : { paseoAgentId }),
      items: [...items],
      at: Date.now(),
    })
  }

  /** Append one notice row. */
  publishNotice(sessionId: string, level: AaidNoticeLevel, kind: AaidNoticeKind, message: string): void {
    this.append(sessionId, NOTICE_RECORD, {
      noticeId: randomUUID(),
      level,
      kind,
      message,
      at: Date.now(),
    })
  }

  /** Append one finished-turn summary row. */
  publishTurn(sessionId: string, record: {
    turnId?: string
    inputTokens?: number
    cachedInputTokens?: number
    outputTokens?: number
    totalCostUsd?: number
    outcome: 'completed' | 'canceled' | 'failed'
  }): void {
    this.append(sessionId, TURN_RECORD, { ...record, at: Date.now() })
  }

  /** Forward the last finished turn's usage to the control plane's footer. */
  setUsage(sessionId: string, usage: PaseoUsage | undefined): void {
    this.projection?.setUsage(sessionId, usage)
  }

  /** Forward the provider's metric rows to the control plane's footer. */
  setMetrics(sessionId: string, rows: readonly AaidTurnMetricView[]): void {
    this.projection?.setMetrics(sessionId, rows)
  }

  /** Forward the provider-side cut points to the control plane. */
  setTurnBoundaries(sessionId: string, rows: readonly AaidTurnBoundaryView[]): void {
    this.projection?.setTurnBoundaries(sessionId, rows)
  }

  /** Publish "something about this Session changed" to the browser. */
  sessionChanged(sessionId: string): void {
    this.onSessionChanged(sessionId)
  }

  /** Flush and release the pending state write. */
  async dispose(): Promise<void> {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    await this.persist()
  }

  /** Append one plugin record, tolerating a Session that is not live. */
  private append(sessionId: string, record: string, payload: unknown): void {
    const session = this.sessionOf(sessionId)
    if (session === undefined) {
      this.log.add('debug', `aaid: no live Session ${sessionId} for record ${record}`)
      return
    }
    try {
      appendPluginRecord(session, record as never, payload as never)
      this.onSessionChanged(sessionId)
    } catch (error) {
      this.log.add('warn', `aaid: appending ${record} failed: ${String(error)}`)
    }
  }

  /** Resolve the Session behind one live Agent. */
  private sessionOf(sessionId: string): Session | undefined {
    const agent = this.resolveAgent(sessionId) as AgentLike | undefined
    return agent?.session
  }

  /** Keep the binding table bounded. */
  private trim(): void {
    const entries = Object.entries(this.bindings)
    if (entries.length <= MAX_BINDINGS) return
    entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt)
    this.bindings = Object.fromEntries(entries.slice(0, MAX_BINDINGS))
  }

  /** Coalesce writes so a burst of events touches the disk once. */
  private schedulePersist(): void {
    if (this.flushTimer !== undefined) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      void this.persist()
    }, FLUSH_DELAY_MS)
    this.flushTimer.unref?.()
  }

  /** Write the current document. */
  private async persist(): Promise<void> {
    await writeState({ version: 1, catalog: this.catalog, bindings: this.bindings }, this.log)
  }
}

/** Whether two bindings describe the same external agent and settings. */
function sameBinding(left: AaidAgentBinding, right: AaidAgentBinding): boolean {
  return left.agentKind === right.agentKind
    && left.paseoAgentId === right.paseoAgentId
    && left.model === right.model
    && left.modeId === right.modeId
    && left.thinkingOptionId === right.thinkingOptionId
}
