# All Agents in DSH

**在 DeepSeek Harness 自己的聊天界面里，和 Codex、Claude Code 以及其它编码 agent 对话。**

[English](README.en.md) · [架构](docs/ARCHITECTURE.md) · [验收](docs/ACCEPTANCE.zh.md)

![All Agents in DSH](docs/preview.jpg)

在 composer 里直接选一个外部 agent 和模型。它的这一轮回复就流进 DSH 的原生会话：markdown、可折叠思考、DSH 工具卡、自带的待办清单与通知。插件只提供内容，每一行都由 DSH 来画。

![在 DSH 的 composer 里选择外部 agent](docs/acceptance/images/agent.agent-picker--echo.png)

![外部 agent 的调用渲染成 DSH 原生工具卡](docs/acceptance/images/agent.tools--echo.png)

![设置页：内置引擎、Agent 选择与诊断](docs/acceptance/images/settings.page--all.png)

> 中文是默认版本，[English](README.en.md) 与之对应。

## 你能得到什么

- **一个 bundle、一份预设。** 装上 bundle 就往 profile 里加一行，模式选择器里就多出预设 **AAID 模式**。没有第二个安装步骤，也不用手工拷贝预设目录。
- **agent 的真实控制面，装进它自己的控件位。** AAID 会话的 composer 里列的是**这个 agent 的**模型、模式与思考档位。DSH 的模型与权限座位只在 AAID 会话被选中（staged）时被清空，DSH 原生会话始终用自带的选择器——本插件没有整站接管座位的逻辑。
- **静默的 `aaid` 路由永远不可选。** 内部会话绑定的路由叫 `aaid`，它的模型列表恒为空，模型选择器和 `/model` 里不会出现它，也会被拒绝写成进程级默认模型。它只让 DSH 的前置检查通过；真正的回合由预设驱动，不走模型调用。
- **内置 Paseo Agent 核心，零手动启停。** 插件在进程内直接启动打包自 `@getpaseo/server` 的纯 Agent 核心（`lib/paseo-engine.mjs`），无需用户再手动下载、安装或启动 `paseo daemon`，也移除了远程 host / 多 host / 密码凭据等伪需求。数据隔离存放在 `$DSH_HOME/all-agents-in-dsh/engine/`，并内置全部 7 个官方 `*-provider` 插件。
- **默认零注入。** 禁用 Paseo 工具、MCP server、附加系统提示词与内置 skill，也不会向 `~/.claude/skills`、`~/.agents/skills`、`~/.codex/skills` 或 `~/.gemini/config/skills` 写入任何文件，与直接调用各 Agent CLI 的体验保持一致。项目资源信任校验失败时默认按未批准处理（fail-closed）；启用 OpenCode provider 时，Paseo 内部会启动仅监听回环地址 `127.0.0.1:0` 的 OpenCode 桥接（零工具注入）。
- **原生工具卡。** agent 的 shell、read、edit、write、search、fetch 调用渲染成 DSH 自己的卡片，状态实时更新（`running` → `completed` / `failed` / `canceled`）。五种 Paseo 专有调用（`paseo_mcp`、`paseo_plan`、`paseo_subagent`、`paseo_tool`、`paseo_worktree_setup`）有自己的卡片。agent 的计划写成 DSH 自己的 `todo/write` 事件，自带待办坞负责渲染，刷新重启后仍在。
- **附件真的能送到。** 图片以图片送给 agent，文件先上传再作为附件发出——内容直接从本轮已认领的消息里取，不会回扫历史消息。
- **审批走 DSH 原生提问卡。** agent 的权限、计划、问题或切模式请求变成一张 DSH 用户提问卡，答复按 agent 自己的动作 id 回写。没有把卡片偷偷切换走的超时：请求只能由作答、取消或回合结束来终结。
- **`/` 菜单只属于当前 agent。** AAID 会话被选中时，composer 的 `/` 菜单只显示 AAID 自己的来源，DSH 自带 skill 不会混进来；切回原生会话，菜单恢复原样。（AAID 来源的候选就是 agent 自己的命令，见「已知限制」。）
- **队列、插话、用量、回滚。** 引擎里排队的提示出现在坞里，可以撤回或提升；回合中途发消息按配置的 active-turn 行为走；回合结束显示 agent 自己的用量指标，也可以对已完成的回合回滚。
- **一个说真话的设置页。** 展示内置引擎状态、引擎版本、隔离数据目录、已加载的内置 Provider 插件数、Agent 启用范围与列表、默认智能体/模式、active-turn 行为、回合静默超时、刷新 Agent 按钮以及最新诊断。
- **原色 agent 标记，锁定后自动清理。** composer trigger 与智能体选择器携带各厂原色品牌标记（开发期 vendored 的 Lobe Icons，已内嵌进 bundle，运行时不访问 CDN）；第一轮启动后智能体分区整体从菜单消失，只剩模型与思考强度。由 `agent.agent-picker` 验收（[截图](docs/acceptance/images/agent.agent-picker--echo.png)）。
- **窄屏沿用 DSH 的紧凑 chrome。** agent/模型与模式 chip 收成图标，头部动作去掉文字，上下文读数压成一行；`layout.narrow` 在 390×844 下验收（[截图](docs/acceptance/images/layout.narrow--echo.png)）。
- **provider 子 agent 是真实的子会话。** 每个 provider 子 agent 都是一个真实的 DSH 子会话，可以从会话活动面板打开。打开动作优先调用 `uiWorkspace.openSession`，仅当该服务不可用时才派发 `aaid:open-session` 事件。

## 环境要求

| 组件 | 版本 |
| --- | --- |
| DSH（`web` 应用） | `0.3.0-rc.4`, `0.3.0-rc.5`, `0.4.0-rc.1` |
| Paseo Agent 核心 | `0.22.3`（已内置打包进 `lib/paseo-engine.mjs`，各家 CLI 照常安装并登录） |
| Node.js | `24.22.3+` |

## 安装

1. **安装插件。** 打开 DSH 的插件页，找到 `all-agents-in-dsh`，安装这个 bundle。等价的命令行：

   ```bash
   dsh plugin --profile web add all-agents-in-dsh
   ```

   安装只添加依赖；要把它当作 bundle 启用，还需要在 profile 清单里登记这一行（只有一行，预设随 bundle 一起带进来）：

   ```jsonc
   // $DSH_HOME/profiles/web/package.json
   {
     "dsh": {
       "profile": {
         "bundles": ["all-agents-in-dsh"]
       }
     }
   }
   ```

2. **确保本机安装了你要使用的 Agent CLI**（如 `codex`、`claude`）并照常登录，**不需要**再安装或启动 Paseo daemon。

3. **重新加载 DSH**，打开插件设置页。

## 三步开始第一轮对话

1. 设置 → 确认内置引擎已就绪、你要用的 agent 已启用（见「配置项」）。
2. 新建会话 → 选择预设 **AAID 模式**。
3. 在 composer 里选 agent 与模型，发送消息。

## 继续已有会话与切换 Agent

在空白 AAID 会话里先选工作目录和 Agent，再打开输入框右下角的模型菜单，选择**继续该 Agent 的会话**。可以按标题或 ID 搜索已加载的记录。列表按当前目录筛选，每次加载 100 条，最多扫描最近 500 条，实际数量取决于 Agent。已关联其他 DSH 会话的记录会隐藏。连接后，Agent 沿用原有上下文，DSH 从新消息开始显示。

在设置中启用会话中途切换后，可以指定下一条消息交给哪个 Agent。发送前可在输入框上方取消切换。新分支会提示继承到哪一轮，在首次发送前更换模型或 Agent 也会保留交接信息。

- 点击 **+ → 文件** 打开 DSH 文件选择器。模型或 Agent 列表有六项以上时，菜单提供原生搜索框。
- 点击排队消息查看全文。需要打断当前任务时，在弹窗里明确确认立即发送。支持插话的 Agent 也可以直接引导当前回合。
- 点击输入框下方的用量读数查看 Agent 实际报告的输入、缓存命中、输出、费用及剩余上下文。缓存命中属于输入的一部分。

## 构建、测试与升级 Paseo

```bash
npm run build   # 构建 lib/paseo-engine.mjs + Host tsc + Client tsdown
npm test        # 单元测试（node --test test/*.test.mjs）
```

**升级 Paseo（3 步）：**

1. 在 `package.json` 的 `devDependencies` 中同步升级 `@getpaseo/server` 与 `@getpaseo/protocol`（版本必须一致）并更新 `package-lock.json`。
2. 运行 `npm run build`（或推送到 GitHub Actions）。所有 `@paseo-internal/*` 适配集中在 `scripts/paseo-engine/entry.ts`；如果上游改动了内部 API 或 `opencode/bridge.js` 布局，构建或 `test/paseo-engine.test.mjs` 会直接报错。
3. 检查 `lib/paseo-engine.meta.json` 中的版本与插件列表，确认零注入与禁用模块测试全部通过。

## 配置项

部署默认值在插件的配置行里。设置页保存的用户覆盖写入 `$DSH_HOME/all-agents-in-dsh/settings.v1.json`，启动时覆盖配置行里的同名默认值；保存不修改 profile，也不会重挂插件行或丢掉正在进行的回合。旧配置里残留的 `daemonUrl`、`hosts`、`paseoHome`、`credentialRef`、`connectOnStart` 等字段会被忽略。

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `enabledAgentsMode` | `all-ready` | `all-ready` 表示提供引擎报告为就绪的全部 provider 并忽略 `enabledAgents`；`selected` 表示只提供列表里的种类（空列表表示一个都不提供） |
| `enabledAgents` | `[]` | `selected` 模式下提供的 agent 种类（Paseo provider id）。*volatile* |
| `defaultAgent` | *未设置* | 新会话默认选择的 agent |
| `defaultModes` | `{}` | 每个 agent 新开会话时使用的默认 Paseo 模式 |
| `activeTurnBehavior` | `queue` | 回合进行中发送的纯文本如何抵达正在运行的外部 agent：`steer` 立即注入，`queue` 留到本轮结束后发送，`interrupt` 打断当前回合 |
| `allowMidChatProviderSwitch` | `false` | 允许在会话中途切换 Agent（带上下文交接） |
| `turnIdleTimeoutMs` | `900000` | 一轮外部对话允许的静默时长，超过即报告为停滞 |

容器或 CI 任务在任何 profile 存在之前就能知道启用列表，因此 `AAID_ENABLED_AGENTS` 可以覆盖 `enabledAgents`。

> 旧 profile 里可能还留着 `pendingAnswerTimeoutMs`、`maxParallelToolCalls`、`showPlan`、`showNotices`。重写后的交互桥没有换卡超时，也没有 DSH 工具执行需要并行调度，这几项不再改变行为；计划始终投影进原生清单，通知始终记录。

## 安全

- Host 与浏览器之间的流量走 DSH 的认证连接通道（`/aaid` RPC 加 `/api/aaid/stream` SSE），内置引擎在进程内调用，无外部 daemon 端口（仅 OpenCode provider 按需启动 `127.0.0.1:0` 回环桥接，零工具注入），也没有插件自建的 HTTP 服务。
- 引擎数据隔离在 `$DSH_HOME/all-agents-in-dsh/engine/`，不读取也不写入 `~/.paseo` 或 `~/.{agents,claude,codex,gemini}/skills`。
- 诊断日志只写引擎状态与协议事实，不写你的提示词原文，也不写附件字节。（provider 的通知/错误会连同其文字记入日志。）

## 已知限制

- **不给外部 agent 提供 DSH 工具。** AAID 预设不挂任何一方工具、skill、指令或 harness 上下文。agent 用它自己进程里的工具干活，什么都不注入（见 `presets/aaid.patch.yml`）。
- **没有 `aaid-<provider>` 模型路由。** 只有一条不可见的 `aaid` 路由，且它不广告任何模型。旧会话里残留的 `aaid-<kind>` 字样只由兼容用的遗留常量解析，新代码不得再生成这类路由。
- **子 agent 导航优先用 `uiWorkspace.openSession`。** 服务不存在时，页脚派发 `aaid:open-session`（详情为子会话 id）；两条路径都不可用时这一行不动作。
- **没有 changes 标签页。** 本 bundle 尚未提供文件变更界面。
- **设置页的用户覆盖单独存文件。** 存在 `$DSH_HOME/all-agents-in-dsh/settings.v1.json`，不写回 profile 的配置行；部署方仍可用配置行给新安装提供默认值。
- **`/` 命令来自 agent。** AAID 会话的 `/` 菜单隔离到 AAID 来源，并从外部 agent 自己的命令目录填充；选中一行会插入 `/name`，由 agent 解释执行。
- **DSH 自己的 goal/todo 工具不进 AAID 会话**——只有 agent 的计划会被投影成 `todo/write`。

## 文档

| 文档 | 内容 |
| --- | --- |
| [能力台账与重构证据](docs/refactor/CAPABILITY-LEDGER.md) | PR 01–18 的 Actions 运行链接、R1–R10 风险修复与真实厂商覆盖状态 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 模块地图、回合数据流与事件归属 |
| [下一轮重构执行手册](docs/refactor/NEXT.zh.md) | 从 v0.10.5 开始的分步计划、能力清单、验收与回退方案 |
| [docs/DETAIL.zh.md](docs/DETAIL.zh.md) · [English](docs/DETAIL.md) | 插件详情页 |
| [docs/ACCEPTANCE.zh.md](docs/ACCEPTANCE.zh.md) · [English](docs/ACCEPTANCE.md) | 「它能工作」是怎么被证明的 |
| [docs/research/](docs/research/README.md) | 设计背后的源码研究底稿 |

## 许可

MIT，见 [LICENSE](LICENSE)。项目中提到的商标归各自所有者所有，见 [NOTICE](NOTICE)。
