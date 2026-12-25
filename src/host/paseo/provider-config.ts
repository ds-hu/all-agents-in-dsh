/**
 * Provider runtime override validation and opt-in read-only import from an
 * existing `~/.paseo/config.json`.
 *
 * Keeps provider configuration cleanly separated from `SettingsStore` and the
 * coordinator, and guarantees AAID never writes to or modifies `~/.paseo`.
 *
 * @module all-agents-in-dsh/host/paseo/provider-config
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { EmbeddedProviderOverride } from './engine-contract.js'

/** Result of a read-only import from a legacy Paseo `config.json`. */
export interface LegacyPaseoImportResult {
  readonly sourcePath: string
  readonly providerOverrides: Record<string, EmbeddedProviderOverride>
  readonly importedProviders: readonly string[]
  readonly skippedProviders: readonly string[]
}

/** Keys that must never enter provider options via overrides, imports, or drafts. */
export const FORBIDDEN_INJECTION_OPTION_KEYS: ReadonlySet<string> = new Set([
  'mcpServers',
  'mcpBaseUrl',
  'systemPrompt',
  'appendSystemPrompt',
  'paseoToolsEnabled',
  'paseoToolCatalogFactory',
  'orchestrationSkills',
  'autoApprove',
  'dangerouslySkipPermissions',
  'permissionModeOverride',
])

/** Strip any key capable of injecting prompts, MCP servers, orchestration, or auto-approval. */
export function stripForbiddenOptionKeys(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_INJECTION_OPTION_KEYS.has(key)) continue
    out[key] = value
  }
  return out
}

/** Keys that ordinary session options may never override (`cwd` / `worktreePath`). */
export const FORBIDDEN_SESSION_OPTION_KEYS: ReadonlySet<string> = new Set([
  ...FORBIDDEN_INJECTION_OPTION_KEYS,
  'cwd',
  'worktreePath',
])

/** Strip forbidden injection keys and path-override keys from session options. */
export function stripUnsafeSessionOptionKeys(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_SESSION_OPTION_KEYS.has(key)) continue
    out[key] = value
  }
  return out
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringRecordOf(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key.length > 0 && typeof entry === 'string') out[key] = entry
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function stringArrayOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.filter((item): item is string => typeof item === 'string' && item.length > 0)
  return items.length > 0 ? items : undefined
}

/** Validate and strip one untrusted provider override entry. */
export function normalizeProviderOverride(raw: unknown): EmbeddedProviderOverride | undefined {
  if (!isRecord(raw)) return undefined
  const out: {
    extends?: string
    label?: string
    description?: string
    enabled?: boolean
    command?: string[]
    env?: Record<string, string>
    disallowedTools?: string[]
    models?: unknown[]
    additionalModels?: unknown[]
    options?: Record<string, unknown>
  } = {}
  if (typeof raw['extends'] === 'string' && raw['extends'].trim().length > 0) out.extends = raw['extends'].trim()
  if (typeof raw['label'] === 'string' && raw['label'].trim().length > 0) out.label = raw['label'].trim()
  if (typeof raw['description'] === 'string') out.description = raw['description']
  if (typeof raw['enabled'] === 'boolean') out.enabled = raw['enabled']
  const command = stringArrayOf(raw['command'])
  if (command !== undefined) out.command = command
  const env = stringRecordOf(raw['env'])
  if (env !== undefined) out.env = env
  const disallowedTools = stringArrayOf(raw['disallowedTools'])
  if (disallowedTools !== undefined) out.disallowedTools = disallowedTools
  if (Array.isArray(raw['models'])) out.models = raw['models']
  if (Array.isArray(raw['additionalModels'])) out.additionalModels = raw['additionalModels']
  if (isRecord(raw['options'])) {
    const sanitized = stripForbiddenOptionKeys(raw['options'])
    if (Object.keys(sanitized).length > 0) out.options = sanitized
  }
  if (Object.keys(out).length === 0) return undefined
  return out
}

/** Validate a map of provider id → override entry. */
export function normalizeProviderOverrides(raw: unknown): Record<string, EmbeddedProviderOverride> {
  if (!isRecord(raw)) return {}
  const out: Record<string, EmbeddedProviderOverride> = {}
  for (const [providerId, entry] of Object.entries(raw)) {
    const id = providerId.trim()
    if (id.length === 0) continue
    const normalized = normalizeProviderOverride(entry)
    if (normalized !== undefined) out[id] = normalized
  }
  return out
}

/** Resolve the default legacy Paseo home path without mutating anything. */
export function resolveLegacyPaseoHome(explicitHome?: string): string {
  const raw = explicitHome?.trim()
  if (raw && raw.length > 0) {
    if (raw === '~') return homedir()
    if (raw.startsWith('~/')) return join(homedir(), raw.slice(2))
    return resolve(raw)
  }
  return join(homedir(), '.paseo')
}

/** Convert legacy `providerSettings` entry (`{ command: { mode, argv }, env }`) when present. */
function fromLegacyRuntimeEntry(raw: unknown): EmbeddedProviderOverride | undefined {
  if (!isRecord(raw)) return undefined
  const commandRaw = raw['command']
  let command: string[] | undefined
  if (Array.isArray(commandRaw)) {
    command = stringArrayOf(commandRaw)
  } else if (isRecord(commandRaw)) {
    if (commandRaw['mode'] === 'replace') command = stringArrayOf(commandRaw['argv'])
    else if (commandRaw['mode'] === 'append') return undefined
  }
  const env = stringRecordOf(raw['env'])
  const disallowedTools = stringArrayOf(raw['disallowedTools'])
  const base = normalizeProviderOverride(raw) ?? {}
  const merged: EmbeddedProviderOverride = {
    ...base,
    ...(command === undefined ? {} : { command }),
    ...(env === undefined ? {} : { env }),
    ...(disallowedTools === undefined ? {} : { disallowedTools }),
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

/**
 * Read-only import of provider definitions/env/commands from an existing
 * `~/.paseo/config.json`. Passwords, tokens, relay settings and daemon URLs
 * are intentionally ignored.
 */
export async function importLegacyPaseoConfig(paseoHome?: string): Promise<LegacyPaseoImportResult> {
  const home = resolveLegacyPaseoHome(paseoHome)
  const sourcePath = join(home, 'config.json')
  const rawText = await readFile(sourcePath, 'utf8')
  const parsed: unknown = JSON.parse(rawText)
  if (!isRecord(parsed)) {
    throw new Error(`Invalid Paseo config format at ${sourcePath}`)
  }
  const providersSection = isRecord(parsed['providers'])
    ? parsed['providers']
    : isRecord(parsed['agents']) && isRecord(parsed['agents']['providers'])
      ? parsed['agents']['providers']
      : {}
  const providerOverrides: Record<string, EmbeddedProviderOverride> = {}
  const importedProviders: string[] = []
  const skippedProviders: string[] = []
  for (const [providerId, entry] of Object.entries(providersSection)) {
    const id = providerId.trim()
    if (id.length === 0) continue
    const converted = fromLegacyRuntimeEntry(entry)
    if (converted === undefined) {
      skippedProviders.push(id)
      continue
    }
    providerOverrides[id] = converted
    importedProviders.push(id)
  }
  return { sourcePath, providerOverrides, importedProviders, skippedProviders }
}
