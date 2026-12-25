# Architecture

This document describes the `all-agents-in-dsh` bundle as it is built today:
one bundle row, one AAID agent preset, a silent `aaid` model route that is never
selectable, real external agents driven through an **in-process embedded pure
Paseo Agent core** (`lib/paseo-engine.mjs`), and a browser half composed of
native DSH slots. Earlier revisions recorded superseded designs (global
`aaid-<provider>` routes, external Paseo daemon management, multi-host/password
connections, plugin-owned `/aaid/api` HTTP); those designs are gone.

Design sources: `docs/REFACTOR_PLAN.md`,
`docs/refactor/CONTRACTS.md`, `docs/refactor/ENGINE-DESIGN.md`,
`docs/refactor/CLIENT-PLAN.md`, `docs/refactor/PHASE0.md`,
`docs/refactor/TEST-MAP.md`.

## One bundle, three entries

- `cordis.patch.yml` — a single mount row named `all-agents-in-dsh`. The Host
  plugin (`src/index.ts`) and the browser half (`src/client/index.tsx`, built as
  the separate `lib/client.js` artifact declared under `dsh.client` in
  `package.json`) travel together.
- `presets/aaid.patch.yml` — the agent preset `preset-aaid` (id `aaid`, shown as
  **AAID 模式**), declared in this package's own `dsh.bundle.patch` list, so
  installing the bundle is enough for the preset to appear. It mounts an empty
  isolated skill registry, a complete no-context persona, and the package's
  `all-agents-in-dsh/preset` row (`src/preset/index.ts`). It mounts **no**
  first-party tools, instructions, skills, plan/compaction machinery or
  delegation rows: the external agent brings its own tools, prompt and context.

## Module map

Dependency direction: `src/shared/**` is pure (no Node/DOM/DSH/React imports);
`src/host/**` and `src/client/**` depend on it, never on each other; `src/index.ts`
and `src/preset/index.ts` are composition only.

### Shared (`src/shared/`)

| Module | Responsibility |
| --- | --- |
| `src/shared/ids.ts` | Stable wire identifiers: `RPC_CHANNEL` (`/aaid`), `API_SSE_PATH` (`/api/aaid/stream`), `NEW_API_PREFIX`, `PRESET_ID` (`aaid`), `SILENT_PROVIDER` (`aaid`), bindings filename, event namespace. `PROVIDER_PREFIX`/`API_PREFIX`/`providerRouteFor` are **legacy only** — kept so old sessions resolve; new code must not mint `aaid-<kind>` routes or use `/aaid/api`. |
| `src/shared/protocol.ts` | The frozen Host↔Client contract: the 29 RPC actions (`AAID_ACTIONS`, incl. `catalog.refresh`; remote host, daemon CLI, and credential actions removed), request/response unions with runtime validators (`isAaidRpcRequest`, `isAaidRpcResponse`), the 11 SSE frame types (`AAID_STREAM_TYPES`, `isAaidStreamFrame`) and the shared view types. `ready.epoch` stamps each Host process. Code wins over any doc table. |
| `src/host/rpc-router.ts` | The RPC action table and the session commands only the wire calls (draft picks, controls, rewind, fork, provider handoff, catalog refresh). It reads the coordinator through the `AaidRpcHost` port and owns error-envelope mapping. |
| `src/host/rpc-views.ts` / `rpc-reads.ts` | Pure wire views (session/catalog/todo normalization) and read-only payloads (queue/background/commands/subagents), testable without a daemon. |
| `src/shared/state-machines.ts` | The only lifecycle definitions: `ConnectionState`, `SessionBindingState`, `TurnState`, `InteractionState`, `PresetVerdict`, each with a pure, never-throwing transition function returning `{ ok:false, code:'ILLEGAL_TRANSITION' }` for illegal pairs. |

### Host coordinator and service (`src/host/aaid-service.ts`, `src/host/config.ts`)

`src/index.ts` validates the row config (`src/host/config.ts`, schema in that
file) and mounts `AaidHostService` as the Cordis service `ctx.aaid`. Required
injections are only `llm` (for the silent adapter) plus the services the entry
declares; everything else is probed structurally so a headless profile still
works.

Structural ports live in `host-contracts.ts`. The coordinator is a thin facade over focused modules: `host-lifecycle.ts`
owns activation, the silent adapter, the default-model guard, async engine boot, and the Phase-2
runtime; `host-stream.ts` owns transport/SSE frames; `host-connection.ts` owns
embedded engine ready/catalog refresh; `host-settings.ts` owns settings side effects. The service keeps the
bindings store, the late-bound ports, session operations and the RPC dispatch
for every action in `protocol.ts` that it serves (status, catalog, settings,
session get/picks/set-model/set-thinking/set-mode/set-option, queue,
background, commands, subagents, rewind, fork context, pending answer, logs,
imports). Actions it
does not serve answer with a protocol error envelope — nothing throws across
the wire. Diagnostics are a bounded pull-only ring (`src/host/log.ts`:
`DiagnosticLog`, 500 entries, `logs.get`); log lines carry lifecycle/protocol
facts, never prompt content or credentials. (One nuance: provider
notifications/errors are logged with their message text — `src/host/runtime/turn-driver.ts` —
so “no prompt content” means user prompts and attachment bytes, not provider
notice text.)

On startup it boots `EmbeddedEngineRuntime` asynchronously — a startup error
logs a warning and never blocks DSH. On stop it cancels interactions,
disposes the driver and mirror, tears down transport, catalog, embedded engine, and store.

### Authenticated transport (`src/host/transport.ts`)

- RPC on the logical `ctx.connection` channel `RPC_CHANNEL` (`/aaid`, registered
  via `ctx.connection.rpc.handle`, with the owner-explicit `register(owner, …)`
  probe where the public handle re-roots lookups).
- SSE on the exact fetch route `API_SSE_PATH` (`/api/aaid/stream`, registered via
  `ctx.connection.fetch`, `text/event-stream`, one JSON frame per `data:` line).
- Both inherit the DSH `/api` authentication fence. There is no plugin HTTP
  server and no loopback check; `src/host/transport.ts` (`AaidTransport`,
  `registerAaidTransport`) validates every inbound request/frame with the
  `protocol.ts` guards and reports transport failures as Connection failures
  (`aaid/unknown-action`, `aaid/bad-request`, `aaid/internal`) carrying the
  protocol envelope.
- Frames carry a transport-wide monotone `seq` plus Host activation `epoch` and per-scope `revision` counters (`src/host/host-stream.ts`). Filtered `seq` gaps never trigger false resyncs; when a reconnect cursor falls outside the ring, moves ahead, or changes `epoch`, the server emits `: resync`, which clears the client cursor and triggers a unified snapshot refresh.

### Paseo embedded engine layer (`src/host/paseo/`, `scripts/paseo-engine/`)

| Module | Responsibility |
| --- | --- |
| `scripts/build-paseo-engine.mjs` | Build-time bundler (`esbuild`) compiling `scripts/paseo-engine/entry.ts` directly against `node_modules/@getpaseo/server` + `@getpaseo/protocol` into `lib/paseo-engine.mjs` (+ `lib/paseo-engine.meta.json`). Stubs `agent/mcp-server.js` and `preprocess-image`, drops usage sources/tunnels/worktrees, copies OpenCode bridge assets with fail-loud URL rewrite checks, and enforces a hard forbidden-module list (`node-pty`, `sherpa-onnx-node`, `@xterm/*`, `express`, `qrcode`, `bcryptjs`, `@getpaseo/relay`, `@getpaseo/client`, `orchestration-skills`, `paseo-tools.js`, etc.). |
| `scripts/paseo-engine/entry.ts` | Single adapter holding every `@paseo-internal/*` import. Boots `AgentManager`, `AgentStorage`, `ProviderSnapshotManager`, `node:sqlite` (`timelineSchema` + `agentMessageQueueSchema`), `createAgentMessageDelivery` (incl. `runQueuedProviderSwitch` and `activeTurnBehavior: 'queue'`), and the 7 built-in `*-provider` plugins with hard zero-injection config (`paseoToolsEnabled: false`, `mcpBaseUrl: undefined`, `appendSystemPrompt: ''`, no `orchestration-skills`, zero TCP ports). |
| `src/host/paseo/engine-contract.ts` | Pure TypeScript contract between the Host and `lib/paseo-engine.mjs` (zero `@getpaseo/server` imports). |
| `src/host/paseo/embedded-engine.ts` | `EmbeddedEngineRuntime`: single-flight lazy boot over `lib/paseo-engine.mjs`, isolated `$DSH_HOME/all-agents-in-dsh/engine/` data dir, 10 s TTL catalog cache, push forwarding, and idempotent `close()`. |
| `src/host/paseo/client-adapter.ts` | `PaseoClientAdapter`: direct in-process agent RPC over `EmbeddedEngineRuntime` (create/attach/send/cancel, model/mode/thinking/options via `applyConfig`, queue, background, commands, subagents incl. archive/unarchive, provider-session import, rewind, fork context, upload). Failures become `PaseoRpcError` with stable codes. |
| `src/host/paseo/catalog.ts` | `PaseoCatalog`: the engine provider snapshot normalized to plain JSON, served stale (`stale:true`) when the engine is unavailable. Offered agents follow `enabledAgentsMode`, re-read on every build: `all-ready` = every ready provider; `selected` = exactly `enabledAgents` (empty = none, never a fallback to all-ready). |
| `src/host/paseo/model.ts` | The `@getpaseo/protocol` types this bundle consumes (type-only; no runtime `@getpaseo/client` dependency). |
| `src/host/paseo/normalizer.ts` | Pure, never-throwing normalization of provider/timeline/tool/queue/background payloads into the shapes the runtime consumes. |

#### Upgrading Paseo

1. Bump `@getpaseo/server` and `@getpaseo/protocol` together in `package.json` `devDependencies` (versions must match; `build-paseo-engine.mjs` fails on mismatch) and sync `package-lock.json`.
2. Run `npm run build` (or push to GitHub Actions). Only `scripts/paseo-engine/entry.ts` touches `@paseo-internal/*`, and `build-paseo-engine.mjs` guards forbidden modules and `opencode/bridge.js` layout.
3. Verify `lib/paseo-engine.meta.json`, `test/paseo-engine.test.mjs`, and `test/embedded-engine.test.mjs`.

### Runtime (`src/host/runtime/`)

| Module | Responsibility |
| --- | --- |
| `src/host/runtime/turn-driver.ts` | `TurnDriver`: turns one `agent/pre-step` invocation into one complete Paseo turn (see *Turn data flow*). Reads only the claimed messages, forwards them once, subscribes to the agent timeline, and settles the turn. Exposes `isDriving` and the explicit `forwardSteer`/`forwardQueue` sends used by the preset's live inbox route; `interrupt` still only cancels (delivery is a later pass). |
| `src/host/runtime/stream-emitter.ts` | `TurnStreamEmitter`: the live `agent/assistant-stream` frame protocol (start/chunk/end, dense chunk indexes, monotone per-lifecycle revision) and durable settlement — exactly one surface `assistant/message` (or invisible `assistant/attempt`) per step, with the committed `end` emitted only after the append returns its `seq`. Durable messages are stamped with the silent route (`aaid`/`default`), never the Paseo provider. |
| `src/host/runtime/tool-mapper.ts` | Pure mapping of one Paseo `tool_call` entry to the DSH tool plane: native names (`bash`, `read`, `edit`, `write`, `grep`, `glob`, `web_search`, `web_fetch`) with arguments/meta satisfying DSH's own card models, or the five `paseo_*` names (`paseo_mcp`, `paseo_plan`, `paseo_subagent`, `paseo_tool`, `paseo_worktree_setup`) rendered by AAID's own cards. MCP identity is read from the tool-call item first (Paseo 0.22.3). A call that cannot satisfy a native card degrades at call time to `paseo_tool`; the wire name never changes on settlement. No `aaid_*` name is ever emitted. |
| `src/host/runtime/interaction-bridge.ts` | `InteractionBridge`: one Paseo permission/question/plan/mode-switch request becomes one `ctx.userQuestions.ask` (live `Agent` mandatory). Four-way routing (question form, two-action plan → `plan-review`, reducible tool permission → `approval` intent without `callId`, else a generic choice question). Requests queue serially per session. **No timer lives here**: there is no card-switch timeout and no fallback card; a request settles only by answer, turn abort, cancel or close. Fail-closed: without a live agent the request is denied. |
| `src/host/runtime/subagent-mirror.ts` | `SubagentMirror`: each provider-native subagent becomes a real DSH child session (`ctx.agents.create`, `subagent/descriptor` v3 in the child, `subagent/catalog` v1/v3 in the direct parent — one-shot vs continuable), with its provider timeline projected as ordinary `assistant/message`/`tool/call`/`tool/result`. Observation-only: `openChild` only navigates; there is no follow-up. Fail-open: malformed rows are logged and skipped. |
| `src/host/runtime/silent-adapter.ts` | `SilentAaidAdapter` registered for provider `aaid`: `listModels` always returns `[]` (DSH drops empty catalog groups, so the route is never advertised or selectable), `resolveModel` returns exact-route metadata declaring `text`+`image` modalities, and `stream` answers only `session-title` locally (one derived title block) and finishes empty-stop for every other purpose. It never calls an external agent. `installDefaultModelGuard` refuses `provider:'aaid'` as the process-wide default model. |

### Bindings store (`src/host/store/bindings.ts`)

`BindingStore` is the single durable writer for session → Paseo-agent bindings
(`bindings.v2.json` under `$DSH_HOME/all-agents-in-dsh/`, one serial write
queue, atomic tmp+rename; a v1 `state.json` is migrated once). Corrupt,
unreadable, or future-version files open **read-only** so writes never overwrite
existing user data; critical write failures reject instead of publishing
unpersisted state. Beyond core identity and boundaries, optional v2 fields track
`lastDelivery` (compact, body-free), `importedFrom`, `lastRewind`, and
`pendingForkContext` (legacy plaintext `seedPrompt` stays decodable for
migration but is quarantined by `TurnDriver` and never auto-sent).

### Settings store (`src/host/settings-store.ts`)

`HostSettingsController` (`src/host/host-settings.ts`) saves settings in strict
order: validate → try-apply runtime overrides → atomic persist (`settings.v1.json`,
`0600`) → reconcile and broadcast catalog. Persist failures roll back both
memory and runtime overrides (reporting inconsistent state if rollback fails).
`SettingsStore` holds the live settings snapshot and computes the patch
semantics behind `settings.set`. User overrides are
written by `src/host/store/settings.ts` to
`$DSH_HOME/all-agents-in-dsh/settings.v1.json` (atomic temp+rename, `0600`) and
loaded before the first dial, so a save survives a restart without editing the
profile patch or remounting the plugin row. `src/host/config.ts` supplies the
deployment defaults; its runtime-editable fields are `.volatile()` so a profile
owner can still change a default live, and `liveValue()` unwraps the `Volatile`
box when the store seeds its snapshot.

### Preset half (`src/preset/`)

`src/preset/index.ts` mounts `installAaidPreset` (`src/preset/aaid-listeners.ts`)
in the `aaid` preset scope only. All handlers re-check the preset verdict
(`presetVerdict(...) === 'aaid'`) and fail closed for standard sessions:

- `agent/created`, `agent/inbox/inserted`, `agent/inbox/claimed` — bind/re-assert
  the silent route `aaid`/`default` on the agent *before* step preparation
  captures `model.current()`. Per-agent only; never touches the global default.
- `agent/inbox/inserted` while a turn driver is active — a plain-text human
  prompt is routed into the running Paseo turn as `steer` or `queue` (the
  live `activeTurnBehavior` setting), then removed from the DSH inbox. The
  visible `user/message` row is appended once after the forward succeeds; a
  failed forward restores the message to its original pending list. `interrupt`
  and messages with images/files are left pending on the native path.
- `agent/pre-step` (waterfall, prepended) — for step 1 with claimed input,
  calls `ctx.aaid.drivePreStep(...)`. `'driven'` answers
  `{ kind:'enter', messages: [] }`; `'delegated'` runs `next()`. Errors
  propagate — the loop owns reporting.
- `agent/status` — idle-wake fallback: a driven turn's empty `enter` closes the
  turn without re-checking the inbox, so when an AAID agent goes idle with
  `nextTurn`/`nextStep` work pending, this sends one invisible empty wake
  message (debounced 250 ms per session).
- `agent/disposed` — closes/interrupts the Host-side session.

This row mounts no tool executor and writes no session events itself.

### Client entry, verdict, seat gate, slash (`src/client/`)

`src/client/index.tsx` is the browser entry. It registers the single `aaid`
locale namespace (`src/client/ui/locales.ts`: one merged `zh`/`en` dictionary —
the old five fragmented namespaces are gone) and the UI stylesheet, builds one
transport + global store + session-store hub, installs the seat gate and slash
isolation, and mounts session surfaces exactly while the staged verdict is AAID
(root settings is not gated). `InteractionCard` is deliberately **not**
registered: native question cards own the bridge's asks.

**Native atoms.** Every browser-side button, state dot, dialog and segmented
control reaches DSH through `src/client/ui/dsh-ui.ts`, the only module allowed to
import `@deepseek-ai/dsh-client-ui-primitives/client`. `ui/primitives.tsx` maps
the plugin's historical prop names onto those atoms (and keeps a token-styled
`danger` button, which DSH does not ship). Adding a primitive to that adapter is
an explicit decision to adopt DSH's interaction and token model.

- **Verdict** (`src/client/verdict.ts`, probed in `src/client/gate.ts`): slot
  registration is process-global, so every AAID-only registration follows the
  *staged* session — the session-list row with `retainedBy.mainView > 0` (or the
  host-selected `current`), reading `projectionValues.agentPreset`. Addressed
  subagent routes and unknown verdicts stand down (`undefined`/`false`), so a
  native conversation always falls through to the shipped occupants.
- **Seat gate** (`src/client/isolation/model-seat.tsx`): while staged-AAID, the
  two single session-scoped seats `conversation.input.model` /
  `conversation.input.permission` are claimed by **empty** occupants (priority
  −1, verified via `entriesOfSlot`, retaken at most 4 times — the desktop runner
  rewrites ranks, so last-registration-wins and ownership is component identity).
  The real agent controls render in AAID's own composer/mode surfaces instead.
  The moment the verdict is not AAID the claims are released. There is no global
  seat hijack.
- **Slash isolation** (`src/client/isolation/slash.ts`): installed through a reactive `ctx.inject(['inputTriggers'])` scope, because the trigger service may compose after this plugin. While staged-AAID, live `trigger === '/'` sources are wrapped in place (preserving the native `command` source identity for both `/` and `+`, while keeping `@` mention sources intact) and restored on stand-down.
  The staged verdict handed to `sync()` is the only authority; the wrapper
  never re-reads the host services, because a transient list snapshot during a
  turn could otherwise restore native sources while AAID controls stay mounted.
  The installed AAID source loads the agent's own commands through
  `commands.get` (name/description/hint rows; picking inserts `/name`), and
  returns nothing on a non-AAID or unready session. Fail-open: if the private
  field is absent it installs nothing and logs once, so DSH commands stay in
  charge instead of breaking the composer.
- **Stores** (`src/client/store/`): `AaidClientTransport` (`transport.ts`) —
  authenticated RPC + SSE fetch over `ctx.connection`, `call` never throws;
  `AaidGlobalStore` (`global.ts`) — status/catalog/connection read model,
  **demand-driven** via `retain()`/`release()`: AAID staging and an open
  settings modal are the only owners, so a native Session leaves `/api/aaid`
  traffic at zero;
  `AaidSessionStore` (`session.ts`) — per-session view/queue/background/
  subagents/usage/pending, one store per session via `AaidSessionStoreHub`
  (`hub.ts`), single-flight attach. Every frame is validated before dispatch;
  a sequence gap triggers refetch resync.
- **Surfaces** (`src/client/surfaces/`): composer controls (agent/model/thinking
  pickers in `conversation.input.right`), mode controls
  (`conversation.input.left`), context meter (dock), session badge + cancel,
  rewind menu and fork button (header actions), queue dock and background pill
  (composer dock), subagent footer, the root `sidebar.session.row.leading`
  marker for AAID rows (`sidebar-agent.tsx`, no transport), and the root
  settings section/page
  (`settings.section`, `settings.tsx`/`settings-entry.tsx` — daemon URL,
  enabled-agent mode/list, active-turn behavior, connect-on-start, idle timeout,
  default modes, diagnostics tail). Subagent rows dispatch the documented
  `aaid:open-session` window event with the child session id; the host shell
  owns opening it.
- **Tool cards** (`src/client/tools/`): the five `paseo_*` views registered
  under `tool.call.toolview` keyed by wire name (`index.ts`: `AAID_TOOL_VIEWS`).
  Native names keep DSH's shipped cards.

## Turn data flow

One Paseo turn, end to end. `T` is the DSH turn number from the pre-step
payload; the driver owns a separate step counter starting at 1.

```
loop appends turn/start {T}
  → agent/pre-step waterfall (preset, prepended)
      → ctx.aaid.drivePreStep({agent, session, messages: claimed, turn:T, step, signal})
          · claim filter: only `user`/`retry`/source-less messages pass;
            every named host-injected kind (runtime-context, tool-registry,
            plan-mode, skill-invocation, schedule, compaction checkpoints, …)
            is rejected by whitelist and logged once at debug
          · text blocks joined in claim order; image/file blocks resolved
            from the claimed message (readImage / readFileStream + upload),
            bounded per attachment; failures drop only that attachment
          · openAgent: reattach the bound Paseo agent (stale id cleared once)
            or create one with binding model/mode/thinking/options; the
            binding is persisted only after a successful open
          · one sendAgentMessage(messageId = first claimed id,
            explicit queue behavior; multi-message claims folded
            into one Paseo message)
          · subscribe to the agent timeline (adapter handle)
  → driver consumes timeline items in delivery order (no batching timer):
      assistant_message / reasoning → emitter opens step/attempt lazily on
        first visible delta, streams frames, one block index per kind switch
      tool_call running  → flush text, commit ONE tool-call block in an
        assistant/message (durable), emit committed end, append tool/call,
        close the step; the call is remembered by callId
      tool_call settled  → tool-mapper shapes ONE tool/result carrying the
        call's own step (completed is never an error, even for shell exit≠0;
        failed/canceled are errors with stable identities)
      todo               → todo/write snapshot (no step opened), remembered
        in the binding for restart replay when unfinished
      compaction         → logged diagnostically (never writes invalid `compaction/*` events without summary)
      permission stream events → interaction bridge (not a session event)
      error / notification / provider_switch → diagnostics log + notice path
      turn_completed     → commit the open segment; the FINAL assistant/message
        carries the turn usage (earlier messages carry a zero sample, so the
        meter stays valid without double-counting); if the turn produced
        nothing visible, exactly one “completed without output” row
  → return { kind:'enter', messages: [] }
loop appends turn/end { completed }   (its own step() never ran)
```

Abort: the driver cancels the Paseo turn (`adapter.cancel`), settles open tool
calls as aborted results, commits any streamed text as an interrupted message,
closes the step, and rethrows so the loop writes `turn/end { aborted }`.
`turn_failed`/disconnect settles the same way, then throws a readable error.
A step with no content never exists; a whitespace-only segment settles as an
invisible `assistant/attempt`, never an empty surface row.

## Event-ownership rules

These rules are structural, enforced by where the code lives:

- **The driver writes** `step/start`, `step/end`, every `assistant/message` /
  `assistant/attempt` (via `stream-emitter.ts`), `tool/call`, `tool/result`
  (via `tool-mapper.ts` shapes), `todo/write` and `compaction/*`.
- **The loop owns** `turn/start` and `turn/end`, appended before/after the
  `agent/pre-step` waterfall. The driver never appends them, nor
  `request/header`, `request/context` or `system/message`.
- **The driver writes `user/message` for every claimed prompt**, unmodified
  and in claim order. The loop normally appends these inside its model step,
  but a driven turn never enters that step, so suppressing them there would
  lose the person's own bubble. A live inbox insertion routed mid-turn is
  removed before the native claim and mirrored once by the preset listener
  after the Paseo send succeeds. `forwardSteer`/`forwardQueue` only forward
  content to Paseo; the preset's idle-wake sends an invisible empty message
  through the agent inbox, not a session event.
- Only `surfaceOp:'append'` is used on surface events (`user/message`,
  `assistant/message`, `tool/result`); `tool/call`, `step/*`, `todo/write`,
  `compaction/*` are log-only.
- At most one `assistant/message` per driver step — a second one would
  invalidate the turn in DSH's token meter. Tool results may land after their
  step closed; they correlate by `callId` and carry the call's step.
- Durable `assistant/message` source is always the silent route
  (`provider:'aaid', model:'default'`); the Paseo provider/model never appears
  in DSH history. Protocol (`src/shared/protocol.ts`) owns the wire contract;
  the client validates every frame/response before dispatch.

## Superseded designs (do not reintroduce)

For the record, these earlier mechanisms are **removed**, not merely unused:

- Global per-agent model routes `aaid-<provider>` and the fake streaming LLM
  adapter as the turn path — replaced by the silent `aaid` adapter plus the
  preset-scoped `agent/pre-step` driver. (`PROVIDER_PREFIX`/`providerRouteFor`
  in `src/shared/ids.ts` survive as legacy-only constants for old sessions.)
- The preset tool executor that “settled” synthetic `aaid_*` tool calls — tools
  are now written directly as `tool/call` + `tool/result` by the driver, and
  render through native or `paseo_*` cards. No executor is mounted
  (`src/preset/index.ts` mounts listeners only).
- `appendPluginRecord` session writes — gone; the driver writes native events
  and `aaid/notice` rows only through its own append ports.
- `data-aad-*` DOM hooks — gone; surfaces are addressed by slot ids/keys and
  the staged-session verdict.
- Five fragmented locale namespaces — replaced by the single `aaid` namespace
  (`src/client/ui/locales.ts`).
- The 120 s `ApprovalBridge` card-switch — gone; `InteractionBridge` has no
  timer (the `pendingAnswerTimeoutMs` config field remains in
  `src/host/config.ts` for old-profile compatibility and no longer changes
  behaviour).
- `/aaid/api` HTTP as the primary API — gone; RPC is the `/aaid`
  `ctx.connection` channel and SSE is `/api/aaid/stream` (`API_PREFIX` survives
  only as a legacy constant in `src/shared/ids.ts`).

## Lifecycle summary

1. Row apply → `AaidHostService` mounts; bindings and catalog open, transport
   registers when `connection` appears, the silent adapter registers for
   `aaid`, the default-model guard installs, and (default) the daemon dial
   starts in the background.
2. Pool/catalog changes broadcast `connection`/`catalog` SSE frames; volatile
   `daemonUrl`/`enabledAgents` changes reconcile (re-filter, redial) without
   remounting the row.
3. A session binds on its first draft picks / control change; the Paseo agent
   is created lazily at the first driven turn and the binding persisted only
   after that succeeds.
4. Each AAID turn is driven per the flow above; `agent/status` idle-wake covers
   messages queued behind a driven turn.
5. Row dispose → interactions cancelled, driver/mirror/transport/catalog/pool/
   store torn down in order; unload restores the default-model guard.
