# Changelog

## 0.5.0 — DeepSeek Harness 0.3 / Paseo 0.22

This release moves the bundle to DSH `0.3.0-rc.4` and Paseo `0.22.3`. It is a
coordination release rather than a feature-only bump: the daemon connection and
the client UI both use the new native seams.

### Requirements

- DSH `0.3.0-rc.4` (Node `^24.22.3 || >=26.13.1`).
- Paseo `0.22.3`.
- React 19.3 and Cordis 4.2, matching DSH.

### Daemon connection and control

- A local daemon is reached through the private owner endpoint published in
  `paseo.pid` (Unix socket or Windows pipe). Paseo 0.22.3 does not accept a
  local credential on TCP; the old `localCredential` callback is gone.
- The plugin falls back to `worker-owner-endpoint.json` for old supervisors and
  to the pid-guarded legacy credential only for a pre-IPC daemon. An owner
  connection failure never downgrades to TCP.
- New local daemon controller: `start`, `stop`, `restart` and `reload` through
  `paseo --json daemon … --home <path>`, with a bounded timeout, process-tree
  termination, Desktop-managed/disabled refusals, redacted log tailing and a
  persisted last-action result.
- `daemon.get/start/stop/restart/reload/logs` RPCs and `daemon` SSE frames; the
  ready frame now carries an epoch so a reloaded Host is distinguishable.

### Settings

- Settings overrides are saved to
  `$DSH_HOME/all-agents-in-dsh/settings.v1.json` and survive a restart. They
  shadow the deployment row's defaults; a save never edits the profile patch, so
  it cannot remount the plugin row or drop a live turn.
- New settings: Paseo home, daemon binary, local daemon control switch, control
  timeout, credential record name and default agent.
- The settings page reports connection transport, owner endpoint presence,
  Desktop management, log path and every control refusal reason.

### Paseo protocol

- Model/mode/thinking/option writes go through `applyAgentConfig` with
  `expectedProvider`, preventing a cross-provider write on a stale handle.
- Active-turn steering is gated on `capabilities.supportsActiveTurnSteering`;
  providers without it fall back to queueing instead of replacing the turn.
- Provider subagents: `listProviderSubagents({includeArchived})`,
  `archiveProviderSubagents`, `unarchiveAgent` and the
  `provider_subagent_archive` client capability. Detach, archive and restore are
  wired through `subagents.detach`/`archive`/`unarchive`.
- Empty sessions can list recent provider sessions and import one as a Paseo
  agent (`import.recent`, `import.apply`).

### Client UI

- DSH's own React atoms are the only UI dependency: buttons, state dots, dialogs
  and segmented controls come from
  `@deepseek-ai/dsh-client-ui-primitives/client` through the single
  `src/client/ui/dsh-ui.ts` adapter.
- The client manifest declares that package in `dsh.client.inject` and the
  bundle keeps it external.

### Fixed

- `ToolCallId` imports from the DSH 0.3 location.
- Approval intent uses `remember: {approve, reject}`.
- Paseo 0.22 `legacyLocalCredential` replaced the removed callback.
- The SSE exact route is registered under its full `/api/aaid/stream` path.
- Settings saves are file-backed: persisting a Paseo home or default agent no
  longer remounts the Host row mid-session.

### Still not enabled

- Mid-conversation provider switching is protocol- and adapter-wired but the
  composer does not offer it; `allowMidChatProviderSwitch` remains a stored
  preference only.
- `lastSettledTurnId` and provider `sessionMetrics` are not yet projected into
  the DSH conversation.
- Settings still use the plugin's own grouped form instead of DSH's
  `SettingsForm`; the native form is future work.
