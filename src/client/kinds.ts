/**
 * Chat-row definitions for the plugin's two record kinds.
 *
 * DSH's Chat transcript is assembled by a Conversation Definition per business
 * concept: a `match` function recognizes the Session events that belong to the
 * concept, `start`/`update` fold them into a state, and `buildViewNode` turns
 * that state into one render node. Registering a Definition is how a plugin adds
 * a native-looking row without touching the shipped surface.
 *
 * Two concepts live here:
 * * the external agent's **plan** — one row per Session, replaced on every plan
 *   update so the row always shows the newest checklist;
 * * one **notice** per provider event (model switch, permission prompt,
 *   connection failure) — its own row, since notices are append-only.
 *
 * Both read *plugin records* (`src/shared/events.ts`), which arrive as ordinary
 * wire events with an unknown `type`; hence the widened string comparisons
 * instead of a switch over the shipped event union.
 *
 * @module all-agents-in-dsh/client/kinds
 */

import type { ChatConversationViewNode, ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationMatchResult,
  ConversationNodeContext,
  ConversationNodeDefinition,
  ConversationStartMatch,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AaidNoticeKind, AaidNoticeLevel, AaidPlanItem } from '../shared/events.js'
import { NOTICE_RECORD, PLAN_RECORD } from '../shared/events.js'

/** View kind of the plan row (also the keyed `conversation.chat.node` entry key). */
export const PLAN_KIND = 'aaid-plan'
/** View kind of one notice row. */
export const NOTICE_KIND = 'aaid-notice'

/** State folded from plan records. */
interface PlanState {
  /** Complete plan after the newest update. */
  readonly items: readonly AaidPlanItem[]
}

/** State folded from one notice record. */
interface NoticeState {
  readonly level: AaidNoticeLevel
  readonly kind: AaidNoticeKind
  readonly message: string
}

/**
 * Payload of the plan row.
 *
 * Declared here and merged into the Chat payload registry below, which is what
 * makes `ChatNode<'aaid-plan'>` a typed handle in the renderer.
 */
export interface AaidPlanChatData {
  readonly items: readonly AaidPlanItem[]
}

/** Payload of one notice row. */
export interface AaidNoticeChatData {
  readonly level: AaidNoticeLevel
  readonly kind: AaidNoticeKind
  readonly message: string
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'aaid-plan': AaidPlanChatData
    'aaid-notice': AaidNoticeChatData
  }
}

/** Empty plan state: a malformed record keeps the row blank instead of stale. */
const EMPTY_PLAN: PlanState = { items: [] }

/** Whether a wire value is a plain object we can probe. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read the event type as a plain string; plugin record types are not in the shipped union. */
function eventType(event: { readonly type: unknown }): string {
  return typeof event.type === 'string' ? event.type : ''
}

/** Read one event's plugin-record payload. */
function eventData(event: { readonly data: unknown }): Record<string, unknown> | undefined {
  return isRecord(event.data) ? event.data : undefined
}

/** The three plan-item statuses a provider may report. */
const PLAN_STATUSES = ['pending', 'in_progress', 'completed'] as const

/**
 * Normalize one plan item from a record.
 *
 * Providers are free to add fields; a row without usable text or status is
 * skipped rather than rendered as a blank line.
 *
 * @param value - wire value.
 * @returns the item, or undefined when unusable.
 */
function parsePlanItem(value: unknown): AaidPlanItem | undefined {
  if (!isRecord(value)) return undefined
  const text = value['text']
  if (typeof text !== 'string' || text === '') return undefined
  const status = PLAN_STATUSES.find(candidate => candidate === value['status'])
  if (status === undefined) return undefined
  const id = typeof value['id'] === 'string' ? value['id'] : undefined
  const activeForm = typeof value['activeForm'] === 'string' ? value['activeForm'] : undefined
  return {
    text,
    status,
    ...(id === undefined ? {} : { id }),
    ...(activeForm === undefined ? {} : { activeForm }),
  }
}

/**
 * Read one plan state from a plan record.
 *
 * @param data - plugin-record payload.
 * @returns the folded state, or undefined when the payload is not a plan.
 */
function planStateOf(data: Record<string, unknown> | undefined): PlanState | undefined {
  if (data === undefined) return undefined
  const raw = data['items']
  if (!Array.isArray(raw)) return undefined
  const items = raw.map(parsePlanItem).filter((item): item is AaidPlanItem => item !== undefined)
  return { items }
}

/** The three notice severities a provider may report. */
const NOTICE_LEVELS = ['info', 'warning', 'error'] as const

/** The six notice subjects the Host classifies. */
const NOTICE_KINDS = ['connection', 'permission', 'model', 'mode', 'thinking', 'generic'] as const

/**
 * Read one notice state from a notice record.
 *
 * @param data - plugin-record payload.
 * @returns the folded state, or undefined when the payload is not a notice.
 */
function noticeStateOf(data: Record<string, unknown> | undefined): NoticeState | undefined {
  if (data === undefined) return undefined
  const message = data['message']
  if (typeof message !== 'string' || message === '') return undefined
  const level = NOTICE_LEVELS.find(candidate => candidate === data['level']) ?? 'info'
  const kind = NOTICE_KINDS.find(candidate => candidate === data['kind']) ?? 'generic'
  return { level, kind, message }
}

/**
 * Plan Definition: one row per Session, anchored at the first plan record.
 *
 * Every later plan record folds through `update`, which is why the row shows the
 * agent's *current* checklist instead of a growing history of them.
 */
export const planDefinition: ConversationNodeDefinition<PlanState> = {
  kind: PLAN_KIND,
  target: 'chat',
  match(event): ConversationMatchResult | null {
    if (eventType(event) !== PLAN_RECORD) return null
    return { id: 'plan', role: 'start' }
  },
  start(_context: ConversationNodeContext<PlanState>, match: ConversationStartMatch): PlanState {
    return planStateOf(eventData(match.event)) ?? EMPTY_PLAN
  },
  update(context, match): PlanState {
    // A malformed update keeps the previous checklist: dropping it to empty
    // would hide a plan that is still active.
    return planStateOf(eventData(match.event)) ?? context.state
  },
  buildViewNode(context: ConversationNodeContext<PlanState>): ChatConversationViewNode | null {
    const start = context.start
    const state = context.state
    if (start === undefined || state === undefined || state.items.length === 0) return null
    return {
      key: context.key,
      kind: PLAN_KIND,
      id: context.id,
      target: 'chat',
      data: { items: state.items } satisfies AaidPlanChatData,
      anchorSeq: start.event.seq,
      location: start.location,
      visibility: 'visible',
    }
  },
}

/**
 * Notice Definition: one row per notice.
 *
 * `noticeId` is used when the Host supplied one, so the same notice replayed by
 * a windowed history keeps its identity; the log sequence is the fallback and is
 * unique on its own.
 */
export const noticeDefinition: ConversationNodeDefinition<NoticeState> = {
  kind: NOTICE_KIND,
  target: 'chat',
  match(event): ConversationMatchResult | null {
    if (eventType(event) !== NOTICE_RECORD) return null
    const data = eventData(event)
    const noticeId = data !== undefined && typeof data['noticeId'] === 'string' ? data['noticeId'] : undefined
    return { id: noticeId ?? `seq-${String(event.seq)}`, role: 'start' }
  },
  start(_context: ConversationNodeContext<NoticeState>, match: ConversationStartMatch): NoticeState {
    return noticeStateOf(eventData(match.event)) ?? { level: 'info', kind: 'generic', message: '' }
  },
  update(context, match): NoticeState {
    // Notices are append-only; an update match can only be a malformed re-read.
    return noticeStateOf(eventData(match.event)) ?? context.state
  },
  buildViewNode(context: ConversationNodeContext<NoticeState>): ChatConversationViewNode | null {
    const start = context.start
    const state = context.state
    if (start === undefined || state === undefined || state.message === '') return null
    return {
      key: context.key,
      kind: NOTICE_KIND,
      id: context.id,
      target: 'chat',
      data: { level: state.level, kind: state.kind, message: state.message } satisfies AaidNoticeChatData,
      anchorSeq: start.event.seq,
      location: start.location,
      visibility: 'visible',
    }
  },
}

/** The typed handle a renderer receives for one row. */
export type AaidPlanNode = ChatNode<'aaid-plan'>
/** The typed handle a notice renderer receives. */
export type AaidNoticeNode = ChatNode<'aaid-notice'>
