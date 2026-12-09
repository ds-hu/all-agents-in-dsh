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
 * @throws when the value is empty or contains characters outside `[A-Za-z0-9_.:@/-]`.
 */
export function attrValue(value) {
  const text = String(value ?? '')
  if (!/^[A-Za-z0-9_.:@/-]+$/.test(text)) {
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
}
