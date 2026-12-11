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

| Phase | Scope | Status | Evidence |
|---|---|---|---|
| 0 | Seam verification + shared contracts + spike plan | **source-verified** | `PHASE0.md`, `CONTRACTS.md`, `ENGINE-DESIGN.md`, `src/shared/*` |
| 1 | Foundation: config, bindings, Paseo pool/adapter, catalog, normalizer, transport, log | **landed; CI green** | normalizer/bindings/catalog/host-pool/transport/config tests in the CI unit suite |
| 2 | Preset-scoped turn engine: preset entry, silent adapter, turn driver, stream emitter, tool mapper, host cutover | **landed; CI green** | turn/tool/emitter tests + `preset` tests; runtime gate in acceptance |
| 3 | Interaction bridge, UI kit, Paseo tool cards, banned-import gate | **landed; CI green** | five card tests, interaction-bridge tests, inverted bundle gate |
| 4 | Client isolation gates, control plane, queue/context meter, settings, slash isolation | **landed; CI green** | seat-gate/slash/verdict/store tests; runtime gate in acceptance |
| 5 | Subagent mirror + fork/rewind | **landed; CI green** | mirror/preset tests; real child spawn is not deterministic in the echo lane (declared gap) |
| 6 | Docs reset, CI/acceptance rewrite, final runtime acceptance | **landed; CI + acceptance green** | `docs/ACCEPTANCE*.md`, `acceptance/matrix.json`, restored run policy/manifest in `scripts/e2e/screenshots.mjs`; acceptance run `48707862385` — phase A 13/13 required (15 captured, 3 declared gaps: queue/subagents/rewind), phase B 1/1, both `verdict: pass`; full CI green. Hardening pass also removed `src/host/paseo/link.ts`, routed mid-turn prompts into the live Paseo turn, populated slash commands, added the `sidebar.session.row.leading` marker, and made the client connection demand-driven so a native Session makes zero `/api/aaid` requests. |

## Current subagents

| Name | Model | Deliverable |
|---|---|---|
| acceptance-rewrite | DeepSeek | acceptance matrix, driver, selectors, workflow, English/Chinese acceptance docs |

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
  todo/compaction; loop owns turn start/end; the driver writes each claimed
  `user/message` because the native model step that normally does so never runs).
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
- `docs/ACCEPTANCE.md` and `docs/ACCEPTANCE.zh.md` were rewritten afterwards by
  the acceptance pass, not by this docs reset. `docs/research/*` and
  `docs/refactor/*` remain design records (their "old design" passages are
  historical context for the rewrite).

## Open risks

- **Acceptance environment, not product:** the CI gateway exposes neither a working Codex `responses` endpoint nor an Anthropic `/v1/messages` endpoint. Codex 0.174 rejects `wire_api="chat"`, and Claude Code cannot run without `/v1/messages`; vendor rows must be judged as environment gaps while the deterministic echo fixture carries the required gate.
- **Rewind needs a provider that advertises it:** the echo fixture does not, and the vendor CLIs are unavailable in this lane, so an all-echo gate cannot prove rewind. Record that as an explicit gap; do not assert the menu without a capable provider.
- **Settings are process-local:** the settings page calls `settings.set` and updates the live service, but does not write the profile's config row. A restart re-reads the row. `activeTurnBehavior` (steer/queue) is now enforced by the live inbox route; `interrupt` still only cancels, and `allowMidChatProviderSwitch` remains surfaced but unenforced.
- **Queue and subagent UI need deterministic producers:** the queue dock, background pill, subagent footer and mirror are wired end-to-end, but the ACP echo fixture does not expose a deterministic queued prompt or child-spawn event. They are declared product gaps, not failures. The dock and pill both tolerate a Session-less snapshot (phase B exercised that path).
- **Commands are built; the changes tab is not:** the AAID `/` source is populated from `commands.get` and the sidebar row marker is required. The hero worktree/import options and the right-side Changes/Diff tab from plan Phase 6 remain out of scope (the plan marks them optional).
- **Runtime approval proof is acceptance-only:** the native question card path is covered by the bridge unit tests and the acceptance driver, but the vendor permission flows remain unverified while the vendor CLIs are unavailable.
