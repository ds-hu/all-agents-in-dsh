# AAID Execution Engine — Implementation Design

**Scope:** `src/host/runtime/{turn-driver,stream-emitter,tool-mapper,silent-adapter}.ts` and
`src/preset/index.ts`, Phase 2. **Installed DSH:** `0.2.2-rc.5`. **Paseo protocol:** `0.20.2`.
**Evidence:** every DSH shape is cited `file:line` from
`/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/` (shortened `dsh-*`);
Paseo shapes are cited from `ref/paseo/packages/...`.

> **The one architectural fact.** The DSH loop appends `turn/start` before `agent/pre-step`, then
> `turn/end` in the turn's `finally` (`dsh-agent-loop/src/agent.ts:342`, `:425-427`). AAID's pre-step
> listener drives the *entire* Paseo turn inside that waterfall, writes every event the turn needs,
> and returns `{ kind: 'enter', messages: [] }`. With `turnEnds === null` and `phase.step === 0`,
> the loop then takes the early return at `agent.ts:362-365` and appends only
> `turn/end { reason: { kind: 'completed' } }`. **This is why every `step/start`, `step/end`,
> `assistant/message`, `tool/call`, `tool/result`, `todo/write`, and `compaction/*` below is written
> by the driver, not by the loop.** The loop's own `step()` (and therefore its `AssistantStreamAttempt`)
> never runs for an AAID turn.

Consequences the implementation must respect:

| # | Consequence | Evidence |
|---|---|---|
| C1 | `phase.step` stays `0`; the driver owns a separate step counter starting at `1`. No core validator pairs driver steps with the loop's counter. | `agent.ts:358-394`; PHASE0 S10/S11 |
| C2 | The driver must claim and filter the messages itself: the loop never appends `user/message` for them when the returned list is empty. | `agent.ts:459-484` |
| C3 | The early return bypasses the `hasPending` continuation at `agent.ts:438-444`, so a message queued behind this turn is **not** auto-woken. The preset's idle-wake fallback is mandatory. | `agent.ts:362-365,438-444`; PHASE0 S19 |
| C4 | The driver must not append `turn/start`, `turn/end`, `request/header`, `request/context`, or `system/message`. A step with no `request/header` makes the native ContextMeter absent by design; AAID ships its own meter. | `agent.ts:342,425`; plan §3.2 |
| C5 | Only `surfaceOp: 'append'` is used on surface events (`user/message`, `assistant/message`, `tool/result`). `tool/call`, `step/*`, `todo/write`, `compaction/*` are log-only and carry no `surfaceOp`. | `dsh-session/src/types.ts:391-405,447-491` |

---

## 1. Turn pipeline

### 1.1 Ownership and lifecycle

| Unit | Owner | Meaning |
|---|---|---|
| DSH turn | loop + driver | one user submission, bracketed by `turn/start` / `turn/end` |
| DSH step | **driver** | one assistant model segment **plus its one `assistant/message`**. A Paseo turn may contain many text/tool interleavings, so it maps to one or more DSH steps. |
| Paseo turn | driver | one `turn_started` … `turn_completed` / `turn_failed` / `turn_canceled` bracket from the daemon |
| attempt | driver | one `assistant/message` settlement: one `start`/`chunk*`/`end` frame run and one durable stream |

Invariant: **at most one `assistant/message` per DSH step**. This is not cosmetic: the token meter's
fold invalidates a turn on a second `assistant/message` inside one open step
(`dsh-token-meter/src/turn-usage.ts:223-282`). Every tool call therefore gets its own step. Tool
results may legitimately land after their step closed; they are correlated by `callId`, and the
meter ignores tool events.

### 1.2 Exact sequence for one Paseo turn

`T` = the turn number in the pre-step payload; `S` = the driver's local step counter (starts `1`);
`A` = attempt identity; all frames are emitted with
`emitAgentEvent(ctx, agent, 'agent/assistant-stream', { frame })`
(`dsh-agent/src/dispatch.ts:158-165`, re-exported at `dsh-agent/src/index.ts:27`).

| # | When | Driver action | Event / frame |
|---|---|---|---|
| S0 | before pre-step | loop | `turn/start { turn: T }` (`agent.ts:342`) |
| S1 | pre-step entry | receive `{ agent, messages: claimed, turn, step, signal, modelSelection }`; do **not** call `next()` | — |
| S2 | immediately | filter claimed messages (§2); append each surviving `UserMessage` unmodified, in claim order | `user/message <msg>`, `{ surfaceOp: 'append' }` |
| S3 | before any Paseo I/O | create `TurnContext { turn, step: 1, attemptSeq: 0, revisionBase, openToolCalls: Map, closed: false }` | — |
| S4 | first text/reasoning delta of a segment | open the step **only now**; append `step/start` | `step/start { turn: T, step: S }` |
| S5 | same moment | emit attempt start | frame `{ type:'start', attemptId:A, revision:R, turn:T, step:S }` |
| S6 | each `assistant_message` timeline item / coalesced delta | append text to the segment buffer, push `text-delta { index: blockIndex, text }` into the accumulator, emit chunk frame with dense `index` | frame `{ type:'chunk', attemptId:A, revision:R+1, index:n, time:Date.now(), chunk }` |
| S7 | each `reasoning` item | same with `reasoning-delta`; when the delta kind switches text↔reasoning or a tool block intervenes, allocate a **new block index** so `BlockAssembler` preserves order | frame chunk |
| S8 | `tool_call` item, `status:'running'` | with `S` still the current step: 1) flush any uncommitted text/reasoning as blocks; 2) add one `tool-call` block with `id = ToolCallId(callId)`, `name = mapped wire name`, `arguments = JSON.stringify(args)`; 3) build the durable message and stream; 4) append it; 5) emit committed end; 6) append `tool/call`; 7) append `step/end`; 8) record `openToolCalls.set(callId, { step:S, name, metaDraft })`; 9) `S += 1` | `assistant/message { turn:T, step:S, message, stream }` then frame `{ type:'end', attemptId:A, revision:R+n, index:chunkCount, outcome:{ kind:'committed', eventType:'assistant/message', seq } }` then `tool/call { turn:T, step:S, callId, name, arguments }` then `step/end { turn:T, step:S }` |
| S9 | `tool_call` item, `status:'completed' \| 'failed' \| 'canceled'` | map the settled detail through `tool-mapper`; append its result exactly once; never append a second assistant message; result carries the **call's** step, even if a later step is now open | `tool/result { turn:T, step:callStep, message: ToolResultMessage, meta, error? }`, `{ surfaceOp:'append' }` |
| S10 | next `assistant_message`/`reasoning` after a tool result | open a new step (`step/start`), new attempt (`start`), continue | as S4-S7 |
| S11 | next `tool_call` after a tool result | new step, then S8 | as S8 |
| S12 | `todo` timeline item | write whole-list snapshot; remember it for restart replay; **does not open a step** | `todo/write { todos: [{content,status}] }` |
| S13 | `compaction` `loading` | open a bracket keyed by the item/message id | `compaction/start { compactionId, turn:T }` |
| S14 | `compaction` `completed`/`failed` | close the bracket; on failure include the error text | `compaction/end { compactionId, turn:T, error? }` |
| S15 | `permission_requested` / `permission_resolved` **stream events** (not timeline items) | **not** a session event; forward to the interaction bridge (Phase 3) | — |
| S16 | `error`/`notification` timeline item | append as assistant text only if no visible output would otherwise exist? **No** — write one `paseo_tool`-free notice via the assistant message rule in §1.5; the interaction bridge owns provider notices | — |
| S17 | Paseo `turn_completed` (usage present) | commit the still-open text segment (S18), then hold usage for that final `assistant/message`; see §1.4 | — |
| S18 | final text segment, if still open | append `assistant/message` with usage (or a zero sample, §1.4); emit committed end; append `step/end`; `S += 1` | `assistant/message`, frame `end committed`, `step/end` |
| S19 | nothing left | return `{ kind: 'enter', messages: [] }`; loop appends `turn/end { reason:{kind:'completed'} }` | — |

**A tool call with no preceding text still commits an `assistant/message`** whose content is exactly
one `tool-call` block. This is the only way the call appears in derived history with a matching
`tool/call`. Do not emit live frames for a tool-only message (there are no text/reasoning chunks to
stream); the card is driven by `tool/call` + `tool/result`. The tool-call block exists for derived
history and replay; if a runtime spike shows the client drawing the block as a second card next to
the `tool/call`/`tool/result` card, the fallback is to omit tool-call blocks from the assistant
message (risk R1) — never omit `tool/call`/`tool/result`.

**Do not batch with a timer.** The old 60 ms `TOOL_GROUP_GRACE_MS` (`src/host/turns.ts:46-47`) is
deleted. Each `tool_call` event is committed synchronously in delivery order. The card enters
`running` as soon as `tool/call` lands and settles as soon as its `tool/result` lands.

### 1.3 Assistant-stream frame protocol (exact)

| Field | Rule | Evidence |
|---|---|---|
| `attemptId` | `LlmAttemptId(\`${sessionId}:t${turn}:s${step}:a${attemptSeq}\`)`; construct with the exported brand, never a cast | `dsh-llm/src/brand.ts:62-73` |
| `revision` | monotone per **Agent lifecycle**, exactly `previous+1`, first frame `1`. Keep one counter per session in the driver, not per turn. | `dsh-agent/src/runtime-types.ts:155-188`; PHASE0 S16-S17 |
| `start` | emitted once per attempt, immediately before its first chunk, after `step/start`. Omit the whole attempt (no frames) for tool-only messages. | same |
| chunk `index` | dense, zero-based, increments per emitted chunk. | same |
| chunk `time` | `Date.now()`, safe integer; also fed into `AssistantStreamAccumulator.push({time,chunk})` so the durable stream records the same timestamp. | `dsh-llm/src/assistant-stream.ts:112-170` |
| `end.index` | number of chunks emitted by the attempt. | same |
| `end.outcome` | `committed` only after the durable `assistant/message` append returned `seq`; `abandoned` if the append failed. **Never emit `end` before the durable event.** | `dsh-api-session-controller/src/history/assistant-stream.ts:17-26`; PHASE0 S17 |
| turn/step on frames | must equal the `assistant/message`'s `turn`/`step`; the browser rejects a committed end whose seq belongs to another turn/step. | same |

Durable stream construction: instantiate one `AssistantStreamAccumulator` and one `BlockAssembler`
per attempt (`dsh-llm/src/index.ts` re-exports both). Push every chunk into both. `assistant/message`
fields:

```ts
{
  turn, step,
  message: createAssistantMessage({
    content: assembler.blocks(),                 // text/reasoning in order + this call's tool-call block
    source: { provider: 'aaid', model: 'default' }, // silent route, never Paseo's provider/model
  }),
  stream: [...accumulator.snapshot()],
  ...(usage === undefined ? {} : { usage }),
}
// append with { surfaceOp: 'append' }
```

`provider/model` must be the **DSH silent route** (`aaid/default`), not the Paseo provider/model:
derived history and the token meter attribute the message by its source, and Paseo has no DSH route.

### 1.4 Step boundaries, empty tail, and “no text at all”

Rules, in priority order:

1. **Never open a step without content.** A step exists only if its `assistant/message` will contain
   at least one non-empty text block, non-empty reasoning block, or a tool-call block. `step/start`
   immediately followed by `step/end` is forbidden.
2. **Never append an empty `assistant/message`.** If an attempt produced only whitespace text and no
   tool call, append `assistant/attempt { turn, step, stream }` instead (no surface row) and close
   the step. This mirrors the loop's own attempt settlement (`agent.ts:519-530`).
3. **Text-then-tool:** the text and the tool-call block share one `assistant/message`/step. The step
   closes when the tool call is committed (S8); text is never re-emitted later.
4. **Tool-then-text:** a new step starts at the first post-result text delta (S10). The previous
   step is already closed; do not reopen it.
5. **Empty tail:** if `turn_completed` arrives while the current segment is still open, commit it
   normally (it has content by rule 1). If there is no open segment and no tool call ran, there is
   nothing to commit.
6. **Turn ends with no text and no tool call** (provider returned only a notification, only usage, or
   an empty completion): append exactly one `assistant/message` with a single text block
   `The agent completed without producing output.` plus an empty stream (no frames, no start/end).
   Do **not** invent an empty string: an empty surface row reads as a broken stream. This message is
   the turn's only visible settlement and carries the usage from S17.
7. **Abort wins over rule 6:** an aborted turn with no streamed content appends nothing visible; the
   `turn/end { reason:{kind:'aborted'} }` is the settlement.

### 1.5 Usage placement in the turn (field shape; mapping in §7)

`TokenUsage` has **no** `uncachedInputTokens` wire field. The exact shape is
`dsh-llm/src/types.ts:182-196`:

```ts
interface TokenUsage {
  inputTokens: number          // uncached input, projected to uncachedInputTokens by the meter
  outputTokens: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number     // must be <= outputTokens
}
```

Paseo reports usage only at `usage_updated` / `turn_completed`, i.e. after earlier assistant messages
have already been committed. The driver keeps `latestUsage` from the last `usage_updated` and
`turn_completed.usage`.

- The **final** `assistant/message` of the turn (S18, or rule 6) carries the mapped turn usage **and**
  a `{ type:'usage', usage }` chunk appended to its durable stream immediately before `finish`, so
  `assistant/message.usage ?? streamUsage(stream)` resolves (`dsh-token-meter/src/turn-usage.ts:257`).
- Every earlier `assistant/message` in the same turn carries `ZERO_USAGE`:
  `{ inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, totalTokens:0 }`.
  This is a **turn-level attribution placeholder**, not a provider claim. It keeps the meter's
  per-step state machine (`:223-282`) valid while the turn total stays exact (no double counting).
  Do not attach the same nonzero usage to multiple messages.
- If the last segment is a tool call whose `assistant/message` already closed before
  `turn_completed`, there is no later surface message to carry usage. In that case drop the native
  usage (log once) and rely on the AAID context meter; **do not** append a synthetic usage-only
  assistant message. This is a known gap (§12, risk R3), not a license to fabricate content.
- Aborted turns have no `turn_completed`; append no usage. Interrupted text uses
  `assistant/message { interrupted: true }` (rule in §5, second pass).

Frame revision bookkeeping lives in `stream-emitter`, not in `turn-driver`: `stream-emitter` exposes
`start(chunkFactory)`, `push(chunk)`, `commit(append)`, `abandon()`, and allocates frame numbers from
one per-agent counter. `turn-driver` only decides *when* to call them, and always appends the durable
event inside `commit`'s callback.

---

## 2. Input extraction (claimed messages only)

### 2.1 What is read, and what is never read

Read **only** `payload.messages` from the `agent/pre-step` waterfall
(`dsh-agent/src/runtime-types.ts:340-350`). Those messages were removed from the inbox by
`this.inbox.claim(target, turn)` before the waterfall (`agent.ts:292-294`), so they are exactly the
new input for this turn.

**Never** inspect `GenerateOptions.messages`, `session.deriveMessages()`, or any prior
`user/message`. That is the old `PromptCapture` bug: it scanned the whole `options.messages` array and
re-uploaded every historical `ImageBlock`/`FileBlock` on every turn
(`src/host/prompt-capture.ts:425-440`). The replacement is structural: there is no request object at
all in an AAID turn; the only input is the claimed array.

### 2.2 Source whitelist

A `UserMessage` is `{ id: MessageId; role:'user'; content: readonly ContentBlock[]; source: MessageSource }`
(`dsh-llm/src/message.ts:138-164`). `MessageSource` is merge-extensible
(`dsh-llm/src/message.ts:105-136`). Accept a message **iff** its source matches one of:

| Accepted | Shape | Rationale |
|---|---|---|
| `user` | `{ kind:'user' }`, optionally `{ kind:'user'; rpcId; clientTimeZone?; principal? }` (`dsh-api-session-controller/src/types.ts:393-397`) | a real human prompt |
| `retry` | `{ kind:'retry'; rpcId; … }` (`types.ts:398`) | an explicit empty retry; §2.5 |
| `undefined`/absent | structural fallback only (`source == null`) | hand-built `RequestUserInput` has no source; never trust a named source for this |

Reject **every other named kind**, including all of the installed host-injected producers. This is a
whitelist, not a blacklist: a future DSH producer with a new kind must not leak into Paseo.

| Installed rejected `kind` | Producer |
|---|---|
| `runtime-context` | `dsh-agent-loop/src/runtime-context.ts:15-17` (covers instructions/catalog/snapshot contributions) |
| `tool-registry` | `dsh-tools/src/index.ts:26-29` |
| `plan-mode` | `dsh-plan-mode/src/index.ts:40-42` |
| `tool-goal`, `goal` | `dsh-tool-goal/src/index.ts:14-16`, `dsh-goal/src/domain.ts:56-58` |
| `tool-jobs` | `dsh-tool-jobs/src/index.ts:27-29` |
| `skill-invocation` | `dsh-skill/src/index.ts:155-158` |
| `working-directory` | `dsh-working-directory/src/index.ts:43-46` |
| `repeat-tool-reminder` | `dsh-repeat-tool-reminder/src/index.ts:15-17` |
| `user-approval` | `dsh-user-approval/src/index.ts:15-17` |
| `schedule` | `dsh-schedule/src/runtime.ts:6-8` |
| `compact-checkpoint` | `dsh-compaction/src/index.ts:26-28` |
| `agent-message`, `subagent-settled` | `dsh-subagent/src/continuation-messages.ts:42-45` |
| `cordis-host-runner` | `dsh-cordis-host-runner/src/index.ts:13-15` |
| `tmux-context` | `dsh-tmux-context/src/index.ts:31-34` |
| `dsh-session-title-llm`, `action-cards` | `dsh-session-title-llm/src/index.ts:20-22`, `dsh-action-cards/src/types.ts:58-62` |

The plan's names `agent-instructions`, `skill-catalog`, `model-selection`, `dsh-mnemon` are not
installed source kinds; do not code against them. Rejection is by `source.kind` value, and every
rejection is logged once at `debug` with the kind, never surfaced as a chat notice.

### 2.3 Content extraction

Walk `content` in order and partition it:

| Block | Handling |
|---|---|
| `{ type:'text', text }` | append to `textParts`; preserve exact text, join with `'\n'` |
| `{ type:'image', attachment }` | resolve via `ctx.attachments.readImage(attachment, signal)` → `{ ref, data }`; base64-encode `data`; push `{ data, mimeType: attachment.mediaType }` into `images` |
| `{ type:'file', attachment }` | stream via `ctx.attachments.readFileStream(attachment, signal)`, collect bounded bytes, `link.uploadFile({ fileName: attachment.name, mimeType: mediaTypeOf(attachment.name), bytes })`; push the returned `payload.file` (an `UploadedFileAttachment`) into `attachments` |
| `reasoning` / `tool-call` / anything else | impossible in admitted user content; drop with a debug log |

`ImageAttachmentRef` carries `{ attachmentId, mediaType, bytes, width, height, name? }`
(`dsh-attachment/src/types.ts:11-32`); `FileAttachmentRef` carries
`{ attachmentId, name, bytes }` (`:39-46`). `readImage`/`readFileStream` are on the attachment
service (`dsh-attachment/src/index.ts:195,247-259`) and are reached as `ctx.attachments`.

Upload result: `FileUploadResult = { requestId, file: UploadedFileAttachment | null, error: string | null }`
(`ref/paseo/packages/protocol/src/messages.ts:7264-7271`). `UploadedFileAttachment` is exactly
`{ type:'uploaded_file', id, fileName, mimeType, size, path }` (`messages.ts:1429-1437`). Push that
object unchanged into `SendMessageOptions.attachments`; do not add `role:'image'`.

Bounds: image raw bytes ≤ 10 MiB each, file bytes ≤ 25 MiB each, ≤ 10 attachments, total upload
≤ 50 MiB. Exceeding a bound drops that one attachment and writes one warning log; it never drops the
text and never fails the prompt.

### 2.4 Building `sendAgentMessage`

Per claimed batch, one Paseo message:

```ts
const send: SendMessageOptions = {
  messageId: first.id,                  // DSH MessageId is opaque; stable across retries
  activeTurnBehavior: 'queue',          // a Paseo turn may already be active from a prior batch
  ...(text === '' ? {} : { images, attachments }), // keep both even when text is empty
}
await link.sendAgentMessage(agentId, text, send)
```

- `sendAgentMessage(agentId, text, options)` is the daemon-client method
  (`ref/paseo/packages/client/src/daemon-client-core.ts:4784-4835`);
  `SendMessageOptions` is `{ sourceAgentId?, sourceAgentServerId?, sessionMode?, messageId?,
  activeTurnBehavior?, images?, attachments? }` (`:710-722`).
- `activeTurnBehavior` is `'interrupt' | 'steer' | 'queue'` for agent senders
  (`messages.ts:1479-1498`). `'queue'` is the only safe default from a pre-step: AAID should never
  interrupt a turn it is about to drive.
- **Multi-message claim:** join all admitted texts in claim order with `'\n\n'`, concatenate
  `images`/`attachments` in the same order, and use the first message's `id` as `messageId`. Sending
  N messages would start N Paseo turns while the driver is responsible for exactly one DSH turn.
  Log the folded ids at debug. This is the single-queue invariant on the input side.
- **Pure image / pure file:** `text === ''` is legal. Paseo's `text` is a plain `z.string()` with no
  minimum (`messages.ts:1493-1501`) and images/attachments are independent fields. Send the message;
  never return early on `text.length === 0`. The old 15-minute hang
  (`src/host/turns.ts:478-482`) was exactly that early return, followed by a queue wait that no
  event could satisfy.
- **Pure retry (`source.kind==='retry'`, empty content, no attachments):** do not send an empty
  prompt. There is no Paseo "regenerate" RPC; the honest equivalent is to skip forwarding and let
  the turn settle with the §1.4 rule-6 message. Record as risk R4 (second pass).
- **Empty claimed list** (all filtered as host-injected): append no `user/message`; append the
  rule-6 message only if a Paseo turn was actually driven. With nothing to send, return
  `{ kind:'enter', messages: [] }` immediately — the loop closes the turn without a step.

### 2.5 Attachments that fail

Read/upload failures are **per attachment**:

1. Log `warn` with `attachmentId`/`name`, reason, and session id.
2. Drop only that attachment.
3. If text is non-empty, send text (+ any successful attachments).
4. If text is empty and at least one attachment succeeded, send with empty text.
5. If text is empty and **every** attachment failed, do not call `sendAgentMessage`; append one
   assistant text message naming the failure (`Attachments could not be delivered: …`) and close the
   step normally. Throwing would turn a recoverable attachment into a failed turn; the old
   silent-drop is worse than a visible one-line explanation.

Never re-read an attachment from a previous message. There is no attachment queue, no rescan, and no
`PromptCapture` singleton.

---

## 3. Tool mapping

### 3.1 Decision order

For one `ToolCallTimelineItem` (`ref/paseo/packages/protocol/src/agent-types.ts:345-391`):

1. **`item.mcp` present → `paseo_mcp`.** In installed 0.20.2, MCP identity is **not** a
   `ToolCallDetail` variant; it is `ToolCallBase.mcp?: { server: string; tool: string }`
   (`agent-types.ts:345-350,604-607`; wire schema at `messages.ts:662-665`). It is available from
   `running` onward and must be checked **before** `detail.type`. This corrects the plan's assumption
   that the `{server,tool}` shape arrives only with a `>=0.20.3` upgrade: the installed `.d.ts`
   already carries it. The generic `paseo_mcp` card must therefore be keyable on `paseo_mcp`, not on
   a `detail.type:'mcp'`.
2. Else map `detail.type` through the table below.
3. Else (missing required fields) → `paseo_tool` with the raw detail. The **wire name is chosen when
   the call is committed (`running`)** and never changes on settlement.
4. `plain_text` and `unknown` are not native tools; both go to `paseo_tool`.

The five Paseo-only wire names are exactly `paseo_subagent`, `paseo_worktree_setup`, `paseo_plan`,
`paseo_mcp`, `paseo_tool`. The native eight are exactly `bash`, `read`, `edit`, `write`, `grep`,
`glob`, `web_search`, `web_fetch` (`TOOL_VARIANTS` in
`dsh-client-ui-tool/src/client/tool/models/tool-call-model.ts:46-74`). Do not emit `aaid_*` names.

All result content is exactly **one** text block unless stated; `read`, `bash` cards call
`singleResultText` and require `content.length === 1`
(`dsh-client-ui-tool/src/client/tool/models/raw-tool-call.ts:38-45`).

### 3.2 The table

Notation: `A` = `tool/call.arguments` (raw JSON string), `M` = `tool/result.meta`, `R` = single
`content[0].text`. `trunc(x)` = clamp to 60 000 chars with `\n… [truncated N]`.

| Paseo detail | Wire name | `A` (JSON.stringify of this) | `R` | `M` | DSH consumer / required fields |
|---|---|---|---|---|---|
| `shell` | `bash` | `{ command, description, ...(cwd? {workdir:cwd}), ...(timeoutMs) }` — `description` is synthesized, non-empty: first non-empty line of `command`, max 160 chars | `output` then exactly `\n[exit code: N]`, where `N` is the integer or the literal `null` when absent; append `\n[killed by signal: SIG]` instead only if the provider reports one (0.20.2 detail has no signal field) | `{ cwd?: string }` | `terminal-card-model.ts:200-235` requires `command` non-empty string, optional `description` **non-empty**, `workdir` string, `timeoutMs` positive; a missing `description` flips the card to `persistent` and loses the terminal card. `:293-299` parses the trailing exit marker (absent marker ⇒ exit 0). `toolviews/bash-sample.tsx:44-56` |
| `read` | `read` | `{ file_path, ...(offset>=1?{offset}), ...(limit>=1?{limit}) }` — `file_path` non-empty | `<path>${filePath}</path>\n<type>file</type>\n<content>\n${content}\n</content>` (exact regex) | `{ path, offset, lines:[{number,text}], totalLines, lang? }` | `read-card-model.ts:49-72,100-118` validates `path` string, `offset` integer ≥1, `totalLines` integer ≥0, `lines` strictly increasing `number` ≤ `totalLines`, each `text` string; `:111` pins the envelope regex. `toolviews/read-row.tsx:22-30`. `totalLines` has no Paseo source: set `offset + lines.length - 1` (documented approximation; see risk R6) |
| `edit` | `edit` | `{ file_path, old_string, new_string, ...(replace_all:boolean) }`; all strings; fall back to `''` only when Paseo omits them, never drop `file_path` | `Applied ${filePath}` (unused by card) | `{ path, diffs:[{ path, oldText, newText }] }`; `oldText` is `oldString ?? null`, `newText` is `newString ?? ''` | `diff-card-model.ts:29-41,45-80,102-119` requires `file_path` non-empty, `old_string`/`new_string` strings, `meta.diffs` non-empty with `{path:string, oldText:string|null, newText:string}`; `:117-118` re-paths applied hunks via `recordedAbsolutePath(meta,'path')`. `toolviews/file-mutation-row.tsx` |
| `write` | `write` | `{ file_path, content }` (`content ?? ''`) | `Wrote ${filePath}` | `{ path, diffs:[{ path, oldText:null, newText:content }] }` | same as `edit`; `:70-75` uses args for the whole-file diff, `:113-117` uses meta when present |
| `search` (`toolName:'grep'` or `mode:'content'`) | `grep` | `{ pattern: query }`; optional `path`/`include` absent (Paseo has no such fields); `pattern` must be non-empty | provider `content ?? ''` | `{ truncated:boolean, total:int, shape:'matches', files:[{path, matches:[{lineNumber:int≥1,line:str}]}] }` — build only if `content` parses as `path:line[:text]` groups; otherwise **omit `M`** so GenericToolCard shows raw output | `search-card-model.ts:22-35,49-99` requires call `pattern` non-empty, `meta.truncated` boolean, `meta.total` integer ≥0, `shape:'matches'`, strict file/match shapes; any mismatch returns null (generic row, no crash). `toolviews/search-row.tsx` |
| `search` (`toolName:'glob'` or `mode:'files_with_matches'`) | `glob` | `{ pattern: query }` non-empty | `filePaths.join('\n')` | `{ truncated:boolean, total:int, shape:'paths', paths:string[] }`; `total = numFiles ?? paths.length` | `search-card-model.ts:97-99`; same validation |
| `search` (`toolName:'web_search'` or `webResults` present) | `web_search` | `{ queries:[query] }`, query non-empty | one line per result: `title — url`, else `answer ?? ''` | `{ sources:[{url,title?}], truncated:boolean, ...(answer?{answer}) }` | `web-card-model.ts:33-72` requires `queries` non-empty strings, `truncated` boolean, `sources` array of `{url:string,…}`; `answer` optional string. `toolviews/web-row.tsx` |
| `fetch` | `web_fetch` | `{ url }` non-empty | `result ?? codeText ?? ''` | `{ url, statusCode:int, truncated:boolean }`; `statusCode = Number.isInteger(code) ? code : 0` | `web-card-model.ts:58-81` requires `url` string and `statusCode` **integer** (number, not string), `truncated` boolean. A missing `code` degrades to `0`, not omitted |
| `worktree_setup` | `paseo_worktree_setup` | `{ worktreePath, branchName }` | `log` | `{ worktreePath, branchName, commands:[{index,command,cwd,log,status,exitCode,durationMs?}], truncated:boolean }` | Phase-3 card `paseo_worktree_setup`; no native consumer. Keep the full `commands[]` (plan §3.1) |
| `sub_agent` | `paseo_subagent` | `{ ...(subAgentType), ...(description), ...(childSessionId) }` | `log ?? description ?? ''` | `{ ...(childSessionId), ...(subAgentType), ...(description), ...(log), actions?:[{index,toolName,summary?}] }` | Phase-3 card; click target is `BindingStore.subagents[childSessionId] → dshChildSessionId` (plan §5). `childSessionId` is required for the click behavior, optional otherwise |
| `plan` | `paseo_plan` | `{ text }` | `text` | `{ text }` | Phase-3 plan card. Do not write `todo/write` from a `plan` tool call; the `plan` timeline item is separate |
| `plain_text` | `paseo_tool` | `{ label?, text? }` | `text ?? label ?? ''` | `{ label?, text?, detail:{type:'plain_text'} }` | Phase-3 generic card |
| `unknown` | `paseo_tool` | `{ input: detail.input }` (if object) else `{}` | `JSON.stringify(detail.output)` truncated | `{ detail, input, output }` | Phase-3 generic card; preserves inspect view |
| any, with `item.mcp` | `paseo_mcp` | `{ server, tool, ...(detail.type==='unknown'?{input:detail.input}:{}) }` | `JSON.stringify(detail.type==='unknown'?detail.output:detail)` truncated | `{ mcp:{server,tool}, input, output }` | Phase-3 MCP card. Check `item.mcp` first; do not rely on a `detail.type:'mcp'` that 0.20.2 does not have |
| any, validation failed | `paseo_tool` | `{ name:item.name, input:detail }` | summary line from the raw detail | `{ name:item.name, detail }` | Generic card; never emit a native name whose card model will reject the data |

### 3.3 Tool result shape

```
tool/result {
  turn, step,                          // step = the call's step, not the currently open step
  message: ToolResultMessage,          // { role:'tool', content:[{type:'text',text:R}], source:{kind:'tool',callId}, toolCallId:callId, isError? }
  ...(isError ? { error:{ name, code, reason? } } : {}),
  ...(M === undefined ? {} : { meta: M }),
}
// append with { surfaceOp: 'append' }
```

Use `createToolResultMessage` (`dsh-llm/src/message.ts:299`) and `ToolCallId(callId)`
(`dsh-llm/src/brand.ts:43-50`). `error` is permitted only when `message.isError === true`
(`dsh-session/src/types.ts:371-388`). Error mapping:

| Paseo status | `isError` | `error` |
|---|---|---|
| `running` | never settle here | — |
| `completed` | `false`, even for shell exit ≠ 0 | none; the exit marker is result data |
| `failed` | `true` | `{ name:'ToolError', code:'tool_failed', reason: stringify(item.error) }` |
| `canceled` | `true` | `{ name:'AbortError', code:'interrupted', reason:'tool call canceled by provider' }` |
| turn aborted while open | `true` | `{ name:'AbortError', code:'interrupted' }` (§5) |

### 3.4 Clamping and degradation

- Clamp `R` and every `M` string to `MAX_FIELD_CHARS = 60_000` using the old `truncate` rule
  (`src/host/translate.ts:32-33,69-73`) but **not** its summary-as-result behavior. Arrays:
  `commands`, `actions`, `files`, `sources`, `paths`, `lines` cap at 200 entries with a final
  `{ truncated:true }`/`total` carrying the true count where the field exists.
- The whole `tool/result.meta` must be lossless JSON and under 256 KiB after clamping:
  `Session.append` runtime-validates `meta` with `isJsonValue` (`dsh-session/src/types.ts:371-388`).
  A cyclic `unknown.input`/`output` is replaced by `JSON.stringify` with a `[unserializable]`
  fallback; never pass a raw object with functions/cycles.
- **Degradation is decided at call time and is final.** If a required argument is missing, use
  `paseo_tool`; if only result metadata is missing/partial, keep the native wire name but omit `M`,
  letting DSH's GenericToolCard show `R` as the raw body. Never emit a native meta shape that the
  card model rejects piecemeal: each model returns `null` on any invalid field
  (`read-card-model.ts:49-72`, `search-card-model.ts:82-99`, `web-card-model.ts:58-81`,
  `diff-card-model.ts:102-119`).
- `arguments` is always the **JSON string** passed to `tool/call.arguments`; it must be valid JSON
  matching the shape above, because the client card models parse it with `JSON.parse` and fall back
  to the generic body on failure (`raw-tool-call.ts:17-36`).

### 3.5 Native-8 contract summary (copy for tests)

```ts
bash      A { command:string; description:string; workdir?:string; timeoutMs?:number }
          R  "<output>\n[exit code: <int|null>]"      M { cwd?:string }
read      A { file_path:string; offset?:int>=1; limit?:int>=1 }
          R  "<path>…</path>\n<type>file</type>\n<content>\n…\n</content>"
          M { path:string; offset:int>=1; lines:{number:int;text:string}[]; totalLines:int; lang?:string }
edit      A { file_path:string; old_string:string; new_string:string; replace_all?:boolean }
          R  "Applied <path>"                        M { path:string; diffs:{path:string;oldText:string|null;newText:string}[] }
write     A { file_path:string; content:string }
          R  "Wrote <path>"                          M { path:string; diffs:{path:string;oldText:null;newText:string}[] }
grep      A { pattern:string; path?:string; include?:string }
          R  raw provider content                    M { truncated:boolean; total:int; shape:'matches'; files:{path:string;matches:{lineNumber:int>=1;line:string}[]}[] }
glob      A { pattern:string; path?:string }
          R  paths joined by '\n'                    M { truncated:boolean; total:int; shape:'paths'; paths:string[] }
web_search A { queries:string[] }                    M { sources:{url:string;title?:string;snippet?:string}[]; truncated:boolean; answer?:string }
web_fetch  A { url:string }                          M { url:string; statusCode:int; truncated:boolean }
```

The `paseo_*` five are deliberately **not** in this snippet: they have no DSH core consumer and their
`meta` is the Phase-3 card contract above. Registering only those five in
`tool.call.toolview` is a client concern (plan §3.3).

---

## 4-12. Remaining sections (second pass)

The following are already decided and will be expanded in the next revision without changing §§1-3:

- **§4 Timeline handling.** `AgentTimelineItem` 0.20.2 kinds are exactly `user_message`, `assistant_message`,
  `reasoning`, `tool_call` (status running/completed/failed/canceled), `todo`, `error`,
  `notification`, `compaction`, `plugin`, `provider_switch` (`agent-types.ts:455-476`).
  `permission_requested` / `permission_resolved` are **stream events**, not timeline items
  (`agent-types.ts:513-529`). Correlate `tool_call` updates by
  `callId` through `openToolCalls`; never re-emit a `tool/call` for a completed update.
  `user_message` items are ignored (their text was already sent); `plugin`/`plan` are handled by the
  Phase-3 surfaces.
- **§5 Abort/failure.** On `signal.abort`: deny/cancel pending interaction, `link.cancelAgent(agentId)`,
  commit any streamed text as `assistant/message { interrupted:true }`, append `tool/result`
  `AbortError` for every open `tool/call`, `step/end`, then rethrow the abort so the loop writes
  `turn/end { reason:{kind:'aborted'} }`. `turn_failed`/daemon disconnect: same settlement, then
  throw a readable error; do not retry inside the turn. `openAgent` failure happens **after**
  binding choose but **before** `BindingStore.paseoAgentId` is written, so it leaves no lock and the
  next message retries.
- **§6 Restart/recovery.** `BindingStore` fields: `hostId`, `paseoAgentId`, `agentKind`, `modelId`,
  `modeId`, `thinkingOptionId`, `options`, `subagents`, `lastTodos`, `turnBoundaries`. Reattach with
  `link.attachAgent(paseoAgentId)`; forward only newly claimed messages; replay `lastTodos` once at
  `turn/start` if any item is not completed.
- **§7 Token usage.** Per-provider mapping into `TokenUsage`: Paseo `inputTokens` is uncached for
  Claude/Codex/OpenCode/Pi/OMP/ACP (cache read is separate; ACP's `cachedWriteTokens` is dropped by
  Paseo); compute `inputTokens = prompt - cacheRead - cacheWrite` clamped at 0,
  `totalTokens = inputTokens + cacheRead + cacheWrite + output`. Emit the same sample as a `usage`
  chunk and on `assistant/message.usage`.
- **§8 Queue/steer.** A running-turn inbox message becomes `sendAgentMessage(..., { activeTurnBehavior:'queue' })`
  and is removed from the DSH inbox (`agent.inbox.remove(id)`); `nextTurn` is used only when the
  driver is not active. Single queue = Paseo's daemon queue is the only queue; the DSH inbox is a
  staging area that must be empty before the turn ends.
- **§9 Silent adapter.** `registerAdapter(['aaid'], adapter)`; `listModels() => []` (native catalog
  drops empty groups, `dsh-api-session-controller/src/catalog.ts:20-67`), `resolveModel` returns
  `{ provider:'aaid', id:model, name:model, inputModalities:['text','image'] }`, `stream` handles
  `purpose:'session-title'` by returning one text block (title from the first framed message) and
  otherwise yields `{ type:'finish', reason:{kind:'stop'} }`. `agentDefaultModel` guard is a
  `saveSelection` wrapper that rejects `provider === 'aaid'` and delegates everything else
  (PHASE0 S21-S23).
- **§10 Preset listeners.** `agent/inbox/inserted` (scope by preset + session), `agent/inbox/claimed`,
  `agent/status` (idle + `nextTurn.length > 0` → `agent.send`/wake fallback), `agent/pre-step`
  (`prepend:true`), plus session disposal → driver cleanup. Ordering: inserted/claimed run before
  pre-step; the status fallback runs last.
- **§11 Seams/tests.** `turn-driver` takes `{ link, sessions, attachments, bindings, streamEmitter,
  toolMapper, settings }`; `stream-emitter` takes `{ emit }`; `tool-mapper` is pure; `silent-adapter`
  takes `{ providerId }`. Fake timeline fixtures: text-only, text→tool→text, two parallel tools,
  failed tool, canceled tool, permission, todo, compaction, abort, empty completion.
- **§12 Risks.** (R1) usage on tool-final turns is dropped by the DSH meter; (R2) zero-usage samples
  rely on the meter accepting `totalTokens:0`; (R3) `totalLines` on `read` is approximate; (R4)
  empty `retry` has no Paseo equivalent; (R5) MCP identity is present in 0.20.2 but the plan's
  upgrade assumption is wrong; (R6) client log-shape tolerance for driver-owned step sequences is
  source-verified but not spike-verified.
