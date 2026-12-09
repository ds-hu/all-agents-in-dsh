# 厂商 Coding-Agent CLI × 无付费凭据 GitHub Actions 可行性矩阵

> 研究范围：`all-agents-in-dsh`（DSH 插件，经 Paseo daemon 在 DSH 原生界面驱动外部 coding agent）。
> 判定前提（lead 更新后的基线）：CI 里可使用一个**真实 OpenAI 兼容网关**（`https://ai.cgxyserver.xyz`，模型 id `DeepSeek-V4.1-Flash`），key 走 `secrets.AAID_LLM_API_KEY`；不使用任何厂商付费订阅凭据。本文不写任何 key 值。
> 所有结论只读产出；未实测项显式标注「未验证」并附验证方法。

---

## 0. 结论矩阵（每 agent 一行）

| Agent | Paseo 适配器 / 传输 | CLI 与安装 | 指向网关的方式 | 分级 | 主要风险 |
|---|---|---|---|---|---|
| **codex** | `CodexAppServerAgentClient`，spawn `codex app-server`，**stdio JSONL JSON-RPC**（非 ACP） | `npm i -g @openai/codex`（0.174.0，bin `codex`） | `model_providers.<id>.{base_url,wire_api="responses",env_key}` + `requires_openai_auth=false`；Paseo 自定义 provider 可自动注入 | **A** | 网关 `/v1/responses` 的流式/tool_call 兼容性未验证；兜底走 responses→chat 本地桥 |
| **claude code** | `ClaudeAgentClient`，`@anthropic-ai/claude-agent-sdk` 的 `query()`，SDK spawn `claude` 二进制，**SDK stdio 控制协议** | `npm i -g @anthropic-ai/claude-code`（2.1.337，**node>=22**） | `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY` + `ANTHROPIC_MODEL`（或 `~/.claude/settings.json` 的 `env`） | **A** | `/v1/messages` 需完整 SSE + `tool_use`；第三方模型 id 会裁掉 TodoWrite/Task 工具，需 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` |
| **opencode** | `OpenCodeRuntimeClient`：本地 `opencode serve --port` + **HTTP+SSE**（也有 `opencode acp`） | `npm i -g opencode-ai`（npm latest 1.19.6；v2 需 ≥2.0.10） | `~/.config/opencode/opencode.json`：`provider.<id>` = `@ai-sdk/openai-compatible` + `baseURL`/`apiKey`，`model: "<id>/<model>"` | **A**（v1 路线）/ **B**（v2 配置 schema 未验证） | Paseo 的 opencode provider 连 `env` 都只允许连接变量，配置只能落文件；v2 与 v1 配置差异 |
| **pi** | `PiRpcAgentClient`，`pi --mode rpc`，**JSONL-RPC** | `npm i -g @mariozechner/pi`（0.70.6，node>=20） | `~/.pi/agent/models.json`：`baseUrl` + `apiKey` + `api: "openai-completions"`；`settings.json` 指明 `defaultProvider/defaultModel` | **B** | Paseo 侧无 provider 覆盖，只能靠可写的 HOME 文件；`--mode rpc` + 网关组合未实测 |
| **omp（Oh My Pi）** | `OmpAgentClient`，`omp --mode rpc-ui`，**JSONL-RPC** | 见 §3.5（npm 包名未在 registry 命中，文档给的是官网） | `~/.omp/agent/models.yml` + `config.yml`（`api: openai-completions`） | **B** | Paseo 里默认 disabled，需 `enabled: true`；包装/入口需确认 |
| **cursor** | `CursorACPAgentClient`（extends GenericACPAgent → ACP），spawn **`cursor-agent acp`** | `cursor-agent` 官方安装脚本 | 无文档化 base URL 覆盖 | **C** | 需 Cursor 账号登录；只能验证 availability 探测 |
| **antigravity** | 内置插件 `plugins/antigravity-provider`，spawn **`agy acp`**（ACP） | 官方 `agy` CLI ≥1.5.1 | 无 base URL 覆盖 | **C** | `agy` 需 Google 账号登录；只能做可用性探测 |
| **copilot** | `CopilotACPAgentClient`（ACP），spawn **`copilot --acp`** | `npm i -g @github/copilot`（1.0.122） | 无文档化 base URL 覆盖 | **C** | 必须 GitHub 登录（PAT/`gh auth`），无凭据直接失败；只能做可用性探测 |
| **muse（Muse Code）** | 插件 `plugins/muse-provider`，spawn **`muse serve`**，**MSP** 私有协议 | `curl -fsSL https://dev.meta.ai/install.sh \| sh` | 无兼容端点 | **C** | 需 `muse login` 或 `META_API_KEY`；MSP 不是 OpenAI/Anthropic 形状 |

分级定义：**A** = 无付费凭据下把真实厂商 CLI 指向网关可跑通；**B** = 可跑但依赖未验证开关/配置降级，需要 1 次 CI 实测确认；**C** = 无凭据不可跑（只能验证安装/启动/availability 探测）。

**最值得先跑的三个：codex → claude → opencode**（理由见 §5）。

---

## 1. 判定基线与证据口径

- CI 形状：`ubuntu-latest` + `actions/setup-node@v4`(node 24) + `npm ci`；Paseo daemon 在 job 内启动，HOME 可写；网关 key 由 `secrets.AAID_LLM_API_KEY` 注入；**串行跑 agent**（见 §4.3）。
- 证据类型：① Paseo 源码 `file:line`；② 本机 `--help`/`--version` 实采；③ `npm view` 元数据；④ 同组织既有 e2e 先例 `ref/dsh-ntr/tests/e2e/{real-dsh,api-bridge}.mjs`（已把 codex/claude/opencode/pi/omp 指向同一网关，是最强先例）。
- 硬纪律：未安装任何包、未执行登录类命令、未改任何配置；`codex --version` = `codex-cli 0.174.0`，`opencode --version` = `v2.4.2`。

---

## 2. 网关能力假设表（关键前提）

| 端点 | 已知事实（lead 实测 / 先例） | 谁依赖它 | 端点不兼容时的降级 |
|---|---|---|---|
| `GET /v1/models` | 可用，OpenAI 形状模型列表，含 `DeepSeek-V4.1-Flash` 与 claude/gemini/gpt 等 id，带 `supported_endpoint_types` | 健康检查；opencode/pi 的模型探测 | 无需降级，作探活用 |
| `POST /v1/chat/completions` | 路由存在且鉴权通过（当前返回网关自身 `rate_limit_error` JSON） | **所有 B 级兜底路径**；pi/omp/opencode 原生 | 无兜底（这是最大公约数） |
| `POST /v1/messages` | 存在，错误体为 Anthropic 形状 `{"type":"error","message":...}` | claude code 原生 | 本地 `/v1/messages → /v1/chat/completions` 桥（先例已验证） |
| `POST /v1/responses` | 存在，返回 OpenAI 形状错误 | codex（`wire_api="responses"`） | ①`wire_api="chat"` 直连 chat.completions；②本地 responses→chat 桥（先例已验证） |

**重要判读**：「路由存在 + 错误形状正确」只证明**网关有该路由且鉴权通过**，不等于**语义完整**（流式事件序列、`tool_calls`/`tool_use`、`usage` 字段、`response.output_item.*` 事件）。两条已知强证据：

- `ref/dsh-ntr/tests/e2e/api-bridge.mjs:1-5` 的注释：该桥把 **Responses API 与 Anthropic Messages 都翻译成 Chat Completions**，正是为了让 `codex-acp` 与 `claude-agent-acp` 稳定跑同一个 NewAPI 模型；
- 同一文件 `:186` 暴露 `startApiBridge({ targetBaseUrl, apiKey, defaultModel: 'DeepSeek-V4.1-Flash' })`，`real-dsh.mjs:523` 在 CI 里无条件先起桥，再把 `codex` 的 `base_url` 指到 `bridgeUrl`、把 claude 的 `ANTHROPIC_BASE_URL` 指到 `bridgeUrl`。

结论：**先按「直连网关」实现，`/v1/responses` 与 `/v1/messages` 失败时 15 分钟内可切到「本地 chat 翻译桥」**，桥的参考实现已在仓库里（约 380 行、零依赖、node:http）。

---

## 3. 逐 CLI 详情（证据 + 骨架）

### 3.1 codex —— 分级 A

**Paseo 侧**
- 适配器：`CodexAppServerAgentClient`（`provider-registry.ts:224-228` 的 `PROVIDER_CLIENT_FACTORIES.codex`）。
- 传输：**stdio 上的 JSONL JSON-RPC 2.0**（app-server 协议），不是 ACP：`codex-app-server-agent.ts:8595` → `const args = [...launchPrefix.args, "app-server"]`；`codex/app-server-transport.ts:1-20`（`ProviderLineReader`、`CODEX_PROVIDER_LINE_BYTES = 128MiB`）；启动协调器 `codex/app-server-startup.ts`（`initialize` + 3 次重试）。
- 自定义端点注入：`codex-app-server-agent.ts:3756-3790`（`buildCodexCustomProviderConfig`）→ provider key `paseo:<provider-id>`、`wire_api: "responses"`、`env_key: "OPENAI_API_KEY"`、`requires_openai_auth: false`；再经 `thread/start` 的 `config` 字段下发（同文件 `:6289-6310`、`:6322-6326`）。文档同源：`docs/custom-providers.md:265-315`。
- 对 CI 的意义：**用 Paseo 自定义 provider 时不必手写 `config.toml`**，Paseo 会生成 `model_providers` 并关掉 OpenAI 登录流。

**安装与体积**（`npm view @openai/codex`）
- `0.174.0`，bin `codex`，`engines.node >=16`；主包 unpacked **13.5 KB**（纯 launcher），真实二进制走 optionalDependencies：`@openai/codex-linux-x64` 等 6 个平台包。CI 上 `npm i -g @openai/codex` 即可，无需编译。

**能否指向本地/网关端点**：能，两条等价路径。
1. **Paseo 注入（推荐）**：`agents.providers.<id> = { extends: "codex", env: { OPENAI_BASE_URL, OPENAI_API_KEY } }`。Paseo 自动加 `/v1` 后缀、写 `requires_openai_auth = false`，跳过 `codex login`。
2. **手写 `~/.codex/config.toml`**（CI HOME 可写时更直观，见下方骨架）。

**非交互/信任开关**（`codex --help`、`codex exec --help`、`codex app-server --help` 实采）
- `-c key=value`（`--config`，TOML 解析）可覆盖任意配置，含 `model_providers.*`；`app-server` 子命令同样接受 `-c`。
- `approval_policy` / `sandbox_mode`：Paseo 的 `MODE_PRESETS` 以 `approval_policy: "never"` + `sandbox_mode: "workspace-write"` 起会话（`codex-app-server-agent.ts` `buildThreadStartRequest`），CI 里照抄即可。
- 单机跑 `codex exec` 时需要 `--skip-git-repo-check`、`--dangerously-bypass-approvals-and-sandbox`（`codex exec --help` 有这两项）；**app-server 路径不需要**。
- 项目信任：`--dangerously-bypass-hook-trust`（`codex --help`）说明存在 hook 信任持久化；`codex exec --help` 里「Save trust for this project and future chats, including MCP commands outside the sandbox」指向 `projects."<path>"` 信任记录。**确切字段名未验证**（见 §6），但 CI 里可先靠 `approval_policy="never"` + 非 git 目录 `--skip-git-repo-check` 规避。

**启动联网校验**：使用 `model_providers` + `requires_openai_auth=false` + `env_key` 时不走 ChatGPT/OpenAI 登录；`codex --version`、`app-server` 启动本身不需要网络。遥测/analytics 由 `app-server --analytics-default-enabled` 控制（`codex app-server --help` 实采），默认不因无凭据失败。

**最小骨架（CI）**

```toml
# ~/.codex/config.toml
model = "DeepSeek-V4.1-Flash"
model_provider = "aaid"
approval_policy = "never"
sandbox_mode = "workspace-write"
# Codex 0.152+ 的 planning 工具是 opt-in；需要 update_plan 事件时打开
[tools.update_plan]
enabled = true

[model_providers.aaid]
name = "AAID Gateway"
base_url = "https://ai.cgxyserver.xyz/v1"
env_key = "AAID_LLM_API_KEY"      # 变量名，值由 CI secrets 注入
wire_api = "responses"             # 不兼容时改 "chat"
requires_openai_auth = false
```

```bash
npm i -g @openai/codex@0.174.0
export AAID_LLM_API_KEY="${{ secrets.AAID_LLM_API_KEY }}"
codex --version && codex app-server --print-startup-config   # 配置自检（不会启动服务）
```

失败模式：401/404 时 app-server 正常启动，**请求阶段**报错 → Paseo 侧表现为该 turn `turn_failed`，不影响其它 provider 的 job 步骤。

---

### 3.2 claude code —— 分级 A

**Paseo 侧**
- 适配器：`ClaudeAgentClient`（`provider-registry.ts:217-223`），**通过 `@anthropic-ai/claude-agent-sdk`**：`claude/query.ts:2` `import { query, ... } from "@anthropic-ai/claude-agent-sdk"`，`:90-140` 的 `spawnClaudeCodeProcess` 覆写决定真实进程 = `claude` 二进制（`claude/agent.ts:2102` `defaultBinary: "claude"`）。传输是 SD​K 自己的 stdio 控制协议（大量 `SDKMessage` 类型，`agent.ts:19-32`）。
- 端点/模型来源：Paseo **会读 `~/.claude/settings.json` 的 `env`**（`claude/models.ts:14-19`：`ANTHROPIC_MODEL`、`ANTHROPIC_SMALL_FAST_MODEL`、`ANTHROPIC_DEFAULT_{FABLE,OPUS,SONNET,HAIKU}_MODEL`），并按 `extends: "claude"` 的 `env` 覆盖（`docs/custom-providers.md:736-760`）。
- 已知坑（文档化）：第三方 Anthropic 兼容端点会触发 `WebSearch` 等 Anthropic 服务端工具报错 → 配 `disallowedTools: ["WebSearch"]`（`docs/custom-providers.md:760-790`）。

**安装与体积**（`npm view @anthropic-ai/claude-code`）
- `2.1.337`，bin `claude`，**`engines.node >=22`**（CI 用 node 24 满足）；主包 unpacked 211 KB，真实二进制走 8 个 optional 平台包（linux-x64 / -musl 等）。

**能否指向网关**：能，标准第三方网关姿势（与 z.ai / 阿里 Qwen 同一套变量，`docs/custom-providers.md:150-240`）：

```bash
export ANTHROPIC_BASE_URL="https://ai.cgxyserver.xyz"   # SDK 自己拼 /v1/messages
export ANTHROPIC_AUTH_TOKEN="${{ secrets.AAID_LLM_API_KEY }}"   # 首选；也可 ANTHROPIC_API_KEY
export ANTHROPIC_MODEL="DeepSeek-V4.1-Flash"
export ANTHROPIC_DEFAULT_SONNET_MODEL="DeepSeek-V4.1-Flash"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="DeepSeek-V4.1-Flash"   # 小模型也指到同一 id，避免 404
export API_TIMEOUT_MS=3000000
export CLAUDE_CODE_ENABLE_TODO_TOOLS=1   # 第三方模型 id 会裁掉 TodoWrite/Task
```

- **模型名怎么选**：网关同时暴露 claude 系模型 id 与 `DeepSeek-V4.1-Flash`。`ANTHROPIC_*` 只是「发给 `/v1/messages` 的 `model` 字段」，所以**用 `DeepSeek-V4.1-Flash` 最稳**（配额/并发按 lead 实测的 20 并发；用网关的 claude id 会引入另一组未知限额）。**未验证**：网关是否按 model 名路由到不同上游。
- `~/.claude/settings.json` 等价写法（Paseo 会读取，`claude/models.ts:14-19`）：

```json
{ "model": "DeepSeek-V4.1-Flash",
  "env": { "ANTHROPIC_BASE_URL": "https://ai.cgxyserver.xyz",
           "ANTHROPIC_AUTH_TOKEN": "<from secrets>",
           "ANTHROPIC_MODEL": "DeepSeek-V4.1-Flash" } }
```

**启动联网校验**：同时给 `ANTHROPIC_BASE_URL` + token 时**不需要 `claude login`**（先例：`ref/dsh-ntr/tests/e2e/real-dsh.mjs:100-110` 只写了 codex 凭据文件，claude 完全靠 env，`:165-188` 直接以 `real-llm` 运行）。仍可能存在：首次运行写 `~/.claude.json`、自动更新检查、遥测。建议在 CI 设 `DISABLE_AUTOUPDATER=1`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`（**后者未验证**，见 §6）。

**分级理由**：A。唯一硬依赖是网关 `/v1/messages` 的 SSE + `tool_use` 完整度；不完整则切 §2 的本地桥（先例已跑通该桥）。

---

### 3.3 opencode —— 分级 A（v1）/ B（v2）

**Paseo 侧**
- 适配器：`OpenCodeRuntimeClient`（`provider-registry.ts:240-244`），Paseo **自己拉起 `opencode serve --port <p>`**（`opencode/server-manager.ts:354`：`const serverArgs = [...launchPrefix.args, "serve", "--port", String(port)]`），客户端走 **HTTP + SSE**；也支持复用已有服务（`PASEO_OPENCODE_SERVER_URL`，`docs/custom-providers.md:107-140`）。
- 版本门槛（`docs/providers.md`）：v1 目标 1.14.46，v2 目标 2.0.10，**v2 < 2.0.10 被拒**。
- 环境限制：`docs/custom-providers.md:140`「provider `env` 只允许连接变量与 XDG 变量，否则 Paseo 忽略已注册服务并自启 helper」→ **模型端点配置必须落文件，不能只靠 env**。

**安装**（`npm view opencode-ai`）
- `1.19.6`（latest），bin `opencode`，主包 unpacked 7.8 KB + 12 个 optional 平台二进制。本机已是 `v2.4.2`，说明 v2 走不同 dist-tag/包（`npm view opencode-ai dist-tags` 可见 `latest-0: 1.0.142`、大量 `snapshot-*`）；**CI 建议 pin v1（`opencode-ai@1.19.6`）**，因为 v1 与 v2 配置 schema 有差异且有桥插件机制。

**配置骨架（v1，已验证形状）**：来自 `ref/dsh-ntr/tests/e2e/real-dsh.mjs:49-62`

```json
// ~/.config/opencode/opencode.json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "aaid": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "AAID Gateway",
      "options": { "baseURL": "https://ai.cgxyserver.xyz/v1", "apiKey": "<from secrets>" },
      "models": { "DeepSeek-V4.1-Flash": { "name": "DeepSeek-V4.1-Flash" } }
    }
  },
  "model": "aaid/DeepSeek-V4.1-Flash"
}
```

- 非交互：`opencode run --auto`（自动批准非显式拒绝的权限）、`opencode acp`（ACP server）、`opencode --standalone`（私有 server）、`--log-level`（均来自 `opencode --help` / `opencode run --help` 实采）。
- v2 路线（**B**）：本机 `v2.4.2` 存在 `opencode2` 与 `opencode service` 体系（`opencode --help` 的 `service`/`api` 子命令），但配置键与 Paseo 目标 2.0.10 的差异**未验证**；建议 CI 先 pin v1。

**启动联网校验**：`opencode serve` 不校验登录；首次启动可能拉取模型目录/写 `~/.local/share/opencode`。用文件配置 provider 时不会触发 `opencode auth login`。

---

### 3.4 pi —— 分级 B

- Paseo：`PiRpcAgentClient`，`pi --mode rpc`（`docs/providers.md`「talks to it through `pi --mode rpc`」；`providers/pi/runtime.ts:18,96` 有 `protocolMode: "rpc" | "rpc-ui"`，默认 `"rpc"`），JSONL-RPC over stdio。
- 安装：`@mariozechner/pi@0.70.6`，`engines.node >=20`（`npm view`）。
- 指网关：Pi 有原生多 provider 配置，先例写 **`~/.pi/agent/models.json`**：`providers.<id> = { baseUrl, apiKey, api: "openai-completions", models: [{id,name}] }` + `~/.pi/agent/settings.json` 的 `defaultProvider/defaultModel`（`real-dsh.mjs:63-80`）。`api: "openai-completions"` ⇒ 只依赖 `/v1/chat/completions`。
- 降级开关：`PI_OFFLINE=1`（`real-dsh.mjs:210` 对 `pi-acp` 设置）——正好可用于 CI 断网保护。
- 判 B 的理由：Paseo 的 pi 适配器没有 provider 覆盖/`env` 注入模型端点的官方文档路径；只能依赖 CI 写 HOME 配置文件，且「`pi --mode rpc` + 网关」组合**未被先例覆盖**（先例跑的是 `pi-acp`）。验证成本：1 个 job、`pi --mode rpc` + 一条 prompt。

### 3.5 omp（Oh My Pi）—— 分级 B

- Paseo：`OmpAgentClient`，`omp --mode rpc-ui`（`docs/providers.md`；`provider-registry.test.ts:599` 断言 `argv: ["omp","--mode","rpc-ui","--approval-mode","yolo"]`），JSONL-RPC；**默认 disabled**，需 `agents.providers.omp.enabled = true`（`docs/custom-providers.md:430-440`）。
- 安装：npm registry 检索未命中 `@oh-my-pi/omp`/`@oh-my-pi/pi`（`npm view` 返回 404；只检索到 `@oh-my-pi/pi-natives-*` 原生包与第三方 `oh-my-pi`），Paseo 文档指向官网安装；**确切安装命令未验证**（`omp` 不在本机）。
- 指网关：`~/.omp/agent/models.yml`（`providers.<id>.{baseUrl,apiKey,api:"openai-completions",models}`）+ `~/.omp/agent/config.yml`（`modelRoles.default: "<id>/<model>"`），先例见 `real-dsh.mjs:82-100`。
- 判 B：协议是 `rpc-ui`（UI 审批对话框），先例只跑过 `omp acp`；Paseo 侧还需 `enabled: true` 与 `options.rpcTimeoutMs`（默认 20s ready / 60s RPC）。

### 3.6 cursor / antigravity / copilot / muse —— 分级 C

| Agent | Paseo spawn（证据） | 安装 | 无凭据失败点 | 仍可验证的东西 |
|---|---|---|---|---|
| cursor | `["cursor-agent","acp"]`（`provider-registry.ts:269`，`getCursorACPCommand`）；ACP，模型发现走扩展 `cursor/list_available_models`（`cursor-acp-agent.ts:70-90`） | 官方安装脚本 | 未登录时 `session/new` 或模型发现失败 → provider unavailable | `cursor-agent --version`、ACP `initialize` 握手、`isAvailable()` 探测 |
| antigravity | `agy acp`（插件 `plugins/antigravity-provider/server/provider.ts`；关闭凭据后不可用） | `agy` ≥1.5.1 | 未登录 Google 时 ACP 会话创建失败；`agy` 把「内部执行器失败」写成 assistant 文本（`provider.ts:22-30`） | `agy --version`、ACP initialize/session-new 错误形状 |
| copilot | `["copilot","--acp"]`（`copilot-acp-agent.ts:109` `defaultCommand`）；`isAvailable()` 仅检查二进制存在 | `npm i -g @github/copilot`（1.0.122） | 交互式 GitHub 登录是硬门槛；Paseo 适配器无 base URL 覆盖点，CLI 无文档化的 endpoint 变量 | 二进制存在性、`copilot --version`（`readCopilotVersionLabel` 解析 `GitHub Copilot CLI <v>`） |
| muse | `muse serve` + MSP 私有协议（`plugins/muse-provider/server/session.ts` `serveArgs`；`docs/providers.md` 表格） | `curl -fsSL https://dev.meta.ai/install.sh \| sh` | 需 `muse login` 或 `META_API_KEY`；MSP 不属于 OpenAI/Anthropic 形状，**无法用网关代理** | `muse --version`、MSP 连接握手错误 |

结论：这四家**不要花时间接网关**。CI 里把它们放进「仅可用性探测」矩阵（装 CLI → 检查二进制/版本 → 断言 provider 状态为 `uninstalled`/`unauthorized` 而不是崩溃），这本身已能覆盖插件「provider 列表渲染 + 诊断 UI」的回归价值。

---

## 4. CI 落地形状

### 4.1 Paseo 配置（推荐：自定义 provider 继承内置，避免手写 CLI 配置）

```json
{
  "version": 1,
  "agents": {
    "catalogRefreshTimeoutMs": 180000,
    "providers": {
      "aaid-codex": {
        "extends": "codex", "label": "Codex (AAID)",
        "env": { "OPENAI_BASE_URL": "https://ai.cgxyserver.xyz", "OPENAI_API_KEY": "<secrets.AAID_LLM_API_KEY>" },
        "models": [{ "id": "DeepSeek-V4.1-Flash", "label": "DeepSeek-V4.1-Flash", "isDefault": true }]
      },
      "aaid-claude": {
        "extends": "claude", "label": "Claude (AAID)",
        "env": {
          "ANTHROPIC_BASE_URL": "https://ai.cgxyserver.xyz",
          "ANTHROPIC_AUTH_TOKEN": "<secrets.AAID_LLM_API_KEY>",
          "ANTHROPIC_MODEL": "DeepSeek-V4.1-Flash"
        },
        "disallowedTools": ["WebSearch"],
        "models": [{ "id": "DeepSeek-V4.1-Flash", "label": "DeepSeek-V4.1-Flash", "isDefault": true }]
      }
    }
  }
}
```

- codex 的 `extends` 路径会把 `OPENAI_BASE_URL` 自动映射成 `model_providers`（见 §3.1 证据），**无需**同时写 `~/.codex/config.toml`；两者都写时手写文件优先。
- codex 自定义端点**不自动发现模型**（`docs/custom-providers.md:312`「Set `models` explicitly」），必须显式列 `models`。
- opencode / pi / omp 走 §3.3 / §3.4 / §3.5 的 HOME 配置文件（Paseo 侧无模型端点注入点）。

### 4.2 Job 编排（伪代码）

```yaml
- uses: actions/setup-node@v4
  with: { node-version: '24' }
- run: npm i -g @openai/codex@0.174.0 @anthropic-ai/claude-code@2.1.337 opencode-ai@1.19.6
- run: ./scripts/write-provider-configs.sh   # 只写 $HOME 下的 config.toml / opencode.json / .pi/agent/*
  env: { AAID_LLM_API_KEY: "${{ secrets.AAID_LLM_API_KEY }}" }
- run: node scripts/gateway-health.mjs        # GET /v1/models，30s 超时，失败即 fail fast
- run: node scripts/run-agent-matrix.mjs --agents codex,claude,opencode --serial
- if: always()
  uses: actions/upload-artifact@v4
  with: { name: agent-matrix-shots, path: artifacts/ }
```

### 4.3 并发 / 限流 / 超时（CI 稳定性的实操结论）

1. **并发上限 20 / workspace，超限返回 `rate_limit_error`** → agent **串行**跑，不要在 matrix 里并行；同一 turn 内 Paseo 还会额外发**标题生成**、可能还有压缩请求，所以 1 个 agent ≈ 2 个并发请求。
2. 重试：只对 `429` / `rate_limit_error` / 5xx 做指数退避（1s→2s→4s，最多 4 次，加 jitter）；**4xx 鉴权错误不重试**（重试只会持续占用并发名额）。
3. 超时：`/v1/models` 探活 30s；单 turn 硬超时 180s（Paseo catalog refresh 默认 120s，配置里抬到 180s）；daemon 启动后先等 provider catalog 就绪再截图（`catalogRefreshTimeoutMs`）。
4. 失败隔离：每个 agent 单独 `continue-on-error` 收集结果，最后聚合成矩阵表格；codex/claude 的 401 只影响自己。
5. 成本/配额：每次 turn 前不做完整多轮对话，断言最小（见 §4.4）。

### 4.4 断言策略（截图可判定）

- 文本标记：prompt 里要求「回复里必须包含 `AAID_STREAM_OK`」，截图断言该串存在 → 证明 **真实流式文本** 经网关到达 UI。
- 工具事件：prompt 要求「用你的 todo/plan 工具记录 3 步计划」，断言 UI 出现 plan/todo 卡片（先例 `real-dsh.mjs:159-210` 用的正是 `checklistPrompt(toolName)` 技巧，codex 用 `update_plan`、claude 用 `TodoWrite|TaskCreate`、opencode 用 `todowrite`）。这条比文本断言更有价值：它证明 **tool_call 往返**（模型→CLI→工具→模型）在网关上成立。

---

## 5. 本地 mock 模型后端（L2 兜底，压缩版）

定位：**确定性回归 + 离线兜底**，不替代 L1 真实网关。触发条件：网关不可用 / 并发打满 / 需要精确断言（例如固定的 tool_call 序列）。

- 一个 Node 脚本（仅 `node:http`，零依赖）同时挂三个路由：`POST /v1/chat/completions`、`POST /v1/responses`、`POST /v1/messages`，`GET /v1/models` 返回 `[{id:"mock-model"}]`；`127.0.0.1:0` 随机端口，打印实际端口供 CI 注入。
- **最小合法响应形状**（照抄 `ref/dsh-ntr/tests/e2e/api-bridge.mjs` 即可，已实测被 codex/claude 接受）：
  - Responses SSE 顺序：`response.created` → 每个 output item 一组 `response.output_item.added` →（text）`response.content_part.added` → `response.output_text.delta` → `.done` → `response.content_part.done`；（tool）`response.function_call_arguments.delta` → `.done` → `response.output_item.done` → `response.completed`。
  - Anthropic SSE 顺序：`message_start` →（text）`content_block_start` → `content_block_delta{text_delta}` → `content_block_stop`；（tool）`content_block_start{tool_use}` → `content_block_delta{input_json_delta}` → `content_block_stop` → `message_delta{stop_reason:"tool_use"}` → `message_stop`。
  - Chat Completions：`data: {"choices":[{"delta":{"content":"…"}}]}` … `data: [DONE]`；tool call 用 `choices[0].delta.tool_calls[{index,id,function:{name,arguments}}]` + `finish_reason:"tool_calls"`。
- 剧本引擎：按「最后一条 user 文本」匹配剧本表 → 返回**多轮确定序列**（第 1 轮 tool_call、第 2 轮最终文本）；文本里可注入 `AAID_STREAM_OK` / `AAID_TOOL_OK` 供截图断言。用 `messages` 里是否已出现该 tool 的 result 决定轮次（无状态、可重放）。
- 健康检查/并发：`GET /healthz`；单进程串行队列（并发 1）；请求级 30s 超时后返回 500；对同一 session 的重复请求返回幂等结果（避免 CLI 重试造成剧本错位）。
- 不要做成"真模型"：不做 token 计算、不实现 `/v1/models` 之外的元数据端点，边界越窄越稳定。

---

## 6. 未验证清单（按优先级，附验证方法）

| # | 未验证项 | 影响 | 验证方法（≤10 分钟） |
|---|---|---|---|
| 1 | 网关 `/v1/responses` 是否支持**流式 + function_call** 事件语义 | codex 能否直连（A 或掉到 B） | 起 CLI 前先 `curl -N -X POST .../v1/responses -d '{"model":"DeepSeek-V4.1-Flash","input":"hi","stream":true}'`，看是否出现 `response.output_text.delta`/`response.completed` |
| 2 | 网关 `/v1/messages` 的 **tool_use + `input_json_delta`** 兼容性 | claude 能否直连 | 同法 curl `stream:true` + 一个 `tools` 定义，检查 `content_block_start{tool_use}` |
| 3 | codex `wire_api = "chat"` 是否被 0.174.0 接受（对照 `responses`） | 直连 chat 的降级路径 | 本地 `~/.codex/config.toml` 改一行 + `codex exec "hi"`（需网络 key，CI 里跑一次即可） |
| 4 | `projects."<path>"` 信任字段的**确切 TOML 键名/取值** | 非 git 目录、hook 信任 | `codex --help` 全量 grep `trust` + `codex exec --print-config` 类子命令；或先靠 `approval_policy="never"` 规避 |
| 5 | claude 设 `ANTHROPIC_BASE_URL`+token 后是否仍做登录/遥测校验 | claude 启动稳定性 | CI 里 `claude -p "say AAID_STREAM_OK"`（headless，不开 TUI），看是否要求登录 |
| 6 | `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` 是否存在 | 断网/降噪 | `claude --help` / 官方 env 文档；未确认就不要写进 CI |
| 7 | opencode v2（≥2.0.10）的 provider 配置 schema 是否与 v1 同形 | opencode 版本选择 | 本机 `opencode v2.4.2` 已有：`opencode models` / `opencode run --auto "hi"`（需 key）；否则 pin v1 |
| 8 | pi `--mode rpc` + `models.json` 网关组合 | pi 从 B→A | `pi --mode rpc` 起进程，发一条 `{"type":"prompt",...}`（先例只覆盖 `pi-acp`） |
| 9 | omp 的 npm 包名 / 官方安装命令 | omp 从 B→A | 官方站点安装脚本；`omp --version` 后 `omp --mode rpc-ui` 起一次 |
| 10 | copilot/cursor/antigravity 是否存在未文档化的 **base URL 环境变量** | 能否从 C 提升 | 各 CLI `--help` + `strings` 搜索 `BASE_URL`/`API_URL`；Paseo 适配器源码已确认**没有**注入点 |

---

## 7. 证据索引（可复核）

**Paseo 源码（`ref/paseo`）**
- `packages/server/src/server/agent/provider-registry.ts:217-254` — 各 provider 的 client factory；`:269` cursor 默认命令 `["cursor-agent","acp"]`
- `packages/server/src/server/agent/providers/codex-app-server-agent.ts:8595`（`codex app-server` 参数）、`:3740-3790`（自定义 OpenAI 兼容端点注入）、`:6289-6310`（`thread/start` 传 config）、`:6322-6326`
- `packages/server/src/server/agent/providers/codex/app-server-transport.ts:1-20`、`codex/app-server-startup.ts`（initialize + 重试）
- `packages/server/src/server/agent/providers/claude/query.ts:2,90-140`（claude-agent-sdk + `spawnClaudeCodeProcess`）、`claude/agent.ts:2102`（`defaultBinary: "claude"`）、`claude/models.ts:14-19`（settings.json env 键）
- `packages/server/src/server/agent/providers/opencode/server-manager.ts:354`（`opencode serve --port`）
- `packages/server/src/server/agent/providers/pi/runtime.ts:18,96`（`protocolMode: rpc | rpc-ui`）、`providers/omp/agent.ts:3129`（`defaultBinary: "omp"`）
- `packages/server/src/server/agent/providers/copilot-acp-agent.ts:109`（`copilot --acp`）
- `plugins/antigravity-provider/server/provider.ts`（`agy` ACP）、`plugins/muse-provider/server/session.ts`（`muse serve`/MSP）
- `docs/custom-providers.md:265-315`（codex 自定义端点）、`:107-140`（opencode 复用服务）、`:736-790`（claude settings.json / 第三方端点坑）、`:430-460`（OMP 默认 disabled）
- `docs/providers.md`（pi `--mode rpc`、omp `--mode rpc-ui`、opencode 版本门槛 v1.14.46 / v2.0.10、antigravity/muse 传输表）
- `public-docs/supported-providers/{codex,claude-code,opencode,pi,antigravity,muse-code,github-copilot}.md`（登录要求与 CLI 名称）

**先例（`ref/dsh-ntr`）**
- `tests/e2e/api-bridge.mjs:1-5,186-380`（responses→chat、messages→chat 翻译桥；SSE 事件序列可在实现里逐行核对）
- `tests/e2e/real-dsh.mjs:100-115`（codex `config.toml` + `auth.json`）、`:40-100`（opencode/pi/omp/qwen 的 provider 配置）、`:159-210`（各 agent 的 real-llm 命令与 env、`CLAUDE_CODE_ENABLE_TODO_TOOLS`、`PI_OFFLINE`）、`:506-523`（网关 URL / 模型 id / bridge 启动）

**本机实采**
- `codex --version` → `codex-cli 0.174.0`；`codex app-server --help`（`-c/--config`、`--listen stdio://`、`--analytics-default-enabled`、`--strict-config`、`--print-startup-config`）；`codex exec --help`（`--skip-git-repo-check`、`--dangerously-bypass-approvals-and-sandbox`、`-C/--cd`）
- `opencode --version` → `v2.4.2`；`opencode --help`（`serve` 相关 `service`、`acp`、`run`、`--standalone`）；`opencode run --help`（`--auto`、`--format json`、`--archived`）；`opencode acp --help`
- `$HOME/.codex/config.toml`（仅 `[tui]`，说明本机未配置 provider）、`$HOME/.config/opencode/service.json`（仅 server password，未配置模型 provider）

**npm 元数据（`npm view`）**
- `@openai/codex` 0.174.0：bin `codex`，node>=16，unpacked 13,559 B + 6 个 optional 平台包
- `@anthropic-ai/claude-code` 2.1.337：bin `claude`，**node>=22**，unpacked 210,948 B + 8 个 optional 平台包
- `opencode-ai` 1.19.6：bin `opencode`，unpacked 7,852 B + 12 个 optional 平台包；`dist-tags` 显示 v2 走独立 tag
- `@mariozechner/pi` 0.70.6：node>=20；`@github/copilot` 1.0.122：bin `copilot`，8 个 optional 平台包；`@google/gemini-cli` 0.72.1（node>=20，unpacked **122 MB**，含 `node-pty`/`keytar` 原生依赖，若走 ACP 备选需注意）
