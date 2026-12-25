# Capability Ledger & Refactor Evidence (PR 01–18)

> Tracking artifact for [NEXT.zh.md](NEXT.zh.md) (code baseline `25d85c2` / v0.10.5, plan commit `ae3ae44`).
> All evidence comes from GitHub Actions runs on exact SHAs. No local builds, tests, browsers, or screenshots.

## 1. Environment & Baseline Snapshot

| Field | Value |
| --- | --- |
| Baseline commit (docs) | `ae3ae44748fc05fddfa86c57eeea33e90a106bbe` (code baseline `25d85c2443ff76f2ee391cf4cf9f4bc40b5adc92`, `v0.10.5`) |
| Node.js | `24.22.3` |
| DSH Web | `0.3.0-rc.4` |
| Paseo | `@getpaseo/server` `0.22.3`, `@getpaseo/protocol` `0.22.3` |
| Engine bundle | `lib/paseo-engine.mjs` (7 built-in provider plugins) |
| Structural budgets | `src/host/aaid-service.ts` `334/350` lines; single primitives seam (`src/client/ui/dsh-ui.ts`) |
| `ci.yml` baseline | Run [`51759015133`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51759015133) — **success** |
| `e2e-embedded.yml` baseline | Run [`51759015223`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51759015223) — **success** |
| Legacy `acceptance.yml` | Run [`51750541351`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51750541351) on `v0.10.5` — **historical daemon-era evidence (failure)**; rewritten in PR 18 for the embedded engine and artifact-only uploads. |

## 2. PR Execution Log & Actions Evidence (PR 01–18)

| PR | Commit | Scope | `ci` Run | `e2e-embedded` Run | Result |
| --- | --- | --- | --- | --- | --- |
| PR 01 | `ae3ae44` / `ffa282d` | Baseline & deterministic pause gates / fake clock / harness | [`51759015133`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51759015133) | [`51759015223`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51759015223) | success |
| PR 02 | `e095fd6` | R1 stale terminal frame fix, scoped dedupe, error settlement | [`51761445840`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51761445840) | [`51761446085`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51761446085) | success |
| PR 03 | `961f8da` | Host session ownership, switch policy, atomic/read-only BindingStore | [`51761828852`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51761828852) | [`51761828836`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51761828836) | success |
| PR 04 | `ab1ac69` | Zero-injection contract, forbidden option strip, fail-closed trust, secret redaction | [`51762215255`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51762215255) | [`51762215243`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51762215243) | success |
| PR 05 | `8bbcd7b` | Unified input pipeline, atomic attachment validation, upload cleanup | [`51762927723`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51762927723) | [`51762927834`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51762927834) | success |
| PR 06 | `fc4dfdd` | Pure delivery/turn state machine, silence deadline, single-shot cancel | [`51764122459`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51764122459) | [`51764122416`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51764122416) | success |
| PR 07 | `bb727b4` | Scoped `keepNative`, trailing wake, forbid `steer→interrupt`, live queue refresh | [`51764599380`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51764599380) | [`51764599158`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51764599158) | success |
| PR 08 | `a188de1` | Epoch + scoped revision fencing, unified snapshot, SSE `: resync` | [`51765798398`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51765798398) | [`51765798447`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51765798447) | success |
| PR 09 | `21f343b` | Single-shot owner-scoped approvals, duplicate labels, `pendingPermissions` read | [`51766664311`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51766664311) | [`51766664235`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51766664235) | success |
| PR 10 | `dbf2f4b` | DSH `cwd` authority, null/false/empty option fidelity, partial `applyConfig` reconcile | [`51767085575`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51767085575) | [`51767085579`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51767085579) | success |
| PR 11 | `ef2ca9a` | Command cache generation/abort fencing, 100-cycle seat isolation, 390×844 E2E | [`51767552735`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51767552735) | [`51767552760`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51767552760) | success |
| PR 12 | `449e52f` | Repeated text preserved, parallel tool order, todo dedupe/clear, zero usage | [`51767991601`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51767991601) | [`51767991518`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51767991518) | success |
| PR 13 | `18bfc8d` | Import workspace filter, dedupe, atomic upsert, detach rollback, read-only history | [`51768677481`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51768677481) | [`51768677405`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51768677405) | success |
| PR 14 | `e9d8fb0` | Exact per-scope rewind flags, conflict guards, files-only preservation | [`51769117489`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51769117489) | [`51769117281`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51769117281) | success |
| PR 15 | `aa3728a` | Pre-create fork context check, legacy `seedPrompt` quarantine, no double handoff | [`51769549996`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51769549996) | [`51769549970`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51769549970) | success |
| PR 16 | `50d2e31` | Subscribe-first subagent mirror, generation key, cycle/dup guards, bg version dedupe | [`51769935454`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51769935454) | [`51769935610`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51769935610) | success |
| PR 17 | `42b4b95` | Settings `runtime → persist → reconcile` pipeline with full rollback | [`51770370377`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51770370377) | [`51770370412`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51770370412) | success |
| PR 18 | `348be2f` | Embedded `acceptance.yml`, artifact-only upload, docs & capability ledger | [`51771248985`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51771248985) | [`51771249030`](https://github.com/ds-hu/all-agents-in-dsh/actions/runs/51771249030) | success |

## 3. Risk Register (R1–R10)

| ID | Summary | Resolved In | Status |
| --- | --- | --- | --- |
| R1 | Stale terminal frames ending chained/rebuilt turns | PR 02 (`e095fd6`), PR 06 (`fc4dfdd`) | fixed (echo-pass) |
| R2 | `queued` receipt releasing subscription early / `nextTurnPending` | PR 06 (`fc4dfdd`), PR 07 (`bb727b4`) | fixed (echo-pass) |
| R3 | `sessionViewOf` resetting live state; partial `SessionGet` hydration | PR 08 (`a188de1`), PR 09 (`21f343b`) | fixed (echo-pass) |
| R4 | Global `seq` false gaps; ignored SSE `: resync` comment | PR 08 (`a188de1`) | fixed (echo-pass) |
| R5 | `switchProvider` ignoring setting; `draftPicks` mutating bound session | PR 03 (`961f8da`) | fixed (echo-pass) |
| R6 | `applyRewind` clearing conversation state on `files`-only; fake `both` | PR 14 (`e9d8fb0`) | fixed (unit/echo-pass) |
| R7 | Missing `source.kind` admitted; plaintext `seedPrompt` auto-prepended | PR 04 (`ab1ac69`), PR 05 (`8bbcd7b`), PR 15 (`aa3728a`) | fixed (echo-pass) |
| R8 | Feature/option mixing; partial `applyConfig` drift | PR 10 (`dbf2f4b`) | fixed (unit/echo-pass) |
| R9 | Corrupt/future/failed-write `BindingStore`; silent `UNKNOWN_AGENT` recreate | PR 03 (`961f8da`), PR 13 (`18bfc8d`) | fixed (unit/echo-pass) |
| R10 | Legacy `acceptance.yml` expecting external daemon & port `6867` | PR 01, PR 18 | rewritten for embedded engine |

## 4. Section 4.1 Capability Ledger

Status vocabulary: `real-pass` · `echo-pass` · `incomplete` · `unverified` · `unsupported` · `excluded`. Real-provider columns remain honestly `unverified` because no live Codex/Claude gateway credentials were supplied in CI.

| Capability group | Core / existing entry | AAID engine / RPC / event | Native DSH surface | Echo / Unit | Real providers |
| --- | --- | --- | --- | --- | --- |
| Discovery, readiness, refresh, overrides & custom ACP | `providers`, `onProvidersChange`, `applyRuntimeConfig` | `catalog.get`, `catalog.refresh`, `catalog` SSE | `settings.section`, `plugins.bundle.config` | echo-pass | unverified |
| Workspace, trust, create, bind, restore | `createAgent`, `getHandle`, `agentSnapshot` | `TurnDriver.openAgent`, `BindingStore` | native session & workspace chooser | echo-pass | unverified |
| Model, mode, reasoning, options, features | `models`, `modes`, `controls`, `applyConfig` | `session.draftPicks`, `session.setModel/Mode/Thinking/Option` | `conversation.input.model`, `conversation.input.left` | echo-pass | unverified |
| Slash commands & user skills | `draftCommands`, `commands` | `commands.get` | wrapped `command` trigger source (`/` and `+`) | echo-pass | unverified |
| Text, image, file, multi-block, retry | `uploadFile`, `send` | `runtime/input.ts`, `TurnDriver` | native composer attachments | echo-pass | unverified |
| Queue, withdraw, promote, steer, interrupt, out-of-band | `queue`, `withdrawQueued`, `promoteQueued`, `send` receipt | `queue.*`, `turn.cancel`, `aaid-listeners` | `conversation.input.dock` (`QueueDock`) | echo-pass | unverified |
| Interrupt, cancel, timeout, error, reconnect | `cancel`, `timeline.subscribe`, snapshot query | `TurnDriver`, `HostStream`, `AaidSessionStore` | native stop button & error row | echo-pass | unverified |
| Text, reasoning, tool lifecycle & results, notice | `AgentStreamEvent`, `timeline`, provider notice | `normalizer`, `stream-emitter`, `tool-mapper` | native chat flow & tool cards | echo-pass | unverified |
| Permission, plan review, questions, mode request | `respondToPermission`, `pendingPermissions` | `interaction-bridge`, `pending.answer` | `conversation.composer` → `approval.card`, `userQuestions` | echo-pass | unverified |
| Todo list, usage, cost, context window, metrics | `todo/write`, `usage`, `metrics` | `onTodos`, `onUsage`, `toDshTokenUsage` | native todo panel, `ContextMeter` | echo-pass | unverified |
| History listing, restore, import & dedupe | `recentProviderSessions`, `importProviderSession`, `timelineRows` | `import.recent`, `import.apply` | settings/import flow | echo-pass | unverified |
| Rewind conversation / files / both | `rewind` (`conversation` / `files` / `both`) | `rewind.apply` | `conversation.chat.assistant-actions` | echo-pass (unit; echo lacks rewind cap) | unverified |
| Blank create, fork with context, provider handoff | `buildForkContext`, `switchProvider` | `fork.context`, `session.switchProvider` | `assistant-actions`, composer pending notice | echo-pass | unverified |
| Background list, updates, stop | `background`, `onBackgroundChange`, `stopBackground` | `background.get`, `background.stop` | activity panel (`aaid-background`) | echo-pass | unverified |
| Subagents discovery, timeline, nav, detach, archive, unarchive | `subagents`, `fetchProviderSubagentTimeline`, `archiveProviderSubagents`, `unarchiveAgent` | `SubagentMirror`, `subagents.*` | session activity panel (`aaid-subagents`) | echo-pass | unverified |
| Session close, detach, archive, restore | `detachAgent`, `archiveAgent`, `unarchiveAgent` | `detach`, `archive` | session lifecycle | echo-pass | unverified |
| Diagnostics, settings, engine lifecycle | `providerDiagnostic`, `ready`, `dispose` | `settings.*`, `provider.diagnostic`, `EmbeddedEngineRuntime` | `settings.section`, `plugins.bundle.config` | echo-pass | unverified |
| Default zero injection | `AgentManager` options, `resolveWorkspaceApproval`, OpenCode bridge | `scripts/paseo-engine/entry.ts` | N/A (policy contract) | echo-pass | unverified |
| Remote daemon, speech, tunnels, multi-host | excluded by scope | excluded | N/A | excluded | excluded |
