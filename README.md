# All Agents in DSH

**Chat with Codex, Claude Code and other ACP coding agents inside DeepSeek Harness — in DSH's own chat UI.**

[中文](README.zh-CN.md) · [Architecture](docs/ARCHITECTURE.md) · [Acceptance](docs/ACCEPTANCE.md)

![All Agents in DSH](docs/preview.jpg)

Pick an external agent and a model right in the composer. Its turn streams into DSH's native conversation: markdown, collapsed reasoning, tool cards, the shipped todo checklist, notices, and DSH's own approval card when the agent asks for permission. Every one of those rows is a DSH component; the plugin supplies the content, never the chrome.

## What you get

- **The agent's real controls in DSH's own seats.** The model and permission chips are replaced, not decorated: an AAID conversation lists *the agent's* models and *the agent's* modes, so switching a model is a model switch on that agent and switching "permission" is that agent's own mode. DSH's sandbox presets govern DSH tools, and an AAID conversation runs none — showing them there would be a lie.
- **The agent cannot be swapped mid-conversation.** After the first message the picker offers one agent, and DSH's own `/model` cannot pull the session onto another route; a new conversation (or a fork) is the way to change agents, exactly like Paseo.
- **Native tool cards.** Shell, read, edit, write, search and fetch calls render as DSH tool cards with live status (`running` → `completed` / `failed` / `canceled`).
- **Attachments that actually arrive.** Images go to the agent as images and files are uploaded to it, because the Host reads the raw references before DSH projects them into text.
- **The agent's own `/` commands.** The composer's command menu lists the commands and skills the agent publishes, and DSH's packaged skills stay out of an AAID conversation. Typing `/` in an agent conversation is about that agent.
- **Approvals on DSH's native approval card.** The plugin publishes the pending interaction and reuses the shipped card: Allow / Always / Deny, the risk strip, Enter and Esc — for tool permissions, plans, questions and mode changes alike.
- **The shipped todo checklist and sub-agent list.** The agent's plan is written as DSH's own `todo/write` event, so the native dock renders it and it survives a reload; provider-native sub-agents show up as the catalog's `external` rows.
- **Queue, steer, usage, rewind and fork.** Prompts waiting in the daemon are a native queue track with send-now / steer / withdraw; the finished turn shows the agent's own metrics, a rewind that targets the agent's message, and a fork that opens a derived session with the transcript tail already in the draft.
- **A settings page that tells the truth.** Daemon connection state, a toggle and drivable state per agent, and the newest diagnostics — enough to tell "the agent is broken" from "the daemon is down".
- **Any agent Paseo can drive.** The plugin is provider-agnostic: add a provider to the daemon and it shows up in DSH, with no plugin change.

## Requirements

| Component | Version |
| --- | --- |
| DSH (the `web` app) | `>= 0.2.2-rc.5` |
| Node.js | `>= 22.16` |
| Paseo | a running daemon, `>= 0.20.2`, with the agents you want to drive |

## Install

1. **Start a Paseo daemon.** It owns the agent processes and their protocol work.

   ```bash
   npm install -g @getpaseo/cli
   paseo daemon start
   ```

   The daemon prints the address it bound (default `127.0.0.1:6767`) and writes its credential next to it.

2. **Install the plugin.** Open DSH's plugin page, find `all-agents-in-dsh` and install the bundle. The CLI equivalent:

   ```bash
   dsh plugin --profile web add all-agents-in-dsh
   ```

   Installing only adds the dependency; activating it as a bundle is this entry in the profile manifest:

   ```jsonc
   // $DSH_HOME/profiles/web/package.json
   {
     "dsh": {
       "profile": {
         "bundles": ["all-agents-in-dsh"]
       }
     }
   }
   ```

3. **Reload DSH** and open the plugin's settings page.

## Three steps to your first turn

1. Settings → enable the agents you want (for example `codex` and `claude`).
2. New session → choose the preset **AAID 模式**.
3. Pick the agent and model in the composer and send a prompt.

Every later AAID conversation starts on **the agent and model you used last**, the
way Paseo does, so the picker is a one-time step. The choice is remembered per
browser, applies only to an AAID conversation that has not sent a message yet, and
never rewrites a conversation that is already running or one you changed by hand.

The plugin finds the daemon at `daemonUrl` and authenticates with the credential file in the Paseo home directory, so a local daemon needs no password configuration.

## Configuration

All settings live in the plugin's config row and are editable on its settings page. The two marked *volatile* apply to the next session without restarting DSH.

| Setting | Default | Meaning |
| --- | --- | --- |
| `daemonUrl` | `127.0.0.1:6767` | Daemon address: `host:port`, a `ws://` URL, or a Unix socket path. *Volatile* |
| `daemonPasswordEnv` | `PASEO_PASSWORD` | Environment variable holding the daemon password; empty means "no password" |
| `paseoHome` | *(auto)* | Paseo home directory; empty resolves `$PASEO_HOME`, then `~/.paseo` |
| `enabledAgents` | `[]` | Agent kinds to offer, by Paseo provider id; empty offers every agent the daemon reports as ready. *Volatile* |
| `defaultModes` | `{}` | Default Paseo mode per agent kind, used when a session opens a new agent |
| `connectOnStart` | `true` | Connect to the daemon when the Host starts instead of on the first session |
| `turnIdleTimeoutMs` | `900000` | How long one external turn may stay silent before it is reported as stalled |
| `maxParallelToolCalls` | `8` | Maximum parallel tool executions DSH may schedule for one batch |
| `pendingAnswerTimeoutMs` | `120000` | How long a pending interaction may hold the agent before DSH's own question card answers instead; `0` waits for the browser forever |
| `showPlan` | `true` | Project the agent's plan into DSH's native checklist (`todo/write`) |
| `showNotices` | `true` | Attach connection, mode and model notices as durable session records |

`AAID_PASEO_URL` and `AAID_ENABLED_AGENTS` override `daemonUrl` and `enabledAgents` for a container or a CI job that knows these facts before any profile exists.

## Documentation

| Document | What it covers |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The decisions behind the design (ADR-001 … ADR-016) |
| [docs/DETAIL.md](docs/DETAIL.md) · [中文](docs/DETAIL.zh.md) | The plugin detail page: surfaces, events, presets |
| [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) · [中文](docs/ACCEPTANCE.zh.md) | How "it works" is proven: real instances, screenshots of DSH's native UI, and what counts as unverified |
| [docs/research/](docs/research/README.md) | The source study the acceptance document cites: Paseo capability inventory, vendor CLI facts, DSH surfaces and packaging, the CI harness |

## How this is verified

| Workflow | What it proves | Gating |
| --- | --- | --- |
| [`ci.yml`](.github/workflows/ci.yml) | Typecheck, build, unit tests, and that the tarball carries every runtime file. No network, no daemon. | Runs on `main` and PRs; fast and deterministic |
| [`acceptance.yml`](.github/workflows/acceptance.yml) | That DSH's own UI renders a real Codex and a real Claude Code turn, plus a deterministic ACP fixture as the baseline. Screenshots are committed back to the branch. | `workflow_dispatch`, the `acceptance` label, or a `v*` tag — never a required check |
| [`publish.yml`](.github/workflows/publish.yml) | That the tag matches the package version, the tarball is complete, then npm publish plus a GitHub Release | `v*` tags; a manual run defaults to a dry run |

The screenshots that back the acceptance document are produced by `acceptance.yml` and committed to `docs/acceptance/images/`. A missing or broken image there means that capability is not verified yet — a green build elsewhere does not fill that gap.

## Scope of v0.2.0

**Included:** everything v0.1.0 shipped (the conversation loop, native tool cards, approvals, notices, the session-header badge, diagnostics, any number of agents) plus the agent's real control surface projected into DSH: model/thinking seat, mode seat, provider feature controls, attachments, the agent's `/` commands, the native todo checklist, mirrored sub-agents, the approval card for every pending interaction kind, the prompt queue, background tasks, per-turn metrics, rewind and fork.

**Not included by design** (ADR-009, with the v0.2.0 reasoning in ADR-012 … ADR-016 and §8.4 of the acceptance document): Paseo's workbench — parallel agent grid, terminals, worktrees, archiving — MCP injection into external agents, extra system prompts, rich attachment shapes DSH does not model (folder drops, pasted image sets), per-call abort of a tool that already ran, and an approval-history list. Each is listed in the acceptance document with a mechanism-level reason rather than a vague "later".

**Honest limits.** Three capabilities are implemented but cannot be photographed on the current CI lane, because the ACP wire carries no such event: provider feature controls, provider sub-agents, background tasks. The prompt queue is implemented as well but has nothing to photograph here: for every ACP agent the daemon answers `queue: 0 item(s), held=false`, so the track this bundle draws cannot exist on this lane. The acceptance document names them instead of hiding them behind a green check.

## License

MIT — see [LICENSE](LICENSE). Trademarks named in this project belong to their owners; see [NOTICE](NOTICE).
