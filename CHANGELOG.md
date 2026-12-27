# Changelog

## 0.12.0 — Resume external sessions and improve AAID controls

- Add DSH Web compatibility coverage for 0.3.0-rc.4, 0.3.0-rc.5 and 0.4.0-rc.1. Keep the host file picker available in the isolated command menu across both registry layouts.
- Resume an external agent session from the blank composer. Scope discovery to the DSH working directory, exclude linked sessions, and recheck ownership before committing. The internal `import.recent` request now requires `sessionId` and `providerId`.
- Add native menu search, queued message previews and explicit interrupt confirmation. Reject steering when live capability checks fail.
- Keep confirmed branch context across draft changes. Show pending handoffs after reload and allow cancellation before the next turn.
- Merge partial usage frames and show input, cached input, output, remaining context and cost when available.
- Extend ACP Echo browser coverage to open a native file chooser, resume a previous conversation, and check both conversations after restart.

## 0.11.0 — Reliability, isolation, and contract refactor (PR 01–18)

Completes the 18-step reliability and native-alignment refactor defined in
`docs/refactor/NEXT.zh.md` with full GitHub Actions verification on every step
(see `docs/refactor/CAPABILITY-LEDGER.md`).

### Reliability & Turn Lifecycle (PR 01–02, PR 06–07)

- **Deterministic test harness (PR 01):** Added fixture pause gates in
  `test/fixtures/acp-echo/agent.mjs`, injectable fake clock, gate controller,
  DSH event collector, and orchestratable engine in `test/helpers.mjs`.
- **Stale terminal-frame isolation (PR 02, R1):** Scoped terminal dedupe to
  `(bindingGeneration, agentId)`, eliminated `undefined === undefined` dedupe,
  guarded drive cleanup by ownership, probed core on mismatched turn IDs
  (`AAID_DELIVERY_UNVERIFIED`), and ensured open/subscribe/send/switch errors
  always settle `streaming`.
- **Delivery/turn state machine (PR 06, R2):** Added `src/host/runtime/turn-state.ts`,
  body-free `lastDelivery` metadata in `BindingStore`, absolute silence
  deadline paused while awaiting human answers, single-shot `cancelSentToCore`
  guard, and `subscription_restored` reconciliation.
- **Queue & inbox ownership (PR 07):** Scoped `keepNative` by
  `(sessionId, messageId)` with trailing wake debounce, checked live queue
  state before withdraw/promote, refused silent `steer → interrupt` auto-upgrade,
  included affected `messageIds` in queue error banners, and refreshed live
  queue on mutation failure instead of restoring stale arrays.

### Security, Input Pipeline & Host Ownership (PR 03–05, PR 10, PR 17)

- **Host rules & safe persistence (PR 03, R5, R9):** Serialized per-session
  mutations (`withSessionLock`), verified AAID preset/ownership and subagent
  ownership before calling the engine, enforced `allowMidChatProviderSwitch`,
  rejected `draftPicks` on bound sessions, added CAS `revision` checks, opened
  corrupt/unreadable/future-version bindings read-only, preserved
  `recoverableAgents` after write failures, and kept `UNKNOWN_AGENT` intact.
- **Zero-injection & secret hygiene (PR 04):** Added log/engine secret redaction,
  stripped forbidden prompt/MCP/tool/auto-approve keys, flipped
  `approveProjectResources` default to fail-closed (`false`), and added
  HOME/XDG/workspace sentinel verification.
- **Unified input & attachments (PR 05, R7):** Extracted
  `src/host/runtime/input.ts` with source classification, magic-byte MIME
  sniffing, remaining-budget bounded reads, image/file/batch limits, atomic
  validation, deterministic duplicate filenames, sequential per-message batching,
  and private upload cleanup (`deleteUpload`).
- **Capability-driven config & options (PR 10, R8):** Blocked `cwd`/`worktreePath`
  overrides in session options, required DSH workspace directory (`AAID_CWD_REQUIRED`),
  preserved explicit `null`/`false`/`''` option values, re-resolved thinking
  levels on model switch, cleared provider options on switch, and reconciled
  live core config on partial `applyConfig` failures.
- **Settings pipeline & rollback (PR 17):** Enforced
  `validate → try-apply runtime → atomic persist → reconcile/broadcast catalog`
  in `HostSettingsController` with full memory + runtime rollback on persist
  failure and explicit inconsistent-state reporting if rollback fails.

### Sync, Approvals, Mapping, Import, Rewind, Fork & Subagents (PR 08–09, PR 11–16)

- **Epoch + revision sync (PR 08, R3, R4):** Added Host `epoch`, per-scope
  `revision`, `sliceStatus`, unified `assembleSessionSnapshot`, `: resync`
  handling across chunk splits, subscribe-and-buffer with 64-frame cap, stale
  response fencing, and retry backoff.
- **Single-chain approvals (PR 09):** Added read-only `pendingPermissions`
  delegating to `agentManager.getPendingPermissions`, owner-scoped single-shot
  settlement, targeted `resolveExternal` (`interrupt: false` on head abort),
  and duplicate-label disambiguation by `action.id`.
- **UI isolation & event mapping (PR 11–12):** Fenced `loadAgentCommands` by
  generation/config/`AbortSignal`, added 100-cycle seat isolation and late-source
  reload tests, added narrow `390×844` E2E verification, preserved legitimate
  repeated text, added `todo/write` dedupe + explicit `[]` clear, and verified
  parallel tool completion and zero-value usage on tool-only final steps.
- **Import & history (PR 13):** Added workspace `cwd` filtering and pagination
  without preview bodies on `import.recent`, enforced unbound/dedupe/workspace
  checks and single atomic `upsert` on `import.apply`, added read-only
  `timelineRows` check (`已连接，早期内容不可见` fallback), and rolled back
  upsert failures via `detachAgent` (never archiving vendor history).
- **Per-scope rewind (PR 14, R6):** Enforced exact 1-to-1 capability flags
  (`both` is never faked from `conversation && files`), blocked rewind during
  active turns/switches/permissions/queues/running background work, preserved
  all conversation boundaries/todos/settled IDs on `files`-only rewind, never
  auto-retried file mutations, and froze sending on persist failure.
- **Fork & provider handoff (PR 15):** Verified `buildForkContext` before
  creating child sessions, replaced persistent plaintext `seedPrompt` with
  structured `pendingForkContext` references, quarantined legacy `seedPrompt`,
  added explicit `cancel` support for `pendingSwitch`, avoided double-stacking
  handoff context on `switchProvider`, and reconciled live core identity on
  `PROVIDER_SWITCH_START_FAILED`.
- **Subagents & background work (PR 16):** Subscribed before initial fetch in
  `SubagentMirror`, keyed mirror state by `(paseoAgentId, bindingGeneration)`,
  guarded duplicate/blank/self-cycle/mutual-cycle descriptors, and deduplicated
  background items by `(id, version)` while stripping `wire`/`stopToken`.

### Acceptance & Docs (PR 18, R10)

- Rewrote `.github/workflows/acceptance.yml` for the embedded Paseo engine
  (removed external daemon install/start/stop and port `6867` checks, switched
  to read-only permissions and sanitized artifact uploads).
- Fixed README screenshot link (`settings.page--all.png`), subagent navigation
  priority wording, OpenCode loopback bridge (`127.0.0.1:0`) description,
  `docs/ARCHITECTURE.md`, and `docs/refactor/CAPABILITY-LEDGER.md`.

### Known Verification Scope

- All 18 PRs are verified by GitHub Actions `ci` and `e2e-embedded` (using the
  deterministic ACP Echo fixture inside real DSH Web UI). Real vendor providers
  (`codex`, `claude`) remain honestly marked `unverified` in the ledger until
  run with live gateway credentials via `.github/workflows/acceptance.yml`.
- ACP Echo does not advertise rewind capabilities, so rewind scope semantics
  are covered by unit tests rather than live Echo execution.

## 0.10.5 — V4 session lifecycle compliance fix

Fixes `SessionFormatError: step/end leaves unresolved tool call ...` when
reopening historical AAID sessions after a DSH restart, plus two sibling V4
session-log lifecycle bugs from the same outdated pre-V4 assumption in
`docs/refactor/PHASE0.md`.

### Fixes

- **Deferred `step/end` and concurrent pure tool steps (`src/host/runtime/stream-emitter.ts`, `src/host/runtime/turn-driver.ts`):**
  - Added `TurnStreamEmitter.emitToolCall()` to append complete tool-call-only
    `assistant/message` rows (with matching embedded `stream`) without emitting
    transient `agent/assistant-stream` frames, preventing
    `ClientAssistantStream`'s `retainedAttempt` collision (`rebaseline`) on
    concurrent tool calls.
  - Kept the pure tool step open across concurrent calls (observed up to 6 in
    real logs) until every `tool/result` lands, only then writing `step/end`.
  - Buffered interleaved `assistant_message` text and `reasoning` while a pure
    tool step is open and flushed them into the next step after `step/end`, so
    visible text/reasoning is never dropped or overwritten.
  - Settled dangling `running` tool calls before `step/end` / `turn/end` on
    `turn_completed`, `settleInterrupted`, chained `nextTurnPending` resets, and
    unexpected `runTurn` errors.
- **Compaction bracket (`src/host/runtime/turn-driver.ts`):** Stopped writing
  invalid `compaction/start` + `compaction/end` events without
  `compaction/summary` or `error` (which fail V4 validation on reload); external
  Paseo compaction events are now logged diagnostically instead.
- **Mirrored subagent lifecycle (`src/host/runtime/subagent-mirror.ts`):**
  Wrapped mirrored child-session projections in valid `turn/start` →
  `step/start` → `assistant/message` / `tool/call` / `tool/result` → `step/end`
  → `turn/end` boundaries (with cold-log cursor seeding and `close()`
  finalization), and updated `streamOf()` to emit complete
  `block-start`/`block-end`/`finish` chunks matching `message.content`.
- **Docs (`docs/refactor/PHASE0.md`):** Corrected S11 and compaction notes for
  `DSH 0.3.0-rc.4`'s strict `dsh-session-format-v3-to-v4` validation.

### Tests & CI

- Added `emitToolCall` unit tests in `test/stream-emitter.test.mjs`.
- Added `test/turn-driver.test.mjs` enforcing V4 turn/step/tool/compaction
  lifecycle invariants and embedded-stream consistency across sequential calls,
  6 concurrent calls with interleaved reasoning/text/todos, dangling calls on
  `turn_completed`, abort/failure/chained cancels, compaction events, and
  `SubagentMirror` multi-poll projections.
- Added a real DSH restart-and-reopen cold-load regression step in
  `.github/workflows/e2e-embedded.yml` and `--mode reopen` in
  `scripts/e2e/embedded-scenarios.mjs`.

## 0.10.4 — Live background-work updates and composer `+`/`/` command menu fix

Fixes live background-work synchronization and projection for Paseo providers
that emit `background_work` (`claude`, `codex`, `opencode`, `omp`), and restores
the composer bottom-left `+` button, `/` commands & skills menu, `@` mention
sources, and draft-session command listing by wrapping DSH's live `/` trigger
sources in place.

### Fixes & improvements

- **Live background-work push (`entry.ts`, `engine-contract.ts`, `embedded-engine.ts`, `host-stream.ts`, `host-lifecycle.ts`, `rpc-router.ts`):**
  Subscribed to Paseo `agentManager`'s `background_work` events and broadcast
  SSE `type: 'background'` frames in real time while turns are running.
  Hydrated active background items in `session.get` for bound sessions.
- **Background-work projection & secret hygiene (`protocol.ts`, `normalizer.ts`, `model.ts`, `rpc-reads.ts`, `panel-activities-logic.ts`):**
  Stopped overloading `status` with `kind` (defaults to `'running'` for live
  items while keeping `kind`, `command`, `startedAt`, and `canStop`),
  deduplicated `backgroundListOf` via re-export from `normalizer.ts`, explicitly
  stripped `wire`/`stopToken` before returning RPC or SSE payloads, passed valid
  `startedAt` timestamps into DSH's native `ActivitySection` timer, honored
  `canStop: false`, and kept localized running status text in hover details.
- **In-place `/` trigger isolation (`src/client/isolation/slash.ts`, `src/client/index.tsx`):**
  Replaced the destructive `live.sources = [aaidSource]` swap with per-call
  in-place wrapping of live `trigger === '/'` sources (cross-instance symbol
  marker for safe reloads). The native `command` source stays intact so DSH's
  bottom-left `+` button (`toggleSource('command')`) and `/` both surface the
  agent's commands and skills (with DSH's `skill` source silenced, `@` mention
  sources preserved, `matchEnter`/`matchSpace` passed through to the agent,
  name normalization/dedupe, prefix + subsequence ranking, inline hint
  filtering, and 15 s client TTL + in-flight dedupe).
- **Unbound draft command listing (`entry.ts`, `engine-contract.ts`, `client-adapter.ts`, `host-views.ts`, `rpc-reads.ts`, `aaid-service.ts`):**
  Added `draftCommands` with a 30 s per-adapter TTL + in-flight dedupe cache so
  sessions with a drafted provider/model can list commands/skills before the
  first prompt. `src/host/aaid-service.ts` remains at 325/350 lines.

### Notes

- Paseo's `antigravity-provider` and generic ACP providers do not currently emit
  `background_work` events; background-task panel streaming applies to Paseo
  providers that expose them (`claude`, `codex`, `opencode`, `omp`).

### Tests

- Updated `test/normalizer.test.mjs`, `test/panel-activities.test.mjs`,
  `test/embedded-engine.test.mjs`, `test/rpc-router.test.mjs`,
  `test/slash-isolation.test.mjs`, and `test/seat-claim.test.mjs`.
- Added real-DSH Web UI E2E Scenario 8 in `scripts/e2e/embedded-scenarios.mjs`
  (`08-plus-command-menu.png`) verifying the `+` button, `/rev` filtering and
  picking, absence of leaked native DSH commands, and preserved `@` trigger
  menu; updated `scripts/e2e/screenshots.mjs` selector to `[data-source="command"]`.

## 0.10.3 — Remember model & thinking effort and show thinking selector immediately

Remembers the last selected provider, model, mode, and per-model thinking effort
across new sessions, reloads, model switches, and provider switches, and displays
the thinking effort selector immediately on blank sessions without requiring a
prior model click.

### Fixes & improvements

- **Shared selection resolver (`src/shared/model-selection.ts`):** Added pure
  `defaultModelOf`, `resolveModelForProvider`, `resolveThinkingForModel`,
  `resolveModeForProvider`, and `resolveDraftDefaults` helpers shared between
  Host and Client. Forwarded `isDefault` from Paseo model definitions in
  `src/host/paseo/catalog.ts`.
- **Per-provider & per-model memory (`src/host/store/bindings.ts`):** Kept
  `BINDINGS_VERSION = 2` (backward-compatible) and added optional
  `lastPickedByProvider` with `thinkingByModel` so switching providers never
  overwrites another provider's remembered model, mode, or thinking effort.
- **Immediate thinking selector on blank sessions (`rpc-views.ts`,
  `host-views.ts`, `rpc-router.ts`, `aaid-service.ts`, `composer-controls.tsx`):**
  Populated `initialUnboundView` read-only from remembered picks or provider
  defaults without writing disk, resolved `thinkingOptions` from the effective
  model even when `binding.modelId === null`, prevented cross-provider leakage
  in `applyDraftPicks`, and restored remembered per-model thinking effort on
  `switchProvider` / `pickProvider` / `pickModel` (falling back to
  `model.defaultThinkingOptionId ?? null`).

### Tests

- Added `test/model-selection.test.mjs` and expanded `test/bindings.test.mjs`,
  `test/rpc-views.test.mjs`, and `test/rpc-router.test.mjs`.
- Configured `acp-echo` models in `.github/workflows/e2e-embedded.yml` and added
  E2E assertions in `scripts/e2e/embedded-scenarios.mjs` verifying immediate
  `思考强度` visibility before clicking any model (Scenario 2) and memory
  inheritance on a brand-new blank session (Scenario 7).

## 0.10.2 — Fix `paseo_tool null` and tool-card parity across all agents

Eliminates `paseo_tool null`, missing tool names, and bogus `null` payloads on
generic, `plain_text`, `unknown`, MCP, and failed tool cards across all Paseo
providers without patching `@getpaseo/server`.

### Fixes

- **Preserve real tool names across all providers (`tool-mapper.ts`):** Added
  `toolNameOf` (preferring `metadata.title` when ACP reports generic name
  `"other"`), forwarding `name` on both `unknown` and `plain_text` call
  arguments and settled `meta`, and preserving non-null non-object `input`
  values (e.g., Claude/Muse string inputs).
- **Suppress literal `"null"` outputs and errors (`tool-mapper.ts`,
  `interaction-bridge.ts`):** Treated `null` identically to `undefined` in
  `stringifyUnknown`, omitted `null`/`undefined` `input`/`output` keys from
  `unknown` and `mcp` meta and permission previews, and guarded `error: null`
  against emitting `{ reason: "null" }`.
- **Clean generic & MCP cards (`paseo-tool.tsx`, `paseo-mcp.tsx`):** Stopped
  falling back to internal wire name `paseo_tool` (uses `meta.label →
  args.label → meta.name → args.name → tool.generic`), retroactively cleans up
  old persisted `paseo_tool null` entries, surfaces `args.label`/`args.text`
  while `plain_text` calls are still running, avoids duplicate `Args` + `Input`
  sections and empty `{}`/`null` summaries, and prevents `paseo-mcp` from
  showing `Input: null` or repeating `server tool` in the summary.

### Tests

- Expanded `test/tool-mapper.test.mjs` for `unknown` (`output: null`, string
  `input`, both-null), `plain_text` without `label`, ACP `name: "other"` +
  `metadata.title`, `mcp` null input/output, and `failed` with `error: null`.
- Added deterministic `unknown-tool` trigger to `test/fixtures/acp-echo/agent.mjs`
  and asserted in `scripts/e2e/embedded-scenarios.mjs` that the card renders
  `probe_custom_tool` without leaking `paseo_tool` or `null`.

## 0.10.1 — Paseo daemon internalization & queue continuity fixes

Fixes v0.10.0 regressions introduced when removing the external Paseo daemon,
restoring runtime parity across providers, queue delivery, shutdown, and
diagnostics.

### Fixes & runtime parity

- **Provider/model resolution:** Stopped concatenating `provider/model` in
  `scripts/paseo-engine/entry.ts` when an explicit model is provided, fixing
  `Provider antigravity/gemini-helium is not configured` and preserving
  slash-containing model IDs (e.g., OpenCode models).
- **Queue lifecycle & chained-turn rendering:** Routed idle queue sends and
  provider switches through `agentMessages.sendDirect` so previously `held`
  queue rows reopen automatically; surfaced async dispatch errors via
  `onQueueError` and live updates via `onQueueChange` SSE frames; kept
  `TurnDriver` subscribed (and `driving` active) across
  `turn_completed` / `turn_canceled` events with `nextTurnPending: true` so
  queued follow-up and promoted replacement replies render inside DSH's chat
  flow instead of draining invisibly.
- **OpenCode bridge & lifecycle parity:** Wired `createManagedProcessRegistry`
  (`reapStale`) and `createAgentProviderRuntime` with
  `setPaseoToolCatalogFactory(() => null)` for loopback-only `127.0.0.1:0`
  OpenCode bridge support with zero tool injection; aligned `dispose()`
  shutdown ordering with timeout guards; added offline `agentSnapshot` and
  `commands()` fallbacks for non-archived stored agents; folded
  `draft.featureValues` and computed `features` in `controls()`.
- **Validation, storage & guards:** Added `expandTilde`/`normalizeCwd`, stale
  `modeId` fallback to provider defaults, `uploads/upload_<uuid>/<name>`
  layout, workspace approval containment checks, a `5 MB` `ImageTooLargeError`
  guard when native resizing is excluded, ACP fallback client version
  patching, and partial-failure context in `applyConfig`.
- **Settings & diagnostics:** Added per-provider `provider.diagnostic` UI
  (detecting outdated OpenCode `paseo-managed-bridge/state.mjs` conflicts
  without overwriting user files), collapsible `providerOverrides` JSON
  configuration with live `applyRuntimeConfig` reload, and an explicit
  read-only `settings.importLegacy` button for `~/.paseo/config.json` (strips
  daemon/relay secrets; never writes to `~/.paseo`).

### Tests & CI

- Expanded `test/paseo-engine.test.mjs` against `test/fixtures/acp-echo` to
  cover slash-containing models, tools, todos, permissions (`selectedActionId`),
  queue/withdraw/`held`/idle reopen, >5 MB image rejection, loopback-only
  OpenCode bridge auth & teardown, stale `state.mjs` diagnostics, hot
  `applyRuntimeConfig`, and reopened offline snapshots.
- Added hermetic real-DSH Web UI E2E workflow
  (`.github/workflows/e2e-embedded.yml` +
  `scripts/e2e/embedded-scenarios.mjs`) verifying settings/diagnostics,
  session setup, streaming/tool cards/todo/context meter, permission
  allow/deny, mid-turn queue + follow-up rendering, and reload persistence.

## 0.10.0 — Embedded pure Paseo Agent engine (zero-setup, zero-injection)

Replaces the external Paseo daemon dependency, CLI controller, multi-host pool,
and credential plumbing with an in-process embedded pure Agent engine built
directly from the pinned `@getpaseo/server` devDependency.

### Embedded engine & zero-injection guarantees

- Added `scripts/build-paseo-engine.mjs`, `scripts/paseo-engine/entry.ts`, and
  `src/host/paseo/engine-contract.ts` to bundle Paseo's pure Agent core plus
  all 7 built-in `*-provider` plugins (`antigravity`, `fx`, `goose`, `hermes`,
  `hoplite`, `mistral-vibe`, `muse`) into `lib/paseo-engine.mjs` with metadata
  in `lib/paseo-engine.meta.json`.
- Hard forbidden-module assertions exclude `node-pty`, `sherpa-onnx-node`,
  `@xterm/*`, `express`, `qrcode`, `bcryptjs`, `@getpaseo/relay`,
  `@getpaseo/client`, `orchestration-skills`, `websocket-server`, `owner-ipc`,
  `terminal-worker`, `cloudflared-tunnel`, `tailscale-funnel`,
  `worktree-include`, and `paseo-tools.js` (stubbing `agent/mcp-server.js`).
- Disabled Paseo tools, MCP injection, appended system prompts, and skill
  auto-update (`$DSH_HOME/all-agents-in-dsh/engine/` isolated data dir; zero
  listening TCP ports; zero files written to `~/.{agents,claude,codex,gemini}/skills`).
- Wired `createAgentMessageDelivery` properly (`dispatch`, `awaitStart`,
  `onStop`, `canSteer`, `hasPendingPermission`, `setQueuedFollowUpHook`,
  `runQueuedProviderSwitch`) and fixed `activeTurnBehavior: 'queue'` routing
  and `listImportableSessions` (`providerFilter` / `result.sessions`) for
  `@getpaseo/server@0.22.3`.
- Default build omits the 13 MB `lib/paseo-engine.mjs.map` sourcemap from the
  npm tarball (opt-in via `AAID_ENGINE_SOURCEMAP=1`).
- Redirected Paseo's `resolvePaseoHome()` into the isolated engine `dataDir`
  via virtual module (so OpenCode / image-output paths never touch `~/.paseo`),
  preserved Apache-2.0 license text in `LICENSES/Apache-2.0.txt` with
  modification notices in `NOTICE`, and enforced OpenCode bridge asset checks.
- Fixed review findings: eliminated forced catalog-refresh storms, matched
  `listDraftControls()` (`options`), `queue.list` (`sender` object), and
  dormant `handle.refresh()` (`buildStoredAgentPayload`) contracts, switched to
  atomic `idleOnly` queue fallback and `startProviderSwitchTurn` (handling
  post-commit `PROVIDER_SWITCH_START_FAILED`), awaited in-flight startup in
  `EmbeddedEngineRuntime.close()`, invalidated cached handles across engine
  restarts, waited for loading catalog on first turn, fixed `defaultAgent`
  clearing and `selected`+`[]` toggle display in Settings.

### Simplified Host, Protocol, Client & Packaging

- Added `src/host/paseo/embedded-engine.ts` (`EmbeddedEngineRuntime`) and
  rewrote `PaseoClientAdapter` to call the embedded engine directly.
- Removed daemon CLI control, daemon file probing, multi-host pool, target
  resolution, remote credential plumbing, and 12 obsolete RPC actions plus
  the `daemon` SSE frame (29 actions, 11 stream frames); added
  `catalog.refresh`.
- Simplified `src/host/config.ts` and `src/host/settings-store.ts` (ignoring
  legacy daemon/host/credential keys in existing settings files) and removed
  `'credentials'` from Host `inject`.
- Simplified `SettingsSection` and `SettingsPage` to display embedded engine
  status, version, isolated `dataDir`, loaded plugin provider count,
  zero-injection notice, and a Refresh agents button (removing daemon
  start/stop/restart/reload/logs and remote credential forms).
- Moved `@getpaseo/protocol` to `devDependencies`, removed `@getpaseo/client`,
  added explicit `esbuild` devDependency, and moved
  `@anthropic-ai/claude-agent-sdk` to `dependencies`.
- Updated `NOTICE`, `ci.yml`, `publish.yml`, docs, and unit tests (added
  `test/paseo-engine.test.mjs` and `test/embedded-engine.test.mjs`).

## 0.9.0 — DSH 0.3 native UI alignment

Aligns AAID's frontend slots, semantics, and controls with DSH `0.3.0-rc.4`.

### Native slots and interaction surfaces

- Moved the context meter to `conversation.composer.dock` as a compact 14px SVG
  ring with a portaled detail dialog, and moved the queued-prompt dock to
  `conversation.input.dock`.
- Moved background tasks (`aaid-background`) and deduplicated unmirrored
  sub-agents (`aaid-subagents`) into `sessionPanelActivities`, exposing
  `archive` / `unarchive` / `detach` actions via
  `conversation.session.panel.activity.item.actions` and aligning
  `subagent/catalog` / `subagent/descriptor` event types.
- Routed reducible 2- and 4-option tool permissions to `intent.kind === 'approval'`
  (`aaid-perm:*`) without invalid symbolic `subject.icon` values, delegating
  rendering to DSH's shared `conversation.approval.card` factory via a
  priority-`-1` `conversation.composer` chain entry (3-option ACP and missing
  detail requests safely fall back to generic `aaid-choice:*` questions).
  Removed the dead `interaction-card.tsx` component.
- Simplified model/permission seat claiming to DSH 0.3 deterministic
  `priority: -1` and mounted the agent/model/thinking picker directly in
  `conversation.input.model`.
- Moved per-turn Rewind and Fork actions to `conversation.chat.assistant-actions`,
  resolving `dshTurn` from `useChat` (`turn-tail` nodes) and suppressing DSH's
  native branch button on AAID sessions with a one-shot label probe.
- Removed the duplicate header cancel button from `SessionBadge` so turn
  cancellation uses DSH's native composer Stop button.

### Native primitives, tools, settings and cleanup

- Re-exported native `Menu`, `MenuGroup`, `MenuItemButton`, `TextShimmer`, and
  standard icons through `src/client/ui/dsh-ui.ts`; migrated composer controls,
  mode controls, turn actions, and settings pickers to native `Menu` +
  `MenuItemButton` while preserving existing E2E `data-aaid-*` hooks.
- Slimmed `src/client/ui/primitives.tsx` (retaining only `Chip` and `Spinner`),
  `src/client/ui/icons.tsx` (retaining only `BotIcon` and `RewindIcon`),
  removed unused `RewindMenu` / `ForkButton` from `rewind.tsx`, and pruned dead
  CSS rules from `src/client/ui/styles.ts`.
- Updated `PaseoToolCardShell` to reuse `ToolCallOwnerProps` fields and DSH's
  native `DisclosureRow`, and migrated `paseo-subagent.tsx` text blocks to
  native `CodeBlock`.
- Adopted DSH's native `SettingsForm` and `SettingsFormModel` in `settings.tsx`
  and replaced raw `<select>` elements with native `Menu` pickers featuring
  `AgentMark`.
- Updated `LocaleNamespaceMap` augmentation to
  `@deepseek-ai/dsh-client-ui-slots/client`, trimmed `src/client/slots.ts`, and
  reused `AaidSlotsFacade` in `panel-activities.tsx`.
- Added unit tests for `panel-activities`, `interaction-bridge`, `turn-actions`,
  and `approval-panel`, updated `seat-claim.test.mjs`, and updated
  `scripts/e2e/selectors.mjs` and `scripts/e2e/screenshots.mjs` for native
  approval and composer Stop controls.

## 0.8.0 — native UI primitives, lifecycle fixes and cleanup

Refines the `0.7.0` release against DSH `0.3.0-rc.4` and Paseo `0.22.3`.

### Runtime and transport fixes

- Stopped binding the silent model on `agent/created` and tagged the stranded-turn
  wake sentinel (`aaid-wake`) so wake checks never re-wake themselves or emit
  phantom empty-output bubbles.
- Skipped appending `user/message` entries for non-user/retry wake sources, and
  propagated explicit `turnState` transitions (`streaming` / `completed` /
  `aborted` / `failed`) from `turn-driver.ts` to `host-lifecycle.ts` so idle
  status updates do not clobber terminal turn states.
- Registered the SSE endpoint via `webServer` exact route matching
  (`kind: 'exact'`, `auth: 'required'`) before falling back to
  `connection.fetch.register` with a warning, avoiding Desktop update drain
  deadlocks.
- Added an in-flight mutex in `DaemonController` so concurrent daemon control
  requests return `error: 'busy'` instead of racing.

### Native UI and settings polish

- Expanded `src/client/ui/dsh-ui.ts` to re-export native `CodeBlock`,
  `JsonTree`, `MarkdownText`, `Pill`, `SegmentedTabs`, `Tag`, `relativeTime` and
  `useClipboardCopy` from `@deepseek-ai/dsh-client-ui-primitives/client`.
- Migrated tool cards (`paseo-plan`, `paseo-worktree`, `paseo-mcp`,
  `paseo-tool`, `paseo-subagent`) and surfaces (`settings`, `session-badge`,
  `interaction-card`, `background`, `rewind`) onto native `dsh-ui` primitives.
  Replaced the hand-rolled plan markdown parser with `MarkdownText`, diagnostics
  `TerminalBlock` with `CodeBlock`, and raw number timeout inputs with
  `SettingsValueField`.
- Fixed `sessionPanelActivities` isolation (`isAaidSessionId` guard, cached
  click handlers, strict 7-state normalization, error fallback) and removed the
  duplicate `TodoDock` registration now that native DSH `TodoPanel` renders
  accurately.
- Fixed composer agent count to count only ready providers (sorting ready
  providers first), removed the redundant mode button label, sharpened disabled
  button and context-ring contrast, added localized `settings.daemonReason.busy`,
  and added brand icons and capability `Tag`s in the settings provider list
  with `credentialRef` tucked under `DisclosureRow`.

### Cleanup and acceptance

- Removed the unused `src/client/surfaces/todo-dock.tsx` component, dead
  `.aaid-todo-*` and `.aaid-settings-diagnostics` CSS rules, and unused
  `todo.title` / `todo.progress` locale keys.
- Updated package and locale descriptions and stale `0.2.2-rc.5` /
  `aaid:open-settings` comments. Fixed the Node.js step label in `publish.yml`.
- Updated `scripts/e2e/screenshots.mjs` to assert daemon panel visibility,
  absence of phantom empty-output bubbles, and native `TodoPanel`'s
  `completed,in_progress,pending` state.
- Added unit tests for wake sentinel non-self-wake, `webServer` exact-route SSE
  registration, and the daemon controller mutex.

## 0.7.0 — native entry points and the remaining interaction gaps

Closes the items left open after 0.6.0. DSH and Paseo floors are unchanged.

### Settings

- The compact `settings.section` card no longer opens a plugin-authored modal.
  Its details button selects the native Plugins page through
  `pluginNavigation.openBundle`, where the same form is mounted under
  `plugins.bundle.config`; `settings.section.icon` now supplies the native
  navigation glyph.
- `SettingsSecretField` plus `credential.status` / `credential.set` /
  `credential.clear` write the daemon token through `ctx.credentials`. The
  setting accepts either an environment-style reference (`PASEO_TOKEN`) or an
  owner-scoped record key (`all-agents-in-dsh/paseo-token`); RPC responses only
  ever report presence, writability and kind — never the secret.

### Handoff and mid-turn input

- Switching provider now asks for an explicit acknowledgement and explains
  that the conversation travels to the new provider. A successful switch shows
  a handoff receipt; a failed `switchAgentProvider` clears `pendingSwitch` so a
  transient error cannot silently retry on the next prompt.
- Messages inserted while a turn runs forward their text, images and files
  through the same extraction path as a first prompt. `interrupt` cancels the
  live turn and leaves the message for the next turn instead of dropping it.

### Context, rewind and interactions

- The context meter is a 14px progress ring; window usage, cost and metric
  groups live in a native `HoverCard`. The `progressbar` values and grouped
  counts remain available to acceptance.
- Rewind uses the native `RiskConfirmation` acknowledgement and surfaces the
  persisted `rewoundToTurn` boundary in the composer dock; DSH's own transcript
  stays append-only.
- `InteractionCard` is registered on `conversation.composer.dock`. It renders
  nothing for the native `tool`/`plan`/`question` shapes and carries the
  remaining `mode`/`other` requests, so it cannot double a native card.

### Maintenance

- Host contracts moved to `host-contracts.ts`; daemon supervision moved to
  `DaemonRuntime`. The coordinator is split further and CI enforces the
  effective line/import budgets documented in the plan.

## 0.6.0 — native settings, fork/rewind and mid-chat handoff

Closes the largest remaining 0.5.0 gaps without moving the DSH/Paseo floors.

### Settings and plugin page

- The settings page now uses DSH's native `SettingsValueField`, `Switch`,
  `TerminalBlock` and `RiskConfirmation`; destructive daemon stop asks for an
  explicit acknowledgement.
- `plugins.bundle.config` registers the same page as the bundle's native
  Plugins-page body, keyed by `all-agents-in-dsh`.

### Sessions and provider handoff

- `session.switchProvider` now performs a real handoff: while a Session is
  bound, it records `pendingSwitch`; the next user prompt is sent through
  Paseo's `switchAgentProvider` with the handoff context, and the binding is
  rebuilt for the new provider. Before the first prompt the pick applies
  directly. The control stays opt-in behind `allowMidChatProviderSwitch`, as
  in 0.5.0.
- A provider switch clears the old provider's mirrored subagents, turn
  boundaries and pending settlement id, all of which name messages the new
  provider cannot resolve.
- `turn_completed` is deduplicated by `lastSettledTurnId`; provider metric rows
  are stored on the binding-less usage view and rendered beside the context
  meter.

### Fork, rewind and subagents

- Fork is native: the Host forks the DSH Session prefix at `turnEndSeq`, forces
  the `aaid` preset, creates the child through `agents.createFromData`, stores
  the provider handoff text as `seedPrompt`, and the client opens the new
  Session. The first child prompt carries the seed exactly once.
- Rewind persists its truncation point: provider rewind now drops later turn
  boundaries, todos and the settled turn id. DSH's log stays append-only, as
  its public API has no truncate operation.
- Provider-subagent updates wake the mirror through
  `observeEvents(['agent.provider_subagents.update'])`; reconnect snapshots
  trigger a full resync and the existing poll remains the fallback.
- The RPC dispatcher moved to `src/host/rpc-router.ts`; pure wire views and
  read-only payloads live in `rpc-views.ts` / `rpc-reads.ts`.

### Acceptance

- The destructive queue probe now runs after every required capture, so a
  provider that cannot cancel a slow ACP turn no longer cascades into unrelated
  capabilities.

## 0.5.0 — DeepSeek Harness 0.3 / Paseo 0.22

This release moves the bundle to DSH `0.3.0-rc.4` and Paseo `0.22.3`. It is a
coordination release rather than a feature-only bump: the daemon connection and
the client UI both use the new native seams.

### Requirements

- DSH `0.3.0-rc.4` (Node `^24.22.3 || >=26.13.1`).
- Paseo `0.22.3`.
- React 19.3 and Cordis 4.2, matching DSH.

### Daemon connection and control

- A local daemon is reached through the private owner endpoint published in
  `paseo.pid` (Unix socket or Windows pipe). Paseo 0.22.3 does not accept a
  local credential on TCP; the old `localCredential` callback is gone.
- The plugin falls back to `worker-owner-endpoint.json` for old supervisors and
  to the pid-guarded legacy credential only for a pre-IPC daemon. An owner
  connection failure never downgrades to TCP.
- New local daemon controller: `start`, `stop`, `restart` and `reload` through
  `paseo --json daemon … --home <path>`, with a bounded timeout, process-tree
  termination, Desktop-managed/disabled refusals, redacted log tailing and a
  persisted last-action result.
- `daemon.get/start/stop/restart/reload/logs` RPCs and `daemon` SSE frames; the
  ready frame now carries an epoch so a reloaded Host is distinguishable.

### Settings

- Settings overrides are saved to
  `$DSH_HOME/all-agents-in-dsh/settings.v1.json` and survive a restart. They
  shadow the deployment row's defaults; a save never edits the profile patch, so
  it cannot remount the plugin row or drop a live turn.
- New settings: Paseo home, daemon binary, local daemon control switch, control
  timeout, credential record name and default agent.
- The settings page reports connection transport, owner endpoint presence,
  Desktop management, log path and every control refusal reason.

### Paseo protocol

- Model/mode/thinking/option writes go through `applyAgentConfig` with
  `expectedProvider`, preventing a cross-provider write on a stale handle.
- Active-turn steering is gated on `capabilities.supportsActiveTurnSteering`;
  providers without it fall back to queueing instead of replacing the turn.
- Provider subagents: `listProviderSubagents({includeArchived})`,
  `archiveProviderSubagents`, `unarchiveAgent` and the
  `provider_subagent_archive` client capability. Detach, archive and restore are
  wired through `subagents.detach`/`archive`/`unarchive`.
- Empty sessions can list recent provider sessions and import one as a Paseo
  agent (`import.recent`, `import.apply`).

### Client UI

- DSH's own React atoms are the only UI dependency: buttons, state dots, dialogs
  and segmented controls come from
  `@deepseek-ai/dsh-client-ui-primitives/client` through the single
  `src/client/ui/dsh-ui.ts` adapter.
- The client manifest declares that package in `dsh.client.inject` and the
  bundle keeps it external.

### Fixed

- `ToolCallId` imports from the DSH 0.3 location.
- Approval intent uses `remember: {approve, reject}`.
- Paseo 0.22 `legacyLocalCredential` replaced the removed callback.
- The SSE exact route is registered under its full `/api/aaid/stream` path.
- Settings saves are file-backed: persisting a Paseo home or default agent no
  longer remounts the Host row mid-session.

### Still not enabled

- Mid-conversation provider switching is protocol- and adapter-wired but the
  composer does not offer it; `allowMidChatProviderSwitch` remains a stored
  preference only.
- `lastSettledTurnId` and provider `sessionMetrics` are not yet projected into
  the DSH conversation.
- Settings still use the plugin's own grouped form instead of DSH's
  `SettingsForm`; the native form is future work.
