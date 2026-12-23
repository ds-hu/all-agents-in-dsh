![All Agents in DSH：在 DSH 原生聊天中与外部编码 Agent 对话](preview.jpg)

# All Agents in DSH

**在 DSH 自己的 Web 界面里，和 Codex、Claude Code、Antigravity、Cursor 等编码
Agent 对话。** 不是浏览器里塞一个终端，也不是再开一个聊天应用：外部 Agent 的一个
回合会被投影到 DSH 的原生组件上——正文、思考、工具卡、原生待办清单，以及权限请求
对应的 DSH 提问卡；Agent 自己的模型/模式控制放在 composer 里（AAID 会话被选中时
DSH 的模型与权限座位被清空，原生会话不受影响）。

Host 端在进程内直接内置 [Paseo](https://github.com/getpaseo/paseo) 的纯 Agent 核心
（`lib/paseo-engine.mjs`），无需手动下载或启动 daemon；浏览器端只补 DSH 本来没有对应物的那几个面。

## 用起来是什么样

1. **设置 → 插件 → All Agents in DSH**，把你要用的 Agent 打开。
2. **新建会话 → 预设「AAID 模式」**。
3. **先选 Agent，再选模型**——和 Paseo 里一样的两下点击。选择会被记住，一个会话
   从开始到结束都用它挑的那个 Agent。

然后打字就行。回复流式进入 DSH 的聊天，它的工具调用变成 DSH 的工具卡，它的计划变成
原生待办清单，它的权限请求变成 DSH 自己的提问卡。外部 Agent 仍在它自己的工作区、用你原本
的凭据干活；本插件不代理模型、不注入工具、不改它的提示词。

## 刻意不做的事

这一版在**进程内运行纯嵌入式 Paseo Agent 核心**，这是设计边界而不是功能缺口：

- 不需要手动安装、启动、停止或配置外部 daemon；
- 不往外部 Agent 里注入 MCP 工具；
- 不额外推送系统提示词、人设或编排 Skill；
- 不重写它的回合，不重放它已经做过的工具调用。

外部 Agent 的行为和在 Paseo 里完全一致，变的只是你在哪里看它。

## 需要什么

| 组件 | 作用 |
| --- | --- |
| DSH `0.3.0-rc.4`（Web）/ Node `24.22.3+` | 提供原生聊天与预设 |
| Paseo `0.22.3` Agent 核心 | 已内置打包进 `lib/paseo-engine.mjs` |
| 你要用的那个 CLI（`codex`、`claude`…） | 照常安装、照常登录 |

CI 和容器这类没有现成 profile 的场景，可以用 `AAID_ENABLED_AGENTS=codex,claude`
固定 Agent 列表。

## 验证到什么程度

上面每一条能力都在 GitHub Actions 里对着真实 daemon、真实 Agent 跑过，截图就放在本
仓库的验收记录旁边——包括那些不好复现的场面：停在「待批准」的权限提问、回合中途掉线
的 daemon、按下停止后保留下的部分输出。

矩阵、证据和命令见 [docs/ACCEPTANCE.zh.md](ACCEPTANCE.zh.md)，两半怎么咬合见
[docs/ARCHITECTURE.md](ARCHITECTURE.md)。
