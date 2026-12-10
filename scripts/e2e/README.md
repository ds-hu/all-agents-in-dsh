# Acceptance driver (`scripts/e2e`)

This directory owns the **evidence** for the rewritten `all-agents-in-dsh`
(branch `refactor/aaid`): real Codex / Claude Code / fixture ACP agents driven
through a real Paseo daemon into the new DSH Web UI, one screenshot per
capability. It is not a unit test suite; a capability is verified only when its
PNG exists **and** its sidecar records every required assertion as passing.

```
scripts/
  e2e/
    selectors.mjs      # the one selector table (P0/P1/P2/P3)
    overlays.mjs       # blocking-overlay probe + dismissal (headless modals included)
    screenshots.mjs    # the driver: drives the UI, captures PNG + meta + index
    README.md          # this file
acceptance/
  matrix.json          # agents, capabilities, scopes, gap declarations, prompts, viewport
docs/
  ACCEPTANCE.md        # the specification this driver implements
```

Nothing here runs in the normal `ci.yml`: the lane needs real vendor CLIs, a
gateway key and a GitHub Actions runner. Do not run it locally.

## 1. What the lane captures

The matrix has two kinds of rows:

- `agentCapabilities[]` run once per agent in `capabilityAgents` (or every agent
  when the row is not scoped). Each rows gets its **own fresh AAID Session**:
  workspace → AAID preset → blank conversation → provider bound through the AAID
  composer control → one prompt → capture. A failure cannot poison the next row.
- `pageCapabilities[]` run once in a fresh context: `settings.page` before the
  agent loop, `dashboard.sidebar-agent` after it.

Rows declared `product-gap` in `capabilityStatus` are still captured. They are
reported under `pending` and never gate. Current gaps: `agent.queue`,
`agent.subagents`, `agent.commands`, `dashboard.sidebar-agent`. The one-line reason in the matrix is copied into the
sidecar and the index.

### How the driver decides a row passed

1. `runEntry` executes one capture function; thrown errors become `error` and a
   failure screenshot, never an exception that aborts the run.
2. `required` assertions (`required !== false`) must all be true. An assertion
   that is duplicated/fallback evidence is marked `required: false`.
3. The PNG must exist at evaluation time. A missing PNG is `:no-png` in
   `missing`.
4. `evaluate` checks every required pair (`agent × scoped capability`) against
   the entries, not just the rows that happened to run.
5. `index.json` merges phase A and phase B and re-derives `missing` so a later
   success clears an earlier stale entry.

`AAID_ACCEPTANCE_RESULT {json}` is printed once per phase:
`verdict`, `required`, `requiredCount`, `captured`, `capturedCount`, `missing`,
`errors`, `skipped`, `pending`, `safeUrl`, `dismissed`.

### Skips and product gaps

A `SkippedCapability` records a skip with a reason. A skip on a required row is
still `missing`; it is only tolerated by the workflow when a declared exemption
applies. Product-gap rows are exempt by declaration, not by a skip. The phase-B
driver skips `agent.error` when the daemon is up (`daemon-up`); the workflow's
guard accepts only that row and only in that phase.

## 2. Matrix schema (`acceptance/matrix.json`)

| Key | Meaning |
|-----|---------|
| `version` | Schema version (currently 2) |
| `agents[]` | `{ id, provider, label, planTool, planToolNote, promptStream, promptTools, permissionPrompt, interruptPrompt, errorPrompt }`; echo-only: `promptTodo`, `promptUsage`, `promptAttachments`, `promptModeCheck`, `promptModeReadback`, `promptQueue`, `promptQueueSecond` |
| `agentCapabilities[]` | Every agent row; `agent.error` is phase B only |
| `pageCapabilities[]` | Page rows, captured once |
| `capabilityAgents` | Narrows a row; absent = all agents |
| `capabilityStatus` | `{ "<capability>": { status: "product-gap", note } }` |
| `required.agents[]` | Agents that gate the run |
| `markers` | `stream`, `tools`, `permissionDenied`, `queued` |
| `permissionDeniedMarker` | optional per-agent exact denial receipt (echo only; vendor agents surface the denial through the native card) |
| `errorReadyPrompt` | Phase A's prompt to leave a bound Session for phase B |
| `viewport`, `pageViewport` | Capability vs page-level screenshot size |
| `timeoutsMs` | `appReady`, `badge`, `reply`, `tools`, `permission`, `interruptStart`, `error`, `domQuiet`, `screenshot` |

There are no `aaid-<provider>` model routes and no route-selection prompts. The
only model route is the silent `aaid/default` adapter; the real picker is the
AAID composer control (`[data-aaid-composer-controls]`).

## 3. Local reproduction (for driver development only)

Local execution is **not acceptance evidence**. CI is the oracle. The commands
below are the shape of the workflow, useful when editing selectors; never commit
images produced by them.

```bash
# 1. Isolated homes/workspace; writes provider config from the environment.
node scripts/ci/prepare-home.mjs

# 2. Install the built plugin and activate the AAID preset in the profile.
#    The workflow does this with `dsh plugin add` plus the config patch.

# 3. Start the daemon and DSH web; read the printed URL and keep the token private.
dsh web

# 4. Phase A.
node scripts/e2e/screenshots.mjs \
  --url "http://127.0.0.1:<port>/?token=<token>" \
  --matrix acceptance/matrix.json \
  --out docs/acceptance/images \
  --only agent.stream,agent.tools,agent.permission,agent.todos,agent.usage,agent.attachments,agent.model-seat,agent.mode-seat,agent.rewind,settings.page,dashboard.sidebar-agent

# 5. Phase B: stop the daemon, then run the same command with
#    --only agent.error. Phase A must have run with AAID_ERROR_PREP=1.

# 6. Inspect index.json and the sidecars.
```

Useful environment: `AAID_WORKSPACE` (scratch workspace),
`AAID_TURN_SETTLE_MS`, `AAID_DSH_VERSION`, `AAID_PASEO_VERSION`,
`AAID_GATEWAY_BASE`, `AAID_GATEWAY_MODEL`. The gateway key is masked by the
workflow and is never written to a sidecar or a file name.

`overlays.mjs` is a DSH-generic probe. It intentionally has no `data-aad-*`
references and did not change in the rewrite: blocking overlays are a DSH chrome
concern, not an AAID surface.

## 4. Outputs

```
docs/acceptance/images/
  agent.stream--echo.png
  agent.tools--claude.png
  settings.page--all.png
  .meta/agent.stream--echo.json
  .meta/error-sessions.json
  index.json
```

The sidecar carries the row id, capability, agent/provider, file, `required`,
`ok`, `skipped`, `error`, `assertions`, sanitized URL, DSH/Paseo/plugin
versions, gateway base/model, viewport, run identity, and capability-specific
facts (`turn`, `tools`, `usage`, `attachment`, `mode`, `queue`, `productGap`).
`index.json` is cumulative and is the dashboard's entry point.

Phase A writes `.meta/error-sessions.json`:
`{ "<agent id>": { "rowKey": "session:<id>", "sessionId": "<id>", "readyState": "..." } }`.
Phase B reopens those rows after the daemon is stopped. This is the cross-phase
contract; a missing handoff is a failure, not a skip.

## 5. Selectors

`selectors.mjs` is the only place a selector is written. It exports:

- `P0` — this plugin's `data-aaid-*` hooks. **Missing P0 = not verified.**
- `P1` — DSH slot anchors and stable DSH structural hooks (`data-slot`,
  `data-tool`, `data-question-key`, `[data-testid="todo-panel"]`,
  `[data-composer-card]`, `data-row-key`).
- `P2` — stable DSH chrome (composer buttons, menus, file input).
- `P3` — localized labels (`LABELS`/`TEXT`), with zh/en variants.
- `NOTES` — facts the driver relies on (Host surface, silent model route,
  approval bridge, workspace popover, composer typing, turn state, interrupt,
  todo, usage, attachments, queue, subagents, commands, rewind, sidebar, error).

Presentation-only hooks added for this lane: `data-aaid-composer-controls`
(+ provider/model + option wrappers), `data-aaid-mode-controls` (+ mode/feature
wrappers), `data-aaid-error`, `data-aaid-cancel`, `data-aaid-open-settings`.
They are attributes, not behavior.

Interaction recipes:

- **Permission**: the Host bridge asks through `ctx.userQuestions`; the shipped
  composer renders the generic question flow. Click the option row with the
  reject label, then the submit button. The AAID interaction card is not
  registered by `index.tsx`, so it is a fallback assertion only.
- **Preset**: `[data-slot="conversation.hero.agentPreset"]` → menu item
  `AAID 模式`; the chip text must settle before proceeding.
- **Workspace**: the chooser is a popover (add-workspace row), and the directory
  dialog uses Edit path + Open. The chosen chip must match the run workspace.
- **Composer**: `[data-composer-card]` → `[contenteditable="true"]`. Type with
  real key events; Lexical ignores direct DOM value writes. Submit via the
  localized Send control, with Enter as a fallback.
- **Settlement**: the Host patches `turnState: streaming|idle` from
  `agent/status`; `agent.interrupt` clicks `[data-aaid-cancel]` and waits for the
  badge to leave the active state. Other rows settle on the shipped composer
  Stop control disappearing, with a quiet-DOM grace for sub-second turns.
- **Tools**: expand `button[data-turn-process]` / `button[data-process-activity]`
  first; native cards carry `[data-tool="<wire name>"][data-state="ok"]`.
  `todo_write` is the wire name for the native plan snapshot.
- **Rewind**: only Claude Code declares rewind; the menu hangs off
  `[data-aaid-rewind]` at a completed-turn boundary.

## 6. Failure modes

| Symptom | Meaning |
|---------|---------|
| `the AAID composer control did not render` | the catalog or the AAID slot registration is missing; check `dsh.log` and the Host probe |
| `the composer draft could not be cleared` | focus/Lexical issue; inspect the PNG and editor DOM, do not paste `innerHTML` |
| `the prompt never appeared` | the send control was disabled or the turn failed before the user row; check the agent CLI |
| `no native question card` | the permission bridge routed elsewhere; check `ctx.userQuestions` and the agent's permission mode |
| `no native tool card` | the agent did not call a tool, or the turn/step disclosures were not expanded |
| `missing P0` | a plugin hook regressed; fix the surface or update the specification, never add a fallback selector |
| `pending` rows | declared product gaps; they are expected and do not fail the run |
| daemon-down row passes with only a native error | the badge error path is supplementary; the shipped turn error is sufficient evidence that the error surfaced |
