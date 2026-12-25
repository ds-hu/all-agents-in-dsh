# Phase 0 — Verified DSH Seam Dossier

**Status:** architecture verification complete for code-level claims; runtime spikes not yet run.
**Installed DSH:** `0.2.2-rc.5` at `/usr/local/lib/node_modules/@deepseek-ai/dsh`.
**Repo state:** branch `refactor/aaid`, plan [REFACTOR_PLAN.md](../REFACTOR_PLAN.md).
**Rule of evidence:** a seam is `VERIFIED` only when the installed source at the cited line proves the
contract. Browser/runtime outcomes that code alone cannot prove are `UNCERTAIN` and name the exact
observation the spike must collect. A mechanism that exists but has no supported public API is
`BLOCKED` for the clean approach and lists the fallback.

Counts in this dossier: **VERIFIED 44 · UNCERTAIN 4 · BLOCKED 1**. The uncertain seams are `S5`
(runtime replay of a self-driven log), `S7` (scale of direct drive), `S32` (cold continuable child
resume) and `S40` (public vs private connection registration); `S38` is BLOCKED for a clean public
slash-isolation seam. Seams are numbered `S1…S49` so later phases can cite them.

> Paths below are shortened: `dsh-*` means
> `/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-*`.
> The one exception is `dsh-client-ui-slots`, whose npm cache symlink is broken in this image; its
> source was read from the profile copy `/tmp/tm/dsh-client-ui-slots` (same `0.2.2-rc.5` version).

---

## 0. Executive verdicts that change the plan

1. **`agent/pre-step` can host a whole external turn.** The loop claims inbox input, runs the
   waterfall, and when the listener returns `{ kind: 'enter', messages: [] }` at step 1 it writes
   **only** `turn/end { reason: { kind: 'completed' } }` and returns. The plugin must write every
   session event of that turn itself. This is real but relies on undocumented log-shape tolerance;
   it needs Spike A evidence, not merely source reading (`S1`, `S5`).
2. **`TokenUsage` has no `uncachedInputTokens` field.** The wire field is `inputTokens`; the token
   meter renames it to `uncachedInputTokens` for display. Four buckets are
   `inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`; the UI's four-bucket type is a
   projection, not the adapter contract. The plan's phrase is directionally right but its field name
   is wrong (`S19`).
3. **A `userQuestions` question with `intent.kind === 'approval'` does NOT automatically render the
   native `ApprovalCard`.** Native approval requests travel the separate `approval/request`
   waterfall. The supported reuse is: the plugin's client selector picks the pending question and
   calls `props.renderFactorySlot('conversation.approval.card', …)` exactly as `dsh-cua` does
   (`S25–S29`). The plan's Phase 3 already describes this; its "direct reuse" wording is misleading.
4. **`ctx.connection.register(ctx, …)` is not on the public `HostConnectionHandle`.** It exists as a
   private method of the implementation. The declared public API is
   `ctx.connection.rpc.handle(channel, handler)`. The private call is the dsh-ntr workaround, not a
   contract (`S39`).
5. **`subagent/catalog` v3 cannot express `mode: 'one-shot'`.** v3 only supports `continuable` and
   `external`. A one-shot mirror must use catalog v0/v1 plus a v3 `subagent/descriptor`. The plan's
   "v3 for both modes" is wrong (`S13`, `S14`).
6. **There is no exported `useProjection` hook.** `UseProjection` is a type delivered through slot
   props / the session standard kit. A plugin cannot import a React hook by that name (`S34`).
7. **`standDown` is not a DSH API.** It is dsh-ntr's local claim lifecycle. DSH gives you
   `slots.register(...) => dispose` plus `slots.inject(key, register)`; disposal is the release
   (`S35`).
8. **The slash trigger registry has no per-session source availability seam.** A public source can
   only add a group; it cannot suppress the host's `command` source for one session. Clean isolation
   is therefore `BLOCKED`; the only proven fallback is the dsh-ntr in-memory wrapper over the
   service's private `live.sources` (`S37`).
9. **`ctx.storage` is a hub, not a KV store.** Persistence needs the `domain` form mounted by
   `dsh-storage-domain`; otherwise `ctx.storage.form('domain')` throws. Treat it as optional and keep
   the JSON fallback (`S44`).

---

## 1. Seam a — `agent/pre-step` direct drive

### S1 — Event signature and dispatch subject: VERIFIED

`dsh-agent/src/runtime-types.ts:351` declares:

```ts
'agent/pre-step'(
  this: Scoped<Agent>,
  payload: {
    agent: Agent; messages: UserMessage[]; turn: number; step: number
    signal: AbortSignal; modelSelection: Readonly<ModelSelection>
  },
  next: () => Promise<PreStepDecision>,
): Promise<PreStepDecision>
```

Dispatched by `ReactLoopAgent.preStep()` at `dsh-agent-loop/src/agent.ts:303`:

```ts
const decision = await this.dispatch.waterfall(
  'agent/pre-step', { messages: claimed, ...position, signal, modelSelection: selection }, next,
)
```

`PreStepDecision` is `{ kind: 'reject' } | { kind: 'enter'; messages: UserMessage[]; startsRequestSeries?: true }`
(`dsh-agent/src/runtime-types.ts:136-147`). An `enter` return without `startsRequestSeries` is legal.

### S2 — Scope binding is really preset-scoped: VERIFIED

Two independent mechanisms compose:

- The preset registry binds each **agent ctx** to the preset generation's scope key:
  `bindScopeParent(key, generation.key)` at `dsh-agent-preset-registry/src/index.ts:305` inside
  `join()`, called from `mount()` / `composeFrom()` (`:298`, `:330`).
- Scope-filtered dispatch admits a listener tagged with an **ancestor** of the dispatched key:
  `scopeChainOf` walks parents at `dsh-scope/src/index.ts:128`; event admission extends up the chain
  (module header, `dsh-scope/src/index.ts:35-40`).

Consequence: a listener registered on the preset's own `ctx` receives `agent/pre-step` only for
agents whose ctx parent chain includes that preset generation. It does not receive standard-preset
agents. The `ScopeParentBinding.rebind` path (`:171`) is how a blank session switches preset
recompositions.

**Caveat:** a listener registered on an unscoped/root context sees every agent, and a listener kept
from an old preset generation stops seeing agents after recomposition. Register through the preset
plugin's `ctx`/`ctx.effect`, never `{ global: true }`.

### S3 — `prepend` and `next()`: VERIFIED

`installModelSelection` at `dsh-agent/src/model-selection.ts:159` uses `{ prepend: true }`, and the
agent-instructions listener at `dsh-agent-instructions/src/index.ts:330` shows the normal
`await next()` rewrite pattern. `prepend` is a Cordis waterfall registration option; order matters
because the model-selection notice is added before the step's user batch is committed.

### S4 — What "not calling next" means: VERIFIED

`next()` is the loop's own default proposal (runtime-context message + claimed messages), created at
`dsh-agent-loop/src/agent.ts:305-313`. A listener that returns without calling it simply suppresses
that proposal; nothing else runs. No cleanup is skipped: `preStep`'s `finally` only disposes the tool
set (`agent.ts:323-326`).

### S5 — Loop aftermath for `{ kind: 'enter', messages: [] }` at the first step: VERIFIED (source) /
UNCERTAIN (runtime log/UI acceptance)

At `dsh-agent-loop/src/agent.ts:363-368`:

```ts
if (phase.step === 0 && decision.messages.length === 0) {
  turnEnds = { kind: 'completed' }
  return false
}
```

`phase.step` is initialized to `0` by `wakeDriver()` (`agent.ts:244-252`). Therefore:

1. the loop writes **no** `step/start`, **no** `step/end`, and **no** `assistant/*`; it does **not**
   call the LLM adapter;
2. the `finally` block writes `turn/end { turn, reason: { kind: 'completed' } }`
   (`agent.ts:421-431`), after the listener has returned;
3. if `inbox.hasPending` is true the driver loops into a new turn (`agent.ts:432-440`).

The plugin owns the whole visible turn: it must write `user/message`, `step/start`, all assistant /
tool / todo / compaction events, and `step/end` itself, in that order, before returning. The log is
then `turn/start → user/message → step/start → assistant/message → tool/call → tool/result →
step/end → turn/end`; no core validator requires a step to be opened by the loop.

**UNCERTAIN runtime assertion:** client replay must accept a `step/start` written by a plugin and
assistant-stream frames whose `step` is 1 while the loop's own `phase.step` stayed 0. The source
shows no refusal (session append only validates event-local shape; the client folds stream frames by
attempt/turn/step, `dsh-api-session-controller/src/client/sessions/assistant-stream.ts`), but Spike A
must prove: live markdown/thinking/tool cards, then reload after a DSH restart, then a second turn.

### S6 — Live `agent` / `session` / `ctx` access: VERIFIED

The payload's `agent` is the live registry instance. `agent.session` is the live Session
(`dsh-agent/src/runtime-types.ts:194`), and `agent.ctx` is the agent-scoped context (`:203`). The
preset listener's own `ctx` is enough to call `ctx.llm`, `ctx.userQuestions`, `ctx.subagents`, etc.;
`emitAgentEvent` only needs a context and the agent (`dsh-agent/src/dispatch.ts:158`). Do not cache
`agent` across disposal; check `ctx.agents.get(agent.id) === agent` when a seam requires exact
liveness (the user-questions service performs the same check, `dsh-user-questions/src/index.ts:281`).

### S7 — Safe contract for driving a whole Paseo turn: VERIFIED design, UNCERTAIN at scale

Recommended contract (smallest sound surface):

```ts
ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal }, next) => {
  if (step !== 1 || messages.length === 0) return next()      // native path / continuations
  // 1. persist the claimed human messages (the loop will not)
  // 2. drive Paseo to settlement, appending step/start, frames, messages, tools, step/end
  // 3. return an empty enter so the loop opens no native step
  return { kind: 'enter', messages: [] }
}, { prepend: true })
```

Unsound variants to reject:

- returning empty **before** appending the claimed `user/message` loses the prompt (the inbox splice
  already removed it; `agent/inbox/claimed` is informational only, `dsh-agent/src/runtime-types.ts:325`);
- returning empty at `step > 1` without closing the previous step is legal to the loop but creates a
  step-less continuation turn; the driver should settle the claimed input in the same turn instead;
- calling `next()` and then also appending a full turn duplicates the native step. Never do both.

**Fallback if Spike A fails:** stop direct-driving. Let the native step run and make the silent
adapter return one text chunk containing the Paseo result; map each Paseo tool to a real DSH tool
call so the native loop performs the tool lifecycle. This is semantically worse (no live
interleaving) but is fully inside the public loop contract.

### S8 — Queue wake / no stranded `next-turn`: VERIFIED (with a design rule)

`ReactLoopAgent.wakeDriver()` re-enters the driver while idle; when the phase is not idle it only
latches a wake for maintenance or an aborted driver (`agent.ts:225-244`). The empty-step early return
closes the turn and then `if (this.inbox.hasPending) return false` at `agent.ts:432`; the outer
driver calls `wakeDriver()` again when it goes idle (`agent.ts:281-286`). Therefore a second message
queued during the listener's long-running pre-step is **not** automatically picked up inside the same
driver, but it remains in `inbox.nextTurn` and the status transition to idle is the safe re-entry
point. The plan's `agent/status + inbox.nextTurn.length > 0` listener is a valid belt-and-braces
wake, not the primary mechanism. A plugin must not clear the inbox.

---

## 2. Seam b — Session writes

### S9 — Allowed event types and append gate: VERIFIED

`Session.append` (`dsh-session/src/index.ts:858`) validates every event (JSON snapshot, surface
metadata, message shape) and rejects unknown types. The known vocabulary is
`KNOWN_SESSION_EVENT_TYPES` (`dsh-session/src/known-event-types.ts`), including all types below.
Types outside it are only readable on reload when written through `appendPluginRecord` with
`ignorable: true`; **the rewrite must not use plugin records** (the plan forbids them), so every event
must be a known type.

Surface event types are exactly `system/message`, `developer/message`, `user/message`,
`assistant/message`, `tool/result` (`dsh-session/src/types.ts:447`). They require a `surfaceOp`.
`turn/start`, `step/start`, `step/end`, `tool/call`, `todo/write`, `compaction/*`,
`subagent/descriptor`, `subagent/catalog` are non-surface and must **not** carry a `surfaceOp`.

### S10 — Shapes the driver writes: VERIFIED

| Event | Exact payload | Surface op | Writer in direct-drive mode |
|---|---|---|---|
| `user/message` | `UserMessage` (whole object, not `{message}`) | `{ surfaceOp: 'append' }` | plugin (for every claimed message) |
| `step/start` | `{ turn, step }` | none | plugin |
| `step/end` | `{ turn, step }` | none | plugin |
| `assistant/message` | `{ turn, step, message, stream, usage?, interrupted?: true }` | `{ surfaceOp: 'append' }` | plugin |
| `tool/call` | `{ turn, step, callId, name, arguments }` (`arguments` is the raw JSON string) | none | plugin |
| `tool/result` | `{ turn, step, message, error?, meta? }` | `{ surfaceOp: 'append' }` | plugin |
| `todo/write` | `{ todos: { content, status }[] }` | none | plugin |
| `compaction/start` | `{ compactionId, turn: number \| null, sourceCommandId? }` | none | plugin (only if asked) |
| `compaction/end` | `{ compactionId, turn: number \| null, sourceCommandId?, error? }` | none | plugin |
| `turn/start` / `turn/end` | `{ turn }` / `{ turn, reason }` | none | **loop only** |
| `model/selection` | `{ provider, model, reasoningEffort? }` | none | plugin, before pre-step |
| `subagent/descriptor` | v3 payload | none | plugin (child session) |
| `subagent/catalog` | v0/v1/v3 payload | none | plugin (parent session) |

Source: `dsh-session/src/types.ts:294-366`; tool/message types in `dsh-session/src/types.ts:360-374`;
todo in `dsh-tool-todo/src/types.ts:22-27`; compaction in `dsh-compaction/src/types.ts:19-75`.

`assistant/message.message` is a full `AssistantMessage` created by
`createAssistantMessage({ content, source: { provider, model } })`
(`dsh-llm/src/message.ts:260-271`), not a bare content array. Its `stream` is the exact compact
`AssistantStreamRecord[]`; the same records that produced the live frames. `usage` is required for
token accounting when known, but may be omitted when unknown.

`tool/result.message` is a full `ToolResultMessage` from
`createToolResultMessage({ callId, content, isError })` (`dsh-llm/src/message.ts:288-307`).

`compaction/start` must enclose an open turn only if `turn` is non-null; the coalesced summary
replacement itself is a separate surface event.

> **Correction (`DSH 0.3.0-rc.4`):** `dsh-session-format-v3-to-v4/src/relationships.ts` rejects
> a `compaction/end` without `error` unless a matching `compaction/summary` (with exact
> `shadowedRange`/`shadowedSeqs` on DSH's surface) was written, and rejects overlapping
> `compaction/start` or `turn/end` crossing an open compaction. External Paseo compaction does
> not shadow DSH's surface, so AAID must **not** append `compaction/start` / `compaction/end`
> into the native Session log — log it diagnostically instead.

### S11 — `validateStoredEvents` on reload: VERIFIED (corrected for DSH 0.3.0-rc.4)

`dsh-session-persistence/src/storage-contract.ts:69-97` and
`dsh-session-format-v3-to-v4/src/relationships.ts`:

- unknown event type **and** `ignorable !== true` → `SessionFormatUnsupportedError`;
- every event is re-adopted, which re-runs `validateSessionEventData`,
  `validateSurfaceMetadata`, and message-shape checks (`dsh-session/src/index.ts:172-185`);
- `request/header` with legacy `reason: 'fallback'` is rejected;
- **strict V4 lifecycle relationships ARE validated on disk load** (`assertReleasedV4Relationships`):
  - `turn/start`/`turn/end` and `step/start`/`step/end` must nest strictly and count monotonically;
  - every tool call's `assistant/message(tool-call)` → `tool/call` → `tool/result` must complete
    inside the same open step before `step/end` (or `turn/end`);
  - concurrent tool calls must therefore share a pure tool-only step (emitting tool-call-only
    `assistant/message` rows without transient `agent/assistant-stream` frames to avoid
    `ClientAssistantStream`'s `retainedAttempt` `rebaseline` before `step/end`), and interleaved
    text/reasoning must wait until that tool step closes;
  - embedded `assistant/message.stream` chunks must match `message.content` and `usage`
    (`assertCurrentAssistantStreams`).
- `meta`, `usage`, `arguments`, ids, and timestamps must remain plain JSON (no `undefined`,
  `Map`, class instances, negative zero).

### S12 — `subagent/descriptor` v3: VERIFIED

`dsh-subagent/src/descriptor.ts:48` pins version `3`. Base fields are `version`, `mode`, `provider`.
`one-shot` adds optional `label` (`:61`); `continuable` requires `label` and may add
`agentProvider`, `agentModel`, `agentReasoningEffort`, `persona`, `toolFilter` (see `:72-110`).
The descriptor is appended inside the child's initial turn, before its first request; it is
model-hidden and survives compaction. A cold resume requires the folded descriptor (v3 exact) and
the child header's `delegationDepth`.

### S13 — `subagent/catalog` shapes: VERIFIED, with a plan correction

`dsh-subagent/src/catalog.ts:32-44`:

- v0/v1: `{ version, childId, childCreatedAt, mode: 'one-shot' | 'continuable' | 'unknown', label? }`
- v1 external: `mode: 'external'`
- v2: `{ mode: 'external' }`
- v3: requires `name` (agent-name grammar) and only `mode: 'continuable'` or `'external'`.

There is **no v3 one-shot row**. For a one-shot mirror write catalog v1 and descriptor v3
(`mode: 'one-shot'`); the UI reads `subagentCatalog` and `subagent` independently. For a continuable
child write catalog v3 + descriptor v3. `name` must satisfy `isAgentName` (`catalog.ts:62-75`).

### S14 — Catalog/descriptor do not create the session: VERIFIED

They are plain log facts. The child Session must exist and be announced; its header must have
`origin: 'subagent'`, `parentSession: <parent id>`, `delegationDepth: >= 1`, and optionally
`agentPreset: 'aaid'`. `validateAddress` (`dsh-api-session-controller/src/history.ts:45-106`) is what
authorizes direct child reads: header origin/parent match + valid folded descriptor + address mode
match. Catalog membership is what lets the client discover the address
(`dsh-api-session-controller/src/client/sessions/manager.ts:160`).

---

## 3. Seam c — Live assistant stream

### S15 — Export path: VERIFIED

`emitAgentEvent` is exported from `@deepseek-ai/dsh-agent` (`dsh-agent/src/index.ts:27`) and declared
in `dsh-agent/src/dispatch.ts:158-166`:

```ts
emitAgentEvent(ctx, agent, 'agent/assistant-stream', { frame })
```

It builds a fresh fused dispatcher, injects `agent` into the payload, and emits through the agent
scope carrier. The event is `@mode emit` (`dsh-agent/src/runtime-types.ts:400`): listener failures are
logged and contained; it cannot veto the turn.

### S16 — Frame union and required fields: VERIFIED

`dsh-agent/src/runtime-types.ts:155-188`:

- `start`: `{ type:'start', attemptId: LlmAttemptId, revision: number, turn, step }`
- `chunk`: `{ type:'chunk', attemptId, revision, index: number, time: number, chunk: StreamChunk }`
- `end`: `{ type:'end', attemptId, revision, index: number, outcome: { kind:'committed', eventType:
  'assistant/message' | 'assistant/attempt', seq } | { kind:'abandoned' } }`

`attemptId` is branded by `LlmAttemptId()` (`dsh-llm/src/brand.ts:62`); a plugin may construct it
directly. `revision` must be **monotone and increase by exactly one per emitted frame** within one
agent lifecycle, starting at 1. `index` on `chunk` is dense zero-based; on `end` it is the number of
chunks sent. `time` is a safe integer millisecond timestamp reused by the durable stream record.

`StreamChunk` (`dsh-llm/src/types.ts:496-508`) is the only legal chunk vocabulary:
`block-start`, `text-delta`, `reasoning-delta`, `tool-call-delta`, `block-end`, `usage`, `finish`.

### S17 — How the native client folds frames: VERIFIED

`dsh-api-session-controller/src/history/assistant-stream.ts:17-26` accepts every agent stream,
keyed by session, and rewrites `start.startedAfterSeq = session.seq - 1`. The browser
`ClientAssistantStream` (`.../client/sessions/assistant-stream.ts`) rejects:

- a `revision` that is not exactly previous+1 (or first revision 1);
- a chunk index that is not dense;
- an `end.committed.seq` that is not the seq of a durable `assistant/message` (or
  `assistant/attempt`) with matching turn/step, `surfaceOp: 'append'`, and `seq > startedAfterSeq`;
- a settlement arriving before its durable event.

Therefore **append the durable event first, then emit `end`** with its returned `seq`. This is the
single most failure-prone ordering in the rewrite.

### S18 — Usage four-bucket contract: VERIFIED (with name correction)

The adapter/wire type `TokenUsage` (`dsh-llm/src/types.ts:182-196`) is:
`inputTokens`, `outputTokens`, `totalTokens?`, `cacheReadTokens?`, `cacheWriteTokens?`,
`reasoningTokens?`. There is no `uncachedInputTokens` on the wire.

The token meter projection (`dsh-token-meter/src/usage-projection.ts:15-29`) maps
`inputTokens → uncachedInputTokens` and defaults missing cache buckets to 0. The four display
buckets are disjoint. `normalizeUsage` (`dsh-token-meter/src/turn-usage.ts:81-124`) enforces:

- all counts non-negative safe integers;
- `reasoningTokens <= outputTokens`;
- prompt total = `inputTokens + cacheReadTokens + cacheWriteTokens`;
- if `totalTokens` is present it must be `>= prompt + output`;
- if both cache buckets are present, total must be exactly `prompt + output`; if either is absent,
  `totalTokens` is required for exactness.

For Paseo, compute `inputTokens = prompt - cacheRead - cacheWrite` **clamped at 0**, never
`Math.max(0, prompt - cached)` applied only to one bucket. Emit `usage` on **both** the last stream
chunk and `assistant/message.usage` so `assistant/message` remains self-contained.

---

## 4. Seam d — Model route

### S19 — `agent.model.select`: VERIFIED

`AgentModel.current()` / `.select()` at `dsh-agent/src/model-selection.ts:105-116`. `select` appends
`model/selection` only when the full selection (provider/model/effort) differs from the recorded
one. Scope is whatever the agent's model object is; it is per-session and does not touch
`agentDefaultModel`. Call it before `pre-step` computes `selection`:
the safest hook is `agent/inbox/inserted` (fired synchronously during `send`/`followUp`, before
`wakeDriver`), or `agent/created` for a resumed agent that already has a pending inbox. Do **not**
rely on `agent/pre-step` to select: the selection is read at `agent.ts:296`, before the waterfall.

`preStep` throws if no selection exists (`agent.ts:297-299`), so a silent route must be selected
before any admitted turn.

### S20 — Adapter registration: VERIFIED

`ctx.llm.registerAdapter(['aaid'], adapter)` at `dsh-llm/src/index.ts:416`. It returns a disposer
handle (`AdapterRegistrationHandle`). Duplicate provider routes throw `DUPLICATE_ADAPTER`.
`LlmAdapter` requires only `stream()`; defaults are:

- `providerInfo()` → `{ id: provider, name: provider }`
- `listModels()` → `[]`
- `resolveModel()` → `{ provider, id: model, name: model }`
- `prepareCall()` → default metadata + same stream.

So a "silent" adapter is ~20 lines: override `providerInfo` to a neutral name,
`resolveModel` to return `{ provider:'aaid', id:model, name, inputModalities:['text','image'],
context:{ contextWindow } }`, `listModels` to `[]`, and `stream` to an async generator that yields
nothing (or a minimal `{ type:'finish', reason:{ kind:'stop' } }` if the loop needs a finish record).

### S21 — Guaranteeing `listModels('aaid') === []` never leaks: VERIFIED

`buildModelCatalog` (`dsh-api-session-controller/src/catalog.ts:20-67`) drops any group with zero
models (`.filter(group => group.models.length > 0)`). Thus an empty catalog means zero AAID rows in
the native model selector and `/model` popup. `listConfigurableProviders()` is a separate list used
for API-key settings; do not implement provider settings metadata, and the silent provider will not
appear as a configurable provider. `modelAvailable()` will report `false` for an `aaid` selection,
which is why a `selectModel` RPC from the native UI must never be allowed for AAID sessions (the
seat gate removes the selector).

The plan's guard is still recommended: a defensive `agentDefaultModel` wrapper refuses
`saveSelection({provider:'aaid'})`. Source: dsh-ntr `src/agent-default-model.ts`. Do not replace the
service; wrap its `saveSelection` in a preset/host effect and delegate every other member. `currentSelection()`
arriving as `aaid` can only come from a corrupted profile; the wrapper should fall back to the
previous value.

### S22 — Image admission: VERIFIED (and the reason for `inputModalities`)

`dsh-api-session-controller/src/commands.ts:344-360` reads `agent.model.current()` and calls
`ctx.llm.resolveModelInfo`. It rejects the prompt only when `inputModalities` is defined **and does
not include `'image'`**. Therefore the silent adapter must return `['text','image']`, as the plan
says. Returning `undefined` also admits images but hides capability from other consumers; explicit
`['text','image']` is correct.

### S23 — `agent/pre-step` requires no key: VERIFIED

`preStep` resolves tools and assembles the prompt but never calls `llm.stream`. A configured
`agentDefaultModel` (provider/model) is enough. The plan's claim that a silent adapter is needed
because of a "zero API key pre-step error" is imprecise: the actual requirement is a selected
provider/model and, if normal native steps ever run, a registered route. Registering `aaid` keeps
the native fallback alive and prevents `NO_ADAPTER` title/summary calls from failing.

---

## 5. Seam e — Interaction

### S24 — `ctx.userQuestions.ask` request/answer: VERIFIED

`dsh-user-questions/src/index.ts:291-390`; types in `dsh-user-questions/src/types.ts`.
Request fields: `agent?`, `questions[]`, `signal?`, `wait?: { callId, timed?: true }`.
Question item: `{ id, question, detail?, header?, options?, multiSelect?, intent? }`.
Option: `{ label, description? }`.
Answer: `{ answers: [{ id, selected: string[], custom?, skipped? }] }`.

Validation performed by `ask`:

- zero questions → `EMPTY_QUESTIONS` (so "empty options" means a question with no `options`, not an
  empty question list);
- `intent.approval`: exactly one question, `detail` required, `multiSelect` forbidden, distinct
  action labels, `options.length === labels.length` (approve + reject + optional always), no
  `wait`, and all labels must name real options;
- `intent.plan-review`: `detail` required, `approve` must name an option; other options decline;
- `agent` must be the exact live registry instance, and an explicit `origin:'subagent'` caller is
  rejected with `DELEGATED_CALLER` (`:281-289`). This means the **parent** AAID agent asks; a child
  agent's own `ask` is refused.

### S25 — Approval intent prompts are not approval cards: VERIFIED

`AskUserQuestionIntent` is presentation-only (`types.ts:30-76`). `dsh-client-ui-user-questions`
selects a pending question; `QuestionComposer` renders `PlanReviewPanel` for `plan-review` and the
generic flow otherwise (`QuestionComposer.tsx:160-167`). No source path maps `intent.approval` to
`ApprovalCard`. The only production examples are `dsh-cua` selectors
(`dsh-cua/src/client/ApplicationApproval.tsx:12-50`), which elect the pending question and render the
factory. The plan's Phase 3 design (`interaction-card.tsx` doing exactly this) is the correct one.

### S26 — `conversation.approval.card` factory: VERIFIED

Declaration: `dsh-client-ui-approval/src/client/contract/slots.ts:23-33`.
Signature (`dsh-client-ui-slots/src/index.ts:521-529`):

```ts
renderFactorySlot<F>(name: F, props: FactoryInputPropsOf<F>, options?: {
  slots?: Partial<{ [N]: FactoryLocalComponent<F, N> }>
  fallback?: ReactNode
}): ReactNode
```

`ApprovalCardInput` (`approval/contract/slots.ts:207-230`):
`{ requestKey, title, description?, warning?, subject?, callId?, allowLabel?, canAnswer(): boolean,
onAllow(): Promise<void>, onReject(): Promise<void>, onAlways?(): Promise<void> }`.
It declares child `conversation.approval.detail` keyed by `callId`; if you pass a `callId`, the card
will render the correlated tool detail through that slot. For an AAID request there is usually no
DSH tool call, so **omit `callId`** and put the detail in `description`/`warning`; `requestKey` is
your stable interaction id (for example `aaid-approval:<requestId>`).

### S27 — `id` / `callId` / `approval.detail` interaction: VERIFIED

- `question.id` identifies the answer; it is echoed in `answers[].id`.
- `intent.approval` has its own `callId?`, which is only "logged tool invocation whose arguments
  contain the plan" for `plan-review` and is not used by approval validation.
- `ApprovalCardInput.callId` is the **only** thing that populates the approval detail child slot.
- `request.wait.callId` is the 4th, unrelated field: it binds a blocking wait to a real
  `ask_user_question` tool call and requires a live tool execution. Approval intents forbid `wait`;
  plain questions may use it only when the Host itself owns the matching tool call.

For Paseo approvals, use no `wait`, no `callId`, and a stable `question.id`. The card's callbacks
resolve `ask()`.

### S28 — Plan review intent: VERIFIED

Use `intent: { kind:'plan-review', approve:'Approve', callId? }`, one question, `detail` = plan
markdown, and at least the approve label in `options`; every other option is a decline. The native
panel renders `conversation.plan-review.actions` and returns the selected label. It does not require
the native plan-mode service.

### S29 — Cancel/abort semantics: VERIFIED

`s signal` is checked before and after the waterfall; an aborted signal throws
`UserQuestionError('ASK_ABORTED')` and the client card closes. A pending request can also be settled
from another client; the browser's submission is dropped after settlement and the card is removed by
the projection. The Host bridge must therefore treat `ASK_ABORTED` and `CANCELLED` as normal
turn-abort outcomes, not errors, and must not leave a 120s timeout race in place. Pending questions
are serialized by the bridge per session; concurrent Paseo `permission_requested` events must queue.

---

## 6. Seam f — Subagents

### S30 — Public `ctx.subagents` surface: VERIFIED

`dsh-subagent/src/index.ts`:

- `startActivation(spec)` (`:267`), overload with a reserved `childId` (`:252`);
- `registerProvider(provider)` (`:522`) returns a disposer;
- `rootOf(agent)` (`:388`), `sendMessage`, `interrupt`, `deliverPrompt`, `listDescendants`,
  `catalog`/`identity` readers exposed as Remote methods.

`startActivation` requires `provider`, `parent` exact live agent, `label`, `delivery`, `signal`, and
optionally `childId`, `name`, `agentPreset`, `agentOptions`, `outputSchema`, `maxDepth`. It creates
the child only through the provider manager and returns `{ childId, name, messageId, result,
dispose }`.

### S31 — Creating a real child session outside `startActivation`: VERIFIED (public registry API)

`ctx.agents.create(options)` is the public AgentRegistry API (`dsh-agent/src/index.ts`,
`AgentRegistry.create`), with `CreateAgentOptions` containing `id`, `meta` (`cwd`, `parentSession`,
`origin:'subagent'`, `delegationDepth`, `agentPreset`), `seed?`, `agentOptions?`, and `setup?`.
`ctx.agents.resume` is the corresponding cold-resume path. The header validators accept exactly
`origin === 'subagent'` and a non-negative safe integer `delegationDepth`
(`dsh-session/src/index.ts:132-139`).

The prerequisite is a live parent agent; create the child with `sessionPersistence` mounted so it
can be reloaded. A standalone plugin can do this inside its Host service, but it owns the child
handle and must dispose it; the subagent manager does not know the child.

### S32 — Descriptor/catalog written by hand: VERIFIED (log), UNCERTAIN (continuable control)

Writing descriptor v3 + catalog v3 makes the child appear in the native catalog and open in the main
view / sidebar (client reads projections; authorization reads header + descriptor + parent edge).
For a follow-up prompt, `ctx.subagents` cold-resume requires:

1. the parent root agent must be live (`resolveCreationAncestry` rejects a cold tree,
   `dsh-subagent/src/manager.ts:623-690`);
2. each creation edge must have a catalog entry whose `name` matches the child (`:647`);
3. the child's descriptor must be `mode:'continuable'` with a JSON-clean snapshot;
4. the provider named in the descriptor does not have to be registered for a **cold resume**
   (`materialize` never looks it up), but a **fresh** `startActivation` does.

So manual creation is sufficient for viewing and for `one-shot`; it is provisionally sufficient for
`continuable` follow-up only if the parent stays live. This is exactly the plan's alternative
concern. Spike B must test cold KI: parent reopened after restart, then follow-up from the child.

### S33 — `registerProvider` fallback: VERIFIED

`ctx.subagents.registerProvider({ name, capabilities, inheritsParentContext, start?,
prepareContinuable? })` (`dsh-subagent/src/types.ts:321-363`). For a local/continuable child,
provide `prepareContinuable` and **no** `start`; `capabilities` must declare `agentOptions` (and
`agentPreset` if the child selects a preset). The manager owns child creation, descriptor, catalog,
delivery, cold resume, and disposal. `name` must be unique; `startActivation`'s `provider` is that
name.

Recommended fallback: register an `aaid-child` provider whose `prepareContinuable()` returns `{}`
(fresh context) and `capabilities: { agentOptions: true, agentPreset: true, outputSchema: false,
depthLimit: true }`. This is strictly more robust than manual `agents.create` and is the preferred
route if manual cold resume fails Spike B. For one-shot, the manager has no one-shot local mode; a
one-shot mirror must remain manual.

### S34 — Third-party authorization: VERIFIED boundaries

- Direct history read is allowed only through a parent address; the header must be
  `origin:'subagent'` with matching `parentSession` and a valid descriptor (`history.ts:45-106`).
- Ordinary session routing rejects subagent headers (`agent.ts:99-110`).
- The manager's `sendMessage`/`deliverPrompt` requires a live root and catalog ancestry; an arbitrary
  plugin cannot impersonate another tree (`manager.ts:623-690`).
- `ctx.userQuestions.ask({ agent: child })` rejects a child caller with `DELEGATED_CALLER`; ask as
  the parent.

---

## 7. Seam g — Client seams

### S35 — `UseProjection` and `agentPreset`: VERIFIED (type), with correction

`UseProjection` is exported as a **type** from `@deepseek-ai/dsh-api-session-controller/client`
(`dsh-api-session-controller/src/client/index.ts:42`, defined at
`.../sessions/projection-store.ts:38-47`). It is a standard-kit prop (`useProjection`) supplied to
slot components; there is no module-level hook to import. Inside a composer/turn component:

```tsx
function PresetGate({ useProjection }: PropsRuntime<'conversation.composer'>) {
  const preset = useProjection('agentPreset') // string | null | undefined
  ...
}
```

The `agentPreset` projection key is owned by `dsh-agent-preset-registry/src/session.ts:40-53`, is
initialized from the header and updated only by `agent-preset/selected`; it is `null` before any
selection and `undefined` when the projection is unavailable. Treat `undefined` as "not AAID"
(fail-open), and refresh on `agent-preset/selected`.

### S36 — `conversation.input.model` / `permission` single-slot semantics: VERIFIED

Both are `{ kind:'single', scope:'session', owner: InputControlOwnerProps }`
(`dsh-client-ui-conversation/src/client/contract/slots.ts:355-362`), rendered unconditionally by
`InputBar` (`.../skeleton/InputBar.tsx:529,541`). Registration rules (`dsh-client-ui-slots/src/index.ts:1200-1290`):

- same cell at the **same priority** (default 0) throws, naming the occupant;
- distinct priorities coexist, lowest renders;
- `register` returns a disposer; `ctx.slots.inject(key, () => register(...))` runs only when the slot
  is declared and ties the registration to the caller's fiber.

**Runtime correction:** the dsh-ntr model-seat header documents that the desktop client runner
rewrites non-chain priorities with a page-global decreasing counter, making "last registered wins"
rather than declared rank. Therefore a seat must verify the winner via `entriesOfSlot(key)` and
re-register (bounded) when a rival took the cell. `standDown()` in dsh-ntr is that local claim's
release method; DSH itself has no such API. The rewrite should implement its own `SeatClaim` with
`sync()` / `dispose()` and only call `slots.register` while the preset verdict is AAID. On release,
dispose the registration and do **not** try to "transfer" the cell; the shipped native selector wins
again automatically because its registration is still live below.

For the model cell, the occupant should be an **empty** fragment in AAID mode (the model belongs to
Paseo and is shown in `conversation.input.right`); do not register a fake native model selector. The
permission cell is also empty because DSH permissions do not govern Paseo. This keeps the native
`conversation.input.model.options` child intact for ordinary sessions.

### S37 — Slot key catalog: VERIFIED

| Key | Kind / scope | Evidence |
|---|---|---|
| `conversation.input.left` | list / session | `conversation/contract/slots.ts:320` |
| `conversation.input.right` | list / session | `:325` |
| `conversation.input.model` | single / session | `:362` |
| `conversation.input.permission` | single / session | `:355` |
| `conversation.input.dock` | list / session | `apply.ts:352` |
| `conversation.composer.dock` | list / session | `ui-chat/apply.ts:343-349` |
| `conversation.chat.turnTail` | list / session | `ui-chat/chat/register-node-renderers.ts:94` |
| `conversation.hero.options` | list / session | `conversation/contract/slots.ts:300` |
| `conversation.session.header.actions` | list / session | `:254` |
| `conversation.session.header.actions.subagent.footer` | list / session | `ui-subagent/src/client/slots.ts:6` |
| `sidebar.session.row.leading` | list / root | `ui-workspace/contract/slots.ts:161` |
| `sidebar.right.pane.tab` | keyed / root | `ui-deliverables/src/client/index.ts:90-92` |
| `plugins.bundle.config` | keyed / root | `ui-plugin-manager/slot-contract.ts:159` |
| `settings.section` | list / root | `ui-agent-preset/src/client/index.ts:283` |
| `tool.call.toolview` | keyed / session | `ui-action-cards/src/client/mount.ts:60` |

Register an `inject` face for session-scoped occupants when they need session services; without it
they receive only the standard kit and can fail as an abdication (dsh-ntr model-seat header,
`ref/dsh-ntr/src/client/model-seat.tsx:120-190`).

### S38 — `inputTriggers` source wrapper: VERIFIED contract / BLOCKED for clean isolation

Public service face (`dsh-client-ui-input-trigger/src/client/contract.ts:11-24`):
`registerSource(src) => disposer`, `sessionOf(actx) => controller`.
`InputTriggerSource` (`.../src/types.ts:160-260`) requires `trigger`, `name`, `candidates()`,
`onPick()`; optional `order`, `header`, `matchSpace`, `matchEnter`, `matchClaim`, `warm`, `lexicon`,
`subscribeLexicon`, `openReference`. A source is registered **globally**; hooks receive
`{ sessionId }` and can branch per session, but registration cannot suppress another source. There
is no official per-session availability API.

`InputTriggerService` keeps sources in a private `live.sources` (`service.ts:34-76`). dsh-ntr wraps
those live objects in memory by structural probing (`ref/dsh-ntr/src/client/slash-isolation.ts`),
which is the only proven way to make `/` belong to AAID for one session. This is an **internal API**
(TS `private`, runtime accessible). Public fallback: do nothing, so AAID sessions see DSH commands
(and the plan's 8s hang must be abolished by removing the old wait). Spike C must decide whether to
accept the in-memory wrapper; if not, AAID `/` cannot be isolated.

### S39 — Client module external whitelist: VERIFIED

`dsh-client-modules` is a lazy CJS loader. A bundle may `require` only the frozen platform seed
(`PLATFORM_MODULES`, documented in `dsh-client-modules/README.md:55`) plus exact
`dsh.client.external` requests. A dynamic provider must precede its consumers; self-requests and
cycles are rejected (`src/index.ts:543-590`). Type-only imports are erased and create no request.
This repo currently declares no `dsh.client.external`; the rewrite must keep it that way or list only
real package rows. The plan's removal of `dsh-client-ui-primitives` from `EXTERNAL` means the
component set is bundled (React remains a platform singleton); that is legal and does not affect the
external whitelist.

---

## 8. Seam h — Host transport and host services

### S40 — `ctx.connection.register`: UNCERTAIN / private

The public `HostConnectionHandle` (`dsh-client-connection/src/rpc.ts:206-275`) exposes `rpc`,
`fetch`, `browserPeer`, trust/admission helpers, and peer creation. `rpc.handle(channel, handler)`
(`:186`) is the declared channel API. The implementation class also has a private
`register(owner, channel, handler)` (`rpc-host.ts:253`) that `rpc.handle` calls with its own context.
dsh-ntr calls that private method with the plugin ctx to avoid a 0.1.7-rc-era "webServer without
inject" failure (`ref/dsh-ntr/AGENTS/host.md §1`).

**Observation needed:** in a real 0.2.2-rc.5 Web launch, does `ctx.connection.rpc.handle('/aaid', …)`
register successfully and survive a page reload? If yes, use the public API and never touch
`register`. If no, use the structural-probe fallback exactly as dsh-ntr does:

```ts
type ChannelRegisteringConnection = {
  register?: (owner: Context, channel: string, handler: ConnectionRpcHandler) => () => Promise<void>
}
```

Prefer `register` when callable, fall back to `rpc.handle`; if `register` returns a non-disposer,
keep the registration and return a no-op disposer. Do not reimplement envelope/auth logic.

### S41 — `ctx.connection.fetch.register`: VERIFIED

`dsh-client-connection/src/rpc.ts:150-176`: `register(route)` returns an async disposer.
`ConnectionFetchRoute` requires `path` (must be an exact path below `/api`, validated at
`rpc-host.ts:401-410`), `methods` (non-empty unique subset of GET/HEAD/POST), `requestBody`
(`'buffered' | 'streaming'`), and `fetch(request) => Promise<Response>`. So the SSE route is
`{ path:'/api/aaid/stream', methods:['GET'], requestBody:'buffered', fetch }`; a PUT/POST upload is a
separate route. Exact routes are reachable only by an **owner principal**; other peers get 403
(`rpc-host.ts:228-234`).

### S42 — Auth fence and SSE backpressure: VERIFIED

The `/api` carrier applies Host/Origin and browser auth before dispatch: `connection.admit(req)` in
`dsh-client-connection/src/index.ts:156-166`; rejection is 401/403 and never reaches a plugin route.
Exact Fetch routes bypass Gateway access checks but still require the owner principal.
The node:http bridge (`http-bridge.ts:53-127`) honors `res.write() === false` + `drain`, aborts on
client close, and applies a 300 MiB default body cap; streaming routes bypass the aggregate cap and
get real backpressure from `Readable.toWeb(req)`. A plugin's SSE response must use a `ReadableStream`
and stop producing on cancellation; the bridge then propagates backpressure.

### S43 — `ctx.credentials`: VERIFIED

`dsh-credentials/src/index.ts:150`: `ctx.credentials: CredentialProvider`. Key operations:
`resolve(ref)`, `describe(ref)`, `modifyRecord(key, …)`, and key helpers `credentialRef`,
`credentialKey`, `parseCredentialKey`. An empty stored value is absent everywhere. Use
`ctx.get('credentials')` as optional unless the credential is required; never write a secret into
config/YAML.

### S44 — `ctx.storage`: VERIFIED / optional

`dsh-storage/src/index.ts:47-90`: `Storage` is a hub with `mount(form, facility)` and
`form('domain')`; the `domain` facility is mounted by `dsh-storage-domain` and is the KV/domain
API. Without that plugin, `form('domain')` throws `form-not-mounted`. The rewrite must probe
`ctx.get('storage')` and `try { storage.form('domain') } catch`, then fall back to the JSON file
store with a serialized atomic write queue. Do not assume `ctx.storage` itself is a KV map.

### S45 — `ctx.attachments`: VERIFIED

- `readImage(ref, signal?) => Promise<StoredImageAttachment>` (`dsh-attachment/src/index.ts:195`);
- `readFileStream(ref, signal?) => AsyncIterable<Uint8Array>` (`:247`);
- `fileHostPath(ref) => string | undefined`;
- `admitPromptContent`, `saveImage`, `saveFileStream` and the limits are public.

`readFileStream` is unsupported by a provider that cannot read verbatim files and throws
`ATTACHMENT_FILES_UNSUPPORTED`; handle that explicitly. For pure-image / pure-file input, read from
the claimed message's `ImageBlock`/`FileBlock` references, never rescan history.

### S46 — `ctx.workingDirectory`: VERIFIED

`WorkingDirectoryService.get(session): string` (`dsh-working-directory/src/index.ts:141`) returns the
current recorded directory or the deployment default; `ensure(agent, signal?)` validates and
recovers, `set(agent, path)` commits a `working-directory/change`. For AAID CWD prefer
`ctx.workingDirectory.get(session)` then `session.header.cwd`; if a Paseo Worktree is selected, use
the worktree path for Paseo only and do not silently `set()` DSH's directory.

---

## 9. Seam i — Cross-preset isolation proof points

### S47 — Global state a preset listener can still mutate: VERIFIED

A preset-scoped `agent/pre-step` listener only sees its own agents, but it can still reach:

1. **Global default model** via `ctx.agentDefaultModel.saveSelection()` (process-wide, persisted to
   the profile) — never call it from a preset listener except through a guard that rejects
   `provider === 'aaid'`.
2. **Global LLM registry** via `ctx.llm.registerAdapter` — register `aaid` once at plugin `apply`
   scope, not per session; the route is process-global but invisible because its catalog is empty.
3. **Global client slots** — slot registrations are page-global; the seat claim must be gated by the
   session's `agentPreset` projection and disposed immediately when it is not AAID.
4. **Global trigger sources** — `inputTriggers.registerSource` is page-global; no per-session source
   can outrank the host's command source (S38).
5. **Global config/settings** — `ctx.settings` writes and any `.volatile()` config are deployment-wide;
   session-scoped preferences belong in the binding store or session projections.
6. **Projections** — registering a new `SessionProjectionMap` key is process-global (fold definition),
   but the values are per-session. Do not register a key whose semantics differ by preset.

### S48 — Safe per-session state ownership: VERIFIED

The only clean per-session stores are:

- the Session log (events/projections) — authoritative, survives restart;
- `agent.ctx` scoped services/effects — die with the agent;
- the Host binding store keyed by `sessionId` — plugin-owned but single-writer;
- client `SessionBinding`/scope effects — die with the session view.

Do not use module-level maps keyed by session without disposal; the old `TurnRegistry.sessions`
leak is exactly that failure.

### S49 — Native preset zero-contact checklist: VERIFIED

For a standard session, the AAID footprint must be zero:

- no `model/selection` with provider `aaid` (only written on AAID `inbox/inserted`/`created`);
- no `aaid` model rows (`listModels` empty → catalog groups filtered);
- no AAID slot registration (verdict false → no `register`);
- no AAID trigger wrapper active (wrapper passes through when verdict false);
- no `/api/aaid/*` requests (client transport checks verdict before opening SSE);
- no `aaid` default model (guard);
- no AAID preset listener firing (scope proof, S2).

---

## 10. Plan claims corrected

| Plan claim | Verdict | Correction |
|---|---|---|
| `agent/pre-step` is strictly preset-scoped through `scopeTarget(agent, agent)` | Partly | `scopeTarget` binds the **agent**; preset isolation comes from `bindScopeParent(agentCtx, presetGeneration)` and ancestor admission. Both are needed (`S2`). |
| Return `{kind:'enter',messages:[]}` is a documented pattern | No | It is legal but undocumented. The only in-tree users are reject/empty special cases, not full self-drive. Spike A must prove it. |
| Session `validateStoredEvents` checks step/turn pairing | No | It checks event language, JSON, surface metadata, and message shape only (`S11`). |
| `subagent/catalog` v3 supports one-shot | No | v3 is continuable/external only; use v1 one-shot (`S13`). |
| `ctx.userQuestions` approval intent renders the native approval card | No | A client selector must call `renderFactorySlot('conversation.approval.card')` (`S25-S26`). |
| `useProjection` is an importable hook | No | It is a slot prop typed by `UseProjection` (`S35`). |
| `standDown` is a DSH API | No | It is dsh-ntr's local claim release; DSH uses disposers (`S36`). |
| `ctx.connection.register` is public | No | It is private; `rpc.handle` is public (`S40`). |
| `ctx.storage` is directly usable | No | It is a hub; `domain` form is optional (`S44`). |
| `uncachedInputTokens` is the adapter field | No | Adapter uses `inputTokens`; the meter projects the four buckets (`S18`). |

---

## 11. Phased Spike Plan (do not implement here)

All spikes run against exactly `DSH 0.2.2-rc.5`, Node 22.22.1, a temp `DSH_HOME`, and a fixture
plugin/preset built from the repo. No vendor API key is needed for A/C. Do not use local
browser/build; use GitHub Actions as the repo's global rule requires.

### Spike A — pre-step direct drive

**Setup:** fixture preset `spike-aaid` mounting a host plugin that registers a silent `aaid` adapter
and the preset-scoped listeners; a client plugin that registers a stream renderer/tool views (can
reuse native ones). Temp DSH home; install DSH from npm in the job.

**Runtime assertions (machine-checkable):**

1. Start a session, send `"hello"`, and assert via the Host JSON log / session file:
   `turn/start(1) → user/message → step/start(1,1) → assistant/message(1,1, surfaceOp append) →
   step/end(1,1) → turn/end(1, completed)`, with no native `assistant/message` from the loop.
2. Emit `start`/two `chunk`s/`end(committed, seq of the appended assistant/message)`; assert the
   client stream endpoint delivered frames in order and that `assistant/message.stream` equals the
   chunk sequence.
3. Include a `bash` tool call with `arguments` JSON string and a `tool/result` whose `meta` carries
   the native bash card fields; screenshot/assert `TerminalBlock` is visible with real stdout and the
   exit code line.
4. Attach a pure-image message; assert no image rejection, `readImage` path exercised, and the
   assistant message renders.
5. Queue a second prompt while the first pre-step is still driving; assert after the first
   `turn/end` the second prompt opens a new `turn/start` (either via the driver or the status wake)
   and no message is lost.
6. Restart the DSH process, reopen the same Session; assert `validateStoredEvents` passes (no
   `SessionPersistenceCorruptionError`), history replays, and a third prompt works.
7. Run a `standard` preset session in the same process; assert zero AAID events, zero `aaid` model
   rows, and that `/` opens without delay.

**Failure criteria:** any frame rejection in the client transport, any missing `turn/end`, any
reload error, or any duplicate user message. Fallback: silent-adapter native step (S7).

### Spike B — real subagent mirror

**Setup:** fixture parent AAID session; Host service creates child via `ctx.agents.create` (variant
B1) and via `ctx.subagents.registerProvider` + `startActivation` (variant B2, continuable only);
write descriptor/catalog manually in B1.

**Assertions:**

1. Parent header `SubagentCatalogAction` lists the child with running/inactive activity and timing.
2. Click opens the child in the main view; sidebar opens `SidebarChatTab`; nested grandchild
   (`parentSession = child`) appears in the tree.
3. One-shot: catalog v1 + descriptor v3 one-shot; assert `SubagentReadOnlyComposer` is shown and
   follow-up is refused.
4. Continuable: catalog v3 + descriptor v3; send a follow-up; assert child `agent/pre-step` runs and
   the response streams; then restart DSH, reopen the **parent**, and repeat the follow-up (cold
   child resume). Record whether the parent must be live, as predicted.
5. Child approval: parent `ask()` produces a card; child `ask()` is rejected as delegated.

**Failure criteria:** catalog not listed, address rejected by `validateAddress`, or cold continuation
requires a live parent. Fallback: register `aaid-child` provider (B2) and keep one-shot manual.

### Spike C — seat claim and slash isolation

**Setup:** fixture client plugin with a `SeatClaim` that registers empty occupants into
`conversation.input.model` and `.permission` while `useProjection('agentPreset') === 'aaid'`.

**Assertions:**

1. In an AAID session both cells are empty (AAID controls live in `.right`), native selector gone.
2. Switch to `standard`: both native occupants return, including `conversation.input.model.options`
   (Agent Teams toggle) and `PermissionSelect`; screenshot each.
3. Toggle AAID ↔ standard 10 times; assert no duplicate registration error, no stale disposer, and
   the slots' `entriesOfSlot` winner is the expected component each time.
4. Rival registration: load a fixture that registers into the same cell after us; assert the claim
   retakes at most `MAX_SEAT_CLAIMS` and reports a diagnostic if it cannot.
5. Slash: in standard, `/` opens in <200ms and lists DSH commands; in AAID, assert either the wrapped
   source (if accepted) or record the fail-open behavior. If wrapping the private `live.sources` is
   rejected, mark slash isolation BLOCKED and drop that requirement from Phase 3.

### GitHub Actions recommendation

Reuse the `acceptance.yml` pattern rather than adding a browser lane to `ci.yml`:

- a separate `spike.yml` (or a `spike` job in `acceptance.yml` gated by `workflow_dispatch`) with the
  same pinned `AAID_DSH_VERSION`, Node `22.22.1`, `TZ/LANG`, isolated `DSH_HOME`/`PASEO_HOME` under
  `$RUNNER_TEMP`, and `npm ci && npm run build && npm test` before launching DSH;
- no vendor CLI install for A/C; B needs only the in-process child path, not Paseo;
- run DSH headless (`dsh --host ...`) in the background, wait on a readiness probe, drive assertions
  through the public `/api` envelope or a Node script that imports the fixture's event log, print
  `AAID_SPIKE_RESULT {json}` per spike, and upload the JSON + screenshots as artifacts;
- do **not** commit screenshots back (Spike lane is evidence, not docs); make the job required only
  on the spike branch, never on `main`.

**Do not implement this workflow in Phase 0.**

---

## 12. Next-step contracts for Phase 1/2/3

1. **Foundation:** build the typed protocol and state machines first; the pre-step driver must
   consume a `TurnDriver` interface that owns the write order from `S10`.
2. **Engine:** implement `stream-emitter.ts` against `S15-S18`, with the durable-then-`end` ordering;
   implement tool mapping as native event pairs (`tool/call` + `tool/result`) with `meta`.
3. **Interaction:** build a client selector for `intent.approval` → `renderFactorySlot`, and a Host
   queue that serializes per-session `ask()` calls; never send `wait`/`callId` for Paseo approvals.
4. **Subagents:** default to `registerProvider` for continuable, manual `agents.create` for
   one-shot; write catalog v1/v3 matching the descriptor mode.
5. **Client isolation:** treat `agentPreset` as the only verdict; implement a local `SeatClaim` with
   `sync`/`dispose`; keep `standDown` terminology only as an internal method.
6. **Transport:** use `rpc.handle` first, probe `register` only if the public path fails; exact
   `/api/aaid/*` fetch routes for SSE/upload with owner-only auth.
