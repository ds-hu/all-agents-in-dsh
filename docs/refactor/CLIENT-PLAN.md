# Client Rewrite Plan

Status: Phase 3/4 working contract. Supersedes the client portions of
`REFACTOR_PLAN.md` where they conflict with `PHASE0.md`.

The browser half is one Cordis client plugin. It must be invisible on native
sessions and complete on AAID sessions. "Invisible" is proven by a native
session opening with zero AAID text, zero empty slots, zero `/api/aaid/*`
requests and zero input-trigger wrapping.

## 1. Verdict and the staged session

Slot registration is process-global; single cells (`conversation.input.model`,
`conversation.input.permission`) are rendered for whichever conversation the
composer is staged on. Therefore the gate MUST follow the **staged session**,
not "any AAID session is open".

Sources, in order:

1. `uiSession.adapter.current` — the exact session the host selected.
2. Otherwise, the session-list row whose `retainedBy.mainView > 0`
   (`dsh-client-ui-session` uses the same rule). Walk `ids` first, then the
   remaining `byId` keys.
3. The row's preset: `row.projectionValues.agentPreset ?? row.agentPreset`.
   `undefined` means "not loaded yet" — stand down, never guess.
4. `origin === 'subagent'` means an addressed child route: stand down.

`stagedVerdict` returns `{ sessionId, isAaid } | undefined`. Every AAID-only
registration is installed while `isAaid === true` and disposed the moment it is
false. A native session must fall through to the shipped occupants.

## 2. Seat claims

`conversation.input.model` (single/session): while staged AAID, install an
**empty** occupant. The Paseo model is rendered by our own composer control in
`conversation.input.right`. Never register a native model selector.

`conversation.input.permission` (single/session): while staged AAID, install an
empty occupant (DSH permissions do not govern Paseo).

Both claims:

- `register` returns a disposer; call it on stand-down. Never "transfer" a cell.
- The desktop runner rewrites non-chain priorities with a page-global
  decreasing counter, so "last registered wins". After registering, verify the
  winner through `entriesOfSlot(key)` and retake at most 4 times when a rival
  is on top. Ownership is component identity, not priority.
- The inject face is required for a session-scoped occupant that reads plugin
  state; pass `{ sessionId, useAaid }` through it.
- Do not register a `priority` that can collide at the same rank with the
  shipped occupant; declare `-1` and rely on the claim, never on rank.

## 3. Slash isolation

DSH input triggers are global; per-session availability does not exist. While
the staged session is AAID:

- wrap the private `InputTriggerService.live.sources` array so non-AAID DSH
  sources are invisible to AAID sessions, and restore the exact original array
  on stand-down;
- install our own `aaid` source (Paseo commands) only for AAID sessions;
- keep this in one module (`src/client/isolation/slash.ts`) with a
  `sync(stagedVerdict)` and `dispose()`; no timers, no retries.
- If the private field is absent (future DSH), fall back to pass-through and
  log once. Never wait 8 seconds; there is no handshake.

## 4. State

- `AaidClientTransport` (already implemented): RPC + SSE with reconnect.
- `AaidGlobalStore`: status/catalog/connection state; created once per plugin.
- `AaidSessionStore`: one per AAID session id, ref-counted. Holds
  `AaidSessionView`, queue/background/usage/surfaces, pending interactions.
- Every store is an external store (`subscribe`/`getSnapshot`) consumed through
  `useSyncExternalStore`. No module-level maps survive disposal.
- SSE frames are idempotent projections: `session` replaces the view,
  `queue`/`background`/`subagent`/`usage`/`interaction` patch one slice.
  Unknown frame types are ignored. A `resync` frame triggers `session.get`.

## 5. Surfaces (target tree)

```
src/client/
  index.tsx                 wiring, verdict gate, scope
  verdict.ts                staged session + preset
  store/transport.ts        RPC + SSE (done)
  store/global.ts           status/catalog
  store/session.ts          per-session view
  isolation/model-seat.tsx  empty model/permission claims
  isolation/slash.ts        input-trigger isolation
  ui/*                      primitives, styles, icons, locales (done)
  surfaces/
    composer-controls.tsx   agent / model / thinking chips (input.right)
    mode-controls.tsx       mode + feature options (input.left)
    interaction-card.tsx    questions/plan/permission chain entry
    queue-dock.tsx          queue/steer + withdraw/promote
    context-meter.tsx       usage/context
    background.tsx          background work pill
    tool-views.tsx          5 paseo_* cards
    session-badge.tsx       header badge
    subagent-footer.tsx     child rows (native catalog owner renders main tree)
    settings.tsx            connection + agent defaults section
    rewind.tsx              capability-gated rewind entry
```

Rules:

- `src/client/index.tsx` is replaced only at cutover; old client files stay
  compiling until then.
- No imports from `@deepseek-ai/dsh-client-ui-primitives`; all UI from
  `./ui`.
- One locale namespace (`aaid`), all visible strings through `t`.
- No surface fetches directly; it reads stores and calls store actions.

## 6. Cutover

1. Wire `index.tsx` to install the gate, global store, transport and surfaces.
2. Remove old client imports/registrations; keep only new modules.
3. Remove `@deepseek-ai/dsh-client-ui-primitives` from `tsdown.config.mjs`
   externals; invert `test/client-bundle.test.mjs` to reject the banned
   imports.
4. Delete old client directories in the same commit that deletes the old host
   modules they depend on.
5. CI must pass typecheck/build/bundle. Acceptance runs only after the full
   host + client cutover.

## 7. What is not allowed

- A native session seeing an empty model cell because an AAID claim stayed
  registered.
- A `priority` race treated as correctness.
- Polling `/api/aaid/*` from native sessions.
- Copying the old seats/intake/approval/turn modules into new names.
- Keeping `aaid_*` tool names or `aaid-*` provider routes anywhere.
