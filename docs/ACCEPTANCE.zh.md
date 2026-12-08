# 验收规格：以 DSH 为 Client 复现 Paseo 的 Coding Agent 能力（v0.1.0）

[English](ACCEPTANCE.md) · **中文（本文件为基准版）**

> **本文件是验收规格，不是发布说明。** 它定义「怎样才算把 Paseo 里的各家 Coding Agent 搬进了 DSH 原生界面」，并给出每一条能力对应的截图与断言证据。判定只看**真实实例在 GitHub Actions 中产出的 DSH 原生界面截图**；截图缺失即视为该项未验收，任何占位图、示意图、手工合成图都不算证据。

---

## 0. 一句话结论与范围

**一句话**：v0.1.0 的验收目标是——在 DSH 自己的 Web 界面里，像 Paseo 一样选择一个外部 Coding Agent（Codex / Claude Code / …），跟它对话，并且**对话闭环所需的 14 类交互**（建会话、发消息、流式文本、思考、工具卡、权限问答、中断、错误、恢复、状态）全部由 DSH 的原生聊天/工具/审批 UI 承载，画面里不出现任何自绘的假界面。

| 项 | 值 | 依据 |
| --- | --- | --- |
| 插件版本 | `0.1.0`（`package.json:2`） | `package.json` |
| DSH 基线 | `0.2.2-rc.5` | `package.json:41`（`engines.dsh`） |
| Paseo 基线 | `0.20.2`（`@getpaseo/client` / `@getpaseo/protocol`） | `package.json:52-53` |
| 验收范围 | 「对话必需」能力 + 工具卡 / 计划行 / 通知行等**由原生组件承载**的展示面 | `research/paseo-capabilities.md` §5.2 |
| 明确排除 | MCP 注入、额外系统提示词、Paseo 式工作台（多 agent 并排、终端、队列、worktree、归档、编排） | `docs/ARCHITECTURE.md` ADR-009 |
| 证据形态 | `docs/acceptance/images/<截图 id>.png`，由 `.github/workflows/acceptance.yml` 在真实实例上产出 | §3、§6 |
| 能力条目总数 | 109 条（`C.1.1` … `C.8.15`），逐条落在 §2 的能力总表 | `research/paseo-capabilities.md` §1 |

**图片说明（重要）**：§3.4 的图片由 `acceptance.yml` 跑完后上传为 artifact，再由人（或后续自动化）提交回仓库。**在本仓库第一次跑通 acceptance 之前，这些图片不存在，图片链接会显示为破图——这正表示对应能力尚未验收。** 严禁用占位图、示意图或截图工具合成的图代替真实截图；一张图配上假内容比缺图更糟。

---

## 1. 判定口径

一条能力判 **PASS**，必须同时满足下列全部条件；任何一条不满足即为 **未验收**（`FAIL` 或 `UNVERIFIED`），不写「基本通过」。

1. **画面来自 DSH 自己的 UI。** 浏览器地址是 `dsh --profile web` 打印的 `dsh web: http://127.0.0.1:<port>/?token=…`（`docs/ci-harness.md` §5.3），页面里没有 iframe、没有插件注入的 HTML 文档、没有替换 DSH 前端资源的壳。
2. **没有 mock。** 被截图的那个 agent 进程是真实子进程：Codex 是 `codex app-server`、Claude Code 是 `claude` 可执行体、夹具 agent 是仓库自带的 ACP echo 进程；它们由**真实运行的 Paseo daemon**（`0.20.2`）拉起，而不是测试里替换掉的假实现。
3. **没有替身模型。** 真实 agent 的模型调用打到真实 LLM 网关 `https://ai.cgxyserver.xyz` 的 `DeepSeek-V4.1-Flash`（密钥只以 `secrets.AAID_LLM_API_KEY` 形式出现）；夹具 agent 不调用模型，但它走的仍是与真实 agent 完全相同的 daemon → 插件 → DSH 事件链。
4. **能力 → 原生组件有明确承载。** 每张截图在 §2 能查到它覆盖的能力 ID，并且该 ID 的「DSH 原生承载」列写明是哪个 slot / 原生组件 / 事件（带 `src/` 或 DSH 源码依据）。截图里必须能看到 §3 该行列出的原生元素。
5. **每张截图可追溯到具体 agent 与产物。** `docs/acceptance/images/index.json` 与每张图旁的 `.meta/<id>.json` 记录 `agent`、`paseoProviderId`、`model`、`runId`、`sha`、`versions.{dsh,paseo}`、`gateway.mode`、`viewport`、`dpr`；没有这些元数据的图不算证据。
6. **断言与截图同时成立。** 截图证明「用户看得见」，`assert.*`（§3.3）证明「语义对」。只有图没有断言、或只有断言没有图的条目，按 §2 的状态列分别记为「截图验证」「断言验证」；两者都缺就是未验收。
7. **判定只看服务端事实，不看愿望。** 截图里的工具卡必须是 DSH 会话日志里真实提交的 `tool/call` + `tool/result` 事件（ADR-004），计划行必须是真实 `aaid/plan` 记录（ADR-007）——不允许客户端为了截图临时拼一条。
8. **跳过等于未验收。** 没有 secret、网关不健康、某个 agent 未被选中时，对应条目记 `UNVERIFIED` 并在 Job Summary 里用 ⚠️ 标明，绝不显示为通过（`research/ci-harness.md` §9.5）。

---

## 2. 能力总表（109 条）

### 2.1 状态取值

| 状态 | 含义 |
| --- | --- |
| `必测(v0.1.0)` | v0.1.0 必须通过；缺了会话闭环就不成立（`research/paseo-capabilities.md` §5.2 的「对话必需」+ 首条消息转发）。 |
| `截图验证` | v0.1.0 已实现并由 §3 的截图直接证明，但不属于闭环必需。 |
| `断言验证` | v0.1.0 已实现，由 `assert.*`（§3.3）或单元测试证明；不需要单独截一张图。 |
| `延后(v0.2+)` | 本版不实现，`research/paseo-capabilities.md` §5.3 定为后续版本；不参与本版判定。 |
| `不做(设计决定)` | 按 ADR 明确不做或对 DSH Client 形态不适用；不参与本版判定。 |

### 2.2 证据简写

| 简写 | 展开 |
| --- | --- |
| `protocol:` | `ref/paseo/packages/protocol/src/` |
| `app:` | `ref/paseo/packages/app/src/` |
| `server:` | `ref/paseo/packages/server/src/server/` |
| `D:` | 本仓库源码（相对仓库根） |
| `DSH:` | 本机安装的 DSH `0.2.2-rc.5` 包内源码（`@deepseek-ai/<pkg>/src/…`） |
| `S§` | `research/dsh-native-surfaces.md` 章节 |
| `K§` | `research/dsh-packaging.md` 章节 |
| `H§` | `research/ci-harness.md` 章节 |

### 2.3 会话创建类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.1.1 选择 host | 侧栏 host 选择器列出已连接 daemon；未连接显示「Connecting to {host}...」（`protocol/messages.ts:4279-4300`，`app/host-status-dot.tsx`） | 无 host 选择器：`Config.daemonUrl` 单地址（`D:src/host/config.ts:24-25`、`D:src/shared/ids.ts:28`），连接状态在插件设置页（`D:src/shared/api.ts:75-90`）。ADR-002 一个 Host 连接一个 daemon | — | `不做(设计决定)` |
| C.1.2 选择项目（cwd） | 新建会话 Project 选择器（`protocol/messages.ts:1625`、`:1203-1227`，`app/screens/new-workspace-screen.tsx`） | DSH 原生 workspace/cwd；adapter 取 `session.header.cwd` 传给 Paseo `AgentSessionConfig.cwd`（`D:src/host/turns.ts:925-929`）。ADR-003/005 | `new-session-preset` + `assert.cwd` | `必测(v0.1.0)` |
| C.1.3 选择 agent（provider） | 模型浏览器的 provider 段（`protocol/agent-types.ts:135-154`，`app/components/model-browser.tsx:1976`） | DSH 原生模型选择器按 provider 分组（ADR-008）；路由 `aaid-<agent>`（`D:src/shared/ids.ts:12-13`），候选来自 `Config.enabledAgents`（`D:src/host/config.ts:42`） | `settings-agents`、`model-picker-inherit` + `assert.provider-routes` | `必测(v0.1.0)` |
| C.1.4 选择模型 | 模型行（`app/components/model-browser.tsx:852`），目录来自 `AgentModelDefinition`（`protocol/agent-types.ts:96-103`） | 原生模型选择器；`listModels(provider)` 由 daemon 目录生成（`D:src/host/adapter.ts:83-118`），`resolveModel` 提供上下文窗口（`D:src/host/adapter.ts:129-162`） | `model-picker-inherit` + `assert.model-catalog` | `必测(v0.1.0)` |
| C.1.5 选择思考档（创建时） | 模型行上的思考档选择（`protocol/agent-types.ts:101-102`） | v0.1.0 只用模型默认档；思考档只在 `listModels().reasoning.efforts` 里可见（`D:src/host/adapter.ts:100-116`），创建流程不提供选择 | — | `延后(v0.2+)` |
| C.1.6 选择模式（创建时） | mode 段（`protocol/agent-types.ts:80-87`，`protocol/messages.ts:1068-1069`） | **只读展示**：`Config.defaultModes` 在创建时应用（`D:src/host/config.ts:44-47`），当前 mode 由 `AaidSessionView.binding.modeId` 投影（`D:src/shared/api.ts:99-106`）到会话头徽标；不提供创建时选择器 | `settings-agents` + `assert.mode-readonly` | `必测(v0.1.0)` |
| C.1.7 选择隔离方式（worktree） | New worktree 选项（`protocol/messages.ts:2045-2061`） | 不搬 Paseo 工作台；隔离由 DSH workspace 决定。ADR-009 | — | `延后(v0.2+)` |
| C.1.8 选择起始 ref | 起始分支/ref（同 `protocol/messages.ts:2045-2061`） | 同上 | — | `延后(v0.2+)` |
| C.1.9 选择启动目标（Chat/Terminal） | 新建会话的启动目标（`app/screens/new-workspace-screen.tsx`） | DSH 没有「启动目标」概念，只有会话 | — | `不做(设计决定)` |
| C.1.10 创建时携带首条消息/图片/附件 | `initialPrompt`、`images`、`attachments`（`protocol/messages.ts:1512`、`:2089`） | 文本部分：composer 首条 user 消息由首个 `stream()` 转发（`D:src/host/turns.ts:824-843`，ADR-005）。图片/附件部分未实现，见 C.8.4–C.8.6 | `chat-text--*` + `assert.first-message` | `必测(v0.1.0)`（图片/附件部分延后） |
| C.1.11 用 agent profile 快速创建 | Profiles 段一键建会话（`server/agent/agent-profile.ts:11-34`） | DSH agent preset「AAID 模式」（`presets/aaid.patch.yml:42-51`，`D:src/shared/ids.ts:16`）；preset 只固定 composition（无工具/提示词，ADR-009），provider+model 由原生模型选择器继承（ADR-008） | `new-session-preset` + `assert.preset-listed` | `截图验证` |
| C.1.12 导入已有 provider 会话 | provider 会话列表导入（`protocol/agent-types.ts` 能力位 `supportsSessionListing`） | 不导入 provider 原生会话；DSH 会话日志是唯一历史 | — | `延后(v0.2+)` |
| C.1.13 创建异步回执 | `agent.create.request/update/response`（`protocol/messages.ts:2096`、`:5928`、`:5940`） | 首个 `stream()` 内 `openAgent()`（`D:src/host/turns.ts:827-850`），状态投影 `AaidSessionView.status`（`D:src/shared/api.ts:107-109`）→ 页面 `[data-aad-state]` | `assert.create-receipt` | `必测(v0.1.0)` |

### 2.4 消息与流式渲染类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.2.1 发送文本 | 输入框 Enter，乐观插入 pending 气泡（`protocol/messages.ts:1506-1514`、`:1681`，`app/composer/actions.ts:214-310`） | 原生 composer → `LlmAdapter.stream()`（ADR-003/005，`D:src/host/adapter.ts:163-171`） | `chat-text--*` + `assert.stream-marker` | `必测(v0.1.0)` |
| C.2.2 流式文本 | 增量逐字浮现（`protocol/agent-types.ts:477-534`，`app/hooks/use-revealed-text.ts`） | `text-delta` 块（`D:src/host/turns.ts:376-379`）→ 原生流式 markdown；`[data-aad-state="streaming"]` | `chat-text--*` + `assert.state-streaming` | `必测(v0.1.0)` |
| C.2.3 用户消息气泡 | 气泡文本/折叠/图片（`protocol/agent-types.ts:456-462`，`app/components/message.tsx:450`） | 原生 user chat node（`conversation.chat.node` key=`user`，`DSH:dsh-client-ui-chat/src/client/chat/register-node-renderers.ts:42`） | `chat-text--*` + `assert.user-row` | `必测(v0.1.0)` |
| C.2.4 助手消息 Markdown | 标题/列表/表格/代码高亮 + 复制（`protocol/agent-types.ts:463`，`app/components/message.tsx:1093`） | 原生 assistant step + markdown 渲染（`conversation.chat.node`，`DSH:…register-node-renderers.ts:57-89`） | `chat-text--*` + `assert.markdown` | `必测(v0.1.0)` |
| C.2.5 思考过程 | 默认折叠的 thought 行（`protocol/agent-types.ts:464`、`:202`，`app/agent-stream/view.tsx:809`） | `reasoning-delta`（`D:src/host/turns.ts:364-379`）→ 原生 reasoning 折叠行（`conversation.chat.reasoning.content` / `.body`，`DSH:…register-node-renderers.ts:33-38`） | `chat-reasoning--*` + `assert.reasoning-row` | `必测(v0.1.0)` |
| C.2.6 轮次折叠/摘要行 | 摘要行「Worked for … edited 3 files …」（`app/agent-stream/turn-collapse/summary-line.tsx:13`，`app/tool-calls/detail-level/overview/model.ts:9-23`） | DSH 原生 turn-process 折叠语义不同；不做 Paseo 摘要行 | — | `延后(v0.2+)` |
| C.2.7 轮次页脚（耗时/指标/复制/fork） | 页脚 + 指标 hover card + Copy turn + Fork（`app/components/message.tsx:676`、`:916`，`app/components/turn-metrics.tsx:32`） | 原生回合尾（用量/复制）随原生 chat 免费获得；指标行与 fork 分别延后到 C.7.3 / C.6.8 | `assert.usage`（仅用量） | `延后(v0.2+)` |
| C.2.8 中断当前轮次 | Stop/Interrupt，`turn_canceled` 结束轮次（`protocol/messages.ts:2231-2235`，`protocol/agent-types.ts:508`） | composer Stop → `options.signal` → daemon `cancel`（`D:src/host/turns.ts:344-360`、`:934-940`），`turn_canceled` → `finish{kind:'aborted'}`（`D:src/host/turns.ts:432-437`） | `interrupt--*` + `assert.interrupt` | `必测(v0.1.0)` |
| C.2.9 Steer（运行中插入指令） | 运行中发送并并入当前轮（`protocol/messages.ts:1490-1491`，`server/agent/agent-sdk-types.ts:868`） | 未实现；DSH 侧无「并入当前轮」语义 | — | `延后(v0.2+)` |
| C.2.10 排队消息 | 输入框上方队列轨道（`protocol/messages.ts:2314-2378`） | 未实现（DSH 没有队列轨道） | — | `延后(v0.2+)` |
| C.2.11 编辑/撤回队列行 | 队列行 Edit/Cancel（`protocol/messages.ts:2365-2371`） | 未实现 | — | `延后(v0.2+)` |
| C.2.12 向上翻历史 | 滚到顶加载更早 timeline 页（`protocol/messages.ts:2264-2279`、`:2392`） | DSH 会话日志即权威历史，原生滚动/分页；重连后行数与顺序不变 | `assert.history-stable`（在 `reconnect--*` 内） | `断言验证` |
| C.2.13 时间线同步状态 | 「Couldn't refresh agent history. Retrying…」细条（`protocol/messages.ts:2394-2401`，`app/timeline/sync-status.tsx`） | 插件 SSE 投影（`/aaid/events`，`D:src/host/service.ts:44-45`、`:373-402`）+ 连接类 notice 行（`D:src/host/sink.ts:124-131`） | `notice-row--*` + `assert.sse-reconnect` | `截图验证` |
| C.2.14 发送去重 | 断线重连按 `clientMessageId` 去重（`protocol/messages.ts:1510`、`:4302`） | DSH 会话日志的消息身份 + 适配器游标，不重复转发（`D:src/host/turns.ts:824-843`） | `assert.no-double-send` | `断言验证` |

### 2.5 工具调用与内容类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.3.1 工具卡片（单条） | 图标+名字+摘要，running shimmer / failed 红字（`protocol/agent-types.ts:364-401`，`app/components/message.tsx:2064`） | 合成工具名 `aaid_*`（`D:src/shared/tools.ts:19-33`）+ 原生 `tool/call`/`tool/result` 事件（ADR-004）；keyed `conversation.chat.node` 渲染器 | `tool-shell--*` 等 + `assert.tool-card` | `必测(v0.1.0)` |
| C.3.2 工具卡片（分组汇总） | 连续调用合并 + 计数行（`app/tool-calls/detail-level/grouping.ts:6-35`，`overview/model.ts:9-64`） | DSH 原生分组语义不同；不做 Paseo 计数行 | — | `延后(v0.2+)` |
| C.3.3 shell / 命令 | 命令 + 终端风格输出（`protocol/agent-types.ts:265-272`，`app/tool-call-details.tsx:169`） | `aaid_shell`（`D:src/shared/tools.ts:51-57`）→ 原生工具卡 `[data-aad-tool="aaid_shell"]` | `tool-shell--*` + `assert.tool-state` | `截图验证` |
| C.3.4 read / 读文件 | 路径 + 带行号内容（`protocol/agent-types.ts:273-279`，`app/tool-call-details.tsx:466-525`） | `aaid_read`（`D:src/shared/tools.ts:60-66`） | `tool-read--*` + `assert.tool-state` | `截图验证` |
| C.3.5 edit / 改文件 | 统一 diff 红绿行（`protocol/agent-types.ts:280-286`，`app/tool-call-details.tsx:153`） | `aaid_edit`（`D:src/shared/tools.ts:69-75`）→ 原生 diff 渲染 | `tool-edit--*` + `assert.diff` | `截图验证` |
| C.3.6 write / 写文件 | 路径 + 写入全文（`protocol/agent-types.ts:287-291`） | `aaid_write`（`D:src/shared/tools.ts:78-82`） | `tool-edit--*`（同图含 write 与 edit） | `截图验证` |
| C.3.7 search / 搜索 | grep 命中/文件列表/网页结果（`protocol/agent-types.ts:292-309`，`app/tool-call-details.tsx:315`） | `aaid_search`（`D:src/shared/tools.ts:92-101`） | `tool-search--*` + `assert.tool-state` | `截图验证` |
| C.3.8 fetch / 抓网页 | URL + 状态码 + 字节数 + 正文（`protocol/agent-types.ts:310-319`，`app/tool-call-details.tsx:269`） | `aaid_fetch`（`D:src/shared/tools.ts:104-111`） | `tool-fetch--*` + `assert.tool-state` | `截图验证` |
| C.3.9 worktree_setup | 分支名 + 逐步命令日志（`protocol/agent-types.ts:320-335`） | 插件不创建 worktree（ADR-009），无该 detail | — | `不做(设计决定)` |
| C.3.10 sub_agent | 子代理类型 + 子会话入口（`protocol/agent-types.ts:336-347`，`app/subagents/`） | `aaid_task` 已定义（`D:src/shared/tools.ts:114-120`），v0.1.0 不渲染子会话入口 | — | `延后(v0.2+)` |
| C.3.11 plain_text | 自定义 label + 正文（`protocol/agent-types.ts:348-353`，`app/tool-call-details.tsx:510-514`） | `aaid_tool` 通用卡承载 plain_text/未知 detail（`D:src/shared/tools.ts:123-130`，`D:src/host/translate.ts:249-253`） | `assert.generic-card` | `断言验证` |
| C.3.12 plan detail（工具级计划） | 计划卡 Markdown（`protocol/agent-types.ts:354-357`，`app/components/plan-card.tsx:26`） | 计划快照 → `plugin:all-agents-in-dsh/plan` 记录（`D:src/shared/events.ts:27-28`、`:80-86`；`D:src/host/translate.ts:188-195`、`:255-270`；ADR-007） | `plan-row--*` + `assert.plan-row` | `截图验证` |
| C.3.13 unknown + Paseo 工具目录 | Paseo 自有工具的结构化字段表（`protocol/agent-types.ts:358-361`，`protocol/paseo-tool-presentation/catalog.ts`） | 不适用：Paseo 自有工具目录不搬（ADR-009）；未知 detail 走 `aaid_tool`（见 C.3.11） | — | `不做(设计决定)` |
| C.3.14 MCP 工具命名 | `server.tool` 命名（`protocol/agent-types.ts:604-607`，`protocol/tool-call-display.ts:152-158`） | 不向外部 agent 注入 MCP（ADR-009），无 MCP 工具名可渲染 | — | `不做(设计决定)` |
| C.3.15 todo / 任务清单卡片 | 「Tasks 2/5」逐项状态（`protocol/agent-types.ts:439-445`、`:466`，`app/components/message.tsx:1615`） | `todo` 条目 → 计划快照行（`D:src/host/translate.ts:255-270`，ADR-007）；原生排版，非 Paseo 像素复刻 | `plan-row--*` + `assert.plan-items` | `截图验证` |
| C.3.16 工具错误 | 失败卡红字 Error 段（`protocol/agent-types.ts:387-390`，`app/tool-call-details.tsx:526`） | 合成结果 `isError`（`D:src/host/translate.ts:249-253`）→ 原生失败卡 + `[data-aad-tool-state="failed"]` | `permission-deny--*` + `assert.tool-error` | `截图验证` |
| C.3.17 工具细节未到达时的占位 | 骨架屏 / 「No additional details」（`app/tool-call-details.tsx:550`） | 原生运行态骨架 + `[data-aad-tool-state="running"]` | `assert.tool-pending` | `断言验证` |

### 2.6 权限与审批类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.4.1 工具权限卡 | 时间线顶部的独立卡片（`protocol/agent-types.ts:552-566`，`protocol/messages.ts:667`，`app/agent-stream/view.tsx:1556`） | `ctx.userQuestions.ask({ intent:'approval' })`（`D:src/host/permissions.ts:71-81`，ADR-006）→ DSH 原生审批卡接管 composer（`DSH:dsh-client-ui-approval/src/client/index.ts:97-110`，slot `conversation.approval.card`） | `permission-ask--*` + `assert.approval-pending` | `必测(v0.1.0)` |
| C.4.2 通用两按钮（Deny/Accept） | 两按钮，Accept 主色 / Deny danger（`protocol/agent-types.ts:544-550`，`app/agent-stream/view.tsx:1586-1605`） | 原生审批卡 approve/reject；`normaliseActions` 保证至少一 allow 一 deny（`D:src/host/permissions.ts:95-114`） | `permission-ask--*`、`permission-deny--*` + `assert.approval-buttons` | `必测(v0.1.0)` |
| C.4.3 provider 选项按钮（含 Always allow） | 每个 provider 选项一个按钮（`protocol/agent-types.ts:544-550`，`server/agent/providers/acp-agent.ts:4938-4942`） | provider actions 映射为原生卡选项与 `always` 标签（`D:src/host/permissions.ts:104-127`）；按钮形态是 DSH 原生审批卡，不逐像素复刻 | `assert.approval-actions`（非本版必测） | `延后(v0.2+)` |
| C.4.4 计划审批 | Plan 卡 + Reject/Implement（`protocol/agent-types.ts:540`、`:544-550`，`app/components/plan-card.tsx:26`） | AAID preset 不挂 plan-mode，无计划审批入口 | — | `延后(v0.2+)` |
| C.4.5 提问表单（Agent 反问） | 单选/多选 + Other 表单（`protocol/agent-types.ts:557`，`app/components/question-form-card.tsx:334`） | 只桥接 approval 类提问（ADR-006）；question 类未桥接 | — | `延后(v0.2+)` |
| C.4.6 模式切换请求 | 同卡片位，按钮为模式选项（`protocol/agent-types.ts:540`，`server/agent/providers/acp-agent.ts:4919`） | 未桥接 `kind:"mode"` | — | `延后(v0.2+)` |
| C.4.7 一次性 vs 始终 | provider 给三个按钮 + 持久化语义（`protocol/agent-types.ts:544-550`） | `always` 标签映射进 approval intent（`D:src/host/permissions.ts:118-127`） | `assert.approval-always` | `断言验证` |
| C.4.8 权限 responder API | 提交后 spinner→卡片消失（`protocol/messages.ts:646-666`，`server/agent/permission-response.ts:31-38`） | `respondToPermission`（`D:src/host/permissions.ts:62-93`）→ 轮次继续 | `assert.permission-resolved`（在 `permission-deny--*` 内） | `断言验证` |
| C.4.9 无人值守自动拒绝 | Hub/子代理场景自动改写并拒绝（`server/agent/unattended-permission-policy.ts:19-51`） | DSH 没有无人值守 Hub；不复制该策略，且 ADR-006 不混用 DSH approval 语义 | — | `不做(设计决定)` |
| C.4.10 「始终允许」协议位（UI 未接入） | `suggestions`/`updatedPermissions`，app 侧无消费（`protocol/agent-types.ts:563`、`:572-574`） | Paseo 自己的 UI 都不消费，无需复现 | — | `不做(设计决定)` |

### 2.7 控制面（模型 / 模式 / 思考档 / 队列）

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.5.1 切换模型 | 输入框下方模型名切换（`protocol/messages.ts:2431-2437`，`protocol/agent-types.ts:494`） | 原生模型选择器改 `options.model`，下一步 `reconcile()`（`D:src/host/turns.ts:856-890`） | `assert.model-switch` | `断言验证` |
| C.5.2 切换模式（approval mode） | 盾牌图标切 mode（`protocol/messages.ts:2410-2416`，`protocol/agent-types.ts:488-493`） | Host 有 `setMode` action（`D:src/host/service.ts:245-253`），但本版无 UI 入口、不纳入验收 | — | `延后(v0.2+)` |
| C.5.3 切换思考档 | 模型名旁 thinking 控件（`protocol/messages.ts:2452-2458`，`protocol/agent-types.ts:495-499`） | `reconcile()` 可 `setThinking`（`D:src/host/turns.ts:880-890`），本版无 UI 入口 | — | `延后(v0.2+)` |
| C.5.4 provider 自定义 composer 控件 | toggle/select 写回 options（`protocol/agent-types.ts:180-193`，`app/composer/agent-controls/control-items.tsx:20-70`） | 不做 Paseo 式 composer 控件，agent+model 全由原生模型选择器承载（ADR-008） | — | `不做(设计决定)` |
| C.5.5 中途切换 agent（同对话换 provider） | handoff「Switched from Claude to Codex」（`protocol/messages.ts:2538-2556`，`protocol/agent-types.ts:420-437`） | 不做 handoff；换 agent = 新会话（`agent-switch` 截图证明跨 agent 可用） | — | `延后(v0.2+)` |
| C.5.6 重新加载会话（refresh） | 重拉 agent 快照（`protocol/messages.ts:2225-2229`） | 页面重载 + `/aaid/session` 投影重放（`D:src/host/service.ts:357-366`） | `reconnect--*` + `assert.reload` | `断言验证` |
| C.5.7 回退（rewind） | Rewind conversation/files（`protocol/messages.ts:2519-2526`，`protocol/agent-types.ts:204-206`） | 未实现；DSH 会话日志不可截断 | — | `延后(v0.2+)` |
| C.5.8 停止某条后台工作 | 后台任务行 Stop（`protocol/messages.ts:2306-2312`） | 不展示后台任务（见 C.8.13） | — | `延后(v0.2+)` |
| C.5.9 配置批量应用 | `agent.config.apply`（`protocol/messages.ts:2495-2500`） | 无界面；插件配置走 profile patch + 设置页 | — | `不做(设计决定)` |
| C.5.10 无人值守模式（unattended） | 选 `isUnattended` mode（`protocol/agent-types.ts:86`，`protocol/provider-manifest.ts:336-345`） | `Config.defaultModes` 可指定 unattended mode（`D:src/host/config.ts:44-47`），本版无选择器、不验收 | — | `延后(v0.2+)` |

### 2.8 会话生命周期

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.6.1 打开旧会话 = 恢复 | 缓存→「Loading agent history」→时间线（`protocol/agent-types.ts:209-215`，`protocol/messages.ts:2203-2208`，`docs/agent-lifecycle.md:36-41`） | DSH 会话日志恢复 + `bindings` 记录 `paseoAgentId` → `attachAgent`（`D:src/host/turns.ts:895-912`，`D:src/host/sink.ts:80-92`） | `reconnect--*` + `assert.resume` | `必测(v0.1.0)` |
| C.6.2 Daemon 重启后自动续跑 | `resumeOnStartup`（`protocol/messages.ts:329-331`） | Paseo daemon 配置拥有，DSH 侧不代管 | — | `延后(v0.2+)` |
| C.6.3 空闲运行时回收 | `idleRuntimeCleanup`（`protocol/messages.ts:326-328`） | daemon 配置拥有 | — | `延后(v0.2+)` |
| C.6.4 归档 agent | 归档徽标 + Unarchive（`protocol/messages.ts:1180-1184`，`server/agent/agent-archive.ts:11-24`） | DSH 会话列表自管，不做 Paseo 归档语义 | — | `延后(v0.2+)` |
| C.6.5 取消归档 | archived callout → Unarchive（`protocol/messages.ts:2225-2229`） | 同上 | — | `延后(v0.2+)` |
| C.6.6 删除 agent | 二次确认后彻底移除（`protocol/messages.ts:1174-1178`） | 同上 | — | `延后(v0.2+)` |
| C.6.7 关闭 tab（≠归档） | tab × 与归档的区别（`docs/agent-lifecycle.md:394-407`） | DSH 没有 tab 模型 | — | `不做(设计决定)` |
| C.6.8 从某条消息 fork 新会话 | Fork chat from here（`protocol/messages.ts:2402-2408`） | 未实现 | — | `延后(v0.2+)` |
| C.6.9 子代理（Paseo 管理） | subagents pill + 轨道（`docs/agent-lifecycle.md:481-486`，`app/subagents/track.tsx`） | 未实现（依赖 Paseo 自有 create_agent MCP 工具，本版不注入 MCP） | — | `延后(v0.2+)` |
| C.6.10 provider 原生子代理 | 只读子代理 pane（`protocol/messages.ts:5650-5668`） | 未实现 | — | `延后(v0.2+)` |
| C.6.11 脱离子代理（detach） | 从父轨道脱离（`protocol/messages.ts:2507-2515`） | 无子代理轨道 | — | `延后(v0.2+)` |
| C.6.12 归档子代理 | 轨道行归档（`app/subagents/archive-subagent.ts`） | 无子代理轨道 | — | `延后(v0.2+)` |
| C.6.13 workspace 隔离（worktree） | New worktree / 分支切换（`protocol/messages.ts:2045-2061`） | ADR-009 明确不做 worktree 管理；workspace 由 DSH 宿主拥有 | — | `延后(v0.2+)` |
| C.6.14 workspace 归档/恢复 | 归档 toast + Undo + Restore（`protocol/messages.ts:1327`、`:1319-1325`） | DSH 自己的 workspace 生命周期，插件不介入 | — | `不做(设计决定)` |
| C.6.15 workspace setup 脚本 | 首次创建跑 setup（`protocol/messages.ts:3625-3668`） | DSH 无 workspace setup 机制 | — | `不做(设计决定)` |
| C.6.16 后台 agent / 后台 workspace | 创建时勾 background（`protocol/messages.ts:1085-1087`、`:2089-2091`） | 编排类能力，ADR-009 不做 | — | `不做(设计决定)` |
| C.6.17 autoArchive | 首轮后自动归档（`protocol/messages.ts:2083-2084`） | 编排类能力 | — | `不做(设计决定)` |

### 2.9 用量、诊断、错误、通知

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.7.1 上下文窗口表 | 环形 % + used/max + 费用（`protocol/agent-types.ts:230-237`、`:487`，`app/components/context-window-meter.tsx`） | `usage` chunk（`D:src/host/turns.ts:416`）→ DSH 原生 token/上下文计量；套餐与费用延后（C.7.2） | `assert.usage` | `断言验证` |
| C.7.2 账户/套餐用量 | 每卡一个来源 + 重置时间（`protocol/messages.ts:2195-2201`、`:7675-7713`） | provider 套餐 API 不搬 | — | `延后(v0.2+)` |
| C.7.3 轮次级指标 | hover card / sheet 指标行（`protocol/agent-types.ts:245-249`、`:485`） | 未实现 | — | `延后(v0.2+)` |
| C.7.4 Agent 会话指标 | `sessionMetrics`（`protocol/messages.ts:1076`） | 未实现 | — | `延后(v0.2+)` |
| C.7.5 轮次失败提示 | 时间线红色 notification + 状态转 error（`protocol/agent-types.ts:500-507`，`server/agent/agent-manager.ts:7391-7427`，`app/agent-stream/view.tsx:966`） | `turn_failed` → `finish{kind:'error'}`（`D:src/host/turns.ts:426-430`）→ 原生 turn-error 行（`DSH:…register-node-renderers.ts:83`）+ 插件 error notice（`D:src/host/turns.ts:660-666`） | `error-daemon-down--*` + `assert.turn-failed` | `必测(v0.1.0)` |
| C.7.6 上一轮错误残留 | 快照 `lastError` → host 错误条（`protocol/messages.ts:1077`） | `AaidSessionView.error` + `status:"error"`（`D:src/shared/api.ts:107-110`） | `assert.last-error` | `断言验证` |
| C.7.7 重试 | **Paseo 没有重试按钮**（`app/` 无入口） | 无需复现；DSH composer 重发即可 | — | `不做(设计决定)` |
| C.7.8 Provider 诊断 | provider 行诊断文本（`protocol/messages.ts:2156-2160`，`server/agent/agent-sdk-types.ts:1103`） | 设置页 `diagnostics` 环形缓冲（`D:src/shared/api.ts:86-87`，`D:src/host/log.ts`） | `assert.diagnostics` | `断言验证` |
| C.7.9 Provider 安装/更新状态 | 未安装/需更新 + 一键安装（`protocol/messages.ts:2162-2187`） | CLI 安装由 Paseo daemon 拥有；插件只显示 `status`/`error`（`D:src/shared/api.ts:46-62`） | — | `延后(v0.2+)` |
| C.7.10 Provider notice（toast） | 切 mode/model 后 toast，三级（`protocol/agent-types.ts:17-20`，`protocol/messages.ts:2419-2425`） | 插件自有 notice 行（`D:src/shared/events.ts:30-31`、`:88-94`；`D:src/host/turns.ts:570-590`、`:660-674`；ADR-007） | `notice-row--*` + `assert.notice-row` | `截图验证` |
| C.7.11 注意力通知 | 侧栏红点 + 系统推送（`protocol/agent-types.ts:529-534`） | 推送类能力由 DSH 宿主侧负责，本版不实现 | — | `延后(v0.2+)` |
| C.7.12 通知偏好 | 设置 → Notifications 开关（`app/components/settings/notifications-section.tsx:120`） | 未实现 | — | `延后(v0.2+)` |
| C.7.13 活动日志 | 事件流记录（`protocol/messages.ts:3831`） | 设置页 `diagnostics` 环形缓冲即等价物（`D:src/shared/api.ts:86-87`） | `assert.diagnostics` | `断言验证` |

### 2.10 工作台外设

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.8.1 内建终端 | 真 xterm 终端 tab（`protocol/messages.ts:3597-3621`，`app/components/terminal-pane.tsx`） | 不做（ADR-009） | — | `不做(设计决定)` |
| C.8.2 终端会话恢复 | 按 restore.mode 恢复缓冲（`protocol/messages.ts:3671-3688`） | 不做 | — | `不做(设计决定)` |
| C.8.3 变更 / diff 面板 | Changes 面板 + unified diff（`protocol/messages.ts:2799-2805`，`app/git/diff-pane.tsx:1560-1594`） | 独立面板不做；edit 工具卡内原生 diff（C.3.5）覆盖「看到改动」的核心诉求 | — | `延后(v0.2+)` |
| C.8.4 图片附件 | 缩略图 pill + lightbox（`protocol/messages.ts:858-866`、`:1512`） | 未实现（adapter 不转发图片） | — | `延后(v0.2+)` |
| C.8.5 文件上传附件 | 文件 pill + 上传到 host（`protocol/messages.ts:1442-1450`） | 未实现 | — | `延后(v0.2+)` |
| C.8.6 PR / Issue 附件（forge） | forge 搜索选择 + 徽标 pill（`protocol/messages.ts:1343-1392`） | 需要 forge 集成，DSH 无对应面 | — | `不做(设计决定)` |
| C.8.7 代码评审附件（review） | diff 选中行发评论（`protocol/messages.ts:1421-1441`） | 无 diff 面板/评审面 | — | `不做(设计决定)` |
| C.8.8 provider 斜杠命令 | provider 命令下拉（`protocol/messages.ts:7741-7751`，`server/agent/agent-sdk-types.ts:618-630`） | DSH 的 `/` 由宿主拥有，未桥接 provider 命令 | — | `延后(v0.2+)` |
| C.8.9 客户端斜杠命令 | `/exit`、`/clear`（`app/client-slash-commands/index.ts:15-40`） | DSH 原生命令体系不同，不迁移 | — | `不做(设计决定)` |
| C.8.10 @ 文件提及 | `@` 文件补全（`app/components` composer autocomplete） | DSH composer 的 @ 由宿主拥有 | — | `不做(设计决定)` |
| C.8.11 技能（skills） | skill 选择/更新/卸载（`protocol/messages.ts:1953-1972`） | Paseo skill 管理器不搬；DSH skill 由宿主拥有，AAID preset 不挂 skill 行 | — | `延后(v0.2+)` |
| C.8.12 定时任务（schedules） | 任务列表 + 下次运行 + 日志（`protocol/schedule/rpc-schemas.ts:28-100`） | 编排类；DSH 自带调度由宿主拥有 | — | `不做(设计决定)` |
| C.8.13 后台任务 pill | 「N background tasks」+ Stop（`protocol/messages.ts:5682-5690`、`:1033-1039`） | 未实现 | — | `延后(v0.2+)` |
| C.8.14 Agent 状态点（bucket） | 颜色点 needs_input/running/waiting/done（`protocol/agent-lifecycle.ts:1-8`，`protocol/agent-state-bucket.ts:77-95`，`app/components/agent-status-dot.tsx:12-55`） | `[data-aad-state]` 状态机 + 会话头 agent 徽标（`conversation.session.header.actions`，`S§H.1`）+ 侧栏徽标 | `agent-switch`、`settings-agents` + `assert.state-bucket` | `必测(v0.1.0)` |
| C.8.15 运行中动效 | 呼吸环 + 工具卡 shimmer（`app/components/agent-status-dot.tsx`） | DSH 原生 shimmer/流式动画承担；只断言状态流转，不做像素级动画验收 | `assert.state-streaming` | `断言验证` |

### 2.11 统计（与上表逐条对账）

| 状态 | 条数 | 覆盖的能力 ID |
| --- | --- | --- |
| `必测(v0.1.0)` | 18 | C.1.2、C.1.3、C.1.4、C.1.6、C.1.10、C.1.13、C.2.1、C.2.2、C.2.3、C.2.4、C.2.5、C.2.8、C.3.1、C.4.1、C.4.2、C.6.1、C.7.5、C.8.14 |
| `截图验证` | 12 | C.1.11、C.2.13、C.3.3、C.3.4、C.3.5、C.3.6、C.3.7、C.3.8、C.3.12、C.3.15、C.3.16、C.7.10 |
| `断言验证` | 13 | C.2.12、C.2.14、C.3.11、C.3.17、C.4.7、C.4.8、C.5.1、C.5.6、C.7.1、C.7.6、C.7.8、C.7.13、C.8.15 |
| `延后(v0.2+)` | 44 | C.1.5、C.1.7、C.1.8、C.1.12、C.2.6、C.2.7、C.2.9、C.2.10、C.2.11、C.3.2、C.3.10、C.4.3、C.4.4、C.4.5、C.4.6、C.5.2、C.5.3、C.5.5、C.5.7、C.5.8、C.5.10、C.6.2、C.6.3、C.6.4、C.6.5、C.6.6、C.6.8、C.6.9、C.6.10、C.6.11、C.6.12、C.6.13、C.7.2、C.7.3、C.7.4、C.7.9、C.7.11、C.7.12、C.8.3、C.8.4、C.8.5、C.8.8、C.8.11、C.8.13 |
| `不做(设计决定)` | 22 | C.1.1、C.1.9、C.3.9、C.3.13、C.3.14、C.4.9、C.4.10、C.5.4、C.5.9、C.6.7、C.6.14、C.6.15、C.6.16、C.6.17、C.7.7、C.8.1、C.8.2、C.8.6、C.8.7、C.8.9、C.8.10、C.8.12 |
| **合计** | **109** | — |

> 对账方式：任何对能力清单的改动，必须同时改这一节的计数与 `research/paseo-capabilities.md` 的条目，否则视为文档漂移（§5 缓解措施③）。

---

## 3. 截图矩阵

### 3.1 矩阵

约定：截图 id 记为 `<能力标识>--<agent>`；页面级截图用 `--all`。文件路径相对仓库根。`必需` 列由 `acceptance.yml` 的 Job Summary 与产物校验执行：`必需` 图缺失 **失败**，`可选` 图缺失只标 ⚠️。

| 截图 ID | 文件（docs/acceptance/images/<id>.png） | Agent 实例 | 操作步骤 | 必须可见的原生元素（P0/P1/P2） | 关联能力 ID | 必需 |
| --- | --- | --- | --- | --- | --- | --- |
| `new-session-preset` | `docs/acceptance/images/new-session-preset.png` | 页面级 | 打开新会话 → 展开 preset 选择器（Custom 组）→ 选中「AAID 模式」 | P1 `[data-slot="conversation.hero.agentPreset"]`；P2 `role=option` / `role=button` 且可访问名含「AAID 模式」；workspace 已选 `$RUNNER_TEMP/aaid/workspace` | C.1.2、C.1.10、C.1.11 | 必需 |
| `model-picker-inherit` | `docs/acceptance/images/model-picker-inherit.png` | 页面级（codex 作证） | 先在 codex 会话选定 `DeepSeek-V4.1-Flash` → 再开新会话 → 展开模型选择器 | P1 `[data-slot="conversation.input.model"]` 内 provider 分组=Codex、模型=DeepSeek-V4.1-Flash 处于选中态；P2 `role=listbox` 可见 | C.1.3、C.1.4、C.1.13 | 必需 |
| `settings-connection` | `docs/acceptance/images/settings-connection.png` | 页面级 | Plugins → 本插件的行 → 配置页 | P0 `[data-aad-settings]`、`[data-aad-connection="connected"]`；P2 文本含 daemon 地址 `127.0.0.1:6867` 与 Paseo 版本；P1 `[data-slot="plugins.row.config"]` 容器存在 | C.1.1、C.7.8、C.7.13 | 必需 |
| `settings-agents` | `docs/acceptance/images/settings-agents.png` | 页面级 | 同上，agent 列表展开 | P0 `[data-aad-agent-row]`、`[data-aad-agent="codex|claude|echo"]`、`[data-aad-toggle="enabled"]`、`[data-aad-status="ready"]`；P2 每行显示默认 mode | C.1.3、C.1.6、C.7.9、C.8.14 | 必需 |
| `agent-switch` | `docs/acceptance/images/agent-switch.png` | 页面级 | codex 会话发一轮 → 开 claude 会话发一轮 → 回到侧栏/会话头对比 | P0 侧栏徽标 `[data-aad-agent="codex"]` 与 `[data-aad-agent="claude"]` 同时可见；P1 `[data-slot="conversation.session.header.actions"]` 内 agent 标签；P2 两条会话标题不同 | C.1.3、C.8.14（跨 agent 切换；会话内 handoff 见 C.5.5 延后） | 必需 |
| `chat-text--codex` / `--claude` / `--echo` | `docs/acceptance/images/chat-text--<agent>.png` | codex, claude, echo | 新会话 → `Reply with exactly: AAID_STREAM_OK. Do not use tools.` → 等 `[data-aad-state="idle"]` | P1 `[data-slot="conversation.chat.flow"]` 内 user 行与 assistant 行；P2 markdown 渲染（列表/代码）；文本含 `AAID_STREAM_OK`；P0 `[data-aad-state="idle"]` | C.2.1、C.2.2、C.2.3、C.2.4、C.1.10、C.1.13 | 必需 |
| `chat-reasoning--codex` / `--claude` / `--echo` | `docs/acceptance/images/chat-reasoning--<agent>.png` | codex, claude, echo | 让 agent 产出思考：echo 走脚本、真实 agent 用「think step by step then answer `AAID_REASONING_OK`」 | P1 `[data-slot="conversation.chat.reasoning.content"]`（折叠行）+ `.body`（展开后正文）；P2 可访问名含「Thought/思考」；文本含 `AAID_REASONING_OK`（echo 夹具固定输出） | C.2.5 | 必需 |
| `tool-shell--codex` / `--claude` / `--echo` | `docs/acceptance/images/tool-shell--<agent>.png` | codex, claude, echo | 让 agent 跑一条命令（`echo AAID_SHELL_OK`） | P0 `[data-aad-tool="aaid_shell"][data-aad-tool-state="done"]`；P1 `[data-slot="conversation.chat.node"]` 内工具行；P2 展开后含命令行与输出文本 | C.3.1、C.3.3 | 必需 |
| `tool-read--codex` / `--claude` / `--echo` | `docs/acceptance/images/tool-read--<agent>.png` | codex, claude, echo | 让 agent 读取工作区里的文件 | P0 `[data-aad-tool="aaid_read"]`；P2 文件路径 + 带行号内容 | C.3.4 | 必需 |
| `tool-edit--codex` / `--claude` / `--echo` | `docs/acceptance/images/tool-edit--<agent>.png` | codex, claude, echo | 让 agent 新建并修改一个文件（write + edit） | P0 `[data-aad-tool="aaid_write"]` 与 `[data-aad-tool="aaid_edit"]`；P2 原生 diff 红绿行可见 | C.3.5、C.3.6 | 必需 |
| `tool-search--codex` / `--claude` / `--echo` | `docs/acceptance/images/tool-search--<agent>.png` | codex, claude, echo | 让 agent 在工作区做一次内容/文件搜索 | P0 `[data-aad-tool="aaid_search"]`；P2 命中内容或文件列表 | C.3.7 | 必需 |
| `tool-fetch--codex` / `--claude` / `--echo` | `docs/acceptance/images/tool-fetch--<agent>.png` | codex, claude, echo | 让 agent 抓取一个 URL（echo 夹具用固定 URL） | P0 `[data-aad-tool="aaid_fetch"]`；P2 URL + 状态码/字节数 | C.3.8 | 必需 |
| `plan-row--codex` / `--claude` / `--echo` | `docs/acceptance/images/plan-row--<agent>.png` | codex, claude, echo | 让 agent 用计划工具记录 3 步（echo 夹具发 ACP `plan` 更新） | P0 `[data-aad-row="plan"]` + 每项 `[data-aad-plan-item="<status>"]`；P1 `[data-slot="conversation.chat.node"]` 内自有行；P2 三项文本与 pending/in_progress/completed | C.3.12、C.3.15 | 必需 |
| `notice-row--codex` / `--echo` | `docs/acceptance/images/notice-row--<agent>.png` | codex, echo | echo 夹具发一次 mode 变化；真实 agent 触发一次 notice（模式/模型变化） | P0 `[data-aad-row="notice"][data-aad-notice-kind="mode|model|connection"]`；P2 文本「Mode: …」/「Model: …」 | C.7.10、C.2.13 | 必需 |
| `permission-ask--codex` / `--claude` / `--echo` | `docs/acceptance/images/permission-ask--<agent>.png` | codex, claude, echo | 在需要审批的 mode 下让 agent 写文件 → **停在待决定**不点按钮 | P0 `[data-aad-approval]`、`[data-aad-approval-action="allow"]`、`[data-aad-approval-action="deny"]`；P1 `[data-slot="conversation.approval.card"]`，且 `[data-slot="conversation.composer"]` 内被审批面板接管；P2 `role=button` 可访问名含 Allow/Deny | C.4.1、C.4.2、C.4.8 | 必需 |
| `permission-deny--echo` / `--codex` | `docs/acceptance/images/permission-deny--<agent>.png` | echo, codex | 接上一张 → 点 Deny → 等该工具失败、轮次继续或结束 | P0 `[data-aad-approval]` 消失 + `[data-aad-tool-state="failed"]`；P2 工具卡 Error 段；P0 `[data-aad-state="idle"]` 或 `"error"` | C.4.2、C.4.8、C.3.16、C.4.7 | 可选（echo 必需） |
| `interrupt--codex` / `--claude` / `--echo` | `docs/acceptance/images/interrupt--<agent>.png` | codex, claude, echo | 发一个长任务 → 出现流式文本后点 Stop | P0 `[data-aad-state="idle"]`；P2 已生成的部分文本仍保留 + 中断提示（notice 行或回合尾）；无 spinner | C.2.8、C.8.14 | 必需 |
| `multi-turn--codex` / `--claude` / `--echo` | `docs/acceptance/images/multi-turn--<agent>.png` | codex, claude, echo | 第一轮让 agent 记住 `AAID_TURN1`；第二轮问「上一轮标记是什么」 | P1 两个 user 行 + 两个 assistant 行；P2 第二轮回答含 `AAID_TURN1`；P0 `[data-aad-state="idle"]` | C.2.1、C.2.12 | 必需 |
| `reconnect--echo` / `--codex` | `docs/acceptance/images/reconnect--<agent>.png` | echo, codex | 刷新页面（等价切会话重连）→ 重新打开同一会话 | P1 历史行数与顺序不变；P0 `[data-aad-agent]` 徽标与 `[data-aad-connection="connected"]`；P2 同一 model 标签 | C.6.1、C.5.6、C.2.12 | 可选（echo 必需） |
| `error-daemon-down--echo` | `docs/acceptance/images/error-daemon-down--echo.png` | echo | `paseo daemon stop --force` 后发一条消息 | P0 `[data-aad-connection="disconnected"]`、`[data-aad-error]`；P1 原生 turn-error 行（`[data-slot="conversation.chat.node"]`，key=turn-error）；P2 composer 仍可输入 | C.7.5、C.7.6、C.2.13 | 必需 |

**计数**：必需 **41** 张 = 5 张页面级 + echo 13 张（15 张里 `permission-deny` / `reconnect` 标为可选）+ codex 12 张 + claude 11 张；可选 **4** 张（`permission-deny--echo`、`permission-deny--codex`、`reconnect--echo`、`reconnect--codex`）。合计 **45** 张。判定规则：任一必需图缺失 → job 失败；可选图缺失 → Job Summary 标 ⚠️，不影响结论。

### 3.2 P0 钩子契约（截图依赖它，属验收标准的一部分）

P0 选择器由本插件的浏览器半（`src/client/**`）提供；缺一个钩子，对应截图按未验收处理。P1 是 DSH 原生 slot 包装器（`DSH:dsh-client-ui-renderer/src/client/scoped-slots.tsx:1342-1348` 生成 `[data-slot="<key>"]`），P2 是 ARIA/文案兜底。

| 钩子 | 语义 | 提供方 |
| --- | --- | --- |
| `[data-aad-agent="<kind>"]`、`[data-aad-selected="true"]` | 当前会话/选择器里的 agent | 浏览器半 |
| `[data-aad-state="idle|streaming|waiting-approval|error"]` | 会话外部轮次状态 | 浏览器半 |
| `[data-aad-tool="aaid_*"]`、`[data-aad-tool-state="running|done|failed"]` | 合成工具卡 | 浏览器半（tool view） |
| `[data-aad-approval]`、`[data-aad-approval-action="allow|deny|always"]` | 审批卡与按钮 | 浏览器半（审批卡包装） |
| `[data-aad-row="plan"]`、`[data-aad-plan-item="pending|in_progress|completed"]` | 计划行 | 浏览器半（chat node） |
| `[data-aad-row="notice"]`、`[data-aad-notice-kind="connection|permission|model|mode|thinking|generic"]` | 通知行 | 浏览器半（chat node） |
| `[data-aad-settings]`、`[data-aad-connection="connected|connecting|disconnected|error"]`、`[data-aad-agent-row]`、`[data-aad-toggle="enabled"]`、`[data-aad-status="ready|loading|error|unavailable"]` | 设置页 | 浏览器半（`plugins.row.config` 页） |
| `[data-aad-error]` | 用户可见错误 | 浏览器半 |

P1 只用这些已核实的原生 slot 名：`main.conversation`、`conversation.hero.agentPreset`、`conversation.input.model`、`conversation.composer`、`conversation.approval.card`、`conversation.session.header.actions`、`conversation.chat.flow`、`conversation.chat.node`、`conversation.chat.reasoning.content`、`conversation.chat.reasoning.body`、`plugins.row.config`（`DSH:dsh-client-ui-conversation/src/client/apply.ts:340-474`、`DSH:dsh-client-ui-model-selection/src/client/index.ts:173`、`DSH:dsh-client-ui-approval/src/client/index.ts:93-110`、`DSH:dsh-client-ui-plugin-manager/src/client/slot-contract.ts:159-185`）。

### 3.3 断言清单（与截图配套）

| 断言 id | 断言内容 | 依据 |
| --- | --- | --- |
| `assert.provider-routes` | `aaid-codex` / `aaid-claude` 出现在适配器 provider 列表；外来 provider 不返回模型 | `D:src/host/adapter.ts:83-118`；`D:src/shared/ids.ts:30-33` |
| `assert.model-catalog` | 选中 agent 的模型列表含 `DeepSeek-V4.1-Flash`；`resolveModel` 返回上下文窗口 | `D:src/host/adapter.ts:129-162` |
| `assert.cwd` | 外部 agent 的 cwd == 会话 workspace（让 agent 执行 `pwd` 并比对） | `D:src/host/turns.ts:925-929` |
| `assert.create-receipt` | `data-aad-state` 由 `idle`→`streaming`→`idle`，且会话视图出现 `paseoAgentId` | `D:src/host/turns.ts:827-850`；`D:src/shared/api.ts:99-106` |
| `assert.stream-marker` | 助手文本含 `AAID_STREAM_OK` | `D:src/host/turns.ts:376-379` |
| `assert.user-row` / `assert.markdown` | 用户行存在；助手行渲染 markdown（列表/代码块元素存在） | DSH 原生 chat node |
| `assert.reasoning-row` | `[data-slot="conversation.chat.reasoning.content"]` 存在且可展开 | `D:src/host/turns.ts:364-379` |
| `assert.tool-card` / `assert.tool-state` / `assert.tool-pending` | 对应 `aaid_*` 卡存在；完成后 `data-aad-tool-state="done"`；运行中 `"running"` | `D:src/host/translate.ts:240-253`；ADR-004 |
| `assert.diff` | edit 卡内 diff 行（新增/删除）存在 | `D:src/host/translate.ts:188-195` |
| `assert.generic-card` | `plain_text`/未知 detail 落到 `aaid_tool` 卡 | `D:src/host/translate.ts:249-253` |
| `assert.plan-row` / `assert.plan-items` | `[data-aad-row="plan"]` 出现且三项状态正确 | `D:src/host/translate.ts:255-270`；`D:src/shared/events.ts:80-86` |
| `assert.notice-row` | `[data-aad-row="notice"]` 出现且 kind 正确 | `D:src/host/turns.ts:570-590` |
| `assert.approval-pending` / `assert.approval-buttons` / `assert.approval-always` / `assert.approval-actions` | 审批卡在待决定态；allow/deny 按钮可见；provider 提供持久 allow 时出现 `always`；provider 选项映射为卡内选项 | `D:src/host/permissions.ts:95-127`；ADR-006 |
| `assert.permission-resolved` | 点 Deny 后审批卡消失、轮次继续（或按 provider 结束），无悬挂 | `D:src/host/permissions.ts:62-93` |
| `assert.interrupt` | 点 Stop 后状态回到 `idle`；已生成文本保留；无后续流式 | `D:src/host/turns.ts:344-360`、`:432-437` |
| `assert.history-stable` / `assert.no-double-send` | 刷新前后历史行数与顺序一致；重发不产生重复 user 行 | `D:src/host/turns.ts:824-843` |
| `assert.resume` / `assert.reload` | 刷新后同一会话恢复出同一 agent 绑定（`attachAgent`） | `D:src/host/turns.ts:895-912` |
| `assert.turn-failed` / `assert.last-error` | daemon 断开后出现原生 turn-error 行与 `[data-aad-error]`；会话视图 `status="error"` | `D:src/host/turns.ts:426-430`；`D:src/shared/api.ts:107-110` |
| `assert.diagnostics` | 设置页 `diagnostics` 非空且含失败原因（脱敏） | `D:src/shared/api.ts:86-87` |
| `assert.usage` | 回合结束后有 `usage`（DSH 原生上下文/用量计量非空） | `D:src/host/turns.ts:416` |
| `assert.mode-readonly` | 设置页/会话头可读到当前 mode 标签，且没有可写 mode 选择器 | `D:src/shared/api.ts:99-106` |
| `assert.model-switch` | 会话内改模型后下一轮使用新模型（Paseo 侧 `setModel` 或新 agent） | `D:src/host/turns.ts:856-890` |
| `assert.state-bucket` / `assert.state-streaming` | 状态机在运行/空闲/等审批/错误之间正确切换 | `D:src/shared/api.ts:107-109` |
| `assert.preset-listed` | `agentPresets/list` 返回 `id="aaid"` 且 `broken` 为空 | `presets/aaid.patch.yml:42-51` |
| `assert.first-message` | 新会话第一条用户文本被转发给外部 agent（Paseo 侧收到同一文本） | `D:src/host/turns.ts:824-843` |
| `assert.sse-reconnect` | 断开/恢复时 `/aaid/events` 重连并给出连接类 notice | `D:src/host/service.ts:373-402` |

### 3.4 图片（由 acceptance 工作流产出的渲染视图）

> 下列图片由 `.github/workflows/acceptance.yml` 生成。**在第一次 acceptance 运行并把图片提交回仓库之前，链接是破图——即该项未验收。** 不得用占位图替代。

**A. 会话入口（5）**

![新建会话选择 AAID 模式预设](acceptance/images/new-session-preset.png)
![模型选择器继承上次的 agent+模型选择](acceptance/images/model-picker-inherit.png)
![设置页连接状态](acceptance/images/settings-connection.png)
![设置页 agent 开关与状态](acceptance/images/settings-agents.png)
![codex 与 claude 两个 agent 会话](acceptance/images/agent-switch.png)

**B. 纯文本对话与思考（6）**

![codex 纯文本对话](acceptance/images/chat-text--codex.png)
![claude 纯文本对话](acceptance/images/chat-text--claude.png)
![echo 夹具纯文本对话](acceptance/images/chat-text--echo.png)
![codex 思考折叠行](acceptance/images/chat-reasoning--codex.png)
![claude 思考折叠行](acceptance/images/chat-reasoning--claude.png)
![echo 夹具思考折叠行](acceptance/images/chat-reasoning--echo.png)

**C. 工具卡（15）**

![codex shell 工具卡](acceptance/images/tool-shell--codex.png)
![claude shell 工具卡](acceptance/images/tool-shell--claude.png)
![echo shell 工具卡](acceptance/images/tool-shell--echo.png)
![codex 读文件卡](acceptance/images/tool-read--codex.png)
![claude 读文件卡](acceptance/images/tool-read--claude.png)
![echo 读文件卡](acceptance/images/tool-read--echo.png)
![codex 编辑/写入卡](acceptance/images/tool-edit--codex.png)
![claude 编辑/写入卡](acceptance/images/tool-edit--claude.png)
![echo 编辑/写入卡](acceptance/images/tool-edit--echo.png)
![codex 搜索卡](acceptance/images/tool-search--codex.png)
![claude 搜索卡](acceptance/images/tool-search--claude.png)
![echo 搜索卡](acceptance/images/tool-search--echo.png)
![codex fetch 卡](acceptance/images/tool-fetch--codex.png)
![claude fetch 卡](acceptance/images/tool-fetch--claude.png)
![echo fetch 卡](acceptance/images/tool-fetch--echo.png)

**D. 计划行与通知行（5）**

![codex 计划行](acceptance/images/plan-row--codex.png)
![claude 计划行](acceptance/images/plan-row--claude.png)
![echo 计划行](acceptance/images/plan-row--echo.png)
![codex 通知行](acceptance/images/notice-row--codex.png)
![echo 通知行](acceptance/images/notice-row--echo.png)

**E. 权限提问（5）**

![codex 权限卡待决定](acceptance/images/permission-ask--codex.png)
![claude 权限卡待决定](acceptance/images/permission-ask--claude.png)
![echo 权限卡待决定](acceptance/images/permission-ask--echo.png)
![echo 拒绝后的失败工具卡](acceptance/images/permission-deny--echo.png)
![codex 拒绝后的失败工具卡](acceptance/images/permission-deny--codex.png)

**F. 中断、多轮、重连、错误（9）**

![codex 中断](acceptance/images/interrupt--codex.png)
![claude 中断](acceptance/images/interrupt--claude.png)
![echo 中断](acceptance/images/interrupt--echo.png)
![codex 多轮上下文](acceptance/images/multi-turn--codex.png)
![claude 多轮上下文](acceptance/images/multi-turn--claude.png)
![echo 多轮上下文](acceptance/images/multi-turn--echo.png)
![echo 重连恢复](acceptance/images/reconnect--echo.png)
![codex 重连恢复](acceptance/images/reconnect--codex.png)
![echo daemon 断开错误态](acceptance/images/error-daemon-down--echo.png)

---

## 4. 真实实例矩阵

### 4.1 CI 中实际运行的实例

| 实例 | 类型 | 版本（`env` 钉住） | 指向模型的方式 | 覆盖的截图 |
| --- | --- | --- | --- | --- |
| `codex` | 真实 Codex CLI（Paseo `CodexAppServerAgentClient`，spawn `codex app-server`） | `AAID_CODEX_VERSION=0.174.0` | Paseo `agents.providers.codex.env`：`OPENAI_BASE_URL=https://ai.cgxyserver.xyz`、`OPENAI_API_KEY=${{ secrets.AAID_LLM_API_KEY }}`、显式 `models: [DeepSeek-V4.1-Flash]` | 纯文本、思考、工具卡（shell/read/edit/search/fetch）、计划、通知、权限、中断、多轮、重连 |
| `claude` | 真实 Claude Code CLI（Paseo `ClaudeAgentClient`，SDK spawn `claude`） | `AAID_CLAUDE_CODE_VERSION=2.1.337` | Paseo `agents.providers.claude.env`：`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_MODEL=DeepSeek-V4.1-Flash`；`disallowedTools:["WebSearch"]` | 纯文本、思考、工具卡、计划、权限、中断、多轮 |
| `echo` | 仓库自带 **ACP echo 夹具**（`test/fixtures/acp-echo/`，NDJSON JSON-RPC 的 ACP agent） | 仓库内固定，无版本漂移 | 不调用模型；按脚本输出固定文本/思考/tool_call/plan/permission | 全部 15 类 agent 级截图（确定性基线） |

三个实例都跑在**同一个** `dsh --profile web` 实例上（隔离 `DSH_HOME`）与**同一个**真实 Paseo daemon（隔离 `PASEO_HOME`，`127.0.0.1:6867`）上。

**为什么必须有夹具**：真实 agent 的行为由远端模型决定，无法保证每次都会调用「plan」「fetch」或发出权限请求；夹具用同一套 ACP 协议走同一条 daemon → 插件 → DSH 事件链，只是把模型换成脚本，从而把「插件链路」和「模型随机性」分开。夹具**不能**替代真实实例：它不证明真实 CLI 的协议适配成立。

**为什么其它 agent 不在 v0.1.0 CI 里跑**：

| Agent | 不在 CI 跑的原因 |
| --- | --- |
| `antigravity`（`agy acp`） | 必须 Google 账号登录；runner 无法做交互式登录，也无法在 CI 里合法持有账号凭据。 |
| `cursor`（`cursor-agent acp`） | 必须 Cursor 账号登录，且没有文档化的 base URL 覆盖点，无法指向网关。 |
| `opencode`（v1/v2） | 可指向网关，但 v2 配置 schema 与 provider 门槛（≥2.0.10）未验证，属 B 级；v0.1.0 不引入未验证的第三方配置面。 |
| `pi` / `omp` | 只能靠 HOME 配置文件覆盖，Paseo 侧无注入点；`--mode rpc` 与网关组合未实测，属 B 级。 |
| `copilot` / `muse` | 必须 GitHub 登录 / MSP 私有协议无法用网关代理，属 C 级。 |

**这些 agent 是否被插件代码覆盖？** 是。插件与 provider 无关：agent 列表来自 daemon 的 `agents.providers`（`D:src/host/catalog.ts:49-96`），agent 类型只作为路由后缀（`D:src/shared/ids.ts:30-33`）。接入一家新 agent 只需在 Paseo 配置里加一条 provider，不改插件代码；因此上表中未跑的 agent 走的是**同一套断言**（§3.3）与**同一批 P0/P1 选择器**，它们的差异被 Paseo daemon 吸收（ADR-001）。v0.1.0 只需对 codex/claude 两个真实实例 + 夹具负责。

### 4.2 夹具契约（`test/fixtures/acp-echo/`，由 Lead 补充）

- 形态：一个可执行 Node 脚本（零运行时依赖），stdio 上按行（NDJSON）收发 JSON-RPC 2.0，实现 ACP 的 `initialize`、`session/new`、`session/prompt`、`session/cancel`，并按提示词里的标记选择脚本。
- 输出能力（与 Paseo 的 ACP 映射一一对应，`server/agent/providers/acp-agent.ts:4675-4712`、`:4601-4610`）：`agent_message_chunk`（文本）、`agent_thought_chunk`（思考）、`tool_call`/`tool_call_update`（`kind` ∈ `read|edit|search|execute|fetch|think`，映射为 read/edit/search/shell/fetch/plain_text detail）、`plan`（映射为 `todo`）、`current_mode_update`（映射为 `mode_changed` → notice 行）、以及 `session/request_permission`（`optionId`/`name`/`kind` ∈ `allow_once|allow_always|reject_once|reject_always`，`server/…/acp-agent.ts:4911-4950`）。
- 脚本选择：最后一条 user 文本含 `AAID_SCRIPT=<name>` 时执行对应脚本，否则回 `AAID_STREAM_OK`；每个脚本结束必须发放 `stopReason: "end_turn"`。
- 确定性：同一输入产生同一输出（无随机、无时钟、无网络），工具输出带固定标记串（`AAID_SHELL_OK`、`AAID_READ_OK`、`AAID_EDIT_OK`、`AAID_SEARCH_OK`、`AAID_FETCH_OK`、`AAID_PLAN_OK`、`AAID_APPROVAL_OK`），供截图断言。
- 启动：`node test/fixtures/acp-echo/index.mjs`；注册为 Paseo provider：`extends:"acp"`、`label:"Echo (AAID)"`、`command:["node","<仓库绝对路径>/test/fixtures/acp-echo/index.mjs"]`、`models:[{id:"echo-1",label:"Echo 1",isDefault:true}]`。

---

## 5. 三个最脆弱环节与缓解

取自 `research/ci-harness.md` §12.2，并按本仓库的接线收敛。

### ① 网关语义兼容性（codex `/v1/responses`、claude `/v1/messages` 的流式 + 工具事件）

- **脆弱点**：路由存在 ≠ 语义完整。`DeepSeek-V4.1-Flash` 在第三方端点上的 `tool_use`/`function_call` 事件序列尚未验证；一旦不兼容，工具卡与权限卡两张图直接没有，失败形态却是「模型在说话、但没有工具卡」，看起来像 UI bug。并发上限（每 workspace 20）与限流错误（`rate_limit_error`）会放大这个问题。
- **缓解**：① `acceptance.yml` 先做带指数退避的探活（`GET /v1/models` + 一次 1-token 对话，仅对 429/5xx 重试 3 次，加 jitter）；② 串行跑 agent（单 job、脚本内串行、无 matrix 并行），并在文档/摘要里标注 `gateway.mode=direct`；③ 夹具覆盖确定性部分，让「插件链路失败」和「网关不兼容」在截图上可区分；④ 不兼容时的降级是**明确失败并写明原因**，不是跳过后报绿。

### ② 选择器契约（`data-aad-*` 缺失或被重构）

- **脆弱点**：DSH 的 `data-slot` 只表达布局与核心部件，不表达「哪个 agent 被选中 / 是否在流式 / 工具卡到了什么状态」。一旦插件不提供 P0 钩子，Playwright 只能退回 role+文案；任何文案微调（换行、标点、i18n）都会让截图流程整片红。
- **缓解**：① §3.2 的 P0 钩子表是**插件验收标准**，钩子缺失该截图记未验收；② 选择器只在 `scripts/e2e/screenshots.mjs` 的集中表里维护（shot 内禁止内联选择器）；③ 在 `ci.yml` 的确定性 lane 里加一条不依赖网关的契约测试（本版可选）：只断言页面上存在全部 `data-aad-*` 根节点，让缺失在主线就暴露；④ P1 只用 §3.2 已核实的原生 slot 名，不猜。

### ③ daemon / CLI 版本漂移与残留进程

- **脆弱点**：Paseo 0.20.2 已移除 `--port` / `--foreground` 一类启动参数（改用 `daemon.listen` 配置）；写成旧参数会立刻 `REMOVED_LAUNCH_OPTION` 失败（好情况）；写对了但上一个 run 留了 daemon，则本次复用旧配置（坏情况：截图内容与当前代码不符）。vendor CLI 与 DSH 的版本同理。
- **缓解**：① `PASEO_HOME` / `DSH_HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 全部隔离到 `$RUNNER_TEMP`，步骤 0 先清理并 `paseo daemon stop --force`；② 启动前 `ss -ltn "sport = :6867"` 预检，占用即 fail fast 并 dump `ss -ltnp`；③ daemon 起后断言 `paseo.pid` 里 `listen` 与预期一致、`local-credential` 存在，再继续；④ 版本只在 workflow 顶部 `env` 出现一次（`AAID_DSH_VERSION`、`AAID_PASEO_VERSION`、`AAID_CODEX_VERSION`、`AAID_CLAUDE_CODE_VERSION`），升级是一行改动；⑤ `.meta/*.json` 记录 `versions` 与 `runId`，「用了旧 daemon/旧 CLI」事后可审计。

---

## 6. 复现方式

### 6.1 手动触发

```bash
# 全量：codex + claude + 夹具，产出全部截图
gh workflow run acceptance.yml --ref main -f agents=codex,claude -f screenshot_only=false

# 只跑确定性夹具（不花网关额度，用于验证插件链路与选择器）
gh workflow run acceptance.yml --ref main -f agents=echo -f screenshot_only=true

# 只看某次运行
gh run list --workflow acceptance.yml
gh run watch <run-id>
```

### 6.2 产物与图片落点

| 产物 | 名称 | 内容 | 保留 |
| --- | --- | --- | --- |
| 截图 | `aaid-acceptance-screenshots` | `docs/acceptance/images/**`（含 `index.json` 与 `.meta/<id>.json`） | 30 天 |
| 失败现场 | `aaid-acceptance-playwright-report`（仅失败时） | Playwright HTML 报告 + 失败截图 + trace | 14 天 |
| 日志 | `aaid-acceptance-logs` | `dsh.log`、`paseo.log`、脱敏的 `dsh.json`/`paseo.json`/`prepared.json` | 7 天 |

图片在仓库里的路径就是 `docs/acceptance/images/<id>.png`；把它们提交回仓库后，本文件 §3.4 的图片与本文件表格中的路径即生效。`index.json` 的每项至少含：`id`、`agent`、`paseoProviderId`、`model`、`sha256`、`bytes`、`viewport`、`dpr`、`runId`、`sha`、`versions`、`gatewayMode`、`required`、`capabilityIds`。

### 6.3 本仓库内、本规格之外仍需补齐的文件

本规格由文档 + workflow 组成，以下文件属于其它职责范围，**必须先由对应负责人补上，acceptance 才能跑**：

| 文件 | 职责 | 说明 |
| --- | --- | --- |
| `scripts/e2e/screenshots.mjs` | 驱动浏览器并产出截图 | 必须实现 CLI：`node scripts/e2e/screenshots.mjs --url "$DSH_URL" --out docs/acceptance/images --agents codex,claude --matrix <json>`；读取矩阵、按 agent 串行、写 `index.json` 与 `.meta/*.json`，任一必需截图失败即非零退出 |
| `test/fixtures/acp-echo/**` | 确定性 ACP 夹具 | 契约见 §4.2 |
| `test/fixtures/acp-echo/index.mjs` | 夹具入口 | 同上 |
| `src/client/**` | P0 钩子与原生行渲染 | §3.2 的 P0 契约由浏览器半实现；`plan`/`notice` 行、`aaid_*` 工具卡、设置页、会话头徽标 |
| `acceptance/matrix.json`（可选） | 截图矩阵的单一事实源 | 当前由 `acceptance.yml` 内联生成；如改为仓库文件，需与本文件 §3.1 保持一致 |

---

## 7. 与 v0.1.0 排除项的一致性

| 排除项 | 在本规格中的落点 | 一致性检查 |
| --- | --- | --- |
| 不向外部 agent 注入 MCP 工具（ADR-009） | C.3.14、C.6.9、C.3.13 均为 `不做(设计决定)`；能力表里没有任何「MCP 工具卡」的验收项 | 没有截图或断言依赖 MCP 注入；夹具与真实 agent 都不需 MCP |
| 不注入额外系统提示词/persona（ADR-009） | AAID preset 的 persona 是 `complete:true` 的**替代**，不是追加（`presets/aaid.patch.yml:58-67`）；§2 无对应能力行 | 截图看不到 DSH 自己的系统提示/工具广告；`chat-text--*` 就是证据 |
| 不做 Paseo 式工作台（ADR-009） | 终端、队列、worktree、子代理、归档、slash/skills/schedules、附件、diff 面板全部 `延后` 或 `不做`，且每条都写明 ADR | §2.11 的 44 + 22 条全部不参与 v0.1.0 判定 |
| 非对话能力不算通过 | `必测` 只包含 §5.2 的对话必需项（18 条含首条消息） | 任何新增「必需项」必须先进 `research/paseo-capabilities.md` §5.2 再改本文件 |
| 模型/agent 选择不走 Paseo 两段式（ADR-008） | C.1.3/C.1.4 的承载是 DSH 原生模型选择器；C.5.4/C.5.5 不做 | `model-picker-inherit` 截图证明 provider 分组 + 默认继承都来自 DSH |
| 插件自有事件是 log-only（ADR-007） | 计划/通知行的承载是 `plugin:all-agents-in-dsh/*` 记录，不进入模型上下文 | `research/…` 无对应「模型可见」断言；`assert.plan-row` 只读 UI |

---

## 附：本规格与其它文档的关系

| 文档 | 关系 |
| --- | --- |
| `research/paseo-capabilities.md` | 能力全集与 Paseo 侧证据的权威来源；本文件 §2 逐条引用 |
| `research/dsh-native-surfaces.md` | DSH 侧 slot/原语/选择器依据；本文件 §3.2 的 P1 名单来自它 + 实测源码 |
| `research/ci-harness.md` | workflow 与启动序列、截图矩阵、稳定性设计的来源（§3–§9、§12） |
| `docs/ARCHITECTURE.md` | ADR 权威来源；§2 状态列里每个 `不做` 都能指到一条 ADR |
| `.github/workflows/acceptance.yml` | 本规格的执行器：产出 §3 的截图与 §3.3 的断言结果 |
| `.github/workflows/ci.yml` | 主线质量门（构建/类型/单测/打包），不产出截图，不是本规格的判定依据 |

## 附：本文件里未验证、需在首次真实运行中确认的点

1. `DeepSeek-V4.1-Flash` 经网关时是否对 codex 的 `/v1/responses` 与 claude 的 `/v1/messages` 返回完整的工具事件序列（§4、§5①）。
2. 真实模型是否稳定输出 reasoning（`chat-reasoning--codex/claude` 因此列为「必需但可能被跳过」，夹具图才是确定性基线）。
3. 真实模型是否会按提示调用 plan/fetch 工具（同样以夹具为基线，真实图是加分证据）。
4. `conversation.hero.agentPreset`、`conversation.input.model`、`conversation.approval.card`、`plugins.row.config` 在实际渲染中的 DOM 层级（P1 列表来自 DSH 0.2.2-rc.5 源码，尚未在真实页面核实）。
5. `paseo daemon config set daemon.listen` 与手写 `agents.providers` 的写入顺序（本规格要求先写 providers、再 `config set`、再 `daemon run`；若 `config set` 覆盖了 providers，需要改成先 `config set` 再写 providers）。
6. 40 余张截图所需的 token/时间预算是否落在 60 分钟 job 超时内（`research/ci-harness.md` §9.4 估 15–25 分钟/3 agents，本规格截图数更多）。
