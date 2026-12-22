# DSH 0.3.0-rc.4 宿主侧 API 契约（AAID 迁移基线）

本仓库 `all-agents-in-dsh` 的 Host 半部分从 0.2.2-rc.5 迁移到 0.3.0-rc.4 所需的**服务、签名、事件、
配置语法**。以已安装源码为准，README 只做交叉验证。只读研究产物，未安装/构建/测试。

- 证据前缀 `PKG = /usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`；
  `dsh-agent/src/index.ts:454` 即 `PKG/dsh-agent/src/index.ts:454`。
- 仓库前缀 `REPO = /workspace/projects/github/dsh-plugins/all-agents-in-dsh/`。
- 只覆盖 Host（Node 侧）。`plugins.bundle.config`、client slot、React 组件属于客户端契约，不在本文。
- 行号对 `@deepseek-ai/dsh@0.3.0-rc.4`；`engines.dsh` 结论用 `semver` 实测，见 §10。

---

## 0. 速查：本仓库会撞上的 8 条破坏性变化

1. `@deepseek-ai/dsh-llm/brand` 子路径**已移除**（`dsh-llm` 的 `exports` 无 `./brand`）→ 根导出 / `/types` / `dsh-brand`。
2. 创建入口只剩 `ctx.agents.*`；`AgentLoop.createAgent/resume/createFromData` 私有、声明式 `agents` 配置删除（`dsh-agent-loop/src/index.ts:162-182,442`）。
3. `prepareContinuable()` → `continuable: true`；`childSessionMeta(parent, depth, preset?)` 三参（`dsh-subagent/src/types.ts:321`；`child-agent.ts:127`）。
4. 自造事件类型（`aaid/notice`）须 `ignorable: true` 或改 `plugin:` 记录，否则读取**拒绝整条日志**（`storage-contract.ts:75-78`）。
5. `Session.events` 不存在；`eventAt/snapshotEvents/ownEvents` 已弃用 → `readEvents()`（`dsh-session/src/session.ts:71-114`）。
6. `ctx.sessionData` 拥有 State Map；服务过期后 `create/open` 抛 `SESSION_DATA_SERVICE_UNAVAILABLE`（`dsh-session-data/src/data.ts:278,385`）。
7. `engines.dsh: ">=0.2.2-rc.5 <0.3.0"` 在 0.3.0-rc.4 上**判定为满足**，闸门失效（`plugin-compatibility.ts:57`；§10）。
8. `userQuestions.ask` 拒绝 subagent Agent（`DELEGATED_CALLER`），无 answerer 为 `NO_PROVIDER`（`dsh-user-questions/src/index.ts:157-170`）。

---

## 1. `ctx.agents`：创建、恢复、句柄、生命周期事件

**结论**：`ctx.agents` 是 `@deepseek-ai/dsh-agent` 的 `AgentRegistry`；创建能力由 agent-loop 通过
`setFactory()` 注入。`create/resume/createFromData` 返回 `AgentHandle = { agent, dispose }`，
`get(id)` 只给 `Agent | undefined`。`agent.id === agent.session.id`。`setup(agentCtx, agent)` 是发布前
组合窗口（可返回 `{commit()}` 在发布瞬间同步校验），抛错即回滚且不发 `agent/created`。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions, AgentSetup, CreateAgentOptions,
  ResumeAgentOptions, CreateAgentFromDataOptions } from '@deepseek-ai/dsh-agent'

export interface AgentHandle { agent: Agent; dispose(): Promise<void> }              // :193
export type AgentSetup = (agentCtx: Context, agent: Agent)
  => AgentSetupCommit | Promise<AgentSetupCommit | void> | void                       // :55-58
export interface CreateAgentOptions {                                                // :67
  readonly sessionId: SessionId                                                       // :69
  readonly meta?: { cwd?: string; parentSession?: SessionId; isSeeded?: boolean       // :81
    origin?: SessionOrigin; delegationDepth?: number; agentPreset?: string }
  readonly inheritedEventCount?: SessionLogOffset; readonly seed?: readonly SessionEvent[] // :90,97
  readonly parentSource?: { sessionId: SessionId; endSeq: SessionLogOffset }          // :103
  readonly agentOptions?: AgentOptions; readonly signal?: AbortSignal                 // :110,112
  readonly setup?: AgentSetup }                                                       // :132
create(options): Promise<AgentHandle>                                                 // :454
resume({ resumeSessionId, agentOptions?, setup? }): Promise<AgentHandle>              // :473
createFromData(data: SessionData, options): Promise<AgentHandle>                      // :489
get(id): Agent | undefined; list(): Agent[]                                          // :648,656
setFactory(f); register(agent); enter(agent); announce(agent, source, signal?)       // :421,523,542,619
interface AgentOptions { provider?; model?; reasoningEffort?; maxTokens? }            // runtime-types.ts:32
type SessionStartSource = 'startup' | 'resume' | 'clear' | 'compact'                 // :152

interface Agent {                                                                   // runtime-types.ts:190-272
  readonly id: SessionId; readonly session: Session; readonly ctx: Context
  readonly options: AgentOptions; readonly model: Model        // current()/select(selection)
  readonly inbox: Inbox                                        // nextTurn/nextStep/append/prepend/clear
  readonly status: AgentStatus                                 // 'idle'|'running'（:136，成员 :201）
  cancel(cause, options?: { keepInbox?: boolean }): void; whenIdle(): Promise<void>
  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>
  send(message: UserMessage, target: 'next-turn'|'next-step', wakeup: boolean): void
  followup(message): void; steer(message): void; inject(message): void   // 唤醒 / 插话 / 只排队
}
```

```ts
const handle = await ctx.agents.create({
  sessionId: childId,
  meta: { cwd: parent.session.header.cwd, parentSession: parent.id, origin: 'subagent', delegationDepth: 1 },
  agentOptions: { provider: 'aaid', model: 'codex' },
  setup: async (childCtx, child) => { /* scoped 注册；尚未发布 */ },
})
ctx.effect(() => handle.dispose)
const resumed = await ctx.agents.resume({ resumeSessionId: id, agentOptions })  // 无 persistence 抛 :557
const agent = await ctx.agentLoop.create(id, { provider, model }, { cwd })      // 旧式一行，内部即 create :442
```

生命周期事件（`ctx.on(name, cb)`，多数带 `this: Scoped<Agent>`；`dsh-agent/src/runtime-types.ts`）：
`agent/created`:291（serial，`{agent, source: SessionStartSource, signal?}`）、`agent/disposed`:300、
`agent/status`:310、`agent/inbox/{inserted,claimed,discarded}`:318,329,337、
`agent/pre-step`:351（waterfall，`{agent,messages,turn,step,signal,modelSelection}` →
`PreStepDecision = {kind:'reject'}|{kind:'enter'; messages; startsRequestSeries?}` :139-146）、
`agent/request`:374（waterfall，**已弃用**）、`agent/request-error`:390、`agent/assistant-stream`:400、
`agent/turn-stopping`:418（serial）、`agent/error`:430。

**迁移影响**
- 删 `ctx.agentLoop.createAgent/resume(ownerCtx,…)/createFromData`、`CONFIGURED_AGENT_IDENTITIES_KEY`
  与 `agent-loop` 的声明式 `agents` 配置（guide `v0.2.3-alpha.4/agent-creation-registry`）。
- 建会话时写 `meta.agentPreset`：不写则 Web 首轮补记默认预设，headless 单次运行随后拒绝接管
  （guide `unrecorded-session-preset`）。
- seed 必须四件套齐全：`seed` + `inheritedEventCount` + `parentSource` + `meta.isSeeded`。
- 不要再监听 `agent/request`；换模型用 `agent.model.select()`，输出上限用 `agentOptions.maxTokens`。

---

## 2. `ctx.sessionData` 与 Session 事件日志

**结论**：`ctx.sessionData` 是抽象 `SessionDataService`，同时是 **State Map** 所有者
（`register({key,init,apply,stateVersion?,stateSchema?})`）。`SessionData`/`ReadonlySessionData` 绑定
创建它的服务实例；服务卸载或 `fiber.restart()` 后 `create` 与 provider 的 `open` 在触碰存储前以
`SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝（guide `session-data-service-binding`）。`Session` 没有
`events` 成员：同步读已弃用，新代码用 `readEvents()` / `surface` / state+projection。

```ts
import { SessionDataService, SESSION_DATA_SERVICE_UNAVAILABLE } from '@deepseek-ai/dsh-session-data'
import type { SessionData, ReadonlySessionData } from '@deepseek-ai/dsh-session-data'

abstract class SessionDataService extends Service {                                     // data.ts:385
  register<K,S>(r): SessionStateRegistrationResult<S>                                    // :412
  getState(data, key); getStates(data, keys?)                        // :482,492  State Map
  create(header, options?): Promise<SessionData>                                        // :524
  create(id, meta?, options?): Promise<SessionData>                                      // :534
  abstract open(id, { mode: 'write' | 'read'; signal? }): Promise<SessionData>            // :584,594
}
interface ReadonlySessionData { readonly header; readonly inheritedEventCount              // :160
  readonly seq: SessionLogOffset; readonly isEmpty: boolean
  readEvents(from?, to?): Promise<readonly SessionEvent[]>
  getState(key): SessionStateEntry<unknown> | undefined
  fork(childId, { at: SessionSeq; meta?: SessionForkMeta }): Promise<SessionData> }        // :229
interface SessionData extends ReadonlySessionData { append(events: readonly SessionEvent[]): void
  flush(): Promise<void>; close(): Promise<void>; readonlyView(): ReadonlySessionData }    // :233

interface Session {                                              // dsh-session/src/session.ts:31
  readonly surface; readonly header; readonly id; readonly seq; readonly firstLiveSeq
  readonly currentBatchPublication: SessionEvent | undefined                             // :120
  eventAt(seq) / snapshotEvents(from?,to?) / ownEvents()           // @deprecated :71-107
  readEvents(from?, to?): Promise<readonly SessionEvent[]>                                // :92
  append(inputs: readonly SessionEventInput[]): readonly SessionEvent[]                   // :122
  append<T>(type: T, data: SessionEventMap[T],
    ...opts: T extends SurfaceEventType ? [SurfaceIntent<T>] : []): SessionEvent<T>        // :175
  requestHeader(); requestContext(); toolHistory(); deriveMessages(); deriveEventMessage(e) // :189-231
  readonlyView(): ReadonlySessionData     // 由 dsh-session-data 合并：augment-session.ts:11
}
interface SessionStore {                                        // dsh-session/src/store.ts:16
  enter(session): () => void; announce(session): void; flush(session): Promise<boolean>   // :49,60,75
  get(id: SessionId): Session | undefined; list(): Session[]                              // :82,88
}
```

事件信封（`dsh-session/src/types.ts:499-519`；`SurfaceIntent` :470-480）：

```ts
type SessionEvent<T> = { type: T; seq: SessionSeq; time: number; data: SessionEventMap[T]
  ignorable?: true } & (T extends SurfaceEventType ? SurfaceIntent<T> : { surfaceOp?: never })
// SurfaceOp = 'append' | { op:'replace'; startSeq: SessionSeq; endSeq: SessionSeq }        // :462
```

| type | payload 要点 | 谁写 | 证据 |
|---|---|---|---|
| `turn/start` / `step/start` / `step/end` | `{turn}` / `{turn,step}` | loop | types.ts:289,300,302 |
| `turn/end` | `{turn, reason: TurnEndReason}`，reason 是判别对象：`{kind:'completed'\|'blocked'\|'max-tokens'\|'interrupted'\|'forked'}`、`{kind:'aborted',reason}`、`{kind:'error',error}` | loop | :298 / :201-233 |
| `user/message` / `developer/message` / `system/message` | `UserMessage` / `{turn,step,message,headerSeq?}` / `{turn,step,message}`（均 surface，`user/message` 是插件可写入口） | loop / 插件 | :310 / :312 / :330 |
| `assistant/message` / `assistant/attempt` | `{turn,step,message,stream: AssistantStreamRecord[],usage?,interrupted?}`（禁 `sourceEventSeqs`）/ `{turn,step,stream}`（log-only） | loop | :341 / :355 |
| `tool/call` / `tool/result` | `{turn,step,callId,name,arguments}`（原始 JSON 串）/ `{turn,step,message: ToolResultMessage,error?,meta?}` | tools 管线 | :361,375；`dsh-tools/src/batch.ts:247,256` |
| `request/header` / `request/context` | `{header,reason,startsSeries?}` / `RequestContext` | loop | :390 / :402 |
| `session/end-seed` / `agent/inbox/spliced` / `model/selection` | `{inherited?: true}`（仅构造器）/ `{target,start,removedCount?,inserted,outcome?}` / `ModelSelection` | Session 构造 / loop | :427；dsh-agent/src/types.ts:110,121 |
| `todo/write` | `{todos:{content,status}[]}`（整表快照，last-wins） | 工具/插件 | dsh-tool-todo/src/types.ts:33 |
| `compaction/{start,summary,end,prune}` | `{compactionId,sourceCommandId?,turn:number\|null}` / 摘要+shadow 价格 / `{…,error?}` / shadow 价格 | compaction | dsh-compaction/src/types.ts:24,34,72,82 |
| `subagent/descriptor` / `subagent/catalog` | `SubagentDescriptorData`（v3）/ `SubagentCatalogEvent`（v3 必须 `name`） | 管理器 / 父会话 | dsh-subagent/src/descriptor.ts:38-42,48；catalog.ts:30-45,52 |

```ts
import { createUserMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
// ① notice / 用户消息（surface 事件必须带 surfaceOp；source 声明见 ③）
const notice = createUserMessage({ content: [{ type: 'text', text: 'Codex 已连接。' }],
  source: { kind: 'aaid', form: 'notice', summary: 'Codex 已连接。' } })
agent.session.append('user/message', notice, { surfaceOp: 'append' })   // 或 agent.inject(notice)
// ② 工具调用 + 结果（pair）
agent.session.append('tool/call', { turn: 1, step: 1, callId, name: 'codex_exec', arguments: '{}' })
agent.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
  content: [{ type: 'text', text: 'ok' }], toolCallId: ToolCallId('call-1'),
  source: { kind: 'aaid-tool' } }) }, { surfaceOp: 'append' })
// ③ notice 的官方范式（plan-mode）：declare module '@deepseek-ai/dsh-llm' {
//      interface MessageSourceMap { aaid: { kind: 'aaid' } & ContextFormed } }
// dsh-plan-mode/src/index.ts:44-48 声明；:522-529 构造；:501 agent.inject(...)
```

- `agent-message` **不是事件类型**：`MessageSourceMap` 的 kind `{kind:'agent-message', form:'relay',
  senderSessionId}`（`dsh-subagent/src/continuation-messages.ts:14-18,43`），由
  `createAgentMessage(sender, senderName, content)` 生成后仍以 `user/message` 落库（`:64-79`）。
- 自造事件：`SessionEventMap` 可 merge，但读取只认 `KNOWN_SESSION_EVENT_TYPES`
  （`dsh-session/src/known-event-types.ts:22-88`）∪ `ignorable: true`（`storage-contract.ts:75-78`）。
  唯一产生 `ignorable` 的入口是 `appendPluginRecord(session, 'plugin:<scope>/<id>', data)`，类型须先在
  `PluginRecordMap` 声明（`dsh-session-store/src/index.ts:156-171`；`types.ts:529,537`），读回 `pluginRecordOf`。

**迁移影响**
- 读日志改 `readEvents()`；派生数据优先 `ctx.sessionData.register({key,init,apply})`（`evaluateState`
  已删除）。
- `aaid/notice` 二选一：改 `plugin:` 记录（需 `PluginRecordMap` 声明），或改
  `user/message` + `form:'notice'`（模型可见）。裸写未知类型会让旧日志整条拒绝。
- `native-events.ts` 复制的 `todo/write`、`subagent/catalog` 属于已知类型，但 v3 catalog 是 strict
  schema（多余键/缺 `name` 直接抛），见 `catalog.ts:80-81`。
- 事件写入没有写入者鉴权；`turn/*`、`step/*`、`assistant/*`、`request/*` 仍由 loop 独占（`agent.ts`
  `:324,348,364,375,410,443,449,453,458,487,505,528,558,659,682,704`；inbox 拼接 `inbox.ts:309`）。

---

## 3. `ctx.subagents`：provider、continuable、外部子会话映射

**结论**：`SubagentRuntime` 是命名 provider 注册表 + 受管理 activation。两种形态：① `continuable: true`
（**不实现 `start`**，管理器建 DSH 子 Agent、投递任务、恢复、销毁）；② 外部执行
（`start(request) => SubagentRun`，只登记 `subagent/catalog` `mode:'external'`，**没有 DSH 子 Session**）。
`inheritsParentContext: true` 时管理器把父级已完成轮次 fork 给子级（截到一个 `turn/end`），子 header
带 `isSeeded: true`。`childSessionMeta(parent, childDepth, selectedPreset?)` 是**三参**（无 isSeeded）。

```ts
import type { SubagentProvider, SubagentRun, SubagentActivation,
  SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'

interface SubagentProvider {                                     // types.ts:294
  readonly name: string                                          // :296 唯一注册名
  readonly capabilities: { readonly agentOptions: boolean; readonly agentPreset: boolean
    readonly outputSchema: boolean; readonly depthLimit: boolean }        // :140-146
  readonly inheritsParentContext: boolean                        // :305
  readonly agentRouteDefaults?: { readonly provider: string; readonly model: string } // :312
  readonly continuable?: true                                    // :321 只声明它，不实现 start
  start?(request: ResolvedSubagentStartRequest): Promise<SubagentRun>      // :331
}
interface SubagentRun { readonly id: SessionId; readonly result: Promise<SubagentResult>; dispose(): Promise<void> } // :268
interface SubagentActivation { readonly childId; readonly name; readonly messageId?
  readonly result: Promise<SubagentResult>; dispose(): Promise<void> }     // :57
interface SubagentActivationSpec extends Omit<SubagentStartRequest,'label'|'signal'> {
  readonly provider: string; readonly label: string; readonly name?: string
  readonly childId?: SessionId         // 预留 id 仅 continuable 可用
  readonly signal: AbortSignal; readonly delivery: 'parent' | 'caller' }   // :37

registerProvider(provider: SubagentProvider): () => void          // index.ts:600（两者皆无 → UNSUPPORTED_CAPABILITY）
getProvider(name: string): SubagentProvider | undefined           // :626
startActivation(spec: SubagentActivationSpec & { childId: SessionId }):
  Promise<SubagentActivation & { messageId: MessageId }>          // :260
startActivation(spec: SubagentActivationSpec): Promise<SubagentActivation>  // :267 / 实现 :275
```

```ts
export const provider: SubagentProvider = {
  name: 'aaid',                                    // 外部执行形态：没有 continuable，必须实现 start
  capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
  inheritsParentContext: false,
  async start(request) {   // { cwd, prompt: ContentBlock[], parent: Agent, signal, label?, agentOptions? }
    return { id: runId as SessionId, result: runResultPromise, dispose: async () => { /* 取消 run */ } } },
}
ctx.effect(() => ctx.subagents.registerProvider(provider), 'aaid: subagent provider')
```

把外部子代理映射成**真实 DSH 子会话**：照抄管理器自己的写法（`manager.ts:1013-1065`）。

```ts
const handle = await ctx.agents.create({
  sessionId: childId,
  meta: { ...childSessionMeta(parent, childDepth), isSeeded: true },   // child-agent.ts:127-145
  seed: parentEvents.slice(0, inheritedEventCount),                    // 截到最后一个 turn/end 之后
  inheritedEventCount,
  parentSource: { sessionId: parent.id, endSeq: inheritedEventCount },
  agentOptions: { provider: 'aaid', model: 'codex' },
  setup: async (_ctx, child) => {
    child.session.append('subagent/descriptor', { version: 3, mode: 'continuable',
      provider: 'aaid', label: 'Codex review' })                       // descriptor.ts:48
    child.session.append('model/selection', { provider: 'aaid', model: 'codex' })
  },
})
parent.session.append('subagent/catalog', { version: 3, childId, childCreatedAt: Date.now(),
  mode: 'continuable', label: 'Codex review', name: 'codex-1' })       // establishCatalogChild 未导出
```

不继承历史就不给 `seed/inheritedEventCount/parentSource`（`isSeeded` 省略）。继承等价于
`forkAsOf = parent.session.seq` → `readEvents(0, forkAsOf)` → `inheritedEventCount = forkAt + 1`
（`manager.ts:376,405,1013-1020`）；管理器还要求 `ctx.agents.get(parent.id) === parent`（`index.ts:288`，`UNAUTHORIZED`）。

**迁移影响**
- 删 `prepareContinuable()`/`ContinuableCreateSpec`；“可继续”只写 `readonly continuable = true`。
- `childSessionMeta` 调用去掉第三个 `isSeeded` 实参。
- 手工镜像要自己补 `subagent/descriptor` 与 v3 `name`；`establishCatalogChild`/
  `establishExternalCatalogChild`（`catalog.ts:149,164`）**未从包根导出**，只能手写 append。
- 本地子代理要求 `workingDirectory`（`manager.ts:1034`，`WORKING_DIRECTORY_UNAVAILABLE`）；`subagents`
  自身 inject `['workingDirectory','sessionProjections']`（`index.ts:202`）。

---

## 4. `ctx.userQuestions.ask()`

**结论**：唯一问答入口；`agent` 必填且必须是 **registry 里的精确实例**，`origin === 'subagent'` 直接
`DELEGATED_CALLER`；没有客户端接单则 `NO_PROVIDER`。`intent` 只改变**呈现**，答案编码不变。原生
approval 卡（Remember / subject）属于另一 seam：`ctx.approval` + 客户端 factory slot。

```ts
import type { AskUserQuestionItem, AskUserQuestionIntent, AskUserQuestionAnswer }
  from '@deepseek-ai/dsh-user-questions'

export type AskUserQuestionRequest = {                           // index.ts:44
  questions: AskUserQuestionItem[]; agent?: Agent; signal?: AbortSignal
} & ({ wait?: { callId: ToolCallId; timed?: boolean }; timeoutMs?: never }
   | { wait?: never; timeoutMs: number })

ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer>          // :361
askTimed(request, callId, timeoutMs): Promise<AskUserQuestionAnswer | { pending: true; callId }>  // :307
holdTimeout(agent, id: QuestionTimeoutId): boolean                            // :289
answer(agent, callId: ToolCallId, answer: AskUserQuestionAnswer): boolean     // :208

interface AskUserQuestionItem { id: string; question: string; detail?: string   // types.ts:56
  header?: string; options?: { label: string; description?: string }[]
  multiSelect?: boolean; intent?: AskUserQuestionIntent }
interface AskUserQuestionAnswer { answers: { id: string; selected: string[]; custom?: string }[] } // :84

type AskUserQuestionIntent =                                     // types.ts:25
  | { kind: 'plan-review'; approve: string; callId?: ToolCallId }
  | { kind: 'approval'; approve: string; reject: string
      remember?: { approve: string; reject: string }
      subject?: { name: string; icon?: string }
      display?: { question: Record<string,string>; detail?: Record<string,string>
                  approve?: Record<string,string> } }
```

`ask` 对 `approval` 的硬校验（`index.ts:371-412`）：单问题、非 `multiSelect`、不得带 `wait`、
`approve/reject/remember` 都必须出现在 `options[].label` 且去重数量等于 `options.length`、`detail` 必填；
违反 → `BAD_INTENT`。

```ts
const answer = await ctx.userQuestions.ask({
  agent, signal: turnSignal,
  questions: [{ id: 'perm-1', header: 'Codex 请求写入',
    question: '允许 Codex 修改 src/host/aaid-service.ts 吗？', detail: '写入 1 个文件，+42/-8 行。',
    options: [{ label: '允许' }, { label: '拒绝' }, { label: '总是允许' }, { label: '总是拒绝' }],
    intent: { kind: 'approval', approve: '允许', reject: '拒绝',
      remember: { approve: '总是允许', reject: '总是拒绝' }, subject: { name: 'Codex' } } }],
})
const allowed = answer.answers[0]?.selected.some(v => v === '允许' || v === '总是允许')
```

错误码：`EMPTY_QUESTIONS`、`BAD_INTENT`、`BAD_TIMEOUT`、`ASK_ABORTED`、`ASK_TIMED_OUT`、`NO_PROVIDER`、
`CALLER_NOT_LIVE`、`DELEGATED_CALLER`、`PROVIDER_ERROR`（`index.ts:157-170,361-457`）。

approval 卡片：slot `conversation.approval.card`（`scope:'session'`）+ `ApprovalCardInput
{requestKey,title,description?,warning?,subject?,callId?,allowLabel?,canAnswer,onAllow,onReject,
remember?,rejectCountdown?}`（`PKG/dsh-client-ui-approval/src/client/contract/slots.ts:35-42,207-238`；
`remember` :229，`subject` :215，文案 `src/client/locales.ts:12-13`）。宿主侧是 `ctx.approval`
（`dsh-user-approval/src/index.ts:178`，`request()` :243，`approval/asked` :253）。客户端只对
`plan-review` 有专门面板（`dsh-client-ui-user-questions/src/client/QuestionComposer.tsx:240`）。

**迁移影响**
- 拿不到 live Agent 时不要重试 ask，直接按拒绝回 daemon（本仓库 `interaction-bridge.ts:140` 已如此）。
- 要复用原生 approval 卡（remember/subject）必须走 `ctx.approval.request()`；`userQuestions.ask` 的
  `approval` intent 只保证动作/记住语义。
- **不要**给 `approval` intent 加 `wait`/`timeout`：那会让共享 viewer 能替用户批准
  （`dsh-user-questions/src/index.ts:190-196`）。

---

## 5. `ctx.credentials`

**结论**：两套键空间——`CredentialRef`（环境变量名）与 `CredentialKey`（`<scope>/<id>`，scope 是拥有
记录的插件注册名）。引用可 `resolve/describe/set/unset`；记录可 `readRecord/describeRecord/
listRecords/modifyRecord/deleteRecord`，**写记录只有 `modifyRecord`**（读-改-写同锁，token 轮换）。
本地实现 `dsh-credentials-local` 写 `$DSH_HOME/.credentials.yaml`（0600）。

```ts
import { credentialKey, credentialRef, parseCredentialKey, resolveCredentialRef }
  from '@deepseek-ai/dsh-credentials'
import type { CredentialKey, CredentialRef, CredentialRecord } from '@deepseek-ai/dsh-credentials'

credentialKey(scope, id): CredentialKey        // index.ts:70，两段都须 /^[a-z][a-z0-9-]*$/
credentialRef(value): CredentialRef            // :34，须 /^[A-Za-z_][A-Za-z0-9_]*$/
parseCredentialKey(value): CredentialKey       // :86 读盘用
resolveCredentialRef(ctx, ref): Promise<string | undefined>   // :168（无服务回落 launchEnvironment）

abstract class CredentialProvider extends Service {           // :205（Service 名 'credentials' :207）
  resolve(ref): Promise<ResolvedCredential | undefined>        // :218
  describe(ref): Promise<CredentialInfo>                       // :226
  set(ref, value: string): Promise<void>; unset(ref): Promise<void>   // :235,243
  readRecord(key): Promise<CredentialRecord | undefined>       // :251
  describeRecord(key): Promise<CredentialRecordInfo>           // :258
  listRecords(): Promise<readonly CredentialRecordEntry[]>     // :268
  modifyRecord(key, mutate: (cur: CredentialRecord | undefined)
    => Promise<CredentialRecord | undefined>): Promise<CredentialRecord | undefined>  // :281
  deleteRecord(key): Promise<void>                             // :290
}
type CredentialRecord = ApiKeyRecord | GrantRecord             // types.ts:69
// ApiKeyRecord {kind:'api-key'; key?; env?} :47   GrantRecord {kind:'grant'; payload} :58
// CredentialKey = Branded<'CredentialKey'> :29    事件 credentials/{reference,record}-updated :88,100
```

```ts
const key = credentialKey('all-agents-in-dsh', 'paseo')        // 'all-agents-in-dsh/paseo'
await ctx.credentials.modifyRecord(key, async current => ({ kind: 'grant',
  payload: { token: rotate(current), expiresAt: Date.now() + 3_600_000 } }))
const stored = await ctx.credentials.readRecord(key)           // grant.payload 原样，不解释
const token = await ctx.credentials.resolve(credentialRef('AAID_PASEO_TOKEN'))
```

本地文件（本机 `/root/.dsh/.credentials.yaml` 存在，0600，3.5 KiB）：`version: 1` + `refs:`（env 名→明文）
+ `records:`（`<scope>/<id>` → `{kind,payload}`）；无 `version` 的旧扁平布局直接报错
（`dsh-credentials-local/src/index.ts:61,90,172-174,211-228`）。本机 `records:` 键：
`client-connection/browser-session`、`client-remote-connection/browser-session`、`llm-pi-ai/openai-codex`、
`deepseek-account-platform/{default,device}`。离线排查可读文件，运行时要走 `ctx.credentials`。

**迁移影响**
- AAID 的 Paseo token 放 `records`（可轮换），不要放 `refs`（只能整值覆盖）。
- `scope` 必须是插件注册名，写错就是孤儿记录（`listRecords()` 能看到，但没 owner 解释 payload）。
- 不要缓存 `resolve()` 结果；每次操作解析一次。

---

## 6. `ctx.configEditor`

**结论**：把插件配置写进当前 profile 的 patch（或被 home patch 覆盖时写 home patch），再走 Loader
reconcile；写入前用运行中 fiber 的 `Config` 校验。`entry` 来自 Loader（`ctx.fiber.entry`）。被更高层
覆盖时抛固定文案。volatile 字段是稳定引用，Loader 可原地提交而不重启插件。

```ts
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'

class ConfigEditor extends Service {                            // dsh-config-editor/src/index.ts:55-58
  get documentPath(): string                                     // :72
  entries(): Entry[]                                             // :80
  configuration(): Array<{ entry: Entry; inherited: Record<string, unknown>
    override: Record<string, unknown>; inserted: boolean }>       // :91
  edit(entry: Entry, change: (current: Record<string, unknown>,
    inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>   // :135
  editRow(entry: Entry, change: …): Promise<void>                // :150 允许 disabled/failed 行
  insert(row: { id: string; name: string; config: Record<string, unknown> }): Promise<void>  // :163
  remove(entry: Entry): Promise<void>                            // :185 只删本 profile patch insert 的行
}

interface EntryOptions { id: string; name: string; config?: any; group?; disabled?; inject? }
// cordis-plugin-loader/src/config/entry.ts:10-23；Entry.options/fiber/parent/subtree :43-54
// ctx.fiber.entry 由 loader 声明：cordis-plugin-loader/src/index.ts:53
```

```ts
const entry = ctx.fiber.entry                                   // 当前插件行
if (entry !== undefined) {
  ctx.effect(() => {
    const off = settings.onChange(async next => {
      await ctx.configEditor.edit(entry, (current, inherited) => ({ ...current,
        daemonUrl: next.daemonUrl, enabledAgents: next.enabledAgents }))   // volatile：不重启生效
    })
    return () => off()
  }, 'aaid: settings -> configEditor')
}
```

- 运行中插件先 `fiber.resolveConfig(next)`（`dsh-config-editor/src/index.ts:233`；`cordis/src/fiber.ts:698`），
  schema 拒绝抛 `ValidationError`（`cordis/src/fiber.ts:80-92`）。
- 关闭/失败行由 `editRow` 存下，下次启动再校验（`:141-150`）。
- 被覆盖：`Configuration for "<id>" is overridden by a home patch or command-line overlay`
  （`overridden()` `:384-386`；写前 `:225,228`，写后复核 `:344`）。
- 写后 reconcile 失败会回滚文件并重载旧 patch（`:346-360`）。
- volatile：`Volatile<T>` 稳定引用 + 冻结快照（`cosmokit/src/volatile.ts:9-12,39-49`），`deepEqual` 视两个
  volatile 引用相等（`cosmokit/src/types.ts:131`），加载器派发 `loader/volatile-update`
  （`cordis-plugin-loader/src/index.ts:34`），schema 侧 `z.xxx().volatile()`
  （`schemastery/src/index.ts:245-249,480`）。值里不能有函数/类实例/环（`volatile.ts:20-36`）。

**迁移影响**
- `enabledAgents`/`daemonUrl` 保持 volatile；需要重载才生效的字段（provider 名等）不要标 volatile。
- `change` 收到“当前行原始 config + 继承层”，返回**完整新 config**；等于继承值时删除覆盖项（`:243-249`）。
- 要新增一行用 `insert()`，不要手写 patch 文件再触发重载。

---

## 7. `webServer` + `connection`

**结论**：`ctx.webServer` 只做 named route 注册 + 鉴权 + 派发（不服务静态文件），`register(route)` 返回
disposer，`(kind,path)` 重复抛错。匹配顺序：**exact 表 → 最长前缀 → fallback**。`/api` 是 prefix 路由，
所以任意路径上的 exact 路由优先命中。`auth: 'anonymous'|'required'|'deny'`，缺省 `required`；鉴权由
`webserver/authorize`(bail) 决定。插件 HTTP 面优先用 `ctx.connection`。

```ts
import type { WebRoute, WebResourceRoute, WebAuthPolicy, WebAuthenticationRule }
  from '@deepseek-ai/dsh-host-webserver'                     // 服务在 index.ts:473
import type { ConnectionFetchRoute, ConnectionRpcHandler, HostConnectionHandle }
  from '@deepseek-ai/dsh-client-connection'

type WebAuthPolicy = 'anonymous' | 'required' | 'deny'            // index.ts:98
type WebAuthenticationRule = WebAuthPolicy | ((req: WebAuthRequest) => WebAuthPolicy)  // :104
type WebRouteKind = 'exact' | 'prefix'                             // :113
interface WebRoute { kind: WebRouteKind; path: string              // :116 绝对路径，无尾斜杠
  handler(req: IncomingMessage, res: ServerResponse, peer?: PeerScope): void | Promise<void>
  auth?: WebAuthenticationRule }                                   // :125 缺省 required
interface WebResourceRoute { kind; path; resource: (req: Request, peer?) => Promise<Response>; auth? } // :135
register(route: WebRoute | WebResourceRoute): () => void             // :520
registerUpgrade(route); registerFallback(fb); readResource(request, peer)  // :535,552,576
getOrigin(): string                                                 // :499

interface ConnectionFetchRoute { path: string                       // rpc.ts:146  '/api' 之下
  methods: readonly ('GET'|'HEAD'|'POST')[]; requestBody: 'buffered' | 'streaming'
  fetch(request: Request): Promise<Response> }                      // 非 owner Peer → 403
interface HostConnectionRpc {                                       // :176
  handle(channel: string, handler: ConnectionRpcHandler): () => Promise<void>
  intercept(channel: '/api', matches: (endpoint: string) => boolean, handler): () => Promise<void> }
interface HostConnectionHandle { rpc: HostConnectionRpc             // :203
  fetch: { register(route: ConnectionFetchRoute): () => Promise<void> }    // :166
  readonly browserPeer: PeerScope; readonly allowsRemoteAuthorities: boolean
  createSharedFetchHandler(channel: '/api'); admit(request); createPeer(options): PeerScope }
```

```ts
// A. 走 Connection：自动获得 /api 挂载 + 鉴权 + Peer（推荐）
ctx.effect(() => ctx.connection.rpc.handle('/aaid', async (endpoint, payload, signal, peer) =>
  endpoint === 'status' ? { ok: true, value: { connected: true } }
    : { ok: false, error: { code: 'aaid/unknown', message: endpoint, details: {} } }), 'aaid: rpc')

// SSE：fetch 路由
ctx.effect(() => ctx.connection.fetch.register({ path: '/aaid/events', methods: ['GET'],
  requestBody: 'buffered',
  fetch: async req => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) }), 'aaid: sse')

// B. 直接挂 webServer：保持缺省 auth（'required'）即可让已登录浏览器通过
ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/aaid/health',
  handler: (req, res, peer) => { res.writeHead(200); res.end(JSON.stringify({ peer: peer?.id })) } }),
  'aaid: health')
```

为什么 exact 路由绕开 `/api` prefix waterfall：① `client-connection` 把 API 挂成
`{kind:'prefix', path:'/api', auth:'required'}`，其 handler 内才
`waterfall('connection/request', …)`（`dsh-client-connection/src/index.ts:124-134`；`API_PATH='/api'`
`src/api-path.ts:7`）；② `match()` 先查 exact、命中即返回，前缀只在未命中时按最长前缀挑选
（`dsh-host-webserver/src/index.ts:797-807`，关键 `:799-800`）。于是 exact `/aaid/health` 与
exact `/api/x` 都直接进你的 handler。

cookie 会话满足 `auth:'required'` 的链路：`authentication-token` 行
（`PKG/dsh-web-app/cordis.patch.yml:275`）→ `ctx.connection.authentication.register({authenticate})`
（`dsh-host-authentication-token/src/index.ts:76-88`，读 `dsh-auth-<sha256(authority)>` cookie，
`src/browser-auth.ts:22-24,189-190`）→ `webserver/authorize` 监听器先做 Host/Origin 信任检查
（`dsh-client-connection/src/rpc-host.ts:87-98`）→ `authorize()` 在 `required` 下要求
`admission.peer !== undefined`（`dsh-host-webserver/src/index.ts:784-795`）。`anonymous` 跳过认证但
`peer` 为 undefined，`deny` 恒 403。

**迁移影响**
- 本仓库现有 `rpc.handle` + `fetch` 组合正确；不要再自建 `/api` 路由，也不必关心前缀 waterfall。
- exact 路由别写 `auth:'anonymous'`；`trustedHosts`/loopback 判定由 Connection 统一执行
  （`allowsRemoteAuthorities`），插件不要复制。
- `fetch` 路由只服务 owner Peer，共享给 viewer 的场景必须另做鉴权。

---

## 8. `ctx.llm`：适配器与 brand

**结论**：适配器接缝结构未变：`class X extends LlmAdapter` + `ctx.llm.registerAdapter([provider], adapter)`
→ `AdapterRegistrationHandle`（可 `replace()` 原子换路由）。provider 名非空且全局唯一，`providerInfo()
.id` 必须等于 provider 名、`name` 非空，首次注册至少一个 provider。`@deepseek-ai/dsh-llm/brand` 子路径
**已不存在**。0.2.2 之后新增契约：每个 provider HTTP 请求要带 `attributionHeaders()`；辅助调用需声明
`LlmRequestPurposeMap`（guide `v0.2.2-alpha.2/llm-request-purpose-declarations`）。

```ts
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { AdapterRegistrationHandle, GenerateOptions, StreamChunk, LlmProviderInfo,
  LlmModelInfo, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'

abstract class LlmAdapter {                                       // index.ts:190
  providerInfo(provider): LlmProviderInfo                          // :196
  providerRetryPolicy(provider): ResolvedRetryPolicy | undefined   // :205
  imageRequestPricing(provider, model): LlmImageRequestPricing | undefined  // :218
  imageRequestTarget(provider, model, image): ImageRequestTarget   // :230
  listModels(provider): Promise<readonly LlmModelInfo[]>           // :242
  resolveModel(provider, model, signal?): Promise<LlmResolvedModelInfo>  // :256
  prepareCall(provider, model, signal?): Promise<PreparedAdapterCall>    // :264
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>  // :281
}
registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle  // :383
```

`LlmResolvedModelInfo`（`types.ts:454-465`）= `LlmModelInfo`（`provider/id/name/description?/
inputModalities?/badge?`，`:369-385`）+ `context?: {contextWindow}`、`defaultMaxTokens?`、`reasoning?`、
`systemPromptUpdate?`、`toolUpdate?`。`GenerateOptions`（`:564+`）字段与 0.2.x 相同
（`provider/model/messages/system?/tools?/toolHistory?/temperature?/maxTokens?/stop?/signal?/sessionId?/purpose?`）。

```ts
// ✅ 0.3.0-rc.4
import { ToolCallId, MessageId } from '@deepseek-ai/dsh-llm'           // 值：根导出 index.ts:45
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'            // 类型：types.ts:608
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'      // 自定义 brand
// ❌ 已删除：import type { ToolCallId } from '@deepseek-ai/dsh-llm/brand'

class AaidAdapter extends LlmAdapter {
  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'AAID internal' } }
  override listModels(): Promise<readonly []> { return Promise.resolve([]) }    // 空目录不进选择器
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: 'AAID internal',
      inputModalities: ['text', 'image'], context: { contextWindow: 200_000 }, defaultMaxTokens: 64 })
  }
  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    throw new Error('AAID never dispatches a real model request')              // 只满足预检
  }
}
ctx.effect(() => ctx.llm.registerAdapter(['aaid'], new AaidAdapter()))
```

**迁移影响**
- 改掉 2 处 `@deepseek-ai/dsh-llm/brand` 导入（`tsc` 与运行时解析都会失败）。
- 新 provider 名别撞 DSH 既有路由；重复注册 `DUPLICATE_ADAPTER`，且 all-or-nothing。
- 走 HTTP 的 adapter 补 `attributionHeaders()`（`dsh-llm/src/attribution.ts:86`；
  `dsh-llm/src/index.ts:186-188`）。silent adapter 不发请求，但 `resolveModel` 必须给非空 `name` 与正
  整数 `contextWindow`。

---

## 9. 服务注入：谁提供什么，怎么写 inject

| 服务 | 提供包（`super(ctx,'name')` 所在） | 证据 |
|---|---|---|
| `agents` | `@deepseek-ai/dsh-agent` | `dsh-agent/src/index.ts:304` |
| `agentLoop` | `@deepseek-ai/dsh-agent-loop` | `dsh-agent-loop/src/index.ts:203` |
| `sessions` | `@deepseek-ai/dsh-session-store` | `dsh-session-store/src/index.ts:627` |
| `sessionData` | `@deepseek-ai/dsh-session-data`（抽象） | `dsh-session-data/src/data.ts:391` |
| `sessionProjections` | `@deepseek-ai/dsh-session-projection` | `dsh-session-projection/src/index.ts:331` |
| `subagents` | `@deepseek-ai/dsh-subagent` | `dsh-subagent/src/index.ts:213` |
| `userQuestions` | `@deepseek-ai/dsh-user-questions` | `dsh-user-questions/src/index.ts:104` |
| `approval` | `@deepseek-ai/dsh-user-approval` | `dsh-user-approval/src/index.ts:178` |
| `credentials` | `@deepseek-ai/dsh-credentials`（抽象；实现 `-local`） | `dsh-credentials/src/index.ts:207` |
| `configEditor` | `@deepseek-ai/dsh-config-editor` | `dsh-config-editor/src/index.ts:58` |
| `webServer` | `@deepseek-ai/dsh-host-webserver` | `dsh-host-webserver/src/index.ts:473` |
| `connection` / `connection.authentication` | `@deepseek-ai/dsh-client-connection` | `rpc-host.ts:78` / `authentication.ts:14` |
| `agentPresets` | `@deepseek-ai/dsh-agent-preset-registry` | `dsh-agent-preset-registry/src/index.ts:68` |
| `workingDirectory` | `@deepseek-ai/dsh-working-directory` | `dsh-working-directory/src/index.ts:118` |
| `attachments` | `@deepseek-ai/dsh-attachment` | `dsh-attachment/src/index.ts:79` |
| `skills` | `@deepseek-ai/dsh-skill` | `dsh-skill/src/index.ts:395` |
| `tools` | `@deepseek-ai/dsh-tools` | `dsh-tools/src/index.ts:144` |
| `systemPrompt` | `@deepseek-ai/dsh-system-prompt` | `dsh-system-prompt/src/index.ts:516` |
| **`todo`** | **不存在服务**：`dsh-tool-todo` 是工具（`tool-todo`），状态为 `todo/write` + `todos` projection | `dsh-tool-todo/src/types.ts:33,38-45` |

```ts
// ① 插件模块级 inject：缺一即整行等待
export const inject = ['llm', 'agents', 'userQuestions', 'connection', 'credentials',
  'workingDirectory', 'attachments', 'agentPresets']          // REPO/src/index.ts:34
// ② 服务类静态注入
class AaidHostService extends Service { static inject = ['agents', 'userQuestions'] }
// ③ 可选/延迟绑定：服务出现时执行，回调内 effect 随注销释放
ctx.inject(['webServer'], webCtx => {
  webCtx.effect(() => webCtx.webServer.register(route), 'aaid: route')
})
// ④ 只探测不阻塞（headless 无 webServer 也能跑）
if (ctx.get('webServer') !== undefined) { /* 浏览器面 */ }
const agent = ctx.agents.get(id)                               // undefined = 本进程不在
```

**迁移影响**
- `sessionData` 必须在 `sessionProjections` 之前挂载（guide `session-state-map`）；自定义组合要自己保证。
- 别把 `webServer` 写进必需 inject：headless 没有它，整行会永久 pending（本仓库已刻意排除）。
- `todo` 无服务：写清单 `agent.session.append('todo/write', { todos })`，读用 projection `todos`。

---

## 10. 打包与加载（Host 侧）

**结论**：`engines.dsh` 是唯一兼容判据（存在时忽略 `peerDependencies`），semver +
`includePrerelease`。当前 `">=0.2.2-rc.5 <0.3.0"` 在 0.3.0-rc.4 上**判定为满足**，闸门失效。bundle patch
语法未变；preset 仍是插入 `@deepseek-ai/dsh-agent-preset` 行；插件 `Config` 由 Loader 用 schemastery
校验并填默认值，volatile 字段可原地更新。

```jsonc
// package.json —— 用 semver + includePrerelease 实测
"engines": { "node": ">=22.16.0", "dsh": "^0.3.0-rc.4" }
```

| range | 0.3.0-rc.4 | 0.3.0 | 0.4.0-rc.1 | 结论 |
|---|---|---|---|---|
| `>=0.2.2-rc.5 <0.3.0`（现状） | **true** | false | false | 闸门失效 |
| `^0.3.0-rc.4` | true | true | false | **推荐** |
| `>=0.3.0-rc.4 <0.4.0` | true | true | **true** | 放过 0.4 预发布 |
| `>=0.3.0-rc.4 <0.4.0-0` | true | true | false | 等价推荐 |
| `^0.3.0` | false | true | false | 拒绝 rc，别用 |

判据实现：`semver.satisfies(runtime, range, { includePrerelease: true })`
（`dsh-app-boot/src/plugin-compatibility.ts:57-58`），入口 `evaluatePluginCompatibility()`
（`:87`），不满足时给 `pluginCompatibilityWarning()` 与“精确版本豁免”。manifest 类型：
`engines?: { dsh?; node?; npm? }`（`dsh-package-manifest/src/types.ts:58-66`）、
`dsh.bundle.patch: string | string[]`（`:69-77`）、`dsh.client.platform/inject/external?`（`:87-102`）。

```yaml
# REPO/cordis.patch.yml
- insert: [{ id: all-agents-in-dsh, name: all-agents-in-dsh }]      # 纯包名行，Host+client 共用
- id: some-row                                                     # 覆盖已有行（config 整块替换）
  inject: [webStartup]
  config: { trustedHosts: !!js ctx.webStartup.trustedHosts }
  disabled: !!js process.platform === 'win32'
- insert:                                                          # 分组
    - id: my-group
      name: cordis:group
      group: true
      isolate: { planMode: true }
      config: [{ id: child, name: '@deepseek-ai/dsh-plan-mode' }]
```

```yaml
# REPO/presets/aaid.patch.yml —— preset 行
- insert: [{ id: preset-aaid, name: '@deepseek-ai/dsh-agent-preset', config: {
      id: aaid, name: AAID, order: 3,                    # id/plugins 必填
      plugins: [{ id: aaid-preset, name: all-agents-in-dsh/preset }] } }]  # 相对路径解析不到
```

preset schema（`dsh-agent-preset/src/index.ts:15,16-26,27-29`）：`id` 必填、`plugins` 必填
（`z.array(z.any())`，结构由 registry 校验）、`name/description/order` 可选；`EntryGroup.key` 保留子
表达式到自身激活，`Service.init` 时 `agentPresets.register(config)`。registry 侧
`composedPreset(ctx)`、`select(agent, preset)`（`dsh-agent-preset-registry/src/index.ts:360,404`）。
官方样例：`PKG/dsh-web-app/cordis.patch.yml:1-13,263-276`、`dsh-web-app/presets/standard.patch.yml:4-12`。

插件 `Config` 行为：启动前 `resolveConfig(runtime, raw)` → `runtime.Config['~standard'].validate(config)`，
issue 抛 `ValidationError`，缺省值由 schema `.default()` 填（`cordis/src/fiber.ts:80-92`）；运行中
`fiber.resolveConfig(next)` 只求值不发布（`:698`）；提交后 Loader 用 `simplify` 反写
`entry.options.config` 并 `tree.commit`（`cordis-plugin-loader/src/index.ts:135-140`）；volatile 提交后
派发 `loader/volatile-update`（`:34`）。

**迁移影响**
- 先改 `engines.dsh`（否则 0.3.0-rc.4 与未来破坏版本都拦不住）。
- `peerDependencies` 的 `@deepseek-ai/dsh-tools: 0.2.2-rc.5` 一起升/删：写了 `engines.dsh` 后 peer 不参与
  兼容判定，但安装器仍会报冲突。
- `dsh.bundle.patch` 保持两条（`cordis.patch.yml` + `presets/aaid.patch.yml`），语法无需改。
- `plugins.bundle.config`（客户端）不在本文；交客户端契约文档。

---

## 附录 A：现有 DSH import 存活检查（对 0.3.0-rc.4 `exports`）

OK：`@deepseek-ai/cordis`、`cosmokit`、`schemastery`、`dsh-agent`、`dsh-agent/types`、`dsh-session`、
`dsh-session/types`、`dsh-session-projection`、`dsh-user-questions`、`dsh-home-paths`、`dsh-llm`、
`dsh-client-locale/client`、`dsh-client-ui-chat/client`、`dsh-client-ui-conversation/client`。

**MISSING**：`@deepseek-ai/dsh-llm/brand` → 改根导出 / `/types` / `@deepseek-ai/dsh-brand`。

需补进 `devDependencies`（0.3.0-rc.4）：`dsh-session-data`、`dsh-session-store`、`dsh-subagent`、
`dsh-credentials`、`dsh-config-editor`、`dsh-client-connection`、`dsh-compaction`、`dsh-tool-todo`、
`dsh-package-manifest`。

## 附录 B：源码索引

- 安装根：`/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`
- 升级指南：`/usr/local/lib/node_modules/@deepseek-ai/dsh/docs/upgrade-guide/`；重点
  `v0.2.3-alpha.4/{agent-creation-registry,session-data-service-binding,
  subagent-continuable-provider,session-state-map,declarative-agent-config,
  unrecorded-session-preset}/guide.zh.md`、`v0.3.0-alpha.1/`、`v0.3.0-rc.1/`、`v0.3.0-rc.2/`
- 本文引用最多：`dsh-agent/`、`dsh-agent-loop/`、`dsh-session/`、`dsh-session-data/`、`dsh-session-store/`、
  `dsh-subagent/`、`dsh-user-questions/`、`dsh-credentials/`、`dsh-config-editor/`、`dsh-host-webserver/`、
  `dsh-client-connection/`、`dsh-llm/`、`dsh-app-boot/`、`dsh-package-manifest/`、`dsh-web-app/`
