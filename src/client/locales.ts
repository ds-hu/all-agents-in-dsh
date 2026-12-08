/**
 * Browser-half locale dictionaries for the `aaid` namespace.
 *
 * Every user-visible string this bundle draws lives here: chat rows, tool
 * cards, the session badge and the settings page. The Host half never localizes
 * (Host text can be sent to any client and must stay language-neutral), so the
 * browser owns all copy.
 *
 * Keys stay at two levels (`family.key`) so the namespace reads as a flat table;
 * the family prefix is also the component boundary (plan / notice / tool /
 * badge / settings).
 *
 * @module all-agents-in-dsh/client/locales
 */

/** Locale namespace owned by the browser half. */
export const NS = 'aaid'

/**
 * Simplified Chinese dictionary, the key-set source of truth.
 *
 * `as const` keeps the keys literal so {@link AaidKey} can be derived; the
 * English table is then checked for completeness against it.
 */
export const zh = {
  'app.title': '全部 Agent in DSH',

  'plan.title': '执行计划',
  'plan.progress': '已完成 {done}/{total}',
  'plan.active': '{count} 项进行中',
  'plan.pending': '待处理',
  'plan.inProgress': '进行中',
  'plan.completed': '已完成',

  'notice.info': '提示',
  'notice.warning': '注意',
  'notice.error': '错误',
  'notice.connection': '连接',
  'notice.disconnected': '连接中断',
  'notice.permission': '权限',
  'notice.model': '模型',
  'notice.mode': '模式',
  'notice.thinking': '推理',
  'notice.generic': '通知',

  'tool.shell': '运行命令',
  'tool.read': '读取文件',
  'tool.edit': '修改文件',
  'tool.write': '写入文件',
  'tool.search': '搜索',
  'tool.fetch': '抓取网页',
  'tool.task': '子 Agent',
  'tool.generic': '工具调用',
  'tool.running': '运行中…',
  'tool.failed': '失败',
  'tool.input': '输入',
  'tool.output': '输出',
  'tool.copy': '复制',
  'tool.copied': '复制成功',
  'tool.expand': '… 其余 {count} 行',
  'tool.collapse': '收起',
  'tool.expandAria': '展开其余 {count} 行',
  'tool.collapseAria': '收起',
  'tool.window': '显示 {shown} / {total} 行',
  'tool.files': '{count} 个文件',
  'tool.pathsSummary': '显示 {shown} / 共 {total} 个路径',
  'tool.matchesSummary': '显示 {shown} / 共 {total} 处匹配，{files} 个文件',
  'tool.results': '{count} 个结果',
  'tool.noResults': '无结果',
  'tool.noOutput': '无输出',
  'tool.exit': '退出码 {code}',
  'tool.signal': '信号 {signal}',
  'tool.noExitCode': '未正常退出',
  'tool.commandLine': '命令第 {index} 行',
  'tool.failedState': '失败',
  'tool.doneState': '已完成',
  'tool.truncated': '… 已截断，共 {count} 字符',
  'tool.truncatedContent': '内容已截断',
  'tool.truncatedSources': '来源已截断',
  'tool.http': 'HTTP',
  'tool.footnotes': '脚注',
  'tool.code': '代码',
  'tool.wrap': '自动换行',
  'tool.unwrap': '取消自动换行',

  'badge.running': '运行中',
  'badge.ready': '就绪',
  'badge.error': '出错',
  'badge.cancel': '取消本轮',
  'badge.canceling': '正在取消…',

  'settings.title': '连接',
  'settings.description': '通过本机 Paseo 守护进程，在 DSH 会话里直接对话 Codex、Claude Code、Antigravity 和 Cursor。',
  'settings.daemon': '守护进程地址',
  'settings.daemonPlaceholder': 'host:port / ws://host:port / socket 路径',
  'settings.save': '保存',
  'settings.saving': '保存中…',
  'settings.connected': '已连接',
  'settings.disconnected': '未连接',
  'settings.connecting': '正在连接…',
  'settings.connect': '连接',
  'settings.disconnect': '断开',
  'settings.refresh': '刷新',
  'settings.refreshing': '刷新中…',
  'settings.version': '守护进程版本',
  'settings.agents': 'Agent',
  'settings.agentsHint': '关闭某个 Agent 后，它不会出现在新会话的 Agent 选择里。',
  'settings.enableAgent': '启用 {agent}',
  'settings.ready': '就绪',
  'settings.loading': '加载中',
  'settings.unavailable': '不可用',
  'settings.error': '错误',
  'settings.docs': '配置说明',
  'settings.models': '{count} 个模型',
  'settings.modes': '{count} 个模式',
  'settings.noAgents': '守护进程还没有返回 Agent 列表。检查地址与密码环境变量后点“刷新”。',
  'settings.actionFailed': '操作没有完成。请检查守护进程日志后重试。',
  'settings.configUnavailable': '当前配置文件不可编辑，无法在此修改设置。',
  'settings.rows': '聊天记录',
  'settings.showPlan': '显示执行计划',
  'settings.showPlanHint': '把外部 Agent 的待办计划渲染成 DSH 聊天里的计划行。',
  'settings.showNotices': '显示连接提示',
  'settings.showNoticesHint': '模型切换、权限请求、连接失败等事件会在聊天里留一条提示。',
  'settings.loopbackOnly': '这些接口只监听本机回环地址。',
}

/** Union of this namespace's localization keys. */
export type AaidKey = keyof typeof zh

/**
 * English dictionary, checked exhaustive against {@link zh}.
 *
 * `Record<AaidKey, string>` rejects both a missing key and a stray one, so the
 * two tables cannot drift.
 */
export const en: Record<AaidKey, string> = {
  'app.title': 'All Agents in DSH',

  'plan.title': 'Plan',
  'plan.progress': '{done}/{total} done',
  'plan.active': '{count} in progress',
  'plan.pending': 'Pending',
  'plan.inProgress': 'In progress',
  'plan.completed': 'Completed',

  'notice.info': 'Info',
  'notice.warning': 'Warning',
  'notice.error': 'Error',
  'notice.connection': 'Connection',
  'notice.disconnected': 'Disconnected',
  'notice.permission': 'Permission',
  'notice.model': 'Model',
  'notice.mode': 'Mode',
  'notice.thinking': 'Reasoning',
  'notice.generic': 'Notice',

  'tool.shell': 'Ran command',
  'tool.read': 'Read file',
  'tool.edit': 'Edited file',
  'tool.write': 'Wrote file',
  'tool.search': 'Searched',
  'tool.fetch': 'Fetched page',
  'tool.task': 'Sub-agent',
  'tool.generic': 'Tool call',
  'tool.running': 'Running…',
  'tool.failed': 'Failed',
  'tool.input': 'Input',
  'tool.output': 'Output',
  'tool.copy': 'Copy',
  'tool.copied': 'Copied',
  'tool.expand': '… {count} more lines',
  'tool.collapse': 'Collapse',
  'tool.expandAria': 'Show {count} more lines',
  'tool.collapseAria': 'Collapse',
  'tool.window': 'Showing {shown} of {total} lines',
  'tool.files': '{count} files',
  'tool.pathsSummary': 'Showing {shown} of {total} paths',
  'tool.matchesSummary': 'Showing {shown} of {total} matches in {files} files',
  'tool.results': '{count} results',
  'tool.noResults': 'No results',
  'tool.noOutput': 'No output',
  'tool.exit': 'exit code {code}',
  'tool.signal': 'signal {signal}',
  'tool.noExitCode': 'no exit code',
  'tool.commandLine': 'Command line {index}',
  'tool.failedState': 'Failed',
  'tool.doneState': 'Done',
  'tool.truncated': '… truncated, {count} characters total',
  'tool.truncatedContent': 'Content truncated',
  'tool.truncatedSources': 'Sources truncated',
  'tool.http': 'HTTP',
  'tool.footnotes': 'Footnotes',
  'tool.code': 'Code',
  'tool.wrap': 'Wrap lines',
  'tool.unwrap': 'Unwrap lines',

  'badge.running': 'Running',
  'badge.ready': 'Ready',
  'badge.error': 'Error',
  'badge.cancel': 'Cancel turn',
  'badge.canceling': 'Canceling…',

  'settings.title': 'Connection',
  'settings.description': 'Talk to Codex, Claude Code, Antigravity and Cursor inside a DSH session through the local Paseo daemon.',
  'settings.daemon': 'Daemon address',
  'settings.daemonPlaceholder': 'host:port / ws://host:port / socket path',
  'settings.save': 'Save',
  'settings.saving': 'Saving…',
  'settings.connected': 'Connected',
  'settings.disconnected': 'Disconnected',
  'settings.connecting': 'Connecting…',
  'settings.connect': 'Connect',
  'settings.disconnect': 'Disconnect',
  'settings.refresh': 'Refresh',
  'settings.refreshing': 'Refreshing…',
  'settings.version': 'Daemon version',
  'settings.agents': 'Agents',
  'settings.agentsHint': 'An agent you turn off stops appearing in the new-session agent picker.',
  'settings.enableAgent': 'Enable {agent}',
  'settings.ready': 'Ready',
  'settings.loading': 'Loading',
  'settings.unavailable': 'Unavailable',
  'settings.error': 'Error',
  'settings.docs': 'Setup guide',
  'settings.models': '{count} models',
  'settings.modes': '{count} modes',
  'settings.noAgents': 'The daemon has not listed any agents yet. Check the address and the password environment variable, then refresh.',
  'settings.actionFailed': 'The action did not complete. Check the daemon log and retry.',
  'settings.configUnavailable': 'This configuration is not writable in the current profile.',
  'settings.rows': 'Chat rows',
  'settings.showPlan': 'Show the agent plan',
  'settings.showPlanHint': 'Render the external agent\'s todo list as a plan row in the DSH chat.',
  'settings.showNotices': 'Show connection notices',
  'settings.showNoticesHint': 'Model switches, permission prompts and connection failures leave a notice row in the chat.',
  'settings.loopbackOnly': 'These routes listen on the loopback interface only.',
}
