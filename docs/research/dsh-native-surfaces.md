# DSH 原生 UI 扩展面事实手册

> 项目：`all-agents-in-dsh`（把 codex/claude/cursor/antigravity 经 Paseo daemon 投影到 DSH 原生 UI 元素）。
> 事实来源：DSH 安装 `/usr/local/lib/node_modules/@deepseek-ai/dsh/`（版本见 `package.json`），只读研究。
> 状态：**初稿完成**（A–J 全部落盘；未验证项集中在 [I. 待实测确认清单](#i-待实测确认清单)）。

## 目录

- [0. 结论速览（TL;DR）](#0-结论速览tldr)
- [A. 自定义 Conversation Chat node 完整路径](#a-自定义-conversation-chat-node-完整路径)
- [B. 会话内/全局可注册位置清单](#b-会话内全局可注册位置清单)
- [C. 原生基础组件与主题 / locale](#c-原生基础组件与主题--locale)
- [D. 与 Host 通信：RPC / HTTP / SSE](#d-与-host-通信rpc--http--sse)
- [E. 设置页 / 插件详情页机制](#e-设置页--插件详情页机制)
- [F. 用户提问与审批的原生渲染链路](#f-用户提问与审批的原生渲染链路)
- [G. 原生聊天元素视觉契约](#g-原生聊天元素视觉契约)
- [H. 会话头/侧栏标识 agent](#h-会话头侧栏标识-agent)
- [I. 待实测确认清单](#i-待实测确认清单)
- [J. 引用索引](#j-引用索引)


<a id="0-结论速览tldr"></a>
## 0. 结论速览（TL;DR）

### 0.1 一句话结论

**「自定义 Chat node + 原生 token 重绘工具卡」这条路可行**，而且是 DSH 设计内的正规扩展路径；真正的难点不在 UI，而在 **① 外部仓库要自己产出 lazy-CJS 客户端 bundle、② Host↔Client 推送要自建（`ctx.remote` 对第三方事实上不可用）、③ Paseo 事件要落成可重放的 Session 事件族**。

### 0.2 关键事实（每条都有 A–J 节支撑）

| # | 事实 | 依据 |
|---|---|---|
| 1 | 新增 Chat 行 = `ChatNodeDataMap` 声明合并 + `ctx.uiConversation.events.register(definition)` + `conversation.chat.node` keyed 注册，三件套 | A 节；官方活样板 `dsh-client-ui-workflow-run` |
| 2 | 官方示例（`conversation.md:78-244`）与官方插件代码**完全一致**：这套 API 不是「内部」的 | A.1、A.3 |
| 3 | `conversation.chat.node` 的 key 集合是 owner 固定表，但 keyed slot 运行期按字符串 dispatch——新 kind 需同时做编译期合并与运行期注册；**没有渲染器的 kind 会降级成 `JsonBlock` 而不是消失** | A.6；`ChatNodeSeat.tsx:166-173`；`slot-catalog.ts:540, 565` |
| 4 | 外部插件的 client bundle **可以** `require('@deepseek-ai/dsh-client-ui-primitives')`、`react`、`@deepseek-ai/cordis`、`dsh-client-ui-slots`、`dsh-client-store`（宿主模块表 seed，11 项） | C.1；`dsh-web-frontend/dist/.../index-*.js` 的 `function qJ`；`workflow-run/lib/client.js` 的 require 集合 |
| 5 | 第三方**不能**新增 `ctx.remote` 命名空间（需构建期 Typert 生成 + shell 的 api-remotes 手工选择） | D.2；`api-gateway.md`、`dsh-api-remotes/src/client/index.ts:200-212` |
| 6 | 可用的 Host↔Client 通道：`ctx.connection.fetch.register`（`/api` 下、自带鉴权）/ `ctx.webServer.register`（任意路径、不带鉴权）/ 自建 SSE；DSH 无通用 EventSource 封装，官方唯一先例是 HMR | D.1、D.3 |
| 7 | 审批/提问卡不是聊天行，而是**接管 composer**（`conversation.composer` 是 chain）；复用官方卡的办法是在 Host 侧用 live agent 调 `ctx.userQuestions.ask(intent:'approval')` | F 节 |
| 8 | 插件配置页 = `plugins.bundle.config` + key=bundle 包名；跨插件用户偏好 = `settings.section`；详情页视觉靠 `icon.svg` + `locale/*.json` 的 `meta.*` + 单图 `docs/DETAIL.md` | E 节 |
| 9 | 主题只有 `--dsw-alias-*`（语义）+ `--dsw-radius-*` / `--dsw-font-*`；深浅色由 `body[data-ds-dark-theme]` 自动切换，禁止硬编码颜色 | C.3、G.3 |
| 10 | 让自定义行「像原生」：无边框裸行、字号走 `--dsh-content-font-size(-secondary)`、行高 `calc(24px + --dsh-content-font-delta)`、块间距 16px、圆角 8px、状态色 `--dsw-alias-state-*` | G.2、G.4 |
| 11 | Host 侧可新增持久事件类型（`SessionEventMap` 合并 + `session.append`），这正是把 Paseo 事件变成 Chat 行的数据通路 | A.5「Host 侧事件从哪来」；`dsh-session/src/types.ts:287,438-439`、`index.ts:853-859` |

### 0.3 外部插件的形态与硬约束（决定工程量）

| 约束 | 内容 | 出处 |
|---|---|---|
| 包声明 | `package.json` 加 `dsh.client = { platform:'web', inject:[其它插件包], immediately?, external?:[非基线模块] }`，并导出 `exports["./client"]` | `client-modules.md:92-94`、`ui-plugin.md:1-3` |
| bundle 格式 | 一个脚本：`window.__ModuleLoader__.load({ id:'<包名>', factory: require => { …; return module.exports } })`；**必须先注册工厂、副作用放工厂内**（CSS 在工厂里插 `<style data-plugin-css=…>`） | `manifest.ts:9-24`；`workflow-run/lib/client.js` 实测形态 |
| 构建工具 | DSH 自用的 `clientBundle` tsdown preset **未发布**（`packages/client/tsdown.client.ts` 只在仓库内），外部仓库要自己复刻 | `adding-a-settings-card.md:60` |
| Host 半边 | `export function apply(ctx, config)` + 可选 `inject`/`Config`；资源用 `ctx.effect`/`ctx.on` 注册并返回清理 | `host-plugin.md`「Host plugin export forms」 |
| bundle 行 | `dsh.bundle.patch` 指向 `cordis.patch.yml`，用 `insert:` 插入 Loader 行；**浏览器半边挂在「specifier 为裸包名」的那一行**，子路径行不带半边 | `host-plugin.md`、`adding-a-settings-card.md:56-58` |
| 纯前端插件 | Host 半边 `export function apply(): void {}`（空实现），bundle 仍提供该行 | `workflow-run/src/index.ts` |


<a id="a-自定义-conversation-chat-node-完整路径"></a>
## A. 自定义 Conversation Chat node 完整路径

**一句话**：新增一个 Chat 行 = ①`ChatNodeDataMap` 声明合并（声明 kind→data 类型）②`ctx.uiConversation.events.register(definition)`（把 Session 事件折叠成 node）③`ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({name, key:<kind>, locale, inject}, Component))`（渲染）。三步缺一：只注册 renderer 而没有 Definition 时，永远没有 `kind` 等于你 key 的 node 被 dispatch，行不会出现（`slot-catalog.ts:498-568` 的 `keyDomain` 写明 key 集合由 owner 的 key 表固定）。

### A.1 活样板：`dsh-client-ui-workflow-run`（把外部 run 事件投影成一行）

| 文件 | 作用 |
|---|---|
| `dsh-client-ui-workflow-run/src/client/index.ts:23-38` | `inject` 列表 + 三处注册（definition / locale / keyed renderer） |
| `dsh-client-ui-workflow-run/src/client/workflow-definition.ts:37-42` | `declare module '@deepseek-ai/dsh-client-ui-chat/client' { interface ChatNodeDataMap { 'workflow-run': WorkflowRunChatData } }` |
| 同上 `:154-198` | `ConversationNodeDefinition<State>`：`kind`/`target:'chat'`/`match`/`start`/`update`/`buildViewNode` |
| `dsh-client-ui-workflow-run/src/client/WorkflowRunPanel.tsx:26-28, 351` | renderer：`PropsRuntime<'conversation.chat.node','workflow-run'> & PropsLocale<'workflowRun'> & Injected` |
| `dsh-client-ui-workflow-run/src/client/locales.ts` | `NS` 常量 + 每语言字典 + `WorkflowRunKey = keyof typeof zh` |
| `dsh-client-ui-workflow-run/src/index.ts` | Host 半边：`export function apply(): void {}`（纯浏览器插件，Host 空实现） |

注册代码（原样，`index.ts:23-38`）：

```ts
export const inject = ['uiConversation', 'uiWorkspace', 'slots', 'sessions', 'locale']

export function apply(ctx: ClientContext): void {
  ctx.uiConversation.events.register(workflowRunDefinition)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-workflow-run: dictionaries')
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'workflow-run',
    locale: NS,
    inject: (): WorkflowRunInjected => ({
      openSession: (target: SessionTarget) => { ctx.uiWorkspace.openSession(target) },
    }),
  }, WorkflowRunPanel))
}
```

### A.2 需要的 `import type`（外部插件只需 type-only 依赖）

```ts
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'          // 触发 SlotMap/ChatNodeDataMap 声明合并
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'  // 触发 conversation slot + definition 类型
import type {} from '@deepseek-ai/dsh-client-ui-slots'               // SlotMap / LocaleNamespaceMap
import type {} from '@deepseek-ai/dsh-client-locale/client'           // ctx.locale
import type {
  ConversationLocation, ConversationNodeContext, ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
```

运行时只需 `react` / `react/jsx-runtime`（宿主模块表 seed，见 C 节），**不要**运行期 import 其它 feature 包（`slots.md:225`、`web-client.md:91`）。字面量 kind 与 `ChatNodeDataMap` 的 key 必须一致，否则 `ChatNodeKind` 不包含它。

### A.3 Definition 契约（`conversation.md:171-244` 官方示例 + `contract/conversation.ts`）

| 成员 | 必需 | 说明 |
|---|---|---|
| `kind` | ✔ | registry 唯一键，同时是 renderer 的 keyed key |
| `target: 'chat'` | ✔（与 `buildViewNode` 同时出现） | 目标视图；另一 target 可并行消费同一事件族 |
| `match(event)` | ✔ | 纯身份提取，返回 `{id, role:'start'|'update'}` 或 `null`；**不折叠**状态 |
| `start(context, match)` | 可选 | 首个 start 初始化 State；`reader.previous<State>(kind)` 读前驱 |
| `update(context, match)` | 可选 | 后续 match 更新 State；必须确定性可重放 |
| `publication` | 可选 | `'immediate'`（结构/终态）/ `'animation-frame'`（高频增量）/ `'none'` |
| `buildLocationData(ctx, scope)` | 可选 | 把数据挂到 Turn/Step，供同位置其它 node 用 `useTurnData(key)` 读 |
| `buildViewNode(context)` | 可选 | 产出 `ChatConversationViewNode`：`{key: context.key, kind, id, target:'chat', anchorSeq, location, visibility, data, groupTree?}` |
| `exclusive: true` | 可选 | 独占该 target 的该事件（避免通用 Definition 重复投影） |

`ConversationNodeDefinition<State>` 的精确签名（`dsh-client-ui-conversation/src/client/contract/conversation.ts:212-272`）：

```ts
export interface ConversationNodeDefinition<State = unknown> {
  readonly kind: string
  readonly target?: string                                                        // 'chat' 等 view target
  match(event: SessionEventLike): ConversationMatchResult | null                   // 纯身份提取
  start(context: ConversationNodeContext<State>, match: ConversationStartMatch,
        reader: ConversationContextReader): State                                 // previous<State>(kind) 走 reader
  update(context: ConversationNodeContext<State> & { state: State },
         match: ConversationMatch): State
  publication?(match: ConversationMatch): ConversationPublication                 // 'immediate'|'animation-frame'|'none'
  buildLocationData?(context, scope, previous): ConversationLocationData | null   // 挂 Turn/Step 数据
  buildViewNode?(context): ConversationViewNode | null                            // 产出最终 node
}
export type ConversationNodeDefinitionInput<State> =
  Omit<ConversationNodeDefinition<State>, 'match'>
  & { readonly match: ConversationMatchHandler | Readonly<Record<string, ConversationMatchHandler>> }
```
注册面：`ctx.uiConversation.events.register(defOrInput)`（`conversation/event-registry.ts:22-33`，按 `kind` 去重，返回 disposer）；另有 `registerFallback`（唯一兜底，`:40-59`）与 `ctx.uiConversation.views/groups/userText/interactions` 四个同级注册表（`conversation/assembly.ts:203-211`）。

`ChatNode` 载荷类型链（`dsh-client-ui-chat/src/client/contract/chat-nodes.ts:23-33`）：

```ts
export interface ChatNodeDataMap {}                       // 空接口，靠声明合并扩展
export type ChatNodeKind = Extract<keyof ChatNodeDataMap, string>
export type ChatNode<Kind extends ChatNodeKind = ChatNodeKind> =
  { [RegisteredKind in Kind]: ChatConversationViewNode & {
      readonly kind: RegisteredKind
      readonly data: ChatNodeDataMap[RegisteredKind] } }[Kind]
```

### A.4 renderer 契约（`dsh-client-ui-chat/src/client/contract/slots.ts`）

```ts
// :449-457 slot 声明
'conversation.chat.node': {
  kind: 'keyed'; scope: 'session'
  owner: ChatNodeOwnerProps
  keyProps: { [Kind in ChatNodeKind]: { node: ChatNode<Kind> } }
  hookContext: ChatNodeHookContext
  inject: ChatNodeInjected            // 提供 hooks.turnData / hooks.disclosure / hooks.groupAction
}
// :293-294
export type ChatNodeViewProps<Kind extends ChatNodeKind = ChatNodeKind> =
  PropsRuntime<'conversation.chat.node', Kind> & PropsLocale<'chat'> & PropsRenderFactories
// :250-262 owner props（渲染期由 owner 传入）
export interface ChatNodeOwnerProps {
  groupPart?: string
  cwd?: string | undefined
  openFile: (path: string, options?: OpenFileOptions) => void
  inspectCall: ((callId: ToolCallId) => void) | undefined
  forkAt: (seq: number) => void
  loadImage: MessageImageLoader
  turnProcess?: TurnProcessOwnerProps | undefined
}
```

session 作用域天然附带的标准 props：`sessionId`、`useSession`、`useProjection`、`useAccess`、`useConversation`、`useInput`、`inputActions`、`useChat`、`useTrajectory`，以及全作用域共有的 `useSessions/useSessionStatus/useSessionRetainInfo/useSessionAccess/useWorkspaces/useWorkspaceAccess/useRemoteAccess/usePanelInfo/useResource/useContextMenu`（`slot-catalog.ts:187-207` 的 `standardProps`；文档表 `slots.md:107-119`）。

### A.5 事件族设计（`conversation.md:56-72`）

- 先定稳定 business id（`runId`/`reviewId`），**所有**贡献同一 node 的事件都带该 id；客户端不得把更新归给「最近一个未完成 Context」。
- 每个 `(kind, id)` 最多一个 start；increment 事件必须能按 `seq` 升序重放出相同 State（不能依赖 live-only 内存）。
- 历史窗口里只有 update 时 Context 保持 pending（`state === undefined`），`buildViewNode` 必须容错返回 `null`；若产品要求「看不到 start 也能渲染」，让终态/checkpoint 事件携带整值。
- Live Assistant 增量以 Client-only 瞬态 `assistant/live-chunk` 到达；重连基线会展开成同样的瞬态事件。
- `groupTree` 决定行的折叠位置：人类输入 → `exchange`/`input`；Turn 级通栏（错误、回合尾）→ `turn`；整 Turn 折叠仍隐藏的独立行 → `process`；普通过程内容 → 省略（`conversation.md:256-266`）。

**Host 侧事件从哪来**（第三方新增持久事件是支持的）：`SessionEventMap` 是「plugin-merged extensions included」的可合并接口（`dsh-session/src/types.ts:287, 438-439`），插件只要 `declare module '@deepseek-ai/dsh-session/types' { interface SessionEventMap { 'paseo/agent-message': PaseoMessageData } }`，就能 `session.append('paseo/agent-message', data)`（签名 `dsh-session/src/index.ts:853-859`，`SessionEventInput` 见 `types.ts:489-491`）。两条纪律：

1. **两侧都要声明**：Host 侧写事件用同一接口，Client 侧 Definition 的 `match(event)` 才能靠 `switch (event.type)` 收窄；运行期 match 只比字符串，但类型合并是编译期契约。
2. **`ignorable` 标记**：未声明类型的事件若不标 `ignorable: true`，不认识它的读者「MUST refuse to reconstruct the session」而不是静默丢弃（`types.ts:511-517`）。第三方事件建议声明齐全，别依赖 ignorable 绕过。

我们的 `paseo/*` 事件族（start/progress/end/tool-call…）因此可以进 DSH 会话日志，进而被 Chat Definition 折叠成自定义节点——**这就是「投影到原生 UI」的完整数据通路**。

### A.6 三条容易被忽略的硬约束

1. **owner 必须已挂载**：`conversation.chat.node` 由 `conversation.chat.flow`（client-ui-chat）的 entry 声明，flow 又由 `conversation.view` 的 chat entry 声明（`slot-catalog.ts:543, 376`）。因此必须 `ctx.slots.inject(...)` 而不是裸 `register`，否则 slot 未声明会抛错（`CLIENT_NOTES` 第 2 条，`slot-catalog.ts:71-73`）。
2. **不要传 `priority`**：浏览器半边 facade 自动分配且**低于**所有随包条目；keyed 单元里意味着「你的 entry 就是渲染者」（`slot-catalog.ts:76-77`）。同理**不要复用已占用 key**，否则替换官方渲染器（`replaceRisk: 'shadows-shipped-ui'`，`slot-catalog.ts:565`）。
3. **key 必须在 `ChatNodeKind` 里**：`keyDomain` 是 `fixed by the owner's key table`；第三方只能靠自己的 `declare module` 扩展该 union（编译期），运行期 slot 只按字符串匹配，二者都要做。运行期证据（`dsh-client-ui-chat/src/client/chat/ChatNodeSeat.tsx:166-173`）：

```tsx
{renderSlot('conversation.chat.node', routedOwner, {
  entryKey: routedNode.kind,        // ★ 运行期就用 node.kind 当 keyed entryKey，无编译期门禁
  hookContext,
  fallback: <JsonBlock label={t('message.unknownSurface', { type: routedNode.kind })} payload={routedNode.data} … />,
})}
```

即：**没有对应 renderer 的 kind 不会被丢弃**，而是降级成一个 `JsonBlock`（标签 `message.unknownSurface`）。这对我们是好事——即使渲染器还没写好，节点也会以调试形态出现，便于先打通数据链。

<a id="b-会话内全局可注册位置清单"></a>
## B. 会话内/全局可注册位置清单

全集：`slot-catalog.ts` 共 **113** 个 slot key（`grep -c "^    key: '"`）。下表是「与本项目相关」的筛选结果，`kind`/`scope`/`replaceRisk`/占位者均取自该文件（行号为该 entry 的 `key:` 行）。`replaceRisk`：`shadows-shipped-ui`=会遮掉随包 UI；`wraps-owner-content`=包一层；`none`=纯追加。

### B.1 会话内：聊天气泡与行（Chat flow）

| slot key | kind | scope | owner props（要点） | 现有占用者 | 风险 | 目录行 |
|---|---|---|---|---|---|---|
| `conversation.chat.node` | keyed | session | `{ node, groupPart?, cwd?, openFile, inspectCall, forkAt, loadImage, turnProcess? }` | 19 个：`user/steering/context/turn-trigger/system-prompt/assistant-step/command/manual-compaction/compaction/model-retry/turn-error/turn-max-tokens/turn-process/turn-tail/unknown` + `command-input`(goal)、`tool-call`(tool)、`question-reply`(user-questions)、`workflow-run`(workflow-run) | shadows | 498 |
| `conversation.chat.flow` | single | session | `ChatFlowOwnerProps`（`entries/pendingInputs/lastInputTurn/deferCollapse` + `cwd/openFile/inspectCall/forkAt/loadImage`） | `ChatFlow` | shadows（整条流水线） | 338 |
| `conversation.chat.turnTail` | list | session | `TurnTailOwnerProps`（turn、closing seq、file opener） | `DeliverablesTail`、`PlanCards`、`ScheduleTurnCard`、`ActionCardTail` | **none** | 666 |
| `conversation.chat.assistant-actions` | list | session | `{ messageId }` | `MessageFeedbackActions`（id `feedback`） | **none** | 220 |
| `conversation.chat.commandview` | keyed | session | `{ node: CommandNode, compaction? }` | `TeamCommandRow`(key `team`) | shadows | 284 |
| `conversation.chat.reasoning.body` | single | session | `{ rawText, text, running }` | `DefaultReasoningBody`、`TranslationBody` | shadows（官方 priority=100，更小值即替换） | 570 |
| `conversation.chat.markdown.fence` | hoc | session | `MarkdownDelegateFenceInfo{lang,code,streaming,meta?}` | `math`/`diff`/`patch` 三层 | wraps | 385 |
| `conversation.chat.text-interaction` | keyed | session | `TextInteractionSurface{trigger,dismiss,readText,clearSelection}` | `quote` | shadows | 614 |
| `conversation.chat.user.before` | chain | session | `{ source: unknown, kind:'user'\|'steering' }` | `SharedSessionOrigin` | **none** | 733 |
| `conversation.chat.user.images` / `.message.images` | single | session | `MessageImagesOwnerProps` | `MessageImages` | shadows | 783 / 451 |

**对本项目最有用**：`conversation.chat.node`（新 kind 渲染 agent 消息/工具卡）、`conversation.chat.turnTail`（在回合尾追加「本回合由 codex 产生 / token 用量 / 会话 id」且零风险）、`conversation.chat.assistant-actions`（给 assistant 行加「在 codex 里打开」类按钮）。

### B.2 会话内：输入区（composer）

结构：`conversation.composer`(chain) → `conversation.composer.bar`(single, InputBar) → 下面一票 list/single 座位（`slots.md:184-199`）。

| slot key | kind | scope | owner props | 占用者 | 风险 | 行 |
|---|---|---|---|---|---|---|
| `conversation.composer` | **chain** | session | `ComposerChainProps`，`select(owner)` 返回非 null 即**接管整个 composer** | `ApprovalPanel`、`SubagentReadOnlyComposer`、`QuestionComposer`、`ApplicationApproval` | none（但 elect 后顶替） | 830 |
| `conversation.composer.bar` | single | session-maybe | `ComposerBarOwnerProps` | `InputBar` | shadows | 887 |
| `conversation.composer.dock` | list | session | 无 | `ActivityPill`(activity)、`UsagePill`(usage) | **none** | 931 |
| `conversation.input.dock` | list | session | `InputZone{session,input,...}` | `QueueDock`、`TodoDock`、`GoalDock`、`Band`、`WorktreeProgress` | **none** | 1410 |
| `conversation.input.overlay` | list | session | 无 | `PopupSelectView`(command-popup)、`MenuView`(slash-menu)、`FeedbackDialog` | **none** | 1685 |
| `conversation.input.left` / `.right` | list | session | 无 | 空 | **none** | 1479 / 1834 |
| `conversation.input.activity` | single | session | `InputActivityOwnerProps`（可横向展开） | `VoiceInput` | shadows | 1320 |
| `conversation.input.model` | single | session | `InputControlOwnerProps` | `ModelSelect`、`ViewerModelSeat` | shadows | 1537 |
| `conversation.input.permission` | single | session | `InputControlOwnerProps` | `PermissionSelect`、`ViewerPermissionSeat` | shadows | 1747 |
| `conversation.input.plan` | single | session | `InputControlOwnerProps` | `PlanChip` | shadows | 1791 |
| `conversation.input.attachments` | single | session-maybe | `ComposerAttachmentsOwnerProps` | `ComposerAttachments` | shadows | 1365 |

**对本项目最有用**：`conversation.input.dock`（全宽、在 composer 卡上方——放「当前会话绑定到哪个 agent / 切换 agent」横条最合适，零风险）、`conversation.input.right` / `.left`（紧凑按钮）、`conversation.composer.dock`（胶囊状态，如「paseo 已连接」）。注意这些座位都是 `session` 作用域，空白会话（hero）不存在。

### B.3 会话头（header）

树：`conversation.header` → `conversation.session.header` → `lineage / actions / utilities / views.actions / corner`（`slots.md:146-152`）。

| slot key | kind | scope | owner props | 占用者 | 风险 | 行 |
|---|---|---|---|---|---|---|
| `conversation.session.header` | single | session | `{ hideChrome: boolean }` | `ConversationSessionHeader` | shadows | 1995 |
| `conversation.session.header.lineage` | single | session | `{ lineageSessionId, displayTitle, openTitle? }` | `SubagentHeaderLineage` | shadows（标题区裁剪，浮层必须 portal） | 2204 |
| `conversation.session.header.actions` | list | session | `{}`（marker，靠标准 props） | `AgentPresetLabel`(agent-preset)、`JobListAction`、`AgentTerminalOpener`、`SubagentCatalogAction` | **none** | 2036 |
| `conversation.session.header.utilities` | list | session | `{}` | `ScheduleCatalogAction`、`HeaderButton`、`LiveshareShareAction` | **none** | 2249 |
| `conversation.session.header.corner` | single | session | `{}`（占用者渲染即占位，空则不占） | `ExpandButton`（右侧栏开关） | shadows | 2161 |
| `conversation.session.header.views.actions` | list | **root** | `ConversationViewActionsOwnerProps`（More 菜单行） | `EntryMenuContent` | **none** | 2313 |
| `conversation.session.header.actions.subagent.footer` | list | session | — | `TeamBoard` | **none** | 2101 |
| `conversation.header` / `conversation.header.leading` | single | session-maybe / root | `{}` | `ConversationHeader` / `HeaderLeadingControls` | shadows / none | 992 / 1031 |

**对本项目最有用**：`conversation.session.header.actions` 或 `.utilities`（放「agent 徽标」Tag，点开菜单切换/查看）。这是 Q7 的推荐落点（详见 H 节）。

### B.4 审批 / 计划 / 提问

| slot key | kind | scope | owner props | 占用者 | 风险 | 行 |
|---|---|---|---|---|---|---|
| `conversation.approval.detail` | single | session | `{ callId: ToolCallId }` | `ApprovalCommand` | shadows | 177 |
| `conversation.plan-review.actions` | list | session | `{ review: PlanReview, requestKey }` | `PlanReviewOpen` | **none** | 1892 |

`conversation.approval.card` 是 **Factory**（非 slot）：`{ scope:'session', props: ApprovalCardInput, locale:'approval', children:{ 'conversation.approval.detail': single } }`（`dsh-client-ui-approval/src/client/contract/slots.ts:39-46`）。`conversation.plan-review.actions` 由 `conversation.composer` 的 `QuestionComposer` entry 声明（`slot-catalog.ts:1892` 的 `declaredBy`），作用域是**整个人** composer chain 的当前选择者。

### B.5 侧栏

| slot key | kind | scope | owner props | 占用者 | 风险 | 行 |
|---|---|---|---|---|---|---|
| `sidebar.panellist` | list | root | `sidebar.panel.icon` factory 渲染 `{id,size,active}` | `PluginsPanelIcon`、`TaskManagerIcon` | **none** | 4320 |
| `sidebar.panellist.actions` | list | root | More 菜单行（pin 状态回调） | `EntryMenuContent` | **none** | 4374 |
| `sidebar.right.pane.tab` | keyed | session | tab 记录（`useTabInfo`） | 13 个：`ReviewTab/PlanPreview/ScheduleTaskTab/BrowserBody/TextPreview/FilesBody/GuideBody/LazyTerminalBody/SidebarChatTab/ForgeTab/ChangesTab/ViewerSharePathBody/SessionInspectorView` | **none**（key 全空） | 4429 |
| `sidebar.right.pane.tab.title` | keyed | session | — | 9 个 | **none** | 4489 |
| `sidebar.right.tab.guide` / `.guide.actions` / `.guide.entry` | chain / list(root) / keyed | session | guide 卡片 | `GuideBody`、`EntryMenuContent`、`TerminalGuide` | **none** | 4888 / 4934 / 4989 |
| `sidebar.session.row.leading` / `.trailing` / `.hover` | list | **root** | Session 行 | schedule mark / forge / liveshare | **none** | 5210 / 5266 / 5154 |
| `sidebar.right.pane.tab` 的间接子位 | — | — | `sidebar.right.tab.document*` 等 8 个 key 均 open | — | **none** | 4545+ |

**对本项目最有用**：`sidebar.right.pane.tab` 加一个 `key='paseo'` 的右栏 tab（key 域为 open，`none are taken yet`），里面用原生 tab 外壳显示「Paseo 会话日志 / 原始事件」。这是零替换风险的官方扩展点（`docs/subsystems/sidebar-right.md` 有 tab 契约）。

### B.6 设置页 / 插件页（详见 E 节）

| slot key | kind | scope | owner props | 占用者 | 风险 | 行 |
|---|---|---|---|---|---|---|
| `settings.section` | list | root | `SettingsSectionOwnerProps`；选项 `id/order/label`，`id` 驱动 nav 图标匹配 | `agent-presets`、`account`、`general`、`models`、`plugins` | **none** | 3803 |
| `settings.section.icon` | list(inline) | root | `SettingsSectionIconOwnerProps`；`id` 必须等于 section id | 空（默认字形） | **none** | 3860 |
| `settings.general.item` | list | root | marker（无 owner props，行自绘） | language/appearance/permission/… 13 个 | **none** | 3405 |
| `settings.plugins.tab` | list | root | marker；选项 `id/order/label` | `PluginInventorySettingsTab`(id `all`) | **none** | 3750 |
| `plugins.tab` | list | root | `PluginTabProps`（`label`、`order`、`install`/`update`） | `DiscoverSection`(id `discover`) | **none** | 3147 |
| `plugins.bundle.config` | keyed | root | `PluginConfigViewProps`，key=**bundle 的 npm 包名** | 3 个（cot-translation / voice-input / cua bundle） | shadows（同 key） | 2842 |
| `plugins.bundle.activation` | keyed | root | `PluginActivationOwnerProps`（dismiss/openDetail 回调） | 2 个 | shadows（同 key） | 2800 |
| `plugins.item` | list | root | `PluginConfigViewProps`（`view:'summary'\|'page'`） | 4 个官方 settings 卡（agent-loop/shell/subagent/web-search） | **none** | 3046 |
| `plugins.row.config` | keyed | root | `PluginConfigViewProps`，key=`<pkg>#<rowId>` | `WorktreeSettings` | **none** | 3104 |
| `plugins.detail.actions` / `.badge` / `.section` | list | root | `PluginDetailProps`（`subject: {kind:'bundle',pkg}\|{kind:'row',pkg,row}\|{kind:'item',id}`） | 空 | **none** | 2887 / 2940 / 2993 |
| `plugins.add.actions` | list | root | `PluginAddActionsProps{onDismiss}` | `CreatePluginMenuItem` | **none** | 2747 |

### B.7 全局壳层

| slot key | kind | scope | owner props | 占用者 | 风险 | 行 |
|---|---|---|---|---|---|---|
| `main` | keyed | root | 页面级选区；key 域 open（已占 `conversation`，另有 `PluginManagerPage`、`TaskManagerPage` 两个**无 key** 的占位，见目录 `occupants`） | `ConversationPanel`(key conversation) + PluginManagerPage + TaskManagerPage | shadows | 2667 |
| `main.conversation` | single | session-maybe | — | `ConversationRoot` | shadows | 2708 |
| `shell.overlay` | list | root | 无 | 20 个（context menu、toast、dialog…） | **none** | 4009 |
| `shell.leading` / `shell.bottom` | single | root | — | `HeaderLeadingControls` / `InspectorPage` | shadows | 3977 / 3945 |
| `sidebar` / `sidebar.settings` | single | root | — | `Sidebar` / `SettingsRoot` | shadows | 4122 / 5321 |
| `workspace.toast` | keyed | root | `ToastKind` 固定 key 表 | 9 个 | shadows | 5818 |

**对本项目最有用**：`shell.overlay`（自建对话框/Toast/浮层；官方所有浮层都在这）+ `main` 加一个 `key='paseo'` 页面（若要做独立面板；注意 `main` 的 keyed key 域 open，但 `replaceRisk` 是 shadows，仅在同 key 冲突时才顶掉 `conversation`）。

<a id="c-原生基础组件与主题--locale"></a>
## C. 原生基础组件与主题 / locale

### C.1 客户端 bundle 里能 `require` 什么（宿主模块表）

浏览器半边是**懒 CJS 表**：脚本执行只 `window.__ModuleLoader__.load({id, factory})` 注册工厂，`factory(require)` 在首次 import 时物化（`dsh-client-modules/src/client/manifest.ts:9-24`）。`require` 的解析顺序 = 种子表 → 已物化记录 → 图行（其它插件包）→ 已注册工厂 → 抛错（`manifest.ts:18-21`）。

**种子表（平台单例，无需任何声明即可 require）**——编译进 shell，源码 `staticModules`（`manifest.ts:381`），实际取值可在 `dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` 的 `function qJ(){return{…}}` 读到，共 11 项：

| specifier | 说明 |
|---|---|
| `react` / `react/jsx-runtime` / `react-dom` / `react-dom/client` | React 18，**不要**自带一份 |
| `@deepseek-ai/cordis` | 客户端 Cordis（`Context`、`Service`…） |
| `zod` | schema |
| `@tanstack/react-virtual` | 虚拟列表 |
| `@deepseek-ai/dsh-client-store` | 可观察 store（`shallowEqual`、`notifySubscribers`） |
| `@deepseek-ai/dsh-client-ui-slots` | slot 类型/注册面 |
| `@deepseek-ai/dsh-client-ui-primitives` | **官方设计系统组件** |
| `@deepseek-ai/dsh-client-ui-dockkit` | 侧栏/标签页外壳工具 |

**图行（其它插件包）**：`dsh.client.inject` 里列出的包名，等它们的工厂注册后可 require；`dsh.client.external` 是「本行请求的模块」，取值要么是另一个包行（`<pkg>/client` 视作裸包名），要么是静态表名字，用于模块图排序、不产生 Cordis 组合边（`index.ts:543-575`）。不是 baseline 的第三方 specifier 才需要 `external`（`manifest.ts:66-67`）。

**结论（Q4 直接答案）**：外部插件**可以**在 client bundle 里 `require('@deepseek-ai/dsh-client-ui-primitives')`。证据：官方 `dsh-client-ui-workflow-run/lib/client.js` 的 require 集合恰好是
`"@deepseek-ai/dsh-client-store"`、`"@deepseek-ai/dsh-client-ui-primitives"`、`"react"`、`"react/jsx-runtime"`，且其 `package.json` **没有**声明 `dsh.client.external`；另一例 `dsh-client-ui-cordis/lib/client.js` 开头即 `factory:require=>{…require("@deepseek-ai/dsh-client-ui-primitives")…}`。
`react-dom`、`@deepseek-ai/cordis`、`@deepseek-ai/dsh-client-ui-slots` 同理在种子里；`@deepseek-ai/dsh-client-connection` **不在**种子里，它是图行（`dsh-client-connection/package.json` 有 `dsh.client: {platform:'web', immediately:true}`）。要用它：在 `dsh.client.inject` 里声明以保证其工厂先到达，然后按 Cordis 服务（`ctx.connection`）注入使用——官方包都是这么做的，不要在插件里 `require` 它的实现。

### C.2 `@deepseek-ai/dsh-client-ui-primitives` 导出清单（运行时可用）

> 该包在本机**未作为独立目录安装**（被编进 shell），所以导出清单由官方客户端的实际调用点汇总（`grep -oh "_deepseek_ai_dsh_client_ui_primitives\.[A-Za-z]*"`）与 `.d.ts` 的 type-only import 汇总而来。括号内是引用次数，可作为「原生常用度」参考。

| 类别 | 导出 |
|---|---|
| 按钮/控件 | `Button`(260)、`Switch`(13)、`Input`(12)、`SegmentedControl`(5)、`ShortcutKeys`(6)、`SettingsValueField`(9)、`SettingsForm`、`SettingsFormModel`(8)、`settingsTextField`/`settingsNumberField` |
| 容器/浮层 | `Menu`(42)、`MenuItemButton`(23)、`MenuSurface`(7)、`Modal`(41)、`modalSelector`、`HoverCard`(5)、`Toast`(29)、`DisclosureRow`(14)、`RiskConfirmation` |
| 反馈/状态 | `StateDot`(58)、`Tag`(44)、`TextShimmer`(20)、`Spinner`（见 `IconLoadingOutlineRegular`）、`isBehindModal`、`focusWithoutRing` |
| 内容渲染 | `MarkdownText`(14)、`CodeBlock`(5)、`TerminalBlock`(4)、`JsonBlock`、`JsonTree`(9)、`PathLabel`、`FileTypeIcon`(19)、`ReferenceChip`(5)、`PluginArtworkDefault`(4)、`FishLogo`(5) |
| 图标 | `Icon*OutlineRegular` 系列：`IconChevronDown/Right/Up/Left`、`IconClose`、`IconCheck`、`IconWarning`、`IconPlus`、`IconRefresh`、`IconSearch`、`IconTrash`、`IconEdit`、`IconCopy`、`IconClock`、`IconBranch`、`IconFolderOpen/Close`、`IconPlay/Stop/Queue/Download/Inspect/Ellipsis/Code/Info/Question/Users/PanelLeft/ListPen/Api/RightUp/AgentPreset`、`IconLoadingOutlineRegular` |
| hooks/工具 | `useDismissOnOutsidePointer`(10)、`isMobileDevice`(8)、`writeClipboard`(5)、`relativeTime`(4)、`fileSizeText`、`classifyFileType`、`fileExtension`、`rankByName`、`extractMarkdownPlainText`、`formatQuoteText` |
| 纯类型 | `SettingsFormScope`、`SettingsFormShell`、`SettingsFieldState`、`SettingsFormActions`、`TerminalBlockProps`/`TerminalBlockLabels`、`MarkdownLabels`/`MarkdownDelegateFenceInfo`/`MarkdownFileMentions`、`CodeToolbarLabels`/`DiffBlockLabels`/`ReadBlockLabels`/`SearchBlockLabels`/`WebBlockLabels`、`FileDragActions`/`FileDragSource`/`PreparedFileDrag`、`DisclosureRowProps`、`StateDotState`、`IconSymbolId` |

props 实例（从官方用法反推，权威签名需装 `@deepseek-ai/dsh-client-ui-primitives` 的 `.d.ts` 确认）：

```tsx
<Button variant="primary" size="md" icon={<IconPlusOutlineRegular />} onClick={fn}>{t('new')}</Button>
<Button variant="outline|ghost" size="sm" disabled aria-label={…} aria-haspopup="menu" aria-expanded={open} />
<StateDot state="error" | "warning" | "ongoing" | "done" className={…} />
<DisclosureRow … />        // 折叠行（workflow-run 用它做 run/phase 两级展开）
```
`Button` 的 `variant` 至少 `primary` / `outline` / `ghost`；`size` 至少 `sm` / `md`；其余是原生 `<button>` 属性。`StateDotState` 至少 `ongoing` / `done` / `error` / `warning`（`workflow-run/src/client/WorkflowRunPanel.tsx:44-52`）。

### C.3 视觉契约：`--dsw-*` token（真实名，来自 `dsh-client-ui-theme`）

**层级**：`--dsw-static-<palette>-<step>`（原始色板）→ `--dsw-alias-<用途>`（语义别名，**只准用这层**）→ `--dsw-specific-*`（个别组件的专属值）。定义在 `dsh-client-ui-theme/src/styles/design-platform.css`：`body{…}`（浅色，:176 起）与 `body[data-ds-dark-theme]{…}`（深色，:328 起），两套同名 token 各自赋值。半径/字体等非色 token 在 `src/styles/base.css:6-23`。

| 用途 | token（浅/深同名，值不同） | 出处 |
|---|---|---|
| 页面底色 | `--dsw-alias-bg-base` | design-platform.css:177 / 329 |
| 卡片/面板层级 | `--dsw-alias-bg-layer-1` / `-2` / `-3` | :181-183 / :333-335 |
| 遮罩 | `--dsw-alias-bg-mask-1` / `-2` / `-3` | :184-186 / :336-338 |
| 边框 | `--dsw-alias-border-l1`(4%) / `-l2`(10%) / `-l3`(12%) / `-l4`(16%) | :195-199 / :347-351 |
| 选中边框 | `--dsw-alias-border-selected` | :200 / :352 |
| 文本 | `--dsw-alias-label-primary` / `-secondary` / `-tertiary` / `-caption` / `-dimmed` | :259-262, 250-253 |
| 反色文本 | `--dsw-alias-label-primary-inverted` / `-on-color` | :258 / :254 |
| 链接/品牌 | `--dsw-alias-link`、`--dsw-alias-brand-primary`、`--dsw-alias-brand-primary-invert` | :264, 203-204 |
| 按钮 | `--dsw-alias-button-primary-fill` / `-hover` / `-elevated-fill` / `-floating-fill` / `-floating-hover` / `-ghost-active-*` / `-info-fill` | :205-219 |
| 交互态 | `--dsw-alias-interactive-bg-hover` / `-active` / `-hover-accent` / `-hover-danger` / `-hover-solid` | :238-242 |
| 状态色 | `--dsw-alias-state-success-primary/secondary/tertiary`、`state-error-primary/secondary`、`state-warn-primary/secondary/tertiary/label`、`state-done-primary`、`state-idle-primary` | :287-297 |
| 卡片 | `--dsw-alias-card-fill` / `-fill-hover` / `-tile-fill` | :220-222 |
| 代码/markdown | `--dsw-alias-markdown-code-block`、`-code-block-banner`、`-inline-code`、`-tag`、`-citation` | :265-272 |
| 工具提示/悬浮卡 | `--dsw-alias-tooltip-bg` / `-label`、`--dsw-alias-hovercard-bg` / `-label-primary/secondary/tertiary`、`--dsw-alias-hovercard-state-done/error` | :226-231, 302-304 |
| Toast | `--dsw-alias-toast-bg` / `-label` / `-action` | :299-301 |
| 差异 | `--dsw-alias-code-diff-added/deleted`、`--dsw-alias-file-diff-*` | :279-286 |
| 图表/轨迹 | `--dsw-alias-chart-messages/system/tools`、`--dsw-alias-trajectory-accent` | :223-225, 305 |
| 圆角 | `--dsw-radius-xs:4px` / `-sm:8px` / `-md:12px` / `-lg:16px` / `-xl:20px` / `-panel:28px` | base.css:18-23 |
| 字体 | `--dsw-font-family`、`--dsw-font-family-brand`、`--ds-font-family-code` | base.css:7-17 |
| 动效 | `--ds-ease-in-out`、`--ds-transition-duration(-fast/-slow)` | base.css:14-17 |
| 侧栏专属 | `--dsw-specific-sidebar-fill`、`--dsw-specific-sidebar-nav-item-active(-accent)`、`--dsw-specific-sidebar-glass-fill/hover`、`--dsw-specific-sidebar-wash-top/bottom` | :317-327 区段 |

规则：
1. **禁止硬编码颜色**：slot 目录的 `CLIENT_NOTES` 明文要求用 `var(--dsw-alias-…)` 否则另一个配色方案下会坏（`slot-catalog.ts:78-80`）；`ui-plugin.md` 亦要求「继承宿主主题，只有插画可用自己的颜色」。
2. **深/浅色不用自己写 media query**：`body[data-ds-dark-theme]` 已切换同名 token，组件只写一次 `var()`。
3. **组件级派生变量**用 `--dsh-` 前缀（如 composer 的 `--dsh-composer-model-text-display`，`dsh-client-ui-conversation/src/client/contract/slots.ts:358-359`），不要污染 `--dsw-` 命名空间。
4. 非色值（圆角/间距/字号）没有全局 spacing token 表，组件 CSS 里多写具体 px；至少圆角/字体/动效走上面的变量。**原生聊天元素各自的 DOM/CSS 详见 G 节**。

### C.4 locale：命名空间 + 字典 + `t`

外部插件做法（`dsh-client-ui-workflow-run` 是现成模板）：

```ts
// locales.ts
export const NS = 'workflowRun'                       // 命名空间唯一 id
export const zh = { 'run.title': '{name}', 'run.members.one': '{count} 个成员', 'run.members.other': '{count} 个成员' }
export const en: Record<WorkflowRunKey, string> = { … }
export type WorkflowRunKey = keyof typeof zh          // key 集以 zh 为准
// index.ts
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { workflowRun: WorkflowRunKey }   // 让 PropsLocale<'workflowRun'> 有类型
}
ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), '…: dictionaries')
```

- `ctx.locale.register(ns, dicts)` 的签名：`register(ns: string, localeOrDicts: string | Record<string, LocaleDict>, dict?: LocaleDict)`（`dsh-client-locale/src/client/index.ts:403-404`）；官方在一次 `ctx.effect` 里注册全部语言（`:586-587`）。
- 组件侧：`PropsLocale<NS>` 给出 `t(key, params?)`；复数用 `.one` / `.other` 后缀 + `{count}` 占位（`locales.ts` 与 `WorkflowRunPanel.tsx:66-76`）。
- 注册 renderer 时把 `locale: NS` 放进 `register({…})` 选项，derive 出 `t`（`slots.md:95-96, 120`）。
- **包级 locale 资源**（插件在 Plugins 商店/详情页显示用，不是运行时 UI 文案）：`locale/<lang>.json`，导出路径 `"./locale/*.json"`，内容至少 `meta.title` / `meta.description`（例：`dsh-client-ui-locale/locale/en.json` 只有 `{"meta":{"title":"locale"}}`；详情页规范见 E 节）。

<a id="d-与-host-通信rpc--http--sse"></a>
## D. 与 Host 通信：RPC / HTTP / SSE

### D.0 分层（`docs/subsystems/web-client.md:11-20, 28-34`）

```
Host 业务服务/Controller  →  Typert Remote 生成物  →  client/connection（/api 载体 + 信任）  →  Client model  →  UI adapter  →  Conversation  →  Slots  →  React
```
依赖方向单向；组件永远拿不到 `ctx`、transport 或别的 feature 实现（`web-client.md:20`）。**我们的架构（Host 持有 Paseo 连接、Client 只显示）就是这条链的左边两级**：Host 侧建一个 `PaseoService`（Cordis service）持有 daemon 连接，并把它暴露成「某个传输面」，Client 侧只订阅快照。

### D.1 四条可用通道（按外部插件可行性排序）

| 通道 | 是否对第三方可用 | 鉴权 | 证据 |
|---|---|---|---|
| **① `ctx.webServer.register({kind:'exact'\|'prefix', path, handler\|resource})`** | ✔ 直接可用；`inject: ['webServer']` | **不自带**——named route 不经过 Connection 的 `/api` 信任链；需要自己调 `ctx.connection.requestRejection(req)` / `admit(req)` | `dsh-host-webserver/src/index.ts:445-457`（`register`）、`:477`（`registerFallback`）、`web-server.md` §Routes |
| **② `ctx.connection.fetch.register({path, methods, requestBody, fetch})`** | ✔ `inject:['connection']`；路径**必须在 `/api` 之下** | **自带**：Connection 先做 Host/Origin 校验 + 浏览器 cookie 认证，只有 owner Peer 能到 route，其它 principal 一律 403 | `dsh-client-connection/src/rpc.ts:155-178`（`ConnectionFetchRoute`/`HostConnectionFetch`）、`:208-212`（`HostConnectionHandle.fetch`）；README「官方 feature 用它做 session-log 下载 / 原始上传」 |
| **③ `ctx.remote.<ns>`（Typert @Remote 命名空间）** | ✘ **实际上不行**（见 D.2） | Connection 统一信任 | `api-gateway.md` §Strict generation pipeline / §SRC development fallback |
| **④ SSE（`text/event-stream`）** | ✔ 走 ①/② 自建；**没有通用封装** | 取决于 ①/② | 唯一官方实现是 HMR：`dsh-client-hmr/src/index.ts:160-200` + `src/client/index.ts:31-95` |

**结论**：v0.1.0 用 **②（`/api/paseo/...` 精确 Fetch 路由 + 流式 Response）** 最省事：白送鉴权与 Origin 校验，且返回 `Response` 可挂 `ReadableStream`，天然能做 SSE/长轮询。若需要非 `/api` 路径（例如给 `<img src>`/`<a download>` 用），再用 ①，并自行 `ctx.connection.admit()`。

### D.2 为什么第三方 `@Remote` 命名空间不可行（关键证据）

1. Remote 方法必须在 **Host 构建期**用 `@Remote`/`@RemoteScope` 标注，由 `@deepseek-ai/dsh-typert-generator` 分析 Host `ts.Program` 生成严格 descriptor/codec（`api-gateway.md` §Programming model + §Strict generation pipeline）。该 generator **不在 npm 安装树里**（`find` 只找到 `dsh-typert-protocol`、`dsh-typert-loader`、`dsh-typert-registry`）。
2. Client 侧可见方法「**limited to the Remote methods selected at generation time**」：`@deepseek-ai/dsh-api-remotes/client` 通过静态 import 逐个业务包的 `/remote` 子路径再 `ctx.remote.$mount(contribution)`（`dsh-api-remotes/src/client/index.ts:200-212`，`inject = ['remote']`）。要加命名空间，得改这个「Client composition owner」的选择清单——那是 DSH 自己的 shell，不是插件。
3. 运行期兜底（SRC fallback）只解决 Host 分发；**Client 拒绝挂载缺少严格 codec 的 SRC descriptor**，其类型/注册值只认最近一次生成的 `lib/typert.remote-client.*`（`api-gateway.md` §SRC development fallback 末段）。
4. 反向证据：官方自己的插件包（如 `dsh-client-ui-workflow-run`）也**不用**自定义 Remote，而是消费既有命名空间（`ctx.uiWorkspace.openSession`）。

### D.3 SSE 基础设施：只有一个官方先例，可直接照抄

Host 侧（`dsh-client-hmr/src/index.ts`）：

```ts
// :45-47 帧序列化
function sseData(frame: PluginsEventFrame): string { return `data: ${JSON.stringify(frame)}\n\n` }
// :160-200 路由
res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'connection': 'keep-alive' })
res.write(': connected\n\n')                      // 开流注释帧，代理/客户端立刻看到活连接
res.write(sseData({ type: 'graph', … }))          // 首帧即基线快照
res.on('close', () => { connections.delete(res) })
ctx.webServer.register({ kind: 'exact', path: EVENTS_ENDPOINT, handler: (req, res) => { … } })
```
要点：named route **先于**载体的 method gate 匹配，所以 handler 自己判 `GET/HEAD`，否则 405（`:185-192`）；`ctx.effect(() => { const disposeRoute = …; return () => { disposeRoute(); … } })` 保证卸载时移除路由。

Client 侧（`dsh-client-hmr/src/client/index.ts`）：

```ts
const source = new EventSource(EVENTS_ROUTE)      // :83 文档相对路径（EVENTS_ENDPOINT.slice(1)）
source.addEventListener('message', (event: MessageEvent<string>) => { receive(event.data) })
return () => { source.close() }                   // :87 ctx.effect 清理
// 桌面壳另走 __DSH_TRANSPORT__.fetch + response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())  (:25-42)
```
路由常量集中在一个 host-safe 的 `events.ts` 并同时导出给两端（`dsh-client-hmr/src/events.ts:44-50`），client 用 `slice(1)` 变文档相对路径。**没有** `connectStream` 之类的 shell 级封装可复用；`RemoteStream` 只属于 Typert 通道。

### D.4 官方「Host 提供数据 + Client 订阅」真实例子（可直接套用）

`docs/subsystems/client-resources.md:24-49` 的 `note` 资源 provider 是完美模板：Host 数据经 `ctx.remote.notes.read/follow` 变成 **client resource 流**，任何 slot 组件用 `useResource<'note'>(address)` 订阅，无需知道宿主实现。

```ts
declare module '@deepseek-ai/dsh-client-ui-slots' { interface ResourceProtocolMap { note: NoteView } }
export const inject = ['resources', 'remote']
ctx.effect(() => ctx.resources.register<'note'>({
  protocol: 'note',
  async *open(address, { signal }): AsyncIterable<RemoteResult<NoteView>> {
    const id = new URL(address).pathname.slice(1)
    yield await ctx.remote.notes.read(id, signal)
    for await (const change of ctx.remote.notes.follow(id, signal)) yield change
  },
}), 'my-notes: note resource provider')
```
把这个 provider 的 `ctx.remote.notes.*` 换成我们自己的 `/api/paseo/stream`（fetch + SSE）即可：`open()` 是 `AsyncIterable`，天然适配增量推送；`status: none/loading/live/failed` 四态由 `useResource` 统一呈现（`client-resources.md:57-62`）。右栏 tab 已在用同一模型（`sidebar-right.md`）。

### D.5 与本项目接线的推荐形态

1. **Host 半边**（`src/index.ts`）：`inject: ['webServer', 'connection']`；`ctx.effect(() => ctx.connection.fetch.register({ path: '/api/paseo/stream', methods:['GET'], requestBody:'buffered', fetch }))`；`fetch` 内 `new Response(readableStream, { headers:{ 'content-type':'text/event-stream', 'cache-control':'no-cache' } })`，并在 `request.signal` 上 `abort`。需要给图片/附件直链时再加 `ctx.webServer.register` + `ctx.connection.admit`。
2. **Client 半边**：一个 `ctx.resources.register` provider 把 SSE 帧转成 `RemoteResult`；聊天 node 的 renderer 只读 `node.data`，不直接碰 EventSource。
3. **Paseo 连接**保持纯 Host：Client 永远只看到「已投影的数据」（符合 `web-client.md:11-20` 的分层）。
4. 若后续要真正进 `ctx.remote`（类型化 unary），那是上游 DSH 侧的事：需要把 Paseo service 放进 DSH monorepo 并重跑 Typert 生成。

<a id="e-设置页--插件详情页机制"></a>
## E. 设置页 / 插件详情页机制

### E.1 两套机制怎么选

| 维度 | Settings 面板（`settings.section`） | Plugins 页（`plugins.*`） |
|---|---|---|
| 归属 | 「**用户偏好**」，跨会话、与插件启停无关 | 「**插件/打包体自身**」：安装、启停、该 bundle 的配置页 |
| 入口 | 侧栏脚 `sidebar.settings` → 设置对话框 → 左侧 nav | 侧栏 `sidebar.panellist` 的 Plugins 页 → 卡片 → 详情页 |
| 可见性 | 始终可见（只要插件挂载） | bundle 未安装/未启用时也可见（元数据来自 package.json/locale，不激活插件） |
| 适合 | agent 选择默认值、Paseo daemon 地址、UI 偏好、语言 | 「这个插件怎么配」：单实例配置、连接凭据、启用后引导 |
| 冗余 | 需要自己画 section 外壳 | 外壳由 Plugins 页给（标题/描述/图标/版本/badge/启停按钮） |

**建议**：`Paseo daemon 地址 / 默认 agent / 会话映射策略` 这类「一个插件一份配置」→ `<bundle>.bundle.config`（Plugins 页里、标题描述之下）；`让哪个 agent 接管默认` 这类跨插件的用户偏好 → `settings.section` 或 `settings.general.item`（单行）。

### E.2 `settings.section`（新增一个设置页）

真实注册（`dsh-client-ui-settings-models/src/client/index.ts:136-149`）：

```ts
ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'models',                      // section key，同时是 settings.section.icon 的匹配 id
  order: 10,                         // nav 位置
  label: () => t('nav'),             // thunk：locale 变了重新取，不必重注册
  inject: injected,                  // 该页私有数据/hooks
  children: {                        // 页面内部再声明子 slot（可选）
    'settings.models.provider-card': { kind: 'keyed', scope: 'root' },
    'settings.models.footer': { kind: 'list', scope: 'root' },
  },
}, ModelsSection))
```

- owner props：`SettingsSectionOwnerProps`（实际是空的 marker，页面自绘；`dsh-client-ui-settings/src/client/contract/slots.ts:57-63, 105-110`）。
- nav 图标：单独注册 `settings.section.icon`，`id` **必须等于** section 的 `id`，不匹配永不渲染；渲染点 `renderSlot('settings.section.icon', { size: 16, active }, { only: row.id, fallback: navIcon(row.id) })`（`dsh-client-ui-settings-general/src/client/SettingsRoot.tsx:92-94`）→ 组件收到 `{ size: number, active: boolean }`。
- 只要一行、不要整页 → `settings.general.item`（`{ kind:'list', scope:'root' }`，owner props 为空，行自绘，`slots.ts:85-99`）。
- Settings 面板的 shell 文案全部来自 slot（trigger/header/action/close），官方 shell「零自带 copy」（`dsh-client-ui-settings/src/client/contract/slots.ts:1-11`）。

### E.3 `plugins.bundle.config`（bundle 自己的配置页）

真实注册（`dsh-experimental-client-ui-cot-translation/src/client/mount.ts:105-112`）：

```ts
const scope = ctx.configForms.get<MyPreferences>('my-plugin')      // :79 取 Config 表单 scope
ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
  name: 'plugins.bundle.config',
  key: '@local/my-bundle',                 // ★ bundle 的 npm 包名（不是 UI 包名）
  locale: NS,
  inject: () => ({ ...form.inject(), hooks: { ...form.inject().hooks, availableProviders }, refresh }),
}, MySettings))
```

- 位置：bundle 详情页里、描述与行列表之间，**仅 `view:'page'`**（`dsh-client-ui-plugin-manager/src/client/slot-contract.ts:156-160`）。
- owner props `PluginConfigViewProps`：`{ view:'page'|'summary', form: ConfigPageForm }`，`ConfigPageForm = { state: ConfigFormSnapshot, mutate(ops, expectedRevision) }`（同文件 `:190-199`）。Host 侧校验完整 Config 并走 ConfigEditor + volatile HMR（`docs/cookbook/adding-a-settings-card.md:40-42`）。
- key 用 `ctx.configForms.get(ns)` 的 `ns` 对应 Host Config 命名空间；写入用 `form.mutate`，不要自己造 HTTP。
- 行级配置（一个 bundle 有多行）用 `plugins.row.config`，key=`` `<pkg>#<rowId>` ``（`slot-contract.ts:161-167`）。
- 官方插件自己的设置卡（不属于某个 bundle）用 `plugins.item`，key 域为 list（`id` 自定义），由 `ctx.configForms.whileServed` 控制生命周期（`adding-a-settings-card.md:72`）。

### E.4 其它插件页座位

| 座位 | 用途 | owner props |
|---|---|---|
| `plugins.detail.actions` | 详情页头部、启停/卸载按钮之前 | `PluginDetailProps`：`subject:{kind:'bundle',pkg}\|{kind:'row',pkg,row}\|{kind:'item',id}`；无对应 subject 返回 `null` |
| `plugins.detail.badge` | 标题旁的 Tag（版本/beta 之后） | 同上 |
| `plugins.detail.section` | 页面内容之下的整段 | 同上 |
| `plugins.tab` | Plugins 页顶部新 tab（如 Discover） | `PluginTabProps`：`label`/`order`/`install`/`update` |
| `settings.plugins.tab` | **Settings → Plugins** 区的 tab | 空 marker |
| `plugins.add.actions` | Add plugin 菜单行（72px 高，标题+两行描述） | `{ onDismiss }` |

示例（`adding-a-settings-card.md:49-53`）：

```tsx
ctx.slots.inject('plugins.detail.badge', () => ctx.slots.register({
  name: 'plugins.detail.badge', id: 'acme-update', locale: 'acmeUpdate',
}, ({ t, subject }) => subject.kind === 'bundle' && hasUpdate(subject.pkg) ? <Tag tone="info">{t('update')}</Tag> : null))
```

### E.5 交付物清单：`icon.svg` / `docs/DETAIL.md` / `docs/preview.svg` / locale

来源：`dsh-doc` skill `references/host-plugin.md`「Display metadata, detail document, and icon」与 `references/plugin-details.md`。

| 交付物 | 规范 |
|---|---|
| `package.json` | `exports` 增加 `"./icon": "./icon.svg"`（或包根字段 `icon`，优先级更高）与 `"./locale/*.json"`；`files` 必须含 `locale/*.json`、`docs`、`icon.svg`、patch 与全部运行时文件 |
| `icon.svg` | 原创或有再分发许可；SVG/PNG/JPEG/WebP ≤ **256 KiB**，必须在包内（绝对路径/URL/出包软链被拒） |
| `locale/en.json` | `{"meta": {"title","description","detail":"docs/DETAIL.md"}}`；`meta.title/description` 是 Plugins 卡片与详情页正文文案（不激活插件即可读） |
| `locale/zh.json` | 同上 + `"detail": "docs/DETAIL.zh.md"`（无该语言时按语言链回退英文，再回退 README） |
| `docs/DETAIL.md` | **只允许一行图片**：`![功能结果](preview.svg)`；把功能/用法/限制写进 `meta.description`，不要在图下写标题或安装说明 |
| `docs/preview.svg` | 自包含 SVG，`width="640" height="300" viewBox="0 0 640 300"`；重要内容距边 ~32 单位；禁 `text`/`foreignObject`/脚本/远程资源/样式表；可用 base64 PNG/JPEG/WebP 嵌品牌资源；浅深色都可读；≤5 MiB/图（Host `pluginManager.detailImageMaxBytes`），建议变体合计 ≤1 MiB |
| 失败模式 | `meta.detail` 路径非法/文件缺失/超 `pluginManager.detailMaxBytes`（默认 1 MiB）→ 详情区显示错误 + Retry，**不回退** README |

`DETAIL.md` 是「一图流」，页面把 `meta.description` 作为正文。图片按语言分文件（`preview.zh.svg`）。

<a id="f-用户提问与审批的原生渲染链路"></a>
## F. 用户提问与审批的原生渲染链路

### F.1 服务端：`ctx.userQuestions.ask()`（`docs/subsystems/user-questions.md:278-291`）

```ts
async ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer>
// request = { questions: AskUserQuestionItem[], agent?: Agent, signal?: AbortSignal }
// AskUserQuestionItem = { id, question, detail?, header?, options?, multiSelect?, intent? }
type AskUserQuestionIntent =
  | { kind:'plan-review'; approve: string; callId?: ToolCallId }
  | { kind:'approval'; approve: string; reject: string; always?: string;
      subject?: { name: string; icon?: string };
      display?: { question:{en,...}, detail?:{...}, approve?:{...} } }
```

- 语义只是**展示**差异：`intent` 不改变协议与答案编码（同文件 :23-31）。
- `intent:'approval'` 硬约束：单问题、阻塞、必须带 detail、`approve/reject/always` 三个标签且覆盖选项集；拒绝多选与 timed wait（:23-27）。
- `ask()` 的 agent 校验：必须传入**该 Session 的 live 根 agent 实例**；子代理来源直接 `DELEGATED_CALLER`，过期实例 `CALLER_NOT_LIVE`（:278-290）。
- 分发是 **agent-scoped waterfall** `user-questions/request`（`Scoped<Agent>`，`:305-320`）：只有同一 agent 作用域的 answerer 收得到；没人回答则请求挂起（浏览器端可 `next()` 放弃）。

### F.2 浏览器端：谁渲染

| 环节 | 包/文件 | 证据 |
|---|---|---|
| 收到 waterfall | `ctx.remote.$on('user-questions/request', handler)`，`this` 为 Session 作用域 Context | `dsh-client-ui-user-questions/src/client/index.ts:401-403` |
| 取 session | `const sessionId = ctx.sessions.scopeOf(owner)`；`undefined` → `next()`（不接管） | 同文件 `:215-216` |
| 审批卡 | `client-ui-approval`：`conversation.approval.card`（**Factory**，scope session，children 含 `conversation.approval.detail`）+ 把 `ApprovalPanel` 注册进 `conversation.composer`（chain，`priority:1`，`select` 认 `PendingApproval`） | `dsh-client-ui-approval/src/client/index.ts:93-106`；`ApprovalPanel.tsx:9-12` |
| 提问卡/计划评审卡 | `client-ui-user-questions`：`QuestionComposer` 注册进 `conversation.composer`（`select` 认 `PendingQuestion`，`store: questionDraftStore`，children 含 `conversation.plan-review.actions`） | `dsh-client-ui-user-questions/src/client/index.ts:382-393` |
| 计划评审的「打开计划」按钮 | `PlanReviewOpen` 注册进 `conversation.plan-review.actions`（list） | `slot-catalog.ts:1892` |
| 迟到回复/已答卡片 | `QuestionReplyView` 注册进 `conversation.chat.node` 的 `key:'question-reply'` + 两个 Definition（`questionReplyDefinition`/`answeredQuestionDefinition`） | 同文件 `:394-400` |
| 答案回传 | `ctx.remote.userQuestions.answer(sessionId, callId, answer)` / `attachWait(...)`（Host 侧 `@Remote answer`、`@Remote({mode:'stream'}) attachWait`） | `dsh-client-ui-user-questions/src/client/index.ts:208-235`；`user-questions.md:236-276` |

**关键结构**：提问/审批**不是聊天流里的卡片**，而是**接管 composer**（`conversation.composer` 是 `chain`，`select` 返回非 null 就替换整个输入区）；只有「迟到回复」才是 Chat 行（`question-reply`）。这解释了为什么 `conversation.approval.detail` 挂在 `conversation.approval.card` 这个 Factory 下，并且 owner props 只有 `{callId}`（用于把详情关联到已流出的工具卡，`ApprovalRequest` 刻意不重复携带参数，`approval.md:56-60`）。

### F.3 卡片长什么样（DOM/CSS）

- `ApprovalPanel` 极薄：只调 `props.renderFactorySlot('conversation.approval.card', {...})`（`ApprovalPanel.tsx:9-20`），真正的视觉在 `ApprovalCard.tsx` + `ApprovalCard.module.css`（同目录）。要「像原生」就复用同一批 `--dsw-alias-*` token（G 节）而不是复制 DOM。
- `QuestionComposer`/`PlanReviewPanel` 各自带 `.module.css`，走 composer 区宽度。
- **第三方插件完全没有必要重画**：要复用原生审批卡，只需在 Host 侧用某个 live DSH agent 调 `ctx.userQuestions.ask({intent:'approval', …})`；浏览器已有的 `client-ui-approval` 会接管 composer 并渲染官方卡片。

### F.4 对我们（Paseo 外部 agent）的可行路径

| 目标 | 做法 | 约束 |
|---|---|---|
| 复用原生审批 UI | Host 侧由 **DSH 内一个 live 根 agent**（例如我们自己的 connector 工具的执行上下文）调用 `ctx.userQuestions.ask({ questions:[…], intent:{kind:'approval',…}, agent })` | `agent` 必须是该 Session 的精确 live 实例；`u-questions` 会把它投影进浏览器所属 Session Context |
| 复用原生提问 UI | 同上，`intent` 省略即普通问题列表 | 需要 Session 在前台/可投递（`SessionPendingInteractionMap` 投影到该 session） |
| 让外部 agent 的审批「像 DSH 的」 | 由 Host 桥接：Paseo 侧审批请求 → 调 `ctx.userQuestions.ask(intent:'approval')` → 把答案回传 Paseo | 需要 DSH agent 存在（可以是一个只做转发的隐藏 agent）；且 `ask()` 的调用栈必须在该 agent 的 scope 内 |
| 纯第三方自定义卡片 | 注册 `conversation.composer`（chain，`select` 认自己的 pending 类型） | 会与官方 chain 竞争：`select` 返回非 null 时**整个 composer 被替换**，风险高；`priority` 决定先后（`slots.md:63, 69`） |
| 只加按钮 | `conversation.plan-review.actions`（list） | 只在 plan-review composer 出现时有意义 |

**结论**：v0.1.0 不要自绘审批/提问卡；把 Paseo 的审批流经 Host 桥到自己 agent 的 `userQuestions.ask` 即可 100% 原生。

<a id="g-原生聊天元素视觉契约"></a>
## G. 原生聊天元素视觉契约

### G.1 谁渲染什么（`dsh-client-ui-chat/src/client/chat/register-node-renderers.ts` 是权威映射）

| 元素 | kind（`conversation.chat.node` key） | 渲染组件 | 包/文件 | 关键子 slot |
|---|---|---|---|---|
| 用户消息/steering | `user` / `steering` | `UserMessageNodeView` | `chat/MessageItem.tsx` | `user` 拥有 `conversation.chat.user.before`(chain) + Factory `conversation.chat.user.content` |
| assistant 正文 | `assistant-step` | `AssistantNodeView` → `AssistantMarkdown` | `chat/AssistantNodeView.tsx`、`AssistantMarkdown.tsx`、`AssistantMarkdown.module.css` | 拥有 `conversation.chat.reasoning.body`(single) 与 `conversation.chat.message.images`(single) |
| 推理（Think） | 同一 `assistant-step` 内 | `DefaultReasoningBody` + `ReasoningContent` | `chat/ReasoningContent.tsx`、`ReasoningRow.module.css` | Factory `conversation.chat.reasoning.content`（scope root） |
| 工具卡 | `tool-call` | `ToolCallTree`（client-ui-tool） | `dsh-client-ui-tool/src/client/tool/ToolCallTree.tsx` + `components/ToolRow.tsx`/`ToolDetails.tsx` | 拥有 `tool.call.toolview`(keyed，按工具名) 与 `tool.call.images` |
| 回合尾 | `turn-tail` | `TurnTailNodeView` | `chat/TurnTailNodeView.tsx` + `.module.css` | 拥有 `conversation.chat.turnTail`(list) + `conversation.chat.assistant-actions`(list) |
| 命令 | `command` / `command-input` | `CommandNodeView` / `GoalCommandInputView` | `chat/CommandNodeView.tsx`、`chat/GenericCommandCard.tsx` | 拥有 `conversation.chat.commandview`(keyed) |
| 压缩 | `compaction` / `manual-compaction` | `CompactionNodeView` / `ManualCompactionNodeView` | `chat/MessageItem.tsx`、`CompactionCommandCard.tsx` | — |
| token 用量（会话级） | —（不在 chat flow） | `UsagePill` 注册进 `conversation.composer.dock` | `chat/StatsPills.tsx:297`（`apply.ts:349`） | — |
| token 用量（回合级） | `turn-tail` 内 | `TurnUsagePanel` + `conversation.chat.turnTail` 的 `TurnUsage` 贡献 | `chat/TurnUsagePanel.tsx` | — |
| **上下文环** | — | `ContextMeter`（SVG ring + 百分比） | `dsh-client-ui-conversation/src/client/skeleton/ContextMeter.tsx:17,113-119`，在 `InputBar` 内渲染（`InputBar.tsx:600`） | 数据来自 `contextPressure`/`contextBreakdown` 投影（依赖 `dsh-token-meter`） |
| 审批卡 | —（接管 composer） | `ApprovalCard`/`ApprovalPanel` | `dsh-client-ui-approval/src/client/{ApprovalPanel,ApprovalCard}.tsx` | 拥有 `conversation.approval.detail` |
| 提问卡/计划卡 | —（接管 composer） | `QuestionComposer`/`PlanReviewPanel` | `dsh-client-ui-user-questions/src/client/*` | `conversation.plan-review.actions` |
| 迟到回复 | `question-reply` | `QuestionReplyView` | 同包 | — |
| 错误/最大 token/重试 | `turn-error`/`turn-max-tokens`/`model-retry` | `TurnErrorNodeView` 等 | `chat/MessageItem.tsx` | — |

### G.2 排版轴与尺寸（真实数值）

| 变量/规则 | 值 | 出处 |
|---|---|---|
| `--dsh-content-font-size` | 默认 `14px`（Settings 字号偏好发布到 body） | `AssistantMarkdown.module.css:1-11` |
| `--dsh-content-font-size-secondary` | 默认 `13px`（图表/工具摘要/推理） | 同上；`ToolRow.module.css:1-8` |
| assistant 正文 | `font-size: var(--dsh-content-font-size,14px)`；`line-height: calc(24px + var(--dsh-content-font-delta,0px))`；`color: var(--dsw-alias-label-primary)`；块间距 `--dsh-assistant-block-gap:16px`（reasoning group 内 4px） | `AssistantMarkdown.module.css:9-27` |
| 消息列宽 | `--dsh-chat-content-width`，默认 `748px`；用户气泡 `max-width: min(calc(var(--dsh-chat-content-width,748px) * 0.702), 82%)` | `MessageItem.module.css:9-20` |
| 用户气泡内间距 | 行 gap `6px`，栈 gap `8px` | 同上 |
| 工具摘要行 | 单行 24px：`[16 leading] gap6 [title 13/24] gap8 [2×2 dot] gap8 [summary 省略号]`；`summary` 13px/24px；`sep` 2×2px `border-radius:1px`、`background: var(--dsw-alias-label-caption)` | `ToolRow.module.css:1-45` |
| 状态胶囊 | `padding:1px 8px`；`border-radius: var(--dsw-radius-sm)`(8px)；`font-size: calc(secondary - 1px)`；`line-height: calc(20px + delta-secondary)`；`font-variant-numeric: tabular-nums`；`color: var(--dsw-alias-label-tertiary)` | `StatsPills.module.css:1-30` |
| 上下文环 | SVG `viewBox` 14×14、`stroke-width:2`、`r=5.5`；`strokeDasharray = C*percent/100, C` | `ContextMeter.tsx:17-19,113-119` |
| 折叠行（DisclosureRow） | 24px 行高，随字号轴缩放 | `ToolRow.module.css:1-8` 注释 + primitives |
| 回合尾 | root `display:flex; column; gap:16px`；actions `margin-top:4px; margin-left:-6px` | `TurnTailNodeView.module.css:1-12` |
| 圆角 | 8px(`--dsw-radius-sm`，最常用 8 次)、16px(`-lg`)、20px(`-xl`)、12px(`-md`)、28px(`-panel`) | chat CSS 统计 + `base.css:18-23` |

### G.3 Chat 区最常用的语义 token（按出现次数，`dsh-client-ui-chat/src/client/chat/*.css`）

| token | 次数 | 典型用途 |
|---|---|---|
| `--dsw-alias-label-tertiary` | 28 | 摘要、次要说明、胶囊文字 |
| `--dsw-alias-label-secondary` | 20 | 次级正文 |
| `--dsw-alias-label-caption` | 11 | 最弱标注、分隔点 |
| `--dsw-alias-interactive-bg-hover` | 8 | hover 底色 |
| `--dsw-alias-label-primary` | 7 | 正文主色 |
| `--dsw-alias-border-l2` / `-l1` | 5 / 4 | 分隔线、卡片描边 |
| `--dsw-alias-state-error-primary` | 3 | 错误行 |
| `--dsw-alias-state-business-primary` | 3 | 业务强调（DeepSeek 蓝） |
| `--dsw-alias-markdown-code-block` | 3 | 代码块底 |
| `--dsw-alias-bg-base` / `-bg-layer-1` | 2 / 1 | 底色 |
| `--dsw-alias-turn-trigger-bg(-hover)` | 1 / 1 | 回合触发器 |

工具区额外用到 `--dsw-alias-state-success-primary`、`state-warn-primary/label`、`border-l3`、`button-floating-fill/hover`（`client-ui-tool/src/client/tool/components/*.css`）。

> ⚠️ 少数 token（如 `--dsw-alias-separator-primary`）**不在** `design-platform.css` 里——它们由上游 deepsuite 主题提供（`base.css:1-4` 注释说明 base 变量来自上游）。使用前先在 `design-platform.css` 里确认存在，否则在精简部署里会取不到值。

### G.4 让自定义节点「看起来原生」的最小清单

1. 外层不要画卡片边框：原生 assistant/工具行都是**无边框裸行**（靠 24px 行高 + 16px 块间距分隔）；只有 `bg-layer-*`/`border-l*` 明确的卡片（审批/提问/命令/压缩）才用圆角 + 描边。
2. 字体只读 `--dsh-content-font-size` / `--dsh-content-font-size-secondary`，行高用 `calc(24px + var(--dsh-content-font-delta, 0px))`，否则设置里的字号偏好对你不生效。
3. 颜色只用 `--dsw-alias-*`；状态用 `state-*`；不要碰 `--dsw-static-*`（原始色板，深色模式下不会换）。
4. 图标尺寸：nav/行内 16px（`settings.section.icon` 渲染 `{size:16}`）、`IconCloseOutlineRegular size={14}`、侧栏 artwork 22–26px（见 C.2）。
5. 交互态：hover `--dsw-alias-interactive-bg-hover`，选中 `--dsw-alias-interactive-bg-hover-solid` / `border-selected`。
6. 折叠/展开直接复用 `DisclosureRow`（`client-ui-primitives`），行高与 leading glyph 会自动跟随字号轴。

<a id="h-会话头侧栏标识-agent"></a>
## H. 会话头/侧栏标识「这个会话连的是哪个 agent」

### H.1 三个候选位置

| 位置 | slot | kind/scope | owner props | 适合 |
|---|---|---|---|---|
| 会话头（标题右侧按钮组） | `conversation.session.header.actions` | list / session | 空 marker（组件靠标准 props） | **首选**：Tag/按钮显示 agent 名，点开菜单切 agent |
| 会话头右端单控件 | `conversation.session.header.corner` | single / session | 空 marker（渲染空则不占位） | 一个纯图标/状态点（右侧栏按钮已占，谨慎） |
| 会话头工具区（更靠右） | `conversation.session.header.utilities` | list / session | 空 marker | 次要操作（设置/打开 Paseo 面板） |
| 会话头标题替换 | `conversation.session.header.lineage` | single / session | `{lineageSessionId, displayTitle, openTitle?}` | 把标题换成「agent · 标题」；风险：标题区裁剪、浮层要 portal |
| 侧栏会话行 | `sidebar.session.row.trailing` / `.leading` / `.hover` | list / **root** | trailing: `{sessionId}`；leading: `{sessionId}` | 列表里就能看出 agent（小图标/色点） |
| 右栏页签 | `sidebar.right.pane.tab` | keyed / session | tab 记录 | 显示该 agent 的详细状态 |

注册示例（结构同 `slots.md:29-52`）：

```tsx
// 组件：只用标准 props（session 作用域自动带 useSession/useProjection/useAccess）
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
export type AgentBadgeProps = PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<'paseo'> & { agentInfo: (sessionId: string) => AgentBinding | undefined }

function AgentBadge({ sessionId, t, agentInfo }: AgentBadgeProps) {
  const binding = agentInfo(sessionId)                 // 来自注册 inject，不直接读 ctx
  if (binding === undefined) return null
  return <Tag tone="info">{binding.agent}</Tag>        // Tag 来自 ui-primitives
}

export function apply(ctx: ClientContext) {
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'agent-badge', order: 100, locale: NS,
    inject: () => ({ agentInfo: (id: string) => bindings.peek(id) }),
  }, AgentBadge))
}
```

要点：
- `conversation.session.header.actions` 的 owner props 是空 marker（`conversation/slots.ts:421-424`），**不要**期望 owner 传 agent 信息；数据只能来自你自己的 Cordis 服务/资源，通过 `inject` 或 `useResource` 进组件（`slots.md:126-132`：注册 `inject` 是 feature 私有数据的正规入口）。
- 头部的 actions 区**溢出会被裁剪并渐隐**，浮层必须 portal 到 body（`conversation/slots.ts:253`）。
- 侧栏 `sidebar.session.row.trailing` 是 root 作用域、owner 显式给 `sessionId`（`slot-catalog.ts:5266-5292` 的 `SessionRowTrailingOwnerProps`），适合放 8–12px 的 agent 色点或 16px 图标；它不绑定 Session 上下文，因此只能用 `useSessions` 这类 root 级 hooks。
- 选择「切 agent」的下拉：优先用 `Menu`/`MenuSurface`/`MenuItemButton`（primitives），或用 `select` 型连锁座位挂到 `conversation.input.model.options`（那是 list，由 model 选择器声明，语义偏模型而非 agent，不建议）。

### H.2 数据从哪来

`useProjection(key)` 只能读 DSH Session 的投影键（Host 侧 `session-projection` 注册的），第三方无法凭空虚造；因此 v0.1.0 走**我们自己的状态源**：
1. Host 侧 `PaseoService` 维护 `sessionId → agent binding`，经 D.3 的 SSE/Fetch 推到浏览器；
2. 浏览器侧用 `ctx.resources.register` 把它变成资源流（D.4），组件用 `useResource<'paseo'>('dsh-resource://paseo/session/<id>')` 订阅；
3. 注册 renderer/entry 时用 `inject` 暴露「按 sessionId 查」的纯函数给组件（组件不持有 ctx）。

<a id="i-待实测确认清单"></a>
## I. 待实测确认清单（本手册未验证项）

| # | 待验证 | 建议验证方法 |
|---|---|---|
| 1 | 第三方 key `'paseo-...'` 能否真正被 Chat flow dispatch（`ChatNodeKind` 是编译期 union；运行期 slot 只认字符串） | 本机装一个最小插件：`declare module` + `events.register` + `slots.register(key)`，看浏览器 half 加载报告（`cordis_inspect what:"client"`/`what:"temporary"`）与页面是否出现该行 |
| 2 | 外部仓库如何产出 lazy-CJS bundle（`window.__ModuleLoader__.load({id,factory})`） | 照抄 `dsh-client-ui-workflow-run/lib/client.js` 的产物形态；DSH 的 `clientBundle` tsdown preset 未发布（`adding-a-settings-card.md:60`） |
| 3 | `ctx.connection.fetch.register` 的 `fetch` 能否直接返回 `text/event-stream` 的流式 `Response`（浏览器 `fetch` 逐帧读） | 写一个 `/api/paseo/stream` demo，用 `curl -N` + 浏览器 `response.body.getReader()` 验证；同时确认 `/api` 前缀规则与 `requestBody:'buffered'` 不影响 GET |
| 4 | `ctx.webServer.register` 的 named route 是否真的绕过 `/api` 鉴权（预期：绕过，需要自己 `admit`） | 未带 cookie 请求自定义路由，观察 200/401；再调 `ctx.connection.requestRejection(req.headers)` 对比 |
| 5 | `useResource` 自定义 protocol 在 slot 组件里是否自动可用（`ResourceProtocolMap` 声明合并 + `ctx.resources.register`） | 按 `client-resources.md:26-49` 实现 provider，在 `conversation.chat.node` 渲染器里 `useResource<'paseo'>()` |
| 6 | `--dsw-alias-separator-primary` 等「上游 base 变量」在精简部署是否可用 | 在浏览器 devtools 里 `getComputedStyle(document.body).getPropertyValue('--dsw-alias-separator-primary')` |
| 7 | `conversation.chat.node` 自定义渲染器能否再声明**自己的**子 slot（新 SlotMap key） | `slots.md:23, 226` 说「一个声明只能有一个 live owner」，需实测新 key 是否可在第三方包声明并被 `renderSlot` |
| 8 | `intent:'approval'` 的 `ask()` 从第三方 Host 插件调用时，是否需要额外的 scope/权限 | 用 `ctx.userQuestions.ask({agent, intent:{kind:'approval',…}})` 实测 `CALLER_NOT_LIVE`/`DELEGATED_CALLER` 边界 |
| 9 | `plugins.bundle.config` 的 key 用「bundle 包名」而 UI 在另一个包：安装后详情页是否真能挂上 | 用两个包（bundle + client-ui）本地安装验证（`plugin-details.md` 也是要求目视验证） |
| 10 | `dsh.client.external` 对 `@deepseek-ai/dsh-client-ui-primitives` 是否需要（预期不需要，seed 已有） | 打包后看 boot 图谱行是否带 `external`，以及控制台是否有 “externals drift” 报错 |
| 11 | 第三方自定义 `paseo/*` 持久事件在 **Web 客户端历史重放**中是否原样到达（含 `SessionEventMap` 声明合并、`ignorable` 语义、compact/packed 打包路径） | Host 侧 append 一条自定义事件 → 刷新页面看历史窗口里是否仍有该事件、Definition 是否重放出同一节点 |
| 12 | `ctx.uiConversation.events.register` 的 `kind` 与 `conversation.chat.node` 注册 key 不一致时的表现（预期：JsonBlock 降级） | 故意错配一次，确认降级行为与 `message.unknownSurface` 文案 |
| 13 | 自定义事件是否必须走「Turn 边界」才能进 Chat flow（`anchorSeq`/`location` 与已有 Turn 的关系） | 在无 Turn 的会话里 append 自定义事件，看 `buildViewNode` 的 `location` 是否 `unresolved` 仍能渲染 |

<a id="j-引用索引"></a>
## J. 引用索引（按主题）

| 主题 | 文件 |
|---|---|
| Slot 目录全集（113 项，含 kind/scope/owner props/occupants/replaceRisk/example） | `dsh-cordis-client-runner/src/client/slot-catalog.ts` |
| Slot 概念、基数、作用域、hoc、标准 props、会话层级树 | `docs/subsystems/slots.md` |
| Conversation 数据模型、Definition 契约、可重放事件族、groupTree | `docs/subsystems/conversation.md` |
| Chat keyed renderer 注册的官方活样板 | `dsh-client-ui-workflow-run/src/client/{index.ts,workflow-definition.ts,WorkflowRunPanel.tsx}` |
| Chat 全部官方渲染器注册 | `dsh-client-ui-chat/src/client/chat/register-node-renderers.ts` |
| Chat slot 契约 | `dsh-client-ui-chat/src/client/contract/slots.ts`、`chat-nodes.ts` |
| Conversation slot 契约 | `dsh-client-ui-conversation/src/client/contract/slots.ts` |
| uiConversation 服务（events/views/groups/userText/interactions） | `dsh-client-ui-conversation/src/client/conversation/assembly.ts:203-310` |
| 主题 token | `dsh-client-ui-theme/src/styles/{design-platform.css,base.css}` |
| 客户端模块表 / lazy-CJS / 种子模块 | `dsh-client-modules/src/client/manifest.ts`、`dsh-web-frontend/dist/assets/index-*.js`（`function qJ`） |
| Web 客户端分层与数据路径 | `docs/subsystems/web-client.md` |
| Remote / Typert 生成 | `docs/api-gateway.md` |
| Connection 信任、`/api`、exact Fetch 路由 | `dsh-client-connection/README.md`、`src/rpc.ts` |
| Web server 路由 | `dsh-host-webserver/src/index.ts`、`docs/subsystems/web-server.md` |
| SSE 官方实现 | `dsh-client-hmr/src/{index.ts,events.ts,client/index.ts}` |
| Client resource 模型 | `docs/subsystems/client-resources.md` |
| 设置页/卡片 | `docs/subsystems/settings.md`、`docs/cookbook/adding-a-settings-card.md` |
| Plugins 页与详情页 | `dsh-client-ui-plugin-manager/src/client/slot-contract.ts`、`dsh-doc/references/{host-plugin.md,plugin-details.md}` |
| 提问/审批 | `docs/subsystems/user-questions.md`、`docs/subsystems/approval.md`、`dsh-client-ui-user-questions/src/client/index.ts`、`dsh-client-ui-approval/src/client/index.ts` |
| 插件开发总则 | `dsh-doc/references/{ui-plugin.md,host-plugin.md,plugin-details.md,artwork.md,practices.md}` |









<a id="k-v020-控制面投影"></a>
## K. v0.2.0 追加：把 agent 的真实控制面投影进原生 UI

本节是在 v0.1.0 交付后、按用户实测反馈做第二轮源码研究得到的结论。它回答的不是"哪个槽能放东西"，而是**"哪些原生面可以整站接管、哪些只能增量自绘、哪些必须写回原生事件"**——这三类的边界决定了 v0.2.0 的每一条实现路径。

### K.1 single 槽只能替换，不能叠加

`dsh-client-ui-renderer/src/client/scoped-slots.tsx:1438-1441` 对 single 槽只渲染 `entriesOfSlot(key)[0]`；`priority` 小者在前，**重复 rank 直接抛错**，并且**没有 per-session 回退**（即成员不能"这个会话我不显示、让原生显示"）。因此：

- `conversation.input.model`、`conversation.input.permission` 这类 single 槽，第三方要改内容只有一条路——整站替换（`priority: -10`），并且在组件内自己把"不属于我的会话"按原生等价实现画回来。
- 官方先例：`dsh-experimental-liveshare/src/client/viewer-model.tsx:199-213`、`viewer-permission.tsx:82-89` 正是用 `priority:-10` 接管这两个槽做只读视图。这说明"替换"是官方认可的形态，前提是**不丢原生能力**。
- 反面对照：`conversation.input.activity` 也是 single，所以任何"再多一个状态药丸"都要放进 `conversation.input.left`（list）而不是挤占它。

### K.2 factory 槽：复用官方组件本体

`renderFactorySlot(name, props)` 不需要声明 `children`，是官方给插件"复用某个槽的官方实现"用的入口。对我们最有价值的是审批卡：

- `dsh-client-ui-approval/src/client/contract/slots.ts:206-230` 的 `ApprovalCardInput` 是审批卡的全部输入（`title/description/warning/subject/callId/allowLabel/canAnswer/onAllow/onReject/onAlways`）。
- `dsh-cua/src/client/mount.ts:39-46` 是先例：插件自己 `registerPendingInteraction`，接管 `conversation.composer` 链，再 `renderFactorySlot('conversation.approval.card', …)` 把官方卡片画出来，body 自己加。我们照此实现"工具权限/计划/问题/切模式"四合一卡片（ADR-015）。
- 结论：**能复用组件本体的，不要重画**；只有卡片 body（计划 markdown、问题表单）需要自绘。

### K.3 结构投影应写回原生 session 事件，而不是自绘行

v0.1.0 用插件自有 log-only 事件画计划行（ADR-007）。研究后确认有更好的路径：原生结构由**投影折叠日志**产生，插件只要写对事件即可获得"刷新后仍在""与原生 dock 一致"的全部好处。

| 想显示 | 写什么事件 | 谁折叠 | 关键约束 |
|---|---|---|---|
| TODO 列表 | `todo/write { todos: TodoItem[] }`（`dsh-tool-todo/src/types.ts:26-30`） | `dsh-tool-todo` 的 projection（`src/index.ts:124-135`） | 最新写入胜；**`turn/start` 会清空**，所以每个 step 开始要重放一次 |
| 子 agent 目录 | `subagent/catalog`（`dsh-subagent/src/catalog.ts:32-54`，`SUBAGENT_CATALOG_VERSION = 3`） | `dsh-subagent` 的 catalog projection | 行是只读叶子；`mode:'external'` 是一等公民；v3 的 `name` 必须满足 `/^[a-z][a-z0-9-]{0,31}$/`、不等于 `lead` |

这两类事件**不在本插件的依赖里**，所以类型声明要本地 `declare module '@deepseek-ai/dsh-session/types'` 合并（`src/host/native-events.ts`），形状逐字复制并在注释标来源；运行期写入仍是普通 `session.append`，未知类型才会让会话拒绝重载，而这两个是已发布类型。

### K.4 输入入口：`/` 是组合式菜单，`+` 是命令源

- `dsh-client-ui-input-trigger/src/client/contract.ts`：`/`、`@` 各自合并多个 source，第三方可注册自己的 source（唯一 `name`、`order`、`candidates(session, req)`、`onPick` 返回 `{text}` 插入/`'handled'`/`{claim}`）。所以"弹出 agent 侧命令"应**新增一个 source**，而不是替换命令弹窗。
- `dsh-client-ui-skill/src/client/index.ts:167-234` 的 `skill` source 显示 `skills/list`，而 `dsh-api-session-controller/src/skill-catalog.ts:55-85` **先解析 preset-scoped registry**：预置里挂一个空的 scoped `@deepseek-ai/dsh-skill`，AAID 会话的 `skills/list` 就是空——这是"关掉 DSH 内置 office skill"的正解，而不是过滤别人的 source。
- `+` 菜单只列 `command` 源；第三方行用 `ctx.commandUi.register`（`dsh-client-ui-commands/src/client/contract.ts`），客户端命令可直接 `ui: PopupSelectSpec | ActionSpec`，但**名字重名会抛错**，这也是我们不用"替换 `/model`"方案的原因（ADR-013 用纠正选择代替）。

### K.5 附件：投影前捕获是唯一入口

`dsh-llm/src/index.ts:1116-1119` 会把 `FileBlock` 投影成句柄文本再交给适配器，所以适配器**永远看不到真实附件**；而 `llm/stream` waterfall（`:1193-1199`）拿到的是**投影前**的 `GenerateOptions`，其中 `ImageBlock{attachment: ImageAttachmentRef}`、`FileBlock{attachment: FileAttachmentRef}` 都还在。可用宿主服务：`ctx.attachments.readImage/readFileStream/fileHostPath/imageHostPath/imageLimits`。这是"附件发过去 agent 看不到"的唯一正解（ADR-016）。

### K.6 会话控制面的其余入口（速查）

| 需要 | 公共入口 | 备注 |
|---|---|---|
| 换模型/思考档 | `ctx.modelDirectories.directoryFor(id).select(...)`（非 AAID）/ 我们的 `POST /aaid/action` → SDK `setModel`（AAID） | 同一 agent 内换模型，不换 agent |
| 换权限 | `sessions.binding(id).session.command('/permission <preset>')`（非 AAID）/ agent 自己的 mode（AAID） | DSH 沙箱权限不约束外部 agent |
| 新建会话 | `ctx.sessions.create({workspaceId?, cwd?, sessionId?, agentPreset?})` | 客户端侧有；Host 侧是 `agents.createSession` |
| 打开会话 | `ctx.uiWorkspace.openSession(sessionId)` | 官方先例 `dsh-client-ui-chat/src/client/apply.ts:310` |
| 原生审批 | `ctx.approval.request(...)` | 官方卡片的宿主入口；插件自发布走 `registerPendingInteraction` |
| 计划审阅 | `ctx.userQuestions.ask({intent:{kind:'plan-review'}})` | 只有 Approve / Request changes 两种结果，所以"Implement/Reject"语义要自绘 body |

### K.7 本轮仍未验证的项

| # | 待验证 | 影响 |
|---|---|---|
| 1 | 本地 `declare module` 与真实包的声明在**同一 DSH 进程**里相遇时是否会冲突（两者声明同一个 key 的不同 shape 会合并失败） | 只在插件被装进声明了同 key 的运行时才可能触发；当前形状逐字复制，风险低 |
| 2 | `subagent/catalog` 的 `childId` 是否需要真品牌 `SessionId`（我们传入的是 `paseo-*` 字符串） | 客户端 projection 的 zod 校验若更严格，行会被丢弃而不是报错——验收里以"行出现"为准 |
| 3 | ACP provider 是否暴露 feature control（如 Codex 的 `plan_mode`） | 决定 `conversation.input.left` 的功能开关在验收里能否被证明 |
| 4 | `conversation.approval.detail` 工厂槽的 props 契约（是否被 `ApprovalCardInput` 覆盖） | 决定计划/问题 body 的挂载点；当前用卡片自身的 body 区域实现 |
