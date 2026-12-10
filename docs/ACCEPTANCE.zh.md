# 验收规格：以 DSH 为 Client 复现 Paseo 的 Coding Agent 能力（v0.2.0）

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
| 验收范围 | 「对话必需」能力 + 工具卡 / 计划行 / 通知行等**由原生组件承载**的展示面 | `docs/research/paseo-capabilities.md` §5.2 |
| 明确排除 | MCP 注入、额外系统提示词、Paseo 式工作台（多 agent 并排、终端、队列、worktree、归档、编排） | `docs/ARCHITECTURE.md` ADR-009 |
| 证据形态 | `docs/acceptance/images/<capability-id>--<agent>.png`，由 `.github/workflows/acceptance.yml` 在真实实例上产出；分支运行会把它提交回仓库 | §3、§6 |
| 能力条目总数 | 110 条（`C.1.1` … `C.8.15`），逐条落在 §2 的能力总表 | `docs/research/paseo-capabilities.md` §1 |

**图片说明（重要）**：§3.5 的图片由 `acceptance.yml` 在真实实例上产出，并在**分支运行**时自动提交回当前分支（提交信息带 `[skip ci]`），因此它们能在 GitHub 上直接渲染。**在本仓库第一次分支运行成功之前，这些图片不存在，链接显示为破图——这正表示对应能力尚未验收。** 严禁用占位图、示意图或截图工具合成的图代替真实截图；一张图配上假内容比缺图更糟。

---

## 1. 判定口径

一条能力判 **PASS**，必须同时满足下列全部条件；任何一条不满足即为 **未验收**（`FAIL` 或 `UNVERIFIED`），不写「基本通过」。

1. **画面来自 DSH 自己的 UI。** 浏览器地址是 `dsh --profile web` 打印的 `dsh web: http://127.0.0.1:<port>/?token=…`（`docs/ci-harness.md` §5.3），页面里没有 iframe、没有插件注入的 HTML 文档、没有替换 DSH 前端资源的壳。
2. **没有 mock。** 被截图的那个 agent 进程是真实子进程：Codex 是 `codex app-server`、Claude Code 是 `claude` 可执行体、夹具 agent 是仓库自带的 ACP echo 进程；它们由**真实运行的 Paseo daemon**（`0.20.2`）拉起，而不是测试里替换掉的假实现。
3. **没有替身模型。** 真实 agent 的模型调用打到真实 LLM 网关 `https://ai.cgxyserver.xyz` 的 `DeepSeek-V4.1-Flash`（密钥只以 `secrets.AAID_LLM_API_KEY` 形式出现）；夹具 agent 不调用模型，但它走的仍是与真实 agent 完全相同的 daemon → 插件 → DSH 事件链。
4. **能力 → 原生组件有明确承载。** 每张截图在 §2 能查到它覆盖的能力 ID，并且该 ID 的「DSH 原生承载」列写明是哪个 slot / 原生组件 / 事件（带 `src/` 或 DSH 源码依据）。截图里必须能看到 §3 该行列出的原生元素。
5. **每张截图可追溯到具体 agent 与产物。** `docs/acceptance/images/index.json` 与每张图旁的 `.meta/<capability>--<agent>.json` 记录 `capability`、`agent`、`runId`、`headSha`、`versions`、`gateway`、`viewport`、`assertions`（§3.2）；没有这些元数据的图不算证据。
6. **断言与截图同时成立。** 截图证明「用户看得见」，`assert.*`（§3.4）证明「语义对」。只有图没有断言、或只有断言没有图的条目，按 §2 的状态列分别记为「截图验证」「断言验证」；两者都缺就是未验收。
7. **判定只看服务端事实，不看愿望。** 截图里的工具卡必须是 DSH 会话日志里真实提交的 `tool/call` + `tool/result` 事件（ADR-004）；待办列表必须是宿主日志里真实的 `todo/write` 事件（ADR-014，v0.1.0 的自有 `aaid/plan` 行已在 v0.2.0 停止发布）——不允许客户端为了截图临时拼一条。
8. **跳过等于未验收。** 没有 secret、网关不健康、某个 agent 未被选中时，对应条目记 `UNVERIFIED` 并在 Job Summary 里用 ⚠️ 标明，绝不显示为通过（`docs/research/ci-harness.md` §9.5）。

---

## 2. 能力总表（110 条）

### 2.1 状态取值

| 状态 | 含义 |
| --- | --- |
| `必测(v0.1.0)` | v0.1.0 必须通过；缺了会话闭环就不成立（`docs/research/paseo-capabilities.md` §5.2 的「对话必需」+ 首条消息转发）。 |
| `截图验证` | v0.1.0 已实现并由 §3 的截图直接证明，但不属于闭环必需。 |
| `断言验证` | v0.1.0 已实现，由 `assert.*`（§3.3）或单元测试证明；不需要单独截一张图。 |
| `延后(v0.2+)` | 本版不实现，`docs/research/paseo-capabilities.md` §5.3 定为后续版本；不参与本版判定。 |
| `不做(设计决定)` | 按 ADR 明确不做或对 DSH Client 形态不适用；不参与本版判定。 |
| `必测(v0.2.0)` | **v0.2.0 新增。** 截图要拍的面板已随 v0.2.0 控制面落地，因此该行与 v0.1.0 的行一样参与判定。每行证明的链路写在该行的 §2 条目与 `matrix.capabilityStatus[<capability>].note` 里；若一次红运行只挂在这几行上，说明刚落地的面板没有按它自己的代码工作。 |
| `待产品(v0.2.0)` | **机制保留，当前 0 行。** 仍在等面板落地的行：`matrix.capabilityStatus` 把它标成 `product-gap`，运行会尽量取证、在 Job Summary 与 `images/index.json` 的 **Pending** 里如实列出、且**不**参与判定；把它改成 `required` 即开始参与判定——不改一行代码。这一翻转已在控制面落地后对 8 条 v0.2.0 行全部执行。 |

### 2.2 证据简写

| 简写 | 展开 |
| --- | --- |
| `protocol:` | `ref/paseo/packages/protocol/src/` |
| `app:` | `ref/paseo/packages/app/src/` |
| `server:` | `ref/paseo/packages/server/src/server/` |
| `D:` | 本仓库源码（相对仓库根） |
| `DSH:` | 本机安装的 DSH `0.2.2-rc.5` 包内源码（`@deepseek-ai/<pkg>/src/…`） |
| `ref/paseo/…` | **上游** Paseo `0.20.2` 检出（<https://github.com/getpaseo/paseo>）；本仓库不 vendored 第三方源码，`ref/paseo/packages/x.ts:12` 指"该版本 tag 里那个文件的第 12 行" |
| `S§` | `docs/research/dsh-native-surfaces.md` 章节 |
| `K§` | `docs/research/dsh-packaging.md` 章节 |
| `H§` | `docs/research/ci-harness.md` 章节 |

### 2.3 会话创建类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.1.1 选择 host | 侧栏 host 选择器列出已连接 daemon；未连接显示「Connecting to {host}...」（`protocol/messages.ts:4279-4300`，`app/host-status-dot.tsx`） | 无 host 选择器：`Config.daemonUrl` 单地址（`D:src/host/config.ts:24-25`、`D:src/shared/ids.ts:28`），连接状态在插件设置页（`D:src/shared/api.ts:75-90`）。ADR-002 一个 Host 连接一个 daemon | — | `不做(设计决定)` |
| C.1.2 选择项目（cwd） | 新建会话 Project 选择器（`protocol/messages.ts:1625`、`:1203-1227`，`app/screens/new-workspace-screen.tsx`） | DSH 原生 workspace/cwd；adapter 取 `session.header.cwd` 传给 Paseo `AgentSessionConfig.cwd`（`D:src/host/turns.ts:925-929`）。ADR-003/005 | `assert.cwd`（在 `agent.select--*` 的流程内） | `必测(v0.1.0)` |
| C.1.3 选择 agent（provider） | 模型浏览器的 provider 段（`protocol/agent-types.ts:135-154`，`app/components/model-browser.tsx:1976`） | DSH 原生模型选择器按 provider 分组（ADR-008）；路由 `aaid-<agent>`（`D:src/shared/ids.ts:12-13`），候选来自 `Config.enabledAgents`（`D:src/host/config.ts:42`） | `settings.enable-agent--all`、`composer.agent-model--all` + `assert.provider-routes` | `必测(v0.1.0)` |
| C.1.4 选择模型 | 模型行（`app/components/model-browser.tsx:852`），目录来自 `AgentModelDefinition`（`protocol/agent-types.ts:96-103`） | 原生模型选择器；`listModels(provider)` 由 daemon 目录生成（`D:src/host/adapter.ts:83-118`），`resolveModel` 提供上下文窗口（`D:src/host/adapter.ts:129-162`） | `composer.agent-model--all` + `assert.model-catalog` | `必测(v0.1.0)` |
| C.1.5 选择思考档（创建时） | 模型行上的思考档选择（`protocol/agent-types.ts:101-102`） | v0.1.0 只用模型默认档；思考档只在 `listModels().reasoning.efforts` 里可见（`D:src/host/adapter.ts:100-116`），创建流程不提供选择 | — | `延后(v0.2+)` |
| C.1.6 选择模式（创建时） | mode 段（`protocol/agent-types.ts:80-87`，`protocol/messages.ts:1068-1069`） | **只读展示**：`Config.defaultModes` 在创建时应用（`D:src/host/config.ts:44-47`），当前 mode 由 `AaidSessionView.binding.modeId` 投影（`D:src/shared/api.ts:99-106`）到会话头徽标；不提供创建时选择器 | `settings.enable-agent--all` + `assert.mode-readonly`、`assert.settings` | `必测(v0.1.0)` |
| C.1.7 选择隔离方式（worktree） | New worktree 选项（`protocol/messages.ts:2045-2061`） | 不搬 Paseo 工作台；隔离由 DSH workspace 决定。ADR-009 | — | `延后(v0.2+)` |
| C.1.8 选择起始 ref | 起始分支/ref（同 `protocol/messages.ts:2045-2061`） | 同上 | — | `延后(v0.2+)` |
| C.1.9 选择启动目标（Chat/Terminal） | 新建会话的启动目标（`app/screens/new-workspace-screen.tsx`） | DSH 没有「启动目标」概念，只有会话 | — | `不做(设计决定)` |
| C.1.10 创建时携带首条消息/图片/附件 | `initialPrompt`、`images`、`attachments`（`protocol/messages.ts:1512`、`:2089`） | 文本部分：composer 首条 user 消息由首个 `stream()` 转发（`D:src/host/turns.ts:824-843`，ADR-005）。图片/附件部分未实现，见 C.8.4–C.8.6 | `agent.stream--*` + `assert.first-message` | `必测(v0.1.0)`（图片/附件部分延后） |
| C.1.11 用 agent profile 快速创建 | Profiles 段一键建会话（`server/agent/agent-profile.ts:11-34`） | DSH agent preset「AAID 模式」（`presets/aaid.patch.yml:42-51`，`D:src/shared/ids.ts:16`）；preset 只固定 composition（无工具/提示词，ADR-009），provider+model 由原生模型选择器继承（ADR-008） | `agent.select--*` + `assert.preset-listed` | `截图验证` |
| C.1.12 导入已有 provider 会话 | provider 会话列表导入（`protocol/agent-types.ts` 能力位 `supportsSessionListing`） | 不导入 provider 原生会话；DSH 会话日志是唯一历史 | — | `延后(v0.2+)` |
| C.1.13 创建异步回执 | `agent.create.request/update/response`（`protocol/messages.ts:2096`、`:5928`、`:5940`） | 首个 `stream()` 内 `openAgent()`（`D:src/host/turns.ts:827-850`），状态投影 `AaidSessionView.status`（`D:src/shared/api.ts:107-109`）→ 会话头徽标 `[data-aad-badge][data-aad-status]` | `assert.create-receipt`、`assert.badge-status` | `必测(v0.1.0)` |
| C.1.14 新会话沿用上次选择 | 新建会话直接沿用上次用过的 provider/model，无需再打开选择器（`app/src/hooks/use-provider-selection.ts`、`app/src/screens/new-workspace/*`） | `src/shared/inherit-selection.ts`（纯规则：空会话 + 预设 `aaid` + 当前路由不是 `aaid-*`）由 `src/client/inherit-selection.ts` 挂载，写入走共享模型目录 `ctx.modelDirectories.directoryFor(id).select(...)`，记忆存 `localStorage['all-agents-in-dsh:last-selection']`（ADR-011） | `composer.inherit-agent` | `必测(v0.1.0)` |

### 2.4 消息与流式渲染类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.2.1 发送文本 | 输入框 Enter，乐观插入 pending 气泡（`protocol/messages.ts:1506-1514`、`:1681`，`app/composer/actions.ts:214-310`） | 原生 composer → `LlmAdapter.stream()`（ADR-003/005，`D:src/host/adapter.ts:163-171`） | `agent.stream--*` + `assert.stream-marker` | `必测(v0.1.0)` |
| C.2.2 流式文本 | 增量逐字浮现（`protocol/agent-types.ts:477-534`，`app/hooks/use-revealed-text.ts`） | `text-delta` 块（`D:src/host/turns.ts:376-379`）→ 原生流式 markdown；徽标 `data-aad-status="running"` | `agent.stream--*` + `assert.badge-status` | `必测(v0.1.0)` |
| C.2.3 用户消息气泡 | 气泡文本/折叠/图片（`protocol/agent-types.ts:456-462`，`app/components/message.tsx:450`） | 原生 user chat node（`conversation.chat.node` key=`user`，`DSH:dsh-client-ui-chat/src/client/chat/register-node-renderers.ts:42`） | `agent.stream--*` + `assert.stream-marker` | `必测(v0.1.0)` |
| C.2.4 助手消息 Markdown | 标题/列表/表格/代码高亮 + 复制（`protocol/agent-types.ts:463`，`app/components/message.tsx:1093`） | 原生 assistant step + markdown 渲染（`conversation.chat.node`，`DSH:…register-node-renderers.ts:57-89`） | `agent.stream--*` + `assert.stream-marker` | `必测(v0.1.0)` |
| C.2.5 思考过程 | 默认折叠的 thought 行（`protocol/agent-types.ts:464`、`:202`，`app/agent-stream/view.tsx:809`） | `reasoning-delta`（`D:src/host/turns.ts:364-379`）→ 原生 reasoning 折叠行（`conversation.chat.reasoning.content` / `.body`，`DSH:…register-node-renderers.ts:33-38`） | `agent.stream--*` + `assert.reasoning` | `必测(v0.1.0)` |
| C.2.6 轮次折叠/摘要行 | 摘要行「Worked for … edited 3 files …」（`app/agent-stream/turn-collapse/summary-line.tsx:13`，`app/tool-calls/detail-level/overview/model.ts:9-23`） | DSH 原生 turn-process 折叠语义不同；不做 Paseo 摘要行 | — | `延后(v0.2+)` |
| C.2.7 轮次页脚（耗时/指标/复制/fork） | 页脚 + 指标 hover card + Copy turn + Fork（`app/components/message.tsx:676`、`:916`，`app/components/turn-metrics.tsx:32`） | 原生回合尾（用量/复制）随原生 chat 免费获得；指标行与 fork 分别延后到 C.7.3 / C.6.8 | `assert.usage`（仅用量） | `延后(v0.2+)` |
| C.2.8 中断当前轮次 | Stop/Interrupt，`turn_canceled` 结束轮次（`protocol/messages.ts:2231-2235`，`protocol/agent-types.ts:508`） | composer Stop → `options.signal` → 关闭当前块 → daemon `cancel` → **抛出** abort（`D:src/host/turns.ts` 的 `throwAbort`，ADR-005）：优雅 `aborted` 收尾会让 DSH 记一条空 attempt，用户已看到的文字消失 | `agent.interrupt--*` + `assert.interrupt` | `必测(v0.1.0)` |
| C.2.9 Steer（运行中插入指令） | 运行中发送并并入当前轮（`protocol/messages.ts:1490-1491`，`server/agent/agent-sdk-types.ts:868`） | 未实现；DSH 侧无「并入当前轮」语义 | — | `延后(v0.2+)` |
| C.2.10 排队消息 | 输入框上方队列轨道（`protocol/messages.ts:2314-2378`） | 未实现（DSH 没有队列轨道） | — | `延后(v0.2+)` |
| C.2.11 编辑/撤回队列行 | 队列行 Edit/Cancel（`protocol/messages.ts:2365-2371`） | 未实现 | — | `延后(v0.2+)` |
| C.2.12 向上翻历史 | 滚到顶加载更早 timeline 页（`protocol/messages.ts:2264-2279`、`:2392`） | DSH 会话日志即权威历史，原生滚动/分页；重连后行数与顺序不变 | `assert.history-stable`（重开会话后） | `断言验证` |
| C.2.13 时间线同步状态 | 「Couldn't refresh agent history. Retrying…」细条（`protocol/messages.ts:2394-2401`，`app/timeline/sync-status.tsx`） | 插件 SSE 投影（`/aaid/events`，`D:src/host/service.ts:44-45`、`:373-402`）+ 连接类 notice 行（`D:src/host/sink.ts:124-131`） | `agent.error--*` + `assert.sse-reconnect` | `截图验证` |
| C.2.14 发送去重 | 断线重连按 `clientMessageId` 去重（`protocol/messages.ts:1510`、`:4302`） | DSH 会话日志的消息身份 + 适配器游标，不重复转发（`D:src/host/turns.ts:824-843`） | `assert.no-double-send` | `断言验证` |

### 2.5 工具调用与内容类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.3.1 工具卡片（单条） | 图标+名字+摘要，running shimmer / failed 红字（`protocol/agent-types.ts:364-401`，`app/components/message.tsx:2064`） | 合成工具名 `aaid_*`（`D:src/shared/tools.ts:19-33`）+ 原生 `tool/call`/`tool/result` 事件（ADR-004）；keyed `conversation.chat.node` 渲染器 | `agent.tools--*` + `assert.tool-cards` | `必测(v0.1.0)` |
| C.3.2 工具卡片（分组汇总） | 连续调用合并 + 计数行（`app/tool-calls/detail-level/grouping.ts:6-35`，`overview/model.ts:9-64`） | DSH 原生分组语义不同；不做 Paseo 计数行 | — | `延后(v0.2+)` |
| C.3.3 shell / 命令 | 命令 + 终端风格输出（`protocol/agent-types.ts:265-272`，`app/tool-call-details.tsx:169`） | `aaid_shell`（`D:src/shared/tools.ts:51-57`）→ 原生工具卡 `[data-aad-tool="shell"]` | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.4 read / 读文件 | 路径 + 带行号内容（`protocol/agent-types.ts:273-279`，`app/tool-call-details.tsx:466-525`） | `aaid_read`（`D:src/shared/tools.ts:60-66`） | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.5 edit / 改文件 | 统一 diff 红绿行（`protocol/agent-types.ts:280-286`，`app/tool-call-details.tsx:153`） | `aaid_edit`（`D:src/shared/tools.ts:69-75`）→ 原生 diff 渲染 | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.6 write / 写文件 | 路径 + 写入全文（`protocol/agent-types.ts:287-291`） | `aaid_write`（`D:src/shared/tools.ts:78-82`） | `agent.tools--*`（同图含 write 与 edit） | `截图验证` |
| C.3.7 search / 搜索 | grep 命中/文件列表/网页结果（`protocol/agent-types.ts:292-309`，`app/tool-call-details.tsx:315`） | `aaid_search`（`D:src/shared/tools.ts:92-101`） | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.8 fetch / 抓网页 | URL + 状态码 + 字节数 + 正文（`protocol/agent-types.ts:310-319`，`app/tool-call-details.tsx:269`） | `aaid_fetch`（`D:src/shared/tools.ts:104-111`） | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.9 worktree_setup | 分支名 + 逐步命令日志（`protocol/agent-types.ts:320-335`） | 插件不创建 worktree（ADR-009），无该 detail | — | `不做(设计决定)` |
| C.3.10 sub_agent | 子代理类型 + 子会话入口（`protocol/agent-types.ts:336-347`，`app/subagents/`） | `aaid_task` 已定义（`D:src/shared/tools.ts:114-120`），v0.1.0 不渲染子会话入口 | — | `延后(v0.2+)` |
| C.3.11 plain_text | 自定义 label + 正文（`protocol/agent-types.ts:348-353`，`app/tool-call-details.tsx:510-514`） | `aaid_tool` 通用卡承载 plain_text/未知 detail（`D:src/shared/tools.ts:123-130`，`D:src/host/translate.ts:249-253`） | `assert.generic-card` | `断言验证` |
| C.3.12 plan detail（工具级计划） | 计划卡 Markdown（`protocol/agent-types.ts:354-357`，`app/components/plan-card.tsx:26`） | 计划快照 → `plugin:all-agents-in-dsh/plan` 记录（`D:src/shared/events.ts:27-28`、`:80-86`；`D:src/host/translate.ts:188-195`、`:255-270`；ADR-007） | `agent.tools--*` + `assert.plan-row` | `截图验证` |
| C.3.13 unknown + Paseo 工具目录 | Paseo 自有工具的结构化字段表（`protocol/agent-types.ts:358-361`，`protocol/paseo-tool-presentation/catalog.ts`） | 不适用：Paseo 自有工具目录不搬（ADR-009）；未知 detail 走 `aaid_tool`（见 C.3.11） | — | `不做(设计决定)` |
| C.3.14 MCP 工具命名 | `server.tool` 命名（`protocol/agent-types.ts:604-607`，`protocol/tool-call-display.ts:152-158`） | 不向外部 agent 注入 MCP（ADR-009），无 MCP 工具名可渲染 | — | `不做(设计决定)` |
| C.3.15 todo / 任务清单卡片 | 「Tasks 2/5」逐项状态（`protocol/agent-types.ts:439-445`、`:466`，`app/components/message.tsx:1615`） | `todo` 条目 → 计划快照行（`D:src/host/translate.ts:255-270`，ADR-007）；原生排版，非 Paseo 像素复刻 | `agent.tools--*` + `assert.plan-row` | `截图验证` |
| C.3.16 工具错误 | 失败卡红字 Error 段（`protocol/agent-types.ts:387-390`，`app/tool-call-details.tsx:526`） | 合成结果 `isError`（`D:src/host/translate.ts:249-253`）→ 原生失败卡 + `[data-aad-tool="<kind>"][data-aad-tool-status="failed"]` | `assert.tool-error` | `断言验证` |
| C.3.17 工具细节未到达时的占位 | 骨架屏 / 「No additional details」（`app/tool-call-details.tsx:550`） | 原生运行态骨架 + `[data-aad-tool="<kind>"][data-aad-tool-status="running"]` | `assert.tool-cards`（运行态） | `断言验证` |
| C.3.18 TODO 清单坞（原生投影） | `todo` 条目逐项状态、「Tasks 2/5」进度摘要（`protocol/agent-types.ts:439-445`、`app/components/message.tsx:1615`） | **v0.2.0**：agent 的 todo 快照写成 DSH 自己的 `todo/write` 会话事件（`D:src/host/native-events.ts:67`，`D:src/host/session-structures.ts:67-98`），呈现面是 DSH 原生坞（输入区的 `conversation.input.dock` → `DSH:dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70-101`：`[data-testid="todo-panel"]`、`button[aria-expanded]`、`li[data-status]`），不是插件自画的行。桥接必须在每个 `turn/start` 重新写入一次清单，因为 DSH 会在那里清空 `todos` 投影，而外部 agent 的计划其实是它自己进程里的状态。行文本来自计划条目；ACP 线上只有 `completed` / 未完成两态，因此 `in_progress` 由真正上报状态的厂商（Codex）证明，而不是夹具 | `agent.todo--echo` + `assert.todo-dock` | `必测(v0.2.0)` |

### 2.6 权限与审批类

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.4.1 工具权限卡 | 时间线顶部的独立卡片（`protocol/agent-types.ts:552-566`，`protocol/messages.ts:667`，`app/agent-stream/view.tsx:1556`） | `ctx.userQuestions.ask({ intent:{kind:'approval',approve,reject[,always]} })`（`D:src/host/permissions.ts:71-75`、`:112-137`，ADR-006）→ DSH 原生**提问卡**（`dsh-client-ui-user-questions` 注入 `conversation.composer`，根节点 `[data-question-key]`；标题来自问题文本，按钮标签来自 `intent.approve`/`intent.reject`）。审批 slot `conversation.approval.card` 属于 DSH 自己的工具审批链（`dsh-client-ui-approval`），本插件不产生那些事件，按 ADR-006 刻意不用 | `agent.permission--*` + `assert.approval-card` | `必测(v0.1.0)` |
| C.4.2 通用两按钮（Deny/Accept） | 两按钮，Accept 主色 / Deny danger（`protocol/agent-types.ts:544-550`，`app/agent-stream/view.tsx:1586-1605`） | 原生提问卡的两个选项按钮（标签即 `intent.approve` / `intent.reject`）；`normaliseActions` 保证至少一 allow 一 deny（`D:src/host/permissions.ts:91-107`） | `agent.permission--*` + `assert.approval-card` | `必测(v0.1.0)` |
| C.4.3 provider 选项按钮（含 Always allow） | 每个 provider 选项一个按钮（`protocol/agent-types.ts:544-550`，`server/agent/providers/acp-agent.ts:4938-4942`） | provider actions 映射为原生提问卡的选项与 `intent.always`（`D:src/host/permissions.ts:112-137`）；按钮形态是 DSH 原生提问卡选项，不逐像素复刻 | — | `延后(v0.2+)` |
| C.4.4 计划审批 | Plan 卡 + Reject/Implement（`protocol/agent-types.ts:540`、`:544-550`，`app/components/plan-card.tsx:26`） | AAID preset 不挂 plan-mode，无计划审批入口 | — | `延后(v0.2+)` |
| C.4.5 提问表单（Agent 反问） | 单选/多选 + Other 表单（`protocol/agent-types.ts:557`，`app/components/question-form-card.tsx:334`） | 只桥接 approval 类提问（ADR-006）；question 类未桥接 | — | `延后(v0.2+)` |
| C.4.6 模式切换请求 | 同卡片位，按钮为模式选项（`protocol/agent-types.ts:540`，`server/agent/providers/acp-agent.ts:4919`） | 未桥接 `kind:"mode"` | — | `延后(v0.2+)` |
| C.4.7 一次性 vs 始终 | provider 给三个按钮 + 持久化语义（`protocol/agent-types.ts:544-550`） | `always` 标签映射进 approval intent（`D:src/host/permissions.ts:118-121`、`:128-136`），作为提问卡的第三个选项呈现 | `assert.approval-card`（P2 文案核对 always 选项） | `断言验证` |
| C.4.8 权限 responder API | 提交后 spinner→卡片消失（`protocol/messages.ts:646-666`，`server/agent/permission-response.ts:31-38`） | `decisionFrom`（`D:src/host/permissions.ts:246-262`）把选中标签映射回 action id，再 `link.respondToPermission`（`D:src/host/turns.ts:741`）→ 卡消失、轮次继续 | `assert.approval-resolved` | `断言验证` |
| C.4.9 无人值守自动拒绝 | Hub/子代理场景自动改写并拒绝（`server/agent/unattended-permission-policy.ts:19-51`） | DSH 没有无人值守 Hub；不复制该策略，且 ADR-006 不混用 DSH approval 语义 | — | `不做(设计决定)` |
| C.4.10 「始终允许」协议位（UI 未接入） | `suggestions`/`updatedPermissions`，app 侧无消费（`protocol/agent-types.ts:563`、`:572-574`） | Paseo 自己的 UI 都不消费，无需复现 | — | `不做(设计决定)` |

### 2.7 控制面（模型 / 模式 / 思考档 / 队列）

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.5.1 切换模型 | 输入框下方模型名切换（`protocol/messages.ts:2431-2437`，`protocol/agent-types.ts:494`） | 原生模型选择器改 `options.model`，下一步 `reconcile()`（`D:src/host/turns.ts:856-890`） | `assert.model-switch` | `断言验证` |
| C.5.2 切换模式（approval mode） | 盾牌图标切 mode（`protocol/messages.ts:2410-2416`，`protocol/agent-types.ts:488-493`） | Host 有 `setMode` action（`D:src/host/service.ts:245-253`），但本版无 UI 入口、不纳入验收 | — | `延后(v0.2+)` |
| C.5.3 切换思考档 | 模型名旁 thinking 控件（`protocol/messages.ts:2452-2458`，`protocol/agent-types.ts:495-499`） | `reconcile()` 可 `setThinking`（`D:src/host/turns.ts:880-890`），本版无 UI 入口 | — | `延后(v0.2+)` |
| C.5.4 provider 自定义 composer 控件 | toggle/select 写回 options（`protocol/agent-types.ts:180-193`，`app/composer/agent-controls/control-items.tsx:20-70`） | 不做 Paseo 式 composer 控件，agent+model 全由原生模型选择器承载（ADR-008） | — | `不做(设计决定)` |
| C.5.5 中途切换 agent（同对话换 provider） | handoff「Switched from Claude to Codex」（`protocol/messages.ts:2538-2556`，`protocol/agent-types.ts:420-437`） | 不做 handoff；换 agent = 新会话（`dashboard.sidebar-agent--all` 证明跨 agent 可用） | — | `延后(v0.2+)` |
| C.5.6 重新加载会话（refresh） | 重拉 agent 快照（`protocol/messages.ts:2225-2229`） | 页面重载 + `/aaid/session` 投影重放（`D:src/host/service.ts:357-366`） | `assert.reload` | `断言验证` |
| C.5.7 回退（rewind） | Rewind conversation/files（`protocol/messages.ts:2519-2526`，`protocol/agent-types.ts:204-206`） | 未实现；DSH 会话日志不可截断 | — | `延后(v0.2+)` |
| C.5.8 停止某条后台工作 | 后台任务行 Stop（`protocol/messages.ts:2306-2312`） | 不展示后台任务（见 C.8.13） | — | `延后(v0.2+)` |
| C.5.9 配置批量应用 | `agent.config.apply`（`protocol/messages.ts:2495-2500`） | 无界面；插件配置走 profile patch + 设置页 | — | `不做(设计决定)` |
| C.5.10 无人值守模式（unattended） | 选 `isUnattended` mode（`protocol/agent-types.ts:86`，`protocol/provider-manifest.ts:336-345`） | `Config.defaultModes` 可指定 unattended mode（`D:src/host/config.ts:44-47`），本版无选择器、不验收 | — | `延后(v0.2+)` |

### 2.8 会话生命周期

| 能力 ID | Paseo 行为（证据 file:line） | DSH 原生承载（slot/组件/事件 + 依据） | 验收方式（截图 id / 断言 id） | 状态 |
| --- | --- | --- | --- | --- |
| C.6.1 打开旧会话 = 恢复 | 缓存→「Loading agent history」→时间线（`protocol/agent-types.ts:209-215`，`protocol/messages.ts:2203-2208`，`docs/agent-lifecycle.md:36-41`） | DSH 会话日志恢复 + `bindings` 记录 `paseoAgentId` → `attachAgent`（`D:src/host/turns.ts:895-912`，`D:src/host/sink.ts:80-92`） | `assert.resume` | `必测(v0.1.0)` |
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
| C.7.5 轮次失败提示 | 时间线红色 notification + 状态转 error（`protocol/agent-types.ts:500-507`，`server/agent/agent-manager.ts:7391-7427`，`app/agent-stream/view.tsx:966`） | `turn_failed` → `finish{kind:'error'}`（`D:src/host/turns.ts:426-430`）+ `failWith()` 写一条 `level:"error"` 的 notice（`D:src/host/turns.ts:349-355`；agent 打不开 `:314`、发送失败 `:336`、agent 自身失败 `:453`、重连失败 `:864`）→ 插件 error notice 行 + 徽标 `data-aad-status="error"`；原生 turn-error 行（`DSH:…register-node-renderers.ts:83`）为补充证据 | `agent.error--*` + `assert.error-state` | `必测(v0.1.0)` |
| C.7.6 上一轮错误残留 | 快照 `lastError` → host 错误条（`protocol/messages.ts:1077`） | `AaidSessionView.error` + `status:"error"`（`D:src/shared/api.ts:107-110`） | `assert.last-error` | `断言验证` |
| C.7.7 重试 | **Paseo 没有重试按钮**（`app/` 无入口） | 无需复现；DSH composer 重发即可 | — | `不做(设计决定)` |
| C.7.8 Provider 诊断 | provider 行诊断文本（`protocol/messages.ts:2156-2160`，`server/agent/agent-sdk-types.ts:1103`） | 设置页 `diagnostics` 环形缓冲（`D:src/shared/api.ts:86-87`，`D:src/host/log.ts`） | `assert.diagnostics` | `断言验证` |
| C.7.9 Provider 安装/更新状态 | 未安装/需更新 + 一键安装（`protocol/messages.ts:2162-2187`） | CLI 安装由 Paseo daemon 拥有；插件只显示 `status`/`error`（`D:src/shared/api.ts:46-62`） | — | `延后(v0.2+)` |
| C.7.10 Provider notice（toast） | 切 mode/model 后 toast，三级（`protocol/agent-types.ts:17-20`，`protocol/messages.ts:2419-2425`） | 插件自有 notice 行（`D:src/shared/events.ts:30-31`、`:88-94`；`D:src/host/turns.ts:570-590`、`:660-674`；ADR-007） | `assert.notice-row` | `断言验证` |
| C.7.11 注意力通知 | 侧栏红点 + 系统推送（`protocol/agent-types.ts:529-534`） | 推送类能力由 DSH 宿主侧负责，本版不实现 | — | `延后(v0.2+)` |
| C.7.12 通知偏好 | 设置 → Notifications 开关（`app/components/settings/notifications-section.tsx:120`） | 未实现 | — | `延后(v0.2+)` |
| C.7.13 活动日志 | 事件流记录（`protocol/messages.ts:3831`） | 设置页 `diagnostics` 环形缓冲即等价物（`D:src/shared/api.ts:86-87`） | `assert.diagnostics` | `断言验证` |
| C.7.14 单轮 token 用量（来自 agent 自己的账） | 一轮消耗的 token，含缓存/非缓存拆分（`protocol/agent-types.ts:245-249`、`:485`） | **v0.2.0**：ACP 提示响应的 `usage`（`inputTokens` / `outputTokens` / `cachedReadTokens`）进入适配器 `usage` 事件（`D:src/host/turns.ts:605`、`:1060`），由插件在轮尾自己画的单轮行呈现（`D:src/client/turn/turn-metrics.tsx:112`——`[data-aaid-metrics]`、`data-tone`，数字来自 `AaidUsageView`）。DSH 原生脚注（`[data-turn-usage-details]`）可能携带同样的数字，只作补充证据：这张截图判的是插件自己的行。夹具故意上报 1 000 以下的计数，因为该行会把千位压缩，压缩过的数字无法与 agent 的计数比较（`D:src/client/turn/turn-metrics.tsx:63-69`） | `agent.usage--echo` + `assert.turn-usage` | `必测(v0.2.0)` |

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
| C.8.14 Agent 状态点（bucket） | 颜色点 needs_input/running/waiting/done（`protocol/agent-lifecycle.ts:1-8`，`protocol/agent-state-bucket.ts:77-95`，`app/components/agent-status-dot.tsx:12-55`） | 会话头徽标 `[data-aad-badge]`（`data-aad-agent` / `data-aad-model` / `data-aad-status`，位于 `conversation.session.header`）+ 侧栏徽标 | `session.header-agent--all`、`dashboard.sidebar-agent--all`、`settings.enable-agent--all` + `assert.selection`、`assert.badge-status` | `必测(v0.1.0)` |
| C.7.15 输入区里的 agent 模型（模型座） | provider 模型下拉，给出 agent 自己的模型清单，替换 DSH 自带的模型列表（`app/components/model-select.tsx`） | **v0.2.0**：一个「座」注册进 `conversation.input.model`，对每个会话都生效并分叉：AAID 会话拿 agent 目录（`D:src/client/seats/model-seat.tsx:218`——`[data-aaid-model-seat]` 携带已提交的模型 id；根面板行 `D:src/client/seats/model-menu.tsx:326` `[data-aaid-model-agent]`；模型行 `:444` `[data-aaid-model-row="<kind>|<modelId>"]`），原生会话拿等价的原生座（`model-seat.tsx:219`——`[data-aaid-native-seat]`），这样一个单槽位也保留 DSH 自己的行为。agent 面板同时就是 agent 选择器，因此「那一行在」正是「不必新开会话即可切换 agent」的证据 | `agent.model-seat--echo` + `assert.model-seat` | `必测(v0.2.0)` |
| C.7.16 输入区里的 agent 模式（模式座） | agent 的权限/模式预设，可从输入区切换（`app/components/permission-select.tsx`） | **v0.2.0**：模式座替换 `conversation.input.permission`，列出 agent 通过 ACP 公布的模式（`session/new` → `modes`，`session/update` → `current_mode_update`），选中的结果写回 `session/set_mode`（`D:src/client/seats/mode-seat.tsx:339` 芯片 `[data-aaid-mode-seat]` 携带当前模式 id，`:259`/`:285` 行 `[data-aaid-mode-row="<modeId>"]`）。往返从两端一起证明：芯片必须读到刚选的 id，**且** agent 在下一轮必须自报该模式 | `agent.mode-seat--echo` + `assert.mode-seat` | `必测(v0.2.0)` |
| C.7.17 消息队列（立即发送 / 引导 / 撤回） | agent 忙时发出的提示进入队列、可见、可重排或撤回（`app/components/message-input.tsx` 的队列条） | **v0.2.0**：daemon 的队列投影进插件自己在输入区上方的轨道（`D:src/client/turn/queue-track.tsx:162` `[data-aaid-queue]`，行 `li`，逐行动作「立即发送 / 引导 / 撤回」在 `:101-133`，另有 held 标记与折叠按钮 `:179`）。轨道只在队列非空时存在，所以截图驱动一个保持打开的轮（夹具 `slow`）再发第二条提示 | `agent.queue--echo` + `assert.queue-withdraw` | `必测(v0.2.0)` |
| C.7.18 从某一轮回溯 / 分叉 | 回溯到更早的轮，或把上下文分叉进新会话（`app/components/chat-message.tsx` / `useSessionHandlers`） | **v0.2.0**：轮尾为最后一轮画出动作（`D:src/client/turn/rewind-fork.tsx:143` `[data-aaid-rewind]`），回溯选择器打开菜单；daemon 无法提供回溯时，控件以**带原因**的惰性形态呈现（`data-unavailable` + `aria-describedby`），而不是一个死按钮。分叉会打开派生会话，因此截图只断言轮尾「在」且某个动作能打开菜单，不做跳转 | `agent.rewind--echo` + `assert.rewind-tail` | `必测(v0.2.0)` |
| C.8.15 运行中动效 | 呼吸环 + 工具卡 shimmer（`app/components/agent-status-dot.tsx`） | DSH 原生 shimmer/流式动画承担；只断言状态流转，不做像素级动画验收 | `assert.badge-status` | `断言验证` |
| C.8.16 厂商斜杠命令进入 `/` 菜单 | provider 命令下拉，条目来自 agent（`protocol/messages.ts:7741-7751`，`server/agent/agent-sdk-types.ts:618-630`） | **v0.2.0**：ACP `available_commands_update` 进入客户端读模型，并有**两条**入口，都是本插件的：`/` 触发器给自带菜单加一组（`D:src/client/intake/source.ts`——行由 `DSH:dsh-client-ui-commands/src/client/PopupSelectView.tsx:187` 的 `role="listbox"`、`:139-141` 的 `role="option"` 渲染），`+` 入口打开本包自己的可搜索面板（`D:src/client/intake/contribution.ts` → `D:src/client/intake/panel.tsx:121` `[data-aaid-command-list="<sessionId>"]`，行 `[data-aaid-command-row][data-aaid-command-kind][data-aaid-command-name]`；`+` 菜单里本包那一行由其图标标记，`D:src/client/intake/glyphs.tsx:97` `[data-aaid-plus-agent-command]`）。ACP 只承载命令：行的 `kind` 恒为 `command`，因此**技能**行只能由带技能目录的厂商（Codex）证明 | `agent.commands--echo` + `assert.command-rows` | `必测(v0.2.0)` |
| C.8.17 附件真正送达 agent | 图片/文件药丸，随后载荷成为提示的一部分（`protocol/messages.ts:858-866`、`:1442-1450`） | **v0.2.0**：DSH 输入区的附件栏（`DSH:dsh-client-ui-attachment/.../ComposerAttachments.tsx`）把附件交给 Host；提示的内容分片必须以 ACP `image` / `resource_link` / `resource` 块到达 agent。可见证据是 **agent 自己的回执**（夹具在回答里报告每个块的 mime 与解码后的字节数），不是输入区的药丸 | `agent.attachments--echo` + `assert.attachment-received` | `必测(v0.2.0)` |

### 2.11 统计（与上表逐条对账）

| 状态 | 条数 | 覆盖的能力 ID |
| --- | --- | --- |
| `必测(v0.1.0)` | 18 | C.1.2、C.1.3、C.1.4、C.1.6、C.1.10、C.1.13、C.2.1、C.2.2、C.2.3、C.2.4、C.2.5、C.2.8、C.3.1、C.4.1、C.4.2、C.6.1、C.7.5、C.8.14 |
| `截图验证` | 10 | C.1.11、C.2.13、C.3.3、C.3.4、C.3.5、C.3.6、C.3.7、C.3.8、C.3.12、C.3.15 |
| `断言验证` | 15 | C.2.12、C.2.14、C.3.11、C.3.16、C.3.17、C.4.7、C.4.8、C.5.1、C.5.6、C.7.1、C.7.6、C.7.8、C.7.10、C.7.13、C.8.15 |
| `延后(v0.2+)` | 44 | C.1.5、C.1.7、C.1.8、C.1.12、C.2.6、C.2.7、C.2.9、C.2.10、C.2.11、C.3.2、C.3.10、C.4.3、C.4.4、C.4.5、C.4.6、C.5.2、C.5.3、C.5.5、C.5.7、C.5.8、C.5.10、C.6.2、C.6.3、C.6.4、C.6.5、C.6.6、C.6.8、C.6.9、C.6.10、C.6.11、C.6.12、C.6.13、C.7.2、C.7.3、C.7.4、C.7.9、C.7.11、C.7.12、C.8.3、C.8.4、C.8.5、C.8.8、C.8.11、C.8.13 |
| `不做(设计决定)` | 22 | C.1.1、C.1.9、C.3.9、C.3.13、C.3.14、C.4.9、C.4.10、C.5.4、C.5.9、C.6.7、C.6.14、C.6.15、C.6.16、C.6.17、C.7.7、C.8.1、C.8.2、C.8.6、C.8.7、C.8.9、C.8.10、C.8.12 |
| **合计** | **109** | — |

> 对账方式：任何对能力清单的改动，必须同时改这一节的计数与 `docs/research/paseo-capabilities.md` 的条目，否则视为文档漂移（§5 缓解措施③）。

**v0.2.0 新增（本次改动）。** 下面 8 条随 v0.2.0 控制面加入，单列一处，使上面那张 v0.1.0 对账表对 v0.1.0 行集仍然成立。

| 状态 | 条数 | 覆盖的能力 ID |
| --- | --- | --- |
| `必测(v0.2.0)` | 8 | C.3.18、C.7.14、C.7.15、C.7.16、C.7.17、C.7.18、C.8.16、C.8.17 |
| **新增合计** | **8** | — |

---

## 3. 截图矩阵

### 3.1 截图清单（能力 ID 既是文件名也是文档锚点）

命名：`<capability-id>--<agent>.png`；不需要某个具体 agent 的页面级镜头用 `--all`，需要会话的页面级镜头用见证 agent `codex`（`--codex`）。文件都在 `docs/acceptance/images/`。

下表的「必需」是本文件的期望值；**运行时以 `acceptance/matrix.json` 的 `required` 为准**（§3.2 是唯一事实源）。两者冲突时以矩阵为准，并同时修本表——否则就是文档漂移。

| 截图 ID | 文件 | agent | 步骤 | 必须可见的原生元素（P0/P1/P2） | 能力 ID | 必需 |
| --- | --- | --- | --- | --- | --- | --- |
| `agent.select` | `docs/acceptance/images/agent.select--<agent>.png` | codex, claude, echo | 设置页启用该 agent → 新会话在 composer 里选中该 agent 与模型 | P0 `[data-aad-badge]` 带 `data-aad-agent="<kind>"` 与 `data-aad-model="<model id>"`；P1 `[data-slot="conversation.input.model"]`；P2 已选项文案含 agent label | C.1.2、C.1.3、C.1.4、C.1.13 | 全部必需 |
| `agent.stream` | `docs/acceptance/images/agent.stream--<agent>.png` | codex, claude, echo | 新会话 → `Reply with exactly: AAID_STREAM_OK. Do not use tools.` → 等徽标回到 `idle` | P1 用户行 + 助手行在 `[data-slot="conversation.chat.flow"]` 内；P0 徽标 `data-aad-status` 曾为 `running`、截图时是 `idle`；P2 文本含 `AAID_STREAM_OK` 且 markdown 正常渲染 | C.2.1、C.2.2、C.2.3、C.2.4、C.2.5 | 全部必需 |
| `agent.tools` | `docs/acceptance/images/agent.tools--<agent>.png` | codex, claude, echo | 发一条提示词让 agent 跑命令/读写文件；只有矩阵给了该 agent `planTool` 时才要求计划行（本集成里 claude、codex 都没暴露计划工具，见矩阵 `planTool`，因此只有 echo 夹具被要求出计划；夹具固定为 2 步计划 + `git status --short`） | P0 至少一张**可见**的 `[data-aad-tool="<kind>"][data-aad-tool-status="completed"]`（`kind` ∈ shell/read/edit/write/search/fetch）；当矩阵给该 agent 指定 `planTool` 时还要 `[data-aad-plan]`（否则 `meta.plan` 记为 `not offered by <agent>`）；P1 `[data-slot="conversation.chat.flow"]`；P2 计划条目文案与工具摘要 | C.3.1、C.3.3、C.3.4、C.3.5、C.3.6、C.3.7、C.3.8、C.3.12、C.3.15 | 全部必需 |
| `agent.permission` | `docs/acceptance/images/agent.permission--<agent>.png` | codex, claude, echo | 在 `ask` 权限档下让 agent 写文件 → **停在待决定**（codex 让它写到**工作区之外**——在 `workspace-write` + `on-request` 下这正是 Codex 会发起升级审批的动作；claude 在工作区内写文件，其默认权限档仍会询问；echo 用 `write notes.txt please`），拍完照后由驱动器点 Deny | P0 页面出现一张**原生待决定卡**：预期是 DSH 的提问卡 `[data-question-key]`（`dsh-client-ui-user-questions`，本插件走这条），也接受 `[data-slot="conversation.approval.card"]`（DSH 自己的工具审批链，若将来 DSH 改走那里）；approve/reject 按钮可点、标签来自本次请求的 actions；`[data-slot="conversation.composer"]` 被该卡接管；**不出现** `data-aad-approval`（插件不自绘，见 §3.3）；驱动器必须把本次实际拍到的面记进 meta 的 `surface` 字段，这也是证据的一部分 | C.4.1、C.4.2、C.4.8 | 全部必需 |
| `agent.interrupt` | `docs/acceptance/images/agent.interrupt--<agent>.png` | codex, claude, echo | `Count from 1 to 500, one number per line, slowly.` → 输出仍在增长时点 Stop（夹具把回显作为一个 chunk 发出，靠 `AAID_ECHO_DELAY_MS` 留出的窗口捕捉运行态） | P0 点停后 `[data-aad-badge]` 的 `data-aad-status="idle"`；P2 已生成内容保留——assistant **文本或推理**皆可（厂商可能把回答流成推理块）+ 原生 stopped 标记（`已停止`）；无 spinner | C.2.8、C.8.14、C.8.15 | 全部必需 |
| `agent.error` | `docs/acceptance/images/agent.error--<agent>.png` | codex, claude, echo | `paseo daemon stop --force` 之后发一条消息（该镜头必须最后拍） | P0 `[data-aad-badge]` 的 `data-aad-status="error"` **且** `[data-aad-notice][data-aad-notice-level="error"]`（agent 打不开、发送失败、`turn_failed` 三类失败都会落这条 notice，见 §3.4 `assert.error-state`）；P1 `[data-slot="conversation.chat.flow"]` 内的原生 turn-error 行（补充证据）；P2 composer 仍可输入 | C.7.5、C.7.6、C.2.13 | 全部必需 |
| `settings.enable-agent` | `docs/acceptance/images/settings.enable-agent--all.png` | 页面级 | 插件 → 本插件行 → 配置页（agent 列表展开） | P0 `[data-aad-settings]`、每个 agent 的 `[data-aad-agent-toggle="<kind>"]`、`[data-aad-connection][data-aad-connected="true"]`；P1 `[data-slot="plugins.tab"]`（插件页签，见 §3.3 注）；P2 每个 agent 行显示 label/状态/默认档位，插件版本 `0.1.0` | C.1.3、C.1.6、C.7.8、C.7.9、C.8.14 | 必需 |
| `session.header-agent` | `docs/acceptance/images/session.header-agent--codex.png` | 页面级（见证 codex） | 打开一个 codex 会话 | P0 `[data-aad-badge]` 带 `data-aad-agent="codex"` 与 `data-aad-model`；P1 `[data-slot="conversation.session.header"]`；P2 文本含 agent label | C.1.3、C.1.6、C.8.14 | 必需 |
| `composer.agent-model` | `docs/acceptance/images/composer.agent-model--codex.png` | 页面级（见证 codex） | 展开 composer 的 agent/模型选择器 | P1 `[data-slot="conversation.input.model"]` 展开；P2 listbox 同时含 agent 与 `DeepSeek-V4.1-Flash` | C.1.3、C.1.4 | 必需 |
| `composer.inherit-agent` | `docs/acceptance/images/composer.inherit-agent--all.png` | 页面级（见证 codex） | 在第一个 AAID 会话里启用该 agent 并发出一轮，然后新开一个**空白** AAID 会话 | P0 第二个会话的 composer 已经选中第一个会话用过的那个 agent 路由（第一个 step 跑过后看 `[data-aad-badge]` 的 `data-aad-agent`，或看 composer 模型 chip 的同一 model id），**全程没有打开选择器**；P1 模型选择器仍然列出全部 agent（继承只是默认值，不是锁定）；P2 `localStorage['all-agents-in-dsh:last-selection']` 里是插件写入的那一对 | C.1.3、C.1.4、C.1.7 | 必需 |
| `dashboard.sidebar-agent` | `docs/acceptance/images/dashboard.sidebar-agent--all.png` | 页面级 | 侧栏同时存在两个不同 agent 的会话 | P0 每个会话行内的 `[data-aad-badge]`（`data-aad-agent` 分别为 codex / claude）；P2 两个标题不同 | C.1.3、C.8.14 | 必需 |
| `install.card` | `docs/acceptance/images/install.card--all.png` | 页面级 | 在插件市场/插件详情页找到本插件 | P1 插件卡容器；P2 标题是本插件名、版本 `0.1.0`、图标加载成功 | C.1.11 | 可选 |
| `agent.todo` | `docs/acceptance/images/agent.todo--echo.png` | echo | `show the todo list` → 夹具把同一份三行计划发两遍（第 1 行先 in_progress、随后 completed）→ 再发一条普通提示 | P2 原生坞 `[data-testid="todo-panel"]` 存在且已展开（`button[aria-expanded="true"]`），`li[data-status]` 是 agent 的三行且状态为 `completed,pending,pending`（这是**第二份**快照：投影若冻结在第一份会读成 `pending,pending,pending`），并且第二条提示的 `turn/start` 之后坞里仍是同样三行。**不断言 `in_progress`**——Paseo 的 ACP 适配器把 ACP 计划条目压成 `{text, completed}`（`ref/paseo:packages/server/src/server/agent/providers/acp-agent.ts:4601-4611`），任何 ACP agent 都产不出中间态；只有真正上报状态的厂商（Codex 的计划工具）能拍 | C.3.15、C.3.18 | 必需 |
| `agent.usage` | `docs/acceptance/images/agent.usage--echo.png` | echo | `report usage` → 等徽标回 `idle` → 展开已结束的轮 | P0 轮尾的 `[data-aaid-metrics]` 行显示夹具自己的计数（input `800`、cached `400`、output `37`）且带 `data-tone`；这一行才是契约，DSH 原生脚注的合计（`1237`）只作补充证据记录。夹具的计数都压在 1 000 以下，因为该行会压缩千位，而「有个数字」证明不了 agent 的账到了 | C.7.1、C.7.3、C.7.14 | 必需 |
| `agent.commands` | `docs/acceptance/images/agent.commands--echo.png` | echo | `show me your commands` → 等回合结束 → 点输入区的 `+` → 点本插件那一行 → 打开 agent 命令面板 | P0 `[data-aaid-command-list="<sessionId>"]` 列出 agent 广播的全部命令（`data-aaid-command-name` = `review`、`test`、`skill:release-notes`），每行的 `data-aaid-command-kind` 都是 `command`（ACP 没有技能标志，所以是**名字**证明这行属于 agent），且 `+` 菜单里带本贡献的图标（`[data-aaid-plus-agent-command]`）。`/` 菜单在同一次运行里也断言（按文本读 `role="option"` 行）并记录，但不作必需：它是同一份目录的第二种视图 | C.8.8、C.8.11、C.8.16 | 必需 |
| `agent.attachments` | `docs/acceptance/images/agent.attachments--echo.png` | echo | 通过输入区的文件输入挂上 1×1 PNG → `look at this attachment` → 等 `idle` | P2 agent 的回答里含 `saw image image/png <bytes> bytes`（字节数等于驱动器上传的那张图），并含 `attachments: 1 received`；文件输入是 `[data-composer-card] input[type="file"]` | C.8.4、C.8.5、C.8.17 | 必需 |
| `agent.model-seat` | `docs/acceptance/images/agent.model-seat--echo.png` | echo | 已备好的会话（模型提交后就地读座）→ 打开模型座菜单 → 钻进本会话的 agent | P0 `conversation.input.model` 里的 `[data-aaid-model-seat]` 等于已提交的模型 id；打开的菜单列出全部已启用 agent（`[data-aaid-model-agent]`——这正是「该面板就是 agent 选择器」的证据）以及本 agent 的模型行（`[data-aaid-model-row="<kind>|<modelId>"]`）含已提交的那一个。原生会话改渲染 `[data-aaid-native-seat]`，同一张截图以此证明非 AAID 会话未被动过 | C.7.15、C.1.4 | 必需 |
| `agent.mode-seat` | `docs/acceptance/images/agent.mode-seat--echo.png` | echo | 打开模式座 → 选 `read-only` → 等芯片更新 → 问 `which mode are you in` | P0 `conversation.input.permission` 里的 `[data-aaid-mode-seat]` 读到刚选的模式 id，且 agent 下一句回答里说 `mode: read-only`——那是 `session/set_mode` 的 agent 侧回执，不只是换了标签的芯片。座里的行（`[data-aaid-mode-row]`）必须包含 agent 公布的模式，而静态的 DSH 权限预设列表做不到这点 | C.7.16、C.2.10 | 必需 |
| `agent.queue` | `docs/acceptance/images/agent.queue--echo.png` | echo | 发夹具的 `slow` 提示（轮保持打开）→ 轮还在跑时再发一条 → 等队列轨道出现 → 撤回 | P0 `[data-aaid-queue]` 里出现排队提示的文本，点该行的撤回动作后该行消失（动作顺序即契约：立即发送、引导、撤回——三个按钮都没有 data 钩子）。撤回后仍留着，或轨道始终不出现，都算失败 | C.7.17、C.2.9 | 必需 |
| `agent.rewind` | `docs/acceptance/images/agent.rewind--echo.png` | echo | 跑完一轮 → 展开该轮 → 点轮尾里的动作 | P0 `[data-aaid-rewind]` 挂在已结束的轮上、至少有一个按钮，且点击后能打开菜单——即控件是接通的，不只是画出来的。不点分叉：它会打开派生会话，而截图必须停留在一屏 | C.7.18、C.3.12 | 必需 |

**计数**（v0.1.0 集合）：agent 级 6 类 × 3 agent = 18；页面级 6；**合计 24 张**，其中必需 23、可选 1（`install.card--all`）。

**v0.2.0 新增**：8 张夹具专用能力，只对 `echo` 拍（矩阵里 `fixtureCapabilities` × `fixtureAgent`），图集因此变成 **32 张**。它们和其它能力一样在 A 阶段跑，并由各自的断言参与判定（这些行的 `matrix.capabilityStatus` 已是 `required`；同一文件里的 `product-gap` 机制仍保留给「面板尚未落地、但需要先取证」的未来行）。

除 PNG 外，每张图还需要 `.meta/<同名>.json`，整次运行需要 `images/index.json`；没有 meta 的图不算证据（§1 规则 5）。**图缺失、图破、meta 与实际不符，一律按该能力未验收处理——绝不用占位图代替。**

### 3.2 `acceptance/matrix.json`：唯一事实源

`acceptance/matrix.json` 是**签入仓库的唯一事实源**：哪些 agent 参与验收、每个 agent 跑哪些能力、哪些图属于必需，全部以它为准。本文件（ACCEPTANCE）与工作流都**不生成、不改写**矩阵，也不另立一套镜头清单。

```jsonc
{
  "agents": [
    { "id": "codex",  "provider": "codex",  "label": "Codex",  "planTool": null },
    { "id": "claude", "provider": "claude", "label": "Claude", "planTool": null },
    { "id": "echo",   "provider": "echo",   "label": "Echo (AAID)", "planTool": "plan" }
  ],
  "agentCapabilities": ["agent.select", "agent.stream", "agent.tools", "agent.permission", "agent.interrupt", "agent.error"],
  "pageCapabilities": ["settings.enable-agent", "session.header-agent", "composer.agent-model", "dashboard.sidebar-agent", "install.card"],
  "required": {
    "agents": ["codex", "claude", "echo"],
    "pageCapabilities": ["settings.enable-agent", "session.header-agent", "composer.agent-model", "dashboard.sidebar-agent"]
  },
  "viewport": { "width": 1440, "height": 900, "deviceScaleFactor": 2 }
}
```

- `provider` 是 Paseo `agents.providers` 的 id，**不带前缀**（`codex` / `claude` / `echo`）；DSH 侧的 provider 路由 `aaid-<kind>` 由插件自己派生（`D:src/shared/ids.ts:30-33`）。写成 `aaid-codex` 会得到 `aaid-aaid-codex` 并让 agent 选择失效。
- `agentCapabilities` × `required.agents` 是必需的 agent 级集合；`pageCapabilities` 各出一张页面级镜头；`required.pageCapabilities` 里的条目必需。
- 六个 agent 级能力对三个 agent **全部适用**：夹具已实现 `session/request_permission`（`write` / `permission` 提示词），所以矩阵不需要任何 `exclude`。若将来某个实例确实无法捕获某对能力，才在矩阵里加 `exclude: [{agent, capability, reason}]`，驱动器必须把它当「非必需」并记 `skipped`，不得伪造该图。
- **驱动器契约**（`scripts/e2e/screenshots.mjs`，由 Lead 实现）：

  ```bash
  node scripts/e2e/screenshots.mjs \
    --url "$DSH_URL" \
    --out docs/acceptance/images \
    --matrix acceptance/matrix.json \
    [--only cap1,cap2] [--keep-open]
  ```

  `--url` 必须是日志里 `dsh web: http://…/?token=…` 那一行（带 token）；`--matrix` 缺失时**大声失败**；`--only` 只收窄能力集合（必需集合随之收窄），不改变文件名规则；退出码 0 仅当本次 `required` 全部有 PNG + meta；任何输出都不得打印 token。

- **驱动器结果行**：驱动器在 stdout 末尾打印**一行** `AAID_ACCEPTANCE_RESULT {json}`，键为 `verdict`、`required`、`captured`、`missing`、`errors`、`safeUrl`。工作流只消费这一行来生成 Job Summary 与退出码，不解析 PNG、不自己数行——否则「谁判定通过」会有两个答案。

- **v0.2.0 给矩阵新增的字段**（都可选：v0.1.0 的矩阵照样加载）：
  - `fixtureAgent` + `fixtureCapabilities`：主体是**夹具能确定性回答的一条提示**、或只有备好的会话才能呈现的面（`agent.model-seat`、`agent.mode-seat`、`agent.todo`、`agent.usage`、`agent.commands`、`agent.attachments`、`agent.queue`、`agent.rewind`）。它们只对 `fixtureAgent` 必需——`agentCapabilities` 表达不了这点，因为它对每个必需 agent 都求值。夹具 agent 携带它们的提示（`promptTodo`、`promptUsage`、`promptCommands`、`promptAttachments`、`promptModeCheck`、`promptSlow`、`promptQueue`、`promptRewind`）以及判定用的命令清单（`expectedCommands`）。`promptMode` 是「真人不会手打」的动作文本（截图是点座）；真正发出去的只有 `promptModeCheck`，它是这次写入的 agent 侧回执。
  - `capabilityStatus`：逐能力 `{ "status": "required" | "product-gap", "note": "<为什么>" }`。`product-gap` 行照样会拍；它的跳过或失败进 **Pending**（Job Summary + `images/index.json` + 结果行的 `pending`），**不**参与判定，因为它要拍的面板还不存在。`note` 必填，并成为本文件里该行的证据；把该行改成 `required` 即开始判定，不用改代码。
  - 结果行因此多带一个 `pending: [{id, reason, note}]`：一次运行的缺口如果全是已声明的 `product-gap`，退出码仍是 0，而摘要会写明是哪几行 pending，而不是悄悄算通过。

- **落盘约定**：`images/index.json` 记录整次运行的 `runId`、`headSha`、`versions`、`gateway`、`viewport`，以及每张图的 `{capability, agent, file, ok, skipped, error, surface}`（`surface` 只在待决定卡类镜头上出现：本次拍到的是 `[data-question-key]` 提问卡还是 `conversation.approval.card` 替代面）；每张图旁的同名 `.meta/*.json` 记录同样的身份字段与本次实际评估过的 `assertions`。字段的最终形态由驱动器定义，本文件只要求这些**含义**可追溯：没有身份字段的图不算证据（§1 规则 5）。
- **两段式运行与合并判定**（这条是硬约束）：`agent.error` 必须在 daemon 停下之后最后拍，所以工作流调用驱动器**两次**——第一次 `--only <除 agent.error 外的全部能力>`（daemon 还活着），第二次 `--only agent.error`（`paseo daemon stop --force` 之后）。每次调用各在 stdout 打印**一行** `AAID_ACCEPTANCE_RESULT`；工作流把两行**合并成一次判定**：`missing` 与 `errors` 取并集，`required`/`captured` 相加，Job Summary 与退出码只看合并结果（任何一段缺必需图都算失败）。驱动器单次运行只对自己那次负责，不要试图在两段之间传递进程状态。
- **`--only` 收窄 required**：传入 `--only` 时，本次的必需集合就是「矩阵必需集合 ∩ `--only`」，否则第一次调用会永远因为还没拍 `agent.error` 而失败。第二次调用必须把结果**合并**进已存在的 `images/index.json` 与 `.meta/`（同 key 覆盖、新 key 追加），不能清空上一段的条目——两次运行共享同一个输出目录。

- **截图回写**：**分支运行**（`workflow_dispatch` / 分支 `push`，不含 tag 与 PR）在截图阶段成功后，把 `docs/acceptance/images/**` 提交并推回当前分支，提交信息带 `[skip ci]`，这样 `docs/ACCEPTANCE.md` 里嵌入的图在 GitHub 上能直接渲染。PR 运行与 tag 运行只上传 artifact。**没有回写就没有图**——这就是「破图 = 未验收」的机制。

### 3.3 选择器契约（P0 是本插件的，P1 是 DSH 自己的）

P0 属性是本插件浏览器半**唯一**对外承诺的钩子；缺一个，对应截图按未验收处理。P1 是 DSH 自己的 `data-slot` 包装器（`DSH:dsh-client-ui-renderer/src/client/scoped-slots.tsx:1342-1348`），P2 是 ARIA/文案兜底。

| P0 钩子 | 含义 |
| --- | --- |
| `[data-aad-badge][data-aad-agent="<agentKind>"][data-aad-model="<model id>"][data-aad-status="idle, running, error"]` | 会话头徽标：哪个 agent、哪个模型、什么状态（**只有这三个状态**） |
| `[data-aad-plan]` | 计划行（ADR-007 的插件自有行） |
| `[data-aad-notice][data-aad-notice-level="info, warning, error"]` | 通知行 |
| `[data-aad-tool="shell, read, edit, write, search, fetch, task, generic"][data-aad-tool-status="running, completed, failed, canceled"]` | 工具卡（值是合成工具种类，不带 `aaid_` 前缀） |
| `[data-aad-settings]`、`[data-aad-agent-toggle="<agentKind>"][data-aad-enabled="true, false"]`、`[data-aad-agent="<agentKind>"][data-aad-agent-status="ready, loading, error, unavailable"]`、`[data-aad-connection][data-aad-connected="true, false"]` | 设置页：页根、每 agent 开关与可驱动状态、连接状态 |

实现位置（已落地，本次核对）：徽标 `D:src/client/session-badge.tsx:82-85`；计划行 `D:src/client/plan-row.tsx:70`；通知行 `D:src/client/notice-row.tsx:69-70`；工具卡 `D:src/client/tool-views.tsx:648`（取值集合见 `:81-82`）；设置页 `D:src/client/settings.tsx:141`、`:158-159`、`:228`、`:239-240`。

**没有** `data-aad-approval`、`data-aad-state`、`data-aad-error` 这类属性：待决定面是 DSH 原生的提问卡，插件只提供 `intent` 与选项；错误态由插件 error notice 行 + 徽标 `data-aad-status="error"` 表达，原生 turn-error 行只作补充证据。流式状态一律读徽标（`running` → `idle`）。

P1（DSH 自己的，本版本已核实存在的键名，只列这些）：`conversation.view`、`conversation.chat.flow`、`conversation.composer`、`conversation.input.model`、`conversation.session.header`、`conversation.approval.card`、`conversation.approval.detail`、`plugins.tab`；以及待决定面的预期钩子 `[data-question-key]`（DSH 提问卡的根节点，见下）。

**待决定面到底是谁渲染的**（这条决定截图看什么）：`D:src/host/permissions.ts:71-75` 走的是 `ctx.userQuestions.ask`，不是 `ctx.approval`——ADR-006 说明过原因：DSH 的 approval 链回答的是沙箱策略问题，不是外部 agent 的提问。已安装的渲染器 `dsh-client-ui-user-questions` 只对 `intent.kind === 'plan-review'` 特判，其余 intent 一律渲染普通**原生提问卡**：挂进 `conversation.composer` 接管 composer，根节点 `[data-question-key]`，选项按钮的标签来自 `intent.approve` / `intent.reject`（没有 detail 文本时不带 intent，退化为普通多选项问题卡）。

`conversation.approval.card` 与子 slot `conversation.approval.detail` 确实存在（`DSH:dsh-client-ui-approval/src/client/index.ts:94-95`），但它们属于 DSH 自己的工具审批链，本插件不产生那些事件。它们是**可接受的替代面**，不是本插件的渲染目标；驱动器两个面都接受，并在 meta 的 `surface` 里记录本次拍到的是哪一个。

> 注（与给到的契约的一处实测差异）：`conversation.approval.detail` 确实存在，但它是 `conversation.approval.card` 的子 slot（`DSH:dsh-client-ui-approval/src/client/index.ts:94-95`）；`settings.plugins.tab` 在 DSH 0.2.2-rc.5 里不存在，实际的 slot key 是 `plugins.tab`（`scope: root`，`DSH:dsh-client-ui-plugin-manager/src/client/slot-contract.ts:141`）。本文件与工作流按 `plugins.tab` 写。

**v0.2.0 新增选择器**：v0.2.0 的控制面**就是本插件自己的 UI**，所以新锚点大多是它自己发出的 P0 钩子。它们单列在 `scripts/e2e/selectors.mjs` 的第二张表（`A`，与 v0.1.0 的 `P0` 并列），这样「这些座承诺了什么」一处可读；每条都带上被读取的 file:line，对应的 `NOTES` 条目说明该钩子能证明什么、不能证明什么。

| 锚点（P0，v0.2.0） | 面板 | 出处 |
| --- | --- | --- |
| `[data-aaid-model-seat]`、`[data-aaid-native-seat]` | 模型座芯片：AAID 分支上是已提交的模型 id，其它分支上是原生座（因此同一张截图也能证明非 AAID 会话未被动过） | `D:src/client/seats/model-seat.tsx:218-219` |
| `[data-aaid-model-agent]`、`[data-aaid-model-row="<kind>\|<modelId>"]`、`[data-aaid-model-row="thinking\|<level>"]` | 座的 agent 面板、模型行与思考档位——一个行属性服务三个面板 | `D:src/client/seats/model-menu.tsx:326`、`:444`、`:486` |
| `[data-aaid-mode-seat]`、`[data-aaid-mode-row="<modeId>"]` | 模式座芯片（当前模式 id）与其行（agent 公布的模式） | `D:src/client/seats/mode-seat.tsx:339`、`:259`、`:285` |
| `[data-aaid-feature]`、`[data-aaid-feature-option]` | provider 特性控件：按 agent 自己的特性 id 键控的开关标签或选择芯片，以及选择项。不公布特性的 agent 什么都不渲染——这正是 ACP 的诚实空态 | `D:src/client/seats/feature-controls.tsx:95`、`:118`、`:146` |
| `[data-aaid-command-list="<sessionId>"]`、`[data-aaid-command-row]`、`[data-aaid-command-kind]`、`[data-aaid-command-name]` | `+` 入口打开的 agent 命令面板；主体携带会话 id，截图不可能读到别的会话的清单 | `D:src/client/intake/panel.tsx:121`、`:156-158` |
| `[data-aaid-plus-agent-command]` | `+` 菜单里本包那一行（贡献提供的图标——客户端命令贡献唯一能提供的元素） | `D:src/client/intake/glyphs.tsx:97` |
| `[data-aaid-metrics]`（+ `data-tone`） | 轮尾的单轮指标行 | `D:src/client/turn/turn-metrics.tsx:112` |
| `[data-aaid-queue]`、行 `li`、动作按钮（顺序：立即发送、引导、撤回） | 队列轨道及其逐行动作 | `D:src/client/turn/queue-track.tsx:162`、`:101-133` |
| `[data-aaid-rewind]`、`[data-unavailable]` | 轮尾的回溯/分叉动作，以及「惰性但带原因」的形态 | `D:src/client/turn/rewind-fork.tsx:143` |
| `[data-aaid-subagents]` | provider 子 agent 脚注。**目前 CI 无法观测**：ACP 没有「我起了子 agent」事件，任何确定性 agent 都造不出这一行 | `D:src/client/turn/subagent-footer.tsx:96` |

其余新锚点属于 DSH 自己（它们是这些能力中「原生那一半」的拍摄对象），已在装好的 `0.2.2-rc.5` 源码里核过，记在 `scripts/e2e/selectors.mjs`（`P2` 与 `NOTES` 的 `todo`/`metrics`/`commands`/`queue`/`subagents`/`attachments` 六项）：

| 锚点 | 面板 | 出处 |
| --- | --- | --- |
| `[data-testid="todo-panel"]`、`button[aria-expanded]`、`li[data-status]` | 输入区里的原生 TODO 坞（默认折叠；行只在展开后挂载） | `DSH:dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70-101` |
| `[data-slot="conversation.chat.flow"] button[aria-haspopup="dialog"]` → `[data-turn-usage-details]` | 原生单轮用量脚注与弹窗（轮过程折叠按钮没有 `aria-haspopup`，因此这一对不会歧义） | `DSH:dsh-client-ui-chat/src/client/chat/TurnUsagePanel.tsx:53-118` |
| `[role="listbox"]` / `[role="option"]` | `/` 命令选择器（按文本读行，绝不按 class） | `DSH:dsh-client-ui-commands/src/client/PopupSelectView.tsx:139-141`、`:187` |
| `[data-composer-card] input[type="file"]` | 输入区隐藏的文件输入，唯一可脚本化的挂载路径 | `DSH:dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:522` |

P2 只在 P0/P1 都不可用时兜底（`role=button` 可访问名、可见文案）。一旦某张图靠 P2 成立，评审时标 `P2-only`，它说明选择器契约还不完整。

### 3.4 断言清单（与截图配对）

截图证明「用户看得见」，断言证明「语义对」。断言由驱动器在同一个会话里读取 DOM 与运行时状态后评估。

| 断言 | 断言什么 | 依据 |
| --- | --- | --- |
| `assert.provider-routes` | `aaid-codex` / `aaid-claude` 出现在适配器 provider 列表；无关 provider 返回空模型列表 | `D:src/host/adapter.ts:83-118`、`D:src/shared/ids.ts:30-33` |
| `assert.model-catalog` | 选中 agent 的模型列表含 `DeepSeek-V4.1-Flash`，且 `resolveModel` 给出上下文窗口 | `D:src/host/adapter.ts:129-162` |
| `assert.selection` | 徽标的 `data-aad-agent` / `data-aad-model` 等于所选值 | `D:src/shared/api.ts:99-106` |
| `assert.cwd` | 外部 agent 的 cwd 等于会话 workspace（让它跑 `pwd` 比对） | `D:src/host/turns.ts:925-929` |
| `assert.create-receipt` | 徽标 `idle` → `running` → `idle`，会话视图出现 `paseoAgentId` | `D:src/host/turns.ts:827-850`、`D:src/shared/api.ts:107-109` |
| `assert.stream-marker` | 助手文本含 `AAID_STREAM_OK` | `D:src/host/turns.ts:376-379` |
| `assert.reasoning` | 真 agent 的思考进入 DSH 原生折叠思考行；没有思考不算失败 | `D:src/host/turns.ts:364-379` |
| `assert.tool-cards` | 至少两张 `data-aad-tool-status="completed"` 的工具卡，种类与提示词一致 | `D:src/host/translate.ts:240-253`、ADR-004 |
| `assert.tool-error` | 拒绝/失败后 `data-aad-tool-status="failed"` 与失败卡可见 | `D:src/host/translate.ts:249-253` |
| `assert.plan-row` | `[data-aad-plan]` 出现且条目状态正确（echo 夹具固定两条：一条 completed、一条 pending） | `D:src/host/translate.ts:255-270`、`D:src/shared/events.ts:80-86` |
| `assert.approval-card` | 出现一张原生待决定卡且 **composer 被它接管**：预期 `[data-question-key]`（提问卡，`dsh-client-ui-user-questions`），接受 `[data-slot="conversation.approval.card"]`（DSH 工具审批链）；approve/reject 按钮可点且标签等于本次请求的 actions；**实际拍到的面名写进 meta 的 `surface`**（echo 这条路径上，拍完照由驱动器点 Deny） | `D:src/host/permissions.ts:71-75`、`:112-137`，ADR-006 |
| `assert.approval-resolved` | 点 Deny（或卡片上的拒绝选项）后待决定卡消失、轮次继续，无悬挂；echo 这条路径上悬起工具卡转 `failed` 且文本为 `permission: denied`（`test/fixtures/acp-echo/agent.mjs:240-250`）。**外部 agent 被拒绝后可能再次请求**（Codex 实测 2026-12-09：一个 prompt 出现三次请求），所以驱动器会按预算回答它收到的每一张卡片，并断言最后一次拒绝后没有卡片停留**且**回合到达 `idle`；拒绝次数计入证据 | `D:src/host/permissions.ts:246-262`、`D:src/host/turns.ts:741` |
| `assert.interrupt` | 点 Stop 后徽标 `idle`；已生成内容保留（assistant 文本**或**推理）并显示原生 stopped 标记；无后续流式 | `D:src/host/turns.ts` 的 `throwAbort`，ADR-005 |
| `assert.error-state` | daemon 停掉后**同时**出现 `[data-aad-notice][data-aad-notice-level="error"]` 与徽标 `data-aad-status="error"`，composer 仍可输入；原生 turn-error 行为补充。**三类失败都会落这条 notice**：agent 打不开（`:314`）、发送失败（`:336`）、`turn_failed`（`:453`），重连失败走 `:864` | `D:src/host/turns.ts:349-355`（`failWith`）、`:314`、`:336`、`:453`、`:864`；`D:src/shared/api.ts:107-110` |
| `assert.settings` | `[data-aad-settings]` 下每个 agent 都有 `[data-aad-agent-toggle]`，且 `data-aad-connected="true"` | `D:src/shared/api.ts:46-90` |
| `assert.no-token-leak` | `index.json`、meta 与 Job Summary 都不含 `token=` 的真实值 | 安全要求（§3.2） |
| `assert.preset-listed` | `agentPresets/list` 返回 `id="aaid"` 且无 `broken` 诊断（所有会话都经该 preset 创建） | `presets/aaid.patch.yml:42-51` |
| `assert.first-message` | 新会话第一条用户文本被转发给外部 agent，且只转发一次 | `D:src/host/turns.ts:824-843` |
| `assert.badge-status` | 徽标状态只出现 `idle` / `running` / `error`，并随轮次真实流转 | `D:src/shared/api.ts:107-109` |
| `assert.mode-readonly` | 会话头/设置页能读到当前 mode，且不存在可写 mode 选择器 | `D:src/shared/api.ts:99-106` |
| `assert.model-switch` | 会话内改模型后下一轮用新模型（`reconcile` 或新 agent） | `D:src/host/turns.ts:856-890` |
| `assert.reload` / `assert.resume` | 刷新页面后同一会话恢复同一 agent 绑定（`attachAgent`），历史不重置 | `D:src/host/turns.ts:895-912` |
| `assert.history-stable` / `assert.no-double-send` | 刷新前后行数与顺序一致；重发不产生重复 user 行 | `D:src/host/turns.ts:824-843` |
| `assert.diagnostics` | 设置页诊断非空且含脱敏失败原因 | `D:src/shared/api.ts:86-87` |
| `assert.usage` | 轮次结束后用量/上下文计量非空 | `D:src/host/turns.ts:416` |
| `assert.last-error` | 会话视图保留上一轮错误（原生错误条 + 徽标 `error`） | `D:src/shared/api.ts:107-110` |
| `assert.sse-reconnect` | 断开/恢复时 `/aaid/events` 重连并给出连接类 notice | `D:src/host/service.ts:373-402` |
| `assert.generic-card` | `plain_text` / 未知 detail 落到 `data-aad-tool="generic"` 卡 | `D:src/host/translate.ts:249-253` |
| `assert.todo-dock` | 原生坞 `[data-testid="todo-panel"]` 由 agent 的计划挂出，`li[data-status]` 等于 agent 的三行且是**推进后的快照**（`completed,pending,pending`——ACP 计划表达不了 `in_progress`，见 §3.1 的 `agent.todo` 行），并且在第二条普通提示之后仍是同样三行——即 Host 在 `turn/start` 重新写入过 `todo/write` | `D:src/host/session-structures.ts:67-98`、`D:src/host/native-events.ts:67`、`DSH:dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70-101` |
| `assert.turn-usage` | 插件的 `[data-aaid-metrics]` 行显示 agent 自己的计数（input `800`、cached `400`、output `37`）且带 `data-tone`；DSH 原生脚注的合计（`1237`）只作补充、不参与判定记录。夹具上报 1 000 以下计数，因为该行会压缩千位 | `D:src/client/turn/turn-metrics.tsx:63-69`、`:112`、`D:src/host/turns.ts:605`、`:1060` |
| `assert.command-rows` | agent 命令面板列出 agent 广播的每一条命令（`data-aaid-command-name` = `review`、`test`、`skill:release-notes`），每行 kind 都是 `command`（ACP 不承载技能标志），`+` 菜单里带 `[data-aaid-plus-agent-command]`，并把 `/` 选择器的行作为第二种视图记录 | `D:src/client/intake/panel.tsx:121`、`:156-158`、`D:src/client/intake/glyphs.tsx:97` |
| `assert.model-seat` | `[data-aaid-model-seat]` 等于已提交的模型 id；打开的菜单列出全部已启用 agent（`[data-aaid-model-agent]`），且本 agent 的模型行（`[data-aaid-model-row="<kind>\|<modelId>"]`）含已提交的那一个 | `D:src/client/seats/model-seat.tsx:218`、`D:src/client/seats/model-menu.tsx:326`、`:444` |
| `assert.mode-seat` | 选完之后 `[data-aaid-mode-seat]` 读到刚选的模式 id，**且** agent 下一句回答含 `mode: <modeId>`——芯片的值加 agent 自己对 `session/set_mode` 的回执 | `D:src/client/seats/mode-seat.tsx:339`、`test/fixtures/acp-echo/agent.mjs`（`set_mode` / 提示 `mode`） |
| `assert.queue-withdraw` | `[data-aaid-queue]` 里有排队提示的文本，点该行的撤回动作后该行消失（动作顺序即契约；按钮本身没有 data 钩子） | `D:src/client/turn/queue-track.tsx:101-133`、`:162` |
| `assert.rewind-tail` | `[data-aaid-rewind]` 挂在已结束的轮上、至少有一个按钮，且点击能打开菜单——控件是接通的，不只是画出来的 | `D:src/client/turn/rewind-fork.tsx:143` |
| `assert.attachment-received` | agent 报出附件的字节数且等于驱动器上传的那张图（`saw image image/png <bytes> bytes`），并计到 1 个附件——证据是 agent 的回执，不是输入区的药丸 | `test/fixtures/acp-echo/agent.mjs`（`describeAttachments`）、`test/acp-echo.test.mjs` |

### 3.5 图片（acceptance 工作流跑完后渲染出的样子）

> 下面的图由 `.github/workflows/acceptance.yml` 在真实实例上产出；分支运行会把它们提交回仓库，因此**在第一次成功分支运行之前这些链接是破图——那就表示对应能力尚未验收**。

**agent 级（6 类 × 3 agent = 18）**

![codex 选中 agent 与模型](acceptance/images/agent.select--codex.png)
![claude 选中 agent 与模型](acceptance/images/agent.select--claude.png)
![echo 夹具选中 agent 与模型](acceptance/images/agent.select--echo.png)
![codex 流式回复](acceptance/images/agent.stream--codex.png)
![claude 流式回复](acceptance/images/agent.stream--claude.png)
![echo 夹具流式回复](acceptance/images/agent.stream--echo.png)
![codex 工具卡与计划行](acceptance/images/agent.tools--codex.png)
![claude 工具卡与计划行](acceptance/images/agent.tools--claude.png)
![echo 夹具工具卡与计划行](acceptance/images/agent.tools--echo.png)
![codex 待决定的原生提问卡](acceptance/images/agent.permission--codex.png)
![claude 待决定的原生提问卡](acceptance/images/agent.permission--claude.png)
![echo 夹具待决定的原生提问卡](acceptance/images/agent.permission--echo.png)
![codex 中断](acceptance/images/agent.interrupt--codex.png)
![claude 中断](acceptance/images/agent.interrupt--claude.png)
![echo 夹具中断](acceptance/images/agent.interrupt--echo.png)
![codex daemon 掉线后的错误态](acceptance/images/agent.error--codex.png)
![claude daemon 掉线后的错误态](acceptance/images/agent.error--claude.png)
![echo 夹具 daemon 掉线后的错误态](acceptance/images/agent.error--echo.png)

**夹具专用（v0.2.0；只对确定性的 echo 夹具拍——每一张都参与判定，红运行时就是它自己的名字被引用）**

![echo 夹具的原生 TODO 坞](acceptance/images/agent.todo--echo.png)
![echo 夹具的原生单轮用量脚注](acceptance/images/agent.usage--echo.png)
![echo 夹具的命令进入斜杠菜单](acceptance/images/agent.commands--echo.png)
![echo 夹具的附件回执](acceptance/images/agent.attachments--echo.png)
![echo 夹具的模型座与 agent 面板](acceptance/images/agent.model-seat--echo.png)
![echo 夹具的模式座与其行](acceptance/images/agent.mode-seat--echo.png)
![echo 夹具带排队提示的队列轨道](acceptance/images/agent.queue--echo.png)
![echo 夹具的轮尾回溯/分叉动作](acceptance/images/agent.rewind--echo.png)

**页面级（6）**

![设置页的 agent 开关与连接状态](acceptance/images/settings.enable-agent--all.png)
![会话头的 agent 徽标](acceptance/images/session.header-agent--codex.png)
![composer 的 agent/模型选择器](acceptance/images/composer.agent-model--codex.png)
![第二个空白会话里继承的 agent 选择](acceptance/images/composer.inherit-agent--all.png)
![侧栏会话行的 agent 标记](acceptance/images/dashboard.sidebar-agent--all.png)
![插件安装卡](acceptance/images/install.card--all.png)


## 4. 真实实例矩阵

### 4.1 CI 中实际运行的实例

| 实例 | 类型 | 版本（`env` 钉住） | 指向模型的方式 | 覆盖的截图 |
| --- | --- | --- | --- | --- |
| `codex` | 真实 Codex CLI（Paseo `CodexAppServerAgentClient`，spawn `codex app-server`） | `AAID_CODEX_VERSION=0.174.0` | Paseo `agents.providers.codex.env`：`OPENAI_BASE_URL=https://ai.cgxyserver.xyz`、`OPENAI_API_KEY=${{ secrets.AAID_LLM_API_KEY }}`、显式 `models: [DeepSeek-V4.1-Flash]` | `agent.select`、`agent.stream`、`agent.tools`、`agent.permission`、`agent.interrupt`、`agent.error` |
| `claude` | 真实 Claude Code CLI（Paseo `ClaudeAgentClient`，SDK spawn `claude`） | `AAID_CLAUDE_CODE_VERSION=2.1.337` | Paseo `agents.providers.claude.env`：`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_MODEL=DeepSeek-V4.1-Flash`；`disallowedTools:["WebSearch"]` | 同上 |
| `echo` | 仓库自带 **ACP echo 夹具**（`test/fixtures/acp-echo/agent.mjs`，NDJSON JSON-RPC 的 ACP agent） | 仓库内固定，无版本漂移 | 不调用模型；提示词文本决定行为（完整触发表见 `test/fixtures/acp-echo/README.md`）：默认文本回显 + 一条 `execute` 工具调用（`shell`）+ 2 步计划（`plan`）+ 同一份三行的两次计划快照（`todo`）+ 一次 `session/request_permission`（`write`/`permission`）+ 一次提问与一次模式请求（`question`、`switch mode`）+ 一份命令清单（`commands`）+ 一次上下文/用量上报（`usage`）+ 一份附件回执（`image`/`file`/`attach`）+ 一条长时间不结束的轮（`slow`），以及给座/队列镜头用的 agent 自报模式回执（`mode`）；不发思考块 | 除 v0.1.0 的 6 类 agent 级能力外，再加 v0.2.0 的 8 张夹具能力（`agent.model-seat`、`agent.mode-seat`、`agent.todo`、`agent.usage`、`agent.commands`、`agent.attachments`、`agent.queue`、`agent.rewind`）；确定性基线 |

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

**这些 agent 是否被插件代码覆盖？** 是。插件与 provider 无关：agent 列表来自 daemon 的 `agents.providers`（`D:src/host/catalog.ts:49-96`），agent 类型只作为路由后缀（`D:src/shared/ids.ts:30-33`）。接入一家新 agent 只需在 Paseo 配置里加一条 provider，不改插件代码；因此上表中未跑的 agent 走的是**同一套断言**（§3.4）与**同一批 P0/P1 选择器**，它们的差异被 Paseo daemon 吸收（ADR-001）。v0.1.0 只需对 codex/claude 两个真实实例 + 夹具负责。

### 4.2 夹具契约（`test/fixtures/acp-echo/agent.mjs`，已落地，按实测行为写）

- 形态：一个零依赖的 Node 脚本，stdio 上按行（NDJSON）收发 JSON-RPC 2.0；stdout 只走协议，诊断只写 stderr。
- 请求面：`initialize`（回显请求的 `protocolVersion`，声明 `loadSession:false`）、`session/new`（`{sessionId:"echo-<n>", modes:{currentModeId:"default", availableModes:[default, read-only]}}`）、`session/prompt`、`session/set_mode`、`session/close`；未知方法回 `-32601`。通知面：`session/update` 与 `session/cancel`（`session/cancel` 是通知，不回包）。
- 提示词脚本（全部由最后一条 user 文本驱动，同一输入必得同一输出）：
  - 默认：`agent_message_chunk` 文本 `echo: <prompt>`；
  - 含 `shell`：额外一条 `execute` 工具调用（`git status --short`，先 `in_progress` 后 `completed`）；
  - 含 `plan`：额外一个 `plan`，**固定两条**（一条 `completed`、一条 `pending`）；
  - 含 `write` 或 `permission`：先发一条 `tool_call`（`title:"Write notes.txt"`、`kind:"edit"`、`status:"pending"`），再发 **`session/request_permission`**，选项为 `allow_once`（Allow once）/ `allow_always`（Always allow）/ `reject_once`（Deny）；允许 → 工具调用 `completed` 且文本 `permission: granted`（选 always 时 `granted (always)`）；拒绝 → `tool_call_update` `failed` 且文本 `permission: denied`；超时或 `session/cancel` → 文本 `permission: cancelled` 且 `stopReason:"cancelled"`。**走审批分支时不再回显提示词文本**，这条分支由 `permission: <决定>` 标识。
  - 以上分支结束后都发 `stopReason:"end_turn"`（被取消时为 `"cancelled"`）。
- 不发 `agent_thought_chunk`：夹具没有思考块，所以 `agent.stream--echo` 里不要求思考行（§3.4 `assert.reasoning` 只对出现的思考行做断言）。
- 旋钮：`AAID_ECHO_DELAY_MS`（默认 `0`，每阶段模拟延迟，用于捕捉运行态；工作流设为 `1200`）、`AAID_ECHO_PERMISSION_TIMEOUT_MS`（默认 `120000`，审批无人应答多久后自答 `cancelled`）。
- 启动：`node test/fixtures/acp-echo/agent.mjs`；注册为 Paseo provider：`extends:"acp"`、`label:"Echo (AAID)"`、`command:["node","<仓库绝对路径>/test/fixtures/acp-echo/agent.mjs"]`、`models:[{id:"echo-1",label:"Echo 1",isDefault:true}]`。**`command` 必须是字符串数组**（`ref/paseo/packages/protocol/src/provider-config.ts:53`：`z.array(z.string().min(1)).min(1)`），写成单个字符串会在 daemon 启动时被 schema 拒绝。
---

## 5. 三个最脆弱环节与缓解

取自 `docs/research/ci-harness.md` §12.2，并按本仓库的接线收敛。

### ① 网关语义兼容性（codex `/v1/responses`、claude `/v1/messages` 的流式 + 工具事件）

- **脆弱点**：路由存在 ≠ 语义完整。`DeepSeek-V4.1-Flash` 在第三方端点上的 `tool_use`/`function_call` 事件序列尚未验证；一旦不兼容，工具卡与权限卡两张图直接没有，失败形态却是「模型在说话、但没有工具卡」，看起来像 UI bug。并发上限（每 workspace 20）与限流错误（`rate_limit_error`）会放大这个问题。
- **缓解**：① `acceptance.yml` 先做带指数退避的探活（`GET /v1/models` + 一次 1-token 对话，仅对 429/5xx 重试 3 次，加 jitter）；② 串行跑 agent（单 job、脚本内串行、无 matrix 并行），并在文档/摘要里标注 `gateway.mode=direct`；③ 夹具覆盖确定性部分，让「插件链路失败」和「网关不兼容」在截图上可区分；④ 不兼容时的降级是**明确失败并写明原因**，不是跳过后报绿。

### ② 选择器契约（`data-aad-*` 缺失或被重构）

- **脆弱点**：DSH 的 `data-slot` 只表达布局与核心部件，不表达「哪个 agent 被选中 / 是否在流式 / 工具卡到了什么状态」。一旦插件不提供 P0 钩子，Playwright 只能退回 role+文案；任何文案微调（换行、标点、i18n）都会让截图流程整片红。
- **缓解**：① §3.3 的 P0 契约是**插件验收标准**，钩子缺失该截图记未验收；② 选择器只在 `scripts/e2e/screenshots.mjs` 的集中表里维护（shot 内禁止内联选择器）；③ 在 `ci.yml` 的确定性 lane 里加一条不依赖网关的契约测试（本版可选）：只断言页面上存在全部 `data-aad-*` 根节点，让缺失在主线就暴露；④ P1 只用 §3.3 已核实的原生 slot 名，不猜。

### ③ daemon / CLI 版本漂移与残留进程

- **脆弱点**：Paseo 0.20.2 已移除 `--port` / `--foreground` 一类启动参数（改用 `daemon.listen` 配置）；写成旧参数会立刻 `REMOVED_LAUNCH_OPTION` 失败（好情况）；写对了但上一个 run 留了 daemon，则本次复用旧配置（坏情况：截图内容与当前代码不符）。vendor CLI 与 DSH 的版本同理。
- **缓解**：① `PASEO_HOME` / `DSH_HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 全部隔离到 `$RUNNER_TEMP`，步骤 0 先清理并 `paseo daemon stop --force`；② 启动前 `ss -ltn "sport = :6867"` 预检，占用即 fail fast 并 dump `ss -ltnp`；③ daemon 起后断言 `paseo.pid` 里 `listen` 与预期一致、`local-credential` 存在，再继续；④ 版本只在 workflow 顶部 `env` 出现一次（`AAID_DSH_VERSION`、`AAID_PASEO_VERSION`、`AAID_CODEX_VERSION`、`AAID_CLAUDE_CODE_VERSION`），升级是一行改动；⑤ `.meta/*.json` 记录 `versions` 与 `runId`，「用了旧 daemon/旧 CLI」事后可审计。

---

## 6. 复现方式

### 6.1 手动触发

```bash
# 全量：签入矩阵里的全部 agent（codex + claude + 夹具），产出全部截图并判定
gh workflow run acceptance.yml --ref main

# 只装一个真实 agent 的 CLI（矩阵仍决定驱动哪些 agent，改矩阵才是收窄手段）
gh workflow run acceptance.yml --ref main -f agents=codex

# 报告模式：只产出并上传截图，不因缺图失败（调试用，不构成验收）
gh workflow run acceptance.yml --ref main -f screenshot_only=true

# 本地等价物（需要真实 DSH URL；产物写到同一路径）
node scripts/e2e/screenshots.mjs --url "$DSH_URL" --out docs/acceptance/images --matrix acceptance/matrix.json

# 只看某次运行
gh run list --workflow acceptance.yml
gh run watch <run-id>
```

### 6.2 产物与图片落点

| 产物 | 名称 | 内容 | 保留 |
| --- | --- | --- | --- |
| 截图 | `aaid-acceptance-screenshots` | `docs/acceptance/images/**`（含 `index.json` 与 `.meta/<capability>--<agent>.json`） | 30 天 |
| 失败现场 | `aaid-acceptance-playwright-report`（仅失败时） | Playwright HTML 报告 + 失败截图 + trace | 14 天 |
| 日志 | `aaid-acceptance-logs` | `dsh.log`、`paseo.log`、脱敏的 `paseo-config.json`、`environment.json`、`gateway-probe.json` | 14 天 |

图片在仓库里的路径就是 `docs/acceptance/images/<capability-id>--<agent>.png`。**回写机制**：分支运行（`workflow_dispatch` 与分支 `push`）在截图阶段成功后，把 `docs/acceptance/images/**` 提交并推回当前分支，提交信息为 `chore(acceptance): refresh native-UI screenshots [skip ci]`；PR 运行与 tag 运行只上传 artifact、不改仓库。因此 `main` 上的图片就是最近一次分支运行的证据，文档里的链接天然可渲染；**图缺失或被删除，一律视为该能力未验收**。`index.json` 与 `.meta` 的字段见 §3.2。

### 6.3 本仓库内、本规格之外仍需补齐的文件

本规格由文档 + workflow 组成。以下文件属于其它职责范围，**必须先由对应负责人补上，acceptance 才能跑**：

| 文件 | 职责 | 说明 |
| --- | --- | --- |
| `scripts/e2e/screenshots.mjs` | 驱动浏览器并产出截图（Lead 负责实现） | CLI 契约与结果行见 §3.2；把每次结果合并进 `index.json`/`.meta`，`required` 集合缺一张即非零退出，且从不打印 token |
| `acceptance/matrix.json` | 截图矩阵的**唯一事实源**（签入仓库） | 结构与 `exclude` 见 §3.2；工作流原样传递 `--matrix acceptance/matrix.json`，不派生、不改写 |

已落地（本次核对，含实现位置）：夹具 `test/fixtures/acp-echo/agent.mjs`（契约 §4.2）；P0 钩子与原生行渲染 `src/client/**`（徽标 `D:src/client/session-badge.tsx:82-85`、计划行 `D:src/client/plan-row.tsx:70`、通知行 `D:src/client/notice-row.tsx:69-70`、工具卡 `D:src/client/tool-views.tsx:648`、设置页 `D:src/client/settings.tsx:141-240`）；Host 侧失败证据 `failWith()` 写 `level:"error"` notice（`D:src/host/turns.ts:349-355`）。

---

## 7. 与 v0.1.0 排除项的一致性

| 排除项 | 在本规格中的落点 | 一致性检查 |
| --- | --- | --- |
| 不向外部 agent 注入 MCP 工具（ADR-009） | C.3.14、C.6.9、C.3.13 均为 `不做(设计决定)`；能力表里没有任何「MCP 工具卡」的验收项 | 没有截图或断言依赖 MCP 注入；夹具与真实 agent 都不需 MCP |
| 不注入额外系统提示词/persona（ADR-009） | AAID preset 的 persona 是 `complete:true` 的**替代**，不是追加（`presets/aaid.patch.yml:58-67`）；§2 无对应能力行 | 截图看不到 DSH 自己的系统提示/工具广告；`agent.stream--*` 就是证据 |
| 不做 Paseo 式工作台（ADR-009） | 终端、队列、worktree、子代理、归档、slash/skills/schedules、附件、diff 面板全部 `延后` 或 `不做`，且每条都写明 ADR | §2.11 的 44 + 22 条全部不参与 v0.1.0 判定 |
| 非对话能力不算通过 | `必测` 只包含 §5.2 的对话必需项（18 条含首条消息） | 任何新增「必需项」必须先进 `docs/research/paseo-capabilities.md` §5.2 再改本文件 |
| 模型/agent 选择不走 Paseo 两段式（ADR-008） | C.1.3/C.1.4 的承载是 DSH 原生模型选择器；C.5.4/C.5.5 不做 | `composer.agent-model--all` 截图证明 provider 分组 + 默认继承都来自 DSH |
| 插件自有事件是 log-only（ADR-007） | 计划/通知行的承载是 `plugin:all-agents-in-dsh/*` 记录，不进入模型上下文 | `docs/research/…` 无对应「模型可见」断言；`assert.plan-row` 只读 UI |

---


## 8. v0.2.0 的判定：已实现 / 等价 / 不做

v0.1.0 的判定口径（§1）不变，变的是**判定对象的范围**：v0.2.0 不再只证明「对话闭环」，而是把 Paseo 里 agent 侧的真实控制面投影进 DSH 原生 UI。§2 的 44 条 `延后(v0.2+)` 因此重新分成三类。

### 8.1 已实现（30 条，其中 8 条已升级为 `必测(v0.2.0)`）

| 面 | 能力 ID | 承载（代码锚点） | 证据 |
| --- | --- | --- | --- |
| 模型 / 思考档座位 | C.1.5、C.2.6、C.2.7、C.2.9、C.2.10、C.2.11、C.3.2、C.3.10 | `src/client/seats/model-seat.tsx`、`src/host/control.ts` `setModel/setThinking`、`src/host/model-guard.ts` | `composer.model-seat--*`、`composer.agent-locked--*`、`model-selection-guard--*` |
| 模式（agent 自己的权限面）/ 特性开关 | C.3.18、C.5.2、C.5.3、C.7.16 | `src/client/seats/mode-seat.tsx`、`feature-controls.tsx`、`src/host/control.ts` `setMode/setFeature` | `composer.mode-seat--*`、`composer.feature--echo` |
| 附件与命令入口 | C.4.3、C.4.4、C.4.5、C.4.6、C.6.12、C.6.13 | `src/host/prompt-capture.ts`、`src/host/adapter.ts`、`src/client/intake/**`、`presets/aaid.patch.yml`（空技能注册表） | `agent.attachments--echo`、`agent.commands--echo`、`slash.agent-commands--echo` |
| 计划 / 待办 / 子 agent | C.6.8、C.6.10、C.6.11 | `src/host/session-structures.ts`（写 `todo/write`、`subagent/catalog`）、`src/client/turn/subagent-footer.tsx` | `agent.todo--echo`、`agent.subagents--echo`（当前不可观测，见 8.3） |
| 待处理交互（权限/计划/问题/模式） | C.7.3、C.7.4、C.7.11、C.7.12、C.7.14、C.7.15 | `src/host/approvals.ts`、`src/client/approval/**`（`conversation.composer` 链 + `renderFactorySlot('conversation.approval.card')`） | `approval.tool--*`、`approval.plan--*`、`approval.question--*`、`approval.headless--echo` |
| 回合交互（队列 / 插话 / 用量 / 回滚 / 派生） | C.5.5、C.5.7、C.5.8、C.5.10、C.7.1、C.7.17、C.7.18、C.8.4、C.8.5、C.8.11、C.8.13、C.8.16、C.8.17 | `src/client/turn/{queue-track,background-pill,turn-metrics,rewind-fork}.tsx`、`src/host/control.ts`、`src/host/turns.ts`（`turnBoundaries`） | `agent.queue--echo`、`agent.usage--echo`、`agent.rewind--echo`、`agent.fork--echo` |

`计 30 条 = 8 条升级为必测（C.3.18、C.7.14–C.7.18、C.8.16–C.8.17）+ 22 条按能力矩阵取证`；`C.7.1` 原本就是 `断言验证`，此处不重复计数。

### 8.2 等价实现（4 条：非 AAID 会话由本插件等价重绘）

模型与权限两个 single 槽是**整站替换**（ADR-012），替换后非 AAID 会话若什么都不画就是回归。因此这 4 条由同一份代码的 native 分支满足，证据是 `composer.model-seat-native`、`composer.mode-seat-native` 两张图：C.2.6、C.3.2、C.7.11、C.7.12。它们的判定口径与官方实现一致（同一份 `modelDirectories` 快照、同一个 `/permission` 提交路径、同样的 `RiskConfirmation`），差别只在**组件是这一份代码**，因此单列而不混进 8.1。

### 8.3 证据缺口（已实现但当前车道不可观测）

| 能力 | 为什么拍不到 |
| --- | --- |
| C.4.6 附件在 agent 侧的可见性（夹具部分已可证） | 夹具能回执字节数；真实 CLI 的原生附件呈现无法从 DSH 截图证明 |
| C.6.10 / C.6.11 子 agent | ACP 线协议没有「我起了子 agent」事件；可行的确定性 agent（echo）造不出行。`subagent/catalog` 的写入与 `external` 行渲染由单测与代码锚点证明 |
| C.7.16 特性开关 | ACP 不暴露 provider 特性词汇；空态截图证明「不发明行」 |
| C.8.13 后台任务 | 同上：ACP 没有后台任务概念，空态截图 + `background-pill` 的行渲染由单测覆盖 |

这四条不写成 `FAIL`，也不写成 `PASS`：它们是 §2 里的 `必测(v0.2.0)`，一次红运行若只挂在这里，报告会指名到具体的线协议缺口。

### 8.5 v0.2.0 车道的实测结果

车道已全绿：**A 相 26 张可判定截图全部产出、C 相 daemon-down 3 张、B 相 3 张**，无 error、无 missing
（`AAID_ACCEPTANCE_RESULT {"verdict":"pass", …}`）。余下三行 echo 能力
（`agent.commands--echo`、`agent.attachments--echo`、`agent.queue--echo`）在首次测量时是规格缺口；
下面记录的是补齐这个缺口之后查到的东西。

走到这个数字，修的是四个**产品缺陷**（都由车道发现，且都修在产品侧而不是断言侧）：

| 车道看到的 | 真正的问题 | 改动 |
| --- | --- | --- |
| 每个权限请求都等满 `120000ms`，最后以 *提问卡* 出现 | 车道只认识 DSH 原生审批卡与提问卡，而 v0.2.0 自己绘制卡片，所以它认识的东西从未出现在屏幕上 | 车道优先认 `[data-aaid-approval]`，按卡片自己的动词作答；当审批包提供了工厂、屏幕上是原生卡时，退回按原生卡的标签作答 |
| 卡片已经关闭，请求却仍由审批桥超时兜底 | `ApprovalBridge.answer()` 对并非在等的 `requestId` 报告成功，调用方因此清掉待答视图，真正的请求继续空等 | 过期答复改为拒绝并报出真正在等的请求；卡片保持可答 |
| codex 的工具请求到达 **0.7 秒**后就被拒绝，命令失败 | 卡片的 `Escape` 被当成拒绝，卡片被拆除时也会替人拒绝 | `Escape` 不再做任何决定；被拆除的卡片保持沉默——Host 桥仍有兜底，而伪造的拒绝无法撤回 |
| `agent.tools--codex` 按了 85 次 allow，Host 一次都没收到 | 屏幕上是原生卡时，外层包装存在但动词按钮不在，于是按键循环空转 | 按键退回按原生卡标签作答；完全没有可用按钮的卡片会被报告，而不是被算作「已答复」 |

另外两个车道侧缺陷一并清掉，因为它们掩盖了产品：刚创建、chip 仍在挂载的 composer 被判成错误会话；`product-gap` 跳过被算作缺失证据。

随后同一条车道又把上一段曾经写成「规格缺口」的三行 echo 能力做实了，其中一条正是你抱怨的那种产品缺陷——**附件根本到不了 agent**：

| 车道看到的 | 真正的问题 | 改动 |
| --- | --- | --- |
| composer 确实画出了图片（缩略图 +「查看原图」），但 prompt 里只有一句「look at this attachment」，fixture 完全没报 image block | 两个缺陷叠在一起。`LlmModelInfo.inputModalities` 一旦省略就是**负能力**，于是 DSH 在请求到达路由之前就把图片改写成文本提醒；等它真到达了路由，捕获又只读**最后一条** user message，而 DSH 会把自己每步的提醒追加成 user message、把人附的图片放在更早的一条里 | 路由在目录列表与 composer 查询的精确模型解析两处都声明 `['text', 'image']`；捕获改为从后往前找**真正带 block 的那条** user message。Host 日志现在能证明交接：`carries 1 image(s), 0 file(s)` |
| `+` 入口在屏幕上，但它的面板一行都没有 | 面板一打开就去要目录，而 Host 对「agent 还没启动」的会话回答「ready、零行」并把这个空结果缓存下来，之后再也不会重新问 | 未绑定会话的目录退回 `idle` 而不缓存为空；绑定出现时客户端再问一次 |

另有两行不是产品坏了，而是判定证据用错了：

- **attachments** 原先卡在「composer 要按文件名列出附件」，而缩略图不会写文件名；现在无论画面如何都发送，并等预览背后的上传完成，再断言 fixture 自己关于字节数的句子。
- **commands** 原先按的是平台行的图标而不是包着它的行，所以那一下打开的是原生命令面板，车道于是报告「行打不开任何东西」——而行就在那里。现在按真人能做到的方式调用：键入命令名再回车；`+` 行单独作为可发现性证据记录。
- **queue** 没有数据可显示：对每个 ACP agent，daemon 都回答 `queue: 0 item(s), held=false` 与 `Background work inventory is unavailable`，所以本包投影的那条轨道对这三家 agent 根本不可能存在。这是 provider 的限制，不是渲染 bug；`agent.queue--echo` 仍按 `product-gap` 跳过，理由记在 §8.4。

### 8.4 不做（14 条，机制级理由）

| 能力 ID | 内容 | 为什么不做 |
| --- | --- | --- |
| C.1.7、C.1.8、C.1.12 | Paseo 的 agent 分组、项目/工作区切换、agent 直连地址 | DSH 的会话创建/工作区由宿主拥有（`ctx.sessions.create` + Workspace），插件只能决定 `agentPreset` 与模型路由；再画一套工作区导航就是两套真相 |
| C.6.2、C.6.3、C.6.4、C.6.5、C.6.6 | MCP 服务器管理、富附件（目录、粘贴的图片集合、拖拽文件夹）、附件预签名 | MCP 注入是 ADR-009 的明确排除；富附件的 DSH 侧入口是 `FileBlock`/`ImageBlock`，宿主只给出这两类引用（`dsh-llm`），插件不能凭空造出宿主没有的附件形态 |
| C.6.9 | 工具调用的 Paseo 侧「中止」按钮 | 外部工具已经在 agent 进程里跑完；DSH 侧能中止的是**回合**（`cancel`），不是某个已发生的调用 |
| C.6.12（Paseo 侧命令面板的键位/搜索） | Paseo 命令面板的交互细节 | 我们注册的是 `/` 的一个 source（ADR-016），弹窗本体是 DSH 的命令面板；键位与搜索属于宿主 UI，不属本插件 |
| C.6.13（Paseo 侧 skill 管理） | 安装/卸载 agent 自己的 skill | skill 目录属于 agent 本体；插件只投影它报告的列表 |
| C.7.2 | Paseo 的「审批历史」列表 | 审批在 DSH 里是逐次交互（`approval/asked` 审计事件由宿主写），插件的 pending 卡答完即消；历史列表要读宿主审计面，属于 DSH 产品决定 |
| C.7.9 | Paseo 的审批超时策略自定义 | 时间预算由部署决定（`pendingAnswerTimeoutMs`），不是每会话 UI |
| C.8.3 | Paseo 的用量图表/历史 | 等待控制面给出每回合记录；当前只投影「最后一回合」的用量（`AaidUsageView`），画历史就是编数据 |

> 与 v0.1.0 §7 的关系：老 §7 说明的是「v0.1.0 排除项在规格里如何落点」，本节说明的是「v0.2.0 之后仍然不做的 14 条」。两节不冲突，§7 仍然成立。

---

## 附：本规格与其它文档的关系

| 文档 | 关系 |
| --- | --- |
| `docs/research/paseo-capabilities.md` | 能力全集与 Paseo 侧证据的权威来源；本文件 §2 逐条引用 |
| `docs/research/dsh-native-surfaces.md` | DSH 侧 slot/原语/选择器依据；本文件 §3.3 的 P1 名单来自它 + 实测源码 |
| `docs/research/ci-harness.md` | workflow 与启动序列、截图矩阵、稳定性设计的来源（§3–§9、§12） |
| `docs/ARCHITECTURE.md` | ADR 权威来源；§2 状态列里每个 `不做` 都能指到一条 ADR |
| `.github/workflows/acceptance.yml` | 本规格的执行器：产出 §3 的截图与 §3.4 的断言结果，并在分支运行后回写图片 |
| `.github/workflows/ci.yml` | 主线质量门（构建/类型/单测/打包），不产出截图，不是本规格的判定依据 |

## 附：本文件里未验证、需在首次真实运行中确认的点

1. `DeepSeek-V4.1-Flash` 经网关时是否对 codex 的 `/v1/responses` 与 claude 的 `/v1/messages` 返回完整的工具事件序列（§4、§5①）。
2. 真实模型是否稳定输出 reasoning（`agent.stream--codex/claude` 里的思考行因此可能为空，`assert.reasoning` 只对出现的思考行做断言，夹具图才是确定性基线）。
3. 真实模型是否会按提示调用 plan/fetch 工具（同样以夹具为基线，真实图是加分证据）。
4. §3.3 的 P1 slot 在实际渲染中的 DOM 层级，以及 `data-aad-*` 是否会出现在 DSH 的虚拟化/懒挂载容器里（P1 列表来自 DSH 0.2.2-rc.5 源码，尚未在真实页面核实）。
5. `paseo daemon config set daemon.listen` 与手写 `agents.providers` 的写入顺序（本规格要求先写 providers、再 `config set`、再 `daemon run`；若 `config set` 覆盖了 providers，需要改成先 `config set` 再写 providers）。
6. 24 张截图 + 两次驱动器进程的时间预算是否落在 60 分钟 job 超时内（`docs/research/ci-harness.md` §9.4 估 15–25 分钟/3 agents）。
