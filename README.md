# All Agents in DSH

**在 DeepSeek Harness 自己的聊天界面里，和 Codex、Claude Code 以及其它编码 agent 对话。**

[English](README.en.md) · [架构](docs/ARCHITECTURE.md) · [验收](docs/ACCEPTANCE.zh.md)

![All Agents in DSH](docs/preview.jpg)

在 composer 里直接选一个外部 agent 和模型。它的这一轮回复就流进 DSH 的原生会话：markdown、可折叠思考、DSH 工具卡、自带的待办清单与通知。插件只提供内容，每一行都由 DSH 来画。

![在 DSH 的 composer 里选择外部 agent](docs/acceptance/images/agent.agent-picker--echo.png)

![外部 agent 的调用渲染成 DSH 原生工具卡](docs/acceptance/images/agent.tools--echo.png)

![设置页：连接、Agent 选择与本机 Daemon 管控](docs/acceptance/images/settings.page.png)

> 中文是默认版本，[English](README.en.md) 与之对应。

## 你能得到什么

- **一个 bundle、一份预设。** 装上 bundle 就往 profile 里加一行，模式选择器里就多出预设 **AAID 模式**。没有第二个安装步骤，也不用手工拷贝预设目录。
- **agent 的真实控制面，装进它自己的控件位。** AAID 会话的 composer 里列的是**这个 agent 的**模型、模式与思考档位。DSH 的模型与权限座位只在 AAID 会话被选中（staged）时被清空，DSH 原生会话始终用自带的选择器——本插件没有整站接管座位的逻辑。
- **静默的 `aaid` 路由永远不可选。** 内部会话绑定的路由叫 `aaid`，它的模型列表恒为空，模型选择器和 `/model` 里不会出现它，也会被拒绝写成进程级默认模型。它只让 DSH 的前置检查通过；真正的回合由预设驱动，不走模型调用。
- **真实的外部 agent，由 Paseo 驱动。** Host 为每个 daemon 持有一条带认证的连接，每次拨号都重新读取 daemon 凭据，并为每个会话创建或重新附着外部 agent。在 daemon 里加一个 provider，这里就多一个可选项，不用改插件。
- **原生工具卡。** agent 的 shell、read、edit、write、search、fetch 调用渲染成 DSH 自己的卡片，状态实时更新（`running` → `completed` / `failed` / `canceled`）。五种 Paseo 专有调用（`paseo_mcp`、`paseo_plan`、`paseo_subagent`、`paseo_tool`、`paseo_worktree_setup`）有自己的卡片。agent 的计划写成 DSH 自己的 `todo/write` 事件，自带待办坞负责渲染，刷新重启后仍在。
- **附件真的能送到。** 图片以图片送给 agent，文件先上传再作为附件发出——内容直接从本轮已认领的消息里取，不会回扫历史消息。
- **审批走 DSH 原生提问卡。** agent 的权限、计划、问题或切模式请求变成一张 DSH 用户提问卡，答复按 agent 自己的动作 id 回写。没有把卡片偷偷切换走的超时：请求只能由作答、取消或回合结束来终结。
- **`/` 菜单只属于当前 agent。** AAID 会话被选中时，composer 的 `/` 菜单只显示 AAID 自己的来源，DSH 自带 skill 不会混进来；切回原生会话，菜单恢复原样。（AAID 来源的候选就是 agent 自己的命令，见「已知限制」。）
- **队列、插话、用量、回滚。** daemon 里排队的提示出现在坞里，可以撤回或提升；回合中途发消息按配置的 active-turn 行为走；回合结束显示 agent 自己的用量指标，也可以对已完成的回合回滚。
- **一个说真话的设置页，还能直接管 daemon。** daemon 连接状态与传输方式、daemon 地址、Paseo home、启用 agent 的模式与列表、active-turn 行为、启动即连接、静默超时、默认模式，以及最新诊断。本机安装还能在同一个页面里 start / stop / restart / reload Paseo daemon、查看日志，并把每次拒绝的原因讲清楚。
- **原色 agent 标记，锁定后自动清理。** composer trigger 与智能体选择器携带各厂原色品牌标记（开发期 vendored 的 Lobe Icons，已内嵌进 bundle，运行时不访问 CDN）；第一轮启动后智能体分区整体从菜单消失，只剩模型与思考强度。由 `agent.agent-picker` 验收（[截图](docs/acceptance/images/agent.agent-picker--echo.png)）。
- **窄屏沿用 DSH 的紧凑 chrome。** agent/模型与模式 chip 收成图标，头部动作去掉文字，上下文读数压成一行；`layout.narrow` 在 390×844 下验收（[截图](docs/acceptance/images/layout.narrow--echo.png)）。
- **provider 子 agent 是真实的子会话。** 每个 provider 子 agent 都是一个真实的 DSH 子会话，可以从会话头页脚打开。打开动作走外壳的 `aaid:open-session` 事件——本 bundle 没有直接跳转的 API。

## 环境要求

| 组件 | 版本 |
| --- | --- |
| DSH（`web` 应用） | `0.3.0-rc.4` |
| Paseo | `0.22.3`（daemon 及各家 CLI 照常安装并登录） |
| Node.js | `24.22.3+` |

## 安装

1. **先起一个 Paseo daemon。** agent 进程和它们的协议通信都由它负责。

   ```bash
   npm install -g @getpaseo/cli
   paseo daemon start
   ```

   daemon 会打印它监听的地址（默认 `127.0.0.1:6767`），并在旁边写下自己的凭据。

2. **安装插件。** 打开 DSH 的插件页，找到 `all-agents-in-dsh`，安装这个 bundle。等价的命令行：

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

3. **重新加载 DSH**，打开插件设置页。

## 三步开始第一轮对话

1. 设置 → 确认要用的 agent 正在提供（见「配置项」）。
2. 新建会话 → 选择预设 **AAID 模式**。
3. 在 composer 里选 agent 与模型，发送消息。

插件按 `daemonUrl` 找 daemon。本机 daemon 直连 `paseo.pid` 发布的私有 owner socket（Unix socket 或 Windows 管道），0.22 在 loopback 上不再接受密码；远程 daemon 才使用配置的凭据。

## 构建与测试

```bash
npm run build   # 类型检查 + 构建
npm test        # 单元测试（node --test test/*.test.mjs）
```

## 配置项

部署默认值在插件的配置行里。设置页保存的用户覆盖写入 `$DSH_HOME/all-agents-in-dsh/settings.v1.json`，启动时覆盖配置行里的同名默认值；保存不修改 profile，也不会重挂插件行或丢掉正在进行的回合。

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `daemonUrl` | `127.0.0.1:6767` | daemon 地址：`host:port`、`ws://` URL 或 Unix socket 路径。*volatile* |
| `hosts` | `[]` | 多 daemon 部署时的附加地址列表 |
| `daemonPasswordEnv` | `PASEO_PASSWORD` | 存放 daemon 密码的环境变量名；留空表示无密码（本地 daemon 仍用凭据文件认证） |
| `paseoHome` | *自动* | Paseo home 目录；留空依次解析 `$PASEO_HOME`、`~/.paseo` |
| `enabledAgentsMode` | `all-ready` | `all-ready` 表示提供 daemon 报告为就绪的全部 provider 并忽略 `enabledAgents`；`selected` 表示只提供列表里的种类（空列表表示一个都不提供） |
| `enabledAgents` | `[]` | `selected` 模式下提供的 agent 种类（Paseo provider id）。*volatile* |
| `defaultModes` | `{}` | 每个 agent 新开会话时使用的默认 Paseo 模式 |
| `activeTurnBehavior` | `queue` | 回合进行中发送的纯文本如何抵达正在运行的外部 agent：`steer` 立即注入，`queue` 留到本轮的下一个 step。`interrupt` 目前仍然只取消回合，消息保持待发送 |
| `allowMidChatProviderSwitch` | `false` | 设置页会保存并展示，但会话一旦启动 composer 仍锁定到已绑定的 provider，所以该值目前不会放开切换 |
| `connectOnStart` | `true` | Host 启动时就连 daemon，而不是等第一个会话 |
| `turnIdleTimeoutMs` | `900000` | 一轮外部对话允许的静默时长，超过即报告为停滞 |

容器或 CI 任务在任何 profile 存在之前就能知道这些事实，因此 `AAID_PASEO_URL` 与 `AAID_ENABLED_AGENTS` 可以覆盖 `daemonUrl` 与 `enabledAgents`。

> 旧 profile 里可能还留着 `pendingAnswerTimeoutMs`、`maxParallelToolCalls`、`showPlan`、`showNotices`。重写后的交互桥没有换卡超时，也没有 DSH 工具执行需要并行调度，这几项不再改变行为；计划始终投影进原生清单，通知始终记录。

## 安全

- Host 与浏览器之间的流量走 DSH 的认证连接通道（`/aaid` RPC 加 `/api/aaid/stream` SSE），没有插件自建的 HTTP 服务，也不做 loopback 信任捷径。
- daemon 凭据每次拨号现取（已存记录 → 环境变量 → 本地凭据文件），因为 token 每次 daemon 重启都会轮换；凭据绝不写进日志或状态文件。
- 诊断日志只写连接与协议事实，不写你的提示词原文，也不写附件字节。（provider 的通知/错误会连同其文字记入日志。）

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
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 模块地图、回合数据流与事件归属 |
| [docs/DETAIL.zh.md](docs/DETAIL.zh.md) · [English](docs/DETAIL.md) | 插件详情页 |
| [docs/ACCEPTANCE.zh.md](docs/ACCEPTANCE.zh.md) · [English](docs/ACCEPTANCE.md) | 「它能工作」是怎么被证明的 |
| [docs/research/](docs/research/README.md) | 设计背后的源码研究底稿 |

## 许可

MIT，见 [LICENSE](LICENSE)。项目中提到的商标归各自所有者所有，见 [NOTICE](NOTICE)。
