# AAID Rewrite — Test / Acceptance Inventory & Target Test Map

> Branch: `refactor/aaid`. Source of truth for the target: `docs/REFACTOR_PLAN.md`
> (Phase 0–6 acceptance criteria, §2 iron laws, §4.1 deletion list).
> Scope of this inventory: `test/*.test.mjs`, `test/helpers.mjs`,
> `test/fixtures/acp-echo/**`, `scripts/e2e/{screenshots,selectors,overlays}.mjs`,
> `.github/workflows/{ci,acceptance}.yml`, `acceptance/matrix.json`,
> `docs/acceptance/images/` (33 PNGs + `index.json`, image inventory only),
> and the `src/**` modules those tests import (via built `lib/`).
>
> Hard facts that shape everything below:
> - Unit tests are **dependency-free `node:test`** (`npm test` = `node --test test/*.test.mjs`),
>   run against **built output** `lib/**`, never against `src/**` directly
>   (`test/helpers.mjs:4-8`). Anything new must therefore be importable from `lib/`.
> - `adapter.ts`, `executor.ts`, `turns.ts`, `prompt-capture.ts`, `approvals.ts`,
>   `control.ts`, `service.ts`, `catalog.ts`, `sink.ts`, `seats/**`, `intake/**`,
>   `turn/**` — the bulk of the old code — have **no direct unit test at all**;
>   they are exercised only by the Playwright acceptance lane.
> - `ci.yml` is one hermetic job (typecheck → build → `npm test` → inline
>   tarball/bundle greps). `acceptance.yml` is the only real-DSH / real-Paseo /
>   real-vendor lane and is deliberately not a required check.

---

## 1. Current test inventory — keep / rewrite / delete

Verdicts are against the target tree in plan §4 (`src/shared/{ids,protocol,state-machines,validation}.ts`,
`src/host/{transport,store/bindings,paseo/{host-pool,client-adapter,catalog,normalizer},runtime/{silent-adapter,turn-driver,stream-emitter,tool-mapper,interaction-bridge,subagent-mirror,fork-rewind,control-plane},log}.ts`,
`src/client/isolation/*`, `src/client/surfaces/*`) and the §4.1 deletion list.

| File | What it asserts | Depends on (old `src/` → `lib/`) | Verdict — one-line reason |
|---|---|---|---|
| `test/helpers.mjs` | `ROOT`, `readRepoFile`, `withTempDshHome` (isolated `$DSH_HOME`), `withTempDir` | none (test infra) | **Keep** — still the right seams; extend later with fake-link/fake-ctx helpers (see §4), do not break the `lib/` convention. |
| `test/acp-echo.test.mjs` (19 tests) | Spawns the fixture over stdio JSON-RPC: ACP handshake + `session/new`; plain prompt streams one chunk + `end_turn`; `"shell"` → one completed execute call; `"plan"` → one plan; `"write"` → permission request, denied → `permission: denied` and turn still ends; `initialize` advertises image/file caps; `"commands"` → advertised command list; image/file blocks reported with **real byte sizes**; `"todo"` → same 3-row plan advanced twice; `"usage"` → context window + turn tokens; `"question"` → permission `kind: other`; granted mode request + `session/set_mode` announcement; `"slow"` holds turn open, `session/cancel` → `cancelled`; unknown method refused; unknown session is a protocol error not a hang; stdin close ends process | `test/fixtures/acp-echo/agent.mjs` only (plus `ROOT` from helpers) — **no `lib/` import** | **Keep as-is** — it pins the *external ACP agent* contract that Paseo's `acp` provider still drives in the new arch; unaffected by the Host rewrite. Extend only with new deterministic triggers if a capability needs them (see §2). |
| `test/fixtures/acp-echo/agent.mjs` + `README.md` | Deterministic ACP agent: prompt-substring triggers (`shell`/`plan`/`todo`/`usage`/`commands`/`question`/`mode-switch`/`slow`/`write`), `USAGE_TOKENS` counts kept <1000 so footer text compares exactly, 1×1 PNG byte-count reporting, permission timeout | — (fixture; spawned by Paseo `acp` provider in acceptance, directly in unit test) | **Keep** — the only deterministic real-agent driver; both lanes depend on its exact trigger words and byte-count honesty. |
| `test/client-bundle.test.mjs` (5 tests) | `lib/client.js` registers `window.__ModuleLoader__.load` first (<4000 chars) with id `"all-agents-in-dsh"`, ends `return module.exports; } });`; CJS throughout (no ESM `import`/`export`/`import.meta`); **every `require()` ∈ `PLATFORM_REQUIRES` — which currently *allows* `@deepseek-ai/dsh-client-ui-primitives`, `dsh-client-store`, `dsh-client-ui-dockkit`**; no `node:` builtins; size `0 < s < 2 MiB` | `tsdown.config.mjs` `EXTERNAL` (12 entries incl. the 3 banned ones) + all of `src/client/**` | **Rewrite** — Phase 3 gate: remove the 3 banned names from the allowlist **and** assert their strings never appear in the bundle; keep envelope/CJS/no-node cases verbatim. |
| `test/packaging.test.mjs` (14 tests) | Package name unscoped; exports `.`/`./preset`/`./client`/`./icon`/`./package.json`; both locales reachable; bundle-patch files exist; host patch inserts exactly this package; **preset patch declares AAID preset “and its tool plane”**; **preset ships no tool rows (executor installs in-process)**; client-bundle metadata matches artifact; locales point at shipped detail pages; icon raster within registry limit; tarball globs cover `lib`/`presets`/`locale`/`cordis.patch.yml`/`icon.png`/`LICENSE`/`NOTICE`; engines admit built-against DSH; Paseo deps are runtime not peer; **acceptance stays out of `ci.yml`** (no `acceptance`/`playwright`/`paseo`/`AAID_LLM_API_KEY`/`workflow_run` strings in `ci.yml`, `acceptance.yml` exists with driver+matrix) | `package.json`, `cordis.patch.yml`, `presets/aaid.patch.yml`, `locale/*.json`, built `lib/{index,client,preset/index}.js` | **Keep + rewrite two cases** — tarball/exports/locale/icon/CI-separation cases survive unchanged; the two preset cases invert (persona `complete` + `dsh-skill` isolate + `all-agents-in-dsh/preset` row, **no** executor tool plane, **no** `aaid-*` model routes). |
| `test/config.test.mjs` (6 tests) | `Config` schema: empty → documented defaults; deployment values pass; **parallel-tool bound enforced**; nonsensical idle timeout rejected; schema is deployment layer not user layer; wrong type rejected not coerced | `src/host/config.ts` → `lib/host/config.js` (old fields only: `daemonUrl`/`enabledAgents` `.volatile()`, `turnIdleTimeoutMs`, synthetic-tool parallel bound) | **Rewrite** — schema changes shape (`enabledAgentsMode`, `hosts`, `activeTurnBehavior: steer\|queue\|interrupt`, `allowMidChatProviderSwitch`, `connectOnStart`); parallel-tool case dies with `executor.ts`. |
| `test/ids.test.mjs` (6 tests) | `providerRouteFor(kind)` ↔ `agentKindOf()` round-trip (`aaid-<kind>`); foreign routes never claimed; `API_PREFIX=/aaid/api`, `EVENT_NAMESPACE='aaid'`, `PRESET_ID='aaid'`, `STATE_DIRNAME`, `DEFAULT_DAEMON_URL='127.0.0.1:6767'`; **synthetic `aaid_*` tool names are a private non-shipped namespace** disjoint from native `bash/read/edit/...`; every meta kind ↔ tool name; unknown meta kind rejected | `src/shared/ids.ts`, `src/shared/tools.ts` | **Rewrite (mostly invert)** — `PRESET_ID`/`STATE_DIRNAME` survive; `aaid-<kind>` global routes and `aaid_*` tools are abolished (silent adapter `listModels()=[]`, native 8 + `paseo_*` 5 instead), API path becomes authenticated `/api/aaid/*`. Keeping this file verbatim would block Phase 1/2. |
| `test/inherit-selection.test.mjs` (7 tests) | AAID row inheritable only while blank; stored pair round-trips, malformed slots ignored; rule picks remembered pair only when nothing better set; watch-list selects once per Session and remembers; learning from most-recently-active conversation; blank AAID conversation inherits and is never re-selected; scope-less Session retried on next list change | `src/shared/inherit-selection.ts` (+ twin `src/client/inherit-selection.ts`) | **Delete (replace)** — the mechanism is the pollution bug (`modelDirectories.select()` writes the DSH global default model; `adoptPreset` is irreversible). Replacement behaviour (blank-session inheritance from `BindingStore.lastPicked`, plugin-private) gets fresh cases in `bindings.test.mjs`, not a port of these. |
| `test/model.test.mjs` (8 tests) | Snapshot readers never coerce: records are objects not arrays; wrong-typed fields ignored; provider snapshot accepted in either envelope; malformed providers dropped not rendered; model/mode lists keep only usable entries; agent snapshot needs identity + normalized status; id-less snapshot is not an agent; agent list tolerates bare array / envelope / junk | `src/host/paseo/model.ts` → `lib/host/paseo/model.js` | **Rewrite (port)** — logic survives but moves to `src/host/paseo/normalizer.ts` (plan Phase 1) extended to `Mode`/`AgentOptionControl`/`ToolCallDetail`/`capabilities`/`mcp:{server,tool}`; same junk-tolerance assertions, new import path. |
| `test/target.test.mjs` (11 tests) | `resolvePaseoHome`: explicit > env > default; `normalizeDaemonTarget`: `host:port` passthrough, URL→host, bare port = loopback, socket scheme kept, unopenable input throws; `readLocalCredential`: only when pid file agrees with address, malformed ignored, missing pid/token not an error | `src/host/paseo/target.ts` → `lib/host/paseo/target.js` | **Rewrite (port ~keep)** — absorbed by `host-pool.ts` with new credential priority `ctx.credentials` → env → local file; keep all target/pid cases, add priority + multi-host cases. |
| `test/translate.test.mjs` (12 tests) | `shell`→shell card with exit code; non-zero exit still “successful call”; read/edit/write carry path+diff; search keeps web+file hits in one list; fetch keeps status+body; sub-agent/worktree → task cards; unknown detail → generic card with raw payload; failed/cancelled flagged; oversized fields clamped **with a dropped-count note**; summaries are one clamped line; plan rows drop empty text + normalize unknown states; notice keeps level, refuses empty text | `src/host/translate.ts` → `lib/host/translate.js` (produces `aaid_*` meta for `src/client/tool-views.tsx`) | **Rewrite (replace file)** — becomes `tool-mapper.test.mjs` golden tests: 11 `ToolCallDetail` kinds → **native 8** wire names/args/meta (bash stdout + `\n[exit code: N]`, read `<path>…<content>` wrapper, edit `diffs:[{path,oldText,newText}]`) + 5 `paseo_*`. Assertions invert: summary-as-result is the bug being deleted. |
| `test/turns.test.mjs` (12 tests) | `EventQueue`: FIFO hand-out, waiter woken without poll, `unshift` puts item back at head, silent agent times out as failed turn, aborted step resolves closed, `failAll` wakes all waiters + leaves terminal item, closed queue ignores pushes; `tokenUsageOf`: disjoint counts, cached>prompt never negative; `textOfContent` flattens user text; `isAaidTool` matches only synthetic names; `TURN_IDLE_TIMEOUT_MS` long enough + exported | `src/host/turns.ts` (1,486 lines, §4.1 abolished) | **Delete core, rewrite one slice** — `EventQueue`/`isAaidTool`/`textOfContent` die with the replay queue; only the usage-bucket cases port, into `stream-emitter.test.mjs` with per-provider cache semantics (contains-vs-separate `inputTokens`). |
| `test/promote-failure.test.mjs` (5 tests) | `promoteFailedResult`: failed external call → failed tool result keeping meta; success untouched; already-failed untouched; first-party tool name never promoted; own failure with empty summary maps to a readable model-facing line | `src/host/executor.ts` → `lib/host/executor.js` (synthetic executor, §4.1 abolished) | **Delete** — no executor exists in the new arch; its one real obligation (never leave a `tool/call` dangling) is re-proven by abort/turn-failed cases in `turn-driver.test.mjs`. |
| `test/state.test.mjs` (8 tests) | State path under `$DSH_HOME` not Paseo home; write→read unchanged; missing file = empty doc not warning; corrupt file replaced by empty doc + reported; foreign schema version ignored not blind-migrated; partial doc keeps only trusted halves; write leaves no temp file; binding cap is a positive bound | `src/host/state.ts` (+ `src/host/log.ts`) — the dual-written `state.json` (cf. `catalog.ts`/`sink.ts` race) | **Rewrite (replace file)** — becomes `bindings.test.mjs`: single-writer serial queue, atomic rename, concurrent-write and restart-recovery cases, `version: 2` shape + v1 migration fixture. Keep the no-temp-file and corrupt-file assertions, ported. |
| `test/records.test.mjs` (7 tests) | Every record type in plugin namespace; record names are the ones on-disk Sessions already carry; `DiagnosticLog` ring bounded/newest-kept, monotone revision, mirrored sink receives level+message, unattached ring still records, file mirror survives bad path | `src/shared/events.ts` (`appendPluginRecord` types), `src/host/log.ts` | **Split** — delete the record-type cases (target forbids `appendPluginRecord()`, plan §2 iron law 4); keep/port the `DiagnosticLog` ring cases to the new on-demand-pull `log.ts`. |
| `test/ids.test.mjs` tool-name half | see `ids` row above | `src/shared/tools.ts` | **Delete** — folded into the `ids` rewrite; `paseo_*` name set is asserted by `tool-mapper`. |

### Packaging / client-bundle checks that live outside `test/`

These duplicate the two test files above and must stay in sync (drift risk, §5):

- `.github/workflows/ci.yml:53-83` — inline `npm pack --dry-run` tarball check:
  required paths `package.json`, `lib/index.js`, `lib/client.js`, `lib/preset/index.js`,
  `cordis.patch.yml`, `presets/aaid.patch.yml`, `locale/en.json`, `locale/zh.json`,
  `docs/DETAIL.md`, `docs/DETAIL.zh.md`, `docs/preview.jpg`, `icon.png`, `LICENSE`, `NOTICE`.
  **Keep** (paths unchanged by the rewrite); ideally generated from the same list as
  `packaging.test.mjs` instead of a second hand-written literal.
- `.github/workflows/ci.yml:85-91` — inline bundle envelope greps:
  `head -c 200 lib/client.js | grep __ModuleLoader__.load`,
  `tail -c 120 lib/client.js | grep 'return module.exports'`.
  **Keep**; the banned-import gate (§3) must be added *next to* this step, not replace it.
- `package.json` scripts: `test` = `node --test test/*.test.mjs` (glob — new test files
  are picked up automatically, `test/fixtures/**` correctly excluded);
  `verify` = build + test (mirrored by `ci.yml`). No `lint` script exists today.

### What has zero unit coverage today (acceptance-only)

`src/host/{adapter,approvals(908 LOC),catalog,control(598),native-events,prompt-capture(540),service(866),session-structures,sink,model-guard}.ts`,
`src/client/seats/**` (~3,175 LOC), `src/client/approval/**` (~1,939 LOC),
`src/client/intake/**`, `src/client/turn/**`, `src/client/tool-views.tsx` (739 LOC).
Deleting/replacing these (§4.1) removes code that only the screenshot lane ever
exercised — the new unit seams in §4 are not optional extras, they are the
replacement safety net.

---

## 2. Acceptance inventory — matrix capabilities vs. new architecture

Driver: `scripts/e2e/screenshots.mjs` (7,285 lines, one `capture*` fn per capability,
dispatched by the if/else chain in `phaseAgent()` ~L6296–6420; every capability owns a
fresh session via `beginCapabilitySession()`; one PNG + one `.meta/<shot>.json` per
capability×agent, file name `<capability>--<agent>.png`, `--all` for page shots).
Selectors: `scripts/e2e/selectors.mjs` (`P0` = `[data-aad-*]` typo hooks,
`A` = `[data-aaid-*]` v0.2.0 hooks, `P1` = DSH slot anchors, `P2` = DSH component hooks).
Images on disk (`docs/acceptance/images/`): all `agent.*--{codex,claude,echo}` for
`select/stream/tools/permission/interrupt/error`, echo-only fixture shots, and
`composer.agent-model--codex`, `session.header-agent--codex`,
`composer.inherit-agent--all`, `dashboard.sidebar-agent--all`,
`settings.enable-agent--all`, `install.card--all` — matching `matrix.required`.

### 2.1 Existing capabilities

| Capability (matrix list) | Agents | Playbook / screenshot proof today | Still needed? — what changes |
|---|---|---|---|
| `agent.select` (`agentCapabilities`) | codex, claude, echo | `captureAgentSelect`: one short `promptStream` turn, then asserts header badge `[data-aad-badge]` (`P0.badge`) | **Yes, re-point** — badge hook dies; assert new `session-badges` surface (agent icon/name + status dot) after binding. |
| `agent.stream` | all | inline in `phaseAgent`: `runTurnForStream` (marker `AAID_STREAM_OK`, streamed `[data-streaming]` text) | **Yes, keep** — native `assistant-stream` frames; assertion helper mostly survives. |
| `agent.tools` | all | `captureAgentTools`: `promptTools` (`uname -s`), answers own approval card, asserts `[data-aad-tool]` rows via `readToolEvidence`/`readToolRows` | **Yes, rewrite assertion** — `[data-aad-tool]` is dead; must assert **native** `BashRow`/`TerminalBlock` showing real stdout + exit code (plan Phase 2). See new ID below. |
| `agent.permission` | all | `captureAgentPermission`: `permissionPrompt`, deny-loop (`denyUntilSettled`) on `[data-aaid-approval]` card, marker `permissionDenied: "permission: denied"` | **Yes, rewrite** — card becomes native `ApprovalCard` via `conversation.approval.card` factory (no `callId`, no `approval.detail`); driver verbs (`[data-aaid-approval-verb]`) dead. |
| `agent.interrupt` | all | `captureAgentInterrupt`: slow count prompt, `clickStop`, asserts partial text retained | **Yes, keep + strengthen** — new arch must also close dangling `tool/call`s with `AbortError` results (assert no perpetual spinning card). |
| `agent.error` | all (Phase B alone) | `captureAgentError`: kills/restarts daemon mid-run per `acceptance.yml`, recovery prompt must answer `AAID_RECOVERY_OK` | **Yes, keep** — plus new sub-case: failure *before* `createAgent` must not lock the session (old bug #5); recovery is now `openAgent`-retry. |
| `agent.model-seat` (`fixtureCapabilities`) | echo only | `captureAgentModelSeat`: chip `[data-aaid-model-seat]` value == committed id; menu rows `[data-aaid-model-row]` = `<kind>\|<modelId>` | **Yes, rewrite** — seat component is deleted; equivalent proof is the new `composer-controls` Agent·Model·Thinking picker (new hooks TBD) writing `setModel`, never `modelDirectories.select()`. |
| `agent.mode-seat` | echo only | `captureAgentModeSeat`: `promptMode`/`promptModeCheck`, chip `[data-aaid-mode-seat]`, rows `[data-aaid-mode-row]`, fixture answers `session/set_mode` | **Yes, rewrite** — mode moves to `conversation.input.left` controls, selectable **before first turn** (draft binding); assertion must cover pre-first-turn pick reaching `createAgent`. |
| `agent.todo` | echo only | `captureAgentTodo`: fixture `todo` trigger advances 3 rows twice; asserts native `[data-testid="todo-panel"]` **and** that it survives the next `turn/start` | **Yes, keep almost verbatim** — this is already the target behaviour (native `todo/write` + `BindingStore.lastTodos` replay); only the replay mechanism changes. |
| `agent.usage` | echo only | `captureAgentUsage`: fixture `usage` trigger; asserts plugin row `[data-aaid-metrics]` carries agent's own counts | **Yes, rewrite** — per-turn `[data-aaid-metrics]` row is deleted; proof moves to `ContextWindowMeter` popover (context %, USD, `sessionMetrics`, account limits) + native `assistant/message.usage` 4-bucket values. |
| `agent.commands` | echo only | `captureAgentCommands`: fixture `available_commands_update` (`review`, `test`, `skill:release-notes`); asserts `[data-aaid-command-row]` panel + `+` menu row `[data-aaid-plus-agent-command]` | **Yes, rewrite** — surface becomes session-gated `/` truncation (`slash-isolation`): assert `/` lists command+skill groups, Enter sends verbatim to agent, and **no DSH Office skills** appear. |
| `agent.attachments` | echo only | `captureAgentAttachments`: uploads 1×1 PNG, asserts agent's echoed byte count | **Yes, keep + extend** — add second-turn case proving byte count is **not** re-sent (old bug #4) and a pure-image/pure-file first message completes (old 15-min hang). |
| `agent.queue` | echo only | `captureAgentQueue`: `promptSlow` running, sends `promptQueue`, asserts `[data-aaid-queue]` row appears + withdrawable | **Yes, rewrite** — single Paseo queue now: row actions become edit-refill / **steer** / interrupt-send / withdraw; assert no duplicate DSH native `QueueDock` row. (New ID `agent.queue-steer` below can subsume this.) |
| `agent.rewind` | echo only | `captureAgentRewind`: asserts tail actions `[data-aaid-rewind]` offer a menu on finished turn | **Yes but re-gate** — echo is ACP, whose `supportsRewind*` are all `false`: under the new arch the correct echo shot is *button absent*. Capability-gated matrix needed (providers differ: Claude both, Codex/Pi/OMP conversation, OpenCode both). |
| `settings.enable-agent` (`pageCapabilities`) | `--all` | `captureSettings`: toggles `[data-aad-agent-toggle="<kind>"]` on `[data-aad-settings]` page | **Yes, rewrite** — settings page is rebuilt (host/daemon, credentials via `ctx.credentials`, provider diagnostics); toggle semantics fix (`enabledAgentsMode: selected` + empty ≠ all-enabled) needs its own assertion. See `settings.*` below. |
| `session.header-agent` | codex (witness) | `captureSessionHeader`: short turn, badge in session header | **Yes, re-point** — same badge-hook replacement as `agent.select`. |
| `composer.agent-model` | codex (witness) | `captureComposerModel`: native model picker `[data-slot="conversation.input.model"]` + plugin seat interplay | **Yes, rewrite** — in an AAID session the native slot must be *hidden by dynamic gate*; in a standard session it must be *fully restored*. This witness shot becomes half of `native-isolation`. |
| `composer.inherit-agent` | `--all` | `captureComposerInheritAgent`: hand-prepares session, clears remembered pair (localStorage), asserts blank AAID session inherits taught pair | **Yes, rewrite mechanism** — inheritance now from `BindingStore.lastPicked` (persisted server-side), not localStorage pair; clearing step must target the new store. |
| `dashboard.sidebar-agent` | `--all` | `captureSidebarAgent`: sidebar row badge for bound session | **Yes, re-point + add zero-traffic assert** — badge must never fire `/aaid` requests for non-AAID rows (old 404 storm, bug #10); driver should count requests per row type. |
| `install.card` | `--all` (evidence only, **not** in `required.pageCapabilities`) | `captureInstallCard`: bundle detail page screenshot | **Yes, keep as-is** — packaging surface unchanged; stays non-gating unless promoted. |

`capabilityStatus` in `matrix.json` currently marks all 8 fixture capabilities
`required` with notes citing **now-dead file:line anchors**
(`src/host/turns.ts:963`, `control.ts:514`, `prompt-capture.ts`, `adapter.ts:209-215`,
`seats/model-seat.tsx:218`, `client/turn/queue-track.tsx:162`, …). Every one of those
notes must be rewritten with the new owning module, or deleted.

### 2.2 New capability IDs that must be added

Proposed IDs (dot-style to match the matrix; final spelling must be chosen once, in
`matrix.json`, before any driver work):

| Proposed ID | Proves (plan acceptance) | Lane / agents |
|---|---|---|
| `native.isolation` | **Phase 4 one-vote-veto**: open `standard` → `aaid` → `standard`; standard shows native `ModelSelect`, `conversation.input.model.options` (e.g. Agent Teams), `PermissionSelect`; `/` pops native commands+Office skills in <200 ms; **0 requests to `/api/aaid/*`** during standard session; `localStorage` + `agentDefaultModel` contain no `aaid` pollution; standard model list has **0** `aaid` entries. Repeat switch ×10, no duplicate-registration errors (Spike C) | page lane, witness agent; needs request-counting in driver |
| `agent.native-tools` | Native cards with **real stdout**: `bash` card shows actual `uname` output + `[exit code: 0]` (not the command line — old bug #1), `read` card opens file via native `openFile`, `edit`/`write` render native red/green `DiffBlock`; extends/replaces `agent.tools` assertions | codex, claude (+ echo for determinism) |
| `agent.interaction-question` | `AskUserQuestion` renders as native `QuestionComposer`, incl. multi-question/multi-select and **`options: []` free-text** (old bug #8); answer round-trips `{behavior:'allow', updatedInput.answers}` | echo (`question` trigger) + claude |
| `agent.interaction-approval` | Standard tool approval renders native `ApprovalCard` via `conversation.approval.card` factory; `standard` preset's own approval afterwards is untouched (`ApprovalCommand` unharmed, `approval.detail` never registered) | codex, claude, echo |
| `agent.interaction-plan` | 2-button plan → native `PlanReviewPanel` (`plan-review` intent) | claude/codex as offered |
| `agent.interaction-choice` | ≥3-button plan (Claude `ExitPlanMode` 4-key) and ACP multi-option / `kind:'mode'` → DSH-style extended card in `conversation.composer` chain, **no 120 s mid-read timeout flip** (old bug #8) | claude, echo |
| `agent.queue-steer` | While busy: send → steer vs queue by `activeTurnBehavior`; queued row supports edit-refill, steer, interrupt-send, withdraw; exactly **one** queue surface (no native `QueueDock` twin); `agent.queue.update` pushes live (no 15 s poll) | echo (`slow` trigger) |
| `agent.background-stop` | `BackgroundPill` lists real background work from `agent.background_work.update`; Stop actually calls `stopAgentBackgroundWork` (old bug #9 dead button) | codex/claude as offered |
| `agent.context-meter` | 14 px ring from real `contextWindowUsed/MaxTokens`, ≥70 % amber / >90 % red; popover shows USD cost, `sessionMetrics`, account-limit windows | echo (`usage` trigger) + witness |
| `agent.subagent-tree` | Provider subagent appears in native header pill (`SubagentCatalogAction`) with live status/elapsed; click opens in main view **and** `SidebarChatTab`; nested grandchild expands; `paseo_subagent` tool card click jumps to child session (Phase 5) | claude, codex (echo/ACP cannot — matrix must say so) |
| `agent.subagent-interactive` | Paseo-managed child mirrored as `continuable`: follow-up message + interrupt + permission answer inside child session all work; Detach/Archive/Archive-Finished act on the real Paseo agent | claude/codex as offered |
| `agent.fork` | Native TurnTail Branch creates seeded session; first send inherits exact boundary (`buildAgentForkContext` with `boundaryCursor/MessageId` from `BindingStore.turnBoundaries`), same agent/model/mode; not a fake draft paste | witness + claude |
| `agent.rewind` *(re-gated)* | Capability matrix honoured: button rendered iff `supportsRewindConversation/Files/Both`; execution marks truncation boundary in UI and clears memory; ACP/echo asserts **absence** | per-provider gating in matrix |
| `settings.host-config` | Add/edit daemon host (URL, connect/disconnect), credentials land in `ctx.credentials` (never in `cordis.patch.yml`), live status/version shown | page lane |
| `settings.providers` | Provider ready/install diagnostics (`provider.installation.inspect`); `enabledAgentsMode` all-ready vs selected; **unchecking last agent must not become all-enabled** (old bug #10) | page lane |
| `settings.defaults` | Default agent/mode + `activeTurnBehavior` persist and apply to new blank AAID sessions | page lane |
| `settings.volatile-reconnect` | Editing `.volatile()` config (daemon URL / enabled agents) reconnects + refreshes catalog **without DSH restart** | page lane |

Phase 6 (optional, gate only when built — do not add as `required` early):
`hero.worktree` (blank-session worktree/profile/import options),
`changes.review` (right-pane Diff + line review attached to next prompt).
Also implied by Phase 4 but foldable into existing IDs: pre-first-turn
`agent.thinking` + provider feature controls (assert inside `agent.mode-seat`
rewrite), and `agent.handoff` (provider-switch confirmation) — add only if the
setting ships enabled by default.

### 2.3 Exactly where edits will be needed (not made here)

**`acceptance/matrix.json`**
- `$schema-comment` (L2): the `providerRouteFor()` / `aaid-<provider>` derivation
  sentence is abolished (silent adapter, `listModels()=[]`); agents are keyed by
  Paseo provider id only.
- `agents[].promptTools/permissionPrompt/planToolNote` (codex/claude): plan-row
  notes tie to old `todo/write` translation; tools prompt must demand output the
  native-card assertion can check (real stdout), not just `AAID_TOOL_OK`.
- echo agent: `expectedCommands`, `promptQueue`, `promptRewind`, `promptMode*`
  fields — rewind/queue prompts must be re-worded for steer/capability-gated flows.
- `agentCapabilities[]`, `fixtureCapabilities[]`, `pageCapabilities[]`: add §2.2 IDs;
  decide which move from fixture-only to per-agent (subagent/interaction likely
  per-agent with “not offered” handling, like today's `planTool: null`).
- `capabilityStatus{}` notes: every file:line anchor is dead (§2.1); rewrite per
  capability with new module + new hook names.
- `required.pageCapabilities[]`: add `native.isolation`, `settings.*`.
- `markers{}`: `permissionDenied: "permission: denied"` comes from the old custom
  card text — native card denial wording differs; re-derive.
- `timeoutsMs`: add a bound for the <200 ms native `/` assertion (cannot be
  expressed by wall-clock alone — driver's `waitFor` timing); `staleAfterDays`
  images regenerate on first green run.

**`scripts/e2e/screenshots.mjs`** (largest edit surface)
- Session prep: `prepareSession`/`beginCapabilitySession`/`selectAgentModel`/
  `pickAgentRouteRow`/`pickSeatRowOnce`/`openModelMenu`/`describeMenuFor` are built
  around routes `aaid-<kind>\|<model>` in `[data-aaid-model-row]` — the picker is a
  different component now; preset staging (`ensurePreset`, `PRESET_NAME`) stays.
- Read helpers: `readBadge` (`[data-aad-badge]`), `readToolRows`/`planLikeToolRows`/
  `readToolEvidence`/`describeToolRow` (`[data-aad-tool]`), `readPlanEvidence` —
  re-point at native row testids/`data-chat-flow-kind` + tool-card bodies.
- Approval helpers: `findPendingApproval`/`answerOwnApproval`/`denyPendingApproval`/
  `denyUntilSettled`/`answerQuestionCard`/`dismissQuestionCard`/
  `pendingCardLabels` — old driver answers `[data-aaid-approval-verb]`; new driver
  must answer native `ApprovalCard` / `QuestionComposer` / extended choice card,
  scoped to the owning session (stale-card hazards documented at L656–L724 remain).
- `phaseAgent()` dispatch chain: add branches for every §2.2 ID; `FIXTURE_PROMPT_FIELDS`
  map (~L180) gains prompt fields for interaction/subagent/steer triggers.
- `captureAgentUsage/Commands/Queue/Rewind/ModelSeat/ModeSeat`: assertions tied to
  `[data-aaid-metrics]`, `[data-aaid-command-*]`, `[data-aaid-queue]`,
  `[data-aaid-rewind]`, `[data-aaid-model-seat]`, `[data-aaid-mode-seat]` — all
  replaced or re-hooked; `captureComposerInheritAgent` localStorage clearing →
  `BindingStore.lastPicked` clearing.
- New capture fns needed: `captureNativeIsolation` (incl. Playwright request
  interception counting `/api/aaid/*`, `localStorage`/`agentDefaultModel` dumps,
  `/`-latency stamp), `captureAgentSubagentTree/Interactive`,
  `captureAgentInteraction*` (×4), `captureAgentFork`, `captureAgentBackgroundStop`,
  `captureAgentContextMeter`, `captureSettings*` (×4). Judgement code
  (`requiredSet`/`fixtureRequired`/`capabilityStatus` product-gap handling ~L6675+)
  must learn per-provider “not offered” for subagent/rewind/interaction rows.
- The echo fixture agent may need new triggers (subagent **cannot** be faked over
  ACP per selectors `NOTES` — that lane needs real Claude/Codex).

**`scripts/e2e/selectors.mjs`**
- `P0` (`[data-aad-*]` badge/plan/notice/settings/connection/tool/toggle): either
  deleted with the typo hooks or kept only where the new UI deliberately reuses a
  hook — decide per hook; plan Phase 3 mandates unified `data-aaid-*`.
- `A` table: `modelSeat/nativeSeat/modelRow/modelAgent/modeSeat/modeRow/approval/
  approvalVerb/commandList/commandRow/plusRow/metrics/queue/subagents/rewind` —
  every entry names a deleted component; new table must be written against
  `composer-controls`, `interaction-card`, `composer-tracks`, `turn-actions`,
  `settings-page` hooks (to be defined in Phase 3/4 client work).
- `P1.approvalDetail` (`[data-slot="conversation.approval.detail"]`): in the new
  arch this slot must **never** be registered by AAID — its presence in a standard
  session becomes a failure assertion, not a target.
- `LABELS`/`TEXT`/`NOTES`: localized label tables for the old seat menus/cards;
  `NOTES` cite dead `src/client/**` file:lines throughout — rewrite with new anchors.

**`scripts/e2e/overlays.mjs`** — generic blocking-overlay dismissal; expected to
survive unchanged (verify its mask/close selectors still match DSH).

**`scripts/e2e/README.md`** (605 lines) — capability catalogue, hook contracts and
run instructions all reference the old surfaces; rewrite alongside the driver.

**`.github/workflows/acceptance.yml`**
- Matrix-split step (~L496–523): builds `--only` from `agentCapabilities +
  fixtureCapabilities + pageCapabilities` (auto-includes new IDs) but hardcodes
  `agent.error` as Phase B — new lanes (isolation/subagent) need their own phase
  split or the Phase A/B contract in the header comment (L14–35) must be updated.
- Catalog-ready probe (~L798–841): currently waits until `aaid-<provider>` routes
  publish models. **Inverted assumption** — readiness is now “provider models
  published **and** zero `aaid` models visible in the standard preset”; the probe
  and its error title must be rewritten or every run false-fails.
- Echo-fixture + Paseo daemon setup, `AAID_CAPABILITY_COUNT`/summary judge step
  (~L940–1107): required-pair counting derives from the matrix (fine), but the
  summary text enumerates capability families — update for new IDs.
- Publish step writes `docs/acceptance/images/**` back with `[skip ci]`
  (contents: write): first green run of the new lane replaces all 33 PNGs and
  `index.json` (`version` field there still says `0.1.0` vs matrix `version: 1` —
  regenerate, don't hand-edit).

---

## 3. CI gap analysis — what `ci.yml` must add, per Phase

Today `ci.yml` = checkout, Node 22.22.1, `npm ci`, typecheck (host+client), build,
`npm test`, tarball list, bundle head/tail grep. No lint, no banned-import gate, no
size ratchets, no coverage. Because `npm test` globs `test/*.test.mjs`, every new
unit file below is picked up with **zero workflow edits** — the gaps are the gates
that are not expressible as test files today, plus the seams the new tests need.

| Gate | Added in | Pure `node:test` (no DSH/Paseo/network)? | Notes |
|---|---|---|---|
| **Banned-import / banned-API gate**: no `@deepseek-ai/dsh-client-ui-primitives`, `dsh-client-store`, `dsh-client-ui-dockkit` in `src/client/**` or `lib/client.js`; no `appendPluginRecord`, `adoptPreset`, `modelDirectories.select()`, raw `/aaid/api` server registration in `src/**`; `tsdown` `EXTERNAL` ⊆ allowlist | Phase 1 (externals) + Phase 3 (enforced) | **Yes** — extend `client-bundle.test.mjs` allowlist-removal + a source-scan test reading `src/**` text (deterministic, credential-free) | The single highest-value gate: today the bundle test *requires* the banned imports to be legal. Add the `src/` scan as a test so it runs in the existing `npm test` step; optionally mirror with a 3-line `grep` step in `ci.yml` for visibility. |
| **Bundle-size limit**: tighten `lib/client.js < 2 MiB` to a ratchet (e.g. fail if > current +10 % or an absolute budget set at Phase 3), enforced in `client-bundle.test.mjs` | Phase 3 | **Yes** | 2 MiB today is a leak detector, not a budget; record the post-rewrite size as the new ceiling. |
| **File-size / LOC ratchet**: e.g. `src/host/service.ts` ≤300 lines (plan's own bound), no source file >800 lines without an allowlist entry; total `src/**` LOC ceiling trending to plan's 8–11 k | Phase 1 (script), ratcheted Phase 6 | **Yes** — small `node -e`/`wc -l` step in `ci.yml` or a test reading file sizes; pure shell | Prevents regressing to a new `turns.ts` (1,486 LOC) or 7,285-line driver-style monolith in `src/`. Allowlist must name any deliberate exception (turn-driver). |
| **State-machine pure tests** (`ConnectionState`, `SessionBindingState`, `TurnState`, `InteractionState`, `PresetVerdict`): table-driven transitions + illegal-transition rejection + a few hundred-step random-walk properties with seeded RNG | Phase 1 | **Yes** — `src/shared/state-machines.ts` has zero runtime deps by design; import from `lib/shared/state-machines.js` | Cheapest coverage in the whole plan; write before the modules that consume it (§5). |
| **Protocol validation tests**: `src/shared/protocol.ts` action-name single source; `validation.ts` guards reject malformed RPC/SSE frames, wrong-version envelopes, unknown actions (no throw-into-void, no silent coerce) | Phase 1 | **Yes** | Kills the old `'fork'` vs `'forkContext'`, `/aaid/api` vs `/aaid` drift class. |
| **Bindings concurrency tests**: parallel writers serialize, no lost update (catalog-vs-binding race), atomic temp+rename (no temp left behind), corrupt file → empty + report, missing → empty, v1 `state.json` fixture → v2 migration, restart recovery, `lastPicked` + `turnBoundaries` + `lastTodos` persist | Phase 1 | **Yes** — temp-dir `node:test` with injected storage path; concurrency via interleaved async writes, no timers | Direct replacement for `state.test.mjs`; migration fixture JSON must be committed under `test/fixtures/`. |
| **Catalog `enabledAgentsMode` tests**: `selected` + `[]` stays empty (never all-enabled), `all-ready` follows readiness, volatile change re-filters + pushes | Phase 1 | **Yes** — fake provider snapshots into `catalog.ts` | Old bug #10 regression pin. |
| **Transport auth/SSE tests**: registers RPC at `/aaid` via `ctx.connection.register` and SSE at `/api/aaid/stream` via `fetch.register`; unknown action → typed error; SSE honors `write()===false` backpressure + `drain`; disconnect unsubscribes (no leaked listeners); **no raw webServer route registration** | Phase 1 | **Yes, with fakes** — fake `ctx.connection` recorder + fake `res` (`write`/`once('drain')`); the real `/api` auth fence is DSH's, asserted here only as “we registered inside it” | The auth *property* (401 without token on LAN) can only be proven in acceptance; the unit test pins the registration contract. |
| **Config/volatile tests**: new schema defaults, enum rejection (`activeTurnBehavior`), `.volatile()` change → reconnect/refresh callback fired exactly once per change | Phase 1 | **Yes** — fake config emitter | Old bug #10 (`.volatile()` never listened). |
| **Normalizer golden tests**: provider/model/mode/control/timeline/tool-call fixtures → normalized shapes; junk tolerance (ported `model.test.mjs` cases) | Phase 1 | **Yes** — pure JSON fixtures | Precondition for tool-mapper goldens. |
| **Host-pool / client-adapter tests**: credential priority `ctx.credentials` > env > local pid-guarded file; `ensureConnected` before every RPC; `resolveHandle` auto-`attachAgent` on memory miss (restart `UNKNOWN_AGENT` pin); reconnect only broadcasts catalog on snapshot change, session patches stay light | Phase 1 | **Yes, with fake PaseoLink** — scripted link stub, no socket | Requires the link seam to be injectable (constructor param), not a module singleton. |
| **Preset-isolation unit seams**: `PresetVerdict` pure function (`aaid` / non-`aaid` / unknown → fail-open `null`, zero fetches); seat-gate claim/standDown transition table (incl. `MAX_CLAIMS` bound + re-entrancy guard); slash-isolation source wrapping (non-AAID passthrough identity, AAID `matchEnter`→`undefined`) | Phase 2 (verdict) / Phase 4 (gate+slash) | **Yes for the verdict/reducer cores** — they must be extracted as pure functions from the React/DOM shell; the DOM registration itself is acceptance-only | Design requirement: keep gate logic in `src/shared` or pure helpers so `node:test` can reach it via `lib/`. |
| **Silent-adapter tests**: `listModels('aaid') === []` always; `resolveModel` advertises `inputModalities: ['text','image']`; `stream` answers only `session-title`, gracefully ends `compaction`/`auto-review`; `agentDefaultModel` guard never persists `provider:'aaid'` | Phase 2 | **Yes** — fake `ctx.llm`, call adapter directly | Pins the zero-config/no-Key + image-admission behaviours (plan §6). |
| **Tool-mapper golden tests**: one fixture per `ToolCallDetail` kind (11 + `mcp`) → exact DSH wire name, `args`, `meta`, result text; strict regexes: bash `description` non-empty + stdout + `\n[exit code: N]`, read wrapper `<path>…<content>`, edit `diffs` shape, grep/glob `meta.shape`, web `sources`/`statusCode`; clamping noted | Phase 2 | **Yes** — pure function + JSON fixtures in `test/fixtures/tool-mapper/` | The Phase 2 acceptance centrepiece; fails loudly on the old summary-as-stdout bug class. |
| **Turn-driver tests**: scripted fake timelines — multi-step interleaving (no empty tail step), pure-image/pure-file turns, turn-2 does not resend turn-1 attachments, `openAgent` fail → `idle` + retry succeeds (no lock), restart recovery sends **only** new `claimed` (zero history replay), abort keeps streamed text + closes open tool calls with `AbortError`, `turn_failed` cancels pending interaction, source-kind whitelist filters host-injected messages | Phase 2 | **Yes, with injected fakes** — fake `PaseoLink` (scripted timeline), fake `session.append`/`emitAgentEvent` recorder, injected clock for idle timeout | Largest new test file; only possible if turn-driver is built behind those three seams from day one. |
| **Interaction-bridge tests**: 4-way classification table (question incl. `options:[]`, 2-button plan, reducible tool approval, multi-choice incl. 4-key `ExitPlanMode` + `kind:'mode'`); per-session serial queue order; `signal` abort cancels; remote-resolved auto-收起; answers reassembled by `header` | Phase 3 | **Yes** — fake `ctx.userQuestions.ask` recorder + fake `AbortSignal` | No 120 s timer may exist to test — assert no timer scheduled (inject clock, advance virtual time). |
| **Client-bundle zero-banned + single-style tests**: bundle string scan (above); exactly one `<style>` injection site in source | Phase 3 | **Yes (string scan)** / **No (DOM leak)** — actual unload-cleanup needs a DOM: keep DOM proof in acceptance, unit test pins the single injection point + `ctx.effect` cleanup registration by source scan | Do not add jsdom just for this; acceptance covers it. |
| **Subagent-mirror tests**: provider-subagent upsert/remove/incremental-timeline → child-session creation exactly once (reconnect dedup via `BindingStore`), 2-level nesting map, one-shot vs continuable routing, `paseo_subagent` card carries `childSessionId`, Detach/Archive dispatch | Phase 5 | **Yes, with fakes** — scripted `provider_subagents.update` into fake link + fake `ctx.subagents`/session recorder | Real child-session *opening* auth (Spike B outcome) is acceptance-only. |
| **Fork/rewind tests**: seeded-session boundary reverse-lookup table, `buildAgentForkContext` args exact, capability matrix (`supportsRewind*` × provider → render/dispatch/none), `turnBoundaries` survive restart | Phase 5 | **Yes** — fake store + fake link recorder | The capability *matrix* is data — pin it as a table test so a provider-capability change fails visibly. |
| **Packaging tests** (rewritten §1) + tarball step | Phase 6 (kept current throughout) | **Yes** (already pure) | Keep `packaging.test.mjs` and the `ci.yml` inline list generated from one source. |

**Not pure-node-testable (stay in `acceptance.yml`)**: native-isolation slot
standDown timing and `/` <200 ms latency, zero-`/api/aaid` network counting,
real `BashRow`/`ReadRow`/`DiffBlock` rendering and `openFile` clicks, native
`QuestionComposer`/`ApprovalCard`/`PlanReviewPanel` visuals, `<style>` DOM
cleanup on unload, real subagent child opening in main view/sidebar (Spike B),
vendor-CLI stdout truth. Rule of thumb matching today's split: if the assertion
names a DOM node, a wire request, or a vendor binary, it belongs in acceptance;
everything else must be forced behind a fakeable seam and land in `ci.yml`.

---

## 4. Proposed target test layout under `test/`

All files are `node:test` against `lib/` (existing convention), deterministic
(seeded/scripted fakes, injected clocks — no real timers, no network, no
credentials, no `DSH_HOME` leakage beyond `withTempDshHome`). Fixtures are
committed JSON, never recorded live traffic.

| File | One-line purpose (plan acceptance it pins) |
|---|---|
| `test/helpers.mjs` | **Keep.** `ROOT`/`readRepoFile`/temp-home helpers; add `withTempBindings` convenience only if reused ≥3×. |
| `test/fakes.mjs` *(new)* | Shared fakes: scripted `FakePaseoLink`, `ctx.connection`/`ctx.userQuestions`/`ctx.llm` recorders, fake `session.append`+`emitAgentEvent` sink, virtual clock. One fake per seam, reused by every runtime test below. |
| `test/acp-echo.test.mjs` | **Keep verbatim.** External ACP fixture contract (handshake, triggers, byte-count honesty, cancel/mode/usage). |
| `test/fixtures/acp-echo/**` | **Keep.** Deterministic ACP agent + trigger README; add triggers only via README-documented words. |
| `test/fixtures/bindings-v1.json` *(new)* | Frozen old-format `state.json` sample for the migration case in `bindings.test.mjs`. |
| `test/fixtures/tool-mapper/*.json` *(new)* | One golden input+expected pair per `ToolCallDetail` kind (11 + `mcp`), incl. malformed/oversized variants. |
| `test/fixtures/timelines/*.json` *(new)* | Scripted Paseo timeline sequences for turn-driver/subagent-mirror (multi-step, abort-mid-tool, subagent upserts). |
| `test/state-machines.test.mjs` *(new, Phase 1)* | Pure transition tables + illegal-transition rejection for connection/binding/turn/interaction/preset-verdict machines. |
| `test/protocol.test.mjs` *(new, Phase 1)* | RPC/SSE contract: single-source action names, envelope validation, malformed-frame rejection (absorbs the surviving `ids` wire-string cases). |
| `test/bindings.test.mjs` *(new, Phase 1)* | Single-writer concurrency, atomic write/no-temp, corrupt/missing recovery, v1→v2 migration, `lastPicked` inheritance, `turnBoundaries`/`lastTodos` persistence (replaces `state.test.mjs` + `inherit-selection.test.mjs`). |
| `test/catalog.test.mjs` *(new, Phase 1)* | `enabledAgentsMode` semantics incl. empty-selected pin; volatile-driven refresh. |
| `test/transport.test.mjs` *(new, Phase 1)* | Connection-fence registration paths, RPC dispatch errors, SSE backpressure/drain + disconnect cleanup. |
| `test/config.test.mjs` | **Rewrite.** New schema defaults/enums/one-shot-vs-volatile; wrong-type rejection (parallel-tool case deleted). |
| `test/normalizer.test.mjs` *(new, Phase 1; replaces `model.test.mjs`)* | Provider/model/mode/control/agent snapshot junk-tolerance (ported cases) + timeline/capability normalization. |
| `test/host-pool.test.mjs` *(new, Phase 1; replaces `target.test.mjs`)* | Daemon target normalization + pid-guarded local credential (ported) + `ctx.credentials` priority + `ensureConnected`/`attachAgent` recovery. |
| `test/client-bundle.test.mjs` | **Rewrite.** Loader envelope/CJS/no-`node:` kept; **zero** banned `require`s (assert absence); size ratchet tightened from 2 MiB. |
| `test/packaging.test.mjs` | **Keep + rewrite 2 cases.** Exports/tarball/locale/icon/CI-separation kept; preset cases inverted (isolate-skill + persona + runtime row, no tool plane, no `aaid-*` models). |
| `test/silent-adapter.test.mjs` *(new, Phase 2)* | `listModels()=[]`, image modality, session-title-only streaming, default-model guard. |
| `test/tool-mapper.test.mjs` *(new, Phase 2; replaces `translate.test.mjs`)* | Golden mapping of all 11 detail kinds to native-8/`paseo_*` args+meta+text (bash stdout/exit, read wrapper, edit diffs regex-pinned). |
| `test/stream-emitter.test.mjs` *(new, Phase 2)* | Frame sequencing (start/delta/end committed, no empty tail) + per-provider 4-bucket usage incl. cached>prompt pin (ported `tokenUsageOf` cases). |
| `test/turn-driver.test.mjs` *(new, Phase 2)* | Claimed-only sending, attachment no-resend + pure-image/file, open-fail retry, restart no-replay, abort closes tools, `turn_failed` cancels interaction. |
| `test/interaction-bridge.test.mjs` *(new, Phase 3)* | 4-way classification, serial queue, abort/remote-resolve cancellation, free-text `options:[]`, 4-key plan. |
| `test/preset-gate.test.mjs` *(new, Phase 4)* | `PresetVerdict` purity: non-AAID → no session ensure/no fetch; unknown → fail-open null. |
| `test/seat-gate.test.mjs` *(new, Phase 4)* | Claim/standDown transition table over the pure gate core (DOM registration itself is acceptance-only). |
| `test/slash-isolation.test.mjs` *(new, Phase 4)* | Source-wrap identity passthrough for non-AAID; AAID command/skill groups; `matchEnter`/`matchSpace` → `undefined`. |
| `test/log.test.mjs` *(new, Phase 1; absorbs half of `records.test.mjs`)* | `DiagnosticLog` ring bounds/revision/mirror/bad-path cases; on-demand pull, never broadcast. |
| `test/subagent-mirror.test.mjs` *(new, Phase 5)* | Upsert→child-create dedup/reconnect, 2-level nesting, one-shot vs continuable, Detach/Archive dispatch. |
| `test/fork-rewind.test.mjs` *(new, Phase 5)* | Seeded-boundary lookup + fork-context args; rewind capability matrix table; boundary persistence. |
| `test/control-plane.test.mjs` *(new, Phase 4)* | Pure action mapping: model/thinking/mode/options edits, queue edit/steer/interrupt/withdraw, background-stop dispatch (the dead-button pin). |
| `test/locales.test.mjs` *(new, Phase 3, small)* | Single `aaid` namespace, en/zh key parity (replaces the implicit 5-namespace sprawl). |

Deleted with no replacement: `test/ids.test.mjs` (absorbed/written-over in
`protocol.test.mjs` + `tool-mapper.test.mjs`), `test/inherit-selection.test.mjs`
(→ `bindings.test.mjs`), `test/state.test.mjs` (→ `bindings.test.mjs`),
`test/promote-failure.test.mjs` (→ `turn-driver.test.mjs` abort cases),
`test/turns.test.mjs` (→ `stream-emitter.test.mjs` + `turn-driver.test.mjs`),
`test/translate.test.mjs` (→ `tool-mapper.test.mjs`), `test/model.test.mjs`
(→ `normalizer.test.mjs`), `test/target.test.mjs` (→ `host-pool.test.mjs`),
`test/records.test.mjs` (→ `log.test.mjs` + deletions).

---

## 5. First failing tests to write before implementation (TDD order)

Write these **red first** (importing the not-yet-existing `lib/` module fails the
suite — that is the point), in this order. Phase 1 before Phase 2: the driver
cannot be tested until its store, protocol and link seams exist as contracts.

**Phase 1**

1. `test/bindings.test.mjs` — concurrent writes lose nothing; atomic-write leaves
   no temp file; corrupt file → empty + reported; `bindings-v1.json` migrates to
   v2 keeping `paseoAgentId`s; `lastPicked` round-trips. *(Kills the dual-write race.)*
2. `test/state-machines.test.mjs` — every legal transition accepted, three named
   illegal ones rejected (binding without `paseoAgentId`, `streaming`→`idle`
   skipping settlement, interaction resolved twice). *(Pure; pins the vocabulary
   every later module must speak.)*
3. `test/protocol.test.mjs` — action-name constants are the only spellings;
   malformed RPC/SSE payloads rejected with typed errors, never coerced.
4. `test/catalog.test.mjs` — `enabledAgentsMode:'selected'` with `[]` stays empty
   after a snapshot refresh (old bug #10).
5. `test/transport.test.mjs` — registers exactly `/aaid` RPC + `/api/aaid/stream`
   SSE on the fake connection fence; `write()===false` pauses until `drain`;
   disconnect removes the subscription. *(No raw `/aaid/*` webserver route.)*
6. `test/config.test.mjs` (rewrite) — new defaults; `activeTurnBehavior:'bogus'`
   rejected; volatile emitter fires reconnect callback once per change.
7. `test/normalizer.test.mjs` — ported junk-tolerance cases + `mcp:{server,tool}`
   and `capabilities` normalization.
8. `test/host-pool.test.mjs` — credential priority order; pid-disagreeing local
   credential never sent; memory-miss handle triggers `attachAgent` (restart pin).

**Phase 2**

9. `test/silent-adapter.test.mjs` — `listModels('aaid')` deep-equals `[]` for every
   input; image modality present; non-title purposes end gracefully. *(The
   zero-interference keystone: if this is green, nothing can leak into the
   native model picker from this side.)*
10. `test/tool-mapper.test.mjs` — bash golden: result text contains the command's
    **stdout** and `\n[exit code: 1]`, `args.description` non-empty; read golden:
    body matches the `<path>/<type>/<content>` wrapper; edit golden: `meta.diffs`
    exact. *(Highest-value red in the rewrite: old bug #1 can never recur silently.)*
11. `test/preset-gate.test.mjs` — verdict function: `standard`→`null` verdict with
    **zero** session-ensures recorded on the fake store; unknown→fail-open.
12. `test/turn-driver.test.mjs` (written incrementally, in this sub-order):
    a. claimed-only: turn 2 sends only turn-2 blocks (attachment byte-count in the
       fake link's recorded payload equals turn-2's, not turn-1's);
    b. pure-image first message completes (no hang — virtual clock advances past
       idle bound and the turn has already settled);
    c. `openAgent` throws once → state back to `idle`, retry creates successfully;
    d. restart: driver rebuilt over same fake store sends **zero** replayed prompts;
    e. abort mid-tool: open `tool/call` receives a `tool/result` with
       `AbortError/interrupted` and previously streamed text is committed;
    f. `turn_failed` with a pending interaction → interaction aborted, no dangling ask.
13. `test/stream-emitter.test.mjs` — interleaved text/tool/text yields exactly two
    steps (no empty tail), and cached>prompt per provider semantics never yields
    negative buckets (ported pin from `turns.test.mjs`).

Only after 1–13 are green should Phase 3 begin; its first reds are the
`client-bundle.test.mjs` banned-require inversion and
`interaction-bridge.test.mjs` classification table (same pattern).

---

## Appendix — evidence anchors

- Old-audit bug list: `docs/REFACTOR_PLAN.md` §1.2 (bugs #1–#10 referenced above).
- Target module tree & §4.1 deletions: plan §4 / §4.1. Phase acceptance criteria:
  Phase 1 L318–322, Phase 2 L378–381, Phase 3 L414–417, Phase 4 L464–470,
  Phase 5 L508–511, Phase 6 L532–536; Definition of Done: L555–566.
- Current gates: `.github/workflows/ci.yml` (91 lines, one job);
  `acceptance.yml` matrix-split L496–523, catalog probe ~L798–841, judge ~L940+.
- Dead-hook evidence: `scripts/e2e/selectors.mjs` `P0` L82–111 (`[data-aad-*]`),
  `A` L126–212; banned-allowlist evidence: `test/client-bundle.test.mjs`
  `PLATFORM_REQUIRES` + `tsdown.config.mjs` `EXTERNAL`.
