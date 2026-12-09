# Research notes: the evidence base behind the acceptance document

These files are the working notes that produced [`docs/ACCEPTANCE.md`](../ACCEPTANCE.md) (and its Chinese
baseline [`ACCEPTANCE.zh.md`](../ACCEPTANCE.zh.md)). They are kept in the repository for one reason:
**the acceptance document cites them**, and a citation a reader cannot follow is not evidence.

They are notes, not specifications. Where they disagree with `ACCEPTANCE.md`, `ARCHITECTURE.md` or the
code, those win — the notes record what was found while reading sources, including what was still
unconfirmed at the time.

| Note | What it answers | Cited as |
| --- | --- | --- |
| [`paseo-capabilities.md`](paseo-capabilities.md) | Every capability a Paseo user has (110 entries, `C.1.1`…`C.8.15`), each with its source location, plus the "conversation-essential" split | `docs/research/paseo-capabilities.md` |
| [`paseo-sdk.md`](paseo-sdk.md) | The Paseo client/protocol surface the plugin actually speaks: timeline items, provider config schema, agent lifecycle | — |
| [`vendor-cli-matrix.md`](vendor-cli-matrix.md) | Per-vendor CLI facts: how each agent is spawned, how it can be pointed at a custom model endpoint, what cannot run in CI | — |
| [`dsh-native-surfaces.md`](dsh-native-surfaces.md) | Which DSH slots / nodes / components can carry which capability | `S§` |
| [`dsh-adapter-contract.md`](dsh-adapter-contract.md) | The `LlmAdapter` + `ToolExecutor` contracts the host half implements | — |
| [`dsh-packaging.md`](dsh-packaging.md) | Bundles, patches, presets, the Loader, and what a published tarball must carry | `K§` |
| [`ci-harness.md`](ci-harness.md) | The GitHub-Actions-only harness: selector stability classes, run shape, teardown, verdict rules | `H§` |

## How they were produced

- **Read-only source study.** No builds, no tests, no browser, no dependency installation: every claim
  points at a file and line in a checkout that the reader can obtain:
  - Paseo `0.20.2` — <https://github.com/getpaseo/paseo> (upstream, private npm workspace; the notes cite
    its paths as `ref/paseo/packages/…`, i.e. "the upstream checkout at the cited path");
  - DSH `0.2.2-rc.5` — the installed `@deepseek-ai/*` packages (cited as `DSH:@deepseek-ai/<pkg>/src/…`).
- **Measurement over inference.** Anything that could be measured was measured on a real instance and the
  measurement is quoted in the note (for example: `claude` exposes `TaskCreate`/`TaskUpdate`/`TodoWrite`
  in its tool table, yet neither is reachable inside a print-mode turn — which is why the acceptance matrix
  sets `claude.planTool = null` instead of asking for a plan row that cannot exist).
- **Unconfirmed stays marked.** Each note keeps its open questions in a final section rather than smoothing
  them over; those items are why several capability rows in `ACCEPTANCE.md` are `延后(v0.2+)` or
  `不做(设计决定)` rather than silently "supported".

## What these notes are not

- Not a replacement for the acceptance run: only `acceptance.yml` produces verdicts, and only from
  screenshots of DSH's own UI on real instances.
- Not vendored third-party source: no Paseo or DSH code is redistributed here, only references to it.
- Not frozen upstream: the notes describe the two versions the plugin targets (`Paseo 0.20.2`,
  `DSH 0.2.2-rc.5`). A newer upstream may have moved; re-measure before trusting a line.
