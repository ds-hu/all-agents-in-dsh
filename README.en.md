# All Agents in DSH

**Chat with Codex, Claude Code and other coding agents inside DeepSeek Harness — in DSH's own chat UI.**

[中文](README.md) · [Architecture](docs/ARCHITECTURE.md) · [Acceptance](docs/ACCEPTANCE.md)

![All Agents in DSH](docs/preview.jpg)

Pick an external agent and a model right in the composer. Its turn streams into DSH's native conversation: markdown, collapsed reasoning, DSH tool cards, the shipped todo checklist and notices. The plugin supplies the content; DSH draws every row.

![Pick an external agent in DSH's composer](docs/acceptance/images/agent.agent-picker--echo.png)

![External agent calls render as native DSH tool cards](docs/acceptance/images/agent.tools--echo.png)

![Settings: embedded engine, agent selection and diagnostics](docs/acceptance/images/settings.page--all.png)

> Chinese is the default README; [English](README.en.md) mirrors it.

## What you get

- **One bundle, one preset.** Installing the bundle adds a single row to your profile and the **AAID 模式** preset to the mode chooser. No second install step, no copied preset directory.
- **The agent's real controls in its own seats.** An AAID conversation lists *that agent's* models, modes and thinking options in the composer's own controls. DSH's model and permission seats are emptied while an AAID conversation is staged, so native sessions keep their shipped selectors untouched — there is no global seat takeover.
- **The silent `aaid` route is never selectable.** Internally the session binds a route named `aaid` whose model list is always empty. It never appears in the model picker or `/model`, and it is refused as the process-wide default model. It exists only so DSH's preflights pass; the real turn is driven by the preset, not by a model call.
- **Embedded Paseo Agent core, zero manual daemon setup.** The plugin runs Paseo's pure Agent core in-process (`lib/paseo-engine.mjs`, bundled straight from the pinned `@getpaseo/server` devDependency). Users never need to install or start `paseo daemon`, and remote-host/multi-host/password plumbing is gone. Engine state is isolated in `$DSH_HOME/all-agents-in-dsh/engine/`, and all 7 built-in `*-provider` plugins are included.
- **Zero default injection.** Paseo tools, MCP servers, appended system prompts, and bundled orchestration skills are disabled and excluded at bundle time — nothing is written into `~/.{agents,claude,codex,gemini}/skills`, keeping behavior aligned with running each CLI directly. Workspace project-resource approval fails closed when unresolved. When OpenCode is enabled, Paseo's internal loopback-only bridge (`127.0.0.1:0`) runs with zero Paseo tool injection.
- **Native tool cards.** Shell, read, edit, write, search and fetch calls from the agent render as DSH's own cards with live status (`running` → `completed` / `failed` / `canceled`). Five Paseo-only kinds (`paseo_mcp`, `paseo_plan`, `paseo_subagent`, `paseo_tool`, `paseo_worktree_setup`) get their own cards. The agent's plan is written as DSH's own `todo/write` event, so the shipped checklist dock renders it and it survives a reload.
- **Attachments that actually arrive.** Images go to the agent as images and files are uploaded to it, read from the claimed message itself — history is never rescanned.
- **Approvals on DSH's native question card.** A permission, plan, question or mode-change request from the agent becomes one DSH user question, answered back to the agent by its own action id. There is no timeout that switches cards behind your back: a request settles only when you answer, cancel, or the turn ends.
- **`/something` means the agent.** While an AAID conversation is staged, the composer's `/` menu shows only AAID's own source; DSH's packaged skills stay out. On a native conversation the menu is DSH's again. (The AAID source is populated from the agent's own command catalog.)
- **Queue, steer, usage, rewind.** Prompts waiting in the engine surface in a dock you can withdraw or promote; a message sent mid-turn follows your configured active-turn behavior; the finished turn shows the agent's own metrics, and a rewind can target a completed turn.
- **A settings page that tells the truth.** Shows embedded engine status, engine version, isolated data dir, loaded built-in provider plugin count, enabled-agent mode and toggles, default agent/mode, active-turn behavior, idle timeout, a Refresh agents button, and the newest diagnostics.
- **Original-color agent marks, cleaned up after lock.** The composer trigger and agent picker carry each vendor's original-color mark (vendored Lobe Icons, embedded — no CDN at runtime); once the first turn starts, the agent section leaves the menu entirely and only model and thinking remain. Verified by `agent.agent-picker` ([screenshot](docs/acceptance/images/agent.agent-picker--echo.png)).
- **Phone width follows DSH's compact chrome.** The agent/model and mode chips collapse to their glyphs, header actions drop their words, and the context reading becomes one thin line. Verified at 390×844 by `layout.narrow` ([screenshot](docs/acceptance/images/layout.narrow--echo.png)).
- **Provider sub-agents as real child sessions.** Each provider sub-agent becomes a genuine DSH child session you can open from the session activity panel. Navigation prefers `uiWorkspace.openSession`, falling back to `aaid:open-session` only when that service is unavailable.

## Requirements

| Component | Version |
| --- | --- |
| DSH (the `web` app) | `0.3.0-rc.4`, `0.3.0-rc.5`, `0.4.0-rc.1` |
| Paseo Agent core | `0.22.3` (embedded into `lib/paseo-engine.mjs`; vendor CLIs installed and authenticated as usual) |
| Node.js | `24.22.3+` |

## Install

1. **Install the plugin.** Open DSH's plugin page, find `all-agents-in-dsh` and install the bundle. The CLI equivalent:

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

2. **Install and sign in to the vendor CLIs you want** (e.g. `codex`, `claude`). You do **not** need to install or start a Paseo daemon.

3. **Reload DSH** and open the plugin's settings page.

## Three steps to your first turn

1. Settings → confirm the embedded engine is ready and the agents you want are offered (see *Configuration*).
2. New session → choose the preset **AAID 模式**.
3. Pick the agent and model in the composer and send a prompt.

## Resume a session or switch agents

In an empty AAID session, select the working directory and agent. Open the model menu at the bottom right of the composer and choose **Resume a session** for that agent. Search loaded sessions by title or ID. AAID lists up to 100 entries per page from a scan of up to 500 recent sessions, subject to provider limits. It filters by directory and excludes sessions already linked in DSH. The agent keeps its previous context. DSH shows new messages from this point on.

Enable mid-chat switching in settings to hand the next message to a different agent. Cancel a pending switch above the composer before sending. A new branch shows which turn its context comes from and keeps that context if you change models or agents before the first send.

- Use **+ → File** for the DSH file picker. Agent and model menus offer native search when there are at least six entries.
- Open a queued message to read it in full and confirm immediate interruption if needed. Agents with steering support also accept a direct mid-turn instruction.
- Click the usage indicator below the composer to see reported input, cached input, output, cost and remaining context. Cached input is part of the input total.

## Build, test, and upgrade Paseo

```bash
npm run build   # build lib/paseo-engine.mjs + Host tsc + Client tsdown
npm test        # unit tests (node --test test/*.test.mjs)
```

**Upgrading Paseo (3 steps):**

1. Bump `@getpaseo/server` and `@getpaseo/protocol` together in `package.json` `devDependencies` (versions must match) and sync `package-lock.json`.
2. Run `npm run build` (or push to GitHub Actions). Every `@paseo-internal/*` reference lives in `scripts/paseo-engine/entry.ts`; any upstream API or `opencode/bridge.js` layout change fails loudly at build or test time.
3. Review `lib/paseo-engine.meta.json` and confirm all zero-injection and forbidden-module tests stay green.

## Configuration

Deployment defaults live in the plugin's config row. The settings page writes user overrides to `$DSH_HOME/all-agents-in-dsh/settings.v1.json`, applied over those defaults at startup; a save never edits the profile, so it cannot remount the plugin row or drop a live turn. Legacy keys (`daemonUrl`, `hosts`, `paseoHome`, `credentialRef`, `connectOnStart`, etc.) in existing files are ignored.

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabledAgentsMode` | `all-ready` | `all-ready` offers every provider the engine reports as ready and ignores `enabledAgents`; `selected` offers exactly the listed kinds (an empty list offers none) |
| `enabledAgents` | `[]` | Agent kinds to offer in `selected` mode, by Paseo provider id. *Volatile* |
| `defaultAgent` | *(unset)* | Default agent selected for new sessions |
| `defaultModes` | `{}` | Default Paseo mode per agent kind, used when a session opens a new agent |
| `activeTurnBehavior` | `queue` | How a plain-text message sent while an external turn is running reaches the live agent: `steer` injects it now, `queue` holds it until the running turn ends, `interrupt` cancels and replaces |
| `allowMidChatProviderSwitch` | `false` | Allow switching agents mid-conversation with handoff context |
| `turnIdleTimeoutMs` | `900000` | How long one external turn may stay silent before it is reported as stalled |

`AAID_ENABLED_AGENTS` overrides `enabledAgents` for a container or CI job that knows the list before any profile exists.

> Older profiles may still carry `pendingAnswerTimeoutMs`, `maxParallelToolCalls`, `showPlan` and `showNotices`. The rewritten interaction bridge has no card-switching timeout and there is no DSH tool execution to parallelize, so those fields no longer change behaviour; the plan always projects into the native checklist and notices are always recorded.

## Security

- Host ↔ browser traffic rides DSH's authenticated connection channel (`/aaid` RPC plus the `/api/aaid/stream` SSE route) — the embedded engine runs in-process with no external daemon port (OpenCode optionally uses a loopback-only `127.0.0.1:0` bridge with zero injected tools) and no plugin HTTP server.
- Engine data is isolated under `$DSH_HOME/all-agents-in-dsh/engine/`; `~/.paseo` and `~/.{agents,claude,codex,gemini}/skills` are never touched.
- Diagnostics log engine lifecycle and protocol facts, never your prompt text or attachment bytes. (Provider notices/errors are logged with their message text.)

## Known limits

- **No DSH tools for external agents.** The AAID preset mounts no first-party tools, skills, instructions or harness context. The agent works with its own tools in its own process; nothing is injected (`presets/aaid.patch.yml`).
- **No `aaid-<provider>` model routes.** There is exactly one invisible route, `aaid`, and it advertises zero models. Old sessions that mention legacy `aaid-<kind>` routes resolve only through the legacy constants kept for compatibility — new code must not mint them.
- **Subagent navigation prefers `uiWorkspace.openSession`.** When that service is absent, the footer dispatches `aaid:open-session` with the child session id; if neither path is available, the row is inert.
- **No changes tab.** There is no file-changes surface in this bundle yet.
- **Settings overrides are a separate file.** They live in `$DSH_HOME/all-agents-in-dsh/settings.v1.json`, not in the profile patch; a deployment can still use the config row to seed defaults for a new install.
- **Slash commands come from the agent.** On an AAID session the `/` menu is isolated to the AAID source, populated from the external agent's own command catalog; picking a row inserts `/name` for the agent to interpret.
- **Goal/todo tooling of DSH itself stays out of AAID sessions** — only the agent's own plan is projected, as `todo/write`.

## Documentation

| Document | What it covers |
| --- | --- |
| [Capability Ledger](docs/refactor/CAPABILITY-LEDGER.md) | PR 01–18 Actions links, R1–R10 fixes, and honest Echo vs real-provider status |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Module map, turn data flow and event ownership |
| [docs/DETAIL.md](docs/DETAIL.md) · [中文](docs/DETAIL.zh.md) | The plugin detail page |
| [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) · [中文](docs/ACCEPTANCE.zh.md) | How "it works" is proven |
| [docs/research/](docs/research/README.md) | The source study behind the design |

## License

MIT — see [LICENSE](LICENSE). Trademarks named in this project belong to their owners; see [NOTICE](NOTICE).
