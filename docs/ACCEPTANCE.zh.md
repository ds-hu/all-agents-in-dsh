# 验收规格：DSH 上的 AAID 展示面（重写版）

> **v0.11.0 更新：** `.github/workflows/acceptance.yml` 已改为面向进程内嵌入式
> Paseo 引擎（移除外部 daemon 安装/启停与 `6867` 端口检查），且仅上传脱敏
> artifact（不再向分支回写截图）。PR 01–18 的 Actions 证据与 Echo / 真实厂商
> 覆盖状态见 [docs/refactor/CAPABILITY-LEDGER.md](refactor/CAPABILITY-LEDGER.md)。

[English](ACCEPTANCE.md) · **中文（本文件为基准版）**

本文件是 `all-agents-in-dsh` 在 `refactor/aaid` 分支上的截图验收契约。它取代 v0.2.0 规格——那份规格描述的是已删除的浏览器端和 `data-aad-*` DOM 契约。现在的验收证明的是**新的**客户端树（`src/client/index.tsx`、`src/client/surfaces/*`、`src/client/tools/*`）在真实 Paseo agent 上的表现；如果重写版没有发出某个 hook，本规格把该能力声明为 product-gap，而不是断言一个不存在的 hook。

判定只认 GitHub Actions（`.github/workflows/acceptance.yml`）。本验收不在本地运行：本地截图或本地 Playwright 进程都不算证据。一条能力只有同时具备工作流 Chrome 产出的 PNG 和 sidecar，才算通过。

## 0. 一句话结论与范围

验收为每条能力启动一个 DSH Session，走 AAID preset，发送一条真实 Paseo agent（或确定性 ACP echo 夹具）能完成的 prompt，然后同时判定截图像素和 DOM 断言。它证明：DSH 原生会话、AAID composer 的 agent/model 与 mode 控件、通过 `ctx.userQuestions` 的 Host 权限桥、原生工具卡与待办卡、usage、附件、agent 的 ACP 命令列表、在声明支持 rewind 的 provider 上的 rewind、设置页、标准 preset 的零干扰页面，以及 daemon 下线后的错误路径。当前重写版有四个行被声明为缺口：三个 product-gap 是产品展示面（或确定性生产者）缺失；rewind 是环境缺口，因为本车道没有 provider 声明支持它。

## 1. 判定口径

一次运行通过，必须**每一条 required 行**同时满足：

1. 预期路径上存在已提交的 PNG；
2. `.meta/<row>.json` sidecar 中 `ok: true`；
3. 所有 `required !== false` 的断言成立。

每个阶段打印一次 `AAID_ACCEPTANCE_RESULT {json}`，它是机器判定结果，包含 `verdict`、`required`、`missing`、`errors`、`skipped`、`pending`、`safeUrl`。`captured` 列出已通过的行。工作流在 `verdict !== "pass"`、`missing` 非空，或 secret/文件守卫失败时判失败。

P0 缺失即**未验收**，哪怕截图看起来正确。本车道的 required 门禁由确定性 ACP echo 夹具承担：CI 网关没有可用的 Codex `responses` 端点，也没有 Anthropic `/v1/messages` 端点，厂商 CLI 无法被驱动。厂商行仍可作为尽力而为的证据被截取，但不参与 required 门禁。`capabilityStatus` 中声明为 `product-gap` 的行仍会被截图，并记入 `pending`；它既不能满足 required 行，也不参与门禁。删除一个 gap 行而不补上对应展示面，属于修改规格，不是修测试。

## 2. 能力清单

能力 id 同时是文件名和文档锚点。`agent.*` 行由 `acceptance/matrix.json` 的 `capabilityAgents` 限定作用域；page 行只截一次。标为 **required** 的行会在所有 required agent 上门禁，除非作用域列另有说明。

| 行 | 作用域 | 新 UI 中的证据 | 状态 |
|----|--------|----------------|------|
| `agent.stream` | echo | `[data-chat-flow-kind="user"]` 中出现用户行；`[data-slot="conversation.chat.flow"]` 中出现 agent 的精确 marker；assistant 文本已渲染；composer 回到空闲 | required |
| `agent.tools` | echo | 展开 turn/step 折叠后出现原生卡 `[data-tool="<wire name>"]` 且 `data-state="ok"`；echo 行的计划更新由原生待办 dock 单独证明。Paseo 专属卡只在观察到时记录，绝不伪造 | required |
| `agent.permission` | echo | Host 桥把 ACP 权限请求送进 `ctx.userQuestions`；原生卡 `[data-question-key]` 出现，选中一个 `[data-option-row]`，请求被提交；echo 夹具还会在回复中报告拒绝结果 | required |
| `agent.error` | echo | 阶段 B 关闭 daemon 后：出现 DSH 原生 turn-error 行，**或** AAID badge 带 `data-aaid-error` / `data-aaid-turn-state="failed"`；composer 仍可输入 | required |
| `agent.todos` | echo | 原生清单 dock `[data-testid="todo-panel"]`；三行 `li[data-status]`；第二个计划快照状态为 completed、pending、pending | required |
| `agent.usage` | echo | `[data-aaid-context-meter]` 内的 `[data-aaid-context-bar]` 带 `aria-valuenow=12345` 与 `aria-valuemax=200000`，并显示格式化后的计数 | required |
| `agent.rewind` | — | 声明的环境缺口：本车道可达的 provider 都不声明 rewind（echo 夹具不支持；Claude Code 因网关缺少 `/v1/messages` 无法运行）。菜单有单测覆盖，但此处不算已证明 | product-gap |
| `agent.attachments` | echo | 通过 composer 的 file input 附加一张真实 PNG；agent 报告 `saw image image/png <bytes> bytes` 与 `attachments: 1 received` | required |
| `agent.agent-picker` | echo | 未启动会话（`data-aaid-started="false"`）：`[data-aaid-composer-trigger]` 打开根菜单（`模型`/`思考强度`/`智能体` 行）；智能体分区为每个 catalog agent 列出一行 `[data-aaid-provider-option]`，每行带 `[data-aaid-agent-icon]`；Claude 渲染 `claudecode-color` + `source=bundled` + 独立 `img[src^="data:image/svg+xml"]`，Codex 同理，Cursor 存在时为单色 mark | required |
| `agent.thinking-seat` | echo | 已启动会话：根菜单**没有**智能体行；思考强度分区（`[data-aaid-menu-section="thinking"]`）列出“默认”与当前模型的 `[data-aaid-thinking-option]` 行，当前项已勾选 | required |
| `agent.model-seat` | echo | 已启动会话（`data-aaid-started="true"`）：`[data-aaid-composer-controls]` 带 `data-aaid-provider`、`data-aaid-model` 与 `data-aaid-thinking`；根菜单不渲染智能体分区，`[data-aaid-provider-option]` 为零行；模型分区列出 `[data-aaid-model-option]` 行且当前项已勾选 | required |
| `agent.mode-seat` | echo | `[data-aaid-mode-controls]` 提交 `data-aaid-mode="read-only"`；下一次 agent 回复报告 `mode: read-only` | required |
| `layout.narrow` | echo | 390×844 下页面无横向滚动、composer 卡片完整可见、composer trigger 为单个 28px 行（智能体名与思考强度说明隐藏、模型可见）、模式 chip 收成 ≤96px 且同处一行、composer 高度 ≤125px、头部徽标隐藏文字、上下文读数 ≤26px、发送/模式可达，打开的锁定菜单（无智能体分区、零 provider 行）完整落在视口内 | required |
| `agent.interrupt` | echo | agent 运行期间 Host patch `turnState: streaming`，因此 `[data-aaid-cancel]` 出现；点击它调用 `turn.cancel`，badge 必须在时限内离开 active 状态。AAID 控件不出现则该行失败 | required |
| `standard.isolation` | page | 全新 context 使用 DSH 自带的 Standard preset：首页 preset chip 显示 `标准模式`；没有 `[data-aaid-*]` 控件；`[data-slot="conversation.input.model"] button[aria-haspopup="menu"]` 列出带 `[data-provider-id]`/`[data-model-id]` 的 `[role="menuitemradio"]` 行且没有 `aaid`；`[data-slot="conversation.input.permission"] button` 能打开选项菜单；`[data-trigger-menu]` 列出 DSH commands（`[data-source="skill"]` 分组仅作补充记录）；`/api/aaid` 请求数为零 | required |
| `settings.page` | page | DSH 设置弹窗内的 `[data-aaid-settings-section]`；`[data-aaid-open-settings]` 打开 `[data-aaid-settings-page]`、`[data-aaid-connection]`，且每个 matrix agent 有一行 `[data-aaid-provider]` | required |
| `agent.queue` | echo | 声明 gap：队列 dock 存在，但 ACP echo provider 在 turn 运行期间没有确定性排队项 | product-gap |
| `agent.subagents` | echo | 声明 gap：ACP 没有确定性的“子 agent 已创建”事件，镜像 footer 无法在不依赖模型自由发挥的情况下填充 | product-gap |
| `agent.commands` | echo | 发送包含 “commands” 的 prompt 后输入 `/`：DSH 自己的 `[data-trigger-menu]` 打开，AAID 分组 `[data-trigger-menu] [data-source="aaid"]` 可见，`[role="option"]` 行包含 `review`、`test`、`release-notes` | required |
| `dashboard.sidebar-agent` | page | 原生侧栏展开 Workspace 分组后，至少两行 `[data-row-key^="session:"]`，AAID 行带 `[data-aaid-sidebar-agent]` 标记 | required |

### 2.1 窄屏证据

`layout.narrow` 行在回合结束后把 echo 会话切到 390×844。本次截图运行中（验收
48756897550），页面滚动宽度保持 390px，composer 卡片在视口内实测 351×98px，单个
composer trigger 实测 96×28px（智能体名与思考强度说明隐藏，只剩省略号截断的模型名），
模式 chip 实测 38px 且同处一行，composer 高度 98px，头部徽标（bot 图标 + 状态点）36px，
fork 动作 24px，上下文读数从 44px 卡片压成 22px 一行；打开的锁定菜单（无智能体分区、
零 provider 行）实测 208×68px，完整落在视口内（`left=8`，`top=703`）。

![390×844 下的 AAID](acceptance/images/layout.narrow--echo.png)

![390×844 下的 AAID 锁定 composer 菜单](acceptance/images/layout.narrow-menu--echo.png)

五个 `paseo_*` 工具卡（`paseo_subagent`、`paseo_worktree_setup`、`paseo_plan`、`paseo_mcp`、`paseo_tool`）不作为 required 断言。这些卡是真实存在的（`[data-aaid-tool-kind="<kind>"]`、`[data-aaid-tool-state]`），但 echo 夹具无法强制 Host 发出这些 wire name，vendor agent 是否调用也取决于模型。观察到时，sidecar 会把它们记入 `tools.paseo`；它们永远不能满足 required 行。

## 3. 证据契约

每行在 `docs/acceptance/images/` 下只写一张 PNG 和一个 sidecar：

```
docs/acceptance/images/agent.stream--echo.png
docs/acceptance/images/.meta/agent.stream--echo.json
```

sidecar 是证据的机器可读部分，包含行 id、capability、agent/provider、文件、`required`、`ok`、`skipped`、`error`、断言列表、脱敏 URL、DSH/Paseo/插件版本、网关 base/model（不含 key）、viewport 和本次运行身份。只有所有 required 断言为真、且判定时 PNG 存在，`ok` 才为 true。

`index.json` 合并两个阶段，携带最终 `verdict`、`missing`、`pending`、`dismissed` 覆盖层和脱敏后的 console 问题。工作流会把图片、sidecar 与 `index.json` 提交回验收分支；dashboard 从那里读取。

没有 sidecar 的图片不是证据。sidecar `ok: false` 时，即使 PNG 存在，对应 required 行也失败。产物名和 sidecar 中的 URL 以 `token=***` 脱敏；启动 token 不得进入 PNG 名、日志或已提交文件。

## 4. 选择器契约

`scripts/e2e/selectors.mjs` 是唯一的选择器表，按稳定性分级：

- **P0**：本插件自己的 `data-aaid-*` hook。P0 缺失 = 能力未验收。
- **P1**：DSH slot 锚点（`[data-slot="…"]`）和 DSH 拥有的稳定结构属性（`[data-row-key]`、`[data-tool]`、`[data-state]`、`[data-question-key]`、`[data-testid="todo-panel"]`、`[data-composer-card]`）。
- **P2**：稳定但不是文档化扩展点的 DSH chrome（composer 按钮、portal 菜单、file input）。
- **P3**：本地化文案与 role。所有 label 集中在一张表，提供 zh/en 变体，改一处即可同时覆盖两个方向。

正在使用的 P0 hook（全部由重写版发出）：

| Hook | 展示面 |
|------|--------|
| `[data-aaid-session-badge]`、`-turn-state`、`-error`、`-cancel` | `surfaces/session-badge.tsx` |
| `[data-aaid-composer-controls]`、`-provider`、`-model`、`-thinking`、`-started`、`-composer-trigger`、`-provider-option`、`-model-option`、`-thinking-option`、`-menu-section`、`-menu-back`、`-agent-icon`、`-agent-icon-source` | `surfaces/composer-controls.tsx`、`ui/agent-icon.tsx` |
| `[data-aaid-mode-controls]`、`-mode`、`-mode-option`、`-feature`、`-feature-option` | `surfaces/mode-controls.tsx` |
| `[data-aaid-context-meter]`、`-context-bar` | `surfaces/context-meter.tsx` |
| `[data-aaid-queue]`、`-queue-row`、`-queue-held` | `surfaces/queue-dock.tsx` |
| `[data-aaid-background]`、`-background-row` | `surfaces/background.tsx` |
| `[data-aaid-subagents]`、`-subagent-row` | `client/index.tsx` 的 `sessionPanelActivities` 注册 |
| `[data-aaid-interaction-card]`、`-interaction-request` | `surfaces/interaction-card.tsx`（当前未注册） |
| `[data-aaid-rewind]`、`[data-aaid-fork]` | `surfaces/rewind.tsx` |
| `[data-aaid-settings-section]`、`-page`、`-open-settings`、`-connection`、`-provider`、`-provider-count` | `surfaces/settings.tsx` |
| `[data-aaid-tool-kind]`、`-tool-state` | `tools/types.ts`（仅 Paseo 专属卡） |

为本验收新增的属性都是纯展示属性，并在对应文件处注明：composer/mode 的 option 包裹层、badge 的 `data-aaid-error`/cancel hook、settings 的 open hook。它们不改变行为。旧的 `data-aad-*` 表被刻意移除；截图不能靠已删除客户端的兼容选择器通过。

page 行还使用下列 DSH 自有选择器。它们是 `scripts/e2e/screenshots.mjs` 中的常量（page 行的归属文件），并写入每个 sidecar，因此失败会点名确切选择器：

| 行 | 选择器 | 证明 |
|----|--------|------|
| `standard.isolation` | `[data-slot="conversation.input.model"] button[aria-haspopup="menu"]`，随后 `[role="menuitemradio"] [data-provider-id]` / `[data-model-id]` | 原生 model 选项仍存在，且没有 provider 为 `aaid` |
| `standard.isolation` | `[data-slot="conversation.input.permission"] button` + 可见 `[role="menu"]` 行 | 原生权限选择器与选项完好 |
| `standard.isolation` | `[data-composer-card] button[aria-haspopup="listbox"]`、`[data-trigger-menu]`、`[data-trigger-menu] [role="listbox"]`、`[data-source="skill"]` | 原生 `/` 菜单列出 DSH commands；skills 仅作补充 |
| `dashboard.sidebar-agent` | `[data-row-key^="workspace:"][role="treeitem"][aria-expanded]`，随后 `[data-row-key^="session:"]` 与 `[data-aaid-sidebar-agent]` | 展开折叠的 Workspace 分组后真实 Session 行可见，且 AAID 行带标记 |
| `agent.commands` | `[data-trigger-menu] [data-source="aaid"]` 与 `[data-trigger-menu] [role="option"]` | AAID slash source 在原生 input-trigger 菜单中渲染 agent 的 ACP 命令 |

有两个已发布展示面被刻意**不**假设：

- `conversation.approval.card` 没有被 `src/client/index.tsx` 注册。权限问题通过 `ctx.userQuestions` 到达，所以验收走原生通用问答流（`[data-question-key]`、`[data-option-row]`、提交）。回退的 `[data-aaid-interaction-card]` 会被记录，但不是 required。
- 原生 model picker 不再选择 AAID 模型。不存在 `aaid-<provider>` 路由：`SILENT_PROVIDER` 只发布一个静默的 `aaid/default` adapter，真正的选择器是 AAID composer 控件。

## 5. `acceptance/matrix.json`

matrix 是 agent、prompt、作用域和声明 gap 的唯一事实来源；驱动不会硬编码能力清单。

| 键 | 含义 |
|----|------|
| `agents[]` | Paseo provider id、label 和 prompt 字段：`promptStream`、`promptTools`、`permissionPrompt`、`interruptPrompt`、`errorPrompt`；echo 专属：`promptTodo`、`promptUsage`、`promptAttachments`、`promptModeCheck`、`promptModeReadback`、`promptQueue`、`promptQueueSecond`、`promptCommands`，以及可选的 `permissionDeniedMarker`（echo） |
| `agentCapabilities[]` | 所有 agent 行；`agent.error` 只在阶段 B 截图 |
| `pageCapabilities[]` | 只截一次的 page 行 |
| `capabilityAgents` | 缩小某行的作用域（echo 专属行、claude 上的 rewind） |
| `capabilityStatus` | `product-gap` 行及其一行原因，原因写入 `pending` |
| `required.agents` | 参与门禁的 agent；文档化的 harness-only 安装可以缩小该集合 |
| `markers` | 驱动等待的精确回复字符串 |
| `errorReadyPrompt` | 阶段 A 留下的、供阶段 B 使用的已绑定 Session 的 prompt |
| `timeoutsMs` | 每能力超时上限；`AAID_TURN_SETTLE_MS` 限制 settle 时间 |

Agent prompt 是普通用户消息，不选择路由，也不编码旧的 `aaid-*` model id。`promptStream` 要求精确回复；`promptTools` 要求执行一条 shell 命令并给出精确后缀；`permissionPrompt` 要求在 workspace 之外写文件；`promptCommands` 包含 “commands”，让夹具声明 `review`、`test`、`release-notes`；`errorPrompt` 只在 daemon 下线时运行。

## 6. 验收流程

### 6.1 安装与 Host 探测

工作流安装 DSH 与固定版本的 Paseo CLI，安装插件，写入只启用 matrix 中 agent 的 profile patch（`enabledAgentsMode: selected`），在 loopback 端口启动 DSH，并探测插件自己的 Host 面。重写版没有 `/aaid/status` 路由：Host 传输是认证的 `/aaid` RPC 通道加上 SSE 路由 `/api/aaid/stream`。探测先把启动 token 换成浏览器 session cookie，再要求 `200 text/event-stream`；未注册时是 401/404。随后驱动等待 `[data-aaid-composer-controls]`，证明 catalog 已到达 composer。

### 6.2 阶段 A — daemon 在线

阶段 A 按 matrix 顺序截取除 `agent.error` 外的所有行：

1. 在独立 context 中截 `standard.isolation`（DSH 自带 Standard preset）。
2. 在独立 context 中截 `settings.page`。
3. 每个 agent 一个 context；每条能力都新建一个 AAID Session（workspace、preset、空会话、通过 composer 控件绑定 provider）。
4. 截 `dashboard.sidebar-agent`；截图前会展开折叠的 Workspace 分组，再统计 Session 行。
5. 若 `AAID_ERROR_PREP=1`，为每个 required agent 留下一个已绑定的 Session，并把其侧栏 row key 写入 `docs/acceptance/images/.meta/error-sessions.json`。

该阶段写自己的 `AAID_ACCEPTANCE_RESULT` 和 `index.json`。某条能力失败不会中断后续能力；失败被记录，运行继续。

### 6.3 阶段 B — daemon 下线

工作流停止 daemon 及其进程树，证明端口已关闭，然后按 `data-row-key` 重新打开准备好的行。daemon 不可用时，下一次发送必须暴露错误：DSH 原生 turn-error 行，或 AAID badge error。composer 必须仍可输入。若阶段 A 没有留下 handoff，阶段 B 记为失败，而不是静默跳过 `agent.error`。`--only agent.error` 是唯一受支持的阶段 B 调用；daemon 在线时该行以 `daemon-up` 跳过，工作流的豁免只接受这一行。

### 6.4 只报告模式

workflow_dispatch 输入 `screenshot_only: true` 只截图并上传，不因缺图让 job 失败。它用于调试验收本身，不是验收；sidecar 仍如实记录 `ok` 与 `missing`。

## 7. 真实 agent 与夹具

当 CLI 和凭据就绪时，matrix 运行三个 agent：

| Agent | Provider id | 角色 |
|-------|-------------|------|
| Codex | `codex` | 真实 agent：工具、权限、流式、错误 |
| Claude Code | `claude` | 真实 agent：工具、权限、流式、错误，以及唯一的 rewind 证明 |
| ACP echo | `echo` | 确定性夹具，覆盖 vendor agent 无法稳定触发的展示面 |

`test/fixtures/acp-echo/agent.mjs` 通过 stdio 说 ACP。它的触发条件是实测行为，不是第二套产品 API：`permission`/`write` 请求权限；`todo` 间隔 2.5 秒发两次计划快照；`usage` 报告 200,000 中的 12,345；`mode-switch` 报告当前 mode；`commands` 声明 `review`、`test`、`skill:release-notes`；`slow` 用 `AAID_ECHO_SLOW_MS`（默认 25 秒）延迟；附加的图片会得到 `saw image <mime> <bytes> bytes` 回复。echo 行是 todos、usage、attachments、model/mode seat、ACP 命令菜单和队列尝试的确定性证据。vendor 行证明真实路径：真实 ACP agent、真实权限提示、真实工具调用。

required agent 不在 catalog 中属于验收失败。工作流不会静默丢弃：setup guard 和逐行错误都会点名 provider。

## 8. 最脆弱的环节

1. **权限展示面。** Host 桥通过 `ctx.userQuestions.ask` 作答；question composer 渲染的是通用流程。如果 DSH 改掉 `[data-question-key]`/`[data-option-row]`，拒绝路径就会失效，即使桥本身正确。保持原生问答流为首要断言；AAID interaction card 只是回退，不是第二套实现。
2. **turn-state 契约。** Host 从 `agent/status` 广播 `session-patch { turnState: 'streaming' | 'idle' }`，badge 的 `[data-aaid-cancel]` 只在 active 时存在。interrupt 行依赖该 patch：如果 `agent/status` 不再触发，控件就不会出现，该行会显式失败。settle 仍优先使用已发布的 stop 控件，因为 Host patch 没有逐 turn 的终态帧，而亚秒级 echo turn 可能在两次轮询之间结束。
3. **Provider/catalog 时序。** composer 控件只在 catalog 帧之后出现。daemon 慢会耗尽该能力的超时；sidecar 会点名缺失的 P0 hook，工作流会附带 DSH 日志。
4. **Vendor 模型行为。** 真实 agent 可能忽略 prompt 或选择别的工具。断言点名精确的工具/marker；失败是真实 agent 回归，不是选择器回退。
5. **选择器漂移。** P1/P2 hook 属于 DSH，不属于本插件。DSH 升级重命名 slot 是有意的维护事件：更新 `selectors.mjs`、读新源码、重跑验收；不要降低 P0 要求。

## 9. 复现方式

```bash
# 完整验收（两个阶段）：只在 GitHub Actions 运行。
gh workflow run acceptance.yml --ref refactor/aaid

# 为调试缩到一个 agent（仍然在 CI；matrix 决定行）。
gh workflow run acceptance.yml --ref refactor/aaid -f agents=echo

# 编辑验收时的只报告截图。
gh workflow run acceptance.yml --ref refactor/aaid -f screenshot_only=true

# 查看一次运行。
gh run view <run-id> --log
```

输入：`agents`（逗号分隔，空 = matrix）、`screenshot_only`（布尔）、`dsh_version`（可选 pin）。Secrets：`AAID_LLM_API_KEY`、`AAID_GATEWAY_BASE`、`AAID_GATEWAY_MODEL`、`AAID_DSH_VERSION`、`AAID_PASEO_VERSION`，以及可选的 vendor CLI 安装开关。网关 key 会被掩码，绝不写入 sidecar 或文件名。

产物：`docs/acceptance/images/`（PNG、`.meta/*.json`、`index.json`）由工作流提交回验收分支；运行同时上传同一目录、`dsh.log` 和脱敏后的 Host 探测头。`acceptance` 分支是构建后的评审面；只有工作流提交后的 PNG 才是最终证据。

## 10. 本验收刻意不声称的内容

- 不声称已删除的 v1 客户端可用，也不为它保留兼容选择器。
- 不声称五个 `paseo_*` 卡会确定性出现。
- 不声称 queue/subagents/sidebar-agent 已完成：这三个 product-gap，加上 rewind 环境缺口，就是上面四个声明的 gap。`agent.commands` 不再是 gap：它通过原生 `/` 菜单的 `aaid` 分组证明。
- 不声称 vendor agent 在未安装其 CLI 与凭据时仍会运行；setup guard 会显式失败，而不是跳过。
- 不在开发机上运行。CI 是唯一判定者，本地截图不是验收证据。
