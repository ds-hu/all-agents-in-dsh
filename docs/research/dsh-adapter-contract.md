# DSH LLM Adapter 宿主契约事实手册

> 项目：`all-agents-in-dsh`（下文 `AAID`）。目标：用 **LLM adapter 路线**把外部 coding agent（codex/claude/cursor/antigravity，经 Paseo daemon）接进 DSH 原生聊天面。
> 事实来源（只读）：`/usr/local/lib/node_modules/@deepseek-ai/dsh/`（`@deepseek-ai/dsh@0.2.2-rc.5`）。
> 路径约定：`docs/…` 指安装目录下 `docs/`；包源码用 `包名/src/文件:行` 简写，包都在 `node_modules/@deepseek-ai/` 下（文档里写的 `packages/llm/llm/src/types.ts` 在安装形态下就是 `dsh-llm/src/types.ts`）。
> 纪律：本文只记录**读源码/读文档**确认的事实；未确认项集中在 §11。

---

## 目录

- [0. 结论速览（实现 adapter 必须记住的 12 条）](#0-结论速览)
- [1. LlmAdapter 契约与注册](#1-llmadapter-契约与注册)
- [2. StreamChunk 协议与 Assembly](#2-streamchunk-协议与-assembly)
- [3. agent loop 的 step / turn 机制](#3-agent-loop-的-step--turn-机制)
- [4. 模型目录、选择与默认继承](#4-模型目录选择与默认继承)
- [5. adapter 内如何拿到会话上下文与 live Agent](#5-adapter-内如何拿到会话上下文与-live-agent)
- [6. 原生交互面（userQuestions / approval / planMode）](#6-原生交互面)
- [7. 会话事件扩展与持久化](#7-会话事件扩展与持久化)
- [8. 系统提示与工具被忽略的后果](#8-系统提示与工具被忽略的后果)
- [9. token / usage](#9-token--usage)
- [10. 最小可运行 adapter 插件样板](#10-最小可运行-adapter-插件样板)
- [11. 仍需实测确认的点](#11-仍需实测确认的点)

<a id="0-结论速览"></a>
## 0. 结论速览

| # | 事实 | 证据 |
|---|---|---|
| 1 | adapter 只需实现 `stream()`；`providerInfo/providerRetryPolicy/listModels/resolveModel/prepareCall` 都有默认实现，但**GUI 选择模型必须有非空 `listModels`**，且每个模型必须能被 `resolveModel` 成功解析 | `dsh-llm/src/index.ts:223-318`；`dsh-llm/src/index.ts:733-764`；`dsh-api-session-controller/src/catalog.ts:20-73` |
| 2 | 一次 loop 请求的 `GenerateOptions` = `{...header.config, messages: session.deriveMessages(), toolHistory, tools?, sessionId, signal}`；**没有 `system` 字段**（system prompt 是 `messages[0]` 的 system-role 消息） | `dsh-agent-loop/src/agent.ts:741-748`；`docs/subsystems/llm-streaming.md:678` |
| 3 | 一个 step 内工具调用后**必定续跑**（`toolCalls.length === 0` 才 `completed`），每次续跑是一次**新的 `prepareCall` + 新的 adapter 调用** | `dsh-agent-loop/src/agent.ts:592-614`；`:449-450` |
| 4 | 辅助调用会打到同一个 adapter：`purpose: 'session-title' \| 'compaction' \| 'auto-review'`，路由取会话最后一次请求的 `provider/model` | `dsh-session-title-llm/src/index.ts:184-195` + `dsh-session-title/src/index.ts:555-567`；`dsh-compaction-basic/src/summarizer.ts:130-141`；`dsh-experimental-auto-review/src/index.ts:677-692` |
| 5 | adapter 抛错不会漏到 turn 外：`LlmRuntime` 归一成终态 `finish{kind:'error'\|'aborted'}`；`LlmError` 保留 code，其它 Error 一律 `UNKNOWN` | `dsh-llm/src/index.ts:1203-1211`；`dsh-llm/src/adapter-failure.ts:17-29,106-108` |
| 6 | 会话取消时**只有 loop 的 signal 已 abort** 才把已产出文本结算成 `assistant/message{interrupted:true}`；其它错误只进 `assistant/attempt`（不进 surface） | `dsh-agent-loop/src/agent.ts:505-546` |
| 7 | 模型选择的 GUI 校验链：`modelAvailable`（provider 已注册 + `listModels` 含该 id）→ `llm.resolveCallConfig`（`resolveModel` 合法、effort 受支持） | `dsh-api-session-controller/src/commands.ts:166-194,415-420`；`dsh-api-session-controller/src/catalog.ts:81-91`；`dsh-llm/src/index.ts:913-961` |
| 8 | "继承上次所选"是**进程/profile 级单值**：`agentDefaultModel.currentSelection()` 读 volatile Config；`saveSelection()` 写 profile entry（`configEditor.edit`） | `dsh-agent-default-model/src/index.ts:67-94`；`dsh-api-session-controller/src/agent.ts:453-460` |
| 9 | adapter 拿不到 `agent.ctx`，但能拿 live Agent：`ctx.agents.get(options.sessionId)` 或 `ctx.agents.currentInitiator()`（ALS 链） | `dsh-agent/src/index.ts:252-253,314-317,346-348`；`dsh-agent-loop/src/agent.ts:256,746` |
| 10 | `ctx.userQuestions.ask()` 可在 adapter 流内调用（turn 已开、阻塞合法的），但必须传 live `agent`，否则 Web answerer 直接 `next()`（NO_PROVIDER） | `dsh-user-questions/src/index.ts:291-361`；`dsh-client-ui-user-questions/src/client/index.ts:215-216` |
| 11 | **out-of-repo 插件用 `session.append()` 写自定义事件 → 会话重载会被整个拒绝**（未知类型且无 `ignorable`）；只能用 `appendPluginRecord('plugin:…')` | `dsh-session/src/known-event-types.ts:9-22`；`dsh-session-persistence/src/storage-contract.ts:75-81`；`dsh-session/src/index.ts:925-951` |
| 12 | 不声明 `context.contextWindow` → 自动压缩永远抛 `TargetPressureConfigError`（被 warn 吞掉），上下文只会无限增长 | `dsh-compaction-basic/src/index.ts:330-339,157-175` |

---

<a id="1-llmadapter-契约与注册"></a>
## 1. LlmAdapter 契约与注册

### 1.1 抽象类全貌

`dsh-llm/src/index.ts:223-318`（只有 `stream` 是 `abstract`）：

```ts
export abstract class LlmAdapter {
  providerInfo(provider: string): LlmProviderInfo                    // :229-231
  providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined  // :238-240
  imageRequestPricing(_provider, _model): LlmImageRequestPricing | undefined // :251-253
  imageRequestTarget(_provider, _model, image: ImageAttachmentRef): ImageRequestTarget // :263-265
  listModels(_provider: string): Promise<readonly LlmModelInfo[]>     // :275-277
  resolveModel(provider, model, _signal?): Promise<LlmResolvedModelInfo> // :288-294
  async prepareCall(provider, model, signal?): Promise<PreparedAdapterCall> // :305-310
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>     // :317
}
```

| 方法 | 默认实现 | 调用时机 / 调用点 | 关键校验 |
|---|---|---|---|
| `providerInfo(provider)` | `{ id: provider, name: provider }`（`:229-231`） | **注册时**每个 route 调用一次（`:460`）；结果被注册表保存，`listProviders()` 只返回副本（`:498-499`） | 必须 `info.id === provider` 且 `name.length > 0`，否则 `INVALID_ADAPTER`（`:461-463`） |
| `providerRetryPolicy(provider)` | `undefined` → 解析成 normal 默认（`:465-466`；`retry-policy.ts:15-25,155-166`） | **注册时一次**，随注册不可变捕获（`:465-471`）；`prepareCall` 把它塞进 `PreparedLlmCall.retryPolicy`（`:1006`） | 默认 `maxRetries=5`、`retryableCodes=[EMPTY_RESPONSE,RATE_LIMIT,SERVER,TIMEOUT,TRANSPORT]` |
| `imageRequestPricing` | `undefined` | token meter 每次测量同步解析（`docs/subsystems/llm-streaming.md:257`） | 必须同步无 I/O |
| `imageRequestTarget` | 原样返回尺寸/字节（`:263-265`） | 请求序列化时 | — |
| `listModels(provider)` | `[]`（`:275-277`） | `ctx.llm.listModels(provider)`（`:733-764`）→ `modelCatalog` RPC（`dsh-api-session-controller/src/catalog.ts:27`） | provider 字段必须等于 route、id/name 非空、id 不重复，否则 `INVALID_CATALOG`（`:737-748`） |
| `resolveModel(provider, model, signal?)` | `{ provider, id: model, name: model }`（`:288-294`） | `resolveModelInfoFor`（`:788`），即每次 `prepareCall`、每次 `resolveCallConfig`、每个目录项一次（`catalog.ts:29`）、compaction 预算（`dsh-compaction-basic/src/index.ts:333`） | `normalizeModelInfo`（`:793-901`）：`id===model`、name 非空；`context.contextWindow` 正整数；`defaultMaxTokens` 正整数；`reasoning.efforts` 非空且 id 唯一、`defaultEffort` 必须在列；`systemPromptUpdate` 只允许 `'in-history'`；`toolUpdate` 只允许 `'in-history'\|'addition-only'` |
| `prepareCall(provider, model, signal?)` | `{ model: await resolveModel(...), stream: o => this.stream(o) }`（`:305-310`） | **每次尝试一次**：`llm.prepareCall` 在 `agent.ts:650`；兜底路径 `adapterStream` 也会调一次（`index.ts:1095`） | 返回的 `stream` **一辈子只能 dispatch 一次**，配置不一致 → `INVALID_PREPARED_CALL`（`:1014-1023`） |
| `stream(options)` | 抽象 | `preparedCall.stream(request)`（`agent.ts:496`）；或 `ctx.llm.stream` 经 `llm/stream` waterfall（`index.ts:1185-1199`） | 见 §2 |

**给 AAID 的直接结论**：真实外部请求只应在 `stream()` 里启动。不要放在 `prepareCall()` 里 —— 重试/续跑都会重新 prepare，而 prepared 句柄本身是一次性的（`:1014-1023`）。

### 1.2 `registerAdapter` 与句柄语义

`dsh-llm/src/index.ts:416-445`：

```ts
registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle {
  const owned = new Set<string>(); let released = false
  const dispose = this.ctx.effect(function* () {
    if (providers.length === 0) throw new LlmError('an adapter must register at least one provider', 'INVALID_ADAPTER') // :424
    this.commitRoutes(owned, this.prepareRoutes(providers, adapter, owned))                                            // :425
    yield () => { released = true; for (const p of owned) this.adapters.delete(p); owned.clear(); this.emitAdaptersUpdated() } // :426-431
  }, 'llm.registerAdapter()')
  const handle = (() => void dispose()) as AdapterRegistrationHandle
  handle.replace = (next: string[]): void => {
    if (released) throw new LlmError('a disposed adapter registration cannot replace its routes', 'REGISTRATION_DISPOSED') // :439-441
    this.commitRoutes(owned, this.prepareRoutes(next, adapter, owned))                                                   // :442
  }
  return handle
}
```

要点（都可当实现依据）：

| 语义 | 事实 | 行号 |
|---|---|---|
| 效果域注册 | 用 `ctx.effect(...)`，HMR/插件卸载自动撤路由 | `:423-432` |
| 初始空数组非法 | `INVALID_ADAPTER` | `:424` |
| 一 route 一 adapter | 任何冲突 → `DUPLICATE_ADAPTER`，**全有或全无**（先整体校验再提交） | `:452-474`；`docs/cookbook/adding-an-llm-adapter.md:23` |
| `replace(providers)` | 同一 adapter 实例替换整套路由；候选集**先整体校验**（冲突/非法名/bad metadata 抛错且不改现状），交换是**一个同步段**，观察者看不到空档 | `:436-443,483-491` |
| `replace([])` 合法 | 只用于"设置项被清空但注册仍活着" | `:327-334` |
| 已释放后 `replace` | `REGISTRATION_DISPOSED` | `:439-441` |
| 每次提交都发事件 | `llm/adapters-updated`（emit，非否决） | `:483-491,382-400`；`dsh-llm/src/types.ts:24` |
| 现成用法样板 | DeepSeek 在 `loader/volatile-update` 里比较 retryPolicy 后 `registration.replace([provider])` | `dsh-llm-deepseek/src/host.ts:81-92` |

### 1.3 provider 路由名有字符限制吗？

**注册表本身没有字符类限制**，只有三条硬校验：

1. 非空字符串：`if (provider.length === 0) throw … 'adapter provider names must be non-empty'`（`dsh-llm/src/index.ts:456`）；
2. 不重复 / 不被别人占用（`:457-459`）；
3. `providerInfo(provider).id === provider` 且 `name` 非空（`:461-463`）。

其它相关但**不是路由名校验**的限制：

- `model/selection` 事件的 zod schema 只要求 `z.string().min(1)`（`dsh-agent/src/model-selection.ts:62-66`）。
- pi-ai 的**存储凭证记录** id 要求小写连字符标识（`isCredentialKeySegment`），否则 `UNSTORABLE_PROVIDER_ID`（`dsh-llm-pi-ai/src/auth.ts:164-172`；code 定义 `dsh-llm/src/error.ts:67`）。这是 pi-ai 的 credentials 路径，不是 `registerAdapter`。
- 路由名会出现在 UI 分组名（§4.1）与 `provider/model` 诊断串（`routeLabel`，`dsh-agent/src/model-selection.ts:129-131`）。
- **实践建议**：当成不透明 ASCII 标识，用 `aaid` / `aaid-codex` 这种小写连字符形式，避免 `/`、空格、大写（影响标题显示与日志可读性），虽然注册表不拒绝。

---

<a id="2-streamchunk-协议与-assembly"></a>
## 2. StreamChunk 协议与 Assembly

### 2.1 chunk 词汇（`dsh-llm/src/types.ts:496-508`）

```ts
type StreamChunk =
  | { type: 'block-start'; index: number; blockType: ContentBlockType }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'reasoning-delta'; index: number; text: string }
  | { type: 'tool-call-delta'; index: number; id: ToolCallId; name?: string; argumentsDelta: string }
  | { type: 'block-end'; index: number; block: ContentBlock }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: FinishReason; replayState?: ReplayEnvelope }
```

`ContentBlockType = text | reasoning | image | file | tool-call | tool-addition | tool-removal`（`:129-155`）。AAID 只需要 `text` / `reasoning`（可选 `tool-call`，见 §8 警告）。

### 2.2 不变量（协议层 + 装配层）

| 不变量 | 证据 | 违反会怎样 |
|---|---|---|
| `usage` 必须在 `finish` 之前；`finish` 之后**不得再发任何 chunk** | `dsh-llm/src/types.ts:489-494`；`docs/subsystems/llm-streaming.md:298`；`docs/cookbook/adding-an-llm-adapter.md:27` | 协议层**不强制**（`BlockAssembler.push` 按到达顺序吃，`assembler.ts:85-93`）；但 token meter 取"最后一个 usage chunk"（`dsh-token-meter/src/turn-usage.ts:77-79`），顺序错会读出前后不一致的账 |
| `index` 按**首次出现顺序**分配；同一 block 的所有 delta 复用同一 index | `docs/cookbook/adding-an-llm-adapter.md:29`；`BlockAssembler` 用 `Map<number, PartialBlock>` + `order[]`（`assembler.ts:39-59,98-106`） | 乱序 index 会被"首次出现顺序"重排为最终 message 顺序 |
| 允许 **delta-only**（不发 `block-start` / `block-end`） | `assembler.ts:98-106`（`ensure()` 自动建 partial）；`docs/subsystems/llm-streaming.md:871`（"an adapter only has to emit well-formed chunks"） | — |
| `block-end.block` 是权威值；同一 index 第二次 `block-end` 忽略；已关闭 index 的后续 delta 忽略 | `assembler.ts:65,71,77-84` | 不会破坏已完成 block（防泄漏设计） |
| tool-call `arguments` 端到端是**原始 JSON 字符串** | `types.ts:112-119`；`docs/subsystems/llm-streaming.md:299` | 我们若不发 `tool-call` 就无关 |
| 无 `finish` 的流 = `finish {kind:'stop'}` | `assembler.ts:186-189` | **空流是合法的"成功但无内容"**（见 §3.5） |
| `finish{kind:'max-tokens'}` 会**丢弃所有 tool-call block** | `assembler.ts:135-150` | — |
| `replayState` 的 `blocks` 长度必须等于已发 block 数，否则**整个 envelope 丢弃**；装配丢弃 block 时同步丢掉同位置 entry | `types.ts:474-486`；`assembler.ts:141-149` | 不匹配 → 无 replay（不报错） |
| `replayState` 只回传给**同一 adapter 实例**同时拥有历史 provider 与目标 provider 的请求 | `dsh-llm/src/index.ts:1042-1056` | 否则被剥掉（`source.replayState` 消失） |

`replayState` 对 AAID 的意义：如果外部 agent 的会话续接需要我们自己的游标（如 Paseo run id / 原生 session id），把它放 `finish.replayState.response`（response 级，与 block 无关时不要填 `blocks`）。**但**注意：它只在"同一 adapter 实例还拥有历史 route"时被回传，且必须自行做 lossless-JSON + 自行校验。

### 2.3 Assembly：chunk → message

`BlockAssembler`（`dsh-llm/src/assembler.ts`）是唯一装配实现：

| 动作 | 行为 | 行号 |
|---|---|---|
| `push(chunk)` | 逐 chunk 累积：text/reasoning 拼字符串；tool-call 拼 `argumentsDelta`；`usage` 存最后一个；`finish` 存 reason+replayState | `:49-96` |
| `blocks()` | 按 `order` 生成 `ContentBlock[]`；tool-call 若没 `block-end`，用 `{id: partial.toolCallId ?? call-<index>, name: partial.toolCallName ?? '', arguments: 拼接串}` | `:108-121,158-160` |
| `message(source)` | `createAssistantMessage({content: blocks(), source})` | `:205-207` |
| `interruptedBlocks()` | 只保留 closed/open 的 **text/reasoning** 且 `text.trim() !== ''`；tool-call 一律丢弃（"中断发生在派发之前，保留它就得编造结果"） | `:169-179` |
| `usage` / `finish` / `replayState` | getter | `:182-198` |

loop 侧等价实现是 `AssistantStreamAttempt`（`dsh-agent-loop/src/assistant-stream.ts:18-140`）：同一份 `BlockAssembler` + `AssistantStreamAccumulator`（带时间戳的紧凑流）。

### 2.4 哪些 chunk 进日志、哪些只进 UI

| 去向 | 内容 | 证据 |
|---|---|---|
| **会话日志（durable）** | 所有 chunk 以紧凑记录形式嵌进 `assistant/message.stream`（成功/中断）或 `assistant/attempt.stream`（失败尝试）；`usage` 另外冗余到 `assistant/message.usage` | `dsh-agent-loop/src/assistant-stream.ts:59-71,111-114`；`dsh-agent-loop/src/agent.ts:580-589,527-535`；`dsh-session/src/types.ts:349-363` |
| **UI（进程内，不落盘）** | 同批 chunk 以 `agent/assistant-stream` 帧广播（`start` / `chunk` / `end`，带 `revision` 与稠密 `index`），用于实时打字机 | `dsh-agent-loop/src/assistant-stream.ts:48-109`；`docs/subsystems/llm-streaming.md:224-226` |
| **只进日志、不进 surface** | 失败的 attempt：`assistant/attempt` 不产消息（`deriveEventMessage` 对非 surface 事件返回 null） | `dsh-session/src/surface.ts:144-151`；`docs/subsystems/session.md:358-363` |
| **空内容 assistant/message** | 会保留事件（承载 usage/stream），但**不投影成消息**（`content.length === 0 → null`） | `dsh-session/src/surface.ts:138-143` |

结论：**UI 看到的一切都能从日志重放**；没有"只给 UI 的 side channel"（除了 `abandon()` 的 abandoned 结束帧）。

---

<a id="3-agent-loop-的-step--turn-机制"></a>
## 3. agent loop 的 step / turn 机制

### 3.1 一次用户消息 → 多少次 adapter 调用？

```
turn（一次用户消息批次）
└─ step 1: prepareCall → adapter.stream #1
   ├─ 无 tool-call → step 结束 completed → turn 结束（1 次调用）
   └─ 有 tool-call → 执行 DSH 工具 → step 返回 null → step 2 → prepareCall → adapter.stream #2 …
```

代码证据：

```ts
// dsh-agent-loop/src/agent.ts:592-593
const toolCalls = message.content.filter(block => block.type === 'tool-call')
if (toolCalls.length === 0) return { kind: 'completed' }
```

```ts
// dsh-agent-loop/src/agent.ts:596-603  —— 有工具调用则执行并 return null（= 继续下一步）
const result = await this.loopCtx.tools.execute({ calls: toolCalls, signal, agent: this, log: { turn, step }, … })
… return result.concluded ? { kind: 'completed' } : null
```

- `step()` 是 `while (true)`（`:450`）；每次迭代开头都 `prepareRequest` → `llm.prepareCall`（`:451,650`），因此**每一步都是一次新的 adapter 调用**。
- 同一个 step 内也可能有多次 adapter 调用：`finish` 是 `error`/`aborted` 且 `agent/request-error` 返回 `{kind:'retry'}` 时 `continue`（`:547-569`）→ 重新 prepare + 重新 stream（`llm-retry` 的重试）。
- `max-tokens`：先落 `assistant/message`，再结束 turn（`:590`）。
- 辅助调用（标题/压缩/自动审查）**不在**这个计数内，但会额外打我们的 adapter（§3.4）。

### 3.2 `GenerateOptions.messages` 的确切构成

```ts
// dsh-agent-loop/src/agent.ts:734-748
const boundaryMessages = session.deriveMessages()
…
const request = markAgentLoopRequest(Object.freeze({
  ...header.config,
  messages: boundaryMessages,
  toolHistory: session.toolHistory(),
  ...header.tools !== undefined ? { tools: header.tools } : {},
  sessionId: this.session.id,
  signal,
}))
```

| 组成 | 说明 | 证据 |
|---|---|---|
| 顺序 | **= surface 节点顺序**（不是按时间线原始事件顺序） | `dsh-session/src/index.ts:1079-1110`；`deriveEventMessage` 规则在 `dsh-session/src/surface.ts:120-152` |
| `messages[0]` | 有系统提示时是 **system-role 消息**（`SystemMessage`），不是 `options.system` | `SystemPromptProjection.project()` 首个渲染 → `system/message`（`dsh-agent-loop/src/runtime-context.ts:99-114`）；loop 在 `agent.ts:459-467` 提交 |
| 后续 system 消息 | 只有 `resolveModel` 声明 `systemPromptUpdate: 'in-history'` 时才可能在历史后追加；否则回调/归一化到 node 0 | `runtime-context.ts:99-114`；`docs/subsystems/llm-streaming.md:571` |
| round 内的 `user/message` | 原样投影（含人类输入 + `agent.inject()` 的注入上下文） | `surface.ts:132-134` |
| runtime-context 注入 | 每个 step 可能有一条 `<system-reminder>…</system-reminder>` 的 user 消息（快照式，后一条取代前一条） | `runtime-context.ts:164-180`；loop 提交 `agent.ts:470-483` |
| `assistant/message` | 投影为 assistant 消息，带 `source: {provider, model, replayState?}` | `surface.ts:138-143`；`dsh-llm/src/message.ts:50-66` |
| `tool/result` | 一等 role `tool` 消息（`toolCallId` + content + `isError?`） | `surface.ts:144-146` |
| `developer/message` | 只在**工具集合变化**时出现，内容是 `tool-addition`/`tool-removal` block | `agent.ts:698-713` |
| 空内容 assistant | 跳过（不进 transcript） | `surface.ts:138-143` |
| `system` 字段 | loop 构建的请求**恒为 undefined**（`system` 只服务 one-shot 调用者，如标题生成） | `agent.ts:741-748`；`docs/subsystems/llm-streaming.md:678` |

`toolHistory` **总是存在**（`agent.ts:744` → `Session.toolHistory()`，`dsh-session/src/index.ts:1048-1053`）；`tools` 只在不空时出现（`agent.ts:675,745`）。

### 3.3 我们该如何"读"这些 messages

AAID 实际需要的只有最后一条**人类用户消息**（转发给外部 agent）。可用判据：

- `role === 'user'` 且 `source.kind === 'user'`（人类 prompt）→ 这是用户输入；
- `source.kind === 'runtime-context'` / `'model-selection'` / `'plan-mode'` / `'user-approval'` 等是 DSH 注入的宿主上下文，不是用户输入；
- `source.kind` 是 merge-extensible 联合（`dsh-llm/src/types.ts` 的 `MessageSourceMap`，`docs/subsystems/llm-streaming.md:85-91`），未知 kind 必须 fallthrough。

（`user/message` 事件的 `source` 保留生产者身份：`dsh-session/src/types.ts:310-315`。）

### 3.4 `GenerateOptions.purpose` 的全部内置取值与打到我们的方式

`LlmRequestPurposeMap` 是空的 merge-extensible 接口（`dsh-llm/src/types.ts:554-558`）。安装版里恰好 3 个声明：

| purpose | 声明处 | 路由来源 | 请求形状 |
|---|---|---|---|
| `'session-title'` | `dsh-session-title-llm/src/index.ts:8-12` | 未配置 `provider/model` 时取 `request.route`，而 route 来自**会话主请求**的 `options.provider/model`（`dsh-session-title/src/index.ts:555-567` → `startPending(… {provider, model})`；`resolveRoute` 在 `dsh-session-title-llm/src/index.ts:184-195`） | `prepareCall({provider, model, maxTokens})` → `stream({...config, messages:[1 条 user], system:'<标题系统提示>', sessionId, purpose, signal})`（`:258-284`） |
| `'compaction'` | `dsh-compaction-basic/src/types.ts:7-11` | `config.summarizationProvider/Model` → 否则**会话最后一次 `request/header` 的 config** → 否则 `AgentOptions`（`dsh-compaction-basic/src/summarizer.ts:130-141`） | 直接 `ctx.llm.stream({provider, model, messages: 历史前缀+压缩指令, toolHistory, tools?, maxTokens, sessionId, purpose, signal})`（`:143-163`） |
| `'auto-review'` | `dsh-experimental-auto-review/src/index.ts:11-15` | 当前模型路由快照（`snapshot.provider/model`） | `ctx.llm.stream({provider, model, system:'<审查策略>', messages, temperature:0, sessionId, purpose, signal})`（`:677-692`） |

**结论**：一旦用户把会话切到我们的 provider/model，这三类辅助调用都会打到我们的 adapter，且它们**不走 agent loop 的日志/surface**（title 例外：会写 `session/title-llm-request` 与 `session/title`）。

**"忽略它们"是否合法？**

| 做法 | 协议合法？ | 下游后果 |
|---|---|---|
| 返回**空流**（一个 chunk 都没有，直接 return） | **合法**：`BlockAssembler` 无"至少一个 chunk"约束，`finish` 缺省 `stop`（`assembler.ts:186-189`） | title：`blocks=[]` → `titleFromResponse` 抛 `title model produced no text`（`dsh-session-title-first-prompt-llm/src/index.ts:116-146`），被 title 服务的 `catch` 降级成 warn + 确定性 fallback 标题（`dsh-session-title/src/index.ts:583-589,818-844`）。compaction：抛 `summarization produced no text summary content`（`summarizer.ts:168-171`）→ 由 compaction-basic 的失败处理接管（`docs/subsystems/compaction.md:101`）。auto-review：流式读取要求 `finish.kind==='stop'` 且最后恰好一个 text block，否则抛（`auto-review/src/index.ts:645-668`）→ 该次 review 失败（fail-closed 侧）。 |
| 返回 `finish{kind:'error', failure:{code:'UNSUPPORTED_OPTION'}}` | 合法（两条许可错误路径之一，`docs/subsystems/llm-streaming.md:300`） | title：`terminalFinish` 直接抛（`session-title-llm/src/index.ts:204-219`）→ 同上的 warn+fallback；compaction 抛错；auto-review 抛错。**更诚实、可诊断**，代价是日志里出现 error finish。 |
| 直接抛 `LlmError` | 合法 | `LlmRuntime` 归一为 `finish{kind:'error'}`（`index.ts:1139-1142`），但不是 `aborted`（除非 `options.signal` 已 abort）。 |

**推荐**：`purpose !== undefined` → 立刻返回空流（并 `ctx.logger.debug` 一次），这样既不产生 error 噪音，也不会挂住 title 的 deadline。给用户可见的确定性 fallback 标题是 DSH 既有行为。

**反例（会让实现对不上 UI）**：把 title 的空流当失败去 `throw`，会被 `llm-retry` 当成可重试的 `EMPTY_RESPONSE`？—— 不会：`UNKNOWN`/自定义 code 不在默认重试集内（`dsh-llm/src/error.ts:17-71`；`retry-policy.ts:19-25`）；但如果你手动用 `EMPTY_RESPONSE`，会被重试最多 5 次（`docs/subsystems/llm-streaming.md:304`）。

### 3.5 `options.signal`、取消结算与 interrupted anchor

```ts
// dsh-agent-loop/src/agent.ts:496-504
const stream = preparedCall?.stream(request) ?? this.loopCtx.llm.stream(request)
signal.throwIfAborted()
live.start(); started = true
for await (const chunk of stream) { signal.throwIfAborted(); live.push(chunk) }
signal.throwIfAborted()
```

| 事实 | 证据 |
|---|---|
| `options.signal` 就是 turn 的 abort 信号（`phase.abort.signal`，每次新 turn 重建） | `agent.ts:444,664-668,434` |
| loop 在**每个 chunk 之后**检查 abort；因此 adapter 只要正常 yield，取消会被及时看到 | `agent.ts:500-504` |
| 取消后：若 `live.interruptedBlocks()` 非空 → 追加 `assistant/message` 且 `interrupted: true`，携带已产出的 text/reasoning 前缀（丢弃 tool-call） | `agent.ts:508-525`；`assembler.ts:169-179` |
| 前缀为空 → 只写 `assistant/attempt` | `agent.ts:526-531` |
| adapter 因**其它原因**抛错（signal 未 abort）→ 只写 `assistant/attempt`（已产出文本不进 surface，只在本 attempt 的紧凑流里） | `agent.ts:532-537` |
| 随后异常继续上抛 → `turn/end {kind:'aborted', reason}` 或 `{kind:'error', error}` | `agent.ts:408-423` |
| `abandon()` 只在"连 attempt 都写不进去"时发生（UI 收到 ended/abandoned） | `assistant-stream.ts:99-109`；`agent.ts:611-614` |

> AAID 实现要点：外部 agent 的取消要**双层**处理——(a) 监听 `options.signal.aborted` 通知 Paseo 停止；(b) 不要用"自己抛错"来表达取消（那会丢掉 interrupted 前缀），要么让 loop 的 `signal.throwIfAborted()` 先触发，要么发 `finish {kind:'aborted', failure}`（`dsh-llm/src/types.ts:167-168`）。

### 3.6 在 stream 里抛错会发生什么（code 规范 + retry 行为）

```
adapter.stream 抛错
  → LlmRuntime.adapterStream catch (index.ts:1139-1142 / 1153-1157)
  → adapterFailureChunk(error, options.signal) (index.ts:1203-1211)
       reason = signal.aborted || failure.code === 'ABORTED'
                ? {kind:'aborted', failure} : {kind:'error', failure}
  → agent loop: live.settle('assistant/attempt')  (agent.ts:547-553)
     → waterfall 'agent/request-error' {turn, step, provider, failure, retryPolicy, signal} (agent.ts:554-564)
         → dsh-llm-retry：policy.mode==='always' 或 retryableCodes.includes(failure.code)
                         且 step 内已重试次数 < maxRetries → 等退避 → return {kind:'retry'}
                         (dsh-llm-retry/src/index.ts:168-232)
     → action.kind==='retry' ? continue（同一 step 再打一次 adapter）(agent.ts:566-569)
                             : throw LlmError.fromFailure(failure) (agent.ts:567)
  → turn/end {kind:'error', error: LlmFailure} (agent.ts:418-423)
```

| 事实 | 证据 |
|---|---|
| `LlmError`（`HarnessError` 子类）保留自己的 `code`；其它 Error 一律 `'UNKNOWN'` | `dsh-llm/src/adapter-failure.ts:17-29,106-108` |
| `LlmError` 构造校验：message/code 非空、status 100–599、`providerRetryAfterMs` 正数、`requestId` 非空 | `dsh-llm/src/index.ts:100-134` |
| 内置 code 表（含 `retryChoice` 标记） | `dsh-llm/src/error.ts:17-71` |
| 默认重试集只含 `EMPTY_RESPONSE / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT`，`maxRetries=5`，退避 500ms→10s、jitter 0.1 | `dsh-llm/src/retry-policy.ts:15-25,155-201` |
| 重试计数**按 step 重置**（投影在 `step/start` 或 `turn/end` 清零） | `dsh-llm-retry/src/index.ts:127-134` |
| 重试需要 `retryPolicy !== undefined`（即一定要有注册的 adapter 策略） | `dsh-llm-retry/src/index.ts:176-177` |
| `EMPTY_RESPONSE` 是"空完成"的规范 code，且默认会被重试 | `dsh-llm/src/error.ts:91-100`；`docs/subsystems/llm-streaming.md:304` |

**"空流"与"空完成"不是一回事**，这点对 AAID 很关键：

- 空流（无 chunk，无 finish）→ assembler `finish = {kind:'stop'}`、`blocks=[]` → agent loop 视为 `{kind:'completed'}`，**静默结束 turn，不报错**（`agent.ts:572-593`）；`assistant/message` 会写但内容为空且不被投影（`surface.ts:138-143`）。
- 想显式表达"什么都没产出" → 主动发 `finish{kind:'error', failure:{message, code:'EMPTY_RESPONSE'}}`（会被重试）或用自定义 code（不会重试）。

---

<a id="4-模型目录选择与默认继承"></a>
## 4. 模型目录、选择与默认继承

### 4.1 `listModels()` → composer 分组目录

```ts
// dsh-api-session-controller/src/catalog.ts:20-73
const providers = ctx.llm.listProviders()                       // :24
for each provider:
  const models = await ctx.llm.listModels(provider.id)          // :27
  for each model: await ctx.llm.resolveModelInfo(provider.id, model.id)   // :29
  → group: { id: provider.id, name: provider.name, models: entries }      // :50-53
  catch → failure: { id, name, message }                        // :54-63
groups = …filter(group => group.models.length > 0)              // :65-66
return { default: currentSelection(), routableProviders, groups, failures } // :67-72
```

| 事实 | 证据 |
|---|---|
| **分组标题 = `providerInfo().name`**（经 `listProviders()` 的存储副本） | `catalog.ts:52`；`dsh-llm/src/index.ts:498-499`；客户端再包一层 `provider: {id, name}`（`dsh-client-ui-model-selection/src/client/ModelSelect.tsx:96-101`），`MenuGroup label={group.provider.name}`（`:570-573`） |
| **`listModels` 返回空 → 整个 provider 不出现**（空组被过滤） | `catalog.ts:65-66` |
| `listModels` 抛错 → 该 provider 变成 `failures` 条目，UI 在模型菜单里显示 warning + Retry | `catalog.ts:54-63`；`ModelSelect.tsx:556-562` |
| 每个模型都会额外调一次 `resolveModelInfo`；**任一模型解析失败 → 整组进 failures**（异常发生在 `Promise.all` 的 map 内，外层 catch 吃整组） | `catalog.ts:28-49,54-63`；`dsh-llm/src/index.ts:793-901` |
| `badge` 只在 `listModels` 的 `LlmModelInfo` 上有效 | `dsh-llm/src/types.ts:360-366,380-384`；`catalog.ts:47` |
| `resolveModel` 的返回值里 **不含 badge**（`normalizeModelInfo` 构造 info 时丢弃） | `dsh-llm/src/index.ts:847-857` |
| badge 渲染：选择器行内 `<Tag tone={badge.tone}>{resolveText(badge.text)}</Tag>`，trigger 前置、菜单内后置 | `ModelSelect.tsx:416-420` |
| provider 排序：`deepseek-account` 优先，`deepseek-official` 次之，其余保持目录顺序 | `dsh-client-ui-model-selection/src/client/provider-order.ts:6-11` |

> AAID 建议：`listModels` 返回**外部 agent 的可运行组合**（如 `codex` / `claude` / `cursor` / `antigravity`），每个 `LlmModelInfo.name` 用人话（"Codex (gpt-5)"），`description` 放"经 Paseo daemon"，`badge` 用来标 `experimental`/`external`（`tone:'warning'`）。这样 composer 里会出现 `AAID` 分组。

### 4.2 `session.selectModel` 的校验链（我们的 provider/model 必须满足什么）

```ts
// dsh-api-session-controller/src/commands.ts:166-194
await this.requireModel(request)                        // :170
await this.ctx.llm.resolveCallConfig(selected)          // :178
agent.model.select(selected)                            // :179 → append 'model/selection'
void this.ctx.agentDefaultModel.saveSelection(selected) // :180-184
```

| 门槛 | 含义 | 证据 |
|---|---|---|
| `requireModel` → `modelAvailable` | ① `ctx.llm.listProviders()` 里必须有该 provider route；② `ctx.llm.listModels(provider)` 必须返回**同 id 的 model** | `commands.ts:415-420`；`catalog.ts:81-91` |
| `llm.resolveCallConfig(selected)` | 走 `resolveModelInfoFor`：`resolveModel` 必须成功且 `id===model`、name 非空；若请求带 `reasoningEffort`，必须列在 `reasoning.efforts` 中，否则 `UNSUPPORTED_REASONING_EFFORT`；未带时按 `defaultEffort` 物化 | `dsh-llm/src/index.ts:913-961` |
| 失败包装 | 任何失败 → `RemoteError('session/model-unavailable', 'Select an available model before sending a message.')` | `commands.ts:186-193` |
| 成功后 | 写 `model/selection`（log-only 事件）并后台保存 profile 默认 | `dsh-agent/src/model-selection.ts:112-115`；`commands.ts:180-184` |

**硬结论**：模型 id 必须出现在 `listModels` 里，**哪怕"核心里可以用未列出模型"**（`docs/subsystems/llm-streaming.md:871`：catalog 是 advisory；但 `modelAvailable` 是 GUI 入口的硬门槛）。而 loop 自己不做 catalog 校验（`prepareCall` 只看 `registration(provider)` 是否存在，`index.ts:982,1035-1039`）。

### 4.3 "自动继承上次所选"：`agentDefaultModel` 的真实行为

```ts
// dsh-agent-default-model/src/index.ts:67-94
currentSelection(): ModelSelection {
  const reasoningEffort = this.config.reasoningEffort.get()
  return selection({ provider: this.config.provider.get(), model: this.config.model.get(), … })
}
async saveSelection(next: ModelSelection): Promise<void> {
  const entry = this.ownerContext.fiber.entry
  if (entry === undefined) return                                  // :83-84 无 fiber entry → 静默跳过
  const editor = this.ctx.get('configEditor')
  if (editor === undefined) return                                 // :85-86 无 configEditor → 静默跳过
  const saved = this.saves.then(() => editor.edit(entry, () => config))  // :91 写 profile entry
  …
}
```

| 问题 | 事实 | 证据 |
|---|---|---|
| 存到哪 | 通过 `configEditor.edit(fiber.entry, () => {provider, model, reasoningEffort?})` 写**该插件所在 profile 的配置项**（不是会话日志） | `:82-94` |
| 多用户？ | **不是 per-user**：`Config` 是 `Volatile<string>` 的插件配置（`dsh-agent-default-model/src/index.ts:23-31,51-55`），进程/profile 级单值 | 同上 |
| 无持久化时 | 静默不保存（`:83-86`），只影响"下次新会话默认" | — |
| 新会话读默认的路径 | `dsh-api-session-controller/src/agent.ts:453-460` 的 `agentOptions()` 返回**getter**，每次读都实时调 `currentSelection()`；创建 agent 时传入（`:443-451`） | 同左 |
| fork 会话默认 | 直接 `const { provider, model } = this.ctx.agentDefaultModel.currentSelection()` 再 `agents.create({agentOptions:{provider, model}})` | `commands.ts:277-292` |
| 目录里的 default | `buildModelCatalog(ctx, defaultSelection = ctx.agentDefaultModel.currentSelection())` | `catalog.ts:20-23` |
| 会话内优先级 | `recordedSelection()`（`pending ?? lastUsed`）→ 否则 `AgentOptions.provider/model`（getter 实时读默认） | `dsh-agent/src/model-selection.ts:105-120` |

### 4.4 未选中模型时 composer / 新会话的表现

| 场景 | 表现 | 证据 |
|---|---|---|
| composer 显示的选择 | `projected.next ?? catalog.default`；`routable` = 该 provider/model 是否在当前 catalog 组里 | `dsh-client-ui-model-selection/src/client/directory.ts:162,172-187` |
| 目录为空（我们没注册 / listModels 空） | 菜单显示 `empty.models`，我们的 provider 根本不出现 | `ModelSelect.tsx:613-615` |
| provider 载入失败 | 菜单顶部 warning + Retry | `ModelSelect.tsx:556-562` |
| 会话"没有 provider/model" | 默认来自 profile 的 `agent-default-model`（base 组合是 `deepseek-official/deepseek-flash`，`dsh-base/cordis.patch.yml:88-94`），因此实际**总有 fallback**；只有连默认都没有时 pre-step 抛错 | `dsh-agent-loop/src/agent.ts:294-297`；`dsh-base/cordis.patch.yml:90-94` |
| 若用户选了我们的模型但 route 消失 | `routable=false`，选择器仍显示保留值；发送时 pre-step 仍按 header 走，最终 `NO_ADAPTER`（`index.ts:1035-1039`）→ error finish | 同上 |

---

<a id="5-adapter-内如何拿到会话上下文与-live-agent"></a>
## 5. adapter 内如何拿到会话上下文与 live Agent

### 5.1 会话 id / cwd / 工作区

| 需要的东西 | 拿法 | 证据 |
|---|---|---|
| 会话 id | `options.sessionId`（loop 无条件 stamp；辅助调用也会带） | `dsh-agent-loop/src/agent.ts:746`；`dsh-llm/src/types.ts:595-599`；title `session-title-llm/src/index.ts:277`；compaction `summarizer.ts:158`；auto-review `:687` |
| Session 对象 | `ctx.sessions.get(options.sessionId)` → `Session \| undefined` | `dsh-session/src/index.ts:1455-1457`；`docs/subsystems/session.md:1106-1255` |
| 会话创建时的 cwd | `session.header.cwd`（绝对路径，可能不存在） | `dsh-session/src/types.ts:105-106` |
| **当前生效**的工作目录（含会话内切换） | `ctx.workingDirectory.get(session)`（同步，回退 `defaultDirectory`） | `dsh-working-directory/src/index.ts:141-143` |
| 需要"确实存在"的目录 | `await ctx.workingDirectory.ensure(agent, signal)`（**需要 Agent**） | `dsh-working-directory/src/index.ts:154-186`；样板 `dsh-experimental-auto-review/src/index.ts:677` |

> 注意：`ctx` 是**插件 fiber 的 ctx**（adapter 实例挂在插件上），不是 `agent.ctx`。`agent.ctx` 里才有 agent 作用域的注册；纯读取用根 ctx 的服务即可。

### 5.2 拿到"当前正在运行的 live Agent"

三条路径，按可靠性排序：

| 路径 | 代码 | 说明 |
|---|---|---|
| ① 直接按 id 查注册表 | `ctx.agents.get(options.sessionId)` | `Agent.id` **就是** `SessionId`（`dsh-agent/src/types.ts:19-22`），且 loop 用同一 id 构造 agent 与 session（`dsh-agent-loop/src/index.ts:574-578`，`agent.ts:137-143`）。返回 `Agent \| undefined`（`docs/subsystems/core.md:684-848` 的 `get(id: SessionId)`） |
| ② 继承 initiator（ALS） | `ctx.agents.currentInitiator()` | loop 用 `agents.withInitiator(this, () => this.kick())` 包住整个 driver（`agent.ts:256`）；实现是 `AsyncLocalStorage<Agent \| undefined>`（`dsh-agent/src/index.ts:252-253,314-317,346-348`）。adapter 的 async generator 在消费方（loop）上下文里被迭代，因此链内可见 |
| ③ 强制 | `ctx.agents.requireInitiator()` | 无 initiator 时抛错（`dsh-agent/src/index.ts:319-332`） |

`userQuestions.ask()` 会**校验精确实例**：`agents.get(agent.id) !== agent` → `CALLER_NOT_LIVE`（`dsh-user-questions/src/index.ts:137-143`）。所以传进去的必须是 ①/② 拿到的那个对象，别自己 new/fork。

> 陷阱：把 stream 消费丢进 `setTimeout`/detached promise，② 就丢了（ALS 只在链内传播）。AAID 若用后台 pump 推进 Paseo 事件，必须在 pump 里显式保存 `sessionId` 并走 ①。

---

<a id="6-原生交互面"></a>
## 6. 原生交互面（从 adapter 内部发起）

### 6.1 `ctx.userQuestions.ask()`

```ts
// dsh-user-questions/src/index.ts:291-361（要点）
async ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
  if (request.signal?.aborted) throw abortedQuestion()                       // :292-294  ASK_ABORTED
  if (request.questions.length === 0) throw … 'EMPTY_QUESTIONS'              // :295-297
  const agent = request.agent
  if (agent !== undefined) this.assertLiveRoot(agent)                        // :299  CALLER_NOT_LIVE / DELEGATED_CALLER
  … intent 校验 …                                                             // :300-339  BAD_INTENT
  const noAnswerer = () => Promise.reject(new UserQuestionError(…,'NO_PROVIDER')) // :340-343
  return agent === undefined
    ? this.ctx.waterfall('user-questions/request', request, noAnswerer)      // :346
    : this.ctx.waterfall(scopeTarget(agent, agent), 'user-questions/request',
                         { ...request, agent }, noAnswerer)                   // :347-352
}
```

**入参形状**（`dsh-user-questions/src/types.ts`）：

| 字段 | 类型 | 约束 |
|---|---|---|
| `questions[].id` | `string` | 调用方稳定 id，答案按 id 回传（`:55-70`） |
| `question` / `detail` / `header` | `string` | `detail` 渲染在问题旁、不进选项标签（`:70-88`） |
| `options[]` | `{label, description?}[]` | `label` 既是展示也是答案值 |
| `multiSelect` | `boolean?` | 默认单选 |
| `intent` | `{kind:'plan-review', approve, callId?}` \| `{kind:'approval', approve, reject, always?, subject?, display?}` | 见下表 |
| `agent` | `Agent?` | 传了就走 agent 作用域（Web 渲染必需） |
| `signal` | `AbortSignal?` | 取消 → `ASK_ABORTED` |
| `wait` | `{callId, timed?}` | 只有 `askTimed` 会填 |

两种 intent 的校验（`index.ts:300-339`）：

| intent | 必填 | 校验 | 违反 |
|---|---|---|---|
| `plan-review` | `approve` 命中某个 option label；`detail` 必填 | 其它选项视为拒绝 | `BAD_INTENT`（`:308-321`） |
| `approval` | `approve`/`reject`(/`always`) 全部命中 options 且去重；`detail` 必填；**恰好 1 个问题**；无 `multiSelect`；`wait` 必须缺省；options 数量必须等于动作 label 数 | 固定"拒绝 / 允许 / 永久允许"卡片 | `BAD_INTENT`（`:322-338`） |

**能不能在 adapter stream 内调用？—— 能，但有三个前提**：

1. **必须在 open turn 内**：userQuestions 本身不写 session 事件、不要求 turn 闭合（只有 inbox/session 观察者，`:93-120`），而此时 turn 已开、step 正在等我们的流（`agent.ts:496-504`），所以成立。
2. **必须传 live `agent`**：否则 agentless 请求只会问"无作用域的本地 waterfall 监听者"，Web answerer 会被跳过（见下）。
3. **阻塞语义**：`await ask()` 挂起 adapter 的 async generator，step 不退、turn 保持 `running`（`Agent.status` 在 driver 生命期内一直是 running，`agent.ts:156-158`）。用户答完 → 我们继续 yield chunk；用户取消 turn → `options.signal` abort 会让 ask 抛 `ASK_ABORTED`（因为 `request.signal.aborted` → `:356-359`），于是我们按 §3.5 的路径落 `assistant/message{interrupted}`。

**Agent-scoped Web answering 的渲染前提**：

- Host 侧把事件以 agent scope 派发（`scopeTarget(agent, agent)`，`:348`）；
- Web 侧监听器 `dsh-client-ui-user-questions/src/client/index.ts:401-403` → `answerQuestion`，第一件事是 `const sessionId = ctx.sessions.scopeOf(owner)`，**取不到就直接 `next()`**（`:215-216`）→ 表格不出现；
- 这正是 README 的 Known Limitation："Remote Events route the shipped Web answerer only when the request carries a live Agent scope"（`dsh-user-questions/README.md:55`；文档版见 `docs/subsystems/user-questions.md:5`）。

**`askTimed()`**（`:239-274`）：需要 `callId` + `timeoutMs`，返回 `answer | {pending:true, callId}`；客户端用 `attachWait`（`:220-225`）领走等待并自己倒计时。对 AAID **不推荐**，原因：

- `pending` 之后的答案只能通过 `answer(agent, callId, answer)`（`:169-211`）→ `agent.steer(user-question-reply)` 重新进 turn；而 `userQuestions` **投影**只识别"header 里声明了带 timeout 参数的 `ask_user_question` schema"的原生 tool call（`docs/subsystems/user-questions.md:158`），我们没有这个工具 → 该 call 不会进 `continued` 集合（`:152-154`）→ `answer()` 返回 false，答案永远回不来。
- 阻塞 `ask()` 没有这个问题。

失败模式汇总（`UserQuestionError`，`docs/subsystems/user-questions.md:210-222`）：`EMPTY_QUESTIONS` / `BAD_INTENT` / `ASK_ABORTED` / `CALLER_NOT_LIVE` / `DELEGATED_CALLER` / `NO_PROVIDER` / `BAD_ANSWER` / `REPLY_QUEUED` / `BAD_TIMEOUT` / `DUPLICATE_WAIT`。

其中 `DELEGATED_CALLER` 对 AAID 很现实：**子代理会话**（`session.header.origin === 'subagent'`）里调用 `ask()` 直接拒绝（`index.ts:144-149`）。

### 6.2 `ctx.approval` —— 可用，但不该用于外部 agent 的审批

| 事实 | 证据 |
|---|---|
| `request(req)` 要求**请求会话处于 open turn**，否则抛错（"a bare event between turns is crash-tail garbage on reload"） | `dsh-user-approval/src/index.ts:242-251` |
| 它强制写 `approval/asked` + `approval/decided` 审计对 | `:252-259` |
| 结果集闭合且 fail-closed：`allowed-once \| rejected \| cancelled \| unavailable`；`unavailable` 在调用方一律视为拒绝 | `docs/subsystems/approval.md:21-29` |
| `never` 策略在**任何 answerer 之前**直接 `rejected` | `docs/subsystems/approval.md:33,86`；实现 `:281-300` |
| 请求必须给 `toolName`，`callId` 用于"把提示挂到已经流式呈现的 DSH tool call 上"（不重复渲染参数） | `docs/subsystems/approval.md:53,60-82` |

**为什么外部 agent 的审批不该走它（证据链）**：

1. 语义不匹配：approval 的问题是"**这个 DSH 工具调用**能不能执行"，答案会落进 `approval/asked{id, toolName, callId}`（`:252-257`）——我们并没有一个 DSH 工具调用，只能伪造 `toolName`，日志里会出现无法对应任何 `tool/call` 的审计记录。
2. 用户策略会静默否决：会话策略 `never` 时不问任何人直接 `rejected`（`docs/subsystems/approval.md:41-46,86`），于是"外部 agent 请求执行命令"会被一个与我们无关的 DSH 设置否决。
3. 渲染依赖 `callId` 关联的 tool call 卡片（`approval.md:53,69-73`）；没有就没有"挂载点"。
4. 审计事件是 log-only、不进模型transcript（`approval.md:88`）——外部 agent 永远看不到它，只能由我们翻译，语义又绕回来了。

**替代**：用 `ctx.userQuestions.ask({ questions:[{intent:{kind:'approval', …}}], agent, signal })`，UI 会渲染同一个"允许/拒绝/永久"卡片（`docs/subsystems/user-questions.md:25`），而语义是"一个用户问题"，不会污染 approval 审计语义。

### 6.3 `ctx.planMode`

| API | 签名 | 语义 | 证据 |
|---|---|---|---|
| 读 | `get(agent): {active: boolean; pending?: boolean}` | `active` 是**已记录**状态；`pending` 是等待下一次 accepted in-turn pre-step 生效的选择 | `dsh-plan-mode/src/index.ts:409-419` |
| 写 | `set(agent, active): 'committed' \| 'queued' \| 'cancelled' \| 'noop'` | **open turn 内 → `queued`**（本 step 不生效，下个 accepted pre-step 才 append）；无 open turn 才立即 `session.append('plan/mode')` | `:431-462` |
| 事件 | `'plan/mode': { active: boolean }`，**log-only、非 surface、last-wins** | — | `:47-54` |
| 模型可见效果 | 只通过 **system prompt 段**（`plan:policy` section）与 `exit_plan_mode` 工具体现 | `:1-19,58-72` |

结论：

- 在 adapter 流内 `set` 只会得到 `'queued'`（turn 开着），要等下一步/下一轮才生效——可用但**不是即时开关**。
- **无法**用它"显示外部 agent 的 plan"：plan 的展示路径是 `exit_plan_mode` 工具 + `userQuestions` 的 `plan-review` intent（`dsh-plan-mode/src/index.ts:307-333`），要求我们自己造 tool call 且 plan mode active。AAID 若要展示 plan，请走 `userQuestions.ask({intent:{kind:'plan-review', approve, callId?}})` + `detail=plan markdown`，这与 UI 的 plan-review 渲染一致，但**不携带 tool call**（`callId` 可选，`types.ts:35-45`）。

---

<a id="7-会话事件扩展与持久化"></a>
## 7. 会话事件扩展与持久化

### 7.1 声明合并的写法

```ts
// dsh-plan-mode/src/index.ts:45-54   —— 最干净的样板（log-only 事件）
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** 全值替换、log-only、非 surface */
    'plan/mode': { active: boolean }
  }
}
```

```ts
// dsh-agent/src/types.ts:104-124  —— 同文件里既有非 surface 又有 payload 结构
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'agent/inbox/spliced': { target: InboxTarget; start: number; removedCount?: number; inserted: UserMessage[]; outcome?: 'canceled' }
    'model/selection': ModelSelection      // 完整选择，log-only
  }
}
```

`@mode emit` **不是** `SessionEventMap` 的语法：它只出现在 `declare module '@deepseek-ai/cordis' { interface Events { … } }` 里标注派发模式（对照 `dsh-llm/src/types.ts:13-31`：`'llm/adapters-updated'(): void` 带 `@mode emit`）。`SessionEventMap` 只是 payload 接口（`dsh-session/src/types.ts:287-436`），事件名要不要 `@mode` 取决于 `ctx.on` 的注册方式，与 map 声明无关。

"log-only" 的含义（有硬性编译影响）：

- 不在 `SurfaceEventType` 里 → `Session.append` 的 opts **不接受** `surfaceOp`（`dsh-session/src/types.ts:447-452,478-486,489-491`）；
- 不产生消息、不进 derived history（`docs/subsystems/session.md:778-786`）；
- 因此**任何**想要出现在聊天记录里的东西，只能通过 `system/message`/`user/message`/`assistant/message`/`tool/result` 四类 surface 事件。

### 7.2 从 adapter 内拿 Session 并 append（关键：这条路有坑）

拿句柄很直接：

```ts
const session = ctx.sessions.get(options.sessionId!)   // dsh-session/src/index.ts:1455
session?.append('my/event', payload)                   // dsh-session/src/index.ts:853-871
```

`append` 的规则（`dsh-session/src/index.ts:800-871`）：单条或批量；`data` 必须是 lossless JSON（`snapshotAppend` 校验，`:525+`）；surface 事件必须给 `surfaceOp`；**turn 是否打开不影响核心**。

turn 闭合约束的正式表述（`docs/subsystems/session.md:762-766`）：

> "A turn encloses one model-loop execution, not the whole session log. … plugin-owned log-only events may still appear between `turn/end` and the next `turn/start`, consuming event seqs without incrementing turn numbers. … core does not reject an unknown event merely because no turn is open."

所以在 adapter stream 内（**turn 内**）append 自定义 log-only 事件是合法的；在 turn 外也合法。**但**"自己的服务要求闭合"是另一回事：`ctx.approval.request()` 明确要求 open turn（`dsh-user-approval/src/index.ts:242-251`）。

### 7.3 持久化的硬限制（最容易被忽视的坑）

```
自定义事件（SessionEventMap 声明合并、session.append 写入）
  → 落盘时没有 ignorable 标记（append 无处传（types.ts:506-529））
  → 重载时 KNOWN_SESSION_EVENT_TYPES 不含它（known-event-types.ts:22-86，注释 :15-16 说明"out-of-repo 事件天然不在表里"）
  → validateStoredEvents 抛 SessionFormatUnsupportedError，整条会话拒绝读取
```

证据：

- `dsh-session/src/known-event-types.ts:9-22`：`KNOWN_SESSION_EVENT_TYPES` 是"本 repository 声明的全部成员"；下游/仓外插件事件天然不在其中；唯一的兼容机制是持久化的 `ignorable` 标记。
- `dsh-session-persistence/src/storage-contract.ts:75-81`：
  ```ts
  if (!KNOWN_SESSION_EVENT_TYPES.has(event.type) && event.ignorable !== true) {
    throw unsupported(`session "…" contains event type "…" (seq …) unknown to this harness and not marked ignorable; refusing to interpret the log …`)
  }
  ```
- JSONL 路径同样用它：`dsh-session-persistence-jsonl/src/format.ts:468,493`；格式目录 `dsh-session-format-catalog/src/generated.ts:33,38`。
- `ignorable: true` 的**唯一写入点**是 `Session.#appendRecord`（`dsh-session/src/index.ts:935-951`），只有 `appendPluginRecord(session, 'plugin:…', data)` 能到达（`:500-518`，并由 static block 注入 `:925`）。
- 类型侧：`PluginRecordType = \`plugin:${string}\``（`dsh-session/src/types.ts:531-537`），payload 通过 `PluginRecordMap` 声明合并（`:539-545`）；读取用 `pluginRecordOf(event)`（`dsh-session/src/index.ts:506-520`）。
- surface 校验也为未知 ignorable 事件放行（`dsh-session/src/surface.ts:303-307`）。

> **AAID 结论**：
> 1. 优先**不写自定义事件**（进度/状态走 Host 内存 + Remote/Client 插件）。
> 2. 必须写时用 `appendPluginRecord(session, 'plugin:aaid/run', {…})` + `PluginRecordMap` 声明（例如 `'plugin:aaid/run': { runId: string; agent: string; state: … }`）。
> 3. **绝对不要**用 `session.append('aaid/run', …)` 写自定义 SessionEventMap 成员 —— 开发期能跑，重启/重载会话时整个会话读不出来（且诊断信息指向"更新版本的 harness"）。

### 7.4 持久化后端与 `session/event`

| 事实 | 证据 |
|---|---|
| base 组合挂载 `@deepseek-ai/dsh-session-persistence-jsonl`，root = `dshHomePath('sessions')` → **默认会落盘** | `dsh-base/cordis.patch.yml:138-141` |
| `session/event` 是 **post-commit 广播**（emit，非否决，观察者失败被吞），不是持久化后端 | `docs/subsystems/session.md:1408-1432` |
| `session/flush` 是 awaitable 并行检查点；需要立即持久化时显式 `await ctx.sessions.flush(session)` | `docs/subsystems/session.md:1435-1453`；`dsh-session/src/index.ts:1422-1430` |
| loop 每个 pre-step 会自动 flush（checkpoint policy） | `dsh-session-checkpoint-policy/src/index.ts:61-75` |

---

<a id="8-系统提示与工具被忽略的后果"></a>
## 8. 系统提示与工具被忽略的后果

### 8.1 system prompt：仍会进日志与 UI

| 事实 | 证据 |
|---|---|
| loop 每个 step 渲染并提交 `system/message`（首条占 surface node 0；变化时归一化/追加） | `dsh-agent-loop/src/agent.ts:459-467`；`SystemPromptProjection.project`（`runtime-context.ts:99-114`） |
| 因此它会：进日志、进 `deriveMessages()` → 出现在我们 `options.messages[0]`、在 UI 里作为系统提示节点可见 | `dsh-session/src/surface.ts:138-143`；`docs/subsystems/session.md:324-338` |
| 空渲染会清空所有 system 节点（"no system prompt"） | `session/types.ts:324-338` |

**我们完全忽略 `messages` 里的 system 部分** → 日志/UI 声称"模型收到了这份系统提示与工具"，而外部 agent 实际没收到。这是**审计不实**，不是崩溃。若 AAID 决定用自家 prompt，正确姿势是让 DSH 侧的 system prompt 尽量小（preset 里去掉工具指引），或者干脆把我们要转发的 prompt 做成"由 adapter 自己拼"（DSH 侧留最小 persona）。

### 8.2 tools：会进 header、会被 UI 展示、而且真的会被执行

| 事实 | 证据 |
|---|---|
| 每步 `ctx.tools.resolve()` 解析工具集 | `dsh-agent-loop/src/agent.ts:298` |
| 工具 schema 写进 `request/header.tools`（log-only，可被 UI 的请求检查器读） | `agent.ts:673-676,683-697`；`dsh-client-ui-conversation/src/client/contract/request-inspection.ts:146-175`（request 视图） |
| 工具增减写 `developer/message`（tool-addition/removal，surface 事件） | `agent.ts:698-713` |
| **如果我们在流里发 `tool-call` chunk，DSH 会真的执行 DSH 工具**（并按 `maxParallelToolCalls` 跑批） | `agent.ts:592-614` |

**AAID 的正确姿势**：

1. **绝不发 `tool-call` chunk**：外部 agent 自己执行工具；发 tool-call 会造成"DSH 再执行一次"的双重副作用，还要求我们编造 tool result。
2. **"AAID 模式" preset 应该禁用工具**（`ctx.tools.restrict({deny})`，必须在 agent 作用域注册：`dsh-tools/src/index.ts:162-179`；语义 `docs/subsystems/tools.md:165`；`resolve` 每步执行 `dsh-tools/src/index.ts:264-300`）。理由：
   - 否则 `request/header` 与 UI 会声明一堆外部 agent 无法调用的工具（不可执行声明）；
   - system prompt 会包含工具使用指引与工具目录（白烧 token，还会进 token meter 的 surface 估算）；
   - 杜绝"我们误发 tool-call 就被执行"的风险面。
3. 完全禁用工具后：`tools` 字段缺省（`agent.ts:745`），`toolHistory` 仍存在但为空（`:744`），step 第一步无 tool-call → turn 正常 `completed`。

> 反过来：如果**保留**工具但 adapter 从不发 tool-call，功能上不会坏（turn 一步结束），只是日志/UI 有"声明了但模型永远用不到"的工具。这在审计上是可接受的（声明≠调用），但会给用户"这个 agent 能用 DSH 工具"的错觉。

---

<a id="9-token--usage"></a>
## 9. token / usage

### 9.1 `TokenUsage` 字段与语义

```ts
// dsh-llm/src/types.ts:182-196
interface TokenUsage {
  inputTokens: number        // 未缓存输入（DISJOINT：billed input = input + cacheRead + cacheWrite）
  outputTokens: number
  totalTokens?: number       // 完整 total（prompt+output），不可靠时省略
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number   // 已包含在 outputTokens 内，别重复累加
}
```

### 9.2 落到 UI 的两条路

| 路径 | 需要什么 | 缺省时 |
|---|---|---|
| `assistant/message.usage`（展示精确 token / turn usage 行） | loop 把 assembler 最后一个 usage 冗余写进事件字段（`agent.ts:582-589`；缺省时不写该字段） | 字段缺省合法（`dsh-session/src/types.ts:349-357`） |
| 紧凑流里的 `usage` chunk（重放 / token meter 的 anchor） | 只要发过 `usage` chunk 就会被记录（`assistant-stream.ts:60-71`）；meter 取"最后一个 usage chunk"（`dsh-token-meter/src/turn-usage.ts:77-79`） | — |

**精确 turn usage 的硬门槛**（`dsh-token-meter/src/turn-usage.ts:81-153,159-176`）：

- 每条 attempt 都要能归一化：`inputTokens/outputTokens` 是安全非负整数；
- `totalTokens` 要么给、要么**同时给 `cacheReadTokens` 与 `cacheWriteTokens`**（否则 `normalizeUsage` 返回 `undefined`，该 attempt 被丢弃）；
- `reasoningTokens ≤ outputTokens`；
- 任何一条 attempt 缺字段 → `aggregateAttempts` 返回 `undefined` → **整轮 turn usage 不显示**（"Any missing … incomplete attempt usage … makes the whole disclosure unavailable"）。

**不提供 usage 是合法的**：token meter 的测量投影在 `event.data.usage === undefined` 时退回启发式估算（`dsh-token-meter/src/measurement-projection.ts:68-75`）。因此：

- 外部 agent 不给 usage → 什么都不发（不要发 `{inputTokens:0, outputTokens:0}`，那会污染 turn usage 且触发"精确但错误"的显示）；
- 外部 agent 给 input/output 但没缓存字段 → 若想让 UI 显示精确值，补 `totalTokens = input + output`；只发 `inputTokens/outputTokens` 的后果是"turn usage 行不出现"（`normalizeUsage` 丢弃该 attempt，`turn-usage.ts:99-118`），而 token meter 的**压力测量**仍会把你这条 usage 当 anchor（`measurement-projection.ts:61-84` 只检查 `usage !== undefined && headerSeq !== null`）。两者口径不同，容易让人觉得"账单数字和 meter 打架"。

> 保守建议：**要么给完整 usage（含 `totalTokens`），要么完全不给**。

---

<a id="10-最小可运行-adapter-插件样板"></a>
## 10. 最小可运行 adapter 插件样板

### 10.1 `package.json`（`dsh` 字段的硬要求）

Host-only bundle 的最小形态（`dsh` 字段要求见 `references/host-plugin.md`，随 DSH 安装的 skill 资源）：

```json
{
  "name": "dsh-plugin-all-agents-in-dsh",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./index.js", "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" },
  "files": ["index.js", "cordis.patch.yml", "locale/*.json", "icon.svg", "docs"],
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

| 字段 | 作用 | 证据 |
|---|---|---|
| `type: "module"` + `exports["."]` | 插件入口是 ESM | 同上 |
| `dsh.bundle.patch` | 声明本包是 bundle 并指向 loader patch | `references/host-plugin.md:3,12-20` |
| `exports["./locale/*.json"]` / `exports["./icon"]` + `files` | Plugin Manager/设置页在不激活插件的前提下读显示元数据与图标 | `references/host-plugin.md:22-58` |
| 无需 dependencies/build | 随 DSH 提供的包从安装目录解析 | `references/host-plugin.md:10-12` |

`cordis.patch.yml`：

```yaml
- insert:
    - id: aaid
      name: 'dsh-plugin-all-agents-in-dsh'
      config:
        route: aaid          # provider 路由名（见 §1.3）
        # …外部 agent / Paseo 端点等
```

### 10.2 `index.js`（最小可用 adapter）

```js
// index.js —— ESM，cordis apply + registerAdapter + listModels + resolveModel + stream
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'   // 契约类型与错误基类

export const name = 'all-agents-in-dsh'
export const inject = ['llm']                      // cookbook: docs/cookbook/adding-an-llm-adapter.md:15

export function apply(ctx, config) {
  const route = config.route ?? 'aaid'
  const adapter = new AaidAdapter(ctx, config, route)

  // 1) 注册路由（effect 域；重复 route 抛 DUPLICATE_ADAPTER；空数组抛 INVALID_ADAPTER）
  //    dsh-llm/src/index.ts:416-445
  const registration = ctx.llm.registerAdapter([route], adapter)

  // 2) 路由名/元数据变化时可原子替换（dsh-llm/src/index.ts:436-443）
  //    registration.replace([route])

  // 3) 卸载：effect 自动撤；也可显式 registration()
  ctx.effect(() => () => { /* 关闭 Paseo 长连接等 */ }, 'aaid: teardown')
}

class AaidAdapter extends LlmAdapter {            // 从 @deepseek-ai/dsh-llm 导入
  constructor(ctx, config, route) { super(); this.ctx = ctx; this.config = config; this.route = route }

  providerInfo(provider) { return { id: provider, name: 'All Agents (Paseo)' } }   // §4.1 分组标题
  providerRetryPolicy() { return undefined }                                       // 默认 normal 策略

  async listModels(provider) {                                                     // §4.1
    return this.config.agents.map(a => ({
      provider,                                                                    // 必须等于 route
      id: a.id,                                                                    // GUI 选择用的 model id
      name: a.label,
      description: `${a.kind} via Paseo`,
      badge: { text: { en: 'external', zh: '外部' }, tone: 'info' },               // catalog-only
    }))
  }

  async resolveModel(provider, model, signal) {                                     // §1.1 校验 §4.2
    const a = this.config.agents.find(x => x.id === model)
    if (a === undefined) throw new Error(`unknown AAID model "${model}"`)
    return {
      provider, id: model, name: a.label,
      context: { contextWindow: a.contextWindow ?? 200_000 },   // 不给 → 自动压缩永远失败（§0-12）
      // 不声明 reasoning / systemPromptUpdate / toolUpdate / defaultMaxTokens
    }
  }

  // prepareCall 不必重写：默认实现 = resolveModel + this.stream（dsh-llm/src/index.ts:305-310）

  async *stream(options) {                                                          // 唯一抽象方法
    if (options.purpose !== undefined) return                                     // §3.4 辅助调用：空流合法

    const signal = options.signal
    const session = options.sessionId === undefined ? undefined : this.ctx.sessions.get(options.sessionId)
    const agent = options.sessionId === undefined ? undefined : this.ctx.agents.get(options.sessionId)   // §5.2
    const wd = this.ctx.get('workingDirectory')                                                       // §5.1
    const cwd = wd?.get(session) ?? session?.header.cwd
    // agent 的用途：需要原生问答/审批时
    //   await this.ctx.userQuestions.ask({ questions: [...], agent, signal })   // §6.1
    void agent

    // 只取最后一条人类输入（§3.3）
    const human = [...options.messages].reverse().find(m => m.role === 'user' && m.source?.kind === 'user')
    if (human === undefined) { yield { type: 'finish', reason: { kind: 'stop' } }; return }

    const TEXT = 0                                        // 第一个 block 的 index（首见即定序）
    let text = ''
    yield { type: 'block-start', index: TEXT, blockType: 'text' }   // 也可以完全省掉 block-start（delta-only）
    let usage
    try {
      for await (const ev of paseoRun({ agentId: options.model, cwd, prompt: textOf(human), signal })) {
        if (signal?.aborted) break                                              // §3.5 honor signal
        if (ev.kind === 'text') { text += ev.text; yield { type: 'text-delta', index: TEXT, text: ev.text } }
        else if (ev.kind === 'usage') usage = pickUsage(ev.usage)               // §9：要么完整，要么不给
      }
    } catch (error) {
      // 两条许可路径之一：抛 LlmError（code 取 TIMEOUT / TRANSPORT / ABORTED / SERVER …）
      throw error instanceof LlmError ? error : new LlmError(String(error), 'TRANSPORT', { cause: error })  // §3.6
    }
    if (usage !== undefined) yield { type: 'usage', usage }                     // 必须在 finish 之前
    yield { type: 'block-end', index: TEXT, block: { type: 'text', text } }     // block-end.block 是权威值
    yield { type: 'finish', reason: { kind: 'stop' } }                          // 最后一条，之后不得再发任何 chunk
  }
}
```

补充要点（都可省也可加）：

- **`prepareCall` 覆盖时机**：只有当"配置在 prepare 与 dispatch 之间可能变"（例如设置页改了外部端点）才需要 —— 覆盖它把 `model` 与 `stream` 绑到同一代（`dsh-llm/src/index.ts:296-310`；样板 `dsh-llm-deepseek/src/adapter.ts:50-56`）。
- **`providerRetryPolicy` 覆盖**：把外部 agent 的可重试性交给 DSH 的 `dsh-llm-retry`（返回 `{mode:'normal', retryableCodes:[...], maxRetries, backoff}`，`dsh-llm/src/retry-policy.ts:37-58`）。
- **`imageRequestPricing` / `imageRequestTarget`**：外部 agent 不回传图片时不需要覆盖。
- **`replayState`**：把 Paseo 的 run/session 游标放 `finish.replayState = { response: {…} }`；只在同一 adapter 实例同时拥有历史与目标 route 时才回传（`dsh-llm/src/index.ts:1042-1056`），且自己去校验。

---

<a id="11-仍需实测确认的点"></a>
## 11. 仍需实测确认的点

1. **ALS initiator 在 adapter 的 async generator 内是否稳定返回 live Agent**。
   理论依据：`withInitiator` 用 `AsyncLocalStorage`（`dsh-agent/src/index.ts:252-253,346-348`），loop 在 `agent.ts:256` 包裹整个 driver，adapter 生成器在消费方上下文里被迭代。但若我们把推进逻辑放进 detached pump / 定时器 / 独立队列，`currentInitiator()` 会返回 `undefined`。**实测方式**：在 `stream()` 顶部记录 `ctx.agents.currentInitiator()?.id` 与 `options.sessionId` 是否一致，覆盖主对话 / 标题 / 压缩 / 重试四条路径。
2. **从 adapter stream 内 `ctx.userQuestions.ask()` 的完整 UI 行为**：卡片是否在 turn 未结束时出现、Web 端 `ctx.sessions.scopeOf(owner)` 是否解析到会话、用户取消/关闭面板/断连三种路径的返回值，以及它是否与 `agent/assistant-stream` 的实时打字机冲突（`ask` 期间我们会停止 yield）。代码层面已确认不会被 turn 闭合校验拦住（`ask()` 不写任何 session 事件：`dsh-user-questions/src/index.ts:93-120` 只有 inbox/turn 观察者），但**渲染**必须实测（`dsh-client-ui-user-questions/src/client/index.ts:215-216,401-403`）。特别要测**页面刷新/断线重连**：阻塞 `ask()` 不落任何可重放的会话事件，重放无从重建卡片；`dsh-user-questions/README.md:35` 声称「a browser that reconnects receives it again」，即依赖 Remote 层对仍在飞行中的 waterfall 重新投递 —— 该行为对「从 adapter 内部发起」是否同样成立需要浏览器实测。
3. **辅助调用被"空流忽略"后的用户可见后果**：
   - title：是否稳定降级成确定性 fallback 标题（`dsh-session-title/src/index.ts:818-844`）而不是空标题 + 反复 warn；
   - compaction：`purpose:'compaction'` 空流 → `summarization produced no text summary content`（`summarizer.ts:170`）之后，是否每次压到阈值都重试同一失败、以及 `compaction/end{error}` 是否在 UI 里显示；
   - 以及 `llm-retry` 会不会因为我们选的 failure code 而反复打外部 agent（默认集见 `retry-policy.ts:19-25`）。
4. （附带）**provider 路由名在真实 profile/settings 写入路径下的表现**：注册表只校验非空 + id 一致（`dsh-llm/src/index.ts:456-463`），但路由名会进 profile patch、UI 分组标题、`provider/model` 诊断串；`aaid` 这类小写连字符名的实际持久化/显示需在装插件后看一眼 `dsh --profile <p> --dump-config`。

---

## 附录 A：AAID 实现清单（可直接当 checklist）

| # | 必须做 | 依据 |
|---|---|---|
| 1 | `inject = ['llm']`，`apply` 里 `ctx.llm.registerAdapter([route], adapter)` | §1.2 |
| 2 | `providerInfo` 返回稳定 `name`（= composer 分组标题） | §4.1 |
| 3 | `listModels` 至少 1 条，`provider` 字段等于 route，id 不重复 | §4.1、§4.2 |
| 4 | `resolveModel` 幂等、便宜、不抛（catalog 每个模型调一次） | §1.1、§4.1 |
| 5 | 声明 `context.contextWindow`，否则自动压缩永久失效 | §0-12、`dsh-compaction-basic/src/index.ts:330-339` |
| 6 | `stream` 里 `purpose !== undefined` 时直接返回空流 | §3.4 |
| 7 | `stream` 里 honor `options.signal`，并把取消传给 Paseo | §3.5 |
| 8 | 只在 `stream` 里发 chunk；`usage` 在 `finish` 前；`finish` 后什么都不发 | §2.2 |
| 9 | 绝不在正常对话里发 `tool-call` chunk（除非故意让 DSH 执行工具） | §8.2 |
| 10 | 错误用 `LlmError(message, code)`，别抛裸 Error（会退化成 `UNKNOWN`） | §3.6 |
| 11 | 需要原生交互就 `ask({questions, agent, signal})`，不要 `approval` | §6.1、§6.2 |
| 12 | 要写会话状态就用 `appendPluginRecord('plugin:aaid/…')`，不要 `session.append` 自定义类型 | §7.3 |
| 13 | usage 要么给完整（含 `totalTokens` 或两个 cache 字段），要么不给 | §9.2 |
| 14 | AAID 模式 preset 里 `ctx.tools.restrict({deny})`（agent 作用域） | §8.2 |

## 附录 B：引用索引（本文出现的高频 file:line）

| 主题 | 位置 |
|---|---|
| LlmAdapter 全契约 | `dsh-llm/src/index.ts:223-318` |
| registerAdapter / 句柄 | `dsh-llm/src/index.ts:324-342,416-445,452-491` |
| provider 名校验 | `dsh-llm/src/index.ts:456-463` |
| 目录/模型校验 | `dsh-llm/src/index.ts:733-764,793-901` |
| 调用配置校验 | `dsh-llm/src/index.ts:913-961` |
| prepared call | `dsh-llm/src/index.ts:975-1033` |
| replayState 过滤 | `dsh-llm/src/index.ts:1042-1056` |
| adapterStream / 失败归一 | `dsh-llm/src/index.ts:1083-1172,1203-1211` |
| StreamChunk / TokenUsage / GenerateOptions | `dsh-llm/src/types.ts:182-196,496-508,564-606` |
| BlockAssembler | `dsh-llm/src/assembler.ts:38-208` |
| retry policy 默认 | `dsh-llm/src/retry-policy.ts:15-25,155-201` |
| failure codes | `dsh-llm/src/error.ts:17-71` |
| step / turn | `dsh-agent-loop/src/agent.ts:333-439,441-616` |
| 请求构造 | `dsh-agent-loop/src/agent.ts:618-750` |
| assistant attempt | `dsh-agent-loop/src/assistant-stream.ts:18-140` |
| 会话事件表 | `dsh-session/src/types.ts:287-436,447-529` |
| append / deriveMessages | `dsh-session/src/index.ts:800-871,1079-1110` |
| known event types | `dsh-session/src/known-event-types.ts:1-91` |
| 持久化拒绝未知事件 | `dsh-session-persistence/src/storage-contract.ts:75-81` |
| userQuestions | `dsh-user-questions/src/index.ts:239-361`；`types.ts:22-160` |
| approval open-turn | `dsh-user-approval/src/index.ts:242-262` |
| planMode get/set | `dsh-plan-mode/src/index.ts:409-462` |
| model catalog | `dsh-api-session-controller/src/catalog.ts:20-91` |
| selectModel | `dsh-api-session-controller/src/commands.ts:166-194,415-420` |
| 默认模型 | `dsh-agent-default-model/src/index.ts:67-94`；`dsh-api-session-controller/src/agent.ts:443-462` |
| initiator | `dsh-agent/src/index.ts:252-253,314-348` |
| working directory | `dsh-working-directory/src/index.ts:141-186` |
| token meter | `dsh-token-meter/src/turn-usage.ts:81-176`；`measurement-projection.ts:61-95` |
