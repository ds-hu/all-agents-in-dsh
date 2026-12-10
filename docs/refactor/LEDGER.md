# AAID Rewrite — Execution Ledger

> Live coordination record for `/workspace/projects/github/dsh-plugins/all-agents-in-dsh`.
> Source plan: [REFACTOR_PLAN.md](../REFACTOR_PLAN.md). Branch: `refactor/aaid`.
> Tracking PR: [#2](https://github.com/ds-hu/all-agents-in-dsh/pull/2).
> Every phase is verified by GitHub Actions only (no local builds/tests/browsers).

## Operating rules

1. The lead agent orchestrates; implementation is delegated to named subagents.
2. Labor-like work goes to muse (`self-use/muse-ember-1.1-free`); hard/long-range work goes to DeepSeek (`self-use/DeepSeek-V4.1-Flash`).
3. A subagent that stops mid-task is reactivated with `send_message`; it is never replaced by a new agent.
4. File ownership is exclusive per work package. Agents never run `git commit`/`push`; the lead commits and watches CI.
5. The branch must keep the existing build green until each cutover is deliberate. Old modules stay until their replacement is ready.
6. Reuse the old implementation where the business meaning survives (link/model/target/catalog/config/state/log); delete only the wrong abstractions named in plan §4.1.
7. CI is the oracle. Acceptance runs are reserved for phase gates that need real DSH + Paseo.

## Phase status

| Phase | Scope | Owner(s) | Status | Evidence |
|---|---|---|---|---|
| 0 | Seam verification + shared contracts + spike plan | architect (DeepSeek), contracts, engine-design | **source-verified, runtime spikes pending** | `PHASE0.md` (45 verified / 3 uncertain / 1 blocked), `CONTRACTS.md`, `ENGINE-DESIGN.md`, `src/shared/*` |
| 1 | Foundation: config, bindings, paseo pool/adapter, catalog, normalizer, transport, log | foundation-link, bindings-store, config-normalizer, transport, catalog (muse) | **code landed, CI green for types** | unit tests: normalizer only; bindings/catalog/transport/host-pool tests pending |
| 2 | Preset-scoped turn engine: preset entry, silent adapter, turn driver, stream emitter, tool mapper, host cutover | engine-design (done), silent-adapter, tool-mapper, stream-emitter, host-service, interaction-bridge | **design frozen, implementation in progress** | `ENGINE-DESIGN.md` + turn/tool tests + CI |
| 3 | Interaction bridge, UI kit, 5 paseo tool cards, banned-import gate | ui-kit (done), interaction-bridge | **UI kit landed; bridge in progress; cards/gate pending** | client bundle gate + CI |
| 4 | Client isolation gates, control plane, queue/context meter, settings, slash isolation | client (TBD) | not started | native-isolation acceptance |
| 5 | Subagent mirror + fork/rewind | subagents (TBD) | not started | mirror/fork tests + acceptance |
| 6 | Hero options, changes tab, docs reset, CI/acceptance rewrite | docs-ci (TBD) | not started | full CI + acceptance |

## Current subagents

| Name | Model | Current deliverable |
|---|---|---|
| architect | DeepSeek | Phase 0 dossier + contracts + shared code |
| engine-design | DeepSeek | turn driver / tool mapper design |
| ui-kit | muse | `src/client/ui/*` + merged locales |
| bindings-store | muse | `src/host/store/bindings.ts`, `src/host/log.ts`, tests |
| test-map | muse | done: `docs/refactor/TEST-MAP.md` |
| foundation | — | not yet started |
| engine | — | not yet started |

## Phase 0 corrections that supersede the plan

- DSH `TokenUsage` has no `uncachedInputTokens` field; the disjoint field is `inputTokens` (display name only). Four buckets: `inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`.
- `intent: 'approval'` does **not** auto-render the native `ApprovalCard`; the client must select the pending question and call `renderFactorySlot('conversation.approval.card', ...)` (dsh-cua pattern).
- `ctx.connection.register(ctx, ...)` is private; public path is `ctx.connection.rpc.handle('/aaid', handler)` (+ fetch.register for SSE), with the private reflection as a fallback.
- `subagent/catalog` v3 supports only `continuable`/`external`; a one-shot mirror needs catalog v0/v1 + a v3 descriptor.
- There is no importable `useProjection` hook; it is a session-scoped slot prop. `standDown` is dsh-ntr's local lifecycle, not a DSH API.
- Clean `/` per-session suppression is BLOCKED; the only proven fallback is the dsh-ntr private `inputTriggers.live.sources` wrapper.
- `ctx.storage` is a hub, not a KV store; bindings use the atomic JSON file.
- In installed Paseo 0.20.2, MCP identity is `ToolCallBase.mcp` (tool-call item), not a `ToolCallDetail` variant; the mapper checks `item.mcp` first.

## Verified decisions (source-checked by the lead)

- `agent/pre-step` is a scoped waterfall whose payload carries `{ agent, messages, turn, step, signal, modelSelection }`; the live `agent` exposes `ctx`, `session`, `model`, `inbox`, `status`. Writing the whole external turn inside the listener and returning `{ kind: 'enter', messages: [] }` is structurally sound: the loop appends `turn/start` before it and `turn/end` in `finally`, and the empty initial decision skips the model step (`dsh-agent-loop/src/agent.ts:289-439`).
- Consequence: an idle agent with pending `next-turn` messages is not auto-woken after that empty decision; the preset must add the `agent/status` idle wake fallback.
- `agent.model.select()` records a durable `model/selection` event; it must run before step preparation (from `agent/inbox/inserted` / `claimed`), never on `agent/created` (leaks to other presets).
- `emitAgentEvent` is exported from `@deepseek-ai/dsh-agent` (`dispatch.ts:158`, re-exported at `index.ts:27`).
- Native approval reuse exists exactly as planned: a `conversation.composer` chain entry receives `pending`, `renderFactorySlot`, and renders `conversation.approval.card` (`dsh-cua/src/client/ApplicationApproval.tsx`); do not pass `callId` and do not register `conversation.approval.detail`.
- `ctx.userQuestions.ask` intent validation requires matching option labels, a `detail`, one question, no `multiSelect` and no `wait` for `intent.kind === 'approval'`.
- `conversation.input.model` / `permission` are `single` session-scoped slots; `useProjection` is a standard prop on session-scoped slot components.
- Paseo `@getpaseo/client@0.20.2` already ships `listProviderSubagents`, `fetchProviderSubagentTimeline`, `sendAgentMessage` with `activeTurnBehavior`, and `backgroundWork` handles.
- The old `src/host/paseo/link.ts` already wraps nearly every Paseo RPC (send/cancel/model/mode/options/queue/background/subagents/rewind/fork/upload); split it into host-pool + client-adapter rather than rewriting it from scratch.

## Phase 6 docs reset (2026-12-10)

User-facing documentation rewritten to describe the new architecture truthfully
(branch `refactor/aaid`, docs-only pass; no source, tests or acceptance edits,
no acceptance results invented or re-verified here):

- `README.md`, `README.zh-CN.md` — concise install/use guides: one bundle row,
  the AAID preset, the silent never-selectable `aaid` route, real agents via
  Paseo, native-slot browser surfaces with no global seat hijack, the settings
  page, requirements (DSH 0.2.2-rc.5, Paseo 0.20.2, Node 22), `npm run build` /
  `npm test`, configuration (`daemonUrl`, `enabledAgentsMode` all-ready vs
  selected, `activeTurnBehavior`, `connectOnStart`, volatile fields), security
  (authenticated `ctx.connection` channel, per-dial credentials, no prompt
  content in logs) and known limits (no DSH tools to external agents, no
  `aaid-<provider>` routes, subagent navigation via the `aaid:open-session`
  event, no changes tab).
- `docs/ARCHITECTURE.md` — rewritten to the new module map (Host
  coordinator/service, authenticated transport `/aaid` RPC + `/api/aaid/stream`
  SSE, Paseo pool/adapter/catalog/normalizer, turn driver + stream emitter +
  tool mapper + interaction bridge + subagent mirror, preset-scoped
  `agent/pre-step` listeners, silent adapter, client entry/verdict/seat
  gate/slash isolation/stores/surfaces/tool cards), with a turn data-flow
  section and the event-ownership rules (driver writes step/assistant/tool/
  todo/compaction; loop owns turn start/end; nobody in AAID writes
  `user/message` for the forwarded prompt).
- `docs/DETAIL.md`, `docs/DETAIL.zh.md` — corrected two false claims (DSH's
  model picker is no longer "the agent picker"; permission requests render on
  the native question card, not a hijacked approval card) and pinned the
  requirement versions.
- Superseded claims removed or explicitly marked superseded everywhere above:
  global `aaid-<provider>` routes, the old fake LLM adapter as the turn path,
  the old preset tool executor, `appendPluginRecord`, `data-aad-*` hooks, five
  fragmented locale namespaces, the `ApprovalBridge` 120 s card switch, and
  `/aaid/api` as the primary API. Legacy constants in `src/shared/ids.ts` are
  named as legacy-only.
- Not touched: `docs/ACCEPTANCE.md` / `docs/ACCEPTANCE.zh.md` (owned by the
  acceptance pass), `docs/research/*` and `docs/refactor/*` design records
  (their "old design" passages are historical context for the rewrite).

## Open risks

- `ctx.connection.register(owner, channel, handler)` is not in the public `HostConnectionHandle` type; use the structurally-typed reflection + `rpc.handle` fallback proven by `ref/dsh-ntr/AGENTS/host.md`.
- The real approval card factory and subagent child-session creation still need runtime acceptance; source verification alone is not evidence.
- `docs/acceptance` driver and `acceptance/matrix.json` are built around the old `aaid-*` routes and `data-aad-*` hooks; they must be rewritten as one coherent change in Phase 6, not patched per capability.
- The client bundle test currently *requires* the banned imports to be legal; the gate must be inverted in the same commit that removes the imports.
