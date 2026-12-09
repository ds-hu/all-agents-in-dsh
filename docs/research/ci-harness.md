# all-agents-in-dsh：GitHub Actions 验收与截图流水线设计

> 定位：**设计文档，不实现、不跑流水线**。产出物是可直接落成 YAML / 脚本骨架的规格。
> 对象仓库：`all-agents-in-dsh`（DSH 插件，把外部 coding agent 经真实 Paseo daemon 接进 DSH 原生 Web UI，npm 包名 `all-agents-in-dsh`）。
> 基线版本：DSH `0.2.2-rc.5`（npm `@deepseek-ai/dsh`）、Paseo `0.20.2`（npm `@getpaseo/cli` / `@getpaseo/server`，node>=22.16，含 node-pty）、本插件版本随 tag。
> 网关：真实 LLM 网关 `https://ai.cgxyserver.xyz`，模型 `DeepSeek-V4.1-Flash`，同时支持 `/v1/chat/completions`、`/v1/messages`、`/v1/responses`；每 workspace 并发 20，超限返回 `rate_limit_error`。**本文只出现 `${{ secrets.AAID_LLM_API_KEY }}` 这一个名字，绝不出现任何 key 值。**
> 关联研究（本文不重复其结论）：`research/vendor-cli-matrix.md`（各 CLI 指向网关的可行性与 Paseo provider 配置）、`research/paseo-capabilities.md`（能力全集）、`research/dsh-native-surfaces.md`（DSH 原生扩展面）。

## 目录

- [0. 一页决策（TL;DR）](#0-一页决策tldr)
- [1. 触发与职责矩阵](#1-触发与职责矩阵)
- [2. `ci.yml`：主线质量门](#2-ciyml主线质量门)
- [3. `acceptance.yml`：非主线真实实例 + 多 agent 截图](#3-acceptanceyml非主线真实实例--多-agent-截图)
- [4. `publish.yml`：npm 发布 + GitHub Release](#4-publishyml-npm-发布--github-release)
- [5. 真实实例启动序列（命令级）](#5-真实实例启动序列命令级)
- [6. Paseo daemon 与 `agents.providers` 网关接线](#6-paseo-daemon-与-agentsproviders-网关接线)
- [7. 多 agent 截图矩阵](#7-多-agent-截图矩阵)
- [8. Playwright 实现：选择器、等待稳定、命名、视口](#8-playwright-实现选择器等待稳定命名视口)
- [9. 稳定性、限流、降级](#9-稳定性限流降级)
- [10. 验收文档对齐：能力锚点覆盖检查 + PR 评论](#10-验收文档对齐能力锚点覆盖检查--pr-评论)
- [11. 仓库纪律与命名约定](#11-仓库纪律与命名约定)
- [12. 实施顺序与最脆弱环节](#12-实施顺序与最脆弱环节)
- [附录 A：文件与目录树](#附录-a文件与目录树)
- [附录 B：环境变量与 secret 表](#附录-b环境变量与-secret-表)

---

## 0. 一页决策（TL;DR）

| # | 决策 | 理由 |
| --- | --- | --- |
| D1 | **三条 workflow 硬分层**：`ci.yml`（主线、确定性、无真实进程）、`acceptance.yml`（非主线、真实 dsh+paseo+网关+截图）、`publish.yml`（tag 触发、npm+Release） | 主线必须 ≤15 分钟内可判定；真实实例天然 flaky、要 secret、要花网关额度（一次 20–40 分钟），不能卡合并 |
| D2 | `acceptance.yml` **不设为 branch protection 的 required check**；PR 上由 `acceptance` label 或 `workflow_dispatch` 触发，tag 上也跑一次 | 与 D1 一致：只在"要证据"时付费，而不是每次提交 |
| D3 | **截图是产物，不是断言的全部**：每张截图同时带断言（文本标记 / DOM 钩子），`docs/acceptance/images/<capability-id>--<agent>.png` 与 `docs/ACCEPTANCE.md` 的 `<!-- capability: id -->` 锚点一一对应，覆盖率由脚本守卫 | 截图会"看起来对"，断言才防回归；锚点让文档与证据不漂移 |
| D4 | **DOM 契约自己造**：截图依赖的选择器以本插件输出的 `data-aad-*` 钩子为第一优先级；DSH 的 `data-slot`（由 `slotKey` 动态渲染，见 §8.2）为第二优先级；role+中文可访问名为第三优先级；**禁止**依赖哈希 class（如 `EvIC1a_column`） | 核心 slot 覆盖面够用但不覆盖"agent 选中/流式状态/工具卡状态"这类本插件语义；hook 让断言有据可依，也顺带成为插件的可访问性/可测性契约 |
| D5 | **单 job + 串行 agent**：acceptance 内一个 job 顺序跑 codex→claude→opencode，`concurrency` 组全局串行化 | 网关每 workspace 并发 20，且一个 turn 还会额外发标题生成/压缩请求；matrix 并行会自我限流 |
| D6 | 真实进程全部在 `$RUNNER_TEMP` 下的**隔离 home**（`DSH_HOME` / `PASEO_HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` / `XDG_CONFIG_HOME`），端口策略：DSH `--port 0` 由日志解析、Paseo 固定 `127.0.0.1:6867` 并预检 | 不污染 runner 全局状态、不与缓存串味、端口冲突可预测 |
| D7 | **一切失败都落盘**：每个 job 末尾 `if: always()` 收日志 + 关键文件，artifact 命名 `aaid-<lane>-<kind>-<run_id>` | CI 失败只有一次机会看现场；真实 daemon 的日志是唯一线索 |
| D8 | **无 secret 必须优雅降级**：gate job 探测 `AAID_LLM_API_KEY` 与网关健康；缺失时 acceptance 跳过并在 PR 评论/Job Summary 显式标注"未验收" | fork PR 拿不到 secret；静默跳过会让人误以为已验收 |

**三条 workflow 一句话触发策略**：`ci.yml` 在每次 push/PR 跑确定性质量门；`acceptance.yml` 只在 `workflow_dispatch`、`acceptance` label、`v*` tag 上跑真实实例与截图；`publish.yml` 只在 `v*` tag（或 dry-run 手动）发布 npm 与 GitHub Release。

---

## 1. 触发与职责矩阵

| 事件 | `ci.yml` | `acceptance.yml` | `publish.yml` |
| --- | --- | --- | --- |
| `push` → `main` | ✅ 全量 | ❌ | ❌ |
| `pull_request`（含 fork） | ✅ 全量 | ❌（除非被 label） | ❌ |
| `pull_request: labeled` = `acceptance` | — | ✅（同仓库分支；fork 需 maintainer 手动 dispatch） | — |
| `workflow_dispatch` | ✅（可选全量/仅 bundle） | ✅ 可传 `agents`、`update_screenshots`、`fault` | ✅ `dry_run` |
| `push` → tag `v*` | ❌ | ✅（与发布解耦，失败不阻塞发布） | ✅ |
| `schedule: cron` 每周 | ❌ | ⬜ 可选（漂移巡检，见 §10.5） | ❌ |

**职责边界（写进 YAML 头部注释，见 §11.1）**

- `ci.yml`：安装 → 类型检查 → 单元测试 → 构建 → **bundle 冒烟**（真装进一次性 profile 并起 `dsh web`，只验证"插件能加载、页面能开"，**不含截图、不接网关、不装 paseo**）。
- `acceptance.yml`：真实 dsh + 真 Paseo daemon + 真网关 + 多 agent 截图 + 覆盖率报告。**非主线**。
- `publish.yml`：先复用 `ci.yml` 的 `workflow_call` 复验，再 npm 发布（trusted publishing 优先）、dist-tag、GitHub Release（附 acceptance 截图 zip，若同 sha 有）。

**为什么 bundle 冒烟放主线而真实实例不进主线**：bundle 冒烟验证的是"打包产物形状"（`files` 白名单、`dsh` 入口、client bundle 导出、profile 安装路径），它确定、无外部依赖、约 1–2 分钟；真实实例验证的是"外部世界"（网关语义、vendor CLI 行为、PTY、浏览器渲染），它有价值但不是合并闸门。

---

## 2. `ci.yml`：主线质量门

### 2.0 与仓库现状的差异（实施时必须先读这一条）

仓库里**已经存在** `.github/workflows/ci.yml`（88 行，单 `verify` job：node `22.22.1`、`npm ci` → `typecheck` → `build` → `npm test` → `npm pack --dry-run` 校验 `files` 白名单 → 断言 `lib/client.js` 的 module-loader banner）。它是本设计的**基线**，不是推翻对象。本文相对基线的增量是：

| 增量 | 为什么 |
| --- | --- |
| 加 `workflow_call` | `publish.yml` 要复用同一套判据（§4.2），否则发布轨会和主线漂移 |
| 加 node 22/24 双版本（22 是 Paseo 下限邻居，24 是发布/验收轨） | 提前暴露 node 24 上的 ESM/`node:test` 行为差异 |
| tarball 断言从"手写必需文件列表"改为"**由 `package.json#files` 推导** + 若干运行时硬点" | 手写列表会随包结构变化而腐坏；白名单才是真相 |
| 加 `bundle-smoke` job：真装进一次性 profile、真起 `dsh web`、断言 `__DSH_BOOT__` 与无加载错误 | 纯静态断言抓不到"装进去但 Loader 拒绝加载"；这一步把验收前移，成本 ≈ 2 分钟 |
| 加 `collect-logs` + 统一 artifact 命名 | 失败现场可追溯（§11.4） |
| 加 `ci-ok` 聚合 job | branch protection 只挂一个 check，改矩阵不用改规则 |
| 固定 dsh 版本 `0.2.2-rc.5` 并跑冒烟 | 与 `engines`/peer 兼容性有关，必须在真实 dsh 上验证一次 |

### 2.1 设计要点

- **两条轨：矩阵 + 冒烟**。`quality` 在 node 22/24 上跑类型检查/单测/构建（node 22 是 Paseo 的 `>=22.16` 下限邻居，node 24 是发布/验收轨）；`bundle-smoke` 只跑一次，消费 node 24 的构建产物。
- **bundle 冒烟的判据必须硬**：装进一次性 profile 后 `dsh plugin --profile web add <tgz>` 成功；profile 的 `package.json` 里出现 `all-agents-in-dsh`；`dsh web` 能打印 token URL，`curl "$URL"` = 200 且 HTML 含 `__DSH_BOOT__`；**daemon 日志中不出现本插件的加载失败行**（`grep -E 'all-agents-in-dsh.*(error|failed|Cannot find)'` 命中即失败）。这四件事覆盖"pack 漏文件 / 入口路径写错 / client bundle 没导出 / 与 DSH 版本不兼容"。
- **不缓存任何 home**：只缓存 npm。`~/.dsh`、`~/.paseo`、`~/.codex` 不进 cache——里面有 token/凭据与一次性状态，且会让"装插件"变成"上次的残留"。
- **失败必落盘**：`collect-logs.mjs` 会把 `$RUNNER_TEMP` 下所有 `*.log`、`dsh.json`、`profile/package.json`、`npm ls --json` 收进 `$AAID_LOG_DIR`，并 `tail -200` 打到控制台。
- **一个聚合 check**：`ci-ok` 作为 branch protection 唯一 required check，避免改矩阵时改保护规则。

### 2.2 YAML 骨架

```yaml
# 主线质量门：确定性、无真实外部进程、无截图、无网关。
# 真实实例与截图在 acceptance.yml（非主线）。
name: ci

on:
  push:
    branches: [main]
  pull_request:
  workflow_call:            # 供 publish.yml 复用同一套判据
  workflow_dispatch:
    inputs:
      only_bundle:
        description: '只跑 bundle 冒烟（跳质量矩阵）'
        type: boolean
        default: false

permissions:
  contents: read

concurrency:
  group: ci-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

env:
  DSH_VERSION: '0.2.2-rc.5'
  NODE_MAIN: '24'
  AAID_LOG_DIR: ${{ runner.temp }}/aaid/logs

jobs:
  quality:
    name: quality (node ${{ matrix.node }})
    if: ${{ !inputs.only_bundle }}
    runs-on: ubuntu-latest
    timeout-minutes: 20
    strategy:
      fail-fast: false
      matrix:
        node: ['22', '24']
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ matrix.node }}
          cache: npm

      - name: install
        run: npm ci --no-audit --no-fund

      - name: typecheck
        run: npm run typecheck          # tsc --noEmit

      - name: unit tests
        run: npm test                   # vitest run；单测不得触网、不得 spawn paseo

      - name: build
        run: npm run build              # tsc + tsdown（host entry / client entry）

      - name: keep the node-24 build for the smoke job
        if: matrix.node == '24'
        uses: actions/upload-artifact@v4
        with:
          name: aaid-build-${{ github.run_id }}
          path: |
            dist/
            package.json
          if-no-files-found: error
          retention-days: 3

      - name: collect logs
        if: always()
        run: node scripts/ci/collect-logs.mjs --dir "$AAID_LOG_DIR" --tail 200

      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: aaid-ci-logs-${{ github.run_id }}-quality-n${{ matrix.node }}
          path: ${{ runner.temp }}/aaid/logs
          if-no-files-found: ignore
          retention-days: 7

  bundle-smoke:
    name: bundle smoke (pack → install → boot dsh web)
    needs: [quality]
    if: ${{ always() && (needs.quality.result == 'success' || inputs.only_bundle) }}
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '24'
          cache: npm

      - name: fetch the node-24 build
        if: ${{ !inputs.only_bundle }}
        uses: actions/download-artifact@v4
        with:
          name: aaid-build-${{ github.run_id }}
          path: .

      - name: build in place (only_bundle 或产物缺失时的兜底)
        if: ${{ inputs.only_bundle }}
        run: |
          npm ci --no-audit --no-fund
          npm run build

      - name: pack the publishable tarball
        id: pack
        run: |
          set -euo pipefail
          mkdir -p "$RUNNER_TEMP/pkg"
          npm pack --pack-destination "$RUNNER_TEMP/pkg" > /dev/null
          TGZ="$(ls "$RUNNER_TEMP/pkg"/*.tgz)"
          test -f "$TGZ"
          echo "tgz=$TGZ" >> "$GITHUB_OUTPUT"
          # 形状断言 = package.json#files 的每个模式都必须在 tarball 里有命中
          node - "$TGZ" <<'EOF'
          const { execFileSync } = require('node:child_process')
          const { readFileSync } = require('node:fs')
          const tgz = process.argv[2]
          const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
          const listing = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).split('\n').filter(Boolean)
          // files 里既可能是文件、目录，也可能带 glob；三种都要认
          const match = (entry) => {
            const literal = `package/${entry}`
            const base = `package/${entry.replace(/\*.*$/, '')}`
            const re = new RegExp('^package/' + entry.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
            return (p) => p === literal || p.startsWith(base) || re.test(p)
          }
          const missing = (pkg.files ?? []).filter((entry) => !listing.some(match(entry)))
          if (missing.length) { console.error('tarball missing files entries:', missing); process.exit(1) }
          // 运行时硬点：Loader 与 client 入口（这两个错了，装了也跑不起来）
          for (const must of ['package/lib/index.js', 'package/lib/client.js']) {
            if (!listing.includes(must)) { console.error('missing runtime entry:', must); process.exit(1) }
          }
          console.log(`tarball ok: ${listing.length} entries`)
          EOF

      - name: install dsh (pinned)
        run: npm install -g @deepseek-ai/dsh@${{ env.DSH_VERSION }} --no-audit --no-fund

      - name: smoke
        env:
          DSH_HOME: ${{ runner.temp }}/aaid/dsh
          AAID_LOG_DIR: ${{ env.AAID_LOG_DIR }}
        run: node scripts/ci/bundle-smoke.mjs --tgz "${{ steps.pack.outputs.tgz }}" --port 0

      - name: collect logs
        if: always()
        run: node scripts/ci/collect-logs.mjs --dir "$AAID_LOG_DIR" --tail 300

      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: aaid-ci-logs-${{ github.run_id }}-bundle
          path: ${{ runner.temp }}/aaid/logs
          if-no-files-found: ignore
          retention-days: 7

  ci-ok:
    name: ci-ok
    needs: [quality, bundle-smoke]
    if: always()
    runs-on: ubuntu-latest
    steps:
      - name: aggregate
        run: |
          set -euo pipefail
          echo "quality=${{ needs.quality.result }} bundle=${{ needs.bundle-smoke.result }}"
          for r in "${{ needs.quality.result }}" "${{ needs.bundle-smoke.result }}"; do
            case "$r" in success|skipped) ;; *) exit 1 ;; esac
          done
```

### 2.3 `scripts/ci/bundle-smoke.mjs`（骨架）

```js
#!/usr/bin/env node
// 把刚 pack 出来的 tgz 装进一次性 profile，起真 dsh web，只验「能装、能开、没报错」。
// 真截图/真 agent 在 acceptance 轨，本脚本不碰网络、不开浏览器。
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { tgz } = parseArgs(process.argv)          // --tgz / --port
const DSH_HOME = process.env.DSH_HOME ?? join(tmpdir(), 'aaid-smoke-home')
const logs = join(process.env.AAID_LOG_DIR ?? tmpdir(), 'bundle-smoke')
mkdirSync(logs, { recursive: true })
const env = { ...process.env, DSH_HOME }

// 1) 材质化 web profile（隔离 home，首次会生成默认 bundles）
execFileSync('dsh', ['--profile', 'web', '--dump-config'], { env, stdio: 'inherit' })

// 2) 装包：优先 tgz，失败再退化成目录安装（本地调试用）
execFileSync('dsh', ['plugin', '--profile', 'web', 'add', tgz], { env, stdio: 'inherit' })

// 3) profile 里必须真的出现本包
const profilePkg = JSON.parse(readFileSync(join(DSH_HOME, 'profiles', 'web', 'package.json'), 'utf8'))
assert(JSON.stringify(profilePkg).includes('all-agents-in-dsh'), 'plugin not present in profile')

// 4) 启 web，解析 `dsh web: http://127.0.0.1:<port>/?token=...`
const child = spawn('dsh', ['--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'],
  { env, stdio: ['ignore', 'pipe', 'pipe'] })
const url = await waitForUrl(child, /dsh web:\s+(http:\/\/127\.0\.0\.1:\d+\S*)/, 60_000, logs)

// 5) 健康检查：200 + HTML 里必须有 boot 注入
const res = await fetch(url)
assert(res.status === 200, `GET ${url} → ${res.status}`)
assert((await res.text()).includes('__DSH_BOOT__'), 'missing __DSH_BOOT__ in index.html')

// 6) 加载失败是硬失败：插件自己的日志行里不允许出现 error/failed
assert(!/all-agents-in-dsh.*(error|failed|Cannot find|ERR_)/i.test(readLogs()), 'plugin load error')

await killTree(child.pid)
writeJson(join(logs, 'smoke.json'), { url: redactToken(url), ok: true })
```

> **为什么冒烟不跑 Playwright**：浏览器只会把"确定性门"变成"30 分钟且偶发失败的门"；页面能否渲染已由 acceptance 轨的真实截图覆盖。

---

---

## 3. `acceptance.yml`：非主线真实实例 + 多 agent 截图

### 3.1 设计要点

- **四段式**：`gate`（密钥 + 网关探活，决定整条链是否付费）→ `acceptance`（真实 dsh + 真 paseo + 串行 agent + 截图）→ `coverage`（文档对齐 + PR 评论，`if: always()`）→ `commit-shots`（可选，把截图提交到 bot 分支）。
- **非主线写在最显眼处**：文件头注释 + job 名带 `[non-mainline]` + README/AGENTS 说明；**不加入 branch protection**。
- **全局串行**：`concurrency.group: acceptance-gateway`、`cancel-in-progress: false`。仓库里同时只允许一个真实实例在跑，这既是限流也是端口纪律。
- **密钥只出现一次**：只有 `gate` 与 `acceptance` 的 step `env` 里出现 `${{ secrets.AAID_LLM_API_KEY }}`；不接受 `workflow_dispatch` 入参传 key（会被 run 记录持久化）。
- **token/URL 一律 mask**：`echo "::add-mask::$DSH_URL"`（URL 自带 `?token=`，等价于凭据）；所有 artifact 里的 URL 必须脱敏（`redactToken`）。
- **失败仍要产出**：截图跑到一半挂了，已产出的图 + 失败现场（`fail-*.png`、`dom-*.html`、浏览器 console）都要上传；`coverage` 仍然跑，报告"缺失 + 失败原因"。

### 3.2 触发与 job 级 `if`

```yaml
on:
  workflow_dispatch:
    inputs:
      agents:             { description: '逗号分隔：codex,claude,opencode', default: 'codex,claude,opencode' }
      capabilities:       { description: 'all | smoke | 逗号分隔的 capability-id', default: 'all' }
      update_screenshots: { description: '把截图提交到 bot 分支并发 PR', type: boolean, default: false }
      fault:              { description: '额外跑 daemon-down 错误态', type: boolean, default: false }
  push:
    tags: ['v*']
  pull_request:
    types: [labeled]
```

```yaml
jobs:
  gate:
    name: '[non-mainline] gate: secret + gateway probe'
    # 只认 acceptance label；fork PR 无 secret，gate 会输出 enabled=false
    if: >-
      github.event_name != 'pull_request' ||
      github.event.label.name == 'acceptance'
  acceptance:
    needs: [gate]
    if: ${{ needs.gate.outputs.enabled == 'true' }}
  coverage:
    needs: [gate, acceptance]
    if: always()
  notice-skipped:
    needs: [gate]
    if: ${{ always() && needs.gate.outputs.enabled != 'true' }}
```

### 3.3 YAML 骨架

```yaml
# =====================================================================
# NON-MAINLINE。真实 dsh + 真实 Paseo daemon + 真实 LLM 网关 + 多 agent 截图。
# 不参与 branch protection；失败不阻塞合并，只回一条 PR 评论 + 一份 artifact。
# 需要 secret：AAID_LLM_API_KEY。没有 secret 时整条链降级为「未验收」，不报假绿。
# =====================================================================
name: acceptance

on:
  workflow_dispatch:
    inputs:
      agents:             { description: '逗号分隔：codex,claude,opencode', default: 'codex,claude,opencode' }
      capabilities:       { description: 'all | smoke | 逗号分隔的 capability-id', default: 'all' }
      update_screenshots: { description: '把截图提交到 bot 分支并发 PR', type: boolean, default: false }
      fault:              { description: '额外跑 daemon-down 错误态', type: boolean, default: false }
  push:
    tags: ['v*']
  pull_request:
    types: [labeled]

permissions:
  contents: read
  pull-requests: write        # coverage / notice 的 PR 评论

concurrency:
  group: acceptance-gateway   # 全仓串行：保护网关 20 并发额度，也避免端口/daemon 互踩
  cancel-in-progress: false

env:
  TZ: Asia/Shanghai
  LANG: C.UTF-8
  DSH_VERSION: '0.2.2-rc.5'
  PASEO_VERSION: '0.20.2'
  PLAYWRIGHT_VERSION: '1.64.0'
  AAID_GATEWAY_BASE: https://ai.cgxyserver.xyz
  AAID_GATEWAY_MODEL: DeepSeek-V4.1-Flash
  AAID_PASEO_LISTEN: 127.0.0.1:6867
  DSH_HOME: ${{ runner.temp }}/aaid/dsh
  PASEO_HOME: ${{ runner.temp }}/aaid/paseo
  CODEX_HOME: ${{ runner.temp }}/aaid/agents/codex
  CLAUDE_CONFIG_DIR: ${{ runner.temp }}/aaid/agents/claude
  XDG_CONFIG_HOME: ${{ runner.temp }}/aaid/agents/xdg
  AAID_LOG_DIR: ${{ runner.temp }}/aaid/logs
  AAID_ARTIFACTS: ${{ runner.temp }}/aaid/artifacts
  AAID_SHOTS_DIR: ${{ github.workspace }}/docs/acceptance/images

jobs:
  gate:
    name: '[non-mainline] gate: secret + gateway probe'
    if: >-
      github.event_name != 'pull_request' ||
      github.event.label.name == 'acceptance'
    runs-on: ubuntu-latest
    timeout-minutes: 8
    outputs:
      enabled: ${{ steps.decide.outputs.enabled }}
      reason: ${{ steps.decide.outputs.reason }}
      sha: ${{ steps.decide.outputs.sha }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 1

      - uses: actions/setup-node@v4
        with:
          node-version: '24'

      - name: probe gateway
        id: probe
        env:
          AAID_LLM_API_KEY: ${{ secrets.AAID_LLM_API_KEY }}
        run: |
          set -euo pipefail
          if [ -z "${AAID_LLM_API_KEY:-}" ]; then
            echo "secret=missing" >> "$GITHUB_OUTPUT"
            exit 0
          fi
          echo "::add-mask::$AAID_LLM_API_KEY"
          echo "secret=present" >> "$GITHUB_OUTPUT"
          # 探活 = GET /v1/models + 一条 1-token chat；失败即失败，不要无限重试
          node scripts/ci/gateway-probe.mjs \
            --base "$AAID_GATEWAY_BASE" --model "$AAID_GATEWAY_MODEL" \
            --timeout 30000 --retries 3 --json > "$RUNNER_TEMP/probe.json"

      - name: decide
        id: decide
        if: always()
        run: |
          set -euo pipefail
          ENABLED=false
          REASON=probe-did-not-run
          case "${{ steps.probe.outputs.secret }}" in
            missing) REASON=missing-secret ;;
            present)
              if node -e "process.exit(require(process.env.RUNNER_TEMP + '/probe.json').ok ? 0 : 1)"; then
                ENABLED=true; REASON=ok
              else
                REASON=gateway-unhealthy
              fi ;;
          esac
          echo "enabled=$ENABLED" >> "$GITHUB_OUTPUT"
          echo "reason=$REASON" >> "$GITHUB_OUTPUT"
          echo "sha=$GITHUB_SHA" >> "$GITHUB_OUTPUT"
          {
            echo "### acceptance gate"
            echo "- enabled: \`$ENABLED\`"
            echo "- reason: \`$REASON\`"
            echo "- base: \`$AAID_GATEWAY_BASE\` / model: \`$AAID_GATEWAY_MODEL\`"
          } >> "$GITHUB_STEP_SUMMARY"

  acceptance:
    name: '[non-mainline] real instance + multi-agent screenshots'
    needs: [gate]
    if: ${{ needs.gate.outputs.enabled == 'true' }}
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '24'
          cache: npm

      - name: install workspace deps
        run: npm ci --no-audit --no-fund

      - name: build + pack the plugin under test
        id: pkg
        run: |
          set -euo pipefail
          npm run build
          mkdir -p "$RUNNER_TEMP/pkg"
          npm pack --pack-destination "$RUNNER_TEMP/pkg" > /dev/null
          echo "tgz=$(ls "$RUNNER_TEMP/pkg"/*.tgz)" >> "$GITHUB_OUTPUT"

      - name: cache playwright browsers
        id: pw-cache
        uses: actions/cache@v4
        with:
          path: ~/.cache/ms-playwright
          key: pw-${{ runner.os }}-${{ env.PLAYWRIGHT_VERSION }}

      - name: install playwright chromium
        run: |
          set -euo pipefail
          npm install --no-save --no-package-lock "playwright@$PLAYWRIGHT_VERSION"
          if [ "${{ steps.pw-cache.outputs.cache-hit }}" != "true" ]; then
            npx playwright install --with-deps chromium
          else
            npx playwright install chromium   # 命中缓存时只需校验/补 chromium
          fi

      - name: install harness + paseo + vendor CLIs (pinned)
        run: |
          set -euo pipefail
          npm install -g \
            "@deepseek-ai/dsh@$DSH_VERSION" \
            "@getpaseo/cli@$PASEO_VERSION" \
            --no-audit --no-fund
          # vendor CLI 版本以 research/vendor-cli-matrix.md §0 矩阵为准；这里只钉版本号。
          npm install -g @openai/codex@0.174.0 @anthropic-ai/claude-code@2.1.337 opencode-ai@1.19.6 \
            --no-audit --no-fund
          dsh --version
          paseo --version
          codex --version || true

      - name: materialize homes (paseo providers / vendor configs / plugin settings)
        env:
          AAID_LLM_API_KEY: ${{ secrets.AAID_LLM_API_KEY }}
        run: |
          set -euo pipefail
          echo "::add-mask::$AAID_LLM_API_KEY"
          node scripts/ci/prepare-home.mjs \
            --dsh-home "$DSH_HOME" --paseo-home "$PASEO_HOME" \
            --listen "$AAID_PASEO_LISTEN" \
            --gateway "$AAID_GATEWAY_BASE" --model "$AAID_GATEWAY_MODEL" \
            --agents "${{ inputs.agents || 'codex,claude,opencode' }}"

      - name: install plugin into a throwaway profile
        run: |
          set -euo pipefail
          dsh --profile web --dump-config > /dev/null
          dsh plugin --profile web add "${{ steps.pkg.outputs.tgz }}"
          node -e "const p=require(process.env.DSH_HOME+'/profiles/web/package.json'); \
            if(!JSON.stringify(p).includes('all-agents-in-dsh')) { console.error('plugin missing'); process.exit(1) }"

      - name: boot dsh web
        run: node scripts/ci/boot-dsh.mjs --profile web --port 0 --out "$AAID_ARTIFACTS/dsh.json" --logs "$AAID_LOG_DIR"

      - name: boot paseo daemon
        run: node scripts/ci/boot-paseo.mjs --home "$PASEO_HOME" --listen "$AAID_PASEO_LISTEN" --out "$AAID_ARTIFACTS/paseo.json" --logs "$AAID_LOG_DIR"

      - name: capture multi-agent screenshots
        env:
          AAID_PASEO_URL: http://${{ env.AAID_PASEO_LISTEN }}
          AAID_AGENTS: ${{ inputs.agents || 'codex,claude,opencode' }}
          AAID_CAPABILITIES: ${{ inputs.capabilities || 'all' }}
          AAID_FAULT: ${{ inputs.fault && 'true' || 'false' }}
        run: |
          set -euo pipefail
          node tests/acceptance/run.mjs \
            --dsh-url "$(node -p "require('$AAID_ARTIFACTS/dsh.json').url")" \
            --agents "$AAID_AGENTS" --capabilities "$AAID_CAPABILITIES" \
            --out "$AAID_SHOTS_DIR" \
            --summary "$AAID_ARTIFACTS/summary.json"

      - name: acceptance coverage (doc anchors ↔ images)
        if: always()
        run: |
          node scripts/ci/acceptance-coverage.mjs \
            --doc docs/ACCEPTANCE.md \
            --images "$AAID_SHOTS_DIR" \
            --matrix acceptance/matrix.json \
            --out "$AAID_ARTIFACTS/coverage" \
            --mode partial \
            --allow-missing        # 捕获失败时不要用覆盖率把失败原因盖掉

      - name: collect harness logs
        if: always()
        run: node scripts/ci/collect-logs.mjs --dir "$AAID_LOG_DIR" --tail 300

      - name: upload screenshots
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: aaid-acceptance-shots-${{ github.run_id }}
          path: |
            docs/acceptance/images
          if-no-files-found: warn
          retention-days: 30

      - name: upload summary + coverage + site
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: aaid-acceptance-report-${{ github.run_id }}
          path: |
            ${{ env.AAID_ARTIFACTS }}
          if-no-files-found: warn
          retention-days: 30

      - name: upload logs
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: aaid-acceptance-logs-${{ github.run_id }}
          path: ${{ runner.temp }}/aaid/logs
          if-no-files-found: ignore
          retention-days: 7

      - name: teardown (kill daemons, free ports)
        if: always()
        run: node scripts/ci/teardown.mjs --dsh-home "$DSH_HOME" --paseo-home "$PASEO_HOME"

  coverage:
    name: '[non-mainline] acceptance coverage comment'
    needs: [gate, acceptance]
    if: always()
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '24' }
      - uses: actions/download-artifact@v4
        continue-on-error: true
        with:
          name: aaid-acceptance-report-${{ github.run_id }}
          path: ${{ runner.temp }}/report
      - uses: actions/download-artifact@v4
        continue-on-error: true
        with:
          name: aaid-acceptance-shots-${{ github.run_id }}
          path: docs/acceptance/images
      - name: coverage
        env:
          GITHUB_TOKEN: ${{ github.token }}
          ACCEPTANCE_RESULT: ${{ needs.acceptance.result }}
          GATE_ENABLED: ${{ needs.gate.outputs.enabled }}
          GATE_REASON: ${{ needs.gate.outputs.reason }}
        run: |
          set -euo pipefail
          # 三种模式：run=验收成功（缺失=硬失败）、partial=验收跑了但失败（缺失=硬失败并保留失败原因）、
          # static=验收没跑（缺 secret/网关不可用）→ 全部标 unverified，不判失败。
          MODE=static
          if [ "$GATE_ENABLED" = "true" ]; then
            case "$ACCEPTANCE_RESULT" in
              success) MODE=run ;;
              *)       MODE=partial ;;
            esac
          fi
          node scripts/ci/acceptance-coverage.mjs \
            --doc docs/ACCEPTANCE.md \
            --images docs/acceptance/images \
            --matrix acceptance/matrix.json \
            --out "$RUNNER_TEMP/coverage" \
            --mode "$MODE" \
            --markdown >> "$GITHUB_STEP_SUMMARY"
      - name: comment on PR (idempotent)
        if: ${{ github.event_name == 'pull_request' }}
        env:
          GH_TOKEN: ${{ github.token }}
        run: node scripts/ci/comment-coverage.mjs --markdown "$RUNNER_TEMP/coverage/coverage.md" --pr "${{ github.event.number }}"

  notice-skipped:
    name: '[non-mainline] acceptance skipped'
    needs: [gate]
    if: ${{ always() && needs.gate.outputs.enabled != 'true' }}
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      pull-requests: write
    steps:
      - name: say it out loud
        env:
          GH_TOKEN: ${{ github.token }}
          REASON: ${{ needs.gate.outputs.reason }}
        run: |
          set -euo pipefail
          BODY=$'<!-- aaid-acceptance-skipped -->\n### ⚠️ acceptance 未运行（未验收）\n\n原因：`'"${REASON}"$'`\n\n本次没有真实实例截图。**不要把「acceptance skipped」当作通过。**\n维护者可在同仓库分支上打 `acceptance` label，或手动 workflow_dispatch（需要 `AAID_LLM_API_KEY`）。'
          echo "$BODY" >> "$GITHUB_STEP_SUMMARY"
          if [ "${{ github.event_name }}" = "pull_request" ]; then
            gh pr comment "${{ github.event.number }}" --body "$BODY"
          fi

  commit-shots:
    name: '[non-mainline] commit screenshots to bot branch'
    needs: [acceptance]
    if: ${{ success() && inputs.update_screenshots }}
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/download-artifact@v4
        with:
          name: aaid-acceptance-shots-${{ github.run_id }}
          path: docs/acceptance/images
      - name: commit + PR
        env:
          GH_TOKEN: ${{ github.token }}
        run: node scripts/ci/commit-shots.mjs --run-id "${{ github.run_id }}" --sha "${{ github.sha }}" --branch "acceptance/shots-${{ github.run_id }}"
```

### 3.4 与 `publish.yml` 的耦合

两者都挂在 `v*` tag 上，但**不互相 needs**：

- 发布的正确性不依赖验收（发布已经被 `publish.yml` 内的 `ci.yml` 复验守护）；
- 验收失败不应阻塞补丁版本发布（外部网关抖动不该让 release 挂掉）；
- `publish.yml` 用 `actions/download-artifact@v4` + `run-id` **跨 run 拉最近一次的截图 artifact** 附到 Release（见 §4.2 的 `find the newest acceptance screenshots` 两步），拿不到就跳过并写一句"本次 release 无截图"。

---

---

## 4. `publish.yml`：npm 发布 + GitHub Release

### 4.1 设计要点

- **发布只在 tag 上发生**，且 tag 必须等于 `package.json` 的 version，否则失败（避免"标签漂了但包内容没变"）。
- **发布前复验**：`uses: ./.github/workflows/ci.yml`（靠 `ci.yml` 里的 `workflow_call`），跑的就是"即将发布的那棵树"。**不复用 acceptance**。
- **凭据优先级**：npm **trusted publishing**（OIDC，`id-token: write`，无需长期 token）> `secrets.NPM_TOKEN` 兜底。两者都要求 runner 的 npm ≥ 11.5.1，所以先 `npm i -g npm@latest`。
- **发布后自证**：轮询 `npm view all-agents-in-dsh@<version> version` 直到可见（registry 有延迟），再 `npm dist-tag add ... latest`；npmmirror 同步 best-effort（`continue-on-error: true`）。
- **Release 带证据**：若同 commit 有 `aaid-acceptance-shots-<run_id>`，跨 run 下载并附到 release；没有就跳过（不阻塞）。
- **环境护栏**：`environment: npm-publish`（需要人工 approval 的受保护环境），`concurrency: publish-${{ github.ref }}`、`cancel-in-progress: false`。

### 4.2 YAML 骨架

```yaml
# 发布：tag 驱动，先复验再发布；npm 包名 all-agents-in-dsh。
# 需要仓库 secret：NPM_TOKEN（仅当不用 trusted publishing 时）。
name: publish

on:
  push:
    tags: ['v*']
  workflow_dispatch:
    inputs:
      dry_run:
        description: '演练：完整构建与校验，但不 publish、不建 release'
        type: boolean
        default: true

permissions:
  contents: read

concurrency:
  group: publish-${{ github.ref }}
  cancel-in-progress: false

jobs:
  verify:
    name: verify the exact tree
    uses: ./.github/workflows/ci.yml
    permissions:
      contents: read

  publish:
    name: publish to npm + GitHub Release
    needs: [verify]
    runs-on: ubuntu-latest
    timeout-minutes: 30
    environment: npm-publish
    permissions:
      contents: write      # gh release create
      id-token: write      # trusted publishing + provenance
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: '24'
          registry-url: 'https://registry.npmjs.org'

      - name: upgrade npm (trusted publishing needs >= 11.5.1)
        run: npm install -g npm@latest

      - name: install + build
        run: |
          npm ci --no-audit --no-fund
          npm run build

      - name: tag must equal package.json version
        if: startsWith(github.ref, 'refs/tags/v')
        run: |
          set -euo pipefail
          TAG="${GITHUB_REF#refs/tags/}"
          VERSION="$(node -p "require('./package.json').version")"
          test "$TAG" = "v$VERSION" || { echo "::error::tag $TAG != v$VERSION"; exit 1; }

      - name: smoke the packed artifact once more
        run: |
          npm pack --pack-destination "$RUNNER_TEMP/pkg" > /dev/null
          tar -tzf "$RUNNER_TEMP/pkg"/*.tgz | grep -qE 'package/lib/index\.js'

      - name: publish (dry run)
        if: ${{ inputs.dry_run }}
        run: npm publish --access public --provenance --dry-run

      - name: publish
        if: ${{ !inputs.dry_run }}
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}   # trusted publishing 生效时可为空
        run: npm publish --access public --provenance

      - name: wait until the version is resolvable, then point latest at it
        if: ${{ !inputs.dry_run }}
        run: |
          set -euo pipefail
          VERSION="$(node -p "require('./package.json').version")"
          for _ in $(seq 1 90); do
            npm view --prefer-online "all-agents-in-dsh@$VERSION" version >/dev/null 2>&1 && break
            sleep 10
          done
          npm view --prefer-online "all-agents-in-dsh@$VERSION" version >/dev/null 2>&1 \
            || { echo "::error::all-agents-in-dsh@$VERSION never appeared"; exit 1; }
          npm dist-tag add "all-agents-in-dsh@$VERSION" latest

      - name: ask npmmirror to sync (best effort)
        if: ${{ !inputs.dry_run }}
        continue-on-error: true
        run: curl -fsS -X PUT "https://registry.npmmirror.com/-/package/all-agents-in-dsh/syncs"

      - name: find the newest acceptance screenshots for this commit
        if: ${{ !inputs.dry_run }}
        id: shots
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          set -euo pipefail
          # artifact 名字里带 run_id，所以先按 head_sha 找到 acceptance run，再取该 run 的 artifact
          RUN_ID="$(gh api --paginate \
              "repos/${{ github.repository }}/actions/workflows/acceptance.yml/runs?head_sha=${{ github.sha }}&per_page=100" \
              --jq '.workflow_runs | sort_by(.id) | reverse | .[0].id // empty' || true)"
          if [ -z "$RUN_ID" ]; then echo "run_id=" >> "$GITHUB_OUTPUT"; exit 0; fi
          NAME="$(gh api "repos/${{ github.repository }}/actions/runs/$RUN_ID/artifacts" \
              --jq '[.artifacts[].name | select(startswith("aaid-acceptance-shots-"))][0] // empty' || true)"
          echo "run_id=$RUN_ID" >> "$GITHUB_OUTPUT"
          echo "artifact_name=$NAME" >> "$GITHUB_OUTPUT"

      - name: fetch those screenshots
        if: ${{ !inputs.dry_run && steps.shots.outputs.artifact_name != '' }}
        continue-on-error: true
        uses: actions/download-artifact@v4
        with:
          name: ${{ steps.shots.outputs.artifact_name }}
          run-id: ${{ steps.shots.outputs.run_id }}
          github-token: ${{ github.token }}
          path: ${{ runner.temp }}/shots

      - name: create GitHub Release
        if: ${{ !inputs.dry_run }}
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          set -euo pipefail
          ARGS=(--verify-tag --generate-notes --title "$GITHUB_REF_NAME")
          [ -d "$RUNNER_TEMP/shots" ] && (cd "$RUNNER_TEMP/shots" && zip -qr "$RUNNER_TEMP/shots.zip" .) && ARGS+=("$RUNNER_TEMP/shots.zip")
          gh release create "$GITHUB_REF_NAME" "${ARGS[@]}"
```

### 4.3 失败语义

| 情形 | 行为 |
| --- | --- |
| tag ≠ version | 立刻失败，**不**触碰 registry |
| `ci.yml` 复验失败 | 不发布；失败原因在 verify job |
| npm 已存在该 version | `npm publish` 失败并透出 `E403 cannot publish over`；**不**自动递增/重试（版本是人的决定） |
| trusted publishing 未配置 | 需 `NPM_TOKEN`；两者都没有 → 失败并给出"配置 trusted publisher 或加 NPM_TOKEN"的提示 |
| Release 已存在 | `gh release create` 失败；改为 `gh release edit` 或容忍（tag 重推本就不该发生） |
| 截图 artifact 不存在 | 跳过附件，release 正常创建 |

---

---

## 5. 真实实例启动序列（命令级）

### 5.1 拓扑、home 隔离与端口

| 组件 | 隔离手段 | 值（CI） | 说明 |
| --- | --- | --- | --- |
| DSH home | `DSH_HOME` | `$RUNNER_TEMP/aaid/dsh` | `dsh` 自己认这个环境变量（`ref/dsh-ntr/tests/e2e/real-dsh.mjs:234` 的先例）；profile 是 `web`，一次性 |
| DSH 端口 | `--port 0` | 由日志解析 | **不要固定端口**：真实冲突只可能来自并发，`--port 0` 直接消灭它 |
| Paseo home | `PASEO_HOME` | `$RUNNER_TEMP/aaid/paseo` | `resolvePaseoHome()` 读 `PASEO_HOME ?? ~/.paseo`（`ref/paseo/packages/server/src/server/paseo-home.ts:14-18`） |
| Paseo 端口 | `daemon.listen` 配置 | `127.0.0.1:6867` | 0.20.2 已**移除** `--port/--listen` 启动参数，只能 `paseo daemon config set daemon.listen`（见 5.4） |
| codex home | `CODEX_HOME` | `$RUNNER_TEMP/aaid/agents/codex` | 避免污染 runner 的 `~/.codex` |
| claude home | `CLAUDE_CONFIG_DIR` | `$RUNNER_TEMP/aaid/agents/claude` | claude code 认这个变量（未验证，列入 5.7） |
| opencode/xdg | `XDG_CONFIG_HOME` | `$RUNNER_TEMP/aaid/agents/xdg` | opencode 读 `$XDG_CONFIG_HOME/opencode/opencode.json`；不设则落到 `~/.config` |
| 日志 | `AAID_LOG_DIR` | `$RUNNER_TEMP/aaid/logs` | dsh 日志、paseo `daemon.log`、browser console、每步 exit code |
| 产物 | `AAID_ARTIFACTS` | `$RUNNER_TEMP/aaid/artifacts` | `dsh.json` / `paseo.json` / `summary.json` / `coverage/` |

> `HOME` **不动**：`npm i -g` 的 bin 路径、`gh` 配置都依赖它；home 隔离逐个组件用显式变量做，比整体替换 `HOME` 可控。

### 5.2 完整命令序列（可粘贴）

**顺序说明（与需求顺序的差异）**：需求写的顺序是「profile → 装插件 → 起 dsh web → 抓 token → 健康检查 → 起 paseo」。本文把**paseo 提前到 dsh 之前**（步骤 4 在 5 之前），原因是插件首屏就会向 daemon 拉 agent 列表：先起 dsh 再起 daemon，首屏必然先渲染一次"连接失败"，而截图矩阵的第一步 `agent.select` 就在首屏——这会引入一个纯为等待的竞态。两种顺序都可行，采用哪种由实现者定，但必须满足一条硬约束：**截图开始前，`dsh.json` 与 `paseo.json` 都就绪，且页面在 daemon 就绪后至少重载过一次**（`run.mjs` 打开新 context 即满足）。

```bash
set -euo pipefail
cd "$GITHUB_WORKSPACE"

export TZ=Asia/Shanghai LANG=C.UTF-8
export DSH_HOME="$RUNNER_TEMP/aaid/dsh"
export PASEO_HOME="$RUNNER_TEMP/aaid/paseo"
export CODEX_HOME="$RUNNER_TEMP/aaid/agents/codex"
export CLAUDE_CONFIG_DIR="$RUNNER_TEMP/aaid/agents/claude"
export XDG_CONFIG_HOME="$RUNNER_TEMP/aaid/agents/xdg"
export AAID_LOG_DIR="$RUNNER_TEMP/aaid/logs"
export AAID_ARTIFACTS="$RUNNER_TEMP/aaid/artifacts"
export AAID_PASEO_LISTEN=127.0.0.1:6867
mkdir -p "$DSH_HOME" "$PASEO_HOME" "$CODEX_HOME" "$CLAUDE_CONFIG_DIR" "$XDG_CONFIG_HOME" "$AAID_LOG_DIR" "$AAID_ARTIFACTS"

# ---------- 0. 前置清理（上一次 run 的残留绝不允许影响本次） ----------
node scripts/ci/teardown.mjs --dsh-home "$DSH_HOME" --paseo-home "$PASEO_HOME" --listen "$AAID_PASEO_LISTEN" || true
ss -ltnH "sport = :6867" | grep -q . && { echo "::error::6867 already in use"; ss -ltnp "sport = :6867"; exit 1; } || true

# ---------- 1. 装 dsh / paseo / vendor CLI（版本钉死） ----------
npm i -g @deepseek-ai/dsh@0.2.2-rc.5 @getpaseo/cli@0.20.2 --no-audit --no-fund
npm i -g @openai/codex@0.174.0 @anthropic-ai/claude-code@2.1.337 opencode-ai@1.19.6 --no-audit --no-fund

# ---------- 2. 一次性 profile + 装插件 ----------
dsh --profile web --dump-config > /dev/null
TGZ="$(npm pack --pack-destination "$RUNNER_TEMP/pkg" | tail -1)"
dsh plugin --profile web add "$RUNNER_TEMP/pkg/$TGZ"
node -e "const p=require(process.env.DSH_HOME+'/profiles/web/package.json'); \
  if(!JSON.stringify(p).includes('all-agents-in-dsh')) throw new Error('plugin not installed')"

# ---------- 3. 写 Paseo providers / vendor CLI 配置 / 插件设置 ----------
# 只读研究口径见 research/vendor-cli-matrix.md §3.1 codex / §3.2 claude / §3.3 opencode
node scripts/ci/prepare-home.mjs \
  --dsh-home "$DSH_HOME" --paseo-home "$PASEO_HOME" \
  --listen "$AAID_PASEO_LISTEN" \
  --gateway "$AAID_GATEWAY_BASE" --model "$AAID_GATEWAY_MODEL" \
  --agents codex,claude,opencode

# ---------- 4. 起 Paseo daemon ----------
# 4a. 端口必须在启动前写进 config.json（0.20.2 的 start/run 不再接受 --port）
paseo daemon config set daemon.listen "\"$AAID_PASEO_LISTEN\"" --home "$PASEO_HOME"
# 4b. 后台守护（managed），就绪后再返回；失败会把 daemon.log 打出来
paseo daemon start --home "$PASEO_HOME" --timeout 180
paseo daemon status --home "$PASEO_HOME" --json > "$AAID_ARTIFACTS/paseo.json"
# 前台替代形态（需要 job 内 tail 日志时）：paseo daemon run --home "$PASEO_HOME"

# ---------- 5. 起 DSH web（token URL 从日志抓，必须 mask） ----------
node scripts/ci/boot-dsh.mjs \
  --profile web --port 0 \
  --out "$AAID_ARTIFACTS/dsh.json" --logs "$AAID_LOG_DIR"
DSH_URL="$(node -p "require('$AAID_ARTIFACTS/dsh.json').url")"
echo "::add-mask::$DSH_URL"

# ---------- 6. 健康检查（两段式，任一失败即 dump 日志并退出） ----------
node scripts/ci/healthcheck.mjs \
  --dsh-json "$AAID_ARTIFACTS/dsh.json" \
  --paseo-json "$AAID_ARTIFACTS/paseo.json" \
  --expect-paseo-listen "$AAID_PASEO_LISTEN" \
  --timeout 60
```

### 5.3 `boot-dsh.mjs`：抓 URL + 首屏健康检查（骨架）

```js
// 起 dsh web，解析 `dsh web: http://127.0.0.1:<port>/?token=...`，写 dsh.json。
// 唯一权威探针是「URL 能 200 且 HTML 含 __DSH_BOOT__」，不猜任何 /health 端点。
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function bootDsh({ profile, out, logs, port = 0 }) {
  mkdirSync(logs, { recursive: true })
  const child = spawn('dsh', ['--profile', profile, '--no-open', '--host', '127.0.0.1', '--port', String(port)],
    { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, detached: true })   // detached → 可整组 kill
  let buf = ''
  const url = await new Promise((resolve, reject) => {
    const tid = setTimeout(() => reject(new Error(`dsh web URL timeout\n${buf}`)), 60_000)
    const onData = (c) => {
      buf += c.toString('utf8')
      const m = /dsh web:\s+(http:\/\/127\.0\.0\.1:\d+\/\S*)/.exec(buf)
      if (m) { clearTimeout(tid); resolve(m[1]) }
    }
    child.stdout.on('data', onData); child.stderr.on('data', onData)
    child.once('exit', (code) => { clearTimeout(tid); reject(new Error(`dsh web exited ${code}\n${buf}`)) })
  })
  writeFileSync(join(logs, 'dsh.log'), buf)       // 之后的日志继续 append
  const res = await fetch(url)
  assert(res.status === 200, `GET ${url} → ${res.status}`)
  assert((await res.text()).includes('__DSH_BOOT__'), 'index.html missing __DSH_BOOT__')
  const json = { url, safeUrl: redactToken(url), pid: child.pid, port: new URL(url).port, startedAt: new Date().toISOString() }
  writeFileSync(out, JSON.stringify(json, null, 2))
  return { child, ...json }
}
```

关键点：

1. **`detached: true`** + `process.kill(-child.pid, 'SIGTERM')`：DSH 会派生插件子进程，只杀 parent 会留孤儿。
2. 日志里既有 stdout 也有 stderr 的 URL（先例 `real-dsh.mjs` 两个流都挂），只抓一个会偶发超时。
3. `redactToken()` 把 `?token=...` 换成 `?token=***`，**artifact 里只允许出现脱敏 URL**（`gh run view` 里未 mask 的 URL 等于泄露）。

### 5.4 `boot-paseo.mjs`：启动与就绪（骨架）

```js
// Paseo 0.20.2 的启动形状（源码坐标见 §6.1）：
//   start/run 不再接受 --port/--listen/--foreground（REMOVED_LAUNCH_OPTIONS）
//   listen 只能落 daemon.listen 配置；foreground 用 `paseo daemon run`
//   home 由 PASEO_HOME 或 --home 决定；日志在 <home>/daemon.log
import { execFileSync } from 'node:child_process'

const home = process.env.PASEO_HOME
// 1) 端口：先读，不同才写（幂等；避免每次 run 都触发写盘+reload）
const current = execFileSync('paseo', ['daemon', 'config', 'get', 'daemon.listen', '--home', home, '--json'], { encoding: 'utf8' })
if (JSON.parse(current).value !== listen) {
  execFileSync('paseo', ['daemon', 'config', 'set', 'daemon.listen', JSON.stringify(listen), '--home', home],
    { stdio: 'inherit' })
}

// 2) 起守护：managed 模式，--timeout 是「等到 listen 就绪」的期限
execFileSync('paseo', ['daemon', 'start', '--home', home, '--timeout', '180'], { stdio: 'inherit' })

// 3) 就绪判据：status --json 里 pid 活着 + listen 匹配 + 能连上
const status = JSON.parse(execFileSync('paseo', ['daemon', 'status', '--home', home, '--json'], { encoding: 'utf8' }))
assert(status.pid > 0 && status.listen === listen, `daemon not ready: ${JSON.stringify(status)}`)

// 4) provider catalog 就绪：等 Paseo 把 agents.providers 刷新进来（最多 180s）
//    这一步比 TCP 探活更重要 —— 截图前必须能选到 agent。
```

> **为什么不用 `daemon run --foreground`**：`start` 自带就绪等待并把 `listen/pid/logPath` 结构化返回（`packages/cli/src/commands/daemon/start.ts`），CI 里更好判；只有需要 job 期间持续 `tail` 日志时才用 `run`，并自己解析 `Listening on <listen> (PID <pid>)`。

### 5.5 健康检查判据（全绿才进截图）

| # | 检查 | 命令 | 失败含义 |
| --- | --- | --- | --- |
| H1 | DSH HTTP 200 | `curl -fsS -o /dev/null -w '%{http_code}' "$DSH_URL"` | web 没起来 / token 失效 |
| H2 | DSH 注入了 boot | `curl -sS "$DSH_URL" \| grep -q __DSH_BOOT__` | 起的是错的静态目录 |
| H3 | 插件出现在 profile | `node -e "…profiles/web/package.json…"` | 安装失败但 exit 0 |
| H4 | DSH 日志无插件加载错误 | `! grep -Ei 'all-agents-in-dsh.*(error\|failed\|Cannot find)' "$AAID_LOG_DIR/dsh.log"` | host/client 入口坏了 |
| H5 | Paseo pid 活着 | `paseo daemon status --json` 的 `pid` + `kill -0` | daemon 崩了 |
| H6 | Paseo listen 匹配 | status 的 `listen === 127.0.0.1:6867` | 端口配置没生效 |
| H7 | agents.providers 已生效 | `paseo daemon config get agents.providers --home "$PASEO_HOME"`（敏感值脱敏） | 配置写错/没 reload |
| H8 | 网关探活 | `scripts/ci/gateway-probe.mjs`（`GET /v1/models` + 一条 1-token chat） | key/额度/网络 |

### 5.6 端口与进程清理（`teardown.mjs`）

```js
// 幂等、可重复、失败不抛：cleanup 步骤本身挂掉会让「失败原因」被掩盖。
export async function teardown({ dshHome, paseoHome, listen }) {
  // 1) 先礼后兵：paseo 有 graceful shutdown RPC
  run('paseo', ['daemon', 'stop', '--home', paseoHome, '--timeout', '15'])
  run('paseo', ['daemon', 'stop', '--home', paseoHome, '--force'])        // 兜底
  // 2) dsh：按 dsh.json 的 pid 杀进程组
  if (exists(dshJson)) { try { process.kill(-pid, 'SIGTERM'); await sleep(3000); process.kill(-pid, 'SIGKILL') } catch {} }
  // 3) 兜底：按命令行匹配（只匹配本次 home，绝不 wide-open pkill）
  run('pkill', ['-f', `dsh.*--profile web`])                              // 仅在本次 runner，可接受
  // 4) 端口：占用就报（不要 -9 别人的进程）
  if (portInUse(6867)) warn('6867 still in use after teardown')
}
```

### 5.7 本节待实测确认（实现时先逐条打勾）

| # | 不确定点 | 验证方法 |
| --- | --- | --- |
| V1 | DSH `--profile web` 与 `dsh web` 两个形态是否都吃 `--no-open/--host/--port` | `dsh web --help`；先例用的是 `dsh --profile web …` |
| V2 | `dsh plugin add` 是否接受 `.tgz`（而不只是目录） | 一次性 home 里 `dsh plugin add ./x.tgz` |
| V3 | `CLAUDE_CONFIG_DIR` 是否被 claude code 2.1.x 认 | `CLAUDE_CONFIG_DIR=/tmp/x claude -p hi`，看是否在 /tmp/x 写文件 |
| V4 | `paseo daemon config get` 的 `--json` 输出形状（`{value}`） | 本机跑一次，按实际字段调整断言 |
| V5 | `daemon status --json` 的字段名（`pid`/`listen`/`connectedDaemon`） | 同上，先打印再断言 |
| V6 | 插件如何指向 Paseo daemon（建议支持 `AAID_PASEO_URL` env 覆盖） | 这是**对实现的硬要求**：CI 不该依赖插件设置存储格式 |

---

---

## 6. Paseo daemon 与 `agents.providers` 网关接线

### 6.1 源码事实（只读核对，v0.20.2，坐标为 `ref/paseo/`）

| 事实 | 出处 | 对 CI 的含义 |
| --- | --- | --- |
| `daemon start/run` **已删除** `--port/--listen/--relay/--no-mcp/--web-ui/--hostnames/--foreground` | `packages/cli/src/commands/daemon/local-daemon.ts` `REMOVED_LAUNCH_FLAGS` | CI 里**不能**写 `paseo daemon start --port 6867`，会报 `REMOVED_LAUNCH_OPTION` |
| 端口只能走配置：`paseo daemon config set daemon.listen <value> --home <path>` | `packages/cli/src/commands/daemon/config.ts` | 先写配置再启动；daemon 在跑时 `set` 会自动 reload |
| `start` 是 managed 模式，`--timeout <seconds>`（默认 600）为就绪期限，返回 `pid/listen/logPath` | `packages/cli/src/commands/daemon/start.ts` | 用 `--timeout 180` 让失败在 3 分钟内暴露 |
| `run` 是 foreground/deployment 模式，打印 `Listening on <listen> (PID <pid>)` | 同上 `daemonRunCommand` | 需要 job 内 `tail` 日志时用它，自己解析这行 |
| home：`PASEO_HOME ?? ~/.paseo`；配置文件 `<home>/config.json`；日志 `<home>/daemon.log` | `packages/server/src/server/paseo-home.ts:14-18`、`persisted-config.ts` `CONFIG_FILENAME`、`daemon-instance.ts` `daemonLogPath` | 隔离只需 `export PASEO_HOME=…` |
| 默认 `daemon.listen = "127.0.0.1:6767"` | `persisted-config.ts` `DEFAULT_PERSISTED_CONFIG` | 不覆盖就会和别的租户/上次进程抢 6767 |
| `agents.providers` 用 `ProviderOverridesSchema` 校验：id 必须 `^[a-z][a-z0-9-]*$`；自定义 id + `extends` **必须**带 `label`；`extends` 只能是内置 `claude/codex/copilot/opencode/pi/omp` 或 `acp`；字段 `extends/label/command/env/options/models/additionalModels/shownModels/disallowedTools/paseoTools/enabled/order` | `packages/protocol/src/provider-config.ts` | `aaid-codex` 合法；只写 `env` 不写 `label` 会被 schema 拒 |
| `agents.catalogRefreshTimeoutMs` 是真实配置项 | `packages/server/src/server/daemon-config-store.ts:326` | 抬高到 180000，慢网关也能把 agent 列表刷出来 |
| `daemon status --json` 给 `pid/listen/…`；`daemon stop` 支持 `--timeout/--force/--keep-terminals` | `packages/cli/src/commands/daemon/{status,stop}.ts` | 健康检查与兜底清理都用它 |

### 6.2 配置写入策略（顺序与手法）

**顺序：先写文件 → 再启 daemon**。运行中改 `agents.providers` 虽然 `config set` 会触发 reload，但 provider 注册发生在启动期，reload 不一定补注册；CI 只求确定性。

**手法：直接深合并 `<home>/config.json`，不要用 `config set` 塞大 JSON**（引号/转义双重解析必翻车；`config set` 会先 `JSON.parse(value)` 失败后按字符串处理）。

```js
// scripts/ci/prepare-home.mjs（节选）
const configPath = join(paseoHome, 'config.json')
const base = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : { version: 1 }
const next = {
  ...base,
  version: 1,
  daemon: { ...base.daemon, listen: '127.0.0.1:6867' },
  agents: {
    ...base.agents,
    catalogRefreshTimeoutMs: 180_000,
    providers: {
      ...base.agents?.providers,
      'aaid-codex':    { extends: 'codex',    label: 'Codex (AAID)',    env: openaiEnv(apiKey),    models: [modelEntry] },
      'aaid-claude':   { extends: 'claude',   label: 'Claude (AAID)',   env: anthropicEnv(apiKey), models: [modelEntry], disallowedTools: ['WebSearch'] },
      'aaid-opencode': { extends: 'opencode', label: 'OpenCode (AAID)', env: opencodeEnv(apiKey),  models: [modelEntry] },
    },
  },
}
writeFileSync(configPath, JSON.stringify(next, null, 2), { mode: 0o600 })   // 含 key，权限收紧
```

**验证**（daemon 起来后，`config get` 自带 redact，可安全进日志）：

```bash
paseo daemon config get agents.providers --home "$PASEO_HOME"   # key 显示为 [redacted]
paseo daemon config get agents.catalogRefreshTimeoutMs --home "$PASEO_HOME"
```

### 6.3 `config.json` 形状（三个 A 级 agent）

```jsonc
{
  "version": 1,
  "daemon": { "listen": "127.0.0.1:6867" },
  "agents": {
    "catalogRefreshTimeoutMs": 180000,
    "providers": {
      "aaid-codex": {
        "extends": "codex",
        "label": "Codex (AAID)",
        "env": {
          "OPENAI_BASE_URL": "https://ai.cgxyserver.xyz/v1",
          "OPENAI_API_KEY": "<secrets.AAID_LLM_API_KEY>"
        },
        // 自定义端点不会自动发现模型：必须显式列（vendor-cli-matrix §4.1）
        "models": [{ "id": "DeepSeek-V4.1-Flash", "label": "DeepSeek-V4.1-Flash", "isDefault": true }]
      },
      "aaid-claude": {
        "extends": "claude",
        "label": "Claude (AAID)",
        "env": {
          "ANTHROPIC_BASE_URL": "https://ai.cgxyserver.xyz",
          "ANTHROPIC_AUTH_TOKEN": "<secrets.AAID_LLM_API_KEY>",
          "ANTHROPIC_MODEL": "DeepSeek-V4.1-Flash"
        },
        "disallowedTools": ["WebSearch"],
        "models": [{ "id": "DeepSeek-V4.1-Flash", "label": "DeepSeek-V4.1-Flash", "isDefault": true }]
      },
      "aaid-opencode": {
        "extends": "opencode",
        "label": "OpenCode (AAID)",
        "env": { "OPENCODE_..." : "<占位：见 vendor-cli-matrix §3.3>" },
        "models": [{ "id": "DeepSeek-V4.1-Flash", "label": "DeepSeek-V4.1-Flash", "isDefault": true }]
      }
    }
  }
}
```

> **`<secrets.AAID_LLM_API_KEY>` 只是本文的占位写法**。落地时由 `prepare-home.mjs` 从 process env 读取注入，**任何情况下不写进仓库文件**；脚本自身也不打印它。

### 6.4 vendor CLI 的落盘配置（骨架，细节以 `research/vendor-cli-matrix.md` 为准）

| agent | 写哪 | 骨架 | 研究出处 |
| --- | --- | --- | --- |
| codex | `$CODEX_HOME/config.toml`（仅在不用 `extends` 自动注入时） | `model_provider = "aaid"`；`[model_providers.aaid]`：`base_url`、`wire_api = "responses"`、`env_key = "OPENAI_API_KEY"`、`requires_openai_auth = false`；`[projects."<workspace>"]` 信任字段待确认 | §3.1（含 0.152+ planning opt-in） |
| claude | `$CLAUDE_CONFIG_DIR/settings.json` 的 `env` 块，或直接进程 env | `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL`；`CLAUDE_CODE_ENABLE_TODO_TOOLS=1`（TodoWrite/Task 工具需要） | §3.2 |
| opencode | `$XDG_CONFIG_HOME/opencode/opencode.json` | `provider.<id> = { npm: "@ai-sdk/openai-compatible", options: { baseURL, apiKey }, models: { "<model>": {} } }` + 顶层 `model: "<id>/<DeepSeek-V4.1-Flash>"` | §3.3（v1 vs v2 schema 未验证） |

**为什么 codex/claude 仍要落盘**：`agents.providers.env` 只覆盖"进程环境变量"这一层；CLI 自己还有 `~/.codex/config.toml` 与 `settings.json` 里更高优先级的配置（vendor-cli-matrix §4.1 已指出"两者都写时手写文件优先"）。CI 要么两处都不写（纯靠 env），要么两处一致；**不允许只写一半**，否则本地复现和 CI 行为分叉。

### 6.5 密钥纪律（这一节是安全边界）

1. **Paseo 配置不支持 env 展开**（`ProviderOverrideSchema.env` 是 `record(string,string)`，值是字面量）→ key 必然以明文存在于 `<PASEO_HOME>/config.json`。因此：
   - 文件 `mode 0o600`；
   - **artifact 白名单**：只上传 `docs/acceptance/images`、`$AAID_ARTIFACTS/{summary.json,coverage/,dsh.json,paseo.json}`，**绝不** `upload-artifact` 整个 `$RUNNER_TEMP/aaid`；
   - `teardown.mjs` 结束后 `rm -rf "$PASEO_HOME/config.json"`（runner 是一次性的，但要防 artifact 打包时误收）；
   - `paseo daemon config get` 的输出自带 redact（`config.ts` 的 `redact()` 正则覆盖 `password|api_key|token|secret|authorization`），可以进日志。
2. `echo "::add-mask::$AAID_LLM_API_KEY"` 在任何可能间接打印 key 的步骤之前执行（`npm i -g` 的日志、CLI 报错都可能带 env）。
3. `dsh.json` 里只存 `safeUrl`（token 替换为 `***`）；**真实 URL 只存在于 job 内存**，靠 `GITHUB_ENV` 传（`GITHUB_ENV` 文件同样在 `$RUNNER_TEMP`，不会被上传）。
4. 网关 base URL 与模型名**不是**秘密，可以出现在文档与日志里；key 不是。

### 6.6 插件 ↔ daemon 接线（对实现的硬要求）

插件的 agent 列表来自 Paseo daemon。CI 不该去猜插件的设置存储格式，因此要求实现支持**环境变量覆盖**：

```bash
AAID_PASEO_URL=http://127.0.0.1:6867
AAID_PASEO_TOKEN=          # 本地 loopback 不需要；若需要，从 $PASEO_HOME 的凭据文件读，别回显
```

`prepare-home.mjs` 的职责清单（单一入口，便于本地复现）：

| 输入 | 动作 | 断言 |
| --- | --- | --- |
| `--paseo-home` | 写 `config.json`（listen + providers + catalogRefreshTimeoutMs） | JSON 可解析、mode 0600 |
| `--dsh-home` | 材质化 `profiles/web`（`dsh --dump-config`），必要时写入插件设置 | profile 目录存在 |
| `--gateway/--model` | 渲染三份 vendor 配置（codex/claude/opencode） | 每个文件存在且含 base URL；**不打印 key** |
| `--agents` | 收窄要配/要跑的 agent 列表 | 未知 agent 名直接失败（拼写错误要早暴露） |
| 全部 | 输出 `prepared.json`（脱敏摘要） | 供健康检查与 artifact 使用 |

---

---

## 7. 多 agent 截图矩阵

### 7.1 能力条目（与 `docs/ACCEPTANCE.md` 锚点一一对应）

**命名规则**：`<capability-id>--<agent>.png`；页面级（与具体 agent 无关）用 `--all`。capability-id 用点分小写，与文档锚点完全一致。

| capability-id | 覆盖什么 | 每 agent？ | 断言（不只看图） |
| --- | --- | --- | --- |
| `agent.select` | 设置页启用 → 新会话里选到该 agent | ✅ | 选中项文本含 agent label；`[data-aad-agent="<id>"][data-aad-selected="true"]` |
| `agent.stream` | 流式回复 | ✅ | 回复文本含 `AAID_STREAM_OK`；出现过 `data-aad-state="streaming"` 再到 `idle` |
| `agent.tools` | 工具卡 / 计划卡 | ✅ | 时间线出现工具卡：`[data-aad-tool-call]` 且 `data-tool="update_plan|TodoWrite|todowrite"`；文本含 `AAID_TOOL_OK` |
| `agent.permission` | 权限/审批卡（待批准态） | ✅ | 审批卡可见：`[data-aad-approval]` + 允许/拒绝按钮；**不点通过**（截图定格在"待决定"） |
| `agent.error` | 错误态（daemon 掉线） | ✅ | 错误卡：`[data-aad-error]`，文本含连接错误关键词；composer 恢复可输入 |
| `agent.interrupt` | 中断 | ✅ | 点停止后 `data-aad-state="idle"`；部分内容保留；出现"已中断/stopped"标记 |
| `settings.enable-agent` | 设置 → 插件 → agent 列表（三行 + 启用开关 + 版本） | ❌（一次） | 三个 agent label 同时可见；插件版本 = `package.json` |
| `session.header-agent` | 会话头 agent 标识 | ❌（用 codex 代表） | 头部 badge 文本 = agent label |
| `composer.agent-model` | composer 的 agent / 模型选择器（展开态） | ❌（用 codex 代表） | 下拉含 agent 与 `DeepSeek-V4.1-Flash` |
| `sidebar.agent-badge` | 侧栏会话行 agent 标识 | ❌（一次） | 会话行出现 agent badge |
| `install.card` | 插件安装卡片/详情页 | ❌（可选） | 卡片标题 = 插件名；版本一致 |

**agent 列表以 `acceptance/matrix.json` 为唯一事实源**（见 §7.3）。`codex/claude/opencode` 之外的 agent（pi/omp/copilot/cursor/antigravity/muse）按 vendor-cli-matrix 的分级只做**可用性探测**，不产生聊天截图：

```yaml
# 可选、非默认：只生成一张「provider 列表 + 不可用原因」的页面截图
- capability: provider.availability--all
  agents: [pi, omp, copilot, cursor, antigravity, muse]
  expectation: 列表渲染、状态为 uninstalled/unauthorized，UI 不崩溃
```

**可直接贴进 `docs/ACCEPTANCE.md` 的锚点清单**（覆盖率脚本按它校验，顺序建议与用户旅程一致）：

```md
<!-- capability: agent.select -->
<!-- capability: agent.stream -->
<!-- capability: agent.tools -->
<!-- capability: agent.permission -->
<!-- capability: agent.error -->
<!-- capability: agent.interrupt -->
<!-- capability: settings.enable-agent -->
<!-- capability: session.header-agent -->
<!-- capability: composer.agent-model -->
<!-- capability: sidebar.agent-badge -->
<!-- capability: install.card -->
```

### 7.2 每个 agent 的 6 张图：动作与断言细节

| 步骤 | 输入 / 动作 | 等待 | 截图时机 | 备注 |
| --- | --- | --- | --- | --- |
| select | 新会话 → composer 选 agent → 选模型 | agent badge 出现在会话头 | 选完（配置面板收起后） | 先把会话建在固定 workspace（见下） |
| stream | `Reply with exactly: AAID_STREAM_OK. Do not use tools.` | `state=idle` + 文本稳定 | 回复完成后 | 断言不只是"有文字"，要有标记串 |
| tools | `Record a 3-step plan with your plan/tool tool, then reply AAID_TOOL_OK.` | 工具卡出现且 `data-state="done"` | 卡片完成态 | 工具名按 agent 不同（见 vendor-cli-matrix §4.4） |
| permission | 在 `ask` 权限档下让 agent 写文件：`Create the file notes.txt with one line.` | 审批卡出现 | **待批准**（不点） | 之后在 teardown 前点"拒绝"，避免残留 turn |
| error | 起一个指向死端口的 agent（`AAID_FAULT=daemon-down`），或 `paseo daemon stop --force` 后发消息 | 错误卡出现 | 错误卡稳定后 | 恢复 daemon 再继续后面的步骤 |
| interrupt | `Count from 1 to 500, one number per line, slowly.` | 出现 2 行以上流式文本 | 点停止后 1.5s | 断言保留部分内容 |

**固定 workspace**：每个 agent 的会话都建在 `$RUNNER_TEMP/aaid/workspace`（一个只有 `README.md` 的小目录），避免模型/工具看到 runner 上的插件源码而产生不可控行为（尤其 permission 步骤要写文件）。

### 7.3 `acceptance/matrix.json`

```jsonc
{
  "agents": [
    { "id": "codex",    "provider": "aaid-codex",    "label": "Codex (AAID)",    "planTool": "update_plan" },
    { "id": "claude",   "provider": "aaid-claude",   "label": "Claude (AAID)",   "planTool": "TodoWrite" },
    { "id": "opencode", "provider": "aaid-opencode", "label": "OpenCode (AAID)", "planTool": "todowrite" }
  ],
  "agentCapabilities": ["agent.select", "agent.stream", "agent.tools", "agent.permission", "agent.error", "agent.interrupt"],
  "pageCapabilities": ["settings.enable-agent", "session.header-agent", "composer.agent-model", "sidebar.agent-badge"],
  "required": { "agents": ["codex", "claude"], "pageCapabilities": ["settings.enable-agent", "composer.agent-model"] },
  "staleAfterDays": 30,
  "viewport": { "width": 1440, "height": 900, "deviceScaleFactor": 2 }
}
```

`required` 是覆盖率脚本的严格集：**codex + claude 必须有**（A 级、已验证可接网关），opencode 先"有则更好"，等 §6.4 的 opencode v1/v2 选型落定再转 required。

### 7.4 目录与元数据

```
docs/acceptance/
├── images/
│   ├── agent.stream--codex.png
│   ├── agent.stream--claude.png
│   ├── agent.stream--opencode.png
│   ├── ...                       # 6 × agents + 4 page-level
│   ├── index.json                # 机器可读清单（见 §8.8）
│   └── .meta/
│       ├── agent.stream--codex.json
│       └── ...
└── README.md                     # 人工看图入口：渲染 index.json 的表格
```

`.meta/<shot>.json` 是"防过期"的核心：

```json
{
  "capability": "agent.stream",
  "agent": "codex",
  "file": "agent.stream--codex.png",
  "runId": 12345678901,
  "runAttempt": 1,
  "headSha": "0123456789abcdef0123456789abcdef01234567",
  "workflow": "acceptance.yml",
  "capturedAt": "2026-12-08T13:40:12.345Z",
  "versions": { "dsh": "0.2.2-rc.5", "paseo": "0.20.2", "plugin": "0.1.0", "codex": "0.174.0" },
  "gateway": { "base": "https://ai.cgxyserver.xyz", "model": "DeepSeek-V4.1-Flash" },
  "viewport": { "width": 1440, "height": 900, "dpr": 2 },
  "selectors": { "root": "[data-aad-slot=\"conversation\"]", "assert": "[data-aad-state=\"idle\"]" },
  "assertions": [{ "kind": "text", "value": "AAID_STREAM_OK", "ok": true }],
  "skipped": null
}
```

跳过/失败也是条目（`"skipped": { "reason": "missing-secret" }`、`"error": "TimeoutError @ agent.tools"`），这样覆盖率脚本能区分"没跑"和"跑了但没图"。

---

---

## 8. Playwright 实现：选择器、等待稳定、命名、视口

### 8.1 代码组织

```
tests/acceptance/
├── run.mjs            # 驱动：读 matrix → 起浏览器 → 逐 agent 逐能力 → 写 meta/index/summary
├── browser.mjs        # launch / context / screenshot / 失败现场
├── selectors.mjs      # 唯一的选择器表（禁止在 shot 里内联选择器）
├── settle.mjs         # 等待稳定（idle 信号 + DOM 签名 + 文本稳定）
├── shots/
│   ├── agent.mjs      # agent.select / stream / tools / permission / error / interrupt
│   └── pages.mjs      # settings.enable-agent / session.header-agent / composer.agent-model / sidebar.agent-badge
└── support/
    ├── onboarding.mjs # 首启弹窗（继续/稍后配置）清理
    ├── prompts.mjs    # 各能力的最小 prompt
    └── meta.mjs       # .meta / index.json
```

### 8.2 选择器策略（从稳到脆，按优先级）

| 优先级 | 形态 | 例 | 稳定性 |
| --- | --- | --- | --- |
| P0 | **本插件自己的 `data-aad-*` 钩子** | `[data-aad-slot="composer-agent"]`、`[data-aad-agent="codex"]`、`[data-aad-state="idle"]` | 我们控制，跨版本稳定；**这是必须实现的 DOM 契约** |
| P1 | DSH 的 `data-slot`（渲染器把 `slotKey` 直接写成 `data-slot`，见下表） | `[data-slot="conversation.session.header"]`、`[data-slot="conversation.composer"]` | 语义化、官方注册键，覆盖面广 |
| P2 | 设置弹窗根 + 原生 role | `[data-shortcut-modal="settings"]`（参考实现 `dsh-better-remote` 用它定位设置弹窗）、`[role="dialog"]`、`getByRole('button', { name })` | 较好 |
| P3 | 中文可访问名 / 文本 | `新会话`、`设置`、`继续`、`稍后配置`、agent label | 会随文案变；**集中放在 `selectors.mjs` 的 LABELS 里**，一处改全改 |
| ❌ | 哈希 class（`EvIC1a_column`）、`nth-child` 深链、坐标 | — | 构建一变就碎；**code review 直接拒** |

**P1 已核实的 slot 注册键**（`@deepseek-ai/dsh@0.2.2-rc.5`，`grep` 自 `dsh-client-ui-*/lib/client.js` 的 slot 定义对象；渲染器 `dsh-client-ui-renderer` 用 `"data-slot": slotKey` 输出）：

| 用途 | slot 键 | 截图/断言用在哪 |
| --- | --- | --- |
| 会话容器 | `main.conversation`、`conversation.view`、`conversation.session` | 作用域根、等待首屏 |
| 消息流 | `conversation.chat.flow`、`conversation.chat.node`、`conversation.chat.reasoning.body`、`conversation.chat.turnTail` | `agent.stream` 断言最后一条消息、定位工具卡 |
| 会话头 | `conversation.session.header`、`.actions`、`.corner`、`.utilities`、`.lineage`、`conversation.header`、`conversation.header.leading` | `session.header-agent` 截图；插件的 agent 徽标应挂在 `.actions` 或 `.corner` |
| composer | `conversation.composer`、`.bar`、`.dock`、`conversation.input.left`、`.right`、`.dock`、`.activity` | `composer.agent-model` 截图；插件选择器挂在 `.left`/`.right` |
| 模型/权限/计划 | `conversation.input.model`、`conversation.input.model.label`、`conversation.input.model.options`、`conversation.input.permission`、`conversation.input.plan` | 断言模型 = `DeepSeek-V4.1-Flash`；权限档；计划卡 |
| 审批 | `conversation.approval.detail` | `agent.permission` 断言待批准态 |
| 设置 | `settings.section`、`settings.plugins.tab`、`settings.general.item`、`settings.header`、`settings.trigger`、`settings.close`、`settings.action` | `settings.enable-agent` 截图（插件 tab + 本插件的设置项） |
| 侧栏 | `sidebar.session.action`、`sidebar.session.row.hover`、`sidebar.settings`、`sidebar.brand.mark` | `sidebar.agent-badge` 截图；插件徽标挂在 session 行 |
| 引导/弹窗 | `settings.onboarding`、`settings.launcher` | onboarding 清理的判据 |

> **注意**：`data-slot` 是运行时从注册键渲染的，插件可注册自己的 slot（例如把 agent 选择器挂进 `conversation.input.right`）；一旦挂进去，**定位它时用 P0 的 `data-aad-*`，不要依赖父 slot 的 DOM 结构**——父组件随时可能加一层 wrapper。

**必须由插件提供的 `data-aad-*` 契约**（写进插件侧验收标准）：

| 钩子 | 位置 | 用途 |
| --- | --- | --- |
| `data-aad-root` | 插件注入的任何视图根节点 | 作用域限定，避免与核心 UI 撞名字 |
| `data-aad-slot="agent-list \| agent-row \| composer-agent \| session-header-agent \| conversation \| message \| tool-call \| approval \| error \| interrupt"` | 对应部件 | 部件定位 |
| `data-aad-agent="<agent-id>"` | 选中态/消息/徽标 | 多 agent 同屏时区分 |
| `data-aad-selected="true"` | 当前选中的 agent | `agent.select` 断言 |
| `data-aad-state="idle \| streaming \| waiting-approval \| error"` | 会话/消息区根节点 | **等待稳定的主信号** |
| `data-aad-tool="<name>"` + `data-aad-tool-state="pending\|running\|done\|failed"` | 工具卡 | `agent.tools` 断言 |
| `data-aad-approval` + `data-aad-approval-state` | 审批卡 | `agent.permission` 断言 |
| `data-aad-error` + `data-aad-error-code` | 错误卡 | `agent.error` 断言 |
| `data-aad-version="<plugin-version>"` | 设置页根 | `settings.enable-agent` 断言版本 |

```js
// tests/acceptance/selectors.mjs
export const S = {
  appRoot:        '[data-slot="main.conversation"]',
  conversation:   '[data-slot="conversation.view"]',
  flow:           '[data-slot="conversation.chat.flow"]',
  node:           '[data-slot="conversation.chat.node"]',
  settingsModal:  '[data-shortcut-modal="settings"]',
  settingsItem:   '[data-slot="settings.general.item"]',

  aadRoot:        '[data-aad-root]',
  aadComposer:    '[data-aad-slot="composer-agent"]',
  aadAgentRow:    (id) => `[data-aad-slot="agent-row"][data-aad-agent="${id}"]`,
  aadHeader:      '[data-aad-slot="session-header-agent"]',
  aadState:       (s) => `[data-aad-slot="conversation"][data-aad-state="${s}"]`,
  aadTool:        '[data-aad-slot="tool-call"]',
  aadApproval:    '[data-aad-slot="approval"]',
  aadError:       '[data-aad-slot="error"]',
  aadInterrupt:   '[data-aad-slot="interrupt"]',
}

export const LABELS = {
  newSession: '新会话',
  settings: '设置',
  continue: /^(继续|Continue)$/,
  later: /^(稍后配置|Configure later|Skip)$/,
  send: /^(发送|Send)$/,
  stop: /^(停止|Stop)$/,
  approve: /^(允许|Approve|Allow)$/,
  deny: /^(拒绝|Deny|Reject)$/,
}
```

### 8.3 等待稳定：三层信号，禁止 `waitForTimeout` 作为唯一手段

```js
// tests/acceptance/settle.mjs
// 1) 强信号：插件自己的 idle 状态（首选）
// 2) 弱信号：DOM 签名在 N 毫秒内不再变化（兜底，用于核心 UI 自己渲染的部件）
// 3) 兜底：networkidle —— 只在首屏用一次，流式期间绝不能等它
export async function waitIdle(page, { timeout = 180_000 } = {}) {
  await page.locator(`${S.aadState('idle')}, ${S.aadState('error')}`).first()
    .waitFor({ state: 'visible', timeout })
}

export async function waitDomStable(page, { quietMs = 800, timeout = 30_000 } = {}) {
  const start = Date.now()
  await page.evaluate(() => {
    window.__aaid = { mut: performance.now(), observer: new MutationObserver(() => { window.__aaid.mut = performance.now() }) }
    window.__aaid.observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  let prev = { text: -1, nodes: -1 }
  while (Date.now() - start < timeout) {
    const sig = await page.evaluate(() => ({
      now: performance.now(),                 // 与 MutationObserver 用同一个时钟，避免混用 Date.now
      mut: window.__aaid.mut,
      text: document.body.innerText.length,
      nodes: document.querySelectorAll('*').length,
    }))
    const quiet = sig.now - sig.mut > quietMs
    const same = sig.text === prev.text && sig.nodes === prev.nodes && quiet
    if (same) return
    prev = sig
    await page.waitForTimeout(200)
  }
  throw new Error('DOM never stabilized')
}
```

要点：

1. **流式期间不要 `waitForLoadState('networkidle')`**：SSE 长连接永远不会 idle，会白等到超时。
2. 首屏：`waitUntil: 'domcontentloaded'` → `waitForSelector(S.appRoot)` → `document.fonts.ready` → 清弹窗（见 8.4）→ 再 `waitDomStable`。
3. 每一步截图前都 `waitIdle` + `waitDomStable`，两个都过才按快门；**只等其中一个会在慢网关上截到"半句话"**。
4. 所有等待的超时统一从 `matrix.json` / `--timeout` 传入，默认 180s（单 turn 硬超时由 `run.mjs` 的 `withTimeout` 包裹整个 turn）。

### 8.4 浏览器、视口、locale、DPR

```js
// tests/acceptance/browser.mjs
const browser = await chromium.launch({ args: ['--font-render-hinting=none'] })   // 文本度量稳定
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,                 // retina 级截图，文档里不糊
  locale: 'zh-CN',                      // 固定 UI 文案，避免 P3 文本选择器漂移
  timezoneId: 'Asia/Shanghai',          // 时间戳格式稳定（TZ 也已在 workflow env 里固定）
  colorScheme: 'light',                 // 不跟随 runner 的 dark
  reducedMotion: 'reduce',              // 减少无限动画
  serviceWorkers: 'block',
  hasTouch: false,
})
```

| 项 | 值 | 理由 |
| --- | --- | --- |
| 视口（agent 能力） | 1440×900 | 与终端用户的常见桌面宽一致，一屏能同时看到会话头/消息/工具卡 |
| 视口（页面级） | 1440×1200 | 设置页/下拉展开后更高，避免裁掉 |
| DPR | 2 | README/文档用图清晰；体积可接受（PNG ~200–500KB） |
| 截图方式 | `page.screenshot({ animations: 'disabled', caret: 'hide' })` | 取消无限动画、隐藏光标闪烁；比注入 CSS 更可靠 |
| 裁剪 | `clip` 到关键容器底部（参考实现 `dsh-better-remote/scripts/ci/screenshot.mjs` 的 `clip` 做法），或 `fullPage: false` | 避免图里 1000px 空白 |
| 主题 | 固定 `light`（页面级可加一张 dark，但**不做 diff 门**） | 主题不是本插件的验收点 |
| 时间戳 | **不冻结**，保留真实时间 | 时间戳本身是"图是这次跑出来的"证据；只固定时区/格式 |

> 如果某张图必须消除随机性（例如下拉里出现"最近使用"排序），用 `page.addStyleTag` 只隐藏**该元素**并保持布局（`visibility: hidden`），不要 `display: none`——布局变化会让相邻元素跳动，反而制造 diff 噪音。

### 8.5 首启弹窗与 onboarding

```js
// support/onboarding.mjs —— 与 dsh-better-remote / dsh-ntr 的两次先例同构
export async function dismissOnboarding(page, { timeoutMs = 25_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const cta = page.locator(`${S.settingsModal} button, [role="dialog"] button`).filter({ hasText: LABELS.continue }).first()
    if (await cta.isVisible().catch(() => false)) { await cta.click({ force: true }).catch(() => {}); continue }
    const later = page.getByText(LABELS.later).first()
    if (await later.isVisible().catch(() => false)) { await later.click({ force: true }).catch(() => {}); continue }
    const close = page.locator('[role="dialog"] button[aria-label="关闭"], [role="dialog"] button[aria-label="Close"]').first()
    if (await close.isVisible().catch(() => false)) { await close.click({ force: true }).catch(() => {}); continue }
    if (await page.locator(S.appRoot).isVisible().catch(() => false)) return
    await page.waitForTimeout(300)
  }
  throw new Error('onboarding never cleared')
}
```

**为什么必须清弹窗**：DSH 首次启动会有预览提示/API key 步骤；这些弹窗会盖住设置入口与 composer，导致前几张图全是"半透明遮罩"。参考实现里这段逻辑是踩坑产物，直接复用思路。

### 8.6 截图与失败现场

```js
// browser.mjs
export async function shot(page, { file, clip }) {
  await page.screenshot({
    path: file,
    animations: 'disabled',
    caret: 'hide',
    fullPage: false,
    ...(clip ? { clip } : {}),
  })
}

export async function onFailure(page, { dir, capability, agent, error }) {
  mkdirSync(dir, { recursive: true })
  const tag = `${capability}--${agent}`
  await page.screenshot({ path: join(dir, `fail-${tag}.png`), animations: 'disabled', caret: 'hide' })
    .catch(() => {})
  writeFileSync(join(dir, `fail-${tag}.html`), await page.content().catch(() => ''))
  writeFileSync(join(dir, `fail-${tag}.json`), JSON.stringify({
    error: String(error?.stack ?? error), url: redactToken(page.url()),
    console: page.__console ?? [], collectedAt: new Date().toISOString(),
  }, null, 2))
}
```

- `page.on('console')` / `page.on('pageerror')` 全部收集到 `page.__console`，失败时落盘（浏览器 console 是插件 client 入口报错的第一现场）。
- trace 只在 `--trace` 开关下开（`context.tracing.start({ screenshots: true, snapshots: true })`），因为 `trace.zip` 动辄几十 MB，按需保留。

### 8.7 命名、DPR 与清单

- 文件：`docs/acceptance/images/<capability-id>--<agent>.png`；页面级 `<capability-id>--all.png`。
- 元数据：`docs/acceptance/images/.meta/<同名>.json`（§7.4）。
- 清单：`docs/acceptance/images/index.json`，由 `run.mjs` 在**全部跑完后**一次写出（中途失败也写，含 `skipped`/`error` 条目）。
- 每次运行先 `rm -rf` 本次要写的图（只删本次能力 × agent 组合），避免旧图冒充新图；`run.mjs` **不**删历史图（历史图由 git 管理，覆盖率脚本判断过期）。

```js
// support/meta.mjs（写 index.json 的骨架）
const index = { generatedAt: new Date().toISOString(), runId, headSha, versions, gateway, shots: [] }
for (const entry of results) index.shots.push({ ...entry, file: relative(imagesDir, entry.path) })
index.summary = {
  total: results.length,
  ok: results.filter((r) => r.ok && !r.skipped).length,
  skipped: results.filter((r) => r.skipped).length,
  failed: results.filter((r) => r.error).length,
}
writeFileSync(join(imagesDir, 'index.json'), JSON.stringify(index, null, 2))
```

### 8.8 `run.mjs` 主流程（伪代码）

```js
// 一次进程内尽力而为：单 agent 失败不拖垮其它 agent；单个能力失败不拖垮同 agent 后续能力。
const { agents, capabilities } = loadMatrix('acceptance/matrix.json', args)
const browser = await launch()
try {
  for (const agent of agents) {
    const ctx = await newContext(browser, agent)       // 每个 agent 一个干净 context（cookie/存储隔离）
    const page = await ctx.newPage()
    bindConsoleCollector(page)
    try {
      await page.goto(dshUrl, { waitUntil: 'domcontentloaded' })
      await dismissOnboarding(page)
      await selectAgent(page, agent)                   // 失败 → 该 agent 全部标 skipped + reason
      for (const cap of capabilitiesFor(agent)) {
        try {
          const clip = await CAPS[cap](page, agent)    // 断言 + 截图，返回裁剪区域
          await shot(page, { file: fileFor(cap, agent.id), clip })
          record({ cap, agent: agent.id, ok: true })
        } catch (error) {
          await onFailure(page, { dir: failureDir, capability: cap, agent: agent.id, error })
          record({ cap, agent: agent.id, error: String(error) })
          if (cap === 'agent.select') break           // 选不中就没法继续
        }
      }
    } finally { await ctx.close() }
  }
} finally { await browser.close(); writeIndex() }
```

---

---

## 9. 稳定性、限流、降级

### 9.1 失败模式总表

| # | 失败模式 | 症状 | 缓解（设计内） | 检测/暴露 |
| --- | --- | --- | --- | --- |
| F1 | 网关限流 | `rate_limit_error`、429、turn 卡住后报错 | 单 job、agent 串行、全局 `concurrency: acceptance-gateway`；指数退避 + jitter；单 turn 180s 硬超时 | `gateway-probe.mjs` 前置；错误卡截图；summary 标 `rate_limited` |
| F2 | 网关鉴权失败 | 401/403 | **不重试**（重试只会继续占并发）；直接 fail fast 并在 summary 标 `auth` | probe 阶段就暴露，省 40 分钟 |
| F3 | 网关语义不兼容（`/v1/responses`、`/v1/messages` 流式/tool_use） | codex/claude 连上但无输出、无工具卡 | 降级到本地 chat 翻译桥（`ref/dsh-ntr/tests/e2e/api-bridge.mjs` 已实测）；`AAID_GATEWAY_MODE=bridge` 一个开关切换 | `agent.stream` 断言失败 + 日志里的 SSE 解析错误 |
| F4 | Paseo 端口冲突 | `daemon start` 报 listen 占用 | 6867 固定 + 启动前 `ss -ltn` 预检；被占则 fail fast（CI 里只可能是自身残留，值得人看一眼） | gate/预检 step |
| F5 | daemon / dsh 残留 | 第二次 run 复用上次的 daemon，截图内容对不上 | 启动前 `teardown`；`paseo daemon stop --force`；`DSH_HOME`/`PASEO_HOME` 隔离 + 每次 run 全新 `$RUNNER_TEMP` | teardown 前后 `ps`/`ss` 快照进日志 |
| F6 | 插件加载失败 | 页面空白 / 设置页无本插件 | `bundle-smoke` 已在主线拦一次；acceptance 里 H3/H4 断言 + `dsh.log` tail | 失败步骤自动 `tail -300` |
| F7 | Playwright flake | 偶发 `TimeoutError`、截到半透明遮罩 | 三层等待（§8.3）；`expect.poll`/`toPass` 包裹非幂等 UI 步骤；失败现场落盘；**不做整条 workflow 自动重跑** | 失败图 + `fail-*.html` |
| F8 | node-pty 编译失败 | `npm i -g @getpaseo/cli` 报 node-gyp | 钉版本用官方 prebuild；失败时 `sudo apt-get install -y build-essential python3` 后重试一次 | 安装 step 输出 |
| F9 | 磁盘/超时 | runner 卡住、artifact 上传超时 | 只装 chromium（不装 firefox/webkit）；`npm ci --no-audit --no-fund`；55 分钟 timeout 留 5 分钟收尾 | timeout 即失败 |
| F10 | token 泄漏 | 日志/artifact 出现 `?token=` | `::add-mask::` + `redactToken()` + artifact 白名单 | `grep -r 'token=' artifacts/` 作为最后一道自检 step（可选） |

### 9.2 重试与退避（只作用于可重试错误）

```js
// scripts/ci/retry.mjs
// 只对「限流/瞬时网络/5xx」重试；鉴权与 schema 错误重试无意义，且会继续吃并发名额。
const RETRYABLE = new Set(['rate_limit_error', 'rate_limit_exceeded', '429', '500', '502', '503', '504', 'ETIMEDOUT', 'ECONNRESET'])

export async function withRetry(fn, { retries = 4, baseMs = 1000, capMs = 30_000, label = 'op' } = {}) {
  let attempt = 0
  for (;;) {
    try { return await fn() } catch (error) {
      const code = classify(error)                      // 从 error.code / body.type / HTTP status 提取
      if (!RETRYABLE.has(code) || attempt >= retries) throw error
      const delay = Math.min(capMs, baseMs * 2 ** attempt) * (0.7 + Math.random() * 0.6)   // jitter
      console.warn(`[retry] ${label} ${code} in ${Math.round(delay)}ms (attempt ${attempt + 1}/${retries})`)
      await new Promise((r) => setTimeout(r, delay))
      attempt += 1
    }
  }
}
```

**开关**：

| 场景 | retries | 备注 |
| --- | --- | --- |
| 网关探活（1-token chat） | 3，1s 起 | 只判断"现在能不能用" |
| 单个 turn 的发送动作 | 2 | 只重试"发送"，不重试整个能力的截图流程（避免重复截图与半截 DOM） |
| 截图/断言 | 0（用 Playwright 自己的 timeout + `expect.toPass`） | 让 flake 以原样暴露，而不是被重试吞掉 |
| 安装类（npm i -g） | 2 | 网络抖动常见 |

### 9.3 端口、进程与 daemon 纪律

1. **DSH 用 `--port 0`**：随机端口，从日志解析，冲突概率归零；`dsh.json` 里记录 `port` 便于排错。
2. **Paseo 固定 6867**：`daemon.listen` 是配置值，不适合随机（要经 `config set`+重启）；启动前 `ss -ltn "sport = :6867"`，占用即 fail fast 并 dump `ss -ltnp`。
3. **进程组归属**：`dsh` 用 `detached: true` + 杀进程组；`paseo` 用官方 `daemon stop`（有 graceful RPC，`--force` 兜底）。
4. **不 wide-open `pkill`**：`pkill -f 'dsh --profile web'` 只限本次 runner；绝不按 `node` 之类泛化名杀。
5. **`trap` 与 `if: always()` 双保险**：`run.mjs` 内部 `finally` 关浏览器；workflow 的 `teardown` step `if: always()` 兜底；job 被 cancel 时 `if: always()` 仍会执行（会被 cancel 打断的风险由"下一次 run 的前置清理"兜住，见 §5.2 步骤 0）。

### 9.4 时间预算（timeout 的依据）

| 阶段 | 预算 | 说明 |
| --- | --- | --- |
| gate（探活） | ≤ 3 min | 失败要在 3 分钟内结束，不要等人 |
| 依赖/浏览器安装 | 6–8 min | 有 playwright cache 时 ~2 min |
| 实例启动（dsh+paseo+catalog） | 2–4 min | paseo `--timeout 180` 与实际耗时对齐 |
| 每 agent 6 个能力 | 3–6 min/agent | 每个 turn 里模型多是一次短回复；tools/permission 各多一轮 |
| 3 agents 汇总 | 15–25 min | 串行是硬约束，不做并行 |
| coverage + 评论 | ≤ 2 min | 纯文件处理 |
| **job timeout** | **60 min** | 留 20% buffer；超过 60 min 说明有 turn 卡死，宁可失败也不要挂到 runner 上限 |
| **publish job timeout** | 30 min | 含 registry 轮询 90×10s 的最坏情况 |

### 9.5 无 secret / 不可用时的降级路径

| 场景 | gate 输出 | acceptance | coverage | PR 上的呈现 |
| --- | --- | --- | --- | --- |
| 正常 | `enabled=true` | 跑 | 跑，断言"必需集齐全" | 覆盖率评论（✅/❌ + 缺失列表） |
| 缺 `AAID_LLM_API_KEY` | `enabled=false, reason=missing-secret` | **跳过** | 跑，只做"仓库里已有截图"的静态检查，标 `unverified` | 一条 ⚠️ 评论：**未验收** + 怎么触发 |
| 网关探活失败（额度/网络） | `enabled=false, reason=gateway-unhealthy` | 跳过 | 同上 | ⚠️ 评论含探活错误摘要（不含 key） |
| fork PR（无 secret） | 同上 `missing-secret` | 跳过 | 同上 | ⚠️ 评论 + 提示"maintainer 可在合并后 dispatch tag" |
| acceptance 跑到一半失败 | `enabled=true` | 部分图 + 失败现场 | 跑，输出"缺失 + 失败原因"，**不**因为缺失而覆盖失败原因 | ❌ 评论含失败步骤与 artifact 链接 |
| 只跑 `--agents codex` | `enabled=true` | 只跑一个 | 非选中 agent 标 `skipped(not-selected)`，不算缺失 | ✅ 评论注明覆盖范围 |

**硬规则：跳过永远显示为"未验收"，不显示为"通过"。** 覆盖率脚本对 `unverified` 的退出码是 0（不阻塞），但 PR 评论和 Job Summary 必须用 ⚠️/`unverified` 字样。

### 9.6 artifact 保留策略

| artifact | 名称 | 保留 | 触发 | 内容 |
| --- | --- | --- | --- | --- |
| 截图 | `aaid-acceptance-shots-<run_id>` | 30 天 | `if: always()` | `docs/acceptance/images/**`（含 `.meta`、`index.json`） |
| 报告 | `aaid-acceptance-report-<run_id>` | 30 天 | `if: always()` | `summary.json`、`coverage/`、脱敏 `dsh.json`/`paseo.json`、`prepared.json` |
| 日志 | `aaid-acceptance-logs-<run_id>` | 7 天 | `if: always()` | `$AAID_LOG_DIR`（dsh/paseo/browser console/step 日志） |
| 构建 | `aaid-build-<run_id>` | 3 天 | node 24 | `dist/`、`package.json` |
| ci 日志 | `aaid-ci-logs-<run_id>-<job>` | 7 天 | `if: always()` | 同上但无真实实例日志 |

命名三段式 `aaid-<lane>-<kind>-<run_id>[-<suffix>]`：`lane ∈ {ci, acceptance, publish}`、`kind ∈ {build, logs, shots, report, coverage}`。**`name` 全仓唯一**（GitHub artifact 同名会冲突），需要分片时加 `-<suffix>`。

---

## 10. 验收文档对齐：能力锚点覆盖检查 + PR 评论

### 10.1 文档侧的协议（`docs/ACCEPTANCE.md`）

> 现状：仓库里目前只有 `docs/ARCHITECTURE.md`（ADR），**`docs/ACCEPTANCE.md` 尚不存在**。按 §12.1 的 P1 创建它，并把 §7.1 末尾的锚点清单作为骨架；在此之前覆盖率脚本会以"0 锚点"通过（`static` 模式），不会误报。

每个能力条目必须有唯一 id 锚点，写在条目上方，格式固定：

```md
### 流式回复（Streaming）

<!-- capability: agent.stream -->

- 前置：会话已选中目标 agent，网关可用
- 断言：回复文本包含 `AAID_STREAM_OK`
- 截图：`docs/acceptance/images/agent.stream--<agent>.png`（每个 agent 一张）
```

规则（由脚本强制）：

1. 锚点正则：`/<!--\s*capability:\s*([a-z][a-z0-9]*(?:\.[a-z0-9-]+)+)\s*-->/`，**一个条目一个 id，id 全文件唯一**。
2. 条目正文里出现的 `<agent>` 是占位符；脚本按 `matrix.json` 的 agents 展开成 `--codex`、`--claude`、`--opencode`。
3. 不在矩阵里的 id（例如 `provider.availability`）视为"页面级/可选"，不做每 agent 展开。
4. 允许条目写 `<!-- capability: agent.error -->` 但同时标注 `<!-- optional -->` 时进入宽松集。

### 10.2 `scripts/ci/acceptance-coverage.mjs`（思路 + 伪代码）

```js
#!/usr/bin/env node
// 目标：把「文档里承诺的能力」与「仓库/artifact 里的截图」对齐，并给出可执行的缺失清单。
// 输入：--doc docs/ACCEPTANCE.md、--images docs/acceptance/images、--matrix acceptance/matrix.json
// 输出：coverage.json / coverage.md；退出码：0 通过（可带 warning）、1 必需集缺失
import { readFileSync, readdirSync, existsSync } from 'node:fs'

// --- 0) 运行上下文（全部来自 env，便于本地复现） ---
const args = parseArgs(process.argv)
const headSha = process.env.GITHUB_SHA ?? execSync('git rev-parse HEAD').toString().trim()
const runId = Number(process.env.GITHUB_RUN_ID ?? 0)
const runUrl = runId ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${runId}` : null
const mode = args.mode ?? 'partial'           // run | partial | static
const runSkipped = mode === 'static'          // static：acceptance 没跑（缺 secret/网关不可用）→ 缺失标 unverified，不判失败
const warnings = []

const doc = readFileSync(args.doc, 'utf8')
const matrix = JSON.parse(readFileSync(args.matrix, 'utf8'))
const images = listFiles(args.images).filter((f) => f.endsWith('.png'))

// 1) 解析文档锚点（保留行号，便于在评论里指到具体条目）
const capabilities = parseAnchors(doc)                      // [{ id, line, optional }]
const dup = findDuplicates(capabilities)                     // 同 id 出现两次也是错误
if (dup.length) warnings.push(`锚点 id 重复：${dup.join(', ')}`)

// 2) 展开期望文件集合
const agentScoped = new Set(matrix.agentCapabilities)          // 逐 agent 展开的 id
const pageScoped = new Set(matrix.pageCapabilities)            // 页面级，只一张 <id>--all.png
const expected = []
for (const cap of capabilities) {
  if (agentScoped.has(cap.id)) {
    for (const a of matrix.agents) expected.push({ cap: cap.id, agent: a.id, file: `${cap.id}--${a.id}.png` })
  } else {
    if (!pageScoped.has(cap.id)) warnings.push(`锚点 ${cap.id} 未在 matrix 中声明，按页面级处理`)   // 新锚点漏登记
    expected.push({ cap: cap.id, agent: 'all', file: `${cap.id}--all.png` })
  }
}

// 3) 逐条判定：present / missing / stale / orphan / unverified
const byFile = new Map(images.map((f) => [basename(f), f]))
const rows = expected.map((e) => {
  const hit = byFile.get(e.file)
  if (!hit) return { ...e, state: runSkipped ? 'unverified' : 'missing' }
  const meta = readMeta(join(args.images, '.meta', `${e.file.replace(/\.png$/, '')}.json`))
  if (!meta) return { ...e, state: 'stale', reason: 'meta-missing' }
  if (meta.headSha && meta.headSha !== headSha) return { ...e, state: 'stale', reason: `head-sha ${meta.headSha.slice(0, 8)} != ${headSha.slice(0, 8)}` }
  const ageDays = (Date.now() - Date.parse(meta.capturedAt)) / 86_400_000
  if (ageDays > matrix.staleAfterDays) return { ...e, state: 'stale', reason: `age ${Math.round(ageDays)}d > ${matrix.staleAfterDays}d` }
  if (meta.error) return { ...e, state: 'failed', reason: meta.error }
  return { ...e, state: 'ok', meta }
})
for (const f of images) if (!expected.some((e) => e.file === basename(f))) rows.push({ state: 'orphan', file: basename(f) })

// 4) 必需集判定（只有「跑了 acceptance 且有缺失」才算硬失败）
const required = expandRequired(matrix)                     // codex+claude × agentCapabilities + 必需 page 能力
const missingRequired = rows.filter((r) => r.state === 'missing' && required.has(`${r.cap}--${r.agent}`))

// 5) 输出
const summary = tally(rows)
writeJson(join(args.out, 'coverage.json'), { generatedAt: new Date().toISOString(), headSha, runId, summary, warnings, rows })
const md = renderMarkdown({ summary, rows, missingRequired, warnings, runSkipped, runUrl })
writeFileSync(join(args.out, 'coverage.md'), md)
if (args.markdown) console.log(md)                          // 供 >> $GITHUB_STEP_SUMMARY
process.exit(missingRequired.length && !args.allowMissing ? 1 : 0)
```

**三种运行模式（`--mode`，决定"缺失"是不是硬失败）**

| mode | 何时用 | 缺失的处理 | 退出码 |
| --- | --- | --- | --- |
| `run` | acceptance 成功跑完（coverage job，`ACCEPTANCE_RESULT=success`） | 必需集缺失 = 失败 | 有缺失 → 1 |
| `partial` | acceptance 跑了但失败（含 acceptance job 内部的自检） | 缺失 = 失败，但 markdown 里保留失败原因 | 有缺失 → 1（acceptance job 内用 `--allow-missing` 固定为 0，避免覆盖原始失败） |
| `static` | acceptance 没跑（缺 secret / 网关不可用 / 定期巡检） | 全部标 `unverified`，**永不失败** | 0 |

**输出样例（coverage.md）**

````md
<!-- aaid-acceptance-coverage -->
### 验收截图覆盖：17/20 · ⚠️ 3 缺失

| 能力 | codex | claude | opencode |
| --- | --- | --- | --- |
| agent.select | ✅ | ✅ | ✅ |
| agent.stream | ✅ | ✅ | ❌ missing |
| agent.tools | ✅ | ✅ | ❌ missing |
| agent.permission | ✅ | ⚠️ stale (sha 相异) | — |
| agent.error | ✅ | ✅ | ❌ missing |
| agent.interrupt | ✅ | ✅ | ⚠️ stale (31d) |

<details><summary>页面级</summary>

- settings.enable-agent ✅ · session.header-agent ✅ · composer.agent-model ✅ · sidebar.agent-badge ✅

</details>

**缺失的可执行清单**

```bash
gh workflow run acceptance.yml -f agents=opencode -f capabilities=agent.stream,agent.tools,agent.error
```

证据：run [#12345678901](https://github.com/OWNER/REPO/actions/runs/12345678901) · 截图 artifact `aaid-acceptance-shots-12345678901`
````

### 10.3 PR 评论（幂等）

```js
// scripts/ci/comment-coverage.mjs
// 用 markdown 里的 marker 找到旧评论就 edit，找不到才新建 —— 否则每次 push 都刷一条新评论。
const MARKER = '<!-- aaid-acceptance-coverage -->'
const body = readFileSync(args.markdown, 'utf8')
const existing = JSON.parse(execSync(
  `gh api --paginate "repos/${repo}/issues/${pr}/comments" --jq '[.[] | select(.body | contains("${MARKER}"))][0].id // empty'`
).toString().trim())
const cmd = existing
  ? `gh api -X PATCH "repos/${repo}/issues/comments/${existing}" -f body=@-`
  : `gh api -X POST "repos/${repo}/issues/${pr}/comments" -f body=@-`
execSync(cmd, { input: body })
```

要点：

1. **只有 `pull_request` 事件才评论**；tag/dispatch 只写 Job Summary（避免在 tag 上找不到 PR）。
2. 评论内容必须包含"怎么补"的一行命令（§10.2 样例），否则缺失清单不可执行。
3. 评论里**不贴图**（体积/隐私），只给 artifact 链接与 run 链接；需要看图的人点 artifact。
4. `notice-skipped` 用另一个 marker（`<!-- aaid-acceptance-skipped -->`），避免与覆盖率评论互相覆盖。

### 10.4 防过期的三件事

| 机制 | 实现 |
| --- | --- |
| 图带出生证明 | `.meta/<shot>.json` 里的 `runId`/`headSha`/`capturedAt`/`versions`（§7.4） |
| 与 HEAD 比对 | 覆盖率脚本里 `meta.headSha !== GITHUB_SHA` → `stale`（**warning，不失败**；因为真实截图本来就不该每个 commit 都重拍） |
| 时间衰减 | `capturedAt` 超过 `matrix.staleAfterDays`（默认 30）→ `stale` |

**为什么 `stale` 不算失败**：截图是"最近一次验收的快照"，不是每次提交的产物；把过期当失败会逼人们频繁跑 expensive 的 acceptance。`stale` 只在 PR 评论与周报里出现，由维护者决定何时重拍。

### 10.5 可选：每周漂移巡检

```yaml
on:
  schedule: [{ cron: '0 2 * * 1' }]     # 每周一 02:00 UTC
jobs:
  drift:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '24' }
      - run: node scripts/ci/acceptance-coverage.mjs --doc docs/ACCEPTANCE.md --images docs/acceptance/images \
               --matrix acceptance/matrix.json --out "$RUNNER_TEMP/coverage" --mode static --markdown >> "$GITHUB_STEP_SUMMARY"
      - name: open/update a tracking issue when stale
        if: ${{ hashFiles('${{ runner.temp }}/coverage/coverage.md') != '' }}
        env: { GH_TOKEN: '${{ github.token }}' }
        run: node scripts/ci/drift-issue.mjs --markdown "$RUNNER_TEMP/coverage/coverage.md"
```

---

## 11. 仓库纪律与命名约定

### 11.1 文件头注释（照抄进每个 workflow 第一行）

```yaml
# ci.yml
# MAINLINE. Deterministic gates only: install → typecheck → unit → build → bundle smoke.
# No real daemon, no gateway, no browser. This is the required branch-protection check.
```

```yaml
# acceptance.yml
# NON-MAINLINE. Real dsh + real Paseo daemon + real gateway + multi-agent screenshots.
# Not a merge gate: label `acceptance` / workflow_dispatch / v* tag only.
# Requires secret AAID_LLM_API_KEY; without it the run degrades to "unverified", never "green".
```

```yaml
# publish.yml
# Tag-driven release: verify the exact tree, then npm publish (trusted publishing preferred)
# and create the GitHub Release. Acceptance screenshots are attached when available, never required.
```

同时在 `README.md` / `AGENTS.md` 里写死一行：

> `acceptance` 与截图**不是**合并门槛；`ci` 才是。没有 `AAID_LLM_API_KEY` 时 acceptance 会显式标记为「未验收」。

### 11.2 分支保护与要求

| 规则 | 值 |
| --- | --- |
| required status checks | 仅 `ci-ok`（`ci.yml` 的聚合 job） |
| **不要**要求的 | `acceptance` / `[non-mainline] *` / `publish` |
| tag 保护 | `v*` 只能由 maintainer 推（ruleset） |
| 环境 | `npm-publish`（required reviewers ≥1）；`acceptance-gateway` 可选（防止多人同时跑） |
| Actions 权限 | 仓库默认 `read`；workflow 内逐 job 声明 `permissions` |

### 11.3 缓存与 secret 边界

| 对象 | 缓存？ | 理由 |
| --- | --- | --- |
| npm 依赖 | ✅ `setup-node cache: npm` | 纯公开内容 |
| Playwright 浏览器 | ✅ `~/.cache/ms-playwright`，key 含 Playwright 版本 | 体积大、可重现；与 secret 无关 |
| `~/.dsh` / `~/.paseo` / `~/.codex` | ❌ **禁止** | 含凭据、一次性状态；缓存会让"装插件"变成"上次残留" |
| `$RUNNER_TEMP/aaid/**` | ❌ | 临时目录本来就随 runner 销毁；缓存它没有收益 |
| 网关 key / npm token | ❌（永不落盘、永不进 artifact） | 只经 `env` 传递 + `::add-mask::` |

**"不缓存敏感数据"的可执行判据**：任何 `actions/cache` 的 `path` 必须能被 `git ls-files` 之外的公开内容重建；review 时看到 `path: ~/.dsh` 或 `path: ~/.paseo` 直接打回。

### 11.4 artifact 命名（唯一约定）

```
aaid-<lane>-<kind>-<run_id>[-<suffix>]
  lane: ci | acceptance | publish
  kind: build | logs | shots | report | coverage
  suffix: job 名或分片键（可选，仅用于避免重名）
```

例：`aaid-acceptance-shots-12345678901`、`aaid-ci-logs-12345678901-bundle`、`aaid-build-12345678901`。

- 上传截图用 `if-no-files-found: error`（**一张都没有说明真出问题了**）；上传日志用 `if-no-files-found: ignore`（遵守"失败也要能传"）。
- 同一个 run 里 `name` 不能重复；`overwrite: true` 只在同 artifact 需要重传时用。

### 11.5 供应链与最小权限

- 固定 major：`actions/checkout@v4`、`setup-node@v4`、`upload-artifact@v4`、`download-artifact@v4`、`cache@v4`。
- 固定精确版本：`@deepseek-ai/dsh@0.2.2-rc.5`、`@getpaseo/cli@0.20.2`、`playwright@1.64.0`、三个 vendor CLI 版本。
- **禁止 `pull_request_target`**：本设计里所有需要 secret 的流程都不在 fork PR 上自动跑。
- `id-token: write` 只在 `publish` job；其余 job 一律 `contents: read`。

### 11.6 截图进仓库的路径（谁写、写哪）

| 场景 | 行为 |
| --- | --- |
| 普通 acceptance run | 截图只进 **artifact**；工作区里的 `docs/acceptance/images` 改动**不提交** |
| `update_screenshots: true` | `commit-shots` job 在 bot 分支 `acceptance/shots-<run_id>` 提交 `docs/acceptance/images/**`（含 `.meta`、`index.json`）并开 PR；**不直接推 main** |
| 本地复现 | `npm run acceptance:local`（同样的脚本，写同一路径），人工决定是否提交 |

理由：截图是"证据"，证据的更新应该像依赖升级一样走 PR review，而不是让 CI 直接改主干。

### 11.7 清理与配额

- `$RUNNER_TEMP` 由 GitHub 回收；本设计额外要求 teardown 主动停 daemon（否则 runner 关闭前可能有残留子进程占着端口，影响同机后续 job 的概率虽低但真实）。
- 每周巡检 job 不跑真实实例，只做静态覆盖率计算（分钟级）。
- 配额红线：真实 acceptance 每次 ≈ 25 分钟 × 1 runner；按每周 3 次 + 每个 release 1 次估算，成本可忽略。若私库额度紧张，**先停 acceptance，绝不停 ci**。

### 11.8 文档同步清单（改流水线时必须一起改）

| 改动 | 必须同步 |
| --- | --- |
| 新增/删除 capability | `docs/ACCEPTANCE.md` 锚点 + `acceptance/matrix.json` + `docs/acceptance/README.md` |
| 新增 agent | `matrix.json` 的 `agents`/`required` + `prepare-home.mjs` + `docs/ACCEPTANCE.md` 的 `<agent>` 说明 + vendor-cli-matrix 引用 |
| 换 DSH/Paseo 版本 | `ci.yml`/`acceptance.yml` 的 `env` + `publish.yml` 的 smoke + `.meta` 里 `versions` 自然会更新 |
| 换选择器契约 | `selectors.mjs` + 插件的 `data-aad-*` 实现 + §8.2 表格 |

---

## 12. 实施顺序与最脆弱环节

### 12.1 落地顺序（每步都可独立验收）

| 阶段 | 交付 | 完成判据 | 估时 |
| --- | --- | --- | --- |
| P0 | `ci.yml` + `scripts/ci/bundle-smoke.mjs` + `collect-logs.mjs` | 主线跑绿；故意删 `files` 里的 `lib/` 能让 smoke 红 | 0.5 天 |
| P1 | 插件侧 `data-aad-*` 钩子（§8.2 表）+ `acceptance/matrix.json` + `docs/ACCEPTANCE.md` 锚点 | 钩子能在本地 dsh 页面上 `querySelector` 到 | 1 天 |
| P2 | `prepare-home.mjs` + `boot-dsh.mjs` + `boot-paseo.mjs` + `teardown.mjs` + `gateway-probe.mjs` | 手动 dispatch 能起全套实例并截图 1 张 | 1–1.5 天 |
| P3 | `tests/acceptance/` 全量能力 + `run.mjs` + meta/index | 一次 run 产出 3 agents × 6 能力 | 1.5–2 天 |
| P4 | `acceptance-coverage.mjs` + `comment-coverage.mjs` + PR 评论 | 故意删一张图 → PR 上出现缺失清单 | 0.5 天 |
| P5 | `publish.yml`（先 dry-run 演练） | dry-run 绿；真发布走一次 patch 版本 | 0.5 天 |
| P6 | 每周漂移巡检（可选） | 手动触发一次能开/更新 issue | 0.2 天 |

### 12.2 三个最脆弱环节与缓解

**① 网关语义兼容性（codex `/v1/responses`、claude `/v1/messages` 的流式 + tool 事件）**

- 脆弱点：路由存在 ≠ 语义完整；`DeepSeek-V4.1-Flash` 在第三方端点上的 `tool_use`/`function_call` 事件序列未验证。一旦不兼容，`agent.tools` 与 `agent.permission` 两张图直接没有，且失败形态是"模型说话但没工具卡"，看起来像 UI bug。
- 缓解：`gateway-probe.mjs` 在 gate 阶段用**最小请求**先验 chat/stream（不消耗多轮）；预留 `AAID_GATEWAY_MODE=bridge` 开关切到本地翻译桥（`ref/dsh-ntr/tests/e2e/api-bridge.mjs` 已验证 codex/claude 可跑）；acceptance 的 summary 里显式标 `gateway.mode=direct|bridge`，截图的 `.meta` 记录 mode，避免"图对不上代码"的误判。

**② 选择器契约（`data-aad-*` 未实现 / 被重构掉）**

- 脆弱点：DSH 的 `data-slot` 覆盖布局与核心部件（§8.2 的注册键表），但不表达"哪个 agent 被选中 / 是否在流式 / 工具卡到了什么状态"这类本插件语义；一旦插件不提供自己的钩子，Playwright 只能退回 role+中文文案，任何文案微调（换行、标点、i18n）都会让截图流程整片红。
- 缓解：把 §8.2 的钩子表做成**插件验收标准**（PR checklist）；`tests/acceptance/selectors.mjs` 是唯一入口（shot 内禁止内联选择器）；加一条"契约测试"——一个不依赖真实网关的 Playwright 用例（`ci.yml` 的 bundle smoke 之后可选）只断言页面上存在全部 `data-aad-*` 根节点，让缺失在主线就暴露，而不是等到 acceptance。

**③ daemon / 端口 / 残留进程**

- 脆弱点：Paseo 0.20.2 移除了 `--port/--foreground` 启动参数，端口只能经 `daemon.listen` 配置；一旦写成旧参数，runner 会立刻 `REMOVED_LAUNCH_OPTION` 失败（好情况），写对了但上一个 run 留了 daemon，则本次 `daemon start` 直接复用旧配置（坏情况：截图内容与当前代码不符）。
- 缓解：`PASEO_HOME` + `DSH_HOME` 隔离；步骤 0 的前置 teardown；启动前 `ss` 预检 6867；`daemon status --json` 里断言 `listen` 与 `pid`；`.meta` 里记录 `versions.paseo` 与 `runId`，让"用了旧 daemon"在事后可被审计。

### 12.3 与其余设计文档的接口

| 本文章节 | 依赖/被依赖 |
| --- | --- |
| §5 启动序列 | 依赖 `research/dsh-native-surfaces.md` 的入口路径与 `research/vendor-cli-matrix.md` 的 CLI 配置 |
| §6 providers | 依赖 `research/vendor-cli-matrix.md §4.1`；若该文更新 provider 字段，以本文 §6.1 的源码校验为准 |
| §7 能力矩阵 | 与 `research/paseo-capabilities.md` 的能力全集对齐；本文只取"可验收为截图"的子集 |
| §10 覆盖率 | 与 `docs/ACCEPTANCE.md` 的写法互相约束（锚点格式是硬协议） |

---

## 附录 A：文件与目录树

```
all-agents-in-dsh/
├── .github/workflows/
│   ├── ci.yml                    # 主线
│   ├── acceptance.yml            # 非主线
│   └── publish.yml               # tag 发布
├── acceptance/
│   └── matrix.json               # agent × capability × required × viewport
├── scripts/ci/
│   ├── collect-logs.mjs          # 收日志 + tail
│   ├── bundle-smoke.mjs          # pack → install → boot → 断言
│   ├── gateway-probe.mjs         # /v1/models + 1-token chat，重试+分类
│   ├── prepare-home.mjs          # paseo config.json + vendor CLI 配置 + 插件设置
│   ├── boot-dsh.mjs              # 起 dsh web，抓 token URL，健康检查
│   ├── boot-paseo.mjs            # config set listen → daemon start → status
│   ├── healthcheck.mjs           # H1–H8
│   ├── teardown.mjs              # 停 daemon / 杀进程组 / 端口检查
│   ├── acceptance-coverage.mjs   # 锚点 ↔ 截图
│   ├── comment-coverage.mjs      # 幂等 PR 评论
│   ├── commit-shots.mjs          # bot 分支 + PR
│   └── retry.mjs                 # 退避策略
├── tests/acceptance/
│   ├── run.mjs
│   ├── browser.mjs
│   ├── selectors.mjs
│   ├── settle.mjs
│   ├── shots/{agent,pages}.mjs
│   └── support/{onboarding,prompts,meta}.mjs
├── docs/
│   ├── ACCEPTANCE.md             # <!-- capability: ... --> 锚点
│   └── acceptance/
│       ├── README.md             # 看图入口（index.json 渲染）
│       └── images/
│           ├── <capability>--<agent>.png
│           ├── index.json
│           └── .meta/<capability>--<agent>.json
└── research/
    ├── ci-harness.md             # 本文
    ├── paseo-capabilities.md
    ├── dsh-native-surfaces.md
    └── vendor-cli-matrix.md
```

---

## 附录 B：环境变量与 secret 表

### B.1 环境变量

| 变量 | 作用域 | 默认 | 说明 |
| --- | --- | --- | --- |
| `DSH_HOME` | acceptance | `$RUNNER_TEMP/aaid/dsh` | dsh home 隔离（先例用法） |
| `PASEO_HOME` | acceptance | `$RUNNER_TEMP/aaid/paseo` | paseo home 隔离（`resolvePaseoHome`） |
| `CODEX_HOME` | acceptance | `$RUNNER_TEMP/aaid/agents/codex` | codex 配置隔离 |
| `CLAUDE_CONFIG_DIR` | acceptance | `$RUNNER_TEMP/aaid/agents/claude` | claude 配置隔离（待验证） |
| `XDG_CONFIG_HOME` | acceptance | `$RUNNER_TEMP/aaid/agents/xdg` | opencode 配置隔离 |
| `AAID_GATEWAY_BASE` | gate/acceptance | `https://ai.cgxyserver.xyz` | 非秘密 |
| `AAID_GATEWAY_MODEL` | gate/acceptance | `DeepSeek-V4.1-Flash` | 非秘密 |
| `AAID_GATEWAY_MODE` | acceptance | `direct` | `direct` / `bridge`（降级） |
| `AAID_PASEO_LISTEN` | acceptance | `127.0.0.1:6867` | 写入 `daemon.listen` |
| `AAID_PASEO_URL` | acceptance | `http://127.0.0.1:6867` | 插件读取 daemon 地址（**实现需支持**） |
| `AAID_AGENTS` | acceptance | `codex,claude,opencode` | 覆盖 matrix 的 agent 子集 |
| `AAID_CAPABILITIES` | acceptance | `all` | 能力子集 |
| `AAID_FAULT` | acceptance | `false` | 触发 daemon-down 错误态 |
| `AAID_SHOTS_DIR` | acceptance | `docs/acceptance/images` | 截图输出 |
| `AAID_ARTIFACTS` | acceptance | `$RUNNER_TEMP/aaid/artifacts` | summary/coverage/脱敏 json |
| `AAID_LOG_DIR` | 全部 | `$RUNNER_TEMP/aaid/logs` | 日志收集 |

### B.2 Secrets

| Secret | 必需 | 用途 | 出现在哪 |
| --- | --- | --- | --- |
| `AAID_LLM_API_KEY` | acceptance 必需 | 网关鉴权；注入 `agents.providers.env` 与 probe | 仅 `acceptance.yml` 的 gate/acceptance 两个 job 的 step `env` |
| `NPM_TOKEN` | publish 可选 | npm automation token（trusted publishing 未配置时的兜底） | 仅 `publish.yml` 的 publish step `env.NODE_AUTH_TOKEN` |

**Secret 纪律**（review 时逐条检查）：

1. 文件里搜索 `AAID_LLM_API_KEY` 只能命中 `${{ secrets.AAID_LLM_API_KEY }}`，不能命中任何字面量 key。
2. 不得把 secret 作为 `workflow_dispatch` 输入（会存进 run 记录）。
3. 不得 `echo` 任何可能包含 secret 的变量；必须打印时先 `::add-mask::`。
4. artifact 上传路径必须是白名单（`docs/acceptance/images`、`$AAID_ARTIFACTS` 里的脱敏文件），不得整目录打包 `$RUNNER_TEMP`。
5. `dsh.json`/`paseo.json` 只保存脱敏后的 URL；`.meta` 里不出现任何 token。

