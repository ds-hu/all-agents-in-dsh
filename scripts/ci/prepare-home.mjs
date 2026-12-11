#!/usr/bin/env node
/**
 * Prepare the isolated CI homes that the acceptance lane needs, idempotently.
 *
 * WHY THIS EXISTS: the acceptance driver needs three things that must not leak
 * between runs and must not depend on a developer's laptop:
 *   1. a Paseo home whose `config.json` points every provider at the CI LLM
 *      gateway (so Codex / Claude Code never try to log in interactively);
 *   2. a workspace directory the external agents may write in;
 *   3. a DSH home the web server can own.
 * The workflow calls this once per job; every write is a merge, so calling it
 * twice (or re-running a job on the same volume) cannot corrupt the config.
 *
 * CONTRACT:
 *   node scripts/ci/prepare-home.mjs \
 *     --paseo-home <dir> --dsh-home <dir> --workspace <dir> \
 *     --agents codex,claude,echo \
 *     [--fixture <abs path>] [--gateway <url>] [--model <id>] \
 *     [--codex-home <dir>] [--codex-wire-api responses|chat] [--log-level debug]
 *
 * Env fallbacks: `AAID_FIXTURE`, `AAID_GATEWAY_BASE`, `AAID_GATEWAY_MODEL`,
 * `AAID_PASEO_LISTEN`, `AAID_LLM_API_KEY` (the gateway key), `CODEX_HOME`,
 * `AAID_CODEX_WIRE_API` (`responses` or `chat`), and `AAID_PASEO_LOG_LEVEL`.
 *
 * The Codex CLI cannot be pointed at a gateway by environment alone when it is
 * the built-in provider: it keeps its own `config.toml` provider table, so this
 * script writes that table too (see {@link writeCodexConfig}).
 *
 * SECURITY: the gateway key is written into `<paseo-home>/config.json` (mode
 * 0600) because the child CLIs read it from their environment through Paseo's
 * provider `env` block; the Codex config names the variable instead of holding
 * the key. It is NEVER printed: the JSON summary carries a
 * `keyPresent` boolean and a redacted copy of the config only. The DSH web token
 * never reaches this script at all.
 *
 * @module all-agents-in-dsh/scripts/ci/prepare-home
 */

import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Repo root, used to derive the default fixture path. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Providers this lane knows how to configure. */
const KNOWN_AGENTS = ['codex', 'claude', 'echo']

/** Fixed loopback port for the CI daemon; a test-only daemon never shares it. */
const DEFAULT_LISTEN = '127.0.0.1:6867'

/** The fixture's simulated latency, so streaming screenshots are not one frame. */
const ECHO_DELAY_MS = '1200'

/**
 * Deterministic thinking options for the echo fixture's model.
 *
 * Metadata only: no option carries `isDefault`, so session creation sends no
 * thinking option and the fixture's turn behavior is unchanged. Acceptance
 * fixtures may rely on these ids; product providers keep their own catalog.
 */
const ECHO_THINKING_OPTIONS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
]

/** Marker in every generated file so cleanup can recognise its own output. */
const MARKER = 'all-agents-in-dsh acceptance environment'

/**
 * Parse the script's CLI.
 *
 * @param {string[]} argv - process.argv.slice(2).
 * @returns {{paseoHome:string,dshHome:string,workspace:string,agents:string[],fixture:string|null,gateway:string|null,model:string|null}} parsed options.
 */
function parseArgs(argv) {
  const options = {
    paseoHome: '',
    dshHome: '',
    workspace: '',
    agents: ['codex', 'claude', 'echo'],
    fixture: null,
    gateway: null,
    model: null,
    codexHome: null,
    codexWireApi: null,
    logLevel: null,
  }
  const mapping = {
    '--paseo-home': 'paseoHome',
    '--dsh-home': 'dshHome',
    '--workspace': 'workspace',
    '--fixture': 'fixture',
    '--gateway': 'gateway',
    '--model': 'model',
    '--codex-home': 'codexHome',
    '--codex-wire-api': 'codexWireApi',
    '--log-level': 'logLevel',
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${flag}`)
    index += 1
    if (flag === '--agents') {
      options.agents = value.split(',').map(item => item.trim()).filter(Boolean)
      continue
    }
    const key = mapping[flag]
    if (key === undefined) throw new Error(`unknown flag ${flag}`)
    options[key] = value
  }
  for (const key of ['paseoHome', 'dshHome', 'workspace']) {
    if (options[key] === '') throw new Error(`--${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)} is required`)
  }
  for (const agent of options.agents) {
    if (!KNOWN_AGENTS.includes(agent)) throw new Error(`unknown agent "${agent}" (expected ${KNOWN_AGENTS.join(',')})`)
  }
  if (options.agents.length === 0) throw new Error('--agents needs at least one id')
  return options
}

/**
 * Resolve the echo fixture, accepting either the canonical name or the older one.
 *
 * @param {string|null} requested - `--fixture` value (absolute or repo-relative).
 * @returns {string} absolute path to an existing fixture script.
 * @throws when no fixture can be found.
 */
function resolveFixture(requested) {
  const candidates = requested === null
    ? [
      join(REPO_ROOT, 'test', 'fixtures', 'acp-echo', 'agent.mjs'),
      join(REPO_ROOT, 'test', 'fixtures', 'acp-echo', 'index.mjs'),
    ]
    : [resolve(REPO_ROOT, requested)]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(`no ACP echo fixture found (looked at ${candidates.join(', ')})`)
}

/**
 * Read an existing JSON object, rejecting a file this script cannot safely merge.
 *
 * WHY NOT IGNORE A BROKEN FILE: silently replacing a config the user edited would
 * destroy unrelated provider settings; failing loudly keeps the CI log honest.
 *
 * @param {string} path - config path.
 * @returns {Promise<Record<string, unknown>>} parsed object (empty when absent).
 */
async function readExistingConfig(path) {
  if (!existsSync(path)) return {}
  const raw = await readFile(path, 'utf8')
  if (raw.trim() === '') return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`${path} is not valid JSON (${String(error?.message ?? error)}); refusing to overwrite it`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${path} does not contain an object; refusing to overwrite it`)
  }
  return parsed
}

/**
 * Whether a value is a mergeable plain object.
 *
 * @param {unknown} value - candidate.
 * @returns {boolean} true for `{...}` values.
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Deep-merge a patch into a base object.
 *
 * Objects merge recursively; arrays and scalars in the patch replace the base
 * value. Arrays must replace: a stale `command` or `models` list merged
 * element-wise would silently produce a list nobody wrote.
 *
 * @param {Record<string, unknown>} base - current value (not mutated).
 * @param {Record<string, unknown>} patch - values to apply.
 * @returns {Record<string, unknown>} merged object.
 */
function deepMerge(base, patch) {
  const next = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    next[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMerge(base[key], value) : value
  }
  return next
}

/**
 * Redact secrets from a config copy for the stdout summary.
 *
 * @param {unknown} value - config value (deep-cloned by structured recursion).
 * @param {string} key - key that owns this value.
 * @returns {unknown} redacted value.
 */
function redactConfig(value, key = '') {
  if (Array.isArray(value)) return value.map(item => redactConfig(item, key))
  if (isPlainObject(value)) {
    const next = {}
    for (const [childKey, childValue] of Object.entries(value)) next[childKey] = redactConfig(childValue, childKey)
    return next
  }
  if (/key|token|secret|password|credential/i.test(key) && typeof value === 'string' && value.length > 0) return '***'
  return value
}

/**
 * Build one provider override for the given agent.
 *
 * Paseo's provider schema (`ref/paseo/packages/protocol/src/provider-config.ts`)
 * is strict in ways that matter here:
 * - a custom provider (`echo`, `extends: "acp"`) must declare `label` and a
 *   non-empty `command` array;
 * - builtins (`codex`, `claude`) may override `env`, `models`, `disallowedTools`
 *   without extending anything;
 * - provider ids match `/^[a-z][a-z0-9-]*$/`, which is why the ids stay
 *   `codex`/`claude`/`echo` and the DSH route prefix is derived elsewhere.
 *
 * @param {string} agent - provider id.
 * @param {{gateway:string|null,model:string|null,key:string|null,fixture:string|null}} env - resolved values.
 * @returns {Record<string, unknown>} provider override.
 */
function providerConfig(agent, env) {
  const models = env.model === null
    ? undefined
    : [{ id: env.model, label: env.model, isDefault: true }]
  if (agent === 'echo') {
    const echoModels = (models ?? [{ id: 'echo', label: 'Echo', isDefault: true }])
      .map(model => ({ ...model, thinkingOptions: ECHO_THINKING_OPTIONS }))
    return {
      extends: 'acp',
      enabled: true,
      label: 'AAID echo (fixture)',
      description: `Deterministic ACP fixture used by the acceptance lane. ${MARKER}.`,
      command: ['node', env.fixture],
      env: { AAID_ECHO_DELAY_MS: ECHO_DELAY_MS },
      models: echoModels,
    }
  }
  if (agent === 'codex') {
    return {
      enabled: true,
      env: {
        OPENAI_BASE_URL: env.gateway,
        OPENAI_API_KEY: env.key,
      },
      // A read-only sandbox looked right on paper — a write would need approval —
      // but inside this runner Codex's own sandbox cannot even run `uname` (the
      // sandboxed attempt fails with a loopback permission error), so the *tools*
      // turn raised an approval it should not have needed, and a plain in-workspace
      // write was refused without asking. `workspace-write` lets reads and writes
      // inside the workspace run, and `on-request` still asks when the agent wants
      // to reach outside it — which is what the permission prompt now asks for.
      options: { approval_policy: 'on-request', sandbox_mode: 'workspace-write' },
      ...(models === undefined ? {} : { models }),
    }
  }
  // claude: Claude Code reads its endpoint/auth from the ANTHROPIC_* variables;
  // WebSearch is disabled because CI has no outbound web access and a tool that
  // can only fail would change what the transcript proves.
  return {
    enabled: true,
    env: {
      ANTHROPIC_BASE_URL: env.gateway,
      ANTHROPIC_AUTH_TOKEN: env.key,
      ANTHROPIC_MODEL: env.model,
    },
    disallowedTools: ['WebSearch'],
    ...(models === undefined ? {} : { models }),
  }
}

/**
 * Build the config patch for the requested agents.
 *
 * @param {{agents:string[],gateway:string|null,model:string|null,key:string|null,fixture:string|null,logLevel?:string}} env - resolved values.
 * @param {string} listen - daemon listen address.
 * @returns {Record<string, unknown>} the patch merged into config.json.
 */
function configPatch(env, listen) {
  const providers = {}
  for (const agent of env.agents) providers[agent] = providerConfig(agent, env)
  return {
    version: 1,
    daemon: { listen },
    // Debug is what shows the vendor CLI's own stderr while it starts; the
    // acceptance lane runs with it so a hung turn has a readable cause.
    ...(env.logLevel === undefined ? {} : { log: { console: { level: env.logLevel } } }),
    agents: {
      // The catalog is fetched once per external CLI; the CI machines are slow
      // and `claude --version`-style probes can take tens of seconds.
      catalogRefreshTimeoutMs: 180_000,
      providers,
    },
  }
}

/**
 * Parse the gateway URL for display (never print the full URL: it can carry
 * credentials in userinfo or a path token).
 *
 * @param {string|null} gateway - gateway base URL.
 * @returns {string|null} `protocol//host` or null.
 */
function gatewayHost(gateway) {
  if (gateway === null) return null
  try {
    const url = new URL(gateway)
    return `${url.protocol}//${url.host}`
  } catch {
    return '<unparsable>'
  }
}

/**
 * Materialise the workspace directory and its README.
 *
 * @param {string} workspace - absolute workspace path.
 * @returns {Promise<void>} resolves when ready.
 */
async function prepareWorkspace(workspace) {
  await mkdir(workspace, { recursive: true, mode: 0o700 })
  const readme = join(workspace, 'README.md')
  const body = [
    '# AAID acceptance workspace',
    '',
    `Scratch directory for the external agents driven by ${MARKER}.`,
    'Everything in here is disposable; the driver only needs a directory the',
    'agents are allowed to write in (the permission capability writes notes.txt).',
    '',
  ].join('\n')
  if (!existsSync(readme)) await writeFile(readme, body, { mode: 0o600 })
}

/**
 * `"`-safe escape for a TOML basic string.
 *
 * @param {string} value - raw value.
 * @returns {string} quoted TOML string.
 */
function tomlString(value) {
  return JSON.stringify(value)
}

/**
 * Point the Codex CLI at the acceptance gateway.
 *
 * WHY THIS FILE EXISTS: Paseo can pass `model_provider`/`model_providers` per
 * thread, but this lane drives the *built-in* `codex` provider, which keeps its
 * own configuration. Without this table Codex ignores `OPENAI_BASE_URL` and
 * calls api.openai.com, which answers 401 and turns the very first prompt into a
 * failed turn (`ref/paseo/.../codex-app-server-agent.ts:3752-3793` builds the
 * same table, and uses `wire_api: "responses"` for a custom provider).
 *
 * @param {string} codexHome - `$CODEX_HOME` directory.
 * @param {{gateway:string, model:string, wireApi:string}} settings - resolved gateway settings.
 * @returns {Promise<{path:string,wireApi:string}>} what was written.
 */
async function writeCodexConfig(codexHome, settings) {
  const path = join(codexHome, 'config.toml')
  const baseUrl = `${settings.gateway.replace(/\/+$/, '')}/v1`
  const body = [
    `# Generated by scripts/ci/prepare-home.mjs (${MARKER}).`,
    '# The Codex CLI keeps its provider table here; environment variables alone',
    '# cannot repoint the built-in provider, and this file names the key variable',
    '# instead of holding the key.',
    `model = ${tomlString(settings.model)}`,
    'model_provider = "aaid-gateway"',
    '',
    '[model_providers.aaid-gateway]',
    'name = "AAID acceptance gateway"',
    `base_url = ${tomlString(baseUrl)}`,
    'env_key = "OPENAI_API_KEY"',
    `wire_api = ${tomlString(settings.wireApi)}`,
    'requires_openai_auth = false',
    '',
  ].join('\n')
  await mkdir(codexHome, { recursive: true, mode: 0o700 })
  if (existsSync(path)) {
    const existing = await readFile(path, 'utf8')
    if (!existing.includes(MARKER)) {
      throw new Error(`${path} already exists and was not written by ${MARKER}; refusing to overwrite it`)
    }
  }
  await writeFile(path, body, { mode: 0o600 })
  await chmod(path, 0o600)
  return { path, wireApi: settings.wireApi }
}

/**
 * Main entry point.
 *
 * @returns {Promise<void>} resolves after the summary is printed.
 */
async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`prepare-home: ${String(error?.message ?? error)}\n`)
    process.exitCode = 1
    return
  }
  const needsGateway = options.agents.some(agent => agent === 'codex' || agent === 'claude')
  const gateway = options.gateway ?? process.env.AAID_GATEWAY_BASE ?? null
  const model = options.model ?? process.env.AAID_GATEWAY_MODEL ?? null
  const key = process.env.AAID_LLM_API_KEY ?? null
  const listen = process.env.AAID_PASEO_LISTEN ?? DEFAULT_LISTEN
  if (needsGateway) {
    if (gateway === null || gateway.length === 0) throw new Error('codex/claude need a gateway: pass --gateway or set AAID_GATEWAY_BASE')
    if (model === null || model.length === 0) throw new Error('codex/claude need a model id: pass --model or set AAID_GATEWAY_MODEL')
    if (key === null || key.length === 0) throw new Error('codex/claude need AAID_LLM_API_KEY in the environment')
  }
  const fixture = options.agents.includes('echo') ? resolveFixture(options.fixture ?? process.env.AAID_FIXTURE ?? null) : null
  const paseoHome = resolve(options.paseoHome)
  const dshHome = resolve(options.dshHome)
  const workspace = resolve(options.workspace)
  const configPath = join(paseoHome, 'config.json')

  await mkdir(paseoHome, { recursive: true, mode: 0o700 })
  await mkdir(dshHome, { recursive: true, mode: 0o700 })
  await prepareWorkspace(workspace)

  const existing = await readExistingConfig(configPath)
  const logLevel = options.logLevel ?? process.env.AAID_PASEO_LOG_LEVEL ?? undefined
  const patch = configPatch({ agents: options.agents, gateway, model, key, fixture, logLevel }, listen)
  const config = deepMerge(existing, patch)
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  // `writeFile`'s mode is ignored for an existing file, so chmod explicitly: a
  // config created by an earlier run with a looser mode must be tightened.
  await chmod(configPath, 0o600)
  const info = await stat(configPath)

  const codexHome = resolve(options.codexHome ?? process.env.CODEX_HOME ?? '')
  // An empty value (a failed probe exports nothing) falls back to the modern
  // default instead of writing an empty `wire_api` into the Codex config.
  const codexWireApi = options.codexWireApi || process.env.AAID_CODEX_WIRE_API || 'responses'
  if (codexWireApi !== 'responses' && codexWireApi !== 'chat') {
    throw new Error(`unknown codex wire api "${codexWireApi}" (expected responses or chat)`)
  }
  const codex = options.agents.includes('codex')
    ? await writeCodexConfig(codexHome, { gateway, model, wireApi: codexWireApi })
    : null

  const summary = {
    marker: MARKER,
    paths: {
      paseoHome,
      config: configPath,
      dshHome,
      workspace,
    },
    providers: options.agents,
    model,
    gatewayHost: gatewayHost(gateway),
    fixture,
    listen,
    codex,
    keyPresent: key !== null && key.length > 0,
    configMode: (info.mode & 0o777).toString(8).padStart(4, '0'),
    configPreview: redactConfig(config),
  }
  // One JSON document on stdout: the workflow can pipe it into jq, and nothing
  // printed here contains the gateway key or a DSH token.
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
}

try {
  await main()
} catch (error) {
  process.stderr.write(`prepare-home: ${String(error?.message ?? error)}\n`)
  process.exitCode = 1
}
