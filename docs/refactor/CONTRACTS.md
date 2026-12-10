# AAID Inter-Module Contract (frozen for the rewrite)

**Scope:** Phase 1–3 modules of `all-agents-in-dsh`. This file is owned by Phase 0; changes require an
architecture review. It is consistent with [PHASE0.md](./PHASE0.md); the numbered seam references
(`S…`) point there.

## 1. Dependency direction

```
src/shared/**          pure TS, no Node / DOM / DSH / React imports
   ▲        ▲
   │        │
src/host/**        src/client/**
   ▲                ▲
   └──── src/index.ts / src/preset/index.ts (composition only)
```

- `src/shared` is the only code both halves import. It must stay dependency-free (no zod in
  `validation.ts`; hand-written guards).
- `src/host` may import DSH Host packages and `src/shared`. It must not import `src/client`.
- `src/client` may import DSH client packages, React, and `src/shared`. It must not import
  `src/host` or Node built-ins.
- `src/preset` mounts Host listeners only; it calls the `ctx.aaid` service, never Paseo directly.
- Composition files (`src/index.ts`, `src/preset/index.ts`) may import both halves but hold no
  business logic.
- Forbidden edges: `shared → host/client`, `client → host`, any `ref/**` import at runtime, any
  `@deepseek-ai/dsh-client-ui-primitives` import in the client bundle (remove from `EXTERNAL` and
  bundle the local UI kit), any `appendPluginRecord()`.

## 2. Host service: `ctx.aaid`

Declared in `src/host/service.ts` and available on the Host Cordis context as `aaid`. Minimal
surface; everything else is internal to `src/host/runtime/*`.

```ts
interface AaidService {
  readonly connection: AaidConnectionState              // observable snapshot + subscribe
  readonly catalog: AaidCatalogState                    // providers/models/modes/options, no session data
  ensureConnected(): Promise<void>
  listHosts(): Promise<readonly AaidHostInfo[]>
  getSession(sessionId: string): AaidSessionView | undefined

  /** Called by the preset's pre-step listener. Never opens a native LLM step. */
  drivePreStep(input: {
    agent: Agent
    session: Session
    messages: readonly UserMessage[]
    turn: number
    step: number
    signal: AbortSignal
  }): Promise<'driven' | 'delegated'>

  /** Called by the preset's inbox listeners while a turn is running. */
  forwardSteer(sessionId: string, message: UserMessage): Promise<void>
  forwardQueue(sessionId: string, message: UserMessage): Promise<void>

  /** Interaction bridge entry points (Host → client cards). */
  askPermission(sessionId: string, request: AaidPermissionRequest): Promise<AaidPermissionDecision>
  cancelInteraction(sessionId: string, interactionId: string): Promise<void>

  /** Subagent mirror entry points. */
  openSubagent(sessionId: string, descriptor: AaidSubagentDescriptor): Promise<AaidChildHandle | undefined>
  closeSubagent(sessionId: string, childSessionId: string): Promise<void>

  /** Diagnostics; bounded ring, never a full log broadcast. */
  diagnostics(): readonly AaidDiagnostic[]
}
```

Rules:

- `drivePreStep` owns the write order in `S10`; it returns `'driven'` only after the durable
  `step/end` is committed. `'delegated'` means the caller should `await next()` (native path).
- `forwardSteer`/`forwardQueue` never write `user/message` themselves; the preset already owns input
  admission and the binding store records the Paseo message id.
- The service never writes `turn/start` or `turn/end`; those belong to `ReactLoopAgent` (`S5`).
- The service never writes `model/selection` for a standard session. It may select only when the
  agent is the AAID preset agent (`S19`, `S49`).
- All methods accept a cancellation signal or are short-lived; long work is session-scoped and dies
  with the agent/session binding.

## 3. RPC and SSE actions (single source: `src/shared/protocol.ts`)

The transport is `/api/aaid` (RPC) and `/api/aaid/stream` (SSE). Both ride `ctx.connection`'s auth
fence (`S40–S42`). Action names are literal strings; no aliases (`fork` is **not** `forkContext`).

### 3.1 RPC request/response

| Action | Request (abridged) | Response (abridged) |
|---|---|---|
| `host.list` | `{ refresh?: boolean }` | `{ hosts: AaidHostInfo[] }` |
| `connection.status` | `{}` | `{ state: ConnectionState; hostId?: string }` |
| `catalog.get` | `{ hostId?: string }` | `{ catalog: AaidCatalog }` |
| `catalog.refresh` | `{ hostId?: string }` | `{ catalog: AaidCatalog }` |
| `session.attach` | `{ sessionId, paseoAgentId? }` | `{ binding: AaidSessionBinding }` |
| `session.detach` | `{ sessionId }` | `{ ok: true }` |
| `session.state` | `{ sessionId }` | `{ state: SessionBindingState; queue: AaidQueueSnapshot }` |
| `turn.send` | `{ sessionId, text, attachments?: AaidAttachmentRef[], behavior?: 'steer'\|'queue'\|'interrupt' }` | `{ accepted: true }` |
| `turn.interrupt` | `{ sessionId }` | `{ accepted: true }` |
| `interaction.respond` | `{ sessionId, interactionId, answer: AaidAnswer }` | `{ accepted: true }` |
| `interaction.cancel` | `{ sessionId, interactionId }` | `{ accepted: true }` |
| `subagent.open` | `{ sessionId, childSessionId }` | `{ ok: true; childSessionId }` |
| `subagent.close` | `{ sessionId, childSessionId }` | `{ ok: true }` |
| `subagent.prompt` | `{ sessionId, childSessionId, text }` | `{ accepted: true }` |
| `control.model` | `{ sessionId, modelId, thinkingOptionId? }` | `{ ok: true }` |
| `control.mode` | `{ sessionId, modeId }` | `{ ok: true }` |
| `control.options` | `{ sessionId, options: Record<string, string> }` | `{ ok: true }` |
| `control.rewind` | `{ sessionId, toMessageId }` | `{ ok: true }` |
| `diagnostics.get` | `{ sessionId? }` | `{ entries: AaidDiagnostic[] }` |

Every request carries a client-generated `requestId`; the response echoes it. Unknown action →
`{ ok:false, error:{ code:'aaid/unknown-action' } }`. Host failures use the same envelope, never a
thrown string across the wire.

### 3.2 SSE frames

`/api/aaid/stream?sessionId=…` is `text/event-stream`; each `data:` line is one JSON frame.
Frames are **session-scoped** (one subscription per open AAID view) and carry a monotonically
increasing `seq` per connection. On reconnect the client sends `Last-Event-ID`; the server either
replays from the ring or emits `resync` with a full snapshot.

| Frame | Payload |
|---|---|
| `connection` | `{ state: ConnectionState; hostId?: string }` |
| `catalog` | `{ catalog: AaidCatalog }` (only on directory/host change) |
| `session-patch` | `{ sessionId, binding?: AaidSessionBinding; state?: SessionBindingState }` |
| `turn` | `{ sessionId, state: TurnState; turn: number; step?: number }` |
| `stream` | `{ sessionId, turn, step, frame: AssistantStreamFrame }` (pass-through frames `S16`) |
| `message` | `{ sessionId, turn, step, role:'assistant'\|'user'\|'tool'; message: AaidMessageSummary }` |
| `tool` | `{ sessionId, turn, step, callId, name, phase:'call'\|'result'; meta?: unknown }` |
| `interaction` | `{ sessionId, interaction: AaidInteraction }` |
| `queue` | `{ sessionId, queue: AaidQueueSnapshot }` |
| `subagent` | `{ sessionId, childSessionId, activity:'running'\|'inactive' }` |
| `diagnostic` | `{ sessionId?, entry: AaidDiagnostic }` |
| `resync` | `{ sessionId, snapshot: AaidSessionSnapshot }` |

Rules: no catalog on every keystroke; no per-token full snapshot; `stream` frames are accepted only
while the client holds the matching `turn`/`step`; an unknown frame is ignored (forward compatible),
a malformed frame closes the connection with a diagnostic.

## 4. Ownership of state

| State | Owner | Durability |
|---|---|---|
| Paseo host credentials | `ctx.credentials` / user settings | DSH-managed secret refs only |
| `sessionId → {hostId, paseoAgentId, agentKind, model, mode, thinking, options, locked, lastTodos, turnBoundaries, subagents}` | `src/host/store/bindings.ts` (single writer) | `ctx.storage.domain` if mounted, else `bindings.v2.json` atomic queue (`S44`) |
| Paseo catalog cache | `src/host/paseo/catalog.ts` (single owner) | optional separate `catalog-cache.json`; never mixed with bindings |
| Active turn / queue / stream state | Host `src/host/runtime/turn-driver.ts` + `stream-emitter.ts` | in-memory; reconstructable from session log + bindings |
| Session log events (`user/message`, `step/*`, `assistant/*`, `tool/*`, `todo/write`, `compaction/*`, `subagent/*`) | the component executing that turn (preset driver or child mirror) | DSH session persistence |
| Native client UI state (draft, open menus, seat claims) | `src/client/**` session-scoped stores | memory only; disposed with the `SessionBinding` |
| Preset verdict / seat ownership | `src/client/isolation/preset-gate.ts` + `seat-gate.ts` | memory only; derived from the `agentPreset` projection (`S35`) |
| Diagnostics | Host ring buffer | bounded memory; never a source of truth |

Hard ownership rules:

1. Only one module writes the bindings file. No snapshots of the catalog in it.
2. The Host never writes `turn/start`/`turn/end`; the loop owns them (`S5`).
3. The client never mutates Host state except through the RPC actions above.
4. The preset listener never writes outside `agent.ctx`/the current session, except the explicitly
   guarded `agent.model.select` and `ctx.llm.registerAdapter` (process-global by design, empty
   catalog) (`S47`).
5. `subagent/descriptor` is written in the child session, `subagent/catalog` in the parent; no
   third module may duplicate these facts (`S12–S14`).

## 5. State machines

`src/shared/state-machines.ts` is the only definition. At minimum:

- `ConnectionState = disconnected | connecting | ready | degraded | closing`
- `SessionBindingState = unbound | binding | idle | opening | sending | streaming | awaiting-tools | settling | failed | closed`
- `TurnState = idle | opening | running | awaiting-tool | completed | aborted | failed`
- `InteractionState = pending | answered | cancelled | expired`
- `PresetVerdict = unknown | aaid | other`

Every transition returns `{ ok: true; state } | { ok: false; reason }`; illegal transitions are
explicit results, not thrown errors. The Host and client must both consume these functions; no
ad-hoc string states in RPC/SSE payloads.

## 6. Validation boundary

`src/shared/validation.ts` exports `parseRpcRequest`, `parseRpcResponse`, and `parseSseFrame`
(plus narrow per-frame parsers). The Host validates inbound RPC; the client validates inbound SSE
and RPC responses. Unknown actions/frames are rejected with a diagnostic, not silently coerced.
No dependency beyond `src/shared`.

## 7. Compatibility notes

- The pre-step direct drive is intentional (`S5`); any change to the write order is a contract
  change and requires Spike A re-run.
- `conversation.input.model` / `.permission` claims are empty occupants gated by
  `PresetVerdict === 'aaid'`; a `standard` session must see the shipped native controls (`S36`).
- Slash isolation has no supported public per-session API (`S38`); treat the in-memory source
  wrapper as an internal, fail-open capability and never let it break standard sessions.
