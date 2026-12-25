# ACP echo fixture

A deterministic Agent Client Protocol agent used by the acceptance workflow and
by `test/acp-echo.test.mjs`.

## Why a fixture instead of only real CLIs

The acceptance run proves that DSH's own chat renders a real external agent's
turn. Codex and Claude Code are part of that proof, but they cannot carry it
alone: a model may answer without calling a tool, so "a shell card appeared"
would be a statement about the model's choices. This fixture makes the same
assertion about **our** code: every behaviour below is selected by a word in the
prompt, so the screenshot's contents are a function of the plugin, not of a
model's mood.

It is also the only agent in CI that needs no vendor CLI, no credential and no
network, so a broken plugin is distinguishable from a broken third party.

## Wire

ACP over stdio: newline-delimited JSON-RPC 2.0. `stdout` is the protocol;
diagnostics go to `stderr` only.

| Request | Answer |
| --- | --- |
| `initialize` | echoes the requested `protocolVersion`; advertises `loadSession: false` and `promptCapabilities: {image: true, embeddedContext: true}` (the fixture really does read image/resource blocks) |
| `session/new` | `{sessionId: "echo-<n>", modes: {currentModeId: "default", availableModes: [default, read-only]}}` — both modes carry a description, because the mode seat renders it |
| `session/prompt` | see the trigger table; always one `agent_message_chunk` naming the prompt first, then the trigger's rows, then `{stopReason: "end_turn"}` (or `cancelled`) |
| `session/set_mode` | `{}`, remembers the mode, and emits `current_mode_update` so a client that follows mode changes sees the new id |
| `session/close` | `{}` |
| anything else | JSON-RPC `-32601` |

Notifications: `session/update`, and `session/cancel` (sets a flag; in-flight
prompts answer `cancelled`).

Agent→client requests: `session/request_permission`, with the three options a
vendor agent offers (`allow_once`, `allow_always`, `reject_once`). This is why the
fixture can prove the approval card is reachable without depending on a vendor
CLI's permission policy.

## Triggers

The prompt text is matched case-insensitively, in this order (specific before
general, so `mode-switch` is not swallowed by `mode`). Binary triggers may be
combined in one prompt.

| Prompt contains | What the agent emits | What it proves |
| --- | --- | --- |
| *(anything else)* | one `agent_message_chunk`: `echo: <prompt>` | prompt forwarding and streaming |
| `permission`, `write` | `tool_call` (kind `edit`, pending) → `session/request_permission` → `tool_call_update` (completed or failed) and `permission: granted\|denied\|cancelled` | the tool-permission card and that its answer reaches the agent |
| `shell` | one `execute` `tool_call` (`git status --short`) plus its `tool_call_update` | the native tool card (planned/started/completed) |
| `plan` | one `plan` update with two rows (first `completed`) | the plan projection |
| `todo` | **two** `plan` updates over the same three rows, `TODO_HOLD_MS` apart: first snapshot row 1 `in_progress`, second snapshot row 1 `completed` / row 2 `in_progress` | the todo dock renders the *latest* snapshot, and follows an update instead of freezing the first |
| `commands` | `available_commands_update` with three rows (`review`, `test`, `skill:release-notes`) and a text marker | the `/` menu lists the agent's own rows, not DSH's |
| `image` / `file` / `attach` | for each non-text content block, one marker line: `saw image <mime> <bytes> bytes`, `saw file <name> <mime> <bytes> bytes`; then `attachments: <n> received` | an attachment added in the composer reaches the agent, with its real payload size |
| `usage` | one `usage_update` (`size: 200000`, `used: 12345`) and the prompt response's `usage` (input 800 / cached 400 / output 37 / total 1237 — all below 1 000 so the client cannot compact them) | the turn's token metrics come from the agent's own accounting |
| `question` | `tool_call` (kind `other`, title `Which file should the fixture inspect?`) → `session/request_permission` → `question: granted\|denied` | an agent-initiated question reaches a native card (see the mapping note) |
| `mode-switch` / `switch mode` | `tool_call` (kind `switch_mode`) → `session/request_permission` → on grant: `current_mode_update` to `read-only` and `mode: read-only` | a mode change that requires confirmation, and that the grant really switches the agent |
| `mode` | `mode: <currentModeId>` | `session/set_mode` round-trip without needing a UI |
| `slow` | holds the turn open `SLOW_HOLD_MS` before finishing | a running turn long enough to queue a second prompt |

## What this fixture cannot prove

These are protocol limits, not missing work in the fixture. The acceptance matrix
records each one as an explicit note instead of asking the fixture for a row it
cannot produce.

| Capability | Why ACP cannot carry it here |
| --- | --- |
| a row marked **skill** (as opposed to a command) | `available_commands_update` has `name`/`description`/`input.hint` only; Paseo maps every entry to `kind: "command"`. A real skill row comes from Codex's provider-side catalog. The fixture advertises a skill-shaped *name* (`skill:release-notes`) so the list has a stable row, and says so in the row it renders. |
| a plan row that stays **`in_progress`** | Paseo's ACP adapter reduces an ACP plan entry to `{text, completed}` (`ref/paseo:packages/server/src/server/agent/providers/acp-agent.ts:4601-4611`), so the three ACP statuses collapse to two before the plugin ever sees them. The fixture still sends the three-status plan (that is what an agent may legitimately send), and the dock expectation is the two-state result; `in_progress` needs a provider that reports statuses (Codex's plan tool). |
| provider **feature controls** (a `plan_mode` toggle) | Generic ACP has no feature-control vocabulary: providers that have toggles (Codex) expose them through their own app-server protocol. Nothing the fixture emits could appear as a feature pill, so the fixture emits nothing and the shot records the empty case. |
| an **unattended/dangerous mode** | ACP session modes carry `id`/`name`/`description`; `isUnattended` and the danger tier live in Paseo's *provider manifest*, so an ACP agent cannot mark a mode dangerous. That confirmation path must be proven with a provider that declares one (Codex `full-access`). |
| a **provider sub-agent** | Sub-agents are a provider concept (Codex spawns them in its own process and reports them in its app-server protocol). ACP has no event for "I spawned a child agent", so the footer's empty state is the honest ACP evidence. |
| an **attachment-update** notification | ACP attachments are content blocks on `session/prompt`; there is no update event for one after the turn starts. |
| a **queued-message receipt** | The queue belongs to the Paseo daemon, not to the agent: ACP has no "this prompt is queued" event. The fixture only supplies the *window* (`slow` keeps a turn open), and the acceptance shot proves the queue track from the UI side. |

## Knobs

| Variable | Default | Meaning |
| --- | --- | --- |
| `AAID_ECHO_DELAY_MS` | `0` | simulated latency per phase, so a screenshot can catch the running state (CI sets `1200`) |
| `AAID_ECHO_SLOW_MS` | `25000` | how long the `slow` trigger keeps its turn open (capped at 120 s). The acceptance queue shot needs this window: the second prompt is typed by a real keyboard and has to land before the first turn ends |
| `AAID_ECHO_TODO_HOLD_MS` | `2500` | gap between the two `todo` plan updates (capped at 30 s) |
| `AAID_ECHO_PERMISSION_TIMEOUT_MS` | `120000` | how long a permission request waits before answering `cancelled` |
| `AAID_ECHO_CONTROL_DIR` | *(unset)* | fixture-only control directory; records reached gates to `events.jsonl` |
| `AAID_ECHO_PAUSE_GATES` | *(unset)* | comma-separated gates to hold until `release-<gate>` or `release-all` appears (`session_ready`, `received`, `first_frame`, `permission_request`, `terminal`) |
| `AAID_ECHO_GATE_TIMEOUT_MS` | `30000` | safety timeout while waiting on a paused gate (capped at 120 s) |

Zero is the default for every latency that a unit test could observe, so
`test/acp-echo.test.mjs` sees instant answers; CI sets `AAID_ECHO_DELAY_MS=1200`
in `scripts/ci/prepare-home.mjs` so screenshots are not one frame.

## Registering it with Paseo

```jsonc
{
  "agents": {
    "providers": {
      "aaid-echo": {
        "extends": "acp",
        "label": "AAID echo (fixture)",
        "command": ["node", "/absolute/path/to/test/fixtures/acp-echo/agent.mjs"],
        "models": [{ "id": "echo", "label": "echo", "isDefault": true }]
      }
    }
  }
}
```

The workflow writes that file itself; nothing in this directory knows the path.
