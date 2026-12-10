# All Agents in DSH

**在 DeepSeek Harness 自己的聊天界面里，和 Codex、Claude Code 以及其它 ACP 编码 agent 对话。**

[English](README.md) · [架构](docs/ARCHITECTURE.md) · [验收](docs/ACCEPTANCE.zh.md)

![All Agents in DSH](docs/preview.jpg)

在 composer 里直接选一个外部 agent 和模型。它的这一轮回复就流进 DSH 的原生会话：markdown、可折叠思考、工具卡、DSH 自带的待办清单、通知行，agent 请求权限时弹出的是 DSH 自己的审批卡。这些行全部由 DSH 组件渲染，插件只提供内容。

## 你能得到什么

- **agent 的真实控制面，装进 DSH 自己的控件位。** 模型与权限这两个 chip 是**整站替换**而不是加装饰：AAID 会话里列出的是**这个 agent 的**模型和**这个 agent 的**模式，所以换模型就是在这个 agent 上换模型，换「权限」就是换这个 agent 自己的模式。DSH 的沙箱权限管的是 DSH 工具，而 AAID 会话一个 DSH 工具都不跑——把它们摆在那里就是假话。
- **对话开始后不能再换 agent。** 第一条消息之后选择器只给一个 agent，连 DSH 自己的 `/model` 也拉不到别的路由；要换 agent 就新建会话或派生会话，与 Paseo 一致。
- **原生工具卡。** shell、read、edit、write、search、fetch 调用渲染成 DSH 工具卡，状态实时更新（`running` → `completed` / `failed` / `canceled`）。
- **附件真的能送到。** 图片以图片送给 agent，文件先上传再作为附件发出——因为宿主在把附件投影成文本之前就被我们取到了原始引用。
- **`/` 里是 agent 自己的命令。** 命令菜单列出 agent 发布的命令与 skill，DSH 自带的 office skill 不会再出现在 AAID 会话里。在 agent 会话里敲 `/`，说的就是这个 agent。
- **DSH 自己的审批卡。** 插件自己发布待处理交互并复用官方卡片：Allow / Always / Deny、风险条、Enter 与 Esc——工具权限、计划、问题、切模式共用同一张卡。
- **自带的待办清单与子 agent 列表。** agent 的计划写成 DSH 自己的 `todo/write` 事件，所以原生坞渲染它、刷新后还在；provider 自己的子 agent 显示为 catalog 里的 `external` 行。
- **队列、插话、用量、回滚、派生。** daemon 里排队的提示是一条原生队列轨（立刻发 / 插话 / 撤回）；一轮结束后显示 agent 自己的指标、可以回滚到 agent 的那条消息、可以派生一个新会话并把上下文尾巴放进草稿。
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
| `pendingAnswerTimeoutMs` | `120000` | 待处理交互最多挂住 agent 多久，超时后由 DSH 自己的提问卡接手作答；`0` 表示一直等浏览器 |
| `showPlan` | `true` | 把 agent 的计划投影进 DSH 原生待办清单（`todo/write`） |
| `showNotices` | `true` | 把连接、档位、模型通知作为持久会话记录附加到对话里 |

容器或 CI 任务在任何 profile 存在之前就能知道这些事实，因此 `AAID_PASEO_URL` 与 `AAID_ENABLED_AGENTS` 可以覆盖 `daemonUrl` 与 `enabledAgents`。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 设计决策（ADR-001 … ADR-016） |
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

## v0.2.0 的范围

**包含：** v0.1.0 的全部内容（对话闭环、原生工具卡、原生审批、通知行、会话头徽标、诊断、任意多个 agent），再加上把 agent 的真实控制面投影进 DSH：模型/思考档座位、模式座位、provider 特性开关、附件、agent 自己的 `/` 命令、原生待办清单、镜像子 agent、四种待处理交互共用原生审批卡、提示队列、后台任务、每轮指标、回滚与派生。

**按设计不包含**（ADR-009；v0.2.0 的补充理由见 ADR-012 … ADR-016 与验收文档 §8.4）：Paseo 的工作台（多 agent 并排、终端、worktree、归档）、向外部 agent 注入 MCP、额外系统提示词、DSH 不建模的富附件形态（拖文件夹、粘贴的图片集合）、对**已经跑完**的工具做单次中止、审批历史列表。每一条在验收文档里写的都是机制级理由，不是含糊的「以后再说」。

**诚实的边界。** 有 3 项能力已实现但在当前 CI 车道上拍不到，因为 ACP 线协议根本不携带这类事件：provider 特性开关、provider 子 agent、后台任务。提示队列同样实现了，但这条车道上没有东西可拍：对每个 ACP agent，daemon 都回答 `queue: 0 item(s), held=false`，所以本包画的那条轨道在这里不可能存在。验收文档点名列出它们，而不是用一张绿勾盖住。

## 许可

MIT，见 [LICENSE](LICENSE)。项目中提到的商标归各自所有者所有，见 [NOTICE](NOTICE)。
