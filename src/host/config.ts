/**
 * Deployment-owned configuration of the All-Agents-in-DSH bundle.
 *
 * Everything here is a **deployment** fact a profile patch may set: which
 * Paseo daemon to talk to, which external agents this installation offers, and
 * the bindings between a DSH Session and an external agent process. Runtime
 * session state (which agent a Session is bound to, tool results in flight)
 * lives in memory and in the Session log, never here.
 *
 * The settings page writes its user overrides to
 * `$DSH_HOME/all-agents-in-dsh/settings.v1.json`, so this row only supplies
 * deployment defaults and a save never edits the profile patch. Every field
 * the page can change is still `.volatile()`, so a deployment that does patch
 * one while the plugin runs reconciles it without remounting the row.
 *
 * Two of them also accept an environment override (`AAID_PASEO_URL`,
 * `AAID_ENABLED_AGENTS`). Both are deployment facts a container or a CI job knows
 * before any profile exists, and neither is user state, so an environment
 * default is the honest place for them: it keeps an automated run from having to
 * guess where a profile stores its settings.
 *
 * @module all-agents-in-dsh/host/config
 */

import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cosmokit'

/** Deployment configuration of one AAID bundle installation. */
export interface Config {
  /**
   * Paseo daemon address: `host:port`, a full `ws://` URL, or a Unix socket
   * path. The default matches Paseo's own daemon.
   *
   * Volatile: the settings page writes it and the Host reconnects without
   * remounting the row, so it is read through `get()`.
   */
  daemonUrl: Volatile<string>
  /**
   * Additional Paseo daemon addresses, in the same forms as `daemonUrl`.
   * Empty means the Host pool uses only `daemonUrl`; a non-empty list is the
   * full set of additional hosts to keep connected (multi-host deployments).
   */
  hosts: string[]
  /**
   * Environment variable holding the daemon password. Empty means "no
   * password"; a local daemon authenticates with its own credential file
   * instead, which the plugin reads from the Paseo home directory.
   */
  daemonPasswordEnv: string
  /**
   * Paseo home directory. Empty resolves `$PASEO_HOME`, then `<home>/.paseo` —
   * the same order the `paseo` CLI uses.
   */
  paseoHome: Volatile<string>
  /**
   * `paseo` executable used for local daemon control. A bare name resolves
   * through `PATH`; an absolute path is used verbatim.
   */
  daemonBin: Volatile<string>
  /**
   * Whether the settings page may start, stop, restart, and reload the local
   * daemon. Off leaves the daemon panel read-only (the default is on, because
   * the Daemon panel is this bundle's primary local capability).
   */
  daemonControlEnabled: Volatile<boolean>
  /** Longest one daemon control verb may run before the GUI reports a timeout, in milliseconds. */
  daemonControlTimeoutMs: Volatile<number>
  /**
   * `ctx.credentials` record name holding the daemon token. The value never
   * appears in configuration, a response, or a log line.
   */
  credentialRef: Volatile<string>
  /**
   * External agent kinds this installation offers, by Paseo provider id
   * (`codex`, `claude`, `opencode`, `pi`, `omp`, `copilot`, `muse`, …).
   *
   * Read together with `enabledAgentsMode`: in `'all-ready'` mode this list is
   * ignored and every ready provider is offered; in `'selected'` mode only
   * these kinds are offered (an empty list offers none — it never falls back
   * to all-ready).
   *
   * Volatile: this is the one switch the plugin's settings page edits, and it
   * must take effect for the next session without a restart.
   */
  enabledAgents: Volatile<string[]>
  /**
   * How `enabledAgents` is interpreted: `'all-ready'` offers every provider
   * the daemon reports as ready and ignores `enabledAgents`; `'selected'`
   * offers exactly `enabledAgents` (empty offers none).
   */
  enabledAgentsMode: Volatile<'all-ready' | 'selected'>
  /**
   * Default Paseo mode per agent kind, used when a Session starts a new
   * external agent. A Session's live mode wins after that.
   */
  defaultModes: Volatile<Record<string, string>>
  /** Paseo provider id a new Session prefers; empty means "first ready". */
  defaultAgent: Volatile<string>
  /**
   * What happens to a plain-text message sent while the external agent is
   * mid-turn: `'steer'` folds it into the running turn, `'queue'` asks the
   * daemon to wait for the next turn. `'interrupt'` is reserved for a later
   * pass: today the message stays pending in the DSH inbox and runs as the
   * next native turn. Messages with images/files stay on that native path.
   */
  activeTurnBehavior: Volatile<'steer' | 'queue' | 'interrupt'>
  /**
   * Allow switching the provider of a session that already has an external
   * agent (the Paseo provider-switch handoff). Default `false`: mid-chat
   * provider switches stay disabled unless the deployment opts in.
   */
  allowMidChatProviderSwitch: Volatile<boolean>
  /** Connect to the daemon at Host start instead of on the first Session. */
  connectOnStart: Volatile<boolean>
  /** How long a single external turn may stay silent before the Host reports it as stalled, in milliseconds. */
  turnIdleTimeoutMs: Volatile<number>
  /**
   * Kept for compatibility with older profiles; the current interaction
   * bridge (`ctx.userQuestions.ask`) has no timeout and never switches a
   * pending card over to another card on its own, so this value no longer
   * changes behaviour. Historically: how long a published pending card may
   * hold a request before DSH's own question card takes over, in
   * milliseconds; `0` waits for the browser forever.
   */
  pendingAnswerTimeoutMs: number
  /** Maximum parallel synthetic tool executions DSH may schedule for one batch. */
  maxParallelToolCalls: number
  /**
   * Project the external agent's plan (todo list) into DSH's own checklist.
   *
   * Writing `todo/write` makes the shipped composer dock the live list, which is
   * also the only form that survives a reload; turning this off stops the
   * projection instead of drawing a second, private list.
   */
  showPlan: boolean
  /** Attach connection, mode and notice rows as durable `aaid/notice` Session events. */
  showNotices: boolean
}

/** Environment variable that overrides the daemon address. */
const ENV_DAEMON_URL = 'AAID_PASEO_URL'

/** Environment variable that overrides the offered agent list (`codex,claude`). */
const ENV_ENABLED_AGENTS = 'AAID_ENABLED_AGENTS'

/**
 * Read a comma-separated agent list from the environment.
 *
 * @param value - raw variable value.
 * @returns trimmed, non-empty entries; empty when unset.
 */
function parseAgentList(value: string | undefined): string[] {
  if (value === undefined) return []
  return value.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0)
}

/** Runtime schema: every field has a default so an empty patch row is usable. */
const schema = z.object({
  daemonUrl: z.string().default(process.env[ENV_DAEMON_URL] ?? '127.0.0.1:6767').volatile(),
  hosts: z.array(z.string()).default([]),
  daemonPasswordEnv: z.string().default('PASEO_PASSWORD'),
  paseoHome: z.string().default('').volatile(),
  daemonBin: z.string().default('paseo').volatile(),
  daemonControlEnabled: z.boolean().default(true).volatile(),
  daemonControlTimeoutMs: z.number().step(1).min(1_000).max(5 * 60_000).default(20_000).volatile(),
  credentialRef: z.string().default('paseo-daemon-token').volatile(),
  enabledAgents: z.array(z.string()).default(parseAgentList(process.env[ENV_ENABLED_AGENTS])).volatile(),
  enabledAgentsMode: z.union(['all-ready', 'selected']).default('all-ready').volatile(),
  defaultModes: z.dict(z.string()).default({}).volatile(),
  defaultAgent: z.string().default('').volatile(),
  activeTurnBehavior: z.union(['steer', 'queue', 'interrupt']).default('queue').volatile(),
  allowMidChatProviderSwitch: z.boolean().default(false).volatile(),
  connectOnStart: z.boolean().default(true).volatile(),
  turnIdleTimeoutMs: z.number().step(1).min(1_000).default(15 * 60 * 1_000).volatile(),
  pendingAnswerTimeoutMs: z.number().step(1).min(0).default(120_000),
  maxParallelToolCalls: z.number().step(1).min(1).max(32).default(8),
  showPlan: z.boolean().default(true),
  showNotices: z.boolean().default(true),
})

/**
 * Read one configuration value that the schema may have wrapped in
 * `Volatile` for hot reload.
 *
 * Every field the settings page writes is `.volatile()`, so editing a value
 * commits it into the running row instead of restarting the plugin (and with
 * it every live session). The exported {@link Config} type is the plain
 * interface — callers never see a wrapper — so this accessor is the one place
 * that knows about the wrapper.
 *
 * @param value - raw configuration field, plain or `Volatile`.
 * @returns the effective plain value.
 */
export function liveValue<T>(value: T | Volatile<T>): T {
  if (value !== null && typeof value === 'object' && typeof (value as Volatile<T>).get === 'function') {
    return (value as { get(): T }).get()
  }
  return value as T
}

/**
 * The row's schema.
 *
 * Every settings-page field is declared volatile so a save commits in place
 * (see {@link liveValue}); fields a profile sets for deployment only stay
 * ordinary and keep the normal restart-on-change lifecycle.
 */
export const Config = schema as unknown as z<Config>
