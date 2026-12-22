# All Agents in DSH

**Chat with Codex, Claude Code and other coding agents inside DeepSeek Harness — in DSH's own chat UI.**

[中文](README.md) · [Architecture](docs/ARCHITECTURE.md) · [Acceptance](docs/ACCEPTANCE.md)

![All Agents in DSH](docs/preview.jpg)

Pick an external agent and a model right in the composer. Its turn streams into DSH's native conversation: markdown, collapsed reasoning, DSH tool cards, the shipped todo checklist and notices. The plugin supplies the content; DSH draws every row.

![Pick an external agent in DSH's composer](docs/acceptance/images/agent.agent-picker--echo.png)

![External agent calls render as native DSH tool cards](docs/acceptance/images/agent.tools--echo.png)

![Settings: connection, agent selection and local daemon control](docs/acceptance/images/settings.page.png)

> Chinese is the default README; [English](README.en.md) mirrors it.

## What you get

- **One bundle, one preset.** Installing the bundle adds a single row to your profile and the **AAID 模式** preset to the mode chooser. No second install step, no copied preset directory.
- **The agent's real controls in its own seats.** An AAID conversation lists *that agent's* models, modes and thinking options in the composer's own controls. DSH's model and permission seats are emptied while an AAID conversation is staged, so native sessions keep their shipped selectors untouched — there is no global seat takeover.
- **The silent `aaid` route is never selectable.** Internally the session binds a route named `aaid` whose model list is always empty. It never appears in the model picker or `/model`, and it is refused as the process-wide default model. It exists only so DSH's preflights pass; the real turn is driven by the preset, not by a model call.
- **Real external agents, driven by Paseo.** The Host holds one authenticated connection per daemon, re-reads the daemon credential on every dial, and creates or reattaches the external agent for each session. Add a provider to the daemon and it shows up here with no plugin change.
- **Native tool cards.** Shell, read, edit, write, search and fetch calls from the agent render as DSH's own cards with live status (`running` → `completed` / `failed` / `canceled`). Five Paseo-only kinds (`paseo_mcp`, `paseo_plan`, `paseo_subagent`, `paseo_tool`, `paseo_worktree_setup`) get their own cards. The agent's plan is written as DSH's own `todo/write` event, so the shipped checklist dock renders it and it survives a reload.
- **Attachments that actually arrive.** Images go to the agent as images and files are uploaded to it, read from the claimed message itself — history is never rescanned.
- **Approvals on DSH's native question card.** A permission, plan, question or mode-change request from the agent becomes one DSH user question, answered back to the agent by its own action id. There is no timeout that switches cards behind your back: a request settles only when you answer, cancel, or the turn ends.
- **`/something` means the agent.** While an AAID conversation is staged, the composer's `/` menu shows only AAID's own source; DSH's packaged skills stay out. On a native conversation the menu is DSH's again. (The AAID source is populated from the agent's own command catalog.)
- **Queue, steer, usage, rewind.** Prompts waiting in the daemon surface in a dock you can withdraw or promote; a message sent mid-turn follows your configured active-turn behavior; the finished turn shows the agent's own metrics, and a rewind can target a completed turn.
- **A settings page that tells the truth, and a daemon you can drive.** Daemon connection state and transport, daemon URL, Paseo home, enabled-agent mode and list, active-turn behavior, connect-on-start, idle timeout, default modes, and the newest diagnostics. On a local install the same page starts, stops, restarts and reloads the Paseo daemon, tails its log, and explains every refusal instead of failing silently.
- **Original-color agent marks, cleaned up after lock.** The composer trigger and agent picker carry each vendor's original-color mark (vendored Lobe Icons, embedded — no CDN at runtime); once the first turn starts, the agent section leaves the menu entirely and only model and thinking remain. Verified by `agent.agent-picker` ([screenshot](docs/acceptance/images/agent.agent-picker--echo.png)).
- **Phone width follows DSH's compact chrome.** The agent/model and mode chips collapse to their glyphs, header actions drop their words, and the context reading becomes one thin line. Verified at 390×844 by `layout.narrow` ([screenshot](docs/acceptance/images/layout.narrow--echo.png)).
- **Provider sub-agents as real child sessions.** Each provider sub-agent becomes a genuine DSH child session you can open from the header footer. Opening one goes through the shell's `aaid:open-session` event — there is no direct navigation API in this bundle.

## Requirements

| Component | Version |
| --- | --- |
| DSH (the `web` app) | `0.3.0-rc.4` |
| Paseo | `0.22.3` (daemon and vendor CLIs installed and authenticated as usual) |
| Node.js | `24.22.3+` |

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

   Installing only adds the dependency; activating it as a bundle is this entry in the profile manifest (one bundle row — the preset ships inside the same bundle):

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

1. Settings → confirm the agents you want are offered (see *Configuration*).
2. New session → choose the preset **AAID 模式**.
3. Pick the agent and model in the composer and send a prompt.

The plugin finds the daemon at `daemonUrl`. For a local daemon it dials the private owner socket published in `paseo.pid` (Unix socket or Windows pipe), which 0.22 uses instead of a password on loopback. Remote daemons authenticate with the configured credential.

## Build and test

```bash
npm run build   # typecheck + build
npm test        # unit tests (node --test test/*.test.mjs)
```

## Configuration

Deployment defaults live in the plugin's config row. The settings page writes user overrides to `$DSH_HOME/all-agents-in-dsh/settings.v1.json`, applied over those defaults at startup; a save never edits the profile, so it cannot remount the plugin row or drop a live turn.

| Setting | Default | Meaning |
| --- | --- | --- |
| `daemonUrl` | `127.0.0.1:6767` | Daemon address: `host:port`, a `ws://` URL, or a Unix socket path. *Volatile* |
| `hosts` | `[]` | Additional daemon addresses for multi-host deployments |
| `daemonPasswordEnv` | `PASEO_PASSWORD` | Environment variable holding the daemon password; empty means "no password" (a local daemon still authenticates with its credential file) |
| `paseoHome` | *(auto)* | Paseo home directory; empty resolves `$PASEO_HOME`, then `~/.paseo` |
| `daemonBin` | `paseo` | CLI used for local daemon control. *Volatile* |
| `daemonControlEnabled` | `true` | Allow the GUI to start/stop/restart/reload a local daemon. *Volatile* |
| `daemonControlTimeoutMs` | `20000` | How long one control verb may take before it is terminated. *Volatile* |
| `enabledAgentsMode` | `all-ready` | `all-ready` offers every provider the daemon reports as ready and ignores `enabledAgents`; `selected` offers exactly the listed kinds (an empty list offers none) |
| `enabledAgents` | `[]` | Agent kinds to offer in `selected` mode, by Paseo provider id. *Volatile* |
| `defaultModes` | `{}` | Default Paseo mode per agent kind, used when a session opens a new agent |
| `activeTurnBehavior` | `queue` | How a plain-text message sent while an external turn is running reaches the live agent: `steer` injects it now, `queue` holds it for the current turn's next step. `interrupt` still only cancels the turn and leaves the message pending |
| `allowMidChatProviderSwitch` | `false` | Accepted and surfaced in settings; the composer still locks a started Session to its bound provider, so this value does not enable a switch yet |
| `connectOnStart` | `true` | Connect to the daemon when the Host starts instead of on the first session |
| `turnIdleTimeoutMs` | `900000` | How long one external turn may stay silent before it is reported as stalled |

`AAID_PASEO_URL` and `AAID_ENABLED_AGENTS` override `daemonUrl` and `enabledAgents` for a container or a CI job that knows these facts before any profile exists.

> Older profiles may still carry `pendingAnswerTimeoutMs`, `maxParallelToolCalls`, `showPlan` and `showNotices`. The rewritten interaction bridge has no card-switching timeout and there is no DSH tool execution to parallelize, so those fields no longer change behaviour; the plan always projects into the native checklist and notices are always recorded.

## Security

- Host ↔ browser traffic rides DSH's authenticated connection channel (`/aaid` RPC plus the `/api/aaid/stream` SSE route) — there is no plugin HTTP server and no loopback trust shortcut.
- Daemon credentials are resolved per dial (stored record → environment → local credential file), re-read every attempt because the token rotates on daemon start, and never written to logs or state files.
- Diagnostics log connection and protocol facts, never your prompt text or attachment bytes. (Provider notices/errors are logged with their message text.)

## Known limits

- **No DSH tools for external agents.** The AAID preset mounts no first-party tools, skills, instructions or harness context. The agent works with its own tools in its own process; nothing is injected (`presets/aaid.patch.yml`).
- **No `aaid-<provider>` model routes.** There is exactly one invisible route, `aaid`, and it advertises zero models. Old sessions that mention legacy `aaid-<kind>` routes resolve only through the legacy constants kept for compatibility — new code must not mint them.
- **Subagent navigation prefers `uiWorkspace.openSession`.** When that service is absent, the footer dispatches `aaid:open-session` with the child session id; if neither path is available, the row is inert.
- **No changes tab.** There is no file-changes surface in this bundle yet.
- **Settings overrides are a separate file.** They live in `$DSH_HOME/all-agents-in-dsh/settings.v1.json`, not in the profile patch; a deployment can still use the config row to seed defaults for a new install.
- **Local daemon control needs the Paseo CLI.** A Desktop-managed daemon is read-only here; the page reports the refusal instead of fighting the Desktop app.
- **Slash commands come from the agent.** On an AAID session the `/` menu is isolated to the AAID source, populated from the external agent's own command catalog; picking a row inserts `/name` for the agent to interpret.
- **Goal/todo tooling of DSH itself stays out of AAID sessions** — only the agent's own plan is projected, as `todo/write`.

## Documentation

| Document | What it covers |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Module map, turn data flow and event ownership |
| [docs/DETAIL.md](docs/DETAIL.md) · [中文](docs/DETAIL.zh.md) | The plugin detail page |
| [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) · [中文](docs/ACCEPTANCE.zh.md) | How "it works" is proven |
| [docs/research/](docs/research/README.md) | The source study behind the design |

## License

MIT — see [LICENSE](LICENSE). Trademarks named in this project belong to their owners; see [NOTICE](NOTICE).
