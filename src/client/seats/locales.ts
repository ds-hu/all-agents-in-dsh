/**
 * Locale dictionaries for the composer seats (`aaid.seats`).
 *
 * Why a namespace of their own instead of extending `aaid`: the seats are one
 * area with one owner (this directory). They mount on every conversation, so
 * their registration runs before the rest of the browser half has decided
 * anything, and a broken key in the settings page must not be able to take the
 * composer down with it. A separate namespace also keeps this area's key union
 * out of the chat-row vocabulary, which is what lets the seats be moved or
 * disabled as a unit.
 *
 * Copy rules:
 * * `zh` is the key-set source of truth; `en` is checked against it, so a key
 *   added on one side is a compile error on the other.
 * * Every user-visible string of the three seats (model, permission, feature
 *   controls), of the `/agent` command and of the native fallbacks lives here.
 * * The native permission branch restates the shipped preset copy instead of
 *   importing it: the browser bundle may import only *types* from feature
 *   packages, never their runtime dictionaries. The wording deliberately tracks
 *   the shipped `permission.access` dictionary so a person cannot tell which
 *   entry drew the chip.
 *
 * @module all-agents-in-dsh/client/seats/locales
 */

import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

/** Locale namespace owned by the composer seats. */
export const NS = 'aaid.seats'

/**
 * Simplified Chinese dictionary, the key-set source of truth.
 *
 * `as const` keeps the keys literal so {@link AaidSeatsKey} can be derived.
 */
export const zh = {
  'seat.locked': '会话正在提交，稍后再试',
  'seat.busy': '正在应用…',
  'seat.back': '返回',
  'seat.cancel': '取消',
  'seat.close': '关闭',

  'model.seat': '模型：{name}',
  'model.section.agent': '智能体',
  'model.section.thinking': '思考级别',
  'model.thinking.default': '默认',
  'model.hint.newSession': '需新建会话',
  'model.hint.loading': '正在读取模型',
  'model.hint.failed': '模型列表读取失败',
  'model.hint.unavailable': '不可用',
  'model.hint.legacy': '旧版',
  'model.chip.pickAgent': '选择智能体（{count} 个可用）',
  'model.state.loading': '正在读取模型…',
  'model.state.empty': '没有可选的模型',
  'model.state.noDirectory': '原生模型目录不可用',
  'model.failure': '切换模型失败：{message}',
  'model.failure.preStart': '开始前无法切换模型：原生模型目录不可用',
  'model.unknownAgent': '未知智能体',
  'model.more': '更多…（/model）',

  'mode.seat': '权限：{name}',
  'mode.section': '权限',
  'mode.none': '无权限模式',
  'mode.state.loading': '正在读取权限…',
  'mode.state.empty': '没有可选的权限模式',
  'mode.hint.started': '发送第一条消息后可切换',
  'mode.failure': '切换权限失败：{message}',
  'mode.unattended.badge': '无人值守',
  'mode.unattended.confirm.title': '启用无人值守模式？',
  'mode.unattended.confirm.description': '无人值守模式下该智能体不再逐步向你确认操作，可以直接执行更多动作。仅在你信任接下来的任务时使用。',
  'mode.unattended.confirm.acknowledge': '我已了解风险，并愿意继续',
  'mode.unattended.confirm.enable': '启用无人值守',

  'preset.readOnly': '仅可查看',
  'preset.workspaceWrite': '工作区内修改',
  'preset.fullAccess': '完全权限',
  'preset.auto.label': '自动审查',
  'preset.auto.badge': 'EXP',
  'preset.auto.description': '无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。',
  'preset.confirm.title': '确认启用完全权限？',
  'preset.confirm.description': '启用完全权限后，新会话将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任后续任务时使用。',
  'preset.confirm.acknowledge': '我已了解风险，并愿意继续',
  'preset.confirm.enable': '启用完全权限',
  'preset.auto.confirm.title': '确认启用自动审查（实验）？',
  'preset.auto.confirm.description': '自动审查不使用沙箱。每次原生工具调用和 PTC 内层调用前，都会由与当前 agent 相同的模型进行审查；审查拒绝的调用由你批准或拒绝。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 token。',
  'preset.auto.confirm.acknowledge': '我已了解这些风险，并愿意继续',
  'preset.auto.confirm.enable': '启用自动审查',

  'feature.section': '智能体开关',
  'feature.toggle': '切换「{name}」',
  'feature.choose': '选择「{name}」',
  'feature.failure': '「{name}」切换失败：{message}',

  'command.label': '智能体',
  'command.description': '切换外部智能体，并选择它的模型',
  'command.search.placeholder': '搜索智能体或模型',
  'command.search.empty': '没有可用的外部智能体',
  'command.search.noResults': '没有匹配的智能体或模型',
  'command.started': '会话已开始，智能体不能更换',
  'command.badge.legacy': '旧版',
} as const

/** Every key of the seats namespace. */
export type AaidSeatsKey = keyof typeof zh

/** English dictionary, checked for completeness against {@link zh}. */
export const en: Record<AaidSeatsKey, string> = {
  'seat.locked': 'The conversation is busy; try again in a moment',
  'seat.busy': 'Applying…',
  'seat.back': 'Back',
  'seat.cancel': 'Cancel',
  'seat.close': 'Close',

  'model.seat': 'Model: {name}',
  'model.section.agent': 'Agents',
  'model.section.thinking': 'Reasoning effort',
  'model.thinking.default': 'Default',
  'model.hint.newSession': 'Start a new conversation',
  'model.hint.loading': 'Loading models',
  'model.hint.failed': 'Model list unavailable',
  'model.hint.unavailable': 'Unavailable',
  'model.hint.legacy': 'Legacy',
  'model.chip.pickAgent': 'Pick an agent ({count} available)',
  'model.state.loading': 'Loading models…',
  'model.state.empty': 'No models available',
  'model.state.noDirectory': 'The native model directory is unavailable',
  'model.failure': 'Could not switch models: {message}',
  'model.failure.preStart': 'Cannot switch models before the conversation starts: the native model directory is unavailable',
  'model.unknownAgent': 'Unknown agent',
  'model.more': 'More… (/model)',

  'mode.seat': 'Permissions: {name}',
  'mode.section': 'Permissions',
  'mode.none': 'No permission mode',
  'mode.state.loading': 'Loading permissions…',
  'mode.state.empty': 'No permission modes available',
  'mode.hint.started': 'Available after the first message',
  'mode.failure': 'Could not switch permissions: {message}',
  'mode.unattended.badge': 'Unattended',
  'mode.unattended.confirm.title': 'Enable unattended mode?',
  'mode.unattended.confirm.description': 'In unattended mode this agent stops asking you to confirm steps and can perform more actions directly. Only use it when you trust the work ahead.',
  'mode.unattended.confirm.acknowledge': 'I understand the risks and want to continue',
  'mode.unattended.confirm.enable': 'Enable unattended mode',

  'preset.readOnly': 'Read Only',
  'preset.workspaceWrite': 'Workspace Write',
  'preset.fullAccess': 'Full access',
  'preset.auto.label': 'Auto review',
  'preset.auto.badge': 'EXP',
  'preset.auto.description': 'Run without a sandbox after an experimental same-model review of every native tool call and PTC inner call.',
  'preset.confirm.title': 'Enable Full access?',
  'preset.confirm.description': 'Full access lets new sessions reduce confirmation steps and perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust subsequent tasks.',
  'preset.confirm.acknowledge': 'I understand the risks and want to continue',
  'preset.confirm.enable': 'Enable Full access',
  'preset.auto.confirm.title': 'Enable Auto review (experimental)?',
  'preset.auto.confirm.description': 'Auto review runs without a sandbox. Before every native tool call and PTC inner call, the same model as the current agent reviews whether to allow it; you approve or reject each call it denies. This feature is experimental, can falsely allow or deny actions, and uses additional tokens.',
  'preset.auto.confirm.acknowledge': 'I understand these risks and want to continue',
  'preset.auto.confirm.enable': 'Enable Auto review',

  'feature.section': 'Agent controls',
  'feature.toggle': 'Toggle {name}',
  'feature.choose': 'Choose {name}',
  'feature.failure': 'Could not change {name}: {message}',

  'command.label': 'Agent',
  'command.description': 'Switch the external agent and pick one of its models',
  'command.search.placeholder': 'Search agents or models',
  'command.search.empty': 'No external agents available',
  'command.search.noResults': 'No matching agent or model',
  'command.started': 'The conversation has started; the agent cannot change',
  'command.badge.legacy': 'Legacy',
}

/**
 * Translator face of one seat component.
 *
 * Derived from the merged namespace so `t` accepts exactly this dictionary —
 * a renamed key fails at the call site instead of rendering a raw key.
 */
export type SeatTranslate = TranslateNS<typeof NS>

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy owned by the composer seats. */
    'aaid.seats': AaidSeatsKey
  }
}
