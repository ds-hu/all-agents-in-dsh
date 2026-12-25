# Acceptance Specification: the AAID surfaces on DSH (rewrite)

> **v0.11.0 update:** `.github/workflows/acceptance.yml` now runs against the
> in-process embedded Paseo engine (no external daemon install/start/stop or
> port `6867` checks) and uploads sanitized screenshots/logs as workflow
> artifacts instead of committing images back to branches. See
> [docs/refactor/CAPABILITY-LEDGER.md](refactor/CAPABILITY-LEDGER.md) for
> current PR 01–18 Actions evidence and Echo vs real-provider coverage.

This document is the contract for the screenshot acceptance lane of
`all-agents-in-dsh` on branch `refactor/aaid`. It replaces the v0.2.0
specification, which described the deleted browser half and the `data-aad-*`
DOM contract. The lane now proves the **new** client tree
(`src/client/index.tsx`, `src/client/surfaces/*`, `src/client/tools/*`) against
real Paseo agents, and it declares a capability a product gap instead of
asserting a hook the rewrite does not emit.

The oracle is GitHub Actions (`.github/workflows/acceptance.yml`). Nothing in
this lane is run locally: local screenshots or a local Playwright process are
not evidence. A capability is verified only by the PNG and the sidecar recorded
by the workflow's Chrome.

## 0. One-sentence conclusion and scope

The lane drives one DSH Session per capability through the AAID preset, sends a
prompt that a real Paseo agent (or the deterministic ACP echo fixture) can
complete, and judges the resulting pixels and DOM assertions. It proves the
native DSH conversation, the AAID composer agent/model and mode controls, the
Host-permission bridge through `ctx.userQuestions`, the native tool and todo
cards, usage, attachments, the agent's ACP command list, rewind on a provider
that declares it, settings, the phone-width layout, the standard-preset zero-interference page,
and the daemon-down error path. Three rows are declared product gaps because the
current rewrite has no surface (or no deterministic producer) for them; rewind
is an environment gap because no provider in this lane advertises it.

## 1. Verdict criteria

A run passes when **every required row** has:

1. a committed PNG at the expected path;
2. a `.meta/<row>.json` sidecar with `ok: true`; and
3. every assertion with `required !== false` satisfied.

`AAID_ACCEPTANCE_RESULT {json}` is printed once per phase and is the machine
verdict. It carries `verdict`, `required`, `missing`, `errors`, `skipped`,
`pending` and `safeUrl`. `captured` lists the rows that passed. The workflow
fails when `verdict !== "pass"`, when `missing` is non-empty, or when the
secret/file guards fail.

A missing P0 hook means **not verified**, even when the screenshot happens to
look right. The deterministic ACP echo fixture carries the required gate in this
lane: the CI gateway exposes no working Codex `responses` endpoint and no
Anthropic `/v1/messages` endpoint, so the vendor CLIs cannot be driven. Vendor
rows may still be captured as best-effort evidence; they are not required. A row listed under `capabilityStatus` as `product-gap` is captured
and reported under `pending`; it never satisfies a required row and never gates
the run. Removing a gap row without replacing its surface is a specification
change, not a test fix.

## 2. Capability inventory

The ids are both the file stem and the document anchor. `agent.*` rows are
scoped by `capabilityAgents` in `acceptance/matrix.json`; page rows are captured
once. Rows marked **required** gate the run on all required agents unless the
scope column says otherwise.

| Row | Scope | Proof in the new UI | Status |
|-----|-------|---------------------|--------|
| `agent.stream` | echo | A user row in `[data-chat-flow-kind="user"]`, the agent's exact marker in `[data-slot="conversation.chat.flow"]`, assistant text rendered, composer returns to idle | required |
| `agent.tools` | echo | Native card `[data-tool="<wire name>"]` with `data-state="ok"` after expanding the turn/step disclosures; the echo row's plan update is separately covered by the native todo dock. Paseo-only cards are recorded when observed, never fabricated | required |
| `agent.permission` | echo | The Host bridge routes the ACP permission into `ctx.userQuestions`; the native card `[data-question-key]` mounts, an option row `[data-option-row]` is chosen, and the request is submitted; the echo fixture also reports the denial in its reply | required |
| `agent.error` | echo | Phase B with the daemon stopped: the shipped turn-error row is rendered **or** the AAID badge carries `data-aaid-error` / `data-aaid-turn-state="failed"`; the composer remains usable | required |
| `agent.todos` | echo | Native checklist dock `[data-testid="todo-panel"]`; three `li[data-status]` rows; the second plan snapshot reads completed, pending, pending | required |
| `agent.usage` | echo | `[data-aaid-context-meter]` with `[data-aaid-context-bar]` carrying `aria-valuenow=12345` and `aria-valuemax=200000`, plus the formatted counts | required |
| `agent.rewind` | — | Declared environment gap: no provider reachable in this lane advertises rewind (the echo fixture does not; Claude Code cannot run without the gateway's missing `/v1/messages`). The menu is unit-covered but not proven here | product-gap |
| `agent.attachments` | echo | A real PNG is attached through the composer's file input; the agent reports `saw image image/png <bytes> bytes` and `attachments: 1 received` | required |
| `agent.agent-picker` | echo | Unstarted session (`data-aaid-started="false"`): `[data-aaid-composer-trigger]` opens the root menu (`模型`/`思考强度`/`智能体` rows); the agent section lists one `[data-aaid-provider-option]` per catalog agent, each with `[data-aaid-agent-icon]`; Claude renders `claudecode-color` + `source=bundled` + isolated `img[src^="data:image/svg+xml"]`, Codex likewise, Cursor monochrome when present | required |
| `agent.thinking-seat` | echo | Started session: root menu has **no** agent row; the thinking section (`[data-aaid-menu-section="thinking"]`) lists Default plus the model's `[data-aaid-thinking-option]` rows with the current checked | required |
| `agent.model-seat` | echo | Started session (`data-aaid-started="true"`): `[data-aaid-composer-controls]` carries `data-aaid-provider`, `data-aaid-model` and `data-aaid-thinking`; the root menu omits the agent section and zero `[data-aaid-provider-option]` rows render; the model section lists `[data-aaid-model-option]` rows with the current checked | required |
| `agent.mode-seat` | echo | `[data-aaid-mode-controls]` commits `data-aaid-mode="read-only"`; the next agent reply reports `mode: read-only` | required |
| `layout.narrow` | echo | At 390×844 the page has no horizontal scroll, the composer card fits, the composer trigger is a single 28px row with the agent name and thinking caption hidden and the model visible, the mode chip collapses to ≤96px and shares the row, the composer stays ≤125px tall, the header badge drops its word, the context reading stays ≤26px, send/mode stay reachable, and the locked menu (no agent section, zero provider rows) fits inside the viewport | required |
| `agent.interrupt` | echo | The Host patches `turnState: streaming` while the agent runs, so `[data-aaid-cancel]` mounts; clicking it calls `turn.cancel`, and the badge must leave the active state within the bound. A missing AAID control fails the row | required |
| `standard.isolation` | page | A fresh context on the shipped Standard preset: the home preset chip reads `标准模式`; no `[data-aaid-*]` control; `[data-slot="conversation.input.model"] button[aria-haspopup="menu"]` lists `[role="menuitemradio"]` rows with `[data-provider-id]`/`[data-model-id]` and none is `aaid`; `[data-slot="conversation.input.permission"] button` opens its option menu; `[data-trigger-menu]` lists DSH commands (a `[data-source="skill"]` group is recorded when the isolated profile installs skills, supplementary); zero `/api/aaid` requests | required |
| `settings.page` | page | `[data-aaid-settings-section]` inside the shipped settings dialog, `[data-aaid-open-settings]` opens `[data-aaid-settings-page]`, `[data-aaid-connection]`, and one `[data-aaid-provider]` row per required agent | required |
| `agent.queue` | echo | Declared gap: the queue dock exists, but the daemon reports no deterministic queued item for the ACP echo provider while a turn runs | product-gap |
| `agent.subagents` | echo | Declared gap: ACP has no deterministic child-spawned event, so the mirrored footer cannot be populated without model discretion | product-gap |
| `agent.commands` | echo | After a prompt containing “commands”, type `/`: DSH's own `[data-trigger-menu]` opens, the AAID group `[data-trigger-menu] [data-source="aaid"]` is visible, and `[role="option"]` rows include `review`, `test`, and `release-notes` | required |
| `dashboard.sidebar-agent` | page | The native sidebar with Workspace groups expanded: `[data-row-key^="workspace:"]` groups, at least two `[data-row-key^="session:"]` rows, and `[data-row-key^="session:"] [data-aaid-sidebar-agent]` marks the AAID row | required |

### 2.1 Phone-width proof

The `layout.narrow` row drives the echo Session at 390×844 after the turn
settles. On the captured run (acceptance 48756897550), the page scroll width
stayed at 390px, the composer card measured 351×98px inside the viewport, the
single composer trigger measured 96×28px with the agent name and thinking
caption hidden and only the ellipsised model visible, the mode chip measured
38px and shared the row, the composer stayed 98px tall, the header badge (bot
mark + state dot) measured 36px, the fork action measured 24px, and the
context reading measured 22px instead of a 44px card. The opened locked
menu — no agent section, zero provider rows — measured 208×68px and stayed
inside the viewport (`left=8`, `top=703`).

![AAID at 390×844](acceptance/images/layout.narrow--echo.png)

![AAID locked composer menu at 390×844](acceptance/images/layout.narrow-menu--echo.png)

The five `paseo_*` tool cards (`paseo_subagent`, `paseo_worktree_setup`,
`paseo_plan`, `paseo_mcp`, `paseo_tool`) are not asserted as required. Their
cards are real (`[data-aaid-tool-kind="<kind>"]`, `[data-aaid-tool-state]`), but
the echo fixture cannot force the Host to emit those wire names and a vendor
agent invokes them at model discretion. When observed, the sidecar lists them
under `tools.paseo`; they never satisfy a required row.

## 3. Evidence contract

Each row writes exactly one PNG and one sidecar under
`docs/acceptance/images/`:

```
docs/acceptance/images/agent.stream--echo.png
docs/acceptance/images/.meta/agent.stream--echo.json
```

The sidecar is the machine-readable half of the evidence. It carries the row
id, capability, agent/provider, file, `required`, `ok`, `skipped`, `error`, the
assertion list, the redacted URL, the DSH/Paseo/plugin versions, the gateway
base/model (no key), the viewport and the run identity. `ok` is true only when
every required assertion is true and the PNG existed at evaluation time.

`index.json` merges both phases and carries the final `verdict`, `missing`,
`pending`, `dismissed` overlays and sanitized console problems. The workflow
commits the images, the sidecars and `index.json` on the acceptance branch; the
dashboard consumes them from there.

An image without a sidecar is not evidence. A sidecar with `ok: false` fails its
required row even when the PNG is attached. URLs in artifact names and sidecars
are redacted with `token=***`; the launch token never enters a PNG name, a log,
or a committed file.

## 4. Selector contract

`scripts/e2e/selectors.mjs` is the only selector table. It grades hooks by
stability:

- **P0**: this plugin's own `data-aaid-*` hooks. Missing P0 = capability not
  verified.
- **P1**: DSH slot anchors (`[data-slot="…"]`) and stable DSH-owned structural
  attributes (`[data-row-key]`, `[data-tool]`, `[data-state]`,
  `[data-question-key]`, `[data-testid="todo-panel"]`, `[data-composer-card]`).
- **P2**: stable DSH chrome that is not a documented extension point (composer
  buttons, portaled menus, the file input).
- **P3**: localized labels and roles. Labels live in one table with zh/en
  variants so one edit fixes both directions.

P0 hooks in use (all emitted by the rewrite):

| Hook | Surface |
|------|---------|
| `[data-aaid-session-badge]`, `-turn-state`, `-error`, `-cancel` | `surfaces/session-badge.tsx` |
| `[data-aaid-composer-controls]`, `-provider`, `-model`, `-thinking`, `-started`, `-composer-trigger`, `-provider-option`, `-model-option`, `-thinking-option`, `-menu-section`, `-menu-back`, `-agent-icon`, `-agent-icon-source` | `surfaces/composer-controls.tsx`, `ui/agent-icon.tsx` |
| `[data-aaid-mode-controls]`, `-mode`, `-mode-option`, `-feature`, `-feature-option` | `surfaces/mode-controls.tsx` |
| `[data-aaid-context-meter]`, `-context-bar` | `surfaces/context-meter.tsx` |
| `[data-aaid-queue]`, `-queue-row`, `-queue-held` | `surfaces/queue-dock.tsx` |
| `[data-aaid-background]`, `-background-row` | `surfaces/background.tsx` |
| `[data-aaid-subagents]`, `-subagent-row` | the `sessionPanelActivities` registration in `client/index.tsx` |
| `[data-aaid-interaction-card]`, `-interaction-request` | `surfaces/interaction-card.tsx` (not registered today) |
| `[data-aaid-rewind]`, `[data-aaid-fork]` | `surfaces/rewind.tsx` |
| `[data-aaid-settings-section]`, `-page`, `-open-settings`, `-connection`, `-provider`, `-provider-count` | `surfaces/settings.tsx` |
| `[data-aaid-tool-kind]`, `-tool-state` | `tools/types.ts` (Paseo-only cards) |

Presentation-only attributes added for this lane are explicitly listed at their
surface: the composer/mode option wrappers, the badge `data-aaid-error`/cancel
hooks, and the settings open hook. They do not change behavior. The old
`data-aad-*` table is deliberately absent; a screenshot cannot pass through a
compatibility selector for the deleted client.

The page rows additionally use these DSH-owned selectors. They are constants in
`scripts/e2e/screenshots.mjs` (the page-row owner) and are written into each
sidecar so a failure names the exact selector:

| Row | Selector | Proof |
|-----|----------|-------|
| `standard.isolation` | `[data-slot="conversation.input.model"] button[aria-haspopup="menu"]`, then `[role="menuitemradio"] [data-provider-id]` / `[data-model-id]` | native model options exist and no provider is `aaid` |
| `standard.isolation` | `[data-slot="conversation.input.permission"] button` + visible `[role="menu"]` rows | native permission selector and options are intact |
| `standard.isolation` | `[data-composer-card] button[aria-haspopup="listbox"]`, `[data-trigger-menu]`, `[data-trigger-menu] [role="listbox"]`, `[data-source="skill"]` | native `/` menu lists DSH commands; skills are supplementary |
| `dashboard.sidebar-agent` | `[data-row-key^="workspace:"][role="treeitem"][aria-expanded]`, then `[data-row-key^="session:"]` and `[data-aaid-sidebar-agent]` | expanding folded Workspace groups makes the real Session rows visible, and the AAID row carries the marker |
| `agent.commands` | `[data-trigger-menu] [data-source="aaid"]` and `[data-trigger-menu] [role="option"]` | the AAID slash source renders the agent's ACP commands in the native input-trigger menu |

Two shipped surfaces are intentionally **not** assumed:

- `conversation.approval.card` is not registered by `src/client/index.tsx`.
  Permission questions arrive through `ctx.userQuestions`, so the lane answers
  the generic question flow (`[data-question-key]`, `[data-option-row]`,
  submit). A fallback `[data-aaid-interaction-card]` is recorded but not
  required.
- The native model picker no longer selects AAID models. There are no
  `aaid-<provider>` routes: `SILENT_PROVIDER` advertises the single silent
  `aaid/default` adapter, and the real picker is the AAID composer control.

## 5. `acceptance/matrix.json`

The matrix is the single source of truth for agents, prompts, scopes and
declared gaps. The driver never hardcodes a capability list.

| Key | Meaning |
|-----|---------|
| `agents[]` | Paseo provider id, label, and prompt fields: `promptStream`, `promptTools`, `permissionPrompt`, `interruptPrompt`, `errorPrompt`; echo-only `promptTodo`, `promptUsage`, `promptAttachments`, `promptModeCheck`, `promptModeReadback`, `promptQueue`, `promptQueueSecond`, `promptCommands`, and optional `permissionDeniedMarker` (echo) |
| `agentCapabilities[]` | All agent rows; `agent.error` is captured only in phase B |
| `pageCapabilities[]` | Page rows captured once |
| `capabilityAgents` | Narrows a row (the echo-only rows, rewind on claude) |
| `capabilityStatus` | `product-gap` rows and the one-line reason recorded in `pending` |
| `required.agents` | Agents that gate the run; a documented harness-only install may narrow this |
| `markers` | Exact reply strings the drivers wait for |
| `errorReadyPrompt` | Phase A's prompt to leave a bound Session for phase B |
| `timeoutsMs` | Per-capability timeout caps; `AAID_TURN_SETTLE_MS` caps settlement |

Agent prompts are ordinary user messages; they do not select a route or encode
old `aaid-*` model ids. `promptStream` is answered exactly, `promptTools` asks
for a shell command with an exact suffix, `permissionPrompt` asks for a write
outside the workspace, `promptCommands` contains “commands” so the fixture
advertises `review`, `test` and `release-notes`, and `errorPrompt` runs only
with the daemon down.

## 6. Harness flow

### 6.1 Setup and Host probe

The workflow installs DSH and the pinned Paseo CLI, installs the plugin, writes a
profile patch that enables only the matrix's agents (`enabledAgentsMode:
selected`), starts DSH on a loopback port, and probes the plugin's own Host
surface. The rewrite has no `/aaid/status` route: the Host transport is the
authenticated `/aaid` RPC channel plus the SSE route `/api/aaid/stream`. The probe
exchanges the launch token for the browser-session cookie and requires
`200 text/event-stream`; a missing registration is a 401/404. The driver then
waits for `[data-aaid-composer-controls]` to prove the catalog reached the
composer.

### 6.2 Phase A — live daemon

Phase A captures every row except `agent.error`, in matrix order:

1. `standard.isolation` in a fresh context on the shipped Standard preset.
2. `settings.page` in a fresh context.
3. One context per agent; each capability gets a fresh AAID Session (workspace,
   preset, blank conversation, provider bound through the composer control).
4. `dashboard.sidebar-agent`; the capture expands the folded Workspace groups
   before counting Session rows.
5. If `AAID_ERROR_PREP=1`, one prepared Session per required agent is left
   bound, and its sidebar row key is written to
   `docs/acceptance/images/.meta/error-sessions.json`.

The phase writes its own `AAID_ACCEPTANCE_RESULT` and `index.json`. A capability
failure does not stop later capabilities; it is recorded and the run continues.

### 6.3 Phase B — daemon down

The workflow stops the daemon and process tree, proves the stop, then reopens
the prepared rows by `data-row-key`. With the daemon unavailable, the next send
must surface an error: the native turn-error row or the AAID badge error. The
composer must still accept input. If phase A did not leave a handoff, phase B
records that as a failure rather than silently skipping `agent.error`.
`--only agent.error` is the only supported phase-B invocation; a daemon-up run
skips this row with `daemon-up`, which the workflow's guard accepts only for
that row.

### 6.4 Report-only mode

Workflow-dispatch input `screenshot_only: true` captures and uploads images
without failing the job on missing shots. It is for debugging the lane, not
acceptance; the sidecars still record `ok` and `missing` honestly.

## 7. Real agents and the fixture

The matrix runs three agents when their CLIs and credentials are present:

| Agent | Provider id | Role |
|-------|-------------|------|
| Codex | `codex` | real agent, tool/permission/stream/error |
| Claude Code | `claude` | real agent, tool/permission/stream/error, the only rewind proof |
| ACP echo | `echo` | deterministic fixture for the surfaces vendor agents cannot force |

The fixture at `test/fixtures/acp-echo/agent.mjs` speaks ACP over stdio. Its
triggers are measured behavior, not a second product API: `permission`/`write`
ask for a permission, `todo` emits two plan snapshots 2.5 s apart, `usage`
reports 12,345 of 200,000, `mode-switch` reports the current mode,
`commands` advertises `review`, `test` and `skill:release-notes`, `slow`
delays with `AAID_ECHO_SLOW_MS` (default 25 s), and an attached image is
reported as `saw image <mime> <bytes> bytes`. The echo row is the deterministic
proof for todos, usage, attachments, model/mode seats, the ACP command menu and
the queue attempt. Vendor rows prove the real path: a real ACP agent, a real
permission prompt, a real tool call.

A required agent missing from the catalog is a lane failure. The workflow does
not silently drop it: the setup guard and the per-row error name the provider.

## 8. Most fragile links

1. **The permission presentation.** The Host bridge answers through
   `ctx.userQuestions.ask`; the question composer renders a generic flow. If DSH
   changes `[data-question-key]`/`[data-option-row]`, the denial path breaks
   even though the bridge is correct. Keep the native question flow as the
   primary assertion; the AAID interaction card is a fallback, not a second
   implementation.
2. **The turn-state contract.** The Host broadcasts
   `session-patch { turnState: 'streaming' | 'idle' }` from `agent/status`, and
   the badge's `[data-aaid-cancel]` exists only while active. The interrupt row
   depends on that patch: if `agent/status` stops firing, the control never
   mounts and the row fails loudly. Settlement still prefers the shipped stop
   control because the host patch has no per-turn terminal frame, and a
   sub-second echo turn can finish between polls.
3. **Provider/catalog timing.** The composer control appears only after the
   catalog frame. A slow daemon loses the per-capability timeout; the sidecar
   names the missing P0 hook, and the workflow uploads DSH logs.
4. **Vendor model behavior.** A real agent may ignore a prompt or choose a
   different tool. The assertions name the exact tool/marker; a failure is a
   real-agent regression, not a selector fallback.
5. **Selector drift.** P1/P2 hooks belong to DSH, not this plugin. A DSH upgrade
   that renames a slot is a deliberate maintenance event: update
   `selectors.mjs`, read the new source, and rerun the lane; do not weaken the
   P0 requirement.

## 9. Reproducing it

```bash
# Full acceptance (both phases): GitHub Actions only.
gh workflow run acceptance.yml --ref refactor/aaid

# Narrow to one agent for debugging (still CI; the matrix decides the rows).
gh workflow run acceptance.yml --ref refactor/aaid -f agents=echo

# Report-only capture while editing the lane.
gh workflow run acceptance.yml --ref refactor/aaid -f screenshot_only=true

# Inspect a run.
gh run view <run-id> --log
```

Inputs: `agents` (comma list, empty = matrix), `screenshot_only` (boolean),
`dsh_version` (optional pin). Secrets: `AAID_LLM_API_KEY`, `AAID_GATEWAY_BASE`,
`AAID_GATEWAY_MODEL`, `AAID_DSH_VERSION`, `AAID_PASEO_VERSION`, and the optional
vendor CLI install switches. The gateway key is masked and never written to a
sidecar or a file name.

Artifacts: `docs/acceptance/images/` (PNGs, `.meta/*.json`, `index.json`) is
committed back on the acceptance branch by the workflow; the run also uploads
the same directory plus `dsh.log` and the sanitized Host probe headers. The
`acceptance` branch is the built review surface; a PNG is only final after the
workflow commits it.

## 10. What this lane deliberately does not claim

- It does not claim the deleted v1 client works, and it does not keep a
  compatibility selector for it.
- It does not claim the five `paseo_*` cards appear deterministically.
- It does not claim rewind is exercised: no provider in this lane advertises it, so the row is a declared gap.
- It does not claim queue/subagents/sidebar-agent are done: those three
  product gaps, plus the rewind environment gap, are the four declared gaps
  above. `agent.commands` is no longer a gap: it is proven through the native
  `/` menu's `aaid` group.
- It does not claim a vendor agent runs unless its CLI and credentials are
  installed; the setup guard fails loudly instead of skipping.
- It does not run on a developer machine. CI is the oracle, and a local
  screenshot is not acceptance evidence.
