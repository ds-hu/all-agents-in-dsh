# Paseo 用户可用 Agent 能力清单（v0.20.2 源码研究）

> 目标：为后续「能力 → DSH 原生组件」验收文档提供能力基线与出处。
> 仓库：`ref/paseo`（`package.json` version = `0.20.2`）
> 只读研究：未运行构建/测试/浏览器，未安装依赖。

**状态：已完成（全部 6 节）**

## 目录

- [0. 阅读范围与坐标约定](#0-阅读范围与坐标约定)
- [1. 能力总表](#1-能力总表)
  - [1.1 会话创建类](#11-会话创建类)
  - [1.2 消息与流式渲染类](#12-消息与流式渲染类)
  - [1.3 工具调用与内容类](#13-工具调用与内容类)
  - [1.4 权限与审批类](#14-权限与审批类)
  - [1.5 控制面（模型/模式/思考档/中断/队列）](#15-控制面模型模式思考档中断队列)
  - [1.6 会话生命周期（恢复/归档/分支/worktree/子代理）](#16-会话生命周期恢复归档分支worktree子代理)
  - [1.7 用量、诊断、错误、通知](#17-用量诊断错误通知)
  - [1.8 工作台外设（终端/diff/附件/后台任务/斜杠命令）](#18-工作台外设终端diff附件后台任务斜杠命令)
  - [1.9 Provider 能力矩阵](#19-provider-能力矩阵agentcapabilityflags)
- [2. 时间线条目全集（AgentTimelineItem）](#2-时间线条目全集agenttimelineitem)
  - [2.1 条目 kind 与渲染形态](#21-条目-kind-与渲染形态)
  - [2.2 ToolCallDetail 变体全集](#22-toolcalldetail-变体全集)
- [3. 创建与继承](#3-创建与继承)
- [4. 权限细节](#4-权限细节)
- [5. 结论：对话必需 vs 工作台能力](#5-结论对话必需-vs-工作台能力)
- [6. 未确认点](#6-未确认点)

---

## 0. 阅读范围与坐标约定

**状态：已完成**

### 0.1 版本与仓库坐标

| 事实 | 出处 |
| --- | --- |
| 版本 `0.20.2`，npm workspace monorepo，私有包 | `ref/paseo/package.json:3` |
| 工作区包：`packages/{app,cli,client,desktop,protocol,relay,server,website,plugin,workflows}` | `ref/paseo/package.json` workspaces 数组 |
| Paseo 定位：「本地 AI coding agent 的移动端监控/控制台」，agent 跑在用户机器上 | `ref/paseo/CLAUDE.md:1-3` |
| 支持的 provider（内置）：Claude、Codex、Copilot、OpenCode、Pi、Oh My Pi(OMP) | `packages/protocol/src/provider-manifest.ts:222-290` |
| 各 provider 的 mode 定义 + `permissionTier` + `isUnattended` | `packages/protocol/src/provider-manifest.ts:44-220` |

**坐标约定**：本文所有 `file:line` 均相对仓库根 `ref/paseo/`。行号对 v0.20.2 有效，跨版本会漂移。

### 0.2 三层结构（决定「用户看到什么」在哪个包里）

| 层 | 包 | 职责 | 本文用它来确认 |
| --- | --- | --- | --- |
| 协议层 | `packages/protocol` | 纯 wire schema + 已抹平各家差异的展示模型（`AgentTimelineItem`、`ToolCallDetail`、`buildToolCallDisplayModel`、`deriveAgentStateBucket`） | 能力的**类型形状**与**已归一化的语义** |
| 守护进程层 | `packages/server/src/server/agent` | 统一 agent 接口 `AgentSdk`、provider registry、会话生命周期、权限、队列、worktree、子代理 | 能力**在哪实现**、**哪些 provider 支持** |
| 客户端层 | `packages/app/src` | Expo（iOS/Android/web/Electron）UI | 能力的**用户可见形态**与**操作路径** |
| 文档层 | `docs/` | 术语、生命周期、协议兼容策略 | 术语与不变式（不重复写代码能直接读出的内容） |

### 0.3 关键文档入口

| 文档 | 取用的事实 |
| --- | --- |
| `docs/glossary.md` | 权威术语（UI 标签胜出，无同义词） |
| `docs/agent-lifecycle.md` | agent 状态机、父子关系、archive 语义、tabs vs archive、subagents track |
| `docs/architecture.md` | 包分层、WebSocket 协议、agent 生命周期、数据流 |
| `docs/timeline-sync.md` | owned agent history、rewind 退役、live stream vs 权威 fetch、分页补齐 |
| `docs/providers.md` | 新增 provider 的端到端步骤（差异点清单） |
| `docs/product.md` | 产品定位与走向 |

---

## 1. 能力总表

**状态：已完成**

表格列约定：
- **能力 ID**：`C.<域>.<序号>`，供后续验收文档逐条对照。
- **操作路径**：用户实际点击/键入的动作序列（Web/桌面 UI 为准，移动端差异在备注里）。
- **用户看到的形态**：渲染出来的东西。
- **对应协议类型**：`file:line`。
- **对应 UI 组件**：`file:line`。
- **provider 支持**：以 `AgentCapabilityFlags` + 各 provider 声明为准（见 1.9 矩阵）。

### 1.1 会话创建类

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.1.1 选择 host | 侧栏 host 选择 / 新建会话表单的 Host 选择器 | 已连接 daemon 列表；未连接时显示「Connecting to {host}...」 | `ServerInfoStatusPayloadSchema` `packages/protocol/src/messages.ts:4279-4300`（`serverId`/`hostname`/`version`） | `packages/app/src/screens/new-workspace-screen.tsx`（host 字段）、`packages/app/src/host-status-dot.tsx` | 与 provider 无关 |
| C.1.2 选择项目 | 新建会话 → Project 选择器 | 项目列表（含图标/名称）；无项目时走 add-project 流程 | `ProjectListRequestMessageSchema` `packages/protocol/src/messages.ts:1625`；项目实体 `packages/protocol/src/messages.ts:1203-1227` | `packages/app/src/components/project-picker-options.ts`、`packages/app/src/screens/open-project-screen.tsx` | 与 provider 无关 |
| C.1.3 选择 agent（provider） | 新建会话 → 模型选择器顶部的 provider 段 | provider 名 + 图标 + 该 provider 的 model 列表；`status !== "ready"` 的 provider 不可选 | `ProviderSnapshotEntry` `packages/protocol/src/agent-types.ts:135-154`；wire `packages/protocol/src/messages.ts:508-524`；RPC `get_providers_snapshot_request` `:2141`、`refresh_providers_snapshot_request` `:2149` | `packages/app/src/components/model-browser.tsx:1976`（`ModelBrowser`）、`packages/app/src/provider-selection/provider-selection.ts` | 内置 6 个：claude/codex/copilot/opencode/pi/omp，`packages/protocol/src/provider-manifest.ts:222-290`；omp `enabledByDefault:false` |
| C.1.4 选择模型 | 新建会话 → 模型选择器 → 点某个 model 行 | model 名称 + 「Default」/「Older」标记 + 可选描述；顶部有搜索框与「All models / Older models」折叠 | `AgentModelDefinition` `packages/protocol/src/agent-types.ts:91-105`（`label/isDefault/legacy/isSelectable/contextWindowMaxTokens/thinkingOptions`） | `packages/app/src/components/model-browser.tsx:852`（`ModelRow`）、`:1629`（`ModelBrowserSectionHeading`）、`packages/app/src/components/combined-model-selector.tsx:84` | 模型目录由 provider 提供，见 3.2 |
| C.1.5 选择思考档（创建时） | 选定 model 后，模型行右侧出现 thinking 选择 | `Extra high / High / Medium / Low / Minimal` 之类档位 | `AgentModelDefinition.thinkingOptions` + `defaultThinkingOptionId` `packages/protocol/src/agent-types.ts:101-102`；归一化 `:115-122` | `packages/app/src/composer/agent-controls/sheet-home.tsx:351-424`（`SelectChoiceRow`） | 只有声明了 `thinkingOptions` 的 model 才有；pi/omp/claude 明显有（见 1.9） |
| C.1.6 选择模式（创建时） | 新建会话 → Mode 控件 | 模式名 + 盾牌类图标 + 危险度配色（safe/moderate/dangerous/planning） | `AgentMode` `packages/protocol/src/agent-types.ts:80-87`；`AgentProviderModeDefinition`（含 `permissionTier`/`isUnattended`）`packages/protocol/src/provider-manifest.ts:15-20` | `packages/app/src/composer/agent-controls/sheet-home.tsx:425-528`（`ModeRadioRow`）、`packages/app/src/components/plan-card.tsx` 之外的 mode 图标 `packages/app/src/agent-controls/icons.ts` | 每个 provider 的 mode 集合不同，见 1.9；pi 的 `modes: []`（`provider-manifest.ts:278-279`） |
| C.1.7 选择隔离方式 | 新建会话 → Isolation 选择器 | 三个选项：「Project directory」「New worktree」「Existing worktree」 | `CreateAgentWorktreeTargetSchema`（`branch-off` / `checkout-branch` / `checkout-pr`）`packages/protocol/src/messages.ts:2045-2061`；`git: GitSetupOptionsSchema` `:2063-2084` | `packages/app/src/screens/new-workspace-screen.tsx:207-249`（`isolation`/`effectiveIsolation`）；文案 `packages/app/src/i18n/resources/en.ts:1543-1549` | 需要 host 能力：`worktreeRefActions` `packages/protocol/src/messages.ts:4337-4339`；`checkoutWorktreeList` `:4335-4336` |
| C.1.8 选择起始 ref（分支 / PR） | 隔离=New worktree 时出现「Start from」 | 分支列表 + PR 列表；每行带「Branch off」（新建分支）或「Check out」（直接检出）二选 | `CreateAgentWorktreeTargetSchema` `packages/protocol/src/messages.ts:2045-2055` | `packages/app/src/screens/new-workspace-screen.tsx` 的 ref picker；文案 `en.ts:1565-1597` | PR 检出依赖 forge 能力；`checkoutForgeSetAutoMerge` 等 feature 门控 `messages.ts:4344-4363` |
| C.1.9 选择启动目标 | 新建会话 → 「What to launch」 | 「Chat」或某个 terminal profile（可「Manage profiles」） | `LaunchTarget` `packages/app/src/create-agent-preferences/preferences.ts:14`；`terminal-profile.ts` | `packages/app/src/new-workspace-launch/target.ts`；文案 `en.ts:1601-1610` | 终端目标不产生 agent |
| C.1.10 创建时携带首条消息 / 图片 / 附件 | 新建会话底部输入框直接写 prompt + 附件，点 Launch | 会话立即以该 prompt 起步 | `CreateAgentRequestMessageSchema.initialPrompt/images/attachments` `packages/protocol/src/messages.ts:2063-2094` | `packages/app/src/composer/agent-composer/index.ts`、`packages/app/src/composer/attachments/` | `initialPrompt` 对非持久化 provider 无意义 |
| C.1.11 用 agent profile（预设）快速创建 | 模型选择器顶部「Profiles」段 / Command Center | 一行预设：provider + model + mode + 思考档 + system prompt | `AgentProfileSchema` `packages/protocol/src/agent-profile.ts:11-34` | `packages/app/src/agent-profiles/index.ts`、`packages/app/src/agent-profiles/settings/agent-profiles-section.tsx` | profile 存在 daemon config，跨设备共享 |
| C.1.12 导入已有 provider 会话 | 历史/新建会话 →「Import session」 | 按 host/workspace 分组的会话列表（标题/首尾 prompt 预览/最后活动时间） | `ImportAgentRequestMessageSchema` `packages/protocol/src/messages.ts:2210-2223`；`RecentProviderSessionDescriptorPayloadSchema` `:1124-1133`；`agent.import` 相关 provider 方法 `packages/server/src/server/agent/agent-sdk-types.ts:1083-1093` | `packages/app/src/components/import-session-sheet.tsx`；文案 `en.ts:492-528` | 需 provider `supportsSessionListing`（见 1.9） |
| C.1.13 创建异步回执 / 生命周期 | 点 Launch 后 | 按钮转 loading，agent 卡片先以 `initializing` 出现再变 `running` | `AgentCreateRequestSchema` `packages/protocol/src/messages.ts:2096-2102`；`agent.create.update` `:5928`、`agent.create.response` `:5940`；`features.creationLifecycle` `:4306` | `packages/app/src/screens/new-workspace-screen.tsx` 提交态 | 与 provider 无关 |

### 1.2 消息与流式渲染类

传输基础：客户端订阅 `session.events.set_subscription.request`（`packages/protocol/src/messages.ts:3836-3841`，事件枚举 `:3812-3835`），单 agent 事件走 `agent_stream`（`:4992-5003`），timeline 分页走 `agent.timeline.*`（`:2259-2300`、`:5595-5830`）。

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.2.1 发送文本 | 输入框写文字 → Enter（或 Cmd/Ctrl+Enter，取决于 `sendShortcut` 设置） | 用户气泡立即乐观插入，带 pending 态 | `SendAgentMessageSchema` `packages/protocol/src/messages.ts:1506-1514`；`send_agent_message_request` `:1681` | `packages/app/src/composer/index.tsx`、`packages/app/src/composer/actions.ts:214-310` | 全部 provider |
| C.2.2 流式文本 | 无需操作 | 文本逐字浮现；daemon 侧 60ms 合并，客户端按 backlog 定速 reveal | `turn_started` / `timeline(assistant_message)` / `turn_completed` `packages/protocol/src/agent-types.ts:477-534`；`agent_stream` `messages.ts:4992` | `packages/app/src/hooks/use-revealed-text.ts`；管线说明 `docs/agent-stream-performance.md:9-30` | 全部 provider 都发增量（Claude `includePartialMessages`、Codex `agent_message_delta`、ACP `agent_message_chunk`、Pi/OMP `text_delta`） |
| C.2.3 用户消息气泡 | 发送后留在时间线 | 气泡文本；过长折叠为「Show more」；图片缩略图可点开大图；附文件/PR/issue 徽标 | `AgentTimelineItem.user_message` `packages/protocol/src/agent-types.ts:456-462`（`text/messageId/clientMessageId/images`） | `packages/app/src/components/message.tsx:450`（`UserMessage`）、`:1837`（`ExpandableBadge`）、`packages/app/src/components/attachment-lightbox.tsx` | 与 provider 无关 |
| C.2.4 助手消息（Markdown） | 无需操作 | Markdown 渲染（标题/列表/表格/代码高亮/图表），代码块带 Copy，长文带 Copy message | `AgentTimelineItem.assistant_message` `packages/protocol/src/agent-types.ts:463` | `packages/app/src/components/message.tsx:1093`（`AssistantMessage`）、`packages/app/src/components/markdown/renderer.tsx` | 与 provider 无关 |
| C.2.5 思考过程 | 展开「Thought」行 | 默认折叠的灰字行（设置「Always expand reasoning」可默认展开全文） | `AgentTimelineItem.reasoning` `packages/protocol/src/agent-types.ts:464`；能力位 `supportsReasoningStream` `:202` | UI 映射为 `kind:"thought"` `packages/app/src/types/stream.ts:878-915`；渲染 `packages/app/src/agent-stream/view.tsx:809`（`renderThoughtItem`）；设置 `packages/app/src/i18n/resources/en.ts:3160-3163` | `supportsReasoningStream: true` 覆盖全部内置 provider（见 1.9）；为 false 时不会出现 thought 行 |
| C.2.6 轮次折叠 / 摘要行 | 设置 → Chat display：Full / Collapse tool calls / Collapse turns；点摘要行展开 | 一行「Worked for … · edited 3 files, ran 5 commands, read 2 files, searched 1 time…」 | 折叠由 `AgentTimelineItem[]` 派生，非协议字段 | `packages/app/src/agent-stream/turn-collapse/summary-line.tsx:13`（`TurnSummaryLine`）、`packages/app/src/tool-calls/detail-level/overview/model.ts:9-23`（`OverviewSummary`）与计数 `:33-64`；文案 `en.ts:2572-2599`；设置 `en.ts:3164-3172` | 与 provider 无关 |
| C.2.7 轮次页脚（耗时 / 指标 / 复制 / fork） | 悬停轮次末尾 | 「Worked for 12s」+ 指标按钮（hover card / sheet）+ Copy turn + 「Fork chat from here」 | `turn_completed` 携带 `usage`/`metrics` `packages/protocol/src/agent-types.ts:480-486`；`AgentMetric` `:245-249` | `packages/app/src/components/message.tsx:676`（`AssistantTurnFooter`）、`:916`（`TurnCopyButton`）、`packages/app/src/components/turn-metrics.tsx:32`（`TurnMetricsButton`）、`packages/app/src/components/metrics-list.tsx:13`、`packages/app/src/components/assistant-fork-menu.tsx` | 指标行由 provider 提供；`withModelMetric` 保证至少一行 Model，`packages/server/src/server/agent/agent-metrics.ts:42-52` |
| C.2.8 中断当前轮次 | 运行中发送按钮变 Stop / 点 Interrupt / `sendBehavior=interrupt` 时直接 Enter | 按钮转 loading，随后轮次结束并显示已取消 | `CancelAgentRequestMessageSchema` `packages/protocol/src/messages.ts:2231-2235`；`turn_canceled` `agent-types.ts:508`；会话接口 `interrupt()` `packages/server/src/server/agent/agent-sdk-types.ts:880-886` | `packages/app/src/composer/actions.ts:200`（`cancelAgent`）、`packages/app/src/composer/input/state.ts:14`；文案 `en.ts:154`、`en.ts:164-168` | 全部；幂等契约见 `docs/agent-lifecycle.md:109-121` |
| C.2.9 Steer（运行中插入指令） | 运行中发送且 `sendBehavior=steer`，或长按「Send and steer」 | 消息并入当前轮，模型不重启 | `ActiveTurnBehaviorSchema = interrupt \| steer` `messages.ts:1490-1491`；`AgentActiveTurnBehavior = interrupt \| steer \| queue` `:1493-1494`；`steerActiveTurn?()` `agent-sdk-types.ts:868` | `packages/app/src/composer/index.tsx:1579-1665`、`packages/app/src/composer/input/state.ts:6-17`；设置项 `en.ts:3120-3140` | 可选能力；不支持时退化为 `interrupt` |
| C.2.10 排队消息（下一条） | 运行中 `sendBehavior=queue`，或长按「Queue message」 | 输入框上方「Queued messages」轨道，每行可 Send now / Edit / Cancel | `agent.queue.*` 同步集合 `messages.ts:2314-2378`（`QueuedAgentMessagePayload` `:2337-2352`）；feature `agentMessageQueue` 见 `:4313-4315` 区块 | `packages/app/src/agent-queue/model.ts:132-140`、`packages/app/src/composer/queue/track.tsx:51-103`；语义 `docs/agent-lifecycle.md:440-474` | 需 host feature `agentMessageQueue`；缺失时 `queue` 降级为 `steer`（`packages/app/src/composer/input/state.ts:13-16`） |
| C.2.11 编辑 / 撤回队列行 | 队列轨道 → Edit / Cancel | Edit 撤回该行并把文本+附件填回输入框；Cancel 直接撤回 | `agent.queue.withdraw.request` `messages.ts:2365-2371` | `packages/app/src/agent-queue/model.ts`；语义 `docs/agent-lifecycle.md:455-460` | 只能编辑自己发的消息（`QueuedMessageSender.kind === "user"`） |
| C.2.12 向上翻历史 | 滚到顶 | 加载更早 timeline 页；失败提示「Couldn't load older history」 | `FetchAgentTimelineRequestMessageSchema` `messages.ts:2264-2279`；`TimelineFreshnessSchema` `:2392` | `packages/app/src/agent-stream/history-start-pagination.ts`、`packages/app/src/timeline/fetch-agent-timeline-once.ts`；文案 `en.ts:1889-1891` | 与 provider 无关；正确性见 `docs/timeline-sync.md` |
| C.2.13 时间线同步状态 | 连接抖动时 | 细条 + 「Couldn't refresh agent history. Retrying…」 | `agent.timeline.set_subscription.request` `messages.ts:2394-2401`（`cursors` 判定 `current`/`behind`） | `packages/app/src/timeline/sync-status.tsx`、`packages/app/src/timeline/viewed-timeline-sync.ts`；文案 `en.ts:313-314` | 与 provider 无关 |
| C.2.14 发送去重 | 断线时发送 | 气泡保留本地 pending，重连按 `clientMessageId` 去重补发 | `SendAgentMessageSchema.messageId`（去重 ID）`messages.ts:1510`；`agentRequestReceipts` feature `:4302-4303` | `packages/app/src/composer/actions.ts`、`packages/app/src/stores/session-store.ts` | 与 provider 无关 |

### 1.3 工具调用与内容类

一行工具卡片的结构固定：`图标 + displayName + summary`（+ 可选 errorText），点开展开细节。`displayName/summary` 由**纯函数**决定，与 UI 无关：`buildToolCallDisplayModel`（`packages/protocol/src/tool-call-display.ts:160-188`）。顺序是 **Paseo 工具目录 → canonical detail → unknown-detail override → humanize(name)**（`:162-181`）。图标由 `resolveToolCallIcon` 决定（`packages/app/src/utils/tool-call-icon.ts:33-39`），图标集合固定 9 个 `TOOL_CALL_ICON_NAMES`（`packages/protocol/src/agent-types.ts:251-261`）。

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.3.1 工具卡片（单条） | 无需操作；点一行展开 | 一行：图标 + 名字 + 摘要；running 时有 shimmer，failed 为红字，canceled 灰 | `ToolCallTimelineItem`（4 个 status 变体）`packages/protocol/src/agent-types.ts:364-401`；wire `messages.ts:850-857` | `packages/app/src/components/message.tsx:2064`（`ToolCall`）；展示模型 `packages/app/src/tool-calls/presentation.ts:46-98` | `supportsToolInvocations` 全 true（`codex-app-server-agent.ts:307` 等）；不支持则无此卡片 |
| C.3.2 工具卡片（分组汇总） | 连续多条工具调用自动合并 | 一段「Thought」+ 计数行：edited N files / ran N commands / read N files / searched N times / used N other tools / called Paseo N times | 派生，非协议字段 | 分组 `packages/app/src/tool-calls/detail-level/grouping.ts:6-35`；汇总 `packages/app/src/tool-calls/detail-level/overview/model.ts:9-64`；视图 `packages/app/src/agent-stream/view.tsx` 的 `OverviewToolCallGroupView`；文案 `en.ts:2572-2599` | 与 provider 无关 |
| C.3.3 shell / 命令 | 点开 shell 卡 | 完整命令行 + 终端风格输出（等宽、可滚动、可选中） | `ToolCallDetail.type === "shell"` `agent-types.ts:265-272`（`command/cwd/output/exitCode`） | `packages/app/src/components/tool-call-details.tsx:169`（`ShellDetailSection`） | 所有执行型 provider |
| C.3.4 read / 读文件 | 点开 read 卡 | 文件路径（去掉 cwd 前缀）+ 带行号的文件内容 | `type === "read"` `agent-types.ts:273-279`（`filePath/content/offset/limit`） | `tool-call-details.tsx:466-525` 分支、`:229`（`ScrollableTextSection`） | 摘要用 `stripCwdPrefix`，`tool-call-display.ts:70-79` |
| C.3.5 edit / 改文件 | 点开 edit 卡 | 统一 diff（红绿行），可跳转打开文件 | `type === "edit"` `agent-types.ts:280-286`（`oldString/newString/unifiedDiff`） | `tool-call-details.tsx:153`（`useDiffLines`）、`:208`（`EditDetailSection`）；行渲染 `packages/app/src/components/diff-viewer.tsx` | Claude/Codex/ACP/Pi/Omp 都映射到该 detail |
| C.3.6 write / 写文件 | 点开 write 卡 | 文件路径 + 写入内容全文 | `type === "write"` `agent-types.ts:287-291` | `tool-call-details.tsx:483-494` | 同上 |
| C.3.7 search / 搜索（含 web） | 点开 search 卡 | 命中内容（grep 风格）+ 文件路径列表 + 网页结果（title+url）+ annotations；支持 `content/files_with_matches/count` 三种模式 | `type === "search"` `agent-types.ts:292-309`（`query/toolName/content/filePaths/webResults/numFiles/numMatches/durationMs/truncated/mode`） | `tool-call-details.tsx:315`（`buildSearchSections`） | `toolName` 区分 `search/grep/glob/web_search` |
| C.3.8 fetch / 抓网页 | 点开 fetch 卡 | URL + 状态码 + 字节数 + 抓取结果全文 | `type === "fetch"` `agent-types.ts:310-319` | `tool-call-details.tsx:269`（`FetchDetailSection`） | 仅声明了 web 抓取工具的 provider |
| C.3.9 worktree_setup / 建 worktree | 无需点开（无内联细节），走独立的 setup callout | 分支名 + 逐步命令日志（running/completed/failed + exitCode + 耗时） | `type === "worktree_setup"` `agent-types.ts:320-335` | `packages/app/src/components/worktree-setup-callout-source.tsx`、`-policy.ts`；`tool-call-details.tsx:477` 显式返回空 | 仅当 agent 触发 worktree 创建 |
| C.3.10 sub_agent / 子代理卡片 | 点开 → 打开该子代理 | 子代理类型 + 描述 + 子会话入口 | `type === "sub_agent"` `agent-types.ts:336-347`（`subAgentType/description/childSessionId`） | `tool-call-details.tsx:477` 返回空；跳转走 `packages/app/src/subagents/` | Claude（Task）/Codex/OpenCode 等有 provider 子代理的才有 |
| C.3.11 plain_text / 纯文本卡 | 点开 | 一行自定义 label + 正文（如 ACP 的 chooser 提示） | `type === "plain_text"` `agent-types.ts:348-353`（`label/text/icon`） | `tool-call-details.tsx:510-514` | ACP 系（Copilot 等）常用 |
| C.3.12 plan detail（工具级计划） | 代码里 `detail.type === "plan"` | 计划卡片（Markdown 渲染） | `type === "plan"` `agent-types.ts:354-357` | `packages/app/src/components/plan-card.tsx:26`（`PlanCard`），`isPlan` 由 `presentation.ts` 判定 | 计划模式下的 provider |
| C.3.13 unknown + Paseo 工具目录 | 点开 | Paseo 自己的 MCP 工具（create_agent 等）显示语义标签 + 结构化的 Details / Result 字段表 | `type === "unknown"` `agent-types.ts:358-361`；目录 `packages/protocol/src/paseo-tool-presentation/catalog.ts`（458 行） | 展示 `packages/protocol/src/paseo-tool-presentation/index.ts:37-51`；细节分区 `.../detail-sections.ts:174-206`；渲染 `tool-call-details.tsx:431-465` | 仅 Paseo 自身工具（`paseo_*` / MCP `paseo` server） |
| C.3.14 MCP 工具命名 | 无需操作 | 非 Paseo 的 MCP 工具显示 `server.tool`；否则 humanize | `McpToolIdentity{server,tool}` `agent-types.ts:604-607`；命名规则 `tool-call-display.ts:152-158` | 同 C.3.1 | `supportsMcpServers`：claude/codex/copilot/opencode/omp true，**pi false**（`providers/pi/agent.ts:199`） |
| C.3.15 todo / 任务清单卡片 | 无需操作（agent 推送） | 「Tasks 2/5」卡片，逐项 pending / in_progress / completed，带活动描述（Created/Started/Completed） | `AgentTimelineItem.todo` + `AgentTaskItem` `agent-types.ts:439-445`、`:466` | `packages/app/src/components/message.tsx:1615`（`TodoListCard`）；文案 `en.ts:470-486` | Claude（TodoWrite）、OMP（`todo-mapper.ts`）等；`packages/server/src/server/agent/providers/omp/todo-mapper.ts` |
| C.3.16 工具错误 | 失败的工具卡 | 红字错误正文（`Error` 段） | `status: "failed"` 携带 `error` `agent-types.ts:387-390`；格式化 `tool-call-display.ts:53-68` | `packages/app/src/components/tool-call-details.tsx:526`（`ErrorSection`） | 与 provider 无关 |
| C.3.17 工具细节未到达时的占位 | 点开正在跑的工具 | 骨架屏 / 「No additional details available」 | — | `tool-call-details.tsx:550`（`LoadingSkeleton`）；文案 `en.ts:2560-2565` | 与 provider 无关 |

### 1.4 权限与审批类

权限请求是一条**独立于时间线**的顶部卡片（渲染在 timeline 头部之上，非 timeline item）：`packages/app/src/agent-stream/view.tsx:157-172`（`renderPendingPermissionsNode`）。数据源是 agent 快照里的 `pendingPermissions`（`packages/protocol/src/messages.ts:1069`）与事件 `agent_permission_request`（`:3816`）。

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.4.1 工具权限卡 | agent 请求权限时自动出现在时间线顶部 | 标题（MCP 工具读作时间线行名，否则 provider 原文）+ 描述 + 细节 + 按钮组 | `AgentPermissionRequest` `agent-types.ts:552-566`；wire `messages.ts:667`；事件 `permission_requested` `agent-types.ts:516-521` | `packages/app/src/agent-stream/view.tsx:1556`（`PermissionRequestCard`）；标题规则 `packages/app/src/agent-stream/permission-title.ts:4-18` | 全部（`supportsToolInvocations` 的 provider 才会产生工具审批） |
| C.4.2 通用两按钮（Deny / Accept） | 点 Accept 或 Deny | 两个按钮；Accept 为主色，Deny 为 danger | `AgentPermissionAction` `agent-types.ts:544-550`；兜底构造在 `view.tsx:1586-1605` | `view.tsx:1586-1605` | provider 未给 `actions` 时使用；Deny 固定回传 `message: "Denied by user"`（`view.tsx:1673-1685`） |
| C.4.3 provider 自带选项按钮（含「Always allow」） | 点 provider 给出的任一按钮 | 每个选项一个按钮，label 由 provider 决定（如「Allow once」「Always allow」「Reject once」） | `AgentPermissionAction{id,label,behavior,variant?,intent?}` `agent-types.ts:544-550` | `view.tsx:1533-1548`（按钮渲染）、`:1660-1686`（响应） | **ACP 系**（Copilot / generic ACP）把 ACP 的 `allow_once/allow_always/reject_once/reject_always` 全量映射成按钮，`packages/server/src/server/agent/providers/acp-agent.ts:4938-4942`；OMP `providers/omp/rpc-ui-permission-mapper.ts:75`；OpenCode v2 `providers/opencode/v2/permissions.ts:121` |
| C.4.4 计划审批 | 计划模式结束后出现 Plan 卡 | 「Plan」卡 + 折叠全文 + 「Reject」/「Implement」/「Implement with {mode}」 | `kind: "plan"` `agent-types.ts:540`；`intent: implement \| implement_resume \| dismiss` `:544-550` | `packages/app/src/components/plan-card.tsx:26`；按钮来自 `view.tsx:1596-1605`、`:1741-1770`；文案 `en.ts:291-303` | Claude：`providers/claude/agent.ts:1229-1264`（`bypassPermissions`/`auto` 时追加 `implement_resume`）；Codex：`codex-app-server-agent.ts:1288-1317` |
| C.4.5 提问表单（Agent 反问） | 权限卡变成表单：单选/多选 + 「Other」自由输入 | 问题列表 + 选项 + 提交/下一步 | `kind: "question"` `agent-types.ts:557`；回答走 `AgentPermissionResponse.updatedInput.answers` | `packages/app/src/components/question-form-card.tsx:334`；表单模型 `packages/app/src/components/question-form-card-core.ts:11-77`；文案 `en.ts:436-442` | Claude `AskUserQuestion`（`providers/claude/agent.ts:1189`）、Codex `codex/async-questions.ts:115`、OMP `form-question.ts`/`ask.test.ts`、Pi（extensions） |
| C.4.6 模式切换请求 | 出现在同一卡片位 | 与工具权限同形态，按钮为模式选项 | `kind: "mode"` `agent-types.ts:540`；发射方 `providers/acp-agent.ts:4919`（ACP `switch_mode`） | 同 C.4.3 | 目前**只有 ACP** 会发 kind=mode |
| C.4.7 一次性 vs 始终 | — | 见描述 | 见下 | — | 见 4.2 |
| C.4.8 权限 responder API | 客户端提交 | 按钮转 spinner，成功后卡片消失 | `AgentPermissionResponseSchema` `messages.ts:646-666`；客户端方法 `packages/client/src/daemon-client-core.ts:7290`（`respondToPermission`）、`:7683`（`respondToPermissionAndWait`，UI 用 15s 超时） | `view.tsx:1620-1710` | 与 provider 无关；`followUpPrompt` 会额外触发一轮，`packages/server/src/server/agent/permission-response.ts:31-38` |
| C.4.9 无人值守自动拒绝 | 无人工在场（Hub 调度/其子代理） | 卡片不出现，agent 收到固定的改写提示后继续 | `packages/server/src/server/agent/unattended-permission-policy.ts:19-26`（`UNATTENDED_HUB_PERMISSION_DENY_MESSAGE`）、`:28-51`（判定） | 服务端策略，无 UI | 与 provider 无关 |
| C.4.10 「始终允许」的协议位（未接入 UI） | — | 无按钮 | `AgentPermissionRequest.suggestions` `agent-types.ts:563`；`AgentPermissionResponse.allow.updatedPermissions` `:572-574`；`AgentPermissionUpdate = AgentMetadata` `:542` | **app 侧无消费**（grep `suggestions`/`updatedPermissions` 在 `packages/app/src` 无命中） | Claude 会把 SDK 的 suggestions 透传（`providers/claude/agent.ts:6036-6038`），并在响应时归一化回传（`:3436`）——**能力存在但 UI 不暴露** |

### 1.5 控制面（模型 / 模式 / 思考档 / 中断 / 队列）

控制面全部是「即时 RPC」，不是对话消息。四个单字段 RPC：`set_agent_mode_request`（`messages.ts:2410-2416`）、`set_agent_model_request`（`:2431-2437`）、`set_agent_thinking_request`（`:2452-2458`）、`set_agent_feature_request`（`:2466-2473`）；另有一个批量包 `agent.config.apply.request`（`:2495-2500`，`AgentConfigApplySchema` `:2487-2493`）。响应统一为 `AgentActionResponsePayloadSchema{accepted,error,notice}`（`:2419-2425`）——`notice` 会被客户端转成 toast（`packages/app/src/utils/provider-notice-toast.ts`）。

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.5.1 切换模型 | 输入框下方模型名 → 选 model | 控件立即显示新模型；失败 toast | `set_agent_model_request` `messages.ts:2431-2437`；provider 侧 `setModel?()` `packages/server/src/server/agent/agent-sdk-types.ts:902-905`；事件 `model_changed` `agent-types.ts:494` | `packages/app/src/composer/agent-controls/index.tsx:1305-1335`、`packages/app/src/composer/agent-mutations.ts`、`packages/app/src/components/model-browser.tsx` | 需要 provider 实现 `setModel`；不支持时只能新建会话 |
| C.5.2 切换模式（approval mode） | 输入框下方盾牌图标 → 选 mode | 图标/颜色随 tier 变（safe 绿 / moderate 黄 / dangerous 红 / planning 紫）；可能弹 provider notice toast | `set_agent_mode_request` `messages.ts:2410-2416`；`setMode()` `agent-sdk-types.ts:874`；事件 `mode_changed` `agent-types.ts:488-493` | `packages/app/src/composer/agent-controls/mode-control.tsx:76-325`、`packages/app/src/agent-controls/icons.ts` | `supportsDynamicModes`：claude/opencode/copilot/pi/omp **true**，**codex false**（`providers/codex-app-server-agent.ts:304`，Codex 走静态 mode 列表重建） |
| C.5.3 切换思考档 | 模型名旁的 thinking 控件 | 档位列表；同一次会话即可改 | `set_agent_thinking_request` `messages.ts:2452-2458`；`setThinkingOption?()` `agent-sdk-types.ts:906`；事件 `thinking_option_changed` `agent-types.ts:495-499` | `packages/app/src/composer/agent-controls/sheet-home.tsx:351-424`、`packages/app/src/agent-controls/option-controls.ts` | 只有 model 声明了 `thinkingOptions` 才有；否则显示「This model has no thinking levels」（`en.ts:3675-3676`） |
| C.5.4 provider 自定义 composer 控件 | 工具栏上的额外图标/下拉（如 Codex 的 Speed） | toggle 或 select；写回该 agent 的 `options` | `AgentOptionControl`（`toggle\|select`，带 `key/label/icon/choices/defaultValue`）`agent-types.ts:180-193`、`messages.ts:460-506`；应用语义 `applyOptions?()` `agent-sdk-types.ts:907-919`；RPC `set_agent_feature_request` `messages.ts:2466-2473`（兼容位），新路径是 `options` patch | `packages/app/src/composer/agent-controls/control-items.tsx:20-70`；状态读取 `packages/app/src/agent-controls/option-controls.ts` | `listControls` 实现者：claude `providers/claude/agent.ts:1985`、acp `providers/acp-agent.ts:1355`、opencode `providers/opencode-agent.ts:1721`、omp `providers/omp/agent.ts:2999`、pi `providers/pi/agent.ts:3025`；codex 由 `providers/codex-feature-definitions.ts:23-49` 生成（Speed / Plan 等） |
| C.5.5 中途切换 agent（同对话换 provider） | 模型选择器里选另一个 provider 的模型 → 下一条消息生效 | 时间线插入一条「Switched from Claude to Codex」+「N items transferred (chars/budget)」；队列行显示「Switches to {provider}」 | `agent.provider.switch.request` `messages.ts:2538-2556`；时间线 `ProviderSwitchTimelineItem` + `ProviderSwitchContextSummary` `agent-types.ts:420-437`；handoff 构造 `packages/server/src/server/agent/provider-switch/handoff-context.ts:15-20`（`HANDOFF_TAIL_LIMIT=80`、`MAX_HANDOFF_CONTEXT_CHARS`） | `packages/app/src/composer/provider-switch/store.ts`（staged switch 状态机）、`packages/app/src/components/message.tsx:1485`（`ProviderSwitchMarker`）、文案 `en.ts:233-236` | 需 host feature `providerSwitching`（`messages.ts:4441-4442`，v0.18.0 起）；能力由 `ProviderSnapshotEntry.launchWrap` 之外无门控，但目标 provider 必须可用 |
| C.5.6 重新加载会话（refresh） | host 掉线/会话失步时的重试 | 重新拉取该 agent 快照 | `RefreshAgentRequestMessageSchema` `messages.ts:2225-2229` | `packages/app/src/agent-panel` 的重新加载路径 | 与 provider 无关 |
| C.5.7 回退（rewind） | 某条用户消息旁「Rewind to this message」→ 选 Rewind conversation / files / both | 确认提示「This action cannot be undone」；之后时间线截断到该消息前 | `AgentRewindRequestMessageSchema` `messages.ts:2519-2526`；`AgentRewindModeSchema = conversation\|files\|both` `:2517`；能力位 `supportsRewindConversation/Files/Both` `agent-types.ts:204-206` | `packages/app/src/components/rewind/rewind-menu.tsx`、`use-rewind-capabilities.ts`；文案 `en.ts:2422-2434`；语义 `docs/timeline-sync.md` | claude `agent.ts:414-416` = 三个 true；pi `agent.ts:202-204` = conv true 其余 false；codex `:308-310` = conv true；opencode `:146-148` = 仅 both true；copilot `:47-49` = 全 false |
| C.5.8 停止某条后台工作 | 后台任务 pill → 行内 Stop | 行转「Stopping…」，完成后从列表消失 | `AgentBackgroundWorkStopRequestMessageSchema` `messages.ts:2306-2312`；`stopBackgroundWork?()` `agent-sdk-types.ts:888` | `packages/app/src/background-work/`；文案 `en.ts:445-461` | 取决于 provider 是否上报 `canStop` |
| C.5.9 配置批量应用 | 无直接 UI（插件/编排用） | — | `agent.config.apply.request` `messages.ts:2495-2500` | 无独立 UI | 与 provider 无关；provider 级拒绝可能留下部分生效 |
| C.5.10 无人值守模式（unattended） | 选择标记 `isUnattended` 的 mode | 该 mode 下工具不再弹权限（由 provider 机制实现） | `AgentMode.isUnattended` `agent-types.ts:86`；provider 定义 `provider-manifest.ts:18-19`；`getUnattendedModeId` `provider-manifest.ts:336-345` | mode 选择器里以 `ShieldOff` 图标 + danger 色出现 | claude `bypassPermissions`、codex `full-access`、copilot `allow-all`、omp `full`；**opencode / pi 没有** unattended mode |

### 1.6 会话生命周期（恢复 / 归档 / 分支 / worktree / 子代理）

语义来源：`docs/agent-lifecycle.md`（状态机 `:5-13`、重启恢复 `:15-34`、运行时驻留 `:36-107`、归档 `:315-390`、tab vs 归档 `:394-407`、队列轨道 `:440-474`、子代理轨道 `:475-514`）。

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.6.1 打开旧会话 = 恢复 | 侧栏/历史点一条 agent | 先显示缓存，再「Loading agent history」→ 正常时间线 | `AgentPersistenceHandle` `agent-types.ts:209-215`；`resume_agent_request` `messages.ts:2203-2208`；`ensureAgentLoaded()` 语义 `docs/agent-lifecycle.md:36-41` | `packages/app/src/app/h/[serverId]/agent/[agentId].tsx`、`packages/app/src/panels/agent-panel.tsx`；文案 `en.ts:305-334` | 需 `supportsSessionPersistence`（全内置 provider true） |
| C.6.2 Daemon 重启后自动续跑 | Host 设置里开 `agents.resumeOnStartup` | 重启后 agent 自动发一条「Resume working.」 | 配置项 `resumeOnStartup` / `resumePrompt` `packages/protocol/src/messages.ts:329-331`；语义 `docs/agent-lifecycle.md:15-34` | Host 设置页（`packages/app/src/app/settings/hosts/[serverId]/[hostSection].tsx`） | 默认**关闭**；只对记录为 running 的 agent 生效 |
| C.6.3 空闲运行时回收 | 无操作（1 小时无活动） | agent 变 `closed` 但仍可打开 | 配置项 `idleRuntimeCleanup` `packages/protocol/src/messages.ts:326-328`；语义 `docs/agent-lifecycle.md:47-75` | Host 设置页 | 每个 provider 有自己的 veto 检查（`docs/agent-lifecycle.md:60-75`） |
| C.6.4 归档 agent | tab 关闭（root agent）/ agent 菜单 Archive / `/:exit` | 从活动列表消失，历史里仍在；archived 徽标；再次打开显示「This agent is archived / Unarchive」 | `ArchiveAgentRequestMessageSchema` `messages.ts:1180-1184`；软删实现 `packages/server/src/server/agent/agent-archive.ts:11-24` | `packages/app/src/components/archived-badge.tsx`、`archived-agent-callout.tsx`；文案 `en.ts:330-334`、`:370-373` | 全局（服务端）语义，跨客户端一致 |
| C.6.5 取消归档 | archived callout 的 Unarchive | 按钮转 spinner，成功提示 | 无独立 RPC：走 `refresh_agent_request`（`messages.ts:2225-2229`）→ `AgentManager.unarchiveSnapshot`（`packages/server/src/server/agent/agent-manager.ts:4372-4440`）+ provider `unarchiveNativeSession`（`agent-sdk-types.ts:1114-1120`） | `packages/app/src/hooks/use-unarchive-agent.ts:17-68`、`archived-agent-callout.tsx` | provider 原生归档钩子可选 |
| C.6.6 删除 agent | agent 菜单 Delete | 二次确认后彻底移除（含 timeline 与 provider 子会话） | `DeleteAgentRequestMessageSchema` `messages.ts:1174-1178` | agent 菜单 | 与归档不同：不可恢复 |
| C.6.7 关闭 tab（≠归档） | 点 tab 上的 × | root agent 关闭会弹「还在运行」确认并归档；**子代理关闭只是布局**，不动生命周期 | 语义 `docs/agent-lifecycle.md:394-407` | `packages/app/src/screens/workspace/workspace-tab-menu.ts`、`packages/app/src/components/ui/*` | 与 provider 无关 |
| C.6.8 从某条消息 fork 新会话 | 助手消息的「Fork chat from here」→ 新 tab / 新 workspace | 新 agent 带上该点之前的历史（作为附件/上下文） | `agent.fork_context.request` `messages.ts:2402-2408`（`boundaryCursor`/`boundaryMessageId`）；响应 `:5866-5876`（`TextAttachment` + `itemCount`） | `packages/app/src/components/assistant-fork-menu.tsx`；文案 `en.ts:387-395` | 需 host 支持（文案里有「Update the host to use this.」兜底） |
| C.6.9 子代理（Paseo 管理的 agent） | 底部 subagents pill → 展开面板 → 点一行开 tab | pill 显示数量；面板每行：标题/状态/来源；跨 workspace 子代理自动开 tab | 成员规则 `parentAgentId === id && !archivedAt`，`docs/agent-lifecycle.md:481-486`；父子标签 `packages/protocol/src/agent-labels.ts` | `packages/app/src/subagents/track.tsx`、`packages/app/src/subagents/select.ts`、`packages/app/src/panels/agent-tracks.tsx` | agent 通过 `create_agent` MCP 工具创建（`docs/agent-lifecycle.md:122-127`） |
| C.6.10 provider 原生子代理 | 同一 pill 里的 provider 行；点开是**只读**时间线 | 只读 pane：无 composer/归档/rewind/fork | `ProviderSubagentDescriptorPayloadSchema` `messages.ts:5650-5668`；RPC `agent.provider_subagents.list.request` `:2294`、`...timeline.get.request` `:2380`、`agent.provider_subagents.update` `:5801` | `packages/app/src/subagents/provider-store.ts`、`packages/app/src/panels/provider-subagent-panel.tsx` | Claude（task 协议）、Codex、OpenCode（`docs/agent-lifecycle.md:487-514`） |
| C.6.11 脱离子代理（detach） | subagents 轨道行的 detach | 该 agent 从父轨道消失，成为 root agent；不停止、不归档 | `agent.detach.request` / `.response` `messages.ts:2507-2515` | `packages/app/src/subagents/detach-subagent.ts`、`use-detach-subagent.ts`；语义 `docs/agent-lifecycle.md:151` | 与 provider 无关 |
| C.6.12 归档子代理（不关 tab） | 轨道行的 archive 按钮 | 二次确认；确认后从轨道消失 | — | `packages/app/src/subagents/archive-subagent.ts`、`archive-finished.ts` | 仅 Paseo 管理型子代理（provider 行无此按钮） |
| C.6.13 workspace 隔离（worktree） | 新建会话时选 New worktree；或 workspace header 的 branch 切换 | 每个 workspace 有独立目录/分支；header 显示分支与 diff 统计 | `CreateAgentWorktreeTargetSchema` `messages.ts:2045-2061`；`checkout.worktrees.list.request` `:2921` | `packages/app/src/screens/new-workspace-screen.tsx`、`packages/app/src/components/branch-switcher.tsx`、`packages/app/src/screens/workspace/workspace-header-*.tsx` | 需要 git；feature 门控见 C.1.7 |
| C.6.14 workspace 归档 / 恢复 | workspace 菜单 Archive；toast 里 Undo 或 Cmd/Ctrl+Z | 归档 toast（可撤销），之后 workspace 进归档区；恢复走显式 Unarchive / Restore | `WorkspaceArchiveUndoRequestSchema` `messages.ts:1327`；`workspace.recovery.restore.request` `:1319-1325` | `packages/app/src/components/workspace-archive-shortcut-handler.tsx`、`packages/app/src/archived-workspaces/`；语义 `docs/agent-lifecycle.md:340-390` | 与 provider 无关 |
| C.6.15 workspace setup 脚本 | workspace 首次创建时自动跑 setup | setup callout / 逐步日志；`worktree_setup` detail 卡片同源 | `start_workspace_script_request` `messages.ts:3625-3629`；`workspace.script.*` `:3631-3668`；feature `workspaceSetupRun` `:4340-4341` | `packages/app/src/components/workspace-setup-dialog.tsx`、`worktree-setup-callout-*.tsx` | 与 provider 无关 |
| C.6.16 后台 agent / 后台 workspace | 创建时勾 background（编排用） | 默认列表/tab/通知里不出现 | `AgentSnapshotPayload.background` `messages.ts:1085-1087`；`create_agent_request.background` `:2089-2091`；feature `backgroundAgents` `:4314-4315` | 无直接 UI 开关（由 MCP/CLI 设） | 与 provider 无关 |
| C.6.17 autoArchive | 创建时带 `autoArchive: true`（编排用） | 首轮结束后 agent 自动归档，workspace 一起 | `create_agent_request.autoArchive` `messages.ts:2083-2084` | 无 UI | 与 provider 无关 |

### 1.7 用量、诊断、错误、通知

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.7.1 上下文窗口表 | 输入框右侧环形表 / 上下文详情 | 环形百分比 + 「{{used}} / {{max}} tokens」+ 会话费用 + 会话指标行 | `AgentUsage`（`contextWindowMaxTokens/contextWindowUsedTokens/totalCostUsd`）`agent-types.ts:230-237`；`usage_updated` `:487` | `packages/app/src/components/context-window-meter.tsx`、`context-window-details.tsx`；文案 `en.ts:2607-2614` | provider 报多少显示多少；模型 `contextWindowMaxTokens` 来自 `AgentModelDefinition` `agent-types.ts:100` |
| C.7.2 账户/套餐用量（Plan usage） | 侧栏用量卡 / usage modal | 每张卡一个来源：Session / Weekly / Monthly / Credits，带重置时间与进度条 | `usage.list_reports.request` `messages.ts:2195-2201`；`UsageReportEntrySchema` `:7675-7713`；`provider.usage.list.request` `:2190`；feature `usageSources` `:4321` | `packages/app/src/usage/usage-modal.tsx`、`card.tsx`、`bars`/`meter`/`window-bar`；文案 `en.ts:2640-2719` | 只有内置 usage source 的 provider 有（Claude / Codex 有 `rate-limit-usage.ts`，见 `providers/claude/rate-limit-usage.ts`、`providers/codex/rate-limit-usage.ts`） |
| C.7.3 轮次级指标 | 轮次页脚 → 指标按钮 | hover card / tooltip / sheet 三种形态，label+value 行，带 tone 色 | `AgentMetric` `agent-types.ts:245-249`；`turn_completed.metrics` `:485`；服务端清洗 `packages/server/src/server/agent/agent-metrics.ts:6-40` | `packages/app/src/components/turn-metrics.tsx:32-72`、`metrics-list.tsx:13-40` | 每 provider 自定指标集合（`providers/*/metrics.ts`） |
| C.7.4 Agent 会话指标 | 同上，快照里的 `sessionMetrics` | 同 MetricsList | `AgentSnapshotPayload.sessionMetrics` `messages.ts:1076` | 复用 `metrics-list.tsx` | 同上 |
| C.7.5 轮次失败提示 | 无需操作 | 时间线里一条红色 notification（`turn_failed` 被投影成 `type:"error"` 时间线条目）；agent 状态转 `error` | `turn_failed` `agent-types.ts:500-507`（`error/code/diagnostic`）；投影 `packages/server/src/server/agent/agent-manager.ts:7391-7427`（`appendSystemErrorTimelineMessage` `:7855`、`formatTurnFailedMessage` `:7880`） | 渲染 `packages/app/src/agent-stream/view.tsx:966`（`<Notification/>`）、`packages/app/src/components/message.tsx:1275` | 与 provider 无关 |
| C.7.6 上一轮错误残留 | 打开 agent | 快照里的 `lastError` 用于 host 错误条 | `AgentSnapshotPayload.lastError` `messages.ts:1077` | `packages/app/src/app/h/[serverId]/agent/[agentId].tsx:154`（`lastHostError`） | 与 provider 无关 |
| C.7.7 重试 | **没有「重试上一轮」按钮** | 用户需自己重发（错误已作为时间线条目留在上下文里） | — | — | 全 provider 一致；provider 侧的 auth/限流重试在 provider 内部（如 `providers/codex/rate-limit-usage.ts`） |
| C.7.8 Provider 诊断 | Host 设置 → provider 行 → 诊断 | 一段诊断文本（如 CLI 版本/登录态） | `ProviderDiagnosticRequestMessageSchema` `messages.ts:2156-2160`；`getDiagnostic?()` `agent-sdk-types.ts:1103` | `packages/app/src/usage/host-usage-section.tsx` 之外的 provider 设置页 | 可选能力，provider 未实现则无入口 |
| C.7.9 Provider 安装/更新状态 | Host 设置 → provider | 未安装/需更新/已安装 + 一键安装/更新 + 进度 | `provider.installation.*.request` `messages.ts:2162-2187`；`features.providerInstallation` `:4324-4325` | `packages/app/src/components/provider-installation.tsx`、`provider-update-progress.ts` | 与 provider 无关（provider 决定 inspect 实现） |
| C.7.10 Provider notice（toast） | 切 mode/model 后可能弹 | 顶部/底部 toast，三级 info/warning/error | `AgentProviderNotice` `agent-types.ts:17-20`；响应里 `notice` `messages.ts:2419-2425` | `packages/app/src/utils/provider-notice-toast.ts` | provider 可选返回 |
| C.7.11 注意力通知 | agent 需要人时（finished/error/permission） | 侧栏红点/attention 徽标；可选系统推送 | `attention_required` 事件 `agent-types.ts:529-534`；快照 `requiresAttention/attentionReason/attentionTimestamp` `messages.ts:1080-1083` | `packages/app/src/components/agent-status-dot.tsx`、`packages/app/src/notification-open/`；文案 `en.ts:365-369` | 与 provider 无关 |
| C.7.12 通知偏好 | 设置 → Notifications | 按事件类型/前台后台开关 | `notification-preferences.ts`、feature `pushNotificationPreferences` `:4379-4380` | `packages/app/src/components/settings/notifications-section.tsx:120` | 与 provider 无关 |
| C.7.13 活动日志 | 设置/诊断里查看 | 事件流记录 | `activity_log` 订阅 `messages.ts:3831` | `packages/server/src/server/agent/activity-curator.ts` | 与 provider 无关 |

### 1.8 工作台外设（终端 / diff / 附件 / 斜杠命令 / 后台任务 / 状态）

| 能力 ID | 操作路径 | 用户看到的形态 | 对应协议类型（file:line） | 对应 UI 组件（file:line） | provider 支持 / 差异 |
| --- | --- | --- | --- | --- | --- |
| C.8.1 内建终端 | workspace 里新建 Terminal tab | 真 xterm 网格（web）/ 原生视图；可切 profile、复制粘贴、resize | `CreateTerminalRequestMessageSchema` `messages.ts:3597-3621`；`terminal_input` `:3716`、`kill_terminal_request` `:3722`、`capture_terminal_request` `:3728`；流协议 `packages/protocol/src/terminal-stream-protocol.ts` | `packages/app/src/components/terminal-pane.tsx`、`terminal-emulator.tsx`/`.native.tsx`；docs `docs/terminal-rendering.md` | 与 provider 无关（agent 的 background shell 是另一套） |
| C.8.2 终端会话恢复 | 重新打开 workspace | 按 `restore.mode`（live/visible-snapshot/full-snapshot）恢复缓冲 | `SubscribeTerminalRequestSchema.restore` `messages.ts:3671-3688` | `packages/app/src/terminal/`；feature `terminalCollection` `:4332`、`terminalsSurviveRestart` `:2242` | 与 provider 无关 |
| C.8.3 变更 / diff 面板 | workspace 的 Changes 面板 | 文件列表 + unified diff（可切换 inline、忽略空白、换行） | `checkout.diff.get.request` `messages.ts:2799-2805`；`diff.subscribe.request` `:2756`；`checkout_diff_update` `:6589` | `packages/app/src/git/diff-pane.tsx:1560-1594`（偏好）、`packages/app/src/components/diff-viewer.tsx`、`diff-stat.tsx`；文案 `en.ts:2434-2436` | 工具卡片里的 edit diff 复用同一渲染器 |
| C.8.4 图片附件 | 输入框「Add image」/ 粘贴 / 拖拽 | 缩略图 pill；发送后进用户气泡；点开 lightbox | `UploadedImageSchema` `messages.ts:858-866`；`SendAgentMessageSchema.images` `:1512`；`UploadedFileAttachmentSchema` `:1442-1450` | `packages/app/src/components/attachment-pill.tsx`、`attachment-lightbox.tsx`、`packages/app/src/composer/attachments/` | 需要 provider 支持图像输入（`preprocess-image.ts` 做预处理） |
| C.8.5 文件上传附件 | 「Upload file」/ 拖拽 | 文件 pill + 大小；上传到 host | `UploadedFileAttachmentSchema` `messages.ts:1442-1450`（`path` 在 host 上）；`file.upload.request` `:3484` | `packages/app/src/composer/attachments/`；文案 `en.ts:201-220` | 与 provider 无关 |
| C.8.6 PR / Issue 附件（forge） | 「Add issue or PR」→ 搜索选择 | 徽标 pill（#123 + 标题），可移除 | `GitHubPrAttachmentSchema` / `ForgeChangeRequestAttachmentSchema` / `GitHubIssueAttachmentSchema` / `ForgeIssueAttachmentSchema` `messages.ts:1343-1392` | `packages/app/src/composer/github-picker.tsx`、`forge-auto-attach.ts`；文案 `en.ts:242-251` | 需要对应 forge provider（`packages/protocol/src/forge-manifest.ts`） |
| C.8.7 代码评审附件（review） | 在 diff 面板选中行发评论 → 「Review」附件 | Review pill，带评论计数，展开显示每条评论上下文 | `ReviewAttachmentSchema` `messages.ts:1421-1441` | `packages/app/src/review/`、`packages/app/src/components/attachment-pill.tsx`；文案 `en.ts:405-409` | 与 provider 无关 |
| C.8.8 provider 斜杠命令 | 输入框键入 `/` | 下拉候选：name + description + argumentHint，`kind: command/skill` 分组 | `ListCommandsResponseSchema` `messages.ts:7741-7751`；`AgentSlashCommand` `packages/server/src/server/agent/agent-sdk-types.ts:618-630`；RPC `list_commands_request` `:3539` / `list_commands_response` `:7741`；`listCommands?()` `agent-sdk-types.ts:901` | `packages/app/src/agent-commands/index.tsx`、`use-query.ts`；占位文案 `en.ts:142-143` | 各 provider 命令集不同；未实现 `listCommands` 的 provider 无候选 |
| C.8.9 客户端斜杠命令 | `/exit`、`/clear`（含 `quit`/`q`/`new` 别名） | 立即执行：归档当前 agent / 换新草稿 | 客户端本地，无 RPC | `packages/app/src/client-slash-commands/index.ts:15-40`；文案 `en.ts:237-240` | 与 provider 无关 |
| C.8.10 @ 文件提及 | 输入框键入 `@` | 文件自动补全下拉 | 无专门 RPC（走 composer 本地） | `packages/app/src/components/…`（autocomplete）、文案 `en.ts:1876-1888` | 与 provider 无关 |
| C.8.11 技能（skills） | `/<skill>` 或 host 设置 → Paseo skills | skill 标签 + 选择/更新/卸载对话框 | `agent.skills.*.request` `messages.ts:1953-1972`；`AgentSkillsStatus` `:1932-1947` | `packages/app/src/agent-skills/index.tsx`、`selection-sheet.tsx`；文案 `en.ts:3524-3562` | 技能写进 `~/.agents`、`~/.claude` 等目录（provider 相关） |
| C.8.12 定时任务（schedules） | 侧栏 Schedules / agent 里 `/schedule`（编排） | 任务列表（cron/间隔）+ 下次运行时间 + 日志 | `schedule/create`、`schedule/list`、`schedule/inspect`、`schedule/logs`、`schedule/pause`、`schedule/resume`、`schedule/delete`、`schedule/run-once`、`schedule/update` `packages/protocol/src/schedule/rpc-schemas.ts:28-100` | `packages/app/src/screens/schedules-screen.tsx`、`packages/app/src/components/schedules/` | 与 provider 无关；触发的轮次在时间线里是 `heartbeat` 工具调用（`packages/protocol/src/timeline-turn.ts:22-29`） |
| C.8.13 后台任务 pill | 输入框上方「N background tasks」 | pill 展开：每条 kind（shell/monitor/other）+ description + Stop | `AgentBackgroundWorkItemSchema` `messages.ts:5682-5690`（`kind` 为开放字符串，未知按 other）；汇总 `AgentBackgroundWorkSummary` `:1033-1039` | `packages/app/src/background-work/`；文案 `en.ts:445-461` | provider 上报多少显示多少；Claude 的 Bash/Monitor、Codex 的 background terminal、OMP 的 async work |
| C.8.14 Agent 状态点（bucket） | 侧栏 agent 行、tab、workspace 汇总 | 颜色点：needs_input / failed / running / waiting / attention / done | `AGENT_LIFECYCLE_STATUSES` `packages/protocol/src/agent-lifecycle.ts:1-8`；派生 `deriveAgentStateBucket` `packages/protocol/src/agent-state-bucket.ts:77-95`；`WorkspaceStateBucket` `messages.ts:1571-1578` | `packages/app/src/components/agent-status-dot.tsx:12-55`、`packages/app/src/components/status-ring/`、`packages/app/src/utils/status-dot-color.ts` | 与 provider 无关；`waitingOn` 让「等后台/等子代理」与「跑轮次」分开（`agent-state-bucket.ts:28-40`） |
| C.8.15 运行中动效 | 运行中的状态点/tab | 呼吸环 + 工具卡 shimmer | — | `packages/app/src/components/status-ring/`、`packages/app/src/components/indicator-motion/`；约束 `docs/running-indicators.md` | 与 provider 无关 |

### 1.9 Provider 能力矩阵（`AgentCapabilityFlags`）

定义：`packages/protocol/src/agent-types.ts:195-207`；服务端版多两个字段：`supportsHttpMcpServers?`、`supportsNativePaseoTools?`（`packages/server/src/server/agent/agent-sdk-types.ts:196-210`）。

| 能力位 | claude | codex | copilot(ACP) | opencode | pi | omp |
| --- | --- | --- | --- | --- | --- | --- |
| `supportsStreaming` | ✅ `providers/claude/agent.ts:407` | ✅ `providers/codex-app-server-agent.ts:301` | ✅ `providers/copilot-acp-agent.ts:40` | ✅ `providers/opencode-agent.ts:139` | ✅ `providers/pi/agent.ts:195` | ✅ `providers/omp/agent.ts:147` |
| `supportsSessionPersistence` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `supportsSessionListing` | ✅ `:409` | ✅ `:303` | ✅ `:42` | ✅ `:141` | ✅ `:197` | ✅ `:149` |
| `supportsDynamicModes` | ✅ `:410` | ❌ `:304` | ✅ `:43` | ✅ `:142` | ✅ `:198` | ✅ `:150` |
| `supportsMcpServers` | ✅ `:411` | ✅ `:305` | ✅ `:44` | ✅ `:143` | ❌ `:199` | ✅ `:151` |
| `supportsReasoningStream` | ✅ `:412` | ✅ `:306` | ✅ `:45` | ✅ `:144` | ✅ `:200` | ✅ `:152` |
| `supportsToolInvocations` | ✅ `:413` | ✅ `:307` | ✅ `:46` | ✅ `:145` | ✅ `:201` | ✅ `:153` |
| `supportsRewindConversation` | ✅ `:414` | ✅ `:308` | ❌ `:47` | ❌ `:146` | ✅ `:202` | ✅ `:154` |
| `supportsRewindFiles` | ✅ `:415` | ❌ `:309` | ❌ `:48` | ❌ `:147` | ❌ `:203` | ❌ `:155` |
| `supportsRewindBoth` | ✅ `:416` | ❌ `:310` | ❌ `:49` | ✅ `:148` | ❌ `:204` | ❌ `:156` |

Mode 集合（`packages/protocol/src/provider-manifest.ts`）：Claude 5 档（`:44-86`，含 `bypassPermissions`）、Codex 3 档（`:88-115`，含 `full-access`）、Copilot 3 档（`:117-143`，含 `allow-all`）、OpenCode 2 档（`:145-162`）、OMP 3 档（`:164-190`，含 `full`）、Pi **无 mode**（`:274-280`）。默认 mode：claude=`auto`、codex=`auto-review`、copilot=ACP agent URI、opencode/pi=`null`、omp=`full`（`:228/241/255/266/278/287`）。

---

## 2. 时间线条目全集（AgentTimelineItem）

**状态：已完成**

定义：`AgentTimelineItem` = 10 个成员（`packages/protocol/src/agent-types.ts:455-475`），wire schema 在 `packages/protocol/src/messages.ts:867-937`；流事件 `AgentStreamEvent` 共 13 个成员（`agent-types.ts:477-533`）：`timeline` 是时间线条目的唯一载体，其余 12 个是轮次/状态/权限事件（`thread_started`/`turn_started`/`turn_completed`/`usage_updated`/`mode_changed`/`model_changed`/`thinking_option_changed`/`turn_failed`/`turn_canceled`/`timeline`/`permission_requested`/`permission_resolved`/`attention_required`）。

### 2.1 条目 kind 与渲染形态

| # | `type` | 关键字段（协议） | 用户看到的形态 | 服务端/客户端映射 | 出处 |
| --- | --- | --- | --- | --- | --- |
| 1 | `user_message` | `text`、`messageId?`、`clientMessageId?`、`images?: UploadedImage[]` | 右侧用户气泡；超长折叠；图片来源缩略图 | 客户端 `kind:"user_message"`（`packages/app/src/types/stream.ts:157-190`）；渲染 `view.tsx:951` | `agent-types.ts:456-462` |
| 2 | `assistant_message` | `text`、`messageId?` | Markdown 正文；同轮连续块会被合并 | 客户端 `kind:"assistant_message"`（`stream.ts:838-848`）；渲染 `view.tsx:954` | `agent-types.ts:463` |
| 3 | `reasoning` | `text` | 折叠的「Thought」行；`status: loading\|ready` 控制是否还在流 | 客户端 `kind:"thought"`（`stream.ts:878-890`）；渲染 `view.tsx:957` → `renderToolCallItem`（与工具卡同一渲染器） | `agent-types.ts:464` |
| 4 | `tool_call` | `callId`、`name`、`mcp?`、`detail`、`metadata?`、`status`、`error`、`agentMessage?` | 工具卡（见 2.2）；`status` 决定 running shimmer / completed / failed 红 / canceled 灰 | 客户端 `kind:"tool_call"`，`payload.source` = `agent`（协议来的）或 `orchestrator`（Paseo 自己的工具）（`stream.ts:916-947`）；渲染 `view.tsx:960` | `agent-types.ts:364-401` |
| 5 | `todo` | `items: AgentTaskItem[]`（`text/completed/id?/status?/activeForm?`） | 「Tasks 2/5」卡片，可逐项看到 in_progress 高亮 | 客户端 `kind:"todo_list"`（`stream.ts:1024`）；渲染 `view.tsx:969` | `agent-types.ts:439-445`、`:466` |
| 6 | `error` | `message` | 红色通知行（等同 level=error 的 notification） | 客户端**没有独立 kind**：映射成 `kind:"notification"` + `sourceType:"error"`（`stream.ts:1855-1866`） | `agent-types.ts:467` |
| 7 | `notification` | `level: info\|warning\|error`、`message` | 灰/黄/红通知行 | 客户端 `kind:"notification"`（`stream.ts:952-962`）；渲染 `view.tsx:966` | `agent-types.ts:468-472` |
| 8 | `compaction` | `status: loading\|completed`、`trigger?: auto\|manual`、`preTokens?` | 分隔标记：「Compacting...」→「Context automatically compacted」/「Context manually compacted」/「Context compacted (N K tokens)」 | 客户端 `kind:"compaction"`（`stream.ts:963-973`）；渲染 `view.tsx:972`；文案 `en.ts:505-511` | `agent-types.ts:403-409` |
| 9 | `provider_switch` | `fromProvider`、`toProvider`、`fromModel?`、`toModel?`、`fromSessionId?`、`toSessionId?`、`context{includedItems,truncated,charCount,budgetChars,omittedReasons?}` | 分隔标记「Switched from Claude to Codex」+「N items transferred (x / y chars)」+ 可展开「Trimmed: older history beyond window / character budget」 | 客户端 `kind:"provider_switch"`（`stream.ts:99-133`）；渲染 `view.tsx:981`、`message.tsx:1485`；文案 `en.ts:493-504` | `agent-types.ts:420-437` |
| 10 | `plugin` | `id`、`pluginId`、`kind`、`version`、`data` | 插件渲染的任意行（可替换任意其它行） | 客户端 `kind:"plugin"`，带 `source` 指回被替换的行（`stream.ts:974-996`）；渲染 `view.tsx:993` | `agent-types.ts:411-418` |

客户端还有两个**派生**、不落库的行：`turn_summary`（轮次折叠后的摘要行，`stream.ts:997-1022`）与业务侧的 `turnMetrics` 字段（挂在 assistant/tool_call 行上，`stream.ts:846`）。

### 2.2 ToolCallDetail 变体全集

定义：`packages/protocol/src/agent-types.ts:265-362`；wire：`packages/protocol/src/messages.ts:740-823`。**行内摘要**由 `buildCanonicalDetailDisplay`（`packages/protocol/src/tool-call-display.ts:81-127`）决定，**展开内容**由 `buildDetailSections`（`packages/app/src/components/tool-call-details.tsx:466-525`）决定。

| detail.type | 字段 | 行内展示（displayName / summary） | 展开后展示 | 出处 |
| --- | --- | --- | --- | --- |
| `shell` | `command`、`cwd?`、`output?`、`exitCode?` | 「Shell」/ 命令行文本 | 完整命令 + 终端风格输出（等宽、可横滚） | `agent-types.ts:265-272`；`tool-call-display.ts:83-87`；`tool-call-details.tsx:169-207` |
| `read` | `filePath`、`content?`、`offset?`、`limit?` | 「Read」/ 去掉 cwd 前缀的路径 | 带行号的文件内容；无 content 时不展开 | `agent-types.ts:273-279`；`:88-89`；`tool-call-details.tsx:495-508` |
| `edit` | `filePath`、`oldString?`、`newString?`、`unifiedDiff?` | 「Edit」/ 路径 | 统一 diff（红绿），可点「Open file」 | `agent-types.ts:280-286`；`:90-91`；`tool-call-details.tsx:153-168`、`:208-228` |
| `write` | `filePath`、`content?` | 「Write」/ 路径 | 写入内容全文 | `agent-types.ts:287-291`；`:92-93`；`tool-call-details.tsx:483-494` |
| `search` | `query`、`toolName?`、`content?`、`filePaths?`、`webResults?`、`annotations?`、`numFiles?`、`numMatches?`、`durationMs?`、`durationSeconds?`、`truncated?`、`mode?` | 「Search」/ query | 命中内容 / 文件路径列表 / 网页结果（title+url）/ annotations；全空则退化为 query 纯文本 | `agent-types.ts:292-309`；`:94-98`；`tool-call-details.tsx:315-365` |
| `fetch` | `url`、`prompt?`、`result?`、`code?`、`codeText?`、`bytes?`、`durationMs?` | 「Fetch」/ URL | URL + 结果正文 | `agent-types.ts:310-319`；`:99-103`；`tool-call-details.tsx:269-288` |
| `worktree_setup` | `worktreePath`、`branchName`、`log`、`commands[]`（`index/command/cwd/log/status/exitCode/durationMs?`）、`truncated?` | 「Worktree setup」/ 分支名 | **不做内联展开**（`return []`），走独立的 setup callout | `agent-types.ts:320-335`；`:104-108`；`tool-call-details.tsx:477` |
| `sub_agent` | `subAgentType?`、`description?`、`childSessionId?`、`log?`、`actions?` | 类型名（缺省「Task」）/ description | **不做内联展开**；点击跳到子代理 pane | `agent-types.ts:336-347`；`:109-113`；`tool-call-details.tsx:477` |
| `plain_text` | `label?`、`text?`、`icon?: ToolCallIconName` | 只有 summary（label），displayName 走 tool 名 | 纯文本全文 | `agent-types.ts:348-353`；`:114-117`；`tool-call-details.tsx:510-514` |
| `plan` | `text` | 「Plan」（无 summary） | 走 PlanCard 渲染 | `agent-types.ts:354-357`；`:118-121` |
| `unknown` | `input`、`output` | 无 detail 级摘要；displayName 走 tool 名 / Paseo 目录 | Paseo 工具 → 结构化 Details/Result 字段表；其它 → 序列化的 Input/Output | `agent-types.ts:358-361`；`:122-123`；`tool-call-details.tsx:382-465` |

名字兜底规则（`tool-call-display.ts:129-158`）：
- `unknown` + `name === "task"` → 「Task」+ `metadata.subAgentActivity`
- `unknown` + `name === "thinking"` → 「Thinking」
- `name === "terminal"` → 「Terminal」
- MCP 工具 → `server.tool`（`isMCP && !isSpeakToolName`）
- 其它 → humanize（`foo_bar` → `Foo bar`；含 `:`/`.`/`__` 则原样）

---

## 3. 创建与继承

**状态：已完成**

### 3.1 新建会话的数据流（选 agent / model → 一条 create 请求）

```
UI 表单状态 (resolveFormState)
  → 用户点 Launch
  → requestWorkspaceDraftAgent()          app/composer/draft/create-agent-request.ts:20-37
  → client.createAgent()                  client/src/daemon-client-core.ts:3948-3966
  → wire: agent.create.request            protocol/src/messages.ts:2096-2102
  → daemon: create.ts                     server/src/server/agent/create-agent/create.ts:241
      ├─ providerSnapshotManager.resolveCreateConfig()   provider-snapshot-manager.ts:925-940
      ├─ provider.createSession()                        agent-sdk-types.ts:1036-1041
      └─ 发布 snapshot / agent.create.update
  → 客户端收到 thread_started             protocol/src/agent-types.ts:478
```

| 步骤 | 关键事实 | 出处 |
| --- | --- | --- |
| 表单字段来源 | `provider / modeId / model / thinkingOptionId / systemPrompt` 五元组 | `packages/app/src/provider-selection/resolve-agent-form.ts:15-52` |
| 只有一个合并点 | `resolveFormState()` 同时决定 provider、mode、model、thinking 的最终值（用户改过的字段优先，其次是路由传入的 initialValues，最后是设备记忆的 preferences） | `resolve-agent-form.ts:381-470` |
| provider 优先级 | `initialValues?.provider ?? preferences?.provider ?? currentProvider` | `resolve-agent-form.ts:289-292` |
| 提交函数 | `requestWorkspaceDraftAgent()` 把 config + workspaceId + clientMessageId + initialPrompt/images/attachments 打包 | `packages/app/src/composer/draft/create-agent-request.ts:20-37` |
| 客户端 SDK | `createAgent()` 拒绝已废弃的 `git`/`worktreeName` 字段，要求用 `createWorkspace()` 或先建 workspace | `packages/client/src/daemon-client-core.ts:3948-3953` |
| 老 daemon 兼容 | 若 daemon 是老版本且 config 带 `providerOptions`，会先 `listProviderFeatures` 再路由成 `featureValues` | `packages/client/src/daemon-client-core.ts:3968-3990` |
| daemon 侧 config 解析 | `create-agent/create.ts:241` 调 `resolveCreateConfig`，把「请求的 mode」与「父 agent 的 mode」一起校验并归一 | `packages/server/src/server/agent/create-agent/create.ts:241`、`packages/server/src/server/agent/provider-snapshot-manager.ts:925-940` |
| workspace 优先 | 也支持「建 workspace 时同时建首个 agent」：`WorkspaceInitialAgentSchema` | `packages/protocol/src/messages.ts:2103-2113` |

### 3.2 模型目录的来源

| 层 | 事实 | 出处 |
| --- | --- | --- |
| 契约 | 每个 provider 实现 `fetchCatalog(options, context)`，返回 models + modes；`options` 含 `providerOptions` 与 `scope: global \| workspace(cwd)` | `packages/server/src/server/agent/agent-sdk-types.ts:1065-1068`、`:944-957` |
| 归一化 | 同一 provider 内 `id` 去重、保留首个；`defaultThinkingOptionId` 缺失时从 `thinkingOptions[].isDefault` 推出 | `packages/protocol/src/agent-types.ts:115-133` |
| 缓存 | `ProviderCatalogCache` + 按 provider 配置的 `catalogRefresh: "background" \| "on_demand"`（Copilot 是 on_demand） | `packages/server/src/server/agent/provider-catalog-cache.ts`、`packages/protocol/src/provider-manifest.ts:22-34`、`:254` |
| 快照传输 | 完整快照 `providers_snapshot_update`，大目录走压缩形态 `compactSnapshot` + `thinkingSets` 去重 | `packages/protocol/src/messages.ts:526-546`、`:7383`；客户端能力位 `compactProviderSnapshots` `:9143` |
| 模型可选择性 | `isSelectable === false` 的模型不进 picker；`legacy: true` 的模型折到「Older models」；`shownModels` 决定用户置顶的模型排前面 | `packages/protocol/src/agent-types.ts:95-104`、`:152-153`；过滤 `packages/app/src/provider-selection/model-catalog.ts:11-14` |
| 自定义 provider | `source: "builtin" \| "custom"`；自定义 provider 可覆写 env/command，模型由 `resolveConfiguredModel` 补默认值 | `packages/protocol/src/agent-types.ts:139`、`agent-sdk-types.ts:1070`；docs `docs/custom-providers.md` |

### 3.3 「自动继承上次所选」在哪实现

这是**客户端设备本地**的状态，不经过 daemon。

| 环节 | 实现 | 出处 |
| --- | --- | --- |
| 存储形态 | `FormPreferences{ provider?, providerPreferences{ [provider]: { model?, mode?, thinkingByModel?, options? } }, favoriteModels?, isolation?, launchTarget? }` | `packages/app/src/create-agent-preferences/preferences.ts:4-25`、`:63-78` |
| 落盘 | `CreateAgentPreferencesService`（串行写队列）+ `AsyncStorageCreateAgentPreferenceStorage` | `packages/app/src/create-agent-preferences/service.ts:11-60`、`storage.ts` |
| React 接入 | `useFormPreferences()`（TanStack Query，`staleTime: Infinity`） | `packages/app/src/hooks/use-form-preferences.ts:22-57` |
| 写入时机 1：切模型 | `applyLiveModel()` 成功后才 `updatePreferences({ model })` | `packages/app/src/composer/agent-controls/index.tsx:1308-1320` |
| 写入时机 2：切模式 | `handleSelectMode()` 先写偏好再发 RPC | `packages/app/src/composer/agent-controls/mode-control.tsx:271-298` |
| 写入时机 3：其它控件 | `updatePreferences(...)`（思考档、provider options 等） | `packages/app/src/composer/agent-controls/index.tsx:1490-1585` |
| 读取：provider / model / mode / thinking | `resolveFormState()` 用 `preferences.providerPreferences[provider]` 逐字段兜底 | `packages/app/src/provider-selection/resolve-agent-form.ts:289-292`、`:381-470`、`:402` |
| 读取：thinking 按 model 记忆 | `thinkingByModel[modelId]` | `resolve-agent-form.ts:373-379` 邻域（`resolvePreferredThinkingOptionId`） |
| 读取：隔离方式 | `preferences.isolation ?? "local"` | `packages/app/src/screens/new-workspace-screen.tsx:236` |
| 读取：启动目标 | `preferences.launchTarget`（chat / terminal profile） | `packages/app/src/new-workspace-launch/target.ts`、`preferences.ts:22-25` |
| 并发保护 | `OptimisticFormPreferences` 让乐观更新不被陈旧快照覆盖 | `packages/app/src/create-agent-preferences/optimistic-preferences.ts:5-52` |

### 3.4 服务端的「继承」：子代理从父 agent 继承设置

agent 通过 `create_agent` MCP 工具派生子代理时，daemon 用一套独立规则决定子代理的 mode/options（不是读设备偏好）。

| 规则 | 行为 | 出处 |
| --- | --- | --- |
| 请求里显式给了 mode | 校验该 mode 属于目标 provider，通过则用 | `packages/server/src/server/agent/create-agent-mode.ts:49-59` |
| 无父 agent | 无人值守时用目标 provider 的 `isUnattended` mode，否则不设 | `create-agent-mode.ts:61-67` |
| 同 provider 的父 | **直接继承父的 modeId** | `create-agent-mode.ts:69-71` |
| 跨 provider，且父或子无人值守 | 桥接到目标 provider 的 unattended mode | `create-agent-mode.ts:73-78` |
| 跨 provider，目标 provider 无 mode | 不设 mode（如 Pi） | `create-agent-mode.ts:80-82` |
| 跨 provider，其它情况 | **抛错**，要求显式传 `modeId` | `create-agent-mode.ts:84-90` |
| mode 元数据合并 | 运行时 mode 继承 provider 静态定义的 `icon/colorTier/permissionTier/isUnattended` | `create-agent-mode.ts:131-175`（`mergeAgentModeMetadata`） |
| 权限档位序 | `planning < safe < moderate < dangerous` | `packages/protocol/src/agent-types.ts:76-78`、`create-agent-mode.ts:112-116` |

---

## 4. 权限细节

**状态：已完成**

### 4.1 形状

```ts
// 请求（provider → daemon → client）
AgentPermissionRequest {
  id, provider, name,
  mcp?: { server, tool },
  kind: "tool" | "plan" | "question" | "mode" | "other",
  title?, description?, input?, detail?: ToolCallDetail,
  suggestions?: AgentPermissionUpdate[],      // 目前无 UI 消费
  actions?: AgentPermissionAction[],          // provider 自带按钮
  metadata?,
}
// 按钮
AgentPermissionAction { id, label, behavior: "allow"|"deny", variant?: "primary"|"secondary"|"danger", intent?: "implement"|"implement_resume"|"dismiss" }
// 回答
AgentPermissionResponse =
  | { behavior: "allow", selectedActionId?, updatedInput?, updatedPermissions? }
  | { behavior: "deny",  selectedActionId?, message?, interrupt? }
```

出处：`packages/protocol/src/agent-types.ts:540-580`；wire `packages/protocol/src/messages.ts:646-666`（响应）、`:667`（请求）。

### 4.2 一次性 vs「始终允许」

Paseo **没有一个抽象的「always」布尔位**；「始终允许」由三种机制分别表达：

| 机制 | 用户看到什么 | 数据怎么走 | 出处 |
| --- | --- | --- | --- |
| **A. provider 自带按钮** | 卡片上出现 3 个按钮：「Allow once」「Always allow」「Deny」 | `AgentPermissionAction{id}` 由 provider 定义；客户端只回传 `selectedActionId`；provider 自己把 `always` 落成自己的规则 | OpenCode v2：`packages/server/src/server/agent/providers/opencode/v2/permissions.ts:119-123`；ACP：`providers/acp-agent.ts:4938-4942`（4 个 native option 原样映射） |
| **B. 通用两按钮（兜底）** | 「Deny」「Accept」（计划请求是「Reject」「Implement」） | `behavior: "allow"` 无 `selectedActionId`；provider 决定默认取哪个 native option | 兜底构造 `packages/app/src/agent-stream/view.tsx:1586-1605`；ACP 的默认顺序是 `allow_once` → `allow_always`（`providers/acp-agent.ts:4961-4971`） |
| **C. 切 mode** | mode 下拉里换成 `Accept File Edits` / `Bypass` / `Full Access` / `Allow All` | 不走权限回答；整个会话的审批策略变了 | `packages/protocol/src/provider-manifest.ts:60-86`（Claude）、`:106-115`（Codex）、`:134-143`（Copilot）、`:164-190`（OMP）；`isUnattended` 语义 `:18-19` |

反过来说：`suggestions` / `updatedPermissions` 这条「Claude 建议的始终允许规则」链路在协议里完整（`agent-types.ts:563`、`:572-574`；Claude 侧 `providers/claude/agent.ts:6036-6038` 透传、`:3426-3440` 归一化回传），但**客户端 UI 从不渲染 `suggestions`，也从不发 `updatedPermissions`**（`packages/app/src` 无命中）——所以对用户来说 Claude 的「always allow this tool」当前**不可达**。

### 4.3 各 agent 的差异

| provider | 权限请求从哪来 | 按钮 | kind 支持 | 出处 |
| --- | --- | --- | --- | --- |
| **Claude** | SDK `canUseTool` 回调 | 普通工具：无 `actions`（走兜底两按钮）；计划：`Reject` / `Implement` / `Implement with <mode>`（当前 mode 是 `bypassPermissions` 或 `auto` 时才有第三项） | `tool`、`plan`、`question`（`AskUserQuestion`） | `providers/claude/agent.ts:5992-6048`；kind 判定 `:1184-1193`；计划按钮 `:1229-1264` |
| **Codex** | app-server 的 `item/commandExecution/requestApproval` 等 | 计划：`Dismiss` / `Implement`（+可选 resume 按钮）；普通审批走兜底 | `tool`、`plan` | `providers/codex-app-server-agent.ts:4471-4475`（handler 注册）、`:1288-1317`（计划按钮）、`:4419` |
| **Copilot / generic ACP** | ACP `session/request_permission` | **直接用 ACP 的 option 列表**（通常 `allow_once` / `allow_always` / `reject_once` / `reject_always`） | `tool`、`mode`（ACP `switch_mode`） | `providers/acp-agent.ts:4909-4946`、kind 判定 `:4919` |
| **OpenCode** | v2 permission + form RPC | 显式三项：`Allow once` / `Always allow` / `Deny`；auto_accept 打开时**静默 allow** | `tool`、`question`（form） | `providers/opencode/v2/permissions.ts:110-160`；v1 常量 `providers/opencode-agent.ts:202-203` |
| **Pi** | 扩展 UI 回答 | 由扩展给出 | `question` 系 | `providers/pi/extension-ui-answer.ts` |
| **OMP** | RPC UI 权限 | 由 RPC 选项映射 | 多种 | `providers/omp/rpc-ui-permission-mapper.ts:75`、`providers/omp/question-ui.ts` |
| **无人值守分支** | 不进 UI | 自动 `deny` + 固定改写提示 | 全部 | `packages/server/src/server/agent/unattended-permission-policy.ts:19-26`、`:34-51` |

### 4.4 回答 API 与生命周期

| 事实 | 细节 | 出处 |
| --- | --- | --- |
| 上行的 wire 消息 | `agent_permission_response { agentId, requestId, response }`（不是 `*.request`/`*.response` 对，单向消息） | `packages/protocol/src/messages.ts:2714-2719` |
| daemon 入口 | `session.ts:3625-3626` → `handleAgentPermissionResponse(agentId, requestId, response)` | `packages/server/src/server/session.ts:3625-3626` |
| 服务端处理 | `AgentManager.respondToPermission()` 做重入保护（同一 requestId 只允许一个在途响应），再转给 `session.respondToPermission()` | `packages/server/src/server/agent/agent-manager.ts:5582-5600` |
| 下行的确认 | `agent_permission_resolved { requestId, agentId, resolution }` | `packages/protocol/src/messages.ts:6266`；事件侧同构 `agent-types.ts:522-527` |
| 客户端两个方法 | `respondToPermission()`（发出即返回）；`respondToPermissionAndWait(..., 15000)`（等 resolved，UI 用这个） | `packages/client/src/daemon-client-core.ts:7290`、`:7683-7706`；调用点 `packages/app/src/agent-stream/view.tsx:1620-1638` |
| 处理后再触发一轮 | 若 provider 返回 `{ followUpPrompt }`，daemon 会再起一次 turn | `packages/server/src/server/agent/permission-response.ts:31-38`；`AgentPermissionResult` `agent-sdk-types.ts:821-823` |
| 权限被自动清空的情形 | turn 失败（"Turn failed"）、中断（"Interrupted"）、steer 取代旧请求、会话关闭 | `agent-manager.ts:7419`（失败）、`:7455`（取消）；Claude `providers/claude/agent.ts:6047-6052` |
| 计划批准后回填时间线 | Claude 会补一条 `ExitPlanMode` 的「已完成」工具卡（`approved: true` + `actionId`） | `providers/claude/agent.ts:3420-3433` |
| 请求上的细节 | 请求可携带 `detail: ToolCallDetail`，所以权限卡能显示与工具卡一致的摘要/细节（`request.detail ?? {type:"unknown", input, output:null}`） | `packages/app/src/agent-stream/view.tsx:1573-1581` |
| 标题规则 | MCP 请求按工具卡的 `displayName` 读；非 MCP 用 `title ?? name` | `packages/app/src/agent-stream/permission-title.ts:4-18` |

---

## 5. 结论：对话必需 vs 工作台能力

**状态：已完成**

### 5.1 一句话结论

Paseo 的「对话必需」骨架只有 9 件事——**建会话（provider/model/cwd）→ 发消息 → 流式文本 → 思考过程 → 工具卡片 → 权限问答 → 中断 → 错误呈现 → 重开会话**；其余全部是围绕这 9 件事的**工作台能力**（用量、排队、子代理、worktree、终端、diff、附件、slash/skills/schedules、provider 热切换、rewind/fork、归档/通知），可以后置而不破坏对话闭环。

### 5.2 对话必需（v0.1.0 必做）

| 能力 | 为什么是必需（缺了会怎样） | 最小协议面 | 出处 |
| --- | --- | --- | --- |
| C.1.3/C.1.4 选 provider + 选 model | 没有就无法指定跑哪个 agent | `ProviderSnapshotEntry` + `AgentModelDefinition` | 见 1.1 |
| C.1.2 选工作区/cwd | agent 的一切文件操作都相对 cwd | `AgentSessionConfig.cwd` | `agent-types.ts:617-642` |
| C.1.13 创建回执 | 创建是异步的，没有回执就不知道成没成 | `agent.create.request/update/response` | `messages.ts:2096`、`:5928`、`:5940` |
| C.2.1/C.2.2 发送 + 流式文本 | 对话本体 | `send_agent_message` + `agent_stream` + `timeline(assistant_message)` | `messages.ts:1506`、`:4992` |
| C.2.3/C.2.4 用户/助手消息渲染 | 没有就看不懂对话 | `AgentTimelineItem.user_message/assistant_message` | `agent-types.ts:456-463` |
| C.2.5 思考过程 | 长思考的 agent 会长时间"没反应"，没有 thought 行就像卡住 | `AgentTimelineItem.reasoning` + `supportsReasoningStream` | `agent-types.ts:464`、`:202` |
| C.3.1 工具卡片 | 工具调用是 agent 的主要产出，没有卡片只剩文本 | `ToolCallTimelineItem` + `ToolCallDetail` | `agent-types.ts:364-401` |
| C.4.1/C.4.2 权限请求 + 回答 | **没有回答，agent 永久阻塞** | `AgentPermissionRequest` + 响应 RPC | `agent-types.ts:552-580` |
| C.2.8 中断 | 没有中断就只能等/杀进程 | `cancel_agent_request` | `messages.ts:2231` |
| C.7.5 错误呈现 | `turn_failed` 必须可见，否则用户以为在跑 | `turn_failed` → timeline `error` | `agent-manager.ts:7391-7427` |
| C.6.1 会话恢复 | 关掉 App 回来必须能看到历史与会话 | `AgentPersistenceHandle` + timeline 分页 | `agent-types.ts:209-215`、`messages.ts:2264` |
| C.8.14 Agent 状态 | 「在跑 / 等我 / 出错 / 空闲」是基本心智模型 | `AgentLifecycleStatus` + `deriveAgentStateBucket` | `agent-lifecycle.ts:1-8`、`agent-state-bucket.ts:77-95` |
| C.1.6 mode 的**只读展示** | mode 决定会不会弹权限，用户至少要知道现在是什么 mode | `AgentMode` + `currentModeId` | `agent-types.ts:80-87`、`messages.ts:1068-1069` |

### 5.3 工作台能力（可后置）

| 能力 | 后置代价 | 建议阶段 | 出处 |
| --- | --- | --- | --- |
| C.2.9 steer / C.2.10 排队 / C.2.11 队列编辑 | 只能等当前轮结束再发；体验退化但不阻塞 | v0.2 | `messages.ts:2314-2378` |
| C.5.1/C.5.2/C.5.3 运行中切 model/mode/thinking | 只能新建会话换配置 | v0.2（mode 切换其实是「权限模型」的一部分，可提前） | `messages.ts:2410-2473` |
| C.1.5 思考档 | 用模型默认档 | v0.2 | `agent-types.ts:101-102` |
| C.3.2 工具分组汇总 / C.2.6 轮次折叠 | 长对话会很吵，但可读 | v0.2（规模上来后是刚需） | `overview/model.ts:9-64` |
| C.4.4 计划审批 | 只有开 plan mode 才需要 | v0.2 | `provider-manifest.ts:44-52` |
| C.8.8 provider 斜杠命令 / C.8.9 客户端命令 | 手打命令名也能用 | v0.2 | `messages.ts:7741` |
| C.3.15 todo 卡 | 纯展示增强 | v0.2 | `agent-types.ts:439-445` |
| C.1.11 agent profile | 每次手选即可 | v0.3 | `agent-profile.ts:11-34` |
| C.1.7/C.1.8/C.6.13/C.6.14 隔离/worktree/workspace 归档 | 先只在项目目录跑 | v0.3 | `messages.ts:2045-2061` |
| C.6.9/C.6.10/C.6.11 子代理与 provider 子代理 | 单 agent 也能干活 | v0.3 | `messages.ts:5650-5668` |
| C.6.8 fork / C.5.7 rewind | 副本式工作流 | v0.3 | `messages.ts:2402`、`:2519` |
| C.8.3 diff 面板 / C.8.4-8.7 附件 | 先靠工具的 edit 卡 | v0.3 | `messages.ts:2799`、`:1343-1450` |
| C.7.1 上下文表 / C.7.2 plan usage / C.7.3 指标 | 不显示不影响对话 | v0.3 | `agent-types.ts:230-249` |
| C.5.5 provider 热切换 | 新建会话换 provider 也能达成 | v0.4 | `messages.ts:2538-2560` |
| C.8.1/C.8.2 内建终端 | 系统终端可替代 | v0.4 | `messages.ts:3597` |
| C.8.12 schedules / C.8.13 后台任务 / C.8.11 skills | 编排类能力 | v0.4 | `schedule/rpc-schemas.ts:28-100` |
| C.6.4/C.6.5/C.6.6 归档/取消归档/删除 | 列表会长，但不阻塞 | v0.2（列表超一屏前必须补） | `messages.ts:1174-1184` |
| C.7.11/C.7.12 通知与偏好 | 需要主动看 App | v0.3 | `agent-types.ts:529-534` |

### 5.4 验收时最该盯的语义细节

1. **权限卡不是时间线条目**：它渲染在 timeline 头部容器里（`view.tsx:140-148`、`:157-172`），与 timeline 分页/滚动是两套逻辑——验收时容易只测时间线而漏掉它。
2. **「始终允许」不是开关而是按钮**：见 4.2，普遍实现是 provider 给三个按钮，不是客户端记住一个 always 状态。
3. **`waiting` ≠ `running`**：`waitingOn`（后台任务 + 等子代理）会让状态从 `running` 变成 `waiting`（`agent-state-bucket.ts:28-40`、`:77-95`），这让「看起来没在跑但其实在等」变得可解释。
4. **流式文本是"到达即定速、按 backlog 追"**（`docs/agent-stream-performance.md:22-30`）：直接照搬 delta 直绘会显得抖。
5. **时间线 item 的身份与重排**由 `timelineItemIdentity` / `seq/epoch` 决定（`packages/protocol/src/timeline-identity.ts`、`stream.ts:850-877`），不是数组下标。

---

## 6. 未确认点

**状态：已完成**

| # | 未确认内容 | 已查到什么 | 建议怎么补 |
| --- | --- | --- | --- |
| 1 | `AgentPermissionRequestKind` 的 `"other"` **没有任何 emitter** | 全仓 grep `kind: "other"` 在 permission 语境下 0 命中；类型定义在 `agent-sdk-types.ts:552` | 视为协议预留；验收文档里不要为它设计 UI |
| 2 | `suggestions` / `updatedPermissions` 是否被非 app 客户端消费 | `packages/app/src` 无命中；协议与 Claude provider 侧链路完整（`claude/agent.ts:6036`、`:3436`） | 需检查 `packages/cli`、`packages/desktop` 是否有独立渲染路径；本次未逐包 grep |
| 3 | `supportsHttpMcpServers` / `supportsNativePaseoTools` 在**每个** provider 的实际取值 | 只确认：ACP 显式设 `supportsHttpMcpServers`（`acp-agent.ts:2182`）、OpenCode v2 与 OMP 设 `supportsNativePaseoTools: true`（`opencode/v2/agent.ts:81`、`omp/agent.ts:517`）、plugin provider 恒 false（`plugin-provider.ts:2295`）；消费点在 `agent-manager.ts:6478`、`:8405` | 逐 provider 读一遍 `capabilities` 字面量 |
| 4 | `provider-manifest` 的静态 mode 与运行时上报 mode 的合并结果在 UI 上是否总能展示 `permissionTier` 配色 | 合并逻辑确认在 `create-agent-mode.ts:131-175`；UI 取色在 `packages/app/src/agent-controls/icons.ts`，未逐分支读 | 读 `icons.ts` 与 `status-dot-color.ts` |
| 5 | `AgentCapabilityFlags` 里 `supportsSessionListing` 对 **custom provider** 的实际值 | 内置 6 家全 true（见 1.9）；custom/plugin provider 由插件自行声明 | 读 `plugin-provider.ts` 的 capabilities 构造 |
| 6 | 移动端与桌面的呈现差异是否覆盖本文所有条目 | 本文以 Web/桌面为准，仅在少数处注明 compact sheet；`useIsCompactFormFactor()` 分支遍布 `view.tsx`、`tool-call-sheet.tsx` | 需要按平台逐个核对，超出本次只读范围 |
| 7 | `turn_summary` 行与 `ToolCallGroup` 的边界条件（哪些连续调用算一组、何时 sealed） | 只读到 `grouping.ts:6-35` 的类型与 `ToolCallRun.isSealed` 字段 | 读 `turn-collapse/model.ts` 与 `grouping.ts` 的 `groupToolCallRuns` |
| 8 | `usageScopeKey` 的确切语义 | 只有注释「Opaque. Changes whenever the accounts this agent reports usage for can change.」（`messages.ts:1072-1073`） | 读 `packages/server/src/server/agent/agent-metrics.ts` 之外的 usage 相关模块 |
| 9 | `agent.timeline.append.request`（客户端主动写时间线）的正当用途 | 协议存在（`messages.ts:1912-1924`） | 读消费方（疑似插件/CLI），本次未追 |
| 10 | `plugin` 时间线条目的插件契约（哪个 plugin API 能产出该行） | 协议 `agent-types.ts:411-418`、渲染 `view.tsx:993`、插件文档 `docs/plugins.md` 未细读 | 读 `docs/plugins.md` 与 `packages/plugin/src` |
