/**
 * Deployment-owned configuration of the All-Agents-in-DSH bundle.
 *
 * Because the Paseo agent core runs embedded inside this plugin with an
 * isolated data directory under `$DSH_HOME/all-agents-in-dsh/engine`, there are
 * no daemon URLs, CLI paths, passwords, or multi-host entries here.
 *
 * The settings page writes user overrides to
 * `$DSH_HOME/all-agents-in-dsh/settings.v1.json`, so this row only supplies
 * deployment defaults.
 *
 * @module all-agents-in-dsh/host/config
 */

import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cosmokit'

/** Deployment configuration of one AAID bundle installation. */
export interface Config {
  /**
   * External agent kinds this installation offers, by Paseo provider id
   * (`codex`, `claude`, `opencode`, `pi`, `omp`, `copilot`, `antigravity`, …).
   */
  enabledAgents: Volatile<string[]>
  /**
   * `'all-ready'` offers every ready provider and ignores `enabledAgents`;
   * `'selected'` offers exactly `enabledAgents` (empty offers none).
   */
  enabledAgentsMode: Volatile<'all-ready' | 'selected'>
  /** Default Paseo mode per agent kind when starting a new session. */
  defaultModes: Volatile<Record<string, string>>
  /** Paseo provider id a new Session prefers; empty means "first ready". */
  defaultAgent: Volatile<string>
  /** What happens to a message sent while the external agent is mid-turn. */
  activeTurnBehavior: Volatile<'steer' | 'queue' | 'interrupt'>
  /** Allow switching the provider of a session that already has an agent. */
  allowMidChatProviderSwitch: Volatile<boolean>
  /** How long a single external turn may stay silent before timing out (ms). */
  turnIdleTimeoutMs: Volatile<number>
  /** Project the external agent's plan (todo list) into DSH's own checklist. */
  showPlan: boolean
  /** Attach connection, mode and notice rows as durable `aaid/notice` events. */
  showNotices: boolean
}

/** Environment variable that overrides the offered agent list (`codex,claude`). */
const ENV_ENABLED_AGENTS = 'AAID_ENABLED_AGENTS'

function parseAgentList(value: string | undefined): string[] {
  if (value === undefined) return []
  return value.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0)
}

/** Runtime schema: every field has a default so an empty patch row is usable. */
const schema = z.object({
  enabledAgents: z.array(z.string()).default(parseAgentList(process.env[ENV_ENABLED_AGENTS])).volatile(),
  enabledAgentsMode: z.union(['all-ready', 'selected']).default('all-ready').volatile(),
  defaultModes: z.dict(z.string()).default({}).volatile(),
  defaultAgent: z.string().default('').volatile(),
  activeTurnBehavior: z.union(['steer', 'queue', 'interrupt']).default('queue').volatile(),
  allowMidChatProviderSwitch: z.boolean().default(false).volatile(),
  turnIdleTimeoutMs: z.number().step(1).min(1_000).default(15 * 60 * 1_000).volatile(),
  showPlan: z.boolean().default(true),
  showNotices: z.boolean().default(true),
})

/** Read a plain or `Volatile`-wrapped configuration value. */
export function liveValue<T>(value: T | Volatile<T>): T {
  if (value !== null && typeof value === 'object' && typeof (value as Volatile<T>).get === 'function') {
    return (value as { get(): T }).get()
  }
  return value as T
}

/** Row configuration schema. */
export const Config = schema as unknown as z<Config>
