# Acceptance Specification: Reproducing Paseo's Coding Agents with DSH as the Client (v0.2.0)

**English** · [中文（基准版）](ACCEPTANCE.zh.md)

> **This document is an acceptance specification, not release notes.** It defines what it means for "Paseo's coding agents inside DSH's native UI" to be done, and it assigns a screenshot and an assertion to every capability. The verdict is based **only on screenshots of DSH's own UI produced by real instances in GitHub Actions**; a missing screenshot means the capability is unverified, and placeholder art, diagrams or hand-composed images never count as evidence.

---

## 0. One-sentence conclusion and scope

**In one sentence**: the goal of v0.1.0 is that inside DSH's own Web UI you can pick an external coding agent (Codex / Claude Code / …) the way you do in Paseo and talk to it, with the **14 classes of interaction a conversation needs** (create session, send, stream text, reasoning, tool cards, permission questions, interrupt, errors, resume, status) carried entirely by DSH's native chat / tool / approval UI, with no hand-drawn fake surface anywhere on screen.

| Item | Value | Source |
| --- | --- | --- |
| Plugin version | `0.1.0` (`package.json:2`) | `package.json` |
| DSH baseline | `0.2.2-rc.5` | `package.json:41` (`engines.dsh`) |
| Paseo baseline | `0.20.2` (`@getpaseo/client` / `@getpaseo/protocol`) | `package.json:52-53` |
| Acceptance scope | "conversation-essential" capabilities plus display surfaces **carried by native components** (tool cards, plan rows, notice rows) | `docs/research/paseo-capabilities.md` §5.2 |
| Explicitly excluded | MCP injection, extra system prompts, the Paseo-style workbench (side-by-side agents, terminals, queues, worktrees, archiving, orchestration) | `docs/ARCHITECTURE.md` ADR-009 |
| Evidence form | `docs/acceptance/images/<capability-id>--<agent>.png`, produced on real instances by `.github/workflows/acceptance.yml`; branch runs commit them back | §3, §6 |
| Capability entries | 110 (`C.1.1` … `C.8.15`), each landing in the capability table in §2 | `docs/research/paseo-capabilities.md` §1 |

**About the images (important)**: the images in §3.5 are produced by `acceptance.yml` on real instances and, on **branch runs**, committed and pushed back to the current branch with `[skip ci]` in the message, so they render on GitHub. **Until the first successful branch run these images do not exist and their links render broken — which is exactly the statement "this capability is not verified yet".** Never substitute placeholder art, diagrams or tool-composited images for a real screenshot; a fake image with the right caption is worse than a missing one.

---

## 1. Verdict criteria

A capability is **PASS** only when every condition below holds. If any fails, the verdict is **unverified** (`FAIL` or `UNVERIFIED`); "basically passes" is not a verdict.

1. **The screen is DSH's own UI.** The browser is on the URL `dsh --profile web` prints — `dsh web: http://127.0.0.1:<port>/?token=…` (`docs/ci-harness.md` §5.3) — with no iframe, no plugin-injected HTML document and no shell that replaces DSH's frontend assets.
2. **No mock.** The agent process behind the screenshot is a real child process: Codex is `codex app-server`, Claude Code is the `claude` executable, the fixture agent is the repository's own ACP echo process; they are spawned by a **real running Paseo daemon** (`0.20.2`), not by a fake implementation swapped in for tests.
3. **No stand-in model.** Real agents call the real LLM gateway `https://ai.cgxyserver.xyz` model `DeepSeek-V4.1-Flash` (the key appears only as `secrets.AAID_LLM_API_KEY`); the fixture agent calls no model, but it still travels the exact same daemon → plugin → DSH event chain as a real agent.
4. **The capability → native component mapping is explicit.** Every screenshot points to capability IDs in §2, and each ID's "DSH carrier" column names the slot / native component / event with a `src/` or DSH-source reference. The screenshot must show the native elements listed in that row of §3.
5. **Every screenshot is traceable to an agent and an artifact.** `docs/acceptance/images/index.json` and the per-image `.meta/<capability>--<agent>.json` record `capability`, `agent`, `runId`, `headSha`, `versions`, `gateway`, `viewport`, `assertions` (§3.2). An image without that metadata is not evidence.
6. **Screenshot and assertion hold together.** The screenshot proves "the user can see it"; `assert.*` (§3.4) proves "the semantics are right". A row with only one of the two is recorded as `截图验证` (screenshot-verified) or `断言验证` (assertion-verified) per its status column; a row with neither is unverified.
7. **Verdicts come from server-side facts, not wishes.** A tool card in the screenshot must come from `tool/call` + `tool/result` events really committed to the DSH session log (ADR-004), and a plan row from a real `aaid/plan` record (ADR-007); the client may never synthesize a row just for the screenshot.
8. **Skipped means unverified.** With no secret, an unhealthy gateway, or an agent not selected, the affected rows are `UNVERIFIED` and the Job Summary marks them ⚠️; they are never shown as passing (`docs/research/ci-harness.md` §9.5).

---

## 2. Capability table (110 entries)

### 2.1 Status values

| Status | Meaning |
| --- | --- |
| `必测(v0.1.0)` | Must pass in v0.1.0; without it the conversation loop does not close (`docs/research/paseo-capabilities.md` §5.2 "conversation-essential" plus first-message forwarding). |
| `截图验证` | Implemented in v0.1.0 and proven directly by a §3 screenshot, but not required for the loop. |
| `断言验证` | Implemented in v0.1.0 and proven by `assert.*` (§3.3) or unit tests; no dedicated screenshot. |
| `延后(v0.2+)` | Not implemented in this version, deferred by `docs/research/paseo-capabilities.md` §5.3; outside this version's verdict. |
| `不做(设计决定)` | Decided against by an ADR, or not applicable to a DSH client; outside this version's verdict. |
| `必测(v0.2.0)` | **Added with v0.2.0.** The surface the shot photographs landed with the v0.2.0 control plane, so the row gates the verdict exactly like a v0.1.0 row. The chain each one proves is named in its §2 row and in `matrix.capabilityStatus[<capability>].note`; a red run whose only failures are these rows means the newly landed surface is not doing what its own code says. |
| `待产品(v0.2.0)` | **Mechanism, currently unused (0 rows).** A row still waiting for the surface it photographs: `matrix.capabilityStatus` marks it `product-gap`, so the run captures what it can, reports it under **Pending** in the Job Summary and in `images/index.json`, and does **not** gate the verdict. Flipping that row to `required` makes the same shot gating with no code change — that flip was applied to all eight v0.2.0 rows once the control plane landed. |

### 2.2 Evidence abbreviations

| Abbreviation | Expansion |
| --- | --- |
| `protocol:` | `ref/paseo/packages/protocol/src/` |
| `app:` | `ref/paseo/packages/app/src/` |
| `server:` | `ref/paseo/packages/server/src/server/` |
| `D:` | This repository's source, relative to the repo root |
| `DSH:` | Source inside the installed DSH `0.2.2-rc.5` package (`@deepseek-ai/<pkg>/src/…`) |
| `ref/paseo/…` | The **upstream** Paseo checkout of version `0.20.2` (<https://github.com/getpaseo/paseo>); it is not vendored here, so `ref/paseo/packages/x.ts:12` means "that file, line 12, in the 0.20.2 tag" |
| `S§` | `docs/research/dsh-native-surfaces.md` section |
| `K§` | `docs/research/dsh-packaging.md` section |
| `H§` | `docs/research/ci-harness.md` section |

### 2.3 Session creation

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.1.1 Select host | Sidebar host picker lists connected daemons; "Connecting to {host}..." when offline (`protocol/messages.ts:4279-4300`, `app/host-status-dot.tsx`) | No host picker: one address in `Config.daemonUrl` (`D:src/host/config.ts:24-25`, `D:src/shared/ids.ts:28`), connection state on the plugin settings page (`D:src/shared/api.ts:75-90`). ADR-002: one Host owns one daemon | — | `不做(设计决定)` |
| C.1.2 Select project (cwd) | New-session Project picker (`protocol/messages.ts:1625`, `:1203-1227`, `app/screens/new-workspace-screen.tsx`) | Native DSH workspace/cwd; the adapter reads `session.header.cwd` and passes it as Paseo `AgentSessionConfig.cwd` (`D:src/host/turns.ts:925-929`). ADR-003/005 | `assert.cwd` (inside the `agent.select--*` flow) | `必测(v0.1.0)` |
| C.1.3 Select agent (provider) | Provider segment of the model browser (`protocol/agent-types.ts:135-154`, `app/components/model-browser.tsx:1976`) | Native model picker grouped by provider (ADR-008); route `aaid-<agent>` (`D:src/shared/ids.ts:12-13`), candidates from `Config.enabledAgents` (`D:src/host/config.ts:42`) | `settings.enable-agent--all`, `composer.agent-model--all` + `assert.provider-routes` | `必测(v0.1.0)` |
| C.1.4 Select model | Model row (`app/components/model-browser.tsx:852`), catalog from `AgentModelDefinition` (`protocol/agent-types.ts:96-103`) | Native model picker; `listModels(provider)` builds from the daemon catalog (`D:src/host/adapter.ts:83-118`), `resolveModel` supplies the context window (`D:src/host/adapter.ts:129-162`) | `composer.agent-model--all` + `assert.model-catalog` | `必测(v0.1.0)` |
| C.1.5 Select thinking level (at creation) | Thinking-level selector on the model row (`protocol/agent-types.ts:101-102`) | v0.1.0 always uses the model default; levels are only visible in `listModels().reasoning.efforts` (`D:src/host/adapter.ts:100-116`), the creation flow does not offer a choice | — | `延后(v0.2+)` |
| C.1.6 Select mode (at creation) | Mode segment (`protocol/agent-types.ts:80-87`, `protocol/messages.ts:1068-1069`) | **Read-only display**: `Config.defaultModes` is applied at creation (`D:src/host/config.ts:44-47`), and the live mode is projected through `AaidSessionView.binding.modeId` (`D:src/shared/api.ts:99-106`) into the session-header badge; no creation-time selector | `settings.enable-agent--all` + `assert.mode-readonly`, `assert.settings` | `必测(v0.1.0)` |
| C.1.7 Select isolation (worktree) | New-worktree option (`protocol/messages.ts:2045-2061`) | The Paseo workbench is not carried over; isolation is whatever the DSH workspace provides. ADR-009 | — | `延后(v0.2+)` |
| C.1.8 Select start ref | Base branch/ref (`protocol/messages.ts:2045-2061`) | Same as above | — | `延后(v0.2+)` |
| C.1.9 Select launch target (Chat/Terminal) | Launch target in the new-session screen (`app/screens/new-workspace-screen.tsx`) | DSH has no "launch target" concept, only sessions | — | `不做(设计决定)` |
| C.1.10 First message / images / attachments at creation | `initialPrompt`, `images`, `attachments` (`protocol/messages.ts:1512`, `:2089`) | Text half: the composer's first user message is forwarded by the first `stream()` (`D:src/host/turns.ts:824-843`, ADR-005). The image/attachment half is not implemented, see C.8.4–C.8.6 | `agent.stream--*` + `assert.first-message` | `必测(v0.1.0)` (image/attachment half deferred) |
| C.1.11 Quick create from an agent profile | Profiles segment creates a session in one click (`server/agent/agent-profile.ts:11-34`) | DSH agent preset "AAID 模式" (`presets/aaid.patch.yml:42-51`, `D:src/shared/ids.ts:16`); the preset fixes only the composition (no tools/prompts, ADR-009), while provider+model come from the native model picker and its inheritance (ADR-008) | `agent.select--*` + `assert.preset-listed` | `截图验证` |
| C.1.12 Import an existing provider session | Provider session listing (`supportsSessionListing` in `protocol/agent-types.ts`) | Provider-native sessions are not imported; the DSH session log is the only history | — | `延后(v0.2+)` |
| C.1.13 Async creation receipt | `agent.create.request/update/response` (`protocol/messages.ts:2096`, `:5928`, `:5940`) | `openAgent()` inside the first `stream()` (`D:src/host/turns.ts:827-850`); state projected by `AaidSessionView.status` (`D:src/shared/api.ts:107-109`) → session-header badge `[data-aad-badge][data-aad-status]` | `assert.create-receipt`, `assert.badge-status` | `必测(v0.1.0)` |
| C.1.14 Last selection inherited by a new conversation | A new conversation starts on the provider/model used last, without opening the picker (`app/src/hooks/use-provider-selection.ts`, `app/src/screens/new-workspace/*`) | `src/shared/inherit-selection.ts` (pure rule: blank Session + preset `aaid` + current route is not `aaid-*`) mounted by `src/client/inherit-selection.ts` through the shared model directory `ctx.modelDirectories.directoryFor(id).select(...)`, remembered in `localStorage['all-agents-in-dsh:last-selection']` (ADR-011) | `composer.inherit-agent` | `必测(v0.1.0)` |

### 2.4 Messages and streaming

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.2.1 Send text | Enter in the composer, optimistic pending bubble (`protocol/messages.ts:1506-1514`, `:1681`, `app/composer/actions.ts:214-310`) | Native composer → `LlmAdapter.stream()` (ADR-003/005, `D:src/host/adapter.ts:163-171`) | `agent.stream--*` + `assert.stream-marker` | `必测(v0.1.0)` |
| C.2.2 Streaming text | Text revealed incrementally (`protocol/agent-types.ts:477-534`, `app/hooks/use-revealed-text.ts`) | `text-delta` blocks (`D:src/host/turns.ts:376-379`) → native streaming markdown; badge `data-aad-status="running"` | `agent.stream--*` + `assert.badge-status` | `必测(v0.1.0)` |
| C.2.3 User message bubble | Bubble text/collapse/images (`protocol/agent-types.ts:456-462`, `app/components/message.tsx:450`) | Native user chat node (`conversation.chat.node` key=`user`, `DSH:dsh-client-ui-chat/src/client/chat/register-node-renderers.ts:42`) | `agent.stream--*` + `assert.stream-marker` | `必测(v0.1.0)` |
| C.2.4 Assistant message (Markdown) | Headings/lists/tables/code highlight + copy (`protocol/agent-types.ts:463`, `app/components/message.tsx:1093`) | Native assistant step + markdown renderer (`conversation.chat.node`, `DSH:…register-node-renderers.ts:57-89`) | `agent.stream--*` + `assert.stream-marker` | `必测(v0.1.0)` |
| C.2.5 Reasoning | Collapsed thought row (`protocol/agent-types.ts:464`, `:202`, `app/agent-stream/view.tsx:809`) | `reasoning-delta` (`D:src/host/turns.ts:364-379`) → native collapsed reasoning row (`conversation.chat.reasoning.content` / `.body`, `DSH:…register-node-renderers.ts:33-38`) | `agent.stream--*` + `assert.reasoning` | `必测(v0.1.0)` |
| C.2.6 Turn collapse / summary row | Summary line "Worked for … edited 3 files …" (`app/agent-stream/turn-collapse/summary-line.tsx:13`, `app/tool-calls/detail-level/overview/model.ts:9-23`) | DSH's native turn-process collapse has different semantics; the Paseo summary line is not reproduced | — | `延后(v0.2+)` |
| C.2.7 Turn footer (duration / metrics / copy / fork) | Footer + metrics hover card + Copy turn + Fork (`app/components/message.tsx:676`, `:916`, `app/components/turn-metrics.tsx:32`) | The native turn tail (usage/copy) comes free with the native chat; metrics rows and fork are deferred to C.7.3 / C.6.8 | `assert.usage` (usage only) | `延后(v0.2+)` |
| C.2.8 Interrupt the current turn | Stop/Interrupt; `turn_canceled` ends the turn (`protocol/messages.ts:2231-2235`, `protocol/agent-types.ts:508`) | Composer Stop → `options.signal` → close the open block → daemon `cancel` → **throw** the abort (`D:src/host/turns.ts` `throwAbort`, ADR-005): a graceful `aborted` finish would make DSH record an empty attempt and drop what the person already saw | `agent.interrupt--*` + `assert.interrupt` | `必测(v0.1.0)` |
| C.2.9 Steer (inject while running) | Send while running and merge into the active turn (`protocol/messages.ts:1490-1491`, `server/agent/agent-sdk-types.ts:868`) | Not implemented; DSH has no "merge into the active turn" semantics | — | `延后(v0.2+)` |
| C.2.10 Queued messages | Queue track above the composer (`protocol/messages.ts:2314-2378`) | Not implemented (DSH has no queue track) | — | `延后(v0.2+)` |
| C.2.11 Edit/withdraw a queued row | Queue row Edit/Cancel (`protocol/messages.ts:2365-2371`) | Not implemented | — | `延后(v0.2+)` |
| C.2.12 Scroll up through history | Load an older timeline page at the top (`protocol/messages.ts:2264-2279`, `:2392`) | The DSH session log is the authoritative history; native scrolling/pagination, and row count/order are stable across reloads | `assert.history-stable` (after reopening the session) | `断言验证` |
| C.2.13 Timeline sync status | "Couldn't refresh agent history. Retrying…" strip (`protocol/messages.ts:2394-2401`, `app/timeline/sync-status.tsx`) | Plugin SSE projection (`/aaid/events`, `D:src/host/service.ts:44-45`, `:373-402`) plus connection-kind notice rows (`D:src/host/sink.ts:124-131`) | `agent.error--*` + `assert.sse-reconnect` | `截图验证` |
| C.2.14 Send deduplication | Reconnect dedupes on `clientMessageId` (`protocol/messages.ts:1510`, `:4302`) | DSH session-log message identity plus the adapter cursor; nothing is forwarded twice (`D:src/host/turns.ts:824-843`) | `assert.no-double-send` | `断言验证` |

### 2.5 Tool calls and content

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.3.1 Tool card (single) | Icon + name + summary; running shimmer, failed in red (`protocol/agent-types.ts:364-401`, `app/components/message.tsx:2064`) | Synthetic tool names `aaid_*` (`D:src/shared/tools.ts:19-33`) plus real `tool/call` / `tool/result` events (ADR-004); keyed `conversation.chat.node` renderer | `agent.tools--*` + `assert.tool-cards` | `必测(v0.1.0)` |
| C.3.2 Grouped tool cards | Consecutive calls merged with a counter row (`app/tool-calls/detail-level/grouping.ts:6-35`, `overview/model.ts:9-64`) | DSH grouping semantics differ; the Paseo counter row is not reproduced | — | `延后(v0.2+)` |
| C.3.3 shell / command | Command plus terminal-style output (`protocol/agent-types.ts:265-272`, `app/tool-call-details.tsx:169`) | `aaid_shell` (`D:src/shared/tools.ts:51-57`) → native tool card `[data-aad-tool="shell"]` | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.4 read / file read | Path plus numbered content (`protocol/agent-types.ts:273-279`, `app/tool-call-details.tsx:466-525`) | `aaid_read` (`D:src/shared/tools.ts:60-66`) | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.5 edit / file edit | Unified diff with red/green lines (`protocol/agent-types.ts:280-286`, `app/tool-call-details.tsx:153`) | `aaid_edit` (`D:src/shared/tools.ts:69-75`) → native diff rendering | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.6 write / file write | Path plus full written content (`protocol/agent-types.ts:287-291`) | `aaid_write` (`D:src/shared/tools.ts:78-82`) | `agent.tools--*` (same shot shows write and edit) | `截图验证` |
| C.3.7 search | grep hits / file list / web results (`protocol/agent-types.ts:292-309`, `app/tool-call-details.tsx:315`) | `aaid_search` (`D:src/shared/tools.ts:92-101`) | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.8 fetch | URL + status code + bytes + body (`protocol/agent-types.ts:310-319`, `app/tool-call-details.tsx:269`) | `aaid_fetch` (`D:src/shared/tools.ts:104-111`) | `agent.tools--*` + `assert.tool-cards` | `截图验证` |
| C.3.9 worktree_setup | Branch plus step log (`protocol/agent-types.ts:320-335`) | The plugin never creates a worktree (ADR-009), so this detail never occurs | — | `不做(设计决定)` |
| C.3.10 sub_agent | Sub-agent type plus child-session entry (`protocol/agent-types.ts:336-347`, `app/subagents/`) | `aaid_task` is defined (`D:src/shared/tools.ts:114-120`) but v0.1.0 renders no child-session entry | — | `延后(v0.2+)` |
| C.3.11 plain_text | Custom label plus body (`protocol/agent-types.ts:348-353`, `app/tool-call-details.tsx:510-514`) | The `aaid_tool` generic card carries plain_text/unknown details (`D:src/shared/tools.ts:123-130`, `D:src/host/translate.ts:249-253`) | `assert.generic-card` | `断言验证` |
| C.3.12 plan detail (tool-level plan) | Plan card in Markdown (`protocol/agent-types.ts:354-357`, `app/components/plan-card.tsx:26`) | Plan snapshot → `plugin:all-agents-in-dsh/plan` record (`D:src/shared/events.ts:27-28`, `:80-86`; `D:src/host/translate.ts:188-195`, `:255-270`; ADR-007) | `agent.tools--*` + `assert.plan-row` | `截图验证` |
| C.3.13 unknown + Paseo tool catalog | Structured field tables for Paseo's own tools (`protocol/agent-types.ts:358-361`, `protocol/paseo-tool-presentation/catalog.ts`) | Not applicable: Paseo's own tool catalog is not carried over (ADR-009); unknown details go through `aaid_tool` (see C.3.11) | — | `不做(设计决定)` |
| C.3.14 MCP tool naming | `server.tool` naming (`protocol/agent-types.ts:604-607`, `protocol/tool-call-display.ts:152-158`) | No MCP injection into external agents (ADR-009), so there is no MCP tool name to render | — | `不做(设计决定)` |
| C.3.15 todo / task list card | "Tasks 2/5" with per-item status (`protocol/agent-types.ts:439-445`, `:466`, `app/components/message.tsx:1615`) | `todo` items → plan snapshot rows (`D:src/host/translate.ts:255-270`, ADR-007); native typography, not a pixel copy of Paseo | `agent.tools--*` + `assert.plan-row` | `截图验证` |
| C.3.16 Tool error | Failed card with a red Error section (`protocol/agent-types.ts:387-390`, `app/tool-call-details.tsx:526`) | Synthetic result `isError` (`D:src/host/translate.ts:249-253`) → native failed card + `[data-aad-tool="<kind>"][data-aad-tool-status="failed"]` | `assert.tool-error` | `断言验证` |
| C.3.17 Placeholder while details are missing | Skeleton / "No additional details" (`app/tool-call-details.tsx:550`) | Native running-state skeleton + `[data-aad-tool="<kind>"][data-aad-tool-status="running"]` | `assert.tool-cards` (running state) | `断言验证` |
| C.3.18 TODO dock (native checklist projection) | `todo` items with per-item status, "Tasks 2/5" progress summary (`protocol/agent-types.ts:439-445`, `app/components/message.tsx:1615`) | **v0.2.0**: the agent's todo snapshot is written as DSH's own `todo/write` session event (`D:src/host/native-events.ts:67`, `D:src/host/session-structures.ts:67-98`), and the rendered surface is DSH's native dock in the composer zone (`conversation.input.dock` → `DSH:dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70-101`: `[data-testid="todo-panel"]`, `button[aria-expanded]`, `li[data-status]`), not a plugin-drawn row. The bridge must re-assert the list at every `turn/start`, because DSH clears the `todos` projection there while the external agent's plan is state of its own process. Row text comes from the plan entry; the ACP wire only carries `completed` / not, so the `in_progress` state is proven by a provider that reports real statuses (Codex), not by the fixture | `agent.todo--echo` + `assert.todo-dock` | `必测(v0.2.0)` |

### 2.6 Permissions and approval

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.4.1 Tool permission card | Standalone card at the top of the timeline (`protocol/agent-types.ts:552-566`, `protocol/messages.ts:667`, `app/agent-stream/view.tsx:1556`) | `ctx.userQuestions.ask({ intent:{kind:'approval',approve,reject[,always]} })` (`D:src/host/permissions.ts:71-75`, `:112-137`, ADR-006) → DSH's native **question card** (`dsh-client-ui-user-questions` injected into `conversation.composer`, root `[data-question-key]`; the title comes from the question text and the button labels from `intent.approve`/`intent.reject`). The approval slot `conversation.approval.card` belongs to DSH's own tool-approval chain (`dsh-client-ui-approval`); this plugin produces none of those events and deliberately does not use it (ADR-006) | `agent.permission--*` + `assert.approval-card` | `必测(v0.1.0)` |
| C.4.2 Generic two buttons (Deny/Accept) | Two buttons, Accept primary / Deny danger (`protocol/agent-types.ts:544-550`, `app/agent-stream/view.tsx:1586-1605`) | The native question card's two option buttons (labels are `intent.approve` / `intent.reject`); `normaliseActions` guarantees at least one allow and one deny (`D:src/host/permissions.ts:91-107`) | `agent.permission--*` + `assert.approval-card` | `必测(v0.1.0)` |
| C.4.3 Provider option buttons (incl. Always allow) | One button per provider option (`protocol/agent-types.ts:544-550`, `server/agent/providers/acp-agent.ts:4938-4942`) | Provider actions map to the native question card's options and `intent.always` (`D:src/host/permissions.ts:112-137`); the button shape is DSH's native question-card option, not a pixel copy | — | `延后(v0.2+)` |
| C.4.4 Plan approval | Plan card + Reject/Implement (`protocol/agent-types.ts:540`, `:544-550`, `app/components/plan-card.tsx:26`) | The AAID preset mounts no plan-mode, so there is no plan-approval entry | — | `延后(v0.2+)` |
| C.4.5 Question form (agent asks back) | Single/multi choice + Other form (`protocol/agent-types.ts:557`, `app/components/question-form-card.tsx:334`) | Only approval-kind questions are bridged (ADR-006); question-kind is not | — | `延后(v0.2+)` |
| C.4.6 Mode switch request | Same card seat, buttons are mode options (`protocol/agent-types.ts:540`, `server/agent/providers/acp-agent.ts:4919`) | `kind:"mode"` is not bridged | — | `延后(v0.2+)` |
| C.4.7 Once vs always | Provider supplies three buttons plus persistence semantics (`protocol/agent-types.ts:544-550`) | The `always` label maps into the approval intent (`D:src/host/permissions.ts:118-121`, `:128-136`) and renders as the question card's third option | `assert.approval-card` (P2 copy check for the always option) | `断言验证` |
| C.4.8 Permission responder API | Submit → spinner → card disappears (`protocol/messages.ts:646-666`, `server/agent/permission-response.ts:31-38`) | `decisionFrom` (`D:src/host/permissions.ts:246-262`) maps the selected label back to an action id, then `link.respondToPermission` (`D:src/host/turns.ts:741`) → the card disappears and the turn continues | `assert.approval-resolved` | `断言验证` |
| C.4.9 Unattended auto-deny | Hub/sub-agent contexts auto-rewrite and deny (`server/agent/unattended-permission-policy.ts:19-51`) | DSH has no unattended hub; the policy is not copied, and ADR-006 keeps DSH approval semantics separate | — | `不做(设计决定)` |
| C.4.10 "Always allow" protocol seat (no UI) | `suggestions`/`updatedPermissions`; the app never consumes them (`protocol/agent-types.ts:563`, `:572-574`) | Even Paseo's own UI does not consume them; nothing to reproduce | — | `不做(设计决定)` |

### 2.7 Control plane (model / mode / thinking / queue)

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.5.1 Switch model | Model name under the composer switches (`protocol/messages.ts:2431-2437`, `protocol/agent-types.ts:494`) | The native model picker changes `options.model`; the next step goes through `reconcile()` (`D:src/host/turns.ts:856-890`) | `assert.model-switch` | `断言验证` |
| C.5.2 Switch mode (approval mode) | Shield icon switches mode (`protocol/messages.ts:2410-2416`, `protocol/agent-types.ts:488-493`) | The Host has a `setMode` action (`D:src/host/service.ts:245-253`), but this version has no UI entry and does not accept it | — | `延后(v0.2+)` |
| C.5.3 Switch thinking level | Thinking control next to the model name (`protocol/messages.ts:2452-2458`, `protocol/agent-types.ts:495-499`) | `reconcile()` can `setThinking` (`D:src/host/turns.ts:880-890`); no UI entry in this version | — | `延后(v0.2+)` |
| C.5.4 Provider custom composer controls | toggle/select written back to options (`protocol/agent-types.ts:180-193`, `app/composer/agent-controls/control-items.tsx:20-70`) | No Paseo-style composer controls; agent+model live entirely in the native model picker (ADR-008) | — | `不做(设计决定)` |
| C.5.5 Switch agent mid-conversation | Handoff marker "Switched from Claude to Codex" (`protocol/messages.ts:2538-2556`, `protocol/agent-types.ts:420-437`) | No handoff; switching agents means a new session (the `dashboard.sidebar-agent--all` shot proves cross-agent availability) | — | `延后(v0.2+)` |
| C.5.6 Reload the session (refresh) | Re-fetch the agent snapshot (`protocol/messages.ts:2225-2229`) | Page reload plus `/aaid/session` projection replay (`D:src/host/service.ts:357-366`) | `assert.reload` | `断言验证` |
| C.5.7 Rewind | Rewind conversation/files (`protocol/messages.ts:2519-2526`, `protocol/agent-types.ts:204-206`) | Not implemented; the DSH session log is not truncatable | — | `延后(v0.2+)` |
| C.5.8 Stop one background task | Stop on a background-task row (`protocol/messages.ts:2306-2312`) | Background tasks are not surfaced (see C.8.13) | — | `延后(v0.2+)` |
| C.5.9 Batched config apply | `agent.config.apply` (`protocol/messages.ts:2495-2500`) | No UI; plugin configuration is a profile patch plus the settings page | — | `不做(设计决定)` |
| C.5.10 Unattended mode | Pick an `isUnattended` mode (`protocol/agent-types.ts:86`, `protocol/provider-manifest.ts:336-345`) | `Config.defaultModes` can name an unattended mode (`D:src/host/config.ts:44-47`); no selector in this version, not accepted | — | `延后(v0.2+)` |

### 2.8 Session lifecycle

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.6.1 Open an old session = resume | Cache → "Loading agent history" → timeline (`protocol/agent-types.ts:209-215`, `protocol/messages.ts:2203-2208`, `docs/agent-lifecycle.md:36-41`) | DSH session-log restore plus `bindings` recording `paseoAgentId` → `attachAgent` (`D:src/host/turns.ts:895-912`, `D:src/host/sink.ts:80-92`) | `assert.resume` | `必测(v0.1.0)` |
| C.6.2 Resume after daemon restart | `resumeOnStartup` (`protocol/messages.ts:329-331`) | Owned by Paseo daemon configuration; the DSH side does not manage it | — | `延后(v0.2+)` |
| C.6.3 Idle runtime cleanup | `idleRuntimeCleanup` (`protocol/messages.ts:326-328`) | Owned by daemon configuration | — | `延后(v0.2+)` |
| C.6.4 Archive an agent | Archived badge + Unarchive (`protocol/messages.ts:1180-1184`, `server/agent/agent-archive.ts:11-24`) | The DSH session list manages itself; Paseo archive semantics are not reproduced | — | `延后(v0.2+)` |
| C.6.5 Unarchive | Archived callout → Unarchive (`protocol/messages.ts:2225-2229`) | Same as above | — | `延后(v0.2+)` |
| C.6.6 Delete an agent | Confirmed permanent removal (`protocol/messages.ts:1174-1178`) | Same as above | — | `延后(v0.2+)` |
| C.6.7 Close a tab (≠ archive) | Tab × vs archive (`docs/agent-lifecycle.md:394-407`) | DSH has no tab model | — | `不做(设计决定)` |
| C.6.8 Fork a session from a message | Fork chat from here (`protocol/messages.ts:2402-2408`) | Not implemented | — | `延后(v0.2+)` |
| C.6.9 Sub-agents (Paseo-managed) | subagents pill + track (`docs/agent-lifecycle.md:481-486`, `app/subagents/track.tsx`) | Not implemented (depends on Paseo's own `create_agent` MCP tool, and this version injects no MCP) | — | `延后(v0.2+)` |
| C.6.10 Provider-native sub-agents | Read-only sub-agent pane (`protocol/messages.ts:5650-5668`) | Not implemented | — | `延后(v0.2+)` |
| C.6.11 Detach a sub-agent | Detach from the parent track (`protocol/messages.ts:2507-2515`) | No sub-agent track | — | `延后(v0.2+)` |
| C.6.12 Archive a sub-agent | Archive from the track row (`app/subagents/archive-subagent.ts`) | No sub-agent track | — | `延后(v0.2+)` |
| C.6.13 Workspace isolation (worktree) | New worktree / branch switching (`protocol/messages.ts:2045-2061`) | ADR-009 explicitly excludes worktree management; workspaces belong to the DSH host | — | `延后(v0.2+)` |
| C.6.14 Workspace archive/restore | Archive toast + Undo + Restore (`protocol/messages.ts:1327`, `:1319-1325`) | DSH owns its own workspace lifecycle; the plugin does not intervene | — | `不做(设计决定)` |
| C.6.15 Workspace setup script | Run setup on first creation (`protocol/messages.ts:3625-3668`) | DSH has no workspace-setup mechanism | — | `不做(设计决定)` |
| C.6.16 Background agent / workspace | Background flag at creation (`protocol/messages.ts:1085-1087`, `:2089-2091`) | Orchestration capability; ADR-009 excludes it | — | `不做(设计决定)` |
| C.6.17 autoArchive | Auto-archive after the first turn (`protocol/messages.ts:2083-2084`) | Orchestration capability | — | `不做(设计决定)` |

### 2.9 Usage, diagnostics, errors, notices

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.7.1 Context window meter | Ring % + used/max + cost (`protocol/agent-types.ts:230-237`, `:487`, `app/components/context-window-meter.tsx`) | `usage` chunk (`D:src/host/turns.ts:416`) → DSH's native token/context accounting; quota and cost deferred (C.7.2) | `assert.usage` | `断言验证` |
| C.7.2 Account/plan usage | One card per source plus reset time (`protocol/messages.ts:2195-2201`, `:7675-7713`) | Provider plan APIs are not carried over | — | `延后(v0.2+)` |
| C.7.3 Per-turn metrics | Metrics rows as hover card / sheet (`protocol/agent-types.ts:245-249`, `:485`) | Not implemented | — | `延后(v0.2+)` |
| C.7.4 Agent session metrics | `sessionMetrics` (`protocol/messages.ts:1076`) | Not implemented | — | `延后(v0.2+)` |
| C.7.5 Turn-failure notice | Red notification row in the timeline + state becomes error (`protocol/agent-types.ts:500-507`, `server/agent/agent-manager.ts:7391-7427`, `app/agent-stream/view.tsx:966`) | `turn_failed` → `finish{kind:'error'}` (`D:src/host/turns.ts:426-430`) plus `failWith()` recording a notice with `level:"error"` (`D:src/host/turns.ts:349-355`; agent cannot be opened `:314`, send failure `:336`, agent failure `:453`, reconnect failure `:864`) → the plugin error notice row and the badge's `data-aad-status="error"`; the native turn-error row (`DSH:…register-node-renderers.ts:83`) is supplementary evidence | `agent.error--*` + `assert.error-state` | `必测(v0.1.0)` |
| C.7.6 Previous-turn error retained | Snapshot `lastError` → host error bar (`protocol/messages.ts:1077`) | `AaidSessionView.error` + `status:"error"` (`D:src/shared/api.ts:107-110`) | `assert.last-error` | `断言验证` |
| C.7.7 Retry | **Paseo has no retry button** (no entry under `app/`) | Nothing to reproduce; resending in the DSH composer is the action | — | `不做(设计决定)` |
| C.7.8 Provider diagnostics | Diagnostic text on a provider row (`protocol/messages.ts:2156-2160`, `server/agent/agent-sdk-types.ts:1103`) | Settings-page `diagnostics` ring buffer (`D:src/shared/api.ts:86-87`, `D:src/host/log.ts`) | `assert.diagnostics` | `断言验证` |
| C.7.9 Provider install/update state | Not installed / needs update + one-click install (`protocol/messages.ts:2162-2187`) | CLI installation is owned by the Paseo daemon; the plugin only shows `status`/`error` (`D:src/shared/api.ts:46-62`) | — | `延后(v0.2+)` |
| C.7.10 Provider notice (toast) | Toast after mode/model switches, three levels (`protocol/agent-types.ts:17-20`, `protocol/messages.ts:2419-2425`) | Plugin-owned notice rows (`D:src/shared/events.ts:30-31`, `:88-94`; `D:src/host/turns.ts:570-590`, `:660-674`; ADR-007) | `assert.notice-row` | `断言验证` |
| C.7.11 Attention notifications | Sidebar red dot + optional push (`protocol/agent-types.ts:529-534`) | Push-style notification belongs to the DSH host; not implemented here | — | `延后(v0.2+)` |
| C.7.12 Notification preferences | Settings → Notifications toggles (`app/components/settings/notifications-section.tsx:120`) | Not implemented | — | `延后(v0.2+)` |
| C.7.13 Activity log | Recorded event stream (`protocol/messages.ts:3831`) | The settings-page `diagnostics` ring buffer is the equivalent (`D:src/shared/api.ts:86-87`) | `assert.diagnostics` | `断言验证` |
| C.7.14 Per-turn token accounting from the agent | Tokens consumed by one turn, with the cached/uncached split (`protocol/agent-types.ts:245-249`, `:485`) | **v0.2.0**: the ACP prompt response's `usage` (`inputTokens` / `outputTokens` / `cachedReadTokens`) reaches the adapter's `usage` event (`D:src/host/turns.ts:605`, `:1060`) and is drawn by the plugin's own per-turn row in the turn tail (`D:src/client/turn/turn-metrics.tsx:112` — `[data-aaid-metrics]`, `data-tone`, the counts from `AaidUsageView`). DSH's native footer (`[data-turn-usage-details]`) may carry the same numbers and is recorded as supplementary evidence only: the plugin's row is the contract this shot judges. The fixture reports counts below 1 000 on purpose, because the row compacts thousands and a compacted number cannot be compared with the agent's count (`D:src/client/turn/turn-metrics.tsx:63-69`) | `agent.usage--echo` + `assert.turn-usage` | `必测(v0.2.0)` |

### 2.10 Workbench peripherals

| Capability ID | Paseo behaviour (evidence file:line) | DSH native carrier (slot/component/event + evidence) | Verification (screenshot id / assertion id) | Status |
| --- | --- | --- | --- | --- |
| C.8.1 Built-in terminal | Real xterm terminal tab (`protocol/messages.ts:3597-3621`, `app/components/terminal-pane.tsx`) | Not done (ADR-009) | — | `不做(设计决定)` |
| C.8.2 Terminal session restore | Restore buffers per restore.mode (`protocol/messages.ts:3671-3688`) | Not done | — | `不做(设计决定)` |
| C.8.3 Changes / diff panel | Changes panel with a unified diff (`protocol/messages.ts:2799-2805`, `app/git/diff-pane.tsx:1560-1594`) | No standalone panel; the native diff inside the edit tool card (C.3.5) covers "see the change" | — | `延后(v0.2+)` |
| C.8.4 Image attachments | Thumbnail pill + lightbox (`protocol/messages.ts:858-866`, `:1512`) | Not implemented (the adapter does not forward images) | — | `延后(v0.2+)` |
| C.8.5 File upload attachments | File pill + upload to the host (`protocol/messages.ts:1442-1450`) | Not implemented | — | `延后(v0.2+)` |
| C.8.6 PR / Issue attachments (forge) | Forge search + badge pill (`protocol/messages.ts:1343-1392`) | Needs forge integration; DSH has no such surface | — | `不做(设计决定)` |
| C.8.7 Code-review attachments | Comment on selected diff lines (`protocol/messages.ts:1421-1441`) | No diff panel / review surface | — | `不做(设计决定)` |
| C.8.8 Provider slash commands | Provider command dropdown (`protocol/messages.ts:7741-7751`, `server/agent/agent-sdk-types.ts:618-630`) | DSH owns `/`; provider commands are not bridged | — | `延后(v0.2+)` |
| C.8.9 Client slash commands | `/exit`, `/clear` (`app/client-slash-commands/index.ts:15-40`) | DSH's own command system differs; not migrated | — | `不做(设计决定)` |
| C.8.10 @ file mentions | `@` file completion (`app/components` composer autocomplete) | The DSH composer's @ is host-owned | — | `不做(设计决定)` |
| C.8.11 Skills | Select/update/uninstall skills (`protocol/messages.ts:1953-1972`) | Paseo's skill manager is not carried over; DSH skills belong to the host and the AAID preset mounts no skill rows | — | `延后(v0.2+)` |
| C.8.12 Schedules | Task list + next run + logs (`protocol/schedule/rpc-schemas.ts:28-100`) | Orchestration; DSH's own scheduler belongs to the host | — | `不做(设计决定)` |
| C.8.13 Background-task pill | "N background tasks" + Stop (`protocol/messages.ts:5682-5690`, `:1033-1039`) | Not implemented | — | `延后(v0.2+)` |
| C.8.14 Agent status dot (bucket) | Coloured dot needs_input/running/waiting/done (`protocol/agent-lifecycle.ts:1-8`, `protocol/agent-state-bucket.ts:77-95`, `app/components/agent-status-dot.tsx:12-55`) | Session-header badge `[data-aad-badge]` (`data-aad-agent` / `data-aad-model` / `data-aad-status`, inside `conversation.session.header`) + sidebar badge | `session.header-agent--all`, `dashboard.sidebar-agent--all`, `settings.enable-agent--all` + `assert.selection`, `assert.badge-status` | `必测(v0.1.0)` |
| C.7.15 Agent's models in the composer (model seat) | Provider model dropdown offering the agent's own models, replacing the shipped DSH model list (`app/components/model-select.tsx`) | **v0.2.0**: one seat registers into `conversation.input.model` for every conversation and branches: an AAID conversation gets the agent catalogue (`D:src/client/seats/model-seat.tsx:218` — `[data-aaid-model-seat]` carries the committed model id; root pane rows `D:src/client/seats/model-menu.tsx:326` `[data-aaid-model-agent]`; model rows `:444` `[data-aaid-model-row="<kind>|<modelId>"]`), a native conversation gets an equivalent native seat (`model-seat.tsx:219` — `[data-aaid-native-seat]`) so the single slot keeps DSH's own behaviour. The agent pane is simultaneously the agent picker, so "the row is there" is what makes switching agents possible without a new session | `agent.model-seat--echo` + `assert.model-seat` | `必测(v0.2.0)` |
| C.7.16 Agent's modes in the composer (mode seat) | Permission/mode presets of the agent, switchable from the composer (`app/components/permission-select.tsx`) | **v0.2.0**: the mode seat replaces `conversation.input.permission` and lists the modes the agent published over ACP (`session/new` → `modes`, `session/update` → `current_mode_update`), writing a pick back as `session/set_mode` (`D:src/client/seats/mode-seat.tsx:339` chip `[data-aaid-mode-seat]` carrying the live mode id, `:259`/`:285` rows `[data-aaid-mode-row="<modeId>"]`). The round trip is proven from both ends: the chip must read the picked id **and** the agent must report that mode on the next prompt | `agent.mode-seat--echo` + `assert.mode-seat` | `必测(v0.2.0)` |
| C.7.17 Message queue (send now / steer / withdraw) | Prompts sent while the agent is busy are queued, visible, and can be re-ordered or taken back (`app/components/message-input.tsx` queue strip) | **v0.2.0**: the daemon's queue is projected into the plugin's own track above the composer (`D:src/client/turn/queue-track.tsx:162` `[data-aaid-queue]`, rows `li`, per-row actions send now / steer / withdraw at `:101-133`, a held flag and the collapse toggle at `:179`). The track exists only while the queue does, which is why the shot drives a turn that stays open (fixture `slow`) and sends a second prompt into it | `agent.queue--echo` + `assert.queue-withdraw` | `必测(v0.2.0)` |
| C.7.18 Rewind and fork from a turn | Rewind the conversation to an earlier turn, or fork its context into a new session (`app/components/chat-message.tsx` / `useSessionHandlers`) | **v0.2.0**: the turn tail draws the actions for the last turn (`D:src/client/turn/rewind-fork.tsx:143` `[data-aaid-rewind]`), the rewind chooser opens a menu of modes, and a rewind that the daemon cannot serve renders the inert control **with a reason** (`data-unavailable` + `aria-describedby`) instead of a dead button. Forking opens a derived session, so the shot asserts the tail and an action that opens its menu rather than navigating away | `agent.rewind--echo` + `assert.rewind-tail` | `必测(v0.2.0)` |
| C.8.15 Running animation | Breathing ring + tool-card shimmer (`app/components/agent-status-dot.tsx`) | DSH's native shimmer/streaming animation carries it; only state transitions are asserted, not pixels | `assert.badge-status` | `断言验证` |
| C.8.16 Provider slash commands in the `/` menu | Provider command dropdown, entries come from the agent (`protocol/messages.ts:7741-7751`, `server/agent/agent-sdk-types.ts:618-630`) | **v0.2.0**: ACP `available_commands_update` reaches the client's read model and has **two** entry points, both this plugin's: the `/` trigger adds a group to the shipped menu (`D:src/client/intake/source.ts` — rows rendered by `DSH:dsh-client-ui-commands/src/client/PopupSelectView.tsx:187` `role="listbox"`, `:139-141` `role="option"`), and the `+` entry opens the bundle's own searchable panel (`D:src/client/intake/contribution.ts` → `D:src/client/intake/panel.tsx:121` `[data-aaid-command-list="<sessionId>"]`, rows `[data-aaid-command-row][data-aaid-command-kind][data-aaid-command-name]`; the `+` row itself is marked by the contribution's glyph, `D:src/client/intake/glyphs.tsx:97` `[data-aaid-plus-agent-command]`). ACP carries commands only — a row's `kind` is always `command`, so a *skill* row can only be proven with a provider that has a skill catalog (Codex) | `agent.commands--echo` + `assert.command-rows` | `必测(v0.2.0)` |
| C.8.17 Attachment delivery to the agent | Image/file pill, then the payload is part of the prompt (`protocol/messages.ts:858-866`, `:1442-1450`) | **v0.2.0**: the DSH composer's attachment rail (`DSH:dsh-client-ui-attachment/.../ComposerAttachments.tsx`) hands the Host an attachment; the prompt's content parts must reach the agent as ACP `image` / `resource_link` / `resource` blocks. The visible evidence is the **agent's own receipt** (the fixture reports each block's mime type and decoded byte count in the answer), not the composer chip | `agent.attachments--echo` + `assert.attachment-received` | `必测(v0.2.0)` |

### 2.11 Counts (reconciled row by row against the tables above)

| Status | Count | Capability IDs |
| --- | --- | --- |
| `必测(v0.1.0)` | 18 | C.1.2, C.1.3, C.1.4, C.1.6, C.1.10, C.1.13, C.2.1, C.2.2, C.2.3, C.2.4, C.2.5, C.2.8, C.3.1, C.4.1, C.4.2, C.6.1, C.7.5, C.8.14 |
| `截图验证` | 10 | C.1.11, C.2.13, C.3.3, C.3.4, C.3.5, C.3.6, C.3.7, C.3.8, C.3.12, C.3.15 |
| `断言验证` | 15 | C.2.12, C.2.14, C.3.11, C.3.16, C.3.17, C.4.7, C.4.8, C.5.1, C.5.6, C.7.1, C.7.6, C.7.8, C.7.10, C.7.13, C.8.15 |
| `延后(v0.2+)` | 44 | C.1.5, C.1.7, C.1.8, C.1.12, C.2.6, C.2.7, C.2.9, C.2.10, C.2.11, C.3.2, C.3.10, C.4.3, C.4.4, C.4.5, C.4.6, C.5.2, C.5.3, C.5.5, C.5.7, C.5.8, C.5.10, C.6.2, C.6.3, C.6.4, C.6.5, C.6.6, C.6.8, C.6.9, C.6.10, C.6.11, C.6.12, C.6.13, C.7.2, C.7.3, C.7.4, C.7.9, C.7.11, C.7.12, C.8.3, C.8.4, C.8.5, C.8.8, C.8.11, C.8.13 |
| `不做(设计决定)` | 22 | C.1.1, C.1.9, C.3.9, C.3.13, C.3.14, C.4.9, C.4.10, C.5.4, C.5.9, C.6.7, C.6.14, C.6.15, C.6.16, C.6.17, C.7.7, C.8.1, C.8.2, C.8.6, C.8.7, C.8.9, C.8.10, C.8.12 |
| **Total** | **109** | — |

> Reconciliation: any change to the capability list must update both these counts and the entries in `docs/research/paseo-capabilities.md`, otherwise it is documentation drift (§5, mitigation ②).

**v0.2.0 additions (this revision).** The rows below were added with the v0.2.0 control plane and are listed separately so the v0.1.0 reconciliation above stays a true statement about the v0.1.0 row set. The v0.2.0 rewrite folds them in.

| Status | Count | Capability IDs |
| --- | --- | --- |
| `必测(v0.2.0)` | 8 | C.3.18, C.7.14, C.7.15, C.7.16, C.7.17, C.7.18, C.8.16, C.8.17 |
| **Total added** | **8** | — |

---

## 3. Screenshot matrix

### 3.1 Shot list (capability ids are both file names and document anchors)

Naming: `<capability-id>--<agent>.png`. A page-level shot that does not belong to one agent uses `--all`; a page-level shot that needs a session uses the witness agent `codex` (`--codex`). Files live in `docs/acceptance/images/`.

The "Required" column below is this document's expectation; **at run time the `required` set in `acceptance/matrix.json` wins** (§3.2 is the single source of truth). If the two disagree, the matrix wins and this table gets fixed — otherwise it is documentation drift.

| Shot ID | File | Agent | Steps | Native elements that must be visible (P0/P1/P2) | Capability IDs | Required |
| --- | --- | --- | --- | --- | --- | --- |
| `agent.select` | `docs/acceptance/images/agent.select--<agent>.png` | codex, claude, echo | Enable the agent on the settings page → in a new session pick that agent and model in the composer | P0 `[data-aad-badge]` carries `data-aad-agent="<kind>"` and `data-aad-model="<model id>"`; P1 `[data-slot="conversation.input.model"]`; P2 the selected item's text contains the agent label | C.1.2, C.1.3, C.1.4, C.1.13 | all required |
| `agent.stream` | `docs/acceptance/images/agent.stream--<agent>.png` | codex, claude, echo | New session → `Reply with exactly: AAID_STREAM_OK. Do not use tools.` → wait until the badge returns to `idle` | P1 a user row and an assistant row inside `[data-slot="conversation.chat.flow"]`; P0 the badge's `data-aad-status` was `running` and is `idle` in the shot; P2 the text contains `AAID_STREAM_OK` and markdown renders | C.2.1, C.2.2, C.2.3, C.2.4, C.2.5 | all required |
| `agent.tools` | `docs/acceptance/images/agent.tools--<agent>.png` | codex, claude, echo | Prompt the agent to run a command or read/write a file, plus a plan when the matrix gives the agent a plan tool (claude and codex expose none in this integration — see `planTool` in the matrix — so only the echo fixture is asked for a plan; the fixture always does a two-step plan and `git status --short`) | P0 at least one **visible** `[data-aad-tool="<kind>"][data-aad-tool-status="completed"]` card (`kind` ∈ shell/read/edit/write/search/fetch) plus `[data-aad-plan]` when the matrix names a `planTool` for that agent (otherwise `meta.plan` records `not offered by <agent>`); P1 `[data-slot="conversation.chat.flow"]`; P2 the plan item texts and the tool summaries | C.3.1, C.3.3, C.3.4, C.3.5, C.3.6, C.3.7, C.3.8, C.3.12, C.3.15 | all required |
| `agent.permission` | `docs/acceptance/images/agent.permission--<agent>.png` | codex, claude, echo | In the `ask` permission mode have the agent write a file → **stop at pending** (codex asks for a write *outside* the workspace, which is the escalation Codex actually requests under `workspace-write` + `on-request`; claude writes inside the workspace, which its default permission mode still asks about; echo uses `write notes.txt please`); the driver clicks Deny after the shot | P0 a **native pending-decision card** is visible: expected `[data-question-key]` (DSH's question card from `dsh-client-ui-user-questions`, which is what this plugin produces), also accepted `[data-slot="conversation.approval.card"]` (DSH's own tool-approval chain, should a future DSH revision route it there); approve/reject buttons are clickable with labels coming from this request's actions; `[data-slot="conversation.composer"]` is taken over by that card; **no** `data-aad-approval` (the plugin draws no card, §3.3); the driver must record which surface it actually photographed in the meta's `surface` field, which is part of the evidence | C.4.1, C.4.2, C.4.8 | all required |
| `agent.interrupt` | `docs/acceptance/images/agent.interrupt--<agent>.png` | codex, claude, echo | `Count from 1 to 500, one number per line, slowly.` → click Stop while output is still streaming (the fixture emits its echo as a single chunk, so the `AAID_ECHO_DELAY_MS` window is what makes the running state catchable) | P0 after clicking, `[data-aad-badge]`'s `data-aad-status="idle"`; P2 the content already generated is retained — assistant **text or reasoning**, since a vendor may stream its answer as reasoning — plus the native stopped marker (`已停止` / `This turn stopped`); no spinner | C.2.8, C.8.14, C.8.15 | all required |
| `agent.error` | `docs/acceptance/images/agent.error--<agent>.png` | codex, claude, echo | After `paseo daemon stop --force`, send a message (this shot must be captured last) | P0 `[data-aad-badge]`'s `data-aad-status="error"` **and** `[data-aad-notice][data-aad-notice-level="error"]` (all three failure classes land that notice — the agent cannot be opened, the send fails, or `turn_failed`; see `assert.error-state` in §3.4); P1 the native turn-error row inside `[data-slot="conversation.chat.flow"]` (supplementary); P2 the composer still accepts input | C.7.5, C.7.6, C.2.13 | all required |
| `settings.enable-agent` | `docs/acceptance/images/settings.enable-agent--all.png` | page-level | Plugins → this plugin's row → config page (agent list expanded) | P0 `[data-aad-settings]`, each agent's `[data-aad-agent-toggle="<kind>"]`, `[data-aad-connection][data-aad-connected="true"]`; P1 `[data-slot="plugins.tab"]` (plugin tab, see the note in §3.3); P2 each agent row shows label/status/default mode and the plugin version is `0.1.0` | C.1.3, C.1.6, C.7.8, C.7.9, C.8.14 | required |
| `session.header-agent` | `docs/acceptance/images/session.header-agent--codex.png` | page-level (witness codex) | Open a codex session | P0 `[data-aad-badge]` with `data-aad-agent="codex"` and `data-aad-model`; P1 `[data-slot="conversation.session.header"]`; P2 the text contains the agent label | C.1.3, C.1.6, C.8.14 | required |
| `composer.agent-model` | `docs/acceptance/images/composer.agent-model--codex.png` | page-level (witness codex) | Expand the composer's agent/model picker | P1 `[data-slot="conversation.input.model"]` expanded; P2 the listbox contains both the agent and `DeepSeek-V4.1-Flash` | C.1.3, C.1.4 | required |
| `composer.inherit-agent` | `docs/acceptance/images/composer.inherit-agent--all.png` | page-level (witness codex) | Turn on the agent in a first AAID session, send one prompt, then open a second, blank AAID session | P0 the second session's composer already names the route of the agent used in the first one (`[data-aad-badge]` `data-aad-agent` once the first step runs, or the composer's model chip on the same model id) with **no** picker interaction; P1 the model picker still lists every agent (the inheritance is a default, not a lock); P2 `localStorage['all-agents-in-dsh:last-selection']` holds the pair the plugin wrote | C.1.3, C.1.4, C.1.7 | required |
| `dashboard.sidebar-agent` | `docs/acceptance/images/dashboard.sidebar-agent--all.png` | page-level | The sidebar shows two sessions with different agents | P0 the `[data-aad-badge]` inside each session row (`data-aad-agent` is codex / claude respectively); P2 the two titles differ | C.1.3, C.8.14 | required |
| `install.card` | `docs/acceptance/images/install.card--all.png` | page-level | Find this plugin on the marketplace/plugin detail page | P1 the plugin card container; P2 the title is the plugin name, the version is `0.1.0`, the icon loads | C.1.11 | optional |
| `agent.todo` | `docs/acceptance/images/agent.todo--echo.png` | echo | `show the todo list` → the fixture emits the same three-row plan twice (row 1 in progress, then completed) → then an ordinary prompt | P2 the native dock `[data-testid="todo-panel"]` is present and expanded (`button[aria-expanded="true"]`), `li[data-status]` carries the agent's three lines with statuses `completed,pending,pending` (the *second* snapshot: a frozen one would read `pending,pending,pending`), and the dock still shows the same three rows after the second turn's `turn/start`. **Not asserted: `in_progress`** — Paseo's ACP adapter reduces an ACP plan entry to `{text, completed}` (`ref/paseo:packages/server/src/server/agent/providers/acp-agent.ts:4601-4611`), so no ACP agent can produce the middle state; only a provider that reports real statuses (Codex's plan tool) can | C.3.15, C.3.18 | required |
| `agent.usage` | `docs/acceptance/images/agent.usage--echo.png` | echo | `report usage` → wait until the badge is `idle` → expand the finished turn | P0 the turn tail's `[data-aaid-metrics]` row shows the fixture's own counts (input `800`, cached `400`, output `37`) and carries a `data-tone`; the row is the contract, and DSH's native footer total (`1237`) is recorded as supplementary evidence only. The fixture's counts stay below 1 000 because the row compacts thousands, and "some number" would not prove the agent's accounting arrived | C.7.1, C.7.3, C.7.14 | required |
| `agent.commands` | `docs/acceptance/images/agent.commands--echo.png` | echo | `show me your commands` → settle → click the composer's `+` → click this plugin's row → the agent-command panel opens | P0 `[data-aaid-command-list="<sessionId>"]` lists every command the agent advertised (`data-aaid-command-name` = `review`, `test`, `skill:release-notes`), each row's `data-aaid-command-kind` is `command` (ACP has no skill flag, so the *name* is what proves the row is the agent's), and the `+` menu carried the contribution's glyph (`[data-aaid-plus-agent-command]`). The `/` menu is asserted in the same run (`role="option"` rows by text) and recorded, but not required: it is a second view of the same catalogue | C.8.8, C.8.11, C.8.16 | required |
| `agent.attachments` | `docs/acceptance/images/agent.attachments--echo.png` | echo | Attach a 1×1 PNG through the composer's file input → `look at this attachment` → wait until `idle` | P2 the agent's answer contains `saw image image/png <bytes> bytes` with the byte count of the file the driver attached, plus `attachments: 1 received`; the file input is `[data-composer-card] input[type="file"]` | C.8.4, C.8.5, C.8.17 | required |
| `agent.model-seat` | `docs/acceptance/images/agent.model-seat--echo.png` | echo | Prepared session (the seat is read where the model was committed) → open the seat menu → drill into the session's agent | P0 `[data-aaid-model-seat]` inside `conversation.input.model` equals the committed model id; the opened menu lists every enabled agent (`[data-aaid-model-agent]`, which is what makes the pane an agent picker) and this agent's model rows (`[data-aaid-model-row="<kind>|<modelId>"]`) include the committed one. A native conversation renders `[data-aaid-native-seat]` instead, which is the same shot's evidence that non-AAID sessions are untouched | C.7.15, C.1.4 | required |
| `agent.mode-seat` | `docs/acceptance/images/agent.mode-seat--echo.png` | echo | Open the mode seat → pick `read-only` → wait for the chip → ask `which mode are you in` | P0 `[data-aaid-mode-seat]` inside `conversation.input.permission` reads the picked mode id, and the agent's next answer says `mode: read-only` — the agent's own receipt of `session/set_mode`, not just a relabelled chip. The seat's rows (`[data-aaid-mode-row]`) must include the modes the agent published, which a static list of DSH permission presets would not | C.7.16, C.2.10 | required |
| `agent.queue` | `docs/acceptance/images/agent.queue--echo.png` | echo | Send the fixture's `slow` prompt (the turn stays open) → send a second prompt while it runs → wait for the queue track → withdraw it | P0 `[data-aaid-queue]` lists the queued prompt's text, and clicking the row's withdraw action removes that row (the action order is the contract: send now, steer, withdraw — none of the three carries a data hook). A queue that keeps the prompt after a withdraw, or a track that never appears, fails | C.7.17, C.2.9 | required |
| `agent.rewind` | `docs/acceptance/images/agent.rewind--echo.png` | echo | Finish one turn → expand the turn → click an action in the turn tail | P0 `[data-aaid-rewind]` is mounted on the finished turn, offers at least one button, and clicking it opens a menu — i.e. the control is wired, not merely drawn. Forking is not clicked: it opens a derived session, and the shot must stay one screen | C.7.18, C.3.12 | required |

**Counts** (v0.1.0 set; v0.2.0 adds the rows listed in §8): agent-scoped 6 capabilities × 3 agents = 18; page-level 6; **24 images in total**, 23 required and 1 optional (`install.card--all`).

**v0.2.0 additions**: 8 fixture-only capabilities, captured for `echo` alone (`fixtureCapabilities` × `fixtureAgent` in the matrix), so the image set grows to **32 files**. They run in phase A like any other capability and each one gates the verdict through its own assertions (their `matrix.capabilityStatus` rows are `required`; the same file's `product-gap` mechanism remains available for a future row that has to be captured before its surface exists).

Beyond the PNG, each shot needs `.meta/<same name>.json` and the run needs `images/index.json`; an image without meta is not evidence (rule 5 in §1). **A missing image, a broken image, or meta that does not match means the capability is unverified — never substitute placeholder art.**

### 3.2 `acceptance/matrix.json`: the single source of truth

`acceptance/matrix.json` is the **checked-in single source of truth**: which agents take part in acceptance, which capabilities each agent runs, and which images are required all come from it. Neither this document nor the workflow generates or rewrites it, and neither keeps a second copy of the shot list.

```jsonc
{
  "agents": [
    { "id": "codex",  "provider": "codex",  "label": "Codex",  "planTool": null },
    { "id": "claude", "provider": "claude", "label": "Claude", "planTool": null },
    { "id": "echo",   "provider": "echo",   "label": "Echo (AAID)", "planTool": "plan" }
  ],
  "agentCapabilities": ["agent.select", "agent.stream", "agent.tools", "agent.permission", "agent.interrupt", "agent.error"],
  "pageCapabilities": ["settings.enable-agent", "session.header-agent", "composer.agent-model", "composer.inherit-agent", "dashboard.sidebar-agent", "install.card"],
  "required": {
    "agents": ["codex", "claude", "echo"],
    "pageCapabilities": ["settings.enable-agent", "session.header-agent", "composer.agent-model", "composer.inherit-agent", "dashboard.sidebar-agent"]
  },
  "viewport": { "width": 1440, "height": 900, "deviceScaleFactor": 2 }
}
```

- `provider` is the Paseo `agents.providers` id, **unprefixed** (`codex` / `claude` / `echo`); the DSH provider route `aaid-<kind>` is derived by the plugin itself (`D:src/shared/ids.ts:30-33`). Writing `aaid-codex` would produce `aaid-aaid-codex` and break agent selection.
- `agentCapabilities` × `required.agents` is the required agent-level set; each `pageCapabilities` entry yields one page-level shot; the ones listed in `required.pageCapabilities` are required.
- All six agent-level capabilities apply to all three agents: the fixture implements `session/request_permission` (prompts containing `write` / `permission`), so the matrix needs no `exclude`. Only if an instance genuinely cannot capture a pair should the matrix carry `exclude: [{agent, capability, reason}]`; the driver must treat those as not required and record them as `skipped`, never fabricating the image.
- **v0.2.0 additions to the matrix** (all optional, so a v0.1.0 matrix still loads):
  - `fixtureAgent` + `fixtureCapabilities`: agent-scoped capabilities whose subject is **one deterministic prompt the echo fixture answers**, or a surface only a prepared session can show (`agent.model-seat`, `agent.mode-seat`, `agent.todo`, `agent.usage`, `agent.commands`, `agent.attachments`, `agent.queue`, `agent.rewind`). They are required for `fixtureAgent` alone — `agentCapabilities` cannot express that, because it is evaluated against every required agent. The fixture agent carries their prompts (`promptTodo`, `promptUsage`, `promptCommands`, `promptAttachments`, `promptModeCheck`, `promptSlow`, `promptQueue`, `promptRewind`) and the command list the shot is judged against (`expectedCommands`). `promptMode` is the *action* text a real person would not type (the shot clicks the seat); only `promptModeCheck` is sent, and it is the agent's receipt of the write.
  - `capabilityStatus`: per-capability `{ "status": "required" | "product-gap", "note": "<why>" }`. A `product-gap` row is still captured; its skip or failure is reported under **Pending** (Job Summary + `images/index.json` + `summary.pending` in the result line) and never gates the verdict, because the surface it photographs does not exist yet. The `note` is mandatory and becomes the row's evidence in this document. Flipping the row to `required` starts judging it with no code change.
  - The result line therefore also carries `pending: [{id, reason, note}]`; a run whose only gaps are declared `product-gap` rows still exits 0, and the summary says which rows were pending rather than silently passing them.
- **Driver contract** (`scripts/e2e/screenshots.mjs`, implemented by the Lead):

  ```bash
  node scripts/e2e/screenshots.mjs \
    --url "$DSH_URL" \
    --out docs/acceptance/images \
    --matrix acceptance/matrix.json \
    [--only cap1,cap2] [--keep-open]
  ```

  `--url` must be the `dsh web: http://…/?token=…` line from the log (token included); a missing `--matrix` **fails loudly**; `--only` only narrows the capability set (the required set narrows with it) and never changes the file-name rule; exit code 0 only when this run's `required` set has a PNG plus a meta file; nothing it prints may contain the token.

- **Driver result line**: the driver prints **one line** `AAID_ACCEPTANCE_RESULT {json}` at the end of stdout, with keys `verdict`, `required`, `captured`, `missing`, `errors`, `safeUrl`. The workflow consumes only that line to build the Job Summary and the exit code; it does not parse PNGs and does not count rows itself — otherwise "who decides pass" would have two answers.

- **On-disk shape**: `images/index.json` records the run's `runId`, `headSha`, `versions`, `gateway`, `viewport`, and for each image `{capability, agent, file, ok, skipped, error, surface}` (`surface` appears only on pending-decision shots and says whether `[data-question-key]` or the `conversation.approval.card` alternative was photographed); the per-image `.meta/*.json` beside it carries the same identity fields plus the `assertions` actually evaluated. The driver owns the final field names; this document only requires those **meanings** to stay traceable: an image without identity fields is not evidence (rule 5 in §1).
- **Two-phase run and merged verdict** (a hard constraint): `agent.error` must be captured last, after the daemon is stopped, so the workflow invokes the driver **twice** — first with `--only <every capability except agent.error>` (daemon alive), then with `--only agent.error` (after `paseo daemon stop --force`). Each invocation prints **one** `AAID_ACCEPTANCE_RESULT` line on stdout; the workflow **merges the two lines into one verdict**: the unions of `missing` and `errors`, the sums of `required`/`captured`, and the Job Summary and exit code read only the merged result (a missing required image in either phase fails the run). A single driver run is responsible only for itself; do not pass process state between the phases.
- **`--only` narrows the required set**: with `--only`, the required set for that invocation is "matrix required ∩ `--only`", otherwise the first invocation could never pass while `agent.error` is intentionally not yet captured. The second invocation must **merge** into the existing `images/index.json` and `.meta/` (same key replaced, new keys appended) and must not clear the first phase's entries — both runs share one output directory.

- **Screenshots are committed back**: on **branch refs** (`workflow_dispatch` / branch `push`, never tags or PRs) the workflow commits `docs/acceptance/images/**` and pushes it back to the current branch with `[skip ci]` in the message, so the images embedded in `docs/ACCEPTANCE.md` resolve on GitHub. PR and tag runs only upload the artifact. **No commit-back means no images** — that is the mechanism behind "broken image = unverified".

### 3.3 Selector contract (P0 is this plugin's, P1 is DSH's own)

The P0 attributes are the **only** hooks this plugin's browser half promises; a missing one makes the affected screenshot unverified. P1 is DSH's own `data-slot` wrapper (`DSH:dsh-client-ui-renderer/src/client/scoped-slots.tsx:1342-1348`); P2 is the ARIA/text fallback.

| P0 hook | Meaning |
| --- | --- |
| `[data-aad-badge][data-aad-agent="<agentKind>"][data-aad-model="<model id>"][data-aad-status="idle, running, error"]` | Session-header badge: which agent, which model, which state (**only these three states**) |
| `[data-aad-plan]` | Plan row (the plugin-owned row from ADR-007) |
| `[data-aad-notice][data-aad-notice-level="info, warning, error"]` | Notice row |
| `[data-aad-tool="shell, read, edit, write, search, fetch, task, generic"][data-aad-tool-status="running, completed, failed, canceled"]` | Tool card (the value is the synthetic tool kind, without the `aaid_` prefix) |
| `[data-aad-settings]`, `[data-aad-agent-toggle="<agentKind>"][data-aad-enabled="true, false"]`, `[data-aad-agent="<agentKind>"][data-aad-agent-status="ready, loading, error, unavailable"]`, `[data-aad-connection][data-aad-connected="true, false"]` | Settings page: page root, per-agent toggle and drivable state, connection state |

Implementation landed (verified while writing this): badge `D:src/client/session-badge.tsx:82-85`; plan row `D:src/client/plan-row.tsx:70`; notice row `D:src/client/notice-row.tsx:69-70`; tool card `D:src/client/tool-views.tsx:648` (value sets at `:81-82`); settings page `D:src/client/settings.tsx:141`, `:158-159`, `:228`, `:239-240`.

There is deliberately **no** `data-aad-approval`, `data-aad-state` or `data-aad-error`: the pending-decision surface is DSH's native question card and the plugin only supplies the `intent` and the options; the error state is expressed by the plugin's error notice row plus the badge's `data-aad-status="error"`, with DSH's native turn-error row as supplementary evidence. Streaming state is always read from the badge (`running` → `idle`).

P1 (DSH's own, only the keys verified to exist in this build): `conversation.view`, `conversation.chat.flow`, `conversation.composer`, `conversation.input.model`, `conversation.session.header`, `conversation.approval.card`, `conversation.approval.detail`, `plugins.tab`; plus `[data-question-key]`, the expected hook of the pending-decision surface (DSH's question card, see below).

**Who actually renders the pending-decision surface** (this decides what the screenshot shows): `D:src/host/permissions.ts:71-75` calls `ctx.userQuestions.ask`, not `ctx.approval` — ADR-006 explains why: DSH's approval chain answers a sandbox-policy question, not an external agent's. The installed renderer `dsh-client-ui-user-questions` special-cases only `intent.kind === 'plan-review'; every other intent renders the ordinary **native question card**: it is injected into `conversation.composer` and takes the composer over, its root is `[data-question-key]`, and the option labels come from `intent.approve` / `intent.reject` (with no detail text the question carries no intent and degrades to a plain multi-option question card).

`conversation.approval.card` and its child slot `conversation.approval.detail` do exist (`DSH:dsh-client-ui-approval/src/client/index.ts:94-95`), but they belong to DSH's own tool-approval chain and this plugin produces none of those events. They are an **accepted alternative surface**, not this plugin's render target; the driver accepts both and records which one it photographed in the meta's `surface`.

> Note (one measured difference from the contract as handed over): `conversation.approval.detail` exists, but it is a child slot of `conversation.approval.card` (`DSH:dsh-client-ui-approval/src/client/index.ts:94-95`); `settings.plugins.tab` does not exist in DSH 0.2.2-rc.5 — the actual slot key is `plugins.tab` (`scope: root`, `DSH:dsh-client-ui-plugin-manager/src/client/slot-contract.ts:141`). This document and the workflow use `plugins.tab`.

**v0.2.0 selectors**: the v0.2.0 control plane is *this plugin's own UI*, so most of the new anchors are P0 hooks it ships. They live in a second table in `scripts/e2e/selectors.mjs` (`A`, next to the v0.1.0 `P0`) so that "what the seats promise" is readable in one place; each entry carries the file:line it was read from, and the corresponding `NOTES` entry states what the hook does and does not prove.

| Anchor (P0, v0.2.0) | Surface | Source |
| --- | --- | --- |
| `[data-aaid-model-seat]`, `[data-aaid-native-seat]` | The model seat chip: the committed model id on an AAID branch, the native seat on any other (so one shot can also prove non-AAID sessions are untouched) | `D:src/client/seats/model-seat.tsx:218-219` |
| `[data-aaid-model-agent]`, `[data-aaid-model-row="<kind>\|<modelId>"]`, `[data-aaid-model-row="thinking\|<level>"]` | The seat's agent pane, model rows and thinking levels — one row attribute for three panes | `D:src/client/seats/model-menu.tsx:326`, `:444`, `:486` |
| `[data-aaid-mode-seat]`, `[data-aaid-mode-row="<modeId>"]` | The mode seat chip (live mode id) and its rows (the agent's published modes) | `D:src/client/seats/mode-seat.tsx:339`, `:259`, `:285` |
| `[data-aaid-feature]`, `[data-aaid-feature-option]` | Provider feature controls: a toggle label or a select chip keyed by the agent's own feature id, and the options of a select. An agent that publishes no features renders nothing — the honest ACP empty state | `D:src/client/seats/feature-controls.tsx:95`, `:118`, `:146` |
| `[data-aaid-command-list="<sessionId>"]`, `[data-aaid-command-row]`, `[data-aaid-command-kind]`, `[data-aaid-command-name]` | The agent-command panel opened by the `+` entry; the body carries the session id so a shot cannot read another session's list | `D:src/client/intake/panel.tsx:121`, `:156-158` |
| `[data-aaid-plus-agent-command]` | The `+` menu's row for this bundle (the contribution's glyph — the only element a client command contribution supplies) | `D:src/client/intake/glyphs.tsx:97` |
| `[data-aaid-metrics]` (+ `data-tone`) | The per-turn metrics row in the turn tail | `D:src/client/turn/turn-metrics.tsx:112` |
| `[data-aaid-queue]`, rows `li`, action buttons (order: send now, steer, withdraw) | The queue track and its per-row actions | `D:src/client/turn/queue-track.tsx:162`, `:101-133` |
| `[data-aaid-rewind]`, `[data-unavailable]` | The turn tail's rewind/fork actions, and the inert-with-a-reason form | `D:src/client/turn/rewind-fork.tsx:143` |
| `[data-aaid-subagents]` | The provider sub-agent footer. **Unobservable in CI today**: ACP has no "I spawned a child" event, so no deterministic agent can produce a row | `D:src/client/turn/subagent-footer.tsx:96` |

The remaining new anchors are DSH's own (they are what the *native* half of these capabilities photographs), verified in the installed `0.2.2-rc.5` source and recorded in `scripts/e2e/selectors.mjs` (`P2` plus the `NOTES` entries `todo`, `metrics`, `commands`, `queue`, `subagents`, `attachments`):

| Anchor | Surface | Source |
| --- | --- | --- |
| `[data-testid="todo-panel"]`, `button[aria-expanded]`, `li[data-status]` | Native TODO dock in the composer zone (collapsed by default; rows mount only when expanded) | `DSH:dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70-101` |
| `[data-slot="conversation.chat.flow"] button[aria-haspopup="dialog"]` → `[data-turn-usage-details]` | Native turn-usage footer and dialog (the turn-process disclosure is a button without `aria-haspopup`, so the pair is unambiguous) | `DSH:dsh-client-ui-chat/src/client/chat/TurnUsagePanel.tsx:53-118` |
| `[role="listbox"]` / `[role="option"]` | The `/` command picker (rows are read by text, never by class) | `DSH:dsh-client-ui-commands/src/client/PopupSelectView.tsx:139-141`, `:187` |
| `[data-composer-card] input[type="file"]` | The composer's hidden file input, the only scriptable attach path | `DSH:dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:522` |

P2 is only a fallback when neither P0 nor P1 is usable (`role=button` accessible names, visible copy). Once a shot relies on P2 it is labelled `P2-only` in review, which flags the selector contract as incomplete.

### 3.4 Assertion list (paired with the screenshots)

The screenshot proves "the user can see it"; the assertion proves "the semantics are right". The driver evaluates these in the same session it screenshots, reading the DOM and runtime state.

| Assertion | What it asserts | Evidence |
| --- | --- | --- |
| `assert.provider-routes` | `aaid-codex` / `aaid-claude` appear in the adapter's provider list; unrelated providers get an empty model list | `D:src/host/adapter.ts:83-118`, `D:src/shared/ids.ts:30-33` |
| `assert.model-catalog` | The selected agent's model list contains `DeepSeek-V4.1-Flash` and `resolveModel` reports a context window | `D:src/host/adapter.ts:129-162` |
| `assert.selection` | The badge's `data-aad-agent` / `data-aad-model` equal what was selected | `D:src/shared/api.ts:99-106` |
| `assert.cwd` | The external agent's cwd equals the session workspace (have it run `pwd` and compare) | `D:src/host/turns.ts:925-929` |
| `assert.create-receipt` | The badge goes `idle` → `running` → `idle` and the session view gains a `paseoAgentId` | `D:src/host/turns.ts:827-850`, `D:src/shared/api.ts:107-109` |
| `assert.stream-marker` | The assistant text contains `AAID_STREAM_OK` | `D:src/host/turns.ts:376-379` |
| `assert.reasoning` | A real agent's reasoning lands in DSH's native collapsed reasoning row; absent reasoning is not a failure | `D:src/host/turns.ts:364-379` |
| `assert.tool-cards` | At least two tool cards with `data-aad-tool-status="completed"`, kinds matching the prompt | `D:src/host/translate.ts:240-253`, ADR-004 |
| `assert.tool-error` | After a deny/failure `data-aad-tool-status="failed"` and the failure card are visible | `D:src/host/translate.ts:249-253` |
| `assert.plan-row` | `[data-aad-plan]` appears with the item states correct (the echo fixture always emits two entries: one completed, one pending) | `D:src/host/translate.ts:255-270`, `D:src/shared/events.ts:80-86` |
| `assert.approval-card` | A native pending-decision card appears **and takes the composer over**: expected `[data-question-key]` (the question card from `dsh-client-ui-user-questions`), accepted `[data-slot="conversation.approval.card"]` (DSH's tool-approval chain); approve/reject are clickable with labels equal to this request's actions; **the surface actually photographed is recorded in the meta's `surface`** (on the echo path the driver clicks Deny after the shot) | `D:src/host/permissions.ts:71-75`, `:112-137`, ADR-006 |
| `assert.approval-resolved` | After clicking Deny (or the card's reject option) the pending-decision card disappears and the turn continues, with nothing dangling; on the echo path the pending tool card turns `failed` and the text is `permission: denied` (`test/fixtures/acp-echo/agent.mjs:240-250`). An agent may ask **again** after a denial (Codex does: the run of 2026-12-09 showed three requests for one prompt), so the driver answers every card it is offered, up to its budget, and requires: the last denial left no card open **and** the turn reached `idle`; the number of denials is part of the evidence | `D:src/host/permissions.ts:246-262`, `D:src/host/turns.ts:741` |
| `assert.interrupt` | After Stop the badge is `idle`; the content already generated is retained (assistant text **or** reasoning) and the native stopped marker is shown; no further streaming | `D:src/host/turns.ts` `throwAbort`, ADR-005 |
| `assert.error-state` | With the daemon stopped, `[data-aad-notice][data-aad-notice-level="error"]` **and** the badge's `data-aad-status="error"` are both present and the composer still accepts input; the native turn-error row is supplementary. **All three failure classes land that notice**: the agent cannot be opened (`:314`), the send fails (`:336`), and `turn_failed` (`:453`); a reconnect failure uses `:864` | `D:src/host/turns.ts:349-355` (`failWith`), `:314`, `:336`, `:453`, `:864`; `D:src/shared/api.ts:107-110` |
| `assert.settings` | Under `[data-aad-settings]` every agent has a `[data-aad-agent-toggle]`, and `data-aad-connected="true"` | `D:src/shared/api.ts:46-90` |
| `assert.no-token-leak` | `index.json`, the meta files and the Job Summary never contain the real `token=` value | Security requirement (§3.2) |
| `assert.preset-listed` | `agentPresets/list` returns `id="aaid"` with no `broken` diagnostic (every session is created through that preset) | `presets/aaid.patch.yml:42-51` |
| `assert.first-message` | The first user text of a new session reaches the external agent, exactly once | `D:src/host/turns.ts:824-843` |
| `assert.badge-status` | The badge only ever shows `idle` / `running` / `error`, and transitions with the real turn | `D:src/shared/api.ts:107-109` |
| `assert.mode-readonly` | The session header/settings page exposes the current mode and no writable mode selector | `D:src/shared/api.ts:99-106` |
| `assert.model-switch` | Changing the model mid-session makes the next turn use the new model (`reconcile` or a new agent) | `D:src/host/turns.ts:856-890` |
| `assert.reload` / `assert.resume` | After a page reload the same session restores the same agent binding (`attachAgent`) and history is not reset | `D:src/host/turns.ts:895-912` |
| `assert.history-stable` / `assert.no-double-send` | Row count and order are identical before/after a reload; a resend does not create a duplicate user row | `D:src/host/turns.ts:824-843` |
| `assert.diagnostics` | The settings page's diagnostics is non-empty and carries the (redacted) failure reason | `D:src/shared/api.ts:86-87` |
| `assert.usage` | After the turn the usage/context accounting is non-empty | `D:src/host/turns.ts:416` |
| `assert.last-error` | The session view retains the previous turn's error (native error bar + badge `error`) | `D:src/shared/api.ts:107-110` |
| `assert.sse-reconnect` | On disconnect/recovery `/aaid/events` reconnects and emits a connection-kind notice | `D:src/host/service.ts:373-402` |
| `assert.generic-card` | `plain_text` / unknown details land in the `data-aad-tool="generic"` card | `D:src/host/translate.ts:249-253` |
| `assert.todo-dock` | The native dock `[data-testid="todo-panel"]` mounts from the agent's plan, its `li[data-status]` rows equal the agent's three lines **in the advanced snapshot** (`completed,pending,pending` — an ACP plan cannot express `in_progress`, see the `agent.todo` row in §3.1), and after an ordinary second turn the dock still shows the same rows — i.e. the Host re-asserted `todo/write` on `turn/start` | `D:src/host/session-structures.ts:67-98`, `D:src/host/native-events.ts:67`, `DSH:dsh-client-ui-conversation/src/client/skeleton/TodoPanel.tsx:70-101` |
| `assert.turn-usage` | The plugin's `[data-aaid-metrics]` row shows the agent's own counts (input `800`, cached `400`, output `37`) and carries a `data-tone`; DSH's native footer total (`1237`) is recorded as supplementary, non-gating evidence. The fixture reports sub-1 000 counts because the row compacts thousands | `D:src/client/turn/turn-metrics.tsx:63-69`, `:112`, `D:src/host/turns.ts:605`, `:1060` |
| `assert.command-rows` | The agent-command panel lists every command the agent advertised (`data-aaid-command-name` = `review`, `test`, `skill:release-notes`), every row's kind is `command` (ACP carries no skill flag), the `+` menu carried `[data-aaid-plus-agent-command]`, and the `/` picker's rows are recorded as a second view | `D:src/client/intake/panel.tsx:121`, `:156-158`, `D:src/client/intake/glyphs.tsx:97` |
| `assert.model-seat` | `[data-aaid-model-seat]` equals the committed model id; the opened menu lists every enabled agent (`[data-aaid-model-agent]`) and this agent's model rows include the committed one (`[data-aaid-model-row="<kind>\|<modelId>"]`) | `D:src/client/seats/model-seat.tsx:218`, `D:src/client/seats/model-menu.tsx:326`, `:444` |
| `assert.mode-seat` | After a pick, `[data-aaid-mode-seat]` reads the picked mode id **and** the agent's next answer contains `mode: <modeId>` — the chip's value plus the agent's own receipt of `session/set_mode` | `D:src/client/seats/mode-seat.tsx:339`, `test/fixtures/acp-echo/agent.mjs` (`set_mode` / prompt `mode`) |
| `assert.queue-withdraw` | `[data-aaid-queue]` contains the queued prompt's text, and the row's withdraw action removes that row (the action order is the contract; the buttons carry no data hook) | `D:src/client/turn/queue-track.tsx:101-133`, `:162` |
| `assert.rewind-tail` | `[data-aaid-rewind]` is mounted on the finished turn, offers at least one button, and a click opens a menu — the control is wired, not just drawn | `D:src/client/turn/rewind-fork.tsx:143` |
| `assert.attachment-received` | The agent reports the attachment with the byte count of the file the driver uploaded (`saw image image/png <bytes> bytes`) and counts one attachment — the agent's receipt, not the composer chip, is the evidence | `test/fixtures/acp-echo/agent.mjs` (`describeAttachments`), `test/acp-echo.test.mjs` |

### 3.5 Images (the rendered view once the acceptance workflow has committed them)

> The images below are produced by `.github/workflows/acceptance.yml` on real instances; branch runs commit them back to the repository, so **until the first successful branch run these links are broken — which means the capability is unverified**.

**Agent-scoped (6 capabilities × 3 agents = 18)**

![codex agent and model selected](acceptance/images/agent.select--codex.png)
![claude agent and model selected](acceptance/images/agent.select--claude.png)
![echo fixture agent and model selected](acceptance/images/agent.select--echo.png)
![codex streamed reply](acceptance/images/agent.stream--codex.png)
![claude streamed reply](acceptance/images/agent.stream--claude.png)
![echo fixture streamed reply](acceptance/images/agent.stream--echo.png)
![codex tool cards and plan row](acceptance/images/agent.tools--codex.png)
![claude tool cards and plan row](acceptance/images/agent.tools--claude.png)
![echo fixture tool cards and plan row](acceptance/images/agent.tools--echo.png)
![codex pending native question card](acceptance/images/agent.permission--codex.png)
![claude pending native question card](acceptance/images/agent.permission--claude.png)
![echo fixture pending native question card](acceptance/images/agent.permission--echo.png)
![codex interrupt](acceptance/images/agent.interrupt--codex.png)
![claude interrupt](acceptance/images/agent.interrupt--claude.png)
![echo fixture interrupt](acceptance/images/agent.interrupt--echo.png)
![codex daemon-down error state](acceptance/images/agent.error--codex.png)
![claude daemon-down error state](acceptance/images/agent.error--claude.png)
![echo fixture daemon-down error state](acceptance/images/agent.error--echo.png)

**Fixture-only (v0.2.0; captured for the deterministic echo fixture — each one is gating, and each name is what a red run quotes)**

![echo fixture native TODO dock](acceptance/images/agent.todo--echo.png)
![echo fixture per-turn metrics row](acceptance/images/agent.usage--echo.png)
![echo fixture agent-command panel](acceptance/images/agent.commands--echo.png)
![echo fixture attachment receipt](acceptance/images/agent.attachments--echo.png)
![echo fixture model seat and agent pane](acceptance/images/agent.model-seat--echo.png)
![echo fixture mode seat and its rows](acceptance/images/agent.mode-seat--echo.png)
![echo fixture queue track with a queued prompt](acceptance/images/agent.queue--echo.png)
![echo fixture turn tail rewind/fork actions](acceptance/images/agent.rewind--echo.png)

**Page-level (6)**

![settings page agent toggles and connection state](acceptance/images/settings.enable-agent--all.png)
![session header agent badge](acceptance/images/session.header-agent--codex.png)
![composer agent/model picker](acceptance/images/composer.agent-model--codex.png)
![inherited agent selection in a second blank session](acceptance/images/composer.inherit-agent--all.png)
![sidebar session-row agent marker](acceptance/images/dashboard.sidebar-agent--all.png)
![plugin install card](acceptance/images/install.card--all.png)


## 4. Real-instance matrix

### 4.1 Instances actually run in CI

| Instance | Type | Version (pinned by `env`) | How it reaches the model | Screenshots covered |
| --- | --- | --- | --- | --- |
| `codex` | Real Codex CLI (Paseo `CodexAppServerAgentClient`, spawns `codex app-server`) | `AAID_CODEX_VERSION=0.174.0` | Paseo `agents.providers.codex.env`: `OPENAI_BASE_URL=https://ai.cgxyserver.xyz`, `OPENAI_API_KEY=${{ secrets.AAID_LLM_API_KEY }}`, explicit `models: [DeepSeek-V4.1-Flash]` | `agent.select`, `agent.stream`, `agent.tools`, `agent.permission`, `agent.interrupt`, `agent.error` |
| `claude` | Real Claude Code CLI (Paseo `ClaudeAgentClient`, the SDK spawns `claude`) | `AAID_CLAUDE_CODE_VERSION=2.1.337` | Paseo `agents.providers.claude.env`: `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL=DeepSeek-V4.1-Flash`; `disallowedTools:["WebSearch"]` | Same as above |
| `echo` | The repository's **ACP echo fixture** (`test/fixtures/acp-echo/agent.mjs`, an NDJSON JSON-RPC ACP agent) | fixed in-repo, no version drift | Calls no model; the prompt text selects the behaviour (full trigger table in `test/fixtures/acp-echo/README.md`): text echo by default, one `execute` tool call (`shell`), a two-step plan (`plan`), a two-snapshot three-row plan (`todo`), a permission request (`write`/`permission`), a question and a mode request (`question`, `switch mode`), a command list (`commands`), a context/usage report (`usage`), an attachment receipt (`image`/`file`/`attach`), an open-ended turn (`slow`) and, for the seat/queue shots, the agent's own `mode: <id>` receipt (`mode`); no thought chunks | the six v0.1.0 agent-level capabilities **plus** the eight v0.2.0 fixture capabilities (`agent.model-seat`, `agent.mode-seat`, `agent.todo`, `agent.usage`, `agent.commands`, `agent.attachments`, `agent.queue`, `agent.rewind`); the deterministic baseline |

All three run against **one** `dsh --profile web` instance (isolated `DSH_HOME`) and **one** real Paseo daemon (isolated `PASEO_HOME`, `127.0.0.1:6867`).

**Why a fixture is mandatory**: a real agent's behaviour is decided by the remote model, so nothing guarantees that it calls "plan", performs a "fetch" or asks for permission on any given run. The fixture speaks the same ACP protocol over the same daemon → plugin → DSH event chain, with a script instead of a model, which separates "plugin wiring" from "model randomness". The fixture **cannot** replace the real instances: it proves nothing about a real CLI's protocol adaptation.

**Why the other agents do not run in v0.1.0 CI**:

| Agent | Why it is not in CI |
| --- | --- |
| `antigravity` (`agy acp`) | Requires a Google account login; a runner cannot log in interactively and cannot legally hold account credentials in CI. |
| `cursor` (`cursor-agent acp`) | Requires a Cursor account login and has no documented base-URL override, so it cannot point at the gateway. |
| `opencode` (v1/v2) | Can point at the gateway, but the v2 config schema and provider floor (≥2.0.10) are unverified (grade B); v0.1.0 does not take on unverified third-party configuration surfaces. |
| `pi` / `omp` | Only configurable through HOME files, with no injection point on the Paseo side; `--mode rpc` combined with the gateway is unverified (grade B). |
| `copilot` / `muse` | Requires a GitHub login / uses the private MSP protocol, which the gateway cannot proxy (grade C). |

**Does the plugin still cover those agents?** Yes. The plugin is provider-agnostic: the agent list comes from the daemon's `agents.providers` (`D:src/host/catalog.ts:49-96`), and the agent kind is only a route suffix (`D:src/shared/ids.ts:30-33`). Adding an agent means adding one provider entry in Paseo configuration, with no plugin code change; therefore the agents not run above go through the **same assertions** (§3.4) and the **same P0/P1 selectors**, with their differences absorbed by the Paseo daemon (ADR-001). v0.1.0 is only accountable for the two real instances (codex, claude) plus the fixture.

### 4.2 Fixture contract (`test/fixtures/acp-echo/agent.mjs`, landed; written from its measured behaviour)

- Shape: a dependency-free Node script speaking newline-delimited JSON-RPC 2.0 over stdio; stdout carries the protocol only, diagnostics go to stderr.
- Requests: `initialize` (echoes the requested `protocolVersion`, declares `loadSession:false`), `session/new` (`{sessionId:"echo-<n>", modes:{currentModeId:"default", availableModes:[default, read-only]}}`), `session/prompt`, `session/set_mode`, `session/close`; unknown methods answer `-32601`. Notifications: `session/update` and `session/cancel` (`session/cancel` is a notification and is never answered).
- Prompt scripts (all driven by the last user text; the same input always yields the same output):
  - default: an `agent_message_chunk` with the text `echo: <prompt>`;
  - contains `shell`: adds one `execute` tool call (`git status --short`, `in_progress` then `completed`);
  - contains `plan`: adds one `plan` with **exactly two** entries (one `completed`, one `pending`);
  - contains `write` or `permission`: first a `tool_call` (`title:"Write notes.txt"`, `kind:"edit"`, `status:"pending"`), then **`session/request_permission`** with the options `allow_once` (Allow once) / `allow_always` (Always allow) / `reject_once` (Deny). Allowed → the tool call becomes `completed` and the text is `permission: granted` (`granted (always)` when always is chosen); denied → `tool_call_update` `failed` and the text is `permission: denied`; timeout or `session/cancel` → the text is `permission: cancelled` with `stopReason:"cancelled"`. **The approval branch does not echo the prompt text**; it is identified by `permission: <decision>`.
  - every branch ends with `stopReason:"end_turn"` (`"cancelled"` when cancelled).
- It never emits `agent_thought_chunk`: the fixture has no reasoning, so `agent.stream--echo` does not require a reasoning row (§3.4 `assert.reasoning` only checks rows that appear).
- Knobs: `AAID_ECHO_DELAY_MS` (default `0`, simulated latency per phase, which is what makes the running state catchable; the workflow sets `1200`) and `AAID_ECHO_PERMISSION_TIMEOUT_MS` (default `120000`, how long an unanswered approval waits before self-answering `cancelled`).
- Start: `node test/fixtures/acp-echo/agent.mjs`; register as a Paseo provider: `extends:"acp"`, `label:"Echo (AAID)"`, `command:["node","<absolute repo path>/test/fixtures/acp-echo/agent.mjs"]`, `models:[{id:"echo-1",label:"Echo 1",isDefault:true}]`. **`command` must be an array of strings** (`ref/paseo/packages/protocol/src/provider-config.ts:53`: `z.array(z.string().min(1)).min(1)`); a single string is rejected by the daemon schema at startup.
---

## 5. The three most fragile links and their mitigations

Adapted from `docs/research/ci-harness.md` §12.2 and narrowed to this repository's wiring.

### ① Gateway semantic compatibility (codex `/v1/responses`, claude `/v1/messages`, streaming + tool events)

- **Fragile point**: the route existing is not the same as the semantics being complete. `DeepSeek-V4.1-Flash`'s `tool_use`/`function_call` event sequences on a third-party endpoint are unverified; if they are incompatible, the tool-card and permission-card screenshots simply do not exist, while the failure looks like "the model talks, but no tool cards appear" — indistinguishable from a UI bug. The concurrency cap (20 per workspace) and `rate_limit_error` amplify this.
- **Mitigation**: ① `acceptance.yml` probes first with exponential backoff (`GET /v1/models` plus one 1-token chat; retry only 429/5xx, 3 attempts, with jitter); ② agents run serially (single job, serial inside the script, no parallel matrix) and the run records `gateway.mode=direct`; ③ the fixture covers the deterministic half so "plugin wiring failed" and "gateway incompatible" are distinguishable on the screenshots; ④ incompatibility fails the run with a written reason — never a green skip.

### ② Selector contract (`data-aad-*` missing or refactored away)

- **Fragile point**: DSH's `data-slot` expresses layout and core parts, not "which agent is selected / is it streaming / what state is that tool card in". Without plugin-owned hooks, Playwright falls back to role+text, and any copy change (wrapping, punctuation, i18n) turns the whole screenshot flow red.
- **Mitigation**: ① the P0 contract in §3.3 is **part of the plugin's acceptance standard**; a missing hook marks that screenshot unverified; ② selectors live in one central table in `scripts/e2e/screenshots.mjs` (no inline selectors inside a shot); ③ add a gateway-free contract test to `ci.yml`'s deterministic lane (optional this version) that only asserts every `data-aad-*` root node exists, exposing a missing hook on the main line instead of in acceptance; ④ P1 uses only the verified native slot names in §3.3 — never guess.

### ③ Daemon / CLI version drift and leftover processes

- **Fragile point**: Paseo 0.20.2 removed startup flags such as `--port` / `--foreground` (the address now comes from `daemon.listen`); using the old flags fails immediately with `REMOVED_LAUNCH_OPTION` (the good case), while a daemon left over from the previous run silently reuses the old configuration (the bad case: screenshots no longer match the current code). Vendor CLIs and DSH have the same exposure.
- **Mitigation**: ① isolate `PASEO_HOME` / `DSH_HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` under `$RUNNER_TEMP`, and have step 0 clean up and run `paseo daemon stop --force`; ② pre-check `ss -ltn "sport = :6867"` before starting, fail fast on a socket in use and dump `ss -ltnp`; ③ after start, assert `paseo.pid`'s `listen` matches the expectation and `local-credential` exists before continuing; ④ versions appear exactly once, in the workflow's top-level `env` (`AAID_DSH_VERSION`, `AAID_PASEO_VERSION`, `AAID_CODEX_VERSION`, `AAID_CLAUDE_CODE_VERSION`), so upgrades are one-line changes; ⑤ `.meta/*.json` records `versions` and `runId`, making "old daemon / old CLI was used" auditable after the fact.

---

## 6. Reproducing it

### 6.1 Manual trigger

```bash
# Full run: every agent in the checked-in matrix (codex + claude + fixture), capturing and judging everything
gh workflow run acceptance.yml --ref main

# Install only one real agent CLI (the matrix still decides which agents are driven; narrowing means editing the matrix)
gh workflow run acceptance.yml --ref main -f agents=codex

# Report-only: capture and upload images, never fail on missing shots (debugging, not acceptance)
gh workflow run acceptance.yml --ref main -f screenshot_only=true

# Local equivalent (needs a real DSH URL; writes to the same path)
node scripts/e2e/screenshots.mjs --url "$DSH_URL" --out docs/acceptance/images --matrix acceptance/matrix.json

# Inspect a run
gh run list --workflow acceptance.yml
gh run watch <run-id>
```

### 6.2 Artifacts and where the images land

| Artifact | Name | Contents | Retention |
| --- | --- | --- | --- |
| Screenshots | `aaid-acceptance-screenshots` | `docs/acceptance/images/**` (including `index.json` and `.meta/<capability>--<agent>.json`) | 30 days |
| Failure scene | `aaid-acceptance-playwright-report` (failure only) | Playwright HTML report + failure screenshots + traces | 14 days |
| Logs | `aaid-acceptance-logs` | `dsh.log`, `paseo.log`, redacted `paseo-config.json`, `environment.json`, `gateway-probe.json` | 14 days |

The in-repo path is exactly `docs/acceptance/images/<capability-id>--<agent>.png`. **Commit-back mechanism**: after a successful capture phase, branch runs (`workflow_dispatch` and branch `push`) commit `docs/acceptance/images/**` and push it back to the current branch with the message `chore(acceptance): refresh native-UI screenshots [skip ci]`; PR and tag runs only upload the artifact. The images on `main` are therefore the evidence of the most recent branch run and the embeds resolve naturally; **a missing or deleted image always means that capability is unverified**. The `index.json` and `.meta` fields are described in §3.2.

### 6.3 Files still required in this repository but outside this specification

This specification consists of documentation plus workflows. The files below belong to other owners and **must be supplied before acceptance can run**:

| File | Responsibility | Notes |
| --- | --- | --- |
| `scripts/e2e/screenshots.mjs` | Drive the browser and produce screenshots (owned by the Lead) | CLI contract and result line in §3.2; merges each phase into `index.json`/`.meta`, exits non-zero when one required entry is missing, and never prints the token |
| `acceptance/matrix.json` | The **single source of truth** for the matrix (checked in) | Shape and `exclude` in §3.2; the workflow passes `--matrix acceptance/matrix.json` through and never derives or rewrites it |

Already landed (verified while writing this, with implementation locations): the fixture `test/fixtures/acp-echo/agent.mjs` (contract §4.2); the P0 hooks and native row rendering in `src/client/**` (badge `D:src/client/session-badge.tsx:82-85`, plan row `D:src/client/plan-row.tsx:70`, notice row `D:src/client/notice-row.tsx:69-70`, tool card `D:src/client/tool-views.tsx:648`, settings page `D:src/client/settings.tsx:141-240`); the Host-side failure evidence `failWith()` recording a `level:"error"` notice (`D:src/host/turns.ts:349-355`).

---

## 7. Consistency with the v0.1.0 exclusions

| Exclusion | Where it lives in this spec | Consistency check |
| --- | --- | --- |
| No MCP injection into external agents (ADR-009) | C.3.14, C.6.9 and C.3.13 are all `不做(设计决定)`; the capability table contains no "MCP tool card" acceptance item | No screenshot or assertion depends on MCP injection; neither the fixture nor the real agents need MCP |
| No extra system prompts/persona (ADR-009) | The AAID preset's persona is a `complete:true` **replacement**, not an addition (`presets/aaid.patch.yml:58-67`); §2 has no capability row for it | No DSH system-prompt or tool advertisement is visible in the screenshots; `agent.stream--*` is the evidence |
| No Paseo-style workbench (ADR-009) | Terminals, queues, worktrees, sub-agents, archiving, slash/skills/schedules, attachments, diff panel are all `延后` or `不做`, each citing its ADR | All 44 + 22 rows in §2.11 are outside the v0.1.0 verdict |
| Non-conversation capabilities never pass | `必测` contains only the §5.2 conversation-essential items (18 rows including first-message forwarding) | Any new "required" item must first enter `docs/research/paseo-capabilities.md` §5.2, then this document |
| Model/agent selection does not use Paseo's two-stage picker (ADR-008) | C.1.3/C.1.4 are carried by the native model picker; C.5.4/C.5.5 are not done | The `composer.agent-model--all` screenshot proves provider grouping and default inheritance both come from DSH |
| Plugin-owned events are log-only (ADR-007) | Plan/notice rows are carried by `plugin:all-agents-in-dsh/*` records that never enter the model context | No "model-visible" assertion exists; `assert.plan-row` only reads the UI |

---


## 8. The v0.2.0 verdict: implemented / equivalent / not done

§1's bar is unchanged; what changed is *what is judged*. v0.1.0 proved the conversation loop; v0.2.0 projects the agent's real control surface into DSH's native UI. The 44 rows that said `延后(v0.2+)` therefore split three ways.

### 8.1 Implemented (30 rows; 8 of them are now judged)

| Surface | Capability IDs | Carrier (code anchor) | Evidence |
| --- | --- | --- | --- |
| Model / thinking seat | C.1.5, C.2.6, C.2.7, C.2.9, C.2.10, C.2.11, C.3.2, C.3.10 | `src/client/seats/model-seat.tsx`, `src/host/control.ts` (`setModel`, `setThinking`), `src/host/model-guard.ts` | `composer.model-seat--*`, `composer.agent-locked--*`, `model-selection-guard--*` |
| Modes (the agent's own permission surface) / feature controls | C.3.18, C.5.2, C.5.3, C.7.16 | `src/client/seats/mode-seat.tsx`, `feature-controls.tsx`, `src/host/control.ts` (`setMode`, `setFeature`) | `composer.mode-seat--*`, `composer.feature--echo` |
| Attachments and command intake | C.4.3, C.4.4, C.4.5, C.4.6, C.6.12, C.6.13 | `src/host/prompt-capture.ts`, `src/host/adapter.ts`, `src/client/intake/**`, `presets/aaid.patch.yml` (empty skill registry) | `agent.attachments--echo`, `agent.commands--echo`, `slash.agent-commands--echo` |
| Plan / checklist / sub-agents | C.6.8, C.6.10, C.6.11 | `src/host/session-structures.ts` (writes `todo/write`, `subagent/catalog`), `src/client/turn/subagent-footer.tsx` | `agent.todo--echo`, `agent.subagents--echo` (not observable on this lane, see 8.3) |
| Pending interactions (permission/plan/question/mode) | C.7.3, C.7.4, C.7.11, C.7.12, C.7.14, C.7.15 | `src/host/approvals.ts`, `src/client/approval/**` (composer chain + `renderFactorySlot('conversation.approval.card')`) | `approval.tool--*`, `approval.plan--*`, `approval.question--*`, `approval.headless--echo` |
| Turn interaction (queue / steer / usage / rewind / fork) | C.5.5, C.5.7, C.5.8, C.5.10, C.7.1, C.7.17, C.7.18, C.8.4, C.8.5, C.8.11, C.8.13, C.8.16, C.8.17 | `src/client/turn/{queue-track,background-pill,turn-metrics,rewind-fork}.tsx`, `src/host/control.ts`, `src/host/turns.ts` (`turnBoundaries`) | `agent.queue--echo`, `agent.usage--echo`, `agent.rewind--echo`, `agent.fork--echo` |

`30 rows = the 8 judged rows (C.3.18, C.7.14–C.7.18, C.8.16–C.8.17) + 22 rows covered through the capability matrix`; `C.7.1` was already `断言验证` and is not counted twice.

### 8.2 Equivalent reimplementation (4 rows: non-AAID Sessions)

The model and permission slots are **single** slots, so v0.2.0 replaces them outright (ADR-012). Drawing nothing for non-AAID Sessions would be a regression, so the same code's native branch reproduces the shipped controls: C.2.6, C.3.2, C.7.11, C.7.12, proven by `composer.model-seat-native` and `composer.mode-seat-native`. Their bar is the shipped behaviour (same `modelDirectories` snapshot, same `/permission` submit path, same `RiskConfirmation` risks); the only difference is which code renders them, which is why they are listed apart from 8.1.

### 8.3 Evidence gaps (implemented, not observable on this lane)

| Capability | Why no screenshot can prove it |
| --- | --- |
| C.4.6 the agent's own view of an attachment (fixture part is proven) | The fixture echoes the byte counts it received; a real CLI's native attachment rendering cannot be inferred from a DSH screenshot |
| C.6.10 / C.6.11 sub-agents | The ACP wire has no "I spawned a sub-agent" event, so no deterministic agent can produce a row. The `subagent/catalog` write and the `external` row are proven by unit tests and code anchors |
| C.7.16 feature controls | ACP exposes no provider feature vocabulary; the empty state is the honest screenshot |
| C.8.13 background tasks | Same: ACP has no background-task concept. The empty state is captured; row rendering is covered by unit tests |

These are neither `FAIL` nor `PASS`: they are judged rows whose lane has a documented wire-protocol hole, and a red run that only fails here names that hole.

### 8.5 What the v0.2.0 lane measured

The lane is green: **26 of 26 describable shots in phase A, 3 of 3 in phase C's
daemon-down phase, and 3 of 3 in phase B**, with no errors and nothing missing
(`AAID_ACCEPTANCE_RESULT {"verdict":"pass", …}`). The three remaining echo rows
(`agent.commands--echo`, `agent.attachments--echo`, `agent.queue--echo`) were a
specification gap when this was first measured; the paragraphs below record what closing
that gap turned up.

Reaching that number fixed four real defects, each found by the lane and each fixed in the
product rather than in the assertion:

| What the lane showed | What was wrong | What changed |
| --- | --- | --- |
| every permission request waited out `120000ms` and then surfaced as a *question* card | the lane only knew DSH's shipped approval card and its question card; v0.2.0 draws the request itself, so nothing it knew was ever on screen | the lane finds `[data-aaid-approval]` first and presses the card's own verbs, falling back to the shipped card's labels when the approval package supplied the factory instead |
| a request answered by the bridge's timeout even though the card had closed | `ApprovalBridge.answer()` reported success for a `requestId` it was not waiting on, so the caller cleared the pending view and the real request kept waiting | a stale answer is refused and names the request that is actually waiting; the card stays answerable |
| a codex tool request denied **0.7 s** after it arrived, failing the shell call | the composer's card answered `Escape` as a refusal, and releasing a torn-down card refused on the person's behalf | `Escape` no longer decides anything, and a torn-down card stays silent: the Host bridge still has the fallback, and a fabricated denial cannot be taken back |
| `agent.tools--codex` pressed allow 85 times and the Host received none of them | with the shipped card on screen the wrapper was there but its verb buttons were not, so the press looped without pressing | the press falls back to the shipped labels, and a card with no usable button is reported instead of counted as an answer |

Two lane-side defects were also cleared because they hid the product: a composer that was
still mounting its chips was judged as the wrong Session, and a `product-gap` skip was
counted as lost evidence.

The same lane then cleared the three echo rows that the paragraph above used to write off as
a specification gap, and one of them was a product defect of exactly the kind the complaint
named — *attachments never reach the agent*:

| What the lane showed | What was wrong | What changed |
| --- | --- | --- |
| the composer drew the image (thumbnail, "查看原图"), the prompt said only "look at this attachment", and the fixture reported no image block at all | two defects, one behind the other. `LlmModelInfo.inputModalities` is a **negative** capability when omitted, so DSH rewrote the picture into a text reminder before the step ever reached the route; and once it did reach the route, the capture read only the **newest** user message, while DSH appends its own per-step reminder as a user message and carries the person's pictures on an earlier one | the route declares `['text', 'image']` in both the catalog listing and the exact model resolution the composer consults, and the capture walks back to the newest user message that actually carries a block. The Host log now proves the hand-off: `carries 1 image(s), 0 file(s)` |
| the `+` entry was on screen but its panel never listed a row | the panel asks for the catalog as soon as it opens, and the Host answered "ready, zero rows" for a Session whose agent had not started yet — caching that emptiness. The next read then never asked again | an unbound Session's catalog is dropped back to `idle` instead of cached as empty, and the client asks once more when the binding arrives |

Two rows were judged by the wrong evidence rather than by a broken product:

- **attachments** blocked on the composer listing the file *by name*, which a thumbnail does
  not do; the capability now sends either way, waits for the upload behind the preview, and
  asserts the fixture's own sentence about the bytes that arrived.
- **commands** pressed the platform's icon instead of the platform's row around it, so the
  press opened the shipped command panel and the lane reported a row that "did not open
  anything" for a row that was right there. The call is now made the way a person can make
  it — typing the command name and pressing Enter — and the `+` row is reported separately as
  discoverability evidence.
- **queue** has no data to show: the daemon answers `queue: 0 item(s), held=false` and
  `Background work inventory is unavailable` for every ACP agent, so the track this bundle
  projects cannot exist for these agents. That is a provider limit, not a rendering bug;
  `agent.queue--echo` stays declared as a `product-gap` skip and §8.4 carries the reason.

### 8.4 Not done (14 rows, mechanism-level reasons)

| Capability IDs | What | Why not |
| --- | --- | --- |
| C.1.7, C.1.8, C.1.12 | Paseo's agent grouping, project/workspace switching, direct agent addresses | Session creation and Workspaces belong to the host (`ctx.sessions.create` + Workspace); a plugin decides the `agentPreset` and the model route. A second workspace navigator is a second truth |
| C.6.2, C.6.3, C.6.4, C.6.5, C.6.6 | MCP server management, rich attachments (directories, pasted image sets, folder drops), attachment presigning | MCP injection is excluded by ADR-009; DSH hands a plugin exactly `FileBlock`/`ImageBlock` references (`dsh-llm`), so the plugin cannot invent attachment shapes the host never produced |
| C.6.9 | Paseo's per-call "abort this tool" | The external call already ran in the agent process; what DSH can stop is the **turn** (`cancel`), not a call that happened |
| C.6.12 (the Paseo command palette's own keys/search) | Paseo's palette interaction | This plugin registers one `/` source (ADR-016); the popup itself is DSH's command palette, and its keys and search belong to the host UI |
| C.6.13 (managing the agent's skills) | Installing/uninstalling agent skills | The skill directory belongs to the agent; the plugin only projects the list the agent reports |
| C.7.2 | Paseo's approval history list | In DSH an approval is a per-interaction card (the host writes `approval/asked` for its own audit); a history list would read host audit surfaces and is a DSH product decision |
| C.7.9 | Per-request approval timeout UI | The budget is a deployment setting (`pendingAnswerTimeoutMs`), not per-Session UI |
| C.8.3 | Paseo's usage chart/history | The control plane currently projects the last finished turn's usage (`AaidUsageView`); drawing history would mean inventing data |

> Relationship to §7: the old §7 states where v0.1.0's exclusions land in this spec; this section states what is still not done after v0.2.0. Both hold.

---

## Appendix: how this spec relates to the other documents

| Document | Relationship |
| --- | --- |
| `docs/research/paseo-capabilities.md` | Authoritative source for the capability inventory and Paseo-side evidence; §2 cites it row by row |
| `docs/research/dsh-native-surfaces.md` | Source for the DSH-side slots/primitives/selectors; the P1 list in §3.3 comes from it plus the installed source |
| `docs/research/ci-harness.md` | Source for the workflows, startup sequence, screenshot matrix and stability design (§3–§9, §12) |
| `docs/ARCHITECTURE.md` | Authoritative ADRs; every `不做` in §2 points at one |
| `.github/workflows/acceptance.yml` | The executor of this spec: produces the §3 screenshots and the §3.4 assertion results, and commits the images back on branch runs |
| `.github/workflows/ci.yml` | The main-line quality gate (build/typecheck/unit/tarball); produces no screenshots and is not the verdict basis here |

## Appendix: points not verified here, to confirm on the first real run

1. Whether `DeepSeek-V4.1-Flash` behind the gateway returns complete tool event sequences for codex's `/v1/responses` and claude's `/v1/messages` (§4, §5①).
2. Whether the real models reliably emit reasoning (so the reasoning row inside `agent.stream--codex/claude` may be empty; `assert.reasoning` only asserts rows that do appear, and the fixture image is the deterministic baseline).
3. Whether the real models actually invoke plan/fetch tools when prompted (fixture is the baseline; real images are extra evidence).
4. The real DOM nesting of the §3.3 P1 slots, and whether `data-aad-*` shows up inside DSH's virtualized/lazily mounted containers (the P1 list comes from DSH 0.2.2-rc.5 source, not yet confirmed on a live page).
5. The write order of `paseo daemon config set daemon.listen` versus hand-written `agents.providers` (this spec writes providers first, then `config set`, then `daemon run`; if `config set` clobbers providers, the order must be reversed).
6. Whether the token/time budget for 23 screenshots plus two driver processes fits inside the 60-minute job timeout (`docs/research/ci-harness.md` §9.4 estimates 15–25 minutes for 3 agents).
