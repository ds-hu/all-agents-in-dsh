# `all-agents-in-dsh` 架构大重构完整执行计划

> **定位一句话**：把 **Paseo 的 Agent-Daemon 能力与用户可见前端语义** 干净地嵌入 **DSH 的独立 Preset（`aaid`）** 中——**与 DSH 原生预设 100% 语义互不干扰**；与 DSH 语义一致的界面直接复用 DSH 原生组件与事件协议；与 DSH 语义不同的交互不硬套、不全局劫持，而是以 DSH 视觉风格（`--dsw-alias-*` Token）在作用域内独立呈现。

---

## 一、现仓核心问题总诊断（为什么必须大重构）

经过对 DSH `0.2.2-rc.5` 实装源码、[ref/dsh-ntr](../ref/dsh-ntr)、[ref/paseo](../ref/paseo) 及当前 `all-agents-in-dsh` 全仓（88 个源码文件 / 22,532 LOC）的深度审计，当前实现不是“局部 bug”，而是**底层抽象选错导致整套系统在每一层都在对抗 DSH**，进而产生了严重的跨预设语义污染与大量运行期硬故障：

### 1.1 四大架构级根因

| # | 架构根因 | 当前实现机制 | 引发的系统性后果 |
|---|---|---|---|
| **R1** | **用“全局 LLM Adapter + 合成工具执行器 + 回放队列”硬套自主编码 Agent** | [adapter.ts](../src/host/adapter.ts)、[turns.ts](../src/host/turns.ts)（1,486 行）、[executor.ts](../src/host/executor.ts)、[prompt-capture.ts](../src/host/prompt-capture.ts) | `aaid-*` 路由泄露进全局模型目录 → 被迫写 `adoptPreset`（静默不可逆劫持普通会话）、`model-guard.ts`（事后回滚）、`PromptCapture`（全局截获 `llm/stream`）、60ms 工具批处理等待窗；最终导致恢复断链、附件死循环重发、空尾步等一整串状态机缺陷。 |
| **R2** | **全站永久替换 3 个 `single` 槽位与全局触发源，破坏 DSH 原生预设** | [seats/index.ts](../src/client/seats/index.ts#L68-L133)、[approval/index.ts](../src/client/approval/index.ts#L122-L146)、[intake/source.ts](../src/client/intake/source.ts#L41-L77) | 全局抢占 `conversation.input.model`（`-10`）、`conversation.input.permission`（`-10`）、`conversation.approval.detail`（`-1`），被迫手写 ~3,200 行劣质版原生模型/权限选择器；**直接孤立 `conversation.input.model.options` 子槽导致原生会话中的 Agent Teams 等插件功能消失**；在每个非 AAID 会话敲 `/` 都会卡死 8 秒。 |
| **R3** | **复用与自绘边界完全颠倒** | [tool-views.tsx](../src/client/tool-views.tsx)（739 行）、[approvals.ts](../src/host/approvals.ts)（908 行）、[session-structures.ts](../src/host/session-structures.ts) | **该复用原生却自绘/错用**：发明 8 个 `aaid_*` 假工具导致 Shell 输出被完全吞掉；把 `AskUserQuestion` 硬塞进 Shell 审批卡且丢弃自由文本问题；伪造不可点击的 `mode: 'external'` 子代理条目，完全没接 Paseo 的 `fetchProviderSubagentTimeline` 与实时更新。<br>**该独立语义却和原生硬撞**：队列与原生 `QueueDock` 双轨打架且无法从输入框入队；回溯只改 Paseo 不改 DSH 造成历史脑裂；派生是假草稿粘贴。 |
| **R4** | **违反 DSH 官方插件契约与工程失控** | [tsdown.config.mjs](../tsdown.config.mjs#L28)、[native-events.ts](../src/host/native-events.ts)、[catalog.ts](../src/host/catalog.ts#L244-L245) vs [sink.ts](../src/host/sink.ts#L239-L241)、[service.ts](../src/host/service.ts#L684-L712) | 17 个前端文件直接导入 DSH 明确禁止的 `@deepseek-ai/dsh-client-ui-primitives`；`state.json` 双写互相覆盖；5 份 `<style>` 无清理泄漏；`/aaid/*` 绕过 `/api` 鉴权并硬编码 loopback 403；`.volatile()` 配置零监听；文档 ADR-006/007/008/009 与 ADR-012~016 及代码多处自相矛盾。 |

### 1.2 现仓已实证的高危运行期缺陷清单（重构验收必须逐条消灭）

1. **Shell 工具输出 100% 丢失**：[tool-views.tsx](../src/client/tool-views.tsx#L420) 写 `resultText ?? shell.output`，而 [executor.ts](../src/host/executor.ts#L114) 永远把命令摘要写入 `resultText`，导致终端卡片把命令本身当成 stdout 显示。
2. **所有原生会话敲 `/` 卡死 8 秒**：[intake/source.ts](../src/client/intake/source.ts#L61-L76) 与 [intake/commands.ts](../src/client/intake/commands.ts#L71-L152) 不判预设就等 `commandsStatus` 变 `ready`，原生会话永远不发布该状态，每次按键干等 `COMMAND_WAIT_MS = 8000ms`。
3. **跨重启会话恢复双重失效**：[turns.ts](../src/host/turns.ts#L1265-L1268) 在 `openAgent()` 前发布绑定且成功后不再回写 `paseoAgentId`；即便回写了，`forwarded` 仅在内存（[turns.ts](../src/host/turns.ts#L370)），恢复后会把整段历史所有用户消息拼接起来重发一遍。
4. **首轮附件在后续每一轮被重复上传并发送**：[prompt-capture.ts](../src/host/prompt-capture.ts#L425-L440) 向后扫描整份 `options.messages` 却不在上一条 assistant 消息处截断；纯图片/纯文件消息则因 `text.length === 0`（[turns.ts](../src/host/turns.ts#L478-L482)）被静默丢弃并挂死 15 分钟。
5. **Daemon 瞬时失败永久锁死会话**：[turns.ts](../src/host/turns.ts#L1248-L1327) 先入 `sessions` 表再 `openAgent()`，失败后重试走 `reconcile()` 不再建代理，之后每次发消息均在 `try/catch` 外抛出未捕获异常。
6. **`state.json` 双写覆盖竞态**：[catalog.ts](../src/host/catalog.ts#L244-L245) 与 [sink.ts](../src/host/sink.ts#L239-L241) 各自持有启动期快照互写，刷新目录会抹掉新会话绑定，写绑定会抹掉新目录。
7. **原生模型目录与全局默认模型被污染**：[inherit-selection.ts](../src/shared/inherit-selection.ts#L231-L244) 调用 `modelDirectories.select()` 会顺带写 DSH 全局默认模型；[service.ts](../src/host/service.ts#L628-L649) 的 `adoptPreset()` 错传 `agent`（而非 `agent.ctx`）且一经切换永不可逆。
8. **审批/提问卡多处失效**：[api.ts](../src/client/api.ts#L541) 丢弃 `options.length === 0` 的纯文本提问；[approvals.ts](../src/host/approvals.ts#L311-L336) 120s 超时在用户阅读中途把审批卡切变成提问卡；`browserAttached` 只看全局 SSE 连接数导致后台会话空等 120s。
9. **后台任务停止按钮完全无效**：[background-pill.tsx](../src/client/turn/background-pill.tsx#L86-L95) `<Menu onSelect={() => setOpen(false)} />` 忽略选中项，点击只关闭菜单。
10. **设置页与侧栏故障**：关闭最后一个启用的 Agent 写入 `enabledAgents: []` 触发“全部启用”（[catalog.ts](../src/host/catalog.ts#L125-L130)）；`.volatile()` 配置未订阅变更；侧栏对每个原生会话每 1.5s 刷一次 `/aaid/session` HTTP 404 风暴。

---

## 二、目标架构与核心设计原则

### 2.1 五条架构铁律

1. **Preset 绝对语义隔离（Zero Cross-Preset Interference）**
   - `all-agents-in-dsh` 对 DSH 原生预设（`standard` / `ptc` / `minimal` 及用户自定义预设）保持**零存在感**：全局模型列表不出现 `aaid-*`、全局默认模型永不被改写、`conversation.input.model.options`（如 Agent Teams）永不被破坏、原生 `/` 与 `@` 零延迟透传、非 AAID 会话零 `/aaid` 网络请求与 404。
   - 唯一真相源判定是否为 AAID 会话：**DSH 原生 `agentPreset` 投影**（Host：`ctx.agentPresets.composedPreset(agent.ctx)` / `presetForSession(session)`；Client：`useProjection('agentPreset') === 'aaid'`）。绝不再用“选了某模型路由就反向劫持预设（`adoptPreset`）”。
2. **执行平面直驱：Preset 作用域 `agent/pre-step` 直接驱动 Paseo 回合**
   - 经对 DSH `0.2.2-rc.5` 源码（`dsh-agent-loop/src/agent.ts:289-439`、`dsh-agent/src/index.ts:27`）核实：**`agent/pre-step` 是严格绑定 Preset 作用域的 waterfall（`scopeTarget(agent, agent)`）**。
   - 在 `preset-aaid` 内拦截 `agent/pre-step` 直接驱动 Paseo 回合，并通过官方公开的 `emitAgentEvent(ctx, agent, 'agent/assistant-stream', { frame })` 与标准 `session.append(...)` 写入 DSH 原生事件，**彻底废除**：
     - 全局 `aaid-<kind>` LLM provider 路由
     - 合成工具执行器 `AaidToolExecutor`
     - 1,486 行的 `EventQueue` 步切分回放状态机
     - 全局 `llm/stream` 窃听器 `PromptCapture`
     - `ModelGuard` 事后回滚与 `adoptPreset`
   - 仅保留**一个不可见的内部静默 Adapter**（`ctx.llm.registerAdapter(['aaid'], silentAdapter)`，其 **`listModels('aaid')` 恒返回 `[]`**），只用于满足 DSH 两个内部前置校验：① `commands.ts:352` 图片上传准入（`inputModalities: ['text', 'image']`）；② `agent.ts:294` 零配置 DeepSeek Key 时 `preStep` 不报错及 `purpose: 'session-title'` 本地安全兜底。
3. **UI 复用边界：同语义直接复用原生，异语义 DSH 风格自绘**
   - **能用 DSH 原生事件直接触发原生渲染的，一行自定义 UI 都不写**（流式 Markdown、思考折叠、标准 8 类编码工具卡、`AskUserQuestion` 提问卡、标准计划审查/审批卡、Todo 坞、压缩行、子代理头药丸与右侧栏对话页、附件栏、停止键、原生分支 Fork）。
   - **语义与 DSH 不同的，绝不强行塞进错位原生控件或全局改写原生槽**（Paseo Agent/Model/Thinking 选择器、Paseo Mode 与动态 Provider 特性控件、Paseo 上下文占用环与账号限额、Paseo 单队列与插话、多选项审批/计划卡、后台任务、能力门控的 Rewind、Diff/Review 与 Worktree 选项），全部用纯 React + `--dsw-alias-*` CSS Token 在**加法槽位**渲染。
4. **严守 DSH 官方插件契约**
   - 前端 **0 处**导入 `@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-dockkit`（`tsdown.config.mjs` externals 仅保留 `react` / `react/jsx-runtime` / `react-dom` / `react-dom/client` / `@deepseek-ai/cordis` / `zod`）。
   - **不再调用**实验性 `appendPluginRecord()`，不向 Session 日志写入非法自定义事件类型；插件自有持久化归口**单一权威存储模块**（优先 `ctx.storage` / 原子化单写者 JSON 存储）。
   - Host↔Client 通信全部走 DSH 鉴权围栏内通道（`ctx.sessionProjections` + `ctx.connection` RPC / `/api/aaid/stream` SSE），支持局域网/反向代理/远程 WebUI；凭证走 `ctx.credentials`。
   - 前端仅维护一份 `ctx.effect` 托管的样式表，热重载/卸载自动移除 `<style>`。
5. **显式状态机 + 按独立变化原因适度解耦**
   - 吸收 [ref/dsh-ntr/docs/plan/implicit-state-machines.md](../ref/dsh-ntr/docs/plan/implicit-state-machines.md) 教训：连接、会话绑定、回合流、待处理交互、子代理镜像、前端模式裁决全部使用**可辨识字面量联合类型 + 纯状态转移函数**，禁用重叠布尔标记。
   - 不做大而全 God Object，也不做过度抽象：按独立变化原因划分模块，消除跨层复制粘贴。

### 2.2 目标系统架构与数据流

```mermaid
flowchart TB
  subgraph Browser["DSH Web / Desktop 浏览器"]
    NativeUI["DSH 原生聊天 / 工具卡 / 提问卡 / 审批卡工厂 / Todo 坞 / 子代理栏 / 附件栏 / Branch"]
    AaidUI["AAID 作用域前端 (纯 React + --dsw-alias-*)\nAgent·Model·Thinking / Mode·Controls / Queue / ContextMeter / Rewind / Settings"]
    SeatGate["Dynamic Seat Gate (仅 agentPreset === 'aaid' 时隐藏原生 Model/Permission，切走即 standDown 释放)"]
  end

  subgraph DshHost["DSH Host (Cordis)"]
    SessionLog["DSH Session Log (原生事件: user/message, step/*, assistant/message, tool/call+result, todo/write, compaction/*, subagent/*)"]
    Projection["ctx.sessionProjections (wire.view) + ctx.userQuestions + ctx.subagents"]
    SilentAdapter["SilentLlmAdapter ('aaid', listModels=[])\n仅服务图片准入与 session-title"]
    subgraph PresetScope["preset-aaid 独立作用域 (对 native presets 不可见)"]
      TurnDriver["PaseoTurnDriver (agent/pre-step)\n直驱回合 + emitAgentEvent 流式帧 + 附件直通 + Steer/Queue"]
      SubagentMirror["SubagentMirrorManager\n镜像为真实 DSH 子会话 (one-shot / continuable)"]
      InteractionBridge["InteractionBridge\n统一经 ctx.userQuestions.ask 驱动四类交互"]
    end
    AaidHost["AaidHost Service\nHostPool(PaseoLink) / BindingStore / ControlPlane / Connection RPC+SSE"]
  end

  subgraph Paseo["Paseo Daemon (独立进程，免疫 DSH HMR)"]
    Providers["Claude SDK / Codex AppServer / OpenCode / Pi / OMP / Muse / ACP (Cursor·Agy·Kiro...)"]
  end

  Browser <-->|"DSH Native Remote + /api/aaid/* (已鉴权)"| DshHost
  TurnDriver --> SessionLog
  TurnDriver --> Projection
  TurnDriver <--> AaidHost
  SubagentMirror --> SessionLog
  SubagentMirror <--> AaidHost
  InteractionBridge --> Projection
  InteractionBridge <--> AaidHost
  AaidHost <-->|"@getpaseo/client WebSocket"| Paseo
  Paseo <--> Providers
```

### 2.3 关键架构决策对比（旧 AAID vs `ref/dsh-ntr` vs 新 AAID）

| 维度 | 当前 AAID（已失败） | `ref/dsh-ntr`（ACP 参考） | 重构后新 AAID（Paseo 基座） |
|---|---|---|---|
| **回合驱动** | 全局 `aaid-*` `LlmAdapter` + 假 `AaidToolExecutor` + 60ms 队列 | `acp` `LlmAdapter` + `acp-guard` 分段切步 + 单虚拟工具 `dsh_ntr__acp_tool_call` | **Preset 内 `agent/pre-step` 直驱** + 隐藏静默 `aaid` Adapter（`listModels=[]`）；零假工具执行器、零 `PromptCapture`、零 `Auto` 审查冲突 |
| **原生预设隔离** | 永久全局抢占 3 个 `single` 槽 + 全局模型泄露 + `adoptPreset` | 动态 `claim` + `standDown` 释放；`listModels=[]`；`agentDefaultModel` 守卫 | **全面继承 `dsh-ntr` 的零污染隔离纪律**，且用 `useProjection('agentPreset')` 彻底消灭 404 风暴与 8s `/` 挂起 |
| **工具卡渲染** | 8 个 `aaid_*` 自绘卡片（吞掉 Shell stdout，导入禁用 primitives） | 单虚拟工具 + 自绘 `AcpToolRow` + 只读 NTR Tab | **标准 8 类工具直接写入 DSH 原生名与原生 `meta`（零自定义渲染代码）**；仅 Paseo 专属工具注册轻量 `tool.call.toolview` |
| **权限与提问** | 自建 `ApprovalBridge` + 120s 超时切换 + 劫持 `approval.detail` | 自绘 `PermissionDock` / `ElicitationDock`（无原生提问卡复用） | **统一经 `ctx.userQuestions.ask()`**：提问直复用原生 `QuestionComposer`；简单计划直复用 `PlanReviewPanel`；标准工具权限按 `dsh-cua` 范式直复用 `conversation.approval.card`（零碰 `approval.detail`）；多选项扩展卡用 DSH 风格呈现 |
| **Subagent** | 假 `mode: 'external'` 条目，不可点击、无流、无交互 | 3 套厂商私有黑客（CodeBuddy `_meta`、Agy JSONL、OpenCode SQLite）+ 自绘浮层 | **吃透 Paseo 统一子代理协议**（`listProviderSubagents` + `agent.provider_subagents.update` + `fetchProviderSubagentTimeline` + Paseo 托管子代理），**镜像为真实 DSH 子会话**，直接获得原生头部树、点击展开、右侧栏分屏、实时流与可交互续聊 |
| **HMR 与稳定性** | 重启丢 `paseoAgentId`、重发全量历史、5 份样式泄漏 | 需整套 `SaveGate` + `HmrGuard` 保护子进程 | **Paseo Daemon 进程天然免疫 DSH HMR** + 单一原子 `BindingStore` + 显式状态机 |

---

## 三、Paseo 用户可见前端 → DSH 承载映射总表

下表将 [ref/paseo/packages/app/src/](../ref/paseo/packages/app/src/) 的全部用户可见功能按**“复用原生 / DSH 风格自绘 / 显式排除”**逐项定责：

### 3.1 A 类：与 DSH 语义一致 → 直接复用 DSH 原生界面（零自绘）

| Paseo 能力 | Paseo 数据源 | DSH 原生承载（事件 / 服务 / 组件） | 关键实现契约 |
|---|---|---|---|
| **用户气泡 / 流式 Markdown / 代码高亮 / 数学 / Mermaid / 文件链接** | `user_message`、`assistant_message` | `user/message`、`agent/assistant-stream`（`emitAgentEvent`）、`assistant/message` → 原生 `AssistantNodeView` | 复用 `AssistantStreamAttempt` 帧协议；中断时提交 `interrupted: true` 保留已生成正文。 |
| **思考过程折叠行** | `reasoning` | `StreamChunk` `reasoning-delta` → 原生 `ReasoningRow` | 零自定义 UI。 |
| **Shell 工具卡** | `ToolCallDetail` `shell` | `tool/call` + `tool/result`（wire name: **`bash`**）→ 原生 `BashRow`（`TerminalBlock`） | `args: { command, description: firstLine(command), workdir }`（必须带非空 `description`，否则 DSH 判定为 persistent 降级）；stdout + 尾部 `\n[exit code: N]` 写入结果正文，`meta: { cwd }`。 |
| **读文件工具卡** | `ToolCallDetail` `read` | wire name: **`read`** → 原生 `ReadRow`（`ReadBlock` + 原生点击 `openFile`） | `args: { file_path, offset?, limit? }`；`meta: { path, offset, lines, totalLines, lang? }` 且正文满足 DSH `<path>...</path>\n<type>file</type>\n<content>\n...\n</content>` 契约。 |
| **改/写文件 Diff 卡** | `ToolCallDetail` `edit` / `write` | wire name: **`edit`** / **`write`** → 原生 `FileMutationRow`（`DiffBlock` + 原生打开文件） | `edit` 写 `meta: { path, diffs: [{ path, oldText, newText }] }`（若仅有 `unifiedDiff` 则在 Host 侧解析为 `oldText/newText` 或降级 `paseo_diff`）；`write` 写 `{ path, oldText: null, newText }`。 |
| **代码/文件搜索卡** | `ToolCallDetail` `search` (`grep`/`glob`/`search`) | wire name: **`grep`** / **`glob`** → 原生 `SearchRow`（`SearchBlock`） | `grep` 写 `meta: { shape: 'matches', truncated, total, files }`；`glob` 写 `meta: { shape: 'paths', truncated, total, paths }`。 |
| **网页搜索与抓取卡** | `ToolCallDetail` `search` (`web_search`) / `fetch` | wire name: **`web_search`** / **`web_fetch`** → 原生 `WebRow`（`WebBlock`） | `web_search` 写 `meta: { truncated, sources }`；`web_fetch` 写 `meta: { truncated, url, statusCode }` + 正文。 |
| **Agent 反问表单（AskUserQuestion）** | `permission_requested` (`kind: 'question'`) | **`ctx.userQuestions.ask()`** → 原生 `QuestionComposer` | 完整映射 `question`、`header`、`options`（含 `description`）、`multiSelect`、自由文本（含 `options: []` 无选项开放提问！）；回传 `{ behavior: 'allow', updatedInput: { ...input, answers } }`。 |
| **标准计划审批（2 按钮场景）** | `permission_requested` (`kind: 'plan'`) 且仅含 Approve/Dismiss | **`ctx.userQuestions.ask({ intent: { kind: 'plan-review', approve } })`** → 原生 `PlanReviewPanel` | 完整保留原生侧栏计划预览体验；若 Provider 给出 ≥3 个不同执行模式按钮（如 Claude ExitPlanMode），则交由 B 类 DSH 风格扩展卡渲染。 |
| **标准工具审批（Allow / Always / Reject）** | `permission_requested` (`kind: 'tool'`) 且动作落在 2~3 键 | **`ctx.userQuestions.ask({ intent: { kind: 'approval', approve, reject, always?, subject? } })`** + `dsh-cua` 范式 `renderFactorySlot('conversation.approval.card')` | 严禁传 `callId`、严禁覆写 `conversation.approval.detail`；把格式化后的命令/路径/Diff 放入 `description`，与原生审批零冲突且刷新/无头可恢复。 |
| **Todo / 任务清单** | `todo` (`AgentTaskItem[]`) | `todo/write` → 原生 `TodoDock`（`TodoPanel`） | 由 Host 侧记录该会话最新非空任务快照（持久化随会话绑定/重新附着自动同步），在 `turn/start` 后仅当存在未完成项时重放一次。 |
| **上下文压缩标记** | `compaction` (`loading` / `completed`) | `compaction/start` + `compaction/end` → 原生压缩节点 | 使用 DSH 已知事件类型，零自定义行。 |
| **Subagent 列表、面包屑与子对话查看/交互** | `listProviderSubagents` + `agent.provider_subagents.update` + `fetchProviderSubagentTimeline` + Paseo 托管子代理 | **真实 DSH 子会话** + `subagent/descriptor` v3 + `subagent/catalog` → 原生 `SubagentCatalogAction`、`SubagentHeaderLineage`、`SidebarChatTab`、`SubagentReadOnlyComposer` | Provider 只读子代理用 `mode: 'one-shot'`（原生只读查看 + 实时流 + 右侧栏打开 + 嵌套树）；Paseo 托管可交互子代理用 `mode: 'continuable'`（支持直接在子会话内继续发消息与中断）。 |
| **附件选择、拖拽、粘贴与上传** | `images`、`uploaded_file` | 原生 `ComposerAttachments` → `agent/pre-step` 直接读取 `claimed` 中原始 `ImageBlock`/`FileBlock` | 彻底删除 `PromptCapture`；仅对本轮 `claimed` 附件调用 `ctx.attachments.readImage` / `readFileStream` + `link.uploadFile`，永不重复上传历史附件。 |
| **中断当前轮 / 原生分支 Fork / 工作区 CWD / 单轮 Token 用量** | `cancelAgent`、`buildAgentForkContext`、`cwd`、`usage` | 原生 Stop 键（`signal`）、原生 TurnTail Branch 键（`session.fork`）、原生工作区选择（`ctx.workingDirectory`）、`assistant/message.usage` | 修正 `inputTokens` 计算（区分含缓存总量与未缓存增量，依据 provider 语义对齐 DSH 4 桶不相交约束）。 |

### 3.2 B 类：与 DSH 语义不同 → DSH 风格独立组件（纯 React + `--dsw-alias-*`）

| Paseo 能力 | 为什么不能直接复用 DSH 原生面 | 落位槽位（全加法/动态门禁） | 交互与功能规格 |
|---|---|---|---|
| **Paseo Agent + Model + Thinking 选择器** | DSH `ModelSelect` 绑定全局 LLM 目录且写全局默认模型；Paseo 是「Host → Provider(Agent) → Model → ThinkingOption」四层且支持记住上次选择与按策略锁定或 Provider Handoff | **`conversation.input.right`**（动态隐藏 AAID 下的 `conversation.input.model`） | 首轮前选 Agent + Model + Thinking（自动继承上次选择，存插件设置/localStorage，绝不碰 `modelDirectories`）；首轮后支持同 Agent 切 Model/Thinking（`setModel`/`setThinking`），并可选支持 Paseo 原生 **Switch Provider Handoff**（`agent.provider.switch.request`，默认显式确认后切换，避免误切）。 |
| **Paseo Mode 与动态 Provider 特性控件** | DSH `PermissionSelect` 管的是 DSH 沙箱预设；Paseo 的 Mode（`plan`/`acceptEdits`/`bypassPermissions`/`auto`）与 `AgentOptionControl`（Fast、Service Tier、Plan Mode、Ultracode、Auto-Accept、Copilot Custom Agent）属于远端 Agent 自身能力 | **`conversation.input.left`**（动态隐藏 AAID 下的 `conversation.input.permission`） | **首轮前即可选择**（读 `providers.listModes` + `providers.listControls` 写入会话草稿偏好，创建 Agent 时一次性下发；启动后通过 `applyAgentConfig` / `setMode` / `setOptions` 实时生效）。 |
| **多选项审批 / 多模式计划卡 / 模式切换请求卡** | 原生 `ApprovalCard` 仅有 3 键、`PlanReviewPanel` 仅有 2 键，无法承载 Claude `ExitPlanMode` 4 键或 ACP 多选 `optionId` | **`conversation.composer`**（`chain`，`priority: -2`，仅匹配 `aaid-perm:`/`aaid-plan:`） | 仍由 `ctx.userQuestions.ask()` 驱动生命周期，渲染 DSH 风格卡片（Markdown 计划折叠预览 + 原样 Provider 按钮 + 可选补充说明输入框）。 |
| **Paseo 上下文窗口环 + Provider 指标 + 账号限额** | DSH `ContextMeter` 依赖 `request/header` 启发式拆分；Paseo 直接汇报真实 `contextWindowUsedTokens/MaxTokens`、USD 费用、`sessionMetrics` 与 `usage.list_reports` 账号限额窗口 | **`conversation.composer.dock`**（`id: 'aaid-context-meter'`） | 因不写假 `request/header`，原生 `ContextMeter` 自动不渲染（零 CSS 隐藏黑客）；本组件展示 14px 环形表 + 点击弹层（上下文占比、费用、`sessionMetrics`、账号限额重置时间）。 |
| **Paseo 队列与 Steering 轨道** | DSH 原生 `QueueDock` 只懂 DSH inbox；Paseo Daemon 自身有带 `steer`/`interrupt`/`withdraw`/`held` 的队列（含跨客户端与 Agent 间消息） | **`conversation.input.dock`**（`id: 'aaid-queue'`） | **单队列统一**：AAID 运行中在输入框发消息时，由 `agent/inbox/inserted` 立即截获并转入 Paseo `sendAgentMessage(..., { activeTurnBehavior })`（同时从 DSH inbox 移出，彻底消灭双队列并存！），由 `agent.queue.update` 实时驱动队列轨的「编辑 / 立即插话(steer) / 中断发送 / 撤回」。 |
| **后台任务（Background Work）药丸** | DSH `job_*` 语义不同；Paseo 追踪 Claude 后台 Shell/Monitor、Codex 后台终端、OpenCode PTY | **`conversation.input.left`**（`id: 'aaid-background'`） | 订阅 `agent.background_work.update` 实时推送（告别 15s 轮询）；点击弹出列表并支持正确调用 `stopAgentBackgroundWork`（修复现仓死按钮）。 |
| **斜杠命令（`/`）与技能隔离** | DSH `/` 菜单列出 DSH 内置命令并会拦截 Enter；AAID 会话的 `/` 必须服务于外部 Agent 的 `list_commands_request` | **`ctx.inputTriggers` 会话级门禁包装**（仅在 `agentPreset === 'aaid'` 时激活）+ 必要时 `+` 菜单入口 | 非 AAID 会话 0ms 原样透传；AAID 会话区分 `command` 与 `skill` 两组，选中插草稿、Enter 原样发给 Agent 不被 DSH 劫持；空 `dsh-skill` 隔离掉 DSH Office 技能。 |
| **Paseo 专属工具卡** | `sub_agent`、`worktree_setup`、`plan`、结构化 MCP 工具（`server.tool`）、`plain_text`、`unknown` 无对应原生工具卡 | **`tool.call.toolview`**（仅注册 `paseo_subagent` / `paseo_worktree_setup` / `paseo_plan` / `paseo_mcp` / `paseo_tool` 5 个键） | `paseo_subagent` 点击直接打开对应的真实 DSH 子会话（或右侧栏）；`paseo_mcp` 显示 `server.tool`（升级协议至 `>=0.20.3` 后原生携带）；全部零 `primitives` 导入。 |
| **能力门控的 Rewind（对话 / 文件回溯）** | DSH 日志严格只追加，无就地回滚文件和对话的语义 | **`conversation.chat.turnTail`**（`id: 'aaid-rewind'`） | 严格检查 `agent.capabilities.supportsRewindConversation / Files / Both`（ACP 为 false 时隐藏而非误显示）；执行回溯后记录回溯边界并在 UI 清晰标注被回溯区段 + 同步清除对应记忆，消除历史脑裂。 |
| **Subagent 托管管理操作 & 连接/切换横幅** | Paseo 托管子代理支持 Detach / Archive / Archive Finished；Provider Handoff 与断连需显式告知 | `conversation.session.header.actions.subagent.footer`、`conversation.session.header.actions`、`conversation.input.dock` | 只读信息与原生子代理树融合，不重复画第二份列表；托管子代理行提供 Detach / Archive 按钮。 |
| **会话创建增强（Worktree / Profile / 导入已有 Provider 会话）** | Paseo 支持创建时新建 Git Worktree、选用 Agent Profile、直接导入本机已有的 Claude/Codex/OpenCode 历史会话 | **`conversation.hero.options`**（仅空白 AAID 会话可见） | 首轮前可选：目录/Worktree 隔离 + 起始分支、导入近期 Provider 会话（`fetchRecentProviderSessions` + `importAgent`）。 |
| **Git Changes / Diff & 行级 Review 面板（Phase 6 可选增强）** | Paseo 提供实时工作区 Diff 树、提交记录对比、选中代码行写 Review 评论并自动附带到下一轮 Prompt | **`sidebar.right.pane.tab`**（`key: 'aaid-changes'`）+ `conversation.input.dock` 变更计数药丸 | 复用 Paseo `observeCheckoutDiff` / `getCheckoutStatus` 与 `type: 'review'` 附件，以 DSH 右侧栏原生风格呈现。 |
| **设置页与多 Host / Provider 运维管理** | 需管理一个或多个 Paseo Daemon Host、认证凭据、Provider 安装/更新状态与诊断、默认 Agent/Mode/运行中发送行为 | **`plugins.bundle.config`**（`key: 'all-agents-in-dsh'`）+ **`settings.section`** | 修复 `enabledAgentsMode`（区分全部就绪 vs 指定列表）、真正接入 `.volatile()` 热更新、凭据进 `ctx.credentials`、展示 `provider.installation.inspect` 诊断与多 Host 状态。 |

### 3.3 C 类：明确不做 / 不重复造轮子（防止范围蔓延）

- **Paseo 独立窗口壳 / 多 Tab 分屏布局 / 移动端 React Native 视图**：DSH 外壳自己管理会话列表、主视图与右侧栏。
- **Paseo 内置终端 Tab 与通用文件浏览器**：DSH 右侧栏已有原生 `FilesBody` 与 `LazyTerminalBody`（仅在连接远端非本机 Paseo Daemon 时可后续按需开启）。
- **Paseo 语音/听写、定时任务（Schedule）、Loop、Hub、推送通知**：DSH 已有同类原生模块，避免与宿主能力冲突。
- **向外部 Agent 强行注入 DSH 工具或 DSH 系统提示词**：保持外部 Agent 工具与上下文完全自治。

---

## 四、目标代码架构与模块划分（适度解耦）

按**独立变化原因**拆分目录，目标总代码量控制在 **~8,000–11,000 LOC**（相比现仓 22,532 LOC 减重 >50%，同时功能大幅增强）：

```text
all-agents-in-dsh/
├── cordis.patch.yml                  # 仅挂 Host 插件行 + default-model 保护行（如需）
├── presets/
│   └── aaid.patch.yml                # preset-aaid: persona(complete) + isolate dsh-skill + all-agents-in-dsh/preset
├── src/
│   ├── index.ts                      # Host 入口：严格对齐 inject、Config schema、挂载 AaidHost
│   ├── preset/
│   │   └── index.ts                  # Preset 作用域入口：挂 agent/pre-step 直驱、inbox 路由选择、next-turn 队列唤醒、preset 命令
│   ├── shared/                       # 纯类型、协议常量、纯状态机规则（零 Node/DOM/DSH 运行时依赖，Host/Client 共用）
│   │   ├── ids.ts                    # PRESET_ID='aaid', SILENT_PROVIDER='aaid', 唯一 API/SSE 路径常量
│   │   ├── protocol.ts               # Host↔Client RPC/SSE 强类型契约（单点定义，消除 action 名漂移）
│   │   ├── state-machines.ts         # 显式联合类型与纯转移函数（连接 / 绑定 / 回合 / 交互 / 模式裁决）
│   │   └── validation.ts             # 统一运行时 JSON 解析守卫（取代 5 份拷贝）
│   ├── host/
│   │   ├── config.ts                 # Config schema（enabledAgentsMode + hosts/daemonUrl + activeTurnBehavior + volatile 监听）
│   │   ├── service.ts                # 精简 AaidHost 协调器（只管生命周期与装配，≤300 行）
│   │   ├── transport.ts              # 走 DSH 鉴权围栏的 RPC + SSE（ctx.connection.register + ctx.connection.fetch.register）
│   │   ├── store/
│   │   │   └── bindings.ts           # 单一权威持久化仓库（原子写 + 串行队列，彻底消除双写竞态）
│   │   ├── paseo/
│   │   │   ├── host-pool.ts          # 单/多 Paseo Daemon 连接池、自动重连、凭据读取（ctx.credentials + 本地凭据文件）
│   │   │   ├── client-adapter.ts     # 封装 @getpaseo/client（所有 RPC 统一 ensureConnected + 自动 attachAgent）
│   │   │   ├── catalog.ts            # Provider/Model/Mode/Control 目录缓存与实时推送（无磁盘竞争、无双重事件）
│   │   │   └── normalizer.ts         # Paseo 协议（>=0.20.3）结构化归一化（含 MCP server.tool、capabilities）
│   │   ├── runtime/
│   │   │   ├── silent-adapter.ts     # 静默 LlmAdapter（listModels=[]，仅服务图片准入与 session-title）
│   │   │   ├── turn-driver.ts        # 核心：agent/pre-step 直驱 Paseo 回合、流式帧发射、附件直通、Steer/Queue、中断收尾
│   │   │   ├── stream-emitter.ts     # 封装 DSH AssistantStreamFrame + assistant/message + tokenUsage 四桶校准
│   │   │   ├── tool-mapper.ts        # Paseo 11 种 ToolCallDetail → DSH 原生 8 类工具 meta + 5 类 paseo_* 专属工具
│   │   │   ├── interaction-bridge.ts # 统一经 ctx.userQuestions.ask() 桥接 question / plan / tool / mode 四类请求
│   │   │   ├── subagent-mirror.ts    # 监听 provider_subagents + 托管子代理 → 镜像为真实 DSH 子会话树
│   │   │   ├── fork-rewind.ts        # 监听 isSeeded Fork 接续 + 能力门控的 Paseo Rewind
│   │   │   └── control-plane.ts      # 会话级控制操作（model/thinking/mode/options/commands/queue/background/handoff）
│   │   └── log.ts                    # 环形诊断日志（按需拉取，不随每次操作全量 SSE 广播）
│   └── client/
│       ├── index.tsx                 # 精简装配入口（单一 ctx.effect 样式表 + 单一 locale 命名空间 + 模块注册）
│       ├── locales.ts                # 合并后的单一 `aaid` 中英词典（消除 5 个碎片命名空间）
│       ├── store/
│       │   ├── connection.ts         # 鉴权 RPC + SSE 客户端（按需订阅，零非 AAID 会话请求）
│       │   └── session-store.ts      # 按 sessionId 的外部状态仓库（useSyncExternalStore + rAF 合并）
│       ├── ui/                       # 零外部依赖轻组件库（仅用 React + --dsw-alias-*，取代所有 primitives 导入）
│       │   ├── styles.ts             # 单一受控 CSS（effect 卸载自动清理）
│       │   ├── primitives.tsx        # Chip / Button / Menu / Popover / Modal / StateDot / Spinner / Tooltip
│       │   └── icons.tsx             # 内联轻量 SVG 图标集（彻底免疫 DSH 图标重命名崩溃）
│       ├── isolation/
│       │   ├── preset-gate.ts        # 基于 useProjection('agentPreset') 与 uiSession.adapter.current 的权威裁决
│       │   ├── seat-gate.ts          # 动态声明/释放 conversation.input.model 与 permission（严格 standDown）
│       │   └── slash-isolation.ts    # 会话级 `/` 触发源隔离（非 AAID 0ms 透传；AAID 走 Paseo 命令与技能）
│       ├── surfaces/
│       │   ├── composer-controls.tsx # conversation.input.left/right：Agent·Model·Thinking / Mode·Controls / BackgroundPill
│       │   ├── composer-tracks.tsx   # conversation.input.dock & composer.dock：QueueTrack / ContextWindowMeter / Banners
│       │   ├── interaction-card.tsx  # conversation.composer chain：标准权限复用 approval.card 工厂 + 多选项扩展卡
│       │   ├── tool-views.tsx        # 仅 5 个 paseo_* 专属工具卡（含可点击打开子会话的 paseo_subagent）
│       │   ├── turn-actions.tsx      # conversation.chat.turnTail：能力门控 Rewind 菜单
│       │   ├── subagent-actions.tsx  # 托管子代理 Detach/Archive 动作（挂原生子代理下拉 footer）
│       │   ├── hero-options.tsx      # conversation.hero.options：Worktree / Profile / 导入历史会话
│       │   ├── changes-tab.tsx       # （Phase 6）右侧栏 Changes/Diff & Review 面板
│       │   ├── session-badges.tsx    # 会话头状态徽标 + 侧栏标记（先判 agentPreset 零 404）
│       │   └── settings-page.tsx     # plugins.bundle.config + settings.section：Host/Daemon/Provider/默认项管理
└── test/                             # 单元测试 + 状态机属性测试 + 契约测试（全部经 GitHub Actions 运行）
```

### 4.1 现仓文件清理清单（整批淘汰）

| 淘汰目录/文件 | 淘汰原因 | 替代者 |
|---|---|---|
| `src/host/adapter.ts`、`src/host/turns.ts`、`src/host/executor.ts`、`src/host/prompt-capture.ts`、`src/host/model-guard.ts`、`src/host/records.ts`、`src/host/native-events.ts`、`src/host/session-structures.ts`、`src/host/sink.ts`、`src/host/state.ts` | 旧“假 LLM Adapter + 假工具执行器 + `appendPluginRecord` + 双写 `state.json`”整条技术轴废除 | `src/host/runtime/*` + `src/host/store/bindings.ts` |
| `src/client/seats/*`（15 文件 / 3,175 行） | 废除全局抢占并手抄 DSH 原生模型/权限选择器的错误路线 | `src/client/isolation/seat-gate.ts` + `src/client/surfaces/composer-controls.tsx` |
| `src/client/approval/*`（9 文件 / 1,939 行） | 废除 `ApprovalBridge` 120s 切换与全局劫持 `conversation.approval.detail` | `src/host/runtime/interaction-bridge.ts` + `src/client/surfaces/interaction-card.tsx`（~180 行） |
| `src/client/tool-views.tsx`（739 行）、`src/client/plan-row.tsx`、`src/client/kinds.ts`、`src/client/notice-row.tsx` | 标准 8 类工具改走 DSH 原生卡；`PlanRow` 为死代码；`NoticeRow` 依赖 `appendPluginRecord` | `src/host/runtime/tool-mapper.ts` + 轻量 `src/client/surfaces/tool-views.tsx`（仅 5 个 `paseo_*` 卡） |
| `src/client/intake/*`（12 文件 / 1,535 行）、`src/client/turn/*`（11 文件 / 2,052 行）、`src/client/inherit-selection.ts`、`src/shared/inherit-selection.ts` | 消除 8s `/` 卡死、双队列竞争、死 `BackgroundPill`、污染全局默认模型的继承逻辑、5 份泄漏 CSS 与 5 个碎片命名空间 | `src/client/isolation/slash-isolation.ts` + `src/client/surfaces/{composer-tracks,turn-actions,subagent-actions}.tsx` |

---

## 五、分阶段可执行重构路线图（Phase 0 → Phase 6）

> **执行纪律**：依据全局工程规范，**所有类型检查、构建、单元测试与 Playwright 视觉验收一律推送分支通过 GitHub Actions 运行**，不在本地执行可由 CI 执行的构建、测试或启动本地浏览器。每完成一个 Phase，必须让 CI 绿灯并核对对应验收证据后，再进入下一 Phase。

---

### Phase 0：架构 Spike 与关键接缝验证（去风险前置）

**目标**：在大规模删改前，在 CI 真实 DSH `0.2.2-rc.5` 实例上用最小验证代码证实三大核心新机制 100% 成立，彻底消除方案不确定性。

**验证任务（3 个独立 Spike，可在单次实验分支的 CI 跑完）**：

1. **Spike A — Preset 内 `agent/pre-step` 直驱闭环**
   - 在 `preset-aaid` 中监听 `agent/pre-step`（`{ prepend: true }`），不调用 `next()`，直接执行：
     - `session.append('user/message', msg, { surfaceOp: 'append' })`
     - `session.append('step/start', { turn, step: 1 })`
     - 用 `emitAgentEvent(ctx, agent, 'agent/assistant-stream', { frame })` 发射 `start → text-delta → reasoning-delta → end(committed)` 并提交 `assistant/message`
     - 提交原生工具名 `bash` / `read` / `edit` 的 `tool/call` 与带原生 `meta` 的 `tool/result`
     - 提交 `step/end`，返回 `{ kind: 'enter', messages: [] }`
   - **必验边界**：
     - ① 浏览器是否实时流式渲染 Markdown + 思考折叠 + 原生 `BashRow`（含真实 stdout 与 exit code）/ `ReadRow`（可点击 `openFile`）/ `FileMutationRow`（原生红绿 Diff）？
     - ② 重启 DSH 后重新打开该会话，`validateStoredEvents` 是否 100% 通过且历史完整回放？
     - ③ 零配置任何 DeepSeek/OpenAI API Key 时，靠隐藏 `SilentLlmAdapter`（`listModels('aaid') === []`）+ `agent/inbox/inserted` 调用 `agent.model.select({ provider: 'aaid', model: 'default' })`，是否能正常发文本与带图消息，且 `standard` 预设的模型列表完全不出现 `aaid`？
     - ④ 用户在运行中排队第二条消息时，Preset 作用域 `agent/status`（`idle` 且 `inbox.nextTurn.length > 0`）补唤醒机制是否可靠触发下一轮（规避 `agent.ts:362-365` 提前返回 `false` 不续跑问题）？
2. **Spike B — 真实 DSH 子会话镜像 Subagent**
   - 验证从 Host 侧创建一个真实子会话（`origin: 'subagent'`, `parentSession`, `delegationDepth: 1`, `agentPreset: 'aaid'`），写入 `subagent/descriptor` v3（分别测试 `mode: 'one-shot'` 与 `mode: 'continuable'`）及父会话 `subagent/catalog`，再向子会话写入 `user/message` / `assistant/message` / `tool/call` / `tool/result`：
   - **必验边界**：
     - ① 父会话头部 `SubagentCatalogAction` 是否自动列出、显示活跃状态与耗时？
     - ② 点击子代理能否在主视图打开？点击右侧栏按钮能否在 `SidebarChatTab` 分屏打开？
     - ③ 嵌套两层子代理（孙会话 `parentSession = 子会话`）能否在原生树中展开？
     - ④ `one-shot` 是否自动显示原生只读输入框？`continuable` 输入框发送跟进消息是否触发子会话的 `agent/pre-step`？
   - **备选预案**：若 `dsh-api-session-controller` 对非 `ctx.subagents.startActivation` 创建的子会话存在冷打开/鉴权限制，则在 Spike B 中直接验证改走 `ctx.subagents.registerProvider` 注册 `aaid-child`（continuable）与 `aaid-readonly`（one-shot）两条标准 Provider！
3. **Spike C — 动态 `single` 槽位门禁与无损释放**
   - 验证在 AAID 会话时动态注册 `conversation.input.model` 与 `conversation.input.permission` 的空占位（不声明 `children`），切到 `standard` 会话立即 `dispose()`（`standDown()`）：
   - **必验边界**：切回 `standard` 后，原生 `ModelSelect`、原生 `conversation.input.model.options`（例如 Agent Teams 开关）、原生 `PermissionSelect` 是否 100% 完好恢复，且来回切换 10 次无重复注册或报错？

**Phase 0 交付物**：将 3 个 Spike 的结论与确切 API 签名写入新 [docs/ARCHITECTURE.md](./ARCHITECTURE.md)（ADR-101 ~ ADR-103）。

---

### Phase 1：基础底座重建（Paseo 连接池、单一存储、鉴权通道、热配置）

**目标**：建立干净、可靠、无竞态、无越权的 Host 基础设施与共享契约层。

**核心文件与具体改动**：

1. **升级 Paseo 依赖并统一协议归一化**
   - `package.json`：将 `@getpaseo/client`、`@getpaseo/protocol`、`@getpaseo/server` 升级至与 [ref/paseo](../ref/paseo) 对齐的最新 `0.20.x`（至少包含 `#12492` 结构化 `mcp: { server, tool }` 与 `#12346` `refreshDeferred`）。
   - 新建 `src/shared/ids.ts`、`src/shared/validation.ts`、`src/shared/state-machines.ts`、`src/shared/protocol.ts`：
     - 统一所有 RPC action 名称、请求/响应与 SSE 帧类型（消除旧仓 `'fork'` vs `'forkContext'`、`/aaid/api` vs `/aaid` 漂移）。
     - 定义全部显式状态机联合类型：`ConnectionState`、`SessionBindingState`、`TurnState`、`InteractionState`、`PresetVerdict`。
   - 新建 `src/host/paseo/normalizer.ts`：集中归一化 Paseo `ProviderEntry`、`ModelDefinition`、`Mode`、`AgentOptionControl`、`AgentTimelineItem`（全部 10 种）、`ToolCallDetail`（全部 11 种 + `mcp`）、`AgentPermissionRequest`、`SubagentDescriptor`、`BackgroundWorkItem`、`QueueSnapshot`、`UsageReport`。

2. **重建 `PaseoHostPool` 与 `PaseoClientAdapter`（支持单/多 Host 与断连自愈）**
   - 新建 `src/host/paseo/host-pool.ts` 与 `src/host/paseo/client-adapter.ts`：
     - 凭据读取优先级：`ctx.credentials`（用户通过设置页保存的远端密码/Token）→ 可选环境变量 → 本地 `readLocalCredential(paseoHome, target)`；绝不把密码写进 `cordis.patch.yml`。
     - **所有** RPC（`send`、`cancel`、`setModel`、`setMode`、`setThinking`、`setOptions`、`applyConfig`、`respondToPermission`、`commands`、`queue.*`、`backgroundWork.*`、`subagents.*`、`rewind`、`forkContext`、`uploadFile`、`switchProvider`）统一先走 `ensureConnected()` 与 `resolveHandle(agentId)`（内存缺失时自动 `attachAgent(agentId)`），根治重启后 `UNKNOWN_AGENT`。
     - **取消动作触发全局广播风暴**：仅在连接状态变化或 `providers_snapshot_update` 到达时触发目录广播；会话级变更仅推送轻量 `{ type: 'session-patch', sessionId, ... }`，绝不把 500 条诊断日志随每次点击全量广播。
   - 新建 `src/host/paseo/catalog.ts`：监听单个 `hostPool` 目录更新事件（消除双重监听），正确处理 `enabledAgentsMode: 'all-ready' | 'selected'`（彻底修复“取消勾选最后一个 Agent 变全部启用”）。

3. **单一权威持久化存储（根除 `state.json` 双写覆盖）**
   - 新建 `src/host/store/bindings.ts`：
     - 整个 Host 只有**这一个模块**读写插件状态（优先接入 DSH `ctx.storage`；若无则写入 `$DSH_HOME/all-agents-in-dsh/bindings.v2.json` 并用串行写入队列 + 原子临时文件替换）。
     - 存储结构：`version: 2`, `bindings: Record<sessionId, PersistedSessionBinding>`（含 `hostId`、`paseoAgentId`、`agentKind`、`modelId`、`modeId`、`thinkingOptionId`、`options`、`locked`、`subagents: Record<paseoSubagentId, dshChildSessionId>`、`turnBoundaries`、`lastTodos`），以及 `lastPicked`（供新空白会话继承）。
     - **不存 `catalog` 快照在绑定文件里**（目录缓存若需落盘单独存 `catalog-cache.json`），结构上杜绝双写覆盖。

4. **配置热更新与鉴权通信层**
   - 重写 `src/host/config.ts`：声明 `daemonUrl`（及可选多 `hosts`）、`enabledAgentsMode`、`enabledAgents`、`defaultAgent`、`defaultModes`、`activeTurnBehavior`（`'steer' | 'queue' | 'interrupt'`）、`allowMidChatProviderSwitch`、`connectOnStart`、`turnIdleTimeoutMs`。
   - 在 `src/host/service.ts` **真正监听 `.volatile()` 配置变更**（`config.daemonUrl` / `config.enabledAgents` / `config.enabledAgentsMode`），变更时立即重连或同步目录并推送状态。
   - 新建 `src/host/transport.ts`：
     - 参照 [ref/dsh-ntr/AGENTS/host.md](../ref/dsh-ntr/AGENTS/host.md#L5-L21) 与 DSH `dsh-client-connection` 规范，通过 `ctx.connection.register(ctx, '/aaid', rpcHandler)`（回退 `rpc.handle`）注册 RPC，通过 `ctx.connection.fetch.register({ path: '/api/aaid/stream', methods: ['GET'], ... })` 注册 SSE。
     - **收益**：自动继承 DSH `/api` 认证围栏（支持局域网/远程访问/反向代理，不再 403），且 SSE 实现真实背压（监听 `response.write() === false` 与 `drain`，修复假 `pending` 计数）。
   - 修复 `src/index.ts` `export const inject`：仅列出必需的最小宿主服务，所有可选服务（`sessions`、`agentPresets`、`attachments`、`workingDirectory`、`subagents`、`credentials`、`webServer`、`connection`）统一通过 `ctx.get` + `ctx.inject` 惰性探测并 fail-open。

**Phase 1 验收标准（CI `ci.yml`）**：
- `bindings.ts` 并发写/重启恢复/升级迁移单测全绿。
- `catalog.ts` `enabledAgentsMode: 'selected'` 空数组不反转为全启用单测全绿。
- `transport.ts` 鉴权路径、RPC 分发、SSE 背压与断连清理单测全绿。
- `.volatile()` 更新触发重连与目录刷新单测全绿。

---

### Phase 2：核心执行引擎大替换（零干扰 Preset + `agent/pre-step` 直驱 + 原生工具/Todo/压缩）

**目标**：用干净的 Preset 作用域直驱引擎彻底替换旧的全局 `AaidLlmAdapter` + `AaidToolExecutor` + `turns.ts` + `prompt-capture.ts`，实现零跨预设污染与原生工具卡全功能复活。

**核心文件与具体改动**：

1. **重写 Preset 声明与入口**
   - [presets/aaid.patch.yml](../presets/aaid.patch.yml)：
     - 保留 `id: aaid`，挂载 3 行：
       1. `aaid-skills`: `@deepseek-ai/dsh-skill`（`isolate: { skills: true }`，阻断 DSH 内置技能进入 AAID 会话）
       2. `persona`: `@deepseek-ai/dsh-persona`（`complete: true`, `includeRuntimeContext: false`）
       3. `aaid-runtime`: `all-agents-in-dsh/preset`
     - 使用中性/本地化友好的 preset 描述。
   - 重写 [src/preset/index.ts](../src/preset/index.ts)：
     - 在 Preset 作用域挂载 4 个精确监听器（均只在 `preset-aaid` 作用域触发，对原生预设零触发）：
       1. `agent/inbox/inserted` & `agent/inbox/claimed`：写 `agent.model.select({ provider: 'aaid', model: routeKey })`（绝不在 `agent/created` 写，切走预设零残留；绝不写全局默认模型）。
       2. `agent/pre-step`（`{ prepend: true }`）：交由 `ctx.aaid.drivePreStep(payload)` 直接执行 Paseo 回合，结束后返回 `{ kind: 'enter', messages: [] }`。
       3. `agent/inbox/inserted`（回合运行期间）：捕获用户发出的 `next-step`（steer）或 `next-turn`（queue），立即从 DSH inbox 移出并转发给 Paseo `sendAgentMessage(..., { activeTurnBehavior })`，实现单队列统一。
       4. `agent/status`：当 `status === 'idle'` 且 `agent.inbox.nextTurn.length > 0` 时补唤醒（兜底处理极端竞态下的滞留队列）。

2. **静默内部 Adapter（`src/host/runtime/silent-adapter.ts`）**
   - 注册 `ctx.llm.registerAdapter(['aaid'], silentAdapter)`：
     - `listModels('aaid')` **恒返回 `[]`**（原生模型选择器与 `/model` 永远看不到任何 AAID 路由）。
     - `resolveModel('aaid', model)` 返回 `{ provider: 'aaid', id: model, name, inputModalities: ['text', 'image'], context: { contextWindow } }`。
     - `stream(options)`：仅响应 `options.purpose === 'session-title'`（从首条人类消息生成简洁标题），其他 `purpose`（`compaction`/`auto-review`）显式优雅结束，绝不触碰外部 Agent。
   - 配套增加轻量 `agentDefaultModel` 守卫（如 [ref/dsh-ntr/src/agent-default-model.ts](../ref/dsh-ntr/src/agent-default-model.ts)），防御性保证 `provider === 'aaid'` 永不落盘为全局默认模型。

3. **核心直驱引擎（`src/host/runtime/turn-driver.ts` + `stream-emitter.ts`）**
   - **显式回合状态机**：`idle → opening → sending → streaming → awaiting-tools → settling → completed | aborted | failed`。
   - **输入提取与附件直通**：
     - 严格按 `message.source.kind` 白名单提取 `claimed` 中的人类消息（`user` / `retry` / 无 source），过滤所有宿主注入（`agent-instructions` / `skill-catalog` / `runtime-context` / `model-selection` / `dsh-mnemon`）。
     - 支持**纯文本、纯图片、纯文件、图文混合**（修复纯图挂死 15 分钟 bug）。
     - 直接从本轮 `claimed` 的 `ImageBlock` / `FileBlock` 读取并上传到 Paseo（`ctx.attachments.readImage` → inline `images`；`ctx.attachments.readFileStream` → `link.uploadFile` → `uploaded_file`），彻底消除历史附件重复发送。
   - **即时持久化绑定与失败可恢复**：
     - 仅在 `createAgent()` 成功后才将 `paseoAgentId` 写入 `BindingStore` 并切入 `sending`；若 `openAgent()` 失败则回滚至 `idle`（不锁死会话，用户重试立即生效）。
     - CWD 优先取 `ctx.workingDirectory.get(session)`，其次 `session.header.cwd`（若用户选了 Paseo Worktree 则取 worktree 路径）。
     - 因每轮只转发本轮 `claimed` 新消息，重启后恢复现有 Paseo Agent 绝不重放历史对话。
   - **原生流式输出与自然步切分（`stream-emitter.ts`）**：
     - 按需开 `step/start { turn, step }`，用 `emitAgentEvent(ctx, agent, 'agent/assistant-stream', { frame })` 发射 live `start`/`chunk`/`end` 帧（实时 Markdown 与 Reasoning 折叠）。
     - 当收到 `tool_call` 时：提交当前含 `tool-call` 块的 `assistant/message` + `tool/call` 事件（卡片立即进入 `running` 态）；当后续 `tool_call` 完成/失败/取消时，立即提交 `tool/result`（含真实 `meta` 与正确 `error`）；工具后出现新文本时自然关闭 `step/end` 并开启 `step + 1`，与 DSH 原生交错排版 100% 一致，无 60ms 延迟、无空尾步。
     - **校准 Token 用量**：按 Provider 语义正确计算 DSH 4 桶不相交用量（`uncachedInputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens`），修复 `Math.max(0, prompt - cached)` 归零 bug。
     - **完整中断与异常清理**：收到 `signal` abort 时，① 拒绝该会话挂起权限（若需）→ ② 调 Paseo `cancelAgent` → ③ 若有已流出的文本/思考块则提交 `assistant/message { interrupted: true }` → ④ 为所有未结算 `tool/call` 补齐 `tool/result { error: { name: 'AbortError', code: 'interrupted' } }` → ⑤ 闭合 `step/end` → ⑥ 抛出 abort，让 `ReactLoopAgent` 干净落盘 `turn/end { reason: { kind: 'aborted' } }`。
     - 监听 `session` 关闭/归档释放内存订阅，消除 `TurnRegistry.sessions` 内存泄漏。

4. **原生工具映射器（`src/host/runtime/tool-mapper.ts`）**
   - 将 Paseo 11 种 `ToolCallDetail` 精确映射为：
     - **8 种 DSH 原生工具**（`bash` / `read` / `edit` / `write` / `grep` / `glob` / `web_search` / `web_fetch`），严格对齐 Phase 0 与 DSH `dsh-client-ui-tool/src/client/tool/models/*` 验证过的 `args` 与 `meta` 形状（例如 `bash` 必带非空 `description`、输出写实 stdout + `\n[exit code: N]`；`read` 写 `<path>...</path>\n<type>file</type>\n<content>\n...\n</content>` + `lines`；`edit` 写 `diffs: [{ path, oldText, newText }]`）。
     - **5 种 Paseo 专属工具**（`paseo_subagent`、`paseo_worktree_setup`、`paseo_plan`、`paseo_mcp`、`paseo_tool`），保留完整结构化 `meta`（含 `mcp: { server, tool }`、`childSessionId`、`commands[]`、`input`/`output`）。
   - **Todo & Compaction 原生直写**：
     - `todo` 条目写标准 `todo/write` 并存入 `BindingStore.lastTodos`（跨重启保留），仅在 `turn/start` 且存在未完成项时重放一次。
     - `compaction` 条目直接写标准 `compaction/start` / `compaction/end`。

**Phase 2 验收标准（CI `ci.yml` + `acceptance.yml`）**：
- `tool-mapper.test.mjs` 逐项断言 11 种 `ToolCallDetail` 产出精确的 DSH 原生 `args` / `meta` / 文本格式（重点断言 `bash` stdout 与 exit code、`read` 包装格式、`edit` `diffs`）。
- `turn-driver.test.mjs` 覆盖：正常多步交错回合、纯图片/纯文件发送、第 2 轮不重复发第 1 轮附件、`openAgent` 失败后重试恢复、重启恢复不重放历史、运行中 Abort 保留已生成正文并闭合悬空工具、`turn_failed` 中止挂起交互。
- 真实实例截图：`agent.tools--*` 展示原生 `TerminalBlock` 真实命令输出、原生 `DiffBlock`、原生 `ReadBlock`（点击文件可打开）；`standard` 预设模型列表 **0 个** `aaid` 条目。

---

### Phase 3：交互面重构与纯前端 UI Kit（清零禁用依赖）

**目标**：彻底清除对 `@deepseek-ai/dsh-client-ui-primitives` 的非法导入；用 `ctx.userQuestions.ask()` 统一承载 Paseo 全部 4 类人机交互，实现“原生提问卡直复用 + 原生审批卡零入侵复用 + 零超时切换”。

**核心文件与具体改动**：

1. **建立零内部依赖的前端 UI Kit（`src/client/ui/`）**
   - 修改 [tsdown.config.mjs](../tsdown.config.mjs#L21-L32)：从 `EXTERNAL` 中移除 `@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-dockkit`（打包测试 `test/client-bundle.test.mjs` 强制断言产物不含 `require("@deepseek-ai/dsh-client-ui-primitives")`）。
   - 新建 `src/client/ui/styles.ts`：合并旧 5 份 CSS 为**单一受控 `<style>` 注入函数**，返回清理函数并挂在 `ctx.effect` 中；仅引用 DSH `--dsw-alias-*` 与 `--ds-font-family-*` 变量（附安全 fallback），全部类名加 `.aaid-*` 前缀，并统一 DOM 钩子为 `data-aaid-*`（彻底清零历史拼写错误 `data-aad-*`）。
   - 新建 `src/client/ui/primitives.tsx`（~250 行）与 `src/client/ui/icons.tsx`（~120 行）：基于 React + `createPortal` + 完整可访问性（`role="menu"`, `role="dialog"`, `role="switch"`, Escape/Outside-Click/键盘导航）实现轻量 `Chip`、`Button`、`Menu`、`Modal`、`StateDot`、`Tooltip` 与内联 SVG 图标。
   - 合并 5 份词典为单一 `src/client/locales.ts`（单一命名空间 `aaid`，完整中英双语）。

2. **统一交互桥接（`src/host/runtime/interaction-bridge.ts` + `src/client/surfaces/interaction-card.tsx`）**
   - **Host 侧（彻底删除旧 908 行 `approvals.ts` 的双路径与 120s 倒计时切换）**：
     - 同一会话的多个并发 `permission_requested` 按到达顺序串行队列处理，监听 `signal`（回合中断）与 `permission_resolved`（其他端已答复时自动取消卡片）。
     - **四类分流（全部经 `ctx.userQuestions.ask({ agent, questions, signal })`）**：
       1. `kind === 'question'`（含 `input.questions` / `metadata.questions`）：逐项映射为标准 `AskUserQuestionItem[]`（保留 `header`、`question`、`detail`、`multiSelect`、`options` 含 `description`；支持 `options: []` 纯自由文本提问！）。直接落入 **DSH 原生 `QuestionComposer`**，一行前端代码不用写！答复按 `header`（兼容 Claude/Codex 协议）拼装 `{ behavior: 'allow', updatedInput: { ...request.input, answers } }` 回传 Paseo。
       2. `kind === 'plan'` 且仅含标准 Approve + Dismiss 两项：映射为 `intent: { kind: 'plan-review', approve }`，直接落入 **DSH 原生 `PlanReviewPanel`**！
       3. `kind === 'tool'` 且 Provider 动作可归约为 `{ allow, reject, always? }`：设置 `id: 'aaid-perm:<requestId>'` 与 `intent: { kind: 'approval', approve, reject, always?, subject? }`，并将格式化后的命令/路径/Diff 写入 `detail`；按 `@deepseek-ai/dsh-cua` 范式由客户端复用原生 `conversation.approval.card` 工厂。
       4. 多选项 `plan`（如 Claude 4 键 ExitPlanMode）、多选项 ACP `tool`、`kind === 'mode'`：设置 `id: 'aaid-choice:<requestId>'`（带结构化元数据），在客户端 `conversation.composer` chain 中渲染 DSH 风格多动作卡片，原样展示每个 Provider 按钮标签与 Markdown 计划/详情预览，无头环境下自动降级为原生 `QuestionComposer` 选项列表。
   - **Client 侧（`src/client/surfaces/interaction-card.tsx`，~180 行）**：
     - 仅注册一条 `conversation.composer`（`chain`, `priority: -2`）条目，`select` 严格只匹配 `pending?.kind === 'question'` 且 `item.id` 以 `'aaid-perm:'` 或 `'aaid-choice:'` 开头。
     - `'aaid-perm:'` 直接调用 `renderFactorySlot('conversation.approval.card', { requestKey, title, description, subject, warning, allowLabel, canAnswer, onAllow, onReject, onAlways })`——**绝不传 `callId`、绝不注册 `conversation.approval.detail`**！
     - `'aaid-choice:'` 渲染 DSH 风格卡片（状态条 + 标题 + 可折叠 Markdown 计划/详情 + Provider 原样按钮 + 可选反馈栏）。
     - 彻底删除旧 `src/client/approval/` 全部 9 个文件（含无界 `reportedElections` 泄漏与 `console.info` 刷屏）。

3. **5 个 Paseo 专属工具卡（`src/client/surfaces/tool-views.tsx`）**
   - 仅向 `tool.call.toolview` 注册 `paseo_subagent`、`paseo_worktree_setup`、`paseo_plan`、`paseo_mcp`、`paseo_tool`（原生 8 类编码工具已由 DSH 自己渲染！），全部基于 `src/client/ui/` 实现，零 `primitives` 导入。

**Phase 3 验收标准（CI `ci.yml` + `acceptance.yml`）**：
- `client-bundle.test.mjs` 断言 `lib/client.js` **零处**引用 `@deepseek-ai/dsh-client-ui-primitives`；卸载后 DOM 无残留 `<style>` 标签。
- `interaction-bridge.test.mjs` 覆盖 4 类请求（含无选项纯文本提问、多选多题、Claude 4 键计划、ACP 3 键权限、Abort 取消、远端已解决自动收起）。
- 真实实例截图：`AskUserQuestion` 渲染为 DSH 原生 `QuestionComposer`；工具审批渲染为 DSH 原生 `ApprovalCard`；且在 `standard` 预设中触发原生审批时 `ApprovalCommand` 100% 未受影响。

---

### Phase 4：前端控制面、严格隔离门禁与单队列融合

**目标**：让 AAID 会话拥有完整的 Paseo 控制面（首轮前即全部可用），同时证明非 AAID 会话 **0 干扰、0 404、0 延迟**。

**核心文件与具体改动**：

1. **权威预设门禁与零 404 架构（`src/client/isolation/preset-gate.ts`）**
   - 所有会话级组件与 Hooks 第一行先读 `const isAaid = useProjection('agentPreset') === PRESET_ID`（侧栏行读 `useSessions(s => s.byId[sessionId]?.projectionValues?.agentPreset === PRESET_ID)`）。
   - `isAaid === false` 时直接 `return null`，**绝不调用 `store.ensureSession(sessionId)`**！非 AAID 会话的网络请求数为 **0**。
   - 浏览器侧同步主舞台会话裁决（`uiSession.adapter.current` → `agentPreset`，参考 `dsh-ntr` 的 `stagedSessionOf` + 显式 `PresetVerdict` 联合类型）。

2. **动态 `single` 槽位门禁（`src/client/isolation/seat-gate.ts`）**
   - 仅当主舞台会话明确裁决为 `preset === 'aaid'` 时，动态注册 `conversation.input.model` 与 `conversation.input.permission` 的空占位组件（不声明 `children`），隐藏与 Paseo 语义冲突的 DSH 原生模型/权限芯片。
   - 当主舞台切向任意非 AAID 会话、未知态、addressed 非 AAID 子会话或卸载时，**立即 `standDown()` 释放注册**，原生 `ModelSelect`（含 `conversation.input.model.options` 如 Agent Teams）与原生 `PermissionSelect` 完整归位。
   - 内置重入保护（`gateRunning`）与有界重申（`MAX_CLAIMS = 4`），fail-open 策略：任何异常均回退释放，永不白屏。

3. **Paseo 完整控制面（`src/client/surfaces/composer-controls.tsx` + `composer-tracks.tsx`）**
   - **`conversation.input.right`（Agent / Model / Thinking 选择器）**：
     - 首轮前：展示所有已启用且就绪的 Paseo Agent（支持按 Host 分组）→ Model → Thinking 档位；新空白 AAID 会话自动继承 `BindingStore.lastPicked`（纯插件内部状态，**绝不调用 `ctx.modelDirectories.select()`**）。
     - 首轮后：默认聚焦当前 Agent 内的 Model 与 Thinking 实时切换（`setModel`/`setThinking`）；底部提供可选的 **Switch Agent (Provider Handoff)** 入口（当设置开启且支持 `agent.provider.switch.request` 时，弹窗确认后执行带上下文交接的切换；关闭时展示锁定提示与“新建会话”快捷入口）。
   - **`conversation.input.left`（Mode + Provider Feature Controls + Background Work Pill）**：
     - **首轮前即可选择**：未开 Agent 前从 `catalog` 的 `modes` 与 `providers.listControls(provider, draftOptions)` 渲染并写入会话草稿绑定，首轮创建 Agent 时原样携带；已启动后直写 `setMode` / `setOptions`。
     - **修复 `BackgroundPill`**：通过 `agent.background_work.update` 实时推送计数与列表；使用自研 `Menu` 正确派发 `backgroundStop` 动作。
   - **`conversation.input.dock`（单队列轨道 `QueueTrack` + 断连/限流/切换横幅）**：
     - 订阅 `agent.queue.update` 实时更新（告别 15s 轮询）；展示排队用户消息、Agent 间消息、待执行的 Provider Switch；每行支持「编辑（撤回并回填输入框）/ 插话（Steer）/ 立即发送（Interrupt）/ 撤回（Withdraw）」。
     - 因为运行中 composer 输入已由 Phase 2 的 `agent/inbox/inserted` 转入 Paseo 队列并移出 DSH inbox，界面上**永远只存在这一条统一队列轨**。
   - **`conversation.composer.dock`（`ContextWindowMeter` + Provider 指标与账号用量）**：
     - 14px 环形表展示 Paseo 真实 `contextWindowUsedTokens / contextWindowMaxTokens`（≥70% 琥珀色，>90% 红色）；点击弹层显示 token 明细、累计 USD 费用、Provider `sessionMetrics` 及 Paseo `usage.list_reports` 账号限额条（含 `refreshDeferred` 提示）。
   - **`conversation.session.header.actions` & `sidebar.session.row.leading`（`session-badges.tsx`）**：
     - 展示当前 Agent 图标/名称、状态点（`running`/`idle`/`error`/`needs_input`）与 Daemon 断连警告药丸（全部先判 `agentPreset === 'aaid'`）。

4. **斜杠命令与技能隔离（`src/client/isolation/slash-isolation.ts`）**
   - 借鉴 [ref/dsh-ntr/src/client/slash-isolation.ts](../ref/dsh-ntr/src/client/slash-isolation.ts) 的成熟会话级隔离模式：
     - 包装 `inputTriggers.live.sources` 中 `trigger === '/'` 的源对象（带跨实例 `Symbol.for('aaid.slash-isolation')` 标记，卸载时完整还原）。
     - **非 AAID 会话**：同步检查 `agentPreset !== 'aaid'`，**0ms 直接透传原始源**，零额外请求、零延迟。
     - **AAID 会话**：`command` 角色承载 Paseo `list_commands_request`（支持首轮前传 `draftConfig` 拉取草稿命令！），`skill` 角色承载 `kind === 'skill'` 条目；`matchEnter` / `matchSpace` 返回 `undefined` 确保 `/compact`、`/clear`、`/review` 等命令整行送入 Paseo 而不被 DSH 劫持；选中时插入 `/<name> ` 至草稿。

5. **全新设置页（`src/client/surfaces/settings-page.tsx`）**
   - 同时注册到 `plugins.bundle.config`（`key: 'all-agents-in-dsh'`）与 `settings.section`（`id: 'aaid'`）：
     - Daemon Host 连接管理（地址、连接/断开、凭据安全写入 `ctx.credentials`、实时状态与版本号）。
     - Provider 列表：就绪状态、安装/更新诊断（`provider.installation.inspect`）、启用模式切换（全部就绪 vs 手动勾选）、每 Agent 默认 Mode、运行中发送默认行为（Steer / Queue / Interrupt）。
     - 按需展开的诊断日志面板（点击才拉取，不占 SSE 带宽）。

**Phase 4 验收标准（CI `ci.yml` + `acceptance.yml`）**：
- 新增 **`native-isolation` 强制回归测试**：在真实 DSH 页面中先后打开 `standard` → `aaid` → `standard` 会话，断言：
  1. `standard` 会话存在原生 `ModelSelect`、`conversation.input.model.options`、原生 `PermissionSelect`；
  2. `standard` 会话敲 `/` 在 **< 200ms** 内弹出 DSH 原生命令与 Office 技能；
  3. 网络面板在 `standard` 会话期间对 `/api/aaid/*` 的请求数为 **0**（0 个 404）；
  4. `localStorage` 与 `agentDefaultModel` 均不含任何 `aaid` 污染。
- AAID 会话截图覆盖：首轮前选 Agent+Model+Thinking+Mode+Feature Controls、首轮后切换 Model/Mode、运行中发消息进入统一 Paseo 队列并成功 Steer/Withdraw、`/` 弹出外部 Agent 命令且无 DSH Office 技能、`BackgroundPill` 点击停止真实生效、设置页热修改立即生效。

---

### Phase 5：Paseo 王牌能力落地 — Subagent 全链路（显示 + 嵌套 + 交互）与 Fork/Rewind

**目标**：补齐 `ref/dsh-ntr` 受限于 ACP 最大的功能短板——把 Paseo 强大的多厂商 Subagent 显示与交互、原生 Fork 与诚实 Rewind 完整带入 DSH。

**核心文件与具体改动**：

1. **Subagent 全链路镜像引擎（`src/host/runtime/subagent-mirror.ts`）**
   - **同时支持 Paseo 两类子代理**：
     1. **Provider 原生子代理**（Claude `Task`/`Agent`、Codex collab child threads、OpenCode child sessions、Muse children）：
        - 订阅 Paseo 实时推送 `agent.provider_subagents.update`（`upsert` / `remove` / 增量 `timeline`）并结合 `listProviderSubagents` 与 `fetchProviderSubagentTimeline` 分页拉取。
        - 按 `parentSubagentId` 还原**任意深度嵌套树**（父 Agent → 子 Agent → 孙 Agent）。
        - 为每个子代理创建对应的**真实 DSH 子会话**（`mode: 'one-shot'`，只读，遵循 Phase 0 Spike B 确认的创建方式），将子代理的 `AgentTimelineItem[]` 通过复用的 `stream-emitter.ts` + `tool-mapper.ts` 实时流式写入该子会话日志！
        - 在对应直属父会话写入标准 `subagent/catalog` 条目，并将 `paseoSubagentId ↔ dshChildSessionId` 持久化在 `BindingStore`（重连/重启后精准去重续接）。
     2. **Paseo 托管可交互子代理**（OMP `child_session`、Paseo 编排创建的带父关系的子 Agent）：
        - 监听 Paseo `agents` 订阅中 `parentAgentId` 归属于当前会话的子 Agent。
        - 镜像为 **`mode: 'continuable'` 的真实 DSH 子会话**，且该子会话在 `BindingStore` 中绑定到子 Paseo Agent ID。
        - 用户点击进入该子会话（主视图或右侧栏 `SidebarChatTab`）后，不仅能看到完整实时流与工具卡，还能直接在其输入框内发消息（走同一套 `agent/pre-step` 直驱子 Paseo Agent！）、中断、审批其权限请求！
   - **前端联动**：
     - **0 处伪造不可点击的 `mode: 'external'` 行**，直接点亮 DSH 原生头部 `SubagentCatalogAction`（实时运行数、耗时、Token、多级展开、点击主视图打开、点击右侧栏 `SidebarChatTab` 分屏打开）与 `SubagentHeaderLineage` 面包屑！
     - `paseo_subagent` 工具卡（`src/client/surfaces/tool-views.tsx`）持有映射后的 `dshChildSessionId`，点击工具卡直接跳转到该子会话（或打开右侧栏分屏）。
     - `src/client/surfaces/subagent-actions.tsx` 在 `conversation.session.header.actions.subagent.footer` 仅为 Paseo 托管子代理提供 **Detach（脱离父级）**、**Archive（归档）** 与 **Archive Finished（批量归档已完成）** 操作（调用 Paseo `detachAgent` / `archiveAgent`）。

2. **原生 Branch (Fork) 接续与能力门控 Rewind（`src/host/runtime/fork-rewind.ts` + `src/client/surfaces/turn-actions.tsx`）**
   - **原生 Fork 接续**：
     - 每轮结束时将 `{ dshTurn, turnEndSeq, paseoMessageId, boundaryCursor }` 持久化记录到 `BindingStore.turnBoundaries`（跨重启存活）。
     - 用户点击 DSH 原生 `TurnTail` 的 Branch 按钮创建派生会话（`session.header.isSeeded === true`, `parentSession`, `inheritedEventCount`）时，新会话首轮发送触发 `turn-driver.ts` 检测到 `isSeeded && !binding`：
       - 自动按 `(parentSession, inheritedEventCount)` 反查精确 `boundaryMessageId` / `boundaryCursor`；
       - 调用 Paseo `buildAgentForkContext(parentPaseoAgentId, { boundaryCursor, boundaryMessageId })`；
       - 继承父会话的 `agentKind`/`modelId`/`modeId`/`thinkingOptionId`，创建新 Paseo Agent 并将 `chat_history` 上下文附件随首条新消息透明下发！
       - **体验**：用户点 DSH 原生分叉按钮即可无缝得到继承完整历史的新 AAID 会话，不再是假草稿粘贴。
   - **能力门控 Rewind**：
     - 严格读取 `agent.capabilities`（`supportsRewindConversation` / `supportsRewindFiles` / `supportsRewindBoth`）；能力全为 `false`（如 ACP）时直接不渲染 Rewind 按钮。
     - 支持回溯的厂商（Claude：对话+文件+两者；Codex/Pi/OMP：对话；OpenCode：两者）在 `conversation.chat.turnTail` 提供 DSH 风格 Rewind 菜单（二次确认文件回滚风险）；执行成功后将回溯标记持久化并更新 `turnBoundaries` 与 UI 视觉分隔线，诚实反映历史截断点。

**Phase 5 验收标准（CI `ci.yml` + `acceptance.yml`）**：
- `subagent-mirror.test.mjs` 覆盖：Provider 子代理创建/流式更新/嵌套两层树/重连去重、Paseo 托管子代理 `continuable` 续聊与 Detach/Archive。
- `fork-rewind.test.mjs` 覆盖：`isSeeded` 精确反查分叉点并携带 `forkContext`、各厂商 Rewind 能力门控矩阵、跨重启 `turnBoundaries` 恢复。
- 真实实例截图（Claude Code / Codex 车道）：触发子代理调用后，原生头部 Subagent 药丸显示真实子代理、点击在主视图/右侧栏打开看到实时工具卡与输出、点击 `paseo_subagent` 卡片直接跳转；Fork 按钮无缝拉起继承上下文的新会话。

---

### Phase 6：Paseo 工作台增强、文档重置与验收收口

**目标**：按需补齐 Paseo 其余高价值用户可见前端能力，彻底清理过时文档与旧代码残余，完成全链路验收。

**核心任务**：

1. **空白会话启动增强（`src/client/surfaces/hero-options.tsx` → `conversation.hero.options`）**
   - 仅空白 AAID 会话显示：
     - **Worktree 隔离切换**：可选“当前目录”或“新建 Paseo Worktree + 起始分支”（调用 `create_paseo_worktree_request` / `branch_suggestions_request`）。
     - **导入已有 Provider 会话**：弹出可搜索列表（`fetchRecentProviderSessions`），一键 `importAgent` 并将历史摘要回填进新 AAID 会话。
     - **Agent Profile 快捷套用**（可选）。

2. **右侧栏 Changes / Diff & 行级 Review 面板（`src/client/surfaces/changes-tab.tsx` → `sidebar.right.pane.tab`）**
   - 仅 AAID 会话提供 `aaid-changes` 标签页（由 `conversation.input.dock` 变更计数药丸一键打开）：
     - 订阅 Paseo `getCheckoutStatus` / `observeCheckoutDiff`，展示变更文件树与红绿 Diff；
     - 支持在 Diff 行上添加 Review 批注，自动以 Paseo `type: 'review'` 附件附加到下一轮 Prompt。

3. **文档与 CI 彻底重置**
   - 重写 [docs/ARCHITECTURE.md](./ARCHITECTURE.md)：废除互相打架的旧 ADR-001~016，沉淀全新的干净 ADR（执行平面、隔离协议、复用边界、Subagent 镜像、单一持久化、鉴权通信）。
   - 重写 [docs/ACCEPTANCE.md](./ACCEPTANCE.md) 与 [docs/ACCEPTANCE.zh.md](./ACCEPTANCE.zh.md)（修正版本、消除重复/错乱能力 ID、纳入原生预设零干扰验收与 Subagent 交互验收）。
   - 更新 [README.md](../README.md)、[README.zh-CN.md](../README.zh-CN.md)、[docs/DETAIL.md](./DETAIL.md)、[docs/DETAIL.zh.md](./DETAIL.zh.md)。
   - 升级 `.github/workflows/ci.yml`（新增包体积/禁用导入门禁、文件大小上限校验、状态机覆盖）与 `.github/workflows/acceptance.yml`（新增原生预设零干扰测试车道 + Subagent 真实交互截图车道）。

---

## 六、高风险陷阱清单与预防对策

| 风险点 | 具体技术成因（已从源码核实） | 计划内的硬防线 |
|---|---|---|
| **`agent/pre-step` 返回空 messages 后队列不自动续跑** | `dsh-agent-loop/src/agent.ts:362-365` 在 `phase.step === 0 && decision.messages.length === 0` 时直接 `return false`，`kick()` 退出并回到 `idle`，不会自动续跑新入队的 `next-turn`。 | ① 运行中 `agent/inbox/inserted` 已将新消息转入 Paseo 队列并移出 DSH inbox；② Preset 另挂 `agent/status` 兜底监听，`idle` 时若 `inbox.nextTurn.length > 0` 立即补唤醒。 |
| **零配置 DSH Key 时 `preStep` 抛错或图片上传被拒** | `agent.ts:295` 要求 `agent.model.current() !== undefined`；`commands.ts:352` 带图提交会调 `ctx.llm.resolveModelInfo()` 检查 `inputModalities` 含 `'image'`。 | 保留唯一隐藏 `SilentLlmAdapter`（`provider: 'aaid'`, `listModels: () => []`, `inputModalities: ['text', 'image']`），并在 `agent/inbox/inserted` / `claimed` 时写入会话级 `agent.model.select()`。 |
| **多窗格同时显示 AAID 与原生会话时的 `single` 槽冲突** | DSH `conversation.input.model` / `permission` 为页面级 `single` 槽（不支持 per-session 分发）。 | 动态门禁仅追踪主舞台（`uiSession.adapter.current`）且非 AAID 立即 `standDown()` 释放；当未来 DSH 将两槽改为 `chain` 或提供 per-session `available` 时，仅需替换 `src/client/isolation/seat-gate.ts` 一处。 |
| **`read` / `bash` 原生工具卡格式不严导致退化** | `BashRow` 若 `args.description` 为空会判成 persistent 终端退化；`ReadRow` 要求正文严格匹配 `<path>...</path>\n<type>file</type>\n<content>\n...\n</content>`。 | 在 `tool-mapper.ts` 集中封装构造器并用严格正则单元测试锁死；Phase 0 Spike A 在真实 DSH 浏览器截图中目视确认。 |
| **Provider Subagent 镜像创建真实子会话的权限/鉴权约束** | `dsh-api-session-controller` 可能只允许经 `ctx.subagents` 注册的 Provider 合法打开子会话。 | Phase 0 Spike B 先实测；如受限则直接走标准 `ctx.subagents.registerProvider`（参考 `dsh-ntr` 的 `acp-local` 接线，仅在 AAID 会话内部激活，不暴露多余宿主工具）。 |
| **`dsh-client-ui-conversation` 的 `TodoPanel` 在 `turn/start` 清空** | `todos` 投影在每个 `turn/start` 重置为 `null`。 | `BindingStore` 持久化最新 `lastTodos`；每次 `turn/start` 后仅当存在未完成项时补写一次 `todo/write`，避免无意义日志膨胀。 |
| **Provider 差异导致的 Token 统计错误** | Anthropic/Claude 的 `inputTokens` 与 `cachedInputTokens` 是分离的，部分厂商则是包含关系。 | `stream-emitter.ts` 按 Paseo `AgentUsage` 协议约定与 Provider 语义分桶映射，并写跨厂商单测钉死。 |
| **DSH 升级导致插件失效** | 依赖非公开内部 API（如 `dsh-client-ui-primitives`、`useChat` 私有字段）最易在升级时崩盘。 | 前端零导入 `primitives`；不读任何私有 store 内部字段；所有可选宿主服务通过 `ctx.get` + `ctx.inject` 探测并 fail-open。 |

---

## 七、最终验收门槛（Definition of Done）

重构完成必须**同时满足**以下 4 组客观门槛（全部由 GitHub Actions 流水线产出证据）：

1. **原生预设零干扰（一票否决项）**：
   - `standard` / `ptc` / `minimal` 会话中：模型选择器无任何 `aaid` 条目、`conversation.input.model.options`（如 Agent Teams）正常显示、权限选择器原样工作、`/` 菜单 <200ms 弹出且含完整 DSH 命令与技能、网络请求 0 次 `/api/aaid/*`（0 个 404）、全局默认模型零污染。
2. **原生 UI 复用闭环**：
   - 流式 Markdown、思考折叠、`bash`（含真实 stdout 与退出码）、`read`（可点击打开文件）、`edit`/`write`（原生 Diff）、`grep`/`glob`、`web_search`/`web_fetch`、`AskUserQuestion`（含多题/多选/纯文本）、标准工具审批（不侵占 `approval.detail`）、Todo 坞、Compaction、原生 Branch Fork 均由 DSH 原生组件承载并通过真实截图验证。
3. **Paseo 核心增强能力完整可用**：
   - 首轮前可选 Agent/Model/Thinking/Mode/Feature Controls 并自动继承上次选择；支持纯图/纯文件附件且后续轮次绝不重发；统一单队列（编辑/Steer/Interrupt/Withdraw）；Background Work 停止有效；**Subagent 真实子会话镜像（头部树 + 主视图/右侧栏实时流与工具卡 + 嵌套 + 托管子代理交互）**；能力门控 Rewind；跨 DSH 重启与 HMR 恢复对话零历史重放；远程/非 loopback 访问正常。
4. **工程质量与契约合规**：
   - `lib/client.js` 零处导入 `@deepseek-ai/dsh-client-ui-primitives`；零处调用 `appendPluginRecord()`；零处未清理 `<style>` 或 `console.info` 调试噪音；`docs/ARCHITECTURE.md` 与 `docs/ACCEPTANCE.md` 与代码 100% 一致；总代码量结构紧凑、模块边界清晰、主 CI 与验收 CI 全绿。
