# Acceptance driver (`scripts/e2e`)

This directory owns the **evidence** for `all-agents-in-dsh` v0.1.0: real Codex /
Claude Code / fixture ACP agents driven through a real Paseo daemon into a real
DSH Web UI, with one screenshot per capability. It is not a unit test suite; a
capability is "verified" only when its PNG exists **and** its metadata records every
fatal assertion as passing.

```
scripts/
  ci/prepare-home.mjs      # idempotent CI homes + Paseo provider config
  e2e/
    selectors.mjs          # the one selector table (P0/P1/P2/P3)
    overlays.mjs           # blocking-overlay probe + dismissal (headless modals included)
    screenshots.mjs        # the driver: drives the UI, captures PNG + meta + index
    README.md              # this file
acceptance/
  matrix.json              # agents, capabilities, required set, prompts, viewport
```

Nothing here runs in the normal `ci.yml`: the lane needs real vendor CLIs, a real
gateway key and a GitHub Actions runner (`docs/ACCEPTANCE.md` §1).

---

## 1. What the lane captures

24 files, 23 required, 1 optional. Page-level shots use `--all` except the two
that need a concrete bound agent (they use the matrix's `witnessAgent`, `codex`)
and are filed as `--codex`; `composer.inherit-agent` also needs a concrete agent
but is filed as `--all` because it runs outside the agent loops.

Every agent capability runs in its **own fresh session** (blank session → preset →
route/model → only that capability's prompt → abandon it). Sessions are never
reused across capabilities: a prompt sent while the composer still pointed at
another route could stay queued, and the external agent would later receive a
batch, making a turn ask for an earlier capability's permission. One failure can
therefore not poison the next capability, and each PNG documents one capability in
a clean conversation. The two witness page shots also get their own session;
`composer.inherit-agent` runs in its own browser context and needs two blank
sessions (one teaches the pair, the second must inherit it);
`dashboard.sidebar-agent` is the deliberate exception (it needs several sessions),
and `agent.error` already ran one session per agent. Immediately before every
prompt the driver asserts the visible composer's three chips (workspace, preset,
model) and, once the Host has projected one, the session header's
`[data-aad-badge][data-aad-agent]` — the chip names a model, never the agent — and
submits through the composer's own send control, so a fresh session that quietly
reset its model fails by name instead of losing the prompt.

| Capability | File | Required | What it proves |
| --- | --- | --- | --- |
| `agent.select` | `agent.select--<agent>.png` | yes (×3) | in its own session: one short turn (the header badge only exists after a first step), then the native composer picker offers this agent's route (`aaid-<provider>`) and the chosen model row is `aria-checked`; the header badge names the same agent+model |
| `agent.stream` | `agent.stream--<agent>.png` | yes (×3) | in its own session: one external turn: user row → streamed assistant text containing the matrix marker → badge `running` → `idle` |
| `agent.tools` | `agent.tools--<agent>.png` | yes (×3) | the external tool plane: at least one completed tool card (`data-aad-tool` + `data-aad-tool-status=completed`), plus the plan row (`[data-aad-plan]` = `[data-kind="aaid-plan"]`) only when the matrix gives the agent a `planTool` — codex 0.174 has none, so its row is recorded as `meta.plan: "not offered by codex"` instead of required (claude and codex expose no reachable plan tool through this integration — measured, see the matrix `planToolNote` — so their rows are recorded as `not offered`; only echo's `plan` is required). A missing plan row is reported with the cause it can prove: a vendor whose plan is a real tool call but shows no plan-like `data-aad-tool` row fails with **`the agent never produced a plan (tool rows: …; flow text head: …)`**, while a plan row that is missing although the call arrived (or, for the echo fixture, although the fixture emits a `plan` update for any prompt containing `plan`) fails on the selector with both plan selectors, the chat-row count, a shell-row marker, every rendered tool row and the flow text head — so "the agent never called it", "the Host published no row" and "the row did not render" are distinguishable. `meta.plan` is `asserted`, `missing`, or `not offered by <agent>`. After the turn settles the driver **expands every folded finished-Turn disclosure** (`button[data-turn-process][aria-expanded="false"]:not([disabled])`, the native `TurnProcessNodeView` control; nested collapsed step groups too), re-checks that the plan/tool rows are visible, and only then reads them and takes the screenshot — DSH folds a completed turn's process rows into `已完成，用时 …` and the rows stay in the DOM with no client rects, so an unexpanded read calls a published row "missing". The expansion evidence is `meta.collapse {collapsedHeadersFound, expanded, rowsVisibleAfterExpand, stepGroupsExpanded, failed, rowsVisible, turnProcess[]}`; each `turnProcess` entry carries the header's own `data-turn-process-tool-calls` (the harness's tool-call count for that turn), so a missing card with `tool-calls=1` is a render problem and `tool-calls=0` is a recording problem. A header that stays `aria-expanded="false"` while the row appears is not a failure (the row is what counts); a row that never appears is named by its own assertion and by `meta.collapse.stepGroups[*].attempts`. The unfold is **evidence-only** (`assert.collapse` has `required: false`): the row assertions decide, and a row that stays invisible fails with its own message plus `collapse.failed` (each row records the attempts in `meta.collapse.stepGroups`, including which attempt worked: `header`, `scroll`, `header-second`, `chevron`, `keyboard`). Row visibility is re-checked after every click, so a swallowed click that still reveals the row is success even when `aria-expanded` did not flip; the group header is only clicked while it reports `aria-expanded="false"` (clicking an open group would fold it again). Codex runs `workspace-write`, so `uname` needs no escalation and this shot should not contain a card; if an agent still raises one, the driver answers it with Allow (preferring a one-shot grant) and records `meta.approvals: 1` — the answer is a safety net, not the expected path. Every rendered tool row is recorded as `meta.tools` (`{tool, status, title}`) |
| `agent.permission` | `agent.permission--<agent>.png` | yes (×3) | a **pending** decision card is captured, then denied: the driver clicks a real refusal option (never only Skip) and keeps denying **every** card the turn raises after it, because codex re-asks after a denial (the run that exposed this showed three `permission_requested`/`permission_resolved` cycles in one turn). Cards are told apart by their own key (`data-question-key` / `data-approval-key`), so the next re-ask is answered instead of mistaken for an unclosed answer; a card that keeps its key after the answer is retried after 2 s. The loop is bounded to `6` cards / `60 s` and succeeds only when the **last** denial leaves no card open and the badge is `idle` for a 3 s quiet window (the gap between re-asks must not pass for the end of the turn). Each answer is recorded in `meta.denials: [{option, atMs, answeredInstant, cardVisibleMs, left, surface, options}]`; `meta.denial` keeps `{clicked, cardGone, settleMs}` plus `count`/`exhausted`/`status`/`lastCard`, so a card that did not leave is named with its visible time. After the turn settles the driver also **expands the folded turn** (same native `data-turn-process` recipe; the pending-card screenshot above stays the image because expansion is only possible after the decision and that pending state is this capability's proof) and measures what DSH rendered for the denied call: `meta.denial.toolRows[]` (`{tool, status, title}`), `toolStatuses` (every raw `data-aad-tool-status` value present), `toolRowCount`, `failedToolRow`, `failedToolVisible`, `turnProcessToolCalls`, plus `meta.collapse`. The failure then says whether no `[data-aad-tool]` row exists at all, whether rows exist but none is `failed` (e.g. the denied call rendered `completed`), or whether a `failed` row is present but still not visible. The unfold is evidence-only here too (`assert.collapse` required:false); the `assert.approval-resolved.tool` row assertion carries the failure and appends `collapse.failed`. From the moment the pending card appears the driver also samples every `[data-aad-tool]` row every ~250 ms (through the denial loop and 10 s after the last denial) into `meta.denial.toolTimeline`: `{atMs, vsLastDenialMs, callId, rowKey, status, kind, title}` transitions, with `callId` from the DSH wrapper's `data-chat-call-id` and the card's own `data-*` attributes as fallback; `lastDenialAtMs` and `toolTimelineTailMs` frame the window, so "was the denied call ever `running`/`failed`, and when did it become `completed`?" is answerable from the artifact. The `data-turn-process-tool-calls` count is recorded in `meta.denial.turnProcessToolCalls`. For echo the required rows are `permission: denied` **and** a `failed` tool card (its fixture answers a denial with `tool_call_update status=failed`), plus card gone and turn idle; for the vendor CLIs those two are evidence only. Codex runs `workspace-write` + `on-request` (a read-only sandbox cannot even run `uname` in this runner, and a plain in-workspace write is refused without asking) and its prompt asks for a write *outside* the workspace, which is what codex escalates; Claude Code's default permission mode already asks |
| `agent.interrupt` | `agent.interrupt--<agent>.png` | yes (×3) | a long answer is stopped mid-stream: the driver first asserts the composer is idle (badge not `running`, no stop control, no question card; otherwise `abandonTurn` runs first), waits for the prompt's own user row, waits (≤45 s) for the streamed surface to show a non-empty delta, then clicks stop. Retention is **surface-agnostic** because codex streams reasoning first and keeps it as a collapsed `已完成分析` disclosure: before and after the stop the driver measures only the stopped turn's surfaces — every assistant **text** row (`[data-chat-flow-kind="assistant-step"]`, text excluding nested reasoning) and **reasoning** disclosure (`[data-variant="think"]`, `ReasoningRow.tsx:93-100`, its collapsed summary or expanded body, excluding the always-present localized `message.think` title, so only kept reasoning counts) that follows the last visible user row, so an earlier answer cannot satisfy the check. The capability passes when text+reasoning after the stop is > 0, the stopped marker (`已停止`/`Stopped`) is present, and the badge is `idle`. `meta.interrupt` records `{rowsBeforeStop, rowsAfterStop, textBeforeStop, textAfterStop, reasoningBeforeStop, reasoningAfterStop, emptyRowsAfterStop, stoppedMarker, surfaces: ["text","reasoning"]}`, and the `partial text retained` value carries the same numbers, e.g. `≥1 char on text or reasoning; before=text 0 / reasoning 6, after=text 0 / reasoning 6, stopped marker=present`. A one-block fixture may settle `[data-streaming]` before the first poll: streamed text plus a still-`running` badge is accepted as the stream, with `meta.interrupt.signal = "assistant-text+badge-running"` (the normal path records `data-streaming`). Every failure names whether the prompt row appeared, so "send did not land" and "agent never streamed" are distinguishable |
| `agent.error` | `agent.error--<agent>.png` | yes (×3) | daemon unreachable → plugin notice `[data-aad-notice][data-aad-notice-level="error"]` + badge `error`; native turn-error row supplementary; composer still usable |
| `settings.enable-agent` | `settings.enable-agent--all.png` | yes | the bundle's own `plugins.bundle.config` page inside DSH's Plugins panel: `[data-aad-settings]`, `[data-aad-connection]`, per-agent rows/toggles |
| `session.header-agent` | `session.header-agent--codex.png` | yes | in its own session: one short turn for the binding, then the header badge (inside `conversation.session.header`) names the driving agent and model |
| `composer.agent-model` | `composer.agent-model--codex.png` | yes | in its own prepared blank session: the expanded native model picker groups this agent's models under `aaid-<provider>` and marks the selected row |
| `composer.inherit-agent` | `composer.inherit-agent--all.png` | yes | "same agent and model as last time", in one capability: the driver clears `localStorage['all-agents-in-dsh:last-selection']`, prepares a first (codex) session by hand, sends `matrix.inheritPrompt` and settles it; a second blank session is created with **only** the preset staged, and within 15 s its composer chip must name the first session's model with no picker interaction. The slot must then hold `{provider: "aaid-codex", model: "<model id>"}`, the second session must still be blank (nothing is sent), and the model picker — opened only after that check — must still list every enabled `aaid-*` route and mark the inherited `aaid-codex/<model id>` row checked (inheritance is a default, not a lock, and the chip label alone cannot tell the AAID route from a shell model of the same name). `meta.inherit` records the stored pair, both sessions' chips and the header evidence; before the first step the header badge does not exist, so `headerAgent` is `null` and the assertion says so |
| `dashboard.sidebar-agent` | `dashboard.sidebar-agent--all.png` | yes | session rows carry the agent mark (`sidebar.session.row.leading`) for ≥2 distinct agents; the capability creates those agent sessions itself (the mark only exists after a session actually opened an agent) |
| `install.card` | `install.card--all.png` | no | the installed bundle card is present in the Plugins list |

`agent.permission--echo` is required. The fixture asks for permission when the
prompt contains `write` (matrix: `write notes.txt please`); the pending card comes
from DSH's decision surface, and the driver denies it (never allows) so CI never
writes with granted permission.

### How the driver decides a capability passed

* A turn is settled by **the plugin's own badge** (`[data-aad-badge]`
  `data-aad-status`: `running` → `idle`), not by "some text appeared". The marker
  string from `matrix.markers` must be present in the flow.
* Permission captures the card **before** answering; a screenshot alone is not
  proof that the card resolves, so the driver denies every pending card (a vendor
  may re-ask) and `assert.approval-resolved` requires that after the **last**
  denial no card is open and the badge is `idle` for a quiet window. The denial
  count is part of the assertion value; a card that stays open is named by its
  option labels and visible time.
* The two decision cards have opposite policies on purpose: `agent.tools` answers
  its card with the allow option (a sandboxed agent asking to run a command is the
  bridge working, and the tool card is the proof), while `agent.permission` never
  allows — it denies so CI never writes with a granted permission. See §4c.
* A finished turn is **folded by DSH** into a native disclosure
  (`button[data-turn-process]`): its process rows are in the DOM but have no client
  rects, so they read as invisible and the image shows only `已完成，用时 …`. The
  driver opens the closed-Turn disclosure, then only for a still-invisible required
  row tries its step-group header (`button[data-process-activity]`), a scroll,
  the same header a second time, the shipped `[data-step-process-chevron]`, and
  finally Enter on the focused header (recorded as `worked: keyboard`, which also
  reports a pointer-blocked header), re-checking the **row** after every attempt.
  This unfold is evidence-only (`meta.collapse`, `assert.collapse` required:false);
  the row assertion decides. If a header never flips `aria-expanded` while the row
  is revealed anyway, that counts as success.
* `agent.error` runs only while the daemon is unreachable. Its primary evidence is
  the plugin notice; `[data-aad-badge][data-aad-status="error"]` must agree and the
  native turn-error row is recorded as `required:false` supplementary evidence.
* Inheritance is proven from three surfaces that must agree: the persisted
  `{provider, model}` pair, the second session's model chip polled **before** the
  picker is touched, and the picker's checked `aaid-<kind>/<model id>` row read
  afterwards. The second session is asserted blank, so the image documents the
  inherited selection and never a second turn.
* Every capability is its own try/catch. A failure still writes a picture of the
  failure scene plus a meta file with `error`, so one broken capability cannot hide
  the other eight.

### Skips and exemptions

Two entries may be *skipped* without failing the lane, and both remain visible in
`index.json`:

* `agent.error` while the daemon is reachable (`reason: daemon-up`): the main
  invocation deliberately does not kill the daemon; the daemon-down invocation
  captures it. If `agent.error` is selected explicitly with `--only agent.error`
  and the daemon is still up, that is a **failure**, not a skip.
* `agent.permission` for a matrix agent that declares `permissionRequest: false`
  (none today): a provider that cannot ask cannot be photographed asking. This
  exemption exists so a future agent without a permission prompt does not make the
  lane meaningless; it is reported in the meta, never silently dropped.

Everything else: a required entry that is missing or has `ok: false` fails the run.

---

## 2. Matrix schema (`acceptance/matrix.json`)

```jsonc
{
  "version": 1,
  "plugin": "all-agents-in-dsh",
  "witnessAgent": "codex",            // which agent carries the two bound page shots
  "agents": [
    {
      "id": "codex",                  // matrix id; also used in file names
      "provider": "codex",            // Paseo provider id — NEVER prefixed with aaid-
      "label": "Codex (AAID)",
      "planTool": null,               // what the prompt asks for; `null` = the agent offers no plan tool (codex 0.174 here), so the plan row is recorded, not required
      "promptStream": "Reply with exactly: AAID_STREAM_OK. …",
      "promptTools": "Run `uname -s` … record a plan … reply AAID_TOOL_OK.",
      "permissionPrompt": "Create the file notes.txt with one line.", // echo: "write notes.txt please"
      "interruptPrompt": "Count from 1 to 500, one number per line, slowly.",
      "errorPrompt": "Reply with exactly: AAID_ERROR_OK.",
      "recoveryPrompt": "Reply with exactly: AAID_RECOVERY_OK."
    }
  ],
  "agentCapabilities": ["agent.select", "…", "agent.error"],
  "pageCapabilities": ["settings.enable-agent", "…", "install.card"],
  "required": {
    "agents": ["codex", "claude", "echo"],
    "pageCapabilities": ["settings.enable-agent", "session.header-agent",
                         "composer.agent-model", "dashboard.sidebar-agent"]
  },
  "markers": { "stream": "AAID_STREAM_OK", "tools": "AAID_TOOL_OK",
               "recovery": "AAID_RECOVERY_OK", "permissionDenied": "permission: denied" },
  "staleAfterDays": 30,
  "viewport":     { "width": 1440, "height": 900,  "deviceScaleFactor": 2 },
  "pageViewport": { "width": 1440, "height": 1200, "deviceScaleFactor": 2 },
  "timeoutsMs": { "appReady": 60000, "badge": 30000, "reply": 240000, "tools": 300000,
                  "permission": 180000, "interruptStart": 120000, "error": 90000,
                  "recovery": 240000, "domQuiet": 400, "screenshot": 20000 }
}
```

Rules the loader enforces:

* `agents[].provider` must be the **unprefixed** Paseo provider id. The Host
  compares `kind === entry.provider` (`src/host/catalog.ts`) and derives the DSH
  route with `providerRouteFor(kind) = "aaid-" + kind` (`src/shared/ids.ts`), so a
  prefixed id would produce the impossible route `aaid-aaid-codex`.
* All six `*Prompt` fields are required; a typo cannot fall back to another
  agent's prompt.
* `required.agents` / `required.pageCapabilities` must be subsets of `agents` /
  `pageCapabilities`; unknown capability ids are rejected.
* The required set is `|agents| × |agentCapabilities| + |required.pageCapabilities|`
  = `3 × 6 + 4 = 22`; `install.card` is intentionally optional.

---

## 3. Local reproduction

Prerequisites (versions matching `.github/workflows/acceptance.yml`):

* Node 22, **Playwright** installed (`npm i -D playwright && npx playwright install chromium`);
  the driver imports `playwright` at run time and fails with a clear message if absent.
* `@deepseek-ai/dsh` (0.2.2-rc.5), `@getpaseo/cli` (0.20.2), plus the vendor CLIs
  (`@openai/codex`, `@anthropic-ai/claude-code`) on `PATH`.
* An LLM gateway key + base URL + model id (`AAID_LLM_API_KEY`,
  `AAID_GATEWAY_BASE`, `AAID_GATEWAY_MODEL`).

```bash
# 1. Isolated homes, provider config and workspace (idempotent; safe to re-run)
node scripts/ci/prepare-home.mjs \
  --paseo-home  "$PWD/.tmp/aaid/paseo" \
  --dsh-home    "$PWD/.tmp/aaid/dsh" \
  --workspace   "$PWD/.tmp/aaid/workspace" \
  --agents codex,claude,echo \
  --fixture test/fixtures/acp-echo/agent.mjs \
  --gateway "$AAID_GATEWAY_BASE" \
  --model   "$AAID_GATEWAY_MODEL"
#      (it reads AAID_LLM_API_KEY from the environment; the summary never prints it)

# 2. Install the built plugin into the profile and enable the AAID preset
#    (see the workflow's "activate" steps: build → `dsh plugin add`/bundle install
#    → config patch with enabledAgents + showNotices + connectOnStart).

# 3. Start the daemon and the web server
paseo daemon start --home "$PASEO_HOME" --timeout 180
dsh --profile web --no-open --host 127.0.0.1 --port 0
#    read the printed `dsh web: http://127.0.0.1:<port>/?token=<token>` line; the
#    token is a credential — mask it before pasting logs anywhere.

# 4. Phase A — everything except the daemon-down state
node scripts/e2e/screenshots.mjs \
  --url "$DSH_URL" --out docs/acceptance/images --matrix acceptance/matrix.json \
  --only agent.select,agent.stream,agent.tools,agent.permission,agent.interrupt,\
settings.enable-agent,session.header-agent,composer.agent-model,dashboard.sidebar-agent,install.card

# 5. Phase B — kill the daemon, then capture the error state
paseo daemon stop --force --home "$PASEO_HOME"
node scripts/e2e/screenshots.mjs \
  --url "$DSH_URL" --out docs/acceptance/images --matrix acceptance/matrix.json \
  --only agent.error

# 6. Restart the daemon for the rest of the workflow
paseo daemon start --home "$PASEO_HOME" --timeout 180
```

Useful flags: `--agents codex,echo` filters agents, `--keep-open` leaves the
browser open for debugging (never in CI), `--out` defaults to nothing (required).

Environment read by the driver (all optional):

| Variable | Purpose |
| --- | --- |
| `AAID_WORKSPACE` | workspace the agents write in (default `dist-acceptance-workspace`) |
| `AAID_GATEWAY_MODEL` | preferred model row in the picker |
| `AAID_TURN_SETTLE_MS` | hard bound on one turn's settle wait (default `90000`); a turn that misses it is stopped and fails that capability only |
| `AAID_ROUTE_WAIT_MS` | how long one agent's provider route may take to publish models before a menu is opened (default `180000`); the driver polls `/aaid/status` itself |
| `GITHUB_RUN_ID` / `GITHUB_RUN_ATTEMPT` / `GITHUB_SHA` / `GITHUB_WORKFLOW` | meta provenance |
| `AAID_DSH_VERSION` / `AAID_PASEO_VERSION` / `AAID_PLUGIN_VERSION` / `AAID_CODEX_VERSION` / `AAID_CLAUDE_CODE_VERSION` | meta `versions` |
| `AAID_GATEWAY_BASE` / `AAID_GATEWAY_MODEL` | meta `gateway` |
| `AAID_PASEO_RESTORE_CMD` | shell command used to restart the daemon so the recovery assertion can run; falls back to `paseo daemon start --home $PASEO_HOME --timeout 180` |

---

## 4. Outputs

* `<out>/<capability>--<agent|all>.png` — one screenshot per capability.
* `<out>/.meta/<same-basename>.json` — the §7.4 metadata: capability, agent,
  file, runId/attempt/sha/workflow, `capturedAt`, `durationMs`, `versions`,
  `gateway`, `viewport`, `safeUrl` (token masked), `selectors {root, assert}`,
  `assertions[] {kind, target, value, ok, required}`, `dismissed[]` (overlay
  titles closed for this shot), `turn {status, settled, runningSeen, notice}`
  (the turn behind this shot, when there was one), capability extras
  (`agent.tools`: `approvals`, `plan`, `tools[]` and `collapse
  {collapsedHeadersFound, expanded, rowsVisibleAfterExpand, stepGroupsExpanded,
  failed, rowsVisible, turnProcess[], stepGroups[]}`; `agent.permission`:
  `collapse` as above, `denial {clicked, cardGone, settleMs, count, exhausted,
  status, lastCard, toolRows[], toolStatuses[], toolRowCount, failedToolRow,
  failedToolVisible, turnProcessToolCalls, toolTimeline[], lastDenialAtMs,
  toolTimelineTailMs}` and `denials[] {option, atMs, answeredInstant,
  cardVisibleMs, left, surface, options}`; `agent.interrupt`: `interrupt
  {signal, rowsBeforeStop, rowsAfterStop, textBeforeStop, textAfterStop,
  reasoningBeforeStop, reasoningAfterStop, emptyRowsAfterStop, stoppedMarker,
  surfaces}`; `composer.inherit-agent`: `inherit {expectedProvider, expectedModel,
  remembered, storageRaw, storageError, firstSessionChip, secondSessionChip,
  pickerOpened, pickerProbedAfterInheritance, headerPresent, headerAgent, routes}`),
  `ok`, `skipped`, `error` (first required failure, then
  `; also failed: …` for the rest).
* `<out>/index.json` — merged manifest. **It is merged, not overwritten**: phase B
  runs in a second process and the index keeps phase A's entries (`entries` keyed
  by shot id, this run wins), a `runs[]` history, a cumulative `summary`, and a
  cumulative `verdict`. `required` in the index is the complete 23-entry
  expectation, so "phase B has not run yet" is distinguishable from "phase A
  failed".
* One stdout line per invocation:

```
AAID_ACCEPTANCE_RESULT {"verdict":"pass","phase":"A","required":["…"],"requiredCount":19,"captured":["…"],"capturedCount":19,"missing":[],"errors":{},"safeUrl":"http://127.0.0.1:PORT/?token=***","skipped":[],"dismissed":[]}
```

  `required`/`captured` are arrays (docs contract); `requiredCount`/`capturedCount`
  are the numeric companions so a step summary can sum the phases. `missing` lists
  shot ids (`capability--agent`), `errors` maps shot id → first fatal failure,
  `dismissed` lists the overlay titles this invocation had to close (empty on a
  clean profile; non-empty is still a passing run, but it is recorded).
  Exit code: `0` only when every entry this invocation was asked to capture is
  verified; `1` otherwise.

`--only` narrows **both** the work and the required set of that invocation. That is
what makes the two-phase split sound: phase A is not failed by the error shots it
never ran, and phase B is judged only on the three `agent.error` entries.

---

## 4b. Blocking overlays (headless modals)

DSH's first-run "get started" step is a `primitives.Modal` with `headless: true`:
the portaled tree is `div[role="presentation"]` (fixed, viewport-sized) containing
a mask and the card, with **no `role="dialog"` anywhere** and `#root` not inert.
A label-based dismissal cannot see it, and the mask makes every subsequent click
fail with `subtree intercepts pointer events` after the full actionability
timeout. `overlays.mjs` exists so that no capability can be blamed for it:

* `probeBlockingOverlay(page)` / `describeBlockingOverlay(page)` — one `evaluate`:
  samples `document.elementFromPoint` at the viewport centre and at 12%/12%,
  walks up to a `dialog`/`alertdialog` or a **fixed, viewport-sized
  `[role="presentation"]` with a heading or two buttons**, and returns
  `{role, title, intercept}`.
* `dismissBlockingOverlays(page, {attempts=3, intervalMs=250, onTitle?})` —
  returns `{dismissed, titles}`; tries Escape, then a mask click 10 px inside the
  container's top-left corner (the centre is the card), then a close/× control
  inside the card, re-probing after each attempt. It never clicks a primary
  button, so it cannot sign in, submit, or delete anything.
* The driver calls it via `quiescePage(page, run, where)` **only at entry
  points** (app load uses `ensureNoBlockingOverlay` directly): first-run
  dismissal, app-ready, new session, workspace chooser, preset menu, model menu,
  prompt send, Plugins panel, bundle detail, plugin-list back-navigation, sidebar
  row visits, and sidebar-row waiting — and after **every** capability. When the
  page is clean this costs one badge read, one menu check and one `evaluate`.
* Each new title is logged once as `[aaid-acceptance] dismissed overlay: <title>`
  and lands in `.meta/<shot>.json` `dismissed[]` and in `index.json`
  (`entries[].dismissed`, top-level `dismissed[]`, `latestRun.dismissed`). The
  same applies to `turn` (see §4c): `entries[].turn` carries the badge status and
  failure notice of the turn behind that shot. A run that needed dismissals is
  valid evidence, but the evidence says so.
* If an overlay survives all attempts the driver throws
  `overlay-blocked: <title>; intercepted: <text> (at <where>)` — immediately, not
  twenty seconds later on an unrelated click.

Deliberately **not** handled: the permission capability's pending decision card
(that card is the expected state, not an overlay), overlays that appear *during* a
capability after its entry point, and primary-action buttons inside a gate (the
driver will not click 登录/添加 API Key/继续 to get past one). The real fix for a
gate is configuration — the acceptance workflow seeds a shell model row so the
first-run dialog is never opened; the helper is the safety net for every other
modal.

The Plugins panel is entered the way a user does it (sidebar 插件 button), then the
driver waits for the manager page surface (`section[data-plugin-panel]`) and our
bundle's installed card (`[data-plugin-package="all-agents-in-dsh"]`), naming the
step that timed out (`plugins panel: <step> did not appear within Ns`).
`[data-slot="plugins.tab"]` is **not** an anchor: it is a list slot for tabs other
plugins contribute, rendered only when the manager is off its installed tab and a
contributed tab exists (`PluginManagerPage.tsx:1757`), so it is legitimately
absent on a stock profile. The driver records whether the strip happened to mount
as a non-fatal assertion and never waits on it. The dashboard shot waits for
`[data-row-key^="session:"]` to become non-empty (creating a session if the
sidebar really has none) instead of asserting on an empty sidebar.

---

## 4c. Turn hygiene and failure attribution

One hung vendor turn used to poison the next four capabilities: the composer never
re-enabled, the next prompt timed out, and a menu left open made the following
session setup fail. The driver now treats turn state as part of each capability's
preconditions and epilogue:

* `quiescePage(page, run, where)` runs before every interaction that starts a
  capability (new session, workspace chooser, preset menu, model menu, prompt
  send, Plugins panel, bundle detail, plugin-list back, sidebar rows) and after
  **every** capability, success or failure. Its cleanup order is the order a
  person uses, because clicking stop alone cannot finish a turn whose agent is
  waiting for an answer:
  1. **clear a pending decision card** — choose its deny option and submit (skip
     or dismiss when no option is usable) and wait ≤15 s for it to leave the DOM;
  2. click the composer's **stop** control if the turn still runs;
  3. wait for the badge to leave `running`, bounded at **20 s**
     (`TURN_STOP_RECOVERY_MS`; a repeat cleanup of the same wedged turn only gets
     a short confirmation so it cannot cost 20 s per capability);
  4. close open menus (Escape), then let the caller clear blocking overlays.
  Only after that does the capability fail. The Host helps: cancelling the DSH
  step makes the plugin deny the permission it was waiting on and cancel the
  external turn — but the badge only leaves `running` once the card is actually
  answered or dismissed, which is step 1. On a clean page cleanup is one badge
  read, one menu check and the overlay probe.
* **One capability, one session.** The agent phase (and each witness page shot)
  starts a fresh blank session per capability — and again for any retry of the same
  capability — stages the preset, selects the route/model in that session, sends
  only its own prompt, then abandons it. The previous shared session let a prompt
  sent while the composer still pointed at another route stay queued; the external
  agent later received a batch (e.g. echo's stream turn asked for the tools prompt's
  write permission). Fresh sessions also keep the evidence honest: one capability
  per conversation, and a failure cannot leak into the next. `startNewSession`
  waits for **zero conversation nodes** (not merely a composer card), and
  `beginCapabilitySession` refuses to run when the prepared session already has
  rows, so the "trigger not found, assuming blank" fallback cannot silently reuse a
  used conversation. The preset pick is only trusted after the seat's busy window
  closes: `AgentPresetSeat` disables the chip for the whole `agentPresets.select`
  recomposition, and picking a model (or sending) during that window races the
  Host — the model selection is lost with the replaced Agent and the prompt can be
  admitted against an Agent that is being disposed. The driver therefore re-picks
  AAID on the blank session (idempotent when the session already carries it) and
  waits for the chip to re-enable before the model pick; the model pick is done
  only when the picker closes and the model chip shows the selected model.
  Immediately before sending, `assertComposerPrepared` requires the visible chips
  to name this run's workspace, `AAID 模式` and that model; the failure message
  carries all three values. `dashboard.sidebar-agent` remains the one capability
  that deliberately creates several sessions.
* **The chip is a model, the header is the agent.** The composer's model chip never
  names the agent: it shows the selected model (in CI the gateway model, plus a
  thinking-option suffix when one is active). `assertComposerPrepared` compares
  that chip with the model selected in this session and reads the agent from the
  session header's `[data-aad-badge][data-aad-agent]` whenever the Host has
  published a binding. A blank session legitimately has no badge before its first
  step; the failure message then says `header=absent` and names the route the
  picker committed (`aaid-<kind>`), rather than letting the chip stand in for agent
  evidence.
* **Inheritance is its own capability.** `composer.inherit-agent` does not rely on
  what earlier capabilities left in storage: it clears
  `localStorage['all-agents-in-dsh:last-selection']`, teaches the pair with one
  prepared session and one settled turn, then creates a second blank session with
  only the preset staged. Only the composer chip is polled (≤15 s); the picker is
  opened afterwards purely to prove every enabled `aaid-*` route is still offered.
  The second session is asserted blank, so the shot documents the inherited
  selection and never a second turn. Every assertion value after the second session
  exists carries the persisted slot and both sessions' chips, so the failing line of
  `index.json` already shows which surface disagreed.
* `settleTurn` is hard-bounded at 90 s (`TURN_SETTLE_MS`) regardless of the
  per-capability timeout. A turn that does not settle is stopped, menus are
  closed, and the capability fails on `turn settled` instead of leaving the page
  busy — the failure stays in that capability.
* The turn's own reason is recorded: `settleTurn` reads the last
  `[data-aad-notice][data-aad-notice-level="error"]` row after settling and only
  reports it when it differs from the notice present when the prompt was sent
  (so an older failure in the same session is not blamed on the new turn). The
  result is `turn: {status, settled, runningSeen, notice, at}` in
  `.meta/<shot>.json` and in `index.json` entries, and a failing capability's
  `error`/`errors[]` string becomes `… ; turn failed: <notice>` (for
  `agent.error`, the outage notice is the expected evidence, so it is recorded in
  `turn.notice` without an error-map entry).
* A failing capability lists **every** required failure, not just the first:
  `failureSummary` keeps the first reason for the summary line and appends the rest
  as `; also failed: …` (capped), so one broken assertion cannot hide the rest of
  the capability's state.
* Setup no longer fails on a menu left behind by the previous attempt:
  `ensurePreset` and `ensureWorkspace` count visible `role="menu"`/`role="listbox"`
  surfaces, close them with Escape and **assert the count is 0** before clicking
  their trigger; if the menu/dialog does not open they close the menus and click
  the trigger **once more** before failing with the state (`open menus=N`, overlay
  title) instead of blaming an unreachable selector.

---

## 4d. Route publication and self-sufficient dashboard

A provider route only exists once the Host's catalog reports models for that agent,
and the daemon spawns each real CLI to ask for them — tens of seconds after boot.
A menu that has not got the route yet looks exactly like a broken selector, so the
driver asks the plugin's own projection (`GET /aaid/status`, same origin, no token)
before it opens the model menu:

* `waitForAgentRoutes(page, kind, {timeoutMs})` polls the page-context
  `fetch('/aaid/status')` until `agents[kind].enabled && models.length > 0` (then
  gives the route registration one tick), or throws
  `agent route never published models: <kind> (status=…, loading for Ns,
  models=N, error=…)`. It runs in `selectAgentModel` and again wherever a
  capability reopens the picker (`agent.select`, `composer.agent-model`), so the
  driver does not depend on a workflow warm-up step it cannot see (a daemon
  restart between phases would invalidate it). `AAID_ROUTE_WAIT_MS` (default 180 s)
  tunes the budget. Because the wait happens immediately before the menu opens,
  the failure screenshot still shows the composer with 请选择模型 / AAID 模式.

`dashboard.sidebar-agent` creates its own evidence. It runs after the agent
phases, but those may all have failed before creating a Session, and the sidebar
mark only exists for a Session whose Host turn registry has a live binding —
projected after the first step. So the capability
tries the fast ACP fixture, then the matrix witness, then any remaining agent:
new session → preset → workspace (only when none is selected) → route/model → one
short prompt → settle, then re-reads the rows (visiting them clears the unread reminder that replaces the
mark). With no rows at all, or rows but no agent mark, it fails with
`dashboard.sidebar-agent: …` naming the per-agent preparation failures instead of
asserting on an empty sidebar.

---

## 5. Selectors and the interaction recipe

`selectors.mjs` is the single table; the driver never inlines a selector. Grading:
**P0** = hooks this plugin owns (missing hook ⇒ capability not verified),
**P1** = DSH slot anchors (`[data-slot="<key>"]`, emitted by the renderer at every
render site), **P2** = stable DSH chrome, **P3** = localized labels (both `zh` and
`en` are matched, so a profile in either locale passes).

Recipe, with the source evidence that was verified against installed
DSH `0.2.2-rc.5` (`/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`):

| Step | Interaction | Evidence |
| --- | --- | --- |
| first-run dialogs | click `Continue`/`Later`/`Configure later`… then `Escape` if `#root[inert]` | settings-models onboarding dialog; precedent `ref/dsh-ntr/tests/e2e/real-dsh.mjs` |
| new session | `button` with accessible name `新建会话` / `New session` | `dsh-client-ui-sidebar/src/client/SidebarRoot.tsx:367,386` + `locales.ts:8` |
| workspace | hero `选择工作区` chip / inert composer → the picker **popover** (`role="menu"`): click the row titled after the run workspace's basename (already-checked row is accepted; a missing row goes through `添加工作区…`), which opens the directory dialog (`编辑路径` input → Enter → `打开`) only while no Workspace is registered | `dsh-client-ui-conversation/src/client/skeleton/EmptyHero.tsx:43-63`, `InputBar.tsx:458-497`; `dsh-client-ui-workspace/src/client/WorkspacePicker.tsx` (`WorkspacePickFlow`: `Menu` + `menu.addWorkspace`, `selectedId`), `locales.ts:40,48`; `dsh-client-ui-directory-picker-browse/src/client/index.ts:47-48`, `DirectoryBrowser.tsx:848,1002` |
| agent preset | `[data-slot="conversation.hero.agentPreset"] button[aria-haspopup="menu"]` → item text `AAID 模式` | preset chip seat; `presets/aaid.patch.yml` (`id: aaid`, `name: AAID 模式`) |
| agent+model | `[data-slot="conversation.input.model"] button[aria-haspopup="menu"]` → `[role="menuitem"]` cell `模型` → `button[role="menuitemradio"]` whose label span has `data-provider-id="aaid-<kind>"` | `dsh-client-ui-model-selection/src/client/index.ts:172`, `ModelSelect.tsx:588-620`, `locales.ts:23` |
| inherited selection | read/write `localStorage['all-agents-in-dsh:last-selection']` via `page.evaluate`; the value is `{"provider":"aaid-<kind>","model":"<model id>"}`. The second session's chip is polled, never clicked; the picker is opened afterwards only to count `[role="menuitemradio"] [data-provider-id]` routes | `src/shared/inherit-selection.ts` (`STORAGE_KEY`, `isInheritable`), `src/client/inherit-selection.ts` (session-list observer → `directoryFor(id).select(pair)`); ADR-011 |
| send | the **visible** composer capsule (`[data-composer-card]:visible`): click its `[contenteditable="true"]`, type with **real key events** (`locator.pressSequentially`, ≤160-char chunks; `Shift+Enter` for a newline, never plain Enter), wait for the draft to hold the prompt, then click the enabled primary control `button[aria-label="发送消息"]` (Enter only when that control is absent/disabled); proof is the prompt's own `[data-chat-flow-kind="user"]` row, retried once. A protocol-level `insertText` is only a fallback for a still-empty draft: it inserts a synthetic input event that this editor did not commit in CI (run 48183481805: every send failed with `draft=empty`) | `InputBar.tsx:462,566-571` (primary control: `aria-label`, then `disabled`), `locales.ts:29`; `input/editor/DraftEditor.tsx` → `ComposerContentEditable.tsx` (Lexical `setRootElement`/`setEditable`), `runtime.ts` (`registerPlainText`); real-key precedent `ref/dsh-ntr/tests/e2e/real-dsh.mjs:432`; `dsh-client-ui-chat/src/client/chat/ChatNodeSeat.tsx:161` (flow kind), `MessageItem.tsx:223` (`data-submission-echo` is not the durable row) |
| stop | button `停止生成` | `InputBar.tsx:551-567`, `locales.ts:28` |
| streamed delta | assistant markdown root `[data-streaming]` under the chat flow: poll it and wait for non-empty text before stopping. Assistant rows for the stop evidence are `[data-chat-flow-kind="assistant-step"]`; count them and sum their trimmed `innerText` before and after the stop | `dsh-client-ui-chat/src/client/chat/AssistantMarkdown.tsx:149`, `ChatNodeSeat.tsx:161` |
| badge | `[data-aad-badge]` + `data-aad-agent` / `data-aad-model` / `data-aad-status`; SSE-driven | `src/client/session-badge.tsx` (plugin), `src/host/service.ts` status projection |
| plan/tool | plan row `[data-aad-plan]` (same node as `[data-kind="aaid-plan"]`), tool cards `[data-aad-tool="…"][data-aad-tool-status="…"]` | `src/client/plan-row.tsx:70`, `src/client/tool-views.tsx:698` |
| finished-turn fold | `button[data-turn-process]` with `aria-expanded` (`false` = folded), `data-turn-process-tool-calls` / `-messages` / `-subagents`, `disabled` when the turn can never fold; inside it, the step-group root `[data-step-process]`, header `button[data-process-activity][aria-expanded]` and chevron `[data-step-process-chevron]`. Rendered only for a closed turn; the row is re-checked after each click, never the button attribute. Nested rows are in the DOM but have no client rects while folded | `dsh-client-ui-chat/src/client/chat/TurnProcessNodeView.tsx:39-57`, `ChatGroupSeat.tsx:116-125,189-200`; `turnProcessAlwaysOpen` in `contract/turn-process.ts` |
| reasoning row | `[data-variant="think"]` (`data-state="running"`/`"ok"`, `data-expanded` when open); its text is the reasoning summary/body, used as the reasoning half of the interrupt retention evidence | `dsh-client-ui-chat/src/client/chat/ReasoningRow.tsx:93-100` |
| tool call id | wrapper `[data-chat-call-id]` around a tool view; the card below it carries `data-aad-tool` / `data-aad-tool-status`. The denied-tool timeline keys transitions on that call id | `dsh-client-ui-tool/src/client/tool/ToolCallTree.tsx:47-49`; `src/client/tool-views.tsx:719` |
| decision card | parent `[data-slot="conversation.approval.card"]`, body `[data-approval-key]`, **child** detail `[data-slot="conversation.approval.detail"]`; fallback `[data-question-key]` (user-question flow). The key attribute's **value** (`data-question-key="<key>"` / `data-approval-key="<key>"`) is the card's identity: a re-ask mounts a new key, so the denial loop answers each card and waits for the exact key it answered to detach | `dsh-client-ui-approval/src/client/contract/slots.ts:37-51`, `ApprovalCard.tsx:54`; `QuestionComposer.tsx:464` |
| deny | approval: button `拒绝`/`Reject`; question flow: deny-labelled radio + `提交` | `dsh-client-ui-approval/src/client/locales.ts`; `dsh-client-ui-locale/src/locales/zh.ts:21` |
| allow | question flow: allow-labelled radio (`Allow once` for the ACP fixture, synthesized `Allow` otherwise) + `提交`; `跳过`/`Skip` when no option is usable | `src/host/permissions.ts:66-70,190-195`; `dsh-client-ui-user-questions/src/client/QuestionComposer.tsx:554-609,693-702` |
| turn error | `[role="status"]` row titled `本轮运行失败` / `This turn failed` | `dsh-client-ui-chat/src/client/chat/MessageItem.tsx:137-145`, `locale.ts:189` |
| stopped | `已停止` / `Stopped` (process node) or `任务已停止` / `Task stopped` (interrupted turn) | `dsh-client-ui-chat/src/client/chat/TurnProcessNodeView.tsx:27`, `locale.ts:172,184,386,398` |
| Plugins page | sidebar nav `button[aria-label="插件"]` → `[data-plugin-panel]` → card `[data-plugin-package=…]` → opener `查看 <name>` → `[data-plugin-detail]` → `section[data-plugin-config]` | `dsh-client-ui-plugin-manager/src/client/index.ts:167-172`, `PluginManagerPage.tsx:570-600,821-825` |
| bundle config slot | `[data-slot="plugins.bundle.config"]`, keyed by package name | `slot-contract.ts:135-159`, `PluginManagerPage.tsx:821-823` |
| sidebar rows | `[data-row-key="session:<id>"]`; agent mark is in `sidebar.session.row.leading`; on failure every row's `data-aad-agent/model/status` is dumped into the error | `dsh-client-ui-workspace/src/client/rows/Rows.tsx:657,711` |

### Selectors that could **not** be verified locally

These are inferred from usage, not from rendered DOM (the primitives/slots
packages ship only as build-time bundles):

* The exact role of the menu items shared by the agent-preset, model and
  workspace pickers (`menuitem` vs `menuitemradio`) — the driver accepts
  `menuitem`, `menuitemradio` and `option`, falls back to `button` inside the
  open workspace menu, and reads the checked state from
  `aria-checked`/`aria-selected`/`data-state`.
* The onboarding dialog's exact button set; the driver only clicks known dismissal
  labels and falls back to `Escape`.
* Whether `conversation.approval.card` actually renders for AAID permissions in a
  given Host revision. The acceptance contract expects that card; the Host's
  permission bridge in this checkout still calls `ctx.userQuestions.ask`
  (`src/host/permissions.ts`), which renders as the generic question card. The
  driver waits for either surface, records which one it photographed
  (`assert.pending-decision-surface`), and denies on both — so the meta answers the
  question instead of the run hanging. A question card here is a Host/docs
  mismatch to reconcile, not a driver failure. No `data-aad-approval` hook exists
  by design.
* Codex now runs `sandbox_mode: workspace-write` + `approval_policy: on-request`
  (run 48145327363 showed the earlier read-only sandbox failing `uname` with a
  loopback permission error, which raised an approval and then failed the command).
  `agent.tools` therefore expects **no** card on the codex shot; the Allow answer
  stays as a safety net (`meta.approvals` records whether it was needed). The
  codex `permissionPrompt` writes *outside* the workspace, which is the escalation
  Codex genuinely requests, so `agent.permission` should now capture a real pending
  card. Paseo exposes both provider options
  (`ref/paseo/packages/server/src/server/agent/providers/codex/options.ts:43-44`).
  The denial itself must be proven: `meta.denial` records whether an option was
  clicked, whether the card left the DOM, and how long the badge took to leave
  `running`, and `meta.denials` records every card the turn asked for (codex
  re-asks after a denial: three `permission_requested`/`permission_resolved`
  cycles were observed for one turn). A request that stays open after the last
  answer, or a card budget of 6 that is exhausted, is a Host/bridge finding, not
  a screenshot failure. Codex's own plan tool is absent in this environment, which is why the
  plan row is matrix-conditional (`planTool: null`).
* The sidebar mark is mounted **only while the row's primary state is idle**
  (running/unread rows show the native state dot instead), so the driver visits
  each row to clear the unread reminder before asserting ≥2 distinct agents. A row
  that is running at capture time legitimately has no mark.

---

## 6. Failure modes and what to do

| Symptom | Meaning | Action |
| --- | --- | --- |
| `no pending approval card appeared` | the provider never asked for permission, or the card renders somewhere new | check the fixture knob (`echo`: prompt must contain `write`), then re-check `selectors.mjs` against the installed source |
| badge never appears | the browser half is not loaded in the profile, or the session is not AAID | confirm the bundle is active and `enabledAgents` includes the agent |
| `agent.error` missing | daemon was still reachable during phase B | stop it with `paseo daemon stop --force` and re-run phase B |
| marker missing but text exists | the agent answered something else | the prompt and marker live in the matrix; adjust there, never in the driver |
| codex permission card never appears | the codex provider ran without the read-only/`on-request` options (the workflow's own config writer does not set them) | call `scripts/ci/prepare-home.mjs` for provider config instead of duplicating it in the workflow |
| `… ; turn failed: <notice>` | the turn behind this shot failed on the page; the notice is the vendor/Host reason (e.g. a 401), the badge status is in `meta.turn` | read `turn.notice` in the meta; the capability failed on its own turn, and the driver stopped/cleared the page so the next capability still starts from idle |
| `question card: no allow option to choose (options: …)` | the decision card offered no label the driver reads as Allow | compare the listed labels with `TEXT.allow` in `selectors.mjs`; the Host synthesizes `Allow`/`Deny` for Paseo providers without actions |
| `turn-still-running: …` | the badge stayed `running` even after the pending card was cleared and stop was clicked | the failure PNG shows what the page still shows; check `paseo.log` for an agent that never honours interrupts, and `meta.turn.notice` for its reason |
| `assert.approval-resolved no card open and turn idle after the last denial (expected N denial(s); last card=…; badge=…; elapsed=…)` | the turn did not settle after the **last** denial: `last card=question card (options: Allow / Deny) visible …ms, answered=…` names the card that did not leave, a `badge=running` with no card means the vendor keeps the turn open, and `(stopped at the 6-card budget)` means the vendor asked more often than the loop allows. `cardVisibleMs` names the exact card: one that was answered and stayed visible is different from one that was never answered | compare the option labels with what the card shows; a card that answers only through Skip is a Host/bridge defect, a missing real option means the vendor chose a different decision shape, and an exhausted budget means the re-ask cycle never ends — read `meta.denials` for the per-card sequence |
| `action.deny deny every pending card (N card(s)) (expected 1:option "Deny" → …)` | the driver could not answer a real option (the per-card error in the value says why) and fell back to Skip, which is not a denial of the request; the value lists every card in order | read the option labels and the `question card: …` reason in the value; a disabled Submit or an unreadable option row is a DOM/source change to reconcile, not a retry |
| `the interrupt prompt row did not appear …` / `the session is still busy after cleanup …` | the interrupt prompt never entered the flow (send did not land), or the session could not be made idle before the prompt | check `meta.turn` for the previous capability's leftover turn; the failure message carries badge/stop/card state for both cases |
| `assert.collapse collapsed turn groups expanded (expected …)` | **evidence-only** (`required: false`): the unfold could not show a row even after the closed-Turn disclosure, the row's step-group header, a scroll, a second header click and the chevron. The value names each attempt and its per-row result in `meta.collapse.stepGroups`; the failing row assertion carries `collapse.failed` as the real failure | a header that never flips `aria-expanded` but does reveal the row is **not** a failure (the row is re-checked, not the attribute). If the row is still invisible, read `meta.collapse.stepGroups[*].attempts`; a click that is swallowed while the outer turn re-renders is retried by design, and a group that stays closed for a closed turn is a renderer finding |
| `failed tool card after denial … absent; …` | the denied request left no visible `failed` tool card after unfolding: the value prints every rendered tool row (`kind:status (title)`), the raw `data-aad-tool-status` values present, whether any `[data-aad-tool]` row exists at all, the harness's `data-turn-process-tool-calls`, and the collapsed/expanded state. `absent; DSH rendered no [data-aad-tool] row at all for the denied tool_call_update; … tool-calls: 1` means the harness recorded the call but no card was rendered; `absent; DSH rendered no failed card for the denied tool_call_update; rendered tool rows (N): shell:completed (…)` means the denied call rendered with another status (a product finding); `present in the DOM but not visible after expanding` means the fold is still hiding it | compare the printed statuses with the fixture's `tool_call_update status=failed`; anything other than a visible `failed` row for echo is a DSH render/product finding (the Host trail already proves the timeline event), not a driver retry |
| `the agent never produced a plan (tool rows: …; flow text head: …)` | the agent's own tool rows contain no plan-like call (`plan`, `todo`, `TaskCreate` or `TaskUpdate` in the kind or title), so the missing row is the agent not calling its plan tool, not a renderer bug — the message names the tool rows that did arrive and the flow text the turn ended with | the matrix must give that agent a `planTool` at all — claude and codex have `planTool: null` because neither CLI exposes a plan tool through this integration (claude's `TaskCreate`/`TaskUpdate` are in its tool table but ToolSearch never surfaces them in a print-mode turn; codex 0.174 has no `update_plan`), and their rows are recorded as `not offered`. Only echo is asked, and the fixture emits a `plan` update for any prompt containing `plan`, so a failed echo plan row is a Host/renderer defect rather than a prompt problem. Adjust prompts in `acceptance/matrix.json` (lead-owned), never the driver. `meta.tools` has the same rows |
| `[data-aad-plan] (planTool=…) (expected missing; plan selectors: …; chat rows=…; shell row=…; …)` | a plan row is required and missing while the vendor is expected to produce one: the value carries **both** plan selectors and their counts, the visible chat-row count, whether a shell row is present, every rendered tool row and the flow text head. `plan selectors: [data-aad-plan]=0 … [data-kind="aaid-plan"]=0` with `chat rows=0` means nothing rendered; the same with chat rows present means the record/render is missing, not the turn | for echo the fixture emits a `plan` update for any prompt containing `plan`, so a missing row is a Host record/render problem, not the prompt; for claude a non-empty plan-like tool-row list here means the call arrived and the todo→plan mapping is the suspect. `meta.tools` has the same rows |
| `completed tool cards (expected none; rendered tool rows: …)` / `completed tool cards (expected shell:1 (visible=false))` | no rendered call reached `data-aad-tool-status="completed"`, or a completed row exists in the DOM but is not visible after the finished-turn disclosure was expanded (only counts would not catch that). The dump shows whether the call is missing entirely or arrived with another status | a `failed` row means the command ran and failed (read its title); `visible=false` with a non-empty count means the fold is still hiding the row (read `meta.collapse`); an empty dump means the adapter never forwarded the call — check `meta.approvals`, `meta.turn` and `paseo.log` |
| `partial text retained (expected ≥1 char on text or reasoning; before=text 0 / reasoning 6, after=text 0 / reasoning 6, stopped marker=present)` | neither surface kept content after the stop, or the stopped marker is absent: the value compares **assistant text** and **reasoning** lengths before → after, plus the marker. `after=text 0 / reasoning 6` is codex's reasoning block retained as the collapsed analysis disclosure (a pass); `after=text 0 / reasoning 0` with `empty rows after=1` is an empty block-end-only row, and `before=text 6 / reasoning 0` with `after=0/0` means the text row was dropped | read `meta.interrupt.text*`/`reasoning*`/`stoppedMarker`; a missing marker with retained content is the stopped-turn header (TurnProcessNodeView `message.stopped`), while `reasoning*` > 0 with `text*` 0 is normal for codex. A codex failure that says text-only zero is the old bug this surface split fixes |
| `no interruptible stream appeared within 45s after the prompt row appeared` | the prompt was delivered but neither `[data-streaming]` text nor an answer-with-running-badge appeared | read the badge/stop/card state and the `answerHint` in the message; a slow gateway is a matrix/timeout decision, an idle badge with a visible answer means the turn finished before it could be interrupted, and `meta.interrupt.signal` records which signal (if any) proved the stream |
| `the prompt never appeared in the conversation after sending it (2 attempts, last submit=…, …)` | neither the first submit nor its re-type produced this prompt's own `[data-chat-flow-kind="user"]` row; the value separates the three causes: `last submit=click` (the control was clicked but the Host never produced the row), `last submit=enter (send control stayed disabled)` (the draft never reached the input machine, so the bar kept its primary control disabled), `last submit=enter (no send control found)` (the control is missing/labelled differently), plus the draft state, the three chips, the agent/route and header evidence, the expected model/model id, the input phase, badge/stop/card and open menus | if `phase=sending`, the Host never admitted the submit (check `paseo.log` for the Agent being disposed/recomposed); if `draft="…"` the failed-send restore kept the text and the retry also failed; `header=absent` on a blank session is expected but a present header that names another agent is a session-replacement bug; a model chip that is not the expected model means the pick was lost (see the chip rows below) |
| `the prompt text never reached the composer (typing=pressSequentially … left draft=…; insertText fallback=…)` | both typing methods were tried and the editor still did not hold the prompt: the real key sequence left it empty (focus/typing landed elsewhere) or left a partial draft (the fallback is deliberately not attempted then), and the protocol-level insert fallback left it empty too | the value separates the two methods and carries the chips plus the header evidence; a repeated failure means the editor DOM changed (`P2.editorChild` / the Lexical root), not an agent problem — read `DraftEditor.tsx`/`ComposerContentEditable.tsx` |
| `the composer draft could not be cleared before typing (draft=…; …)` | the editor held a foreign draft and select-all+backspace did not empty it, so typing would have merged two texts; the driver fails before submitting | the draft value says what stayed; this is a composer-focus/keymap change (the driver clears only *before* typing, never after a submit) |
| `the composer could not accept the prompt (attempt=…, phase=…)` | the contenteditable is not editable: the input machine is stuck (`data-phase=sending|submitting|adjudicating`) or the composer is blocked | `phase=sending` after a failed echo means the Host never answered the submit; a blocked composer names its reason in the placeholder |
| `session setup: the visible composer is not the prepared session (workspace=…, preset=…, model=…; header …)` | the chips immediately before sending do not match this run, or the session header badge names another agent: the model reset to the shell model (lost pick / replaced session), the workspace chip is absent/foreign, the preset is not AAID, or the header badge disagrees | the message lists every value plus `header=absent` / the badge's agent; re-run after the preset/model commit waits if the model is the shell model, and treat an absent workspace chip or a header naming another agent as a session-replacement bug, not a selector bug |
| `session setup: no current session in the configured workspace (…)` | the prepared session is not current in this run's workspace, so the model seat cannot even be opened | the workspace chip is the value to read; `ensureWorkspace` returned without a writable composer in this directory |
| `model selection: the composer chip did not show "…" after the pick (…)` | the model row was clicked but the Host did not commit it (refused toast) or the seat's chip still shows the shell model | read the chips in the value and `meta.turn` for the next turn; a refused selection usually names `session/writer-held` or a missing route in the menu toast |
| `composer.inherit-agent: the second blank session did not commit the AAID preset (…)` | the inheriting session never reached the state the rule requires (`blank` + preset `aaid`), so there was nothing to inherit into | the chips in the value show the preset it did get; check the preset seat/recompose in `paseo.log` |
| `teaching turn settled idle` (failed) | the one turn that teaches the pair did not end `idle` (badge `error`, still `running`, or a turn notice), so the capability's own turn is broken even though the pair may already be in storage | read `meta.turn` and the value's `notice`; the next capability starts clean, so this points at the gateway/agent rather than inheritance |
| `second session header data-aad-agent` / `data-aad-model` (failed) | a header badge is already projected but names a different agent or model than the inherited one | impossible before a first step, so a present badge with the wrong values means the session was opened on another route (or was not the fresh session the driver staged); `absent` is recorded as non-required evidence instead |
| `all-agents-in-dsh:last-selection remembers the step-1 pair` (failed) | no pair, or a different pair, was written after the teaching turn: the observer did not run, or another session's selection won | `meta.inherit.storageRaw` is the value; the capability clears the slot first, so `absent` means the write never happened |
| `second blank session inherits the step-1 model` (failed) | the composer chip on the second session does not name the model the first session used, after ≤15 s and with no picker interaction | read `meta.inherit.{firstSessionChip, secondSessionChip, storageRaw, headerAgent}`: a correct stored pair plus a shell-model chip is an inheritance/client bug, an empty/foreign pair points at the storage row above |
| `model picker still lists every enabled agent` (failed) | opening the picker on the inherited session did not list every `aaid-*` route the Host reports enabled with models | the value compares the Host's status list with the menu's `data-provider-id`s; an empty menu means the model directory/recompose lost the routes, a single missing route means the inheritance became a lock |
| `inherited row is checked in the picker` (failed) | the inherited `aaid-<kind>/<model id>` row is not `aria-checked` after opening the picker on the second session | the chip label can coincide with a shell model's, so this row is the route-level proof; if the chip matched but this failed, the second session carries another row — read `meta.inherit.routes` and the storage value |
| `model chip unchanged after the picker probe` (failed) | opening and Escape-closing the picker changed the composer's model chip | supplementary evidence (`required:false`): a menu that commits on open is a picker bug to reconcile, not an inheritance failure |
| `second session header data-aad-agent` (failed) | the header badge is present but names a different agent than the inherited one | a badge cannot exist before the first step; once it does, its `data-aad-agent` must equal the taught agent. `absent` is recorded as non-required evidence instead |
| `agent preset: the chip reads "…" after selecting AAID 模式 (open menus=N; …)` | the preset pick never committed, so the session still runs the Host default composition | check the preset roster/toast error; a busy chip that never re-enables means `agentPresets.select` is hung in the Host |
| `not attempted: session preparation failed before <capability>` | an earlier capability's fresh-session setup failed (Workspace, preset, route publication or a menu), so the remaining capabilities were recorded as failed without sending a prompt | fix the named setup error; this keeps the run bounded instead of spending one route timeout per capability |
| `timed out after Ns waiting for a blank session surface` / `the fresh session already contains N conversation row(s)` | `startNewSession` did not land on a blank conversation: the sidebar New Session trigger was not found, the flow reused a used session, or the navigation never cleared the flow | check the sidebar trigger/locale in `selectors.mjs`; the capability fails instead of documenting a carried-over conversation |
| `agent preset: no preset chip on the new-session screen after two attempts` | the hero preset chip never mounted, so the AAID preset could not be staged before the prompt | confirm the Agent-preset seat is present and its roster loads (the chip is `conversation.hero.agentPreset`); a missing chip would make every capability fail at setup |
| `agent preset: … after two attempts` / `neither the workspace popover nor the directory dialog opened … twice` | a menu or modal survived the setup cleanup, or the trigger never matched | the error carries `open menus=N`; the failure PNG shows the surviving surface, and an open menu there is a selector/overlay bug to fix rather than retry |
| `the workspace menu listed no row for <path> (items: …)` / `the workspace menu opened but listed nothing` | the picker's rows did not name the run workspace (title/suffix mismatch), or the list was still loading/empty | compare the listed labels with the run path's basename; a one-item menu without `添加工作区…` falls back to that single row, and a menu with `添加工作区…` adopts the path through the directory dialog |
| `overlay-blocked: <title>; intercepted: <text>` | a modal survived Escape + mask click + close, and the driver aborted the capability instead of letting a click time out | the failure PNG shows the modal; fix the profile/config that opens it, or extend `overlays.mjs` for its close path |
| `no AAID_ACCEPTANCE_RESULT line` | the driver crashed before the summary | the tail of the log has the redacted stack; the index may still hold earlier entries |
