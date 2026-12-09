/**
 * Locale dictionary of the composer-intake area: namespace `aaid.intake`.
 *
 * The area gets its own namespace instead of extending `aaid` so the composer's
 * copy can be registered, and reloaded, by the module that owns those surfaces —
 * and so the source's own labels resolve outside React (`ctx.locale.bind`), which
 * is where a trigger source runs.
 *
 * Keys stay at two levels (`family.key`); the family prefix is also the render
 * boundary (source rows / the `+` entry / the panel).
 *
 * @module all-agents-in-dsh/client/intake/locales
 */

import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

/** Locale namespace owned by the intake area. */
export const INTAKE_NS = 'aaid.intake'

/**
 * Simplified Chinese dictionary, the key-set source of truth.
 *
 * Word choices follow the conversation, not the harness: the external agent
 * "publishes" its commands, DSH "inserts" text into the composer, and the person
 * "sends" a message.
 */
export const zh = {
  'source.section': '外部 Agent 命令',
  'plus.label': 'Agent 命令',
  'plus.description': '列出外部 Agent 自己发布的命令与 Skill',
  'panel.title': 'Agent 命令与 Skill',
  'panel.description': '这些命令由外部 Agent 自己发布。选中后会插入输入框，由该 Agent 执行。',
  'panel.close': '关闭',
  'panel.search': '搜索命令或 Skill',
  'panel.loading': '正在读取 Agent 的命令列表…',
  'panel.empty': '该 Agent 没有发布任何命令或 Skill。',
  'panel.notStarted': '该 Agent 还没有开始对话。先发送一条消息，之后再列出它的命令。',
  'panel.error': '命令列表读取失败：{error}',
  'panel.kind.command': '命令',
  'panel.kind.skill': 'Skill',
  'panel.count': '{count} 项',
  'panel.noMatch': '没有匹配的项。',
  'panel.insertFailed': '无法插入到输入框：输入框正在提交上一条消息。',
  'panel.noScope': '无法定位这个会话的输入框。',
} as const

/** The namespace's key union (derived from the Chinese table). */
export type IntakeKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'source.section': 'External agent commands',
  'plus.label': 'Agent commands',
  'plus.description': 'List the commands and skills the external agent publishes',
  'panel.title': 'Agent commands & skills',
  'panel.description': 'These are published by the external agent itself. Picking one inserts it into the composer; that agent runs it.',
  'panel.close': 'Close',
  'panel.search': 'Search commands and skills',
  'panel.loading': 'Reading the agent’s command list…',
  'panel.empty': 'This agent publishes no commands or skills.',
  'panel.notStarted': 'This agent has not started yet. Send a message first, then list its commands.',
  'panel.error': 'Could not read the command list: {error}',
  'panel.kind.command': 'Command',
  'panel.kind.skill': 'Skill',
  'panel.count': '{count} items',
  'panel.noMatch': 'No match.',
  'panel.insertFailed': 'Could not insert into the composer: the composer is submitting the previous message.',
  'panel.noScope': 'This Session’s composer could not be located.',
} satisfies Record<IntakeKey, string>

/**
 * Translate function bound to this area's namespace.
 *
 * The same type the slot registry injects as the `t` seat, so the copy is checked
 * wherever it is read — inside a component and outside one alike.
 */
export type IntakeTranslate = TranslateNS<typeof INTAKE_NS>
