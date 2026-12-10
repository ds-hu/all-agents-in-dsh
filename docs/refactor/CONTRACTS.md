# AAID Inter-Module Contract (frozen for the rewrite)

**Scope:** Phase 1–3 modules of `all-agents-in-dsh`. Owned by Phase 0; changes require architecture
review. Consistent with [PHASE0.md](./PHASE0.md); `S…` citations point there.

## 1. Dependency direction

```
src/shared/**          pure TS, no Node / DOM / DSH / React imports
   ▲        ▲
src/host/**        src/client/**
   ▲                ▲
   └──── src/index.ts / src/preset/index.ts (composition only)
```

- `src/shared` is the only code both halves import; dependency-free (hand-written guards, no zod in
  `validation.ts`).
- `src/host` may import DSH Host packages + `src/shared`; never `src/client`.
- `src/client` may import DSH client packages, React, `src/shared`; never `src/host` or Node built-ins.
- `src/preset` mounts Host listeners only; calls `ctx.aaid`, never Paseo directly.
- Forbidden edges: `shared → host/client`, `client → host`, runtime `ref/**` imports,
  `@deepseek-ai/dsh-client-ui-primitives` in the client bundle, `appendPluginRecord()`.
- One owner per concern: `paseo/` speaks the daemon protocol; `runtime/` owns turn writes;
  `store/` owns durable bindings; client `isolation/` owns preset gating.

## 2. Host service: `ctx.aaid`

Declared in `src/host/service.ts`, one Cordis service. Public methods grouped by concern; everything
else is internal.

```ts
interface AaidService {
  // Connection / directory
  readonly connection: AaidConnectionState             // observable + subscribe
  readonly catalog: AaidCatalogState                   // no per-session data
  ensureConnected(): Promise<void>
  listHosts(): Promise<readonly AaidHostInfo[]>

  // Session binding
  getSession(sessionId: string): AaidSessionView | undefined
  attach(sessionId: string, paseoAgentId?: string): Promise<AaidSessionBinding>
  detach(sessionId: string): Promise<void>

  // Turn engine (called by preset listeners)
  drivePreStep(input: {
    agent: Agent; session: Session; messages: readonly UserMessage[]
    turn: number; step: number; signal: AbortSignal
  }): Promise<'driven' | 'delegated'>
  forwardSteer(sessionId: string, message: UserMessage): Promise<void>
  forwardQueue(sessionId: string, message: UserMessage): Promise<void>
  interrupt(sessionId: string): Promise<void>

  // Interaction
  askPermission(sessionId: string, request: AaidPermissionRequest): Promise<AaidPermissionDecision>
  cancelInteraction(sessionId: string, interactionId: string): Promise<void>

  // Subagent mirror
  openSubagent(sessionId: string, descriptor: AaidSubagentDescriptor): Promise<AaidChildHandle | undefined>
  closeSubagent(sessionId: string, childSessionId: string): Promise<void>

  // Diagnostics
  diagnostics(): readonly AaidDiagnostic[]
}
```

Rules:

- `drivePreStep` owns write order `S10`; returns `'driven'` only after durable `step/end`. `'delegated'`
  means the caller runs `next()`.
- The service never writes `turn/start`/`turn/end`; the loop owns them (`S5`).
- `forwardSteer`/`forwardQueue` do not write `user/message`; input admission already did.
- No `model/selection` for standard sessions (`S19`, `S49`).
- Per-session work dies with its binding; no module-level maps.

## 3. RPC actions

Transport: RPC runs on the logical `ctx.connection` channel `RPC_CHANNEL` (`'/aaid'` in
`src/shared/ids.ts`), registered via `ctx.connection.rpc.handle('/aaid', …)` (`S40`) — it is
**not** an `/api/aaid` HTTP route. SSE (§4) is a separate, exact fetch route
(`API_SSE_PATH` = `'/api/aaid/stream'`); `NEW_API_PREFIX` (`'/api/aaid'`) only prefixes such
fetch routes and must not be describing RPC.

Single source of truth: `src/shared/protocol.ts` — `AAID_ACTIONS` (names), the `AaidRpcRequest`
union (request payloads) and `AaidRpcPayloads` (success values). The table below is a faithful
copy of those three definitions as of this writing (30 actions); when they disagree, the code
wins. Any future action must be added to `protocol.ts` first (`AAID_ACTIONS`, `AaidRpcRequest`,
`AaidRpcPayloads`, and the validator's required-field table) — docs and tests follow the code.

Envelope (`AaidRpcRequest` / `AaidRpcResponseFor<A>`): every request is
`{ action, requestId?: string, …payload }`; a response echoes `action` (and `requestId` when
the request carried one) and is either success
`{ ok: true, action, requestId?, value: AaidRpcPayloads[A] }` or failure
`{ ok: false, action, requestId?, code: AaidErrorCode, error: string }`, never a thrown string.
`AaidErrorCode` (`AAID_ERROR_CODES`) is one of `NOT_CONNECTED`, `UNKNOWN_SESSION`,
`UNKNOWN_AGENT`, `BAD_REQUEST`, `FORBIDDEN`, `CONFLICT`, `INTERNAL`. An unknown or malformed
action fails `isAaidRpcRequest` and is never dispatched.

Request payloads below omit the shared optional `requestId`; success values are the
`AaidRpcPayloads[action]` type from `protocol.ts` exactly. `session.setModel`, `session.setThinking`
and `session.setMode` all return `{ session: AaidSessionView }`, as do `session.get`,
`session.draftPicks`, `session.setOption`, `rewind.apply`, `pending.answer` and `import.apply`.

| Action (`AAID_ACTIONS` value) | Request payload (`AaidRpcRequest` member) | Success `value` (`AaidRpcPayloads[action]`) |
|---|---|---|
| `status.get` | `{}` | `AaidStatusView` |
| `catalog.get` | `{}` | `{ providers: readonly AaidProviderView[]; refreshedAt?: number }` |
| `settings.get` | `{}` | `AaidSettingsView` |
| `settings.set` | `{ settings: Partial<AaidSettingsView> }` | `AaidSettingsView` |
| `host.connect` | `{ hostId?: string }` | `AaidStatusView` |
| `host.disconnect` | `{ hostId?: string }` | `AaidStatusView` |
| `hosts.list` | `{}` | `{ hosts: readonly AaidHostView[] }` |
| `session.get` | `{ sessionId: string }` | `{ session: AaidSessionView }` |
| `session.draftPicks` | `{ sessionId: string; picks: AaidDraftPicks }` | `{ session: AaidSessionView }` |
| `session.setModel` | `{ sessionId: string; modelId: string; thinkingOptionId?: string \| null }` | `{ session: AaidSessionView }` |
| `session.setThinking` | `{ sessionId: string; thinkingOptionId: string \| null }` | `{ session: AaidSessionView }` |
| `session.setMode` | `{ sessionId: string; modeId: string \| null }` | `{ session: AaidSessionView }` |
| `session.setOption` | `{ sessionId: string; controlId: string; value: boolean \| string \| null }` | `{ session: AaidSessionView }` |
| `queue.get` | `{ sessionId: string }` | `{ queue: readonly AaidQueueRowView[]; held: boolean }` |
| `queue.withdraw` | `{ sessionId: string; queueItemId: string }` | `{ queue: readonly AaidQueueRowView[]; held: boolean }` |
| `queue.promote` | `{ sessionId: string; queueItemId: string }` | `{ queue: readonly AaidQueueRowView[]; held: boolean }` |
| `background.get` | `{ sessionId: string }` | `{ background: readonly AaidBackgroundItemView[] }` |
| `background.stop` | `{ sessionId: string; backgroundItemId: string }` | `{ background: readonly AaidBackgroundItemView[] }` |
| `commands.get` | `{ sessionId: string }` | `{ commands: readonly AaidCommandView[]; status: 'idle' \| 'loading' \| 'ready' \| 'error'; error?: string }` |
| `subagents.get` | `{ sessionId: string }` | `{ subagents: readonly AaidSubagentRowView[] }` |
| `subagents.detach` | `{ sessionId: string; subagentId: string }` | `{ subagents: readonly AaidSubagentRowView[] }` |
| `subagents.archive` | `{ sessionId: string; subagentId: string }` | `{ subagents: readonly AaidSubagentRowView[] }` |
| `rewind.apply` | `{ sessionId: string; turn: number; scope?: 'conversation' \| 'files' \| 'both' }` | `{ session: AaidSessionView }` |
| `fork.context` | `{ sessionId: string; turn: number }` | `{ sessionId: string }` |
| `pending.answer` | `{ sessionId: string; requestId: string; optionId: string; text?: string; selections?: Readonly<Record<string, readonly string[]>> }` | `{ session: AaidSessionView }` |
| `logs.get` | `{ limit?: number; level?: 'debug' \| 'info' \| 'warning' \| 'error' }` | `{ lines: readonly string[] }` |
| `import.recent` | `{ providerId?: string; limit?: number }` | `{ sessions: readonly AaidRecentSessionView[] }` |
| `import.apply` | `{ sessionId: string; providerId: string; providerSessionId: string }` | `{ session: AaidSessionView }` |
| `worktree.create` | `{ sessionId: string; request: AaidWorktreeRequest }` | `{ cwd: string; branch?: string }` |
| `worktree.branches` | `{ cwd?: string }` | `{ branches: readonly AaidBranchView[] }` |

Note `pending.answer`: its payload `requestId` (the pending interaction's id) is distinct from
the shared envelope `requestId?`. The client may only call these through
`src/client/store/connection.ts`.

## 4. SSE frames

Exact fetch route: `'/api/aaid/stream'` (`API_SSE_PATH` in `src/shared/ids.ts`, registered via
`ctx.connection.fetch`), `text/event-stream`, one JSON frame per `data:` line. Frame types,
payloads and validators come from `src/shared/protocol.ts` (`AAID_STREAM_TYPES`, the
`AaidStreamFrame` union, `isAaidStreamFrame`) — this section is a faithful copy of that union;
when they disagree, the code wins. Every frame carries an integer `seq >= 0`, monotonic per
connection; a gap means "resync via a `*.get` RPC" (there is no replay and no separate `resync`
frame in `protocol.ts`). Session-scoped frames (`session-patch`, `pending`, `queue`,
`background`, `subagents`, `usage` — `SESSION_SCOPED_STREAM_TYPES`) additionally carry `sessionId`.

| Frame type (`AAID_STREAM_TYPES` value) | Scope | Payload beyond `{ type, seq }` (`AaidStreamFrame` member) |
|---|---|---|
| `ready` | connection | `{ status: AaidStatusView; catalog?: AaidRpcPayloads['catalog.get'] }` |
| `connection` | connection | `{ connection: ConnectionState; connected: boolean; error?: string }` |
| `catalog` | connection | `{ providers: readonly AaidProviderView[]; refreshedAt?: number }` |
| `session-patch` | session | `{ sessionId: string; patch: Partial<AaidSessionView> }` — a partial view, never a full snapshot; `null` clears a field |
| `pending` | session | `{ sessionId: string; pending: AaidPendingView \| null }` (`null` = cleared) |
| `queue` | session | `{ sessionId: string; queue: readonly AaidQueueRowView[]; held: boolean }` |
| `background` | session | `{ sessionId: string; background: readonly AaidBackgroundItemView[] }` |
| `subagents` | session | `{ sessionId: string; subagents: readonly AaidSubagentRowView[] }` |
| `usage` | session | `{ sessionId: string; usage: AaidUsageView }` |
| `log` | connection | `{ level: 'debug' \| 'info' \| 'warning' \| 'error'; message: string }` |
| `banner` | connection | `{ level: 'info' \| 'warning' \| 'error'; message: string }` |

Rules: no full catalog per keystroke; no per-token snapshot; unknown frame is ignored; malformed
frame (fails `isAaidStreamFrame`) is dropped; the client validates every frame before dispatch.

## 5. State ownership

**BindingsStore** (`src/host/store/bindings.ts`) is the single durable writer:

```ts
interface BindingsStore {
  get(sessionId: string): Promise<AaidSessionBinding | undefined>
  put(binding: AaidSessionBinding): Promise<void>
  delete(sessionId: string): Promise<void>
  list(): Promise<readonly AaidSessionBinding[]>
  subscribe(listener: (sessionId: string) => void): () => void
}
```

It stores only `{hostId, paseoAgentId, agentKind, model, mode, thinking, options, locked,
lastTodos, turnBoundaries, subagents}`. No catalog snapshots, no turn events. Backend is
`ctx.storage.domain` when mounted, else `bindings.v2.json` via one atomic write queue (`S44`).

| State | Owner | Durability |
|---|---|---|
| Paseo credentials | `ctx.credentials` / settings | secret refs only |
| Session binding | `BindingsStore` | durable, single writer |
| Catalog cache | `host/paseo/catalog.ts` | optional separate file |
| Turn / queue / active stream | `host/runtime/*` | in-memory, rebuildable |
| Session log events | turn executor (preset or child mirror) | DSH persistence (`S10`) |
| Client UI / seat claims | `src/client/**` session scope | memory, disposed with view |
| Preset verdict | `client/isolation/preset-gate.ts` | memory, from `agentPreset` projection (`S35`) |

Hard rules: only `BindingsStore` writes bindings; loop owns turn boundaries; client mutates Host
only through RPC; subagent descriptor lives in the child and catalog in the parent (`S12–S14`).

## 6. Constructor seams for fakes

Every runtime module exposes its collaborators as a typed constructor argument object, no service
lookup inside the constructor. Fakes are structural; no module imports another module's concrete
class.

| Module | Constructor deps (minimum) |
|---|---|
| `host/paseo/client.ts` | `{ fetch: typeof fetch; now(): number; credentials: Pick<CredentialProvider,'resolve'>; timer: Pick<typeof setTimeout,'…'> }` |
| `host/paseo/catalog.ts` | `{ paseo: PaseoCatalogPort; now(): number; cache?: {read,write} }` |
| `host/store/bindings.ts` | `{ backend: {read,write}; now(): number; migrate?(raw): AaidSessionBinding }` |
| `host/runtime/turn-driver.ts` | `{ paseo: TurnPort; bindings: BindingsStore; emitter: StreamEmitter; clock: Clock; sessions: SessionPort; questions: QuestionPort }` |
| `host/runtime/stream-emitter.ts` | `{ append: SessionAppendPort; emit: (frame: AssistantStreamFrame) => void; now(): number }` |
| `host/runtime/interaction-bridge.ts` | `{ questions: QuestionPort; clock: Clock; queue?: {enqueue,dequeue} }` |
| `host/runtime/subagent-mirror.ts` | `{ agents: AgentCreatePort; subagents?: ProviderPort; catalog: CatalogPort; bindings: BindingsStore }` |
| `host/runtime/control-plane.ts` | `{ paseo: ControlPort; bindings: BindingsStore }` |
| `host/service.ts` | `{ connection, catalog, bindings, turnDriver, interaction, subagents, log }` (all ports above) |
| `client/store/connection.ts` | `{ fetch: ClientFetch; sse: SseFactory; clock: Clock }` |
| `client/isolation/seat-gate.ts` | `{ slots: SlotPort; verdict(): PresetVerdict; maxClaims?: number }` |

Ports are declared in `src/host/**/ports.ts` or next to the module; `AssistantStreamFrame`,
`Agent`, `Session` are imported as types only where structurally required.

## 7. State machines

`src/shared/state-machines.ts` is the only definition (faithful copy of the unions there;
the code wins on any drift):

- `ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'failed'`,
  driven by `connectionEvent(state, event)`; `canCall(state)` is true only for `'connected'`.
- `SessionBindingState = 'unbound' | 'creating' | 'bound' | 'detached' | 'failed'`, driven by
  `sessionBindingEvent(state, event)`; `isBound(state)` is true only for `'bound'`.
- `TurnState = 'idle' | 'opening' | 'sending' | 'streaming' | 'awaiting-tools' | 'settling' |
  'completed' | 'aborted' | 'failed'`, driven by `turnEvent(state, event)`
  (`abort-requested` / `error` are legal from every active state; only the terminal states
  `completed` / `aborted` / `failed` accept `reset`, back to `idle`).
- `InteractionState = 'none' | 'queued' | 'showing' | 'answered' | 'cancelled' | 'expired'`,
  driven by `interactionEvent(state, event)`; resolving twice is illegal.
- `PresetVerdict = 'aaid' | 'other' | 'unknown'`, computed by the pure
  `presetVerdict(agentPreset: string | undefined)` (`undefined` / `''` / whitespace → `'unknown'`).

Every transition returns `TransitionResult<S>` —
`{ ok: true, state } | { ok: false, code: 'ILLEGAL_TRANSITION' }`; illegal transitions are
results, not throws. The exported `*_TRANSITIONS` tables (keys `CONNECTION_TRANSITIONS`,
`SESSION_BINDING_TRANSITIONS`, `TURN_TRANSITIONS`, `INTERACTION_TRANSITIONS`) plus the
`*_STATES` / `*_EVENTS` lists are the exhaustive machine definition the tests assert against.
No ad-hoc state strings on the wire.

## 8. Validation boundary

The trust boundary is the runtime validators in `src/shared/protocol.ts`:
`isAaidRpcRequest`, `isAaidRpcResponse`, `isAaidStreamFrame` (plus `isAaidAction`,
`isAaidErrorCode`, `isAaidStreamType`, `isSessionScopedFrame`). Host validates inbound RPC with
`isAaidRpcRequest`; client validates inbound SSE frames and RPC responses with
`isAaidStreamFrame` / `isAaidRpcResponse`. (`src/shared/validation.ts` hardening, if added later,
must stay consistent with these guards.) No dependency beyond `src/shared`.

## 9. Compatibility notes

- Pre-step direct drive is intentional (`S5`); write-order changes require a Spike A re-run.
- Model/permission seat claims are empty occupants gated by `PresetVerdict === 'aaid'` (`S36`).
- Slash isolation has no public per-session seam (`S38`); internal wrapper is fail-open only.
