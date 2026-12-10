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
| 0 | Seam verification + shared contracts + spike plan | architect (DeepSeek) | in progress | `docs/refactor/PHASE0.md`, `docs/refactor/CONTRACTS.md`, `src/shared/*` |
| 1 | Foundation: config, bindings, paseo pool/adapter, catalog, normalizer, transport, log | foundation (DeepSeek, next), bindings-store (muse) | in progress | unit tests + CI |
| 2 | Preset-scoped turn engine: preset entry, silent adapter, turn driver, stream emitter, tool mapper, host cutover | engine (DeepSeek, next) | design in progress | `docs/refactor/ENGINE-DESIGN.md` + turn/tool tests + CI |
| 3 | Interaction bridge, UI kit, 5 paseo tool cards, banned-import gate | ui-kit (muse), interaction (TBD) | UI kit in progress | client bundle gate + CI |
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

## Open risks

- `ctx.connection.register(owner, channel, handler)` is not in the public `HostConnectionHandle` type; use the structurally-typed reflection + `rpc.handle` fallback proven by `ref/dsh-ntr/AGENTS/host.md`.
- The real approval card factory and subagent child-session creation still need runtime acceptance; source verification alone is not evidence.
- `docs/acceptance` driver and `acceptance/matrix.json` are built around the old `aaid-*` routes and `data-aad-*` hooks; they must be rewritten as one coherent change in Phase 6, not patched per capability.
- The client bundle test currently *requires* the banned imports to be legal; the gate must be inverted in the same commit that removes the imports.
