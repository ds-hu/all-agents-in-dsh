/**
 * The one selector table for the acceptance driver.
 *
 * WHY ONE FILE: a screenshot script that inlines `locator('...')` calls all over
 * its capabilities is unmaintainable: when the DOM contract moves, the failure is
 * spread across a 1 000-line driver, and nobody can tell a plugin-hook regression
 * from a driver typo. Every selector the driver uses is named here, graded by the
 * stability class from docs/research/ci-harness.md §8.2:
 *
 * | Class | Meaning                                                        |
 * |-------|----------------------------------------------------------------|
 * | P0    | Hooks this plugin owns (`data-aad-*`); a contract we ship       |
 * | P1    | DSH `data-slot` anchors (the renderer writes `data-slot=key`)   |
 * | P2    | DSH chrome that is stable but not a documented extension point  |
 * | P3    | Localized labels / roles; kept in LABELS so one edit fixes both |
 *
 * P0 is the primary contract: if a P0 hook is missing the capability is *not*
 * verified, even when the UI happens to look right. P1/P2/P3 exist so a page can
 * still be driven and asserted when a P0 hook is absent, and so failures read
 * "the plugin hook is missing" instead of "TimeoutError".
 *
 * Sources (installed DSH 0.2.2-rc.5, read at author time):
 * - `dsh-client-ui-renderer/src/client/scoped-slots.tsx:1342-1349` — every slot
 *   render site emits `[data-slot="<slotKey>"]`.
 * - `dsh-client-ui-model-selection/src/client/ModelSelect.tsx:612-660` — model
 *   rows are `button[role="menuitemradio"]`; the label span carries
 *   `data-provider-id` / `data-model-id` (line 612-620 area).
 * - `dsh-client-ui-user-questions/src/client/QuestionComposer.tsx:464-471` — the
 *   question card root carries `data-question-key`; its answer surface is the
 *   generic question flow (this is where the AAID permission card really lands,
 *   *not* in `conversation.approval.card`; see `NOTES.approval`).
 * - `dsh-client-ui-approval/src/client/ApprovalCard.tsx:14-70` and
 *   `dsh-client-ui-approval/src/client/ApprovalPanel.tsx:12-20` — DSH's approval
 *   chain: the card is the factory slot `conversation.approval.card`, its body
 *   carries `[data-approval-key]`, and `conversation.approval.detail` is a child
 *   *slot* of that card (declared at
 *   `dsh-client-ui-approval/src/client/contract/slots.ts:37-51`).
 * - `dsh-client-ui-settings-general/src/client/SettingsRoot.tsx:73` — settings
 *   dialog root `[data-shortcut-modal="settings"]`; trigger button at :236-247
 *   with `aria-haspopup="dialog"` and localized `aria-label`.
 * - `dsh-client-ui-plugin-manager/src/client/PluginManagerPage.tsx:1683-1760,821-825`
 *   — Plugins page `[data-plugin-panel]`, package card
 *   `[data-plugin-package="<pkg>"]`, detail `[data-plugin-detail="<pkg>"]`,
 *   config section `[data-plugin-config]` with `[data-slot="plugins.bundle.config"]`.
 * - `dsh-client-ui-workspace/src/client/rows/Rows.tsx:657` — a session row is
 *   `[data-row-key="session:<id>"]`.
 * - `dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:462,551` —
 *   `[data-composer-card]`, stop button `button[aria-label=localized stop]`.
 * - `dsh-client-ui-chat/src/client/chat/MessageItem.tsx:137-145` — native turn
 *   error row is `[data-slot="conversation.chat.flow"] [role="status"]` with the
 *   localized "This turn failed" title.
 * - `dsh-client-ui-chat/src/client/chat/AssistantMarkdown.tsx:152-155` — an
 *   aborted assistant message renders the localized "Stopped" marker.
 *
 * @module all-agents-in-dsh/scripts/e2e/selectors
 */

/**
 * Escape an attribute value for a CSS selector, refusing anything that could
 * break out of the quoted string.
 *
 * Values here are package names, provider ids, agent kinds and model ids. They
 * all come from repository files or the Paseo catalog, but a catastrophic
 * selector could silently select the wrong element, so the guard is cheap.
 *
 * @param value - raw attribute value.
 * @returns the value, unchanged, when it is safe to interpolate.
 * @throws when the value is empty or contains characters outside `[A-Za-z0-9_.:@/|+-]`.
 */
export function attrValue(value) {
  const text = String(value ?? '')
  // `|` is part of this plugin's own row values (`<agentKind>|<modelId>`); inside a
  // quoted attribute selector it is an ordinary character, so it is safe here and
  // rejecting it only made the driver unable to name the rows it had just clicked.
  if (!/^[A-Za-z0-9_.:@/|+-]+$/.test(text)) {
    throw new Error(`refusing to interpolate unsafe selector value ${JSON.stringify(text)}`)
  }
  return text
}

/** P0: DOM hooks this plugin's browser half must emit (our own contract). */
export const P0 = {
  /** Turn-state badge on the session header (and, later, session rows). */
  badge: '[data-aad-badge]',
  /** Plan row rendered from the external agent's `todo` timeline entries. */
  plan: '[data-aad-plan]',
  /** One durable notice row (`data-aad-notice-level` = info|warning|error). */
  notice: '[data-aad-notice]',
  /** Settings/config page root of this bundle. */
  settings: '[data-aad-settings]',
  /** Connection indicator inside the config page (`data-aad-connected`). */
  connection: '[data-aad-connection]',
  /** Every synthetic external tool card, whatever its kind. */
  tool: '[data-aad-tool]',
  /**
   * One synthetic external tool card.
   * @param kind - shell|read|edit|write|search|fetch|task|generic.
   * @returns the selector for that tool kind.
   */
  toolKind(kind) {
    return `[data-aad-tool="${attrValue(kind)}"]`
  },
  /**
   * One agent's enable control on the config page.
   * @param kind - Paseo provider id (`codex`, `claude`, `echo`).
   * @returns the selector for that toggle.
   */
  agentToggle(kind) {
    return `[data-aad-agent-toggle="${attrValue(kind)}"]`
  },
}

/**
 * P0 v0.2.0: the control-plane hooks (the seats, the intake panel, the turn tail).
 *
 * These are the same class as {@link P0} — this bundle's own contract — and they are
 * kept in a second table only because they arrived with the v0.2.0 surfaces and a
 * reader looking for "what the seats promise" should not have to scan the v0.1.0
 * rows. A missing hook here means the capability is *not* verified, exactly like
 * the v0.1.0 hooks.
 *
 * Every selector below was read from this checkout (`src/client/seats`,
 * `src/client/intake`, `src/client/turn`), not guessed; the file:line comment in
 * each entry is that reading.
 */
export const A = {
  /**
   * The agent/model seat chip (`src/client/seats/model-seat.tsx:218`). The value is
   * the committed model id on an AAID branch and absent on a native branch, where
   * `nativeSeat` carries the native model instead — so the pair of attributes is
   * also the honest way to ask "is this session driven by an external agent".
   */
  modelSeat: '[data-aaid-model-seat]',
  /**
   * This plugin's own decision card (`src/client/approval/card.tsx:98`). v0.2.0 draws
   * the agent's request itself instead of borrowing DSH's question card, and it carries
   * one verb button per provider tone, so the lane answers it by meaning rather than by
   * a localized label.
   */
  approval: '[data-aaid-approval]',
  /** One verb button of that card (`src/client/approval/card.tsx:224`). */
  approvalVerb: (verb) => `[data-aaid-approval-verb="${attrValue(verb)}"]`,
  /** The same chip on a native (non-AAID) branch (`model-seat.tsx:219`). */
  nativeSeat: '[data-aaid-native-seat]',
  /**
   * One row of the seat's model menu (`model-seat.tsx:268,298,444,486`). The value
   * is `<agentKind>|<modelId>` in the agent pane, `thinking|<effortId>` in the
   * thinking pane and `<provider>|<modelId>|<effortId>` in the provider pane: one
   * attribute, three panes, so a shot can name the row it picks.
   */
  modelRow: (value) => `[data-aaid-model-row="${attrValue(value)}"]`,
  /** The agent-kind header row of the model menu (`model-seat.tsx:326`). */
  modelAgent: (kind) => `[data-aaid-model-agent="${attrValue(kind)}"]`,
  /** Any agent row of that menu, for "the pane rendered at all" waits. */
  modelAgentAny: '[data-aaid-model-agent]',
  /** Any model row of that menu. */
  modelRowAny: '[data-aaid-model-row]',
  /** The model rows of one agent (row value = `<agentKind>|<modelId>`). */
  modelRowsOf: (kind) => `[data-aaid-model-row^="${attrValue(kind)}|"]`,
  /**
   * The mode seat chip (`src/client/seats/mode-seat.tsx:339`): the value is the
   * live mode id on an AAID branch, the preset's value on a native branch.
   */
  modeSeat: '[data-aaid-mode-seat]',
  /** One mode row in its menu (`mode-seat.tsx:259,285`): the value is the mode id. */
  modeRow: (id) => `[data-aaid-mode-row="${attrValue(id)}"]`,
  /**
   * One provider feature control (`src/client/seats/feature-controls.tsx:95,146`):
   * a toggle label or a select chip, keyed by the agent's own feature id. An agent
   * that publishes no features renders nothing here, which is the honest empty
   * state for ACP.
   */
  feature: (id) => `[data-aaid-feature="${attrValue(id)}"]`,
  /** One option row of a select feature (`feature-controls.tsx:118`). */
  featureOption: (id) => `[data-aaid-feature-option="${attrValue(id)}"]`,
  /**
   * The agent-command panel the `+` entry opens (`src/client/intake/panel.tsx:121`):
   * the body carries the session id, so a shot that opens two sessions cannot read
   * the wrong list.
   */
  commandList: (sessionId) => `[data-aaid-command-list="${attrValue(sessionId)}"]`,
  /** One command row of that panel (`panel.tsx:156-158`). */
  commandRow: '[data-aaid-command-row]',
  /** The row's kind, as the agent declared it (`command` | `skill`). */
  commandKind: (kind) => `[data-aaid-command-row][data-aaid-command-kind="${attrValue(kind)}"]`,
  /** The row's name, exactly as the agent advertised it. */
  commandName: (name) => `[data-aaid-command-row][data-aaid-command-name="${attrValue(name)}"]`,
  /**
   * The `+` menu's row for this bundle (`src/client/intake/glyphs.tsx:97`). The
   * glyph is the only element a client command contribution supplies, so it is the
   * one hook that tells "the row is ours" apart from the shipped rows around it.
   */
  plusRow: '[data-aaid-plus-agent-command]',
  /** The per-turn metrics row (`src/client/turn/turn-metrics.tsx:112`). */
  metrics: '[data-aaid-metrics]',
  /** The queue track (`src/client/turn/queue-track.tsx:162`). */
  queue: '[data-aaid-queue]',
  /** One queued row inside the track. */
  queueRow: '[data-aaid-queue] li',
  /**
   * One action button of a queued row (`queue-track.tsx:101-133`). The row renders
   * three in a fixed order — send now, steer, withdraw — and none carries a data hook
   * (the shipped icon button does not), so the order is the contract this driver
   * relies on: `.last()` is withdraw. Their labels are localized and are never read.
   */
  queueAction: '[data-aaid-queue] li button',
  /** The provider sub-agent footer (`src/client/turn/subagent-footer.tsx:96`). */
  subagents: '[data-aaid-subagents]',
  /** The turn tail's rewind/fork actions (`src/client/turn/rewind-fork.tsx:143`). */
  rewind: '[data-aaid-rewind]',
}

/** P1: DSH slot anchors (the renderer writes one wrapper per slot render site). */
export const P1 = {
  /** Conversation column: the app is mounted and a chat surface exists. */
  conversationView: '[data-slot="conversation.view"]',
  /** The message flow that every chat assertion scopes to. */
  chatFlow: '[data-slot="conversation.chat.flow"]',
  /**
   * Assistant markdown root while its turn streams (`AssistantMarkdown.tsx:149`,
   * `data-streaming={streaming || undefined}`). The element mounts as soon as the
   * assistant row exists; the text inside is the streamed delta.
   */
  assistantStream: '[data-streaming]',
  /**
   * One assistant answer row in the conversation flow (`ChatNodeSeat.tsx:161`
   * writes `data-chat-flow-kind` from the node's discriminant). Used only when the
   * one-block fixture settles `[data-streaming]` before a poll can see it.
   */
  assistantNode: '[data-chat-flow-kind="assistant-step"]',
  /** Any rendered conversation node; used to prove a session is still blank. */
  chatFlowItem: '[data-chat-flow-kind]',
  /**
   * One human prompt row (`ChatNodeSeat.tsx:161` writes the node kind). The submit
   * proof reads this row, not the whole flow: another row appearing does not say
   * that *this* prompt landed.
   */
  userNode: '[data-chat-flow-kind="user"]',
  /** Native model picker seat (`ModelSelect` registers this slot). */
  inputModel: '[data-slot="conversation.input.model"]',
  /**
   * The composer's permission/mode control slot (`conversation.input.permission`,
   * `dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:461-471`). v0.2.0
   * registers the mode seat here, so `[data-aaid-mode-seat]` is scoped to it.
   */
  inputPermission: '[data-slot="conversation.input.permission"]',
  /** Session header. */
  sessionHeader: '[data-slot="conversation.session.header"]',
  /** New-session hero: the agent-preset chip lives here. */
  heroPreset: '[data-slot="conversation.hero.agentPreset"]',
  /** DSH approval card root: a factory slot rendered with its own wrapper. */
  approvalCard: '[data-slot="conversation.approval.card"]',
  /** The rendered approval card itself (the root slot wrapper contains it). */
  approvalCardBody: '[data-approval-key]',
  /** The card's detailed body: a CHILD slot of `conversation.approval.card`. */
  approvalDetail: '[data-slot="conversation.approval.detail"]',
  /** DSH question-flow card root (`dsh-client-ui-user-questions`). */
  questionCard: '[data-question-key]',
  /**
   * The native finished-turn disclosure button (`TurnProcessNodeView.tsx:39-57`):
   * `data-turn-process` is the Turn id, `aria-expanded` says whether the process is
   * shown, `data-turn-process-tool-calls` / `-messages` / `-subagents` carry the
   * harness's own counts for that Turn, and `disabled` means the Turn can never be
   * collapsed (`turnProcessAlwaysOpen`: open/aborted/interrupted/error). It is
   * rendered only for a closed Turn. Click it to reveal the process rows; never
   * match the localized label.
   */
  turnProcess: 'button[data-turn-process]',
  /**
   * A step-process group disclosure inside the Turn body (`ChatGroupSeat.tsx:116-118`):
   * `data-process-activity` names the dominant activity, `aria-expanded` the state.
   */
  stepProcess: 'button[data-process-activity]',
  /** The group root that owns a step disclosure and its body (`ChatGroupSeat.tsx:189-200`). */
  stepProcessGroup: '[data-step-process]',
  /** The shipped chevron inside the step disclosure (`ChatGroupSeat.tsx:123-125`). */
  stepProcessChevron: '[data-step-process-chevron]',
  /**
   * One assistant reasoning disclosure (`ReasoningRow.tsx:93-100`): `data-variant="think"`
   * is the stable structural marker; `data-state` is `running`/`ok`, `data-expanded`
   * marks an opened body. Its innerText is the reasoning block (collapsed summary or
   * expanded body), the reasoning counterpart of `assistantNode`.
   */
  reasoningRow: '[data-variant="think"]',
  /** Plugins panel page root (`dsh-client-ui-plugin-manager`). */
  pluginPanel: '[data-plugin-panel]',
  /**
   * `plugins.tab` list declared by the manager page. This is a LIST slot other
   * plugins contribute tabs to (`PluginManagerPage.tsx:1757` renders it only off
   * the installed tab and only when a contributed tab exists), so it is absent on
   * a stock profile: the driver records it as optional evidence and anchors the
   * plugin-settings capability on `pluginPanel` + the bundle card instead.
   */
  pluginsTab: '[data-slot="plugins.tab"]',
  /** Keyed bundle config page inside a bundle's detail view. */
  pluginsBundleConfig: '[data-slot="plugins.bundle.config"]',
  /** A bundle's detail view. */
  pluginDetail: (packageName) => `[data-plugin-detail="${attrValue(packageName)}"]`,
  /** A package card in the plugins list. */
  pluginPackage: (packageName) => `[data-plugin-package="${attrValue(packageName)}"]`,
  /** Config section inside a detail view (`PluginManagerPage.tsx:821-825`). */
  pluginConfigSection: '[data-plugin-config]',
  /** One Session row in the sidebar (`Rows.tsx:657`). */
  sessionRow: '[data-row-key^="session:"]',
}

/** P2: stable DSH chrome that is not a documented extension point. */
export const P2 = {
  /** The composer capsule that owns the editor, controls and send button. */
  composerCard: '[data-composer-card]',
  /** The composer's rich-text editor. */
  editor: '[data-composer-card] [contenteditable="true"]',
  /** The editable surface inside one composer-card locator. */
  editorChild: '[contenteditable="true"]',
  /** The resident composer input element, editable or not (`data-phase` reports the
   * input machine's phase, so a stuck `sending` is named instead of waiting). */
  composerInput: '[data-composer-input]',
  /** A labelled control inside the composer capsule; the send button is the one
   * whose `aria-label` is `input.send`. */
  composerControl: 'button[aria-label]',
  /** Model picker trigger (the button whose menu is the picker). */
  modelTrigger: `${P1.inputModel} button[aria-haspopup="menu"]`,
  /** Root-pane cells of the model menu ("Model" / "Effort"). */
  modelRootCell: '[role="menuitem"]',
  /** Menu row of a concrete model (two-level picker, second pane). */
  modelOption: '[role="menuitemradio"]',
  /** Portaled menu surface. */
  menuSurface: '[role="menu"]',
  /** Generic menu row (the primitives' Menu uses menuitem; pickers use menuitemradio/option). */
  menuItem: '[role="menuitem"], [role="menuitemradio"], [role="option"]',
  /** Sidebar panel entry (Plugins, Terminal, ...), localized aria-label. */
  panelEntry: 'nav button[aria-label]',
  /**
   * The projected TODO dock (`dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70`).
   * A `data-testid` — the one class of DSH hook that does not move with copy — and it
   * is rendered in the composer dock (`conversation.input.dock`), i.e. *outside* the
   * chat flow, so it is never folded by a finished turn and needs no expansion.
   */
  todoPanel: '[data-testid="todo-panel"]',
  /** The dock's disclosure button (`TodoPanel.tsx:77-90`): `aria-expanded` starts false. */
  todoToggle: '[data-testid="todo-panel"] button[aria-expanded]',
  /**
   * One checklist row (`TodoPanel.tsx:95-101`): `data-status` is the structural
   * hook (`pending`/`in_progress`/`completed`), the text is the agent's own line.
   * Rows mount only when the dock is expanded.
   */
  todoItem: '[data-testid="todo-panel"] li[data-status]',
  /**
   * The native turn-usage dialog body (`dsh-client-ui-chat/src/client/chat/TurnUsagePanel.tsx:85`).
   * The panel only exists inside the opened dialog, so a reader must click the
   * trigger; `data-turn-usage-details` is the stable hook that says it is open.
   */
  usageDetails: '[data-turn-usage-details]',
  /**
   * The usage trigger (`TurnUsagePanel.tsx:53-60`): a button with
   * `aria-haspopup="dialog"` inside the flow. The turn-process disclosure is also a
   * button but carries no `aria-haspopup`, so this pair is unambiguous.
   */
  usageTrigger: `${P1.chatFlow} button[aria-haspopup="dialog"]`,
  /**
   * The composer's `/` menu (`dsh-client-ui-commands/src/client/PopupSelectView.tsx:187`):
   * a portaled `role="listbox"`; each row is `role="option"` (:139-141). Both are the
   * primitive's own ARIA contract, which is why the driver can read the *rows* by
   * text instead of depending on a class name.
   */
  commandList: '[role="listbox"]',
  /** One row of that list. */
  commandOption: '[role="option"]',
  /**
   * The composer's hidden file input (`InputBar.tsx:522`), the only way a browser
   * can attach a file without an OS dialog; `setInputFiles` drives it directly.
   */
  fileInput: '[data-composer-card] input[type="file"]',
}

/**
 * @typedef {object} LabelSet
 * @property {readonly string[]} newSession - "New session" trigger label.
 * @property {readonly string[]} chooseWorkspace - hero workspace trigger.
 * @property {readonly string[]} editPath - directory picker path-edit label.
 * @property {readonly string[]} openDirectory - directory picker confirm label.
 * @property {readonly string[]} send - composer send button.
 * @property {readonly string[]} stop - composer stop button.
 * @property {readonly string[]} modelRow - root-pane "Model" cell.
 * @property {readonly string[]} submit - question card submit button.
 * @property {readonly string[]} allow - question card option that grants the request.
 * @property {readonly string[]} reject - approval card / question option that refuses.
 * @property {readonly string[]} skip - question card skip button (answers "no decision").
 * @property {readonly string[]} dismissQuestions - question card close control.
 * @property {readonly string[]} addWorkspace - workspace picker's add entry.
 * @property {readonly string[]} settings - settings trigger label.
 * @property {readonly string[]} pluginsPanel - sidebar Plugins entry.
 * @property {readonly string[]} backToPlugins - detail-view back control.
 * @property {readonly string[]} stopped - aborted-turn marker.
 * @property {readonly string[]} turnError - native turn-error row title.
 * @property {readonly string[]} onboarding - first-run dismissal buttons.
 * @property {readonly string[]} close - generic close / dismiss label.
 */

/** P3: localized copy. Both shipped locales are listed; the driver matches any. */
export const LABELS = /** @type {const} */ ({
  zh: {
    newSession: ['新建会话', '新会话'],
    chooseWorkspace: ['选择工作区'],
    editPath: ['编辑路径'],
    openDirectory: ['打开'],
    send: ['发送消息'],
    stop: ['停止生成'],
    modelRow: ['模型'],
    submit: ['提交'],
    allow: ['允许', '允许一次', '同意', '批准'],
    reject: ['拒绝', '不允许'],
    skip: ['跳过'],
    dismissQuestions: ['放弃整组问题', '收起问题面板', '取消'],
    addWorkspace: ['添加工作区…', '添加工作区'],
    settings: ['设置'],
    pluginsPanel: ['插件'],
    backToPlugins: ['返回插件'],
    stopped: ['已停止', '任务已停止'],
    turnError: ['本轮运行失败'],
    onboarding: ['继续', '稍后配置', '跳过', '关闭', '知道了', '开始使用', '下一步', '完成'],
    close: ['关闭'],
  },
  en: {
    newSession: ['New session'],
    chooseWorkspace: ['Choose workspace'],
    editPath: ['Edit path'],
    openDirectory: ['Open'],
    send: ['Send message'],
    stop: ['Stop generating'],
    modelRow: ['Model'],
    submit: ['Submit'],
    allow: ['Allow', 'Allow once', 'Approve', 'Yes', 'Accept'],
    reject: ['Reject', 'Deny'],
    skip: ['Skip'],
    dismissQuestions: ['Dismiss all questions', 'Close the panel', 'Cancel'],
    addWorkspace: ['Add workspace…', 'Add workspace'],
    settings: ['Settings'],
    pluginsPanel: ['Plugins'],
    backToPlugins: ['Back to plugins'],
    stopped: ['Stopped', 'Task stopped'],
    turnError: ['This turn failed'],
    onboarding: ['Continue', 'Later', 'Skip', 'Close', 'Got it', 'Get started', 'Next', 'Done', 'Configure later'],
    close: ['Close'],
  },
})

/**
 * Match a run of text against a P3 label group, case-insensitively.
 *
 * @param group - one `LABELS.zh`/`LABELS.en` array.
 * @returns a regular expression that matches exactly one of the labels.
 */
export function labelRegExp(group) {
  const escaped = group.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^(?:${escaped.join('|')})$`, 'i')
}

/**
 * Match a label group as a substring (for combined accessible names such as
 * "配置 Codex").
 *
 * @param group - one label group.
 * @returns a case-insensitive substring regular expression.
 */
export function labelContains(group) {
  const escaped = group.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(escaped.join('|'), 'i')
}

/** Every localized label group, both locales, as one flat array per concept. */
export const TEXT = /** @type {const} */ ({
  newSession: [...LABELS.zh.newSession, ...LABELS.en.newSession],
  chooseWorkspace: [...LABELS.zh.chooseWorkspace, ...LABELS.en.chooseWorkspace],
  editPath: [...LABELS.zh.editPath, ...LABELS.en.editPath],
  openDirectory: [...LABELS.zh.openDirectory, ...LABELS.en.openDirectory],
  send: [...LABELS.zh.send, ...LABELS.en.send],
  stop: [...LABELS.zh.stop, ...LABELS.en.stop],
  modelRow: [...LABELS.zh.modelRow, ...LABELS.en.modelRow],
  submit: [...LABELS.zh.submit, ...LABELS.en.submit],
  allow: [...LABELS.zh.allow, ...LABELS.en.allow],
  reject: [...LABELS.zh.reject, ...LABELS.en.reject],
  skip: [...LABELS.zh.skip, ...LABELS.en.skip],
  dismissQuestions: [...LABELS.zh.dismissQuestions, ...LABELS.en.dismissQuestions],
  addWorkspace: [...LABELS.zh.addWorkspace, ...LABELS.en.addWorkspace],
  settings: [...LABELS.zh.settings, ...LABELS.en.settings],
  pluginsPanel: [...LABELS.zh.pluginsPanel, ...LABELS.en.pluginsPanel],
  backToPlugins: [...LABELS.zh.backToPlugins, ...LABELS.en.backToPlugins],
  stopped: [...LABELS.zh.stopped, ...LABELS.en.stopped],
  turnError: [...LABELS.zh.turnError, ...LABELS.en.turnError],
  onboarding: [...LABELS.zh.onboarding, ...LABELS.en.onboarding],
  close: [...LABELS.zh.close, ...LABELS.en.close],
})

/** The preset this acceptance run must choose on the new-session screen. */
export const PRESET_NAME = 'AAID 模式'

/** Plugin package name as the DSH profile knows it (bundle + slot keys). */
export const PLUGIN_PACKAGE = 'all-agents-in-dsh'

/** Loopback routes the Host half registers for the browser (src/host/service.ts:42-54). */
export const API = {
  status: '/aaid/status',
  session: '/aaid/session',
  events: '/aaid/events',
}

/** Facts the driver relies on that differ from the research docs, in one place. */
export const NOTES = {
  approval:
    'The acceptance contract expects the pending decision on DSH\'s approval chain: card root '
    + '[data-slot="conversation.approval.card"], rendered body [data-approval-key], and the CHILD slot '
    + '[data-slot="conversation.approval.detail"] (dsh-client-ui-approval/src/client/contract/slots.ts:37-51) — '
    + 'the detail slot is never a root by itself. The Host\'s permission bridge in this checkout still calls '
    + 'ctx.userQuestions.ask (src/host/permissions.ts), whose generic surface is [data-question-key] with a '
    + 'localized Submit; the driver accepts either surface, records which one it photographed in '
    + 'assert.pending-decision-surface, and denies on both. A question card instead of the approval card is a '
    + 'finding, not a selector bug. Policy per capability: `agent.tools` answers this card with the allow '
    + 'option (a sandboxed agent asking to run its command is the bridge working, and the completed tool card '
    + 'is the proof); `agent.permission` denies it because CI must never write with a granted permission. '
    + 'A vendor re-asks after a denial (codex does per write), and each re-ask is a new card with a new '
    + 'data-question-key/data-approval-key: the key value is the card identity the denial loop uses to '
    + 'answer the NEXT card instead of re-answering a card it already denied.',
  workspace:
    'The workspace chooser is a popover, not a dialog: EmptyHero.tsx:43-63 renders the chip as a button '
    + 'with aria-label hero.chooseWorkspace, InputBar.tsx:458-497 makes the inert composer carry the same '
    + 'label, and WorkspacePicker.tsx WorkspacePickFlow opens a Menu (role="menu") of the registered '
    + 'Workspaces plus menu.addWorkspace (添加工作区…). The driver clicks the row whose text/title names the '
    + 'run workspace basename and accepts a checked row. The directory dialog (编辑路径 → 打开) is only the '
    + 'add path, reached directly while no Workspace is registered.',
  modelRows:
    'Model rows carry data-provider-id / data-model-id on the label span, and the selected row has '
    + 'aria-checked="true" — these are DSH-owned attributes, used only as P1 assertions, never as the P0 contract.',
  composerTyping:
    'The composer editor is Lexical (DraftEditor.tsx → ComposerContentEditable.tsx: setRootElement + '
    + 'setEditable; runtime.ts registers @lexical/plain-text). Its draft is committed from the browser\'s '
    + 'own beforeinput/input sequence, so the driver types with real key events (locator.pressSequentially, '
    + 'chunked). A protocol-level insertText (Playwright keyboard.insertText) did not commit in CI — every '
    + 'send failed with draft=empty — and is kept only as a fallback for an empty draft.',
  agentIdentity:
    'The composer\'s model chip names a MODEL only (the CI gateway model, e.g. DeepSeek-V4.1-Flash); the '
    + 'agent is the session-header badge [data-aad-badge][data-aad-agent], which the Host projects only '
    + 'once a step has published the binding. A blank prepared session therefore has no badge; the driver '
    + 'records header=absent instead of treating the chip as agent evidence. Route identity before that '
    + 'step is the model picker\'s data-provider-id (aaid-<kind>).',
  collapse:
    'A closed Turn folds its process rows into a native disclosure — button[data-turn-process] with '
    + 'aria-expanded="false" (TurnProcessNodeView.tsx:39-57; data-turn-process-tool-calls carries the '
    + 'harness tool-call count). Its body may also contain step-process group headers '
    + '(button[data-process-activity], group root [data-step-process], chevron [data-step-process-chevron]). '
    + 'Rows inside a folded Turn are still in the DOM but have no client rects, so visible() is false and a '
    + 'screenshot shows only the header. Row visibility is the acceptance source of truth: the driver opens '
    + 'the closed-Turn disclosure, then only for a still-invisible required row tries its group header, '
    + 'scrollIntoViewIfNeeded, a second header click, the chevron and finally Enter on the focused header, re-checking the row after every '
    + 'step instead of the button attribute. The unfold is evidence-only (meta.collapse); a row that stays '
    + 'invisible fails its own assertion. Never match the localized 已完成，用时 sentence or click a disabled '
    + 'header.',
  inheritance:
    'A blank Session whose preset is aaid inherits the last AAID provider/model pair from '
    + 'localStorage[all-agents-in-dsh:last-selection] ({provider, model}); the browser half writes it from '
    + 'a session-list observer (src/client/inherit-selection.ts), so it appears asynchronously after a '
    + 'turn settles. The driver clears the slot before the teaching turn, then polls the second blank '
    + 'session\'s model chip (≤15 s) without opening the picker; the picker is opened only afterwards to '
    + 'count the enabled routes (inheritance is a default, not a lock).',
  planRow:
    'A plan row is [data-aad-plan] and the same node carries [data-kind="aaid-plan"] (src/client/plan-row.tsx:70). '
    + 'A vendor plan may arrive as a tool call (claude TaskCreate/TaskUpdate in 2.1 — TodoWrite is gone; Paseo '
    + 'maps these through providers/claude/task-state.js isTaskToolName to a todo snapshot; the echo fixture '
    + 'emits a plan update) or as '
    + 'an out-of-band plan update (the echo fixture emits one for any prompt containing "plan"). The driver looks '
    + 'for a plan-like tool row first: no plan-like tool row means the agent never called its plan tool, while a '
    + 'plan-like tool row with no plan row means the Host/renderer dropped a plan the agent produced.',
  interruptRows:
    'The stopped answer is measured on two surfaces before and after the stop: assistant text rows '
    + '[data-chat-flow-kind="assistant-step"] under the chat flow (ChatNodeSeat.tsx:161), with their text '
    + 'excluding nested reasoning disclosures, and reasoning disclosures [data-variant="think"] '
    + '(ReasoningRow.tsx:93-100). Retention passes when either surface still holds text after the stop, the '
    + 'stopped marker is present (message.stopped rendered by TurnProcessNodeView.tsx:31-33) and the badge is '
    + 'idle. An added assistant row with no text is a block-end-only row; no assistant or reasoning row means '
    + 'the open block was dropped. A codex-style reasoning stream is retained as a collapsed 已完成分析 group, '
    + 'so a text-only read wrongly reports zero.',
  providerIds:
    'Paseo provider ids stay codex/claude/echo. providerRouteFor() derives "aaid-<kind>"; writing aaid-* '
    + 'into agents.providers would produce aaid-aaid-codex and break enabledAgents + the docs.',
  error:
    'The error capability needs the daemon to be unreachable. The Host now calls ExternalSession.failWith() '
    + 'for (a) open failure, (b) link.send failure and (c) turn_failed, which sets the session status to error '
    + 'and appends a notice record with level error — that is why the notice row is load-bearing evidence here.',
  todo:
    'The TODO capability is native-first: the evidence is DSH\'s own dock '
    + '(conversation.input.dock -> [data-testid="todo-panel"]), not a plugin-drawn row, because v0.2.0 writes the '
    + 'agent\'s plan as the `todo/write` session event and the dock renders that projection. The dock starts '
    + 'collapsed, so the driver expands it before reading rows, and it renders OUTSIDE the chat flow, so a '
    + 'finished turn cannot fold it away. The fixture sends the same three rows twice (row 1 in progress, then '
    + 'completed) because a projection that froze the first snapshot would still look plausible in one shot; the '
    + 'second half sends an ordinary prompt, because DSH clears `todos` on turn/start and only a Host that '
    + 're-asserts the plan keeps the dock. ACP collapses plan statuses to completed/not before the plugin sees '
    + 'them (ref/paseo:packages/server/src/server/agent/providers/acp-agent.ts:4601-4611), so `in_progress` is '
    + 'not asserted here — that state needs a provider that reports statuses (Codex).',
  seats:
    'The v0.2.0 agent/model/mode are seats, not the shipped picker: the chip carries data-aaid-model-seat / '
    + 'data-aaid-mode-seat with the committed value, and the menu rows carry data-aaid-model-row / '
    + 'data-aaid-mode-row. That value is what a shot asserts, because it is the client\'s own committed state — a '
    + 'chip that merely says the right word after a pick is weaker evidence than the attribute the Host write '
    + 'produced. A native branch sets data-aaid-native-seat instead, which is how the same shot proves "this '
    + 'plugin leaves DSH sessions alone".',
  metrics:
    'The per-turn footer is the plugin\'s own row (data-aaid-metrics), not DSH\'s TurnUsagePanel: v0.2.0 draws '
    + 'the provider metrics and the token summary itself, so a shot judged on the native footer would pass '
    + 'while the plugin row is missing. The numbers come from the agent\'s report; the fixture reports values '
    + 'below 1 000 on purpose, because the row compacts thousands ("1.2k") and a compacted number cannot be '
    + 'compared with the agent\'s count.',
  commands:
    'The agent\'s command list has two entry points and both belong to this plugin: the / trigger adds a group '
    + 'to the shipped menu (rows rendered by the platform, so a shot reads role=option text), and the + entry '
    + 'opens this bundle\'s own panel (rows carry data-aaid-command-row / -kind / -name). The panel is the '
    + 'stronger evidence and is what the shot reads; the / list is asserted in the same run because a person '
    + 'reaches the list that way. ACP carries commands only, so every row reads kind=command; a skill row needs '
    + 'a provider with a skill catalog (Codex).',
  queue:
    'The queue track exists only while the daemon reports queued messages, which is exactly what happens when '
    + 'a second prompt is sent while the agent is still working: the fixture\'s slow trigger holds its turn '
    + 'open so the second send queues instead of racing. The track is the plugin\'s own surface '
    + '(data-aaid-queue); it is NOT DSH\'s native queue dock, and a missing track while a prompt queued is a '
    + 'plugin defect rather than a DSH one.',
  subagents:
    'The provider sub-agent footer (data-aaid-subagents) has no deterministic driver in CI: ACP has no event '
    + 'for "I spawned a child", so the echo fixture cannot produce one and a vendor agent does it at a model\'s '
    + 'discretion. Nothing is asserted about that footer for the fixture; the empty state is the honest result '
    + 'and the row stays unobservable until a provider that reports children runs in this lane.',
  attachments:
    'An attachment capability is proven by the agent\'s own report, not by a chip: the fixture decodes every '
    + 'non-text content block and answers "saw image <mime> <bytes> bytes", so a marker with the byte count '
    + 'of the file the driver attached cannot be produced by the prompt text. The driver therefore asserts '
    + 'the exact size it uploaded; an agent that merely echoes the filename would fail.',
}
