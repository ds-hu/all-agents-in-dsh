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
- `turn_failed` → 以 `finish{kind:'error'}` 或 `LlmError` 结束；DSH 侧取消（`options.signal`）→ 调 daemon `cancelAgent` 并结束流。

**证据**：
- Paseo `assistant_message` / `reasoning` 时间线条目承载的是**文本增量**（客户端按 `messageId` 追加）：`ref/paseo/packages/app/src/types/stream.ts` `appendAssistantMessage()`（`text: previous.text + chunk`）。
- `tool_call` 条目按 `callId` 合并、带 `status` 与 `detail`：`ref/paseo/packages/protocol/src/agent-types.ts`。
- 回合边界事件：`turn_started` / `turn_completed` / `turn_failed` / `turn_canceled`（同上）。

---

## ADR-006：权限请求投影为原生审批卡（待实测）

**决策**：外部 agent 的权限请求（`permission_requested`）在**工具执行线程**里被等待中的合成工具捕获，通过 `ctx.userQuestions.ask({ agent, intent: 'approval', ... })` 呈现为 DSH 原生审批卡；用户选择映射回 `AgentPermissionResponse` 调 `handle.respondToPermission()`。

- 不使用 `ctx.approval`：外部 agent 的授权语义（allow/deny + 动作变体 + 建议规则）与 DSH 的 sandbox/approval 策略不同源，混用会把两套语义搅在一起。
- 合成工具的 `exec.agent` 提供 live Agent，满足 Web 回答端"必须携带 live Agent scope"的前置条件。

**证据**：`docs/subsystems/user-questions.md`（intent `approval` / `plan-review`；agent-scoped Web answering 的约束）；`dsh-tools/src/pipeline.ts`（`ToolRunContext.agent`）。

**待实测**：在适配器/工具线程内 `ask()` 是否能被浏览器端渲染（Knowledge Map 记录过"宿主收下问题但不渲染"的坑）。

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
- "自动继承上次所选"直接由 DSH 的 `agentDefaultModel`（`session/selectModel` 后台保存默认值）提供，不重复实现。

**证据**：`dsh-api-session-controller/src/commands.ts` `selectModel()`（保存默认值）；`docs/subsystems/session.md`（模型选择持久化）；`dsh-client-ui-model-selection`（按 provider 分组的目录、badge、搜索）。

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

- 插件 `Config`（cordis schema）只放非敏感、可出现在 `cordis.patch.yml` 的字段：daemon URL、启用 agent 列表、每个 agent 的默认模式等；
- daemon 密码（如有）走 `ctx.credentials`；
- 插件的"启用/禁用 agent"等用户设置以插件自管状态文件 + `Config` 双写策略实现（`Config` 保证可声明/可诊断，状态文件保证运行时修改不需重载 profile），具体实现见 `docs/ARCHITECTURE-CONFIG.md`。

**证据**：`docs/subsystems/credentials.md`；plugin-development 参考中"profile patch 会被改写"的注意事项。
