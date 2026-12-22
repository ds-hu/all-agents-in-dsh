# DSH 0.3.0-rc.4 客户端 UI 契约（AAID 迁移基线）

本仓库 `all-agents-in-dsh` 的浏览器半部分从 0.2.2-rc.5 迁移到 0.3.0-rc.4 所需的
**插件入口、slot 契约、槽位目录、官方组件、数据通道、图标规则**。只读研究产物，
未安装、未构建、未运行测试；以已安装的 0.3.0-rc.4 源码为准。

- `PKG = /usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`
  （`PKG/dsh-client-ui-slots/src/client/index.ts:24` 即该绝对路径）。
- `REPO = /workspace/projects/github/dsh-plugins/all-agents-in-dsh/`。
- 行号对 0.3.0-rc.4；仓库行号随迁移提交移动，文件路径稳定。
- 只覆盖 Web Client；Host 服务/Agent/Session 数据见 `docs/refactor/DSH-0.3-HOST-CONTRACT.md`。

---

## 0. 速查：11 条会撞上的变化

1. **specifier 改 `<package>/client`。** `declare module '@deepseek-ai/dsh-client-ui-slots'`
   仍能合并（兼容承诺），但新代码写 `/client`；包根在 Node 里是空 `apply`。
2. **`dsh.client` 是模块清单。** `platform`、`inject`（包行到达 + Cordis 组合边）、
   `external`（非 inject 的精确模块请求）、`immediately`（stage-one 预取）；运行时
   `require` 未声明的模块会抛 “missed the module table”。
3. **ui-slots 真实类型可用。** 删除自造门面；`register` 返回的 disposer 自动归调用者
   fiber 所有（内部 `ctx.effect`），但按 Session 门控时仍需手动 dispose。
4. **single 槽按 priority 抢占，最低者渲染；同 priority 抛错。** 不再需要
   “注册后查 `entriesOfSlot` 再重抢”的循环。
5. **list / hoc / Factory 多一层 DOM 根。** `[data-slot-item]`、`[data-slot-children]`、
   `[data-slot-factory]` 都是 `display:contents`；直接子元素、`:empty`、`+`/`~` 选择器受影响。
6. **React 19 运行时。** `@types/react ~19.3`；全局 `JSX`、无参 `useRef`、
   `defaultProps`、`findDOMNode` 等要改。
7. **每个 Slot 组件收到必需标准 props。** `useTheme`、`useMediaQuery`/`useMobile`、
   `useDocumentPortal`/`useDocumentViewport`；手工构造 props 的测试必须补齐。
8. **`conversation.session.panel.indicator` 与 `conversation.session.header.actions.subagent.footer`
   在 0.3 不存在。** 前者用 `sessionPanelActivities` + `.activity.icon`；后者用活动行 +
   `.activity.item.actions`。`@deepseek-ai/dsh-client-ui-rewind` 整包删除。
9. **设置页是 Factory 页面。** `settings.section` 条目渲染在 `settings.section.view` 内，
   收到 `{ close }`；`settings.section.icon` 的 id 必须与 section id 相同。
10. **没有 `epoch`。** 重连门是 `ctx.connection.generation.getSnapshot()?.id` +
    `connection/reset`；Host 公开面只剩 `connection.rpc.handle` 与 `connection.fetch.register`。
11. **AAID 的 `package.json` 已升到 0.3.0-rc.4。** 待修的是客户端源码契约（§1–§9）。

---

## 1. 客户端插件入口与包形态

### 1.1 结论

浏览器插件 = 一个 Cordis 插件（`export const inject` + `export function apply`）
加一个 `dsh.client` 包清单。`apply` 在页面执行一次；组件只是它注册进 slot 的值。
Factory 必须无副作用；样式、监听、定时器、SSE 都在 `apply` 的 `ctx.effect`/`ctx.on` 中建立，
dispose 时撤销。HMR 重跑 `apply`，残留只可能来自没接上清理的资源。

### 1.2 最小可照抄

```json
{
  "name": "my-plugin",
  "version": "0.1.0",
  "engines": { "dsh": "^0.3.0-rc.4" },
  "exports": {
    "./client": { "types": "./lib/types/client/index.d.ts", "default": "./lib/client.js" },
    "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg"
  },
  "dsh": { "client": {
    "platform": "web",
    "inject": ["@deepseek-ai/dsh-client-ui-primitives"],
    "external": ["@deepseek-ai/dsh-client-ui-primitives/client"]
  } }
}
```

```tsx
// src/client/index.tsx
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'

export const name = 'my-plugin/client'
export const inject = ['slots', 'locale']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register('my-plugin', { zh, en }), 'my-plugin: dictionaries')
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock', id: 'my-plugin', locale: 'my-plugin',
  }, MyDock))
}
```

`dsh.client.inject` 与源码 `inject` 不同：前者是**模块行**依赖（工厂先到达；Cordis 也用这些
包边组合），后者是**服务名**依赖（`slots`、`locale`、`connection`、`uiSession`…）。

`dsh.client.external` 放“不靠 inject 行、但运行时 `require` 的精确 specifier”。rc.4 的
`resolveModuleId()` 会把 `<pkg>/client` 去后缀映射到 `<pkg>`；请求必须先由 `external` 命中，
或该包已由 `inject` 行先到达，否则报
`require("...") missed the module table — not a materialized module ...`。
当前 AAID 的 `dsh.client.inject` 已含 primitives，所以运行时通常已能命中；再把
`@deepseek-ai/dsh-client-ui-primitives/client` 写进 `external` 是显式自我描述，二者不要与
`tsdown.config.mjs` 的 external 表漂移。

### 1.3 证据

- 入口 + `apply` 返回清理：`PKG/dsh-client-ui-read-aloud/src/client/index.ts:1-24`、
  `.../mount.ts:32,34,150`。
- `inject` 是服务名：`PKG/dsh-client-ui-jobs/src/client/index.ts:40-52`。
- 清单三字段语义：`PKG/dsh-client-modules/src/client/manifest.ts:103-121`；
  未声明模块的失败：`.../system.ts:435-450`。
- `/client` 与包根为空：`docs/upgrade-guide/v0.2.3-alpha.2/client-packages-dynamic-plugins/guide.zh.md`；
  `PKG/dsh-client-ui-primitives/package.json` 的 `dsh.client`。
- 生命周期与样式：`dsh-agent-preset/skills/dsh-doc/references/ui-plugin.md:9-13`。

### 1.4 AAID 迁移影响

- `REPO/src/client/index.tsx:61` 的 `declare module '@deepseek-ai/dsh-client-ui-slots'` 改成
  `.../client`；`InjectFace`、`PropsRuntime`、`PropsLocale` 一律从 `/client` 导入。
- `package.json:112-133` 已含 primitives；补 `external` 时保持与 `tsdown.config.mjs`
  的 `EXTERNAL` 一致。`tsdown` 仍输出 `window.__ModuleLoader__.load({id, factory})` 的 CJS
  wrapper；不要改成裸 ESM，也不要在 bundle 里再打一份 React。
- 新增 SSE/定时器/事件必须进 `ctx.effect`/`ctx.on`；HMR 后不能出现第二条流。

---

## 2. ui-slots 0.3 契约

### 2.1 结论

槽位 = **声明合并的静态表** + **运行时注册表**。声明槽位的包 merge
`SlotMap`/`SlotFactoryMap`/`LocaleNamespaceMap`；注册者只能注册到已声明槽位，
声明子槽的条目必须消费 `renderSlot`（或 `renderSlotChain`），否则类型检查失败。

### 2.2 声明与注册签名

```ts
// 槽位声明（由槽位的“父”包 merge）
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'my.feature': { kind: 'list'; scope: 'session'; owner: MyOwnerProps }
  }
  interface SlotFactoryMap {
    'my.factory': {
      scope: 'root'; props: { label: string }
      children: { 'my.factory.detail': { kind: 'single'; scope: 'root' } }
      slots?: { tail: { scope: 'root' } }
    }
  }
  interface LocaleNamespaceMap { 'my-plugin': MyKey }
}
```

```ts
ctx.slots.register(options, Component): () => void
ctx.slots.inject(key, () => ctx.slots.register(options, Component)): () => void
ctx.slots.registerFactory(options, FactoryComponent): () => void
```

`options` 公共部分：`name`、`children?`、`store?`、`locale?`、`registrant?`；kind 专有：

| kind | 必填 | 可选项 | 语义 |
|---|---|---|---|
| `single` | — | `priority` | 每 priority 一个；最低渲染 |
| `list` | `id` | `order`、`label`、`priority` | 升序；同 id + 同 priority 抛错；label 可为 thunk |
| `keyed` | `key` | `priority` | 同 key + 同 priority 抛错；typo 不回退 |
| `chain` | `select` | `priority` | selector 纯函数，`null` 让给下一项；低 priority 先试 |
| `hoc` | `id` | `key`、`order`、`priority` | 最低 order 最外层；精确 key 层替换 wildcard |

证据：`PKG/dsh-client-ui-slots/src/client/index.ts:808-868`（`KindOptions`）、
`:1205-1310`（运行时检查、同 priority 抛错）、`:801`（`SlotLabel`）。

### 2.3 `ctx.slots.inject` 的真实语义

- 槽位已声明时**同步**运行 callback；未声明时等声明提交后运行。
- 声明折叠会 dispose 已安装注册；再次声明重跑 callback。
- callback 返回 disposer 或可迭代 disposer；迭代对象事务性安装、逆序释放。
- 等待控制器属于**调用者 fiber**：插件卸载会取消等待并移除贡献。
- callback 崩溃会永久停用该注入（不自动重试）；注册 disposer 递归折叠子槽。

证据：`PKG/dsh-client-ui-renderer/src/client/registry.ts:223-292`、
`:190-214`（register/registerFactory 由调用者 effect 拥有）、`:756-774`。

**旧仓库 `src/client/slots.ts` 的注释只对了一半**：等待归调用者 fiber，已安装注册也归；
不再需要自己再包一层 `ctx.effect`。只有“按 Session 门控、提前 dispose”才保留手动 disposer。

### 2.4 组件 props 的正确组合

```ts
// 普通条目
type Props = PropsRuntime<'conversation.input.right'>
  & InjectFace<MyFace> & PropsLocale<'my-plugin'>

// 声明了子槽：必须把子槽并集传给 PropsRenderSlots
type Props = PropsRuntime<'my.panel'>
  & PropsRenderSlots<'my.panel.row' | 'my.panel.empty'>
  & InjectFace<MyFace> & PropsLocale<'my-plugin'>

// 要调用 renderFactorySlot（例如复用审批卡）
type Props = PropsRuntime<'conversation.composer'>
  & PropsRenderFactories & InjectFace<MyFace> & PropsLocale<'my-plugin'>
```

- `PropsRuntime` = `OwnerOf<K> & KeyPropsOf<K> & SlotInjectFace & ScopeStandardProps`（`:255-262`）。
- `ComposedProps` 额外含 `PropsRenderSlots`、`PropsRenderFactories`、`PropsStore`、
  `InjectFace`、`MatchedShare`、`HocShare`、`PropsLocale`（`:639-648`）。
- `PropsLocale<N>` 只在 `locale:` 声明时给 `t`（`:93-98`）；`SlotComponent<P>` =
  `(props: P) => ReturnType<FunctionComponent>`（`:442`）。

标准 props（框架注入，只读）：

| prop | 来源 | 范围 |
|---|---|---|
| `sessionId` / `useSession` / `useProjection` / `useAccess` | `ui-session` | `session` |
| 同上但可 `undefined` | `ui-session` | `session-maybe` |
| `useSessions` / `useSessionRetainInfo` / `useSessionAccess` | `ui-session` | 所有 scope |
| `useTheme(selector, isEqual?)` | `ui-theme` | 所有 scope |
| `useMediaQuery(query)` / `useMobile()` | `ui-responsive` | 所有 scope |
| `useDocumentPortal()` / `useDocumentViewport()` | `ui-renderer` | 所有 scope |

证据：`PKG/dsh-client-ui-session/src/client/index.ts:140-168`、
`PKG/dsh-client-ui-theme/src/client/index.ts:52-62`、
`PKG/dsh-client-ui-responsive/src/client/index.ts:23-35`、
`PKG/dsh-client-ui-renderer/src/client/index.ts:34-39`、
`PKG/dsh-client-ui-slots/src/client/index.ts:236-249`。

### 2.5 Factory 与优先级

```ts
ctx.slots.registerFactory({
  name: 'conversation.content', scope: 'session-maybe',
  children: { 'conversation.content.view': { kind: 'single', scope: 'session' } },
}, ConversationContent)
```

- Factory 组件 props：`FactoryComponentPropsOf<F>`（`:481-486`），含 `useFactorySlot`。
- 调用方：`props.renderFactorySlot(name, props, { slots?, fallback? })`（`:522-529`）；
  局部位置用 `useFactorySlot(name, fallback)`，调用方通过 `slots` 覆盖（`:510-520`）。
- 未注册定义时原样渲染 `fallback`；注册后即使 Factory 返回 `null` 也有
  `[data-slot-factory="name"]` 根。
- single 槽没有“空占位”特殊语义：返回 `null` 的组件仍占该 priority。原生模型/权限
  选择器默认 priority 0（`PKG/dsh-client-ui-model-selection/src/client/index.ts:174-181`、
  `PKG/dsh-client-ui-permission-presets/src/client/index.ts:177-184`），AAID 用 `-1`，
  **不要用 0**（与原生同 priority 抛错）。

---

## 3. 槽位目录（0.3.0-rc.4）

### 3.1 输入区 / Composer

`PKG/dsh-client-ui-conversation/src/client/contract/slots.ts`：

| 槽位 | kind/scope | owner / 说明 |
|---|---|---|
| `conversation.composer` | chain/session | `ComposerChainProps{sessionId,session,pendingInteraction}` `:710-717`；全 decline 落 fallback |
| `conversation.input.dock` | list/session | `InputZone{session,input}` `:463-466`；composer 卡片上方整行 |
| `conversation.input.overlay` | list/session | 卡片内浮层；fixed 浮层须 portal 到 body |
| `conversation.composer.dock` | list/session | 卡片下方环境条目 |
| `conversation.input.left` / `.right` | list/session | 工具行左侧 / 提交前紧凑控件 |
| `conversation.input.activity` | single/session | `InputActivityOwnerProps`；可横跨工具行 |
| `conversation.composer.bar` | single/session-maybe | `ComposerBarOwnerProps` |
| `conversation.input.placeholder` | chain/session/inline | `InputPlaceholderOwnerProps` |
| `conversation.input.attachments` | single/session-maybe | 附件栏/拖放目标 |
| `conversation.input.plan` / `.permission` / `.model` | single/session | `InputControlOwnerProps{locked}` |

声明在 `:288-380`。composer 的 fallback 在
`PKG/dsh-client-ui-conversation/src/client/skeleton/ConversationContent.tsx:199-203`：

```ts
renderSlotChain('conversation.composer', { sessionId, session, pendingInteraction }, {
  fallback: composerBar, fallbackOnly: sessionId === undefined, overlay: true,
})
```

`overlay:true` 时 fallback **永久挂载**，被选中时只隐藏（`display:none`），草稿/DOM 状态
保留；全 selector 返回 `null` 时原样显示。

### 3.2 会话头

同文件：

| 槽位 | kind/scope | owner |
|---|---|---|
| `conversation.session.header.actions` | list/session | `{children?: never}` `:435-438` |
| `.utilities` | list/session | 同上 `:260-264` |
| `.lineage` | single/session | `{lineageSessionId,displayTitle,openTitle?}` `:453-460` |
| `.corner` | single/session | `{children?: never}` `:441-444` |
| `.views.actions` | list/**root** | `ConversationViewActionsOwnerProps` `:283` |
| `conversation.header` / `conversation.session.header` | — | 完整组合 props `:776-793` |

`conversation.session.header.actions` 本身没有声明 `subagent.footer` 子槽。0.3 中该名字在全部
`PKG/*/src/client` 里 0 命中；外部 `inject` 会永远等不到声明，直接 `register` 抛
`slot "..." is not declared`。`ui-subagent` 已改用 `sessionPanelActivities` +
`conversation.session.panel.activity.*`。

### 3.3 工具卡

`PKG/dsh-client-ui-tool/src/client/contract/slots.ts`：

```ts
'tool.call.toolview': { kind: 'keyed'; scope: 'session'; owner: ToolCallOwnerProps } // :19-25
```

`ToolCallOwnerProps = ToolCallCommonProps & ToolCallPhaseProps`（`:54-83`）：
`useDisclosure`、`callId`、`toolName`、`cwd?`、`home?`、**`openFile(path, options?)`（必需）**、
**`loadImage`（必需）**、`inspect?`、`phase:'preparing'|'start'|'result'` 与对应 `block`。
key = wire tool name；未注册 key 回退通用行。`tool.call.images` 是子 single 槽，由某个
toolview 声明并渲染，第二个 toolview 再声明会抛错。

### 3.4 侧栏

`PKG/dsh-client-ui-workspace/src/client/contract/slots.ts`：

| 槽位 | kind/scope | owner / 约束 |
|---|---|---|
| `sidebar.session.row.leading` | list/root/inline | `{sessionId}` `:133-136,167`；仅行主状态 idle 时挂载；归档行留空；不得绑定/保留 Session |
| `sidebar.session.row.trailing` | list/root/inline | `{sessionId}` `:139-142,176`；悬停/聚焦/菜单打开时隐藏 |
| `sidebar.session.row.hover` | list/root | `{sessionId}` `:181`；仅 hover card 打开时挂载 |
| `sidebar.workspaces.session.menu.item` | list/root | 旧式菜单行；`role=menuitem`，自管可见性与 `useMenuOpenState` |

### 3.5 设置与插件页

`PKG/dsh-client-ui-settings/src/client/contract/slots.ts`：

| 槽位 | kind/scope | owner / 规则 |
|---|---|---|
| `settings.section.view` | Factory/root | `{id,close}` `:23-27`；由设置壳注册，插件不要重复注册 |
| `settings.section` | list/root | `{close}` `:80,172-176`；`label` 是导航标题 |
| `settings.section.icon` | list/root/inline | `{size,active}` `:88,178-183`；**id 必须等于 section id**，label 不显示 |

`PKG/dsh-client-ui-settings-general/src/client/SettingsRoot.tsx:90-96` 用
`renderSlot('settings.section.icon', { size:16, active }, { only: row.id, fallback: navIcon(...) })`
渲染图标；无匹配 id 退回默认图标。

`PKG/dsh-client-ui-plugin-manager/src/client/slot-contract.ts`：

| 槽位 | kind/scope | key / owner |
|---|---|---|
| `plugins.item` | list/root | `PluginConfigViewProps{view:'summary'|'page',form?}` `:27-32,166` |
| `plugins.bundle.config` | keyed/root | key = bundle 包名 `:174`；只在 `view:'page'` 渲染 |
| `plugins.row.config` | keyed/root | key = `<package>#<row id>` `:182`；`summary` 作行描述 |
| `plugins.detail.badge` / `.section` | list/root | `PluginDetailProps` |
| `plugins.bundle.activation` | keyed/root | 启用后的引导 |

### 3.6 会话面板

`PKG/dsh-client-ui-session-panel/src/client/slots.ts:15-90`：

| 槽位 | kind/scope | key / owner |
|---|---|---|
| `.activity.icon` | keyed/session/inline | key = activity id；16px 装饰图标 |
| `.activity.item.status` | keyed/session/inline | key = activity id；`{itemId,status}` |
| `.activity.item.details` | keyed/session | key = activity id；`{itemId}`；hover card 正文 |
| `.activity.item.content` | keyed/session | key = activity id；`{itemId}`；展开正文 |
| `.activity.item.actions` | keyed/session/inline | key = activity id；`{itemId,status,dismissOverlay}`；占用后替代 goto 箭头 |
| `conversation.session.panel.section` | list/session | `{presentation,dismissOverlay}` `:221-226`；静态分区 |

### 3.7 已删除 / 已改名

- `conversation.session.panel.indicator`：0.3 全源码 0 命中；升级指南
  `v0.2.3-alpha.3/session-panel-indicator-removed` 明确删除。用活动 API + keyed icon。
- `conversation.session.header.actions.subagent.footer`：0.3 全源码 0 命中；header actions
  不再有该子槽。
- `@deepseek-ai/dsh-client-ui-rewind`：整包删除，`ctx.rewind`、`rewind` Remote、
  “撤回并从此处重来”控件都不存在（`v0.3.0-alpha.1/client-ui-rewind-removed`）。
- `settings.general.item` 的部分内置行迁到 `settings.general.group.*.item`
  （`v0.2.3-alpha.2/general-settings-group-slots`）；只影响替换内置行的插件。

---

## 4. 官方原语与设置组件库

### 4.1 导入与原则

```ts
import {
  Button, Switch, Checkbox, Input, SegmentedControl, SegmentedTabs,
  Pill, Tag, StateDot, DisclosureRow, Modal, RiskConfirmation,
  Menu, MenuItemButton, MenuSurface, MenuGroup, Tooltip, HoverCard,
  Toast, TerminalBlock, MarkdownText, CodeBlock, JsonTree, PathLabel,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
```

原语只读 `--dsw-*` token，不依赖 Cordis；`index.ts:1-160` 是完整导出表。
明暗走必需 prop `useTheme`，布局断点走 `useMediaQuery`/`useMobile`。

### 4.2 常用签名

| 组件 | 关键 props | 备注 |
|---|---|---|
| `Button` | `variant?: 'primary'|'ghost'|'outline'|'toolbar'`（默认 ghost）、`size?:'md'|'sm'`、`icon?` + 原生属性 | **无 `danger`**；危险动作用 `RiskConfirmation` 或 `MenuItemButton danger` |
| `Switch` | `checked,onChange,label`（必填）、`disabled?,title?,describedBy?` | `role=switch`；label 是无障碍名 |
| `Checkbox` | `checked,onChange,label,indeterminate?,modalAutofocus?` | |
| `Input` | `icon?` + 原生 input 属性 | 外层包 `span` |
| `SegmentedControl<V>` | `id,value,options:{value,label,disabled?,title?}[],onChange,label` | tab id `${id}-${value}`，panel `${id}-${value}-panel` |
| `StateDot` | `state:'done'|'warning'|'ongoing'|'error'|'idle'`, `size?,appearance?` | **无 `success`**；AAID 的 success 映射 done |
| `Tag` | `tone?:'outline'|'solid'|'neutral'|'quiet'|'success'|'info'|'warning'|'danger'` | |
| `Menu` | `open,anchor,items?,selectedId(s),onSelect,onClose,side,align,portal,…` | 完整 props `Menu.tsx:208-250` |
| `MenuItemButton` | `children,shortcut?,icon?,current?,disabled?,disabledReason?,danger?,separatorBefore?,onSelect` | |
| `Tooltip` | `label:string|(()=>string)`,`side`,`align`,`delayMs`,`disabled`,`onlyWhenClipped`；children 单元素 | `aria-label` 仍要自己给 |
| `HoverCard` | `anchor,content,openDelayMs=500,variant,side,surface,copyText?` | `copyText` 时必须同时给 `copyLabel/copiedLabel` |
| `Modal` | `open,onClose,title,closeLabel,description?,footer?,tone?` | 初始焦点用 `data-modal-autofocus` |
| `RiskConfirmation` | `open,title,description,acknowledged,onAcknowledgedChange,onCancel,onConfirm` | 危险操作二次确认 |
| `Toast` | `text,tone?:'success',icon?,actions?,holdMs=3000,anchor?,onDone` | `onDone` 里 unmount |
| `TerminalBlock` | `command,cwd?,output?,exitCode?,running?,maxLines?,labels` | labels 必填整套 |
| `MarkdownText` | `text,streaming?,labels,fileMentions?,pathImages?,variant` | |
| `CodeBlock` | `code,lang?,diff?,streaming?,copyLabel,copiedLabel,…` | |
| `JsonTree` | `data,label,copyable,labels` | labels 必填 |
| `PathLabel` | `path` + `HTMLAttributes<HTMLSpanElement>` | 目录淡色、文件名主色、hover 全路径 |

证据：`PKG/dsh-client-ui-primitives/src/client/Button.tsx:6-31`、
`Switch.tsx:20-35`、`SegmentedControl.tsx:14-60`、`Menu.tsx:48-80,208-250`、
`Toast.tsx:46-58`、`PathLabel.tsx:13-32`、`index.ts:8-135`。

### 4.3 设置表单组件

```ts
interface SettingsFormLabels {
  unavailable: string; readOnly: string; saveFailed: string; save: string; saving: string
}
interface SettingsFormProps {
  labels: SettingsFormLabels; state: SettingsFormShell
  onSave: () => void; onDiscard: () => void; children: ReactNode
}
// SettingsForm.tsx:18-40；卸载时自动 onDiscard；
// !state.dirty || state.invalid || state.saving 时禁用保存。

interface SettingsFieldProps {
  id: string; label: string; hint: string; text: string
  overridden: boolean; invalid: boolean
  overriddenLabel: string; resetLabel: string; invalidLabel: string
  disabled: boolean; onEdit: (text: string) => void; onReset: () => void
}
// fields.tsx:15-40；hint/disabled 都是必需。
// SettingsValueField = Omit<SettingsFieldProps,'hint'> & { hint?: string;
//   help?: {label,content}; numeric?: boolean; placeholder?: string }
// SettingsSecretField = Pick<SettingsFieldProps,'id'|'label'|'hint'|'text'|'disabled'|'onEdit'>
//   & { configured: boolean; stateLabel: string }；type=password autoComplete=new-password，
//   不回显、空草稿不写。
```

`SettingsFormModel<T>`（`form-model.ts:195-260`）把 Host 配置 scope 变成
`SettingsFormShell` + 字段状态 + actions：

```ts
const form = new SettingsFormModel(scope, [settingsTextField('provider'), {
  ...settingsTextField('targetLanguage'),
  parse: text => /* {kind:'set'|'clear'|undefined} */ undefined,
}])
const state = form.bind(() => ({
  ...form.shell(), provider: form.field('provider'),
  targetLanguage: form.field('targetLanguage'),
}))
const face = { hooks: { form: state }, ...form.actions() } // edit/resetField/save/discard
```

`SettingsFormScope<T>` 有 `getSnapshot/subscribe/mutate`；`SettingsFormShell` 是
`available/writable/dirty/invalid/saving/failed`（`form-model.ts:19-130`）。
官方完整接线：`PKG/dsh-experimental-client-ui-cot-translation/src/client/preferences-form.ts:19-48`、
`mount.ts:81-111`、`TranslationSettings.tsx:38-80`。

### 4.4 迁移影响

- `REPO/src/client/ui/primitives.tsx` 是自造原子（`Button` 的 `danger`、`StateDot` 的
  `success`、自造 Tag/Segmented 等）。优先经 `REPO/src/client/ui/dsh-ui.ts` 走官方原语；
  差异显式适配：`danger` → `outline` + 自己的危险色类，或 `MenuItemButton danger`；
  `success` → `StateDot state='done'`。
- AAID 的 `SettingsEntry` 是自绘 Modal + `settings.get/set`。0.3 应改成
  `settings.section` 的页面内容，收到 `close`；不要再自己画设置导航/模态。
- `SettingsForm` 卸载自动 `onDiscard`；不要重复 discard。

---

## 5. 会话面板活动 API

### 5.1 结论

这是 0.3 取代“自绘 subagent footer / 面板 indicator / 自定义侧栏分区”的官方入口。
插件注册 activity（id、title、order、observe），面板按 Session 订阅它返回的 items，
并提供 keyed 槽位给图标、行状态、hover card、展开正文、行尾控件。

### 5.2 类型

`PKG/dsh-client-ui-session-panel/src/client/activities.ts`：

```ts
type SessionPanelActivityItemStatus =
  'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive' // :12-25

type SessionPanelActivityItemAction =
  | { kind: 'expand' } | { kind: 'goto'; onClick: () => void } // :29-37

interface SessionPanelActivityItem {
  id: string; status: SessionPanelActivityItemStatus; text: string
  icon?: string                  // 16px image URL（如 PNG data URL），不是 React 节点
  time?: number | string | null
  action?: SessionPanelActivityItemAction
  contextMenu?: ContextMenuTarget
  onStop?: () => Promise<boolean | void> | Promise<void> | boolean | void
  details?: SessionPanelActivityItemDetails
  weight?: number
} // :65-100

interface SessionPanelActivity {
  id: string; title: () => string
  order?: number                 // 默认 200
  uncounted?: boolean
  showOnIsland?: boolean         // 默认 true；false 只进面板，不进 island
  observe(sessionId: SessionId): {
    getSnapshot(): readonly SessionPanelActivityItem[]
    subscribe(listener: () => void): () => void
  }
} // :119-160

interface SessionPanelActivities {
  register(activity: SessionPanelActivity): () => void // 同 id 抛错
} // :165-173
```

`observe` 只在面板/开关持有该 Session 时调用并订阅；返回 snapshot 必须缓存，只在
list/status/locale revision 变化时重建（官方 jobs/subagent 都这么做）。

### 5.3 注册骨架

```ts
ctx.inject(['sessionPanelActivities', 'uiSession'], (scope) => {
  scope.effect(() => scope.sessionPanelActivities.register({
    id: 'aaid-subagents', order: 260, title: () => t('subagents.title'),
    observe: (sessionId) => {
      let cached = EMPTY, last = undefined
      return {
        getSnapshot: () => {
          const state = store.getSnapshot()
          if (state !== last) { last = state; cached = rowsOf(state) }
          return cached
        },
        subscribe: listener => store.subscribe(listener),
      }
    },
  }), 'aaid: subagent activity')
})
```

官方例：`PKG/dsh-client-ui-subagent/src/client/index.ts:66-140`（order 200）、
`PKG/dsh-client-ui-jobs/src/client/index.ts:46-110`（order 300）、
`PKG/dsh-client-ui-agent-team/src/client/mount.ts:72-104`（order 250，`showOnIsland:false`）。

### 5.4 配套槽位

```ts
// 16px island 图标；key = activity id
ctx.slots.inject('conversation.session.panel.activity.icon', () => ctx.slots.register({
  name: 'conversation.session.panel.activity.icon', key: 'aaid-subagents',
}, () => <IconAgentsOutlineRegular size={16} />))

// 行尾控件；必须用真实 button + Tooltip(label) + aria-label
ctx.slots.inject('conversation.session.panel.activity.item.actions', () => ctx.slots.register({
  name: 'conversation.session.panel.activity.item.actions',
  key: 'aaid-subagents', locale: 'aaid',
  inject: (sessionId) => ({ store: hub.get(sessionId) }),
}, RowActions))
```

```ts
type RowProps = PropsRuntime<'conversation.session.panel.activity.item.actions'>
  & InjectFace<{ store: AaidSessionStore }> & PropsLocale<'aaid'>
// 收到 itemId、status、dismissOverlay
```

官方参考：`PKG/dsh-client-ui-subagent/src/client/SubagentRowActions.tsx:26-45,77-90`
（`Tooltip` + `<button aria-label>` + `dismissOverlay()`）。

### 5.5 导航、归档、脱离

- **打开子会话**：`ctx.uiWorkspace.openSession(target)`，target 是
  `SessionId | SubagentAddress`（`PKG/dsh-client-ui-workspace/src/client/navigation.ts:47,309`；
  `SessionTarget` 在 `PKG/dsh-api-session-controller/src/client/contract/sessions.ts:22`）。
  子代理 address 可用 `ctx.sessions.subagentAddress(id)` 或 catalog entry 构造。
- **归档 DSH Session**：`ctx.workspaces.archiveSession(sessionId, { stopActivity? })` /
  `unarchiveSession`（`PKG/dsh-api-workspace-controller/src/client/service.ts:88-95,167-172`）。
  拒绝时抛 `WorkspaceArchiveError`（code 可能是 `workspace/session-active`）。
- **AAID provider 子代理的 detach/archive**：DSH 客户端**没有**对应 API；只能走
  `ctx.connection.rpc.call('/aaid', 'subagents.detach' | 'subagents.archive', …)`。
  不要把 provider 的“归档”误接到 `workspaces.archiveSession`。

### 5.6 迁移影响

- 删除 `conversation.session.header.actions.subagent.footer` 注册（`index.tsx:378` 附近）
  和 `surfaces/subagent-footer.tsx` 的 slot 注释；把 footer 内容改成 activity item 列表 +
  `RowActions`。per-row 菜单（detach/archive）迁到 `.activity.item.actions`。
- `BackgroundPill`（`conversation.composer.dock`）可保留；若想让后台任务在面板展开，
  另注册 `aaid-background` activity，而不是再抢 `conversation.session.panel.indicator`。
- 面板 section 标题由 activity `title()` 提供；`conversation.session.panel.section`
  只用于没有 item 流水的静态分区。

---

## 6. 数据通道、重连与 Session 识别

### 6.1 客户端 RPC

```ts
interface ClientConnectionRpc {
  call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal):
    Promise<ConnectionRpcResult<unknown>>
  open?(channel, endpoint, payload, signal, uplink?): AsyncIterable<unknown> // 仅 in-process
}
type ConnectionRpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; message: string; details: object } }
```

证据：`PKG/dsh-client-connection/src/rpc.ts:19-28,260-300`；
`ctx.connection`：`PKG/dsh-client-connection/src/client/index.ts:150-200`。
AAID 的 `/aaid` 通道 + `connection.rpc.call('/aaid', action, body, signal)` 仍成立。
浏览器载体没有 `rpc.open`；SSE/WebSocket 必须走精确 fetch 路由或 `connection.openWebSocket(path)`。

### 6.2 重连：没有 epoch，用 generation

```ts
const generation = ctx.connection.generation.getSnapshot()?.id // number | undefined
ctx.connection.generation.subscribe(listener)
ctx.on('connection/reset', () => { /* 清 wire-derived cache，重新拉基线 */ })
```

- `ConnectionGeneration{id,host}` 单调递增；`undefined` 表示未就绪/重连中。
- `connection/reset` 每次 generation 建立时发出；wire-derived 缓存必须重拉，
  长连接流自己负责 resume/baseline。
- `connection.state` 是恢复生命周期（`connected/disconnected/connecting`），与 generation
  不是一回事。

证据：`PKG/dsh-client-connection/src/client/index.ts:22-32,62-72,150-165`、
`client/connection.ts:13-19,43-47`。全生态 grep：`epoch` 在 api-gateway、
client-remote-connection、client-modules、client-hmr、api-remotes 中均 0 命中；
不要在新代码引入该字段。

### 6.3 SSE 与 HMR

AAID 现有做法是正确的 0.3 形态：

- 精确路由 `/api/aaid/stream`（`API_SSE_PATH`），`fetch` + `ReadableStream` reader，
  不用 `EventSource`（不能带 `Last-Event-ID`/自定义头）。
- 断线 1s→30s 退避；重连带 `Last-Event-ID`；seq 缺口走 RPC resync。
- HMR 只重建 client graph：`apply` 重跑，`ctx.effect` cleanup 必须 `abort()` 旧 reader、
  清 timer；否则重载后双流。

证据：`REPO/src/client/store/transport.ts:5-18,131-169`；
HMR：`PKG/dsh-client-hmr/src/client/*`（`entries.reload(frame.id, frame.rev)`）。

### 6.4 Host 侧注册（0.3 公开面）

```ts
const offRpc = await ctx.connection.rpc.handle('/aaid', handler)
const offFetch = await ctx.connection.fetch.register({
  path: '/api/aaid/stream', methods: ['GET'], requestBody: 'buffered',
  fetch: request => handleSse(request),
})
```

`HostConnectionHandle` 只公开 `rpc`、`fetch`、`browserPeer`、`createSharedFetchHandler` 等；
旧代码里的 `connection.register(owner, channel, handler)` 是私有/历史便利方法，不在 0.3
公开契约（`PKG/dsh-client-connection/src/rpc.ts:166-220`）。AAID `src/host/transport.ts`
的 fallback 应删私有 `register` 分支，直接 `connection.rpc.handle`。

### 6.5 区分 native 与 AAID Session

```ts
interface SessionListState {
  ids: SessionId[]; byId: Record<SessionId, SessionSummary>
  phase: SessionListPhase
  projectionsBySession: Readonly<Record<SessionId, SessionProjectionSnapshot>>
}
interface SessionSummary {
  id: SessionId; displayTitle: string; parentId?: SessionId
  origin?: SessionOrigin            // 'subagent' | 'side' | 'rewind'
  projectionValues?: Partial<SessionProjectionSummaryValues>
  running: boolean; retainedBy: { mainView?: number; ... }
  blank: boolean; updatedAt: number
}
```

证据：`PKG/dsh-api-session-controller/src/client/sessions/service.ts:28-71`、
`PKG/dsh-session/src/types.ts:154`、
`PKG/dsh-api-session-controller/src/client/contract/snapshot.ts:69-100`。

AAID 现有判定（`REPO/src/client/verdict.ts`）在 0.3 仍成立：

- 当前 Session 用 `ctx.uiSession.adapter.current.getSnapshot()?.key`，不是快照里的 `current`。
- 主视图行用 `retainedBy.mainView > 0`。
- preset 读 `projectionValues.agentPreset`（summary 保留的投影键）；`origin === 'subagent'`
  的 addressed child 必须 stand down。
- native 子会话有 `origin:'subagent'` + `parentId` + 可能的 `subagent` 地址；
  AAID provider 子代理没有 DSH Session，只能由 `/aaid` 的 view 响应判断。
  “镜像行”按 `subagentCatalog[].mode`（`external` vs `continuable`/`one-shot`）区分。
- 未打开 Session 的完整投影在 `projectionsBySession`；读前可
  `ctx.sessions.refreshProjections(sessionId)`，不要假设 `projectionValues` 含全部键。

---

## 7. 审批卡、Composer Chain 与待处理交互

### 7.1 结论

0.3 把“审批/提问接管 composer”统一成：

1. 域插件用 `ctx.uiSession.registerPendingInteraction` 发布
   `SessionPendingInteractionBase{key,kind,sessionId}`；
2. 该域注册 `conversation.composer` 的 chain 条目，`select` 从
   `ComposerChainProps.pendingInteraction` 认出自己的值；
3. 条目组件调用 `props.renderFactorySlot('conversation.approval.card', input)` 复用官方卡；
4. 卡片的 `onAllow/onReject` 回到域自己的回答逻辑。不要复制一份审批卡 UI。

### 7.2 Chain 契约

```ts
type ChainSelect<O, M> = (owner: O) => M | null
```

`select` 在渲染时按 ascending priority 依次运行；第一个非 null 成为组件的 `matched`；
全 null 落 owner 的 `fallback`。`select` 必须是 owner props 的纯函数，不能读外部可变状态、
不能有副作用（`PKG/dsh-client-ui-slots/src/client/index.ts:316-325`）。

```ts
ctx.slots.inject('conversation.composer', () => ctx.slots.register({
  name: 'conversation.composer', priority: 1, locale: NS,
  select: ({ pendingInteraction }: ComposerChainProps): MyAsk | null =>
    pendingInteraction instanceof MyAsk ? pendingInteraction : null,
  inject: () => ({ answer: (value: string) => … }),
}, MyComposerTakeover))
```

官方审批：`PKG/dsh-client-ui-approval/src/client/index.ts:94-108`、
`ApprovalPanel.tsx:12-22`（`props.matched` + `renderFactorySlot`）。

### 7.3 Factory 契约

`PKG/dsh-client-ui-approval/src/client/contract/slots.ts:37-42`：

```ts
interface SlotFactoryMap {
  'conversation.approval.card': {
    scope: 'session'; props: ApprovalCardInput; locale: 'approval'
    children: { 'conversation.approval.detail': { kind: 'single'; scope: 'session' } }
  }
}
```

`ApprovalCardInput`（`:207-242`）：`requestKey`、`title`、`description?`、
`warning?{label,title,detail}`、`subject?{name,icon?}`、`callId?`、`allowLabel?`、
`canAnswer()`、`onAllow()`、`onReject()`、`remember?{onAllow,onReject}`、
`rejectCountdown?{remainingMs,onClear}`。

```tsx
return props.renderFactorySlot('conversation.approval.card', {
  requestKey: ask.key, title: ask.title, description: ask.description,
  canAnswer: () => ask.answerable,
  onAllow: () => answer(ask, 'allow'), onReject: () => answer(ask, 'reject'),
}, { fallback: <p>{t('approvalUnavailable')}</p> })
```

`renderFactorySlot` 对每个 renderer 创建的组件都可用（`ComposedProps` 含
`PropsRenderFactories`）；如果组件只标 `PropsRuntime<'conversation.composer'>`，
TypeScript 会认为没有这个 prop，需显式 `& PropsRenderFactories`。

### 7.4 发布待处理交互

```ts
const publish = ctx.uiSession.registerPendingInteraction<AaidAsk>(() => 10)
const release = publish(ask, async () => { /* 域清理 */ })
// ask = { key, kind: 'aaid-ask', sessionId, ... }
release()
```

`registerPendingInteraction(precedence)` 返回 `publish(interaction, delegate)`；
`delegate` 在域释放时等待仍在活跃的请求。`key` 重复抛错；替换请求必须换新 key。
（`PKG/dsh-client-ui-session/src/client/index.ts:39-55,90-93,398-417`）

### 7.5 迁移影响

- AAID 目前没有接 interaction（`index.tsx` 注释明确说**不**注册 `InteractionCard`）。
  若要接，先决定“自有 pending 域 + 官方审批卡”还是“继续只读展示”。前者需要
  `SessionPendingInteractionMap` 的声明合并，让 `ComposerChainProps.pendingInteraction`
  的联合类型包含 AAID 的类。
- 不要 `instanceof PendingApproval`（`ui-approval` 的类不是 AAID 的依赖）；用自己的类，
  或用纯数据判别 `kind`。
- 不要在 chain 条目里自己再渲染 composer 输入框；fallback 已永久挂载，接管层只画
  takeover。`overlay:true` 保证草稿不丢。

---

## 8. 图标、品牌与自定义 SVG

### 8.1 包图标

- 包根插件在 `package.json` 顶层 `icon` 或 `exports["./icon"]` 导出；子路径插件只读
  `exports["./<subpath>/icon"]`。格式 SVG/PNG/JPEG/WebP，≤256 KiB，必须在包内，
  拒绝绝对路径/URL/越界符号链接。
- 推荐 SVG：`width="36" height="36" viewBox="0 0 36 36"`；自包含，无脚本、事件、
  `<style>`、动画、`<image>`、`foreignObject`；文字转路径；空腔用 mask 真透明。
- AAID 当前 `icon.png`（`./icon`）仍可用；重画按上述规则。

证据：`dsh-agent-preset/skills/dsh-doc/references/artwork.md:14-27`、
`references/host-plugin.md:31-55`。

### 8.2 slot 内的自定义 SVG

合法，但要按 DSH 的 16px 图标语言：

```tsx
// 装饰图标：aria-hidden，currentColor 或 --dsw-alias-* token
<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
  <path fill="currentColor" d="…" />
</svg>
```

- 会话面板 island 图标用 keyed `conversation.session.panel.activity.icon`（官方例：
  `IconAgentsOutlineRegular` / `IconTerminalOutlineRegular`，
  `PKG/dsh-client-ui-subagent/src/client/index.ts:55-58`、
  `dsh-client-ui-jobs/src/client/index.ts:35-38`）。
- 每行自定义状态字形用 `.activity.item.status`（keyed，owner `{itemId,status}`）；
  不要在 `item.icon` 里塞 React SVG——它只接受 16px 图片 URL（PNG data URL），
  见 `activities.ts:70-72`。
- 首屏品牌标志 `conversation.hero.brand.mark` 现在只收到 `{size}`，**不再有 `className`**；
  颜色、溢出、悬停动画由你自己的类负责（`v0.2.3-alpha.2/slot-class-name-props`）。
- 官方品牌/产品图可用 `FishLogo`、`BrandWordmark`、`PluginArtwork*`
  （`PKG/dsh-client-ui-primitives/src/client/index.ts:56-60,135`）。

### 8.3 样式隔离与“不要读别人的 DOM”

- 0.3 支持包样式隔离（`@scope ([data-plugin=...])`）；一个包的类不能作用到另一个包的
  DOM。给容器/控件继承 host 主题；插件自己的 `<style>` 仍由 `ctx.effect` 挂载/移除。
- 不要读取另一个插件的 DOM、样式表或组件源码来估算位置；选有分配空间的槽位
  （`references/ui-plugin.md:11-13`）。
- AAID 的 `ui/styles.ts` 一整张 sheet + `data-aaid-style` 标记仍合法；需保证 HMR 清理，
  并且不要用 `[data-slot] > ...` 直接子选择器假设官方槽位 DOM 层级（见 §9.4）。

---

## 9. AAID 具体迁移对照

### 9.1 `package.json` / `tsdown.config.mjs`

| 现状 | 目标 |
|---|---|
| `engines.dsh: "^0.3.0-rc.4"` | 保持；`^0.3.0-rc.4` 接受 rc.4 与 0.3.x，拒绝 0.4（`references/dsh-version.md:24-36`） |
| peer/dev 全 0.3.0-rc.4，React `^19.3.1`，`@types/react ~19.3` | 保持（`package.json:58-110`） |
| `dsh.client.inject` 含 primitives | 补 `external: ["@deepseek-ai/dsh-client-ui-primitives/client"]`，与 tsdown `EXTERNAL` 一致 |
| tsdown external 含 primitives/client | 不要在 bundle 内打包 primitives |

### 9.2 `src/client/index.tsx`

| 现状 | 目标 |
|---|---|
| `:61` `declare module '@deepseek-ai/dsh-client-ui-slots'` | 改 `/client`；`LocaleNamespaceMap` 的 `aaid` 保留 |
| `:79` `inject = ['slots','locale','connection','sessions','uiSession']` | 保留；需要 `sessionPanelActivities` 时在 `ctx.inject` 局部等待 |
| `:121-122` 样式/locale effect | 保留；locale 用 typed `register('aaid',{zh,en})` |
| `:157-166` rawSlots/`entriesOfSlot`/`spec` 探测 | 删除；`ctx.slots` 已是真实类型 |
| `:231-400` gated registration + `registerSession` | 保留 gate；把 `SlotComponent`/`SlotRegisterOptions` 强转换成具体 `PropsRuntime<...>` |
| `:378` `...subagent.footer` | **删除**；换 §5 活动 API |
| `:399-407` `tool.call.toolview` generator | 保留；props 改 `ToolCallOwnerProps`（§9.5） |
| `:459-476` `sidebar.session.row.leading` | 保留；root/inline/仅 idle，不绑定 Session |
| `:478-493` `settings.section` | 保留 entry id/label；组件改页面内容（§9.6） |

### 9.3 `src/client/slots.ts` / `isolation/model-seat.tsx`

**`slots.ts`**：整个 facade 删除。它存在的理由（“registry 是别的 feature 包，bundle 不能
value-import”）在 0.3 仍成立，但**类型**可从 `/client` 免费拿；值通过 `ctx.slots` 服务拿，
不需要结构复制。`SlotDisposer` 直接用 `() => void`。

**`model-seat.tsx`**：

- `SEAT_PRIORITY = -1` 保留，但“desktop runner 重写 priority、last wins”不再适用于
  0.3 Web registry；0.3 明确 lowest priority wins。
- `entriesOfSlot`/`spec` 的 verify/retake 循环可删；`MAX_SEAT_CLAIMS`/`SeatEntry` 只留诊断
  需要的话再加。
- `register` 到 single 槽同 priority 会抛错，所以 `-1` 与原生 `0` 不冲突。
- 仍需在 gate 变 AAID 时 register、变 native 时 dispose；`ctx.slots.register` 的自动
  effect 不能替代这个“按 Session 开关”。
- `inject` face 仍需提供，否则 session scope 组件拿不到自己的 store（标准 kit 只给
  `sessionId/useSession/...`）。

### 9.4 `src/client/surfaces/*` 的 DOM/样式

0.3 给 list / Factory / hoc 加了根元素：

- list：每个胜出项外包 `[data-slot-item]`（`display:contents`）。`[data-slot="x"] > button`
  不再命中；改 `[data-slot="x"] > [data-slot-item] > button`，或按 role/name 查询。
- Factory：`[data-slot-factory="Name"]` 即使返回 `null` 也存在；局部组件
  `[data-slot-factory-children="Name:tail"]`。根元素没有布局盒，测尺寸要测内部列表。
- hoc：转发 children 外包 `[data-slot-children="key"]`；`+`/`~`/`firstElementChild`
  跨层选择器会变。

证据：`docs/upgrade-guide/v0.2.3-alpha.2/{factory-content-roots,list-item-roots,hoc-slot-children-outlet}/guide.zh.md`；
`PKG/dsh-client-ui-slots/README.md` 的 Factory/local 出口段。

AAID 的 `ui/styles.ts` 若写了 `[data-slot=...] > .aaid-*`，按此检查；更稳妥的是给 AAID
自己的根元素类，不依赖官方槽位的直接子层级。

### 9.5 `src/client/tools/types.ts`

现状把 `ToolCallOwnerProps` 结构重述成可选字段；0.3 会编译失败/运行缺字段：

| 现状 | 0.3 要求 |
|---|---|
| `openFile?: (path) => void` | **required** `openFile(path, options?)` |
| 无 `loadImage` | **required** `loadImage: MessageImageLoader` |
| `inspect?: () => void` | 保持 optional |
| `block: PaseoToolBlock`（unknown 字段） | 用 `ToolCallOwnerProps` 的 `phase` 联合 + `StartedToolCall`/`ToolResultNode` |
| `useDisclosure: () => {expanded,setExpanded,toggle}` | 用 `UseDisclosure` |

推荐：

```ts
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
export type PaseoToolViewProps = ToolCallViewProps & PropsLocale<'aaid'>
export type PaseoToolViewComponent = SlotComponent<PaseoToolViewProps>
```

如果保留自己的窄类型，至少把 `openFile`/`loadImage` 改成必需，并在注册处让 `tsc` 检查；
不要 `as unknown as SlotComponent`。

### 9.6 `src/client/surfaces/settings-entry.tsx`

| 现状 | 目标 |
|---|---|
| 自绘 Modal + 打开按钮，注册到 `settings.section` | 直接渲染 section 页面；`close` 由 owner 传入 |
| `settings.get/set` 手写读取/保存 | 优先 `ctx.configForms.get<T>(entryId)` + `SettingsFormModel`；或保留 RPC 但用 `SettingsForm` 壳 |
| 无导航图标 | 可选注册 `settings.section.icon`，`id` 必须为 `aaid-settings` |
| 无 `label` 类型 | list 的 `label` 可传 thunk；设置壳用它做导航标题 |

官方页面例：`PKG/dsh-client-ui-settings-account/src/client/index.ts:336-352`（条件注册）、
`PKG/dsh-client-remote-connection/src/client/index.ts:153-161`（children 声明）。

### 9.7 `src/client/surfaces/sidebar-agent.tsx`

- 槽位 owner 只有 `sessionId`；组件不得 `retain`/绑定 Session。
- 0.3 只在行主状态 idle 时挂载 leading；归档行留空。AAID 的“外部 agent 标记”仍适合
  leading，但不要期待它在 running/attention 行同时出现；持续状态用
  `sidebar.session.row.trailing` 或 hover card。
- 读 preset 用 `projectionValues.agentPreset`（summary 保留键）；不要读已不存在的
  `snapshot.current`。
- 不在这里发 `/aaid` 请求；保持“只读 snapshot + null”模式。

### 9.8 `src/client/store/transport.ts` / `src/host/transport.ts`

- 客户端：`connection.rpc.call(channel, endpoint, payload, signal)` 返回
  `{ok,value}|{ok:false,error}`；没有 `epoch`，重连用 `generation.id` + `connection/reset`。
- 客户端 SSE：精确 fetch 路由 + `ReadableStream` + `Last-Event-ID` + 1s→30s 退避；
  不要改 `EventSource`。
- Host：删 `connection.register(owner, channel, handler)` 私有 fallback；用
  `connection.rpc.handle('/aaid', handler)` 与
  `connection.fetch.register({path,methods,requestBody,fetch})`。
- `requestBody: 'buffered'` 对 GET SSE 不读 body，保持现状；若改 POST 流，按
  `ConnectionFetchRoute` 的 body mode 选 `'stream'`/`'buffered'`。

### 9.9 其他 surface

- `surfaces/rewind.tsx`：DSH 0.3 无 ui-rewind；AAID 自有 rewind/fork 仍可留在
  `conversation.session.header.actions`，但不要 import 已删除包，也不要把 DSH 的
  `rewind` Remote 当作存在。
- `surfaces/session-badge.tsx`：header actions 是 list，id `aaid-badge` 合法；
  owner 无字段，`inject` 提供 store/cancel。
- `surfaces/queue-dock.tsx` / `background.tsx`：`conversation.composer.dock` 是
  list/session，无 owner；保留。
- `surfaces/composer-controls.tsx` / `mode-controls.tsx` / `context-meter.tsx`：
  `input.right`/`input.left`/`input.dock` 都是 list/session；`input.dock` 的 owner 是
  `InputZone`，可用 `props.session`，继续用自有 store 也不会错。
- `isolation/slash.ts`：`inputTriggers` 在 0.3 仍存在；继续用
  `ctx.inject(['inputTriggers'])` 的可选等待，缺服务时 fail-open。

---

## 10. 验收清单

### 10.1 静态检查

```bash
rg "from '@deepseek-ai/dsh-client" src/client --glob '*.ts*'   # 对照 manifest/tsdown
rg "subagent\.footer|session\.panel\.indicator|dsh-client-ui-rewind|ctx\.rewind" src
rg "declare module '@deepseek-ai/dsh-client-ui-slots'" src
rg "as unknown as SlotComponent|ComponentType<never>" src/client
```

### 10.2 类型检查

- `pnpm run typecheck`（或 `tsc -p tsconfig.client.json`）必须过；重点看
  `PropsRuntime` 的 owner 字段、`PropsRenderSlots` 子槽并集、工具卡
  `openFile`/`loadImage`、设置 section 的 `close`。
- React 19 类型：`useRef` 必须传初值、`JSX.Element` → `React.JSX.Element`、
  函数组件不再有 `defaultProps`/`propTypes`。

### 10.3 运行时

1. 打开 Web 页面，确认没有 `slot "..." is not declared` / `missed the module table`。
2. 原生 Session：AAID 的 header/composer/settings 不出现；`input.model/permission`
   仍由 DSH 原生控件渲染。
3. AAID Session：composer、meter、badge、queue/background、tool cards 出现；
   模型/权限两个 single 槽被 `priority:-1` 的 AAID 空组件占住，不出现原生选择器。
4. 会话面板：AAID 子代理作为 activity section 出现；行尾 detach/archive 菜单可点；
   点击镜像行能打开子 Session；没有镜像的行不伪造点击。
5. 设置：AAID section 在导航中可见，图标 id 匹配；页面内保存/discard 正常；
   卸载表单不会误提交。
6. 重连/HMR：断开再恢复后没有双 SSE；`connection/reset` 后缓存重拉；
   HMR 后旧 `<style>`、旧 timer、旧 reader 都不在。

### 10.4 仍待实现的硬点

- 工具卡 `loadImage` 接线；AAID 审批/提问是否接入 chain + 官方审批卡；provider 子代理
  detach/archive 与 `workspaces.archiveSession` 的语义边界（前者走 `/aaid`）。
- 设置页从自绘 Modal 迁到页面后，“打开设置”入口与 `close` 在两种宿主下的行为。
