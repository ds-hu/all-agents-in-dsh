/**
 * The one selector table for the acceptance driver.
 *
 * WHY ONE FILE: a screenshot script that inlines `locator('...')` calls all over
 * its capabilities is unmaintainable: when the DOM contract moves, the failure is
 * spread across a large driver, and nobody can tell a plugin-hook regression from
 * a driver typo. Every selector the driver uses is named here, graded by the
 * stability class from docs/research/ci-harness.md §8.2:
 *
 * | Class | Meaning                                                        |
 * |-------|----------------------------------------------------------------|
 * | P0    | Hooks this plugin's new browser half owns (`data-aaid-*`)        |
 * | P1    | DSH slot anchors / stable DSH-owned structural attributes        |
 * | P2    | DSH chrome that is stable but not a documented extension point  |
 * | P3    | Localized labels / roles; kept in LABELS so one edit fixes both |
 *
 * P0 is the primary contract: if a P0 hook is missing the capability is *not*
 * verified, even when the UI happens to look right. P1/P2/P3 exist so a page can
 * still be driven and asserted when a P0 hook is absent, and so failures read
 * "the plugin hook is missing" instead of "TimeoutError".
 *
 * This table is for the REWRITE (`src/client/index.tsx` and every
 * `src/client/surfaces|tools/*.tsx`), not the deleted v1 tree. The old
 * `data-aad-*` contract is deliberately absent: the old client no longer exists,
 * and a compatibility table would let a stale screenshot pass.
 *
 * Sources read at author time:
 * - `dsh-client-ui-renderer/src/client/scoped-slots.tsx` — every slot render
 *   site emits `[data-slot="<slotKey>"]`.
 * - `src/client/index.tsx` — slot registrations (composer right/left, header
 *   actions, composer dock, subagent footer, tool.call.toolview, settings).
 * - `src/client/surfaces/*.tsx` and `src/client/tools/*.tsx` — every P0 hook.
 * - `dsh-client-ui-tool/src/client/tool/components/ToolRow.tsx:460` — a native
 *   tool card root carries `data-tool="<wire name>"` and `data-state`.
 * - `dsh-client-ui-tool/src/client/tool/toolviews/todo-row.tsx` — `todo_write`
 *   is the native wire name behind `todo/write`.
 * - `dsh-client-ui-user-questions/src/client/QuestionComposer.tsx:464` — the
 *   permission bridge's native surface is `[data-question-key]`; each option row
 *   carries `[data-option-row]`.
 * - `dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70` — the
 *   native checklist dock is `[data-testid="todo-panel"]`.
 * - `dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx` — the composer
 *   card `[data-composer-card]`, editable `[contenteditable="true"]`, and the
 *   localized send/stop controls.
 * - `dsh-client-ui-settings-general/src/client/SettingsRoot.tsx` — settings root
 *   `[data-shortcut-modal="settings"]`.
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
  if (!/^[A-Za-z0-9_.:@/|+-]+$/.test(text)) {
    throw new Error(`refusing to interpolate unsafe selector value ${JSON.stringify(text)}`)
  }
  return text
}

/**
 * P0: DOM hooks this plugin's new browser half must emit (our own contract).
 *
 * Every entry names a real element in the rewrite. Hooks added for acceptance
 * are presentation attributes only and documented at the surface:
 * - `data-aaid-composer-controls`, `-provider`, `-model` (composer-controls.tsx)
 * - `data-aaid-provider-option`, `-model-option`, `-thinking-option`
 * - `data-aaid-mode` + `data-aaid-mode-option` (mode-controls.tsx)
 * - `data-aaid-cancel`, `data-aaid-error` (session-badge.tsx)
 * - `data-aaid-open-settings` (settings.tsx)
 */
export const P0 = {
  /** Header badge + turn-state machine (`src/client/surfaces/session-badge.tsx`). */
  sessionBadge: '[data-aaid-session-badge]',
  /** The badge's structural turn state: idle|opening|sending|streaming|awaiting-tools|settling|completed|aborted|failed. */
  turnState: '[data-aaid-session-badge][data-aaid-turn-state]',
  /** Cancel control rendered only while a turn is active. */
  cancel: '[data-aaid-cancel]',
  /** The error text, when the view carries one. */
  badgeError: '[data-aaid-session-badge][data-aaid-error]',
  /** Composer agent/model cluster (`conversation.input.right`). */
  composerControls: '[data-aaid-composer-controls]',
  /** Session lock state on the composer cluster: `true` once started (agent section removed). */
  composerStarted: '[data-aaid-composer-controls][data-aaid-started]',
  /** The single 28px composer trigger inside the cluster. */
  composerTrigger: '[data-aaid-composer-trigger]',
  /** Trigger agent-name cell (hidden at <=460px containers). */
  composerAgentName: '[data-aaid-composer-trigger] .aaid-composer-agent-name',
  /** Trigger model cell (ellipsises; stays visible at phone width). */
  composerTriggerModel: '[data-aaid-composer-trigger] .aaid-composer-trigger-model',
  /** Trigger thinking caption cell (hidden at <=460px containers). */
  composerThinkingCaption: '[data-aaid-composer-trigger] .aaid-composer-thinking-caption',
  /** Current drill-in section of the open composer menu (`root|model|thinking|agent`). */
  menuSection: (section) => `[data-aaid-menu-section="${attrValue(section)}"]`,
  /** Any drilled-in section marker. */
  anyMenuSection: '[data-aaid-menu-section]',
  /** Drill-in back row shown at the head of a section. */
  menuBack: '[data-aaid-menu-back] [role="menuitem"]',
  /** Root drill-in row by label text is matched in the driver; this names the row class. */
  menuValueRow: '.aaid-menu-value-row',
  /** One brand mark (trigger or agent row). */
  agentIcon: '[data-aaid-agent-icon]',
  /** One brand mark by its bundled slug. */
  agentIconSlug: (slug) => `[data-aaid-agent-icon="${attrValue(slug)}"]`,
  /** One brand mark by source (`bundled|catalog|fallback`). */
  agentIconSource: (source) => `[data-aaid-agent-icon-source="${attrValue(source)}"]`,
  /** One provider row in the composer menu. */
  providerOption: (id) => `[data-aaid-provider-option="${attrValue(id)}"]`,
  /** One model row in the composer menu. */
  modelOption: (id) => `[data-aaid-model-option="${attrValue(id)}"]`,
  /** One thinking-level row in the composer menu. */
  thinkingOption: (id) => `[data-aaid-thinking-option="${attrValue(id)}"]`,
  /** Composer mode/feature cluster (`conversation.input.left`). */
  modeControls: '[data-aaid-mode-controls]',
  /** Current mode id, as the client committed it. */
  modeValue: (id) => `[data-aaid-mode-controls][data-aaid-mode="${attrValue(id)}"]`,
  /** One mode row in the mode menu. */
  modeOption: (id) => `[data-aaid-mode-option="${attrValue(id)}"]`,
  /** One provider feature control. */
  feature: (id) => `[data-aaid-feature="${attrValue(id)}"]`,
  /** One option row of a select feature. */
  featureOption: (id) => `[data-aaid-feature-option="${attrValue(id)}"]`,
  /** Queue dock (`conversation.input.dock`, directly above the composer card). */
  queue: '[data-aaid-queue]',
  /** One queued prompt. */
  queueRow: '[data-aaid-queue-row]',
  /** Queue held flag/hint. */
  queueHeld: '[data-aaid-queue-held]',
  /** Background work section in the Session panel (`sessionPanelActivities`, id `aaid-background`). */
  background: '[data-session-panel-activities="aaid-background"]',
  /** One background task row inside the Session panel. */
  backgroundRow: '[data-session-panel-activities="aaid-background"] [data-activity-row]',
  /** Unmirrored provider sub-agent section in the Session panel (`aaid-subagents`). */
  subagents: '[data-session-panel-activities="aaid-subagents"]',
  /** One unmirrored sub-agent row inside the Session panel. */
  subagentRow: '[data-session-panel-activities="aaid-subagents"] [data-activity-row]',
  /** Fallback pending-interaction card (surface exists; not registered today). */
  interactionCard: '[data-aaid-interaction-card]',
  /** The fallback card's request identity. */
  interactionRequest: '[data-aaid-interaction-request]',
  /** Rewind menu at a completed-turn boundary (provider-gated). */
  rewind: '[data-aaid-rewind]',
  /** Fork button at a completed-turn boundary. */
  fork: '[data-aaid-fork]',
  /** Context-window meter (`conversation.composer.dock`, below the composer card). */
  contextMeter: '[data-aaid-context-meter]',
  /** The meter's progressbar (aria-valuenow/aria-valuemax carry the agent's counts). */
  contextBar: '[data-aaid-context-bar]',
  /** Any Paseo-only tool card (the five `paseo_*` wire names). */
  paseoTool: '[data-aaid-tool-kind]',
  /** One Paseo-only tool card kind: paseo_subagent|paseo_worktree_setup|paseo_plan|paseo_mcp|paseo_tool. */
  paseoToolKind: (kind) => `[data-aaid-tool-kind="${attrValue(kind)}"]`,
  /** Tool card state: running|completed|failed|canceled. */
  toolState: (state) => `[data-aaid-tool-state="${attrValue(state)}"]`,
  /** Compact settings section in the shipped settings dialog. */
  settingsSection: '[data-aaid-settings-section]',
  /** Full AAID settings page (opened from the section's details control). */
  settingsPage: '[data-aaid-settings-page]',
  /** The section's details/open control. */
  openSettings: '[data-aaid-open-settings]',
  /** Connection state row (section or page). */
  connection: '[data-aaid-connection]',
  /** One provider row on the settings page. */
  provider: (id) => `[data-aaid-provider="${attrValue(id)}"]`,
  /** Provider-count line on the section. */
  providerCount: '[data-aaid-provider-count]',
}

/** P1: DSH slot anchors and DSH-owned structural hooks. */
export const P1 = {
  /** Conversation column: the app is mounted and a chat surface exists. */
  conversationView: '[data-slot="conversation.view"]',
  /** The message flow every chat assertion scopes to. */
  chatFlow: '[data-slot="conversation.chat.flow"]',
  /** Assistant markdown root while its turn streams. */
  assistantStream: '[data-streaming]',
  /** One assistant answer row. */
  assistantNode: '[data-chat-flow-kind="assistant-step"]',
  /** Any rendered conversation node; used to prove a session is still blank. */
  chatFlowItem: '[data-chat-flow-kind]',
  /** One human prompt row. */
  userNode: '[data-chat-flow-kind="user"]',
  /** The composer's right cluster (our composer controls register here). */
  inputRight: '[data-slot="conversation.input.right"]',
  /** The composer's left cluster (our mode controls register here). */
  inputLeft: '[data-slot="conversation.input.left"]',
  /** The composer dock above the input card (queue/rewind notice register here). */
  inputDock: '[data-slot="conversation.input.dock"]',
  /** The composer dock below the input card (context meter registers here). */
  composerDock: '[data-slot="conversation.composer.dock"]',
  /** Session header actions (badge/rewind/fork register here). */
  sessionHeaderActions: '[data-slot="conversation.session.header.actions"]',
  /** Session header. */
  sessionHeader: '[data-slot="conversation.session.header"]',
  /** New-session hero: the agent-preset chip lives here. */
  heroPreset: '[data-slot="conversation.hero.agentPreset"]',
  /** DSH question-flow card root, the permission bridge's native surface. */
  questionCard: '[data-question-key]',
  /** One option row of that card. */
  questionOption: '[data-question-key] [data-option-row]',
  /** Native finished-turn disclosure button. */
  turnProcess: 'button[data-turn-process]',
  /** A step-process group disclosure inside the Turn body. */
  stepProcess: 'button[data-process-activity]',
  /** One native tool card, by wire name (`bash`, `read`, `edit`, `write`, `grep`, `glob`, `todo_write`, ...). */
  toolCard: (name) => `[data-tool="${attrValue(name)}"]`,
  /** A settled native tool card. */
  toolOk: (name) => `[data-tool="${attrValue(name)}"][data-state="ok"]`,
  /** The native checklist dock. */
  todoPanel: '[data-testid="todo-panel"]',
  /** Its disclosure button. */
  todoToggle: '[data-testid="todo-panel"] button[aria-expanded]',
  /** One checklist row. */
  todoItem: '[data-testid="todo-panel"] li[data-status]',
  /** A settings dialog root. */
  settingsRoot: '[data-shortcut-modal="settings"]',
  /** One Session row in the sidebar. */
  sessionRow: '[data-row-key^="session:"]',
  /** The selected Session row. */
  selectedSessionRow: '[data-row-key^="session:"][aria-selected="true"]',
  /** A row for one Session id. */
  sessionRowById: (id) => `[data-row-key="session:${attrValue(id)}"]`,
}

/** P2: stable DSH chrome that is not a documented extension point. */
export const P2 = {
  /** The composer capsule that owns the editor, controls and send button. */
  composerCard: '[data-composer-card]',
  /** The composer's rich-text editor. */
  editor: '[data-composer-card] [contenteditable="true"]',
  /** The editable surface inside one composer-card locator. */
  editorChild: '[contenteditable="true"]',
  /** A labelled control inside the composer capsule. */
  composerControl: 'button[aria-label]',
  /** Portaled menu surface (the AAID kit's and DSH's). */
  menuSurface: '[role="menu"]',
  /** Generic menu row. */
  menuItem: '[role="menuitem"], [role="menuitemradio"], [role="option"]',
  /** The composer's hidden file input. */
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
 * @property {readonly string[]} submit - question card submit button.
 * @property {readonly string[]} allow - question card option that grants.
 * @property {readonly string[]} reject - question card option that refuses.
 * @property {readonly string[]} addWorkspace - workspace picker's add entry.
 * @property {readonly string[]} settings - settings trigger label.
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
    submit: ['提交'],
    allow: ['允许', '允许一次', '同意', '批准', '允许本次'],
    reject: ['拒绝', '不允许', '拒绝本次'],
    addWorkspace: ['添加工作区…', '添加工作区'],
    settings: ['设置'],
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
    submit: ['Submit'],
    allow: ['Allow', 'Allow once', 'Approve', 'Yes', 'Accept'],
    reject: ['Reject', 'Deny'],
    addWorkspace: ['Add workspace…', 'Add workspace'],
    settings: ['Settings'],
    stopped: ['Stopped', 'Task stopped'],
    turnError: ['This turn failed'],
    onboarding: ['Continue', 'Later', 'Skip', 'Close', 'Got it', 'Get started', 'Next', 'Done', 'Configure later'],
    close: ['Close'],
  },
})

/**
 * Match a run of text against a P3 label group, case-insensitively.
 * @param group - one `LABELS.zh`/`LABELS.en` array.
 * @returns a regular expression that matches exactly one of the labels.
 */
export function labelRegExp(group) {
  const escaped = group.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^(?:${escaped.join('|')})$`, 'i')
}

/**
 * Match a label group as a substring (for combined accessible names).
 * @param group - one label group.
 * @returns a case-insensitive substring regular expression.
 */
export function labelContains(group) {
  const escaped = group.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`(?:${escaped.join('|')})`, 'i')
}

/** Every localized label group, both locales, as one flat array per concept. */
export const TEXT = /** @type {const} */ ({
  newSession: [...LABELS.zh.newSession, ...LABELS.en.newSession],
  chooseWorkspace: [...LABELS.zh.chooseWorkspace, ...LABELS.en.chooseWorkspace],
  editPath: [...LABELS.zh.editPath, ...LABELS.en.editPath],
  openDirectory: [...LABELS.zh.openDirectory, ...LABELS.en.openDirectory],
  send: [...LABELS.zh.send, ...LABELS.en.send],
  stop: [...LABELS.zh.stop, ...LABELS.en.stop],
  submit: [...LABELS.zh.submit, ...LABELS.en.submit],
  allow: [...LABELS.zh.allow, ...LABELS.en.allow],
  reject: [...LABELS.zh.reject, ...LABELS.en.reject],
  addWorkspace: [...LABELS.zh.addWorkspace, ...LABELS.en.addWorkspace],
  settings: [...LABELS.zh.settings, ...LABELS.en.settings],
  stopped: [...LABELS.zh.stopped, ...LABELS.en.stopped],
  turnError: [...LABELS.zh.turnError, ...LABELS.en.turnError],
  onboarding: [...LABELS.zh.onboarding, ...LABELS.en.onboarding],
  close: [...LABELS.zh.close, ...LABELS.en.close],
})

/** The preset this acceptance run must choose on the new-session screen. */
export const PRESET_NAME = 'AAID 模式'

/** Plugin package name as the DSH profile knows it (bundle + slot keys). */
export const PLUGIN_PACKAGE = 'all-agents-in-dsh'

/**
 * Facts the driver relies on, in one place.
 *
 * The rewrite has no `/aaid/status` route and no `aaid-<provider>` model route:
 * the Host API is the authenticated `/aaid` RPC channel plus `/api/aaid/stream`,
 * and the only model route is the silent `aaid` adapter. Agent/model selection is
 * the AAID composer control, not a global model picker.
 */
export const NOTES = {
  hostSurface:
    'The rewrite registers no plugin HTTP status route. The Host transport is the authenticated '
    + '`/aaid` RPC channel plus the SSE route `/api/aaid/stream` (src/host/transport.ts). The workflow '
    + 'probe exchanges the launch token for its cookie and checks the SSE route answers 200 '
    + 'text/event-stream; a catalog is warmed by the driver waiting for the AAID composer control.',
  modelRoute:
    'There are no aaid-<provider> model routes. The model route is the silent `aaid` adapter '
    + '(SILENT_PROVIDER, zero advertised models); the real picker is the AAID composer control '
    + '[data-aaid-composer-controls], whose committed provider/model attributes are the P0 contract.',
  approval:
    'The host interaction bridge asks through ctx.userQuestions.ask. A reducible tool permission '
    + 'carries an approval intent, but the shipped question composer renders it as the generic '
    + 'question flow, so the native surface is [data-question-key] with [data-option-row] options. '
    + 'The fallback [data-aaid-interaction-card] exists in src/client/surfaces/interaction-card.tsx '
    + 'but index.tsx deliberately does not register it while the bridge is proven; the driver '
    + 'accepts it as supplementary evidence, never as the required surface.',
  workspace:
    'The workspace chooser is a popover, not a dialog: the hero chip and the inert composer carry '
    + 'aria-label hero.chooseWorkspace; the picker menu lists registered Workspaces plus '
    + 'add-workspace, and the directory dialog is the add path.',
  composerTyping:
    'The composer editor is Lexical. Type with real key events (pressSequentially, chunked); '
    + 'protocol-level insertText is a fallback only for an empty draft.',
  turnState:
    'The header badge carries data-aaid-turn-state. The Host patches it from agent/status: running '
    + 'maps to streaming (active) and idle maps to idle. The badge drives the cancel control; there is '
    + 'no per-turn completed/aborted/failed patch, so settlement uses the shipped stop control and the '
    + 'interrupt row asserts that the badge leaves the active state, not a specific terminal value.',
  interrupt:
    'The rewrite cancels through turn.cancel (store.cancelTurn), surfaced as the badge cancel control '
    + '[data-aaid-cancel], which renders only while the badge is active. The proof is the control '
    + 'appearing, being clicked, and the badge leaving the active state.',
  todo:
    'The TODO capability is native-first: the Host writes todo/write and DSH\'s own dock '
    + '([data-testid="todo-panel"]) renders it. The fixture sends the same three rows twice '
    + '(first in progress, then completed); ACP collapses statuses to completed/not before the '
    + 'plugin sees them, so only the second snapshot is asserted.',
  usage:
    'Usage is the AAID context meter [data-aaid-context-meter], not a per-turn footer: the fixture '
    + 'reports a 200000-token window with 12345 used, and the progressbar aria-valuenow/aria-valuemax '
    + 'must carry those exact numbers.',
  attachments:
    'An attachment is proven by the agent\'s own report, not by a chip: the fixture decodes every '
    + 'non-text content block and answers "saw image <mime> <bytes> bytes", so the driver asserts the '
    + 'exact byte count it uploaded.',
  queue:
    'The queue dock exists, but Paseo reports a provider queue only when the provider accepts a second '
    + 'message while a turn runs. The echo fixture holds a slow turn so the lane can try; if the daemon '
    + 'reports an empty queue the row is a declared product-gap, not a hidden failure.',
  subagents:
    'The mirror footer exists, but ACP has no "I spawned a child" event and a vendor agent spawns at '
    + 'model discretion; the lane cannot deterministically populate it. Declared product-gap.',
  commands:
    'The rewrite has no agent-command surface: slash isolation is in the client tree, but no command '
    + 'panel or `+` entry is registered in index.tsx. The echo fixture still advertises commands, so '
    + 'the row is a declared product-gap until a command surface ships.',
  rewind:
    'Rewind is provider-gated (supportsRewindConversation/Files/Both). ACP echo advertises none, so '
    + 'the row runs on Claude, whose provider flags expose all three; the proof is the header '
    + '[data-aaid-rewind] menu at a completed-turn boundary.',
  sidebar:
    'The rewrite registers no sidebar.session.row.leading marker. Native sidebar rows cannot name the '
    + 'bound provider, so dashboard.sidebar-agent is a declared product-gap rather than an assertion '
    + 'on an absent hook.',
  error:
    'agent.error is the two-phase capability: phase A leaves a prepared AAID Session per required '
    + 'agent (its sidebar row key is written to .meta/error-sessions.json), then the workflow stops '
    + 'the daemon and phase B reopens that Session and sends the error prompt. The shipped turn-error '
    + 'row is the proof (or the AAID badge carries data-aaid-error / failed); the composer must stay usable.',
}
