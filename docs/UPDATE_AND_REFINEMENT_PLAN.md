# `all-agents-in-dsh` 升级、纠偏与优化最终执行计划（复审定稿 · 原生复用优先）

> **状态**：**已复审定稿，待指令启动执行**（本次仅修订计划，**未修改仓库任何代码或配置**）。
>
> **目标边界**：最大化复用 **DSH `0.3.0-rc.4` 原生业务组件、工厂槽位与官方原语**（仅在语义不同或原生无对应组件时才自造组件），在独立 `aaid` Preset 中完整还原 **Paseo 的 Agent 交互能力**；**明确排除** DSH 工作台已有的能力（新建 Git Worktree、编辑文件、内置终端、通用文件浏览器、Changes/Diff 工作台）；并在 DSH GUI 设置面板中**直接检测与控制本机 Paseo Daemon**。

---

## 一、复审核心修正：三层原生组件复用原则（推翻旧版“一刀切禁导 `ui-primitives`”）

复审 DSH `0.3.0-rc.4` 源码后发现，上一版 `REFACTOR_PLAN.md` 的「前端零导入 `@deepseek-ai/dsh-client-ui-primitives`」规则已**不再是最优解**：
- 在 DSH `0.2.3-alpha.2` 之后，`@deepseek-ai/dsh-client-ui-primitives` 已正式成为 **`immediately: true` 的动态插件包**（`v0.2.3-alpha.2/client-packages-dynamic-plugins/guide.md` 明确推荐通过 `@deepseek-ai/dsh-client-ui-primitives/client` 引入）；官方内置插件（如 `dsh-cua/src/client/ComputerUseSettings.tsx:3`）直接从 `@deepseek-ai/dsh-client-ui-primitives/client` 导入 `Switch` 等组件。
- 若继续禁用它，我们就得保留现仓 **727 行手写 `src/client/ui/primitives.tsx` + 重复图标 + 手写表单/日志/确认弹窗/JSON 树/Markdown**，既违背“尽量复用 DSH 原生组件”，视觉与交互（焦点、无障碍、动效、主题变量）也必然和 DSH 原生漂移。
- **同时正视风险**：官方指南注明 `ui-primitives/client` 导出 API 仍属 *pre-stable*。因此采用 **“单一薄适配层收敛（`src/client/ui/dsh-ui.ts`）” + CI 门禁** 控制升级成本——将来若 DSH 改名某个原语，只需改这 1 个文件。

### 1.1 三层复用决策规则

| 层级 | 定义 | 规则 |
|---|---|---|
| **Tier 1（最高优先）** | **DSH 原生业务组件 / 槽位 / 工厂** | 同语义能力直接写原生 Session 事件或调用原生 Factory，**零自造 UI**。 |
| **Tier 2（其次优先）** | **DSH 官方通用原语（`@deepseek-ai/dsh-client-ui-primitives/client`）** | 原生无业务槽位但有通用原语时，经 `src/client/ui/dsh-ui.ts` 统一再导出复用；**绝不重复手造 `Button` / `Switch` / `Checkbox` / `Input` / `Menu` / `Modal` / `RiskConfirmation` / `SettingsForm` / `TerminalBlock` / `MarkdownText` / `JsonTree` / `ConnectionIndicator` 等**。 |
| **Tier 3（最后手段）** | **AAID 自造轻量组件** | **仅当组件语义与 DSH 不同，或 DSH 确实没有对应组件时**才自造；且其内部的子元素仍必须优先复用 Tier 2 原语。 |

### 1.2 全插件 UI 组件「复用 vs 自造」复审定责表

#### A. Tier 1：直接复用 DSH 原生业务面（零自定义 UI）

| 能力 | 原生承载机制 | 备注 |
|---|---|---|
| 流式 Markdown / 思考折叠 / 用户气泡 / 附件栏 / 停止键 / 压缩行 | 标准 `user/message`、`agent/assistant-stream`、`assistant/message`、`compaction/*` | 零自造 |
| 标准 8 类编码工具卡（Shell / Read / Edit / Write / Grep / Glob / WebSearch / WebFetch） | `tool-mapper.ts` 写入原生工具名与 `meta` → `BashRow` / `ReadRow` / `FileMutationRow` / `SearchRow` / `WebRow` | 零自造 |
| Agent 反问表单（`AskUserQuestion`） | `ctx.userQuestions.ask()` → 原生 `QuestionComposer` | 零自造 |
| 标准 2 键计划审查 | `ctx.userQuestions.ask({ intent: { kind: 'plan-review' } })` → 原生 `PlanReviewPanel` | 零自造 |
| 标准 2~3 键工具审批 | `ctx.userQuestions.ask({ intent: { kind: 'approval' } })` + `renderFactorySlot('conversation.approval.card', ...)` | 不碰 `conversation.approval.detail`；Phase 0 核验 `0.3.0-rc.4` `Remember my choice` / `subject` props |
| Todo 清单坞 | `todo/write` → 原生 `TodoDock`（`TodoPanel`） | 零自造 |
| 原生分支 Fork 按钮 | 原生 `TurnTail` Branch → `isSeeded` 透传 Paseo `buildForkContext` | 零自造按钮 |
| Subagent 子对话浏览与交互 | 真实 DSH 子会话 → 原生 `sessionPanelActivities`（宿主 `subagents` 栏）+ 右侧栏 `SidebarChatTab` + `SubagentReadOnlyComposer` | 仅补充 `aaid-subagents` 活动栏承载生命周期/归档/脱离 |
| **设置页外壳与导航入口** | **`plugins.bundle.config`（`key: 'all-agents-in-dsh'`，`summary` + `page`）** + **`settings.section` + `settings.section.icon`** | **复审修正**：**删除 `settings-entry.tsx` 里自造的 `<Modal>` 弹层**，直接复用 DSH 原生插件页/设置页容器！ |

#### B. Tier 2：复用 `@deepseek-ai/dsh-client-ui-primitives/client`（通过 `src/client/ui/dsh-ui.ts`）

| 现仓/旧计划自造物 | 替换为 DSH 原生原语 | 收益 |
|---|---|---|
| 手写 `Button` / `Chip` / `StateDot` / `Segmented` / `Tooltip` / `input` / `checkbox` / `select` | `Button`、`Pill`、`Tag`、`StateDot`、`Switch`、`Checkbox`、`Input`、`SegmentedControl`、`SegmentedTabs`、`Tooltip`、`HoverCard`、`DisclosureRow`、`Toast`、`MarqueeText`、`PathLabel` | 彻底淘汰 727 行 `src/client/ui/primitives.tsx` 的绝大部分 |
| 手写 `Menu` / `useOutsideClick` / `useEscape` / `anchoredStyle` | `Menu`、`MenuItemButton`、`MenuSurface`、`MenuGroup`、`SubmenuPanel`、`useAnchoredMaxHeight`、`useDismissOnOutsidePointer` | 原生定位、无障碍、键盘与动效完全一致 |
| 手写 `Modal` 与自造高风险二次确认弹层 | **`Modal`、`RiskConfirmation`**（用于停止 Daemon / Desktop 托管风险 / 跨 Provider 切换 / 文件 Rewind） | 原生 `RiskConfirmation` 自带确认勾选框与禁用门控 |
| 设置页手写表单/密码框/状态行/保存栏 | **`SettingsForm`、`SettingsValueField`、`SettingsSecretField`、`SettingsFormModel`、`ConnectionIndicator`** | 原生支持 read-only / override / reset / secret 不回显语义与连接指示器动效 |
| 设置页手写 `<pre>` 日志框 | **`TerminalBlock`**（附原生滚动、截断、复制） | 直接呈现本机 Paseo Daemon 日志尾部 |
| `paseo_plan` 工具卡与多选项计划预览 | **`MarkdownText` + `DisclosureRow`** | 原生 Markdown 排版/代码高亮/折叠 |
| `paseo_worktree_setup` 工具卡 | **`TerminalBlock` + `DisclosureRow`** | 原生终端输出样式（ANSI、滚动、复制） |
| `paseo_mcp` / `paseo_tool` 工具卡 | **`JsonTree` / `CodeBlock` + `DisclosureRow`** | 原生结构化 JSON 折叠树，大幅瘦身 `src/client/tools/*` |
| 手写通用 SVG 图标（`icons.tsx`） | 原生 `icons/*`（`IconRefreshOutlineRegular`、`IconCheckOutlineRegular`、`IconInfoOutlineRegular` 等） | 仅保留 DSH 没有的外部 Agent 品牌 logo |
| 手写剪贴板/相对时间/移动设备判断 | `useClipboardCopy`、`relativeTime`、`focusWithoutRing`、`isMobileDevice`、`useModalLayer` | 零重复工具函数 |

> **兼容兜底规则**：如果某个目标原语在 DSH `0.3.0-rc.4` 的 `Menu` 等 API 上缺少特定行为（如 `dsh-ntr` `#43` 的双层下钻菜单 `popupPlaced` 聚焦），**只在 `src/client/ui/dsh-ui.ts` 或对应业务组件加最小外层包装**，绝不整套重写底层原语。

#### C. Tier 3：仅在这些语义不同 / 原生无组件处自造轻量组件

| 组件 | 为什么必须自造（不可直接复用） | 内部仍复用的 Tier 2 原语 |
|---|---|---|
| `ui/agent-icon.tsx` | DSH 无外部 Agent（Claude/Codex/Cursor/Pi/OMP/Muse/Mistral Vibe）彩色品牌 logo | 无（纯 SVG 品牌资产，参考 `dsh-ntr v0.8.4` `2c82354` 单一源） |
| `surfaces/composer-controls.tsx` | **语义不同**：DSH `ModelSelect` 绑定全局 LLM 目录且写全局默认模型；Paseo 是「Provider → Model → Thinking」三层并支持切换 Handoff | 外壳/菜单/行/滚动/截断全复用 `Pill`、`MenuSurface`、`MenuItemButton`、`MenuGroup`、`useAnchoredMaxHeight`、`useDismissOnOutsidePointer`、`MarqueeText`、`RiskConfirmation`（切换 Agent 确认） |
| `surfaces/mode-controls.tsx` | **语义不同**：DSH `PermissionSelect` 管宿主沙箱；Paseo 管远端 Agent `Mode` 与动态 `AgentOptionControl` | 复用 `Pill`、`Menu`、`MenuItemButton`、`Switch`、`Tag` |
| `surfaces/context-meter.tsx` | **语义不同**：DSH `ContextMeter` 依赖 `request/header` 启发式拆分；Paseo 上报真实窗口/USD 费用/`sessionMetrics`/账号限额 | 仅自造 14px SVG 环形表与进度条；弹层复用 `MenuSurface` / `HoverCard` + `useAnchoredMaxHeight` + `useDismissOnOutsidePointer` |
| `surfaces/queue-dock.tsx` | **语义不同**：DSH `QueueDock` 只懂 inbox，不懂 Paseo `steer`/`held`/`interrupt`/Agent 间消息 | 复用 `DisclosureRow`、`Button`、`StateDot`、`Tag` |
| `surfaces/background.tsx` | **语义不同**：DSH `job_*` 与 Paseo 后台任务语义不同 | 复用 `Pill`、`Menu`、`MenuItemButton`、`StateDot` |
| `surfaces/interaction-card.tsx`（仅 `aaid-choice:` 分支） | **语义不同**：原生 `ApprovalCard` 仅 2~3 键、`PlanReviewPanel` 仅 2 键、`QuestionComposer` 不含厂商分页/自定义混合；**`aaid-perm:` 已走 Tier 1 `conversation.approval.card`** | 复用 `Button`、`Checkbox`、`Input`、`MarkdownText`、`DisclosureRow`、`Tag` |
| `surfaces/rewind.tsx` | **原生无组件**：DSH `0.3.0-alpha.1` 已移除内置 Rewind UI | 复用 `Button`、`Menu`、`MenuItemButton`、`RiskConfirmation`（文件回滚确认） |
| `tools/paseo-subagent.tsx` | **原生无组件**：点击工具卡跳转对应真实 DSH 子会话的交互 | 复用 `DisclosureRow`、`StateDot`、`Tag`、`Button` |
| `surfaces/settings.tsx`（业务编排） | **原生无组件**：DSH 无本机 Paseo Daemon 探测/启停/多 Host 语义 | **所有表单与反馈控件 100% 复用 Tier 2**：`SettingsForm`、`SettingsValueField`、`SettingsSecretField`、`ConnectionIndicator`、`StateDot`、`SegmentedTabs`、`SegmentedControl`、`Switch`、`Button`、`Tag`、`RiskConfirmation`、`TerminalBlock`、`DisclosureRow`、`useClipboardCopy`、`relativeTime` |
| `surfaces/session-badge.tsx` & `sidebar-agent.tsx` | **原生无组件**：展示外部 Agent 来源与状态 | 复用 `StateDot`、`Tag`、`Tooltip` + `agent-icon.tsx` |
| `surfaces/hero-options.tsx`（可选） | **原生无组件**：空白会话「导入已有 Provider 会话」 | 复用 `Button`、`Modal`、`Input`、`MarqueeText`、`StateDot` |

> **未引入的原生禁区**：仍然严格**禁止**导入 `@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-dockkit` 以及任何宿主包 `/src/` 私有路径；`tsdown.config.mjs` 的 `EXTERNAL` 仅新增 `@deepseek-ai/dsh-client-ui-primitives/client`（与 `react`、`react-dom`、`@deepseek-ai/cordis`、`@deepseek-ai/dsh-client-ui-slots`、`zod` 并列）。

---

## 二、已锁定的基线与架构决策

### 2.1 参考基线（已同步/核验）

| 组件 | 现仓基线（`v0.4.0` / `55ee7df`） | 锁定目标基线 | 关键说明 |
|---|---|---|---|
| **DSH** | `0.2.2-rc.5`（`engines.dsh: >=0.2.2-rc.5 <0.3.0`，Node `>=22.16.0`） | **`0.3.0-rc.4`**（`engines.dsh: ^0.3.0-rc.4`，Node `^24.22.3 \|\| >=26.13.1`，Cordis `4.2.0`，React `19.3`） | 现仓 `engines.dsh` 在 `0.3.0-rc.4` 上直接拒载 |
| **`ref/paseo`** | `779d6c129`（≈ `v0.20.2`） | **`main` `341912cd0`（`v0.22.3`，2026-12-22，+730 commits）** | 本机全局 `paseo` CLI 当前为 `0.20.2`，需支持版本差提示与兼容 |
| **`ref/dsh-ntr`** | fork `Pheobe-Southwood/dsh-ntr` `v0.6.0`（`c685cce`） | **上游 `GDWhisper/dsh-ntr` tag `v0.8.4`（`56df263`）** | 已添加 `upstream` remote 并 fetch 全部 tag（`v0.6.0..v0.8.4` 共 141 commits）；未覆盖本地 `ref/dsh-ntr` 未提交改动（`D AGENTS.md`、`?? AGENTS纪律.md`） |

### 2.2 已锁定的 4 项关键决策

| # | 决策项 | 最终结论 | 约束与边界 |
|---|---|---|---|
| **DEC-1** | 本机 Paseo Daemon 控制实现 | **调用本机 `paseo` CLI（`execFile`，固定参数数组，零 shell）** | 不将 `@getpaseo/server` 打入运行时依赖；`paseo` 版本永远与用户本机 Daemon 一致；CLI 缺失时优雅降级为「只读 `paseo.pid` + 远端连接 + 安装指引」。 |
| **DEC-2** | `dsh-ntr` 借鉴基线 | **严格以 `GDWhisper/dsh-ntr` `v0.8.4`（`56df263`）为准** | 吸收其已验证的 DSH `0.3.0` 适配方案（`#51` SSE exact-route、SessionPanel Activity、`continuable` 子代理、`rc.2` 子会话裁决、`#43` 选择器键盘契约、上下文占用卡片、热重载 SSE 关流与 RPC epoch 自愈、默认 Agent 回退、失败报告、单一品牌图标源与文件规模门禁）。 |
| **DEC-3** | `allowMidChatProviderSwitch` | **完整接通 Paseo `agent.provider.switch.request`（默认 `false`）** | 开启后，已启动会话的 Agent 选择器允许发起带上下文交接（handoff）的跨 Provider 切换；必须用原生 **`RiskConfirmation`** 二次确认、展示切换横幅，失败回滚且不破坏原绑定。 |
| **DEC-4** | **前端组件复用策略（本次复审新增锁定）** | **三层复用原则：Tier 1 原生业务面 > Tier 2 `ui-primitives/client`（经单一 `dsh-ui.ts` 收敛）> Tier 3 语义不同才自造** | 废除“一刀切禁导 `ui-primitives`”与手写 `primitives.tsx`；删除自造设置 `<Modal>`；CI 门禁改为限制只允许经 `src/client/ui/dsh-ui.ts` 白名单导入 `ui-primitives/client`，继续严禁 `dsh-client-store`、`dsh-client-ui-dockkit` 与私有路径。 |

---

## 三、外部生态更新带来的硬约束与必改方案

### 3.1 DSH `0.2.2-rc.5` → `0.3.0-rc.4`（结合 `dsh-ntr v0.8.4` 实战验证）

| 领域 | DSH `0.3.0-rc.4` 变更 / 陷阱 | 本项目落地规则 |
|---|---|---|
| **运行门槛与打包** | Node `^24.22.3 \|\| >=26.13.1`；Cordis **`4.2.0`**（`cordis-plugin-*` `1.2.0`）；React **`19.3`**；`bundle-row-package-selection`（Bundle `dependencies` 优先于宿主） | `package.json` 同步升级 `engines` 与 devDeps（`@types/react ~19.3`）；DSH 包（含可选 peer `@deepseek-ai/dsh-client-ui-primitives`）全部保持在 `peerDependencies` + `devDependencies`；`tsdown` externals 加入 `@deepseek-ai/dsh-client-ui-primitives/client`。 |
| **SSE 路由防桌面更新死锁**（`dsh-ntr` `98a19cf`） | 把长连接 SSE 挂在 `ctx.connection.fetch.register('/api/...')` 会进入宿主 `connection/request` waterfall；**Desktop 更新会等待该长连接 drain 直到 10s 超时失败** | **优先挂载至 `webServer` exact-route 表**（绕开 `/api` 前缀 waterfall，沿用同一鉴权/准入校验）；若路径被占用则回退至 `ctx.connection.fetch.register` 并记 warning 日志。 |
| **Subagent UI 迁移至 Session 面板**（`dsh-ntr` `dd42b9a`） | DSH `0.3.0` 移除了会话头部的 `subagent-catalog` 入口，统一改由 **`ctx.sessionPanelActivities`** 承载；且宿主 `subagents` 栏把 `mode: 'external'` 硬编码为静态不可点击灰行 | 镜像后的真实子会话直接点亮宿主 `subagents` 栏；同时通过 `ctx.inject(['sessionPanelActivities'], ...)` 注册补充栏（`id: 'aaid-subagents'`, `order: 210`）：映射真实生命周期与耗时、`onClick` 按 `childId` 保持引用稳定、严禁向宿主 effect 抛错。 |
| **Continuable 子代理契约**（`v0.2.3-alpha.4` + `dsh-ntr` `dd42b9a`） | `SubagentProvider.prepareContinuable()` 移除，改为 `readonly continuable = true` + `inheritsParentContext`；`childSessionMeta()` 移除 `isSeeded`；**`continuable` 子会话首条任务以 `agent-message` 投递** | 对齐新契约；`turn-driver.ts` / `aaid-listeners.ts` 正确识别 `continuable` 子会话首条 `agent-message`。 |
| **子会话预设裁决**（`dsh-ntr` `8c3e9fd`） | 若把 `origin === 'subagent'` 一律视作外部 addressed 子会话，会导致从子代理列表打开的 AAID 子会话丢失 AAID 控件 | 仅依据子会话自身的 `agentPreset === 'aaid'`（及旧运行时显式 `currentAddress` 标记）裁决。 |
| **宿主服务与投影** | `AgentLoop.createAgent`/`resume`/`createFromData` 私有化 → **`ctx.agents.*`**；Session 状态迁至 **`ctx.sessionData`**；热读改用 **`getProjections()`**；空 `seed: []` 不再写 `session/end-seed`；`ctx.emit()` 汇总抛出 `AggregateError` | 全仓清查替换旧调用；`SubagentMirror` 统一走 `ctx.agents.create()`；监听器异常隔离。 |
| **设置页与槽位** | `settings.section` 同时呈现在设置页与插件页 Bundle 行（`settings.section.view`）；支持 `plugins.bundle.config`（`view: 'summary' \| 'page'`）与 `settings.section.icon`；`conversation.session.panel.indicator` 已移除；`ConversationViewRequest.focus` 改为 tagged union；内置 rewind UI 已移除 | **不再手搓设置 `<Modal>`**，直接复用原生插件配置页与设置页壳子，并用官方 `settings.section.icon`。 |
| **HMR 与插件更新后重载**（`dsh-ntr` `5901292` / `0c55669` / `d4f7d52`） | 插件 reload 注销 SSE 后旧 `ReadableStream` 悬空，未刷新页面假绿灯且丢 pending 交互 | Host `transport.ts` 卸载强制 `closeAll()` 并清定时器；Client 在 `CLOSED` 或 RPC `epoch` 推进时自动重连并对账 pending 交互。 |

### 3.2 Paseo `0.20.2` → `0.22.3`（`341912cd0`）

1. **【破坏级】私有 Owner IPC 认证（`#13415`，`21b2705f9`）**：本机 Daemon 绑定 `$XDG_RUNTIME_DIR/paseo/` 或 `/tmp/paseo-<uid>/` 的 `0600` Unix socket（Windows 随机命名管道）并在 `paseo.pid` 发布 `ownerEndpoint`；**TCP `127.0.0.1:6767` 不再接受 `local-credential`！**
   - 本机自动模式：优先读 `paseo.pid.ownerEndpoint` 直连私有 IPC；无 `ownerEndpoint` 的旧版 `0.20.x` Daemon 走 `COMPAT` TCP 回退并提示升级。
   - 远端模式：走 `ws://`/`wss://`/`host:port` + `ctx.credentials`（绝不对非本机地址读 `local-credential`）。
2. **统一 Awake/Asleep 配置编辑（`asleep-chat 1..5/5`：`#14306` `#14323` `#14327` `#14330` `#14341`）**：接入 `applyAgentConfig(agentId, patch)`（含 `null` 清除选项）+ `stored_agent_updated`（兼容旧 Daemon 回退到分立 setter）。
3. **Subagent 归档与生命周期（`#13535`，`9b14a9466`）**：协商 `CLIENT_CAPS.providerSubagentArchive` 与检测 `serverInfo.features.unarchiveAgent`，接入 `archiveProviderSubagents`、`unarchiveAgent`、`archivedAt`。
4. **Steer 门控与远端结算（`#13555`、`#13058`、`#14269`）**：乐观 steer 门控于 `capabilities.steering` 与非 slash 命令；持久化 `lastSettledTurnId`。
5. **可靠性增强**：ACP 切模型刷新 thinking（`#14215`）、close/swap heartbeat 防崩（`#13684`）、异常帧守卫与上传大小上限（`#13893`）、sync catch-up 帧上限（`#14058`/`#13895`）、统一派生 Provider 注册表与图标（`#13153`）、Mistral Vibe 归一化兼容。

### 3.3 从 `dsh-ntr v0.8.4` 吸收的 UI / UX 与工程细节

| 借鉴源（commit） | 落地模块与原生复用方式 |
|---|---|
| `a84e593`（PR #43 原生选择器与键盘契约） | `composer-controls.tsx` / `mode-controls.tsx`：外壳直接复用 Tier 2 `Pill` / `MenuSurface` / `MenuItemButton` / `MenuGroup`，仅补窄屏限宽保护、`popupPlaced` 首帧聚焦与 capture-phase `Escape`/`Shift+Tab`。 |
| `33714f8` + `f712c53`（上下文圆环占用卡片） | `context-meter.tsx`：自造 14px 圆环 + 总占用进度条，弹层外壳复用 Tier 2 `MenuSurface` / `HoverCard`（左边缘锚定，测量 hook 定位禁用 CSS `anchor()`），只展示 Paseo 真实上报数据。 |
| `3e952f5`（默认 Agent 清除与回退） | `settings.tsx` + `catalog.ts` + `bindings.ts`：「默认」徽标悬浮/聚焦变为「取消默认」；清空后按「最近完成回合的 `(agentKind, modelId, thinkingOptionId)` → 首个就绪」回退，仅填补空选择。 |
| `5901292`（SSE 热重载关流与对账） | `transport.ts` + `client/store/*`：重载主动 `closeAll()`；`CLOSED` 或 RPC epoch 变化自动重连并对账 pending 交互；诊断快照含脱敏 pending asks。 |
| `d13c768` + `2a5deb5`（分页提问与折叠） | `interaction-card.tsx`（`aaid-choice:`）：多题分页、自由文本配对、可折叠至头部摘要行（内部复用 Tier 2 `Button`/`Input`/`Checkbox`/`MarkdownText`/`DisclosureRow`）。 |
| `769db4a` + `1763cc3`（失败/崩溃报告） | `src/host/log.ts` + `settings.tsx`：留存有界脱敏报告（≤20 条），设置页直接用 `DisclosureRow` + `TerminalBlock` / `CodeBlock` 展示与 `useClipboardCopy` 复制。 |
| `2c82354` + `4ac1fa2` + `60a3e41`（品牌图标与视觉细节） | `src/client/ui/agent-icon.tsx`：单一彩色外部 Agent 品牌图标源；可选空白 AAID 会话轻背景图标。 |
| `31e2911` + `40dda76`（模块化与体积门禁） | 样式集中、核心协调器拆分（`aaid-service.ts` ≤ 350 LOC）、CI 增加有效行数与白名单导入门禁。 |

---

## 四、现仓 `v0.4.0` 偏差纠偏清单（逐条销项）

| ID | 现仓问题（已核实） | 纠偏后行为与验收断言 |
|---|---|---|
| **D1** | `package.json` 锁死 `dsh <0.3.0` / Node 22 / React 19.2 / Paseo `0.20.2` | 升级至 DSH `0.3.0-rc.4` / Node `>=24.22.3` / React `~19.3` / Paseo `0.22.3`，CI 全绿。 |
| **D2** | `aaid-service.ts:767-785` `settings.set` 只改内存不落盘 | 拆出 `settings-store.ts`，经 `ctx.get('configEditor').edit(ctx.fiber.entry, ...)` 持久化；缺失/被 override 显式报错；凭据走 `ctx.credentials.modifyRecord()`。 |
| **D3** | `settings.tsx` 无本机 Daemon 检测/控制、无凭据录入、无多 Host 编辑、无 Provider 诊断；且 `settings-entry.tsx:88` 手搓 `<Modal>` 承载设置页 | 复用 **`plugins.bundle.config` + `settings.section` + `settings.section.icon`**（删掉自定义 `<Modal>`），内部控件 100% 复用 `SettingsForm` / `SettingsValueField` / `SettingsSecretField` / `ConnectionIndicator` / `TerminalBlock` / `RiskConfirmation` 等 Tier 2 原语。 |
| **D4** | `ui/primitives.tsx`（727 行）与 `ui/icons.tsx` 重复造轮子；`tools/*`（710 行）手搓终端/Markdown/JSON 展示 | 收敛为薄适配层 `src/client/ui/dsh-ui.ts`，大幅删除 `primitives.tsx` 与通用 `icons.tsx`；`paseo_plan` 复用 `MarkdownText`、`paseo_worktree_setup` 复用 `TerminalBlock`、`paseo_mcp`/`paseo_tool` 复用 `JsonTree`/`CodeBlock`。 |
| **D5** | `host-pool.ts` / `target.ts` 只走 `127.0.0.1:6767` + `local-credential` | 本机模式优先读 `paseo.pid.ownerEndpoint` 走私有 IPC，旧 pre-IPC Daemon 回退并提示版本差。 |
| **D6** | `InteractionCard` 未在 `client/index.tsx:26` 注册 | 正式注册 `conversation.composer` chain（`priority: -2`）：`aaid-perm:` 调原生 `conversation.approval.card`；`aaid-choice:` 渲染多选项/分页卡片（内部复用 Tier 2 原语）。 |
| **D7** | `aaid-listeners.ts:16` 注释称在 `agent/created` 写路由；`plainForwardText` 丢弃带附件运行中消息 | 仅在 `agent/inbox/inserted` / `claimed` 写入会话级静默路由；统一抽取附件上传函数，支持运行中带图/带文件转发。 |
| **D8** | `ForkContext` 丢弃 `buildForkContext` 返回值；`applyRewind` 不记录截断边界 | 打通 `isSeeded` 新会话首轮透明注入 `chat_history`；Rewind 成功后持久化截断点、裁掉后续 `turnBoundaries` 并渲染截断分隔线。 |
| **D9** | `turn-driver.ts:269` 硬编码 `'queue'`；`'interrupt'` 未实现 | 落实 `'steer'` / `'queue'` / `'interrupt'` 三档（`'steer'` 门控 `capabilities.steering`）。 |
| **D10** | `allowMidChatProviderSwitch` 有开关无逻辑 | **已锁定接通**：对接 `agent.provider.switch.request`（默认 `false`），原生 `RiskConfirmation` 弹窗确认 + Handoff 横幅 + 失败回滚。 |
| **D11** | `subagent-mirror.ts` 纯 1.5s 轮询、无托管 `continuable` 子代理、未接 `SessionPanel` Activity 与归档 | 推送驱动（断流轮询兜底）；镜像 `one-shot` + `continuable`；适配 DSH `0.3.0` `ctx.sessionPanelActivities` 与 Paseo `0.22.3` 归档/脱离。 |
| **D12** | `aaid-service.ts:611` 拒绝 `modeId === null`；未迁至 `applyAgentConfig`；单文件 893 LOC；SSE 走 `/api` prefix | 接入 `applyAgentConfig`（兼容旧 Daemon 回退）；拆分 `daemon-controller.ts` / `settings-store.ts` / `rpc-router.ts` / `aaid-service.ts`（≤350 LOC）；SSE 优先 `webServer` exact-route + `closeAll()` + `reload-epoch`。 |

---

## 五、模块设计与关键契约规格

### 5.1 前后端目录结构（极简、复用优先）

```text
src/
├── shared/
│   ├── ids.ts, protocol.ts, state-machines.ts
├── host/
│   ├── config.ts, aaid-service.ts (≤350 LOC)
│   ├── settings-store.ts        # 【新增】configEditor + credentials 持久化
│   ├── rpc-router.ts            # 【新增】强类型 RPC 分发器
│   ├── log.ts                   # 环形日志 + 有界失败/崩溃报告（≤20 条）
│   ├── transport.ts             # webServer exact-route SSE（防 Desktop 更新死锁）+ closeAll() + epoch
│   ├── store/bindings.ts        # bindings.v2.json（新增 rewindBoundary / lastSettledTurnId / lastCompletedRoute）
│   ├── paseo/
│   │   ├── target.ts            # paseo.pid (ownerEndpoint) + 旧版 COMPAT local-credential
│   │   ├── daemon-controller.ts # 【新增】只读探测 + 白名单 execFile('paseo', ...) + 串行锁 + 脱敏日志尾部
│   │   ├── host-pool.ts         # auto-local IPC / custom ws(s) / 多 Host + 断连自愈
│   │   ├── client-adapter.ts    # applyAgentConfig / switchProvider / archiveProviderSubagents / unarchiveAgent / uploadFile
│   │   ├── catalog.ts           # 单监听目录 + enabledAgentsMode + 显式默认清除/回退 + provider.inspect
│   │   └── normalizer.ts        # Paseo 0.22.3 协议归一化
│   └── runtime/
│       ├── silent-adapter.ts, turn-driver.ts, stream-emitter.ts
│       ├── tool-mapper.ts, interaction-bridge.ts, subagent-mirror.ts
├── preset/
│   └── index.ts, aaid-listeners.ts
└── client/
    ├── index.tsx                # 装配 + 注册 settings.section/icon + plugins.bundle.config + sessionPanelActivities + InteractionCard
    ├── verdict.ts, gate.ts, slots.ts
    ├── isolation/               # model-seat.tsx, slash.ts
    ├── store/                   # global.ts, session.ts, hub.ts, transport.ts (epoch/SSE 重连对账), hooks.ts
    ├── ui/
    │   ├── dsh-ui.ts            # 【新增】@deepseek-ai/dsh-client-ui-primitives/client 唯一收敛适配层（白名单再导出）
    │   ├── agent-icon.tsx       # 外部 Agent 彩色品牌 logo（单一源）
    │   ├── styles.ts            # 单一受控 .aaid-* 样式表（仅补原生原语没有的布局胶水）
    │   └── locales.ts           # 单一 aaid 中英词典
    ├── tools/                   # 大幅瘦身：内部复用 TerminalBlock / MarkdownText / JsonTree / DisclosureRow
    └── surfaces/                # composer-controls, mode-controls, context-meter, queue-dock, background,
                                 # interaction-card, rewind, subagent-activity,
                                 # session-badge, sidebar-agent, settings, hero-options(仅导入会话)
```

### 5.2 `LocalDaemonController` 精确规格（`src/host/paseo/daemon-controller.ts`）

#### 显式状态机（判别联合类型）
```ts
export type LocalDaemonState =
  | { readonly kind: 'uninstalled'; readonly paseoHome: string; readonly reason: string }
  | { readonly kind: 'stopped'; readonly paseoHome: string; readonly cliVersion?: string; readonly configuredListen: string; readonly logPath: string }
  | { readonly kind: 'starting'; readonly paseoHome: string; readonly since: number }
  | { readonly kind: 'running-ready'; readonly paseoHome: string; readonly pid: number; readonly workerPid?: number; readonly listen?: string; readonly ownerEndpoint?: string; readonly serverId?: string; readonly startedAt?: string; readonly desktopManaged: boolean; readonly daemonVersion?: string; readonly cliVersion?: string; readonly logPath: string; readonly legacyPreIpc: boolean; readonly versionSkew?: string }
  | { readonly kind: 'running-not-ready'; readonly paseoHome: string; readonly pid: number; readonly desktopManaged: boolean; readonly logPath: string }
  | { readonly kind: 'stopping'; readonly paseoHome: string; readonly pid: number; readonly since: number }
  | { readonly kind: 'restarting'; readonly paseoHome: string; readonly pid?: number; readonly since: number }
  | { readonly kind: 'auth-required'; readonly paseoHome: string; readonly pid?: number; readonly listen?: string; readonly logPath: string }
  | { readonly kind: 'error'; readonly paseoHome: string; readonly code: DaemonErrorCode; readonly message: string; readonly logTail?: readonly string[] }
```

#### 只读探测与 CLI 命令映射（固定 `execFile` 参数数组，绝不经 shell）

| RPC Action | 执行方式 | 超时 | 后置动作 | 安全约束 |
|---|---|---|---|---|
| `daemon.localStatus` | 读 `<paseoHome>/paseo.pid` + `config.json` 摘要；缓存探测 `paseo` CLI（30s）；按需调 `paseo daemon status --home <home> --json` | 5s | 合并连接池 `getDaemonStatus()` | 仅允许本地模式或本机路径；不泄露 `config.json` 敏感字段 |
| `daemon.start` | `execFile(paseoBin, ['daemon', 'start', '--home', home, '--json'])` | 30s | `pool.ensureConnected('default')` + 刷新目录 + 广播 `daemon-state` | `inFlight` 互斥锁；已 `running-ready` 幂等返回 |
| `daemon.stop` | `execFile(paseoBin, ['daemon', 'stop', '--home', home, '--json'])` | 20s | 校验 `paseo.pid` 未被替换；`desktopManaged` 无 `confirmDesktopManaged: true` 时拒绝；断开 `default` | 前端必须经原生 **`RiskConfirmation`** 二次确认 |
| `daemon.restart` | `execFile(paseoBin, ['daemon', 'restart', '--home', home, '--json'])` | 35s | 保留 supervisor；重连池并刷新目录 | `inFlight` 互斥锁 |
| `daemon.reload` | `execFile(paseoBin, ['daemon', 'reload', '--home', home, '--json'])` | 15s | 仅重载 `config.json`；刷新目录 | 仅 `running-ready` 可用 |
| `daemon.logs` | 安全读取 `logPath` 末尾最多 `limit`（默认 80、上限 400）行，最多 256 KiB | 3s | 正则脱敏 Token/Password | 校验为普通文件且在预期路径 |

错误码枚举：`CLI_NOT_FOUND` | `DAEMON_BUSY` | `DAEMON_NOT_READY` | `DAEMON_START_FAILED` | `DAEMON_STOP_FAILED` | `DAEMON_REPLACED` | `DESKTOP_MANAGED_GUARD` | `REMOTE_HOST_UNSUPPORTED` | `AUTH_REQUIRED` | `AUTH_FAILED` | `LOG_UNAVAILABLE` | `TIMEOUT`

### 5.3 新增 RPC 与 SSE 协议契约（`src/shared/protocol.ts`）

- **本机 Daemon 管控**：`daemon.localStatus`、`daemon.start`、`daemon.stop`、`daemon.restart`、`daemon.reload`、`daemon.logs`
- **凭据管理**：`credential.status`（仅返回 `{ hostId, hasCredential, source }`）、`credential.set`、`credential.clear`
- **Provider 与会话切换**：`provider.inspect`、`session.switchProvider`
- **Subagent 与导入**：`subagents.archive`、`subagents.unarchive`、`subagents.detach`、`import.listRecent`、`import.session`
- **失败报告**：`diagnostics.reports`、`diagnostics.clearReports`
- **SSE 帧**：`daemon-state`、`reload-epoch`（随 `ready` 下发）

### 5.4 设置面板规格（复用原生壳子 + Tier 2 表单原语）

- **挂载方式**：
  - 同时注册 **`plugins.bundle.config`（`key: 'all-agents-in-dsh'`）**（在插件页直接提供 `summary` 与完整 `page`）和 **`settings.section` + `settings.section.icon`**（在设置页直达同一套配置视图）。
  - **删除自定义 `<Modal>`**：打开/关闭/滚动/面包屑完全交给 DSH 原生壳子。
- **摘要态（`summary`）**：原生 `StateDot` / `ConnectionIndicator` 展示本机 Daemon 状态 + 版本号 + 就绪 Agent 数 + 快捷按钮（`启动 Daemon` / `连接` / `重启` / `断开`）。
- **完整页（原生 `SegmentedTabs` 5 分组，表单统一由 `SettingsForm` 包裹）**：
  1. **本机 Daemon**：状态网格（PID/Worker/监听/Owner IPC/`PASEO_HOME`/版本差/`desktopManaged`）、控制按钮（`Button` + 停止用 `RiskConfirmation`）、按需展开日志抽屉（`DisclosureRow` + **`TerminalBlock`** + `useClipboardCopy`）。
  2. **连接与多 Host**：主模式 `SegmentedControl`（自动本机 IPC / 自定义地址）、附加 Host 增删测连、`SettingsValueField` + **`SettingsSecretField`**（录入/更新/清除远端 Token，永不回显明文）。
  3. **Agent Provider**：`全部就绪` / `手动勾选`（`SegmentedControl`）、每行彩色品牌图标 + `StateDot` + `Tag` 能力徽章 + `Switch` + `默认`/`取消默认` 按钮 + `检查安装`（`provider.inspect`）。
  4. **默认行为**：生效默认 Agent（显式或自动回退说明）、默认 Mode、运行中发送行为（`Steer` / `Queue` / `Interrupt`）、`Switch` 开关（自动连接 / 回合中切换 Agent / 投影 Todo / 空白会话轻背景图标）、`SettingsValueField` 空闲超时。
  5. **诊断与报告**：SSE epoch 状态、脱敏 Pending 列表、失败回合/崩溃报告（`DisclosureRow` + `TerminalBlock` / `CodeBlock` + 一键复制/清空）。
- **保存语义透明**：利用 `SettingsForm` 原生 read-only / saving / failed 提示，区分 `.volatile()` 即时生效项与需重载项；`configEditor` 拒绝或缺失时明确显示真实原因。

### 5.5 明确排除清单

- **不做**：新建 Git Worktree 选择器/创建器、文件编辑器、内置终端 Tab、通用文件浏览器、右侧栏 Git Changes/Diff 与行级 Review 工作台、语音/听写、定时任务/Loop/Hub、向外部 Agent 注入 DSH 工具或系统提示词。
- **保留轻量可选交互**：空白 AAID 会话「导入已有 Provider 会话」（`import.listRecent` + `import.session`）。

---

## 六、分阶段执行路线图（Phase 0 → Phase 6）

> **CI 纪律**：所有类型检查、构建、单元测试、打包检查与 Playwright 视觉验收**全部推送分支通过 GitHub Actions 执行**，不在本地执行可由 CI 执行的构建/测试或启动本地浏览器。每 Phase 绿灯后推进下一 Phase。

### Phase 0：依赖升级与 DSH `0.3.0-rc.4` / Paseo `0.22.3` 接缝验证
- 升级 `package.json`：`engines.node: "^24.22.3 || >=26.13.1"`、`engines.dsh: "^0.3.0-rc.4"`、DSH devDeps/peers 至 `0.3.0-rc.4`（含可选 peer `@deepseek-ai/dsh-client-ui-primitives`）、Cordis `4.2.0`、`@types/react ~19.3`、`@getpaseo/client` + `@getpaseo/protocol` 至 `0.22.3`。
- 更新 `tsdown.config.mjs`：`EXTERNAL` 加入 `@deepseek-ai/dsh-client-ui-primitives/client`；CI 门禁改为「① 仅 `src/client/ui/dsh-ui.ts` 允许导入 `@deepseek-ai/dsh-client-ui-primitives/client`；② 严禁导入 `dsh-client-store`、`dsh-client-ui-dockkit` 及私有路径」。
- 更新 `.github/workflows/ci.yml` 与 `acceptance.yml`：Node 升至 `24.22.3+`，Paseo fixture 对齐 `0.22.3`。
- CI 实测核定 6 个接缝结论并写入 `docs/ARCHITECTURE.md`：
  1. `lib/client.js` 运行期 `require('@deepseek-ai/dsh-client-ui-primitives/client')` 在真实 Web/Desktop 正常解析；
  2. `webServer` exact-route SSE vs `/api` prefix 回退；
  3. `ctx.configEditor.edit` + `ctx.credentials.modifyRecord` 真实行为；
  4. `plugins.bundle.config` + `settings.section.icon` 官方渲染；
  5. `conversation.approval.card` factory props（`Remember my choice` / `subject`）；
  6. `ctx.sessionPanelActivities` + `continuable: true` 子会话与首条 `agent-message`。
- **退出门槛**：typecheck + unit + bundle 门禁全绿。

### Phase 1：私有 IPC 连接 + `LocalDaemonController` + 宿主拆分与持久化
- 改造 `target.ts` / `host-pool.ts`（优先 `paseo.pid.ownerEndpoint` 私有 IPC，兼容旧 pre-IPC TCP 回退与 `0.22.3` 心跳修复）。
- 新增 `daemon-controller.ts`、`settings-store.ts`、`rpc-router.ts`，精简 `aaid-service.ts` ≤ 350 LOC。
- 扩展 `src/shared/protocol.ts` 与 `src/host/log.ts`（失败报告留存）。
- 升级 `transport.ts`（exact-route SSE + `closeAll()` + `reload-epoch`）。
- **退出门槛**：IPC/回退、`LocalDaemonController` 状态机/参数安全/Desktop 保护、`configEditor` 持久化/override 拒绝、exact-route SSE 与 `closeAll()` 单测全绿。

### Phase 2：建立 `dsh-ui.ts` 收敛层 & 设置面板原生重构（含本机 Daemon GUI 管控）
- 新建 `src/client/ui/dsh-ui.ts`，白名单再导出所需的 `@deepseek-ai/dsh-client-ui-primitives/client` 组件、hook 与标准图标；同步瘦身/淘汰旧 `src/client/ui/primitives.tsx` 与通用 `icons.tsx`；用 `TerminalBlock` / `MarkdownText` / `JsonTree` / `DisclosureRow` 瘦身 `src/client/tools/*`。
- 重写 `settings.tsx`，**移除 `settings-entry.tsx` 的自定义 `<Modal>`**，接入 `plugins.bundle.config`（`summary` + `page`）+ `settings.section` + `settings.section.icon`。
- 落地 5 分组设置页（本机 Daemon、连接与多 Host/凭据、Agent Provider 与默认清除/回退、默认行为、诊断与失败报告）。
- **退出门槛**：CI Playwright 视觉验收覆盖 `stopped` → 启动 → `running-ready` → 重启/重载/`RiskConfirmation` 停止 → `desktop-managed` 保护态 → `SettingsSecretField` 凭据录入不回显 → 保存跨重启持久化，且在插件页与设置页两处均正常渲染无自造弹窗。

### Phase 3：执行引擎纠偏与 Paseo `0.22.3` 协议适配
- `client-adapter.ts` 接入 `applyAgentConfig`（含旧 Daemon 降级）、`stored_agent_updated`、`lastSettledTurnId`、`switchProvider`、`archiveProviderSubagents`、`unarchiveAgent`。
- `aaid-listeners.ts` 移除 `agent/created` 写路由；打通运行中**带附件消息**转发。
- `turn-driver.ts` 落实 `steer` / `queue` / `interrupt` 三档（`steer` 门控于 `capabilities.steering`）；写入失败报告；识别 `continuable` 子会话首条 `agent-message`。
- 客户端 store 接入 SSE `CLOSED` / `reload-epoch` 自动重连与 pending 对账。
- **退出门槛**：三档 `activeTurnBehavior`、带附件插话、`applyAgentConfig` 降级、重连对账单测全绿。

### Phase 4：交互面闭环与 Native UI 体验升级
- 在 `src/client/index.tsx` **正式注册 `InteractionCard`**（`conversation.composer` chain，`priority: -2`）：`aaid-perm:` 复用 Tier 1 `conversation.approval.card`；`aaid-choice:` 复用 Tier 2 原语实现多键计划/ACP/模式/分页提问与自由输入。
- 升级 `composer-controls.tsx` / `mode-controls.tsx`（复用 Tier 2 `Pill`/`MenuSurface`/`MenuItemButton`/`Switch`/`Tag`，叠加 `dsh-ntr` `#43` 窄屏限宽保护、`popupPlaced` 聚焦与 capture-phase 键盘处理、默认 Agent 回退显示）。
- 完整接通 **`allowMidChatProviderSwitch`**（默认 `false`；原生 `RiskConfirmation` 确认 → `session.switchProvider` → Handoff 横幅 → 失败回滚）。
- 升级 `context-meter.tsx`（14px 圆环 + Tier 2 `MenuSurface`/`HoverCard` 弹层 + 真实费用/`sessionMetrics`/账号限额）。
- 升级 `queue-dock.tsx` / `background.tsx` / `session-badge.tsx` 改用 Tier 2 原语。
- 调整子会话预设裁决（`dsh-ntr` `8c3e9fd`）：仅按 `agentPreset === 'aaid'` 裁决。
- **退出门槛**：CI 视觉验收覆盖多键计划、分页提问、原生审批、占用卡片、回合中切换 Agent、320/360px 窄屏、以及 **`standard` 预设零干扰回归**（0 次 `/api/aaid/*`、`/` <200ms、无 `aaid` 模型泄露）。

### Phase 5：Subagent 全链路 + Fork/Rewind 闭环 + 历史会话导入
- `subagent-mirror.ts`：推送驱动 `agent.provider_subagents.update`（断流轮询兜底）；镜像 `one-shot` 与托管 `continuable` 子代理；注册 `ctx.sessionPanelActivities`（`aaid-subagents`, `order: 210`）展示实时状态、耗时与归档/脱离操作。
- 打通 `isSeeded` **原生 Branch Fork**（透传 `buildForkContext` 返回的 `chat_history`）。
- 打通 **Rewind**（持久化截断边界、裁掉后续 `turnBoundaries`、原生 `RiskConfirmation` 文件回滚确认、渲染截断分隔线）。
- 空白 AAID 会话按需提供「导入已有 Provider 会话」（复用 `Modal`/`Button`/`Input`/`MarqueeText`；**不加** Worktree / Changes Tab）。
- **退出门槛**：Subagent 推送/嵌套/`continuable`/归档、`SessionPanel` 不抛错隔离、Fork/Rewind 跨重启单测与确定性 fixture 验收全绿。

### Phase 6：文档重置与发布验收
- 重写/同步 `docs/ARCHITECTURE.md`、`docs/ACCEPTANCE*.md`、`docs/DETAIL*.md`、`README*.md`（对齐 DSH `0.3.0-rc.4` / Paseo `0.22.3` / `dsh-ntr v0.8.4` 与三层复用策略）。
- 清理 legacy-only 死常量、被淘汰的 `src/client/ui/primitives.tsx` 冗余代码与过时注释；主 CI 与 Acceptance 流水线全绿。

---

## 七、最终验收门槛（Definition of Done）

1. **原生复用彻底性**：`src/client/ui/primitives.tsx` 的重复控件（`Button`/`Switch`/`Modal`/`Menu`/`RiskConfirmation`/`SettingsForm`/`TerminalBlock`/`MarkdownText`/`JsonTree` 等）全部被 `@deepseek-ai/dsh-client-ui-primitives/client`（经唯一 `dsh-ui.ts` 收敛）与 Tier 1 业务槽位替代；无自造设置 `<Modal>`；CI 门禁强保证业务文件不散落直引原语且零导入 `dsh-client-store` / `dsh-client-ui-dockkit`。
2. **DSH `0.3.0-rc.4` 与 Paseo `0.22.3` 原生兼容**：插件正常加载、热重载、通过 Desktop 更新 drain（无 SSE 死锁）；本机默认经 `ownerEndpoint` 私有 IPC 免密码连接 `0.22.3` Daemon。
3. **原生预设零干扰（一票否决）**：`standard` / `ptc` / `minimal` 会话无 `aaid` 模型、无原生槽位丢失、`/` <200ms、`/api/aaid/*` 请求数为 **0**、全局默认模型零污染。
4. **本机 Daemon GUI 管控闭环**：在插件页与设置页直接查看真实状态（PID/IPC/版本/Desktop 托管态）、启动/停止（`RiskConfirmation`）/重启/重载并查看脱敏日志（`TerminalBlock`）；配置保存跨重启持久化，凭据（`SettingsSecretField`）不落明文配置。
5. **Agent 交互能力完整闭环**：首轮前全控制面可用且支持默认回退；运行中支持带附件 `steer`/`queue`/`interrupt`；`InteractionCard` 正式生效；回合中切换 Agent（默认关）可完整 Handoff 与回滚；Subagent 推送镜像并接入 `SessionPanel`；Fork/Rewind 跨重启无脑裂；未引入 Worktree 创建/文件编辑/Changes 工作台等重复功能；全部 CI 与验收证据由 GitHub Actions 产出。

---

## 八、实施状态（v0.7.0，2026-12-22）

| 范围 | 状态 | 落地与剩余 |
| --- | --- | --- |
| Phase 1：私有 IPC、Daemon 控制器、持久化 | 已完成 | owner IPC、daemon 控制、`settings-store` 与 `configEditor` 持久化、`rpc-router.ts` 拆分均已落地。`aaid-service.ts` 已由 643 行降至 349 行（≤350），生命周期/传输、连接、SSE、视图、设置副作用与凭据分别移入 `host-lifecycle.ts`、`host-stream.ts`、`host-connection.ts`、`host-views.ts`、`host-settings.ts`、`host-credentials.ts`；CI 增加 350 行与“原生 primitives 仅 `dsh-ui.ts` 可导入”门禁。 |
| Phase 2：原生设置页 | 已完成 | `SettingsValueField` / `Switch` / `TerminalBlock` / `RiskConfirmation` / `SettingsSecretField` 全部接入；设置卡通过 `pluginNavigation.openBundle` 打开原生插件页，`plugins.bundle.config` 承载完整表单，`settings.section.icon` 注册原生导航图标。`credential.status/set/clear` 经 `ctx.credentials` 读写，响应只返回存在性与可写性。 |
| Phase 3：执行引擎与 Paseo 0.22.3 | 已完成 | `applyAgentConfig`、steering 门控、`switchProvider` 延迟交接与失败回滚、`lastSettledTurnId` 去重、用量指标均已落地；运行中插入消息的文本/图片/文件统一经 `extractInput` 转发，`interrupt` 先取消当前回合、消息留给下一轮。 |
| Phase 4：交互面 | 已完成 | 原生审批/提问卡、窄屏、上下文 14px 圆环 + 原生 `HoverCard`、provider 切换确认与交接横幅均已落地。`InteractionCard` 注册在 `conversation.composer.dock`，对原生 `tool`/`plan`/`question` 形状返回 null，承载 `mode`/`other` 与原生不覆盖的请求，避免双卡。 |
| Phase 5：Subagent / Fork / Rewind / 导入 | 已完成 | 原生 Fork（`data.fork` + `createFromData` + `seedPrompt`）、Rewind 持久化截断与 `RiskConfirmation`、`rewoundToTurn` 截断提示、子代理 push 唤醒、provider 会话导入均已落地。DSH 无日志截断 API，Rewind 不新开 DSH Session；Paseo 不暴露 continuable，镜像保持 one-shot。 |
| Phase 6：文档与发布 | 进行中 | 0.7.0 版本、CHANGELOG、ARCHITECTURE 已更新；CI 与 Acceptance 均由 GitHub Actions 产出。 |

### v0.7.0 发布前检查

1. CI 绿灯，包含新增的结构预算门禁。
2. Acceptance 覆盖设置原生入口、凭据字段、上下文浮层、切换确认、附件 steer、Rewind 确认与 InteractionCard。
3. 版本线同步 `package.json`、`package-lock.json`、`test/packaging.test.mjs`。
4. 打 `v0.7.0` tag 后在 tag ref 上 dispatch `publish.yml`，核对 npm 与 GitHub Release。
