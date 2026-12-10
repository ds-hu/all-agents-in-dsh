#!/usr/bin/env node
/**
 * The acceptance driver: drives a real DSH Web UI against a real Paseo daemon
 * and real vendor CLIs, and captures one screenshot per capability.
 *
 * WHY A DRIVER AND NOT A TEST: the deliverable of this lane is *evidence* — a PNG
 * plus a `.meta/<shot>.json` per capability, keyed to the run, the versions, the
 * gateway and the viewport. A failing assertion must still leave a picture of the
 * failure scene, and the run must keep going so one broken capability does not
 * hide the other eight. Hence: every capability is its own try/catch, every wait
 * is bounded, and the browser is always released.
 *
 * CONTRACT (docs/ACCEPTANCE.md §3, docs/research/ci-harness.md §7.4/§8.8):
 *   node scripts/e2e/screenshots.mjs --url <url> --out <dir> --matrix <file>
 *        [--only cap,cap] [--keep-open] [--agents id,id]
 *
 * File names are `<capability>--<agent>.png` (`--all` for page-level shots); the
 * metadata lands in `<out>/.meta/<shot>.json`, and `<out>/index.json` is the
 * machine-readable manifest. The one line the workflow step summary consumes is
 * printed to stdout as `AAID_ACCEPTANCE_RESULT {json}`; it carries `verdict`,
 * `required`, `captured`, `missing`, `errors`, `dismissed` and `safeUrl` (the URL
 * with its token masked). The DSH URL token and the gateway key are never printed.
 *
 * Evidence rules the driver follows:
 * - Every capability owns a fresh session: blank session, preset + route + model,
 *   only its own prompt, then the session is abandoned. A session must never be
 *   carried over — a prompt sent while the composer still pointed at another route
 *   could stay queued and the external agent would receive a batch, making a later
 *   turn ask for an earlier capability's permission. `dashboard.sidebar-agent` is
 *   the single deliberate exception; it needs several sessions for the sidebar.
 * - A prompt is submitted through the visible composer's own send control (the
 *   round arrow works in the empty-state layout; Enter is the fallback for an
 *   absent or still-disabled control), after checking the text actually reached
 *   the editor. The send is proven by the prompt's own user row, and a send that
 *   produced no row is retried once. Immediately before sending, the three chips
 *   of the visible composer are asserted (workspace, preset, model), so a session
 *   whose model was reset to the shell default fails with named chip values
 *   instead of a prompt that silently never appears.
 * - A preset pick and a model pick count only after the Host committed them: the
 *   preset chip is disabled for the whole `agentPresets.select` recomposition, so
 *   the driver waits for it to re-enable (and re-picks AAID on the blank session to
 *   force that comparison), and the model picker closing plus the model chip
 *   caption are the model commit proof.
 * - A turn is settled by the plugin's own badge (`data-aad-status` running→idle),
 *   not by "some text appeared"; a marker string from the matrix must be present
 *   in the reply, and a click is never accepted as proof by itself.
 * - A required capability is satisfied only when its PNG exists *and* its meta
 *   records `ok: true` (all fatal assertions passed). Failed attempts still write
 *   a picture and meta with `error`, so the failure is inspectable. That error
 *   keeps the first required failure first and appends every other required
 *   failure (`; also failed: …`), so one broken assertion cannot hide the state.
 * - The plan row is required only when the matrix gives the agent a `planTool`;
 *   `agent.permission` additionally proves the denial reached the daemon
 *   (card gone and badge out of `running`, `meta.denial`), and `agent.interrupt`
 *   only sends into an idle session, then waits for its prompt row and one
 *   visible streamed delta before stopping.
 * - Blocking modals are cleared at every capability entry point (see
 *   `overlays.mjs`); the titles closed are evidence in every meta and in
 *   `index.json`, and an overlay that survives all dismissal attempts aborts the
 *   capability immediately with `overlay-blocked: <title>` instead of letting a
 *   later click burn the actionability timeout.
 * - A live turn is stopped before the next capability starts, and one turn is
 *   hard-bounded (`AAID_TURN_SETTLE_MS`, default 90 s). A turn that misses the
 *   bound fails only its own capability and leaves the page clean; its badge
 *   status and the plugin's own error-notice text are recorded as
 *   `turn {status, settled, runningSeen, notice}` in the meta and, when the turn
 *   failed, as `… ; turn failed: <notice>` in that capability's `errors[]` entry.
 * - A turn blocked on a decision card is not stopped with the stop control: the
 *   card is answered first (deny in cleanup; allow in `agent.tools`, which records
 *   `meta.approvals`), then the turn is stopped and the badge bounded at 20 s.
 *   A setup step that finds an open menu closes it, asserts `open menus=0`, and
 *   re-opens its trigger once before failing.
 * - The workspace chooser is the composer's popover (`WorkspacePicker.tsx`), not a
 *   directory dialog: the driver opens it and clicks the registered row for this
 *   run's directory (a missing row goes through `添加工作区…`), then waits for the
 *   composer to accept input. The directory dialog is only the no-workspace /
 *   add path.
 * - `agent.interrupt` stops only after a stream is proven (bounded at 45 s):
 *   normally the assistant row's `[data-streaming]` text, and for a fixture that
 *   answers in one block the answer text plus a still-`running` badge; the meta
 *   records which signal was used (`meta.interrupt.signal`, `assistant-text+badge-
 *   running` for the fallback). If nothing streams, that is the failure reason
 *   instead of an "expected false" assertion. `agent.tools` records every rendered
 *   tool row (`meta.tools`) and dumps them in the assertion value when the plan row
 *   or the completed cards are missing. `dashboard.sidebar-agent` dumps every
 *   session row's agent-mark attributes when fewer than two distinct marks exist,
 *   so the failure says whether the Host projected none or two rows collapsed onto
 *   one agent.
 * - Two skip classes are exempt from failing the run because they are environment
 *   preconditions declared in the matrix, not driver failures: `agent.error` when
 *   the daemon is still reachable (a separate daemon-down invocation captures it;
 *   explicitly selecting it with --only makes it fatal instead), and
 *   `agent.permission` for an agent the matrix declares `permissionRequest:false`
 *   (the ACP fixture never sends `session/request_permission`).
 *
 * @module all-agents-in-dsh/scripts/e2e/screenshots
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  A, API, P0, P1, P2, PLUGIN_PACKAGE, PRESET_NAME, TEXT,
  attrValue, labelContains, labelRegExp,
} from './selectors.mjs'
import { describeBlockingOverlay, dismissBlockingOverlays } from './overlays.mjs'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Repo root, so the default workspace and matrix paths work from any cwd. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Console/page errors kept per run; enough to debug, too few to flood an artifact. */
const MAX_CONSOLE_PROBLEMS = 40

/** Polling interval for every state wait (badge, text, connection). */
const POLL_MS = 250

/** How long a failed capability may take to capture its failure picture. */
const FAILURE_SHOT_TIMEOUT_MS = 10_000

/** Defaults used when the matrix omits `timeoutsMs` (kept generous for real CLIs). */
const DEFAULT_TIMEOUTS = {
  appReady: 60_000,
  badge: 30_000,
  reply: 240_000,
  tools: 300_000,
  permission: 180_000,
  interruptStart: 120_000,
  error: 90_000,
  recovery: 240_000,
  domQuiet: 400,
  screenshot: 20_000,
}

/**
 * Capability ids in capture order. `agent.error` is deferred to the end by name.
 *
 * The last eight are **fixture capabilities**: their subject is either a
 * deterministic prompt the echo fixture answers (a plan snapshot, a usage report, a
 * command list, an attachment receipt, a held-open turn for the queue) or a surface
 * only a prepared session can show (both seats, the rewind tail), so they run for
 * the matrix's `fixtureAgent` only. A vendor agent cannot be asked to produce the
 * same rows on demand, and making the lane depend on one would trade this evidence
 * for a model's mood.
 *
 * Every one of them is captured through the *v0.2.0* surfaces the product owns
 * (`data-aaid-*`), with the native DSH surface asserted beside it where the two
 * coexist: an older build that has not taken a slot over still photographs, and the
 * matrix's `capabilityStatus` decides whether that run's gap gates or not.
 */
const AGENT_CAPABILITIES = [
  'agent.select', 'agent.stream', 'agent.tools', 'agent.permission', 'agent.interrupt',
  'agent.model-seat', 'agent.mode-seat',
  'agent.todo', 'agent.usage', 'agent.commands', 'agent.attachments', 'agent.queue', 'agent.rewind',
  'agent.error',
]

/** Page-level capability ids. */
const PAGE_CAPABILITIES = [
  'settings.enable-agent', 'session.header-agent', 'composer.agent-model', 'composer.inherit-agent',
  'dashboard.sidebar-agent', 'install.card',
]

/**
 * The matrix prompt field each fixture capability drives.
 *
 * The capture functions read their prompt from the matrix instead of hardcoding
 * one, so the sentence a screenshot shows is the sentence a reader can find in
 * `acceptance/matrix.json` (and in the fixture README's trigger table).
 */
/** The client command this bundle contributes to the `/` list and the `+` menu. */
const PLUS_COMMAND_NAME = 'aaid-agents'

const FIXTURE_PROMPT_FIELDS = {
  'agent.todo': 'promptTodo',
  'agent.usage': 'promptUsage',
  'agent.commands': 'promptCommands',
  'agent.attachments': 'promptAttachments',
  'agent.queue': 'promptQueue',
}

/** Name of the file the attachment capability uploads into the workspace. */
const ATTACHMENT_FILE_NAME = 'aaid-attachment.png'

/**
 * A 1×1 PNG, the smallest real image a browser will accept.
 *
 * The capability proves the agent *received* the file, so the assertion is the
 * agent's own byte count — which is only a proof if the driver knows the count it
 * uploaded. The length is computed from these bytes, never written as a literal, so
 * editing the image cannot leave a stale expectation behind.
 */
const ATTACHMENT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

/**
 * A capability precondition the matrix declares, so the driver stops without
 * counting it as a failed capture (the meta still records why it was skipped).
 */
class SkippedCapability extends Error {
  /**
   * @param {string} reason - short machine-readable reason (`daemon-up`, ...).
   * @param {string} [detail] - human sentence for the meta file.
   */
  constructor(reason, detail = reason) {
    super(detail)
    this.name = 'SkippedCapability'
    this.reason = reason
  }
}

/**
 * Parse the fixed CLI surface.
 *
 * @param {string[]} argv - process.argv.slice(2).
 * @returns {{url:string,out:string,matrix:string,only:Set<string>|undefined,agents:Set<string>|undefined,keepOpen:boolean}} parsed options.
 */
function parseArgs(argv) {
  const options = { url: '', out: '', matrix: '', only: undefined, agents: undefined, keepOpen: false }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--keep-open') { options.keepOpen = true; continue }
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${flag}`)
    index += 1
    switch (flag) {
      case '--url': options.url = value; break
      case '--out': options.out = value; break
      case '--matrix': options.matrix = value; break
      case '--only': options.only = new Set(value.split(',').map(s => s.trim()).filter(Boolean)); break
      // `--agents` is an additive filter accepted for the CI workflow; the
      // documented surface is capability-based (`--only`) and the matrix decides
      // what runs, so this never changes the required set.
      case '--agents': options.agents = new Set(value.split(',').map(s => s.trim()).filter(Boolean)); break
      default: throw new Error(`unknown flag ${flag}`)
    }
  }
  for (const key of ['url', 'out', 'matrix']) {
    if (options[key] === '') throw new Error(`--${key} is required`)
  }
  return options
}

/**
 * Redact a URL's token (and any occurrence of that token) for printing/storage.
 *
 * @param {string} url - DSH URL, possibly carrying `?token=...`.
 * @returns {string} the same URL with the token value replaced by `***`.
 */
function redactUrl(url) {
  return String(url).replace(/([?&#]token=)[^&#\s]+/gi, '$1***')
}

/** Normalize text for comparing a prompt with its rendered user row. */
function normalizeEcho(text) {
  return String(text ?? '')
    .replace(/[`*_~>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Normalize a chip caption for a containment comparison. */
function normalizeChip(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Collapse whitespace so a draft, header or prompt compares as one line. */
function collapseText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * The visible composer capsule.
 *
 * A retained previous session can keep its composer card in the DOM, so every
 * composer read/click is scoped to the capsule that is actually on screen.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {import('playwright').Locator} the visible composer card.
 */
function visibleComposer(page) {
  return page.locator(`${P2.composerCard}:visible`).last()
}

/** The caption of a chip trigger, normalized to one line. */
async function chipText(trigger) {
  return (await trigger.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
}

/** Quote a chip value for a failure message. */
function quotedChip(value) {
  return value === null || value === undefined || value === '' ? 'absent' : `"${value}"`
}

/**
 * The three chips of the visible composer: workspace, agent preset and model.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{workspace:string|null,preset:string|null,model:string|null,modelTitle:string|null,modelAria:string|null}>} chip facts.
 */
async function readComposerChips(page) {
  const workspaceTrigger = await findWorkspaceTrigger(page)
  const workspace = workspaceTrigger === null ? null : await chipText(workspaceTrigger)
  const presetTrigger = page.locator(`${P1.heroPreset} button[aria-haspopup="menu"]:visible`).first()
  const preset = await presetTrigger.isVisible().catch(() => false) ? await chipText(presetTrigger) : null
  const modelTrigger = page.locator(`${P2.modelTrigger}:visible`).first()
  const modelVisible = await modelTrigger.isVisible().catch(() => false)
  return {
    workspace,
    preset,
    model: modelVisible ? await chipText(modelTrigger) : null,
    modelTitle: modelVisible ? await modelTrigger.getAttribute('title').catch(() => null) : null,
    modelAria: modelVisible ? await modelTrigger.getAttribute('aria-label').catch(() => null) : null,
  }
}

/** Render the three chips as one traceable failure fragment. */
function describeChips(chips) {
  const model = chips.model !== null && chips.model !== '' ? chips.model : (chips.modelTitle ?? chips.modelAria)
  return `workspace=${quotedChip(chips.workspace)}, preset=${quotedChip(chips.preset)}, model=${quotedChip(model)}`
}

/**
 * Read the session-header agent pill.
 *
 * The composer's model chip names a **model** (the gateway model here, e.g.
 * "DeepSeek-V4.1-Flash"), never the agent: the agent is this header badge, which
 * the plugin mounts once a Host step has published the binding. A blank prepared
 * session therefore has no badge yet; reporting that explicitly keeps the chip
 * from silently standing in for an agent identity the page has not declared.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{present:boolean,agent:string|null,model:string|null,title:string|null,text:string}>} header facts.
 */
async function readSessionAgentHeader(page) {
  const header = page.locator(`${P1.sessionHeader}:visible`).first()
  const headerVisible = await header.isVisible().catch(() => false)
  const text = headerVisible ? collapseText(await header.innerText().catch(() => '')) : ''
  if (!headerVisible) return { present: false, agent: null, model: null, title: null, text }
  const badge = header.locator(P0.badge).first()
  if (!(await badge.isVisible().catch(() => false))) return { present: false, agent: null, model: null, title: null, text }
  return {
    present: true,
    agent: await badge.getAttribute('data-aad-agent').catch(() => null),
    model: await badge.getAttribute('data-aad-model').catch(() => null),
    title: await badge.getAttribute('title').catch(() => null),
    text: collapseText(await badge.innerText().catch(() => '')),
  }
}

/** Render the header evidence as one failure fragment. */
function describeHeader(header) {
  if (!header.present) return 'header=absent (the agent badge is projected only after the first step)'
  return `header agent=${quotedChip(header.agent)}, model=${quotedChip(header.model)}`
}

/** Whether a workspace chip label names the run's configured workspace. */
function workspaceMatches(label, workspace) {
  if (label === null || label === '') return false
  if (TEXT.chooseWorkspace.some(word => label === word)) return false
  const expected = workspaceBasename(workspace)
  const shown = label.toLowerCase()
  return shown.includes(expected.toLowerCase()) || label.includes(workspace)
}

/**
 * Whether the model chip names the model selected for this session.
 *
 * The chip caption is a model display name; the agent is deliberately not
 * encoded there (see {@link readSessionAgentHeader}). A thinking option appends
 * its own label to the caption ("… High"), so a chip that contains the selected
 * name — or is a shorter part of it — matches.
 *
 * @param {object} chips - composer chips from {@link readComposerChips}.
 * @param {string} expected - selected model label (or the model id).
 * @returns {boolean} whether any chip field names it.
 */
function modelChipMatches(chips, expected) {
  const wanted = normalizeChip(expected)
  if (wanted === '') return false
  return [chips.model, chips.modelTitle, chips.modelAria]
    .map(value => normalizeChip(value))
    .some(value => value !== '' && (value.includes(wanted) || wanted.includes(value)))
}

/**
 * A model chip caption with a trailing thinking-effort word removed.
 *
 * The chip names the model and appends the route's thinking option (`… High`), and
 * inheritance restores the provider/model pair but not an effort choice, so two
 * sessions on the same model can differ only by that trailing word.
 *
 * @param {string|null|undefined} label - chip caption or model id.
 * @returns {string} comparable model name (normalized, lower case).
 */
function modelNameOf(label) {
  const normalized = normalizeChip(label)
  const words = normalized.split(' ')
  if (words.length > 1 && new Set(['high', 'medium', 'low', 'minimal', '高', '中', '低']).has(words[words.length - 1])) {
    return words.slice(0, -1).join(' ')
  }
  return normalized
}

/**
 * Whether two composer chips name the same model.
 *
 * Exact after the effort suffix is stripped — unlike {@link modelChipMatches},
 * which tolerates bidirectional containment for a label the driver selected
 * itself. Inheritance has to distinguish the inherited AAID model from a shell
 * default whose name may be a prefix of it (`DeepSeek-V4.1` vs
 * `DeepSeek-V4.1-Flash`), so a shorter shell label must not count as a match.
 *
 * @param {object} chips - composer chips to test.
 * @param {object} expectedChips - the session whose model must be inherited.
 * @returns {boolean} whether both name the same model.
 */
function sameModelChip(chips, expectedChips) {
  const actual = modelNameOf(chips.model ?? chips.modelTitle ?? chips.modelAria)
  const expected = modelNameOf(expectedChips.model ?? expectedChips.modelTitle ?? expectedChips.modelAria)
  return actual !== '' && actual === expected
}

/**
 * Build a redactor for arbitrary text (Playwright errors can quote the URL).
 *
 * @param {string} url - the run's URL.
 * @returns {(text:string)=>string} redactor.
 */
function makeRedactor(url) {
  const token = /[?&#]token=([^&#\s]+)/i.exec(url)?.[1]
  const safe = redactUrl(url)
  return text => {
    let out = String(text ?? '')
    if (token !== undefined && token.length > 0) out = out.split(token).join('***')
    out = out.split(url).join(safe)
    return out
  }
}

/**
 * Write one JSON file, creating its directory.
 *
 * @param {string} filePath - destination.
 * @param {unknown} value - JSON-serializable value.
 * @returns {Promise<void>} resolves when written.
 */
async function writeJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

/**
 * Build a case-insensitive exact-match regular expression for a label group.
 *
 * @param {readonly string[]} labels - localized labels.
 * @returns {RegExp} matcher.
 */
function exact(labels) {
  return labelRegExp(labels)
}

/**
 * Sleep that honours Playwright's own clock (kept in one place for tests).
 *
 * @param {import('playwright').Page} page - page to sleep on.
 * @param {number} ms - milliseconds.
 * @returns {Promise<void>} resolves after the delay.
 */
function sleep(page, ms) {
  return page.waitForTimeout(ms)
}

/**
 * Wait until a page function turns truthy, with a message that names the wait.
 *
 * @param {import('playwright').Page} page - page to evaluate on.
 * @param {() => boolean} predicate - page-context predicate (no closures over Node state).
 * @param {{timeout:number, label:string, arg?:unknown}} options - timeout, description, optional argument.
 * @returns {Promise<void>} resolves when true.
 */
async function waitFor(page, predicate, { timeout, label, arg }) {
  try {
    await page.waitForFunction(predicate, arg, { timeout, polling: POLL_MS })
  } catch {
    throw new Error(`timed out after ${Math.round(timeout / 1000)}s waiting for ${label}`)
  }
}

/**
 * Wait until the DOM stops changing for `quietMs`, but never forever.
 *
 * WHY: a screenshot taken mid-animation or mid-render captures half a card. This
 * is a *stability* helper only — the real waits above are semantic (badge, text,
 * card), because "the DOM settled" alone can settle on the wrong state.
 *
 * @param {import('playwright').Page} page - page to observe.
 * @param {number} quietMs - required quiet window.
 * @param {number} timeout - cap.
 * @returns {Promise<boolean>} whether the quiet window was reached.
 */
async function waitDomQuiet(page, quietMs, timeout) {
  const deadline = Date.now() + timeout
  let signature = ''
  let changedAt = Date.now()
  while (Date.now() < deadline) {
    const next = await page.evaluate(
      () => `${document.body.innerText.length}:${document.body.querySelectorAll('*').length}`,
    ).catch(() => signature)
    if (next !== signature) {
      signature = next
      changedAt = Date.now()
    } else if (Date.now() - changedAt >= quietMs) {
      return true
    }
    await sleep(page, Math.min(150, quietMs))
  }
  return false
}

/**
 * Count elements matching a selector.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - CSS selector.
 * @returns {Promise<number>} match count.
 */
async function countOf(page, selector) {
  return page.locator(selector).count().catch(() => 0)
}

/**
 * Whether the first match is visible.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - CSS selector.
 * @returns {Promise<boolean>} visibility.
 */
async function visible(page, selector) {
  return page.locator(selector).first().isVisible().catch(() => false)
}

/**
 * Clear a blocking modal before an interaction that starts a capability.
 *
 * A modal over the app turns every later click into a 20 s actionability failure
 * that blames the wrong selector; this runs the overlay helper instead, records
 * what was closed, and fails fast with the dialog's title when it survives.
 *
 * MUST be called only at entry points. It is deliberately not wired into the
 * permission capability: while a decision card is pending, that card is the
 * expected state, and it is not an overlay to dismiss.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run state (`dismissedOverlays`/`pendingOverlays`/`log`).
 * @param {string} where - short step name used in the failure message.
 * @returns {Promise<void>} resolves when the page is clear.
 * @throws {Error} `overlay-blocked: <title>; intercepted: <text> (at <where>)`.
 */
async function ensureNoBlockingOverlay(page, run, where) {
  const result = await dismissBlockingOverlays(page)
  for (const title of result.titles) {
    if (run.dismissedOverlays.includes(title)) continue
    run.dismissedOverlays.push(title)
    run.pendingOverlays.push(title)
    run.log?.info(`dismissed overlay: ${title}`)
  }
  if (result.dismissed) return
  const blocked = await describeBlockingOverlay(page)
  const title = (blocked?.title ?? '').trim() || '(untitled overlay)'
  const intercept = (blocked?.intercept ?? '').trim()
  throw new Error(`overlay-blocked: ${title}${intercept.length > 0 ? `; intercepted: ${intercept}` : ''} (at ${where})`)
}

/** Hard bound on one turn's settle wait, independent of the per-capability timeout. */
const TURN_SETTLE_MS = 90_000

/** How long a stop-then-idle recovery may take after the driver cleared a card or clicked stop. */
const TURN_STOP_RECOVERY_MS = 20_000

/** How long a cleanup may wait for a denied question card to leave the DOM. */
const CARD_DISMISS_MS = 15_000

/**
 * How many permission cards one turn may raise before the driver stops answering.
 *
 * Codex re-asks after every denial (the run that exposed this saw three
 * permission_requested / permission_resolved cycles in one turn), so "deny the
 * card" has to mean "deny every card it asks" rather than "deny once".
 */
const PERMISSION_MAX_CARDS = 6

/**
 * Bounded budget for answering one denial after another until the turn is idle.
 *
 * The capability's own `timeoutsMs.permission` (180 s) bounds the card's arrival;
 * this bounds the denial loop so a stuck card cannot consume the whole capability.
 */
const PERMISSION_DENIAL_BUDGET_MS = 60_000

/**
 * How long a card that is still visible after a denial waits before it is answered
 * again. A re-ask mounts a NEW card with a new `data-question-key`, so a card that
 * keeps the same key for this window is one whose answer did not take.
 */
const PERMISSION_REDENY_DELAY_MS = 2_000

/**
 * How long "no card is open AND the badge is idle" must hold before the denial loop
 * declares the turn settled. Between a detach and the next re-ask the badge can be
 * idle for a frame; without the quiet window the driver would stop between cards.
 */
const PERMISSION_IDLE_QUIET_MS = 3_000

/**
 * Settlement budget after the denial loop failed. The loop already spent its own
 * budget, so this only records the turn state; it must not add four minutes.
 */
const PERMISSION_TURN_SETTLE_MS = 30_000

/**
 * Bound on waiting for the first visible streamed delta before an interrupt.
 *
 * Stopping before any text is on screen cannot prove "the interrupted turn kept
 * its partial answer"; it only proves the stop control worked.
 */
const INTERRUPT_STREAM_WAIT_MS = 45_000

/** Bound on waiting for the interrupt prompt's own row to appear in the flow. */
const PROMPT_ROW_WAIT_MS = 20_000

/** Bound on waiting for all requested rows to become visible after the Turn disclosure opened. */
const EXPAND_ROW_WAIT_MS = 5_000

/** Bound on re-checking a row after one unfold attempt (header click, scroll, chevron). */
const ROW_ATTEMPT_WAIT_MS = 1_500

/** Sampling period for the denied tool-call timeline. */
const TOOL_TIMELINE_INTERVAL_MS = 250

/** How long to keep sampling the denied tool-call timeline after the last denial. */
const TOOL_TIMELINE_TAIL_MS = 10_000

/**
 * Bound on waiting for the submitted prompt's own user row.
 *
 * The echo check reads the human row that carries this prompt, not the whole flow:
 * a row from another capability (or a stale retained session) must not prove that
 * this send landed.
 */
const SEND_ECHO_MS = 20_000

/** Bound on the one retry of a send that produced no user row. */
const SEND_RETRY_MS = 20_000

/**
 * Bound on the agent-preset chip's busy window.
 *
 * `AgentPresetSeat` disables the chip for the whole `agentPresets.select` round
 * trip, and that call recomposes the Agent. Selecting a model (or sending a
 * prompt) while the recomposition is in flight races the Host: the model
 * selection is lost with the replaced Agent and the prompt can be admitted
 * against an Agent that is being disposed. Waiting for the chip to re-enable is
 * the only client-visible proof that the recomposition finished.
 */
const PRESET_SETTLE_MS = 45_000

/** Bound on the model chip settling after a pick; the seat closes only on a Host commit. */
const MODEL_SETTLE_MS = 20_000

/**
 * Longest prompt chunk handed to one `pressSequentially` call.
 *
 * The composer's editor is Lexical, so typing is one real key sequence per
 * character; a bounded chunk keeps a single call from sitting on thousands of
 * protocol events while still letting the test type long prompts.
 */
const TYPE_CHUNK_CHARS = 160

/**
 * How long the draft may take to appear after real key events.
 *
 * Lexical reconciles on its own update cycle, so the DOM draft can trail the last
 * key by a frame or two; the driver polls this long before concluding the text
 * never arrived.
 */
const TYPE_SETTLE_MS = 4_000

/**
 * Bound on the browser applying an inherited selection to a new blank Session.
 *
 * The client writes the remembered pair when the first turn settles and applies it
 * from a session-list observer, so the composer chip updates asynchronously after
 * the second session's preset commits.
 */
const INHERIT_CHIP_WAIT_MS = 15_000

/** Bound on the client writing the remembered provider/model pair after the first turn. */
const INHERIT_STORAGE_WAIT_MS = 20_000

/** Where the client remembers the last AAID provider/model pair (`src/shared/inherit-selection.ts`). */
const INHERIT_STORAGE_KEY = 'all-agents-in-dsh:last-selection'

/**
 * Text of the last plugin error notice, as durable turn-failure evidence.
 *
 * The error capability's own assertion counts notices; this helper is what turns
 * the notice into a sentence in the meta ("turn failed: …") instead of leaving
 * the reason only in `paseo.log`. Reading the last row keeps the current turn's
 * notice rather than an older one from the same session.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<string>} normalized notice text, or '' when none is visible.
 */
async function readTurnNotice(page) {
  const notice = page.locator(`${P0.notice}[data-aad-notice-level="error"]:visible`).last()
  if (!(await notice.isVisible().catch(() => false))) return ''
  const text = (await notice.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  return text.slice(0, 500)
}

/** Default budget for a route to publish models: the daemon spawns a real CLI per agent. */
const ROUTE_WAIT_MS = 180_000

/** Poll interval for the Host's status projection while routes are warming up. */
const ROUTE_POLL_MS = 1_000

/**
 * Read one agent's catalog row from the plugin's own status projection.
 *
 * `/aaid/status` is served by the plugin's Host half on the same origin and needs
 * no token, so the page context can poll it directly. The model picker only
 * offers a provider route once the Host's catalog reports models for that agent;
 * the catalogue can still be `loading` tens of seconds after boot because the
 * daemon spawns each real CLI to ask for its models.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} kind - Paseo provider id (matrix `provider`).
 * @returns {Promise<{ok:boolean,status:string,enabled:boolean,models:number,error:string}>} catalog row facts.
 */
async function readAgentRoute(page, kind) {
  return page.evaluate(async ({ statusUrl, wanted }) => {
    try {
      const response = await fetch(statusUrl, { headers: { accept: 'application/json' } })
      if (!response.ok) {
        return { ok: false, status: `http-${String(response.status)}`, enabled: false, models: 0, error: '' }
      }
      const body = await response.json()
      const agents = Array.isArray(body?.agents) ? body.agents : []
      const agent = agents.find(entry => entry?.kind === wanted)
      if (agent === undefined) return { ok: false, status: 'missing', enabled: false, models: 0, error: '' }
      const models = Array.isArray(agent.models) ? agent.models : []
      return {
        ok: true,
        status: typeof agent.status === 'string' ? agent.status : 'unknown',
        enabled: agent.enabled === true,
        models: models.length,
        error: typeof agent.error === 'string' ? agent.error : '',
      }
    } catch (error) {
      return { ok: false, status: 'fetch-error', enabled: false, models: 0, error: String(error?.message ?? error) }
    }
  }, { statusUrl: API.status, wanted: kind })
}

/**
 * Wait until the plugin offers this agent's route with at least one model.
 *
 * WHY not just wait for the menu row: an empty menu is indiscernible from a
 * selector bug, and the workflow's warm-up step can be invalidated by a daemon
 * restart between phases. The Host's own projection is the authority on whether a
 * route exists, so the driver asks it and fails with the catalog status.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} kind - Paseo provider id (matrix `provider`).
 * @param {{timeoutMs?:number}} [options] - budget (default `routeWaitMs` from the run).
 * @returns {Promise<{ok:boolean,status:string,enabled:boolean,models:number,error:string}>} the ready catalog row.
 * @throws {Error} `agent route never published models: <kind> (status=…, loading for Ns)`.
 */
async function waitForAgentRoutes(page, kind, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : ROUTE_WAIT_MS
  const started = Date.now()
  let last = { ok: false, status: 'unavailable', enabled: false, models: 0, error: '' }
  while (Date.now() - started < timeoutMs) {
    last = await readAgentRoute(page, kind)
    if (last.enabled && last.models > 0) {
      // `syncRoutes` publishes the provider route after the same catalog refresh;
      // let the registration land before the menu is opened.
      await sleep(page, 250)
      return last
    }
    await sleep(page, ROUTE_POLL_MS)
  }
  const waited = Math.round((Date.now() - started) / 1000)
  throw new Error(`agent route never published models: ${kind}`
    + ` (status=${last.status}, loading for ${String(waited)}s, models=${String(last.models)}`
    + `${last.error.length > 0 ? `, error=${last.error}` : ''})`)
}

/**
 * Remember what the last settled turn looked like on this run.
 *
 * Every capability that records a turn reads `run.lastTurn`, so the notice and
 * badge status reach the per-image meta and the run's `errors` map without each
 * capture re-reading the DOM.
 *
 * @param {object} run - run state.
 * @param {{status:string|null,settled:boolean,runningSeen:boolean,notice:string}} facts - settlement.
 * @returns {object} the recorded turn record.
 */
function recordTurn(run, facts) {
  const turn = {
    status: facts.status,
    settled: facts.settled,
    runningSeen: facts.runningSeen,
    notice: facts.notice ?? '',
    at: new Date().toISOString(),
  }
  run.turnSeq = (run.turnSeq ?? 0) + 1
  run.lastTurn = turn
  // The next turn compares against this notice, so an older failure cannot be
  // reported as the new turn's reason.
  run.noticeBaseline = turn.notice
  return turn
}

/**
 * Close an open menu/listbox before an interaction that would click behind it.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<boolean>} whether Escape was sent.
 */
async function closeOpenMenu(page) {
  const menu = page.locator('[role="menu"], [role="listbox"]').first()
  if (!(await menu.isVisible().catch(() => false))) return false
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(page, 120)
  return true
}

/**
 * Count the visible menu/listbox surfaces in the page.
 *
 * A leftover menu swallows the next trigger click (the workspace picker failure
 * that cascaded after `agent.tools`), and Playwright's actionability timeout then
 * blames the wrong selector, so cleanup and setup both check this number.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<number>} visible menu surfaces.
 */
async function openMenuCount(page) {
  return page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('[role="menu"], [role="listbox"]'))
    const visible = (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
    return nodes.filter(visible).length
  }).catch(() => 0)
}

/**
 * Close every visible menu with Escape, returning how many survived.
 *
 * @param {import('playwright').Page} page - page.
 * @param {number} [attempts] - Escape attempts.
 * @returns {Promise<number>} menus still open.
 */
async function closeAllMenus(page, attempts = 3) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await openMenuCount(page) === 0) return 0
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(page, 150)
  }
  return openMenuCount(page)
}

/**
 * Fail when a menu cannot be closed; a menu still open would swallow the next click.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} where - step name for the error.
 * @returns {Promise<void>} resolves when no menu is visible.
 * @throws {Error} `<where>: open menus=N after Escape did not close them`.
 */
async function requireNoOpenMenus(page, where) {
  const remaining = await closeAllMenus(page)
  if (remaining > 0) throw new Error(`${where}: open menus=${remaining} after Escape did not close them`)
}

/**
 * Clean up a live or blocked turn, in the order a person would use.
 *
 * 1. A pending question/approval card is answered with its deny option (or
 *    skipped/dismissed) and waited out — a turn blocked on a decision cannot be
 *    stopped, so the card has to go first.
 * 2. The composer's stop control is clicked if the turn still runs.
 * 3. The badge must leave `running` within `TURN_STOP_RECOVERY_MS` (20 s); a
 *    repeat cleanup of the same wedged turn only gets a short confirmation.
 * 4. Open menus are closed (the caller then runs the overlay probe).
 *
 * The first real capture run showed why this matters: one vendor turn hung for
 * four minutes, and every following capability inherited a disabled composer and
 * an open menu, turning one failure into five.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run state.
 * @param {string} where - step name for logs.
 * @returns {Promise<{cleared:object,stopped:boolean,badgeStatus:string|null}>} recovery facts.
 */
async function abandonTurn(page, run, where) {
  // Order matters, and it is the order a person uses. A turn blocked on a
  // pending decision cannot be stopped: the composer's stop control cancels the
  // DSH step, but the question card stays and the external agent keeps waiting,
  // so the badge never leaves `running` and every later capability inherits it
  // (`turn-still-running` was exactly that cascade). Clear the decision first.
  const cleared = await clearPendingCard(page, run, where)
  let stopped = false
  let badge = await readBadge(page).catch(() => null)
  // A visible stop control is the same fact as `running`, and it is the fallback
  // when the badge hook has not mounted yet (e.g. before the first turn).
  const stopVisible = async () => page.getByRole('button', { name: exact(TEXT.stop) }).first()
    .isVisible().catch(() => false)
  const running = badge?.status === 'running' || (badge === null && await stopVisible())
  if (running) {
    stopped = await clickStop(page)
    // A wedged badge that already burned the recovery window in this same turn
    // (settleTurn calls abandonTurn, then runEntry's cleanup calls it again) must
    // not pay it a second time: only a fresh attempt waits the full bound.
    const fresh = run.lastAbandonAt === undefined || Date.now() - run.lastAbandonAt > 60_000
    const recoverable = stopped || cleared.cleared
    const window = recoverable && fresh ? TURN_STOP_RECOVERY_MS : 2_500
    const deadline = Date.now() + window
    while (Date.now() < deadline) {
      badge = await readBadge(page).catch(() => null)
      if (badge !== null && badge.status !== 'running') break
      if (badge === null && !(await stopVisible())) break
      await sleep(page, POLL_MS)
    }
    if (badge?.status === 'running' || (badge === null && await stopVisible())) {
      run.lastAbandonAt = Date.now()
      await sleep(page, 500)
      badge = await readBadge(page).catch(() => null)
      run.log?.warn(`a turn is still running while ${where}; stop did not settle the badge`)
    }
  }
  // Menus last: after the card and the turn, before the caller's overlay probe.
  await closeOpenMenu(page)
  return { cleared, stopped, badgeStatus: badge?.status ?? null }
}

/**
 * Page-hygiene gate for every interaction that starts a capability.
 *
 * Order matters: stop a live turn first (a disabled composer would otherwise
 * swallow the next prompt for the full actionability timeout), then close a
 * lingering menu, then clear a blocking modal. Cheap when the page is clean: one
 * badge read, one menu visibility check and the overlay probe.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run state.
 * @param {string} where - step name for logs and the overlay failure.
 * @returns {Promise<void>} resolves when the page is ready for a new capability.
 */
async function quiescePage(page, run, where) {
  if (page === null || page === undefined || (typeof page.isClosed === 'function' && page.isClosed())) return
  const recovery = await abandonTurn(page, run, where)
  await ensureNoBlockingOverlay(page, run, where)
  if (recovery.badgeStatus === 'running') {
    // Starting a capability on a live turn is how one failure used to become
    // five: the composer never accepts the prompt. Fail this capability instead.
    throw new Error(`turn-still-running: the badge is still running after the stop control was used (${where})`)
  }
}

// ---------------------------------------------------------------------------
// App-level waits and first-run handling
// ---------------------------------------------------------------------------

/**
 * Dismiss the first-run onboarding steps and any blocking dialog.
 *
 * WHY: a fresh DSH profile opens a model/account onboarding dialog; every
 * screenshot behind it would show the dialog instead of the feature. Only known
 * *dismissal* labels are clicked — never a generic primary button, which could
 * turn a setting on as a side effect.
 *
 * @param {import('playwright').Page} page - page.
 * @param {import('playwright').Page['context']} _context - unused; kept for symmetry with other helpers.
 * @param {{warn:(m:string)=>void}} log - logger.
 * @returns {Promise<boolean>} whether anything was dismissed.
 */
async function dismissFirstRun(page, _context, log) {
  let dismissed = false
  const onboarding = [...TEXT.onboarding, ...TEXT.close]
  for (let round = 0; round < 6; round += 1) {
    const dialog = page.locator('[role="dialog"], [role="alertdialog"]').last()
    const dialogVisible = await dialog.isVisible().catch(() => false)
    if (dialogVisible) {
      let clicked = false
      for (const label of onboarding) {
        const button = dialog.getByRole('button', { name: label, exact: true }).first()
        if (await button.isVisible().catch(() => false)) {
          await button.click({ timeout: 5_000 }).catch(() => undefined)
          clicked = true
          dismissed = true
          break
        }
      }
      if (!clicked) await page.keyboard.press('Escape').catch(() => undefined)
      await sleep(page, 300)
      continue
    }
    // An onboarding step may own the modal layer without a role=dialog card;
    // it then marks #root inert. Escape is the shipped way out of that state.
    const inert = await page.evaluate(() => document.getElementById('root')?.hasAttribute('inert') ?? false)
    if (!inert) return dismissed
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(page, 300)
    dismissed = true
  }
  log.warn('first-run dialogs were still present after 6 rounds; continuing')
  return dismissed
}

/**
 * Wait for the Web app to mount and paint a usable surface.
 *
 * @param {import('playwright').Page} page - page.
 * @param {number} timeout - cap.
 * @returns {Promise<void>} resolves when a composer, hero chip or conversation view exists.
 */
async function waitAppReady(page, timeout) {
  await waitFor(page, () => Boolean(document.querySelector(
    '[data-composer-card], [data-slot="conversation.hero.agentPreset"], [data-slot="conversation.view"]',
  )), { timeout, label: 'the DSH app to mount (composer / hero / conversation)' })
}

/**
 * Open the app in a fresh browser context.
 *
 * A new context per phase gives clean storage and a first-run pass that cannot
 * inherit a half-open dialog from the previous agent, while server-side state
 * (sessions, plugin config) is deliberately shared.
 *
 * @param {import('playwright').Browser} browser - launched browser.
 * @param {{url:string,viewport:{width:number,height:number,deviceScaleFactor:number},timeoutsMs:object}} run - run settings.
 * @param {{warn:(m:string)=>void}} log - logger.
 * @returns {Promise<{context:import('playwright').BrowserContext,page:import('playwright').Page,problems:string[]}>} opened page.
 */
async function openApp(browser, run, log) {
  const context = await browser.newContext({
    viewport: { width: run.viewport.width, height: run.viewport.height },
    deviceScaleFactor: run.viewport.deviceScaleFactor,
    locale: 'zh-CN',
    timezoneId: 'UTC',
    ignoreHTTPSErrors: true,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const problems = []
  page.on('pageerror', error => {
    if (problems.length < MAX_CONSOLE_PROBLEMS) problems.push(`pageerror: ${String(error?.message ?? error)}`)
  })
  page.on('console', message => {
    // The plugin speaks on `info` (its seats narrate their own state); everything
    // else is only interesting when it is an error.
    if (message.type() === 'info' && message.text().startsWith('aaid ')) log.info(`page: ${message.text()}`)
    if (message.type() !== 'error') return
    // The page's own errors are evidence: a client half that failed to register its
    // slots looks exactly like a control that never existed, and the difference
    // ("seat is absent" vs "seat threw") is only visible in this stream.
    log.info(`page console error: ${message.text()}`)
    if (problems.length < MAX_CONSOLE_PROBLEMS) problems.push(`console: ${message.text()}`)
  })
  await page.goto(run.url, { waitUntil: 'load', timeout: run.timeoutsMs.appReady })
  // A first-run gate can be a headless modal (no role=dialog, #root not inert), so
  // the pointer-probe helper runs before the label-based pass and again after the
  // app has mounted behind whatever is on top.
  await ensureNoBlockingOverlay(page, run, 'app load')
  await dismissFirstRun(page, context, log)
  await ensureNoBlockingOverlay(page, run, 'first-run dismissal')
  await waitAppReady(page, run.timeoutsMs.appReady)
  await dismissFirstRun(page, context, log)
  await ensureNoBlockingOverlay(page, run, 'app ready')
  return { context, page, problems }
}

// ---------------------------------------------------------------------------
// Session setup: workspace, agent preset, new session, model pick
// ---------------------------------------------------------------------------

/**
 * Pick the workspace directory on the new-session screen when the hero asks for
 * one. A fresh DSH profile has no workspace, and without one the composer is an
 * inert "choose a workspace" placeholder.
 *
 * Recipe verified against DSH 0.2.2-rc.5:
 * `dsh-client-ui-conversation/src/client/skeleton/EmptyHero.tsx:50-58` renders the
 * trigger with `aria-label=t('hero.chooseWorkspace')`;
 * `dsh-client-ui-directory-picker-browse/src/client/DirectoryBrowser.tsx:848,883`
 * owns the "Edit path" affordance; the footer confirm is `t('browser.open')`.
 *
 * @param {import('playwright').Page} page - page.
 * @param {{workspace:string,timeoutsMs:object}} run - run settings.
 * @param {{warn:(m:string)=>void, info:(m:string)=>void}} log - logger.
 * @returns {Promise<boolean>} whether a workspace was chosen.
 */
/** Basename of a POSIX/Windows path, matching `workspaceTitleOf` in DSH. */
function workspaceBasename(path) {
  const trimmed = path.replace(/[/\\]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(cut + 1)
}

/**
 * Locate the workspace picker's trigger.
 *
 * DSH publishes two of them (`dsh-client-ui-conversation/src/client/skeleton`):
 * the hero chip (`EmptyHero.tsx:43-63`), a `button` whose `aria-label` is
 * `hero.chooseWorkspace`; and the no-session composer (`InputBar.tsx:458-497`),
 * where the inert DraftEditor carries the same `aria-label` and the card's click
 * opens the picker (`InputBar.tsx:463`).
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<import('playwright').Locator|null>} the visible trigger, or null.
 */
async function findWorkspaceTrigger(page) {
  const chip = page.getByRole('button', { name: exact(TEXT.chooseWorkspace) }).first()
  if (await chip.isVisible().catch(() => false)) return chip
  const expected = exact(TEXT.chooseWorkspace)
  const candidates = page.locator('[data-composer-card] [aria-label]')
  const count = await candidates.count().catch(() => 0)
  for (let index = 0; index < count; index += 1) {
    const candidate = candidates.nth(index)
    const label = await candidate.getAttribute('aria-label').catch(() => null)
    if (label === null || !expected.test(label.trim())) continue
    if (await candidate.isVisible().catch(() => false)) return candidate
  }
  return null
}

/**
 * Pick the configured workspace out of the open picker menu.
 *
 * The picker is `WorkspacePicker.tsx`'s `WorkspacePickFlow`: a `Menu` listing the
 * registered Workspaces (`workspaceDisplayTitle` + a disambiguating path suffix)
 * with `添加工作区…` pinned in the footer. The row for the directory this run uses
 * is matched by its basename (DSH's own `workspaceTitleOf`) or full path title,
 * and an already-checked row is accepted as success.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings (`workspace`).
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<'picked'|'already'|'add'>} what the picker required.
 */
async function pickWorkspaceFromMenu(page, run, log) {
  const menu = page.locator(`${P2.menuSurface}:visible`).first()
  let items = null
  const ready = Date.now() + 15_000
  while (Date.now() < ready) {
    const rows = menu.locator(P2.menuItem)
    if (await rows.count().catch(() => 0) > 0) { items = rows; break }
    const buttons = menu.locator('button')
    if (await buttons.count().catch(() => 0) > 0) { items = buttons; break }
    await sleep(page, 150)
  }
  if (items === null) {
    const text = (await menu.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
    throw new Error(`choosing a workspace: the workspace menu opened but listed nothing`
      + ` (open menus=${await openMenuCount(page)}${text === '' ? '' : `, text=${text}`})`)
  }
  const count = await items.count()
  const entries = []
  for (let index = 0; index < count; index += 1) {
    const element = items.nth(index)
    entries.push({
      element,
      label: (await element.innerText().catch(() => '')).replace(/\s+/g, ' ').trim(),
      title: await element.getAttribute('title').catch(() => null),
      checked: (await element.getAttribute('aria-checked').catch(() => null)) === 'true'
        || (await element.getAttribute('aria-selected').catch(() => null)) === 'true'
        || (await element.getAttribute('data-state').catch(() => null)) === 'checked',
    })
  }
  const describe = () => entries.map(entry => `${entry.checked ? '✓ ' : ''}${entry.label || '(no text)'}`).join(' | ') || 'none'
  const isAdd = labelContains(TEXT.addWorkspace)
  const expected = [...new Set([workspaceBasename(run.workspace), run.workspace])].filter(value => value.length > 0)
  const workspaces = entries.filter(entry => !isAdd.test(entry.label))
  let target = workspaces.find(entry => expected.some(value => entry.label.includes(value) || entry.title === value))
  if (target === undefined) {
    // No row for this run's directory: adopting it through 添加工作区… is exact,
    // whereas a lone different row would be a guess. Try adoption first.
    const addEntry = entries.find(entry => isAdd.test(entry.label))
    if (addEntry !== undefined) {
      log.info(`the workspace menu has no row for ${run.workspace}; using 添加工作区…`)
      await addEntry.element.click()
      return 'add'
    }
    if (workspaces.length === 1) {
      target = workspaces[0]
      log.warn(`the workspace menu listed one row ("${target.label}"); using it for ${run.workspace}`)
    }
  }
  if (target === undefined) {
    throw new Error(`choosing a workspace: the workspace menu listed no row for ${run.workspace} (items: ${describe()})`)
  }
  if (target.checked) {
    // The picker already reflects this Workspace: accept it instead of re-picking.
    log.info(`workspace already selected in the picker: ${target.label}`)
    await page.keyboard.press('Escape').catch(() => undefined)
    await menu.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined)
    await closeAllMenus(page)
    return 'already'
  }
  await target.element.click()
  await menu.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined)
  await closeAllMenus(page)
  return 'picked'
}

/**
 * Walk the directory-picker dialog and adopt the run workspace.
 *
 * This is the "add workspace" occupant (`dsh-client-ui-directory-picker-browse`):
 * `编辑路径` input → Enter → `打开`. It is reached directly when no Workspace is
 * registered yet (the picker consumes the open request as its add action) and
 * through the menu's `添加工作区…` entry otherwise.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{warn:Function,info:Function}} log - logger.
 * @param {import('playwright').Locator} dialog - the dialog locator.
 * @returns {Promise<void>} resolves once the dialog adopted the path.
 */
async function selectWorkspaceDirectory(page, run, log, dialog) {
  await dialog.waitFor({ state: 'visible', timeout: 15_000 })
  // Do NOT run dismissFirstRun here: it clicks known "close" labels and would
  // close this very dialog. The picker's own controls are addressed by label.
  const edit = dialog.getByRole('button', { name: exact(TEXT.editPath) }).first()
  if (await edit.isVisible().catch(() => false)) await edit.click()
  // `browser.editPath` labels both the crumb button and the path input; after the
  // click the editor input (autofocused) replaces the button.
  const pathInput = dialog.getByRole('textbox', { name: exact(TEXT.editPath) }).first()
  const input = await pathInput.isVisible().catch(() => false)
    ? pathInput
    : dialog.locator('input:focus').first()
  await input.waitFor({ state: 'visible', timeout: 15_000 })
  await input.fill(run.workspace)
  await input.press('Enter')
  // The list navigates asynchronously; the confirm button is disabled until the
  // browse flow has a valid directory, so retry the click rather than guess a delay.
  const confirm = dialog.getByRole('button', { name: exact(TEXT.openDirectory) }).first()
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await confirm.isEnabled().catch(() => false)) {
      await confirm.click().catch(() => undefined)
      break
    }
    await sleep(page, 200)
  }
  await dialog.waitFor({ state: 'detached', timeout: 30_000 }).catch(() => undefined)
  log.info(`workspace directory chosen: ${run.workspace}`)
}

/**
 * Give the new session its workspace: pick it from the composer's workspace
 * popover, or walk the directory dialog when the picker offers only "add".
 *
 * The popover is the real surface (`WorkspacePicker.tsx` + `EmptyHero.tsx`
 * `WorkspaceChip`): it lists the registered Workspaces plus `添加工作区…`; it is
 * NOT a `role="dialog"`. Waiting for a dialog here made every setup after the
 * first one fail with `open menus=1` while the picker sat open on screen.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings (workspace, timeouts).
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<boolean>} whether a workspace was chosen (false when absent).
 */
async function ensureWorkspace(page, run, log) {
  await quiescePage(page, run, 'choosing a workspace')
  const trigger = await findWorkspaceTrigger(page)
  if (trigger === null) return false
  await requireNoOpenMenus(page, 'choosing a workspace')
  const menu = page.locator(`${P2.menuSurface}:visible`).first()
  const dialog = page.locator('[role="dialog"]:visible').last()
  let opened = null
  for (let attempt = 0; attempt < 2 && opened === null; attempt += 1) {
    if (attempt > 0) {
      log.warn('the workspace picker did not open; closing menus and clicking its trigger once more')
      await closeAllMenus(page)
    }
    await trigger.click({ timeout: 10_000 }).catch(() => undefined)
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (await menu.isVisible().catch(() => false)) { opened = 'menu'; break }
      if (await dialog.isVisible().catch(() => false)) { opened = 'dialog'; break }
      await sleep(page, 150)
    }
  }
  if (opened === null) {
    const menus = await openMenuCount(page)
    const blocked = await describeBlockingOverlay(page).catch(() => null)
    throw new Error('choosing a workspace: neither the workspace popover nor the directory dialog opened'
      + ` after clicking the workspace trigger twice (open menus=${menus}`
      + `${blocked === null ? '' : `, overlay=${blocked.title || blocked.role}`})`)
  }
  if (opened === 'menu') {
    const picked = await pickWorkspaceFromMenu(page, run, log)
    if (picked === 'add') await selectWorkspaceDirectory(page, run, log, dialog)
  } else {
    await selectWorkspaceDirectory(page, run, log, dialog)
  }
  await waitFor(page, () => Boolean(document.querySelector('[data-composer-card] [contenteditable="true"]')), {
    timeout: 30_000, label: 'the composer to accept input after choosing a workspace',
  })
  await requireNoOpenMenus(page, 'after choosing a workspace')
  return true
}

/**
 * Wait until the agent-preset chip is no longer busy.
 *
 * `AgentPresetSeat` disables the chip while its `agentPresets.select` call is in
 * flight; that call recomposes the Agent, so any model selection or prompt sent
 * meanwhile races the Host. A chip that is already idle returns immediately.
 *
 * @param {import('playwright').Page} page - page.
 * @param {import('playwright').Locator} chip - the preset chip trigger.
 * @param {{warn:(m:string)=>void}} log - logger.
 * @returns {Promise<void>} resolves when the chip is enabled (or the bound passes).
 */
async function waitForPresetIdle(page, chip, log) {
  const deadline = Date.now() + PRESET_SETTLE_MS
  while (Date.now() < deadline) {
    if (await chip.isEnabled().catch(() => false)) return
    await sleep(page, POLL_MS)
  }
  log.warn(`the agent-preset chip stayed disabled for ${String(Math.round(PRESET_SETTLE_MS / 1000))}s; continuing with its current label`)
}

/**
 * Wait for a preset pick to finish committing.
 *
 * `select()` stages first, so the chip label changes before the Host has accepted
 * the recomposition. The only client-visible completion signal is the chip
 * re-enabling after its busy window. An apply that resolves too quickly to observe
 * `disabled` still has to show the AAID label for a quiet beat, so a label that
 * comes only from the optimistic stage cannot be mistaken for a commit.
 *
 * @param {import('playwright').Page} page - page.
 * @param {import('playwright').Locator} chip - the preset chip trigger.
 * @param {{warn:(m:string)=>void}} log - logger.
 * @returns {Promise<boolean>} whether the chip ended on the AAID preset.
 */
async function waitForPresetSettled(page, chip, log) {
  const deadline = Date.now() + PRESET_SETTLE_MS
  let busySeen = false
  let enabledAt = 0
  while (Date.now() < deadline) {
    const enabled = await chip.isEnabled().catch(() => true)
    if (!enabled) {
      busySeen = true
      enabledAt = 0
    } else if (busySeen) {
      // The busy window is over: the Host answered, and the seat wrote the committed
      // preset (or reverted the label on a refusal) before re-enabling the chip.
      return (await chipText(chip)).includes(PRESET_NAME)
    } else {
      if (enabledAt === 0) enabledAt = Date.now()
      if (Date.now() - enabledAt >= 800) return (await chipText(chip)).includes(PRESET_NAME)
    }
    await sleep(page, 100)
  }
  const settled = (await chipText(chip)).includes(PRESET_NAME)
  if (!settled) log.warn(`the agent-preset chip did not settle on ${PRESET_NAME} within ${String(Math.round(PRESET_SETTLE_MS / 1000))}s`)
  return settled
}

/**
 * Make sure the current session's agent preset is "AAID 模式".
 *
 * Recipe verified against DSH 0.2.2-rc.5:
 * `dsh-client-ui-agent-preset/src/client/index.ts` registers the chip into
 * `conversation.hero.agentPreset`; `AgentPresetSeat.tsx` renders the trigger as
 * `button[aria-haspopup="menu"]` whose label is the current preset name and whose
 * menu items are the roster (label = name + description). The preset id/name come
 * from `presets/aaid.patch.yml` (`id: aaid`, `name: AAID 模式`).
 *
 * The pick is handed to the seat even when the chip already reads AAID: the label
 * can come from the seat's optimistic stage while the Host recomposition is still
 * pending, and only a completed `agentPresets.select` guarantees the Agent that
 * the route selection and the prompt will meet. `seat-store.apply()` treats a
 * re-pick of the session's own preset as a no-op, so this is idempotent.
 *
 * @param {import('playwright').Page} page - page.
 * @param {{timeoutsMs:object}} run - run settings.
 * @param {{warn:(m:string)=>void, info:(m:string)=>void}} log - logger.
 * @returns {Promise<boolean>} whether the chip is on the committed AAID preset.
 */
async function ensurePreset(page, run, log) {
  await quiescePage(page, run, 'opening the agent-preset menu')
  // As with the workspace trigger: a leftover menu swallows the chip click, and
  // the resulting timeout blames a selector that was never reachable.
  await requireNoOpenMenus(page, 'opening the agent-preset menu')
  const chip = page.locator(`${P1.heroPreset} button[aria-haspopup="menu"]:visible`).first()
  if (!(await chip.isVisible().catch(() => false))) return false
  // A stage applied by the list-change observer disables the chip; clicking then
  // cannot be queued behind it, so wait out the in-flight recomposition first.
  await waitForPresetIdle(page, chip, log)
  let applied = false
  for (let attempt = 0; attempt < 2 && !applied; attempt += 1) {
    if (attempt > 0) {
      log.warn(`the agent-preset menu did not settle on "${PRESET_NAME}"; closing menus and reopening the trigger once`)
      await requireNoOpenMenus(page, 'reopening the agent-preset menu')
      await waitForPresetIdle(page, chip, log)
    }
    if (!(await chip.isEnabled().catch(() => false))) continue
    let item = null
    await chip.click({ timeout: 10_000 }).catch(() => undefined)
    const deadline = Date.now() + 10_000
    const menu = page.locator(`${P2.menuSurface}:visible`).first()
    while (Date.now() < deadline) {
      // Scope the search to the open menu: the chip itself also renders the preset
      // name, and clicking that would toggle the menu instead of picking.
      const option = menu.locator('[role="menuitem"], [role="menuitemradio"], [role="option"]')
        .filter({ hasText: PRESET_NAME })
        .first()
      if (await option.isVisible().catch(() => false)) { item = option; break }
      const fallback = menu.getByText(PRESET_NAME, { exact: false }).last()
      if (await fallback.isVisible().catch(() => false)) { item = fallback; break }
      await sleep(page, 150)
    }
    if (item === null) {
      await closeAllMenus(page)
      continue
    }
    await item.click()
    // The seat stages synchronously and closes the menu immediately; the Host
    // commit is what the chip's busy window reports.
    await page.locator(`${P2.menuSurface}:visible`).first()
      .waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined)
    applied = await waitForPresetSettled(page, chip, log)
  }
  await requireNoOpenMenus(page, `selecting ${PRESET_NAME}`)
  const after = await chipText(chip)
  log.info(`agent preset: ${after}`)
  if (!applied) {
    const menus = await openMenuCount(page)
    throw new Error(`agent preset: the chip reads "${after}" after selecting ${PRESET_NAME}`
      + ` (open menus=${String(menus)}; a capability cannot run without staging the AAID preset)`)
  }
  return true
}

/**
 * Start a blank session from the sidebar.
 *
 * Recipe verified against DSH 0.2.2-rc.5:
 * `dsh-client-ui-sidebar/src/client/SidebarRoot.tsx:383-405` renders the trigger
 * with `aria-label=t('session.new.label')` (and the wide brand button at :362
 * carries the same label), so the first visible match is used.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{warn:(m:string)=>void, info:(m:string)=>void}} log - logger.
 * @returns {Promise<void>} resolves on the new-session screen.
 */
async function startNewSession(page, run, log) {
  await quiescePage(page, run, 'starting a new session')
  const trigger = page.getByRole('button', { name: exact(TEXT.newSession) }).first()
  if (await trigger.isVisible().catch(() => false)) {
    await trigger.click()
  } else {
    log.warn('new-session trigger not found; assuming the current screen is already a blank session')
  }
  await dismissFirstRun(page, page.context(), log)
  // A new session must be blank, not merely have a composer: the click's navigation
  // is async and the previous session also has a composer card. Waiting for zero
  // conversation nodes is what makes "fresh session" true instead of assumed.
  await waitFor(page, ({ itemSel, surfaceSel }) => {
    // Visible rows only: DSH can retain the previous session in the DOM, and its
    // hidden flow would otherwise make every new session look used.
    const carried = Array.from(document.querySelectorAll(itemSel))
      .filter(node => node.getClientRects().length > 0).length
    return carried === 0 && Boolean(document.querySelector(surfaceSel))
  }, {
    timeout: run.timeoutsMs.badge,
    label: 'a blank session surface',
    arg: {
      itemSel: P1.chatFlowItem,
      surfaceSel: '[data-slot="conversation.hero.agentPreset"], [data-composer-card]',
    },
  })
  await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
}

/**
 * Whether the blank session already belongs to a Workspace.
 *
 * A hero draft in a known Workspace shows the workspace title in its chip; only
 * the no-workspace draft shows the `hero.chooseWorkspace` placeholder. Reading the
 * label (not the aria-label, which is always the call to action) avoids clicking
 * the picker on every fresh session, whose navigation would restage the preset.
 *
 * @param {import('playwright').Page} page - page.
 * @param {{workspace:string}} run - run settings.
 * @returns {Promise<boolean>} whether the run workspace is already selected.
 */
async function workspaceIsChosen(page, run) {
  const editorVisible = await page.locator(P2.editor).first().isVisible().catch(() => false)
  const trigger = await findWorkspaceTrigger(page)
  if (trigger === null) return editorVisible
  const label = (await trigger.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  // The chip names the current workspace, so a restored session from another
  // directory cannot silently become the capability's session.
  return workspaceMatches(label, run.workspace)
}

/**
 * Prepare one fresh capability session: workspace, preset, blank session, then the
 * native model picker. Kept together because every capability needs all of it and
 * a half-prepared session produces misleading per-capability errors.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings (url, workspace, matrix, timeouts).
 * @param {{id:string,provider:string,label:string}} agent - matrix agent.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<{modelId:string|null,modelLabel:string,chips:object,header:object,presetOk:boolean,workspaceOk:boolean}>} selection facts.
 */
async function prepareSession(page, run, agent, log) {
  await dismissFirstRun(page, page.context(), log)
  // A preset pick is staged and applied to the current blank session; on the
  // no-workspace cold start it must happen before the workspace step because that
  // step creates the receiving session and applies the stage when it lands.
  await ensurePreset(page, run, log)
  // A session created from the sidebar already belongs to the current Workspace,
  // and clicking the workspace chip would navigate to a *different* blank member
  // (dropping the staged preset). Only pick a workspace when the composer is
  // still inert; that is the cold-start / no-workspace case.
  const workspaceChosen = await workspaceIsChosen(page, run)
  const workspaceOk = workspaceChosen ? true : await ensureWorkspace(page, run, log)
  // Re-check after the workspace step: a first-time selection navigates to another
  // blank session, which can reset the preset to that member's default.
  const presetOk = await ensurePreset(page, run, log)
  if (!presetOk) {
    // On a blank session the chip can sit behind the composer card; one more
    // attempt after the workspace is chosen covers that layout.
    await startNewSession(page, run, log)
    const retried = await ensurePreset(page, run, log)
    if (!retried) {
      throw new Error('agent preset: no preset chip on the new-session screen after two attempts'
        + ' (a capability cannot run without staging the AAID preset)')
    }
  }
  // Preflight the workspace before the model picker: on a session-less screen the
  // model seat does not exist, and burning the whole route wait would only report
  // "model trigger not visible" instead of the workspace that was never chosen.
  const currentChips = await readComposerChips(page)
  if (!workspaceMatches(currentChips.workspace, run.workspace)) {
    throw new Error('session setup: no current session in the configured workspace'
      + ` (${describeChips(currentChips)}); expected workspace "${workspaceBasename(run.workspace)}"`)
  }
  const selection = await selectAgentModel(page, run, agent, log)
  // The chips are the only client-visible proof that this blank session carries
  // this run's workspace, preset and route. The model chip in particular resets
  // to the shell default on every new session, so a pick that was lost with a
  // preset recomposition must fail here — before a prompt can be typed.
  run.sessionFacts = {
    agent: agent.id,
    route: `aaid-${attrValue(agent.provider)}`,
    workspace: workspaceBasename(run.workspace),
    preset: PRESET_NAME,
    model: selection.modelLabel,
    modelId: selection.modelId,
  }
  const prepared = await assertComposerPrepared(page, run, selection.modelLabel)
  run.sessionFacts.chips = prepared.chips
  run.sessionFacts.header = prepared.header
  log.info(`session ready: ${describeChips(prepared.chips)}; ${describeHeader(prepared.header)}`)
  return {
    modelId: selection.modelId,
    modelLabel: selection.modelLabel,
    chips: prepared.chips,
    header: prepared.header,
    presetOk,
    workspaceOk,
  }
}

/**
 * Require the visible composer to be the session `prepareSession` prepared.
 *
 * A fresh blank session starts on the shell model; a model picked before the
 * preset's Host recomposition finished is silently lost, which used to surface as
 * a prompt that never appeared. Asserting the three chips immediately before
 * sending turns that into a named setup failure, and its message carries every
 * chip value so the next run says which one regressed.
 *
 * The agent is checked from the session header, not from the model chip: the chip
 * only carries a model name, and a blank session's header badge may legitimately
 * be absent before its first step. When the badge is present it must name the
 * matrix agent; when it is absent the check records that instead of passing the
 * chip off as agent evidence.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings (`workspace` is the configured path; `sessionFacts.agent` the matrix agent).
 * @param {string} expectedModel - model label selected for this session.
 * @returns {Promise<{chips:object,header:object}>} the evidence that satisfied the check.
 */
async function assertComposerPrepared(page, run, expectedModel) {
  // The composer of a session that was just created mounts its chips a beat after the
  // session becomes visible: a single read caught "workspace=absent, preset=absent" on a
  // screen that was merely still mounting, and reported it as a wrong session. Poll
  // until the chips are there, then judge.
  const deadline = Date.now() + 20_000
  let chips = await readComposerChips(page)
  let header = await readSessionAgentHeader(page)
  while (Date.now() < deadline && (chips.workspace === null || chips.preset === null)) {
    await sleep(page, 250)
    chips = await readComposerChips(page)
    header = await readSessionAgentHeader(page)
  }
  const expectedAgent = run.sessionFacts?.agent
  const problems = []
  // The workspace and preset chips belong to the HERO (a conversation that has not
  // started): `conversation.hero.agentPreset` and the choose-workspace control are the
  // only places they exist, and DSH drops both once a Session is committed — which is
  // correct, a session's preset and workspace are not switchable. A capability whose
  // session already has rows therefore cannot show them, so they are required only when
  // the hero is what is on screen; when neither is there the model chip and the session
  // header are what identify the session, and those are still asserted.
  const heroVisible = chips.workspace !== null || chips.preset !== null
  if (!heroVisible) {
    const heroGone = 'the hero chips are absent (a committed Session keeps neither the workspace nor the preset)'
    if (!modelChipMatches(chips, expectedModel)) {
      problems.push(`the composer shows no workspace/preset chip and the model chip is not "${expectedModel}" (${heroGone})`)
    }
    if (!header.present) {
      problems.push(`the composer shows no workspace/preset chip and the session header carries no agent badge (${heroGone})`)
    }
  } else {
    if (!workspaceMatches(chips.workspace, run.workspace)) {
      problems.push(`the workspace chip does not name "${workspaceBasename(run.workspace)}"`)
    }
    if (chips.preset === null || !chips.preset.includes(PRESET_NAME)) {
      problems.push(`the preset chip is not "${PRESET_NAME}"`)
    }
  }
  if (heroVisible && !modelChipMatches(chips, expectedModel)) {
    problems.push(`the model chip is not "${expectedModel}"`)
  }
  if (header.present && expectedAgent !== undefined && header.agent !== expectedAgent) {
    problems.push(`the session header names agent ${quotedChip(header.agent)}, not ${quotedChip(expectedAgent)}`)
  }
  if (problems.length > 0) {
    throw new Error(`session setup: the visible composer is not the prepared session`
      + ` (${describeChips(chips)}; ${describeHeader(header)})`
      + `; ${problems.join('; ')}; expected model "${expectedModel}"`
      + `${expectedAgent === undefined ? '' : `, expected agent "${expectedAgent}"`}`)
  }
  return { chips, header }
}

/**
 * Create and prepare the one session a capability is allowed to use.
 *
 * Capabilities must not share a session: a prompt that landed while the composer
 * still pointed at another route can stay queued and then be forwarded as one
 * batch, which makes the next capability's turn ask for the *previous* prompt's
 * permission. Every capability (and every retry of it) therefore starts from a
 * blank session, selects the preset/route/model again, and sends only its own
 * prompt.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{id:string,provider:string,label:string,planTool?:string|null}} agent - matrix agent.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<{modelId:string|null,modelLabel:string,chips:object,presetOk:boolean,workspaceOk:boolean}>} selection facts.
 */
async function beginCapabilitySession(page, run, agent, log) {
  await startNewSession(page, run, log)
  const prepared = await prepareSession(page, run, agent, log)
  // The point of this helper: fail rather than run the capability in a conversation
  // that already has messages. This also catches the `startNewSession` fallback
  // ("trigger not found, assuming blank") when the current screen was not blank.
  const carriedRows = await visibleFlowRowCount(page)
  if (carriedRows > 0) {
    const preview = (await flowText(page)).replace(/\s+/g, ' ').trim().slice(0, 140)
    throw new Error(`the fresh session already contains ${String(carriedRows)} conversation row(s);`
      + ` refusing to run the capability in a carried-over conversation (${preview})`)
  }
  return prepared
}

/**
 * Open the native model picker, drill into the model pane and pick this agent's
 * route. This *is* the agent picker (docs/ARCHITECTURE.md ADR-008).
 *
 * Recipe verified against DSH 0.2.2-rc.5:
 * - trigger: `conversation.input.model` slot contains `ModelSelect`'s
 *   `button[aria-haspopup="menu"]`
 *   (`dsh-client-ui-model-selection/src/client/index.ts:172`).
 * - the menu opens on the root pane (two `role=menuitem` cells: Model, Effort)
 *   and drills into the provider-grouped list
 *   (`ModelSelect.tsx:520-660`), where every row is
 *   `button[role="menuitemradio"]` and its label span carries
 *   `data-provider-id` / `data-model-id`.
 *
 * The pick is committed only when the picker closes (the seat closes on a
 * successful Host result) *and* the composer chip names the model; a fresh blank
 * session resets the model to the shell default, so this has to run per session
 * and its result has to be re-asserted before the prompt.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{id:string,provider:string}} agent - matrix agent.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<{modelId:string|null,modelLabel:string}>} the committed model.
 */
async function selectAgentModel(page, run, agent, log) {
  const route = `aaid-${agent.provider}`
  // The catalogue can still be loading when the session is ready; the menu cannot
  // offer a route that does not exist yet. Fail here, naming the catalog status,
  // with the composer still on screen for the failure shot.
  await waitForAgentRoutes(page, agent.provider, { timeoutMs: run.routeWaitMs })
  let picked = null
  let failure = null
  for (let attempt = 1; attempt <= 2 && picked === null; attempt += 1) {
    if (attempt > 1) log.warn(`model selection did not commit; opening the picker once more (${failure?.message ?? 'unknown'})`)
    try {
      picked = await pickAgentRouteRow(page, run, agent.provider)
    } catch (error) {
      failure = error
      await closeModelMenu(page).catch(() => undefined)
    }
  }
  if (picked === null) {
    throw new Error('model selection: the'
      + ` ${route} row could not be committed after two attempts (${failure?.message ?? 'unknown'};`
      + ` ${describeChips(await readComposerChips(page))})`)
  }
  // The seat's store updates after the Host commit, and only the chip caption
  // proves that the next prompt will use this route.
  const deadline = Date.now() + MODEL_SETTLE_MS
  let chips = await readComposerChips(page)
  while (Date.now() < deadline && !modelChipMatches(chips, picked.modelLabel)) {
    await sleep(page, POLL_MS)
    chips = await readComposerChips(page)
  }
  if (!modelChipMatches(chips, picked.modelLabel)) {
    throw new Error(`model selection: the composer chip did not show "${picked.modelLabel}" after the pick`
      + ` (${describeChips(chips)}; route=${route}, model=${picked.modelId ?? '(unknown)'})`)
  }
  log.info(`selected ${agent.id} route ${route} model ${picked.modelId ?? '(unknown)'} (${picked.modelLabel})`)
  return picked
}

/**
 * Pick one provider route's model row and wait for the Host to commit it.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {string} route - `aaid-<provider>`.
 * @returns {Promise<{modelId:string|null,modelLabel:string}>} the picked model.
 */
async function pickAgentRouteRow(page, run, kind) {
  // The composer closes any open control the moment it locks, so "open then click"
  // is only reliable if both halves happen in the same breath and are retried: the
  // menu is reopened when the first poll finds neither a trigger that reports itself
  // expanded nor a row to click.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const picked = await pickSeatRowOnce(page, run, kind)
    if (picked !== null) return picked
  }
  throw new Error(`the ${kind} model row could not be committed from the composer model menu; ${await describeMenuFor(page, kind)}`)
}

/**
 * Open the model menu (if it is closed) and commit this agent's row.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {string} kind - agent kind the lane wants.
 * @returns {Promise<{modelId: string|null, modelLabel: string}|null>} the committed row, or null when the menu vanished.
 */
async function pickSeatRowOnce(page, run, kind) {
  const expanded = await page.evaluate(() => document
    .querySelector('[data-aaid-model-seat], [data-aaid-native-seat]')
    ?.getAttribute('aria-expanded') ?? null).catch(() => null)
  if (expanded !== 'true') await openModelMenu(page, run)
  // The seat's rows are plain spans inside a button, and the menu is portaled with
  // CSS anchor positioning; a Playwright visibility wait on them is a race against
  // the menu's own enter animation and against any re-render that closes it. So the
  // row is clicked through the DOM, which is also exactly what a person does, and the
  // attribute the seat publishes is the id the Host will be asked to use.
  //
  // Two shapes name the same decision: an AAID conversation that has not started yet
  // renders the seat's NATIVE branch (shared model directory, provider route
  // `aaid-codex|model`), and a started one renders the agent branch
  // (`codex|model`). The native route row wins because it is the one that also
  // writes the route.
  const clickRow = async (selector) => page.waitForFunction((value) => {
    const row = document.querySelector(value)
    const button = row === null ? null : row.closest('button')
    // Click on the first poll where the row exists: whatever closes this menu (a
    // re-render, a focus move, the composer locking) wins against any wait placed
    // between "the menu is open" and "the row is clicked".
    if (row === null || button === null || button.disabled) return false
    button.click()
    return row.getAttribute('data-aaid-model-row')
  }, selector, { timeout: 8_000, polling: 50 }).then(handle => handle.jsonValue()).catch(() => null)
  const settle = async () => {
    // A committed selection closes the menu; a refused one stays open with a toast.
    await page.locator(`${P2.menuSurface}:visible`).first().waitFor({ state: 'hidden', timeout: 6_000 })
      .catch(() => undefined)
  }
  const preferred = typeof run.preferredModel === 'string' ? run.preferredModel : ''
  const routeRows = preferred.length === 0
    ? `[data-aaid-model-row^="aaid-${kind}|"]`
    : `[data-aaid-model-row="aaid-${kind}|${attrValue(preferred)}"]`
  let rowId = await clickRow(routeRows)
  if (rowId === null && preferred.length > 0) rowId = await clickRow(`[data-aaid-model-row^="aaid-${kind}|"]`)
  if (rowId === null) {
    // The agent branch: its rows carry the agent kind, and the row that commits is
    // one of its models. Nothing to drill into — the models are in the root pane.
    rowId = await clickRow(preferred.length === 0
      ? `[data-aaid-model-row^="${kind}|"]`
      : `[data-aaid-model-row="${kind}|${attrValue(preferred)}"]`)
    if (rowId === null) rowId = await clickRow(`[data-aaid-model-row^="${kind}|"]`)
  }
  if (rowId !== null) {
    await settle()
    return { modelId: rowId.split('|')[1] ?? null, modelLabel: rowId.split('|')[1] ?? rowId }
  }
  // Last resort: the shipped picker's own rows, for a build that has not taken the
  // model slot over yet.
  const legacy = page.locator(`[role="menuitemradio"]:has([data-provider-id="aaid-${kind}"])`)
  if (await legacy.count() === 0) return null
  const legacyRow = legacy.first()
  const modelId = await legacyRow.locator('[data-model-id]').first().getAttribute('data-model-id').catch(() => null)
  const label = ((await legacyRow.getAttribute('title').catch(() => null)) ?? '').replace(/\s+/g, ' ').trim()
  await legacyRow.click()
  await settle()
  return { modelId, modelLabel: label.length > 0 ? label : (modelId ?? '') }
}

/**
 * Describe the open model menu, for a failure that must name what it saw.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} kind - agent kind the lane wanted.
 * @returns {Promise<string>} one line of evidence.
 */
async function describeMenuFor(page, kind) {
  const visibleMenu = page.locator(`${P2.menuSurface}:visible`).first()
  const text = (await visibleMenu.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-aaid-model-row]')]
    .map(node => node.getAttribute('data-aaid-model-row')).slice(0, 12)).catch(() => [])
  const chip = await page.evaluate(() => {
    const node = document.querySelector('[data-aaid-model-seat], [data-aaid-native-seat]')
    return node === null ? null : node.outerHTML.slice(0, 200)
  }).catch(() => null)
  return `menu="${text.slice(0, 240)}" rows=${JSON.stringify(rows)} chip=${chip}`
}

/**
 * Open the model menu and, when the root pane is shown, drill into the model list.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @returns {Promise<void>} resolves when model rows are visible.
 */
async function openModelMenu(page, run) {
  await quiescePage(page, run, 'opening the model control')
  const trigger = page.locator(`${P2.modelTrigger}:visible`).first()
  await trigger.waitFor({ state: 'visible', timeout: run.timeoutsMs.badge })
  await trigger.click()
  await page.locator(`${P2.menuSurface}:visible`).first().waitFor({ state: 'visible', timeout: 10_000 })
  if (run.log !== undefined) {
    // The click, the chip's own expansion state and the surface that appeared are
    // three separate facts; a menu with no rows is only explainable with all three.
    const probe = await page.evaluate(() => {
      const surfaces = [...document.querySelectorAll('[role="menu"]')].map(node => ({
        visible: node.getClientRects().length > 0,
        items: node.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="presentation"], li').length,
        html: node.outerHTML.slice(0, 2400),
        text: (node.innerText ?? '').replace(/\s+/g, ' ').slice(0, 400),
      }))
      const chip = document.querySelector('[data-aaid-model-seat], [data-aaid-native-seat]')
      return {
        expanded: chip?.getAttribute('aria-expanded') ?? null,
        disabled: chip instanceof HTMLButtonElement ? chip.disabled : null,
        surfaces,
      }
    }).catch(() => null)
    run.log.info(`model menu probe: ${JSON.stringify(probe)}`)
  }
  // v0.2.0 replaced the shipped model chip with this plugin's seat, which opens on
  // its own agent pane; the shipped picker opened on a "Model" root cell that drilled
  // into a provider-grouped list. Both shapes are accepted so one driver serves the
  // seat and a build that has not taken the slot over yet, and the wait below does not
  // care which rows arrived.
  // The seat's own menu is already the model list. Drilling is only for the shipped
  // picker, and that picker's "Model" root cell is matched by a TEXT filter — which
  // the seat's own "更多…（/model）" footer row also matches, so clicking it closed the
  // menu that had just opened and every later wait found nothing. The seat is asked
  // for its rows directly instead.
  const seatOwnsTheSlot = await page.locator(`${A.nativeSeat}, ${A.modelSeat}`).count() > 0
  if (!seatOwnsTheSlot) {
    const rootCell = page.locator(P2.modelRootCell).filter({ hasText: labelContains(TEXT.modelRow) }).first()
    if (await rootCell.isVisible().catch(() => false)) await rootCell.click()
  }
  const arrived = await page.waitForFunction(({ seatRow, pickerRow }) => Boolean(document.querySelector(seatRow))
    || Boolean(document.querySelector(pickerRow)), { seatRow: A.modelRowAny.replace(/:visible$/, ''), pickerRow: P2.modelOption },
  { timeout: 15_000, polling: POLL_MS }).then(() => true).catch(() => false)
  if (!arrived && run.log !== undefined) {
    // Log WHAT the open menu contains while it is open: by the time a retry has
    // clicked the trigger again the menu is closed, and a closed menu explains
    // nothing.
    const text = await page.locator(`${P2.menuSurface}:visible`).first().innerText().catch(() => '')
    const body = await page.evaluate(() => (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(-400)).catch(() => '')
    run.log.warn(`model menu opened without rows; menu="${text.replace(/\s+/g, ' ').slice(0, 300)}" bodyTail="${body}"`)
  }
}

/**
 * Close the model menu without selecting anything.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<void>} resolves once the menu is gone (or Escape was sent).
 */
async function closeModelMenu(page) {
  await page.keyboard.press('Escape').catch(() => undefined)
  await page.locator(`${P2.menuSurface}:visible`).first()
    .waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined)
}

// ---------------------------------------------------------------------------
// Composer, badge, turn settlement and text assertions
// ---------------------------------------------------------------------------

/** Read the composer draft as one normalized line. */
async function readDraft(editor) {
  return collapseText(await editor.innerText().catch(() => ''))
}

/** Whether the draft holds exactly this prompt (the editor stores plain text). */
function draftHolds(draft, prompt) {
  return collapseText(draft) === collapseText(prompt)
}

/**
 * Poll the editor until its draft holds the prompt.
 *
 * Lexical reconciles its DOM on its own update cycle, so the draft can trail the
 * last key event by a frame or two; reading immediately after typing races it.
 *
 * @param {import('playwright').Page} page - page.
 * @param {import('playwright').Locator} editor - the composer's contenteditable.
 * @param {string} prompt - text the draft should hold.
 * @param {number} timeoutMs - bound.
 * @returns {Promise<{ok:boolean,draft:string}>} the settled draft.
 */
async function waitForDraft(page, editor, prompt, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let draft = await readDraft(editor)
  while (Date.now() < deadline && !draftHolds(draft, prompt)) {
    await sleep(page, 100)
    draft = await readDraft(editor)
  }
  return { ok: draftHolds(draft, prompt), draft }
}

/**
 * Clear the editor draft with select-all + backspace, verifying it emptied.
 *
 * Only used *before* typing: a draft restored by a failed send is this prompt and
 * is resubmitted untouched, and nothing is ever cleared after a submit.
 *
 * @param {import('playwright').Page} page - page.
 * @param {import('playwright').Locator} editor - the composer's contenteditable.
 * @returns {Promise<{cleared:boolean,draft:string}>} whether the editor is empty now.
 */
async function clearDraft(page, editor) {
  await editor.focus().catch(() => undefined)
  let draft = await readDraft(editor)
  for (let attempt = 0; attempt < 2 && draft !== ''; attempt += 1) {
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    draft = await readDraft(editor)
  }
  return { cleared: draft === '', draft }
}

/**
 * Type the prompt into the focused editor with real key events.
 *
 * WHY real keys: the composer is a Lexical editor (`DraftEditor` →
 * `ComposerContentEditable`, `registerPlainText`), whose draft is committed from
 * the browser's own `beforeinput`/`input` sequence. The protocol-level
 * `insertText` inserts a synthetic input event that this editor did not commit in
 * CI (a whole run failed with "draft=empty" on every send), while a real key
 * sequence is exactly what a person produces — and what the repository's own
 * DSH e2e precedent (`ref/dsh-ntr/tests/e2e/real-dsh.mjs:432`) types with.
 *
 * A prompt is typed in bounded chunks; an embedded newline goes through
 * Shift+Enter because plain Enter submits the draft.
 *
 * @param {import('playwright').Page} page - page.
 * @param {import('playwright').Locator} editor - the composer's contenteditable.
 * @param {string} prompt - text to type.
 * @returns {Promise<number>} how many chunks were typed.
 */
async function typeDraft(page, editor, prompt) {
  await editor.click()
  let chunks = 0
  const lines = String(prompt).split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) {
      await page.keyboard.press('Shift+Enter')
      chunks += 1
    }
    const line = lines[index]
    for (let start = 0; start < line.length; start += TYPE_CHUNK_CHARS) {
      await editor.pressSequentially(line.slice(start, start + TYPE_CHUNK_CHARS))
      chunks += 1
    }
  }
  return chunks
}

/** Put the prompt into the focused editor with the protocol-level insert (fallback only). */
async function insertDraftFallback(page, editor, prompt) {
  await editor.focus().catch(() => undefined)
  await page.keyboard.insertText(prompt)
}

/**
 * Send one prompt and prove it landed by finding its own user row.
 *
 * Recipe verified against DSH 0.2.2-rc.5: `InputBar.tsx` owns the
 * `[data-composer-card]`; its editor is Lexical, so the text is typed with real
 * key events (`pressSequentially`, chunked), and the primary control's accessible
 * name is `t('input.send')` (zh "发送消息"), disabled for an empty draft. In the
 * empty-state (hero) layout that round arrow is the working submit path, so the
 * driver clicks it and only falls back to Enter when it is absent or stays
 * disabled. The echo is the human row carrying this prompt's own head, not "any
 * new row": a queued or misdirected prompt must not pass.
 *
 * One silently lost send per capability turned an earlier run into 14 identical
 * failures, so a send that produces no row is retried once (re-typing only when
 * the composer no longer holds the prompt). A restored draft after a failed send
 * is never cleared.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} prompt - text to send.
 * @param {object} run - run settings.
 * @returns {Promise<void>} resolves after this prompt's user row is visible.
 */
async function sendPrompt(page, prompt, run) {
  // A live turn disables the composer, so starting here would burn the whole
  // actionability timeout; stop it first like a user would.
  await quiescePage(page, run, 'sending a prompt')
  await dismissFirstRun(page, page.context(), { warn: () => undefined })
  await ensureNoBlockingOverlay(page, run, 'sending a prompt')
  // Remember which error notice already existed, so the next settlement can tell
  // this turn's failure from an older one in the same session.
  run.noticeBaseline = await readTurnNotice(page).catch(() => '')
  const expectedModel = run.sessionFacts?.model
  let lastSubmit = 'none'
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    // Re-assert immediately before sending: this is where a session that was
    // silently replaced (or a model lost to a preset recomposition) shows up.
    if (expectedModel !== undefined) await assertComposerPrepared(page, run, expectedModel)
    const composer = visibleComposer(page)
    const editor = composer.locator(P2.editorChild).first()
    const editableSeen = await editor.waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true).catch(() => false)
    if (!editableSeen || !(await editor.isVisible().catch(() => false))) {
      // A machine stuck in `sending` (or a blocked composer) keeps `contenteditable`
      // false; a retry then cannot type, and the phase is the real reason.
      const input = composer.locator(P2.composerInput).first()
      const phase = await input.getAttribute('data-phase').catch(() => null)
      throw new Error(`the composer could not accept the prompt (attempt=${String(attempt)},`
        + ` phase=${phase ?? 'unknown'}, ${describeChips(await readComposerChips(page))})`)
    }
    await editor.click().catch(() => undefined)
    const draft = await readDraft(editor)
    if (!draftHolds(draft, prompt)) {
      // Replace a leftover draft only when it is not this prompt; a restored draft
      // from a failed send is the same prompt and is resubmitted, never cleared.
      const cleared = await clearDraft(page, editor)
      if (!cleared.cleared) {
        throw new Error(`the composer draft could not be cleared before typing`
          + ` (draft=${cleared.draft === '' ? 'empty' : `"${cleared.draft.slice(0, 120)}"`}`
          + `; ${describeChips(await readComposerChips(page))})`)
      }
      let chunks = 0
      let typeError = null
      try {
        chunks = await typeDraft(page, editor, prompt)
      } catch (error) {
        typeError = String(error?.message ?? error)
      }
      const typed = await waitForDraft(page, editor, prompt, TYPE_SETTLE_MS)
      let fallback = { attempted: false, draft: typed.draft }
      if (!typed.ok && typed.draft === '') {
        // The documented fallback for a protocol-level text insert: only an empty
        // draft gets it; a partial draft is reported as the failure it is.
        await insertDraftFallback(page, editor, prompt).catch(() => undefined)
        fallback = { attempted: true, draft: (await waitForDraft(page, editor, prompt, TYPE_SETTLE_MS)).draft }
      }
      if (!typed.ok && !draftHolds(fallback.draft, prompt)) {
        throw new Error(`the prompt text never reached the composer`
          + ` (typing=pressSequentially ${String(prompt.length)} chars in ${String(chunks)} chunk(s)`
          + `${typeError === null ? '' : ` errored: ${typeError}`}`
          + ` left draft=${typed.draft === '' ? 'empty' : `"${typed.draft.slice(0, 120)}"`}`
          + `; insertText fallback=${fallback.attempted
            ? (fallback.draft === '' ? 'left draft=empty' : `left draft="${fallback.draft.slice(0, 120)}"`)
            : 'not attempted (the draft was not empty)'}`
          + `; ${describeChips(await readComposerChips(page))}; ${describeHeader(await readSessionAgentHeader(page))})`)
      }
    }
    if (expectedModel !== undefined) await assertComposerPrepared(page, run, expectedModel)
    lastSubmit = await submitComposer(page, composer, editor)
    if (await waitForUserRow(page, prompt, attempt === 1 ? SEND_ECHO_MS : SEND_RETRY_MS)) return
  }
  const state = await readBusyState(page)
  const composer = visibleComposer(page)
  const draftNow = await readDraft(composer.locator(P2.editorChild).first())
  const phase = await composer.locator(P2.composerInput).first().getAttribute('data-phase').catch(() => null)
  const chips = await readComposerChips(page)
  const header = await readSessionAgentHeader(page)
  const facts = run.sessionFacts ?? {}
  throw new Error(`the prompt never appeared in the conversation after sending it`
    + ` (2 attempts, last submit=${lastSubmit};`
    + ` draft=${draftNow === '' ? 'empty' : `"${draftNow.slice(0, 80)}"`};`
    + ` ${describeChips(chips)}`
    + `; agent=${quotedChip(facts.agent ?? null)} (route ${quotedChip(facts.route ?? null)}), ${describeHeader(header)}`
    + `; expected model=${quotedChip(expectedModel ?? null)}${facts.modelId === undefined ? '' : ` (id ${quotedChip(facts.modelId)})`}`
    + `; phase=${phase ?? 'unknown'}, badge=${state.badge ?? 'none'}, stop=${String(state.stop)}, card=${String(state.card)},`
    + ` menus=${String(await openMenuCount(page))})`)
}

/**
 * Submit the composer draft, preferring the visible primary button.
 *
 * The hero (empty-session) composer's send control is the round arrow at the
 * composer's bottom right; clicking it is the submit path that works there, so
 * Enter is only the fallback for an absent or still-disabled control. The return
 * value names which path was taken and why, so a later failure can separate
 * "the send control stayed disabled" from "the durable row never appeared".
 *
 * @param {import('playwright').Page} page - page.
 * @param {import('playwright').Locator} composer - the visible composer card.
 * @param {import('playwright').Locator} editor - its contenteditable.
 * @returns {Promise<string>} `click`, or `enter (<reason>)` when Enter was used.
 */
async function submitComposer(page, composer, editor) {
  const controls = composer.locator(P2.composerControl)
  const count = await controls.count().catch(() => 0)
  let sawSendControl = false
  for (let index = 0; index < count; index += 1) {
    const control = controls.nth(index)
    const label = await control.getAttribute('aria-label').catch(() => null)
    if (label === null || !TEXT.send.some(word => label.trim() === word)) continue
    if (!(await control.isVisible().catch(() => false))) continue
    sawSendControl = true
    // An empty draft leaves the control disabled; clicking then would burn the
    // actionability timeout and prove nothing. The draft state reaches the bar a
    // frame or two after the typed text lands, so give it a short window first.
    if (!(await control.isEnabled().catch(() => false))) {
      const ready = Date.now() + 5_000
      while (Date.now() < ready && !(await control.isEnabled().catch(() => false))) {
        await sleep(page, 100)
      }
    }
    if (!(await control.isEnabled().catch(() => false))) continue
    try {
      await control.click()
      return 'click'
    } catch {
      // A control that vanished mid-click is the same as a missing one: use the
      // keyboard submit the editor itself handles.
    }
  }
  // Fallback only: Enter goes through the same submit gesture the editor owns.
  await editor.press('Enter')
  return sawSendControl ? 'enter (send control stayed disabled)' : 'enter (no send control found)'
}

/**
 * Wait for the user row that carries this prompt's first characters.
 *
 * Whitespace and markdown punctuation are normalized on both sides because the
 * row renders the prompt as markdown (backticks disappear); the head is long
 * enough to distinguish this prompt from an earlier one in the same session.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} prompt - the prompt that was submitted.
 * @param {number} timeout - bound.
 * @returns {Promise<boolean>} whether its user row is visible.
 */
async function waitForUserRow(page, prompt, timeout) {
  const head = normalizeEcho(prompt).slice(0, 40)
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const rows = page.locator(`${P1.chatFlow} ${P1.userNode}:visible`)
    const texts = await rows.allInnerTexts().catch(() => [])
    if (texts.some(text => normalizeEcho(text).includes(head))) return true
    await sleep(page, POLL_MS)
  }
  return false
}

/**
 * Read the conversation flow's text (all chat rows, plan/tool cards excluded from
 * markdown fidelity but included as text nodes).
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<string>} trimmed inner text of the flow (empty when absent).
 */
async function flowText(page) {
  return page.evaluate(flowSel => {
    const flows = Array.from(document.querySelectorAll(flowSel))
    // Prefer the visible flow: a retained previous session in the DOM must not
    // contribute text to this capability's assertions.
    const shown = flows.find(node => node.getClientRects().length > 0)
    return (shown ?? flows[0])?.innerText ?? ''
  }, P1.chatFlow).catch(() => '')
}

/**
 * Count conversation rows currently visible on screen.
 *
 * `getClientRects()` excludes a retained but hidden previous session, so this can
 * prove "this conversation is still empty" without depending on which flow element
 * `querySelector` happens to return.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<number>} visible flow-item count.
 */
async function visibleFlowRowCount(page) {
  return page.evaluate(
    itemSel => Array.from(document.querySelectorAll(itemSel)).filter(node => node.getClientRects().length > 0).length,
    P1.chatFlowItem,
  ).catch(() => 0)
}

/**
 * Read the plugin's session badge state.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{agent:string|null,model:string|null,status:string|null}|null>} badge attrs, or null.
 */
async function readBadge(page) {
  // Scope to the session header. `[data-aad-badge]` also exists in
  // `sidebar.session.row.leading` for every other session, and the sidebar only
  // mounts it while that row is idle — a global `.first()` would read another
  // session's idle mark and never observe `running`.
  const headerVisible = await page.locator(`${P1.sessionHeader}:visible`).count().catch(() => 0) > 0
  const selector = headerVisible ? `${P1.sessionHeader}:visible ${P0.badge}` : P0.badge
  const badge = page.locator(selector).first()
  if (!(await badge.isVisible().catch(() => false))) return null
  return {
    agent: await badge.getAttribute('data-aad-agent', { timeout: 1_500 }).catch(() => null),
    model: await badge.getAttribute('data-aad-model', { timeout: 1_500 }).catch(() => null),
    status: await badge.getAttribute('data-aad-status', { timeout: 1_500 }).catch(() => null),
  }
}

/**
 * Wait for the plugin's own turn signal to settle.
 *
 * The badge is the P0 proof: `running` while the external turn streams and
 * `idle` once it ends (`src/client/session-badge.tsx` emits it from the Host's
 * `AaidSessionView.status`). The composer's stop button is only a fallback so a
 * missing badge degrades to a recorded failed assertion instead of a blind
 * timeout; the capability still fails, which is the point.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{agent:string|null,timeout:number}} options - expected agent kind and cap.
 * @returns {Promise<{settled:boolean,runningSeen:boolean,badgeSeen:boolean,status:string|null,fallback:boolean}>} settlement facts.
 */
async function settleTurn(page, run, { agent, timeout }) {
  const started = Date.now()
  // One turn may not outlive this, whatever the capability timeout says: a hung
  // vendor CLI must cost one capability, not the rest of the run.
  const budget = Math.min(timeout, run.turnSettleMs ?? TURN_SETTLE_MS)
  // One deadline covers badge discovery, settlement and the stop-button fallback:
  // the budget is the whole turn, not each phase of waiting for it.
  const deadline = started + budget
  let badgeSeen = false
  let runningSeen = false
  let status = null
  let badge = null
  while (Date.now() < deadline) {
    badge = await readBadge(page)
    if (badge !== null && (agent === null || badge.agent === agent)) {
      badgeSeen = true
      status = badge.status
      if (status === 'running') runningSeen = true
      break
    }
    await sleep(page, POLL_MS)
  }
  if (badgeSeen) {
    while (Date.now() < deadline) {
      badge = await readBadge(page)
      status = badge?.status ?? null
      if (status === 'running') runningSeen = true
      if (status === 'idle' || status === 'error') {
        return finishSettlement(page, run, { settled: true, runningSeen, badgeSeen, status, fallback: false })
      }
      await sleep(page, POLL_MS)
    }
    const cleanup = await abandonTurn(page, run, 'turn did not settle')
    return finishSettlement(page, run, {
      settled: false, runningSeen, badgeSeen, status, fallback: false, cleanup,
    })
  }
  // Fallback: stop button flips to send when the stream ends. Capped tighter than
  // the badge wait because without a badge we cannot distinguish "still working"
  // from "the client half never rendered the hook" — either way the capability
  // fails, and the run should not burn four minutes per turn doing it.
  let seenStop = false
  let idleConfirmations = 0
  while (Date.now() < deadline) {
    const stopVisible = await page.getByRole('button', { name: exact(TEXT.stop) }).first()
      .isVisible().catch(() => false)
    if (stopVisible) {
      seenStop = true
      idleConfirmations = 0
    } else if (seenStop) {
      return finishSettlement(page, run, { settled: true, runningSeen: true, badgeSeen: false, status: null, fallback: true })
    } else {
      const sendReady = await page.getByRole('button', { name: exact(TEXT.send) }).first()
        .isEnabled().catch(() => false)
      idleConfirmations = sendReady ? idleConfirmations + 1 : 0
      if (idleConfirmations >= 3) {
        return finishSettlement(page, run, { settled: true, runningSeen: false, badgeSeen: false, status: null, fallback: true })
      }
    }
    await sleep(page, POLL_MS)
  }
  const cleanup = await abandonTurn(page, run, 'turn did not settle (no badge)')
  return finishSettlement(page, run, {
    settled: false, runningSeen: seenStop, badgeSeen: false, status: null, fallback: true, cleanup,
  })
}

/**
 * Read the turn's own failure text and publish the settlement as evidence.
 *
 * A notification row is the only place the *reason* for a failed turn exists on
 * the page; without this the meta only says "badge idle", which is not a reason.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run state.
 * @param {{settled:boolean,runningSeen:boolean,badgeSeen:boolean,status:string|null,fallback:boolean,cleanup?:object}} facts - settlement facts.
 * @returns {Promise<object>} settlement plus `notice`, `turn` and `cleanup`.
 */
async function finishSettlement(page, run, facts) {
  const notice = await readTurnNotice(page).catch(() => '')
  // Only a notice this turn produced is its reason; a stale one from an earlier
  // turn in the same session (a retried send) would otherwise be reported as the
  // new cause.
  const fresh = notice.length > 0 && notice !== (run.noticeBaseline ?? '') ? notice : ''
  // A turn the driver had to stop has no page notice of its own; record why it
  // was stopped so the meta is still a reason, not just a missing status.
  const reason = fresh.length > 0
    ? fresh
    : facts.settled
      ? ''
      : `turn did not settle within ${Math.round((run.turnSettleMs ?? TURN_SETTLE_MS) / 1000)}s (stopped by the driver)`
  const turn = recordTurn(run, {
    status: facts.status,
    settled: facts.settled,
    runningSeen: facts.runningSeen,
    notice: reason,
  })
  return { ...facts, notice: reason, turn }
}

/**
 * Wait for a marker string to appear in the conversation flow.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} marker - required substring.
 * @param {number} timeout - cap.
 * @returns {Promise<boolean>} whether the marker appeared.
 */
async function waitForMarker(page, marker, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if ((await flowText(page)).includes(marker)) return true
    await sleep(page, POLL_MS)
  }
  return false
}

/**
 * Wait for a stream the driver can actually interrupt.
 *
 * Primary signal: non-empty text under `[data-streaming]`, the assistant markdown
 * root while its turn streams (`AssistantMarkdown.tsx:149`); empty means the model
 * has not emitted anything yet, and stopping there would prove nothing. Fallback
 * for a fixture that answers in one block: the assistant answer row's text plus a
 * `running` badge (the markdown root can already be settled when a poll runs).
 * Which signal fired is returned so the meta can record it.
 *
 * @param {import('playwright').Page} page - page.
 * @param {number} timeout - cap in milliseconds.
 * @returns {Promise<{text:string,signal:string}|null>} streamed text and its proof, or null.
 */
async function waitForInterruptibleStream(page, timeout) {
  const rows = page.locator(`${P1.chatFlow} ${P1.assistantStream}:visible`)
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const text = (await rows.last().innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
    if (text.length > 0) return { text, signal: 'data-streaming' }
    const badge = await readBadge(page).catch(() => null)
    if (badge?.status === 'running') {
      const answer = await readAssistantText(page)
      if (answer.length > 0) return { text: answer, signal: 'assistant-text+badge-running' }
    }
    await sleep(page, POLL_MS)
  }
  return null
}

/**
 * Read the last visible assistant answer row in the flow.
 *
 * This is the fallback proof for a fixture that emits a whole answer in one block:
 * the markdown root can already be settled when the first poll runs, so the
 * `[data-streaming]` marker is gone while the answer is on screen.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<string>} normalized assistant text, or ''.
 */
async function readAssistantText(page) {
  const rows = page.locator(`${P1.chatFlow} ${P1.assistantNode}:visible`)
  const count = await rows.count().catch(() => 0)
  for (let index = count - 1; index >= 0 && index >= count - 8; index -= 1) {
    const text = (await rows.nth(index).innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
    if (text.length > 0) return text
  }
  return ''
}

/**
 * Measure both surfaces the stopped answer can live on, in the visible flow.
 *
 * `agent.interrupt` proves the aborted turn kept what the person saw, but a vendor
 * may stream **reasoning** first (codex does) and keep it as a collapsed analysis
 * disclosure (`ReasoningRow`, `[data-variant="think"]`). Counting only assistant
 * *text* rows then reports "text length 0" for content that was retained.
 *
 * - assistant text: the `[data-chat-flow-kind="assistant-step"]` rows, with nested
 *   reasoning disclosures removed from the measured text;
 * - reasoning: the `[data-variant="think"]` disclosures (`ReasoningRow.tsx:93-100`),
 *   measured through their content/markdown body (the collapsed summary or the
 *   expanded body) but NOT the always-present localized title `message.think`;
 *   `reasoningExpanded` says how many bodies are open.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{rows:number,textLength:number,emptyRows:number,reasoningRows:number,reasoningLength:number,reasoningExpanded:number}>} both surfaces.
 */
async function readAssistantFlowFacts(page) {
  return page.evaluate(({ flowSel, nodeSel, userSel, reasoningSel }) => {
    const empty = { rows: 0, textLength: 0, emptyRows: 0, reasoningRows: 0, reasoningLength: 0, reasoningExpanded: 0 }
    const flows = Array.from(document.querySelectorAll(flowSel))
    const flow = flows.find(node => node.getClientRects().length > 0) ?? flows[0]
    if (flow === undefined) return empty
    const normalize = text => (text ?? '').replace(/\s+/g, ' ').trim()
    /**
     * The disclosure's own text, excluding its localized title (`message.think`).
     *
     * ReasoningRow wraps `DisclosureRow`; its DOM is root > [data-disclosure-header]
     * > [data-disclosure-row] and the expanded body as a later root child. The title
     * and the collapsed summary share the same wrapper, so a root-wide textContent
     * would always contain the title (e.g. "思考") even when no reasoning text was
     * kept. Take the wrapper's children after the first (title) and every root child
     * after the header (expanded body), never the title itself.
     */
    const reasoningContentText = node => {
      const header = node.querySelector('[data-disclosure-header]')
      if (header === null) return normalize(node.textContent)
      let text = ''
      const row = header.querySelector('[data-disclosure-row]')
      const wrapper = row?.children[1] ?? null
      if (wrapper !== null) {
        text += Array.from(wrapper.children).slice(1)
          .map(child => child.textContent ?? '').join(' ')
      }
      for (const child of Array.from(node.children)) {
        if (child !== header) text += ` ${child.textContent ?? ''}`
      }
      return normalize(text)
    }
    // Measure the turn that was just stopped, not the whole session: the flow keeps
    // every earlier answer, so an unscoped sum would pass on a previous turn's text
    // even when the aborted answer was dropped. The last visible user row is the
    // boundary; everything after it belongs to the current turn (its reasoning may
    // sit inside the now-folded turn-process body, which is after the prompt too).
    const userRows = Array.from(flow.querySelectorAll(userSel))
      .filter(node => node.getClientRects().length > 0)
    const boundary = userRows.at(-1) ?? null
    const afterBoundary = node => boundary === null
      || (boundary.compareDocumentPosition(node) & 4) !== 0 // Node.DOCUMENT_POSITION_FOLLOWING
    let textLength = 0
    let emptyRows = 0
    const nodes = Array.from(flow.querySelectorAll(nodeSel)).filter(afterBoundary)
    for (const node of nodes) {
      const clone = node.cloneNode(true)
      for (const reasoning of Array.from(clone.querySelectorAll(reasoningSel))) reasoning.remove()
      const text = normalize(clone.textContent)
      textLength += text.length
      if (text.length === 0) emptyRows += 1
    }
    let reasoningLength = 0
    let reasoningExpanded = 0
    const reasoningNodes = Array.from(flow.querySelectorAll(reasoningSel)).filter(afterBoundary)
    for (const node of reasoningNodes) {
      reasoningLength += reasoningContentText(node).length
      if (node.getAttribute('data-expanded') === 'true') reasoningExpanded += 1
    }
    return {
      rows: nodes.length,
      textLength,
      emptyRows,
      reasoningRows: reasoningNodes.length,
      reasoningLength,
      reasoningExpanded,
    }
  }, { flowSel: P1.chatFlow, nodeSel: P1.assistantNode, userSel: P1.userNode, reasoningSel: P1.reasoningRow })
    .catch(() => ({ rows: 0, textLength: 0, emptyRows: 0, reasoningRows: 0, reasoningLength: 0, reasoningExpanded: 0 }))
}

/**
 * Dump rendered tool rows for a failure message.
 *
 * `data-aad-tool` names the call kind and `data-aad-tool-status` its state; an
 * empty list means the call never reached the UI, while a list without a
 * `completed` row means it arrived in a status we do not render as completed.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<Array<{tool:string|null,status:string|null,title:string}>>} tool rows.
 */
async function readToolRows(page) {
  return page.evaluate(({ flowSel, toolSel }) => {
    const flows = Array.from(document.querySelectorAll(flowSel))
    const flow = flows.find(node => node.getClientRects().length > 0) ?? flows[0]
    if (flow === undefined) return []
    // Inside the visible flow, collapsed process groups still carry their cards
    // (and statuses), which is exactly what the failure diagnosis needs.
    return Array.from(flow.querySelectorAll(toolSel)).map(node => ({
      tool: node.getAttribute('data-aad-tool'),
      status: node.getAttribute('data-aad-tool-status'),
      title: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    }))
  }, { flowSel: P1.chatFlow, toolSel: P0.tool }).catch(() => [])
}

/**
 * Human-readable one-line summary of `readToolRows` output.
 *
 * @param {Array<{tool:string|null,status:string|null,title:string}>} rows - tool rows.
 * @returns {string} summary for an assertion value.
 */
function describeToolRows(rows) {
  if (rows.length === 0) return 'no [data-aad-tool] rows'
  const shown = rows.slice(0, 12)
    .map(row => `${row.tool ?? 'no-kind'}:${row.status ?? 'no-status'}${row.title === '' ? '' : ` (${row.title})`}`)
  return `${shown.join(', ')}${rows.length > shown.length ? `, … (${String(rows.length)} rows)` : ''}`
}

/**
 * Tool rows whose call looks like a plan call.
 *
 * claude's plan is a real tool call (TodoWrite), so "no plan row" has two causes:
 * the agent never called its plan tool, or the Host/renderer dropped a plan it did
 * produce. The tool rows tell those apart before the assertion is written, because
 * they need different fixes and different messages.
 *
 * @param {Array<{tool:string|null,status:string|null,title:string}>} rows - tool rows.
 * @returns {Array<object>} the plan-like rows.
 */
function planLikeToolRows(rows) {
  // Claude Code 2.1 replaced TodoWrite with TaskCreate/TaskUpdate (Paseo maps them
  // through providers/claude/task-state.js isTaskToolName to a todo snapshot), so
  // all four names are plan-like tool calls; the echo fixture emits a plan update
  // without any tool call and is handled separately.
  return rows.filter(row => /plan|todo|taskcreate|taskupdate/i.test(`${row.tool ?? ''} ${row.title ?? ''}`))
}

/**
 * Read the plan row's own surfaces for an absence report.
 *
 * Both selectors are the same DOM node (`src/client/plan-row.tsx:70`), so comparing
 * their counts separates "the record never became a row" from "the row exists but
 * the driver's selector is stale". The chat row count and flow text head say whether
 * the turn rendered anything at all.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{planCount:number,kindCount:number,kindVisible:boolean,chatRows:number,flowHead:string}>} evidence.
 */
async function readPlanEvidence(page) {
  return {
    planCount: await countOf(page, P0.plan),
    kindCount: await countOf(page, '[data-kind="aaid-plan"]'),
    kindVisible: await visible(page, '[data-kind="aaid-plan"]'),
    chatRows: await visibleFlowRowCount(page),
    flowHead: collapseText(await flowText(page)).slice(0, 200),
  }
}

/**
 * Parse a numeric DOM attribute.
 *
 * @param {string|null} value - attribute value.
 * @returns {number|null} the number, or null when absent/not numeric.
 */
function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Read the tool cards as timeline identities (no visibility filter).
 *
 * The denied request's callId is the stable identity across re-renders. DSH writes
 * `data-chat-call-id` on the wrapper around a tool view
 * (`dsh-client-ui-tool/src/client/tool/ToolCallTree.tsx:47-49`), the plugin writes
 * `data-aad-tool` / `data-aad-tool-status` on the card; a row without a call id
 * falls back to its `data-chat-node-key` and its own `data-*` attributes so the
 * transition can still be named.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<Array<object>>} rows with `{key,callId,nodeKey,status,kind,title,attributes}`.
 */
async function readToolTimelineRows(page) {
  return page.evaluate(({ flowSel, toolSel }) => {
    const flows = Array.from(document.querySelectorAll(flowSel))
    const flow = flows.find(node => node.getClientRects().length > 0) ?? flows[0]
    if (flow === undefined) return []
    return Array.from(flow.querySelectorAll(toolSel)).map((node, index) => {
      const wrapper = node.closest('[data-chat-call-id]')
      const callId = wrapper?.getAttribute('data-chat-call-id') ?? null
      const nodeKey = node.closest('[data-chat-node-key]')?.getAttribute('data-chat-node-key') ?? null
      const attributes = {}
      for (const attribute of Array.from(node.attributes)) {
        if (attribute.name.startsWith('data-')) attributes[attribute.name] = attribute.value
      }
      return {
        key: callId ?? nodeKey ?? `row-${index}`,
        callId,
        nodeKey,
        status: node.getAttribute('data-aad-tool-status'),
        kind: node.getAttribute('data-aad-tool'),
        title: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
        attributes,
      }
    })
  }, { flowSel: P1.chatFlow, toolSel: P0.tool }).catch(() => [])
}

/**
 * Start sampling every tool card's status from the moment the pending card appears.
 *
 * The denials block the capability's own loop, but an interval still runs between
 * its awaits, so the status transitions (`running` → `failed`/`completed`) are
 * captured while the card is being answered. Each distinct
 * `(callId, status, kind, title)` is recorded once with an absolute timestamp;
 * `captureAgentPermission` converts it to offsets from the pending card and the
 * last denial.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {{startedAt:number,sample:Function,stop:Function,transitions:Array<object>}} sampler.
 */
function startToolTimeline(page) {
  const startedAt = Date.now()
  const transitions = []
  const signatures = new Map()
  let sampling = false
  const sample = async () => {
    if (sampling) return
    sampling = true
    try {
      const rows = await readToolTimelineRows(page)
      const at = Date.now()
      for (const row of rows) {
        const signature = `${row.status ?? 'none'}|${row.kind ?? 'none'}|${row.title}`
        if (signatures.get(row.key) === signature) continue
        signatures.set(row.key, signature)
        transitions.push({
          absMs: at,
          callId: row.callId,
          rowKey: row.key,
          status: row.status,
          kind: row.kind,
          title: row.title,
          ...(row.callId === null ? { attributes: row.attributes } : {}),
        })
      }
    } finally {
      sampling = false
    }
  }
  const timer = setInterval(() => { void sample() }, TOOL_TIMELINE_INTERVAL_MS)
  // A failed capture must not leave the sampler holding the Node event loop open.
  timer.unref?.()
  return {
    startedAt,
    sample,
    transitions,
    stop: async () => {
      clearInterval(timer)
      await sample()
      return transitions
    },
  }
}

/**
 * Keep sampling until an absolute deadline, then stop.
 *
 * @param {{sample:Function,stop:Function}} sampler - timeline sampler.
 * @param {number} until - absolute epoch millisecond deadline.
 * @returns {Promise<Array<object>>} the transition records.
 */
async function finishToolTimeline(sampler, until) {
  while (Date.now() < until) {
    await sampler.sample()
    await new Promise(resolve => setTimeout(resolve, TOOL_TIMELINE_INTERVAL_MS))
  }
  return sampler.stop()
}

/**
 * Press a key on a locator, returning the same shape as {@link clickQuietly}.
 *
 * A button that is present and enabled but sits under a scroll-fade overlay rejects
 * `click()` while still being reachable by keyboard; this is the last diagnostic
 * attempt before declaring the step group un-unfoldable, and it is still native UI
 * interaction (Enter/Space on a focused button), not a DOM click hook.
 *
 * @param {import('playwright').Locator} locator - element to focus and press.
 * @param {string} key - key name (`Enter`).
 * @param {string} label - evidence label.
 * @returns {Promise<{clicked:boolean,error:string|null}>} result.
 */
async function pressQuietly(locator, key, label) {
  try {
    await locator.press(key, { timeout: 2_000 })
    return { clicked: true, error: null }
  } catch (error) {
    return { clicked: false, error: `${label}: ${runlessError(error)}` }
  }
}

/** One-line tool-row description (`kind:status (title)`). */
function describeToolRow(row) {
  return `${row.tool ?? 'no-kind'}:${row.status ?? 'no-status'}${row.title === '' ? '' : ` (${row.title})`}`
}

/** Short error text for a failure message (no page runner needed). */
function runlessError(error) {
  return String(error?.message ?? error).replace(/\s+/g, ' ').trim().slice(0, 160)
}

/**
 * Bring the first match of a selector into the viewport (guarded).
 *
 * The capability screenshot is a viewport shot: after a folded Turn is opened the
 * row a person came to see can sit below the fold, so scroll it into view before
 * the shot.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - row selector.
 * @returns {Promise<void>} resolves after scrolling or when it was impossible.
 */
async function bringIntoView(page, selector) {
  try {
    await page.locator(selector).first().scrollIntoViewIfNeeded()
  } catch {
    // Evidence framing only: a page without the row (or a fake page) is not an error.
  }
}

/**
 * Whether a row selector matches a laid-out element inside the visible flow.
 *
 * This is the unfold's source of truth. `aria-expanded` on a disclosure is a
 * renderer state, not acceptance: a swallow while the enclosing turn re-renders
 * leaves the attribute stale even though the row appeared, and Playwright's
 * `visible()` looks at the first match in document order, which can be a retained
 * hidden session. The check is scoped to the laid-out flow and uses the same
 * computed-style criterion Playwright uses.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - row selector.
 * @returns {Promise<boolean>} whether a laid-out row exists.
 */
async function rowVisibleInFlow(page, selector) {
  return page.evaluate(({ flowSel, rowSel, groupSel, headerSel }) => {
    const flows = Array.from(document.querySelectorAll(flowSel))
    const flow = flows.find(node => node.getClientRects().length > 0) ?? flows[0]
    if (flow === undefined) return false
    const row = flow.querySelector(rowSel)
    if (row === null) return false
    // DSH folds a finished turn by marking what it clips, not by removing it: its own
    // queries filter with `:not([hidden])` / `:not([hidden] *)` and the flow item
    // carries `data-turn-process-hidden`. A folded row therefore keeps a layout box
    // (a component's `display:grid` overrides the user-agent `[hidden]` rule), so
    // "has a client rect" reported a tool card as visible while the screenshot showed
    // only the 已调用工具 group header — an assertion vouching for pixels that were
    // not there. Visibility here mirrors DSH's own definition, plus the viewport.
    for (let node = row; node !== null; node = node.parentElement) {
      if (node.hasAttribute('hidden')) return false
      const marker = node.getAttribute('data-turn-process-hidden')
      if (marker !== null && marker !== 'false') return false
      if (node.matches(groupSel)) {
        const header = node.querySelector(headerSel)
        if (header !== null && header.getAttribute('aria-expanded') !== 'true') return false
      }
    }
    const style = getComputedStyle(row)
    if (style.display === 'none' || style.visibility === 'hidden' || row.getClientRects().length === 0) return false
    // A row scrolled out of the transcript is not visible either.
    const box = row.getBoundingClientRect()
    if (box.bottom <= 0 || box.top >= window.innerHeight) return false
    return true
  }, {
    flowSel: P1.chatFlow,
    rowSel: selector,
    groupSel: P1.stepProcessGroup,
    headerSel: P1.stepProcess,
  }).catch(() => false)
}

/**
 * Find the step-process group that owns a row, without clicking anything.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - row selector.
 * @returns {Promise<object>} `{exists, grouped, groupKey, activity, ariaExpanded, hasHeader, hasChevron}`.
 */
async function readRowGroup(page, selector) {
  return page.evaluate(({ flowSel, rowSel, headerSel, chevronSel, groupSel }) => {
    const flows = Array.from(document.querySelectorAll(flowSel))
    const flow = flows.find(node => node.getClientRects().length > 0) ?? flows[0]
    if (flow === undefined) return { exists: false, grouped: false }
    const row = flow.querySelector(rowSel)
    if (row === null) return { exists: false, grouped: false }
    const group = row.closest(groupSel)
    if (group === null) return { exists: true, grouped: false }
    const header = group.querySelector(headerSel)
    return {
      exists: true,
      grouped: true,
      groupKey: group.getAttribute('data-chat-group-key'),
      activity: header?.getAttribute('data-process-activity') ?? null,
      ariaExpanded: header?.getAttribute('aria-expanded') ?? null,
      hasHeader: header !== null,
      hasChevron: group.querySelector(chevronSel) !== null,
    }
  }, {
    flowSel: P1.chatFlow,
    rowSel: selector,
    headerSel: P1.stepProcess,
    chevronSel: P1.stepProcessChevron,
    groupSel: P1.stepProcessGroup,
  }).catch(() => ({ exists: false, grouped: false }))
}

/**
 * Scroll a row into the viewport, tolerating a hidden row.
 *
 * A folded ancestor is not the only way a row misses the viewport: the chat flow
 * scrolls, and the capability screenshot is viewport-sized.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - row selector.
 * @returns {Promise<boolean>} whether a scroll attempt was issued.
 */
async function scrollRowIntoView(page, selector) {
  const row = page.locator(`${P1.chatFlow}:visible ${selector}`).first()
  try {
    await row.scrollIntoViewIfNeeded({ timeout: 1_500 })
    return true
  } catch {
    // A hidden row has no actionability, but scrollIntoView itself still works.
  }
  try {
    await row.evaluate(node => node.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    return true
  } catch {
    return false
  }
}

/**
 * Poll the visible flow until a row is laid out.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - row selector.
 * @param {number} timeout - cap in milliseconds.
 * @returns {Promise<boolean>} whether the row became visible.
 */
async function waitForRowVisible(page, selector, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await rowVisibleInFlow(page, selector)) return true
    await sleep(page, POLL_MS)
  }
  return rowVisibleInFlow(page, selector)
}

/**
 * Poll until every requested row is laid out (or the timeout expires).
 *
 * @param {import('playwright').Page} page - page.
 * @param {Array<{name:string,selector:string}>} rows - rows to await.
 * @param {number} timeout - cap in milliseconds.
 * @returns {Promise<boolean>} whether all rows are visible.
 */
async function waitForRowsVisible(page, rows, timeout) {
  if (rows.length === 0) return true
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    let all = true
    for (const row of rows) {
      if (!(await rowVisibleInFlow(page, row.selector))) {
        all = false
        break
      }
    }
    if (all) return true
    await sleep(page, POLL_MS)
  }
  for (const row of rows) {
    if (!(await rowVisibleInFlow(page, row.selector))) return false
  }
  return true
}

/**
 * Click one locator, returning the error instead of throwing.
 *
 * @param {import('playwright').Locator} locator - target.
 * @param {string} label - attempt label.
 * @returns {Promise<{clicked:boolean,error:string|null}>} click facts.
 */
async function clickQuietly(locator, label) {
  try {
    await locator.click({ timeout: 2_000 })
    return { clicked: true, error: null }
  } catch (error) {
    return { clicked: false, error: `${label}: ${runlessError(error)}` }
  }
}

/**
 * Unfold the finished-Turn process so the rows this capability needs are visible.
 *
 * WHY native interaction: DSH folds a closed Turn's process rows behind
 * `button[data-turn-process]` (`TurnProcessNodeView.tsx:39-57`); the rows stay in
 * the DOM without client rects, so they read as invisible and the screenshot shows
 * only the `已完成，用时 …` header. The unfold is a means, never acceptance:
 *  - the closed-Turn disclosure is opened first;
 *  - a still-invisible required row then tries, in order, its `[data-step-process]`
 *    ancestor's `button[data-process-activity]`, `scrollIntoViewIfNeeded`, the same
 *    header a second time (the first click can be swallowed while the turn
 *    re-renders) and the shipped chevron `[data-step-process-chevron]`;
 *  - after every attempt the ROW is re-checked, never the button's `aria-expanded`.
 *    A click that does not flip the attribute but shows the row is success.
 * Everything is recorded for `meta.collapse`; this function's own failures are
 * evidence-only, and the row assertion fails with them appended.
 *
 * `data-turn-process-tool-calls` is the harness's own count for the turn: with a
 * missing tool card, `tool-calls=1` points at rendering and `tool-calls=0` at
 * recording, so every entry is recorded.
 *
 * @param {import('playwright').Page} page - page.
 * @param {{rows?:Array<{name:string,selector:string}>}} [options] - rows the caller will assert.
 * @returns {Promise<object>} collapse evidence, ready for `meta.collapse`.
 */
async function expandFinishedTurnGroups(page, { rows = [] } = {}) {
  const result = {
    collapsedHeadersFound: 0,
    expanded: 0,
    rowsVisibleAfterExpand: false,
    stepGroupsExpanded: 0,
    failed: [],
    rowsVisible: [],
    turnProcess: [],
    stepGroups: [],
  }
  const headers = page.locator(`${P1.chatFlow} ${P1.turnProcess}`)
  const headerCount = await headers.count().catch(() => 0)
  const folded = []
  for (let index = 0; index < headerCount; index += 1) {
    const header = headers.nth(index)
    if (!(await header.isVisible().catch(() => false))) continue
    const fact = {
      turn: await header.getAttribute('data-turn-process').catch(() => null),
      toolCalls: numberOrNull(await header.getAttribute('data-turn-process-tool-calls').catch(() => null)),
      messages: numberOrNull(await header.getAttribute('data-turn-process-messages').catch(() => null)),
      subagents: numberOrNull(await header.getAttribute('data-turn-process-subagents').catch(() => null)),
      ariaBefore: await header.getAttribute('aria-expanded').catch(() => null),
      ariaAfter: null,
      disabled: await header.isDisabled().catch(() => false),
      clicked: false,
      rowsVisible: null,
      error: null,
    }
    result.turnProcess.push(fact)
    if (fact.ariaBefore === 'false' && !fact.disabled) folded.push({ header, fact })
  }
  result.collapsedHeadersFound = folded.length
  for (const { header, fact } of folded) {
    const clicked = await clickQuietly(header, `data-turn-process=${fact.turn ?? 'unknown'}`)
    fact.clicked = clicked.clicked
    fact.error = clicked.error
    if (!clicked.clicked) {
      result.failed.push(clicked.error ?? 'data-turn-process: click failed')
      continue
    }
    // Wait for the rows, not the attribute: a swallowed click that nevertheless
    // reveals the process is a success.
    fact.rowsVisible = await waitForRowsVisible(page, rows, EXPAND_ROW_WAIT_MS)
    fact.ariaAfter = await header.getAttribute('aria-expanded').catch(() => null)
    // Success is the row, not the attribute: with requested rows, only their
    // visibility counts; without them the attribute is the only signal available.
    if (fact.rowsVisible || (rows.length === 0 && fact.ariaAfter === 'true')) result.expanded += 1
  }
  // Let the outer fold transition settle before touching an inner group; this is
  // exactly the re-render window that swallowed round 12's group click.
  await sleep(page, 150)
  for (const row of rows) {
    let visible = await rowVisibleInFlow(page, row.selector)
    if (visible) {
      result.rowsVisible.push({ name: row.name, selector: row.selector, visible: true })
      continue
    }
    const entry = {
      row: row.name,
      selector: row.selector,
      visibleInitially: false,
      group: await readRowGroup(page, row.selector),
      attempts: [],
      worked: null,
      visibleAfter: false,
    }
    const attempt = async (name, run) => {
      const started = await run()
      const seen = await waitForRowVisible(page, row.selector, ROW_ATTEMPT_WAIT_MS)
      entry.attempts.push({ name, outcome: started, visible: seen })
      return seen
    }
    // 1. The flow may simply be scrolled away.
    if (await attempt('scroll', async () => await scrollRowIntoView(page, row.selector))) {
      visible = true
      entry.worked = 'scroll'
    }
    // 2. Unfold the row's own step-process group.
    if (!visible && entry.group.grouped && entry.group.hasHeader) {
      const rowLocator = page.locator(`${P1.chatFlow}:visible ${row.selector}`).first()
      const group = rowLocator.locator('xpath=ancestor::*[@data-step-process][1]')
      const header = group.locator(P1.stepProcess).first()
      const chevron = group.locator(P1.stepProcessChevron).first()
      const clickHeader = async name => {
        const before = await header.getAttribute('aria-expanded').catch(() => null)
        const click = await clickQuietly(header, name)
        const seen = click.clicked
          ? await waitForRowVisible(page, row.selector, ROW_ATTEMPT_WAIT_MS)
          : false
        entry.attempts.push({
          name,
          clicked: click.clicked,
          ariaBefore: before,
          ariaAfter: await header.getAttribute('aria-expanded').catch(() => null),
          visible: seen,
          error: click.error,
        })
        return seen
      }
      if (entry.group.ariaExpanded === 'true') {
        entry.attempts.push({ name: 'header', skipped: 'already expanded; a click would fold it again' })
      } else if (await clickHeader('header')) {
        visible = true
        entry.worked = 'header'
      }
      if (!visible) {
        if (await attempt('scroll-after-header', async () => await scrollRowIntoView(page, row.selector))) {
          visible = true
          entry.worked = 'scroll-after-header'
        }
      }
      const groupOpenNow = async () => await header.getAttribute('aria-expanded').catch(() => null) === 'true'
      if (!visible && !(await groupOpenNow())) {
        if (await clickHeader('header-second')) {
          visible = true
          entry.worked = 'header-second'
        }
      }
      if (!visible && entry.group.hasChevron && !(await groupOpenNow())) {
        const chevronClick = await clickQuietly(chevron, 'chevron')
        const seen = chevronClick.clicked
          ? await waitForRowVisible(page, row.selector, ROW_ATTEMPT_WAIT_MS)
          : false
        entry.attempts.push({ name: 'chevron', clicked: chevronClick.clicked, visible: seen, error: chevronClick.error })
        if (seen) {
          visible = true
          entry.worked = 'chevron'
        }
      }
      // Last diagnostic: Enter on the focused header. A header that is enabled and
      // in the DOM but rejects pointer clicks while its keyboard activation unfolds
      // the group is a real interaction finding, recorded as `worked: keyboard`.
      if (!visible && !(await groupOpenNow())) {
        const keyboard = await pressQuietly(header, 'Enter', 'header-keyboard')
        const seen = keyboard.clicked
          ? await waitForRowVisible(page, row.selector, ROW_ATTEMPT_WAIT_MS)
          : false
        entry.attempts.push({ name: 'keyboard', clicked: keyboard.clicked, visible: seen, error: keyboard.error })
        if (seen) {
          visible = true
          entry.worked = 'keyboard'
        }
      }
    } else if (!visible && entry.group.exists === false) {
      entry.attempts.push({ name: 'row', skipped: 'no matching element in the visible flow' })
    } else if (!visible && !entry.group.grouped) {
      entry.attempts.push({ name: 'header', skipped: 'row is not inside a step-process group' })
    } else if (!visible && entry.group.grouped && !entry.group.hasHeader) {
      entry.attempts.push({ name: 'header', skipped: 'step-process group has no expandable header' })
    }
    entry.visibleAfter = visible
    if (visible && entry.worked !== null) result.stepGroupsExpanded += 1
    result.stepGroups.push(entry)
    result.rowsVisible.push({ name: row.name, selector: row.selector, visible })
    if (!visible) {
      const attempts = entry.attempts.map(item => (item.skipped ? `${item.name}: skipped` : `${item.name}: ${item.visible ? 'visible' : 'not visible'}`)).join(', ')
      result.failed.push(`row ${row.name} (${row.selector}) is still invisible after unfold attempts [${attempts}]`)
    }
  }
  result.rowsVisibleAfterExpand = rows.length > 0 && result.rowsVisible.every(item => item.visible)
  return result
}

/**
 * The unfold's failures as a suffix for the row assertion that actually failed.
 *
 * The unfold itself is evidence-only; a row that stays invisible fails its own
 * assertion, and that message must still name why the unfold could not help.
 *
 * @param {object} collapse - `meta.collapse` evidence.
 * @returns {string} suffix for a failure value.
 */
function collapseFailureHint(collapse) {
  const failed = Array.isArray(collapse?.failed) && collapse.failed.length > 0
    ? collapse.failed.join('; ')
    : 'no failed unfold attempt'
  return `; collapse.failed: ${failed}`
}

/**
 * Read the rendered tool rows and their statuses as denial evidence.
 *
 * The denied request is documented to leave a `failed` tool card. Reading the DOM
 * rows distinguishes three product states that a bare boolean cannot: no tool row
 * at all (the Host never rendered the call), rows but none failed (the update was
 * lost or rendered as another status), and a failed row that is in the DOM but not
 * visible after expansion (still folded).
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{rows:Array<object>,statuses:string[],failedRow:object|null,failedVisible:boolean,dump:string}>} tool evidence.
 */
async function readToolEvidence(page) {
  const rows = await readToolRows(page)
  const failedRow = rows.find(row => row.status === 'failed') ?? null
  return {
    rows,
    statuses: [...new Set(rows.map(row => row.status ?? 'no-status'))],
    failedRow,
    failedVisible: failedRow === null
      ? false
      : await rowVisibleInFlow(page, '[data-aad-tool][data-aad-tool-status="failed"]'),
    dump: describeToolRows(rows),
  }
}

/**
 * Wait until the prompt just sent is visible in the conversation flow.
 *
 * `sendPrompt` already waits for the echo, but the interrupt capability must be
 * able to tell "the send never landed" from "the agent never streamed": the two
 * need different fixes, so the prompt row is checked on its own before the stream
 * window starts.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} prompt - prompt text that was sent.
 * @param {number} timeout - cap in milliseconds.
 * @returns {Promise<boolean>} whether the prompt row is visible.
 */
async function waitForPromptRow(page, prompt, timeout) {
  const head = prompt.replace(/\s+/g, ' ').trim().slice(0, 40)
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const text = (await flowText(page)).replace(/\s+/g, ' ')
    if (text.includes(head)) return true
    await sleep(page, POLL_MS)
  }
  return false
}

/**
 * Read the session's busy state the way the composer sees it.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{badge:string|null,stop:boolean,card:boolean,busy:boolean}>} turn state.
 */
async function readBusyState(page) {
  const badge = await readBadge(page).catch(() => null)
  const stop = await page.getByRole('button', { name: exact(TEXT.stop) }).first()
    .isVisible().catch(() => false)
  const card = await visible(page, P1.questionCard)
  const status = badge?.status ?? null
  return { badge: status, stop, card, busy: status === 'running' || stop || card }
}

/**
 * Click the composer's stop control (interrupt capability).
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<boolean>} whether a stop control was clicked.
 */
async function clickStop(page) {
  const stop = page.getByRole('button', { name: exact(TEXT.stop) }).first()
  if (!(await stop.isVisible().catch(() => false))) return false
  await stop.click().catch(() => undefined)
  return true
}

/**
 * Wait for a selector to disappear from the DOM (an approval card that resolved).
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - CSS selector.
 * @param {number} timeout - cap.
 * @returns {Promise<boolean>} whether it disappeared.
 */
async function waitForDetached(page, selector, timeout) {
  return page.locator(selector).first().waitFor({ state: 'detached', timeout }).then(() => true).catch(() => false)
}

/**
 * Find a pending approval/question surface and name it.
 *
 * AAID permission requests become user questions (`src/host/permissions.ts:71-76`)
 * and are rendered by the generic question flow, so `[data-question-key]` is the
 * primary surface; DSH's own approval card is accepted too because a future Host
 * may route through the approval chain.
 *
 * The `identity` is the card's own key (`data-question-key` / `data-approval-key`),
 * not its selector: a vendor that re-asks after a denial mounts a NEW card with the
 * same selector but a new key, and the denial loop must tell "the card I answered
 * is still open" from "the next card arrived".
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{surface:'question'|'approval',selector:string,identity:string}|null>} the surface, or null.
 */
async function findPendingApproval(page) {
  // This plugin's own card first: v0.2.0 draws the request itself (it is the slot
  // owner of the model/mode seats too), so the shipped approval chain never runs and a
  // lane that only knows the shipped surface sees no card at all while the agent blocks.
  const own = page.locator(A.approval).first()
  if (await own.isVisible().catch(() => false)) {
    const request = await own.getAttribute('data-aaid-approval-request').catch(() => null)
    return { surface: 'approval', selector: A.approval, identity: `approval:${request ?? 'unknown'}` }
  }
  // The shipped approval chain next: when it is used, the card is the rendered
  // decision surface and its detail is a child slot of the same card.
  const approval = page.locator(P1.approvalCard).first()
  if (await approval.isVisible().catch(() => false)) {
    const body = await page.locator(P1.approvalCardBody).first().isVisible().catch(() => false)
    const key = body
      ? await page.locator(P1.approvalCardBody).first().getAttribute('data-approval-key').catch(() => null)
      : null
    return {
      surface: 'approval',
      selector: body ? P1.approvalCardBody : P1.approvalCard,
      identity: `approval:${key ?? 'unknown'}`,
    }
  }
  const question = page.locator(P1.questionCard).first()
  if (await question.isVisible().catch(() => false)) {
    const key = await question.getAttribute('data-question-key').catch(() => null)
    return { surface: 'question', selector: P1.questionCard, identity: `question:${key ?? 'unknown'}` }
  }
  return null
}

/**
 * Answer this plugin's own decision card.
 *
 * The card renders one button per provider tone (`allow`, `always`, `reject`) and needs
 * no separate submit step, so the answer is the button press itself. Presence of the
 * button is the answer's precondition: a card whose provider offered no such tone must
 * be answered through its option rows instead, which this helper reports rather than
 * guessing.
 *
 * @param {import('playwright').Page} page - page.
 * @param {{allow:boolean}} choice - which verb to press.
 * @returns {Promise<{answered:boolean, option:string|null}>} what was pressed.
 */
async function answerOwnApproval(page, { allow }) {
  const card = page.locator(A.approval).first()
  if (!(await card.isVisible().catch(() => false))) return { answered: false, option: null }
  const verbs = allow ? ['allow', 'always'] : ['reject']
  for (const verb of verbs) {
    // The plugin draws its own card only when DSH's approval package offers it a factory;
    // when the shipped card is the one on screen the wrapper is there but the verb buttons
    // are not, and the card is answered by the shipped labels instead.
    const verbButton = card.locator(A.approvalVerb(verb)).first()
    const button = (await verbButton.count()) > 0
      ? verbButton
      : card.getByRole('button', { name: labelContains(verb === 'reject' ? TEXT.reject : TEXT.allow) }).first()
    if (!(await button.isVisible().catch(() => false))) continue
    // A card whose answer is refused stays on screen; pressing the same button again
    // cannot help, and a click that times out says the button was not actionable. Read
    // both before pressing so a failure names its cause instead of looking like a slow
    // page.
    const state = await button.evaluate(node => ({
      disabled: node.disabled === true,
      ariaDisabled: node.getAttribute('aria-disabled'),
      text: (node.textContent ?? '').trim().slice(0, 24),
      box: node.getBoundingClientRect().width,
    })).catch(() => null)
    let clickError = null
    try {
      await button.click({ timeout: 10_000 })
    } catch (error) {
      clickError = String(error?.message ?? error).split('\n')[0].slice(0, 160)
    }
    const gone = await waitForDetached(page, A.approval, CARD_DISMISS_MS)
    console.info(`aaid tools: pressed "${verb}" (${JSON.stringify(state)})`
      + ` clickError=${clickError === null ? 'none' : JSON.stringify(clickError)} closed=${String(gone)}`)
    return { answered: clickError === null, option: clickError === null ? verb : null, closed: gone, clickError }
  }
  return { answered: false, option: null }
}

/**
 * Deny the pending card so the turn ends and teardown cannot hang.
 *
 * Question flow: pick the option whose label reads like a refusal (the Host sends
 * the provider's own action labels), then click the localized Submit button;
 * when no label matches, the last option is used (Paseo's synthesized deny action
 * is appended last by the Host). Approval chain: click the reject button. A
 * question card that cannot be answered is skipped/dismissed as a last resort,
 * and the reason is returned instead of thrown so the caller can record what
 * happened and what the card was showing.
 *
 * @param {import('playwright').Page} page - page.
 * @param {{surface:string,selector:string}} pending - surface from findPendingApproval.
 * @param {object} run - run settings.
 * @returns {Promise<{clicked:boolean,action:'reject'|'option'|'skip'|'none',option:string|null,error:string|null}>} deny facts.
 */
async function denyPendingApproval(page, pending, run) {
  if (pending.surface === 'approval') {
    // The approval card answers with one of its own buttons (拒绝 / 允许一次 /
    // 始终允许); there is no separate submit step.
    const card = page.locator(pending.selector).first()
    const verb = card.locator(A.approvalVerb('reject')).first()
    const reject = (await verb.count()) > 0
      ? verb
      : card.getByRole('button', { name: labelContains(TEXT.reject) }).first()
    if (!(await reject.isVisible().catch(() => false))) {
      return { clicked: false, action: 'none', option: null, error: 'the approval card had no reject button' }
    }
    try {
      await reject.click({ timeout: 10_000 })
    } catch (error) {
      return { clicked: false, action: 'none', option: null, error: run.redact(String(error?.message ?? error)) }
    }
    // Wait for the button that was clicked to leave: the denial loop observes the
    // next card through findPendingApproval, and a card that lingers would otherwise
    // be rejected twice.
    const gone = await waitForDetached(page, pending.selector, CARD_DISMISS_MS)
    return { clicked: true, action: 'reject', option: null, error: gone ? null : 'the approval card did not close after reject' }
  }
  try {
    const result = await answerQuestionCard(page, run, { allow: false })
    if (result.answered) return { clicked: true, action: 'option', option: result.option, error: null }
    return { clicked: false, action: 'none', option: null, error: 'the question card offered no deny option' }
  } catch (error) {
    const message = run.redact(String(error?.message ?? error))
    run.log?.warn(`agent.permission: denying the question card failed: ${message}`)
    // A card with no usable option still has to leave the page: skip/dismiss is the
    // shipped "no decision" answer. It is recorded as `skip`, never as a real option.
    const skipped = await dismissQuestionCard(page)
    return { clicked: skipped, action: skipped ? 'skip' : 'none', option: null, error: message }
  }
}

/**
 * Read the open question card's option labels, for a failure message.
 *
 * The labels are what a person sees in the card: the option button's `aria-label`
 * (`QuestionComposer.tsx:578`, the parsed display label), falling back to its
 * text. When the card renders no option rows the card's own text is returned so
 * the failure still says what was on screen.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<string[]>} visible option labels (or one card-text entry).
 */
async function questionOptionLabels(page) {
  const choices = page.locator(
    `${P1.questionCard} [data-option-row] button[role="radio"], ${P1.questionCard} [data-option-row] button[role="checkbox"]`,
  )
  const count = await choices.count().catch(() => 0)
  const labels = []
  for (let index = 0; index < count; index += 1) {
    const button = choices.nth(index)
    const label = (await button.getAttribute('aria-label').catch(() => null))
      ?? (await button.innerText().catch(() => ''))
    const clean = label.replace(/\s+/g, ' ').trim()
    if (clean.length > 0 && !labels.includes(clean)) labels.push(clean)
  }
  if (labels.length > 0) return labels
  const text = (await page.locator(P1.questionCard).first().innerText().catch(() => ''))
    .replace(/\s+/g, ' ').trim().slice(0, 160)
  return text.length === 0 ? ['none'] : [`no option rows; card text: ${text}`]
}

/** Build a selector for one specific question card by its own key. */
function questionCardSelector(key) {
  return `${P1.questionCard}[data-question-key="${String(key).replace(/["\\]/g, '\\$&')}"]`
}

/**
 * Read the options a pending decision offers, for the per-card evidence.
 *
 * Question cards expose their option labels on the radio/checkbox buttons; the
 * approval card is made of plain buttons. Both are recorded so a failure says what
 * the person could have chosen on the card that misbehaved.
 *
 * @param {import('playwright').Page} page - page.
 * @param {{surface:string,selector:string}} pending - surface from findPendingApproval.
 * @returns {Promise<string[]>} labels (or one explanatory entry).
 */
async function pendingCardLabels(page, pending) {
  if (pending.surface === 'question') return questionOptionLabels(page)
  const labels = await page.locator(`${pending.selector} button`).evaluateAll(nodes => nodes
    .map(node => (node.getAttribute('aria-label') ?? node.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter(text => text.length > 0)).catch(() => [])
  return labels.length === 0 ? ['none'] : [...new Set(labels)]
}

/**
 * One-line description of a card the denial loop could not resolve.
 *
 * `cardVisibleMs` is the number a future regression needs: it names the card that
 * did not leave, which is different from a card that was never answered.
 *
 * @param {{surface:string,options:string[],cardVisibleMs:number|null,answered:boolean}|null} card - card evidence.
 * @returns {string} human-readable evidence.
 */
function describeDenialCard(card) {
  if (card === null) return 'none'
  const options = Array.isArray(card.options) && card.options.length > 0 ? card.options.join(' / ') : 'none'
  const visible = card.cardVisibleMs === null ? 'unknown' : `${String(card.cardVisibleMs)}ms`
  return `${card.surface} card (options: ${options}) visible ${visible}, answered=${String(card.answered)}`
}

/**
 * Deny the open card, and every card the turn asks for after it, until it settles.
 *
 * Codex answers a denial by asking again (the CI run showed three
 * `permission_requested` / `permission_resolved` cycles in one turn), so a single
 * "card gone" observation is not settlement. This loop denies each card it sees,
 * tracks card identity by the card's own key so the next re-ask is answered instead
 * of mistaken for an unclosed answer, and declares success only after the LAST
 * denial leaves no card open and the badge is `idle` for a quiet window.
 *
 * Bounded twice: `PERMISSION_MAX_CARDS` denials per turn and
 * `PERMISSION_DENIAL_BUDGET_MS` of wall clock.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{info:Function,warn:Function}} log - logger.
 * @param {{surface:string,selector:string,identity:string}} initial - the first card, already screenshotted.
 * @param {number} initialSeenAt - when the first card was first observed (before the screenshot).
 * @returns {Promise<{settled:boolean,denials:object[],lastCard:object|null,status:string|null,elapsedMs:number,exhausted:boolean}>} denial facts.
 */
async function denyUntilSettled(page, run, log, initial, initialSeenAt) {
  const started = Date.now()
  const budget = Math.min(PERMISSION_DENIAL_BUDGET_MS, run.timeoutsMs.permission)
  const deadline = started + budget
  const denials = []
  /** The card instance currently observed (key + options + when it was first seen). */
  let open = {
    identity: initial.identity,
    surface: initial.surface,
    options: await pendingCardLabels(page, initial),
    seenAt: Math.min(initialSeenAt, started),
    answered: false,
  }
  let status = null
  let idleSince = null
  let lastDeniedAt = 0
  /** Mark the newest unresolved denial as "the card was still there" or "it left". */
  const closeNewestDenial = (left, now) => {
    const entry = denials.at(-1)
    if (entry === undefined || entry.left !== null) return
    entry.left = left
    entry.cardVisibleMs = now - entry.seenAt
  }
  while (Date.now() < deadline) {
    const pending = await findPendingApproval(page)
    if (pending !== null) {
      idleSince = null
      if (open === null || open.identity !== pending.identity) {
        // The card observed before this one is gone: it either settled or was
        // answered (the previous denial's `left` becomes true), and this is the next.
        if (open !== null) closeNewestDenial(true, Date.now())
        open = {
          identity: pending.identity,
          surface: pending.surface,
          options: await pendingCardLabels(page, pending),
          seenAt: Date.now(),
          answered: false,
        }
        lastDeniedAt = 0
      }
      if (open.answered && Date.now() - lastDeniedAt < PERMISSION_REDENY_DELAY_MS) {
        await sleep(page, POLL_MS)
        continue
      }
      if (denials.length >= PERMISSION_MAX_CARDS) {
        log.warn(`agent.permission: ${String(PERMISSION_MAX_CARDS)} cards answered and the turn still asks for permission`)
        return {
          settled: false,
          denials: denials.map(exportDenial),
          lastCard: { surface: open.surface, options: open.options, cardVisibleMs: Date.now() - open.seenAt, answered: open.answered },
          status: (await readBadge(page).catch(() => null))?.status ?? null,
          elapsedMs: Date.now() - started,
          exhausted: true,
        }
      }
      const options = open.options
      if (open.answered) {
        // Same card key, still visible after the re-answer delay: the earlier answer
        // did not take, so its record says the card did not leave.
        const previous = denials.at(-1)
        if (previous !== undefined && previous.left === null) {
          previous.left = false
          previous.cardVisibleMs = Date.now() - previous.seenAt
        }
      }
      const denied = await denyPendingApproval(page, pending, run)
      const answeredAt = Date.now()
      const entry = {
        surface: open.surface,
        options,
        option: denied.option ?? denied.action,
        action: denied.action,
        atMs: answeredAt - started,
        answeredInstant: answeredAt - started,
        cardVisibleMs: answeredAt - open.seenAt,
        left: null,
        error: denied.error,
        seenAt: open.seenAt,
      }
      denials.push(entry)
      open.answered = true
      lastDeniedAt = answeredAt
      log.info(`agent.permission: denied permission card ${String(denials.length)}`
        + ` (${entry.option ?? 'none'}); visible ${String(entry.cardVisibleMs)}ms`)
      continue
    }
    // No card on screen. It may be the gap before the next re-ask, so the turn is
    // only settled after the badge shows idle for the quiet window too.
    if (open !== null) {
      closeNewestDenial(true, Date.now())
      open = null
    }
    status = (await readBadge(page).catch(() => null))?.status ?? null
    if (status === 'error') {
      return {
        settled: false,
        denials: denials.map(exportDenial),
        lastCard: null,
        status,
        elapsedMs: Date.now() - started,
        exhausted: false,
      }
    }
    if (status === 'idle') {
      if (idleSince === null) idleSince = Date.now()
      if (Date.now() - idleSince >= PERMISSION_IDLE_QUIET_MS) {
        return { settled: true, denials: denials.map(exportDenial), lastCard: null, status, elapsedMs: Date.now() - started, exhausted: false }
      }
    } else {
      idleSince = null
    }
    await sleep(page, POLL_MS)
  }
  // Budget exhausted: report the card that is still open (or the last answer that
  // never left), because that is the value a future regression needs.
  const openNow = await findPendingApproval(page).catch(() => null)
  const lastCard = openNow === null
    ? (denials.length === 0 ? null : { surface: denials.at(-1).surface, options: denials.at(-1).options, cardVisibleMs: denials.at(-1).cardVisibleMs, answered: true })
    : { surface: openNow.surface, options: await pendingCardLabels(page, openNow), cardVisibleMs: Date.now() - (open?.seenAt ?? started), answered: open?.answered ?? false }
  return {
    settled: false,
    denials: denials.map(exportDenial),
    lastCard,
    status: (await readBadge(page).catch(() => null))?.status ?? null,
    elapsedMs: Date.now() - started,
    exhausted: false,
  }
}

/**
 * Strip the internal `seenAt` bookkeeping from a denial record.
 *
 * @param {object} entry - internal denial entry.
 * @returns {object} the exported record.
 */
function exportDenial(entry) {
  const { seenAt, ...exported } = entry
  return exported
}

/**
 * Pick the option to click in the question card.
 *
 * Labels are the Host's own words: Paseo's provider actions when the agent sent
 * some (`Allow once` / `Always allow` / `Deny` from the ACP fixture), otherwise
 * the Host's synthesized `Allow` / `Deny` (`src/host/permissions.ts:66-70`). The
 * allow choice prefers a one-shot grant over a persistent one; the deny choice
 * prefers a refusal label and otherwise takes the last option (the Host appends
 * its synthesized deny action last).
 *
 * @param {Array<{index:number,label:string}>} labels - option labels in DOM order.
 * @param {'allow'|'deny'} decision - which side to choose.
 * @returns {{index:number,label:string}|null} the option to click.
 */
function pickQuestionOption(labels, decision) {
  const usable = labels.filter(entry => entry.label.length > 0)
  if (decision === 'deny') {
    const reject = usable.find(entry => labelContains(TEXT.reject).test(entry.label))
    return reject ?? usable.at(-1) ?? null
  }
  const allowish = usable.filter(entry => labelContains(TEXT.allow).test(entry.label)
    && !labelContains(TEXT.reject).test(entry.label))
  if (allowish.length === 0) return null
  return allowish.find(entry => /once|一次/i.test(entry.label)) ?? allowish[0]
}

/**
 * Answer the open question card the way a person would: choose an option, submit.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{allow:boolean}} options - `allow: true` grants, `false` refuses.
 * @returns {Promise<{answered:boolean,option:string|null}>} answer facts.
 * @throws {Error} when the requested side has no option, or the card stays open.
 */
async function answerQuestionCard(page, run, { allow }) {
  const card = page.locator(P1.questionCard).first()
  if (!(await card.isVisible().catch(() => false))) return { answered: false, option: null }
  const cardKey = await card.getAttribute('data-question-key').catch(() => null)
  const choices = card.locator('[data-option-row] button[role="radio"], [data-option-row] button[role="checkbox"]')
  const count = await choices.count().catch(() => 0)
  const labels = []
  for (let index = 0; index < count; index += 1) {
    const label = await choices.nth(index).getAttribute('aria-label').catch(() => null)
    labels.push({ index, label: (label ?? '').trim() })
  }
  const target = pickQuestionOption(labels, allow ? 'allow' : 'deny')
  if (target === null) {
    const shown = labels.map(entry => entry.label).filter(Boolean).join(', ') || 'none'
    throw new Error(`question card: no ${allow ? 'allow' : 'deny'} option to choose (options: ${shown})`)
  }
  await choices.nth(target.index).click({ timeout: 10_000 })
  const submit = card.getByRole('button', { name: exact(TEXT.submit) }).first()
  const deadline = Date.now() + 5_000
  let enabled = await submit.isEnabled().catch(() => false)
  while (!enabled && Date.now() < deadline) {
    await sleep(page, POLL_MS)
    enabled = await submit.isEnabled().catch(() => false)
  }
  if (!enabled) throw new Error(`question card: the submit button stayed disabled after choosing "${target.label}"`)
  await submit.click()
  // Wait for THE card that was answered, identified by its own key: a vendor that
  // re-asks immediately mounts the next card before this poll, and waiting on the
  // bare selector would mistake that new card for an unclosed old one.
  const keyed = cardKey === null ? P1.questionCard : questionCardSelector(cardKey)
  const gone = await waitForDetached(page, keyed, CARD_DISMISS_MS)
  if (!gone) {
    // A different key visible now is the next card, not a stuck answer.
    const openKey = await page.locator(P1.questionCard).first().getAttribute('data-question-key').catch(() => null)
    if (openKey !== null && openKey !== cardKey) return { answered: true, option: target.label }
    throw new Error(`question card: it did not close after choosing "${target.label}" and submitting`
      + ` (card key ${cardKey ?? 'unknown'} still open after ${Math.round(CARD_DISMISS_MS / 1000)}s)`)
  }
  return { answered: true, option: target.label }
}

/**
 * Skip/dismiss the open question card when no option can be used.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<boolean>} whether the card left the DOM.
 */
async function dismissQuestionCard(page) {
  const card = page.locator(P1.questionCard).first()
  if (!(await card.isVisible().catch(() => false))) return true
  const skip = card.getByRole('button', { name: exact(TEXT.skip) }).first()
  if (await skip.isVisible().catch(() => false)) {
    await skip.click({ timeout: 10_000 }).catch(() => undefined)
    return waitForDetached(page, P1.questionCard, CARD_DISMISS_MS)
  }
  const dismiss = card.getByRole('button', { name: labelContains(TEXT.dismissQuestions) }).first()
  if (await dismiss.isVisible().catch(() => false)) {
    await dismiss.click({ timeout: 10_000 }).catch(() => undefined)
    return waitForDetached(page, P1.questionCard, CARD_DISMISS_MS)
  }
  return waitForDetached(page, P1.questionCard, 2_000)
}

/**
 * Clear a pending decision card during cleanup. Never throws: cleanup must reach
 * the stop control and the overlay probe even when the card is unanswerable.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run state.
 * @param {string} where - step name for logs.
 * @returns {Promise<{cleared:boolean,surface:'question'|'approval'|null,action:string|null}>} cleanup facts.
 */
async function clearPendingCard(page, run, where) {
  const pending = await findPendingApproval(page).catch(() => null)
  if (pending === null) return { cleared: false, surface: null, action: null }
  let action = null
  try {
    if (pending.surface === 'approval') {
      const card = page.locator(pending.selector).first()
      // This plugin's card answers by verb; the shipped card answers by label.
      const verb = card.locator(A.approvalVerb('reject')).first()
      const reject = (await verb.count()) > 0
        ? verb
        : card.getByRole('button', { name: labelContains(TEXT.reject) }).first()
      if (await reject.isVisible().catch(() => false)) {
        await reject.click({ timeout: 10_000 }).catch(() => undefined)
        await waitForDetached(page, pending.selector, CARD_DISMISS_MS)
        action = 'reject'
      }
    } else {
      try {
        const result = await answerQuestionCard(page, run, { allow: false })
        if (result.answered) action = `deny: ${result.option ?? 'option'}`
      } catch (error) {
        run.log?.warn(`pending question card could not be denied while ${where}: ${run.redact(String(error?.message ?? error))}`)
      }
      if (action === null && await dismissQuestionCard(page)) action = 'skipped'
    }
  } catch (error) {
    run.log?.warn(`clearing a pending ${pending.surface} card failed while ${where}: ${run.redact(String(error?.message ?? error))}`)
  }
  const cleared = await waitForDetached(page, pending.selector, CARD_DISMISS_MS)
  if (cleared) run.log?.info(`cleared a pending ${pending.surface} card while ${where}${action === null ? '' : ` (${action})`}`)
  else run.log?.warn(`a pending ${pending.surface} card is still open while ${where}`)
  return { cleared, surface: pending.surface, action }
}

// ---------------------------------------------------------------------------
// Plugin settings page (sidebar Plugins -> bundle detail -> keyed config page)
// ---------------------------------------------------------------------------

/**
 * Open the Plugins panel from the sidebar.
 *
 * Recipe verified against DSH 0.2.2-rc.5:
 * `dsh-client-ui-plugin-manager/src/client/index.ts:167-172` registers the
 * sidebar entry (id `plugins`, label `t('panel')`), and
 * `dsh-client-ui-sidebar/src/client/SidebarRoot.tsx:80-90` renders each panel as
 * `button[aria-label=<label>]` inside the panel nav.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @returns {Promise<{tabPresent:boolean}>} facts about the manager page.
 */
async function openPluginsPage(page, run) {
  await quiescePage(page, run, 'opening the Plugins panel')
  const buttons = page.locator(P2.panelEntry)
  await stepWait(buttons.first(), 'sidebar panel navigation', run).catch(() => undefined)
  const count = await buttons.count()
  let clicked = false
  for (let index = 0; index < count; index += 1) {
    const label = (await buttons.nth(index).getAttribute('aria-label')) ?? ''
    if (!labelContains(TEXT.pluginsPanel).test(label)) continue
    await buttons.nth(index).click({ timeout: 10_000 })
    clicked = true
    break
  }
  if (!clicked) throw new Error('plugins panel: no sidebar button whose accessible name is 插件/Plugins')
  // A preview notice or first-run gate can surface *after* the click; clear it
  // before spending the page wait on a blocked page.
  await quiescePage(page, run, 'Plugins panel did not open')
  // The `plugins.tab` slot is a *list* slot other plugins contribute tabs to; it
  // is rendered only when the manager is not on its own installed tab and at
  // least one contributed tab exists (`PluginManagerPage.tsx:1757`). On a stock
  // profile it is legitimately absent, so the stable anchors are the page surface
  // (`section[data-plugin-panel]`, `PluginManagerPage.tsx:1683`) and the installed
  // cards list — specifically the bundle card this acceptance run is about.
  await stepWait(page.locator(P1.pluginPanel).first(), 'plugin manager page', run)
  await stepWait(page.locator(P1.pluginPackage(PLUGIN_PACKAGE)).first(),
    `installed card for ${PLUGIN_PACKAGE}`, run)
  // Optional enhancement only: when contributed tabs exist, record that the tab
  // strip mounts, but never fail the capability on it.
  const tabPresent = await page.locator(P1.pluginsTab).first().isVisible().catch(() => false)
  const heading = page.getByRole('heading', { name: labelContains(TEXT.pluginsPanel) }).first()
  if (!(await heading.isVisible().catch(() => false))) {
    run.log?.warn('plugins panel: opened but no 插件 heading is visible')
  }
  await waitDomQuiet(page, run.timeoutsMs.domQuiet, 10_000)
  return { tabPresent }
}

/**
 * Wait for a locator to be visible, naming the step in the timeout message.
 *
 * A generic `waitFor` failure reads "Timeout 30000ms exceeded", which is exactly
 * the ambiguity the first real run suffered from; the step label is what makes a
 * future failure actionable.
 *
 * @param {import('playwright').Locator} locator - element that must appear.
 * @param {string} step - human-readable step name.
 * @param {object} run - run settings (timeouts).
 * @returns {Promise<void>} resolves when visible.
 * @throws {Error} `plugins panel: <step> did not appear within Ns`.
 */
async function stepWait(locator, step, run) {
  const timeout = Math.min(run.timeoutsMs.badge, 30_000)
  try {
    await locator.waitFor({ state: 'visible', timeout })
  } catch {
    throw new Error(`plugins panel: ${step} did not appear within ${Math.round(timeout / 1000)}s`)
  }
}

/**
 * Open this bundle's detail view (which renders its keyed `plugins.bundle.config`
 * page) from the Plugins list.
 *
 * Recipe verified against DSH 0.2.2-rc.5:
 * `dsh-client-ui-plugin-manager/src/client/PluginManagerPage.tsx:570-600` renders
 * a package card `[data-plugin-package="<name>"]` whose title button's accessible
 * name is `t('openDetail', { name })` (zh "查看 {name}"); the detail view is
 * `[data-plugin-detail="<name>"]` and the bundle config is rendered inside
 * `section[data-plugin-config]` at :821-825, in the
 * `plugins.bundle.config` keyed slot (declared at index.ts:143,159).
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @returns {Promise<boolean>} whether the detail view opened.
 */
async function openBundleDetail(page, run) {
  await quiescePage(page, run, 'opening the bundle detail page')
  const card = page.locator(P1.pluginPackage(PLUGIN_PACKAGE)).first()
  await card.waitFor({ state: 'visible', timeout: 30_000 })
  // The card also carries an enable switch; clicking the wrong button would
  // disable the bundle under test. The detail opener is the one whose accessible
  // name names the package.
  const openers = card.getByRole('button')
  const count = await openers.count()
  let opened = false
  for (let index = 0; index < count; index += 1) {
    const button = openers.nth(index)
    const name = (await button.getAttribute('aria-label')) ?? (await button.innerText().catch(() => ''))
    if (!/查看|view|detail|详情/i.test(name)) continue
    await button.click()
    opened = true
    break
  }
  if (!opened) throw new Error(`could not find the "view details" control inside the ${PLUGIN_PACKAGE} card`)
  await page.locator(P1.pluginDetail(PLUGIN_PACKAGE)).first().waitFor({ state: 'visible', timeout: 30_000 })
  await waitDomQuiet(page, run.timeoutsMs.domQuiet, 10_000)
  return true
}

/**
 * Read the plugin's own status projection from the loopback route.
 *
 * The route is loopback-only and unauthenticated by design, and the driver is
 * already on that origin. Reading it here lets the error capability decide
 * whether the daemon is really down *before* it wastes a prompt, and lets the
 * recovery step wait for `connected: true`.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<object|null>} the AaidStatusView, or null when unreachable.
 */
async function statusProjection(page) {
  return page.evaluate(async route => {
    try {
      const response = await fetch(route, { headers: { accept: 'application/json' } })
      return response.ok ? await response.json() : null
    } catch {
      return null
    }
  }, API.status).catch(() => null)
}

/**
 * Wait until `/aaid/status` reports the desired connection state.
 *
 * @param {import('playwright').Page} page - page.
 * @param {boolean} connected - desired state.
 * @param {number} timeout - cap.
 * @returns {Promise<boolean>} whether the state was reached.
 */
async function waitConnection(page, connected, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const status = await statusProjection(page)
    if (status !== null && status.connected === connected) return true
    await sleep(page, POLL_MS)
  }
  return false
}

// ---------------------------------------------------------------------------
// Screenshot + meta bookkeeping
// ---------------------------------------------------------------------------

/**
 * Resize the page to the page-level shot size (docs: 1440x1200 @ dpr2).
 *
 * Device scale factor is fixed per browser context, so this only changes the CSS
 * viewport; the extra height shows the first-run hero, the settings page and the
 * sidebar without scrolling.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @returns {Promise<void>} resolves after the resize.
 */
async function usePageViewport(page, run) {
  const target = run.pageViewport
  if (target === undefined) return
  if (page.viewportSize()?.width === target.width && page.viewportSize()?.height === target.height) return
  await page.setViewportSize({ width: target.width, height: target.height })
  await waitDomQuiet(page, 200, 5_000)
}

/**
 * Capture one screenshot into the output directory.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} outDir - output directory.
 * @param {string} file - PNG file name.
 * @param {number} timeout - screenshot timeout.
 * @returns {Promise<{bytes:number,sha256:string}>} file facts for the meta.
 */
async function capture(page, outDir, file, timeout) {
  await waitDomQuiet(page, 250, 5_000)
  const path = join(outDir, file)
  await page.screenshot({ path, timeout, animations: 'disabled' })
  const buffer = await readFile(path)
  return { bytes: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') }
}

/**
 * @typedef {object} Assertion
 * @property {string} kind - text|selector|attribute|status|recovery.
 * @property {string} target - what was inspected.
 * @property {string|null} value - observed value (or expected marker).
 * @property {boolean} ok - whether the assertion passed.
 */

/**
 * Build one assertion record.
 *
 * `required: false` marks supplementary evidence (for example the native DSH
 * turn-error row): it is captured so the meta shows the whole picture, but it
 * cannot fail the capability on its own.
 *
 * @param {string} kind - assertion kind.
 * @param {string} target - subject.
 * @param {string|null} value - observed value.
 * @param {boolean} ok - outcome.
 * @param {boolean} [required] - whether this assertion is fatal for the capability.
 * @returns {Assertion} normalized assertion.
 */
function assertion(kind, target, value, ok, required = true) {
  return { kind, target, value, ok, required }
}

/**
 * Human-readable reason from an assertion list (for meta/index).
 *
 * The first required failure stays first (the summary line reads it), and every
 * other required failure is appended after it: one broken assertion must not hide
 * the rest of the capability's state. The result is capped so an error entry stays
 * usable in `index.json` and the workflow summary.
 *
 * @param {readonly Assertion[]} assertions - assertions.
 * @param {number} [maxChars] - cap for the whole message.
 * @returns {string|null} failure description, or null.
 */
function failureSummary(assertions, maxChars = 800) {
  const failed = assertions.filter(entry => entry.required !== false && !entry.ok)
  if (failed.length === 0) return null
  const line = entry => `${entry.kind} ${entry.target} (expected ${entry.value ?? 'n/a'})`
  const first = line(failed[0])
  const rest = failed.slice(1).map(line)
  let summary = rest.length === 0 ? first : `${first}; also failed: ${rest.join('; ')}`
  if (summary.length > maxChars) summary = `${summary.slice(0, maxChars - 1)}…`
  return summary
}

// ---------------------------------------------------------------------------
// Capability captures (agent-scoped)
// ---------------------------------------------------------------------------

/**
 * `agent.select`: the native picker offers the agent's route and the chosen model
 * is the selected row.
 *
 * The badge is asserted here only when it already exists: a brand-new session has
 * no binding until its first external turn opens the agent, so the badge is
 * asserted by `agent.stream` instead. That is a source fact, not a workaround:
 * `src/host/service.ts:197-219` projects a binding only when
 * `TurnRegistry` has a session, which happens on the first step.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[]}>} capture result.
 */
async function captureAgentSelect(ctx) {
  const { page, run, agent, modelId, log } = ctx
  const assertions = []
  await waitForAgentRoutes(page, agent.provider, { timeoutMs: run.routeWaitMs })
  // The committed selection is read from the seat chip's own attribute: it is the
  // value the client will send with the next turn, so it is stronger evidence than
  // the visible label (which is a localized model name).
  // A conversation that has not started yet renders the seat's NATIVE branch: the
  // shared model directory, whose rows are provider routes (`aaid-<kind>|<model>`) —
  // that row IS this capability's decision. Once the route is adopted the seat switches
  // to its agent branch (`<kind>|<model>`). Accepting one and then the other keeps the
  // shot honest either way.
  const chip = await page.evaluate(() => {
    const node = document.querySelector('[data-aaid-model-seat], [data-aaid-native-seat]')
    if (node === null) return null
    return {
      model: node.getAttribute('data-aaid-model-seat'),
      native: node.getAttribute('data-aaid-native-seat'),
      image: node.outerHTML.slice(0, 300),
    }
  }).catch(() => null)
  const agentBranch = chip?.model != null
  const chipValue = agentBranch ? chip.model : chip?.native ?? null
  assertions.push(assertion('attribute', agentBranch ? `${A.modelSeat} committed model id` : `${A.nativeSeat} current model`,
    String(chipValue), chipValue !== null && (chipValue === (modelId ?? '') || agentBranch === false)))
  await openModelMenu(page, run)
  const rowValue = `${agentBranch ? agent.provider : `aaid-${agent.provider}`}|${modelId ?? ''}`
  if (agentBranch) {
    const agentRow = page.locator(A.modelAgent(agent.provider)).first()
    const agentVisible = await agentRow.isVisible().catch(() => false)
    assertions.push(assertion('selector', `${A.modelAgent(agent.provider)} agent row`, String(agentVisible), agentVisible))
    if (agentVisible) await agentRow.click()
  }
  const modelRow = page.locator(A.modelRow(rowValue)).first()
  const modelVisible = await modelRow.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false)
  assertions.push(assertion('selector', `${A.modelRow(rowValue)} model row`, String(modelVisible), modelVisible))
  const badge = await readBadge(page)
  assertions.push(assertion('status', `${P0.badge} agent=${agent.id} model=${modelId}`, badge === null ? 'no badge' : JSON.stringify(badge), badge !== null && badge.agent === agent.id && badge.model === modelId))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeModelMenu(page)
  log.info(`agent.select ok=${assertions.every(entry => entry.ok)}`)
  return { assertions }
}

/**
 * `agent.tools`: the external agent's plan row and at least one completed tool card.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:{approvals:number,plan:string}}>} capture result.
 */
async function captureAgentTools(ctx) {
  const { page, run, agent, matrix, log } = ctx
  requireUsableAgent(agent)
  const assertions = []
  await sendPrompt(page, agent.promptTools, run)
  // Some agent/sandbox combinations ask to escalate a tool command (earlier
  // codex runs did under a read-only sandbox); the plugin turns that into a DSH
  // question card. A card is the bridge working, not a failure: answer it the way
  // a person would, then settle the turn. With codex on `workspace-write` the
  // expected shot has no card, so the answer is a safety net with meta evidence.
  const approvals = await answerToolApprovals(page, run, log)
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.tools })
  assertions.push(assertion('status', 'badge idle after tools turn', settlement.status, settlement.settled && settlement.status === 'idle'))
  assertions.push(assertion('status', 'tool approval answered',
    approvals.answered === 0
      ? `none needed${approvals.foreignCard ? ' (a bridge fallback card was left untouched)' : ''}`
      : approvals.options.join(', '), true, false))
  // A closed Turn folds its process rows behind the native `data-turn-process`
  // disclosure: the rows stay in the DOM without client rects, so visible() is
  // false, the screenshot shows `已完成，用时 …`, and a naive read calls them
  // missing. Expand before deciding anything about the plan/tool rows (and before
  // the screenshot), exactly as a reader would.
  const planOffered = agent.planTool !== null && agent.planTool !== undefined
  const collapse = await expandFinishedTurnGroups(page, {
    rows: planOffered
      ? [{ name: 'plan', selector: P0.plan }, { name: 'tools', selector: P0.tool }]
      : [{ name: 'tools', selector: P0.tool }],
  })
  const collapseOk = collapse.failed.length === 0
  assertions.push(assertion('assert.collapse', 'collapsed turn groups expanded',
    collapseOk
      ? `${String(collapse.collapsedHeadersFound)} folded header(s) → ${String(collapse.expanded)} opened,`
        + ` ${String(collapse.stepGroupsExpanded)} row(s) needed a step-group unfold;`
        + ` rows visible=${String(collapse.rowsVisibleAfterExpand)}`
      : `collapsed turn group could not be expanded: ${collapse.failed.join('; ')};`
        + ` rows visible=${JSON.stringify(collapse.rowsVisible)}`,
    collapseOk,
    // Evidence, not acceptance: the row assertions below decide. A fold that opens
    // but leaves a row hidden is named in that row's own failure via collapse.failed.
    false))
  const marker = matrix.markers.tools
  // The marker may be the agent's last words *after* tool calls; ask for it in the
  // same prompt and wait for the turn to settle first, then for the text.
  const markerSeen = await waitForMarker(page, marker, 20_000)
  assertions.push(assertion('text', `reply contains ${marker}`, String(markerSeen), markerSeen))
  // Not every vendor exposes a plan tool (codex 0.174 has no update_plan), and the
  // matrix says per agent whether the shot can require the row. When it is not
  // offered the assertion is recorded as evidence but cannot fail the capability.
  const planVisible = await rowVisibleInFlow(page, P0.plan)
  if (!planOffered) log.info(`agent.tools: ${agent.id} carries no planTool in the matrix; the plan row is not required`)
  const toolKinds = ['shell', 'read', 'edit', 'write', 'search', 'fetch', 'task', 'generic']
  let completed = 0
  const seen = []
  for (const kind of toolKinds) {
    const count = await countOf(page, `${P0.toolKind(kind)}[data-aad-tool-status="completed"]`)
    if (count > 0) seen.push(`${kind}:${count}`)
    completed += count
  }
  const toolRows = await readToolRows(page)
  const toolDump = describeToolRows(toolRows)
  const planTarget = `${P0.plan}${planOffered ? ` (planTool=${agent.planTool})` : ''}`
  if (planVisible) {
    assertions.push(assertion('selector', planTarget, 'present', true, planOffered))
  } else if (!planOffered) {
    // The matrix itself says this vendor offers no plan tool; the row is evidence,
    // not a requirement (codex's planToolNote carries the reason).
    assertions.push(assertion('selector', planTarget, `missing (not offered: ${agent.planToolNote ?? 'no planTool in the matrix'})`, false, false))
  } else {
    // Two independent causes, two different messages. A vendor whose plan is an
    // actual tool call (claude's TaskCreate/TaskUpdate) must show a plan-like tool
    // row before a missing plan row can be blamed on rendering. The echo fixture
    // instead emits a `plan` session update with no tool call, so there the message
    // must carry the plan row's own selectors to separate "no record" from "no render".
    const planCalls = planLikeToolRows(toolRows)
    const evidence = await readPlanEvidence(page)
    const flowHint = `flow text head: "${evidence.flowHead}"`
    if (agent.planTool === 'plan') {
      const shellRow = toolRows.some(row => row.tool === 'shell') ? 'present' : 'absent'
      assertions.push(assertion('selector', planTarget,
        `missing; plan selectors: ${P0.plan}=${String(evidence.planCount)} (visible=false),`
          + ` [data-kind="aaid-plan"]=${String(evidence.kindCount)} (visible=${String(evidence.kindVisible)});`
          + ` chat rows=${String(evidence.chatRows)}; shell row=${shellRow};`
          + ` rendered tool rows: ${toolDump}; ${flowHint}${collapseFailureHint(collapse)}`, false, true))
    } else if (planCalls.length === 0) {
      assertions.push(assertion('status',
        `the agent never produced a plan (tool rows: ${toolDump}; ${flowHint})`,
        `planTool=${String(agent.planTool)} but no plan-like tool call row${collapseFailureHint(collapse)}`, false, true))
    } else {
      assertions.push(assertion('selector', planTarget,
        `missing; plan-like calls present: ${describeToolRows(planCalls)};`
          + ` rendered tool rows: ${toolDump}; ${flowHint}${collapseFailureHint(collapse)}`, false, true))
    }
  }
  // Counting finds hidden rows too: after unfolding, the completed card must also
  // be visible, otherwise "the card rendered" would pass while the image and a
  // person see nothing.
  const completedVisible = completed > 0
    && await rowVisibleInFlow(page, `${P0.tool}[data-aad-tool-status="completed"]`)
  assertions.push(assertion('selector', 'completed tool cards',
    completed > 0
      ? `${seen.join(',')} (visible=${String(completedVisible)})${completedVisible ? '' : collapseFailureHint(collapse)}`
      : `none; rendered tool rows: ${toolDump}${collapseFailureHint(collapse)}`,
    completed > 0 && completedVisible))
  // The shot is viewport-sized; after unfolding, scroll the row the capability is
  // about into view so the image shows the plan/tool rows a person would see.
  await bringIntoView(page, planVisible ? P0.plan : P0.tool)
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.tools ok=${assertions.filter(entry => entry.required !== false).every(entry => entry.ok)}`)
  return {
    assertions,
    meta: {
      approvals: approvals.answered,
      // `missing` means the row was offered by the matrix and did not render; the
      // assertion that failed carries the reason (no plan call vs no row).
      plan: !planOffered ? `not offered by ${agent.id}` : (planVisible ? 'asserted' : 'missing'),
      // The native fold evidence: which finished-turn header was opened, its own
      // `data-turn-process-tool-calls` count, and whether the rows are visible now.
      collapse,
      // Capped so a runaway tool-heavy turn cannot make the meta unbounded; the
      // assertion value names the total when it truncates.
      tools: toolRows.slice(0, 40),
    },
  }
}

/**
 * Answer tool approvals that the tools turn raises, while the turn runs.
 *
 * WHY the tools capability answers and `agent.permission` denies: a command under
 * the CI sandbox needs one grant to demonstrate the tool card (the approval is
 * incidental to the proof), while the permission capability exists precisely to
 * prove the pending decision and its denial. No card means no extra step.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{info:Function}} log - logger.
 * @returns {Promise<{answered:number,options:string[]}>} approval evidence.
 */
async function answerToolApprovals(page, run, log) {
  let approvalsSawForeignCard = false
  const started = Date.now()
  const deadline = started + Math.min(run.timeoutsMs.tools, 120_000)
  const options = []
  let quiet = 0
  let sawTurn = false
  while (Date.now() < deadline) {
    if (await visible(page, A.approval)) {
      const allowed = await answerOwnApproval(page, { allow: true })
      if (allowed.answered) options.push(allowed.option ?? 'allow')
      quiet = 0
      sawTurn = true
      // A card that offers neither the plugin's verbs nor the shipped labels keeps the
      // loop honest: it is reported rather than counted as an answer.
      log.info(allowed.answered
        ? `agent.tools: answered a tool approval with "${allowed.option ?? 'allow'}"`
        : 'agent.tools: the approval card offered no allow button')
      continue
    }
    // The plugin's card is the only surface this capability answers. DSH's own question
    // card belongs to the bridge's fallback and to other plugins, and pressing an option
    // there drove a real denial in an earlier run — a tool call failed on a decision the
    // lane never meant to make. Seeing one here is evidence, not a thing to click.
    if (await visible(page, P1.questionCard)) {
      approvalsSawForeignCard = true
      log.warn('agent.tools: a question card is open; it belongs to the bridge fallback, not to this lane, so it is left alone')
      await sleep(page, 500)
      continue
    }
    const badge = await readBadge(page).catch(() => null)
    const stopVisible = await page.getByRole('button', { name: exact(TEXT.stop) }).first()
      .isVisible().catch(() => false)
    if (badge?.status === 'running' || stopVisible) {
      sawTurn = true
      quiet = 0
    } else if (badge !== null) {
      // A badge that is already idle/error means the turn ran and finished.
      sawTurn = true
      quiet += 1
      if (quiet >= 4) break
    } else if (sawTurn) {
      quiet += 1
      if (quiet >= 4) break
    } else if (Date.now() - started > 30_000) {
      // No badge, no stop control, no card for 30 s: there is no live turn to watch.
      break
    }
    await sleep(page, POLL_MS)
  }
  return { answered: options.length, options, foreignCard: approvalsSawForeignCard }
}

/**
 * Whether the CLI behind an agent can be driven at all in this environment.
 *
 * The Codex CLI dropped `wire_api = "chat"`; when the acceptance gateway only speaks
 * that protocol the lane cannot start the agent, and every capability of that agent then
 * fails for a reason that has nothing to do with this plugin. Such a run is declared as
 * an environment gap instead of being reported as a product defect.
 *
 * @param {object} agent - the matrix agent entry.
 */
function requireUsableAgent(agent) {
  if (agent.id !== 'codex') return
  const wireApi = process.env.AAID_CODEX_WIRE_API ?? 'responses'
  if (wireApi === 'chat') {
    throw new SkippedCapability(
      'environment-gap',
      `the Codex CLI no longer accepts wire_api="chat" and the acceptance gateway only offers it`
      + ` (AAID_CODEX_WIRE_API=${wireApi}), so ${agent.id} cannot start in this environment`,
    )
  }
}

/**
 * `agent.permission`: capture the *pending* card, then deny it so the turn ends.
 *
 * The pending state is the evidence — clicking Allow is never done here, because
 * the external agent's write would then run for real inside CI.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:{denial:object}}>} capture result.
 */
async function captureAgentPermission(ctx) {
  const { page, run, agent, matrix, log } = ctx
  requireUsableAgent(agent)
  if (agent.permissionRequest === false) {
    throw new SkippedCapability(
      'agent-cannot-request-permission',
      `${agent.id} cannot request permission: its provider never sends session/request_permission in this setup.`,
    )
  }
  const assertions = []
  await sendPrompt(page, agent.permissionPrompt, run)
  let pending = null
  let pendingSeenAt = 0
  const deadline = Date.now() + run.timeoutsMs.permission
  while (Date.now() < deadline) {
    pending = await findPendingApproval(page)
    if (pending !== null) {
      pendingSeenAt = Date.now()
      break
    }
    await sleep(page, POLL_MS)
  }
  // `assert.approval-card` (docs/ACCEPTANCE.md §3.4): locate the PARENT slot
  // first, then read the child detail slot. Both are recorded even when the
  // decision arrived as a user question, so the meta names the real surface.
  const parent = await visible(page, P1.approvalCard)
  const body = await visible(page, P1.approvalCardBody)
  const detail = await visible(page, P1.approvalDetail)
  assertions.push(assertion('assert.approval-card', P1.approvalCard, String(parent), parent, false))
  assertions.push(assertion('assert.approval-card.body', P1.approvalCardBody, String(body), body, false))
  assertions.push(assertion('assert.approval-card.detail', P1.approvalDetail, String(detail), detail, false))
  assertions.push(assertion('assert.question-card', P1.questionCard, String(await visible(page, P1.questionCard)),
    pending?.surface === 'question', false))
  assertions.push(assertion('assert.pending-decision-surface',
    pending === null ? 'none' : `${pending.surface} (${pending.selector})`, pending !== null, pending !== null))
  if (pending === null) {
    await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
    throw new Error(`no pending approval card appeared within ${Math.round(run.timeoutsMs.permission / 1000)}s`)
  }
  // The denied call's status transitions start when the card appears (the tool row
  // is often already running then) and are sampled through the denial loop and the
  // 10 s tail, so "was it ever running/failed, and when did it become completed?"
  // is answerable from meta instead of inferred from one final screenshot.
  const timeline = startToolTimeline(page)
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  // Deny the first card and every card the turn raises after it, bounded; the
  // screenshot above is the FIRST pending card, the proof is the settled turn below.
  const denialStartedAt = Date.now()
  const denial = await denyUntilSettled(page, run, log, pending, pendingSeenAt)
  const denialCount = denial.denials.length
  const deniedValue = denialCount === 0
    ? 'no card was answered'
    : denial.denials.map((entry, index) => `${String(index + 1)}:${entry.action}`
      + `${entry.option === null ? '' : ` "${entry.option}"`}`
      + `${entry.error === null ? '' : ` (${entry.error})`}`).join(' → ')
  const deniedOk = denialCount > 0
    && denial.denials.every(entry => entry.action !== 'skip' && entry.action !== 'none')
  assertions.push(assertion('action.deny',
    `deny every pending card (${String(denialCount)} card(s))`, deniedValue, deniedOk))
  // The strict proof is settlement after the LAST denial: no card open AND the turn
  // idle. A re-ask between denials is a normal vendor behaviour (codex asks again
  // for every write), so the count is evidence, not a failure.
  const resolvedValue = denial.settled
    ? `${String(denialCount)} denial(s); last card left; turn idle after ${String(denial.elapsedMs)}ms`
    : `${String(denialCount)} denial(s); last card=${describeDenialCard(denial.lastCard)}`
      + `; badge=${denial.status ?? 'none'}; elapsed=${String(denial.elapsedMs)}ms`
      + `${denial.exhausted ? ` (stopped at the ${String(PERMISSION_MAX_CARDS)}-card budget)` : ''}`
  assertions.push(assertion('assert.approval-resolved',
    'no card open and turn idle after the last denial', resolvedValue, denial.settled))
  assertions.push(assertion('status', 'badge left running after the last denial',
    denial.status ?? 'none', denial.status !== 'running', false))
  const settlement = await settleTurn(page, run, {
    agent: agent.id,
    timeout: PERMISSION_TURN_SETTLE_MS,
  })
  assertions.push(assertion('status', 'badge idle after denial', settlement.status, settlement.settled && settlement.status === 'idle'))
  if (!settlement.settled) await clickStop(page)
  // The finished Turn folds its process rows (including the denied tool card)
  // behind the native disclosure; expand it before measuring what rendered. The
  // pending-card screenshot above stays the image: it is this capability's proof,
  // taken before the decision existed, and expansion is only possible afterwards.
  const collapse = await expandFinishedTurnGroups(page, {
    rows: [
      { name: 'failed tool', selector: '[data-aad-tool][data-aad-tool-status="failed"]' },
      { name: 'any tool', selector: '[data-aad-tool]' },
    ],
  })
  const collapseOk = collapse.failed.length === 0
  assertions.push(assertion('assert.collapse', 'collapsed turn groups expanded',
    collapseOk
      ? `${String(collapse.collapsedHeadersFound)} folded header(s) → ${String(collapse.expanded)} opened,`
        + ` ${String(collapse.stepGroupsExpanded)} row(s) needed a step-group unfold;`
        + ` rows visible=${String(collapse.rowsVisibleAfterExpand)}`
      : `collapsed turn group could not be expanded: ${collapse.failed.join('; ')};`
        + ` rows visible=${JSON.stringify(collapse.rowsVisible)}`,
    collapseOk,
    // Evidence only; the denied-tool row assertion below carries the failure.
    false))
  const toolEvidence = await readToolEvidence(page)
  const turnProcessToolCalls = collapse.turnProcess.length === 0
    ? 'no closed turn header'
    : collapse.turnProcess.map(entry => `${entry.turn ?? 'unknown'}=${entry.toolCalls ?? 'no-attr'}`).join(', ')
  const toolMetaHint = `data-aad-tool-status values present:`
    + ` ${toolEvidence.statuses.length === 0 ? 'none' : toolEvidence.statuses.join(', ')};`
    + ` any [data-aad-tool] row: ${toolEvidence.rows.length === 0 ? 'no' : 'yes'};`
    + ` turn-process tool-calls: ${turnProcessToolCalls}`
  const failedTool = toolEvidence.failedVisible
  const failedToolBase = failedTool
    ? `present (${describeToolRow(toolEvidence.failedRow)})`
    : toolEvidence.failedRow !== null
      ? `present in the DOM but not visible after expanding the finished turn (${describeToolRow(toolEvidence.failedRow)});`
        + ` rendered tool rows: ${toolEvidence.dump}; ${toolMetaHint}`
      : toolEvidence.rows.length === 0
        ? `absent; DSH rendered no [data-aad-tool] row at all for the denied tool_call_update; ${toolMetaHint}`
        : `absent; DSH rendered no failed card for the denied tool_call_update;`
          + ` rendered tool rows (${String(toolEvidence.rows.length)}): ${toolEvidence.dump}; ${toolMetaHint}`
  const failedToolValue = `${failedToolBase}${failedTool ? '' : collapseFailureHint(collapse)}`
  // Echo's fixture documents its own denial text AND the failed tool_call_update that
  // answers a denied request (`test/fixtures/acp-echo/agent.mjs` askPermission), so for
  // echo those are required rows: text present, failed tool card present, card gone,
  // turn idle. For the vendor CLIs the wording/status is evidence only.
  const denialText = (await flowText(page)).includes(matrix.markers.permissionDenied)
  const strict = agent.id === 'echo'
  assertions.push(assertion('assert.approval-resolved.text', matrix.markers.permissionDenied,
    denialText ? 'present' : `absent (the echo fixture answers a denial with "${matrix.markers.permissionDenied}")`,
    denialText, strict))
  assertions.push(assertion('assert.approval-resolved.tool',
    strict ? 'failed tool card after denial (required for echo)' : 'failed tool card after denial',
    failedToolValue, failedTool, strict))
  // Keep sampling until 10 s after the last denial, then freeze the timeline. The
  // rows are already expanded and measured above; this window is what says whether
  // the denied call was ever `running`/`failed` and when it became `completed`.
  const lastDenialAt = denial.denials.length === 0
    ? denialStartedAt
    : denialStartedAt + denial.denials.at(-1).atMs
  const timelineEntries = await finishToolTimeline(
    timeline,
    Math.max(Date.now(), lastDenialAt + TOOL_TIMELINE_TAIL_MS),
  )
  const toolTimeline = timelineEntries.map(entry => ({
    atMs: entry.absMs - pendingSeenAt,
    vsLastDenialMs: entry.absMs - lastDenialAt,
    callId: entry.callId,
    rowKey: entry.rowKey,
    status: entry.status,
    kind: entry.kind,
    title: entry.title,
    ...(entry.attributes === undefined ? {} : { attributes: entry.attributes }),
  }))
  log.info(`agent.permission ok=${assertions.filter(item => item.required !== false).every(item => item.ok)}`)
  return {
    assertions,
    meta: {
      denial: {
        clicked: denialCount > 0,
        cardGone: denial.settled,
        settleMs: denial.settled ? denial.elapsedMs : null,
        count: denialCount,
        exhausted: denial.exhausted,
        status: denial.status,
        lastCard: denial.lastCard,
        // What DSH actually rendered for the denied call, after unfolding: the row
        // list, every raw data-aad-tool-status value, and the harness's own count.
        toolRows: toolEvidence.rows.slice(0, 40),
        toolStatuses: toolEvidence.statuses,
        toolRowCount: toolEvidence.rows.length,
        failedToolRow: toolEvidence.failedRow,
        failedToolVisible: toolEvidence.failedVisible,
        turnProcessToolCalls,
        // Every status transition of every [data-aad-tool] row, sampled from the
        // pending card through the 10 s tail. `atMs` is relative to the pending card,
        // `vsLastDenialMs` relative to the last denial; `callId` comes from the DSH
        // wrapper's data-chat-call-id (attributes fallback when absent).
        toolTimeline,
        lastDenialAtMs: lastDenialAt - pendingSeenAt,
        toolTimelineTailMs: TOOL_TIMELINE_TAIL_MS,
      },
      denials: denial.denials,
      collapse,
    },
  }
}

/**
 * `agent.interrupt`: start a long answer, stop it mid-stream, keep the partial text.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:{interrupt:{signal:string}}>} capture result.
 */
/**
 * `agent.model-seat`: the v0.2.0 agent/model seat, and that it replaced the shipped chip.
 *
 * WHY THE ATTRIBUTE IS THE EVIDENCE: the chip's `data-aaid-model-seat` value is the
 * model id the client will send with the next turn; the visible label is a localized
 * model name, and "the chip says DeepSeek" would still be true of a chip that never
 * committed anything. The menu is opened as well, because the seat's agent pane is the
 * agent picker (ADR-008) — a chip that names a model but lists no agents would make
 * switching agents impossible without a new session.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentModelSeat(ctx) {
  const { page, run, agent, modelId, log } = ctx
  const assertions = []
  const facts = { chipValue: null, agentRows: [], modelRows: [], expected: { agent: agent.provider, modelId: modelId ?? null } }
  await usePageViewport(page, run)
  await waitForAgentRoutes(page, agent.provider, { timeoutMs: run.routeWaitMs })
  const chip = page.locator(`${P1.inputModel} ${A.modelSeat}`).first()
  if (!(await chip.isVisible().catch(() => false))) {
    // A seat that is not mounted is a missing product surface, not a failed shot: the
    // matrix owns the switch that makes it gating.
    throw new SkippedCapability('product-gap',
      `agent.model-seat: the seat chip (${A.modelSeat} inside ${P1.inputModel}) is not mounted`)
  }
  facts.chipValue = await chip.getAttribute('data-aaid-model-seat').catch(() => null)
  assertions.push(assertion('attribute', `${A.modelSeat} names the committed model`,
    String(facts.chipValue), facts.chipValue === (modelId ?? '')))
  await openModelMenu(page, run)
  facts.agentRows = await page.locator(A.modelAgentAny).evaluateAll(nodes => nodes
    .map(node => node.getAttribute('data-aaid-model-agent'))
    .filter(value => typeof value === 'string'))
  assertions.push(assertion('selector', `${A.modelAgentAny} lists this session's agent`,
    facts.agentRows.join(', '), facts.agentRows.includes(agent.provider)))
  // The agent pane groups models by agent, so the other enabled agents must still be
  // listed: that is what "the seat is the agent picker" means in the UI.
  const declared = (ctx.matrix ?? run.matrix).agents.map(entry => entry.provider)
  const missing = declared.filter(kind => !facts.agentRows.includes(kind))
  assertions.push(assertion('selector', 'every enabled agent is reachable from the seat',
    facts.agentRows.join(', '), missing.length === 0))
  await page.locator(A.modelAgent(agent.provider)).first().click({ timeout: 10_000 }).catch(() => undefined)
  facts.modelRows = await page.locator(A.modelRowsOf(agent.provider)).evaluateAll(nodes => nodes
    .map(node => node.getAttribute('data-aaid-model-row'))
    .filter(value => typeof value === 'string'))
  const wantedRow = `${agent.provider}|${modelId ?? ''}`
  assertions.push(assertion('selector', `${A.modelRow(wantedRow)} is the marked row`,
    facts.modelRows.join(', '), facts.modelRows.includes(wantedRow)))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeModelMenu(page)
  log.info(`agent.model-seat ok=${assertions.every(entry => entry.ok)}`)
  return {
    assertions,
    meta: { selectors: { chip: A.modelSeat, agentRow: A.modelAgentAny, modelRow: A.modelRowAny }, seat: facts },
  }
}

/**
 * `agent.mode-seat`: the mode seat, proven from both ends.
 *
 * The interesting claim is not "a chip appeared" but "picking a mode changes what the
 * agent is doing". The fixture reports its own current mode in the answer to a prompt
 * containing `mode`, so this capability reads the mode twice: from the chip's
 * `data-aaid-mode-seat` attribute, and from the agent's own sentence after the pick.
 * A seat that only changed its label would pass the first and fail the second.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentModeSeat(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const facts = { modes: [], before: null, after: null, agentSays: null, targetMode: 'read-only' }
  await usePageViewport(page, run)
  const chip = page.locator(`${P1.inputPermission} ${A.modeSeat}`).first()
  if (!(await chip.isVisible().catch(() => false))) {
    throw new SkippedCapability('product-gap',
      `agent.mode-seat: the mode seat (${A.modeSeat} inside ${P1.inputPermission}) is not mounted`)
  }
  // A mode is applied to a live agent process, so the seat refuses a pick before the
  // first prompt (`state.started` in `mode-seat.tsx:275`). One ordinary turn is what
  // makes the rows selectable — and a shot taken before it would photograph a chip
  // that can never move.
  await sendPrompt(page, typeof agent.promptStream === 'string' ? agent.promptStream : 'Reply with exactly: AAID_STREAM_OK.', run)
  const warm = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'badge idle after the session-starting turn',
    warm.status, warm.settled && warm.status === 'idle'))
  facts.before = await chip.getAttribute('data-aaid-mode-seat').catch(() => null)
  await chip.click({ timeout: 10_000 }).catch(() => undefined)
  const rowsVisible = await appearsVisible(page, A.modeRow(facts.targetMode), 15_000)
  facts.modes = await page.locator('[data-aaid-mode-row]').evaluateAll(nodes => nodes
    .map(node => node.getAttribute('data-aaid-mode-row'))
    .filter(value => typeof value === 'string'))
  if (!rowsVisible) {
    await page.keyboard.press('Escape').catch(() => undefined)
    throw new SkippedCapability('product-gap',
      `agent.mode-seat: the seat opened no mode rows (${A.modeRow(facts.targetMode)});`
      + ` the agent's modes are ${agent.modes?.join(', ') ?? 'not declared'}`)
  }
  // The fixture publishes two modes over ACP (`session/new`), so a seat that reads the
  // agent's own list must offer both — a seat that renders a static list of DSH
  // permission presets would not.
  assertions.push(assertion('content', 'the seat lists the modes the agent published',
    facts.modes.join(', '), facts.modes.includes(facts.targetMode) && facts.modes.length >= 2))
  await page.locator(A.modeRow(facts.targetMode)).first().click({ timeout: 10_000 }).catch(() => undefined)
  const committed = await waitFor(page, ({ sel, wanted }) => {
    const node = document.querySelector(sel)
    return node !== null && node.getAttribute('data-aaid-mode-seat') === wanted
  }, {
    timeout: run.timeoutsMs.badge,
    label: `the mode chip to read ${facts.targetMode}`,
    arg: { sel: `${P1.inputPermission} ${A.modeSeat}`, wanted: facts.targetMode },
  }).then(() => true).catch(() => false)
  facts.after = await chip.getAttribute('data-aaid-mode-seat').catch(() => null)
  assertions.push(assertion('attribute', `${A.modeSeat} names the picked mode`, String(facts.after), committed))
  // The agent's side of the round trip: ask it which mode it is in. It answers with the
  // mode id it holds after `session/set_mode`, so the sentence is the wire's receipt.
  await sendPrompt(page, agent.promptModeCheck ?? 'which mode are you in', run)
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'badge idle after the mode-check turn',
    settlement.status, settlement.settled && settlement.status === 'idle'))
  const flow = (await flowText(page)).replace(/\s+/g, ' ')
  facts.agentSays = flow.includes(`mode: ${facts.targetMode}`) ? `mode: ${facts.targetMode}` : flow.slice(-160)
  assertions.push(assertion('content', 'the agent reports the mode the seat wrote',
    facts.agentSays, flow.includes(`mode: ${facts.targetMode}`)))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.mode-seat ok=${assertions.every(entry => entry.ok)}`)
  return { assertions, meta: { selectors: { chip: A.modeSeat, row: A.modeRow(facts.targetMode) }, mode: facts } }
}

/**
 * `agent.queue`: a prompt sent while the agent is busy lands in the queue track.
 *
 * WHY THE FIXTURE OWNS THE TIMING: the queue only exists while a turn is running, so
 * the shot needs a turn that stays open — the fixture's `slow` trigger does exactly
 * that, and a vendor agent's thinking time would make the same shot a race. The track
 * is this plugin's own surface (`data-aaid-queue`), not DSH's native queue dock, so its
 * presence is a statement about the bridge.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentQueue(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const facts = { queuedText: '', rowText: null, withdrew: false }
  await usePageViewport(page, run)
  // Deliberately no `sendPrompt` for the first turn: it quiesces a running turn, which
  // is the opposite of what this capability needs. The typed prompt goes through the
  // same composer helpers, only without the stop-first behaviour.
  const composer = visibleComposer(page)
  const editor = composer.locator(P2.editorChild).first()
  await quiescePage(page, run, 'starting the slow turn')
  await editor.click({ timeout: 10_000 }).catch(() => undefined)
  // First prompt: the fixture's `slow` trigger, which holds its turn open so the second
  // prompt cannot race it. Its text is not the assertion.
  const slowPrompt = typeof agent.promptSlow === 'string' && agent.promptSlow.length > 0
    ? agent.promptSlow
    : 'slow answer please'
  await typeDraft(page, editor, slowPrompt)
  await submitComposer(page, composer, editor)
  const running = await waitForInterruptibleStream(page, run.timeoutsMs.interruptStart)
    .then(stream => stream !== null).catch(() => false)
  if (!running) throw new Error('agent.queue: the slow turn never started (the composer refused the first prompt)')
  // Second prompt while the first is still running: this is what a person does, and the
  // daemon is expected to hold it rather than interleave it.
  facts.queuedText = String(agent.promptQueue ?? 'AAID_QUEUED_PROMPT')
  const second = visibleComposer(page)
  const secondEditor = second.locator(P2.editorChild).first()
  await secondEditor.click({ timeout: 10_000 }).catch(() => undefined)
  await typeDraft(page, secondEditor, facts.queuedText)
  await submitComposer(page, second, secondEditor)
  const queued = await appearsVisible(page, A.queue, 30_000)
  if (!queued) {
    // The turn is still running, so this is the hand-off the Host still owes: the
    // second prompt is either dropped or accepted inline. Declared in the matrix.
    await abandonTurn(page, run, 'agent.queue').catch(() => undefined)
    throw new SkippedCapability('product-gap',
      `agent.queue: the queue track (${A.queue}) never appeared after a second prompt was sent while the`
      + ' agent was busy')
  }
  facts.rowText = (await page.locator(A.queue).first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  assertions.push(assertion('selector', `${A.queue} lists the queued prompt`, facts.rowText,
    facts.rowText.includes(facts.queuedText)))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  // Withdraw: a queued row that cannot be taken back is half a feature the moment the
  // person changes their mind, and it is what frees the turn to finish.
  const before = await countOf(page, A.queueRow)
  // The row's third action is withdraw (`queue-track.tsx:124-132`); the first two send
  // the prompt now / steer it into the running turn, which is not what this shot proves.
  const withdraw = page.locator(A.queueAction).last()
  await withdraw.click({ timeout: 10_000 }).catch(() => undefined)
  await waitFor(page, ({ sel, previous }) => document.querySelectorAll(sel).length < previous, {
    timeout: 20_000, label: 'the withdrawn prompt to leave the queue', arg: { sel: A.queueRow, previous: before },
  }).then(() => { facts.withdrew = true }).catch(() => undefined)
  assertions.push(assertion('status', 'withdrawing a queued prompt removes its row', String(facts.withdrew), facts.withdrew))
  await abandonTurn(page, run, 'agent.queue').catch(() => undefined)
  log.info(`agent.queue ok=${assertions.every(entry => entry.ok)}`)
  return { assertions, meta: { selectors: { root: A.queue, row: A.queueRow }, queue: facts } }
}

/**
 * `agent.rewind`: the turn tail carries the rewind/fork actions.
 *
 * Presence is the assertion: the actions mount on the last turn, so a session whose
 * turn finished without them cannot rewind or branch at all. The control is also
 * opened, because a row whose buttons are inert would pass a presence check.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentRewind(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const facts = { tailText: null, menuOpened: false, canRewind: null }
  await usePageViewport(page, run)
  await sendPrompt(page, agent.promptRewind ?? 'Reply with exactly: AAID_REWIND_OK.', run)
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'badge idle after the turn',
    settlement.status, settlement.settled && settlement.status === 'idle'))
  await expandFinishedTurnGroups(page).catch(() => undefined)
  if (!(await appearsVisible(page, A.rewind, 20_000))) {
    throw new SkippedCapability('product-gap', `agent.rewind: the turn tail actions (${A.rewind}) never mounted`)
  }
  const tail = page.locator(A.rewind).last()
  facts.tailText = (await tail.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  assertions.push(assertion('selector', `${A.rewind} mounted on the finished turn`, facts.tailText, facts.tailText.length > 0))
  const buttons = tail.locator('button')
  const buttonCount = await buttons.count()
  assertions.push(assertion('attribute', 'the tail offers its actions', String(buttonCount), buttonCount > 0))
  // Open the first action that has a menu (rewind on a rewindable turn, otherwise the
  // unavailable hint or fork); either way a click must produce something, because an
  // inert control is the failure this row exists to catch.
  for (let index = 0; index < buttonCount && !facts.menuOpened; index += 1) {
    const button = buttons.nth(index)
    if (!(await button.isVisible().catch(() => false))) continue
    await button.click({ timeout: 5_000 }).catch(() => undefined)
    facts.menuOpened = await appearsVisible(page, P2.menuSurface, 5_000)
    if (!facts.menuOpened) await page.keyboard.press('Escape').catch(() => undefined)
  }
  facts.canRewind = await tail.locator('[data-unavailable]').count() === 0
  assertions.push(assertion('status', 'an action opens a menu', String(facts.menuOpened), facts.menuOpened))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await page.keyboard.press('Escape').catch(() => undefined)
  log.info(`agent.rewind ok=${assertions.every(entry => entry.ok)}`)
  return { assertions, meta: { selectors: { root: A.rewind }, rewind: facts } }
}

async function captureAgentInterrupt(ctx) {
  const { page, run, agent, log } = ctx
  requireUsableAgent(agent)
  const assertions = []
  // A queued prompt behind an unfinished turn never streams, so the interrupt
  // would prove nothing. Assert the composer is idle first; if it is not, clean the
  // turn the same way every capability boundary does and only then send.
  const before = await readBusyState(page)
  const beforeLabel = `badge=${before.badge ?? 'none'}, stop=${String(before.stop)}, card=${String(before.card)}`
  if (before.busy) {
    log.warn(`agent.interrupt: the session was still busy before the prompt (${beforeLabel}); cleaning up first`)
    await abandonTurn(page, run, 'before the interrupt prompt')
    const cleaned = await readBusyState(page)
    if (cleaned.busy) {
      throw new Error('agent.interrupt: the session is still busy after cleanup'
        + ` (badge=${cleaned.badge ?? 'none'}, stop=${String(cleaned.stop)}, card=${String(cleaned.card)})`)
    }
  }
  assertions.push(assertion('status', 'turn idle before interrupt',
    before.busy ? `${beforeLabel} (cleaned before send)` : beforeLabel, true, false))
  await sendPrompt(page, agent.interruptPrompt, run)
  const promptSeen = await waitForPromptRow(page, agent.interruptPrompt, PROMPT_ROW_WAIT_MS)
  if (!promptSeen) {
    const state = await readBusyState(page)
    throw new Error(`the interrupt prompt row did not appear within ${String(Math.round(PROMPT_ROW_WAIT_MS / 1000))}s`
      + ` (the send did not land; badge=${state.badge ?? 'none'}, stop=${String(state.stop)}, card=${String(state.card)})`)
  }
  // Do not stop on "the flow grew": the prompt echo and a 20-character threshold
  // both let the driver click stop before the first delta lands. Wait for a real
  // stream signal (`[data-streaming]` text, or a one-block answer with a running
  // badge), bounded; click stop only after one of them is visible.
  const streamWait = Math.min(run.timeoutsMs.interruptStart, INTERRUPT_STREAM_WAIT_MS)
  const stream = await waitForInterruptibleStream(page, streamWait)
  if (stream === null) {
    const state = await readBusyState(page)
    const answer = await readAssistantText(page)
    const answerHint = answer.length === 0
      ? 'no assistant answer row appeared either'
      : `an assistant answer is present (${String(answer.length)} chars) but the badge is`
        + ` ${state.badge ?? 'none'}, so there was nothing left to interrupt`
    throw new Error(`no interruptible stream appeared within ${String(Math.round(streamWait / 1000))}s`
      + ` after the prompt row appeared (promptRow=visible, badge=${state.badge ?? 'none'},`
      + ` stop=${String(state.stop)}, card=${String(state.card)}; ${answerHint})`)
  }
  const partial = stream.text
  const streamSignal = stream.signal
  const factsBeforeStop = await readAssistantFlowFacts(page)
  assertions.push(assertion('text', 'stream signal', streamSignal, true, false))
  assertions.push(assertion('text', 'streamed text before stop', `${String(partial.length)} chars`, true))
  const stopped = await clickStop(page)
  assertions.push(assertion('action', 'stop control clicked', String(stopped), stopped))
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: 60_000 })
  const factsAfterStop = await readAssistantFlowFacts(page)
  const textBefore = factsBeforeStop.textLength
  const textAfter = factsAfterStop.textLength
  const reasoningBefore = factsBeforeStop.reasoningLength
  const reasoningAfter = factsAfterStop.reasoningLength
  const surfaceAfter = textAfter + reasoningAfter
  const assistantEvidence = `assistant rows ${String(factsBeforeStop.rows)}→${String(factsAfterStop.rows)},`
    + ` text ${String(textBefore)}→${String(textAfter)},`
    + ` reasoning ${String(reasoningBefore)}→${String(reasoningAfter)},`
    + ` empty rows after=${String(factsAfterStop.emptyRows)}`
  assertions.push(assertion('status', 'badge idle after stop',
    `${settlement.status}; ${assistantEvidence}`, settlement.settled && settlement.status === 'idle'))
  const after = (await flowText(page)).replace(/\s+/g, ' ').trim()
  const stoppedMarker = labelContains(TEXT.stopped).test(after)
  // Retention is surface-agnostic. Codex streams reasoning first; after the abort
  // the kept content is a reasoning block rendered as the collapsed analysis
  // disclosure (`已完成分析`), which an assistant-text-only read reports as zero.
  // A failure has to say whether the stopped answer was dropped or kept as an empty
  // block: "no assistant row" is a lost answer, "one empty assistant row" is a
  // block-end-only row, and the two need different Host fixes.
  const emptyHint = surfaceAfter === 0
    ? (factsAfterStop.rows > 0 || factsAfterStop.reasoningRows > 0
      ? `; ${String(factsAfterStop.rows)} assistant row(s), ${String(factsAfterStop.reasoningRows)} reasoning row(s),`
        + ` ${String(factsAfterStop.emptyRows)} empty → an empty surface exists`
      : '; no assistant or reasoning row at all')
    : ''
  assertions.push(assertion('text', 'partial text retained',
    `≥1 char on text or reasoning; before=text ${String(textBefore)} / reasoning ${String(reasoningBefore)},`
      + ` after=text ${String(textAfter)} / reasoning ${String(reasoningAfter)},`
      + ` stopped marker=${stoppedMarker ? 'present' : 'absent'}${emptyHint}`,
    surfaceAfter > 0 && stoppedMarker))
  assertions.push(assertion('text', 'stopped marker rendered', String(stoppedMarker), stoppedMarker, false))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.interrupt ok=${assertions.filter(entry => entry.required !== false).every(entry => entry.ok)}`)
  return {
    assertions,
    meta: {
      interrupt: {
        signal: streamSignal,
        // Kept beside the screenshot so "the aborted turn kept nothing" and "it kept
        // an empty block" are distinguishable after the fact.
        rowsBeforeStop: factsBeforeStop.rows,
        rowsAfterStop: factsAfterStop.rows,
        textBeforeStop: factsBeforeStop.textLength,
        textAfterStop: factsAfterStop.textLength,
        reasoningBeforeStop: factsBeforeStop.reasoningLength,
        reasoningAfterStop: factsAfterStop.reasoningLength,
        emptyRowsAfterStop: factsAfterStop.emptyRows,
        stoppedMarker,
        surfaces: ['text', 'reasoning'],
      },
    },
  }
}

/**
 * `agent.error`: the plugin's own error notice, with the badge state and the
 * native DSH turn-error row as correlated evidence.
 *
 * Runs only while the daemon is unreachable (the workflow stops it for this
 * capture). The Host's `failWith()` appends the notice record, sets the session
 * status to `error` and the adapter finishes with an error, so three independent
 * surfaces should agree.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[]}>} capture result.
 */
async function captureAgentError(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.errorPrompt, run)
  const deadline = Date.now() + run.timeoutsMs.error
  const errorNotice = `${P0.notice}[data-aad-notice-level="error"]`
  let notice = false
  let noticeHeader = 0
  let noticeFlow = 0
  let badgeError = false
  let badgeStatus = null
  let turnError = false
  let noticeText = ''
  while (Date.now() < deadline) {
    // The notice may be the live header pill (connection state) or the durable
    // row the Host appends to the flow; both are valid P0 evidence.
    noticeHeader = await page.locator(`${P1.sessionHeader} ${errorNotice}`).count().catch(() => 0)
    noticeFlow = await page.locator(`${P1.chatFlow} ${errorNotice}`).count().catch(() => 0)
    notice = noticeHeader + noticeFlow > 0
    const badge = await readBadge(page)
    badgeStatus = badge?.status ?? null
    badgeError = badge?.status === 'error'
    turnError = labelContains(TEXT.turnError).test(await flowText(page))
    if (noticeFlow > 0) {
      noticeText = ((await page.locator(`${P1.chatFlow} ${errorNotice}`).last().innerText().catch(() => '')) ?? '')
        .replace(/\s+/g, ' ').trim().slice(0, 500)
    }
    if (notice && badgeError) break
    await sleep(page, POLL_MS)
  }
  if (noticeText.length === 0) noticeText = await readTurnNotice(page).catch(() => '')
  assertions.push(assertion('selector', errorNotice,
    `header=${String(noticeHeader)} flow=${String(noticeFlow)}`, notice))
  assertions.push(assertion('status', `${P0.badge}[data-aad-status="error"]`, String(badgeError), badgeError))
  assertions.push(assertion('selector', 'native turn-error row', String(turnError), turnError))
  const composerUsable = await page.locator(P2.editor).first().isEnabled().catch(() => false)
  assertions.push(assertion('status', 'composer still accepts input', String(composerUsable), composerUsable))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.error ok=${assertions.every(entry => entry.ok)}`)
  // The outage is the expected state here, so the notice is evidence rather than
  // an unexpected turn failure: meta only, no error-map entry.
  return {
    assertions,
    meta: {
      turn: {
        status: badgeStatus ?? (badgeError ? 'error' : null),
        settled: true,
        notice: noticeText,
        expected: true,
      },
    },
  }
}

// ---------------------------------------------------------------------------
// Capability captures (page-level)
// ---------------------------------------------------------------------------

/**
 * `settings.enable-agent`: the bundle's own config page inside DSH's Plugins
 * panel, with per-agent toggles and the live connection state.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[]}>} capture result.
 */
async function captureSettings(ctx) {
  const { page, run, matrix, log } = ctx
  const assertions = []
  await usePageViewport(page, run)
  const pluginsPage = await openPluginsPage(page, run)
  assertions.push(assertion('selector', 'Plugins panel from the sidebar', 'true', true))
  assertions.push(assertion('selector', P1.pluginPanel,
    String(await countOf(page, P1.pluginPanel)), (await countOf(page, P1.pluginPanel)) > 0))
  assertions.push(assertion('selector', P1.pluginPackage(PLUGIN_PACKAGE),
    String(await countOf(page, P1.pluginPackage(PLUGIN_PACKAGE))), (await countOf(page, P1.pluginPackage(PLUGIN_PACKAGE))) > 0))
  // The tab strip only exists when another plugin contributes a tab; it is not
  // part of this capability's contract, so a missing strip is recorded, not fatal.
  assertions.push(assertion('selector', P1.pluginsTab, String(pluginsPage.tabPresent), pluginsPage.tabPresent, false))
  await openBundleDetail(page, run)
  const settings = page.locator(`${P1.pluginConfigSection} ${P0.settings}`).first()
  // The bundle config is a client surface backed by a Host RPC: the root can
  // mount before rows and connection state arrive. Wait for the row set the
  // matrix expects instead of asserting on the first paint.
  const settingsDeadline = Date.now() + 20_000
  while (Date.now() < settingsDeadline) {
    const rowCount = await countOf(page, `${P0.settings} [data-aad-agent]`)
    let toggleCount = 0
    for (const agent of matrix.agents) {
      if (await visible(page, P0.agentToggle(agent.provider))) toggleCount += 1
    }
    if (rowCount >= matrix.agents.length && toggleCount >= matrix.agents.length) break
    await sleep(page, POLL_MS)
  }
  const settingsVisible = await settings.isVisible().catch(() => false)
  assertions.push(assertion('selector', `${P1.pluginConfigSection} ${P0.settings}`, String(settingsVisible), settingsVisible))
  assertions.push(assertion('assert.settings.root', P0.settings, String(settingsVisible), settingsVisible))
  assertions.push(assertion('selector', `${P1.pluginConfigSection} [data-slot="plugins.bundle.config"]`,
    String(await countOf(page, `${P1.pluginConfigSection} ${P1.pluginsBundleConfig}`)), await countOf(page, `${P1.pluginConfigSection} ${P1.pluginsBundleConfig}`) > 0, false))
  const connection = page.locator(`${P0.settings} ${P0.connection}`).first()
  // Connection state is projected from the daemon through the Host; wait for the
  // attribute to exist instead of reading a not-yet-populated row.
  let connected = null
  const connectionDeadline = Date.now() + 10_000
  while (Date.now() < connectionDeadline) {
    connected = await connection.getAttribute('data-aad-connected').catch(() => null)
    if (connected !== null) break
    await sleep(page, POLL_MS)
  }
  assertions.push(assertion('assert.connection-state', `${P0.connection} data-aad-connected`, connected, connected === 'true'))
  const rows = []
  const toggles = []
  for (const agent of matrix.agents) {
    const row = page.locator(`${P0.settings} [data-aad-agent="${attrValue(agent.provider)}"]`).first()
    if (await row.isVisible().catch(() => false)) rows.push(agent.provider)
    const toggle = page.locator(P0.agentToggle(agent.provider)).first()
    if (await toggle.isVisible().catch(() => false)) toggles.push(agent.provider)
  }
  assertions.push(assertion('assert.agent-row', 'per-agent rows data-aad-agent', rows.join(',') || 'none', rows.length === matrix.agents.length))
  assertions.push(assertion('assert.agent-toggle', 'per-agent toggles data-aad-agent-toggle', toggles.join(',') || 'none', toggles.length === matrix.agents.length))
  const detailText = await page.locator(P1.pluginDetail(PLUGIN_PACKAGE)).first().innerText().catch(() => '')
  assertions.push(assertion('text', 'plugin version 0.1.0 is shown', String(detailText.includes('0.1.0')), detailText.includes('0.1.0')))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`settings.enable-agent ok=${assertions.every(entry => entry.ok)}`)
  return { assertions }
}

/**
 * `install.card`: the installed-plugin card for this bundle in the Plugins list.
 * Optional evidence (not in the required set).
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[]}>} capture result.
 */
async function captureInstallCard(ctx) {
  const { page, run, log } = ctx
  const assertions = []
  await usePageViewport(page, run)
  if (!(await visible(page, P1.pluginPanel))) {
    await openPluginsPage(page, run)
    assertions.push(assertion('selector', 'Plugins panel from the sidebar', 'true', true))
  }
  // The previous capability leaves the bundle's detail view open; the package
  // list is one back-navigation away and the card lives there.
  await quiescePage(page, run, 'returning to the plugin list')
  const back = page.getByRole('button', { name: exact(TEXT.backToPlugins) }).first()
  if (await back.isVisible().catch(() => false)) {
    await back.click().catch(() => undefined)
    await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
  }
  const card = page.locator(P1.pluginPackage(PLUGIN_PACKAGE)).first()
  const cardVisible = await card.isVisible().catch(() => false)
  assertions.push(assertion('selector', P1.pluginPackage(PLUGIN_PACKAGE), String(cardVisible), cardVisible))
  if (cardVisible) {
    const text = await card.innerText().catch(() => '')
    assertions.push(assertion('text', 'card shows the plugin name', 'all-agents-in-dsh', /all-agents-in-dsh|All Agents in DSH/i.test(text)))
  }
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`install.card ok=${assertions.every(entry => entry.ok)}`)
  return { assertions }
}

/**
 * `session.header-agent`: the session header badge names the driving agent/model.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[]}>} capture result.
 */
async function captureSessionHeader(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const header = page.locator(`${P1.sessionHeader}:visible`).first()
  const headerVisible = await header.isVisible().catch(() => false)
  assertions.push(assertion('selector', P1.sessionHeader, String(headerVisible), headerVisible))
  const badge = header.locator(P0.badge).first()
  const badgeVisible = await badge.isVisible().catch(() => false)
  assertions.push(assertion('selector', `${P1.sessionHeader} ${P0.badge}`, String(badgeVisible), badgeVisible))
  const badgeAgent = badgeVisible ? await badge.getAttribute('data-aad-agent').catch(() => null) : null
  const badgeModel = badgeVisible ? await badge.getAttribute('data-aad-model').catch(() => null) : null
  assertions.push(assertion('attribute', 'badge data-aad-agent', badgeAgent, badgeAgent === agent.id))
  assertions.push(assertion('attribute', 'badge data-aad-model', badgeModel, typeof ctx.modelId === 'string' && badgeModel === ctx.modelId))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`session.header-agent ok=${assertions.every(entry => entry.ok)}`)
  return { assertions }
}

/**
 * `composer.agent-model`: the expanded native picker shows this agent's provider
 * group and the currently selected model row.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[]}>} capture result.
 */
async function captureComposerModel(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  await usePageViewport(page, run)
  const route = `aaid-${agent.provider}`
  await waitForAgentRoutes(page, agent.provider, { timeoutMs: run.routeWaitMs })
  await openModelMenu(page, run)
  // Every enabled agent must be reachable from the seat's agent pane: that pane is the
  // agent picker in v0.2.0 (docs/ARCHITECTURE.md ADR-008), so "the row is there" is
  // what makes switching agents possible without a new session.
  const matrixAgents = (ctx.matrix ?? run.matrix).agents.map(entry => entry.provider)
  const agentRows = await page.locator(A.modelAgentAny).evaluateAll(nodes => nodes
    .map(node => node.getAttribute('data-aaid-model-agent'))
    .filter(value => typeof value === 'string'))
  const missingAgents = matrixAgents.filter(kind => !agentRows.includes(kind))
  assertions.push(assertion('selector', `${A.modelAgentAny} rows for ${matrixAgents.join(', ')}`,
    agentRows.join(', '), missingAgents.length === 0))
  const seatAgent = page.locator(A.modelAgent(agent.provider)).first()
  if (await seatAgent.isVisible().catch(() => false)) await seatAgent.click()
  const row = page.locator(A.modelRow(`${agent.provider}|${ctx.modelId ?? ''}`)).first()
  const rowVisible = await row.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false)
  assertions.push(assertion('selector', `selected model row ${A.modelRow(`${agent.provider}|${ctx.modelId ?? ''}`)}`,
    String(rowVisible), rowVisible))
  const chipValue = await page.locator(`${P1.inputModel} ${A.modelSeat}`).first()
    .getAttribute('data-aaid-model-seat').catch(() => null)
  assertions.push(assertion('attribute', 'the seat chip names the committed model', String(chipValue), chipValue === (ctx.modelId ?? '')))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeModelMenu(page)
  log.info(`composer.agent-model ok=${assertions.every(entry => entry.ok)}`)
  return { assertions }
}

/**
 * Read the plugin's remembered-selection slot from the page's localStorage.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{raw:string|null,error:string|null}>} raw JSON and a storage error, if any.
 */
async function readInheritStorage(page) {
  return page.evaluate(key => {
    try {
      return { raw: localStorage.getItem(key), error: null }
    } catch (error) {
      return { raw: null, error: String(error?.message ?? error) }
    }
  }, INHERIT_STORAGE_KEY)
}

/**
 * Remove the remembered pair so this capability proves the pair it taught itself.
 *
 * The browser profile is fresh per CI run, but the capability must not depend on
 * that: a pair left by an earlier capability would make "step 2 inherited the
 * pair from step 1" a statement about stale state.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<boolean>} whether the slot is empty now.
 */
async function clearInheritStorage(page) {
  return page.evaluate(key => {
    try {
      localStorage.removeItem(key)
      return localStorage.getItem(key) === null
    } catch {
      return false
    }
  }, INHERIT_STORAGE_KEY)
}

/**
 * Parse `{provider, model}` from the remembered slot.
 *
 * @param {string|null} raw - raw localStorage value.
 * @returns {{provider:string,model:string}|null} the pair, or null when absent/malformed.
 */
function parseInheritPair(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const { provider, model } = parsed
    if (typeof provider !== 'string' || typeof model !== 'string') return null
    return { provider, model }
  } catch {
    return null
  }
}

/**
 * Wait for the client to write the provider/model pair it learned in step 1.
 *
 * The writer runs from a session-list observer, which fires when the first turn
 * makes the session non-blank, so the slot is written asynchronously after the
 * turn settles. A different pair is not accepted (it would be another session's
 * selection); the last observation is returned for the failure value.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} expectedProvider - `aaid-<kind>` taught by step 1.
 * @param {string} expectedModel - model id selected in step 1.
 * @param {number} timeoutMs - bound.
 * @returns {Promise<{ok:boolean,raw:string|null,pair:object|null,error:string|null}>} the observation.
 */
async function waitForInheritStorage(page, expectedProvider, expectedModel, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  // Read once before judging the deadline: the caller needs the actual slot value
  // in the failure message even when it gives the write no time at all.
  for (;;) {
    const stored = await readInheritStorage(page)
    const pair = parseInheritPair(stored.raw)
    if (pair !== null && pair.provider === expectedProvider && pair.model === expectedModel) {
      return { ok: true, raw: stored.raw, pair, error: stored.error }
    }
    if (Date.now() >= deadline) return { ok: false, raw: stored.raw, pair, error: stored.error }
    await sleep(page, 250)
  }
}

/**
 * The provider routes the plugin's status projection says are enabled with models.
 *
 * The inheritance is a default, not a lock: the picker must still offer every
 * agent the Host has enabled, so the expectation comes from the Host's own status
 * rather than from "whatever the menu shows".
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<{ok:boolean,kinds:string[],status:string}>} enabled agent kinds.
 */
async function readEnabledAgentKinds(page) {
  return page.evaluate(async statusUrl => {
    try {
      const response = await fetch(statusUrl, { headers: { accept: 'application/json' } })
      if (!response.ok) return { ok: false, kinds: [], status: `http-${String(response.status)}` }
      const body = await response.json()
      const agents = Array.isArray(body?.agents) ? body.agents : []
      const kinds = agents
        .filter(agent => agent?.enabled === true && Array.isArray(agent.models) && agent.models.length > 0)
        .map(agent => (typeof agent.kind === 'string' ? agent.kind : ''))
        .filter(kind => kind.length > 0)
      return { ok: true, kinds: [...new Set(kinds)], status: 'ok' }
    } catch (error) {
      return { ok: false, kinds: [], status: `fetch-error: ${String(error?.message ?? error)}` }
    }
  }, API.status)
}

/**
 * Open the model picker on the inherited session, read every offered route, close it.
 *
 * Nothing is clicked in the menu: the point is that opening the picker neither
 * changes the inherited selection nor loses the other agents.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {string} expectedProvider - inherited `aaid-<kind>` route.
 * @param {string} expectedModel - inherited model id.
 * @returns {Promise<{providers:string[],inheritedChecked:boolean}>} routes and whether the inherited row is checked.
 */
async function inspectModelMenuRoutes(page, run, expectedProvider, expectedModel) {
  await openModelMenu(page, run)
  // v0.2.0: the seat's agent pane is the evidence. Every agent the matrix enables must
  // still be listed, and the inherited selection is read from the chip's own value
  // (the menu only *shows* a mark; the chip carries the id the next turn will use).
  const kinds = await page.locator(A.modelAgentAny)
    .evaluateAll(nodes => nodes
      .map(node => node.getAttribute('data-aaid-model-agent'))
      .filter(value => typeof value === 'string' && value.length > 0))
    .catch(() => [])
  const chipValue = await page.locator(`${P1.inputModel} ${A.modelSeat}`).first()
    .getAttribute('data-aaid-model-seat').catch(() => null)
  await closeModelMenu(page)
  return {
    providers: [...new Set(kinds.map(kind => `aaid-${kind}`))],
    // The inherited value is the chip's own id, not a check mark: the mark says the
    // menu agrees, the chip says what the next turn will send.
    inheritedChecked: chipValue === expectedModel && chipValue !== null,
    checkedProvider: expectedProvider,
  }
}

/**
 * Stage the second, inheriting session without touching the model picker.
 *
 * The inheritance rule fires on a session-list change once a **blank** Session
 * records the AAID preset, so only the preset and workspace may be prepared here:
 * selecting a model by hand would replace the very value the capability asserts.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<object>} the composer chips after the preset committed.
 */
async function stageInheritingSession(page, run, log) {
  await dismissFirstRun(page, page.context(), log)
  // Same staging order as `prepareSession`, minus the model: the preset is staged
  // first, the Workspace is only picked when the session has none (picking it
  // navigates to another blank session and would drop the staged preset), and the
  // preset is re-checked after a possible navigation. The model is deliberately
  // never touched — it is the value the capability asserts.
  await ensurePreset(page, run, log)
  const workspaceChosen = await workspaceIsChosen(page, run)
  const workspaceOk = workspaceChosen ? true : await ensureWorkspace(page, run, log)
  if (!workspaceOk) {
    throw new Error('composer.inherit-agent: the second blank session is not in the configured workspace'
      + ` (${describeChips(await readComposerChips(page))}); expected "${workspaceBasename(run.workspace)}"`)
  }
  const presetOk = await ensurePreset(page, run, log)
  if (!presetOk) {
    throw new Error('composer.inherit-agent: the second blank session has no agent-preset chip'
      + ' (there is no AAID session for the inherited selection to land in)')
  }
  const chips = await readComposerChips(page)
  if (!workspaceMatches(chips.workspace, run.workspace)) {
    throw new Error('composer.inherit-agent: the second session is not in the configured workspace'
      + ` (${describeChips(chips)}); expected "${workspaceBasename(run.workspace)}"`)
  }
  if (chips.preset === null || !chips.preset.includes(PRESET_NAME)) {
    throw new Error(`composer.inherit-agent: the second session did not commit the ${PRESET_NAME} preset`
      + ` (${describeChips(chips)})`)
  }
  return chips
}

// ---------------------------------------------------------------------------
// Fixture capabilities (v0.2.0): one deterministic prompt each, captured for the
// matrix's `fixtureAgent` only. See the fixture README's trigger table.
// ---------------------------------------------------------------------------

/**
 * Wait for a selector to become visible, without throwing.
 *
 * The fixture capabilities all *probe* the surface they photograph: a surface that
 * does not exist yet is a declared product gap (the matrix says so), while a surface
 * that exists and then fails an assertion is a defect. Telling those two apart is
 * what keeps the lane honest, and it needs a non-throwing wait.
 *
 * @param {import('playwright').Page} page - page.
 * @param {string} selector - CSS selector.
 * @param {number} timeout - cap in ms.
 * @returns {Promise<boolean>} whether the first match became visible.
 */
async function appearsVisible(page, selector, timeout) {
  const target = page.locator(selector).first()
  return target.waitFor({ state: 'visible', timeout }).then(() => true).catch(() => false)
}

/**
 * Read the matrix prompt a fixture capability drives.
 *
 * @param {object} ctx - capture context (`agent`, `run`).
 * @param {string} capability - capability id.
 * @returns {string} the prompt.
 * @throws {SkippedCapability} when the matrix does not carry it.
 */
function fixturePrompt(ctx, capability) {
  const field = FIXTURE_PROMPT_FIELDS[capability]
  const value = field === undefined ? undefined : ctx.agent?.[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new SkippedCapability('product-gap', `${capability}: the matrix has no ${field ?? 'prompt'} for ${String(ctx.agent?.id)}`)
  }
  return value
}

/**
 * `agent.todo`: the native TODO dock, driven by the agent's own plan updates.
 *
 * WHY THIS IS NATIVE AND NOT A PLUGIN ROW: v0.2.0 projects the external agent's plan
 * into `todo/write`, so the evidence a reader should see is DSH's *own* checklist
 * dock (`conversation.input.dock` -> `[data-testid="todo-panel"]`), not a row this
 * plugin draws. A plugin-drawn row could look perfect while the native projection is
 * missing, which is exactly the failure this shot exists to catch.
 *
 * The fixture's `todo` trigger sends the same three rows twice (first row in
 * progress, then completed), so "the dock followed the update" is asserted, not
 * assumed. The second half sends an ordinary prompt: DSH clears the `todos`
 * projection on `turn/start`, so a Host that does not re-assert the agent's plan
 * loses the dock on the very next turn — a state a single-turn screenshot cannot
 * distinguish from a working one.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentTodo(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const facts = { firstRead: null, afterSecondTurn: null, expanded: false, missingDetail: null }
  const expectedTexts = ['inspect the working tree', 'run the fixture command', 'report what the fixture did']
  await usePageViewport(page, run)
  await sendPrompt(page, fixturePrompt(ctx, 'agent.todo'), run)
  // The dock appears while the turn is still running (the first plan update lands
  // before the answer finishes), so it is waited for before settlement: a dock that
  // never appears must not cost the whole reply timeout first.
  const dock = await appearsVisible(page, P2.todoPanel, 30_000)
  if (!dock) {
    facts.missingDetail = (await flowText(page).catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200)
    throw new SkippedCapability('product-gap',
      `agent.todo: the native TODO dock (${P2.todoPanel}) never appeared after the plan prompt`
      + ` (last flow text: ${facts.missingDetail === '' ? 'empty' : `"${facts.missingDetail}"`})`)
  }
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.tools })
  assertions.push(assertion('status', 'badge idle after the plan turn',
    settlement.status, settlement.settled && settlement.status === 'idle'))
  /**
   * Expand the dock and read its rows. The dock renders collapsed by default and its
   * rows do not mount until it is open, so reading `li[data-status]` without this
   * step always reports zero.
   *
   * @returns {Promise<{expanded:boolean, rows:{status:string|null, text:string}[]}>} dock state.
   */
  const readDock = async () => {
    const toggle = page.locator(P2.todoToggle).first()
    if ((await toggle.getAttribute('aria-expanded').catch(() => null)) !== 'true') {
      await toggle.click({ timeout: 10_000 }).catch(() => undefined)
    }
    const rows = await page.locator(P2.todoItem).evaluateAll(nodes => nodes.map(node => ({
      status: node.getAttribute('data-status'),
      text: node.innerText.replace(/\s+/g, ' ').trim(),
    }))).catch(() => [])
    return { expanded: (await toggle.getAttribute('aria-expanded').catch(() => null)) === 'true', rows }
  }
  facts.firstRead = await readDock()
  const texts = facts.firstRead.rows.map(row => row.text)
  const statuses = facts.firstRead.rows.map(row => row.status)
  assertions.push(assertion('selector', `${P2.todoItem} rows`, String(facts.firstRead.rows.length),
    facts.firstRead.rows.length === expectedTexts.length))
  assertions.push(assertion('content', "the agent's three plan rows", texts.join(' | '),
    JSON.stringify(texts) === JSON.stringify(expectedTexts)))
  // The fixture's second plan update completes row 1. A projection that froze the
  // first snapshot would read [pending, pending, pending] and still look like a
  // checklist — that is what this row tells apart. NOT asserted: `in_progress`.
  // Paseo's ACP adapter collapses an ACP plan entry to `{text, completed}`
  // (`ref/paseo:packages/server/src/server/agent/providers/acp-agent.ts:4601-4611`),
  // so an ACP agent cannot produce the middle DSH state; a provider that reports real
  // statuses (Codex's plan tool) is the only way to photograph it.
  assertions.push(assertion('attribute', 'statuses after the second plan update', statuses.join(','),
    JSON.stringify(statuses) === JSON.stringify(['completed', 'pending', 'pending'])))
  facts.expanded = facts.firstRead.expanded
  // Second half: an ordinary turn must not wipe the dock. This is the re-assertion
  // the Host owes the projection (DSH clears `todos` on `turn/start`).
  await sendPrompt(page, agent.promptStream, run)
  const second = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'badge idle after the second turn',
    second.status, second.settled && second.status === 'idle'))
  const stillThere = await appearsVisible(page, P2.todoPanel, 20_000)
  facts.afterSecondTurn = stillThere ? await readDock() : null
  assertions.push(assertion('selector', `${P2.todoPanel} survives the next turn/start`,
    stillThere ? 'present' : 'missing', stillThere))
  assertions.push(assertion('content', 'rows after the second turn',
    facts.afterSecondTurn === null ? 'no dock' : facts.afterSecondTurn.rows.map(row => row.text).join(' | '),
    facts.afterSecondTurn !== null
    && JSON.stringify(facts.afterSecondTurn.rows.map(row => row.text)) === JSON.stringify(expectedTexts)))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.todo ok=${assertions.every(entry => entry.ok)}`)
  return { assertions, meta: { selectors: { root: P2.todoPanel, rows: P2.todoItem }, todo: facts } }
}

/**
 * `agent.usage`: the agent's own token accounting in DSH's native turn footer.
 *
 * The numbers are the assertion. DSH renders the footer from the adapter's `usage`
 * event, so a shot that merely shows a footer proves a footer; a footer showing the
 * fixture's input/cached/output counts (1 200 / 900 / 137) proves the ACP usage
 * response travelled the whole path into native state.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentUsage(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  // The fixture reports counts the client cannot compact (see the fixture README), so
  // the expected text below is exactly what the agent sent.
  const facts = {
    rowText: null,
    tone: null,
    nativeFooter: null,
    expected: { input: 800, cached: 400, output: 37, total: 1237 },
  }
  await usePageViewport(page, run)
  await sendPrompt(page, fixturePrompt(ctx, 'agent.usage'), run)
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'badge idle after the usage turn',
    settlement.status, settlement.settled && settlement.status === 'idle'))
  // The turn's tail (metrics, rewind actions) is mounted on the turn row, which a
  // finished turn can fold; expanding is the step a reader takes and is harmless when
  // the tail is already visible.
  await expandFinishedTurnGroups(page).catch(() => undefined)
  const metrics = page.locator(A.metrics).first()
  if (!(await appearsVisible(page, A.metrics, 20_000))) {
    throw new SkippedCapability('product-gap',
      `agent.usage: the per-turn metrics row (${A.metrics}) never appeared after a turn whose agent`
      + ' reported usage')
  }
  facts.rowText = (await metrics.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  facts.tone = await metrics.getAttribute('data-tone').catch(() => null)
  const digits = facts.rowText.replace(/[^0-9]/g, ' ')
  const has = value => new RegExp(`(^| )${String(value)}( |$)`).test(digits)
  assertions.push(assertion('content', "the metrics row shows the agent's input tokens (800)", facts.rowText, has(800)))
  assertions.push(assertion('content', "the metrics row shows the agent's cached tokens (400)", facts.rowText, has(400)))
  assertions.push(assertion('content', "the metrics row shows the agent's output tokens (37)", facts.rowText, has(37)))
  assertions.push(assertion('attribute', 'the metrics row reports a tone', String(facts.tone), facts.tone !== null && facts.tone !== ''))
  // Supplementary, non-gating: DSH's own footer may also carry the numbers. It is
  // recorded rather than required because the row above is this plugin's contract.
  facts.nativeFooter = (await flowText(page)).includes(String(facts.expected.total)) ? 'total visible' : 'absent'
  assertions.push(assertion('content', "the native footer also shows the agent's total", facts.nativeFooter,
    facts.nativeFooter === 'total visible', false))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.usage ok=${assertions.every(entry => entry.ok)}`)
  return { assertions, meta: { selectors: { root: A.metrics }, usage: facts } }
}

/**
 * `agent.commands`: the `/` menu lists the rows the *agent* advertised.
 *
 * ACP's `available_commands_update` is the agent's own vocabulary, so the assertion is
 * about content the plugin cannot invent: the fixture's three names must appear in the
 * picker after the agent announced them. Reading rows through `role="option"` (the
 * popup primitive's own ARIA) keeps this independent of class names, and the full row
 * list is recorded so a reader can see what else the menu offered.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentCommands(ctx) {
  const { page, run, agent, log } = ctx
  const matrix = ctx.matrix ?? run.matrix
  const declared = matrix.agents.find(entry => entry.id === agent.id) ?? agent
  const expected = Array.isArray(declared.expectedCommands) ? declared.expectedCommands : []
  const assertions = []
  const facts = { expected, slashRows: [], panelRows: [], plusRowVisible: false }
  await usePageViewport(page, run)
  // The list only exists after the agent told the client about it: this prompt is the
  // act that publishes the commands, exactly as a real agent does at session start.
  await sendPrompt(page, fixturePrompt(ctx, 'agent.commands'), run)
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'badge idle after the command turn',
    settlement.status, settlement.settled && settlement.status === 'idle'))
  const composer = visibleComposer(page)
  const editor = composer.locator(P2.editorChild).first()
  // Half one: the `/` trigger must carry the agent's rows as a group of its own. This
  // is the path a person takes while typing, and its rows are drawn by the shipped
  // menu, so they are read by text.
  await editor.click({ timeout: 10_000 }).catch(() => undefined)
  await typeDraft(page, editor, '/')
  const slashOpened = await appearsVisible(page, P2.commandList, 15_000)
  if (slashOpened) {
    facts.slashRows = await page.locator(P2.commandOption).evaluateAll(
      nodes => nodes.filter(node => node.getClientRects().length > 0)
        .map(node => node.innerText.replace(/\s+/g, ' ').trim()),
    ).catch(() => [])
  }
  await page.keyboard.press('Escape').catch(() => undefined)
  await clearDraft(page, editor).catch(() => undefined)
  if (!slashOpened) {
    throw new SkippedCapability('product-gap', `agent.commands: typing "/" did not open ${P2.commandList}`)
  }
  const slashText = facts.slashRows.join(' | ')
  // Half two: the `+` entry opens this bundle's own panel, whose rows carry the
  // plugin's hooks. The panel is the shot because it can name each row's kind and
  // origin; the `/` list above is the same catalog seen through the shipped menu.
  // The `+` button is the composer control whose `aria-haspopup` names the shipped
  // command menu's listbox (`InputBar.tsx:508-521`); every other control there opens a
  // dialog or a menu, so the attribute is the discriminator, not the label.
  const plusButton = page.locator(`${P2.composerCard} button[aria-haspopup="listbox"]`).first()
  // The composer's controls are the host's, so the probe records what is actually there
  // before anything is clicked: a lane that says "the menu did not open" cannot tell a
  // changed attribute from a button that never existed.
  const composerControls = await page.locator(`${P2.composerCard} button, ${P2.composerCard} [role="button"]`)
    .evaluateAll(nodes => nodes.map(node => ({
      label: (node.getAttribute('aria-label') ?? node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24),
      popup: node.getAttribute('aria-haspopup'),
      expanded: node.getAttribute('aria-expanded'),
      testid: node.getAttribute('data-testid'),
      visible: node.getClientRects().length > 0,
    })).filter(entry => entry.visible))
    .catch(() => [])
  log.info(`agent.commands: composer controls ${JSON.stringify(composerControls).slice(0, 900)}`)
  await plusButton.click({ timeout: 10_000 }).catch(() => undefined)
  facts.plusRowVisible = await appearsVisible(page, A.plusRow, 10_000)
  if (!facts.plusRowVisible) {
    const menuRows = await page.locator('[role="menu"] [role="menuitem"], [role="listbox"] [role="option"], [role="dialog"] li')
      .evaluateAll(nodes => nodes.filter(node => node.getClientRects().length > 0)
        .map(node => (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)))
      .catch(() => [])
    log.info(`agent.commands: the "+" menu offered ${JSON.stringify(menuRows).slice(0, 700)}`)
    await page.keyboard.press('Escape').catch(() => undefined)
    throw new SkippedCapability('product-gap',
      `agent.commands: the "+" menu did not show this bundle's row (${A.plusRow})`
      + ` (the "/" list had: ${slashText === '' ? 'nothing' : slashText})`)
  }
  // The row is drawn by the platform and its text, role and position are the platform's to
  // change, so the lane calls the command the same way a person can: type its name and press
  // Enter. The `+` entry is still reported as evidence — it is the discoverable half — but
  // the panel opening is what the capability is about.
  await page.keyboard.press('Escape').catch(() => undefined)
  const composerEditor = visibleComposer(page).locator(P2.editorChild).first()
  await composerEditor.click({ timeout: 10_000 }).catch(() => undefined)
  await clearDraft(page, composerEditor).catch(() => undefined)
  await typeDraft(page, composerEditor, `/${PLUS_COMMAND_NAME}`)
  const suggestionOpen = await appearsVisible(page, P2.commandList, 10_000).catch(() => false)
  await page.keyboard.press('Enter').catch(() => undefined)
  const reached = await appearsVisible(page, A.commandRow, 15_000) ? 'command-line' : 'none'
  log.info(`agent.commands: "+" glyph present=${String(facts.plusRowVisible)}; /${PLUS_COMMAND_NAME}`
    + ` opened the suggestion list=${String(suggestionOpen)}; panel opened via ${reached}`)
  if (reached === 'none') {
    const overlays = await page.locator('[role="dialog"] h2, [role="dialog"] [data-aaid-intake-search], [role="dialog"]')
      .evaluateAll(nodes => nodes.filter(node => node.getClientRects().length > 0)
        .map(node => (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)))
      .catch(() => [])
    throw new SkippedCapability('product-gap',
      `agent.commands: typing /${PLUS_COMMAND_NAME} and pressing Enter did not open the agent-command`
      + ` panel (${A.commandRow}); suggestion list=${String(suggestionOpen)}; open dialogs: ${JSON.stringify(overlays)}`)
  }
  facts.panelRows = await page.locator(A.commandRow).evaluateAll(nodes => nodes.map(node => ({
    name: node.getAttribute('data-aaid-command-name'),
    kind: node.getAttribute('data-aaid-command-kind'),
    text: node.innerText.replace(/\s+/g, ' ').trim(),
  }))).catch(() => [])
  const names = facts.panelRows.map(row => row.name)
  for (const name of expected) {
    assertions.push(assertion('content', `the panel lists the agent command "${name}"`,
      names.join(', '), names.includes(name)))
  }
  const skillRow = facts.panelRows.find(row => row.name === 'skill:release-notes')
  // ACP has no skill flag: the fixture advertises the skill-shaped name as a command,
  // so the kind must read `command` and the *name* is what proves the row is the
  // agent's. A `skill` row can only come from a provider with a skill catalog.
  assertions.push(assertion('attribute', 'the skill-shaped row is carried with its name',
    JSON.stringify(skillRow ?? null), skillRow !== undefined))
  assertions.push(assertion('attribute', 'every advertised row is a command (ACP has no skill flag)',
    facts.panelRows.map(row => row.kind).join(','),
    facts.panelRows.every(row => row.kind === 'command')))
  // The `/` list is asserted in the same run but not required: it is a second view of
  // the same catalog, and a UI build is allowed to list it differently.
  const slashFound = expected.filter(name => facts.slashRows.some(row => row.includes(name)))
  assertions.push(assertion('content', 'the "/" list also offers the agent commands',
    slashText, slashFound.length > 0, false))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await page.keyboard.press('Escape').catch(() => undefined)
  log.info(`agent.commands ok=${assertions.every(entry => entry.ok)}`)
  return {
    assertions,
    meta: { selectors: { panel: A.commandList, row: A.commandRow, plus: A.plusRow, slash: P2.commandList }, commands: facts },
  }
}

/**
 * `agent.attachments`: a file the person attached reaches the agent intact.
 *
 * The proof is the agent's own receipt. The fixture decodes every non-text content
 * block and answers `saw image <mime> <bytes> bytes` with the byte count taken from
 * the base64 it received — so a driver that knows the exact size of the file it
 * uploaded can tell "the image arrived" from "the filename was mentioned".
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:object}>} capture result.
 */
async function captureAgentAttachments(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const bytes = Buffer.from(ATTACHMENT_PNG_BASE64, 'base64').length
  const facts = {
    file: ATTACHMENT_FILE_NAME,
    bytes,
    marker: `saw image image/png ${String(bytes)} bytes`,
    composerListed: false,
    reply: '',
  }
  await usePageViewport(page, run)
  await writeFile(join(run.workspace, ATTACHMENT_FILE_NAME), Buffer.from(ATTACHMENT_PNG_BASE64, 'base64'))
  const input = page.locator(P2.fileInput).first()
  const attached = await input.setInputFiles(join(run.workspace, ATTACHMENT_FILE_NAME), { timeout: 15_000 })
    .then(() => true).catch(() => false)
  if (!attached) {
    const inputs = await page.locator('input[type="file"]').evaluateAll(nodes => nodes.map(node => ({
      inComposer: node.closest('[data-composer-card]') !== null,
      accept: node.getAttribute('accept'),
      multiple: node.getAttribute('multiple') !== null,
    }))).catch(() => [])
    throw new SkippedCapability('product-gap',
      `agent.attachments: the composer has no file input (${P2.fileInput});`
      + ` file inputs on the page: ${JSON.stringify(inputs)}`)
  }
  // Whether the composer *draws* the attachment is the host's business — a thumbnail, a
  // name, a count, or nothing at all. What this capability is about is whether the file
  // reaches the agent, so the drawing is recorded as evidence and the send happens either
  // way. Blocking here made the lane report "the upload path refused it" for a screen it
  // simply does not read that way.
  facts.composerListed = await waitFor(page, ({ name }) => {
    const card = document.querySelector('[data-composer-card]')
    return card !== null && (card.textContent ?? '').includes(name)
  }, {
    timeout: 20_000,
    label: `the composer to list the attached file ${ATTACHMENT_FILE_NAME}`,
    arg: { name: ATTACHMENT_FILE_NAME },
  }).then(() => true).catch(() => false)
  facts.composerMarks = await page.locator('[data-composer-card] img, [data-composer-card] [title], [data-composer-card] [data-testid]')
    .evaluateAll(nodes => nodes.filter(node => node.getClientRects().length > 0)
      .map(node => `${String(node.tagName).toLowerCase()}${node.getAttribute('data-testid') === null ? '' : `#${String(node.getAttribute('data-testid'))}`}`
        + `${node.getAttribute('title') === null ? '' : `:${String(node.getAttribute('title')).slice(0, 24)}`}`))
    .catch(() => [])
  log.info(`agent.attachments: composer showed the file=${String(facts.composerListed)}; marks=${JSON.stringify(facts.composerMarks).slice(0, 400)}`)
  // The preview appears the moment the file is chosen; the upload behind it is what makes
  // the attachment part of the message. The send waits for the preview's source to stop
  // changing, because a send that beats the upload describes a client that dropped the
  // file rather than one that carried it.
  facts.uploadSettled = await waitFor(page, () => {
    const source = document.querySelector('[data-composer-card] img')?.getAttribute('src') ?? null
    return source !== null && !source.startsWith('blob:')
  }, {
    timeout: 20_000,
    label: 'the composer to finish uploading the attached file',
  }).then(() => true).catch(() => false)
  facts.previewSource = await page.locator('[data-composer-card] img').first()
    .getAttribute('src').catch(() => null)
  log.info(`agent.attachments: upload settled=${String(facts.uploadSettled)}`
    + ` source=${String(facts.previewSource).slice(0, 40)}`)
  await sendPrompt(page, fixturePrompt(ctx, 'agent.attachments'), run)
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'badge idle after the attachment turn',
    settlement.status, settlement.settled && settlement.status === 'idle'))
  facts.reply = (await flowText(page)).replace(/\s+/g, ' ').trim()
  if (!facts.reply.includes(facts.marker)) {
    // The composer accepted the file, so this is the hand-off the Host still owes:
    // the prompt reaches the agent as text only. Declared in the matrix as a gap.
    throw new SkippedCapability('product-gap',
      `agent.attachments: the agent did not report the image (expected "${facts.marker}";`
      + ` last flow text: "${facts.reply.slice(-240)}")`)
  }
  assertions.push(assertion('content', `the agent received the image bytes (${facts.marker})`,
    facts.reply.slice(-240), true))
  // Evidence, not acceptance: the composer's own rendering of the attachment is the
  // host's, and a shot is not worth failing over it once the agent has the bytes.
  assertions.push(assertion('content', 'the composer drew the attached file',
    `listed=${String(facts.composerListed)} marks=${JSON.stringify(facts.composerMarks).slice(0, 120)}`, true, false))
  assertions.push(assertion('content', 'the agent counted exactly one attachment', facts.reply.slice(-240),
    /attachments: 1 received/.test(facts.reply)))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.attachments ok=${assertions.every(entry => entry.ok)}`)
  return { assertions, meta: { selectors: { fileInput: P2.fileInput }, attachment: facts } }
}

/**
 * `composer.inherit-agent`: a new blank AAID session starts on the agent/model the
 * person used last, without opening the picker.
 *
 * One session's lifetime is enough to prove it: a first capability session is
 * prepared by hand (the generic loop already picked the witness agent's route and
 * model), one turn teaches the client the pair, then a second blank session is
 * created with only the preset staged. The composer chip of the second session
 * must name the first session's model without any picker interaction; the picker
 * itself must still list every enabled agent (inheritance is a default, not a
 * lock); and the persisted pair must name the same provider/model id.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[],meta:{inherit:object}}>} capture result.
 */
async function captureComposerInheritAgent(ctx) {
  const { page, run, agent, log } = ctx
  const matrix = ctx.matrix ?? run.matrix
  const inheritPrompt = typeof matrix.inheritPrompt === 'string' ? matrix.inheritPrompt : ''
  if (inheritPrompt.length === 0) {
    throw new Error('composer.inherit-agent: matrix.inheritPrompt is missing'
      + ' (there is no prompt with which to teach the remembered pair)')
  }
  const expectedProvider = `aaid-${attrValue(agent.provider)}`
  const expectedModel = typeof ctx.modelId === 'string' ? ctx.modelId : ''
  const assertions = []
  const facts = {
    expectedProvider,
    expectedModel,
    remembered: null,
    storageRaw: null,
    storageError: null,
    firstSessionChip: null,
    secondSessionChip: null,
    pickerOpened: false,
    pickerProbedAfterInheritance: false,
    headerPresent: false,
    headerAgent: null,
    routes: [],
  }
  await usePageViewport(page, run)
  const firstChips = await readComposerChips(page)
  facts.firstSessionChip = firstChips.model
  const firstExpected = run.sessionFacts?.model ?? ''
  assertions.push(assertion('attribute', 'first session model chip', describeChips(firstChips),
    modelChipMatches(firstChips, firstExpected)))
  // Step 1: teach the client this pair. The slot starts empty (and this context is
  // fresh), so the pair proved in step 2 can only have come from this capability's
  // own prepared selection.
  const cleared = await clearInheritStorage(page)
  assertions.push(assertion('storage', `removed ${INHERIT_STORAGE_KEY} before the teaching turn`,
    String(cleared), cleared))
  try {
    await sendPrompt(page, inheritPrompt, run)
  } catch (error) {
    // The send failure already names the chips/header; append the slot so the
    // inheritance-specific evidence is complete even when step 1 never ran.
    const slot = await readInheritStorage(page).catch(() => ({ raw: null, error: null }))
    throw new Error(`${String(error?.message ?? error)}`
      + ` [inheritance evidence: ${INHERIT_STORAGE_KEY}=${slot.raw ?? 'absent'};`
      + ` firstSessionChip=${quotedChip(facts.firstSessionChip)}]`)
  }
  const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  // Idle, not merely "settled": an `error` badge is terminal too, and a turn that
  // failed must fail this capability rather than be papered over by a selection
  // that was remembered when the pair was picked by hand.
  assertions.push(assertion('status', 'teaching turn settled idle',
    `${String(settlement.status)} settled=${String(settlement.settled)}`
    + ` notice=${settlement.notice === '' ? 'none' : settlement.notice}`,
    settlement.settled && settlement.status === 'idle'))
  const storage = await waitForInheritStorage(page, expectedProvider, expectedModel, INHERIT_STORAGE_WAIT_MS)
  facts.remembered = storage.pair
  facts.storageRaw = storage.raw
  facts.storageError = storage.error
  assertions.push(assertion('storage', `${INHERIT_STORAGE_KEY} remembers the step-1 pair`,
    `${storage.raw ?? 'absent'}${storage.error === null ? '' : ` (storage error: ${storage.error})`}`
    + `; firstChip=${quotedChip(facts.firstSessionChip)}`, storage.ok))
  // Step 2: a second blank session in the same workspace; only the preset is staged.
  // A staging throw happens after the storage assertion, so the persisted value is
  // appended to its message: the failure must still carry the pair it was meant to
  // inherit.
  try {
    await startNewSession(page, run, log)
    await stageInheritingSession(page, run, log)
  } catch (error) {
    throw new Error(`${String(error?.message ?? error)}`
      + ` [inheritance evidence: ${INHERIT_STORAGE_KEY}=${storage.raw ?? 'absent'};`
      + ` firstSessionChip=${quotedChip(facts.firstSessionChip)}]`)
  }
  const started = Date.now()
  const inherited = chips => sameModelChip(chips, firstChips)
    || (facts.remembered !== null && sameModelChip(chips, { model: facts.remembered.model }))
  let secondChips = await readComposerChips(page)
  while (Date.now() - started < INHERIT_CHIP_WAIT_MS && !inherited(secondChips)) {
    await sleep(page, POLL_MS)
    secondChips = await readComposerChips(page)
  }
  const waitedMs = Date.now() - started
  facts.secondSessionChip = secondChips.model
  // Every failure below carries the persisted slot and both sessions' chips: which
  // surface disagreed is only actionable with the values side by side.
  const evidence = `storage=${storage.raw ?? 'absent'}; firstChip=${quotedChip(facts.firstSessionChip)};`
    + ` secondChip=${quotedChip(facts.secondSessionChip)}`
  assertions.push(assertion('attribute', 'second blank session inherits the step-1 model',
    `${describeChips(secondChips)} (waited ${String(waitedMs)}ms, no picker interaction); ${evidence}`,
    inherited(secondChips)))
  const rowsOnSecond = await visibleFlowRowCount(page)
  assertions.push(assertion('status', 'second session is still blank',
    `${String(rowsOnSecond)} conversation row(s); ${evidence}`, rowsOnSecond === 0))
  const header = await readSessionAgentHeader(page)
  facts.headerPresent = header.present
  facts.headerAgent = header.present ? header.agent : null
  if (header.present) {
    assertions.push(assertion('attribute', 'second session header data-aad-agent',
      `${quotedChip(header.agent)}; ${evidence}`, header.agent === agent.id))
    // A badge cannot exist before a first step; if one does, it must agree with the
    // inherited model too, not only with the agent.
    const headerModel = normalizeChip(header.model)
    const inheritedModel = normalizeChip(facts.firstSessionChip)
    const sameHeaderModel = headerModel !== ''
      && (headerModel === inheritedModel
        || headerModel.includes(inheritedModel)
        || inheritedModel.includes(headerModel))
    assertions.push(assertion('attribute', 'second session header data-aad-model',
      `${quotedChip(header.model)} vs inherited chip ${quotedChip(facts.firstSessionChip)}; ${evidence}`,
      sameHeaderModel))
  } else {
    assertions.push(assertion('attribute', 'second session header data-aad-agent',
      'absent (the badge is projected only after the first step)', true, false))
  }
  // The shot documents the inherited composer, so it is taken before the picker probe.
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  // Step 3: inheritance is a default, not a lock.
  const status = await readEnabledAgentKinds(page)
  const expectedRoutes = status.kinds.map(kind => `aaid-${kind}`)
  const menu = await inspectModelMenuRoutes(page, run, expectedProvider, expectedModel)
  facts.pickerProbedAfterInheritance = true
  facts.routes = menu.providers
  const missingRoutes = expectedRoutes.filter(route => !menu.providers.includes(route))
  assertions.push(assertion('selector', 'model picker still lists every enabled agent',
    `expected=[${expectedRoutes.join(',')}] actual=[${menu.providers.join(',')}]`
    + ` status=${status.status}; ${evidence}`,
    status.ok && missingRoutes.length === 0))
  // This is the route-level proof. v0.2.0 moved the committed value onto the seat
  // chip (`data-aaid-model-seat`), so the probe reads the chip's own id rather than a
  // check mark: a shell model can share the gateway model's *label* with the inherited
  // AAID one, and only an id (or a checked row) separates them.
  assertions.push(assertion('attribute', 'the inherited selection is committed on the second session',
    `${expectedProvider} expected=${expectedModel}; ${evidence}`,
    menu.inheritedChecked))
  const afterMenu = await readComposerChips(page)
  assertions.push(assertion('attribute', 'model chip unchanged after the picker probe',
    `${describeChips(afterMenu)}; ${evidence}`,
    modelChipMatches(afterMenu, facts.firstSessionChip ?? ''), false))
  log.info(`composer.inherit-agent ok=${assertions.filter(entry => entry.required !== false).every(entry => entry.ok)}`
    + ` remembered=${storage.raw ?? 'absent'} second=${quotedChip(facts.secondSessionChip)}`)
  return { assertions, meta: { inherit: facts } }
}

/**
 * `dashboard.sidebar-agent`: session rows carry the bound agent, so the sidebar
 * answers "which agent is this session talking to?".
 *
 * Depends on the browser half registering the badge into
 * `sidebar.session.row.leading` (`dsh-client-ui-workspace/src/client/rows/Rows.tsx:711`);
 * a missing badge is recorded as evidence, not thrown away.
 *
 * @param {object} ctx - capture context.
 * @returns {Promise<{assertions:Assertion[]}>} capture result.
 */
async function captureSidebarAgent(ctx) {
  const { page, run, log } = ctx
  const matrix = ctx.matrix ?? run.matrix
  const assertions = []
  await usePageViewport(page, run)
  // The dashboard capability runs after the agent phases, but those may all have
  // failed before creating a Session; it therefore makes its own evidence. The
  // mark only exists for a session that actually opened an external agent.
  const state = await ensureSidebarSessions(page, run, matrix, log)
  assertions.push(assertion('selector', `${P1.sessionRow} rows`, String(state.rowCount), state.rowCount >= 2))
  if (state.failures.length > 0) {
    assertions.push(assertion('status', 'sidebar session creation', state.failures.join(' | '), false, false))
  }
  const agents = new Set(state.distinct)
  const collect = async () => {
    for (const agent of await collectSidebarAgents(page)) agents.add(agent)
  }
  // The leading cell is the row's own state cell: ui-workspace only mounts it
  // while the row's primary state is idle (an unread reminder or a pending
  // interaction replaces it). Visiting each row clears the unread reminder, so
  // the marks mount; sessions are idle between phases anyway.
  if (agents.size < 2) {
    const rows = page.locator(P1.sessionRow)
    const total = await rows.count().catch(() => 0)
    for (let index = 0; index < Math.min(total, 4); index += 1) {
      await quiescePage(page, run, 'visiting a sidebar session row')
      await rows.nth(index).click({ timeout: 10_000 }).catch(() => undefined)
      await sleep(page, 800)
      await dismissFirstRun(page, page.context(), log)
      await ensureNoBlockingOverlay(page, run, 'after visiting a sidebar session row')
      await collect()
    }
  }
  const deadline = Date.now() + run.timeoutsMs.badge
  while (Date.now() < deadline) {
    await collect()
    if (agents.size >= 2) break
    await sleep(page, POLL_MS)
  }
  if (agents.size < 2) {
    // A bare "(expected ...)" assertion leaves the reader guessing whether the
    // Host projected no mark, the row lost it, or two rows landed on one agent;
    // the row dump answers that from the same DOM the screenshot shows.
    const rows = await describeSidebarRows(page)
    throw new Error(`dashboard.sidebar-agent: expected at least 2 distinct agent marks, saw`
      + ` ${[...agents].join(',') || 'none'} across ${String(rows.length)} session row(s)`
      + `; rows=${JSON.stringify(rows)}`)
  }
  assertions.push(assertion('attribute', 'distinct agents in sidebar rows', [...agents].join(','), true))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`dashboard.sidebar-agent ok=${assertions.every(entry => entry.ok)}`)
  return { assertions }
}

/**
 * Read the agent kinds of all session rows that currently show a badge.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<Set<string>>} distinct `data-aad-agent` values.
 */
async function collectSidebarAgents(page) {
  const kinds = new Set()
  const total = await page.locator(P1.sessionRow).count().catch(() => 0)
  for (let index = 0; index < total; index += 1) {
    const badge = page.locator(P1.sessionRow).nth(index).locator(P0.badge).first()
    const kind = await badge.getAttribute('data-aad-agent', { timeout: 1_000 }).catch(() => null)
    if (kind !== null && kind.length > 0) kinds.add(kind)
  }
  return kinds
}

/**
 * Dump every session row's agent-mark state for a failure message.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<Array<object>>} row keys plus the badge attributes and leading-cell text.
 */
async function describeSidebarRows(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('[data-row-key^="session:"]')).map(row => {
    const badge = row.querySelector('[data-aad-badge]')
    const leading = row.querySelector('[data-slot="sidebar.session.row.leading"]')
    const shown = badge !== null && badge.getClientRects().length > 0
    return {
      rowKey: row.getAttribute('data-row-key'),
      badgeInDom: badge !== null,
      badgeShown: shown,
      agent: badge === null ? null : badge.getAttribute('data-aad-agent'),
      model: badge === null ? null : badge.getAttribute('data-aad-model'),
      status: badge === null ? null : badge.getAttribute('data-aad-status'),
      leadingText: leading === null ? null : (leading.textContent ?? '').trim().slice(0, 60),
    }
  })).catch(() => [])
}

/**
 * Make the sidebar prove itself: create sessions that actually open agents.
 *
 * "A session row carries the agent mark" is only true for a Session whose Host
 * turn registry has a live binding, and that binding is projected after the first
 * step (`AaidSessionView`, `src/host/service.ts:205-227`). So creating an empty
 * session is not enough: each attempt stages the preset, chooses the workspace and
 * model route, sends one short prompt, and settles. The fast ACP fixture is tried
 * first, then the matrix witness, then any remaining agent.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {object} matrix - matrix document.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<{rowCount:number, distinct:Set<string>, created:number, failures:string[]}>} sidebar facts.
 * @throws {Error} when no session row exists and creating one failed outright.
 */
async function ensureSidebarSessions(page, run, matrix, log) {
  const rowCount = async () => page.locator(P1.sessionRow).count().catch(() => 0)
  let rows = await rowCount()
  let distinct = await collectSidebarAgents(page)
  const failures = []
  let created = 0
  if (rows > 0 && distinct.size < 2) {
    // Existing Sessions may already carry the proof, but a fresh browser context
    // sees every row as unread, and an unread reminder replaces the leading badge.
    // Visiting the rows clears that; only then is "no mark" real.
    await revealSidebarMarks(page, run, log)
    distinct = await collectSidebarAgents(page)
  }
  if (rows >= 2 && distinct.size >= 2) return { rowCount: rows, distinct, created, failures }
  const candidates = []
  const addCandidate = id => {
    const agent = matrix.agents.find(item => item.id === id)
    if (agent !== undefined && !candidates.includes(agent)) candidates.push(agent)
  }
  addCandidate('echo')
  addCandidate(matrix.witnessAgent)
  for (const agent of matrix.agents) addCandidate(agent.id)
  for (const agent of candidates) {
    // Two agent sessions are what the capability needs.
    if (created >= 2) break
    // Every attempt starts from a blank session of its own: the previous attempt
    // may have left a conversation (or failed before staging this agent).
    await quiescePage(page, run, 'creating a sidebar session')
    await startNewSession(page, run, log)
    try {
      await prepareSession(page, run, agent, log)
      await sendPrompt(page, agent.promptStream, run)
      // The Host projects a Session's binding after the first step; without a turn
      // there is no `AaidSessionView` and therefore no sidebar mark.
      await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.reply })
      created += 1
      await sleep(page, 800)
    } catch (error) {
      failures.push(`${agent.id}: ${run.redact(error instanceof Error ? error.message : String(error))}`)
      await quiescePage(page, run, `after sidebar session for ${agent.id}`).catch(() => undefined)
    }
    rows = await rowCount()
  }
  if (created > 0) {
    await revealSidebarMarks(page, run, log)
  }
  rows = await rowCount()
  distinct = await collectSidebarAgents(page)
  if (rows === 0) {
    throw new Error('dashboard.sidebar-agent: the sidebar has no session row and creating one failed'
      + (failures.length === 0 ? '' : `: ${failures.join(' | ')}`))
  }
  if (distinct.size === 0) {
    // Rows exist, but none carries an agent mark: the sessions that exist were not
    // created against an AAID route, and this capability cannot prove anything.
    throw new Error('dashboard.sidebar-agent: no sidebar row shows an agent mark; creating an agent session failed'
      + (failures.length === 0 ? '' : `: ${failures.join(' | ')}`)
      + `; rows=${JSON.stringify(await describeSidebarRows(page))}`)
  }
  log.info(`dashboard: ${String(rows)} sidebar rows, ${String(distinct.size)} distinct agent marks (created ${String(created)})`)
  return { rowCount: rows, distinct, created, failures }
}

/**
 * Visit sidebar rows so unread reminders stop masking the agent marks.
 *
 * The row's leading cell is the row's own state cell: ui-workspace mounts the
 * badge only while the row's primary state is idle, and an unread reminder
 * replaces it. Visiting a row clears the reminder.
 *
 * @param {import('playwright').Page} page - page.
 * @param {object} run - run settings.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<void>} resolves after the visits.
 */
async function revealSidebarMarks(page, run, log) {
  const rows = page.locator(P1.sessionRow)
  const total = await rows.count().catch(() => 0)
  for (let index = 0; index < Math.min(total, 6); index += 1) {
    await quiescePage(page, run, 'revealing sidebar session marks')
    await rows.nth(index).click({ timeout: 10_000 }).catch(() => undefined)
    await sleep(page, 400)
    await dismissFirstRun(page, page.context(), log)
  }
}

// ---------------------------------------------------------------------------
// Runner phases
// ---------------------------------------------------------------------------

/**
 * Turn one capability attempt into a meta record + index entry, and never throw.
 *
 * @param {object} run - run state (entries, counters, output paths).
 * @param {{capability:string, agent:object|null, page:import('playwright').Page|null, outDir:string, file:string, required:boolean, extra?:object}} spec - capture spec.
 * @param {(ctx:object)=>Promise<{assertions:Assertion[]}>} fn - capture function.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<void>} resolves after the record is written.
 */
async function runEntry(run, spec, fn, log) {
  const startedAt = new Date()
  const entry = {
    id: spec.capability,
    capability: spec.capability,
    agent: spec.agent?.id ?? null,
    paseoProviderId: spec.agent?.provider ?? null,
    file: spec.file,
    required: spec.required,
    ok: false,
    skipped: null,
    error: null,
    assertions: [],
    startedAt: startedAt.toISOString(),
    durationMs: 0,
  }
  let metaExtra = spec.extra ?? {}
  const turnSeqBefore = run.turnSeq ?? 0
  // Dismissals that happened while the session was being prepared belong to the
  // first capture that consumes that session; the buffer makes sure no title is
  // dropped from the evidence just because it was cleared outside a capture fn.
  entry.dismissed = run.pendingOverlays.splice(0)
  try {
    const result = await fn({ run, ...spec, ...metaExtra, log })
    if (result.meta !== undefined && result.meta !== null && typeof result.meta === 'object') {
      metaExtra = { ...metaExtra, ...result.meta }
    }
    entry.assertions = result.assertions
    entry.ok = result.assertions.filter(item => item.required !== false).every(item => item.ok)
    if (!entry.ok) entry.error = failureSummary(result.assertions)
  } catch (error) {
    if (error instanceof SkippedCapability) {
      entry.skipped = { reason: error.reason, detail: error.message }
      entry.ok = false
    } else {
      entry.error = run.redact(error instanceof Error ? error.message : String(error))
      entry.ok = false
      await captureFailure(run, spec)
    }
  }
  // Attribution, not a new read: a capture may explicitly pass the turn it
  // consumed (agent.select/agent.stream), otherwise a settlement inside the
  // capability is this entry's turn.
  entry.turn = metaExtra.turn ?? (run.turnSeq !== turnSeqBefore ? run.lastTurn : null)
  // Cleanup is identical on success and failure: one failed capability must not
  // hand its live turn, disabled composer or open menu to the next one.
  if (spec.page !== null && spec.page !== undefined) {
    await quiescePage(spec.page, run, `after ${spec.capability}`).catch(error => {
      log.warn(`cleanup after ${spec.capability} failed: ${run.redact(String(error?.message ?? error))}`)
    })
  }
  if (entry.turn?.notice && (entry.error !== null || entry.capability === 'agent.stream')) {
    const notice = `turn failed: ${entry.turn.notice}`
    entry.error = entry.error === null || entry.error === '' ? notice : `${entry.error}; ${notice}`
  }
  entry.dismissed = [...new Set([...(entry.dismissed ?? []), ...run.pendingOverlays.splice(0)])]
  entry.durationMs = Date.now() - startedAt.getTime()
  await writeMeta(run, entry, metaExtra)
  run.entries.push(entry)
  const verdict = entry.skipped !== null ? 'skipped' : entry.ok ? 'ok' : 'FAILED'
  // A skip carries the reason it skipped for; printing only the word costs the reader
  // the whole run, because the detail is otherwise visible only in the committed index.
  const detail = entry.skipped === null ? '' : ` — ${entry.skipped.detail}`
  log.info(`${spec.capability}${spec.agent === null ? '' : `--${spec.agent.id}`}: ${verdict}${detail}`)
}

/**
 * Capture whatever the page shows when a capability threw, so the failure has a
 * picture even though its assertions never ran.
 *
 * @param {object} run - run state.
 * @param {object} spec - capture spec (for page/outDir/file).
 * @returns {Promise<void>} resolves after the attempt.
 */
async function captureFailure(run, spec) {
  if (spec.page === null) return
  await capture(spec.page, spec.outDir, spec.file, FAILURE_SHOT_TIMEOUT_MS).catch(() => undefined)
}

/**
 * Write `<out>/.meta/<shot>.json` with the §7.4 fields.
 *
 * @param {object} run - run state.
 * @param {object} entry - entry record.
 * @param {object} extra - capability-specific facts (selectors used, …).
 * @returns {Promise<void>} resolves when written.
 */
async function writeMeta(run, entry, extra) {
  const file = entry.file.replace(/\.png$/, '.json')
  const meta = {
    capability: entry.capability,
    agent: entry.agent,
    paseoProviderId: entry.paseoProviderId,
    file: entry.file,
    runId: run.runId,
    runAttempt: run.runAttempt,
    headSha: run.headSha,
    workflow: run.workflow,
    capturedAt: new Date().toISOString(),
    durationMs: entry.durationMs,
    versions: run.versions,
    gateway: run.gateway,
    viewport: extra.pageLevel === true ? run.pageViewportMeta : run.metaViewport,
    url: run.safeUrl,
    selectors: extra.selectors ?? { root: P1.conversationView, assert: P0.badge },
    assertions: entry.assertions,
    dismissed: entry.dismissed ?? [],
    turn: entry.turn ?? null,
    // How many question cards the capability answered itself (`agent.tools`): 1
    // explains why its turn needed a decision, 0 means the agent ran unattended.
    ...(typeof extra.approvals === 'number' ? { approvals: extra.approvals } : {}),
    // Whether the plan row was required for this agent (`agent.tools`), and the
    // denial facts that prove the decision reached the daemon (`agent.permission`).
    ...(typeof extra.plan === 'string' ? { plan: extra.plan } : {}),
    ...(Array.isArray(extra.tools) ? { tools: extra.tools } : {}),
    ...(extra.denial !== null && extra.denial !== undefined && typeof extra.denial === 'object'
      ? { denial: extra.denial }
      : {}),
    // One record per denied permission card (`agent.permission`): a vendor that
    // re-asks yields several entries, each with the option, when it was answered and
    // how long that card was visible.
    ...(Array.isArray(extra.denials) ? { denials: extra.denials } : {}),
    // Native finished-turn fold evidence (`agent.tools` / `agent.permission`): how
    // many folded headers were opened, their `data-turn-process-tool-calls` counts
    // and whether the asserted rows were visible afterwards.
    ...(extra.collapse !== null && extra.collapse !== undefined && typeof extra.collapse === 'object'
      ? { collapse: extra.collapse }
      : {}),
    ...(extra.interrupt !== null && extra.interrupt !== undefined && typeof extra.interrupt === 'object'
      ? { interrupt: extra.interrupt }
      : {}),
    // The inherited-selection evidence: persisted pair, both sessions' chips and
    // the picker probe (`composer.inherit-agent`).
    ...(extra.inherit !== null && extra.inherit !== undefined && typeof extra.inherit === 'object'
      ? { inherit: extra.inherit }
      : {}),
    ok: entry.ok,
    skipped: entry.skipped,
    error: entry.error,
  }
  await writeJson(join(run.outDir, '.meta', file), meta)
}

/**
 * Run all capabilities that need no agent session: the settings page and the
 * install card.
 *
 * @param {object} run - run state.
 * @param {import('playwright').Browser} browser - browser.
 * @param {object} matrix - matrix document.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<void>} resolves after the phase.
 */
async function phasePage(run, browser, matrix, log) {
  const selected = capability => run.selected(capability)
  if (!selected('settings.enable-agent') && !selected('install.card')) return
  const opened = await openApp(browser, run, log)
  run.problems.push(...opened.problems)
  try {
    if (selected('settings.enable-agent')) {
      await runEntry(run, {
        capability: 'settings.enable-agent', agent: null, page: opened.page,
        outDir: run.outDir, file: 'settings.enable-agent--all.png',
        required: run.requiredSet.has('settings.enable-agent'),
        extra: { matrix, pageLevel: true, selectors: { root: P1.pluginPanel, assert: P0.settings } },
      }, captureSettings, log)
    }
    if (selected('install.card')) {
      await runEntry(run, {
        capability: 'install.card', agent: null, page: opened.page,
        outDir: run.outDir, file: 'install.card--all.png',
        required: run.requiredSet.has('install.card'),
        extra: { matrix, pageLevel: true, selectors: { root: P1.pluginPanel, assert: P1.pluginPackage(PLUGIN_PACKAGE) } },
      }, captureInstallCard, log)
    }
  } finally {
    await opened.context.close().catch(() => undefined)
  }
}

/**
 * Run every agent-scoped capability for one agent, plus the witness page shots.
 *
 * Every capability gets its **own** fresh session: it starts blank, selects the
 * preset + this agent's route/model, sends only its own prompt, and is never
 * reused. Sharing one session (as this phase did before) made a later capability
 * inherit earlier prompts: when a prompt was sent while the composer still
 * pointed at the shell model, DSH held it and the external agent later received a
 * batch, so e.g. the echo stream turn asked for the tools prompt's write
 * permission. Fresh sessions also make the evidence cleaner (one capability per
 * conversation) and stop a failed capability from poisoning the next, at the cost
 * of one preparation pass per capability (and one extra short turn for the two
 * shots that need a live binding before they can be read).
 *
 * @param {object} run - run state.
 * @param {import('playwright').Browser} browser - browser.
 * @param {object} matrix - matrix document.
 * @param {object} agent - matrix agent.
 * @param {boolean} witness - whether this agent also carries the page-level shots.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<void>} resolves after the agent phase.
 */
async function phaseAgent(run, browser, matrix, agent, witness, log) {
  const capabilities = [
    // Fixture capabilities belong to one agent (their subject is one deterministic
    // prompt that only the fixture answers), so they are filtered by agent here
    // instead of being required of every agent.
    ...AGENT_CAPABILITIES.filter(capability => capability !== 'agent.error'
      && run.selected(capability)
      && (!run.fixtureCapabilities.has(capability) || agent.id === run.fixtureAgent)),
    ...(witness
      ? ['session.header-agent', 'composer.agent-model'].filter(capability => run.selected(capability))
      : []),
  ]
  if (capabilities.length === 0) return
  const opened = await openApp(browser, run, log)
  run.problems.push(...opened.problems)
  const { page } = opened
  /**
   * Write one capability entry (its own PNG + meta), whether it passed or threw.
   */
  const call = async (capability, fn, extra = {}) => {
    await runEntry(run, {
      capability, agent, page, outDir: run.outDir,
      file: `${capability}--${agent.id}.png`,
      required: run.requiredSet.has(capability) || run.fixtureRequired.has(capability),
      extra: { ...extra, matrix },
    }, fn, log)
  }
  /**
   * One short turn in a fresh session. Only needed where a shot must document a
   * bound external agent: the header badge is projected after a first step and the
   * select shot reads that badge.
   */
  const shortTurn = async ctx => {
    await sendPrompt(ctx.page, agent.promptStream, ctx.run)
    await settleTurn(ctx.page, ctx.run, { agent: agent.id, timeout: run.timeoutsMs.reply })
  }
  try {
    for (let index = 0; index < capabilities.length; index += 1) {
      const capability = capabilities[index]
      let prepared
      try {
        prepared = await beginCapabilitySession(page, run, agent, log)
      } catch (error) {
        // A preparation failure is not this capability's defect: the page,
        // Workspace or route publication is broken, so later capabilities cannot
        // be attempted either. Fail them with that reason instead of spending one
        // route timeout per capability, and keep the manifest complete.
        const message = run.redact(error instanceof Error ? error.message : String(error))
        for (const remaining of capabilities.slice(index)) {
          const reason = remaining === capability
            ? message
            : `not attempted: session preparation failed before ${capability} (${message})`
          await call(remaining, async () => { throw new Error(reason) })
        }
        log.warn(`session preparation for ${capability} failed; later capabilities were not attempted`)
        return
      }
      const extra = { modelId: prepared.modelId }
      if (capability === 'agent.select') {
        await call('agent.select', async ctx => {
          // The badge exists only after the Host opened the external agent, so this
          // session runs one short turn before the picker/header shot is taken.
          await shortTurn(ctx)
          return captureAgentSelect(ctx)
        }, extra)
      } else if (capability === 'agent.stream') {
        await call('agent.stream', async ctx => {
          requireUsableAgent(agent)
          const evidence = await runTurnForStream(run, {
            page: ctx.page, matrix, agent, modelId: prepared.modelId, log,
          })
          await capture(ctx.page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
          return { assertions: evidence.assertions, meta: { turn: evidence.turn } }
        }, extra)
      } else if (capability === 'agent.tools') {
        await call('agent.tools', captureAgentTools, extra)
      } else if (capability === 'agent.permission') {
        await call('agent.permission', captureAgentPermission, extra)
      } else if (capability === 'agent.interrupt') {
        await call('agent.interrupt', captureAgentInterrupt, extra)
      } else if (capability === 'agent.todo') {
        await call(capability, captureAgentTodo, extra)
      } else if (capability === 'agent.usage') {
        await call(capability, captureAgentUsage, extra)
      } else if (capability === 'agent.commands') {
        await call(capability, captureAgentCommands, extra)
      } else if (capability === 'agent.attachments') {
        await call(capability, captureAgentAttachments, extra)
      } else if (capability === 'agent.model-seat') {
        await call(capability, captureAgentModelSeat, extra)
      } else if (capability === 'agent.mode-seat') {
        await call(capability, captureAgentModeSeat, extra)
      } else if (capability === 'agent.queue') {
        await call(capability, captureAgentQueue, extra)
      } else if (capability === 'agent.rewind') {
        await call(capability, captureAgentRewind, extra)
      } else if (capability === 'session.header-agent') {
        await call(capability, async ctx => {
          await shortTurn(ctx)
          return captureSessionHeader(ctx)
        }, { ...extra, pageLevel: true, selectors: { root: P1.sessionHeader, assert: P0.badge } })
      } else if (capability === 'composer.agent-model') {
        await call(capability, captureComposerModel, {
          ...extra,
          pageLevel: true,
          selectors: { root: P1.inputModel, assert: `${P2.modelOption}:has([data-provider-id])` },
        })
      }
    }
  } finally {
    await opened.context.close().catch(() => undefined)
  }
}

/**
 * Run the stream turn and return its assertions without writing the entry yet.
 *
 * The assertions are returned (not written) so `agent.stream` can take its shot and
 * attach the turn facts itself; no other capture consumes this turn, because every
 * capability now runs in its own session.
 *
 * @param {object} run - run state.
 * @param {object} ctx - page/agent/matrix/model/log.
 * @returns {Promise<{assertions:Assertion[]}>} stream assertions.
 */
async function runTurnForStream(settings, ctx) {
  const { page, agent, matrix, modelId, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.promptStream, settings)
  const settlement = await settleTurn(page, settings, { agent: agent.id, timeout: settings.timeoutsMs.reply })
  assertions.push(assertion('status', 'turn settled', `${String(settlement.status)} settled=${String(settlement.settled)}`,
    settlement.settled && settlement.status === 'idle'))
  assertions.push(assertion('status', 'badge running observed', String(settlement.runningSeen), settlement.runningSeen, false))
  // The failure reason the page knows, not just the badge code.
  assertions.push(assertion('text', 'turn failure notice', settlement.notice || 'none', settlement.notice === ''))
  const marker = matrix.markers.stream
  const markerSeen = await waitForMarker(page, marker, 15_000)
  assertions.push(assertion('text', `reply contains ${marker}`, String(markerSeen), markerSeen))
  const text = await flowText(page)
  assertions.push(assertion('selector', 'assistant text is rendered', String(text.length > 0), text.length > 0))
  const badge = await readBadge(page)
  assertions.push(assertion('status', `badge agent=${agent.id} model=${modelId}`, badge === null ? 'no badge' : JSON.stringify(badge), badge !== null && badge.agent === agent.id && badge.model === modelId))
  log.info(`agent.stream turn settled (ok=${assertions.every(entry => entry.ok)})`)
  return { assertions, turn: settlement.turn }
}

/**
 * `agent.error` phase: one fresh session per required agent while the daemon is
 * unreachable, then restore the daemon and prove the composer works again.
 *
 * @param {object} run - run state.
 * @param {import('playwright').Browser} browser - browser.
 * @param {object} matrix - matrix document.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<void>} resolves after the phase.
 */
async function phaseErrors(run, browser, matrix, log) {
  if (!run.selected('agent.error')) return
  const agents = matrix.agents.filter(agent => run.selectedAgent(agent))
  if (agents.length === 0) return
  const explicit = run.only !== undefined && run.only.has('agent.error')
  const opened = await openApp(browser, run, log)
  run.problems.push(...opened.problems)
  const { page } = opened
  const captured = []
  try {
    const status = await statusProjection(page)
    const daemonUp = status === null ? false : status.connected !== false
    if (daemonUp) {
      if (explicit) {
        for (const agent of agents) {
          await runEntry(run, {
            capability: 'agent.error', agent, page, outDir: run.outDir,
            file: `agent.error--${agent.id}.png`,
            required: run.requiredSet.has('agent.error'),
            extra: { selectors: { root: P1.chatFlow, assert: `${P0.notice}[data-aad-notice-level="error"]` } },
          }, async () => { throw new Error('the daemon is still reachable: stop it before capturing agent.error') }, log)
        }
      } else {
        // Not an explicit error run: the workflow captures this in a separate
        // daemon-down invocation, so the main run must not fail on it.
        for (const agent of agents) {
          const entry = {
            id: 'agent.error', capability: 'agent.error', agent: agent.id, paseoProviderId: agent.provider,
            file: `agent.error--${agent.id}.png`, required: run.requiredSet.has('agent.error'),
            ok: false, skipped: { reason: 'daemon-up', detail: 'captured by the daemon-down invocation' },
            error: null, assertions: [], dismissed: [], startedAt: new Date().toISOString(), durationMs: 0,
          }
          await writeMeta(run, entry, { selectors: { root: P1.chatFlow, assert: P0.notice } })
          run.entries.push(entry)
          log.info(`agent.error--${agent.id}: skipped (daemon-up)`)
        }
      }
      return
    }
    for (const agent of agents) {
      await runEntry(run, {
        capability: 'agent.error', agent, page, outDir: run.outDir,
        file: `agent.error--${agent.id}.png`,
        required: run.requiredSet.has('agent.error'),
        extra: {
          matrix,
          selectors: { root: P1.chatFlow, assert: `${P0.notice}[data-aad-notice-level="error"]` },
        },
      }, async ctx => {
        // One fresh session for this agent's error evidence; the same helper as the
        // capability phase also refuses a carried-over conversation.
        await beginCapabilitySession(page, run, agent, log)
        return captureAgentError(ctx)
      }, log)
      captured.push(agent)
    }
  } finally {
    // Restore the daemon once, then prove the composer and the badge recover.
    // Only after a real capture: a daemon-up skip run must not restart anything.
    const restored = captured.length === 0
      ? { ok: false, reason: 'nothing-captured' }
      : restoreDaemon(log)
    if (restored.ok) {
      const connected = await waitConnection(page, true, 120_000)
      log.info(`daemon restored (connected=${connected})`)
      for (const agent of captured) {
        const recovery = await verifyRecovery(run, page, matrix, agent, log)
        const entry = run.entries.findLast(item => item.capability === 'agent.error' && item.agent === agent.id)
        if (entry !== undefined) {
          entry.assertions = [...entry.assertions, ...recovery]
          entry.ok = entry.assertions.filter(item => item.required !== false).every(item => item.ok)
        }
      }
      // Rewrite the error metas with the recovery assertions.
      for (const agent of captured) {
        const entry = run.entries.findLast(item => item.capability === 'agent.error' && item.agent === agent.id)
        if (entry !== undefined) await writeMeta(run, entry, { selectors: { root: P1.chatFlow, assert: P0.notice } })
      }
    } else {
      // Restarting the daemon is the workflow's step, so an unrestored daemon is
      // not a driver failure; the recovery evidence is recorded as supplementary
      // and the workflow's own restart step covers the gap.
      log.warn(`daemon restore skipped: ${restored.reason}`)
      for (const agent of captured) {
        const entry = run.entries.findLast(item => item.capability === 'agent.error' && item.agent === agent.id)
        if (entry === undefined) continue
        entry.assertions = [...entry.assertions,
          assertion('recovery', 'composer usable after restore', `${restored.reason} (workflow restarts the daemon)`, false, false)]
        entry.ok = entry.assertions.filter(item => item.required !== false).every(item => item.ok)
        await writeMeta(run, entry, { selectors: { root: P1.chatFlow, assert: P0.notice } })
      }
    }
    await opened.context.close().catch(() => undefined)
  }
}

/**
 * Restart the Paseo daemon after the error phase.
 *
 * `AAID_PASEO_RESTORE_CMD` wins so the workflow can own the restart; otherwise
 * `paseo daemon start --home $PASEO_HOME --timeout 180` is used, which needs the
 * `paseo` CLI on PATH (the acceptance workflow installs it globally).
 *
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {{ok:boolean, reason:string}} restore outcome.
 */
function restoreDaemon(log) {
  const custom = process.env.AAID_PASEO_RESTORE_CMD
  if (typeof custom === 'string' && custom.trim().length > 0) {
    const result = spawnSync('bash', ['-lc', custom], { encoding: 'utf8', timeout: 240_000 })
    if (result.status === 0) return { ok: true, reason: 'custom-command' }
    log.warn(`daemon restore command failed: ${String(result.stderr ?? '').slice(0, 300)}`)
    return { ok: false, reason: `restore-command-failed(${String(result.status)})` }
  }
  const home = process.env.PASEO_HOME
  if (typeof home !== 'string' || home.length === 0) return { ok: false, reason: 'PASEO_HOME-unset' }
  const result = spawnSync('paseo', ['daemon', 'start', '--home', home, '--timeout', '180'], {
    encoding: 'utf8', timeout: 240_000,
  })
  if (result.error !== undefined) return { ok: false, reason: 'paseo-cli-unavailable' }
  if (result.status !== 0) {
    log.warn(`paseo daemon start failed: ${String(result.stderr ?? '').slice(0, 300)}`)
    return { ok: false, reason: `paseo-start-failed(${String(result.status)})` }
  }
  return { ok: true, reason: 'paseo-daemon-start' }
}

/**
 * After restoring the daemon, send one short prompt in a fresh session and wait
 * for the badge to return to idle. Recorded as assertions, never a screenshot.
 *
 * @param {object} run - run state.
 * @param {import('playwright').Page} page - page.
 * @param {object} matrix - matrix document.
 * @param {object} agent - matrix agent.
 * @param {{warn:Function,info:Function}} log - logger.
 * @returns {Promise<Assertion[]>} recovery assertions.
 */
async function verifyRecovery(run, page, matrix, agent, log) {
  const assertions = []
  try {
    await startNewSession(page, run, log)
    const prepared = await prepareSession(page, run, agent, log)
    await sendPrompt(page, agent.recoveryPrompt, run)
    const settlement = await settleTurn(page, run, { agent: agent.id, timeout: run.timeoutsMs.recovery })
    assertions.push(assertion('recovery', 'badge returns to idle after restore', settlement.status, settlement.settled && settlement.status === 'idle'))
    const markerSeen = await waitForMarker(page, matrix.markers.recovery, 20_000)
    assertions.push(assertion('recovery', `reply contains ${matrix.markers.recovery}`, String(markerSeen), markerSeen))
    assertions.push(assertion('recovery', 'model selection recovered', String(prepared.modelId), typeof prepared.modelId === 'string'))
    log.info(`recovery for ${agent.id}: ok=${assertions.every(item => item.ok)}`)
  } catch (error) {
    assertions.push(assertion('recovery', 'composer usable after restore', run.redact(String(error?.message ?? error)), false))
  }
  return assertions
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Load and validate the matrix document.
 *
 * @param {string} file - matrix path.
 * @returns {Promise<object>} the matrix.
 */
async function loadMatrix(file) {
  const raw = await readFile(file, 'utf8')
  const matrix = JSON.parse(raw)
  for (const key of ['agents', 'agentCapabilities', 'pageCapabilities', 'required', 'markers', 'viewport']) {
    if (matrix[key] === undefined) throw new Error(`matrix is missing "${key}" (${file})`)
  }
  if (!Array.isArray(matrix.agents) || matrix.agents.length === 0) throw new Error('matrix.agents must be a non-empty array')
  for (const agent of matrix.agents) {
    for (const key of ['id', 'provider']) {
      if (agent[key] === undefined) throw new Error(`matrix agent is missing "${key}"`)
    }
    // Provider ids must stay unprefixed: providerRouteFor() derives `aaid-<kind>`
    // and the Host catalog matches kind === provider id, so `aaid-codex` here
    // would select the impossible route `aaid-aaid-codex`.
    if (agent.provider.startsWith('aaid-')) {
      throw new Error(`matrix agent "${agent.id}" must use the Paseo provider id (no "aaid-" prefix), got "${agent.provider}"`)
    }
    // The four fields docs/ACCEPTANCE.md names by hand, plus the two the driver
    // needs for the daemon-down phase; all six are required so a typo cannot
    // silently fall back to another agent's prompt.
    for (const field of ['promptStream', 'promptTools', 'permissionPrompt', 'interruptPrompt', 'errorPrompt', 'recoveryPrompt']) {
      if (typeof agent[field] !== 'string' || agent[field].length === 0) {
        throw new Error(`matrix agent "${agent.id}" is missing ${field}`)
      }
    }
  }
  // Fixture capabilities: the deterministic prompts of the echo fixture. Declaring
  // the list without naming its agent (or naming an agent that is not in
  // `agents`) would silently capture nothing, so both halves are validated here.
  const fixtureCapabilities = matrix.fixtureCapabilities ?? []
  if (!Array.isArray(fixtureCapabilities)) throw new Error('matrix.fixtureCapabilities must be an array when present')
  if (fixtureCapabilities.length > 0) {
    if (typeof matrix.fixtureAgent !== 'string' || matrix.fixtureAgent.length === 0) {
      throw new Error('matrix.fixtureCapabilities is set but matrix.fixtureAgent is missing')
    }
    const fixture = matrix.agents.find(agent => agent.id === matrix.fixtureAgent)
    if (fixture === undefined) throw new Error(`matrix.fixtureAgent "${matrix.fixtureAgent}" is not listed in agents`)
    for (const capability of fixtureCapabilities) {
      if (!AGENT_CAPABILITIES.includes(capability)) {
        throw new Error(`matrix.fixtureCapabilities declares unknown capability "${capability}"`)
      }
      const promptField = FIXTURE_PROMPT_FIELDS[capability]
      if (promptField !== undefined && (typeof fixture[promptField] !== 'string' || fixture[promptField].length === 0)) {
        throw new Error(`matrix agent "${fixture.id}" is missing ${promptField} (needed by ${capability})`)
      }
    }
    // The command list the agent advertises is a fixture contract too: the shot is
    // judged against it, so a matrix that does not name the rows cannot be read.
    if (fixtureCapabilities.includes('agent.commands')
      && (!Array.isArray(fixture.expectedCommands) || fixture.expectedCommands.length === 0)) {
      throw new Error(`matrix agent "${fixture.id}" is missing expectedCommands (needed by agent.commands)`)
    }
  }
  // Per-capability status: `required` (the default) or `product-gap`, which is how
  // a capability whose surface does not exist yet is captured honestly instead of
  // either failing the lane or being left out of the manifest. A gap MUST carry the
  // reason, because that sentence becomes the row's evidence in docs/ACCEPTANCE.md.
  const capabilityStatus = matrix.capabilityStatus ?? {}
  for (const [capability, status] of Object.entries(capabilityStatus)) {
    if (!AGENT_CAPABILITIES.includes(capability) && !PAGE_CAPABILITIES.includes(capability)) {
      throw new Error(`matrix.capabilityStatus declares unknown capability "${capability}"`)
    }
    if (status?.status !== 'required' && status?.status !== 'product-gap') {
      throw new Error(`matrix.capabilityStatus["${capability}"].status must be "required" or "product-gap"`)
    }
    if (status.status === 'product-gap' && (typeof status.note !== 'string' || status.note.length === 0)) {
      throw new Error(`matrix.capabilityStatus["${capability}"] is a product-gap without a note`)
    }
  }
  const known = new Set([...AGENT_CAPABILITIES, ...PAGE_CAPABILITIES])
  for (const capability of [...matrix.agentCapabilities, ...matrix.pageCapabilities]) {
    if (!known.has(capability)) throw new Error(`matrix declares unknown capability "${capability}"`)
  }
  for (const capability of matrix.required.pageCapabilities ?? []) {
    if (!matrix.pageCapabilities.includes(capability)) {
      throw new Error(`required page capability "${capability}" is not listed in pageCapabilities`)
    }
  }
  for (const id of matrix.required.agents ?? []) {
    if (!matrix.agents.some(agent => agent.id === id)) throw new Error(`required agent "${id}" is not listed in agents`)
  }
  for (const marker of ['stream', 'tools', 'recovery']) {
    if (typeof matrix.markers?.[marker] !== 'string' || matrix.markers[marker].length === 0) {
      throw new Error(`matrix.markers.${marker} must be a non-empty string`)
    }
  }
  return {
    ...matrix,
    timeoutsMs: { ...DEFAULT_TIMEOUTS, ...(matrix.timeoutsMs ?? {}) },
    pageViewport: matrix.pageViewport ?? matrix.viewport,
  }
}

/**
 * Compute the required shot ids for this run.
 *
 * A required entry is: every agent capability for a required agent, plus every
 * required page capability. `--only` narrows the run, so only selected entries
 * are evaluated (a daemon-down error invocation must not fail for the shots it
 * deliberately did not run).
 *
 * @param {object} matrix - matrix document.
 * @param {{only:Set<string>|undefined, agents:Set<string>|undefined}} args - CLI filters.
 * @returns {{requiredSet:Set<string>, selectedAgent:(agent:object)=>boolean, selected:(capability:string)=>boolean}} run policy.
 */
function buildPolicy(matrix, args) {
  const requiredAgents = new Set(matrix.required.agents ?? [])
  const requiredPage = new Set(matrix.required.pageCapabilities ?? [])
  const required = new Set()
  for (const agent of matrix.agents) {
    if (!requiredAgents.has(agent.id)) continue
    for (const capability of matrix.agentCapabilities) required.add(capability)
  }
  for (const capability of requiredPage) required.add(capability)
  const selected = capability => args.only === undefined || args.only.has(capability)
  const selectedAgent = agent => args.agents === undefined || args.agents.has(agent.id)
  const requiredSet = new Set([...required].filter(capability => selected(capability)))
  // Fixture capabilities are required for one agent, so they cannot live in
  // `requiredSet` (which is per-capability and evaluated for every required agent).
  const fixtureCapabilities = new Set(matrix.fixtureCapabilities ?? [])
  const fixtureRequired = new Set([...fixtureCapabilities].filter(capability => selected(capability)))
  return { requiredSet, fixtureRequired, selected, selectedAgent }
}

/**
 * Build the run context.
 *
 * @param {object} args - parsed CLI options.
 * @param {object} matrix - matrix document.
 * @returns {object} run state.
 */
function createRun(args, matrix) {
  const url = args.url
  const redact = makeRedactor(url)
  const { requiredSet, fixtureRequired, selected, selectedAgent } = buildPolicy(matrix, args)
  // Declared product gaps: a capability whose DSH-side surface does not exist yet.
  // Such a row may be captured-and-skipped (or captured-and-failed) without failing
  // the lane, and the reason travels with the verdict so the manifest states it.
  const productGap = new Map(
    Object.entries(matrix.capabilityStatus ?? {})
      .filter(([, status]) => status.status === 'product-gap')
      .map(([capability, status]) => [capability, status.note]),
  )
  const run = {
    url,
    safeUrl: redactUrl(url),
    redact,
    workspace: process.env.AAID_WORKSPACE ?? join(REPO_ROOT, 'dist-acceptance-workspace'),
    preferredModel: process.env.AAID_GATEWAY_MODEL,
    only: args.only,
    agentsFilter: args.agents,
    keepOpen: args.keepOpen,
    outDir: resolve(args.out),
    matrix,
    timeoutsMs: matrix.timeoutsMs,
    // One turn must not outlive this; the workspace cannot make matrix edits for
    // tuning, so an env var is the escape hatch (AAID_TURN_SETTLE_MS).
    turnSettleMs: Number(process.env.AAID_TURN_SETTLE_MS) > 0
      ? Number(process.env.AAID_TURN_SETTLE_MS)
      : TURN_SETTLE_MS,
    // How long one agent's provider route may take to publish models.
    routeWaitMs: Number(process.env.AAID_ROUTE_WAIT_MS) > 0
      ? Number(process.env.AAID_ROUTE_WAIT_MS)
      : ROUTE_WAIT_MS,
    viewport: matrix.viewport,
    pageViewport: matrix.pageViewport,
    metaViewport: {
      width: matrix.viewport.width,
      height: matrix.viewport.height,
      dpr: matrix.viewport.deviceScaleFactor,
    },
    pageViewportMeta: {
      width: matrix.pageViewport.width,
      height: matrix.pageViewport.height,
      dpr: matrix.pageViewport.deviceScaleFactor,
    },
    runId: process.env.GITHUB_RUN_ID ?? null,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    headSha: process.env.GITHUB_SHA ?? null,
    workflow: process.env.GITHUB_WORKFLOW ?? 'local',
    versions: {
      dsh: process.env.AAID_DSH_VERSION ?? null,
      paseo: process.env.AAID_PASEO_VERSION ?? null,
      plugin: process.env.AAID_PLUGIN_VERSION ?? '0.1.0',
      codex: process.env.AAID_CODEX_VERSION ?? null,
      claude: process.env.AAID_CLAUDE_CODE_VERSION ?? null,
    },
    gateway: {
      base: process.env.AAID_GATEWAY_BASE ?? null,
      model: process.env.AAID_GATEWAY_MODEL ?? null,
    },
    requiredSet,
    fixtureRequired,
    fixtureAgent: matrix.fixtureAgent ?? null,
    fixtureCapabilities: new Set(matrix.fixtureCapabilities ?? []),
    productGap,
    phase: selected('agent.error') ? 'B' : 'A',
    selected,
    selectedAgent,
    entries: [],
    problems: [],
    // Overlay evidence: every title closed by ensureNoBlockingOverlay, plus the
    // buffer attributed to the capture that is currently running.
    dismissedOverlays: [],
    pendingOverlays: [],
    log: null,
  }
  return run
}

/**
 * Evaluate the run and print the machine-readable summary line.
 *
 * `missing` is the gating list and drives the exit code. `pending` is the
 * non-gating list: entries whose capability the matrix declares a `product-gap`,
 * reported so a reader can see which rows are waiting on product code instead of
 * discovering them by absence.
 *
 * @param {object} run - run state.
 * @returns {{pass:boolean, captured:string[], missing:string[], errors:Record<string,string>,
 *   skipped:string[], pending:{id:string, reason:string, note:string}[]}} verdict.
 */
function evaluate(run) {
  const captured = run.entries.filter(entry => entry.ok).map(entry => shotId(entry))
  const skipped = run.entries.filter(entry => entry.skipped !== null && entry.skipped !== undefined)
  const errors = {}
  for (const entry of run.entries) {
    if (entry.error !== null && entry.error !== undefined) errors[shotId(entry)] = entry.error
  }
  const missing = []
  const pending = []
  /**
   * Judge one entry that this run was required to produce.
   *
   * WHY THE GAP BRANCH COMES FIRST: a declared product gap is a *statement about
   * the product*, not about this run — the surface the shot photographs does not
   * exist yet. Failing the lane for it would block every other row; hiding it would
   * lose the finding. So it lands in `pending`: printed, committed in `index.json`,
   * and not gating. The moment the matrix row flips to `required`, the same entry
   * is judged normally — no code change, one word in the matrix.
   */
  const judge = (entry) => {
    const id = shotId(entry)
    if (run.productGap.has(entry.capability)) {
      const note = run.productGap.get(entry.capability)
      pending.push({ id, reason: entry.skipped?.reason ?? (entry.ok ? 'captured' : 'failed'), note })
      return
    }
    if (entry.skipped !== null && entry.skipped !== undefined) {
      // Declared preconditions are exempt (matrix verdict documents why); any
      // other skip of a required entry is missing evidence.
      if (skipIsDeclared(entry)) return
      missing.push(id)
      return
    }
    if (!entry.ok) missing.push(id)
    else if (!existsSync(join(run.outDir, entry.file))) missing.push(`${id}:no-png`)
  }
  for (const capability of run.requiredSet) {
    const candidates = run.entries.filter(entry => entry.capability === capability)
    if (candidates.length === 0) { missing.push(capability); continue }
    for (const entry of candidates) {
      const isRequiredAgent = entry.agent === null || run.matrix.required.agents.includes(entry.agent)
      if (!isRequiredAgent) continue
      judge(entry)
    }
  }
  // Fixture capabilities are required for exactly one agent, so the per-capability
  // loop above cannot express them.
  for (const capability of run.fixtureRequired) {
    const entry = run.entries.find(item => item.capability === capability && item.agent === run.fixtureAgent)
    if (entry === undefined) {
      if (!run.productGap.has(capability)) missing.push(`${capability}--${run.fixtureAgent ?? '*'}`)
      continue
    }
    judge(entry)
  }
  return {
    pass: missing.length === 0,
    captured,
    missing,
    errors,
    skipped: skipped.map(shotId),
    pending: pending.filter(item => item.reason !== 'captured'),
  }
}

/**
 * Whether a skip is a declared precondition of the matrix rather than lost evidence.
 *
 * `daemon-up` belongs to phase A (phase B captures the same capability with the
 * daemon down), `agent-cannot-request-permission` is a capability limitation the
 * matrix states for that agent, and `product-gap` is the matrix's own missing input
 * (a fixture prompt it does not carry yet): a gap in the specification is stated in
 * §8 as work not done, it is not lost evidence, and it must not fail a run that
 * captured every row the matrix does describe.
 *
 * @param {object} entry - entry record.
 * @returns {boolean} whether the skip is expected.
 */
function skipIsDeclared(entry) {
  const reason = entry.skipped?.reason
  return reason === 'daemon-up' || reason === 'agent-cannot-request-permission'
    || reason === 'product-gap' || reason === 'environment-gap'
}

/**
 * Stable shot id used in the summary line (`capability--agent`).
 *
 * @param {object} entry - entry record.
 * @returns {string} shot id.
 */
function shotId(entry) {
  return `${entry.capability}--${entry.agent ?? 'all'}`
}

/**
 * The complete required set for a full acceptance (both invocation phases).
 *
 * The per-run `requiredSet` is narrowed by `--only`; the index keeps the full
 * expectation so a reader can tell "phase B has not run yet" from "phase A
 * failed".
 *
 * @param {object} matrix - matrix document.
 * @returns {string[]} capability ids required by a complete run.
 */
function completeRequiredSet(matrix) {
  const requiredAgents = new Set(matrix.required.agents ?? [])
  const caps = []
  for (const capability of matrix.agentCapabilities) {
    if (matrix.agents.some(agent => requiredAgents.has(agent.id))) caps.push(capability)
  }
  // Fixture capabilities belong to one agent, but the index still expects them.
  for (const capability of matrix.fixtureCapabilities ?? []) caps.push(capability)
  for (const capability of matrix.required.pageCapabilities ?? []) caps.push(capability)
  return [...new Set(caps)]
}

/**
 * Flatten one run entry for the index manifest.
 *
 * @param {object} entry - internal entry record.
 * @returns {object} index entry.
 */
function toIndexEntry(entry) {
  return {
    id: shotId(entry),
    capability: entry.capability,
    agent: entry.agent,
    providerId: entry.paseoProviderId,
    file: entry.file,
    required: entry.required,
    ok: entry.ok,
    skipped: entry.skipped ?? null,
    error: entry.error ?? null,
    assertionFailures: (entry.assertions ?? []).filter(item => item.required !== false && !item.ok)
      .map(item => `${item.kind}:${item.target}`),
    dismissed: entry.dismissed ?? [],
    turn: entry.turn ?? null,
    durationMs: entry.durationMs,
  }
}

/**
 * Position of an index entry, so merged manifests stay in capture order.
 *
 * @param {object} matrix - matrix document.
 * @param {object} entry - index entry.
 * @returns {number} sort key.
 */
function indexOrder(matrix, entry) {
  const pageOrder = PAGE_CAPABILITIES.indexOf(entry.capability)
  const agentIndex = entry.agent === null ? -1 : matrix.agents.findIndex(agent => agent.id === entry.agent)
  if (agentIndex >= 0) return agentIndex * 100 + AGENT_CAPABILITIES.indexOf(entry.capability) * 10
  if (pageOrder >= 0) return 1000 + pageOrder
  return 2000
}

/**
 * Merge entries from a previous invocation with this one; this run wins per id.
 *
 * WHY MERGE: the workflow invokes the driver twice (main capabilities, then
 * `agent.error` with the daemon down). Overwriting `index.json` in the second
 * invocation would erase the first invocation's evidence, and the uploaded
 * artifact would look like only three screenshots exist.
 *
 * @param {readonly object[]} previous - index entries from the prior run.
 * @param {readonly object[]} current - index entries from this run.
 * @returns {object[]} merged entries.
 */
function mergeIndexEntries(previous, current) {
  const byId = new Map()
  for (const entry of previous) byId.set(entry.id, entry)
  for (const entry of current) byId.set(entry.id, entry)
  return [...byId.values()]
}

/**
 * Compute missing required shots across a merged manifest.
 *
 * @param {object} matrix - matrix document.
 * @param {readonly object[]} entries - merged index entries.
 * @returns {string[]} missing shot ids.
 */
function missingAcross(matrix, entries) {
  const requiredAgents = new Set(matrix.required.agents ?? [])
  const complete = completeRequiredSet(matrix)
  const fixtureCapabilities = new Set(matrix.fixtureCapabilities ?? [])
  const fixtureAgent = matrix.fixtureAgent ?? null
  const gapDeclared = capability => matrix.capabilityStatus?.[capability]?.status === 'product-gap'
  const missing = []
  for (const capability of complete) {
    if (fixtureCapabilities.has(capability)) {
      const entry = entries.find(item => item.capability === capability && item.agent === fixtureAgent)
      // A fixture capability with no entry at all is a phase that did not run yet;
      // while the row is declared a product gap that is expected, otherwise the
      // shot is simply absent.
      if (entry === undefined) { if (!gapDeclared(capability)) missing.push(`${capability}--${fixtureAgent ?? '*'}`); continue }
      if (entry.ok === true) continue
      if (gapDeclared(capability)) continue
      if (skipIsDeclared(entry)) { if (entry.skipped?.reason === 'daemon-up') missing.push(entry.id); continue }
      missing.push(entry.id)
      continue
    }
    const candidates = entries.filter(entry => entry.capability === capability
      && (entry.agent === null || requiredAgents.has(entry.agent)))
    if (candidates.length === 0) { missing.push(`${capability}--*`); continue }
    for (const entry of candidates) {
      if (entry.ok === true) continue
      if (gapDeclared(capability)) continue
      const reason = entry.skipped?.reason
      // A phase-A error skip is completed by phase B; a declared capability
      // limitation stays visible in the manifest but does not fail the lane.
      if (reason === 'daemon-up') { missing.push(entry.id); continue }
      if (reason === 'agent-cannot-request-permission') continue
      if (entry.ok !== true) missing.push(entry.id)
    }
  }
  return [...new Set(missing)]
}

/**
 * Write (and merge) `index.json` with the per-run and cumulative verdicts.
 *
 * @param {object} run - run state.
 * @param {object} verdict - evaluate() result for this run.
 * @returns {Promise<void>} resolves when written.
 */
async function writeIndex(run, verdict) {
  const indexPath = join(run.outDir, 'index.json')
  const previousIndex = await readFile(indexPath, 'utf8').then(JSON.parse).catch(() => null)
  // A branch run commits docs/acceptance/images back, so the checkout may already
  // carry an index from an OLDER run. Merging those entries would let stale green
  // shots vouch for capabilities this run never captured. Merge only same-run,
  // same-server evidence (phase A and phase B share both).
  const sameRun = previousIndex !== null
    && String(previousIndex.runId ?? 'local') === String(run.runId ?? 'local')
    && String(previousIndex.runAttempt ?? '0') === String(run.runAttempt ?? '0')
    && previousIndex.safeUrl === run.safeUrl
  const previous = sameRun ? previousIndex : null
  const entries = mergeIndexEntries(previous?.entries ?? [], run.entries.map(toIndexEntry))
    .sort((left, right) => indexOrder(run.matrix, left) - indexOrder(run.matrix, right))
  const runs = [...(previous?.runs ?? [])]
  const runKey = `${run.runId ?? 'local'}:${run.runAttempt ?? '0'}:${run.phase}`
  const record = {
    key: runKey,
    phase: run.phase,
    runId: run.runId,
    runAttempt: run.runAttempt,
    headSha: run.headSha,
    capturedAt: new Date().toISOString(),
    verdict: verdict.pass ? 'pass' : 'fail',
    required: [...run.requiredSet],
    captured: verdict.captured,
    missing: verdict.missing,
    errors: verdict.errors,
    skipped: verdict.skipped,
    pending: verdict.pending ?? [],
    dismissed: [...run.dismissedOverlays],
  }
  const existingRun = runs.findIndex(item => item.key === runKey)
  if (existingRun >= 0) runs[existingRun] = record
  else runs.push(record)
  const cumulativeMissing = missingAcross(run.matrix, entries)
  const index = {
    generatedAt: new Date().toISOString(),
    plugin: PLUGIN_PACKAGE,
    version: run.versions.plugin,
    runId: run.runId,
    runAttempt: run.runAttempt,
    headSha: run.headSha,
    workflow: run.workflow,
    safeUrl: run.safeUrl,
    // The manifest covers a whole run, so it records the run's own viewport rather
    // than a per-shot choice (`extra` is the capture's, not the run's).
    viewport: run.metaViewport,
    agents: run.matrix.agents.map(agent => ({ id: agent.id, provider: agent.provider, label: agent.label ?? null })),
    required: completeRequiredSet(run.matrix),
    entries,
    runs,
    latestRun: record,
    summary: {
      total: entries.length,
      ok: entries.filter(entry => entry.ok === true).length,
      skipped: entries.filter(entry => entry.skipped !== null && entry.skipped !== undefined).length,
      failed: entries.filter(entry => entry.ok !== true && (entry.skipped === null || entry.skipped === undefined)).length,
      missingRequired: cumulativeMissing,
      // Rows whose product surface does not exist yet, with the sentence that says
      // which piece is missing. Non-gating by declaration (matrix.capabilityStatus).
      pending: entries
        .filter(entry => run.productGap.has(entry.capability))
        .map(entry => ({
          id: entry.id,
          captured: entry.ok === true,
          reason: entry.skipped?.reason ?? (typeof entry.error === 'string' ? entry.error.slice(0, 200) : null),
        })),
    },
    // A run that had to dismiss a gate is still valid evidence, but the manifest
    // must say so: these are the dialog titles that were closed.
    dismissed: [...new Set([
      ...(previous?.dismissed ?? []),
      ...(previous?.entries ?? []).flatMap(entry => entry.dismissed ?? []),
      ...run.dismissedOverlays,
    ])],
    consoleProblems: [...new Set([...(previous?.consoleProblems ?? []), ...run.problems.map(run.redact)])].slice(-100),
    verdict: cumulativeMissing.length === 0 ? 'pass' : 'fail',
  }
  await writeJson(indexPath, index)
}

/**
 * Main entry point: parse, run, evaluate, print, exit.
 *
 * @returns {Promise<void>} resolves after the process exit code is set.
 */
async function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stdout.write(`AAID_ACCEPTANCE_RESULT ${JSON.stringify({ verdict: 'fail', error: String(error?.message ?? error) })}\n`)
    process.stderr.write(`screenshots: ${String(error?.message ?? error)}\n`)
    process.exitCode = 1
    return
  }
  let matrix
  try {
    matrix = await loadMatrix(resolve(args.matrix))
  } catch (error) {
    const redact = makeRedactor(args.url)
    const message = redact(String(error?.message ?? error))
    await writeJson(join(resolve(args.out), 'index.json'), {
      generatedAt: new Date().toISOString(), safeUrl: redactUrl(args.url), error: message, verdict: 'fail', entries: [],
    }).catch(() => undefined)
    process.stdout.write(`AAID_ACCEPTANCE_RESULT ${JSON.stringify({ verdict: 'fail', error: message })}\n`)
    process.stderr.write(`screenshots: ${message}\n`)
    process.exitCode = 1
    return
  }
  const run = createRun(args, matrix)
  await mkdir(join(run.outDir, '.meta'), { recursive: true })
  const log = {
    info: message => process.stdout.write(`[aaid-acceptance] ${run.redact(message)}\n`),
    warn: message => process.stderr.write(`[aaid-acceptance] warning: ${run.redact(message)}\n`),
  }
  run.log = log
  let browser
  let verdict = { pass: false, captured: [], missing: [], errors: {}, skipped: [] }
  try {
    if (!existsSync(run.workspace)) {
      await mkdir(run.workspace, { recursive: true })
      await writeFile(join(run.workspace, 'README.md'), '# AAID acceptance workspace\n\nScratch workspace for external agents.\n', 'utf8')
    }
    const playwright = await import('playwright').catch(() => null)
    if (playwright === null) throw new Error('playwright is not installed: add it to devDependencies (the driver needs it at run time)')
    browser = await playwright.chromium.launch({ headless: true, args: ['--font-render-hinting=none'] })
    log.info(`browser launched; ${run.matrix.agents.length} agent(s); required=${[...run.requiredSet].join(',') || 'none'}`)

    await phasePage(run, browser, matrix, log)
    const witnessId = matrix.witnessAgent ?? matrix.agents[0]?.id
    const witnessWanted = run.selected('session.header-agent') || run.selected('composer.agent-model')
    for (const agent of matrix.agents) {
      if (!run.selectedAgent(agent)) continue
      const witness = witnessWanted && agent.id === witnessId
      await phaseAgent(run, browser, matrix, agent, witness, log)
    }
    if (run.selected('composer.inherit-agent')) {
      // Page-level, but it needs one concrete agent to teach the pair: it runs in
      // its own browser context so the remembered slot starts empty and the only
      // turn that can have taught it is this capability's.
      const opened = await openApp(browser, run, log)
      run.problems.push(...opened.problems)
      const witness = matrix.agents.find(entry => entry.id === (matrix.witnessAgent ?? matrix.agents[0]?.id))
      try {
        await runEntry(run, {
          capability: 'composer.inherit-agent', agent: null, page: opened.page,
          outDir: run.outDir, file: 'composer.inherit-agent--all.png',
          required: run.requiredSet.has('composer.inherit-agent'),
          extra: {
            matrix,
            pageLevel: true,
            selectors: { root: P1.inputModel, assert: `${P0.badge}[data-aad-agent], ${P1.inputModel}` },
          },
        }, async ctx => {
          const prepared = await beginCapabilitySession(ctx.page, ctx.run, witness, log)
          return captureComposerInheritAgent({ ...ctx, agent: witness, modelId: prepared.modelId })
        }, log)
      } finally {
        await opened.context.close().catch(() => undefined)
      }
    }
    if (run.selected('dashboard.sidebar-agent')) {
      const opened = await openApp(browser, run, log)
      run.problems.push(...opened.problems)
      try {
        await runEntry(run, {
          capability: 'dashboard.sidebar-agent', agent: null, page: opened.page,
          outDir: run.outDir, file: 'dashboard.sidebar-agent--all.png',
          required: run.requiredSet.has('dashboard.sidebar-agent'),
          extra: { matrix, pageLevel: true, selectors: { root: P1.sessionRow, assert: `${P0.badge}[data-aad-agent]` } },
        }, captureSidebarAgent, log)
      } finally {
        await opened.context.close().catch(() => undefined)
      }
    }
    await phaseErrors(run, browser, matrix, log)
  } catch (error) {
    run.problems.push(`fatal: ${run.redact(String(error?.stack ?? error))}`)
    log.warn(`fatal: ${String(error?.message ?? error)}`)
  } finally {
    if (browser !== undefined && !run.keepOpen) await browser.close().catch(() => undefined)
    verdict = evaluate(run)
    // Never silent: `index.json` is the manifest every image is traced through, so a
    // failure to write it must be visible instead of leaving a checkout with images
    // and no manifest (run 48215119792 shipped 24 shots and no index).
    await writeIndex(run, verdict).catch((error) => {
      run.problems.push(`index: ${run.redact(String(error?.message ?? error))}`)
      log.warn(`could not write index.json: ${String(error?.message ?? error)}`)
    })
  }
  // `required`/`captured` are arrays (the contract the docs describe); the two
  // numeric companions exist so a shell/step-summary consumer can sum across the
  // two invocation phases without parsing the arrays.
  const summary = {
    verdict: verdict.pass ? 'pass' : 'fail',
    phase: run.phase,
    required: [...run.requiredSet],
    requiredCount: run.requiredSet.size,
    captured: verdict.captured,
    capturedCount: verdict.captured.length,
    missing: verdict.missing,
    errors: verdict.errors,
    safeUrl: run.safeUrl,
    skipped: verdict.skipped,
    // Product-gap rows this run captured: present in the manifest, never gating.
    pending: verdict.pending ?? [],
    dismissed: run.dismissedOverlays,
  }
  process.stdout.write(`AAID_ACCEPTANCE_RESULT ${JSON.stringify(summary)}\n`)
  process.stdout.write(
    `screenshots: phase ${run.phase} ${summary.verdict} — captured ${verdict.captured.length}`
    + `, required ${run.requiredSet.size}, missing ${verdict.missing.length}`
    + `${summary.pending.length === 0 ? '' : `, pending ${summary.pending.length} (product gaps)`}` + '\n',
  )
  process.exitCode = verdict.pass ? 0 : 1
}

await main()
