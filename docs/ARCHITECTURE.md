# 架构决策记录（ADR）

本文件记录 `all-agents-in-dsh` 的**已确认架构决策**及其证据来源。实现改动必须回写这里，不允许"代码跑偏、文档不动"。

状态标记：`确认` = 已在 DSH/Paseo 源码中找到证据；`待实测` = 设计成立但必须在 CI 真实实例中验证。

---

## ADR-001：以 Paseo daemon 作为外部 agent 协议适配层（确认）

**决策**：本插件不自己实现任何 agent 协议（ACP / Claude SDK / Codex app-server / OpenCode HTTP / Pi RPC / MSP），而是复用 Paseo 已发布的 daemon 与客户端 SDK：

- `@getpaseo/client`（Node 入口 + `node/lean`）负责与 daemon 通信；
- `@getpaseo/protocol` 提供统一数据模型（`AgentTimelineItem`、`ToolCallDetail`、`AgentPermissionRequest`、`AgentOptionControl` 等）；
- daemon 进程由用户安装的 `paseo` CLI（或 `@getpaseo/server`）提供，插件默认连接已运行的 daemon。

**证据**：
- 客户端不实现任何 agent 协议：`ref/paseo/packages/client` 无 `@agentclientprotocol/sdk` 依赖。
- 各 agent 协议差异由 daemon provider 层吸收，对客户端只暴露统一 timeline / permission / option controls。
- 复用结论来自 `ref/paseo/paseo-code-reuse.md` §3（P0：`@getpaseo/protocol` + `@getpaseo/client`；P1：复用现成 daemon 进程）。

**后果**：
- 插件依赖 Paseo 版本代际（对齐 `0.20.2`），升级需回归；
- 用户必须安装并登录各家 CLI（Paseo 不代管 auth）；
- 上游协议演进由 Paseo 承担，插件只跟随 `server_info.features` 与类型。

---

## ADR-002：Host 持有连接，Client 只做显示与设置（确认）

**决策**：Paseo 连接、凭据、daemon 生命周期全部在 **Host 插件**（Node）。浏览器侧不直接连 daemon，避免 Origin/CORS、`file://` null-origin、凭据暴露问题。

- Host 侧通过 DSH 的 `ctx.webServer.register(...)` 暴露插件自有 RPC/SSE 前缀，浏览器侧只消费归一化后的数据；
- 凭据（daemon 密码）走 `ctx.credentials`，不写入 `cordis.patch.yml`。

**证据**：`ref/paseo/paseo-code-reuse.md` §5（A1 vs A2）、§8 风险 1/2；`docs/subsystems/web-server.md`（`ctx.webServer.register` 命名路由 + 前缀匹配）。

---

## ADR-003：用 LLM adapter 进入 DSH 原生聊天面（确认）

**决策**：不替换 agent loop、不自绘 transcript。插件实现 `LlmAdapter`，由 `ctx.llm.registerAdapter([...], adapter)` 注册，**每个已启用 agent 一个 provider 路由**（provider = agent 种类，如 `aaid-codex`）。

DSH 原生聊天面因此直接可用：composer、流式 markdown、思考折叠、工具卡、回合尾、token 用量、中断、会话持久化。

**证据**：
- `docs/cookbook/adding-an-llm-adapter.md`：适配器唯一必需方法是 `stream()`；`registerAdapter` 是 effect-based、HMR 安全。
- `docs/subsystems/llm-streaming.md`：`StreamChunk` 协议（`text-delta` / `reasoning-delta` / `tool-call-delta` / `usage` / `finish`）。
- `ref/dsh-ntr/dsh-ntr-shell-knowledge-map.md` §3：外部 agent 进入 DSH 原生聊天面的唯一受支持路径是 LLM adapter；`ctx.agents.setFactory` 与 `ctx.subagents.registerProvider` 都不适用。

**后果**：
- provider 路由是 Host 全局的：AAID 的 agent 会出现在所有会话的模型选择器里。这是 DSH 的既有语义，不做规避；AAID preset 负责保证无工具、无系统提示注入。
- 辅助调用（会话标题、压缩等）必须按 `GenerateOptions.purpose` 短路，不得转发给外部 agent。

---

## ADR-004：工具调用走 DSH 原生工具平面（确认）

**决策**：外部 agent 的工具调用**不**自绘卡片，而是作为真实的 DSH tool-call 进入会话日志：

1. 适配器把 Paseo 的 `tool_call` 时间线条目翻译成 `tool-call` 内容块（`id` 沿用 Paseo `callId`），随 assistant message 提交；
2. AAID preset 挂载**自定义 `ToolExecutor`**（`ctx.tools.setExecutor()`），内部复用 `@deepseek-ai/dsh-tools/pipeline` 的 `executeToolBatch`：
   - 通过 `ToolExecutionSource.get()` 为每个外部工具名即时提供**合成 `ToolDefinition`**；
   - 合成的 `execute()` 等待 Paseo 侧该 `callId` 的真实结果并原样返回（不产生任何副作用，绝不复执行）；
3. `executeToolBatch` 负责提交原生 `tool/call` + `tool/result` 事件，因此 UI 得到原生工具卡、文件打开、diff、终端卡等全部既有能力。

**证据**：
- `dsh-agent-loop/src/agent.ts`：assistant message 含 tool-call 块时必然调用 `ctx.tools.execute({calls, signal, agent, log})`，返回后进入下一步（`toolCalls.length === 0` 才结束回合）。
- `dsh-tools/src/executor.ts`：`ToolExecutor.execute(input)`；`ToolExecutionSource.get?()` 允许执行器覆盖注册表查找。
- `dsh-tools/src/batch.ts` `executeToolBatch` 在 `log` 存在时提交 `tool/call` / `tool/result` 事件（含 `surfaceOp`/`sourceEventSeqs`），这是原生 UI 的唯一数据来源。
- `dsh-tool-executor-native/src/index.ts` 是同一模式的 35 行样板（`new ToolExecutionPipeline(ctx)` + `executeToolBatch`）。
- `dsh-tools` 的 `setExecutor` 作用域即挂载作用域（"Agent 或 preset scope"），preset 内挂载即可只影响 AAID 会话。

**后果**：
- 适配器必须实现"DSH step ↔ Paseo 回合片段"的状态机：每个 DSH step 消费到下一个工具调用为止；工具执行完后由下一步继续消费（细节见 ADR-005）。
- **失败判定由本插件提升到结果层**：DSH 的 `isError` 只来自派发结果，工具返回值里写 `isError: true` 会被记成**成功**调用（首轮验收里被拒绝的 edit 因此显示为 completed 卡片）。抛异常或在 `tools/post-execute` 里 block 都能改对 `isError`，但两者都会丢掉卡片赖以渲染的 `meta`。因此用 `tools/execute` 环绕监听器把值层的结论提升为结果层——pipeline 会归一化监听器返回的结果并保留 `meta`（`normalizeDispatchResult`），这是唯一"判对状态又不丢展示数据"的接缝（`D:src/host/executor.ts` 的 `promoteFailedValues` / `promoteFailedResult`，单测 `test/promote-failure.test.mjs`）。
- 参数必须是原始 JSON 字符串；合成定义使用宽松 JSON schema，避免参数校验拒绝外部参数形状。
- 不允许外部工具名与 DSH 真实工具名冲突造成误执行：合成定义只存在于 AAID preset 作用域，且 `execute` 只读缓存结果。

---

## ADR-005：适配器的回合状态机（确认）

**决策**：每个 DSH 会话对应一个 Paseo agent 会话；适配器维护一个"回放队列"：

- 首次 `stream()`：提取 `options.messages` 中尚未转发的 user 文本 → `handle.send()` 开始外部回合；
- 后续 `stream()`（工具执行后的续跑）：从上次游标继续消费同一外部回合；
- 每次 `stream()` 消费到「下一个需要用户可见的边界」即结束：普通文本/思考持续流出；遇到**工具调用参数完整**时提交该批 tool-call 块并以 `finish` 结束本 step；
- 工具执行期间到达的时间线条目（工具结果、后续文本）留在队列里，由下一次 `stream()` 消费；
- 外部回合结束（`turn_completed`）时提交 `usage` + `finish`；
- `turn_failed` → 以 `finish{kind:'error'}` 或 `LlmError` 结束；
- **DSH 侧取消（`options.signal`）→ 先关闭当前块、再 daemon `cancelAgent`、最后让流抛出**：DSH 只在「流抛出且 signal 已 abort」时把已生成的块记成中断消息（`dsh-agent-loop/src/agent.ts` 的 `interruptedBlocks`），而优雅的 `finish{kind:'aborted'}` 会记下一条**空** assistant attempt，用户眼前的文字就消失了（首轮验收实测：`assistant rows 1→1, text length 6→0`）。取消路径因此不复用正常收尾（`D:src/host/turns.ts` 的 `throwAbort`）。

**证据**：
- Paseo `assistant_message` / `reasoning` 时间线条目承载的是**文本增量**（客户端按 `messageId` 追加）：`ref/paseo/packages/app/src/types/stream.ts` `appendAssistantMessage()`（`text: previous.text + chunk`）。
- `tool_call` 条目按 `callId` 合并、带 `status` 与 `detail`：`ref/paseo/packages/protocol/src/agent-types.ts`。
- 回合边界事件：`turn_started` / `turn_completed` / `turn_failed` / `turn_canceled`（同上）。

---

## ADR-006：权限请求投影为 DSH 原生「提问卡 + 审批意图」（确认）

**决策**：外部 agent 的权限请求（Paseo 时间线里的 `permission_requested`）由 `TurnRegistry` 的订阅在收到时立即处理：用 `ctx.userQuestions.ask({ agent, questions:[…], intent:{kind:'approval', approve, reject} })` 呈现为 **DSH 原生提问卡**，把用户的选择按 label 映射回该 agent 自己的动作 id，再经 `link.respondToPermission()` 回给 Paseo。

- **不用 `ctx.approval`**：那条链回答的是"这个沙箱策略问题是否可以放行"，其语义、策略开关（`ask` / `never`）与审计事件都属于 DSH 自己的工具调用；外部 agent 的授权是它自己的进程在等，混用会把两套语义搅在一起（Paseo 的动作还有 allow/always/reject 变体，本插件按 label 原样呈现）。
- **呈现成提问卡而不是审批卡**：`@deepseek-ai/dsh-client-ui-user-questions` 对 `intent` 的 `approve`/`reject` 提供原生按钮，卡片同样接管 composer、同样写进会话日志、同样能跨刷新恢复；`conversation.approval.card` 是 DSH 工具审批链自有的面，本插件不产生 `approval/request` 事件，因此也不会占用它。
- **在时间线回调里问，而不是在合成工具线程里问**：Paseo 的权限请求与工具调用是两个事件，且并不保证一一对应（同一调用可能连续两次请求）。在订阅回调里判断 `asked` 标记，能把"问过一次"和"还没问"分开；合成工具只负责等待它自己那次调用的结果。
- 没有 live Agent（会话已关、Host 正在关闭）时直接拒绝并说明原因：让一个外部 agent 永久阻塞在没人能回答的问题上比拒绝更糟。

**证据**：`docs/subsystems/user-questions.md`（`intent` 的 `approval` / `plan-review`；agent-scoped 回答的约束）；`dsh-client-ui-user-questions` 的实现只对 `plan-review` 另作渲染，其余 `intent` 落到普通提问卡 + 原生选项按钮；`ref/paseo/packages/server/src/server/agent/providers/acp-agent.ts:4938-4942`（动作 id = provider optionId）。

**待验收**：该卡片必须在验收流水线的真实实例截图中出现（`agent.permission--*`），并验证"点拒绝后回合继续、无悬挂"，见 `docs/ACCEPTANCE.md` §3.1 与 `assert.approval-card` / `assert.approval-resolved`。

---

## ADR-007：计划、通知、选项变化用插件自有 log-only 事件 + 原生风格 Chat 节点（确认）

**决策**：Paseo 的 `todo`（计划）、`notification`（通知）、`mode_changed` / `model_changed` / `thinking_option_changed`（选项变化）、`compaction` 等不属于 tool-call 平面的条目，由 Host 追加**插件自有 log-only 会话事件**（`aaid/*`），Client 注册 Conversation Definition + keyed Chat 渲染器呈现，视觉严格复用 DSH 主题 token 与原生排版。

**证据**：
- `docs/subsystems/session.md`：`SessionEventMap` 可声明合并；插件自有事件是 log-only，"`owner decides whether they belong to an open execution turn`"，且允许出现在 turn 之间。
- `docs/subsystems/conversation.md`：业务自有 Conversation Node 的完整扩展路径（Event Definition → `conversation.chat.node` keyed 渲染器）。
- 活样板：`dsh-client-ui-workflow-run/src/client/{workflow-definition.ts,index.ts}`（`ChatNodeDataMap` 合并 + `ctx.uiConversation.events.register` + `ctx.slots.register({ name: 'conversation.chat.node', key })`）。

---

## ADR-008：模型/agent 选择复用 DSH 原生模型选择器（确认）

**决策**：不做 Paseo 式的两段选择器。模型选择的 provider 分组即"agent 分组"：

- provider 路由 id：`aaid-<agent>`；provider 显示名：Paseo provider 的 `label`（如 `Codex`、`Claude Code`）；
- `listModels(provider)` 返回该 agent 的模型目录（来自 Paseo `providers.listModels`）；
- "自动继承上次所选"由本插件补上（ADR-011）：实测 DSH 的新会话仍从部署默认模型起步，`session/selectModel` 只改当前会话，因此"新会话沿用上次的 agent"必须由插件实现。

**证据**：`dsh-client-ui-model-selection/src/client/{directory,catalog}.ts`（按 provider 分组的目录与 `session.selectModel` 提交）；`test/inherit-selection.test.mjs`（继承规则的单测）。

**修正（2026-12-09）**：ADR-008 原来断言"继承由 DSH 的默认模型提供"，实测不成立——新建会话落在部署默认模型（CI 里是一个普通聊天模型），所以一个全新的 AAID 会话第一次发消息时根本不在外部 agent 路由上。继承改为插件自己负责，见 ADR-011。

---

## ADR-009：v0.1.0 明确不做（用户指定）

- 不向外部 agent 注入 MCP 工具；
- 不向外部 agent 注入额外系统提示词/persona；
- 不做 Paseo 式 agent 工作台（多 agent 并排、队列工作台、终端内嵌、worktree 管理、archive 管理）；
- 不做移动端/桌面端特化 UI。

后续版本若做，必须先在 ADR 中记录与 DSH 原生面的语义冲突处理方式。

---

## ADR-010：配置与凭据（确认）

**决策**：

- 插件 `Config`（cordis schema）只放非敏感、可出现在 `cordis.patch.yml` 的字段：daemon URL、启用 agent 列表、每个 agent 的默认模式、并行工具数等；
- **daemon 密码从不进配置文件**：`daemonPasswordEnv`（默认 `PASEO_PASSWORD`）只声明"去哪个环境变量取"，值在拨号那一刻读，日志与状态文件里只出现变量名；
- 两个部署事实（`daemonUrl`、`enabledAgents`）额外接受环境变量覆盖（`AAID_PASEO_URL`、`AAID_ENABLED_AGENTS`）。理由是它们不是用户状态，而是容器/CI 在 profile 存在之前就知道的事实；自动化跑测试时不该去猜 profile 把设置存在哪；
- 会话与外部 agent 的绑定**不写会话日志之外的开关**，而是写插件自管状态文件 `$DSH_HOME/all-agents-in-dsh/state.json`。原因见 ADR-005：适配器在任何日志读取合法之前就必须知道这个会话绑定的是谁；
- `enabledAgents` 与 `daemonUrl` 是 `.volatile()` 字段：设置页改完即时生效，不需要重载 profile。

**证据**：`src/host/config.ts`（schema 与 env 覆盖）、`src/host/state.ts`（原子写、`MAX_BINDINGS` 上限）、`src/host/service.ts`（`syncRoutes` 按目录增删路由）。

---

## 系统地图（实现导航）

### 数据流

```
浏览器（DSH 原生聊天 + 本插件三个小面）
   │  POST /aaid/action        GET /aaid/status · /aaid/session
   │  GET  /aaid/events (SSE)
   ▼
Host 插件 ctx.aaid  ─────────────────────────────────────────────┐
   │  llm.registerAdapter(['aaid-codex', …])                     │
   │  tools.setExecutor（只在 AAID preset 作用域内）              │
   ▼                                                             │
DSH agent loop ──stream()──► AaidLlmAdapter ──► TurnRegistry ─────┘
                                   │                  │
                                   │                  ▼
                                   │            PaseoLink ──► Paseo daemon ──► codex / claude / … CLI
                                   ▼
                        StreamChunk（文本 / 思考 / 工具调用 / 用量 / finish）
```

工具调用那条边是回流的：外部 agent 的工具调用先到 `TurnRegistry`，再由适配器作为 `tool-call` 块交给 DSH；DSH 用 synthetic 工具名（`aaid_shell` 等）调度，preset 作用域的 `AaidToolExecutor` 把外部已经发生的结果结算成 `tool/result` 事件——卡片因此是原生的，且**不可能重放副作用**。

### 模块职责

| 模块 | 只负责这件事 | 不允许知道 |
| --- | --- | --- |
| `src/index.ts` | 行级 Config 与注入声明 | 任何协议细节 |
| `src/host/service.ts` | `ctx.aaid`：生命周期、路由、SSE、目录→路由同步 | 时间线如何翻译 |
| `src/host/paseo/link.ts` | 一条 daemon 连接（拨号、重连、请求、订阅帧） | 谁在用它 |
| `src/host/paseo/model.ts` | Paseo 协议类型的唯一入口与守卫 | 业务逻辑 |
| `src/host/catalog.ts` | daemon 目录 → agent/provider 视图，含磁盘缓存回退 | 回合状态 |
| `src/host/turns.ts` | 一次外部回合的状态机：转发、排队、边界、取消、等待工具结算 | 渲染 |
| `src/host/adapter.ts` | DSH `LlmAdapter`：路由、模型、辅助调用短路 | 外部协议 |
| `src/host/translate.ts` | Paseo 时间线/工具细节 → DSH 事件与卡片 meta | 连接与生命周期 |
| `src/host/sink.ts` | 会话级 `plugin:*` 记录的写入与投影 | 时间线解析 |
| `src/host/executor.ts` | synthetic 工具的结算（只在 preset 作用域） | 外部进程 |
| `src/host/permissions.ts` | 权限请求 → 原生审批卡 | 其它 UI |
| `src/preset/index.ts` | 选择 preset 作用域的 executor | 具体工具 |
| `src/client/*` | 原生 slot 内的显示、设置页、SSE 消费 | daemon 与凭据 |
| `src/shared/*` | 两半共用的常量、路由名、事件名、工具名 | 任何一侧的实现 |

### 生命周期

1. 行 apply → `ctx.plugin(AaidHost)`；`start()` 读状态文件（失败即空状态）、挂路由、订阅 link/catalog 变化，`connectOnStart` 为真时异步拨号（失败只记 warn，不阻断 DSH 启动）。
2. 目录变化 → `syncRoutes()` 增删 provider 路由：daemon 掉了，选择器里就没有这些 agent；daemon 回来，路由自动回来。
3. 一次 `stream()` = 一个 DSH step：转发未发送的用户消息 → 消费队列到下一个工具调用边界或回合结束。队列由 Paseo 的 timeline 订阅驱动。
4. 空闲看门狗（默认 15 分钟）只对"这一步之后还没有任何事件"生效，且定时器 `unref()`，不会拖住进程退出。
5. 行 dispose → `stop()`：关订阅、关 SSE、清路由、等状态文件落盘、断开 daemon。

### 验证分层

| 层 | 跑在哪 | 覆盖 |
| --- | --- | --- |
| 单元测试（`test/*.test.mjs`） | 主 CI，每次 push | 纯函数、状态文件、YAML 打包契约、client bundle 外壳、ACP fixture 自身协议 |
| 类型检查与构建 | 主 CI | 两个 TS 工程（host / client）、tsdown 产物 |
| 验收 e2e（`.github/workflows/acceptance.yml`） | **独立工作流**，`workflow_dispatch` / 定时，绝不进入主 CI 线 | 真实 daemon + 真实 CLI + 网关 + 真实 DSH 页面截图 |

验收工作流的存在理由是"证明能力"，不是"防止回归"；主 CI 必须保持廉价与确定，所以它不碰浏览器、不碰 daemon、不碰密钥。

---

## ADR-011：新会话沿用上次选的 agent / 模型（补实现）

**背景**：用户要求第 3 步"选 agent 与模型的方式与 Paseo 一致（自动继承上次选择）"。DSH 的新会话从部署默认模型起步，且预设声明（`PresetDefinition`）没有 model 字段，所以"记住上次"没有现成的宿主能力可用。

**决策**：浏览器半边在 `src/shared/inherit-selection.ts`（纯规则，可单测）+ `src/client/inherit-selection.ts`（localStorage 与服务装配）里实现：

- 只对**空会话**（还没发过第一条消息）且 `projectionValues.agentPreset === 'aaid'` 的会话生效；
- 只在该会话当前的选择**不是** `aaid-*` 路由时写入；
- 通过 `ctx.modelDirectories.directoryFor(sessionId).select(...)` 写入——这是所有模型选择入口共用的那一份目录状态，所以 composer chip、`/model` 弹窗与 Host 侧选择保持一致；
- 记住的一对在选择被观察到是 `aaid-*` 路由时更新（既覆盖继承来的，也覆盖手动选的），存 `localStorage` 键 `all-agents-in-dsh:last-selection`；
- 每个会话最多尝试一次（失败也记，避免宿主拒绝时反复重试）；
- `ctx.inject(['sessions','modelDirectories'], …)`：没有模型选择插件的 DSH 构建上，整块跳过，浏览器半边其余部分照常工作。

**为什么不放在 Host**：适配器只在 `stream()` 被调用时才知道自己属于哪个会话，那时会话已经在跑，改写模型选择属于越权；而"哪个 agent 上次被用"是浏览器用户状态，不是部署配置。

**证据**：`test/inherit-selection.test.mjs`（空白/非空白、已是 `aaid-*`、无记忆、已尝试、无 scope 重试）；`docs/ACCEPTANCE.md` §「新会话继承」。
