/**
 * Pure TypeScript contract between the DSH Host layer and the embedded Paseo
 * agent engine (`lib/paseo-engine.mjs`, built by `scripts/build-paseo-engine.mjs`).
 *
 * Keeping this seam free of `@getpaseo/server` imports lets `tsc` compile `src/`
 * cleanly and localizes every Paseo internal API change to
 * `scripts/paseo-engine/entry.ts`.
 *
 * @module all-agents-in-dsh/host/paseo/engine-contract
 */

import type {
  AgentFeature,
  AgentMode,
  AgentModelDefinition,
  AgentOptionControl,
  AgentPermissionResponse,
  AgentProviderNotice,
  AgentStreamEvent,
  AgentUsage,
  ProviderSnapshotEntry,
} from '@getpaseo/protocol/agent-types'

/** Logger sink supplied by the Host (`DiagnosticLog` satisfies it). */
export interface EmbeddedEngineLogger {
  add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

/** Runtime launch settings for one built-in provider (mirrors Paseo `ProviderRuntimeSettings`). */
export interface EmbeddedProviderRuntimeSettings {
  readonly command?:
    | { readonly mode: 'replace'; readonly argv: readonly string[] }
    | { readonly mode: 'append'; readonly args: readonly string[] }
  readonly env?: Readonly<Record<string, string>>
  readonly disallowedTools?: readonly string[]
}

/** Per-provider override or derived custom provider definition (mirrors Paseo `ProviderOverride`). */
export interface EmbeddedProviderOverride {
  readonly extends?: string
  readonly label?: string
  readonly description?: string
  readonly enabled?: boolean
  readonly command?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly disallowedTools?: readonly string[]
  readonly models?: readonly unknown[]
  readonly additionalModels?: readonly unknown[]
  readonly options?: Readonly<Record<string, unknown>>
}

/** Failed queued dispatch emitted after admission. */
export interface EmbeddedQueueErrorEvent {
  readonly agentId: string
  readonly messageIds: readonly string[]
  readonly error: string
}

/** Options to create one embedded Paseo agent engine instance. */
export interface EmbeddedPaseoEngineOptions {
  /** Private plugin data directory (e.g. `$DSH_HOME/all-agents-in-dsh/engine`). */
  readonly dataDir: string
  /** Optional logger bridge into Host diagnostics (never receives secrets). */
  readonly logger?: EmbeddedEngineLogger
  /** Override background provider-catalog refresh interval (ms); `0` disables polling. */
  readonly backgroundRefreshIntervalMs?: number
  /** Per-provider command/env runtime settings. */
  readonly runtimeSettings?: Readonly<Record<string, EmbeddedProviderRuntimeSettings>>
  /** Per-provider overrides and custom derived providers (including `extends: 'acp'`). */
  readonly providerOverrides?: Readonly<Record<string, EmbeddedProviderOverride>>
  /** Whether to start Paseo's loopback OpenCode bridge (default `true`, zero tool injection). */
  readonly openCodeBridge?: boolean
  /** Decide whether project-scoped resources in `cwd` are trusted for an agent session. */
  readonly resolveWorkspaceApproval?: (cwd: string) => Promise<boolean>
}

/** One normalized timeline frame pushed to a live subscriber. */
export interface EmbeddedTimelineFrame {
  readonly agentId: string
  readonly event:
    | AgentStreamEvent
    | { readonly type: 'replacement' | 'rewind' | 'subscription_restored' }
    | { readonly type: 'error'; readonly error: string }
}

/** Active subscription returned by {@link EmbeddedAgentHandle.timeline}. */
export interface EmbeddedTimelineSubscription {
  readonly ready: Promise<void>
  release(): Promise<void>
}

/** One live (or stored) external agent handle exposed to the turn driver. */
export interface EmbeddedAgentHandle {
  readonly id: string
  readonly timeline: {
    subscribe(listener: (frame: EmbeddedTimelineFrame) => void): EmbeddedTimelineSubscription
  }
  current(): unknown
  refresh(): Promise<{ readonly agent: unknown }>
  setOptions(patch: Record<string, unknown>): Promise<void>
  respondToPermission(input: {
    readonly requestId: string
    readonly response: AgentPermissionResponse
  }): Promise<void>
  commands(): Promise<{ readonly commands: readonly unknown[]; readonly error?: string }>
  queue: {
    list(): Promise<unknown>
    withdraw(messageId: string): Promise<void>
    promote(messageId: string, behavior: 'interrupt' | 'steer'): Promise<void>
  }
  backgroundWork: {
    list(): Promise<readonly unknown[]>
    stop(item: unknown): Promise<void>
  }
  detach(): Promise<void>
  archive(): Promise<{ readonly archivedAt: string }>
}

/** Create-agent parameters passed to the embedded engine. */
export interface EmbeddedCreateAgentInput {
  readonly agentKind: string
  readonly cwd: string
  readonly model?: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly title?: string
  readonly options?: Record<string, unknown>
  readonly featureValues?: Record<string, unknown>
}

/** Draft control query input. */
export interface EmbeddedControlsDraft {
  readonly cwd: string
  readonly model?: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly providerOptions?: Record<string, unknown>
  readonly featureValues?: Record<string, unknown>
}

/** Draft control query result (matching the shape `rpc-views`/`client-adapter` consume). */
export interface EmbeddedControlsResult {
  readonly controls: readonly AgentOptionControl[]
  readonly features: readonly AgentFeature[]
  readonly options: Readonly<Record<string, unknown>>
}

/** Config patch applied atomically (when supported) or sequentially per field. */
export interface EmbeddedConfigPatch {
  readonly modelId?: string | null
  readonly modeId?: string | null
  readonly thinkingOptionId?: string | null
  readonly options?: Record<string, unknown>
}

/** File upload payload written straight into `<dataDir>/uploads/`. */
export interface EmbeddedUploadFileInput {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

/** Metadata returned after storing an uploaded attachment. */
export interface EmbeddedUploadedFile {
  readonly id: string
  readonly fileName: string
  readonly mimeType: string
  readonly size: number
  readonly path: string
}

/** Send options for one prompt. */
export interface EmbeddedSendOptions {
  readonly messageId?: string
  readonly images?: readonly { readonly data: string; readonly mimeType: string }[]
  readonly attachments?: readonly unknown[]
  readonly activeTurnBehavior?: 'steer' | 'queue' | 'interrupt'
  readonly sessionMode?: string
  readonly clearPendingPermissions?: boolean
}

/** Send receipt returned immediately after admission or enqueue. */
export interface EmbeddedSendReceipt {
  readonly messageId?: string
  readonly deliveryStatus?: 'queued' | 'steered' | 'turn_started' | 'out_of_band'
}

/** Mid-chat provider switch input. */
export interface EmbeddedSwitchProviderInput {
  readonly provider: string
  readonly model?: string | null
  readonly modeId?: string | null
  readonly thinkingOptionId?: string | null
  readonly providerOptions?: Record<string, unknown>
  readonly text: string
  readonly messageId?: string
  readonly images?: readonly { readonly data: string; readonly mimeType: string }[]
  readonly attachments?: readonly unknown[]
  readonly activeTurnBehavior?: 'queue'
}

/** Provider switch result. */
export interface EmbeddedSwitchProviderResult {
  readonly agentId?: string
  readonly messageId?: string
  readonly deliveryStatus?: 'queued'
}

/** Draft command-list query input for an unbound session. */
export interface EmbeddedDraftCommandsInput {
  readonly cwd: string
  readonly model?: string
  readonly modeId?: string
  readonly thinkingOptionId?: string
  readonly options?: Record<string, unknown>
}

/** Importable provider session entry. */
export interface EmbeddedImportableSession {
  readonly providerId: string
  readonly providerLabel: string
  readonly providerSessionId: string
  readonly cwd: string
  readonly title?: string | null
  readonly firstPromptPreview?: string | null
  readonly lastPromptPreview?: string | null
  readonly lastActivityAt: string
}

/** Embedded engine public surface (in-process replacement for daemon + host pool + WS client). */
export interface EmbeddedPaseoEngine {
  /** Exact `@getpaseo/server` version baked into the engine bundle. */
  readonly version: string
  /** Private directory holding SQLite DB, agent records and uploaded files. */
  readonly dataDir: string
  /** Provider IDs loaded from built-in provider plugins. */
  readonly builtinPluginProviders: readonly string[]
  /** Zero-injection configuration proof, surfaced in diagnostics and tests. */
  readonly zeroInjectionPolicy: {
    readonly paseoToolsEnabled: false
    readonly mcpInjected: false
    readonly appendSystemPrompt: ''
    readonly orchestrationSkills: false
  }
  /** Wait for initial storage/provider setup (idempotent). */
  ready(): Promise<void>
  /** Snapshot of all registered providers (built-in + built-in provider plugins). */
  providers(force?: boolean): Promise<ProviderSnapshotEntry[]>
  /** Subscribe to pushed provider catalog updates. */
  onProvidersChange(listener: (entries: ProviderSnapshotEntry[]) => void): () => void
  /** Models advertised by one provider. */
  models(kind: string): Promise<AgentModelDefinition[]>
  /** Modes advertised by one provider. */
  modes(kind: string): Promise<AgentMode[]>
  /** Draft controls and resolved options for one provider. */
  controls(kind: string, draft: EmbeddedControlsDraft): Promise<EmbeddedControlsResult>
  /** Create a new external agent session. */
  createAgent(input: EmbeddedCreateAgentInput): Promise<EmbeddedAgentHandle>
  /** Return a handle for an existing agent, or `undefined` if unknown/archived. */
  getHandle(agentId: string): Promise<EmbeddedAgentHandle | undefined>
  /** Return a raw snapshot of one agent, or `undefined` when missing. */
  agentSnapshot(agentId: string): Promise<unknown | undefined>
  /** Read-only query of currently pending permission/question requests for one agent. */
  pendingPermissions?(agentId: string): Promise<readonly unknown[]>
  /** Read-only query of persisted timeline rows for one agent (zero execution side effects). */
  timelineRows?(agentId: string): Promise<readonly unknown[]>
  /** Send a prompt (text, inline images, uploaded file attachments). */
  send(agentId: string, text: string, opts?: EmbeddedSendOptions): Promise<EmbeddedSendReceipt>
  /** Cancel the active turn of an agent. */
  cancel(agentId: string): Promise<void>
  /** Apply model/mode/thinking/options patch. */
  applyConfig(agentId: string, patch: EmbeddedConfigPatch, expectedProvider?: string): Promise<AgentProviderNotice | null>
  /** Answer a pending permission/question request. */
  respondToPermission(agentId: string, requestId: string, response: AgentPermissionResponse): Promise<void>
  /** List commands/skills published by the agent itself. */
  commands(agentId: string): Promise<{ readonly commands: readonly unknown[]; readonly error?: string }>
  /** List commands/skills for a draft provider config before an agent is started. */
  draftCommands(provider: string, draft: EmbeddedDraftCommandsInput): Promise<{ readonly commands: readonly unknown[]; readonly error?: string }>
  /** Queue inspection, subscriptions and mutations. */
  queue(agentId: string): Promise<unknown>
  onQueueChange(listener: (agentId: string) => void): () => void
  onQueueError(listener: (event: EmbeddedQueueErrorEvent) => void): () => void
  withdrawQueued(agentId: string, messageId: string): Promise<void>
  promoteQueued(agentId: string, messageId: string, behavior: 'interrupt' | 'steer'): Promise<void>
  /** Replace active provider overrides without restarting the engine. */
  applyRuntimeConfig(input: {
    readonly providerOverrides?: Readonly<Record<string, EmbeddedProviderOverride>>
  }): Promise<void>
  /** Collect Paseo's diagnostic report for one provider id. */
  providerDiagnostic(providerId: string): Promise<string>
  /** Background tasks reported by the agent. */
  background(agentId: string): Promise<readonly unknown[]>
  onBackgroundChange(listener: (agentId: string) => void): () => void
  stopBackground(agentId: string, item: unknown): Promise<void>
  /** Provider-native subagents. */
  subagents(agentId: string, options?: { readonly includeArchived?: boolean }): Promise<readonly unknown[]>
  archiveProviderSubagents(parentAgentId: string, subagentIds: readonly string[]): Promise<void>
  unarchiveAgent(agentId: string): Promise<void>
  fetchProviderSubagentTimeline(parentAgentId: string, subagentId: string): Promise<unknown>
  onProviderSubagentUpdate(handler: (parentAgentId: string) => void): () => void
  /** Rewind and fork-context helpers. */
  rewind(agentId: string, messageId: string, mode: 'conversation' | 'files' | 'both'): Promise<void>
  buildForkContext(agentId: string, messageId?: string): Promise<{ readonly text: string; readonly itemCount: number }>
  /** Mid-chat provider handoff. */
  switchProvider(agentId: string, input: EmbeddedSwitchProviderInput): Promise<EmbeddedSwitchProviderResult>
  /** Import existing local provider sessions. */
  recentProviderSessions(providerId?: string, cwd?: string): Promise<readonly EmbeddedImportableSession[]>
  importProviderSession(providerId: string, providerSessionId: string, cwd?: string): Promise<string | undefined>
  /** Persist an uploaded prompt attachment under `<dataDir>/uploads/`. */
  uploadFile(input: EmbeddedUploadFileInput): Promise<EmbeddedUploadedFile>
  /** Delete an unused temporary upload strictly inside `<dataDir>/uploads/`. */
  deleteUpload?(id: string): Promise<void>
  /** Detach / archive one agent. */
  detachAgent(agentId: string): Promise<void>
  archiveAgent(agentId: string): Promise<{ readonly archivedAt: string }>
  /** Graceful shutdown: close agents, timers, storage, SQLite DB. Idempotent. */
  dispose(): Promise<void>
}

/** Module export contract of `lib/paseo-engine.mjs`. */
export interface EmbeddedPaseoEngineModule {
  createEmbeddedPaseoEngine(options: EmbeddedPaseoEngineOptions): Promise<EmbeddedPaseoEngine>
  readonly PASEO_ENGINE_VERSION: string
  readonly BUILTIN_PROVIDER_PLUGINS: readonly string[]
}

export type { AgentUsage }
