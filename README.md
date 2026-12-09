# All Agents in DSH

**Chat with Codex, Claude Code and other ACP coding agents inside DeepSeek Harness — in DSH's own chat UI.**

[中文](README.zh-CN.md) · [Architecture](docs/ARCHITECTURE.md) · [Acceptance](docs/ACCEPTANCE.md)

![All Agents in DSH](docs/preview.svg)

Pick an external agent and a model right in the composer. Its turn streams into DSH's native conversation: markdown, collapsed reasoning, tool cards, plan row, notices, and DSH's native decision card when the agent asks for permission. Every one of those rows is a DSH component; the plugin supplies the content, never the chrome.

## What you get

- **Agent and model picker in the native composer.** One entry per agent your Paseo daemon reports, grouped in DSH's usual provider list, with the last choice remembered for the next session.
- **Native tool cards.** Shell, read, edit, write, search and fetch calls render as DSH tool cards with live status (`running` → `completed` / `failed` / `canceled`).
- **Approvals on DSH's native decision card.** Approve and Deny are the options of DSH's own question card (approval intent); no plugin dialog, no second design language.
- **Plans and notices you can scroll back to.** The agent's todo list and its connection/mode/model notices are durable session records, so they survive a reload like any other message.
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
| `showPlan` | `true` | Attach the agent's plan as a durable session record |
| `showNotices` | `true` | Attach connection, mode and model notices as durable session records |

`AAID_PASEO_URL` and `AAID_ENABLED_AGENTS` override `daemonUrl` and `enabledAgents` for a container or a CI job that knows these facts before any profile exists.

## Documentation

| Document | What it covers |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The decisions behind the design (ADR-001 … ADR-011) |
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

## Scope of v0.1.0

**Included:** the conversation loop with an external agent (stream, multi-turn, interrupt, reopen, error state), native tool cards, native approvals, plan and notice rows, the session-header badge, the settings page with diagnostics, and any number of agents side by side in the sidebar.

**Not included by design** (see ADR-009 in the architecture document): Paseo's workbench — parallel agent grid, terminals, queues, worktrees, archiving, sub-agent orchestration — MCP injection into external agents, extra system prompts, image and file attachments, slash commands, skills, schedules, voice input, and a diff panel. Each is either deferred or a deliberate exclusion, and each is listed in the acceptance document with its reason.

## License

MIT — see [LICENSE](LICENSE). Trademarks named in this project belong to their owners; see [NOTICE](NOTICE).
