# ACP echo fixture

A deterministic Agent Client Protocol agent used by the acceptance workflow and
by `test/acp-echo.test.mjs`.

## Why a fixture instead of only real CLIs

The acceptance run proves that DSH's own chat renders a real external agent's
turn. Codex and Claude Code are part of that proof, but they cannot carry it
alone: a model may answer without calling a tool, so "a shell card appeared"
would be a statement about the model's choices. This fixture makes the same
assertion about **our** code: for a prompt containing `shell` it always produces
one execute tool call, and for `plan` it always produces a plan.

It is also the only agent in CI that needs no vendor CLI, no credential and no
network, so a broken plugin is distinguishable from a broken third party.

## Wire

ACP over stdio: newline-delimited JSON-RPC 2.0. `stdout` is the protocol;
diagnostics go to `stderr` only.

| Request | Answer |
| --- | --- |
| `initialize` | echoes the requested `protocolVersion`; advertises `loadSession: false` |
| `session/new` | `{sessionId: "echo-<n>", modes: {default, read-only}}` |
| `session/prompt` | `agent_message_chunk` (`echo: <prompt>`), plus an `execute` tool call when the prompt contains `shell`, plus a plan when it contains `plan`; a prompt containing `write` or `permission` instead goes through `session/request_permission` and answers `permission: granted` / `permission: denied` / `permission: cancelled`; then `{stopReason: "end_turn"}` |
| `session/set_mode` | `{}` |
| `session/close` | `{}` |
| anything else | JSON-RPC `-32601` |

Notifications: `session/update`, and `session/cancel` (sets a flag; in-flight
prompts answer `cancelled`).

Agent→client requests: `session/request_permission`, with the three options a
vendor agent offers (`allow_once`, `allow_always`, `reject_once`). This is why the
fixture can prove the approval card is reachable without depending on a vendor
CLI's permission policy.

## Knobs

| Variable | Default | Meaning |
| --- | --- | --- |
| `AAID_ECHO_DELAY_MS` | `0` | simulated latency per phase, so a screenshot can catch the running state |
| `AAID_ECHO_PERMISSION_TIMEOUT_MS` | `120000` | how long a permission request waits before answering `cancelled` |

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
