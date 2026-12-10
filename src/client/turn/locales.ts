/**
 * Browser-half locale dictionaries for the `aaid-turn` namespace.
 *
 * The turn surfaces own their copy instead of appending to the `aaid` table:
 * everything here is drawn next to native chat and composer chrome, so it moves
 * with those surfaces (queue track, background pill, per-turn metrics, the
 * provider sub-agent footer and the rewind/fork row) rather than with the
 * connection badge and settings page.
 *
 * Keys stay at two levels (`family.key`). The `zh` table is the key-set source
 * of truth and every other table is checked against it, so a missing translation
 * is a compile error rather than an English string leaking into a Chinese UI.
 *
 * @module all-agents-in-dsh/client/turn/locales
 */

/** Locale namespace owned by the turn surfaces. */
export const TURN_NS = 'aaid-turn'

/**
 * Simplified Chinese dictionary, the key-set source of truth.
 *
 * Copy rule for this namespace: name the external agent's own object ("外部
 * Agent", "外部队列") wherever the native UI next to it means the DSH side, so
 * a person never has to guess which of the two queues/agents they are looking at.
 *
 * `as const` keeps the keys literal so {@link AaidTurnKey} can be derived.
 */
export const zh = {
  // ------------------------------------------------------------- queue track
  'queue.title': '等待发送',
  'queue.count': '{count} 条',
  'queue.summary': '{count} 条等待发送',
  'queue.expand': '展开全部 {count} 条',
  'queue.collapse': '收起队列',
  'queue.held': '已暂停',
  'queue.heldHint': 'Stop 暂停了外部 Agent 的队列；下一条消息发出后会继续。',
  'queue.sender.agent': 'Agent',
  'queue.sender.notification': '通知',
  'queue.sender.other': '外部',
  'queue.senderAria': '来自 {sender}',
  'queue.state.dispatching': '正在发送',
  'queue.sendNow': '立即发送（打断当前回合）',
  'queue.steer': '引导当前回合',
  'queue.withdraw': '撤回',
  'queue.failed': '队列操作没有完成：{error}',

  'action.failed': '操作没有完成：{error}',

  // -------------------------------------------------------- background tasks
  'bg.title': '后台任务',
  'bg.pill': '{count} 个后台任务',
  'bg.pillAria': '{count} 个后台任务，展开列表',
  'bg.confirm': '确认停止',
  'bg.stopAria': '停止 {title}',
  'bg.failed': '停止后台任务没有完成：{error}',

  // ---------------------------------------------------------- turn metrics
  'metrics.aria': '这一轮的指标',
  'metrics.in': '输入 {value}',
  'metrics.out': '输出 {value}',
  'metrics.cached': '缓存 {value}',
  'metrics.cost': '费用 {value}',
  'metrics.k': '{value}K',
  'metrics.m': '{value}M',
  'metrics.separator': ' · ',

  // --------------------------------------------------- provider sub-agents
  'sub.title': '外部子 Agent',
  'sub.count': '{count} 个',
  'sub.aria': '外部 Agent 的子 Agent 列表',
  'sub.untitled': '未命名子 Agent',
  'sub.hide': '隐藏 {title}',
  'sub.status.running': '运行中',
  'sub.status.completed': '已完成',
  'sub.status.failed': '失败',
  'sub.status.canceled': '已取消',
  'sub.failed': '隐藏子 Agent 没有完成：{error}',

  // ------------------------------------------------------------ rewind/fork
  'rewind.action': '从这里回滚 Agent',
  'rewind.mode.conversation': '只回滚对话',
  'rewind.mode.files': '只回滚文件',
  'rewind.mode.both': '回滚对话和文件',
  'rewind.hint.conversation': '外部 Agent 忘掉这之后的对话，工作区文件保持原样。',
  'rewind.hint.files': '把工作区文件恢复到这一刻，对话保持原样。',
  'rewind.hint.both': '对话和文件都回到这一刻。',
  'rewind.note': '回滚只作用于外部 Agent；DSH 这边仍然保留完整记录。',
  'rewind.unavailable': '外部 Agent 还没有报告这一轮的可回滚位置。',
  'fork.action': '从这里派生子会话',
  'fork.busy': '正在读取上下文…',
  'fork.preamble': '以下是从原会话派生出的上下文，请在此基础上继续。',
  'fork.failed': '派生子会话没有完成：{error}',
  'fork.empty': '外部 Agent 没有返回可派生的上下文。',
} as const

/** Union of this namespace's localization keys. */
export type AaidTurnKey = keyof typeof zh

/** English dictionary, checked for completeness against {@link zh}. */
export const en: Record<AaidTurnKey, string> = {
  'queue.title': 'Waiting to send',
  'queue.count': '{count}',
  'queue.summary': '{count} waiting to send',
  'queue.expand': 'Show all {count}',
  'queue.collapse': 'Collapse the queue',
  'queue.held': 'Paused',
  'queue.heldHint': 'Stop paused the agent\'s queue; it resumes with the next prompt.',
  'queue.sender.agent': 'Agent',
  'queue.sender.notification': 'Notification',
  'queue.sender.other': 'External',
  'queue.senderAria': 'from {sender}',
  'queue.state.dispatching': 'Sending',
  'queue.sendNow': 'Send now (interrupts the running turn)',
  'queue.steer': 'Steer into the running turn',
  'queue.withdraw': 'Withdraw',
  'queue.failed': 'The queue action did not complete: {error}',

  'action.failed': 'The action did not complete: {error}',

  'bg.title': 'Background tasks',
  'bg.pill': '{count} background tasks',
  'bg.pillAria': '{count} background tasks, open the list',
  'bg.confirm': 'Confirm',
  'bg.stopAria': 'Stop {title}',
  'bg.failed': 'Stopping the task did not complete: {error}',

  'metrics.aria': 'Metrics for this turn',
  'metrics.in': '{value} in',
  'metrics.out': '{value} out',
  'metrics.cached': '{value} cached',
  'metrics.cost': 'cost {value}',
  'metrics.k': '{value}K',
  'metrics.m': '{value}M',
  'metrics.separator': ' · ',

  'sub.title': 'Provider sub-agents',
  'sub.count': '{count}',
  'sub.aria': 'Sub-agents reported by the external agent',
  'sub.untitled': 'Untitled sub-agent',
  'sub.hide': 'Hide {title}',
  'sub.status.running': 'Running',
  'sub.status.completed': 'Completed',
  'sub.status.failed': 'Failed',
  'sub.status.canceled': 'Canceled',
  'sub.failed': 'Hiding the sub-agent did not complete: {error}',

  'rewind.action': 'Rewind the agent to here',
  'rewind.mode.conversation': 'Conversation only',
  'rewind.mode.files': 'Files only',
  'rewind.mode.both': 'Conversation and files',
  'rewind.hint.conversation': 'The agent forgets everything after this point; workspace files stay as they are.',
  'rewind.hint.files': 'Workspace files return to this point; the conversation stays as it is.',
  'rewind.hint.both': 'Both the conversation and the files return to this point.',
  'rewind.note': 'This rewinds the external agent only; the DSH transcript keeps its history.',
  'rewind.unavailable': 'The agent has not reported a rewind point for this turn.',
  'fork.action': 'Derive a session from here',
  'fork.busy': 'Reading the context…',
  'fork.preamble': 'The context below was carried over from the parent conversation; continue from it.',
  'fork.failed': 'Deriving the session did not complete: {error}',
  'fork.empty': 'The agent returned no context to derive from.',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy owned by the AAID turn surfaces. */
    'aaid-turn': AaidTurnKey
  }
}
