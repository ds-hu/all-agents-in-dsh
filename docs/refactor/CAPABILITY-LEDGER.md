# Capability Ledger & Refactor Baseline (PR 01+)

> Tracking artifact for [NEXT.zh.md](NEXT.zh.md) (baseline `25d85c2` / v0.10.5, plan commit `ae3ae44`).
> All evidence comes from GitHub Actions runs on exact SHAs. No local builds, tests, browsers, or screenshots.

## 1. PR 01 Baseline Snapshot

| Field | Value |
| --- | --- |
| Baseline commit (docs) | `ae3ae44748fc05fddfa86c57eeea33e90a106bbe` (code baseline `25d85c2443ff76f2ee391cf4cf9f4bc40b5adc92`, `v0.10.5`) |
| Node.js | `24.22.3` |
| DSH Web | `0.3.0-rc.4` |
| Paseo | `@getpaseo/server` `0.22.3`, `@getpaseo/protocol` `0.22.3` |
| Engine bundle | `lib/paseo-engine.mjs` (`7,701,067` bytes, 7 built-in provider plugins) |
| Structural budgets | `src/host/aaid-service.ts` `325/350` lines; single primitives seam (`src/client/ui/dsh-ui.ts`) |
| `ci.yml` baseline | Run [`51759015133`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51759015133) — **pass** (`305 pass / 0 fail`, tarball `261` files / `12,727,441` bytes) |
| `e2e-embedded.yml` baseline | Run [`51759015223`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51759015223) — **pass** (`full`: settingsDiagnostic, sessionSetup, streamingToolsTodoUsage, permissions, queueAndRecovery, reloadPersistence, plusAndSlashMenu, newSessionMemory; `reopen`: `reopenAfterRestart` ok, `pageErrors: []`) |
| Legacy `acceptance.yml` | Run [`51750541351`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51750541351) on `v0.10.5` — **historical daemon-era evidence (failure)**; still depends on external daemon stop / port checks and legacy `echo` provider id instead of embedded `acp-echo`. Not used as embedded success criterion until PR 18 rewrites it. |

### Golden walkthrough sequence (Section 1 / 3.1)

`Send A → tool requests permission → queue B → refresh → approve A → B starts → late duplicate turn_completed(A) → B completes → restart host & send C`

Required invariants:
1. Exactly three user inputs recorded (`A`, `B`, `C`).
2. Exactly one permission response sent to Paseo for `A`.
3. `B` keeps its subscription through late `turn_completed(A)` and settles completely.
4. `C` enters the provider without copies of `A` or `B`.
5. Native DSH sessions remain untouched throughout.

Note on gate coverage: `test/fixtures/acp-echo/agent.mjs` supports `session_ready`, `received`, `first_frame`, `permission_request`, and `terminal` via `AAID_ECHO_CONTROL_DIR` / `AAID_ECHO_PAUSE_GATES`. ACP has no client-subscribe wire frame, so the `subscribed` gate is exercised directly in the engine-contract harness (`test/helpers.mjs#createOrchestratableEngine`).

## 2. Risk Register (R1–R10)

| ID | Baseline finding | Target PR | Before / After Actions evidence |
| --- | --- | --- | --- |
| R1 | `TurnDriver.handleEvent` returns `true` for duplicate `lastSettledTurnId`, ending chained turn B | PR 02, PR 06 | TBD |
| R2 | `queued` receipt releases subscription early; `nextTurnPending` reuses original DSH turn | PR 06, PR 07 | TBD |
| R3 | `sessionViewOf` resets `turnState: idle`, empty queue/pending; `SessionGet` only re-reads background | PR 08, PR 09 | TBD |
| R4 | Global `seq` filtered per subscriber causes false gaps; client logs `: resync` comment only | PR 08 | TBD |
| R5 | `switchProvider` ignores `allowMidChatProviderSwitch`; `applyDraftPicks` can mutate bound session | PR 03 | TBD |
| R6 | `applyRewind` clears boundaries/todos identically across all 3 scopes; no DSH branch sync | PR 14 | TBD |
| R7 | `extractInput` accepts missing `source.kind`; `promptText` can prepend `seedPrompt`; separate `forward` path | PR 04, PR 05, PR 15 | TBD |
| R8 | `controls` & `features` returned separately; `applyConfig` partial setters leave mixed state on failure | PR 10 | TBD |
| R9 | `BindingStore` fails open on corrupt/future/write-failure; `openAgent` silently wipes `paseoAgentId` on `UNKNOWN_AGENT` | PR 03, PR 13 | TBD |
| R10 | `acceptance.yml` still expects external daemon and legacy `echo` provider | PR 01, PR 18 | Baseline run `51750541351` classified historical |

## 3. Section 4.1 Capability Ledger

Status vocabulary: `real-pass` (真实 provider 通过) · `echo-pass` (仅替身通过) · `incomplete` (实现不完整) · `unverified` (待验证) · `unsupported` (上游明确不支持) · `excluded` (产品明确排除).

| Capability group | Core / existing entry | AAID engine / RPC / event | Native DSH surface | Echo/Unit status | Real provider status | Gap / owning PR |
| --- | --- | --- | --- | --- | --- | --- |
| Discovery, readiness, refresh, overrides & custom ACP | `providers`, `onProvidersChange`, `applyRuntimeConfig` | `catalog.get`, `catalog.refresh`, `catalog` SSE | `settings.section`, `plugins.bundle.config` | echo-pass | unverified | PR 10, PR 17 |
| Workspace, trust, create, bind, restore | `createAgent`, `getHandle`, `agentSnapshot` | `TurnDriver.openAgent`, `BindingStore` | native session & workspace chooser | incomplete | unverified | PR 03 (trust fail-closed & UNKNOWN_AGENT), PR 04, PR 13 |
| Model, mode, reasoning, options, features | `models`, `modes`, `controls`, `applyConfig` | `session.draftPicks`, `session.setModel/Mode/Thinking/Option` | `conversation.input.model`, `conversation.input.left` | incomplete | unverified | PR 10 (features vs options, partial apply recovery) |
| Slash commands & user skills | `draftCommands`, `commands` | `commands.get` | wrapped `command` trigger source (`/` and `+`) | echo-pass | unverified | PR 11 (abort/generation cache, IME) |
| Text, image, file, multi-block, retry | `uploadFile`, `send` | `TurnDriver.extractInput` | native composer attachments | incomplete | unverified | PR 04, PR 05 (source classification, atomic batch, byte check) |
| Queue, withdraw, promote, steer, interrupt, out-of-band | `queue`, `withdrawQueued`, `promoteQueued`, `send` receipt | `queue.*`, `turn.cancel`, `aaid-listeners` | `conversation.input.dock` (`QueueDock`) | incomplete | unverified | PR 06, PR 07 (single owner, no silent steer→interrupt) |
| Interrupt, cancel, timeout, error, reconnect | `cancel`, `timeline.subscribe`, snapshot query | `TurnDriver`, `HostStream`, `AaidSessionStore` | native stop button & error row | incomplete | unverified | PR 02 (R1), PR 06 (state machine), PR 08 (epoch/revision/resync) |
| Text, reasoning, tool lifecycle & results, notice | `AgentStreamEvent`, `timeline`, provider notice | `normalizer`, `stream-emitter`, `tool-mapper` | native chat flow & tool cards | echo-pass | unverified | PR 12 (sample table, read-only mapping, todo/usage) |
| Permission, plan review, questions, mode request | `respondToPermission`, pending read | `interaction-bridge`, `pending.answer` | `conversation.composer` → `approval.card`, `userQuestions` | echo-pass | unverified | PR 09 (pending re-read, option-id fidelity, single path) |
| Todo list, usage, cost, context window, metrics | `todo/write`, `usage`, `metrics` | `onTodos`, `onUsage`, `toDshTokenUsage` | native todo panel, `ContextMeter` | echo-pass | unverified | PR 12 (zero vs absent, empty todo replace, tool-only tail) |
| History listing, restore, import & dedupe | `recentProviderSessions`, `importProviderSession` | `import.recent`, `import.apply` | settings/import flow | incomplete | unverified | PR 13 (atomic commit, workspace filter, dedupe, archive) |
| Rewind conversation / files / both | `rewind` (`conversation` / `files` / `both`) | `rewind.apply` | `conversation.chat.assistant-actions` | incomplete | unverified | PR 14 (per-scope semantics, DSH branch, anchor audit) |
| Blank create, fork with context, provider handoff | `buildForkContext`, `switchProvider` | `fork.context`, `session.switchProvider` | `assistant-actions`, composer pending notice | incomplete | unverified | PR 15 (preview/confirm, no persistent seedPrompt, binding gen) |
| Background list, updates, stop | `background`, `onBackgroundChange`, `stopBackground` | `background.get`, `background.stop` | `QueueDock` / activity panel | echo-pass | unverified | PR 16 (stop-token hygiene, lifecycle status) |
| Subagents discovery, timeline, nav, detach, archive, unarchive | `subagents`, `fetchProviderSubagentTimeline`, `archiveProviderSubagents`, `unarchiveAgent` | `SubagentMirror`, `subagents.*` | session activity panel | echo-pass | unverified | PR 16 (generation key, cycle guard, read-only nav) |
| Session close, detach, archive, restore | `detachAgent`, `archiveAgent`, `unarchiveAgent` | `detach`, `archive` | session lifecycle | incomplete | unverified | PR 13 |
| Title, labels, unread, attention | inspect locked `@getpaseo/server` | N/A | DSH native session metadata | unverified | unverified | PR 11, PR 13, PR 16 |
| History reconcile, reload session, pending resume | inspect locked `@getpaseo/server` | N/A | recovery prompts | unverified | unverified | PR 08, PR 13, PR 17 |
| Diagnostics, settings, engine lifecycle | `providerDiagnostic`, `ready`, `dispose` | `settings.*`, `provider.diagnostic`, `EmbeddedEngineRuntime` | `settings.section`, `plugins.bundle.config` | echo-pass | unverified | PR 04 (secret redaction), PR 17 (layering & rollback) |
| Default zero injection | `AgentManager` options, `resolveWorkspaceApproval`, OpenCode bridge | `scripts/paseo-engine/entry.ts` | N/A (policy contract) | incomplete | unverified | PR 04 (HOME sentinel, OpenCode bridge audit, fail-closed trust) |
| Remote daemon, speech, tunnels, multi-host | excluded by scope | excluded | N/A | excluded | excluded | Out of scope per NEXT.zh.md §4.2 |
