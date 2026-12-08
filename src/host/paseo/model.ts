/**
 * The slice of Paseo's wire vocabulary this plugin actually consumes.
 *
 * The plugin talks to a **user-installed** daemon whose version may be older or
 * newer than the one it was built against. Depending on Paseo's exported
 * TypeScript types for responses would turn every upstream field rename into a
 * compile error here while the wire stayed compatible, and depending on them for
 * *requests* would make us send fields a newer daemon spells differently.
 *
 * So the boundary is deliberately structural: responses are read as `unknown`
 * and narrowed by the small guards below, requests are built from our own
 * minimal option types. A missing field degrades one row; it never throws.
 *
 * @module all-agents-in-dsh/host/paseo/model
 */

/** One provider entry of the daemon's provider snapshot. */
export interface PaseoProviderEntry {
  provider: string
  status: 'ready' | 'loading' | 'error' | 'unavailable'
  enabled: boolean
  error?: string
  label?: string
  description?: string
  iconSvg?: string
  docsUrl?: string
  defaultModeId?: string | null
  models?: PaseoModelDefinition[]
  modes?: PaseoMode[]
}

/** One model a provider advertises. */
export interface PaseoModelDefinition {
  id: string
  label: string
  description?: string
  legacy?: boolean
  contextWindowMaxTokens?: number
  thinkingOptions?: PaseoSelectOption[]
  defaultThinkingOptionId?: string
}

/** One selectable option (thinking level, provider choice). */
export interface PaseoSelectOption {
  id: string
  label: string
  description?: string
}

/** One provider mode. */
export interface PaseoMode {
  id: string
  label: string
  description?: string
  isUnattended?: boolean
}

/** An external turn's token accounting, as Paseo reports it. */
export interface PaseoUsage {
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
  totalCostUsd?: number
  contextWindowMaxTokens?: number
  contextWindowUsedTokens?: number
}

/** One checklist row of the agent's own plan. */
export interface PaseoTaskItem {
  text: string
  completed: boolean
  id?: string
  status?: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

/** One tool-call detail variant, narrowed only as far as rendering needs. */
export interface PasetoToolCallDetail {
  type: string
  [key: string]: unknown
}

/** One entry of the agent timeline. Unknown kinds are ignored by the bridge. */
export interface PaseoTimelineItem {
  type: string
  text?: string
  messageId?: string
  callId?: string
  name?: string
  status?: string
  error?: unknown
  detail?: PasetoToolCallDetail
  items?: PaseoTaskItem[]
  message?: string
  level?: 'info' | 'warning' | 'error'
  [key: string]: unknown
}

/** One live event of an agent-stream frame. */
export interface PaseoStreamEvent {
  type: string
  provider?: string
  turnId?: string
  item?: PaseoTimelineItem
  usage?: PaseoUsage
  error?: string
  code?: string
  reason?: string
  request?: PaseoPermissionRequest
  requestId?: string
  resolution?: PaseoPermissionResponse
  currentModeId?: string | null
  availableModes?: PaseoMode[]
  thinkingOptionId?: string | null
  runtimeInfo?: { model?: string | null; [key: string]: unknown }
  metrics?: Array<{ label: string; value: string; tone?: string }>
}

/** One permission request raised by the external agent. */
export interface PaseoPermissionRequest {
  id: string
  provider: string
  name: string
  kind: 'tool' | 'plan' | 'question' | 'mode' | 'other'
  title?: string
  description?: string
  input?: unknown
  detail?: unknown
  suggestions?: unknown
  actions?: PaseoPermissionAction[]
}

/** One choice a permission request offers. */
export interface PaseoPermissionAction {
  id: string
  label: string
  behavior: 'allow' | 'deny'
  variant?: 'primary' | 'secondary' | 'danger'
  intent?: string
}

/** What we send back to settle one permission request. */
export type PaseoPermissionResponse =
  | { behavior: 'allow'; selectedActionId?: string; message?: string }
  | { behavior: 'deny'; message?: string; interrupt?: boolean }

/** One permission action chosen by the user, in Paseo's response shape. */
export function permissionResponseFor(action: PaseoPermissionAction): PaseoPermissionResponse {
  return action.behavior === 'allow'
    ? { behavior: 'allow', selectedActionId: action.id }
    : { behavior: 'deny', message: action.label }
}

/** The agent snapshot fields this plugin reads. */
export interface PaseoAgentSnapshot {
  id: string
  provider: string
  cwd: string
  model: string | null
  status: 'initializing' | 'idle' | 'running' | 'error' | 'closed'
  currentModeId?: string | null
  availableModes?: PaseoMode[]
  thinkingOptionId?: string | null
  effectiveThinkingOptionId?: string | null
  lastError?: string
  lastUsage?: PaseoUsage
  capabilities?: Record<string, boolean | undefined>
  persistence?: { provider: string; sessionId: string; nativeHandle?: string } | null
  title?: string | null
  archivedAt?: string | null
}

/** Guard one decoded value as an object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read a string field of an unknown record. */
export function stringField(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Read a finite number field of an unknown record. */
export function numberField(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Read an array field of an unknown record. */
export function arrayField(source: Record<string, unknown>, key: string): unknown[] {
  const value = source[key]
  return Array.isArray(value) ? value : []
}

/**
 * Narrow a provider snapshot payload to entries.
 * @param payload - whatever the daemon answered.
 * @returns entries, empty when the payload is not the expected shape.
 */
export function providerEntriesOf(payload: unknown): PaseoProviderEntry[] {
  if (!isRecord(payload)) return []
  const raw = arrayField(payload, 'entries')
  const entries: PaseoProviderEntry[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const provider = stringField(entry, 'provider')
    if (provider === undefined) continue
    const status = stringField(entry, 'status')
    entries.push({
      provider,
      status: status === 'ready' || status === 'loading' || status === 'error' || status === 'unavailable'
        ? status
        : 'unavailable',
      enabled: entry['enabled'] !== false,
      ...optional('error', stringField(entry, 'error')),
      ...optional('label', stringField(entry, 'label')),
      ...optional('description', stringField(entry, 'description')),
      ...optional('iconSvg', stringField(entry, 'iconSvg')),
      ...optional('docsUrl', stringField(entry, 'docsUrl')),
      ...optional('defaultModeId', typeof entry['defaultModeId'] === 'string' || entry['defaultModeId'] === null
        ? entry['defaultModeId'] as string | null
        : undefined),
      models: modelsOf(entry['models']),
      modes: modesOf(entry['modes']),
    })
  }
  return entries
}

/** Narrow a model list. */
export function modelsOf(raw: unknown): PaseoModelDefinition[] {
  if (!Array.isArray(raw)) return []
  const models: PaseoModelDefinition[] = []
  for (const model of raw) {
    if (!isRecord(model)) continue
    const id = stringField(model, 'id')
    if (id === undefined) continue
    const thinking = Array.isArray(model['thinkingOptions'])
      ? model['thinkingOptions'].flatMap(option => isRecord(option) && stringField(option, 'id') !== undefined
        ? [{
            id: stringField(option, 'id') as string,
            label: stringField(option, 'label') ?? stringField(option, 'id') as string,
            ...optional('description', stringField(option, 'description')),
          }]
        : [])
      : []
    models.push({
      id,
      label: stringField(model, 'label') ?? id,
      ...optional('description', stringField(model, 'description')),
      ...(model['legacy'] === true ? { legacy: true } : {}),
      ...optional('contextWindowMaxTokens', numberField(model, 'contextWindowMaxTokens')),
      ...(thinking.length === 0 ? {} : { thinkingOptions: thinking }),
      ...optional('defaultThinkingOptionId', stringField(model, 'defaultThinkingOptionId')),
    })
  }
  return models
}

/** Narrow a mode list. */
export function modesOf(raw: unknown): PaseoMode[] {
  if (!Array.isArray(raw)) return []
  const modes: PaseoMode[] = []
  for (const mode of raw) {
    if (!isRecord(mode)) continue
    const id = stringField(mode, 'id')
    if (id === undefined) continue
    modes.push({
      id,
      label: stringField(mode, 'label') ?? id,
      ...optional('description', stringField(mode, 'description')),
      ...(mode['isUnattended'] === true ? { isUnattended: true } : {}),
    })
  }
  return modes
}

/** Narrow a models payload to its list, tolerating `{models}` and bare arrays. */
export function modelListOf(payload: unknown): PaseoModelDefinition[] {
  if (Array.isArray(payload)) return modelsOf(payload)
  if (!isRecord(payload)) return []
  return modelsOf(payload['models'])
}

/** Narrow a modes payload. */
export function modeListOf(payload: unknown): PaseoMode[] {
  if (Array.isArray(payload)) return modesOf(payload)
  if (!isRecord(payload)) return []
  return modesOf(payload['modes'])
}

/** Narrow an agent snapshot. */
export function agentSnapshotOf(payload: unknown): PaseoAgentSnapshot | undefined {
  if (!isRecord(payload)) return undefined
  const id = stringField(payload, 'id')
  if (id === undefined) return undefined
  const status = stringField(payload, 'status')
  return {
    id,
    provider: stringField(payload, 'provider') ?? '',
    cwd: stringField(payload, 'cwd') ?? '',
    model: typeof payload['model'] === 'string' ? payload['model'] : null,
    status: status === 'initializing' || status === 'idle' || status === 'running' || status === 'error' || status === 'closed'
      ? status
      : 'idle',
    ...optional('currentModeId', typeof payload['currentModeId'] === 'string' || payload['currentModeId'] === null
      ? payload['currentModeId'] as string | null
      : undefined),
    availableModes: modesOf(payload['availableModes']),
    ...optional('thinkingOptionId', stringField(payload, 'thinkingOptionId')),
    ...optional('effectiveThinkingOptionId', stringField(payload, 'effectiveThinkingOptionId')),
    ...optional('lastError', stringField(payload, 'lastError')),
    ...optional('title', typeof payload['title'] === 'string' ? payload['title'] : undefined),
    ...(isRecord(payload['lastUsage']) ? { lastUsage: usageOf(payload['lastUsage']) } : {}),
    ...(isRecord(payload['capabilities']) ? { capabilities: payload['capabilities'] as Record<string, boolean | undefined> } : {}),
    ...(isRecord(payload['persistence'])
      ? {
          persistence: {
            provider: stringField(payload['persistence'], 'provider') ?? '',
            sessionId: stringField(payload['persistence'], 'sessionId') ?? '',
            ...optional('nativeHandle', stringField(payload['persistence'], 'nativeHandle')),
          },
        }
      : {}),
    ...(payload['archivedAt'] === null || typeof payload['archivedAt'] === 'string'
      ? { archivedAt: payload['archivedAt'] as string | null }
      : {}),
  }
}

/** Narrow an agent list payload. */
export function agentListOf(payload: unknown): PaseoAgentSnapshot[] {
  if (!isRecord(payload)) return []
  const entries = arrayField(payload, 'entries')
  const agents: PaseoAgentSnapshot[] = []
  for (const entry of entries) {
    const candidate = isRecord(entry) && isRecord(entry['agent']) ? entry['agent'] : entry
    const agent = agentSnapshotOf(candidate)
    if (agent !== undefined) agents.push(agent)
  }
  return agents
}

/** Narrow usage numbers. */
export function usageOf(raw: Record<string, unknown>): PaseoUsage {
  return {
    ...optional('inputTokens', numberField(raw, 'inputTokens')),
    ...optional('cachedInputTokens', numberField(raw, 'cachedInputTokens')),
    ...optional('outputTokens', numberField(raw, 'outputTokens')),
    ...optional('totalCostUsd', numberField(raw, 'totalCostUsd')),
    ...optional('contextWindowMaxTokens', numberField(raw, 'contextWindowMaxTokens')),
    ...optional('contextWindowUsedTokens', numberField(raw, 'contextWindowUsedTokens')),
  }
}

/** Spread helper that keeps `undefined` out of optional properties. */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : { [key]: value } as { [P in K]?: V }
}
