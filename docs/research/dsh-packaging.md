# DSH 打包与发布事实手册

> 项目：`all-agents-in-dsh`（npm 包名无 `@ds-hu/` 前缀，GitHub 在 ds-hu 组织；Host ESM + Web Client CJS + 「AAID 模式」preset + 设置页 + locale + 详情页）。
> 事实来源（只读）：DSH 安装 `/usr/local/lib/node_modules/@deepseek-ai/dsh/`，基线版本 **`dsh 0.2.2-rc.5`**（`dsh/package.json`，`engines.node >= 24.9.0`，`bin.dsh = lib/bin.js`）。
> 书中所有 `file:line` 若无前缀均相对该安装根；`refs/` 指 `node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/`。
> 状态：**已核实**（纯源码/文档阅读，未运行构建、未安装依赖、未开浏览器）。

## 目录

- [0. TL;DR（十条最容易决定架构的事实）](#0-tldr十条最容易决定架构的事实)
- [1. npm 包形态：字段全集与失效症状](#1-npm-包形态字段全集与失效症状)
- [2. `cordis.patch.yml` 方言与「一条 patch 干四件事」](#2-cordispatchyml-方言与一条-patch-干四件事)
- [3. Client bundle 打包：lazy-CJS ABI 与构建模板](#3-client-bundle-打包lazy-cjs-abi-与构建模板)
- [4. Host 侧契约](#4-host-侧契约)
- [5. Preset（AAID 模式）](#5-presetaaid-模式)
- [6. 设置页与配置持久化](#6-设置页与配置持久化)
- [7. 安装与发布流程](#7-安装与发布流程)
- [8. 本地开发与隔离测试](#8-本地开发与隔离测试)
- [9. 国际化](#9-国际化)
- [10. 照抄就行的目录结构](#10-照抄就行的目录结构)
- [11. 三个最易踩的打包坑](#11-三个最易踩的打包坑)
- [附：可验证性索引](#附可验证性索引)

---

<a id="0-tldr十条最容易决定架构的事实"></a>
## 0. TL;DR（十条最容易决定架构的事实）

1. **一个 npm 包可以同时是 bundle + Host 插件 + Client 插件 + preset 载体**。`dsh.bundle.patch` 是数组，按序应用；`dsh.client` 让 Host 扫到浏览器半（`node_modules/@deepseek-ai/dsh-web-app/package.json` 的 `dsh.bundle.patch` 就是 5 个 patch 文件的数组，`refs/host-plugin.md:5-27`）。
2. **Client 半不进 patch**。它由 `package.json` 的 `dsh.client` + `exports["./client"]` 自动发现，只附着在 **specifier 恰为裸包名** 的那一行上（`docs/cookbook/adding-a-settings-card.md:58`；`dsh-client-ui-plugin-manager/README.md:151`）。
3. **Client 产物必须是 self-registering CJS 文本**：`window.__ModuleLoader__.load({id, factory})`，`factory(require) => exports`，用 classic `<script>` 加载（`dsh-client-modules/src/client/manifest.ts:9-25,362-374`；`system.ts:15-17`）。任何顶层 `import`/`export` 都是语法错误。
4. **平台模块表（免声明 external 的基座）只有 11 项**：`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@deepseek-ai/cordis`、`zod`、`@tanstack/react-virtual`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-dockkit`（`dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` 内 `function qJ(){return{…}}`）。
5. **preset 是 bundle patch 的一行**（`name: '@deepseek-ai/dsh-agent-preset'`，`config.id/plugins` 必填），不是目录、不是文件（`refs/compositions.md:9-45`；`dsh-agent-preset/src/index.ts:12-29`）。
6. **preset 里挂不了 Client 半**：client-modules 只扫主 profile Loader 的 entry（`dsh-client-modules/src/index.ts:641-720,891-916`），preset 是 registry 自建的内存 Loader（`dsh-agent-preset-registry/README.md:56-60`）。
7. **插件配置只从 `Config` 读、只经 `configEditor.edit()` 写**，绝不自己改 profile 的 `cordis.patch.yml`；密钥走 `ctx.credentials.modifyRecord()`（`refs/configuration.md:1-12`；`dsh-credentials/README.md:65-83`）。
8. **兼容性只认 `engines.dsh`，一旦存在就完全忽略 `peerDependencies` 里的 dsh 包**（`dsh-app-boot/src/plugin-compatibility.ts:55-66,87-114`）。非 dsh 的 peer（如 `@deepseek-ai/cordis`）根本不参与门禁。
9. **安装新 bundle = 追加到 `dsh.profile.bundles` 末尾**，因此你的 patch 层在官方层之后 → 覆写官方 preset 天然生效（`dsh-plugin-manager/src/operations.ts:95-128`；`dsh-plugin-manager/README.md:40`）。
10. **`files` 只管 npm 打包容，本地目录安装是 `link:`，`files` 不过滤**（`refs/host-plugin.md:36`）。

---

<a id="1-npm-包形态字段全集与失效症状"></a>
## 1. npm 包形态：字段全集与失效症状

### 1.1 权威字段表

| 字段 | 必须 | 权威定义 | 确切含义 / 失效症状 |
|---|---|---|---|
| `name` | ✅ | npm | 同时是 **Client bundle 的注册 id**、client-modules 的浏览器模块 id、`dsh.client.inject` 边的名字。改名 = Client 半整体失联。 |
| `version` | ✅ | npm | `list_versions`/`updateBundle` 依据；`engines.dsh` 门禁用运行版本比对。 |
| `type` | ✅ 建议 `"module"` | npm | Host 入口是 ESM。缺省时 `.js` 按 CJS 解析，`export function apply` 语法错误。 |
| `main` | ✅ | npm | Host 入口（`refs/host-plugin.md:10`）。与 `exports["."]` 同时存在时 `exports` 优先，但 `main` 缺失会让不支持 `exports` 的读者（部分工具）失败。 |
| `exports["."]` | ✅ | `DshPackageManifest` (`dsh-package-manifest/src/types.ts:8-29`) | Host 入口。**必须可解析**，否则 Loader 无法 import。 |
| `exports["./client"]` | Client 半必须 | `dsh-client-modules/src/index.ts:203-214` | 只接受 **字符串** 或 **{default: string}** 形式；缺失 → `client-modules: <pkg> declares dsh.client but exports no "./client" bundle`（`:906-912`）→ fiber FAILED、boot audit 报错。 |
| `exports["./locale/*.json"]` | 有 locale 时 | `dsh-app-boot/src/package-meta.ts:175-201` | 通过 Node exports 解析 `<spec>/locale/en.json` 与同目录其余 `*.json`。**不导出就永远读不到 title/description**，只回落到 `package.json.name`/`description`。 |
| `exports["./icon"]` 或顶层 `icon` | 有图标时 | `package-meta.ts:22-55,110-117` | 顶层 `icon` 优先（相对 manifest 目录）；否则 `<spec>/icon`。限 SVG/PNG/JPEG/WebP、**≤256 KiB**、realpath 后必须在包内。超限/越界 → 该插件条目的 `error` 诊断且**不尝试导出图标**（文字仍显示）。 |
| `exports["./cordis.patch.yml"]` | 可选 | `dsh-web-app/package.json` | 让 patch 文件成为可解析资源（诊断/工具用）；profile 启动走 `dsh.bundle.patch` 的路径拼接，不靠它。 |
| `exports["./package.json"]` | ✅ 强烈建议 | `refs/host-plugin.md:47`；`package-meta.ts:102` | `readPluginMeta` 用它做 `name`/`description`/`icon` 回落；`dsh-client-modules` 用 `require('<pkg>/package.json')` 兜底定位 manifest（`index.ts:966-976`）。缺 → 回落链断一半。 |
| `files` | 发布必须 | npm | **决定 tarball 内容**。必须含：所有 runtime `lib/**`、`cordis.patch.yml`、每个 `presets/*.patch.yml`、`locale/*.json`、`icon.*`、`docs`（详情页）、`src`（可选，便于排错）。漏 `presets/` → 安装后 patch 文件不存在 → bundle 装配失败。**本地 `link:` 安装不生效**（`refs/host-plugin.md:36`）。 |
| `dsh.bundle.patch` | bundle 必须 | `types.ts:70-78`；`dsh-app-boot/src/profile.ts:54-60` | 一个路径字符串，或 **有序数组**。相对声明包根。数组顺序 = 应用顺序。 |
| `dsh.bundle.platforms` | 可选 | `types.ts:72-73`；`plugin-manager/src/operations.ts:112-118` | `process.platform` 白名单（`linux`/`darwin`/`win32`）。不匹配 → 装得下但**不写进 `dsh.profile.bundles`**，返回 `unsupported-platform`。 |
| `dsh.bundle.listedByDefault` | 可选 | `types.ts:76-77` | 省略 = `true`。`false` 让 bundle 默认不出现在 GUI 列表（`More` 里可见）。第三方插件一般省略。 |
| `dsh.profile.bundles` | ⛔ 不要写 | `types.ts:80-84`；`profile.ts:198-217` | 这是 **profile 目录** `package.json` 的字段，不是插件包的。写进插件包无效且会被误读为「本包声明了一个 profile」。 |
| `dsh.client.platform` | Client 半必须 | `types.ts:86-99`；`manifest.ts:173-192` | 必须存在且为字符串；consumer 只选 `"web"`。**非 `"web"` 等价于没有 Client 半**（`index.ts:906` 的 `decl.platform !== 'web'` 直接 return null）。 |
| `dsh.client.inject` | 可选 | `types.ts:88-90`；`system.ts:274-279` | 「到达顺序提示」：本行 factory 注册前，先让这些包的行到达。**不是** Cordis 服务注入，也**不产生**模块图排序边；名字不存在就静默跳过（`graphRows.get(name) === undefined → continue`）。 |
| `dsh.client.external` | 可选（外部插件基本不需要） | `types.ts:94-99`；`system.ts:274-283`、`index.ts:565-580` | 声明「基座之外的精确模块请求」。**只有它会建模块图边并做自请求/环检测**。第三方插件一般 `require` 的全在平台表里 → 不写。 |
| `dsh.client.immediately` | 可选 | `manifest.ts:185-190`；`client-modules.md:88` | 第一阶段（stage-one）预取/注册屏障。`true` = 在 Cordis 树组合前并发预取该 bundle。对「必须在首屏渲染前注册」的 UI 用 `true`，否则省略（进 application batch）。 |
| `engines.dsh` | 强烈建议 | `plugin-compatibility.ts:55-62`；`types.ts:58-68` | 唯一被 DSH 门禁读取的兼容声明。**存在即独占判断**。不满足 → 安装被拒（`incompatible-version`），或启动时 deny。 |
| `engines.node` | 可选 | `types.ts:63` | DSH 门禁不读它；pnpm 只警告（除 `engine-strict`）。建议 `>=24.9.0`（= DSH 自身要求，见 `dsh/package.json`）。 |
| `peerDependencies` | 可选 | `plugin-compatibility.ts:63-66` | 仅当**没有** `engines.dsh` 时才检查，且只检查 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*`。`@deepseek-ai/cordis`、`@deepseek-ai/schemastery` 等**永不**参与门禁。 |
| `dependencies` | 可选 | `plugin-manager/src/operations.ts:88-119` | **绝不放 `@deepseek-ai/dsh-*`**：会往 profile 里装第二份 DSH 包。只放真正的第三方运行时依赖（如 `zod`、SDK）。 |
| `devDependencies` | ✅ | 仓库惯例 | 所有 dsh 类型包、`react`、`@types/*`、bundler。`refs/compositions.md` 之外由 `dsh-ntr/package.json:48-107` 给出现成清单。 |
| `publishConfig.access` | scoped 包必须 | npm | scoped 包默认 restricted → `npm publish` 直接 402。`"access": "public"`。 |
| `license` | 必须 | npm | 打包/合规。 |
| `bin` | 可选 | npm | 与 DSH 无关的普通 npm CLI（`dsh-better-search/package.json:76-78` 用它做离线工具）。**不注册任何 DSH 命令**。 |
| `repository` / `homepage` / `bugs` | 建议 | `plugin-manager/README.md:56` | `updateBundle` 的 `git` 通道、详情页 README 回落、Discover 页展示都读它。 |
| `icon`（顶层） | 可选 | `types.ts:15-16` | 优先级高于 `./icon` 导出。 |
| `keywords` | 可选 | 仓库惯例 | 只用 `deepseek-harness` / `dsh-plugin` / `dsh-bundle` 这类；**`experimental` 前缀不会产生 Experimental 标记**（`ui-plugin-manager/README.md:151`，标记由 `dsh-official-bundles` 的 `EXPERIMENTAL_BUNDLES` 决定）。 |
| `private` | ⛔ 发布包不能有 | npm | `true` 会阻止 `npm publish`。只在本地实验 bundle 用（`refs/host-plugin.md:13`）。 |
| `allowScripts` / `pnpm.onlyBuiltDependencies` | 视 bundler 而定 | `dsh-ntr/package.json:132-134` | 只影响**你自己的开发树**，不影响用户 profile。用户侧的构建脚本审批在 profile 的 `pnpm-workspace.yaml`（`plugin-manager/README.md:72`）。 |

### 1.2 完整可用模板

```json
{
  "name": "all-agents-in-dsh",
  "version": "0.1.0",
  "description": "Project external coding agents (Codex, Claude Code, Cursor, Antigravity) into DSH's native Web UI through the Paseo daemon: conversation, settings page, and the AAID agent preset.",
  "type": "module",
  "license": "MIT",
  "publishConfig": { "access": "public" },
  "repository": {
    "type": "git",
    "url": "git+https://github.com/ds-hu/all-agents-in-dsh.git"
  },
  "homepage": "https://github.com/ds-hu/all-agents-in-dsh#readme",
  "bugs": { "url": "https://github.com/ds-hu/all-agents-in-dsh/issues" },
  "keywords": ["deepseek-harness", "dsh", "dsh-plugin", "dsh-bundle", "cordis", "agent-preset", "paseo"],

  "main": "lib/index.js",
  "types": "lib/types/index.d.ts",
  "exports": {
    ".": { "types": "./lib/types/index.d.ts", "default": "./lib/index.js" },
    "./client": { "types": "./lib/types/client/index.d.ts", "default": "./lib/client.js" },
    "./cordis.patch.yml": "./cordis.patch.yml",
    "./presets/*.patch.yml": "./presets/*.patch.yml",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg",
    "./package.json": "./package.json"
  },
  "files": [
    "lib",
    "presets",
    "locale",
    "docs",
    "cordis.patch.yml",
    "icon.svg",
    "README.md",
    "README.zh-CN.md",
    "LICENSE"
  ],

  "dsh": {
    "bundle": {
      "patch": ["./cordis.patch.yml", "./presets/aaid.patch.yml"]
    },
    "client": {
      "platform": "web",
      "inject": [
        "@deepseek-ai/dsh-client-ui-settings",
        "@deepseek-ai/dsh-client-locale",
        "@deepseek-ai/dsh-client-ui-sidebar"
      ]
    }
  },

  "engines": { "node": ">=24.9.0", "dsh": ">=0.2.2-rc.5 <0.3.0" },

  "scripts": {
    "typecheck": "tsc --noEmit",
    "build": "tsc -p tsconfig.host.json && tsdown",
    "prepack": "npm run build",
    "test": "node --test test/*.test.mjs"
  },

  "peerDependencies": {
    "@deepseek-ai/cordis": "~4.1.0"
  },
  "devDependencies": {
    "@deepseek-ai/cordis": "~4.1.0",
    "@deepseek-ai/dsh-agent-preset": "0.2.2-rc.5",
    "@deepseek-ai/dsh-agent-preset-registry": "0.2.2-rc.5",
    "@deepseek-ai/dsh-package-manifest": "0.2.2-rc.5",
    "@deepseek-ai/dsh-tools": "0.2.2-rc.5",
    "@deepseek-ai/dsh-system-prompt": "0.2.2-rc.5",
    "@types/node": "^22.19.0",
    "@types/react": "^19.2.0",
    "react": "^19.2.0",
    "tsdown": "^0.23.0",
    "typescript": "^5.9.0"
  }
}
```

> 决策点：**不要把 `@deepseek-ai/dsh-*` 放进 `dependencies`**。运行时它们全部由安装目录提供（`dsh-app-boot/src/profile.ts:16-21`：「a bundle name resolves first from the dsh installation, then from the profile」；profile 的 `pnpm-workspace.yaml` 是 `nodeLinker: hoisted` + `autoInstallPeers: false`，`profile.ts:30-39`）。放进 `dependencies` 会让 profile 里出现第二份 `cordis`，`ctx` 身份错乱。

---

<a id="2-cordispatchyml-方言与一条-patch-干四件事"></a>
## 2. `cordis.patch.yml` 方言与「一条 patch 干四件事」

### 2.1 方言（权威：`refs/composition-reference.md:5-20`）

顶层是 **YAML 数组**，每项是一个 patch mapping：

| 形态 | 语义 |
|---|---|
| `- insert: [rows…]` | 追加行。若 `id` 命中的已存在行是 `group: true`，则追加进该行 `config` 列表。 |
| `- id: <existing>` | 覆写该行。**`config` 整体替换，绝不深合并** → 必须把该行需要的每个键都重述。 |
| `- id: … , name: <同值>` | 「断言」现有插件名，不改名（`name` 只要 truthy 就按断言处理）。 |
| `- id: <不存在>` / 无 `id` 的非 insert | 警告并跳过。 |

行字段：`id`、`name`（插件包 specifier；insert 的**相对路径锚定在 patch 文件旁边**）、`config`、`disabled`、`inject`、`intercept`、`isolate`、`group`、`platforms`（`refs/composition-reference.md:13`）。

`disabled`：布尔 / `null` / `!!js` 表达式，**每次挂载判定时求值**；`disabled` 的行不需要 `config`（`group: true` 除外）。

`!!js`：写字面量 `!!js`，不是 `!js`。
- 在 `config` 内 → 该行声明的 injections 激活**之后**、针对**该插件自己的 ctx** 求值：`!!js dshHomePath('sessions')`、`!!js "!ctx.get('profileContext')"`。
- 在 `disabled` 内 → 针对 **Loader ctx** 求值（`refs/composition-reference.md:16-17`；`docs/cordis-primer.md:37-39`）。
- 其余行元数据（`id`/`name`/`isolate`…）保持字面量。

`isolate`：`{ <serviceName>: true | <realmLabel> }`。preset 里**提供服务**的插件必须把 provider 与全部 consumer 放进同一 realm（`refs/compositions.md:75`；`dsh-agent-preset-registry/README.md:58`）。

### 2.2 patch 层序（决定覆写能否生效）

```
空 entry 列表
 → profile 的 dsh.profile.bundles 依次应用每个 bundle 的 patch 文件（数组内按序）
 → profile 自己的 $DSH_HOME/profiles/<p>/cordis.patch.yml
 → home patch
 → 启动时 --patch 覆盖层
```
（`dsh-app-boot/src/profile.ts:1-22`；`docs/architecture.md:33-40`）

新装 bundle 被**追加到 `dsh.profile.bundles` 末尾**（`plugin-manager/src/operations.ts:120-124` 的 `bundles.push(name)`；`plugin-manager/README.md:40`「enabling appends the bundle at the end, which can change configuration precedence」）。所以本包 patch 层永远在 `@deepseek-ai/dsh-web-app` 之后 → **覆写官方 preset 天然生效**。

### 2.3 一条 bundle patch 同时做四件事（真实最小示例）

`cordis.patch.yml`（挂 Host + 挂 Client；Client 半靠 `package.json` 的 `dsh.client`，**不在 patch 里出现**）：

```yaml
# Host 行 = Client 行的同一行。id 可任意，但 name 必须是裸包名，
# 否则 client-modules 匹配不到 dsh.client（index.ts:891-916）。
- insert:
    - id: all-agents-in-dsh
      name: all-agents-in-dsh
      config:
        paseoBaseUrl: !!js process.env.AAID_PASEO_URL ?? 'http://127.0.0.1:6767'
        defaultAgent: codex
```

`presets/aaid.patch.yml`（声明自有 preset + 覆写官方 `standard`）：

```yaml
# ① 声明自有 preset（Loader 行 id 惯例 preset-<config.id>）
- insert:
    - id: preset-aaid
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: aaid                       # 必填，小写字母/数字/连字符；session 存这个值
        name: AAID 模式                 # 自定义 preset 的文案不翻译（display.ts:53-73）
        description: 会话由 Paseo daemon 的外部 Agent 驱动，宿主只提供外壳与转接。
        order: 6                       # 升序；未设 = Infinity
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: >-
                This session is driven by an external coding agent through the
                Paseo daemon. The harness contributes no tools and no context.
              complete: true            # 抑制静态身份与 deployment persona
              includeRuntimeContext: false
          # 只挂本包自己导出的子路径，名字必须能从 profile 解析（见 §5.3）
          - id: aaid-guard
            name: all-agents-in-dsh/preset-guard

# ② 覆写官方 standard preset：id 命中，config 整体替换 → 必须完整重述
- id: preset-standard
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: standard
    order: 1
    plugins:
      # ……把 dsh-web-app/presets/standard.patch.yml:10-137 的列表整体抄来再改
      - id: persona
        name: '@deepseek-ai/dsh-persona'
        config:
          prefix: You are a coding agent powered by the {{model}} model.
      # …
```

同时 `dsh.bundle.patch` 必须把两个文件都列上：

```json
"dsh": { "bundle": { "patch": ["./cordis.patch.yml", "./presets/aaid.patch.yml"] } }
```

> 真实对照：`@deepseek-ai/dsh-web-app` 的 `dsh.bundle.patch` 就是 5 个文件的数组（`dsh-web-app/package.json`），其 `presets/standard.patch.yml:1-4` 与 `presets/minimal.patch.yml:1-4` 的注释明确写了「Edits saved from the Web editor override this row's `config.plugins` by id from the profile patch」。

**关于「一条 bundle patch」的准确说法**：Client 半**不可能**出现在 patch 里（它是 `package.json` 声明 + 自动扫描）。所谓「一条 patch 挂 Client」= 同一行既是 Host 行也是 Client 行。若要「Client 页面必须比 Host 行活得久」，把它拆成独立包（`ui-plugin-manager/README.md:151`；`adding-a-settings-card.md:58`）。

---

<a id="3-client-bundle-打包lazy-cjs-abi-与构建模板"></a>
## 3. Client bundle 打包：lazy-CJS ABI 与构建模板

### 3.1 ABI 精确定义

```ts
// dsh-client-modules/src/client/manifest.ts:362-375
interface ClientBundleRegistration {
  /** Plugin id (package name) — the registration key; must match the graph row being executed. */
  id: string
  /** Package-local chunk filename; absent for the package's `client.js` entry. */
  chunk?: string
  factory: (require: ClientBundleRequire) => Record<string, unknown>
}

// :348-360
interface ClientBundleRequire {
  (specifier: string): unknown            // 同步：平台表 → 已物化记录 → 已注册 factory
  async(specifier: string): Promise<unknown>  // './client.<name>.js' 相对 chunk
  asset(reference: string): string        // 'plugins/<pkg>/assets/<emitted path>'
}
```

- **`id` = 包名**。注册时 `stripClientSuffix(id)`，所以 `all-agents-in-dsh` 与 `all-agents-in-dsh/client` 等价（`system.ts:166-171`；`manifest.ts:218-220`）。写成别的名字 → 该行的 factory 永远不出现 → 浏览器报 `could not load "<id>": … loaded without registering "<id>" via __ModuleLoader__.load`（`system.ts:209-247`）。
- **`factory` 只在「物化」时跑一次**，返回值就是这个模块的 `exports`（`system.ts:300-325`）。工厂内**不允许有副作用**（`refs/ui-plugin.md:13`），CSS 注入属于例外——它必须发生在物化期才能被 loader 认领（见 §3.4）。
- **exports 必须是 Cordis 插件对象**：`{ name?, inject?, apply(ctx) }`。浏览器里 Cordis 会 mount 它。
- **重复注册直接抛错**：`duplicate factory registration for "<id>" (bundle executed twice without invalidate?)`（`system.ts:172-176`）。所以 bundle 里**不能**有第二次 `load()` 调用。
- **脚本是 classic script**（`system.ts:15-17` `document.createElement('script')`），无 `type="module"`。顶层 `import`/`export` = 语法错误 = 整批组合脚本失效。
- **map 可选**：`readSourceMap` 读 `${clientPath}.map`，失败静默返回 undefined（`index.ts:366-386`）。有就必须是 Source Map v3。

### 3.2 产物形态（第一方实名样板）

```js
window.__ModuleLoader__.load({id:`@deepseek-ai/dsh-client-ui-plugin-manager`,factory:require=>{
  var module={exports:{}};var exports=module.exports;
  Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});
  let react_jsx_runtime=require("react/jsx-runtime");
  let react=require("react");
  /* …bundle body… */
}});
```
（`dsh-client-ui-plugin-manager/lib/client.js:1-6` 逐字节形态）

chunk（`require.async('./client.terminal.js')` 对应）多一个 `chunk` 字段：
```js
window.__ModuleLoader__.load({id:`@deepseek-ai/dsh-client-ui-sidebar-terminal`,chunk:`client.terminal.js`,factory:require=>{…}})
```
（`dsh-client-ui-sidebar-terminal/lib/client.terminal.js:1`）

### 3.3 哪些模块由宿主提供

**平台表（直接 `require`，无需任何声明）** — `qJ()` in `dsh-web-frontend/dist/assets/index-Ciz7DZxv.js`：

```
react   react/jsx-runtime   react-dom   react-dom/client
@deepseek-ai/cordis   zod   @tanstack/react-virtual
@deepseek-ai/dsh-client-store
@deepseek-ai/dsh-client-ui-slots
@deepseek-ai/dsh-client-ui-primitives
@deepseek-ai/dsh-client-ui-dockkit
```

- 表外的每次 `require` 都必须在 **`dsh.client.external`** 里精确声明，或由另一个已加载包的 factory 提供；否则物化时抛：
  `client-modules: require("<spec>") missed the module table — not a platform seed word, not a materialized module, and no registered package factory (a build-time externals drift, or a dynamic dependency that did not arrive)`（`system.ts:329-341`）。
- **第三方插件实践上不需要 `external`**：`react`/`react-dom`/`cordis`/`slots` 全在表内。`practices.md:35` 明确禁止 `require('@deepseek-ai/dsh-client-ui-primitives')`（API 随时改、组抛错会让整个 slot entry 变白屏，控制台 `slot entry crashed in '<slot>'`），尽管它**确实**在表里。`external` 只用于跨插件取模块，而 `docs/subsystems/web-client.md:91` 禁止 feature 包互相 runtime-import。
- **绝不要 `neverBundle: []`（全打包）**：打进第二份 `react` → 组件里 `useState` 报 "Invalid hook call"，或两份不同 `ctx.slots` 注册表。

### 3.4 CSS 怎么进

机制（`system.ts:57-86`；`entry-lifecycle.ts:20-27`）：
1. 物化前记录当前所有 `style:not([data-plugin])`；
2. `factory(require)` 执行；
3. 物化后，**新出现的 untagged `<style>`** 被打上 `data-plugin="<包名>"` 并计入该模块的 `styles`；
4. HMR/禁用该包时，`removeOwnedStyles(id)` 按 `data-plugin` 逐个 remove。

因此两种正确做法：

**(A) 工厂体内注入（推荐，享受自动清理）**
```js
const CSS = `...`;
const tag = document.createElement('style');
tag.setAttribute('data-plugin-css', 'all-agents-in-dsh');   // 可选：区分多张表
tag.textContent = CSS;
document.head.appendChild(tag);   // 工厂体内，loader 会认领并打 data-plugin
```

**(B) `apply` 里用 effect（自己管清理）** — `dsh-better-search/lib/client.js:3002` 的 `ctx.effect(() => mountCss(), 'better-search: stylesheet')`。此时标签**已经**在物化后被认领过吗？不是：`apply` 在 Cordis mount 时执行，晚于物化 → 该 `<style>` 是 untagged，不会被 `removeOwnedStyles` 清掉，必须自己在 disposer 里 `tag.remove()`。`dsh-better-search` 确实自己 remove。

**CSS Modules**：第一方用仓库内私有 tsdown 预设编译成「类名对象 + 一张 `<style>`」：
```js
/* dsh-client-ui-plugin-manager/lib/client.js — 编译后形态 */
// var css = `…source: …/PluginManagerPage.module.css`;
if (typeof document!==`undefined` && document.querySelector(`style[data-plugin-css=`+JSON.stringify(tagId)+`]`)===null){
  const tag=document.createElement(`style`);
  tag.dataset.plugin=`@deepseek-ai/dsh-client-ui-plugin-manager`;
  tag.dataset.pluginCss=tagId; tag.textContent=css; document.head.appendChild(tag)
}
var PluginManagerPage_module_css_default={"actions":`X_2TxG_actions`,…};
```
该预设位于仓库内 `packages/client/tsdown.client.ts`，**未发布**（`adding-a-settings-card.md:60`：「the `clientBundle` tsdown preset that emits it lives in `packages/client/tsdown.client.ts` rather than in a published package, so a package outside this repository reproduces that build itself」）。第三方两条路：自己写一个 tiny CSS-Modules 插件（`local-css` + 模板生成器），或直接写普通 CSS 字符串 + 前缀类名（更省事，推荐给 AAID）。

### 3.5 为什么产物必须是 CJS

1. 加载器是 classic `<script>`（`system.ts:15-17`），ESM 语法直接 parse 失败；
2. 模块表是 **lazy-CJS**：`require` 同步、factory 形 CJS、require 环致命（`system.ts:307-309`；`manifest.ts:1-25`）；
3. Host 侧只有 `exports["./client"]` 一个路径；不给 ESM 分支；
4. combo 脚本把多个包的 `client.js` **首尾拼接**成一个脚本（`client-modules.md:104`），拼 ESM 是不可能的。

### 3.6 tsdown 模板（推荐；照 `dsh-ntr/tsdown.config.mjs` 实测形态）

```js
// tsdown.config.mjs
import { defineConfig } from 'tsdown'

const ID = 'all-agents-in-dsh'

// 只列「平台表之外」的东西；本插件实际只需要 react 系列。
// 注意：把 react 打进产物 = 两份 React = Invalid hook call。
const EXTERNAL = ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/cordis']

export default defineConfig({
  name: `${ID}/client`,
  entry: { client: 'src/client/index.tsx' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  dts: false,
  sourcemap: true,
  clean: false,
  deps: { neverBundle: EXTERNAL },
  define: { 'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production') },
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    footer: 'return module.exports; } });',
  },
})
```

（`dsh-ntr/tsdown.config.mjs:13-49` 同形；其注释写明「DSH's client-modules runtime is a lazy CJS loader — the artifact must register itself through `window.__ModuleLoader__.load({ id, factory })` instead of shipping bare ESM」。）

### 3.7 esbuild 模板（零框架备选）

```bash
esbuild src/client/index.tsx \
  --bundle --format=cjs --platform=browser --target=es2022 \
  --outfile=lib/client.js --sourcemap \
  --external:react --external:react-dom --external:react/jsx-runtime --external:@deepseek-ai/cordis \
  --banner:js='window.__ModuleLoader__.load({id:"all-agents-in-dsh",factory:(require)=>{var module={exports:{}};var exports=module.exports;' \
  --footer:js='return module.exports;}});'
```

### 3.8 手写方案（第三条路，最省依赖）

`dsh-better-search`、`dsh-better-remote`、`dsh-tailcat-remote` 都是**手写** `client.js`（无 bundler），用 `const h = React.createElement` 代替 JSX。`dsh-better-remote/client.js:1-40` 甚至在 `load()` 之前跑一段 IIFE 做 WebView 垫片。适合「设置页 + 少量面板」体量的 AAID：

```js
/* lib/client.js — 手写，无构建步骤 */
window.__ModuleLoader__.load({
  id: 'all-agents-in-dsh',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const NS = 'allAgentsInDsh';
    const CSS = `.aaid-page{color:var(--dsw-alias-text-primary)}`;
    // 工厂体内注入 → loader 自动打 data-plugin 并在卸载时清理
    if (typeof document !== 'undefined' && !document.querySelector('style[data-plugin-css="aaid"]')) {
      const tag = document.createElement('style');
      tag.dataset.plugin = 'all-agents-in-dsh';
      tag.dataset.pluginCss = 'aaid';
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }
    function Page(props) { return h('div', { className: 'aaid-page' }, props.t('title')); }
    return {
      name: 'all-agents-in-dsh-client',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en: { title: 'All agents' }, zh: { title: '全部 Agent' } }), 'aaid: dictionary');
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'all-agents-in-dsh#all-agents-in-dsh',
          locale: NS,
        }, Page)), 'aaid: settings page');
      },
    };
  },
});
```

### 3.9 常见失败模式

| 症状 | 根因 | 定位 |
|---|---|---|
| `could not load "<id>": … loaded without registering "<id>" via __ModuleLoader__.load` | 产物顶层用了 ESM；或 `id` 不等于包名；或 `load()` 被包了一层 IIFE 之外的异步；或脚本 parse 失败（JSX 未编译） | `system.ts:209-247` |
| `duplicate factory registration for "<id>"` | bundle 内出现第二次 `load()`（例如把 chunk 一起拼进来） | `system.ts:172-176` |
| `require("x") missed the module table` | 把平台表外的包打了 external，但没写 `dsh.client.external` | `system.ts:329-341` |
| React "Invalid hook call" | `react` 被打进产物 | 检查 `neverBundle`/`--external` |
| 页面 CSS 在插件关闭后残留 | `<style>` 在 `apply` 里注入（晚于物化，未被认领） | `system.ts:71-86` + `entry-lifecycle.ts:20-27` |
| `declares dsh.client but exports no "./client" bundle` | `exports` 缺 `./client`，或写成条件对象但无 `default` | `index.ts:906-912` |
| Host 启动 fiber FAILED、boot audit 报一行 build instruction | `dsh.client` 存在但 `lib/client.js` 未构建/未提交/未进 `files` | `client-modules/README.md:59`；`index.ts:1017-1030` |
| 改了代码页面没变 | bundle 的 rev 由 mtime/ctime/size 派生；`package.json` 改动只在 entry 重启或 Host 重启时生效 | `client-modules/README.md:149`；`client-modules.md:100` |

---

<a id="4-host-侧契约"></a>
## 4. Host 侧契约

### 4.1 入口如何被加载

- Loader 行 `name: 'all-agents-in-dsh'` → 从 **dsh 安装** 优先、**profile** 兜底解析为包 specifier（`dsh-app-boot/src/profile.ts:16-21`），再按 ESM `exports["."]`（或 `main`）import。
- 一个 bundle 可以只声明相对路径（`name: './index.js'`）——但那样 **client-modules 不会给它 Client 半**（`locatePkgJson` 对相对 specifier 走 `nearestPackage`，能定位到包，但仍要求行 specifier 是裸包名才算 client 行；`index.ts:931-967`）。**结论：Host 行一律写裸包名。**

### 4.2 导出契约（二选一，不可混用；`refs/host-plugin.md:58-65`）

```ts
// 形态 A：函数插件（推荐）
export const name = 'all-agents-in-dsh'        // 可选，仅诊断
export const inject = ['webServer', 'credentials'] as const   // 可选
export const Config = z.object({ … })          // 可选；声明后行 config 会在激活前被校验
export function apply(ctx, config) { … }        // 必须把所有注册放进 ctx.effect/ctx.on 并返回清理

// 形态 B：Service 类作为 default export
export default class AllAgents extends Service { … }
```

- **声明 `Config` 的后果**：该行的 `config` 在激活前被校验，且会**出现在配置编辑器里**（`refs/host-plugin.md:65`；`dsh-ntr/cordis.patch.yml:38-40` 反面教材：为「永不被改」而**故意不声明 `Config`**）。
- `Config` 用 `@deepseek-ai/schemastery`（`docs/cookbook/adding-a-settings-card.md:9-21`）。要热改字段：`z.string().volatile()`，读时 `config.field.get()`；`loader/volatile-update` 事件里刷新。

### 4.3 `inject` 可用的服务名（全部有源码出处）

| 服务 | 出处 | 用途 |
|---|---|---|
| `loader` | `dsh-client-modules/src/index.ts:647` | Loader 本体；`clientModules` 自身就 `static inject = ['loader']` |
| `webServer` | `docs/subsystems/web-server.md:203` | 注册 HTTP 路由（见 4.4） |
| `web` | `docs/subsystems/web.md:162` | Web 搜索/抓取 facade（`dsh-better-search/lib/index.js:29` 就是用 `['webServer','web']`） |
| `settings` / `settingsController` | `docs/subsystems/settings.md:27,77` | Config 表单投影 / Remote 面 |
| `sessions` / `sessionController` | `docs/subsystems/session.md:1106,876` | `SessionStore` / Remote 面 |
| `agents` / `agentLoop` / `agentPresets` / `agentDefaultModel` | `docs/subsystems/core.md:684,537,577,512` | Agent 注册表 / 驱动器 / preset 注册表 / 默认模型 |
| `tools` | `docs/subsystems/tools.md:650` | 工具注册表 |
| `systemPrompt` | `docs/architecture.md:93` 表 | prompt 段 |
| `userQuestions` | `docs/subsystems/user-questions.md:234` | 向用户提问 |
| `credentials` / `credentialsController` / `authorization` | `docs/subsystems/credentials.md:137,230,76` | 密钥与授权记录 |
| `approval` | `docs/subsystems/approval.md:100` | 单次动作审批 |
| `sandbox` / `sandboxPolicy` | `docs/subsystems/sandbox.md:178,202` | 沙箱后端 / 策略 |
| `jobs` / `jobController` | `docs/subsystems/jobs.md:443,398` | 后台任务 |
| `terminals` | `docs/subsystems/terminal.md:103` | 持久终端 |
| `skills` / `sessionSkillCatalog` | `docs/subsystems/skills.md:268,249` | 技能 |
| `clientModules` | `docs/subsystems/client-modules.md:136` | 读/重建 client 图（诊断用） |
| `configEditor` | `refs/configuration.md:7`（`ctx.get('configEditor')`） | **唯一**合法的运行期配置写入口 |
| `logger` | 继承自 Cordis Context（`ctx.logger.info/warn/error`），`dsh-client-modules/src/index.ts:906` 附近实际使用 | 结构化日志 |

**可选服务写成 `inject` 或 `ctx.inject([...], cb)`**，让插件在没有该服务的 profile 里保持 inactive 而不是抛错（`refs/practices.md:20`）。`dsh-better-search/lib/index.js:29` 与 `refs/compositions.md:73` 是正面样板；`ctx.inject` 的晚到重试见 `dsh-ntr/presets/acp/acp-guard.mjs:519-527`。

### 4.4 Host 自定义 HTTP 端点（设置页数据面）

```js
export const inject = ['webServer']
export function apply(ctx, config) {
  const unregister = ctx.webServer.register({
    kind: 'prefix',          // 'exact' | 'prefix'（prefix p 匹配 p 与 p/<anything>）
    path: '/all-agents/api', // 绝对路径，无尾斜杠
    handler: (req, res) => { /* 拥有完整响应生命周期，可长连 */ },
  })
  return () => unregister()
}
```
（`dsh-host-webserver/src/index.ts:48-62`；真实用法 `dsh-better-search/lib/index.js:74-84`。另有 `registerUpgrade`（WS）、`registerFallback`（唯一 SPA 兜底）、`tapIndex`（改 index.html）。）

### 4.5 `ctx.effect` 生命周期

```ts
ctx.effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>>
ctx.effect(execute: () => Effect,      label?: string): AsyncDisposable<Promise<void>>
// Effect 可以是：清理函数 | generator（逐个 yield 注册 disposer）| void
```
（`@deepseek-ai/cordis/lib/types/fiber.d.ts:43-52,161-163`）

规则（`docs/cordis-primer.md:13,44`；`refs/practices.md:8`）：
- 每个注册都要有 disposer，**要么 `ctx.effect` 返回，要么用 Cordis 的 `ctx.on`**；
- 拆解顺序重要时把它们放进**同一个** effect；
- 注册在**别的 ctx**（如 `agent.ctx`）上的东西有双 owner：也要把 disposer 存入自己的 effect，任一侧拆除都能清干净（`refs/practices.md:19`）。

### 4.6 HMR / patch reload 对长连接的影响

| 变更 | Host 侧效果 | 对长连接的含义 |
|---|---|---|
| 改 `config` 的**普通**字段 | 插件**重启**（fiber 拆除 → `apply` 重跑）（`refs/configuration.md:12`） | SSE/WS/子进程全部断。必须在 `apply` 返回的清理里显式关闭，否则泄漏旧连接 |
| 改 `.volatile()` 字段 | **原地更新**，`apply` 不重跑 | 需要 `loader/volatile-update` 里重新读取生效 |
| 改 bundle patch 文件 / `plugin_manager` 操作 | profile 重组（HMR 开启时立刻生效；关闭则 `restart-required`）（`dsh-plugin-manager/README.md:14,31`） | 同上；`dsh-hmr` 的 `root: []` = 只监听配置（`dsh-hmr/README.md:27-34`） |
| 替换**已安装**的包 | 需要重启才能加载新 JS 代（`refs/host-plugin.md:75`） | — |
| Client bundle 重新构建 | rev 变化 → 该行切到单资源 URL 并重新物化；旧 `<style data-plugin>` 被清（`client-modules.md:104,124`；`entry-lifecycle.ts:20-27`） | 客户端插件的 `apply` 会重跑，effect 清理是唯一正确退出路径 |

`dsh-hmr` 在 base 层默认 `root: []`（仅配置监听），由 launcher 是否提供 `profileContext` 决定启用（`dsh-hmr/README.md:27`）；headless/sdk/acp 在 YAML 里禁用它。

---

<a id="5-presetaaid-模式"></a>
## 5. Preset（AAID 模式）

### 5.1 完整声明方式

`@deepseek-ai/dsh-agent-preset` 就是一个普通 Service 类插件：读 config → `ctx.agentPresets.register(config)`（`dsh-agent-preset/src/index.ts:12-29`）。`Config` 用 schemastery 校验（`:16-23`）：

| 字段 | 必填 | 语义 |
|---|---|---|
| `id` | ✅ | preset 身份。session 存这个值；`agentPresets.list` 用它排序兜底；`preset-<id>` 是 Loader 行 id 惯例（`refs/compositions.md:9`） |
| `plugins` | ✅ | Cordis entry 列表（同 patch 行方言，`group`/`isolate`/`disabled`/`!!js` 全可用） |
| `name` | — | 显示名。**自定义 preset 的文案不翻译**（`dsh-agent-preset-registry/src/display.ts:53-73`：只有 4 个官方 id 走字典） |
| `description` | — | 显示说明，同上不翻译 |
| `order` | — | 升序；未设 = `Infinity`，同 order 按 `id.localeCompare`（`src/index.ts:204`） |

Loader 行 `id` 与 `config.id` 是两件事：前者用于 patch 寻址，后者是身份（`dsh-agent-preset/README.md:48`）。

### 5.2 在「新建会话」里可选 —— 事实清单

- **不需要额外声明**。自定义 preset 进 roster 的唯一条件是**注册成功**：`agentPresets/list` 返回 `{ id, name?, description?, order?, broken?, isDefault }`（`dsh-agent-preset-registry/src/index.ts:193-215`）。
- **分组**：Web UI 只有两组——`Built-in` / `Custom`（`dsh-client-ui-agent-preset/lib/client.js` 的 `en={…builtInGroup:'Built-in',customGroup:'Custom'…}`）。第三方 preset 一律落在 **Custom** 组。
- **图标**：❌ **没有 per-preset 图标字段**。`PresetDefinition` 只有 `id/name/description/order/plugins`。想有品牌感只能靠 `name`/`description` 文案。
- **可选性门槛**：`Custom` 组在任何 Coding Tools 设置下都展示（`dsh-client-ui-agent-preset/README.md:30`：「With Coding Tools off in General Settings, the new-session picker and Settings roster offer Standard, Creator, and custom presets」）。
- **激活失败仍留在 roster**，带 `broken` 诊断，不能合成会话（`refs/compositions.md:69`）。
- 一条 `Config` 里 `plugins: []` 是合法的空 preset；`cordis.patch.yml:36-38` 的 README 示例就是这么写的。

### 5.3 preset 里能/不能挂什么

| 能 | 不能 / 别做 | 出处 |
|---|---|---|
| 作用域工具、persona、prompt 段、策略插件（往 Host 注册表**贡献**） | 提供**被 Host 插件消费**的服务 → 该服务应搬到 Host 配置 | `refs/compositions.md:73-75` |
| 提供服务的 preset 插件，**必须**用 `cordis:group` + `isolate` 把 provider 与全部 consumer 放同一 realm | 只 isolate provider 不 isolate consumer | `refs/compositions.md:75`；`dsh-agent-preset-registry/README.md:58` |
| 同一包里**导出的子路径**（`all-agents-in-dsh/preset-guard`） | 相对路径 `./guard.mjs` ——**不会**从 patch 文件旁解析 | `dsh-ntr/presets/acp/acp.patch.yml:76-81` |
| `!!js` 出现在**插件 config 或 `disabled`** | `!!js` 出现在其他行元数据 | `refs/compositions.md:75` |
| 普通 `cordis:group` 做嵌套 | 从 preset 目录解析资产 → 应从已安装包解析 | `refs/compositions.md:75` |
| Host 侧工具/prompt/policy 包（`refs/packages.md` 全表） | **Client 半**（client-modules 只扫主 profile Loader） | `dsh-client-modules/src/index.ts:641-720,891-916` |
| 声明 `Config` 的包（`tool-fs`/`tool-web`/`compaction-*` …） | 把同一行 id 在 preset 里再声明一次会与服务冲突（同 id 覆写语义仅在同层有效） | `refs/composition-reference.md:10-11` |

`dsh-ntr/presets/acp/acp.patch.yml:27-41` 给了一份「哪些行**故意不挂**」的完整理由清单（工具、agent-instructions、skill、plan-mode、compaction、delegation），是 AAID 模式最贴近的先例。

### 5.4 让 AAID preset 被注册的最小完整文件

`presets/aaid.patch.yml`：

```yaml
- insert:
    - id: preset-aaid
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: aaid
        name: AAID 模式
        description: 会话由 Paseo daemon 上的外部 Agent 驱动；宿主不提供工具、提示词与运行上下文。
        order: 6
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: >-
                This session's conversation is served by an external coding agent
                through the Paseo daemon. The harness provides no tools and no
                context of its own: the agent's own instructions and tools are
                authoritative.
              complete: true
              includeRuntimeContext: false
          - id: tool-ask-user
            name: '@deepseek-ai/dsh-tool-ask-user'
          - id: aaid-guard
            name: all-agents-in-dsh/preset-guard
      # 故意不挂：tool-bash/tool-fs/tool-web/tool-subagent/skill-*/plan-mode/
      # compaction-*/agent-instructions —— 外部 agent 自带这些，宿主提供只会污染请求头。
```

`package.json` 必须同时导出该子路径：
```json
"exports": { "./preset-guard": { "default": "./lib/preset-guard.js" } }
```
（`dsh-ntr/package.json:24` 的 `"./acp-guard": "./presets/acp/acp-guard.mjs"` 同形。）

### 5.5 验证 preset 已注册（四条独立证据）

| 手段 | 命令 / 位置 | 期望 |
|---|---|---|
| 组合树 | `dsh --profile web --dump-config` | 输出里出现 `preset-aaid` 行 + `config.id: aaid`（`dsh/src/dump-config.ts:32-42`；`refs/plugin-development.md:26`） |
| 仅 bundle 层 | `dsh --profile web --dump-default-config` | 没有本包行（因为它在 profile 层） |
| Host 行状态 | `plugin_manager` `list_plugins` | `preset-aaid` 行存在，`fiberPhase` 非 failed（`refs/compositions.md:69`） |
| Bundle 装配 | `plugin_manager` `list_bundles` | 本 bundle 已选、其 rows 含 `preset-aaid` |
| Web UI | Settings → Agent presets → **自定义 / Custom** 组 | 出现「AAID 模式」卡片；「查看配置」弹出该 preset 的 YAML（`dsh-client-ui-agent-preset/README.md:28`） |
| 运行期 | 无 `plugin_manager` 时的替代：`cordis_inspect_query`（Host） | 比 `list_plugins` 更权威且免审批（`refs/plugin-development.md:20`） |

> 陷阱：`broken` 的 preset **仍出现在 roster 里**并且**不能**合成会话。所以「UI 里有卡片」不等于「注册成功」，必须看 `broken`/fiberPhase。

---

<a id="6-设置页与配置持久化"></a>
## 6. 设置页与配置持久化

### 6.1 四种存放位置的官方取舍

| 方式 | 该放什么 | 不该放什么 | 出处 |
|---|---|---|---|
| **`Config` + patch**（首选） | 面向部署的可调项（URL、模型名、开关、超时） | 运行期频繁变化的值；密钥 | `refs/practices.md:22`：把可调值放 `Config`，用户的 patch 层能挺过升级 |
| **`ctx.settings`**（`SettingsForms`） | 不需要：它是把**已声明的** `Config` 投影成表单的服务，不是你的存储 | 把它当 KV | `docs/subsystems/settings.md:5-15` |
| **`ctx.credentials`** | 密钥/令牌/授权 grant | 普通配置 | `refs/configuration.md:10` |
| **插件自管 JSON 文件**（`$DSH_HOME/<plugin>/state.json`） | 插件自己的运行态（面板偏好、缓存的 agent 列表、轮转计数） | 部署配置 —— 那会绕开用户的 patch 与配置编辑器 | 有先例：`dsh-better-search/lib/store.js:1-40`（原子写 + 版本迁移）、`dsh-ntr` 的 `~/.dsh/dsh-ntr/agents.json` |

### 6.2 运行期写配置的唯一合法路径

```js
const entry  = ctx.fiber.entry
const editor = ctx.get('configEditor')
if (entry === undefined || editor === undefined) throw new Error('Configuration cannot be saved in this profile')
await editor.edit(entry, current => ({ ...current, paseoBaseUrl: next }))
```
（`refs/configuration.md:5-10`）

- `edit` 的回调拿到的是**该行当前的完整 config**；返回新对象即写入。
- 编辑器会：保留文件其余内容（别人的 `insert`、注释、`!!js`）、校验候选值、与其它 profile 变更**串行**、拒绝被更高层覆盖的值。
- **拒绝 / 无 editor 时必须如实告知用户**，不能说「已保存」。
- 写普通字段 → 插件**重启**；写 `.volatile()` 字段 → 原地更新（`refs/configuration.md:12`）。

**绝对禁止**（`refs/configuration.md:3`）：
- 读、过滤、重写 profile 的 `cordis.patch.yml`；
- 从包目录往上找那个文件；
- 用 `cordis.patch.yml` 当自己的配置文件 —— 它属于用户，装着别人的行、注释和 `!!js`。

### 6.3 会「偷偷改 patch」的官方路径（踩坑清单）

| 会改 profile patch 的东西 | 改什么 | 对你的影响 |
|---|---|---|
| **Web 的 Plugins 页开关** | 只改 `disabled`：在 profile `cordis.patch.yml` 里**最后一个匹配的 override** 上改，或追加一个 | 你的 `config` 不会被动，但你的行可能被包上一层 `{id, disabled}`（`dsh-plugin-manager/README.md:40`） |
| **`ctx.settings` 编辑（配置编辑器）** | 通过 Cordis patch 写 profile patch 层（`configEditor`） | 用户保存 Config 表单后，你的行会多一个 override，`config` **整体替换** |
| **`ctx.agentDefaultModel.saveSelection()`** | 写 profile patch（"stores the complete selection for later agents"；无 editor 时 no-op）（`dsh-agent-default-model/README.md:50-57,71`） | **不要**在你自己的设置页里调它来「记住用户选的模型」；它改的是部署级默认，全 profile 生效，并且会重启相关行 |
| **`agentPresets` 的 `selectedDefault`** | 写 `agent-preset-registry` 行自己的 volatile 字段 | 与你的 preset 声明无关（registry「不写任何声明」，`dsh-agent-preset-registry/README.md:48`） |
| **`locale.preference`** | 写 `$DSH_HOME/cordis.patch.yml`（`dsh-client-locale/README.md:12`） | 只影响语言 |
| **`install_bundle` / `dsh plugin add`** | 改 profile `package.json` 的 `dependencies` + `dsh.profile.bundles` | 见 §7.1 |

### 6.4 密钥类：`ctx.credentials.modifyRecord`

```js
import { credentialKey } from '@deepseek-ai/dsh-credentials'

const key = credentialKey('all-agents-in-dsh', 'paseo-token')   // '<owner>/<id>'
await ctx.credentials.modifyRecord(key, async (current) => ({
  kind: 'grant',
  payload: { token },
}))
// 读：await ctx.credentials.readRecord(key)        → CredentialRecord | undefined
// 查：await ctx.credentials.describeRecord(key)    → { configured, kind?, writable }  ← 永不含值
// 列：await ctx.credentials.listRecords()          → [{ key, kind }]                  ← 永不含值
// 删：await ctx.credentials.deleteRecord(key)      → 不存在时 no-op
```
（`dsh-credentials/README.md:65-83`；`credentialKey` = `<owner>/<id>` 品牌串。）

- `modifyRecord` 是**唯一**写路径：它是「读-决定-替换」，且在写入独占的瞬间把当前记录交给你的回调；返回 `undefined` 则不写。跨进程独占（支持该能力的后端）——这正是防「两个进程同时轮换 refresh token 丢写」的机制（`README.md:127`）。
- 记录**没有空值规则**：`{kind:'grant', payload:{}}` 是「确认使用环境凭据」的合法声明（`:116`）。
- `credentials/record-updated (key)` 在提交后触发（`:123`）。
- 值永不出现在配置或诊断里；UI 只能显示「是否已设置 / 来源 / 可否写」。
- 落盘位置：`$DSH_HOME/.credentials.yaml`，owner-only 权限；POSIX 上拒绝加载任何其他用户可读的文件（`dsh-credentials-local/README.md:44,115`）。

> AAID 场景：Paseo daemon 的 token / 各 agent 的凭据 → credential record；**不要**塞进 `Config`。若用户只在环境变量里给（`AAID_PASEO_TOKEN`），那就直接读 `process.env`，连 record 都不用（`dsh-credentials/README.md:32`）。

### 6.5 设置页放哪：三个 slot（都在 Plugins 面板，不在 Settings）

| Slot | key | 用途 | 出处 |
|---|---|---|---|
| `plugins.row.config` | `<包名>#<行 id>` | **一行自己的配置页**，该行多一个「配置」控件。**AAID 的主设置页应放这里** | `ui-plugin-manager/README.md:89-98` |
| `plugins.bundle.config` | 包名 | bundle 级配置，显示在 bundle 页「描述与行之间」 | 同上 |
| `plugins.item` | — | 官方插件（installation-shipped）列表项 | 同上 |
| `plugins.detail.actions` / `.badge` / `.section` | list | 在**别人的** bundle/行页面头部加控件 / 标题旁加标签 / 正文下加一段 | 同上 `:101-113` |

```js
ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
  name: 'plugins.row.config',
  key: 'all-agents-in-dsh#all-agents-in-dsh',   // 包名#行id，必须与 patch 行 id 一致
  locale: 'allAgentsInDsh',
}, AaidSettingsPage)), 'aaid: settings page')
```

约定（`ui-plugin-manager/README.md:89-100`）：
- **只有 save 才写**；页面只画标题/图标/面包屑；离开页面时表单丢弃暂存编辑。
- 用 `view: 'page'` 渲染「自带保存按钮」的表单。
- 行页面**只在该 slot 有条目时存在**；bundle 关闭时整个页面消失（Client 半随行）。
- Settings 侧另有 `settings.plugins.tab`（`dsh-client-ui-settings-plugins/README.md:30`）——那是 Settings → Plugins 的**标签页**，与「插件自己的页」不是一回事。

**不要**用 iframe 嵌 Host 渲染的 HTML 页：iframe 文档拿不到主题 token、明暗切换和 `ctx.locale`（`refs/practices.md:33`）。

### 6.6 样式纪律（影响「设置页是否看起来像原生」）

- 只用 `--dsw-alias-*` 主题 token；字面色只用于 artwork（`refs/practices.md:34`）。
- **不要** `require('@deepseek-ai/dsh-client-ui-primitives')`；抄它的 `src/*.tsx` 与 `*.module.css`，把类名改成自己前缀，保留 `--dsw-alias-*` 引用与行为（Modal 焦点 + Escape、`role="switch"`+`aria-checked`、Tooltip 方位）（`refs/practices.md:35`）。
- 间距/字号/行模式抄同类宿主页面；管理列表以 Plugin Manager 页为准。

---

<a id="7-安装与发布流程"></a>
## 7. 安装与发布流程

### 7.1 用户如何安装

**A. Web UI 路径**：Plugins → Add plugin → 填 spec（或选本地目录）。底层是 `plugin_manager` `install_bundle`。

**B. Agent 路径**：`plugin_manager` `action: install_bundle`，`target` = 绝对包目录 / npm 名 / 版本 / tarball / git spec。它自己做「package 安装 + bundle 选择」，**不要**用 shell 复现（`refs/host-plugin.md:73`）。

**C. CLI 路径**（等价，转发给 pnpm）：
```bash
dsh plugin --profile web add all-agents-in-dsh              # npm 名（最新）
dsh plugin --profile web add all-agents-in-dsh@0.1.0        # 精确版本
dsh plugin --profile web add ./path/to/tarball.tgz          # tarball
dsh plugin --profile web add /abs/path/to/all-agents-in-dsh # 本地目录（→ link:）
dsh plugin --profile web add github:ds-hu/all-agents-in-dsh # git
```
（`dsh/src/plugin.ts:71-107`：`dsh plugin` 只解析 `allow-version`/`revoke-version`/`version-exemptions` 三个自有子命令，其余原样转给 pnpm（`runPluginCommand`）。）

**D. 本地目录安装的语义**：pnpm 记录为链接依赖（`refs/host-plugin.md:36`：「Local directory installation links the checkout instead」）。因此：
- `files` **不过滤**，改文件立即生效（配合 HMR）；
- 仍然需要**先构建** `lib/client.js` 与 `lib/index.js`（Host 服务的是**构建产物**，`client-modules/README.md:59`：「the host serves built client bundles, so `pnpm run build` must have produced each `lib/client.js` before launch; a missing bundle fails activation loudly」）；
- 换版本/换 checkout 后仍可能需要替换（`plugin-manager/README.md:52`）。

### 7.2 `dsh.profile.bundles` 与 `dependencies` 的联动（权威机制）

`reconcile()`（`dsh-plugin-manager/src/operations.ts:95-128`）在每次 `add`/`install` 之后跑：

1. 读 profile `package.json` 的 `dependencies`（含 dev/optional）；
2. 对**新增**的依赖：
   - `dsh.bundle` 缺失 → stderr 警告 `installed as a plain dependency, not a profile layer`，**不选**；
   - `platforms` 不匹配 → 收集 `unsupported-platform`，**不选**；
   - 否则 → **push 到 `dsh.profile.bundles` 末尾**；
3. 已有 selection 里，依赖被移除的、或不再声明 bundle 的 → 从 selection 剔除；
4. selection 有变化才写回 `package.json`（`saveManifest`，`mode 0o600`）。

推论：
- **`dependencies` 有、`dsh.profile.bundles` 没有 = 装了但不启用**（这就是「Off」的状态：`plugin-manager/README.md:40`「Disabling retains the dependency」）。
- **`dsh.profile.bundles` 顺序 = patch 层顺序**。你的 bundle 被追加在末尾，因此你的层在官方层之后。
- profile 的 `package.json` 是 **`dsh-profile-<name>`** 形状（`profile.ts:204-212`）：`{ name, private: true, dependencies: {}, dsh: { profile: { bundles: [...] } } }`。

### 7.3 发布 npm 的必需项

| 项 | 值 / 做法 | 理由 |
|---|---|---|
| `files` | 见 §1.1 | 决定 tarball。**必须逐一自查**：`npm pack --dry-run` 看列表（本地不允许跑构建 → 在 CI 里跑） |
| `prepack` | `"prepack": "npm run build"` | `npm publish` **和** `npm pack` 都会跑 `prepack`，所以产物一定新鲜（`dsh-ntr/package.json:40`） |
| `publishConfig.access` | `"public"` | scoped 包默认 restricted |
| `type` | `"module"` | Host ESM |
| `engines.dsh` | `">=0.2.2-rc.5 <0.3.0"` | **唯一**门禁声明（§1.1）。`satisfies(..., { includePrerelease: true })`（`plugin-compatibility.ts:51-52`），所以 rc 版本能匹配 `>=` 下界 |
| `peerDependencies` | 只放 `@deepseek-ai/cordis`（可选） | 有 `engines.dsh` 时 peer 完全不参与门禁；`@deepseek-ai/*` 非 dsh 包永不参与（`plugin-compatibility.ts:63-66`） |
| `dependencies` | 只放真第三方运行时依赖 | dsh 包会重复安装 |
| `repository` | 必填 | `updateBundle` 的 git 通道、详情页 README 回落 |
| `license` | 必填 | 合规 |
| `.npmignore` 或 `files` | 用 `files`（白名单） | `.npmignore` 黑名单易漏 |

发布前自检（CI 里跑）：
```bash
npm pack --dry-run --json | node -e "…assert lib/client.js, cordis.patch.yml, presets/*.patch.yml, locale/*.json, icon.*, docs/…"
```

### 7.4 git 安装的额外要求

pnpm 对 git 依赖会跑 `prepare`，而 pnpm 默认**阻止**构建脚本；`dsh plugin` 的失败诊断会明确让你把 pnpm 打印的 key 加进 profile 的 `pnpm-workspace.yaml` 的 `allowBuilds`（`dsh/src/plugin.ts:104-106`）。**结论**：把 npm 作为主推安装路径；若支持 git 安装，`files` 之外还要保证 `prepare` 能构建（或提交 `lib/`）。

### 7.5 CI 冒烟：安装 → 启动 → 验证（命令级）

对照 `dsh-better-remote/.github/workflows/ui-screenshot.yml`（可跑通的真实流水线）：

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with: { node-version: '24', cache: npm }

- run: npm ci --no-audit --no-fund
- run: npm install -g pnpm@11 @deepseek-ai/dsh@0.2.2-rc.5

# 1) 初始化 throwaway profile（--dump-config 会创建 $DSH_HOME/profiles/web）
- run: dsh --profile web --dump-config > /dev/null

# 2) 从工作区目录安装（→ link:），并断言 bundle 已被选中
- run: dsh plugin --profile web add "$GITHUB_WORKSPACE"
- run: |
    node -e "const p=require(process.env.HOME+'/.dsh/profiles/web/package.json');
             const b=p.dsh.profile.bundles;
             if(!b.includes('all-agents-in-dsh')) { console.error(b); process.exit(1) }"

# 3) 断言组合树里出现本包的 Host 行与 preset 行
- run: |
    dsh --profile web --dump-config > /tmp/tree.yml
    grep -q 'id: all-agents-in-dsh' /tmp/tree.yml
    grep -q 'id: preset-aaid'        /tmp/tree.yml

# 4) 启动并抓 token URL（Host 打印 http://127.0.0.1:<port>/?token=…）
- run: |
    nohup dsh --profile web --no-open --host 127.0.0.1 --port 3099 > "$RUNNER_TEMP/dsh.log" 2>&1 &
    echo $! > "$RUNNER_TEMP/dsh.pid"
    for _ in $(seq 1 120); do
      url=$(grep -oE 'http://127\.0\.0\.1:3099/\?token=[A-Za-z0-9._~-]+' "$RUNNER_TEMP/dsh.log" | head -1 || true)
      [ -n "$url" ] && break; sleep 1
    done
    [ -n "${url:-}" ] || { tail -200 "$RUNNER_TEMP/dsh.log"; exit 1; }
    echo "DSH_URL=$url" >> "$GITHUB_ENV"

# 5) 断言 client bundle 真的被服务（不带 cookie 也应 404/200 而不是 HTML）
- run: curl -fsS -o /dev/null -w '%{http_code}\n' "${DSH_URL%%/?*}plugins/??all-agents-in-dsh/client.js&rev=$(date +%s)" || true

# 6) Playwright 截图 / 断言「AAID 模式」卡片（可选）
- run: npm install --no-save --no-package-lock playwright@1.64.0 && npx playwright install --with-deps chromium
- run: node scripts/ci/screenshot.mjs

- name: Harness log (failure diagnostics)
  if: always()
  run: tail -200 "$RUNNER_TEMP/dsh.log"
```

（步骤 1/2/4/6 逐条取自 `ui-screenshot.yml:33-64`。步骤 3/5 是本文新增的、与本项目强相关的断言。）

**发布流水线**（对照 `dsh-ntr/.github/workflows/publish-npm.yml`）：
```yaml
on: { push: { tags: ['v*'] }, workflow_dispatch: { inputs: { dry_run: { type: boolean, default: false } } } }
permissions: { contents: read }
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions: { contents: read, id-token: write }   # trusted publishing
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '24' }
      - run: npm install -g npm@latest                   # OIDC 需 npm >= 11.5.1；dist-tag 需 >= 11.21.0
      - run: npm ci
      - run: npm run verify                              # typecheck + test + build
      - name: Tag matches version
        run: test "$GITHUB_REF" = "refs/tags/v$(node -p "require('./package.json').version")"
      - if: ${{ !inputs.dry_run }} run: npm publish --access public --provenance
      - if: ${{ !inputs.dry_run }} run: npm dist-tag add "all-agents-in-dsh@$(node -p "require('./package.json').version")" latest
      - if: ${{ !inputs.dry_run }} run: curl -fsS -X PUT "https://registry.npmmirror.com/-/package/all-agents-in-dsh/syncs"
        continue-on-error: true
      - if: ${{ inputs.dry_run }} run: npm publish --access public --provenance --dry-run
```

---

<a id="8-本地开发与隔离测试"></a>
## 8. 本地开发与隔离测试

### 8.1 命令事实表

| 命令 | 事实 | 出处 |
|---|---|---|
| `dsh --profile <p> --dump-config` | 组合并打印 profile 树后退出，**不求值 `!!js`**、不挂载 | `dsh/src/dump-config.ts:1-7,32-42` |
| `dsh --profile <p> --dump-default-config` | 只打印 bundle 层，忽略 profile 层与 `--patch`（patch 坏掉时的逃生门） | `dsh/src/args.ts:172,119-135` |
| `dsh --profile <p> --dump-config-schema` | 打印 profile entry / patch 的 JSON Schema | `dsh/src/args.ts:173` |
| `--patch <file>`（可重复） | 在 profile 层**之后**追加覆盖层 | `dsh/src/args.ts:170` |
| `--from-default-profile <t>` | 用官方模板替换该 profile 的 bundle 列表 | `dsh/src/args.ts:169` |
| `dsh <name>` | `= dsh --profile <name>` | `dsh/src/args.ts:13,92` |
| `dsh plugin --profile <p> <pnpm args>` | profile 内 pnpm（`add`/`remove`/`install`…） | `dsh/src/plugin.ts:71-107` |
| `dsh web …` | Web app 自有参数：`--host`、`--port`、`--public-url`、`--trusted-host`、`--no-open`、`--tls-cert/--tls-key` | `dsh-web-app/src/startup.ts:64-77` |

`--host` 只接受**具体**本地接口地址，通配地址被拒（`startup.ts:96`）；`--port 0` 让 OS 选端口。

**启动器只解析自己的 flag**：第一个不认识的 token 起交给被启动的 app（`dsh/src/args.ts:4-11`）。所以 `dsh web --help` 打的是 Web 的 help，不是启动器的。

### 8.2 环境变量

| 变量 | 含义 | 出处 |
|---|---|---|
| `DSH_PROFILE` | profile 名（profile 启动时注入每个 shell） | `refs/plugin-development.md:26` |
| `DSH_PROFILE_DIR` | profile 目录，其 `node_modules` 只装 profile 级 bundle | 同上 |
| `DSH_HOME` | Harness home，默认 `~/.dsh`；profile 在 `$DSH_HOME/profiles/<name>` | `dsh-app-boot/src/profile.ts:16-23,39-42` |
| `DSH_WEB_URL` | Web app 运行时导出的实际 URL 形态 | `dsh-web-app/src/startup.ts:3` |

> **不要**从 `$DSH_PROFILE_DIR` 猜包路径：随 dsh 安装的包从安装目录解析，profile 安装的从 profile 解析（`refs/plugin-development.md:26`）。

### 8.3 用另一个 profile 做隔离测试

```bash
# 1) 一次性 profile：名字随意，首次 --dump-config 就会初始化
dsh --profile aaid-dev --dump-config > /dev/null

# 2) 装本包（本地目录 → link:，改代码后只需 rebuild + 重启/HMR）
dsh plugin --profile aaid-dev add "$PWD"

# 3) 断言选中
node -p "require(process.env.HOME+'/.dsh/profiles/aaid-dev/package.json').dsh.profile.bundles"

# 4) 起一个不冲突的端口，且用 profile 自有的 home 隔离数据
dsh --profile aaid-dev --no-open --host 127.0.0.1 --port 3099

# 5) 临时加覆盖层（不改 profile 文件）
dsh --profile aaid-dev --patch ./tmp/override.yml --dump-config
```
**关键**：`dsh --profile aaid-dev …` 与 `dsh web` 是两个**完全独立**的 profile 目录、独立的 `dependencies`、独立的 `cordis.patch.yml`、独立的 credentials store 之外的一切 profile 状态。这就是隔离测试的全部机制。删除 `$DSH_HOME/profiles/aaid-dev` 即可彻底回滚。

### 8.4 dev HMR

- base 层默认启用 `dsh-hmr` 且 `root: []`（**只监听配置**，不监听源码）；要监听源码必须显式改 `hmr` 行（`dsh-hmr/README.md:27-34`）：
  ```yaml
  - id: hmr
    disabled: false
    config: { root: ["."] }
  ```
- **Client 半的 dev 循环**：重建 `lib/client.js` 后，`ctx.clientModules.rebuilt(id)`（或 HMR 的 artifact 轮询）会派生新 rev → 该行切到单资源 URL → 重新物化 → 旧 `<style data-plugin>` 被清（`client-modules.md:122-124`；`entry-lifecycle.ts:20-27`）。
- **Host 半的 dev 循环**：profile 重组会替换「profile 目录下磁盘文件变了」的插件，包括 linked 包（`dsh-hmr/README.md:49`）——所以 `link:` 安装 + rebuild 就能热替换，不必重装。
- **`package.json` 改动**只在 entry 重启或 Host 重启时被读到（`client-modules/README.md:149`）。改 `dsh.client`/`exports` 之后必须重启。

### 8.5 绝对不能提交的文件

| 路径 | 为什么 |
|---|---|
| `$DSH_HOME/.credentials.yaml` | 明文密钥（API key、OAuth refresh token），`chmod 600`（`dsh-credentials-local/README.md:44,115`） |
| `$DSH_HOME/.env` | 环境密钥（`dsh-credentials-local/README.md:78` 提到 home `.env` 的层级） |
| `$DSH_HOME/profiles/*/package.json`、`cordis.patch.yml`、`compatibility.json` | 用户 profile 状态；用户可能把 key 直接写进 patch 的 config |
| `$DSH_HOME/profiles/*/pnpm-lock.yaml`、`.plugin-manager/logs/**` | 含 registry 认证 URL（`plugin-manager` 会从诊断里剥掉 http(s) URL 的 userinfo，但不剥 query —— `plugin-manager/README.md:46`；自己不要提交） |
| 本项目的 `$DSH_HOME/<plugin>/*.json`（AAID 运行态） | 可能缓存 daemon token / agent 凭据 |
| `lib/`、`dist/`、`node_modules/`、`*.tsbuildinfo`、`test-results/`、`playwright-report/` | 构建产物与测试残留（本仓库 `.gitignore` 已覆盖） |
| `ref/`（第三方参考 checkout）、`research/`（内部研究） | 本仓库 `.gitignore` 已覆盖 |
| `.npmrc` 里的 `//registry.npmjs.org/:_authToken=` | 发布令牌；CI 用 OIDC trusted publishing 就不要 token |

---

<a id="9-国际化"></a>
## 9. 国际化

DSH 有**两套互不相通**的 i18n，最容易搞混。

### 9.1 第一套：`locale/*.json` —— 只给 Host 读「插件展示元数据」

**文件命名**：`locale/<language>.json`。`<language>` 必须匹配 `/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u`（`dsh-app-boot/src/package-meta.ts:11`），小写化后作为字典 id；重复（如 `en.json` + `EN.json`）报错（`:45-66`）。

**发现顺序**（`package-meta.ts:175-201`）：
1. 解析 `<specifier>/locale/en.json`。**解析不到 → 完全没有字典**，直接回落 `package.json.name` / `description`。
2. 以该文件所在目录为准，遍历**同目录**所有 `*.json` 当作语言文件（所以 `locale/en.json` 必须在，且不能把别的包的语言文件混进来）。
3. 只提取 `meta.title` / `meta.description`（外加 `meta.detail`，另一条路径）。
4. 回落顺序：`locale.meta.title` → `package.json.name` → 完整插件名；`locale.meta.description` → `package.json.description` → 空。
5. 语言**逐字段独立回落**，走既有语言链。

**结构（唯一合法形状）**：
```json
{
  "meta": {
    "title": "All agents",
    "description": "Project external coding agents into DSH's native Web UI through the Paseo daemon, with a settings page and the AAID agent preset.",
    "detail": "docs/DETAIL.md"
  }
}
```

规则：
- 字段可省；**出现就必须是非空字符串**（`textOf`，`package-meta.ts:105-109`）。
- 英文 `title` / `description` 用 **sentence case**（只首字母 + 专名大写）；描述讲用户可见行为并以句号结尾（`docs/cookbook/adding-a-package.md:139`）。
- 自家第一方包/模板必须补齐 `ja/es/fr/de/ru/pt`（`adding-a-package.md:139`）；**第三方插件只需 `en` + 你的语言**（如 `zh.json`）。
- 不可见字符（U+200B / U+FEFF）被 `check:i18n` 拒绝（`dsh-client-locale/README.md:40`）。

**`meta.detail`（详情页）**：
- 相对包根、用 `/`、留在包内、以 `.md`/`.markdown` 结尾（`dsh-plugin-detail/src/document.ts:24-40`）。
- 语言链上**第一个**声明 `meta.detail` 的语言胜出，其余回落到 en（`:42-75`）。
- 命名的文件**必须存在**；不存在 → `invalid` 详情页错误 + Retry，**不会**回落到 README（`:96-110`）。
- 文档必须是**恰好一行图片**，图片放在旁边（`refs/plugin-details.md:13-19`）：
  ```markdown
  ![Feature result](preview.svg)
  ```
- SVG 规范：`width="640" height="300" viewBox="0 0 640 300"`，无字体/远程资源/脚本/`<text>`/`<foreignObject>`，明暗主题都可读；`pluginManager.detailImageMaxBytes` 上限 5 MiB（默认），变体合计建议 ≤1 MiB（`refs/plugin-details.md:23-27`）。
- `files` 里必须含 `docs`（`refs/plugin-details.md:21`；`adding-a-package.md:150` 要求紧跟 locale 资源之后列）。

### 9.2 第二套：`ctx.locale` —— 只给 Client 读「UI 文案」

**没有任何文件加载机制**。语言字典必须由 **Client 插件在运行期注册**：

```js
export const inject = ['locale']

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register('allAgentsInDsh', {
    en: { title: 'All agents', addAgent: 'Add agent' },
    zh: { title: '全部 Agent', addAgent: '添加 Agent' },
  }), 'aaid: dictionaries')
  const t = ctx.locale.bind('allAgentsInDsh')
  // …t('title')
}
```
（`dsh-client-locale/README.md:38-44`；实际样板 `dsh-better-search/lib/client.js:3000-3001`）

规则：
- `register(ns, { zh, en, ... })`：**`zh` 与 `en` 是必填基线**（编译器强制）；其余语言可选，键必须与基线对齐。
- UI 已挂载后注册也能生效，无需重挂。
- 占位符、斜杠命令、API 字段名**逐字保留**。
- 词典可先于/后于语言定义注册。
- **注册语言包**（新增一门语言，不只是词典）：
  ```js
  ctx.effect(() => ctx.locale.addLanguage({ id: 'it', label: 'Italiano', fallback: 'en' }), '…')
  ```
  id 必须是非空 ASCII BCP-47 风格；fallback 必须已注册且链条终止于 `en`；未知目标/重复 id/环 → 注册失败（`dsh-client-locale/README.md:46-68`）。
- **`t` 的两种注入方式**：
  1. 自取：`const t = ctx.locale.bind(ns)`；
  2. Framework seat：slot 注册时写 `locale: 'allAgentsInDsh'`，组件 props 里就有 `t`（`({ t }) => …`），见 `ui-plugin-manager/README.md:91-97` 与 `dsh-better-search/lib/client.js:3010-3014`。
- 解析任意 `LocalizedText`（如宿主传下来的插件标题）：`ctx.locale.resolveText(text)`（`README.md:44`）。
- 插件只在 `dsh.client.inject` 里列 `@deepseek-ai/dsh-client-locale` 并不会给你 `locale` 服务——**必须**在插件对象上写 `inject: ['locale']`（或 `ctx.inject`）。`dsh.client.inject` 只是到达顺序提示。

### 9.3 Custom preset 的文案**不翻译**

`presetDisplayText`（`dsh-agent-preset-registry/src/display.ts:57-73`）：
```ts
const keys = isBuiltInPreset(preset) ? BUILT_IN_PRESET_KEYS[preset.id] : undefined
if (keys !== undefined) return { name: t(keys.name), description: t(keys.description) }
return { name: preset.name ?? preset.id, ...(preset.description ? { description: preset.description } : {}) }
```
`BUILT_IN_PRESET_KEYS` 只含 `standard`/`ptc`/`minimal`/`cordis`（`:40-45`），且判据是「`name === undefined` **且** id 命中」。所以：
- AAID preset 的 `name`/`description` 写什么就显示什么，**中英文用户看到同一串**；
- 想在中文里好看，只能在 `name`/`description` 里直接写中文，或写中英双语。

---

<a id="10-照抄就行的目录结构"></a>
## 10. 照抄就行的目录结构

```
all-agents-in-dsh/
├── package.json                  # §1.2 模板：exports(dot/client/locale/icon/presets)、files、dsh.bundle.patch[]、dsh.client、engines.dsh
├── tsconfig.host.json            # Host 侧 tsc：src/**.ts → lib/ + lib/types/（NodeNext, module: node20+）
├── tsconfig.client.json          # Client 侧类型检查：src/client/**.tsx，jsx: react-jsx，仅 typecheck（不 emit）
├── tsdown.config.mjs             # §3.6：只把 src/client/index.tsx 打成 lib/client.js（CJS + __ModuleLoader__ 包裹）
├── cordis.patch.yml              # §2.3：唯一 Host 行 = 唯一 Client 行（name 必须是裸包名）
├── presets/
│   └── aaid.patch.yml            # §5.4：声明 preset-aaid；可另加 - id: preset-standard 覆写块
├── src/
│   ├── index.ts                  # Host 入口：export name/inject/Config/apply；注册 webServer 路由 + Config 读取
│   ├── config.ts                 # schemastery Config schema（volatile 字段）与默认值
│   ├── paseo/
│   │   ├── client.ts             # Paseo daemon 的 HTTP/WS 客户端（连接、重连、超时）
│   │   └── agents.ts             # agent 目录发现、能力矩阵、会话绑定
│   ├── bridge.ts                 # daemon 事件 → DSH session 事件的投影（唯一写会话的地方）
│   ├── api.ts                    # /all-agents/api 的 handler：state / save / test / agents
│   ├── store.ts                  # 插件自管 JSON 状态：$DSH_HOME/all-agents-in-dsh/state.json（原子写 + 版本迁移）
│   ├── secrets.ts                # ctx.credentials.modifyRecord 封装（credentialKey(scope,id)）
│   ├── preset-guard.ts           # preset 作用域插件（exports "./preset-guard"）：pre-step 过滤宿主注入
│   └── client/
│       ├── index.tsx             # Client 入口：工厂体注入 CSS + 返回 { name, inject:['slots','locale'], apply }
│       ├── page.tsx              # 设置页（plugins.row.config，view:'page'），用 --dsw-alias-* token
│       ├── locale.ts             # en/zh 词典常量（ctx.locale.register 的入参）
│       └── styles.ts             # CSS 字符串（工厂体注入 → loader 自动打 data-plugin 并清理）
├── locale/
│   ├── en.json                   # meta.title/description/detail（Host 读；详情页入口）
│   └── zh.json                   # 同字段中文（不翻译 preset 文案，见 §9.3）
├── docs/
│   ├── DETAIL.md                 # 恰好一行 ![alt](preview.svg)
│   ├── DETAIL.zh.md              # 同上，指向 preview.zh.svg
│   ├── preview.svg               # 640×300，无字体/脚本，明暗皆可读
│   └── preview.zh.svg
├── icon.svg                      # ≤256 KiB，原创或可再分发（plugin_manager 卡片/详情/行都用它）
├── test/
│   ├── host.test.mjs             # node --test：Config 校验、store 迁移、api handler（不启 Host）
│   ├── client-smoke.mjs          # 用假 __ModuleLoader__ 跑 client.js，断言 id/factory/exports 形状
│   └── pack.mjs                  # npm pack --dry-run --json → 断言必需文件都在
├── scripts/ci/screenshot.mjs     # Playwright：打开 UI，断言 Custom 组有「AAID 模式」并截图
├── .github/workflows/
│   ├── ci.yml                    # typecheck + test + build + pack-dry-run
│   ├── publish-npm.yml           # §7.5：tag → verify → npm publish --provenance → dist-tag
│   └── ui-screenshot.yml         # §7.5：装 → 启动 → 断言 → 截图（证据进 artifacts）
├── README.md / README.zh-CN.md   # meta.description 的阅读落点；无 meta.detail 时详情页回落它
├── LICENSE / NOTICE              # NOTICE 记第三方 artwork/品牌归属
└── .gitignore                    # lib/ dist/ node_modules/ ref/ research/ 与所有密钥路径
```

**每个文件的职责一句话**：见上行注释。要点：`src/index.ts` 与 `src/client/index.tsx` 是**两个编译面**（Host ESM / 浏览器 CJS），中间**没有共享运行时模块**——跨面只能共享 **类型**（`import type`），任何共享的**值**必须各自实现或经 Host HTTP 端点传递（`docs/subsystems/web-client.md:91`）。

---

<a id="11-三个最易踩的打包坑"></a>
## 11. 三个最易踩的打包坑

### 坑 1：Client 半「静默消失」—— 行 specifier 不是裸包名，或 `exports["./client"]` 形状不对

**症状链**：`package.json` 有 `dsh.client`、`files` 里有 `lib/client.js`、patch 也挂了行 —— 但页面上什么都没有，控制台也没有明显报错。

**根因**（三者任一）：
1. patch 行写成了 `name: 'all-agents-in-dsh/client'` 或相对路径 → `exactPackageSpecifier` 返回 undefined 或行不被视为 client 行（`client-modules/src/index.ts:891-916`；`manifest.ts:201-208`）。
2. `dsh.client` 写了但 `exports["./client"]` 缺失 / 是 `{ import: … }` 而没有 `default` → `clientRel === undefined` → **fiber FAILED**（`index.ts:906-912`）。这是**启动级**失败，不是运行级。
3. `lib/client.js` 没构建/没进 `files` → `MissingClientBundleError`，同样 fiber FAILED，日志里有 `path: …` 与一条 build instruction（`index.ts:1017-1030`；`client-modules/README.md:59`）。

**自查命令**（不启 Host 也能做）：
```bash
node -e "const p=require('./package.json');console.log(p.dsh.client.platform, p.exports['./client'])"
ls -l lib/client.js && head -c 120 lib/client.js   # 必须以 window.__ModuleLoader__.load( 开头
dsh --profile aaid-dev --dump-config | grep -A3 'all-agents-in-dsh'
```

**纪律**：`dsh.client.platform` **必须**是字面量 `"web"`（`index.ts:906` 的 `decl.platform !== 'web'` 直接丢弃）；`exports["./client"]` 用**字符串或 `{default}`**；patch 行 `name` 永远写裸包名。本地 `link:` 安装时 `files` 不生效 → 直接 `ls` 检查文件，别信 `files`（`refs/host-plugin.md:36`）。

### 坑 2：把「平台表内的东西」打成 external，或把 React 打进产物

两侧都会炸，而且症状**互不相似**：

| 做法 | 后果 | 报错文本 |
|---|---|---|
| `neverBundle: ['@deepseek-ai/dsh-client-ui-sidebar']` 但没写 `dsh.client.external` | 物化时同步 `require` 落空 | `client-modules: require("@deepseek-ai/dsh-client-ui-sidebar") missed the module table — not a platform seed word, not a materialized module, and no registered package factory (a build-time externals drift, or a dynamic dependency that did not arrive)`（`system.ts:329-341`） |
| 把 `react` 打进 bundle（漏了 external） | 两份 React → hooks 崩 | 组件内 `Invalid hook call`，或渲染出空白/抛错；注意 `practices.md:35`：slot entry 抛错会让**整个 slot entry** 变白（`slot entry crashed in '<slot>'`） |
| `external` 里写了**自己的包名** | Host 组合期直接抛 | `client-modules: "<id>" requests module "<name>" that it answers itself`（`index.ts:571-574`） |
| `external` 形成同步环 | Host 组合期直接抛 | `client-modules: module graph cycle A -> B -> A — a requested package row must precede its consumers, and factory-form CJS cannot deliver partial exports`（`index.ts:551-583`） |
| 声明了 `dsh.client.external` 却指向一个**未挂载**的包 | 无 Host 期报错，浏览器物化时落空 | 同第一行 |

**正确姿势**：`react`/`react-dom`/`react/jsx-runtime`/`@deepseek-ai/cordis`/`zod`/`@deepseek-ai/dsh-client-ui-slots`/`@deepseek-ai/dsh-client-store`/`@deepseek-ai/dsh-client-ui-primitives`/`@deepseek-ai/dsh-client-ui-dockkit`/`@tanstack/react-virtual` 一律 **external（neverBundle）且不声明**；其余一律**打包进产物**（除非你确知要跨包取模块，而 `web-client.md:91` 明令 feature 包不得互相 runtime-import）。**`dsh.client.external` 对 AAID 应该是空的**。

顺带一条反面提醒：`dsh.client.inject` **不是** `external`，它不解决「模块找不到」，只推迟到达顺序，且名字不存在时**静默跳过**（`system.ts:274-279`）——所以它既不会报错也不会救你，别拿它当 external 用。

### 坑 3：配置与 preset 写在了「会被覆盖 / 不会被读」的地方

四个独立陷阱，全都**不报错**：

1. **`preset` 的 patch 文件不在 `dsh.bundle.patch` 数组里** → 装得上、`list_bundles` 显示正常、但 roster 里永远没有 AAID 模式。`dsh.bundle.patch` 是**数组**且必须逐一列出（`dsh-app-boot/src/profile.ts:54-60`；`dsh-auto-task-center/package.json:46-50`、`dsh-ntr/package.json:110-114` 都是双文件数组）。
2. **覆写官方 preset 时只写「改动的部分」** → `config` 是**整体替换**，没重述的键全部消失：`order` 丢了 → preset 排到 `Infinity` 之后；`plugins` 少了行 → 那个 official preset 静默少能力；`id` 忘了 → schema 必填校验失败（`config.id` 是 `z.string().required()`，`dsh-agent-preset/src/index.ts:17`）。`refs/compositions.md:51-61` 只给了骨架，**必须**对照 `dsh-web-app/presets/standard.patch.yml:10-137` 逐行抄全。
3. **preset 插件用了相对路径**（`name: './guard.mjs'`）→ preset 声明的 plugin name 按**声明它的 Loader 的解析基准（profile 目录）**解析，不是 patch 文件旁边 → 激活失败、preset 变 `broken`（仍在 roster 里，但合成不了会话）。必须用**包导出子路径**（`dsh-ntr/presets/acp/acp.patch.yml:76-81`）。
4. **在插件里自己读写 profile 的 `cordis.patch.yml`，或调 `agentDefaultModel.saveSelection()` 来「记住用户的选择」** → 前者会毁掉用户的注释/`!!js`/别的插件行（`refs/configuration.md:3`）；后者改的是**全 profile 的部署级默认模型**，会重启相关行，并且和你的插件设置毫无关系（`dsh-agent-default-model/README.md:50-57,71`）。

**唯一的正确写入口**：`ctx.get('configEditor').edit(ctx.fiber.entry, cur => next)`（§6.2），密钥走 `ctx.credentials.modifyRecord()`（§6.4），其余插件私有态写 `$DSH_HOME/all-agents-in-dsh/`（§6.1）。

---

<a id="附可验证性索引"></a>
## 附：可验证性索引

| 结论 | 可验证的锚点 |
|---|---|
| bundle = `dsh.bundle.patch`；可为数组、按序 | `dsh-package-manifest/src/types.ts:70-78`；`dsh-app-boot/src/profile.ts:54-60`；`dsh-web-app/package.json` |
| profile 布局与层序 | `dsh-app-boot/src/profile.ts:1-22,39-42,198-217`；`docs/architecture.md:21-40` |
| `dsh.profile.bundles` 追加语义 | `dsh-plugin-manager/src/operations.ts:95-128`；`dsh-plugin-manager/README.md:40` |
| patch 方言 / `!!js` 求值域 | `refs/composition-reference.md:5-20`；`docs/cordis-primer.md:37-39` |
| 4 个官方 preset 的真实写法 | `dsh-web-app/presets/{standard,ptc,minimal,cordis}.patch.yml` 全文（standard 137 行 / minimal 78 行 / ptc 138 行 / cordis 140 行） |
| preset 声明契约 | `dsh-agent-preset/src/index.ts:12-29`；`dsh-agent-preset/README.md:40-48`；`refs/compositions.md:9-45` |
| preset roster 形状 / 排序 / broken | `dsh-agent-preset-registry/src/index.ts:190-215`；`src/display.ts:40-73` |
| preset 无图标字段、文案不翻译 | `dsh-package-manifest/src/types.ts` (无 icon 于 PresetDefinition) + `dsh-agent-preset-registry/src/display.ts:53-73` + `dsh-client-ui-agent-preset/lib/client.js` (`builtInGroup`/`customGroup`) |
| client `dsh.client` 声明解析 | `dsh-client-modules/src/client/manifest.ts:165-193` |
| `./client` 导出解析 | `dsh-client-modules/src/index.ts:203-214,906-912` |
| 平台模块表 | `dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` → `function qJ(){…}` |
| lazy-CJS + `load({id,chunk,factory})` ABI | `dsh-client-modules/src/client/manifest.ts:9-25,348-375`；`system.ts:157-176,300-352` |
| 模块表未命中 / 环 / 自请求报错文本 | `system.ts:329-341`；`index.ts:551-583` |
| classic `<script>` 加载 | `system.ts:15-17` |
| CSS 认领与清理 | `system.ts:57-86`；`entry-lifecycle.ts:20-27` |
| bundle 路由与 index 注入 | `docs/subsystems/client-modules.md:11-38,92-124`；`index.ts:602-637` |
| client-dev HMR / rev 语义 | `dsh-client-modules/README.md:141-150`；`client-modules.md:100,122-124` |
| Host 导出形态 / Config 校验 | `refs/host-plugin.md:58-65` |
| 正式 build 才能被服务 | `dsh-client-modules/README.md:59` |
| `ctx.effect` 签名 | `@deepseek-ai/cordis/lib/types/fiber.d.ts:43-52,161-163` |
| HMR 默认 `root: []` | `dsh-hmr/README.md:27-34` |
| WebServer 路由 API | `dsh-host-webserver/src/index.ts:48-88`；`docs/subsystems/web-server.md:203-271` |
| 兼容性门禁 | `dsh-app-boot/src/plugin-compatibility.ts:52-66,87-114` |
| locale 文件发现/回落/大小限制 | `dsh-app-boot/src/package-meta.ts:11-16,22-55,45-66,96-121,175-201` |
| 详情页文档规则 | `dsh-plugin-detail/src/document.ts:24-110`；`refs/plugin-details.md:7-27` |
| Client 词典注册 | `dsh-client-locale/README.md:38-68` |
| credentials record | `dsh-credentials/README.md:65-83,116,123,127`；`dsh-credentials-local/README.md:44,115` |
| Config 运行期写入口 | `refs/configuration.md:1-12` |
| Plugins 页三个配置 slot | `dsh-client-ui-plugin-manager/README.md:86-125` |
| Settings 页 tab slot | `dsh-client-ui-settings-plugins/README.md:30,40` |
| CLI flags / dump-config | `dsh/src/args.ts:4-15,168-173`；`dsh/src/dump-config.ts:1-42` |
| `dsh plugin` = pnpm 转发 | `dsh/src/plugin.ts:17-63,71-107` |
| `dsh web` 参数 | `dsh-web-app/src/startup.ts:3-17,64-109` |
| 安装/更新的 registry 与回滚语义 | `dsh-plugin-manager/README.md:50-83` |
| CI 冒烟可跑通的命令序列 | `dsh-better-remote/.github/workflows/ui-screenshot.yml:22-64` |
| 发布流水线 | `dsh-ntr/.github/workflows/publish-npm.yml:1-80` |
| 参考实现（真实 npm 包形态） | `dsh-better-search/package.json`、`dsh-auto-task-center/package.json`、`dsh-ntr/{package.json,tsdown.config.mjs,cordis.patch.yml,presets/acp/acp.patch.yml}`、`dsh-better-remote/{package.json,client.js}` |
