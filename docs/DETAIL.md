![All Agents in DSH: external coding agents inside DSH's native chat](preview.jpg)

# All Agents in DSH

**Talk to Codex, Claude Code, Antigravity, Cursor and other coding agents inside
DSH's own Web UI.** Not a terminal in a browser tab, and not a second chat app:
the external agent's turn is projected onto DSH's native components — assistant
text, reasoning, tool cards, the native checklist, and DSH's own question cards
for permission requests — with the agent's own model/mode controls in the
composer (DSH's model and permission seats are emptied while an AAID
conversation is staged, and untouched on native sessions).

The Host half embeds [Paseo](https://github.com/getpaseo/paseo)'s pure Agent core
in-process (`lib/paseo-engine.mjs`), so you never need to install or start a
daemon manually. The browser half adds the few surfaces DSH has no native
equivalent for.

## How it feels

1. **Settings → Plugins → All Agents in DSH** and turn on the agents you own.
2. **New session → preset “AAID 模式”**.
3. **Pick the agent, then the model** — the same two clicks as in Paseo. The
   choice is remembered, and a Session keeps the agent it started with.

Then type. The reply streams into DSH's chat, its tool calls appear as DSH tool
cards, its plan as DSH's native checklist, and its permission questions as DSH's own question
card. The external agent keeps working in its own workspace with its own
credentials; this plugin never proxies the model, never injects tools, and never
edits the agent's prompt.

## What it does not do

This release runs the **pure embedded Paseo Agent core in-process**, on purpose:

- no external daemon to install, start, stop, or configure;
- no MCP tools injected into the external agent;
- no extra system prompt, persona or orchestration skills pushed into it;
- no rewriting of its turns, no replay of its tool calls.

The external agent runs exactly as it would in Paseo. What changes is only where
you look at it.

## Requirements

| Component | Why |
| --- | --- |
| DSH `0.3.0-rc.4` (Web) / Node `24.22.3+` | provides the native chat and preset |
| Paseo `0.22.3` Agent core | bundled in-process inside `lib/paseo-engine.mjs` |
| The vendor CLI you want (`codex`, `claude`, …) | installed and authenticated as usual |

For a CI or container setup the agent list can be fixed with
`AAID_ENABLED_AGENTS=codex,claude`.

## Verified behaviour

Every capability claimed above is exercised end to end in GitHub Actions against
a real daemon and real agents, and the screenshots are kept in this repository
next to the acceptance record — including the cases that are hard to stage: a
permission prompt left pending, a daemon that goes away mid-turn, and an
interrupt that keeps partial output.

See [docs/ACCEPTANCE.md](ACCEPTANCE.md) for the matrix, the evidence and the exact
commands, and [docs/ARCHITECTURE.md](ARCHITECTURE.md) for how the two halves fit
together.
