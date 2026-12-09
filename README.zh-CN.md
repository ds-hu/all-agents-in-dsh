# All Agents in DSH

**在 DeepSeek Harness 自己的聊天界面里，和 Codex、Claude Code 以及其它 ACP 编码 agent 对话。**

[English](README.md) · [架构](docs/ARCHITECTURE.md) · [验收](docs/ACCEPTANCE.zh.md)

![All Agents in DSH](docs/preview.svg)

在 composer 里直接选一个外部 agent 和模型。它的这一轮回复就流进 DSH 的原生会话：markdown、可折叠思考、工具卡、计划行、通知行，agent 请求权限时弹出的是 DSH 原生的决策卡（带 approval intent 的提问卡）。这些行全部由 DSH 组件渲染，插件只提供内容。

## 你能得到什么

- **原生 composer 里的 agent / 模型选择器。** 每个 Paseo daemon 汇报的 agent 各占一项，分组在 DSH 惯用的 provider 列表里，上一次的选择会被记住。
- **原生工具卡。** shell、read、edit、write、search、fetch 调用渲染成 DSH 工具卡，状态实时更新（`running` → `completed` / `failed` / `canceled`）。
- **DSH 原生的决策卡。** Allow / Deny 是 DSH 提问卡的选项（approval intent），没有插件自绘对话框，也没有第二套设计语言。
- **能翻回去的计划与通知。** agent 的 todo 列表、连接/档位/模型通知都是持久的会话记录，刷新页面照样在。
- **一个说真话的设置页。** daemon 连接状态、每个 agent 的开关与可驱动状态、最新诊断——足够分清「agent 坏了」和「daemon 挂了」。
- **Paseo 能驱动的 agent 都行。** 插件与 provider 无关：在 daemon 里加一条 provider，DSH 里就多一个可选项，不用改插件。

## 环境要求

| 组件 | 版本 |
| --- | --- |
| DSH（`web` 应用） | `>= 0.2.2-rc.5` |
| Node.js | `>= 22.16` |
| Paseo | 正在运行的 daemon，`>= 0.20.2`，并已配置你要驱动的 agent |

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

   安装只添加依赖；要把它当作 bundle 启用，还需要在 profile 清单里登记：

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

1. 设置 → 启用你要的 agent（例如 `codex` 和 `claude`）。
2. 新建会话 → 选择预设 **AAID 模式**。
3. 在 composer 里选 agent 与模型，发送消息。

之后每个新的 AAID 会话都会**沿用上一次选的 agent 与模型**（和 Paseo 一致）——第一次选过就不必再选。记忆按浏览器保存，只作用于「还没发过消息的 AAID 会话」，不会改写已经在跑的会话，也不会覆盖你手动改过的选择。

插件通过 `daemonUrl` 找到 daemon，并用 Paseo home 目录下的凭据文件认证，所以本地 daemon 不需要配密码。

## 配置项

全部配置都在插件的配置行里，可以在设置页直接改。标 *volatile* 的两项对下一个会话立即生效，不用重启 DSH。

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `daemonUrl` | `127.0.0.1:6767` | daemon 地址：`host:port`、`ws://` URL 或 Unix socket 路径。*volatile* |
| `daemonPasswordEnv` | `PASEO_PASSWORD` | 存放 daemon 密码的环境变量名；留空表示无密码 |
| `paseoHome` | *自动* | Paseo home 目录；留空依次解析 `$PASEO_HOME`、`~/.paseo` |
| `enabledAgents` | `[]` | 对外提供的 agent 列表（Paseo provider id）；留空表示提供 daemon 报告为就绪的全部 agent。*volatile* |
| `defaultModes` | `{}` | 每个 agent 新建会话时使用的默认 Paseo 档位 |
| `connectOnStart` | `true` | Host 启动时就连 daemon，而不是等第一个会话 |
| `turnIdleTimeoutMs` | `900000` | 一轮外部对话允许的静默时长，超过即报告为停滞 |
| `maxParallelToolCalls` | `8` | DSH 单批可并行调度的工具执行上限 |
| `showPlan` | `true` | 把 agent 的计划作为持久会话记录附加到对话里 |
| `showNotices` | `true` | 把连接、档位、模型通知作为持久会话记录附加到对话里 |

容器或 CI 任务在任何 profile 存在之前就能知道这些事实，因此 `AAID_PASEO_URL` 与 `AAID_ENABLED_AGENTS` 可以覆盖 `daemonUrl` 与 `enabledAgents`。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 设计决策（ADR-001 … ADR-011） |
| [docs/DETAIL.zh.md](docs/DETAIL.zh.md) · [English](docs/DETAIL.md) | 插件详情页：界面、事件、预设 |
| [docs/ACCEPTANCE.zh.md](docs/ACCEPTANCE.zh.md) · [English](docs/ACCEPTANCE.md) | 「它能工作」是怎么被证明的：真实实例、DSH 原生界面的截图，以及什么算未验收 |
| [docs/research/](docs/research/README.md) | 验收文档引用到的源码研究底稿：Paseo 能力清单、各家 CLI 事实、DSH 原生面与打包、CI 夹具 |

## 验证方式

| Workflow | 证明什么 | 触发与门槛 |
| --- | --- | --- |
| [`ci.yml`](.github/workflows/ci.yml) | 类型检查、构建、单元测试、tarball 是否带齐运行时文件。不联网、不连 daemon。 | `main` 与 PR 上跑；快且确定 |
| [`acceptance.yml`](.github/workflows/acceptance.yml) | DSH 自己的界面能渲染真实的 Codex 与 Claude Code 一轮对话，外加确定性 ACP 夹具作为基线；截图会回写分支。 | `workflow_dispatch`、`acceptance` 标签或 `v*` tag；永远不是必需检查 |
| [`publish.yml`](.github/workflows/publish.yml) | tag 与包版本一致、tarball 完整，然后发布到 npm 并建 GitHub Release | `v*` tag；手动运行默认只做 dry run |

支撑验收文档的截图由 `acceptance.yml` 产出并提交到 `docs/acceptance/images/`。那里的图缺失或破图，就表示对应能力尚未验收——别处的绿灯补不上这个缺口。

## v0.1.0 的范围

**包含：** 与外部 agent 的对话闭环（流式、多轮、中断、重开会话、错误态）、原生工具卡、原生审批、计划行与通知行、会话头徽标、带诊断的设置页，以及侧栏里任意多个 agent 并存。

**按设计不包含**（见架构文档 ADR-009）：Paseo 的工作台（多 agent 并排、终端、队列、worktree、归档、子代理编排）、向外部 agent 注入 MCP、额外系统提示词、图片与文件附件、slash 命令、skills、schedules、语音输入、diff 面板。每一项要么延后、要么是明确的设计排除，并且都在验收文档里写明了理由。

## 许可

MIT，见 [LICENSE](LICENSE)。项目中提到的商标归各自所有者所有，见 [NOTICE](NOTICE)。
