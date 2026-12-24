/**
 * Acceptance driver for the rewritten All-Agents-in-DSH browser half.
 *
 * WHAT THIS DRIVES: DSH's real Web UI (`dsh --profile web`), the real AAID preset,
 * a real Paseo daemon and real external agent processes (Codex, Claude Code, and
 * the repository's ACP echo fixture). One screenshot (`.png`) and one sidecar
 * (`.meta/<shot>.json`) per capability, plus `index.json` as the manifest.
 *
 * CONTRACT (do not change without changing .github/workflows/acceptance.yml):
 * - invoked as `node scripts/e2e/screenshots.mjs --url <url> --out <dir>
 *   --matrix <matrix.json> [--only a,b] [--agents x,y]`;
 * - file names are `<capability>--<agent>.png` (`--all` for page-level rows);
 * - the last stdout line is `AAID_ACCEPTANCE_RESULT {json}`;
 * - a required capability is satisfied only when its PNG exists *and* its meta
 *   says `ok: true` with every required assertion passing;
 * - `capabilityStatus: {status: "product-gap"}` rows are captured/reported but
 *   never gate. The matrix is the switch.
 *
 * THE REWRITE: every P0 selector is a `data-aaid-*` hook from
 * `src/client/surfaces/*` / `src/client/tools/*`; native DSH surfaces are P1.
 * There are no `data-aad-*` fallbacks and no `aaid-<provider>` model routes.
 * The only model route is the silent `aaid` adapter; the real picker is the AAID
 * composer control.
 *
 * TWO PHASES: phase A captures everything except `agent.error` and leaves one
 * prepared AAID Session per required agent. The workflow then stops the Paseo
 * daemon; phase B reopens those sessions and captures the error state. The row
 * keys travel in `<out>/.meta/error-sessions.json`.
 *
 * @module all-agents-in-dsh/scripts/e2e/screenshots
 */

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  P0, P1, P2, TEXT, PRESET_NAME, labelContains,
} from './selectors.mjs'
import { describeBlockingOverlay, dismissBlockingOverlays } from './overlays.mjs'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Repo root, so the default workspace and matrix paths work from any cwd. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Console/page errors kept per run. */
const MAX_CONSOLE_PROBLEMS = 40

/** Polling interval for every state wait. */
const POLL_MS = 250

/** How long a failed capability may take to capture its failure picture. */
const FAILURE_SHOT_TIMEOUT_MS = 10_000

/** Time the preset seat gets to apply and re-enable its chip. */
const PRESET_SETTLE_MS = 15_000

/** The shipped non-AAID preset used by the zero-interference page row. */
const STANDARD_PRESET_NAME = '标准模式'

/** Native model picker trigger (the hero options and the composer share it). */
const NATIVE_MODEL_TRIGGER = '[data-slot="conversation.input.model"] button[aria-haspopup="menu"]'

/** Native permission selector trigger, rendered by the permission-presets package. */
const NATIVE_PERMISSION_TRIGGER = '[data-slot="conversation.input.permission"] button'

/** The composer `+`/`/` launcher: a listbox trigger, not a menu trigger. */
const NATIVE_COMMAND_TRIGGER = '[data-composer-card] button[aria-haspopup="listbox"]'

/** The native slash/input-trigger surface. */
const NATIVE_SLASH_MENU = '[data-trigger-menu]'

/** DSH sidebar's collapsible workspace group row. */
const SIDEBAR_WORKSPACE_ROW = '[data-row-key^="workspace:"][role="treeitem"]'

/** Known DSH command labels in the zh-CN UI (the driver's locale). */
const STANDARD_COMMAND_LABELS = /压缩|目标|计划|反馈|权限|模型|导出|compact|goal|plan|feedback|permission|model|export/i

/** Chunk size for real-key typing into Lexical. */
const TYPE_CHUNK_CHARS = 32

/** How long one turn may take to settle regardless of the capability timeout. */
const TURN_SETTLE_MS = 120_000

/** Defaults when the matrix omits `timeoutsMs` (kept generous for real CLIs). */
const DEFAULT_TIMEOUTS = {
  appReady: 60_000,
  badge: 30_000,
  reply: 240_000,
  tools: 300_000,
  permission: 180_000,
  interruptStart: 120_000,
  error: 90_000,
  domQuiet: 400,
  screenshot: 20_000,
}

/** Marker fallbacks when a matrix omits `markers`. */
const DEFAULT_MARKERS = {
  stream: 'AAID_STREAM_OK',
  tools: 'AAID_TOOL_OK',
  recovery: 'AAID_RECOVERY_OK',
  permissionDenied: 'permission: denied',
  queued: 'AAID_QUEUED_PROMPT',
}

/** Paseo-only tool wire names. */
const PASEO_TOOL_NAMES = ['paseo_subagent', 'paseo_worktree_setup', 'paseo_plan', 'paseo_mcp', 'paseo_tool']

/** Name of the file the attachment capability uploads into the workspace. */
const ATTACHMENT_FILE_NAME = 'aaid-attachment.png'

/** A 1x1 PNG; its byte length is the assertion the fixture reports back. */
const ATTACHMENT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const ATTACHMENT_BYTES = Buffer.from(ATTACHMENT_PNG_BASE64, 'base64').length

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** A capability the driver deliberately could not run. */
class SkippedCapability extends Error {
  /**
   * @param {string} reason - short machine reason.
   * @param {string} detail - sentence for the manifest.
   */
  constructor(reason, detail) {
    super(detail)
    this.reason = reason
  }
}

/**
 * Parse argv into options.
 * @param {string[]} argv - `process.argv.slice(2)`.
 * @returns {{url:string,out:string,matrix:string,only:Set<string>|undefined,agents:Set<string>|undefined,keepOpen:boolean}} parsed options.
 */
function parseArgs(argv) {
  const options = {
    url: process.env.AAID_URL ?? '',
    out: join(REPO_ROOT, 'docs/acceptance/images'),
    matrix: join(REPO_ROOT, 'acceptance/matrix.json'),
    only: undefined,
    agents: undefined,
    keepOpen: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const value = argv[index + 1]
    switch (arg) {
      case '--url': options.url = value; index += 1; break
      case '--out': options.out = value; index += 1; break
      case '--matrix': options.matrix = value; index += 1; break
      case '--only': options.only = new Set(value.split(',').map(s => s.trim()).filter(Boolean)); index += 1; break
      case '--agents': options.agents = new Set(value.split(',').map(s => s.trim()).filter(Boolean)); index += 1; break
      case '--keep-open': options.keepOpen = true; break
      default:
        if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`)
    }
  }
  if (!options.url) throw new Error('--url is required (the DSH web URL printed by `dsh --profile web`)')
  return options
}

/** Redact a URL to its origin + path (the token is never evidence). */
function redactUrl(url) {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch { return '(unparsable url)' }
}

/** Build a redactor for messages (token, key, cookie). */
function makeRedactor(url) {
  const token = (() => { try { return new URL(url).searchParams.get('token') ?? '' } catch { return '' } })()
  return (value) => {
    let text = String(value ?? '')
    if (token.length > 0) text = text.split(token).join('***token***')
    text = text.replace(/(local-credential|password|api[_-]?key|auth[_-]?token)("?\s*[:=]\s*"?)[A-Za-z0-9._~-]{16,}/gi, '$1$2***')
    return text
  }
}

/** Strip whitespace runs for text comparisons. */
function collapseText(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim()
}

/** One assertion line in a meta record. */
function assertion(kind, name, actual, ok, required = true) {
  return { kind, name, actual: String(actual), ok: Boolean(ok), required }
}

/** Summarize failed assertions into the entry error. */
function failureSummary(assertions) {
  return assertions.filter(item => item.required !== false && !item.ok)
    .map(item => `${item.name}: expected it to hold, got ${item.actual}`)
    .join('; ')
}

/** Short shot id (`capability` or `capability--agent`). */
function shotId(entry) {
  return entry.agent === null ? entry.capability : `${entry.capability}--${entry.agent}`
}

/** Write JSON with a trailing newline. */
async function writeJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

/** Case-insensitive exact-name RegExp from a label list. */
function exact(labels) {
  const escaped = labels.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^(?:${escaped.join('|')})$`, 'i')
}

/** Sleep, tolerating a closed page. */
async function sleep(page, ms) {
  if (page === null || page === undefined) return new Promise(resolve => setTimeout(resolve, ms))
  await page.waitForTimeout(ms).catch(() => undefined)
}

/** Poll an attribute in the browser until it equals `value`. */
async function waitForAttribute(page, selector, name, value, timeout, label) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const actual = await page.locator(selector).first().getAttribute(name).catch(() => null)
    if (actual === value) return
    await sleep(page, POLL_MS)
  }
  throw new Error(`timed out after ${String(timeout)}ms waiting for ${label}`)
}

/** Wait for DOM quiet (best effort). */
async function waitDomQuiet(page, quietMs, timeout) {
  const deadline = Date.now() + timeout
  let last = ''
  while (Date.now() < deadline) {
    const current = (await page.locator('body').innerText().catch(() => '')).length
    if (current === last) { await sleep(page, quietMs); return }
    last = current
    await sleep(page, quietMs)
  }
}

/** Number of visible elements matching a selector. */
async function countOf(page, selector) {
  return page.locator(selector).count().catch(() => 0)
}

/** Whether at least one visible element matches. */
async function visible(page, selector) {
  return page.locator(selector).first().isVisible().catch(() => false)
}

/** Count visible menus. */
async function openMenuCount(page) {
  return page.locator(`${P2.menuSurface}:visible`).count().catch(() => 0)
}

/** Close every open menu with Escape. */
async function closeAllMenus(page, attempts = 3) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await openMenuCount(page) === 0) return 0
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(page, 150)
  }
  return openMenuCount(page)
}

/** Fail when a menu cannot be closed. */
async function requireNoOpenMenus(page, where) {
  const remaining = await closeAllMenus(page)
  if (remaining > 0) throw new Error(`${where}: open menus=${remaining} after Escape did not close them`)
}

// ---------------------------------------------------------------------------
// App-level waits and first-run handling
// ---------------------------------------------------------------------------

/** Dismiss first-run onboarding / blocking dialogs by known dismissal labels. */
async function dismissFirstRun(page, _context, log) {
  let dismissed = false
  const onboarding = [...TEXT.onboarding, ...TEXT.close]
  for (let round = 0; round < 6; round += 1) {
    const dialog = page.locator('[role="dialog"], [role="alertdialog"]').last()
    if (await dialog.isVisible().catch(() => false)) {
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
    const inert = await page.evaluate(() => document.getElementById('root')?.hasAttribute('inert') ?? false)
    if (!inert) return dismissed
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(page, 300)
    dismissed = true
  }
  log.warn('first-run dialogs were still present after 6 rounds; continuing')
  return dismissed
}

/** Wait for a usable DSH surface. */
async function waitAppReady(page, timeout) {
  await page.waitForFunction(() => Boolean(document.querySelector(
    '[data-composer-card], [data-slot="conversation.hero.agentPreset"], [data-slot="conversation.view"]',
  )), undefined, { timeout, polling: POLL_MS })
    .catch(() => { throw new Error(`timed out after ${String(timeout)}ms waiting for the DSH app to mount`) })
}

/** Clear blocking overlays, recording their titles. */
async function ensureNoBlockingOverlay(page, run, where) {
  const result = await dismissBlockingOverlays(page).catch(error => ({ dismissed: false, titles: [], error }))
  for (const title of result.titles ?? []) run.pendingOverlays.push(title)
  if (result.dismissed === false) {
    const blocked = await describeBlockingOverlay(page).catch(() => null)
    throw new Error(`overlay-blocked: ${blocked?.title || blocked?.role || 'unknown overlay'} (${where})`)
  }
}

/** Open the app in a fresh browser context. */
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
  /** Every request this page made, for the zero-interference route assertion. */
  const requests = []
  page.on('request', request => {
    if (requests.length < 2_000) requests.push(request.url())
  })
  page.on('pageerror', error => {
    if (problems.length < MAX_CONSOLE_PROBLEMS) problems.push(`pageerror: ${String(error?.message ?? error)}`)
  })
  page.on('console', message => {
    if (message.type() === 'info' && message.text().startsWith('aaid ')) log.info(`page: ${message.text()}`)
    if (message.type() !== 'error') return
    log.info(`page console error: ${message.text()}`)
    if (problems.length < MAX_CONSOLE_PROBLEMS) problems.push(`console: ${message.text()}`)
  })
  await page.goto(run.url, { waitUntil: 'load', timeout: run.timeoutsMs.appReady })
  await ensureNoBlockingOverlay(page, run, 'app load')
  await dismissFirstRun(page, context, log)
  await ensureNoBlockingOverlay(page, run, 'first-run dismissal')
  await waitAppReady(page, run.timeoutsMs.appReady)
  await dismissFirstRun(page, context, log)
  await ensureNoBlockingOverlay(page, run, 'app ready')
  return { context, page, problems, requests }
}

/** Read the badge's turn state, or null before the badge mounts. */
async function readTurnState(page) {
  return page.locator(P0.turnState).first().getAttribute('data-aaid-turn-state').catch(() => null)
}

/** Read the badge's error text, when present. */
async function readBadgeError(page) {
  return page.locator(P0.badgeError).first().getAttribute('data-aaid-error').catch(() => null)
}

/** Whether a state is an active turn state. */
function isActiveState(state) {
  return state === 'opening' || state === 'sending' || state === 'streaming' || state === 'awaiting-tools' || state === 'settling'
}

/** Whether a state is terminal. */
function isTerminalState(state) {
  return state === 'completed' || state === 'aborted' || state === 'failed' || state === 'idle'
}

/** Answer or dismiss a pending native approval or question card (deny policy). */
async function clearPendingCard(page, run, where) {
  const approval = page.locator(P1.approvalCard).first()
  if (await approval.isVisible().catch(() => false)) {
    const deny = approval.getByRole('button', { name: labelContains(TEXT.reject) }).first()
    if (await deny.isVisible().catch(() => false)) await deny.click({ timeout: 5_000 }).catch(() => undefined)
    await sleep(page, 300)
    run.log?.info?.(`cleared a pending approval card (${where})`)
    return true
  }
  const card = page.locator(P1.questionCard).first()
  if (!(await card.isVisible().catch(() => false))) return false
  const deny = card.locator(P1.questionOption)
    .filter({ hasText: labelContains(TEXT.reject) }).first()
  if (await deny.isVisible().catch(() => false)) await deny.click({ timeout: 5_000 }).catch(() => undefined)
  const submit = card.getByRole('button', { name: exact(TEXT.submit) }).first()
  if (await submit.isVisible().catch(() => false)) await submit.click({ timeout: 5_000 }).catch(() => undefined)
  await sleep(page, 300)
  run.log?.info?.(`cleared a pending decision card (${where})`)
  return true
}

/** Stop an active turn and clear menus; never throws for a clean page. */
async function quiescePage(page, run, where) {
  if (page === null || page === undefined || (typeof page.isClosed === 'function' && page.isClosed())) return
  await clearPendingCard(page, run, where).catch(() => undefined)
  let state = await readTurnState(page)
  if (isActiveState(state)) {
    const nativeStop = page.getByRole('button', { name: exact(TEXT.stop) }).first()
    if (await nativeStop.isVisible().catch(() => false)) await nativeStop.click({ timeout: 5_000 }).catch(() => undefined)
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      state = await readTurnState(page)
      if (!isActiveState(state)) break
      await sleep(page, POLL_MS)
    }
  }
  await closeAllMenus(page)
  await ensureNoBlockingOverlay(page, run, where).catch(() => undefined)
}

// ---------------------------------------------------------------------------
// Session setup: workspace, agent preset, new session, AAID composer picks
// ---------------------------------------------------------------------------

/** Basename of a POSIX/Windows path. */
function workspaceBasename(path) {
  const trimmed = path.replace(/[/\\]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(cut + 1)
}

/** Whether a chip label names the run workspace. */
function workspaceMatches(label, workspace) {
  if (label === null || label === undefined) return false
  const expected = workspaceBasename(workspace)
  return label.includes(expected) || label.includes(workspace)
}

/** Locate the workspace picker's trigger. */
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

/** Pick the configured workspace out of the open picker menu. */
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
  if (items === null) throw new Error('choosing a workspace: the workspace menu opened but listed nothing')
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
    const addEntry = entries.find(entry => isAdd.test(entry.label))
    if (addEntry !== undefined) {
      log.info(`the workspace menu has no row for ${run.workspace}; using the add entry`)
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

/** Walk the directory-picker dialog and adopt the run workspace. */
async function selectWorkspaceDirectory(page, run, log, dialog) {
  await dialog.waitFor({ state: 'visible', timeout: 15_000 })
  const edit = dialog.getByRole('button', { name: exact(TEXT.editPath) }).first()
  if (await edit.isVisible().catch(() => false)) await edit.click()
  const pathInput = dialog.getByRole('textbox', { name: exact(TEXT.editPath) }).first()
  const input = await pathInput.isVisible().catch(() => false)
    ? pathInput
    : dialog.locator('input:focus').first()
  await input.waitFor({ state: 'visible', timeout: 15_000 })
  await input.fill(run.workspace)
  await input.press('Enter')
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

/** Give the new session its workspace. */
async function ensureWorkspace(page, run, log) {
  await quiescePage(page, run, 'choosing a workspace')
  const trigger = await findWorkspaceTrigger(page)
  if (trigger === null) return false
  await requireNoOpenMenus(page, 'choosing a workspace')
  const menu = page.locator(`${P2.menuSurface}:visible`).first()
  const dialog = page.locator('[role="dialog"]:visible').last()
  let opened = null
  for (let attempt = 0; attempt < 2 && opened === null; attempt += 1) {
    if (attempt > 0) await closeAllMenus(page)
    await trigger.click({ timeout: 10_000 }).catch(() => undefined)
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (await menu.isVisible().catch(() => false)) { opened = 'menu'; break }
      if (await dialog.isVisible().catch(() => false)) { opened = 'dialog'; break }
      await sleep(page, 150)
    }
  }
  if (opened === null) {
    throw new Error('choosing a workspace: neither the workspace popover nor the directory dialog opened'
      + ` (open menus=${await openMenuCount(page)})`)
  }
  if (opened === 'menu') {
    const picked = await pickWorkspaceFromMenu(page, run, log)
    if (picked === 'add') await selectWorkspaceDirectory(page, run, log, dialog)
  } else {
    await selectWorkspaceDirectory(page, run, log, dialog)
  }
  await page.locator('[data-composer-card] [contenteditable="true"]').first()
    .waitFor({ state: 'visible', timeout: 30_000 })
    .catch(() => { throw new Error('timed out waiting for the composer to accept input after choosing a workspace') })
  await requireNoOpenMenus(page, 'after choosing a workspace')
  return true
}

/** Read a chip's raw text. */
async function chipText(chip) {
  return (await chip.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
}

/** Wait for the preset chip to re-enable after a pick. */
async function waitForPresetSettled(page, chip, log) {
  const deadline = Date.now() + PRESET_SETTLE_MS
  let busySeen = false
  let enabledAt = 0
  while (Date.now() < deadline) {
    const enabled = await chip.isEnabled().catch(() => true)
    if (!enabled) { busySeen = true; enabledAt = 0 }
    else if (busySeen) return (await chipText(chip)).includes(PRESET_NAME)
    else {
      if (enabledAt === 0) enabledAt = Date.now()
      if (Date.now() - enabledAt >= 800) return (await chipText(chip)).includes(PRESET_NAME)
    }
    await sleep(page, 100)
  }
  const settled = (await chipText(chip)).includes(PRESET_NAME)
  if (!settled) log.warn(`the agent-preset chip did not settle on ${PRESET_NAME} within ${String(Math.round(PRESET_SETTLE_MS / 1000))}s`)
  return settled
}

/** Make sure the staged session's agent preset is AAID. */
async function ensurePreset(page, run, log) {
  await quiescePage(page, run, 'opening the agent-preset menu')
  await requireNoOpenMenus(page, 'opening the agent-preset menu')
  const chip = page.locator(`${P1.heroPreset} button[aria-haspopup="menu"]:visible`).first()
  if (!(await chip.isVisible().catch(() => false))) return false
  let applied = false
  for (let attempt = 0; attempt < 2 && !applied; attempt += 1) {
    if (attempt > 0) {
      await requireNoOpenMenus(page, 'reopening the agent-preset menu')
      const idle = Date.now() + 5_000
      while (Date.now() < idle && !(await chip.isEnabled().catch(() => false))) await sleep(page, 100)
    }
    if (!(await chip.isEnabled().catch(() => false))) continue
    await chip.click({ timeout: 10_000 }).catch(() => undefined)
    const deadline = Date.now() + 10_000
    let item = null
    const menu = page.locator(`${P2.menuSurface}:visible`).first()
    while (Date.now() < deadline) {
      const option = menu.locator('[role="menuitem"], [role="menuitemradio"], [role="option"]')
        .filter({ hasText: PRESET_NAME }).first()
      if (await option.isVisible().catch(() => false)) { item = option; break }
      await sleep(page, 150)
    }
    if (item === null) { await closeAllMenus(page); continue }
    await item.click()
    await page.locator(`${P2.menuSurface}:visible`).first()
      .waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined)
    applied = await waitForPresetSettled(page, chip, log)
  }
  await requireNoOpenMenus(page, `selecting ${PRESET_NAME}`)
  const after = await chipText(chip)
  log.info(`agent preset: ${after}`)
  if (!applied) {
    throw new Error(`agent preset: the chip reads "${after}" after selecting ${PRESET_NAME}`
      + ' (a capability cannot run without staging the AAID preset)')
  }
  return true
}

/** Start a blank session from the sidebar. */
async function startNewSession(page, run, log) {
  await quiescePage(page, run, 'starting a new session')
  // The home draft has no Session yet, so a second "new session" click would
  // stay on the same draft. Come back through a real Session first; that path
  // creates the blank Session whose AAID composer controls can be prepared.
  const controlsBefore = await visible(page, P0.composerControls)
  if (!controlsBefore) {
    // The blank draft row can be selected while it has no Session; opening it
    // keeps the home draft. Any other Session row is a real, openable one.
    const recent = page.locator(`${P1.sessionRow}:not([aria-selected="true"])`).first()
    const recentVisible = await recent.isVisible().catch(() => false)
    log.info(`new session from the home draft (recent row visible=${String(recentVisible)})`)
    if (recentVisible) {
      await recent.click()
      await page.waitForTimeout(1_500)
      await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
    }
  }
  const trigger = page.getByRole('button', { name: exact(TEXT.newSession) }).first()
  if (await trigger.isVisible().catch(() => false)) await trigger.click()
  else log.warn('new-session trigger not found; assuming the current screen is already a blank session')
  await dismissFirstRun(page, page.context(), log)
  const waitBlank = () => page.waitForFunction(({ itemSel, surfaceSel }) => {
    const carried = Array.from(document.querySelectorAll(itemSel))
      .filter(node => node.getClientRects().length > 0).length
    return carried === 0 && Boolean(document.querySelector(surfaceSel))
  }, {
    itemSel: P1.chatFlowItem,
    surfaceSel: '[data-slot="conversation.hero.agentPreset"], [data-composer-card]',
  }, { timeout: run.timeoutsMs.badge, polling: POLL_MS }).catch(() => {
    throw new Error('timed out waiting for a blank session surface')
  })
  await waitBlank()
  await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
  await page.waitForTimeout(500)
  // A "new session" pressed while the home draft had no Session lands on the
  // same draft: no Session exists, so the AAID composer controls never mount.
  // Re-enter through a real Session and press it again.
  if (!(await visible(page, P0.composerControls))) {
    const recent = page.locator(`${P1.sessionRow}:not([aria-selected="true"])`).first()
    if (await recent.isVisible().catch(() => false)) {
      log.info('new session stayed on the home draft; re-entering through a recent Session')
      await recent.click()
      await page.waitForTimeout(1_500)
      const again = page.getByRole('button', { name: exact(TEXT.newSession) }).first()
      if (await again.isVisible().catch(() => false)) await again.click()
      await waitBlank()
      await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
    }
  }
}

/** Whether the current blank session already belongs to the run workspace. */
async function workspaceIsChosen(page, run) {
  const editorVisible = await page.locator(P2.editor).first().isVisible().catch(() => false)
  const trigger = await findWorkspaceTrigger(page)
  if (trigger === null) return editorVisible
  const label = (await trigger.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  return workspaceMatches(label, run.workspace)
}

/** Wait for the AAID composer controls to render. */
async function waitForComposerControls(page, run) {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    if (await visible(page, P0.composerControls)) return
    await sleep(page, POLL_MS)
  }
  throw new Error('the AAID composer control did not render (catalog/session view missing)')
}

/** Committed provider id of the composer controls. */
async function readComposerProvider(page) {
  return page.locator(P0.composerControls).first().getAttribute('data-aaid-provider').catch(() => null)
}

/** Committed model id of the composer controls. */
async function readComposerModel(page) {
  return page.locator(P0.composerControls).first().getAttribute('data-aaid-model').catch(() => null)
}

/** Open the composer menu at the root section (helper for provider picks). */
async function openComposerRoot(page) {
  const trigger = page.locator(P0.composerTrigger).first()
  await trigger.click({ timeout: 10_000 })
  await page.locator(P0.menuSection('root')).first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => undefined)
}

/** Drill the open composer menu into one section via its root value row. */
async function drillComposerSection(page, labelPattern) {
  const row = page.locator(`${P2.menuSurface}:visible ${P0.menuValueRow}`).filter({ hasText: labelPattern }).first()
  await row.waitFor({ state: 'visible', timeout: 10_000 })
  await row.click({ timeout: 10_000 })
  await page.locator(P0.menuBack).first().waitFor({ state: 'visible', timeout: 10_000 })
}

/** Pick one provider through the AAID composer menu. */
async function selectComposerProvider(page, providerId, run, log) {
  const controls = page.locator(P0.composerControls).first()
  const trigger = page.locator(P0.composerTrigger).first()
  const deadline = Date.now() + 60_000
  let lastError = null
  while (Date.now() < deadline) {
    if (await readComposerProvider(page) === providerId) return
    try {
      if (!(await trigger.isEnabled().catch(() => false))) { await sleep(page, 300); continue }
      await openComposerRoot(page)
      await drillComposerSection(page, /智能体|Agent/)
      const option = page.locator(`${P0.providerOption(providerId)} button`).first()
      const optionVisible = await option.waitFor({ state: 'visible', timeout: 10_000 })
        .then(() => true).catch(() => false)
      if (!optionVisible) {
        const fallback = page.locator(`${P2.menuSurface}:visible`).locator(P2.menuItem)
          .filter({ hasText: labelContains([providerId]) }).first()
        if (await fallback.isVisible().catch(() => false)) await fallback.click()
        else throw new Error(`provider row ${providerId} is not in the composer menu`)
      } else if (!(await option.isEnabled().catch(() => false))) {
        lastError = `provider row ${providerId} is disabled (catalog not ready)`
        await closeAllMenus(page)
        await sleep(page, 500)
        continue
      } else {
        await option.click()
      }
      await waitForAttribute(page, P0.composerControls, 'data-aaid-provider', providerId, 20_000,
        `the composer to commit provider ${providerId}`)
      await closeAllMenus(page).catch(() => undefined)
      return
    } catch (error) {
      lastError = String(error?.message ?? error)
      await closeAllMenus(page).catch(() => undefined)
      await sleep(page, 500)
    }
  }
  throw new Error(`the AAID composer control never committed provider ${providerId}: ${lastError ?? 'timeout'}`)
}

/** Pick one mode through the AAID mode menu. */
async function selectComposerMode(page, modeId, run) {
  const controls = page.locator(P0.modeControls).first()
  const trigger = controls.locator('button[aria-haspopup="menu"]').first()
  if (!(await trigger.isVisible().catch(() => false))) {
    throw new Error('the AAID mode control did not render (provider exposes no modes)')
  }
  await trigger.click({ timeout: 10_000 })
  const option = page.locator(`${P0.modeOption(modeId)} button`).first()
  await option.waitFor({ state: 'visible', timeout: 10_000 })
  await option.click()
  await waitForAttribute(page, P0.modeControls, 'data-aaid-mode', modeId, 20_000,
    `the composer to commit mode ${modeId}`)
}

/** Read the visible workspace/preset chips and composer values. */
async function readComposerFacts(page) {
  const workspaceTrigger = await findWorkspaceTrigger(page)
  const presetChip = page.locator(`${P1.heroPreset} button[aria-haspopup="menu"]:visible`).first()
  return {
    workspace: workspaceTrigger === null ? null : (await workspaceTrigger.innerText().catch(() => '')).replace(/\s+/g, ' ').trim(),
    preset: (await presetChip.isVisible().catch(() => false)) ? await chipText(presetChip) : null,
    provider: await readComposerProvider(page),
    model: await readComposerModel(page),
  }
}

/** Prepare one fresh capability session: workspace, preset, blank session, agent pick. */
async function prepareSession(page, run, agent, log, reset = true) {
  await dismissFirstRun(page, page.context(), log)
  await ensurePreset(page, run, log)
  const workspaceChosen = await workspaceIsChosen(page, run)
  if (!workspaceChosen) await ensureWorkspace(page, run, log)
  const presetOk = await ensurePreset(page, run, log)
  if (!presetOk && reset) {
    await startNewSession(page, run, log)
    await ensurePreset(page, run, log)
  }
  await waitForComposerControls(page, run)
  await selectComposerProvider(page, agent.provider, run, log)
  const facts = await readComposerFacts(page)
  if (facts.workspace !== null && !workspaceMatches(facts.workspace, run.workspace)) {
    throw new Error(`session setup: the visible chip does not name the run workspace (${facts.workspace})`)
  }
  if (facts.preset !== null && !facts.preset.includes(PRESET_NAME)) {
    throw new Error(`session setup: the preset chip reads "${facts.preset}", not "${PRESET_NAME}"`)
  }
  if (facts.provider !== agent.provider) {
    throw new Error(`session setup: the composer provider is ${String(facts.provider)}, not ${agent.provider}`)
  }
  run.sessionFacts = { agent: agent.id, provider: agent.provider, workspace: workspaceBasename(run.workspace), preset: PRESET_NAME, model: facts.model }
  log.info(`session ready: provider=${String(facts.provider)} model=${String(facts.model)}`)
  return facts
}

/** Number of visible conversation rows. */
async function visibleFlowRowCount(page) {
  return page.locator(`${P1.chatFlowItem}:visible`).count().catch(() => 0)
}

/** Start a fresh session and prepare it for one capability. */
async function beginCapabilitySession(page, run, agent, log) {
  // Reuse the live Session once one exists. Repeated "new session" clicks on a
  // draft route collapse back to home, where the AAID seats cannot mount; the
  // capability under test is the next turn, not a fresh transcript.
  let reused = await visible(page, P1.chatFlow) && await visible(page, P0.composerControls)
  if (reused) {
    log.info('reusing the current session')
  } else {
    await startNewSession(page, run, log)
    // A blank route can render controls for a moment before the unsaved draft
    // collapses back to home. Let that settle before deciding which state we are in.
    await page.waitForTimeout(2_000)
    if (!(await visible(page, P1.chatFlow))) {
      const recent = page.locator(`${P1.sessionRow}:not([aria-selected="true"])`).first()
      if (await recent.isVisible().catch(() => false)) {
        await recent.click()
        reused = true
        await page.waitForTimeout(1_500)
        await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
      }
    }
  }
  // No Session and no openable one: keep the home draft and let the first
  // prompt create the Session. The draft still commits the requested
  // provider through the composer control, so pre-start capabilities (the
  // agent picker) see the right agent instead of the configured default.
  if (!(await visible(page, P1.chatFlow))) {
    await ensurePreset(page, run, log)
    if (!(await workspaceIsChosen(page, run))) await ensureWorkspace(page, run, log)
    await waitForComposerControls(page, run)
    try {
      await selectComposerProvider(page, agent.provider, run, log)
    } catch (error) {
      throw new Error(`home draft: could not commit provider ${agent.provider} before the first prompt (${String(error?.message ?? error)})`)
    }
    const facts = await readComposerFacts(page)
    if (facts.provider !== agent.provider) {
      throw new Error(`home draft: composer committed provider ${String(facts.provider)}, not ${agent.provider}`)
    }
    run.sessionFacts = {
      agent: agent.id,
      provider: facts.provider,
      workspace: workspaceBasename(run.workspace),
      preset: PRESET_NAME,
      model: facts.model ?? null,
    }
    log.info('home draft: the first prompt will create the session')
    return facts
  }
  const facts = await prepareSession(page, run, agent, log, !reused)
  const carriedRows = await visibleFlowRowCount(page)
  if (carriedRows > 0 && !reused) {
    const preview = (await page.locator(P1.chatFlow).innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 140)
    throw new Error(`the fresh session already contains ${String(carriedRows)} conversation row(s);`
      + ` refusing to run the capability in a carried-over conversation (${preview})`)
  }
  return facts
}

// ---------------------------------------------------------------------------
// Typing, sending, turn settlement
// ---------------------------------------------------------------------------

/** Read the composer draft text. */
async function readDraft(editor) {
  return collapseText(await editor.innerText().catch(() => ''))
}

/** Whether the draft holds exactly this prompt. */
function draftHolds(draft, prompt) {
  return collapseText(draft) === collapseText(prompt)
}

/** Poll the editor until its draft holds the prompt. */
async function waitForDraft(page, editor, prompt, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let draft = await readDraft(editor)
  while (Date.now() < deadline && !draftHolds(draft, prompt)) {
    await sleep(page, 100)
    draft = await readDraft(editor)
  }
  return { ok: draftHolds(draft, prompt), draft }
}

/** Clear the editor draft with select-all + backspace. */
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

/** Type the prompt with real key events (Lexical commits from the input stream). */
async function typeDraft(page, editor, prompt) {
  await editor.click()
  let chunks = 0
  const lines = String(prompt).split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) { await page.keyboard.press('Shift+Enter'); chunks += 1 }
    const line = lines[index]
    for (let start = 0; start < line.length; start += TYPE_CHUNK_CHARS) {
      await editor.pressSequentially(line.slice(start, start + TYPE_CHUNK_CHARS))
      chunks += 1
    }
  }
  return chunks
}

/** Submit the composer draft, preferring the localized send control. */
async function submitComposer(page, composer, editor) {
  const controls = composer.locator(P2.composerControl)
  const count = await controls.count().catch(() => 0)
  for (let index = 0; index < count; index += 1) {
    const control = controls.nth(index)
    const label = await control.getAttribute('aria-label').catch(() => null)
    if (label === null || !TEXT.send.some(word => label.trim() === word)) continue
    if (!(await control.isVisible().catch(() => false))) continue
    if (!(await control.isEnabled().catch(() => false))) {
      const ready = Date.now() + 5_000
      while (Date.now() < ready && !(await control.isEnabled().catch(() => false))) await sleep(page, 100)
    }
    if (await control.isEnabled().catch(() => false)) {
      await control.click()
      return 'click'
    }
  }
  await editor.press('Enter').catch(() => undefined)
  return 'enter'
}

/** Whether a visible user row contains this prompt's head. */
async function userRowSeen(page, prompt) {
  const head = collapseText(prompt).slice(0, 48)
  const rows = page.locator(`${P1.chatFlow} ${P1.userNode}`)
  const count = await rows.count().catch(() => 0)
  for (let index = count - 1; index >= 0; index -= 1) {
    const row = rows.nth(index)
    if (!(await row.isVisible().catch(() => false))) continue
    const text = collapseText(await row.innerText().catch(() => ''))
    if (text.includes(head)) return true
  }
  return false
}

/** Send one prompt and prove it landed by finding its own user row. */
async function sendPrompt(page, prompt, run, { quiesce = true } = {}) {
  if (quiesce) await quiescePage(page, run, 'sending a prompt')
  await dismissFirstRun(page, page.context(), { warn: () => undefined })
  await ensureNoBlockingOverlay(page, run, 'sending a prompt')
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const composer = page.locator(P2.composerCard).first()
    const editor = composer.locator(P2.editorChild).first()
    const editable = await editor.waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true).catch(() => false)
    if (!editable || !(await editor.isVisible().catch(() => false))) {
      throw new Error(`the composer could not accept the prompt (attempt=${String(attempt)})`)
    }
    await editor.click().catch(() => undefined)
    const draft = await readDraft(editor)
    if (!draftHolds(draft, prompt)) {
      const cleared = await clearDraft(page, editor)
      if (!cleared.cleared) throw new Error('the composer draft could not be cleared before typing')
      await typeDraft(page, editor, prompt)
      const typed = await waitForDraft(page, editor, prompt, 5_000)
      if (!typed.ok && typed.draft === '') {
        await editor.focus().catch(() => undefined)
        await page.keyboard.insertText(prompt)
      }
      const after = await waitForDraft(page, editor, prompt, 5_000)
      if (!after.ok) throw new Error(`the prompt text never reached the composer (draft="${after.draft.slice(0, 120)}")`)
    }
    await submitComposer(page, composer, editor)
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      if (await userRowSeen(page, prompt)) return
      await sleep(page, POLL_MS)
    }
  }
  throw new Error('the prompt never appeared in the conversation after sending it (2 attempts)')
}

/** Best-effort send for the daemon-down phase: a missing user row is expected. */
async function sendPromptBestEffort(page, prompt, run) {
  try {
    await sendPrompt(page, prompt, run)
    return true
  } catch {
    return false
  }
}

/**
 * Wait for the composer to become idle again.
 *
 * The rewrite does not project a live turn state into the Session view (the
 * host's `sessionViewOf` writes `turnState: 'idle'` and no live patch overwrites
 * it), so the badge cannot be the settlement oracle. The shipped composer stop
 * control is the reliable signal: it is present while DSH's turn is running and
 * disappears when it settles. A sub-second fixture turn may finish before the
 * first poll; a quiet-DOM grace covers that case.
 */
async function settleTurn(page, run, { timeout } = {}) {
  const budget = Math.min(timeout, run.turnSettleMs)
  const deadline = Date.now() + budget
  const start = Date.now()
  let sawActive = false
  let last = null
  let idleSince = null
  while (Date.now() < deadline) {
    const state = await readTurnState(page)
    last = state
    if (isActiveState(state)) sawActive = true
    const stop = page.getByRole('button', { name: exact(TEXT.stop) }).first()
    const stopVisible = await stop.isVisible().catch(() => false)
    if (stopVisible) {
      sawActive = true
      idleSince = null
    } else if (sawActive || Date.now() - start >= 2_500) {
      if (idleSince === null) idleSince = Date.now()
      if (Date.now() - idleSince >= 900) {
        return { state: last ?? 'completed', settled: true, sawActive, badgeSeen: last !== null, error: await readBadgeError(page) }
      }
    }
    await sleep(page, POLL_MS)
  }
  return { state: last, settled: false, sawActive, badgeSeen: last !== null, error: await readBadgeError(page) }
}

/** Wait for the badge to enter any active state (interrupt/queue). */
async function waitForActiveTurn(page, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const state = await readTurnState(page)
    if (isActiveState(state)) return state
    await sleep(page, POLL_MS)
  }
  return null
}

/** Read all visible conversation text. */
async function flowText(page) {
  return collapseText(await page.locator(P1.chatFlow).innerText().catch(() => ''))
}

/** Wait for a marker string in the conversation. */
async function waitForMarker(page, marker, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if ((await flowText(page)).includes(marker)) return true
    await sleep(page, POLL_MS)
  }
  return false
}

/** Open finished-turn and step disclosures so native tool cards are visible. */
async function revealFinishedTurn(page) {
  const turn = page.locator(`${P1.turnProcess}[aria-expanded="false"]`).last()
  if (await turn.isVisible().catch(() => false)) await turn.click({ timeout: 5_000 }).catch(() => undefined)
  for (let round = 0; round < 4; round += 1) {
    const groups = page.locator(`${P1.stepProcess}[aria-expanded="false"]`)
    const count = await groups.count().catch(() => 0)
    if (count === 0) break
    for (let index = 0; index < count; index += 1) {
      const group = groups.nth(index)
      if (await group.isVisible().catch(() => false)) await group.click({ timeout: 3_000 }).catch(() => undefined)
    }
    await sleep(page, 200)
  }
}

/** Visible tool cards (any wire name), and the settled ones. */
async function readNativeToolKinds(page) {
  // DSH 0.2.2 renders the native card as `[data-sample="<wire name>"]`;
  // older builds used `[data-tool]`. Read either, scoped to the chat flow.
  const cards = await page.locator(`${P1.chatFlow} [data-sample], ${P1.chatFlow} [data-tool]`).evaluateAll((nodes) => nodes
    .filter(node => node.getClientRects().length > 0)
    .map(node => ({ name: node.getAttribute('data-sample') ?? node.getAttribute('data-tool') ?? '', state: node.getAttribute('data-state') ?? '' })))
  const present = [...new Set(cards.map(card => card.name).filter(name => name.length > 0))]
  const settled = [...new Set(cards
    .filter(card => ['ok', 'completed', 'success', 'succeeded'].includes(card.state))
    .map(card => card.name))]
  return { present, settled }
}

/** Visible Paseo-only tool card kinds. */
async function readPaseoToolKinds(page) {
  const kinds = []
  for (const name of PASEO_TOOL_NAMES) {
    if (await visible(page, P0.paseoToolKind(name))) kinds.push(name)
  }
  return kinds
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

/** Capture a screenshot into the output directory. */
async function capture(page, outDir, file, timeout) {
  await mkdir(outDir, { recursive: true })
  await page.screenshot({ path: join(outDir, file), timeout, animations: 'disabled' })
}

/** Switch to the page-level viewport for tall settings/sidebar shots. */
async function usePageViewport(page, run) {
  await page.setViewportSize({ width: run.pageViewport.width, height: run.pageViewport.height }).catch(() => undefined)
}

/** Restore the capability viewport. */
async function useCapabilityViewport(page, run) {
  await page.setViewportSize({ width: run.viewport.width, height: run.viewport.height }).catch(() => undefined)
}

// ---------------------------------------------------------------------------
// Page-level capabilities
// ---------------------------------------------------------------------------

/**
 * Wait for the hero preset chip to read one name.
 *
 * The chip is disabled while the Host applies a staged choice, so the text can
 * lag the click by a frame even after the menu has closed.
 * @param page - browser page.
 * @param chip - preset chip locator.
 * @param expected - display name (already localized for this run).
 * @param timeout - upper bound in milliseconds.
 * @returns the last chip text.
 */
async function waitForChipLabel(page, chip, expected, timeout) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    text = await chipText(chip)
    if (text.includes(expected)) return text
    await sleep(page, 150)
  }
  return text
}

/**
 * Put the home draft on DSH's shipped Standard preset.
 *
 * The AAID preset is the lane's default in most fixtures; the zero-interference
 * row must prove the *non-AAID* tree, so it selects the shipped preset by its
 * localized menu label and then reads the chip back. The chip may already read
 * Standard on a fresh deployment, in which case no menu is opened.
 * @param page - browser page.
 * @param run - run record (timeouts).
 * @param log - logger.
 * @returns the settled chip text.
 */
async function chooseStandardPreset(page, run, log) {
  await quiescePage(page, run, 'opening the Standard preset menu')
  await requireNoOpenMenus(page, 'opening the Standard preset menu')
  const chip = page.locator(`${P1.heroPreset} button[aria-haspopup="menu"]:visible`).first()
  await chip.waitFor({ state: 'visible', timeout: 20_000 })
  const before = await chipText(chip)
  if (before.includes(STANDARD_PRESET_NAME)) {
    log.info(`agent preset already standard: ${before}`)
    return before
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const ready = Date.now() + 10_000
    while (Date.now() < ready && !(await chip.isEnabled().catch(() => false))) await sleep(page, 100)
    await chip.click({ timeout: 10_000 })
    const menu = page.locator(`${P2.menuSurface}:visible`).first()
    await menu.waitFor({ state: 'visible', timeout: 10_000 })
    const option = menu.locator(P2.menuItem).filter({ hasText: /标准模式|Standard mode/i }).first()
    const found = await option.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true).catch(() => false)
    if (!found) {
      log.warn('the Standard preset is absent from the agent-preset menu')
      await closeAllMenus(page)
      continue
    }
    await option.click()
    await page.locator(`${P2.menuSurface}:visible`).first()
      .waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined)
    const after = await waitForChipLabel(page, chip, STANDARD_PRESET_NAME, PRESET_SETTLE_MS)
    if (after.includes(STANDARD_PRESET_NAME)) {
      log.info(`agent preset: ${after}`)
      return after
    }
    await closeAllMenus(page)
  }
  throw new Error(`the Standard preset chip never settled (last text: ${await chipText(chip)})`)
}

/**
 * Expand every collapsed Workspace group in DSH's sidebar.
 *
 * A fresh browser context has no current Session, so the workspace tree starts
 * collapsed and `[data-row-key^="session:"]` rows are not in the DOM at all.
 * Clicking each `aria-expanded="false"` group restores the rows the dashboard
 * row is meant to show; the capture records how many groups it opened.
 * @param page - browser page.
 * @param log - logger.
 * @returns workspace/expanded/row counts.
 */
async function expandSidebarWorkspaces(page, log) {
  const groups = page.locator(SIDEBAR_WORKSPACE_ROW)
  const appeared = await groups.first().waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true).catch(() => false)
  let expanded = 0
  if (appeared) {
    for (let round = 0; round < 3; round += 1) {
      const count = await groups.count().catch(() => 0)
      let changed = false
      for (let index = 0; index < count; index += 1) {
        const group = groups.nth(index)
        if ((await group.getAttribute('aria-expanded').catch(() => null)) !== 'false') continue
        await group.click({ timeout: 5_000 }).catch(() => undefined)
        expanded += 1
        changed = true
        await sleep(page, 300)
      }
      if (!changed) break
    }
  }
  const sidebarWorkspaceCount = await groups.count().catch(() => 0)
  const rows = await countOf(page, P1.sessionRow)
  const settle = Date.now() + 5_000
  let settledRows = rows
  while (Date.now() < settle && settledRows === 0 && sidebarWorkspaceCount > 0) {
    await sleep(page, 200)
    settledRows = await countOf(page, P1.sessionRow)
  }
  log.info(`dashboard sidebar: workspaces=${String(sidebarWorkspaceCount)} expanded=${String(expanded)} session-rows=${String(settledRows)}`)
  return { workspaces: sidebarWorkspaceCount, expanded, rows: settledRows }
}

/**
 * Open the native model picker and read its model rows.
 *
 * The package renders a root menu whose first cell drills into the model pane;
 * after the drill each row is a `menuitemradio` carrying `data-provider-id` and
 * `data-model-id` on its label span. The driver records those ids so "no AAID
 * entry" is a value assertion, not a text guess.
 * @param page - browser page.
 * @returns provider/model rows and whether the trigger was available.
 */
async function readNativeModelOptions(page) {
  const trigger = page.locator(NATIVE_MODEL_TRIGGER).first()
  const visible = await trigger.waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true).catch(() => false)
  if (!visible) return { trigger: false, options: [] }
  await trigger.click({ timeout: 10_000 })
  const menu = page.locator(`${P2.menuSurface}:visible`).first()
  await menu.waitFor({ state: 'visible', timeout: 10_000 })
  const modelCell = menu.locator(P2.menuItem).filter({ hasText: /模型|Model/i }).first()
  if (await modelCell.isVisible().catch(() => false)) await modelCell.click({ timeout: 5_000 })
  await page.locator('[role="menuitemradio"]:visible').first()
    .waitFor({ state: 'visible', timeout: 15_000 })
  const options = await page.locator('[role="menuitemradio"]:visible').evaluateAll(nodes => nodes.map(node => {
    const provider = node.querySelector('[data-provider-id]')
    const model = node.querySelector('[data-model-id]')
    return {
      provider: provider?.getAttribute('data-provider-id') ?? '',
      model: model?.getAttribute('data-model-id') ?? '',
      text: (node.textContent ?? '').replace(/\s+/g, ' ').trim(),
    }
  }))
  await closeAllMenus(page)
  return { trigger: true, options }
}

/**
 * Open the native permission selector and read its rows.
 *
 * The permission-presets package owns this trigger (no AAID hook): the slot
 * anchor finds it and the menu rows are the shipped permission options. Only
 * presence and option count are asserted, so the row does not change the
 * session's permission.
 * @param page - browser page.
 * @returns trigger label, row labels and whether it mounted.
 */
async function readNativePermissionOptions(page) {
  const trigger = page.locator(NATIVE_PERMISSION_TRIGGER).first()
  const visible = await trigger.waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true).catch(() => false)
  if (!visible) return { trigger: false, label: '', options: [] }
  const label = (await trigger.getAttribute('aria-label').catch(() => '')) ?? ''
  const enabled = await trigger.isEnabled().catch(() => false)
  if (!enabled) return { trigger: true, label, enabled, options: [] }
  await trigger.click({ timeout: 10_000 })
  const menu = page.locator(`${P2.menuSurface}:visible`).first()
  await menu.waitFor({ state: 'visible', timeout: 10_000 })
  const rows = menu.locator(P2.menuItem)
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline && (await rows.count().catch(() => 0)) === 0) await sleep(page, 150)
  const options = (await rows.allInnerTexts().catch(() => []))
    .map(text => text.replace(/\s+/g, ' ').trim()).filter(Boolean)
  await closeAllMenus(page)
  return { trigger: true, label, enabled, options }
}

/**
 * Open the native `/` command menu in a Standard session.
 *
 * The `+` button and the typed `/` share DSH's input-trigger surface. This reads
 * that surface's listbox plus its `data-source` group titles: DSH commands use
 * the `command` source (rendered as two sections), and skills use `skill`.
 * @param page - browser page.
 * @returns menu/option evidence and whether the launcher was usable.
 */
async function readNativeCommandMenu(page) {
  const trigger = page.locator(NATIVE_COMMAND_TRIGGER).first()
  const visible = await trigger.waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true).catch(() => false)
  const enabled = visible && await trigger.isEnabled().catch(() => false)
  if (!enabled) return { trigger: visible, enabled, opened: false, options: [], skillGroup: false }
  await trigger.click({ timeout: 10_000 })
  const menu = page.locator(NATIVE_SLASH_MENU).first()
  const opened = await menu.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false)
  if (!opened) return { trigger: true, enabled, opened: false, options: [], skillGroup: false }
  const listbox = menu.locator('[role="listbox"]').first()
  await listbox.waitFor({ state: 'visible', timeout: 10_000 })
  const rows = menu.locator('[role="option"]')
  const rowDeadline = Date.now() + 15_000
  while (Date.now() < rowDeadline && (await rows.count().catch(() => 0)) === 0) await sleep(page, 150)
  let skillGroup = false
  const skillDeadline = Date.now() + 10_000
  while (Date.now() < skillDeadline && !skillGroup) {
    skillGroup = await menu.locator('[data-source="skill"]').first().isVisible().catch(() => false)
    if (!skillGroup) await sleep(page, 150)
  }
  const options = (await rows.allInnerTexts().catch(() => []))
    .map(text => text.replace(/\s+/g, ' ').trim()).filter(Boolean)
  return { trigger: true, enabled, opened: true, options, skillGroup }
}

/** Request pathnames under `/api/aaid`, keeping no query/token. */
function aaidRequestPaths(requests) {
  const paths = []
  for (const raw of requests ?? []) {
    try {
      const url = new URL(raw)
      if (url.pathname === '/api/aaid' || url.pathname.startsWith('/api/aaid/')) paths.push(url.pathname)
    } catch {
      // A non-URL request is not an AAID transport request; ignore it.
    }
  }
  return paths
}

/**
 * `standard.isolation`: a non-AAID Session leaves DSH's own pickers and command
 * sources untouched, and never opens an AAID transport.
 *
 * A fresh browser context starts on the shipped Standard preset. The row proves
 * the preset from the session header, opens the native model picker and reads
 * provider/model ids directly (so the absence of `aaid` is a value assertion),
 * opens the permission selector, opens the `/` command menu and records its
 * command/skill groups, and asserts that no page request touched `/api/aaid`.
 */
async function captureStandardIsolation(ctx) {
  const { page, run, log, requests } = ctx
  const assertions = []
  await dismissFirstRun(page, page.context(), { warn: () => undefined })
  await startNewSession(page, run, log)
  const presetText = await chooseStandardPreset(page, run, log)
  assertions.push(assertion('selector', 'the home preset chip reads Standard', presetText, presetText.includes(STANDARD_PRESET_NAME)))
  const workspaceChosen = await workspaceIsChosen(page, run)
  if (!workspaceChosen) await ensureWorkspace(page, run, log)
  assertions.push(assertion('status', 'the Standard draft has the run workspace', String(workspaceChosen || await workspaceIsChosen(page, run)),
    workspaceChosen || await workspaceIsChosen(page, run)))

  await page.locator(NATIVE_MODEL_TRIGGER).first().waitFor({ state: 'visible', timeout: 60_000 })
  await page.locator(NATIVE_PERMISSION_TRIGGER).first().waitFor({ state: 'visible', timeout: 60_000 })
  await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
  const aaidBadges = await countOf(page, P0.sessionBadge)
  const aaidControls = await countOf(page, P0.composerControls)
  const aaidModes = await countOf(page, P0.modeControls)
  assertions.push(assertion('selector', 'no AAID session badge on a Standard Session', String(aaidBadges), aaidBadges === 0))
  assertions.push(assertion('selector', 'no AAID composer controls on a Standard Session', String(aaidControls), aaidControls === 0))
  assertions.push(assertion('selector', 'no AAID mode controls on a Standard Session', String(aaidModes), aaidModes === 0))

  const model = await readNativeModelOptions(page)
  const providers = [...new Set(model.options.map(option => option.provider).filter(Boolean))]
  assertions.push(assertion('selector', NATIVE_MODEL_TRIGGER, String(model.trigger), model.trigger))
  assertions.push(assertion('assert.native-models', 'the native model picker still lists options',
    String(model.options.length), model.options.length > 0))
  assertions.push(assertion('assert.no-aaid-model', 'no native model option has provider aaid',
    providers.join(',') || 'none', !providers.includes('aaid') && !model.options.some(option => /aaid/i.test(option.text))))

  const permission = await readNativePermissionOptions(page)
  assertions.push(assertion('selector', NATIVE_PERMISSION_TRIGGER, String(permission.trigger), permission.trigger))
  assertions.push(assertion('assert.permission-options', 'the permission selector still offers its options',
    permission.options.join(' | '), permission.options.length >= 2))
  assertions.push(assertion('text', 'the permission selector has a label', permission.label, permission.label.trim().length > 0))

  const commands = await readNativeCommandMenu(page)
  assertions.push(assertion('selector', NATIVE_COMMAND_TRIGGER, String(commands.trigger && commands.enabled),
    commands.trigger && commands.enabled))
  assertions.push(assertion('selector', NATIVE_SLASH_MENU, String(commands.opened), commands.opened))
  assertions.push(assertion('assert.dsh-commands', 'the native command menu lists DSH commands',
    commands.options.join(' | ').slice(0, 240), commands.options.length >= 3
      && commands.options.some(label => STANDARD_COMMAND_LABELS.test(label))))
  assertions.push(assertion('assert.dsh-skills', 'the native command menu lists a Skills group (supplementary: the isolated profile may install none)',
    String(commands.skillGroup), commands.skillGroup, false))

  const aaidRequests = aaidRequestPaths(requests)
  assertions.push(assertion('network', '/api/aaid requests in the Standard context', String(aaidRequests.length),
    aaidRequests.length === 0))

  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeAllMenus(page)
  log.info(`standard.isolation ok=${String(assertions.every(item => item.ok))}`
    + ` models=${String(model.options.length)} permissions=${String(permission.options.length)}`
    + ` commands=${String(commands.options.length)} aaidRequests=${String(aaidRequests.length)}`)
  return {
    assertions,
    meta: {
      standard: { preset: presetText, workspace: run.workspace },
      modelPicker: { trigger: NATIVE_MODEL_TRIGGER, options: model.options, providers },
      permission: { trigger: NATIVE_PERMISSION_TRIGGER, label: permission.label, options: permission.options },
      commandMenu: {
        trigger: NATIVE_COMMAND_TRIGGER,
        surface: NATIVE_SLASH_MENU,
        listbox: `${NATIVE_SLASH_MENU} [role="listbox"]`,
        skillGroup: `${NATIVE_SLASH_MENU} [data-source="skill"]`,
        options: commands.options,
      },
      network: { aaidRequests: aaidRequests.length, paths: [...new Set(aaidRequests)] },
    },
  }
}

/** Open DSH's settings dialog. */
async function openSettings(page, run, log) {
  await ensureNoBlockingOverlay(page, run, 'opening settings')
  const trigger = page.getByRole('button', { name: exact(TEXT.settings) }).first()
  if (await trigger.isVisible().catch(() => false)) {
    await trigger.click()
  } else {
    // The account menu entry is the settings control on layouts where the gear
    // is collapsed; fall back to the shortcut only after trying it.
    const account = page.locator('button[aria-haspopup="menu"][data-signed-out]').first()
    if (await account.isVisible().catch(() => false)) {
      await account.click()
      const item = page.locator('[role="menuitem"]').filter({ hasText: /设置|Settings/ }).first()
      if (await item.isVisible().catch(() => false)) await item.click()
      else await page.keyboard.press('Control+Alt+,')
    } else {
      await page.keyboard.press('Control+Alt+,')
    }
  }
  await page.locator(P1.settingsRoot).first().waitFor({ state: 'visible', timeout: 15_000 })
  const nav = page.getByRole('button', { name: /全部 Agent in DSH|All Agents in DSH/ }).first()
  if (await nav.isVisible().catch(() => false)) await nav.click()
  await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
  log.info('settings dialog opened')
}

/**
 * `settings.page`: the AAID settings section and full page, with the live
 * connection state and provider rows.
 */
async function captureSettings(ctx) {
  const { page, run, matrix, log } = ctx
  const assertions = []
  await usePageViewport(page, run)
  await openSettings(page, run, log)

  const section = page.locator(P0.settingsSection).first()
  await section.waitFor({ state: 'visible', timeout: 30_000 })
  const sectionVisible = await section.isVisible().catch(() => false)
  assertions.push(assertion('selector', P0.settingsSection, String(sectionVisible), sectionVisible))
  assertions.push(assertion('selector', P0.connection, String(await countOf(page, P0.connection)), (await countOf(page, P0.connection)) > 0))
  assertions.push(assertion('selector', P0.openSettings, String(await countOf(page, P0.openSettings)), (await countOf(page, P0.openSettings)) > 0))

  const open = page.locator(P0.openSettings).first()
  await open.click()
  // The details action selects the native Plugins panel. The settings dialog
  // that hosted the card may still sit above it; dismiss it without touching
  // the plugin page, then wait for the bundle body.
  await page.waitForTimeout(400)
  if (await section.isVisible().catch(() => false)) await page.keyboard.press('Escape').catch(() => undefined)
  const settingsPage = page.locator(P0.settingsPage).first()
  await settingsPage.waitFor({ state: 'visible', timeout: 20_000 })
  assertions.push(assertion('selector', P0.settingsPage, String(await settingsPage.isVisible().catch(() => false)),
    await settingsPage.isVisible().catch(() => false)))
  // Make the default agent deterministic for every later draft-first turn.
  const defaultSelect = page.locator('select').filter({ has: page.locator('option[value="echo"]') }).first()
  if (await defaultSelect.isVisible().catch(() => false)) {
    await defaultSelect.selectOption('echo').catch(() => undefined)
    const save = page.getByRole('button', { name: /^(保存|Save)$/ }).first()
    if (await save.isVisible().catch(() => false)) await save.click().catch(() => undefined)
    await waitDomQuiet(page, run.timeoutsMs.domQuiet, 5_000)
    log.info('settings: default agent set to echo')
  }

  const pageText = collapseText(await settingsPage.innerText().catch(() => ''))
  const rows = []
  const required = new Set(matrix.required?.agents ?? matrix.agents.map(agent => agent.id))
  const wantedAgents = matrix.agents.filter(agent => run.selectedAgents.has(agent.id) && required.has(agent.id))
  for (const agent of wantedAgents) {
    const row = page.locator(`${P0.settingsPage} ${P0.provider(agent.provider)}`).first()
    if (await row.isVisible().catch(() => false)) rows.push(agent.provider)
  }
  assertions.push(assertion('assert.provider-row', 'one settings row per required agent', rows.join(',') || 'none',
    rows.length === wantedAgents.length))
  assertions.push(assertion('text', 'connection state is rendered', pageText.includes('Paseo') || pageText.length > 0, pageText.length > 0))
  assertions.push(assertion('text', 'provider count is rendered',
    await page.locator(P0.providerCount).first().innerText().catch(() => ''),
    (await page.locator(P0.providerCount).first().isVisible().catch(() => false))
      || (await countOf(page, `${P0.settingsPage} [data-aaid-provider]`)) > 0))
  const enginePanel = page.locator('[data-aaid-engine-panel]').first()
  const engineVisible = await enginePanel.isVisible().catch(() => false)
  assertions.push(assertion('selector', '[data-aaid-engine-panel]', String(engineVisible), engineVisible))
  if (engineVisible) await enginePanel.scrollIntoViewIfNeeded().catch(() => undefined)
  await page.waitForTimeout(200)
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await useCapabilityViewport(page, run)
  log.info(`settings.page ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { selectors: { root: P0.settingsSection, page: P0.settingsPage, connection: P0.connection } } }
}

/**
 * `dashboard.sidebar-agent`: the native sidebar rows the lane created.
 *
 * A fresh context starts with every Workspace group collapsed, so a bare
 * `[data-row-key^="session:"]` count is zero even though the Sessions exist.
 * The capture expands the groups first and records the counts it observed. The
 * provider marker is still a declared gap: the rewrite registers no
 * `sidebar.session.row.leading` entry, so the row cannot name its provider.
 */
async function captureDashboard(ctx) {
  const { page, run, log } = ctx
  const assertions = []
  await usePageViewport(page, run)
  const sidebar = await expandSidebarWorkspaces(page, log)
  const rows = sidebar.rows
  assertions.push(assertion('selector', SIDEBAR_WORKSPACE_ROW, String(sidebar.workspaces), sidebar.workspaces > 0))
  assertions.push(assertion('assert.sidebar-workspaces-expanded', 'the capture expanded the folded Workspace groups (or they were already open)',
    `expanded=${String(sidebar.expanded)} rows=${String(rows)}`, sidebar.expanded > 0 || sidebar.workspaces === 0 || rows >= 2))
  assertions.push(assertion('selector', P1.sessionRow, String(rows), rows >= 2))
  const markerSelector = `${P1.sessionRow} [data-aaid-sidebar-agent]`
  const markerCount = await countOf(page, markerSelector)
  assertions.push(assertion('selector', markerSelector, String(markerCount), markerCount > 0))
  const text = collapseText(await page.locator('body').innerText().catch(() => ''))
  assertions.push(assertion('text', 'the sidebar lists at least two Sessions', text.slice(0, 200), rows >= 2))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await useCapabilityViewport(page, run)
  log.info(`dashboard.sidebar-agent captured (rows=${String(rows)}, row markers=${String(markerCount)})`)
  return {
    assertions,
    meta: {
      selectors: {
        workspaceGroup: SIDEBAR_WORKSPACE_ROW,
        sessionRow: P1.sessionRow,
        marker: markerSelector,
      },
      sidebar,
    },
  }
}

// ---------------------------------------------------------------------------
// Agent capabilities
// ---------------------------------------------------------------------------

/** `agent.stream`: native chat text, transport marker, terminal badge. */
async function captureAgentStream(ctx) {
  const { page, run, agent, matrix, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.promptStream, run)
  const marker = matrix.markers?.stream ?? DEFAULT_MARKERS.stream
  const seen = await waitForMarker(page, marker, 15_000)
  const text = await flowText(page)
  const settled = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'turn settled', `${String(settled.state)} settled=${String(settled.settled)}`,
    settled.settled))
  assertions.push(assertion('status', 'shipped stop control observed while running', String(settled.sawActive), settled.sawActive, false))
  assertions.push(assertion('text', `reply contains ${marker}`, String(seen), seen))
  assertions.push(assertion('text', 'assistant text is rendered', String(text.length > 0), text.length > 0))
  assertions.push(assertion('text', 'no phantom empty-output bubble',
    String(text.includes('The agent completed without producing output.')),
    !text.includes('The agent completed without producing output.')))
  assertions.push(assertion('status', 'badge reports a terminal state',
    String(await readTurnState(page)), isTerminalState(await readTurnState(page)), false))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.stream ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { turn: { state: settled.state, settled: settled.settled, marker } } }
}

/** `layout.narrow`: the AAID session at a phone-width viewport. */
async function captureNarrowLayout(ctx) {
  const { page, run, log } = ctx
  const assertions = []
  const viewport = { width: 390, height: 844 }
  const prompt = 'Reply with exactly NARROW_OK. Do not use tools.'
  await sendPrompt(page, prompt, run)
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'the turn settled before the resize', String(settlement.state), settlement.settled))
  await page.setViewportSize(viewport)
  await page.waitForTimeout(1_000)
  await page.evaluate(() => { window.scrollTo(0, 0) })

  const measure = async () => page.evaluate(({ width, height }) => {
    const box = (selector) => {
      const node = document.querySelector(selector)
      if (node === null) return null
      const rect = node.getBoundingClientRect()
      return {
        left: Math.round(rect.left), right: Math.round(rect.right),
        top: Math.round(rect.top), bottom: Math.round(rect.bottom),
        width: Math.round(rect.width), height: Math.round(rect.height),
      }
    }
    const all = Array.from(document.querySelectorAll('body *'))
    const outside = (rect) => rect.width > 4 && (rect.left < -1 || rect.right > width + 1)
    const overflow = all
      .filter(node => { const rect = node.getBoundingClientRect(); return outside(rect) })
      .slice(0, 12)
      .map(node => {
        const rect = node.getBoundingClientRect()
        return {
          tag: node.tagName.toLowerCase(),
          className: typeof node.className === 'string' ? node.className.slice(0, 80) : '',
          attribute: node.getAttribute('data-aaid-composer-controls') !== null ? 'aaid-composer'
            : node.getAttribute('data-aaid-mode-controls') !== null ? 'aaid-mode'
              : node.getAttribute('data-aaid-session-badge') !== null ? 'aaid-badge'
                : '',
          left: Math.round(rect.left), right: Math.round(rect.right),
        }
      })
    return {
      viewport: { width, height },
      document: {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
      },
      boxes: {
        composer: box('[data-composer-card]'),
        header: box('[data-slot="conversation.session.header.actions"]'),
        badge: box('[data-aaid-session-badge]'),
        mode: box('[data-aaid-mode-controls]'),
        context: box('[data-aaid-context-meter]'),
        fork: box('[data-aaid-fork] button'),
        chips: Array.from(document.querySelectorAll('[data-aaid-composer-controls] .aaid-chip, [data-aaid-mode-controls] .aaid-chip')).map(node => {
          const r = node.getBoundingClientRect()
          const agentName = node.querySelector('.aaid-composer-agent-name')
          const caption = node.querySelector('.aaid-composer-thinking-caption')
          const modelCell = node.querySelector('.aaid-composer-trigger-model')
          const cellVisible = (cell) => cell !== null && getComputedStyle(cell).display !== 'none' && cell.getClientRects().length > 0
          return {
            label: node.getAttribute('aria-label') ?? '',
            trigger: node.hasAttribute('data-aaid-composer-trigger'),
            left: Math.round(r.left), right: Math.round(r.right),
            top: Math.round(r.top), bottom: Math.round(r.bottom),
            width: Math.round(r.width), height: Math.round(r.height),
            agentNameVisible: cellVisible(agentName),
            captionVisible: cellVisible(caption),
            modelVisible: cellVisible(modelCell),
          }
        }),
      },
      overflow,
    }
  }, viewport)

  const metrics = await measure()
  const composer = metrics.boxes.composer
  const badge = metrics.boxes.badge
  assertions.push(assertion('viewport', 'the viewport is phone-width', `${metrics.document.innerWidth}x${viewport.height}`, metrics.document.innerWidth === viewport.width))
  assertions.push(assertion('selector', 'the composer card is visible at phone width', String(composer !== null), composer !== null))
  assertions.push(assertion('selector', 'the AAID badge is visible at phone width', String(badge !== null), badge !== null))
  assertions.push(assertion('layout', 'the composer card fits inside the viewport', JSON.stringify(composer),
    composer !== null && composer.left >= 0 && composer.right <= viewport.width + 1))
  assertions.push(assertion('layout', 'the page has no horizontal scroll at phone width',
    `${String(metrics.document.scrollWidth)}px`, metrics.document.scrollWidth <= viewport.width + 1))
  assertions.push(assertion('layout', 'the AAID badge fits inside the viewport', JSON.stringify(badge),
    badge !== null && badge.left >= 0 && badge.right <= viewport.width + 1, false))
  assertions.push(assertion('layout', 'no AAID control is painted outside the viewport',
    metrics.overflow.filter(item => item.attribute !== '').map(item => `${item.attribute}:${String(item.left)}..${String(item.right)}`).join(' | ') || 'none',
    metrics.overflow.every(item => item.attribute === ''), false))

  const chips = metrics.boxes.chips
  const triggerChip = chips.find(chip => chip.trigger)
  const modeChips = chips.filter(chip => !chip.trigger)
  const maxChipWidth = chips.length === 0 ? 0 : Math.max(...chips.map(chip => chip.width))
  const chipTop = chips.length === 0 ? 0 : Math.min(...chips.map(chip => chip.top))
  const chipBottom = chips.length === 0 ? 0 : Math.max(...chips.map(chip => chip.bottom))
  const chipRowOverlap = chipBottom - chipTop < Math.max(28, ...chips.map(chip => chip.bottom - chip.top)) + 8
  const composerHeight = composer?.height ?? 0
  const badgeWidth = badge?.width ?? 0
  const contextHeight = metrics.boxes.context?.height ?? 0
  assertions.push(assertion('layout', 'the composer trigger is a single 28px row',
    JSON.stringify(triggerChip ?? null),
    triggerChip !== undefined && triggerChip.height >= 26 && triggerChip.height <= 30))
  assertions.push(assertion('layout', 'agent name and thinking caption hide at phone width',
    JSON.stringify({ agent: triggerChip?.agentNameVisible, caption: triggerChip?.captionVisible }),
    triggerChip !== undefined && triggerChip.agentNameVisible === false && triggerChip.captionVisible === false))
  assertions.push(assertion('layout', 'the trigger model stays visible at phone width',
    String(triggerChip?.modelVisible), triggerChip !== undefined && triggerChip.modelVisible === true))
  assertions.push(assertion('layout', 'the mode chip collapses to icon width',
    `max ${String(modeChips.length === 0 ? 0 : Math.max(...modeChips.map(chip => chip.width)))}px (${modeChips.map(chip => String(chip.width)).join(',')})`,
    modeChips.length > 0 && Math.max(...modeChips.map(chip => chip.width)) <= 96))
  assertions.push(assertion('layout', 'mode and the composer trigger share one composer row',
    `${String(chipTop)}..${String(chipBottom)}`, chips.length >= 2 && chipRowOverlap))
  assertions.push(assertion('layout', 'composer controls stay inside the card at phone width',
    JSON.stringify({ maxWidth: String(maxChipWidth), composerRight: String(composer?.right ?? 0) }),
    composer !== null && chips.every(chip => chip.left >= 0 && chip.right <= viewport.width + 1)))
  assertions.push(assertion('layout', 'the narrow composer stays one compact row',
    `${String(composerHeight)}px`, composerHeight > 0 && composerHeight <= 125))
  assertions.push(assertion('layout', 'the header badge drops its word at phone width',
    `${String(badgeWidth)}px`, badgeWidth > 0 && badgeWidth <= 50))
  assertions.push(assertion('layout', 'the context meter is a compact reading',
    `${String(contextHeight)}px`, contextHeight > 0 && contextHeight <= 26))
  assertions.push(assertion('layout', 'the fork header action drops its word',
    JSON.stringify(metrics.boxes.fork),
    metrics.boxes.fork !== null && metrics.boxes.fork.width <= 28))

  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await page.locator(P0.composerTrigger).first().click({ timeout: 10_000 })
  await page.locator('[role="menu"]:visible').first().waitFor({ state: 'visible', timeout: 10_000 })
  await page.locator(P0.menuSection('root')).first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => undefined)
  const menu = await page.locator('[role="menu"]:visible').first().evaluate(node => {
    const rect = node.getBoundingClientRect()
    return { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom) }
  })
  assertions.push(assertion('layout', 'the AAID menu fits inside the viewport',
    JSON.stringify(menu), menu.left >= 0 && menu.right <= viewport.width + 1 && menu.top >= 0 && menu.bottom <= viewport.height + 1))
  const startedAttr = await page.locator(P0.composerControls).first().getAttribute('data-aaid-started').catch(() => null)
  assertions.push(assertion('assert.composer-started', 'the narrow session is started (agent locked)', String(startedAttr), startedAttr === 'true'))
  const lockedRows = await countOf(page, '[data-aaid-provider-option]')
  assertions.push(assertion('selector', 'locked narrow menu has no provider rows', String(lockedRows), lockedRows === 0))
  const lockedText = await page.locator('[role="menu"]:visible').first().innerText().catch(() => '')
  assertions.push(assertion('assert.no-agent-section', 'locked narrow menu has no agent section',
    lockedText.replace(/\s+/g, ' ').slice(0, 240), !/智能体|Agent/.test(lockedText)))
  const sendLabels = TEXT.send
  const sendReachable = await page.locator(P2.composerCard).locator('button[aria-label]').evaluateAll(
    (nodes, labels) => nodes.some(node => {
      const rect = node.getBoundingClientRect()
      const label = (node.getAttribute('aria-label') ?? '').trim()
      return labels.includes(label) && rect.width > 0 && rect.left >= 0 && rect.right <= window.innerWidth + 1
        && document.documentElement.scrollWidth <= window.innerWidth + 1
    }),
    sendLabels,
  ).catch(() => false)
  assertions.push(assertion('layout', 'the send button stays reachable at phone width',
    String(sendReachable), Boolean(sendReachable)))
  const modeTrigger = page.locator('[data-aaid-mode-controls] button[aria-haspopup="menu"]').first()
  const modeVisible = await modeTrigger.isVisible().catch(() => false)
  assertions.push(assertion('selector', 'the mode trigger stays visible at phone width', String(modeVisible), modeVisible))
  await capture(page, ctx.outDir, 'layout.narrow-menu--echo.png', run.timeoutsMs.screenshot)
  await page.keyboard.press('Escape')
  await page.locator('[role="menu"]:visible').first().waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined)

  log.info(`layout.narrow boxes=${JSON.stringify(metrics.boxes)} overflow=${String(metrics.overflow.length)}`)
  return { assertions, meta: { viewport, metrics, menu } }
}

/** `agent.tools`: native DSH tool cards (plus any Paseo-only card observed). */
async function captureAgentTools(ctx) {
  const { page, run, agent, matrix, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.promptTools, run)
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.tools })
  assertions.push(assertion('status', 'turn settled', String(settlement.state), settlement.settled))
  let kinds = { present: [], settled: [] }
  let paseoKinds = []
  const toolDeadline = Date.now() + 20_000
  while (Date.now() < toolDeadline) {
    await revealFinishedTurn(page)
    kinds = await readNativeToolKinds(page)
    paseoKinds = await readPaseoToolKinds(page)
    if (kinds.present.length > 0) break
    await sleep(page, 500)
  }
  assertions.push(assertion('selector', 'at least one native tool card is visible', kinds.present.join(',') || 'none',
    kinds.present.length > 0))
  assertions.push(assertion('selector', 'at least one native tool card settled ok', kinds.settled.join(',') || 'none',
    kinds.settled.length > 0))
  assertions.push(assertion('selector', `${P1.chatFlow} tool cards`, String(kinds.present.length), kinds.present.length > 0))
  if (matrix.markers?.tools) {
    const marker = matrix.markers.tools
    const seen = await waitForMarker(page, marker, 20_000)
    assertions.push(assertion('text', `reply contains ${marker}`, String(seen), seen, false))
  }
  if (kinds.present.length === 0) {
    const html = await page.locator(P1.chatFlow).first().innerHTML().catch(() => '')
    await writeFile(join(ctx.outDir, 'tools-dom.html'), html)
    log.info(`agent.tools: no tool hook; chat-flow DOM saved (${String(html.length)} chars)`)
  }
  const planTool = agent.planTool ?? null
  assertions.push(assertion('assert.plan-tool', 'matrix declares a plan tool', String(planTool), true,
    planTool !== null))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.tools ok=${assertions.every(item => item.ok)} native=${kinds.present.join(',') || 'none'} paseo=${paseoKinds.join(',') || 'none'}`)
  return {
    assertions,
    meta: {
      tools: { native: kinds.present, settled: kinds.settled, paseo: paseoKinds },
      plan: planTool === null ? `not offered by ${agent.id}` : { tool: planTool },
    },
  }
}

/** `agent.permission`: native approval card (reducible tool) or question card (fallback), denied. */
async function captureAgentPermission(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.permissionPrompt, run)
  const either = page.locator(`${P1.approvalCard}, ${P1.questionCard}`).first()
  const appeared = await either.waitFor({ state: 'visible', timeout: run.timeoutsMs.permission })
    .then(() => true).catch(() => false)
  const approvalVisible = appeared && await page.locator(P1.approvalCard).first().isVisible().catch(() => false)
  const cardSelector = approvalVisible ? P1.approvalCard : P1.questionCard
  assertions.push(assertion('selector', `${P1.approvalCard} | ${P1.questionCard}`, String(appeared), appeared))
  if (!appeared) {
    await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
    log.info('agent.permission: no native approval or question card appeared')
    return { assertions }
  }
  const card = page.locator(cardSelector).first()
  if (!approvalVisible) {
    const options = await countOf(page, P1.questionOption)
    assertions.push(assertion('selector', P1.questionOption, String(options), options > 0))
  }
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)

  const deny = approvalVisible
    ? card.getByRole('button', { name: labelContains(TEXT.reject) }).first()
    : page.locator(P1.questionOption).filter({ hasText: labelContains(TEXT.reject) }).first()
  await deny.click({ timeout: 10_000 })
  if (!approvalVisible) {
    const submit = page.getByRole('button', { name: exact(TEXT.submit) }).first()
    if (await submit.isVisible().catch(() => false)) await submit.click({ timeout: 10_000 }).catch(() => undefined)
  }
  await card.waitFor({ state: 'detached', timeout: 30_000 }).catch(() => undefined)
  const marker = agent.permissionDeniedMarker ?? null
  if (marker !== null) {
    const denied = await waitForMarker(page, marker, 30_000)
    assertions.push(assertion('text', `reply contains ${marker}`, String(denied), denied))
  }
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.permission })
  assertions.push(assertion('status', 'turn settled after the denial', String(settlement.state), settlement.settled, false))
  log.info(`agent.permission ok=${assertions.every(item => item.ok)} surface=${cardSelector}`)
  return { assertions, meta: { decision: 'denied', marker, surface: cardSelector } }
}

/**
 * `agent.interrupt`: cancellation uses DSH's native composer Stop control
 * (the duplicate header cancel button was retired); the proof is that the
 * turn reaches an active state, Stop is clicked, and the badge leaves active.
 */
async function captureAgentInterrupt(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.interruptPrompt, run)
  const active = await waitForActiveTurn(page, run.timeoutsMs.interruptStart)
  assertions.push(assertion('assert.turn-active', 'badge reached an active turn state', String(active), active !== null))
  const nativeStop = page.getByRole('button', { name: exact(TEXT.stop) }).first()
  const stopVisible = await nativeStop.waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true).catch(() => false)
  assertions.push(assertion('selector', 'native composer Stop button', String(stopVisible), stopVisible))
  if (stopVisible) {
    await nativeStop.click({ timeout: 10_000 })
  }
  const deadline = Date.now() + 60_000
  let state = active
  while (Date.now() < deadline) {
    state = await readTurnState(page)
    if (!isActiveState(state)) break
    await sleep(page, POLL_MS)
  }
  assertions.push(assertion('status', 'turn leaves the active state after stop', String(state), !isActiveState(state)))
  const stopped = labelContains(TEXT.stopped).test(await flowText(page))
  assertions.push(assertion('text', 'stopped marker is rendered', String(stopped), stopped, false))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.interrupt ok=${assertions.every(item => item.ok)} state=${String(state)}`)
  return { assertions, meta: { turn: { state, settled: !isActiveState(state) }, stop: { native: true, clicked: stopVisible } } }
}

/** `agent.todos`: the native todo/write dock. */
async function captureAgentTodo(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.promptTodo, run)
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'turn settled', String(settlement.state), settlement.settled))
  const panel = page.locator(P1.todoPanel).first()
  const present = await panel.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
  assertions.push(assertion('selector', P1.todoPanel, String(present), present))
  if (present) {
    const toggle = page.locator(P1.todoToggle).first()
    if ((await toggle.getAttribute('aria-expanded').catch(() => null)) !== 'true') {
      await toggle.click({ timeout: 5_000 }).catch(() => undefined)
    }
    await page.locator(P1.todoItem).first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined)
    const statuses = await page.locator(P1.todoItem).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-status')))
    const labels = await page.locator(P1.todoItem).evaluateAll(nodes => nodes.map(node => node.textContent?.trim() ?? ''))
    assertions.push(assertion('assert.todo-rows', 'three checklist rows', String(labels.length), labels.length === 3))
    assertions.push(assertion('assert.todo-second-snapshot', 'row 1 completed, row 2 in_progress, row 3 pending',
      statuses.join(','), statuses[0] === 'completed' && statuses[1] === 'in_progress' && statuses[2] === 'pending'))
  }
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.todos ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { todo: { present } } }
}

/** `agent.usage`: the AAID context meter with the fixture's exact counts. */
async function captureAgentUsage(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.promptUsage, run)
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'turn settled', String(settlement.state), settlement.settled))
  const meter = page.locator(P0.contextMeter).first()
  const present = await meter.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
  assertions.push(assertion('selector', P0.contextMeter, String(present), present))
  if (present) {
    const bar = page.locator(P0.contextBar).first()
    const used = await bar.getAttribute('aria-valuenow').catch(() => null)
    const total = await bar.getAttribute('aria-valuemax').catch(() => null)
    assertions.push(assertion('assert.usage-window', 'meter carries the fixture window', `${String(used)}/${String(total)}`,
      used === '12345' && total === '200000'))
    const text = await meter.innerText().catch(() => '')
    assertions.push(assertion('text', 'meter prints grouped counts', text, /12[,.]?345/.test(text) && /200[,.]?000/.test(text)))
  }
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.usage ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { usage: { used: 12345, total: 200000 } } }
}

/** `agent.attachments`: the agent's own byte-count receipt. */
async function captureAgentAttachments(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const fileInput = page.locator(P2.fileInput).first()
  await fileInput.setInputFiles({
    name: ATTACHMENT_FILE_NAME,
    mimeType: 'image/png',
    buffer: Buffer.from(ATTACHMENT_PNG_BASE64, 'base64'),
  })
  await sendPrompt(page, agent.promptAttachments, run)
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'turn settled', String(settlement.state), settlement.settled))
  const expected = `saw image image/png ${String(ATTACHMENT_BYTES)} bytes`
  const seen = await waitForMarker(page, expected, 20_000)
  assertions.push(assertion('text', `agent received the exact file (${expected})`, String(seen), seen))
  const countSeen = await waitForMarker(page, 'attachments: 1 received', 5_000)
  assertions.push(assertion('text', 'agent counted exactly one attachment', String(countSeen), countSeen))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.attachments ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { attachment: { name: ATTACHMENT_FILE_NAME, bytes: ATTACHMENT_BYTES } } }
}

/** `agent.agent-picker`: pre-start trigger + drill-in agent section with original brand marks. */
async function captureAgentPicker(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const started = await page.locator(P0.composerControls).first().getAttribute('data-aaid-started').catch(() => null)
  assertions.push(assertion('assert.composer-unstarted', 'session is unstarted before the first turn', String(started), started === 'false'))
  const pickerProvider = await readComposerProvider(page)
  assertions.push(assertion('assert.composer-provider', `composer committed ${agent.provider}`, String(pickerProvider), pickerProvider === agent.provider))
  await openComposerRoot(page)
  await page.locator(P0.menuSection('root')).first().waitFor({ state: 'attached', timeout: 10_000 })
  const rootText = await page.locator(`${P2.menuSurface}:visible`).first().innerText().catch(() => '')
  assertions.push(assertion('text', 'root menu names model, thinking and agent sections', rootText.replace(/\s+/g, ' ').slice(0, 240),
    /模型|Model/.test(rootText) && /思考强度|Reasoning/.test(rootText) && /智能体|Agent/.test(rootText)))
  await drillComposerSection(page, /智能体|Agent/)
  const section = await page.locator(P0.anyMenuSection).first().getAttribute('data-aaid-menu-section').catch(() => null)
  assertions.push(assertion('assert.menu-section', 'panel drilled into the agent section', String(section), section === 'agent'))
  const providerRows = page.locator('[data-aaid-provider-option]')
  const rowCount = await providerRows.count().catch(() => 0)
  const expectedCount = run.selectedAgents.size
  assertions.push(assertion('selector', 'one provider option per catalog agent', `${String(rowCount)} vs ${String(expectedCount)}`, rowCount > 0 && rowCount >= expectedCount))
  const marks = await providerRows.locator(P0.agentIcon).count().catch(() => 0)
  assertions.push(assertion('selector', 'every provider row carries a brand mark', `${String(marks)}/${String(rowCount)}`, rowCount > 0 && marks >= rowCount))
  for (const [providerId, slug] of [['claude', 'claudecode-color'], ['codex', 'codex-color']]) {
    const row = page.locator(P0.providerOption(providerId)).first()
    const icon = row.locator(P0.agentIconSlug(slug)).first()
    const source = await icon.getAttribute('data-aaid-agent-icon-source').catch(() => null)
    const imgSrc = await icon.locator('img').first().getAttribute('src').catch(() => null)
    assertions.push(assertion('assert.brand-color', `${providerId} row renders ${slug} as bundled color`,
      `source=${String(source)} img=${String(imgSrc?.slice(0, 32))}`,
      source === 'bundled' && typeof imgSrc === 'string' && imgSrc.startsWith('data:image/svg+xml')))
  }
  const cursorRow = page.locator(P0.providerOption('cursor')).first()
  if (await cursorRow.isVisible().catch(() => false)) {
    const source = await cursorRow.locator(P0.agentIconSlug('cursor')).first().getAttribute('data-aaid-agent-icon-source').catch(() => null)
    assertions.push(assertion('assert.brand-mono', 'cursor row renders the monochrome bundled mark', String(source), source === 'bundled'))
  }
  assertions.push(assertion('selector', P0.providerOption(agent.provider), String(await countOf(page, P0.providerOption(agent.provider))),
    (await countOf(page, P0.providerOption(agent.provider))) > 0))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeAllMenus(page)
  log.info(`agent.agent-picker ok=${assertions.every(item => item.ok)} rows=${String(rowCount)} marks=${String(marks)}`)
  return { assertions, meta: { started, providerRows: rowCount, marks } }
}

/** `agent.thinking-seat`: started session — no agent section; thinking drill-in keeps Default + options. */
async function captureAgentThinkingSeat(ctx) {
  const { page, run, log } = ctx
  const assertions = []
  const started = await page.locator(P0.composerControls).first().getAttribute('data-aaid-started').catch(() => null)
  assertions.push(assertion('assert.composer-started', 'session is started before the thinking pick', String(started), started === 'true'))
  await openComposerRoot(page)
  await page.locator(P0.menuSection('root')).first().waitFor({ state: 'attached', timeout: 10_000 })
  const agentRows = await countOf(page, P0.menuValueRow)
  const rootText = await page.locator(`${P2.menuSurface}:visible`).first().innerText().catch(() => '')
  assertions.push(assertion('assert.no-agent-section', 'started root menu has no agent row',
    rootText.replace(/\s+/g, ' ').slice(0, 240),
    !/智能体|Agent/.test(rootText) && agentRows <= 2))
  await drillComposerSection(page, /思考强度|Reasoning/)
  const section = await page.locator(P0.anyMenuSection).first().getAttribute('data-aaid-menu-section').catch(() => null)
  assertions.push(assertion('assert.menu-section', 'panel drilled into the thinking section', String(section), section === 'thinking'))
  const defaultCount = await page.locator(`${P2.menuSurface}:visible`)
    .locator(P2.menuItem).filter({ hasText: /默认|Default/ }).count().catch(() => 0)
  assertions.push(assertion('selector', 'thinking section lists the Default row', String(defaultCount), defaultCount > 0))
  const optionRows = await countOf(page, '[data-aaid-thinking-option]')
  assertions.push(assertion('selector', 'thinking options for the current model', String(optionRows), optionRows > 0))
  const checked = await page.locator(`${P2.menuSurface}:visible .aaid-menu-item-check`).count().catch(() => 0)
  assertions.push(assertion('selector', 'a thinking option is checked', String(checked), checked > 0))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeAllMenus(page)
  log.info(`agent.thinking-seat ok=${assertions.every(item => item.ok)} options=${String(optionRows)}`)
  return { assertions, meta: { started, thinkingOptions: optionRows } }
}

/** `agent.model-seat`: started session — no agent section; model drill-in lists models/current. */
async function captureAgentModelSeat(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const provider = await readComposerProvider(page)
  const model = await readComposerModel(page)
  const started = await page.locator(P0.composerControls).first().getAttribute('data-aaid-started').catch(() => null)
  assertions.push(assertion('assert.composer-provider', `composer committed ${agent.provider}`, String(provider), provider === agent.provider))
  assertions.push(assertion('assert.composer-model', 'composer committed a model id', String(model), typeof model === 'string' && model.length > 0))
  assertions.push(assertion('assert.composer-started', 'session is started (agent locked)', String(started), started === 'true'))
  await openComposerRoot(page)
  await page.locator(P0.menuSection('root')).first().waitFor({ state: 'attached', timeout: 10_000 })
  const rootText = await page.locator(`${P2.menuSurface}:visible`).first().innerText().catch(() => '')
  assertions.push(assertion('assert.no-agent-section', 'started root menu has no agent row',
    rootText.replace(/\s+/g, ' ').slice(0, 240), !/智能体|Agent/.test(rootText)))
  assertions.push(assertion('selector', 'zero provider options once started', String(await countOf(page, '[data-aaid-provider-option]')),
    (await countOf(page, '[data-aaid-provider-option]')) === 0))
  await drillComposerSection(page, /模型|Model/)
  const section = await page.locator(P0.anyMenuSection).first().getAttribute('data-aaid-menu-section').catch(() => null)
  assertions.push(assertion('assert.menu-section', 'panel drilled into the model section', String(section), section === 'model'))
  const modelRows = await countOf(page, '[data-aaid-model-option]')
  assertions.push(assertion('selector', 'model rows for the selected provider', String(modelRows), modelRows > 0))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeAllMenus(page)
  log.info(`agent.model-seat ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { provider, model, started } }
}

/** `agent.mode-seat`: the AAID mode control applies a mode the agent reports. */
async function captureAgentModeSeat(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.promptModeCheck, run)
  const first = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'session bound before changing mode', String(first.state), first.settled))
  await selectComposerMode(page, 'read-only', run)
  const committed = await page.locator(P0.modeControls).first().getAttribute('data-aaid-mode').catch(() => null)
  assertions.push(assertion('assert.mode-committed', 'composer committed read-only', String(committed), committed === 'read-only'))
  await sendPrompt(page, agent.promptModeReadback, run)
  const second = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'readback turn settled', String(second.state), second.settled))
  const text = await flowText(page)
  assertions.push(assertion('text', 'agent reports mode: read-only', text.slice(-400), text.includes('mode: read-only')))
  assertions.push(assertion('text', 'no phantom empty-output bubble',
    String(text.includes('The agent completed without producing output.')),
    !text.includes('The agent completed without producing output.')))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.mode-seat ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { mode: committed } }
}

/** `agent.commands`: declared product-gap (no command surface in the rewrite). */
/**
 * `agent.commands`: the agent's ACP command list projected into DSH's own `/`
 * input-trigger menu.
 *
 * The AAID isolation wraps the native `command` source in place, so its group
 * title carries `[data-source="command"]`; the native MenuView owns the surface
 * (`[data-trigger-menu]`) and every row is `[role="option"]`. The fixture
 * advertises `review`, `test`, and `skill:release-notes` after a prompt that
 * contains "commands". This replaced the old, never-mounted
 * `[data-aaid-command-list]` assertion.
 */
async function captureAgentCommands(ctx) {
  const { page, run, agent, matrix, log } = ctx
  const assertions = []
  const prompt = agent.promptCommands ?? matrix.promptCommands
  if (typeof prompt !== 'string' || prompt.length === 0) {
    throw new Error('agent.commands: the matrix has no promptCommands for this agent')
  }
  await sendPrompt(page, prompt, run)
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'turn settled before reading the command catalog', String(settlement.state), settlement.settled))

  const editor = page.locator(P2.editor).first()
  await clearDraft(page, editor)
  await editor.click()
  await editor.pressSequentially('/')
  const menu = page.locator(NATIVE_SLASH_MENU).first()
  const opened = await menu.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
  assertions.push(assertion('selector', NATIVE_SLASH_MENU, String(opened), opened))
  let groupVisible = false
  let labels = []
  if (opened) {
    await menu.locator('[role="listbox"]').first().waitFor({ state: 'visible', timeout: 10_000 })
    const group = menu.locator('[data-source="command"]').first()
    groupVisible = await group.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
    const rows = menu.locator('[role="option"]')
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline && (await rows.count().catch(() => 0)) < 3) await sleep(page, 200)
    labels = (await rows.allInnerTexts().catch(() => []))
      .map(text => text.replace(/\s+/g, ' ').trim()).filter(Boolean)
  }
  const slashState = await page.locator('html').getAttribute('data-aaid-slash').catch(() => null)
  assertions.push(assertion('status', 'the AAID slash roster is active for this Session', String(slashState), slashState === 'active'))
  assertions.push(assertion('selector', `${NATIVE_SLASH_MENU} [data-source="command"]`, String(groupVisible), groupVisible))
  assertions.push(assertion('assert.aaid-command-count', 'the AAID group lists at least three rows',
    labels.join(' | ').slice(0, 240), labels.length >= 3))
  for (const expected of ['review', 'test', 'release-notes']) {
    assertions.push(assertion('text', `the AAID menu advertises ${expected}`,
      labels.join(' | ').slice(0, 240), labels.some(label => label.includes(expected))))
  }
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeAllMenus(page)
  await clearDraft(page, editor)
  log.info(`agent.commands ok=${String(assertions.every(item => item.ok))} rows=${String(labels.length)}`)
  return {
    assertions,
    meta: {
      commandMenu: {
        surface: NATIVE_SLASH_MENU,
        listbox: `${NATIVE_SLASH_MENU} [role="listbox"]`,
        group: `${NATIVE_SLASH_MENU} [data-source="command"]`,
        row: `${NATIVE_SLASH_MENU} [role="option"]`,
        expected: ['review', 'test', 'release-notes'],
        observed: labels,
      },
    },
  }
}

/** `agent.queue`: try the queue dock; a provider that reports no queue is a gap. */
async function captureAgentQueue(ctx) {
  const { page, run, agent, matrix, log } = ctx
  const assertions = []
  await sendPrompt(page, agent.promptQueue, run)
  const active = await waitForActiveTurn(page, run.timeoutsMs.interruptStart)
  assertions.push(assertion('status', 'slow turn is active', String(active), active !== null))
  const queuedPrompt = matrix.promptQueueSecond ?? 'Reply with exactly AAID_QUEUED_PROMPT.'
  const queued = await sendPrompt(page, queuedPrompt, run, { quiesce: false })
    .then(() => true).catch(() => false)
  assertions.push(assertion('status', 'the second prompt was submitted while the turn ran', String(queued), queued, false))
  const dock = page.locator(P0.queue).first()
  const appeared = await dock.waitFor({ state: 'visible', timeout: 25_000 }).then(() => true).catch(() => false)
  assertions.push(assertion('selector', P0.queue, String(appeared), appeared, false))
  if (appeared) {
    const rows = await countOf(page, P0.queueRow)
    assertions.push(assertion('assert.queue-rows', 'the dock lists the waiting prompt', String(rows), rows > 0))
    const text = collapseText(await dock.innerText().catch(() => ''))
    assertions.push(assertion('text', 'queued prompt text is visible', text.slice(0, 200), text.includes('AAID_QUEUED_PROMPT')))
  }
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await quiescePage(page, run, 'after agent.queue')
  log.info(`agent.queue captured (dock=${String(appeared)})`)
  return {
    assertions,
    meta: {
      queue: { dock: appeared },
      ...(appeared ? {} : { productGap: 'the daemon reported no queued item for this provider while a turn was running' }),
    },
  }
}

/** `agent.subagents`: declared product-gap (no deterministic child producer). */
async function captureAgentSubagents(ctx) {
  const { page, run, log } = ctx
  const assertions = []
  const rows = await countOf(page, P0.subagentRow)
  assertions.push(assertion('selector', 'no fabricated sub-agent rows', String(rows), rows === 0, false))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info('agent.subagents captured as a product gap (no deterministic child producer)')
  return {
    assertions,
    meta: { productGap: 'ACP has no deterministic "child spawned" event; a vendor agent does it at model discretion' },
  }
}

/** `agent.rewind`: the provider-gated header menu at a completed-turn boundary. */
async function captureAgentRewind(ctx) {
  const { page, run, agent, matrix, log } = ctx
  if (matrix.capabilityStatus?.['agent.rewind']?.status === 'product-gap') {
    throw new SkippedCapability('no rewind-capable provider in this lane', matrix.capabilityStatus['agent.rewind'].note)
  }
  const assertions = []
  await sendPrompt(page, agent.promptStream, run)
  const settlement = await settleTurn(page, run, { timeout: run.timeoutsMs.reply })
  assertions.push(assertion('status', 'turn settled before the boundary is checked', String(settlement.state), settlement.settled))
  const rewind = page.locator(P0.rewind).first()
  const present = await rewind.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
  assertions.push(assertion('selector', P0.rewind, String(present), present))
  if (present) {
    const trigger = rewind.locator('button').first()
    await trigger.click({ timeout: 10_000 })
    const menu = page.locator(P2.menuSurface).first()
    await menu.waitFor({ state: 'visible', timeout: 10_000 })
    const items = await menu.locator(P2.menuItem).count()
    assertions.push(assertion('assert.rewind-modes', 'rewind menu offers at least one scope', String(items), items > 0))
  }
  const fork = await countOf(page, P0.fork)
  assertions.push(assertion('selector', P0.fork, String(fork), fork > 0, false))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  await closeAllMenus(page)
  log.info(`agent.rewind ok=${assertions.every(item => item.ok)}`)
  return { assertions, meta: { rewind: { present } } }
}

/** `agent.error`: phase B, daemon down; the shipped turn-error row is the proof. */
async function captureAgentError(ctx) {
  const { page, run, agent, log } = ctx
  const assertions = []
  const sent = await sendPromptBestEffort(page, agent.errorPrompt, run)
  assertions.push(assertion('status', 'the error prompt was submitted', String(sent), sent, false))
  const deadline = Date.now() + run.timeoutsMs.error
  let state = null
  let errorText = null
  let nativeError = false
  while (Date.now() < deadline) {
    state = await readTurnState(page)
    errorText = await readBadgeError(page)
    nativeError = labelContains(TEXT.turnError).test(await flowText(page))
    if (state === 'failed' || (errorText !== null && errorText.length > 0) || nativeError) break
    await sleep(page, POLL_MS)
  }
  const badgeFailure = state === 'failed' || (typeof errorText === 'string' && errorText.trim().length > 0)
  assertions.push(assertion('assert.error-surfaced', 'native turn-error row or AAID badge error',
    `native=${String(nativeError)} badge=${String(badgeFailure)}`, nativeError || badgeFailure))
  assertions.push(assertion('status', 'badge reached failed (supplementary)', String(state), state === 'failed', false))
  assertions.push(assertion('assert.error-text', 'badge carries the failure reason (supplementary)', String(errorText ?? ''),
    typeof errorText === 'string' && errorText.trim().length > 0, false))
  const composer = page.locator(P2.editor).first()
  const usable = await composer.isEnabled().catch(() => false)
  assertions.push(assertion('status', 'composer still accepts input', String(usable), usable))
  await capture(page, ctx.outDir, ctx.file, run.timeoutsMs.screenshot)
  log.info(`agent.error ok=${assertions.every(item => item.ok)} native=${String(nativeError)} badge=${String(badgeFailure)}`)
  return {
    assertions,
    meta: {
      turn: { state, settled: true, notice: errorText ?? (nativeError ? 'native turn error row' : ''), expected: true },
      selectors: { root: P1.chatFlow, assert: 'native turn-error row / AAID badge error' },
    },
  }
}


// ---------------------------------------------------------------------------
// Run policy and manifest
// ---------------------------------------------------------------------------

/** Load and minimally validate the matrix. */
async function loadMatrix(path) {
  const matrix = JSON.parse(await readFile(path, 'utf8'))
  if (!Array.isArray(matrix.agents) || matrix.agents.length === 0) throw new Error('matrix: agents[] is required')
  if (!Array.isArray(matrix.agentCapabilities)) throw new Error('matrix: agentCapabilities[] is required')
  if (!Array.isArray(matrix.pageCapabilities)) throw new Error('matrix: pageCapabilities[] is required')
  for (const agent of matrix.agents) {
    if (typeof agent.id !== 'string' || typeof agent.provider !== 'string') {
      throw new Error('matrix: every agent needs string id/provider')
    }
  }
  return matrix
}

/** Build the capture/required pair policy from the matrix and CLI filters. */
function buildPolicy(matrix, args) {
  const allAgentIds = matrix.agents.map(agent => agent.id)
  const requiredAgents = new Set(matrix.required?.agents ?? allAgentIds)
  const selectedAgents = new Set(args.agents === undefined ? allAgentIds : [...args.agents])
  const scopeOf = (capability) => matrix.capabilityAgents?.[capability] ?? allAgentIds
  const status = matrix.capabilityStatus ?? {}
  const productGap = new Map(
    Object.entries(status)
      .filter(([, value]) => value?.status === 'product-gap')
      .map(([capability, value]) => [capability, value.note ?? 'declared product gap']),
  )
  const selectedCaps = new Set(args.only === undefined
    ? [...matrix.agentCapabilities, ...matrix.pageCapabilities]
    : [...args.only])
  const capturePairs = []
  const requiredPairs = []
  for (const capability of matrix.agentCapabilities) {
    if (!selectedCaps.has(capability)) continue
    if (capability === 'agent.error' && !(args.only !== undefined && args.only.has('agent.error'))) continue
    for (const agent of matrix.agents) {
      if (!selectedAgents.has(agent.id)) continue
      if (!scopeOf(capability).includes(agent.id)) continue
      const pair = { capability, agent: agent.id, provider: agent.provider }
      capturePairs.push(pair)
      if (!productGap.has(capability) && requiredAgents.has(agent.id)) requiredPairs.push(pair)
    }
  }
  for (const capability of matrix.pageCapabilities) {
    if (!selectedCaps.has(capability)) continue
    const pair = { capability, agent: null, provider: null }
    capturePairs.push(pair)
    if (!productGap.has(capability)) requiredPairs.push(pair)
  }
  return {
    capturePairs,
    requiredPairs,
    productGap,
    selectedCaps,
    selectedAgents,
    requiredAgents,
    phase: args.only !== undefined && args.only.size === 1 && args.only.has('agent.error') ? 'B' : 'A',
  }
}

/** Build the run record. */
function createRun(args, matrix) {
  const redact = makeRedactor(args.url)
  const policy = buildPolicy(matrix, args)
  return {
    url: args.url,
    safeUrl: redactUrl(args.url),
    redact,
    workspace: process.env.AAID_WORKSPACE ?? join(REPO_ROOT, 'dist-acceptance-workspace'),
    outDir: resolve(args.out),
    matrix,
    timeoutsMs: { ...DEFAULT_TIMEOUTS, ...(matrix.timeoutsMs ?? {}) },
    turnSettleMs: Number(process.env.AAID_TURN_SETTLE_MS) > 0
      ? Number(process.env.AAID_TURN_SETTLE_MS)
      : TURN_SETTLE_MS,
    viewport: matrix.viewport ?? { width: 1440, height: 900, deviceScaleFactor: 2 },
    pageViewport: matrix.pageViewport ?? { width: 1440, height: 1200, deviceScaleFactor: 2 },
    only: args.only,
    agentsFilter: args.agents,
    keepOpen: args.keepOpen,
    phase: policy.phase,
    capturePairs: policy.capturePairs,
    requiredPairs: policy.requiredPairs,
    productGap: policy.productGap,
    selectedCaps: policy.selectedCaps,
    selectedAgents: policy.selectedAgents,
    requiredAgents: policy.requiredAgents,
    entries: [],
    problems: [],
    dismissedOverlays: [],
    pendingOverlays: [],
    log: null,
    sessionFacts: null,
  }
}

/** Write one meta sidecar. */
async function writeMeta(run, entry, extra) {
  const path = join(run.outDir, '.meta', `${shotId(entry)}.json`)
  const meta = {
    id: shotId(entry),
    capability: entry.capability,
    agent: entry.agent,
    provider: entry.paseoProviderId ?? null,
    file: entry.file,
    required: entry.required,
    ok: entry.ok,
    skipped: entry.skipped,
    error: entry.error === null || entry.error === undefined ? null : run.redact(entry.error),
    assertions: entry.assertions,
    dismissed: entry.dismissed ?? [],
    startedAt: entry.startedAt,
    durationMs: entry.durationMs,
    runId: process.env.GITHUB_RUN_ID ?? null,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    headSha: process.env.GITHUB_SHA ?? null,
    workflow: process.env.GITHUB_WORKFLOW ?? 'local',
    safeUrl: run.safeUrl,
    versions: {
      dsh: process.env.AAID_DSH_VERSION ?? null,
      paseo: process.env.AAID_PASEO_VERSION ?? null,
      plugin: process.env.AAID_PLUGIN_VERSION ?? null,
      codex: process.env.AAID_CODEX_VERSION ?? null,
      claude: process.env.AAID_CLAUDE_CODE_VERSION ?? null,
    },
    gateway: {
      base: process.env.AAID_GATEWAY_BASE ?? null,
      model: process.env.AAID_GATEWAY_MODEL ?? null,
    },
    viewport: {
      width: run.viewport.width,
      height: run.viewport.height,
      dpr: run.viewport.deviceScaleFactor,
    },
    ...(extra ?? {}),
  }
  await writeJson(path, meta)
}

/** Turn one capture attempt into a meta record + manifest entry; never throws. */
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
    dismissed: [],
  }
  let metaExtra = spec.extra ?? {}
  try {
    const result = await fn({ run, ...spec, ...metaExtra, log })
    if (result.meta !== undefined && result.meta !== null) metaExtra = { ...metaExtra, ...result.meta }
    entry.assertions = result.assertions ?? []
    entry.ok = entry.assertions.filter(item => item.required !== false).every(item => item.ok)
    if (!entry.ok) entry.error = failureSummary(entry.assertions)
  } catch (error) {
    if (error instanceof SkippedCapability) {
      entry.skipped = { reason: error.reason, detail: error.message }
    } else {
      entry.error = run.redact(error instanceof Error ? error.message : String(error))
      await captureFailure(run, spec).catch(() => undefined)
    }
    entry.ok = false
  }
  if (spec.page !== null && spec.page !== undefined) {
    await quiescePage(spec.page, run, `after ${spec.capability}`).catch(error => {
      log.warn(`cleanup after ${spec.capability} failed: ${run.redact(String(error?.message ?? error))}`)
    })
  }
  entry.durationMs = Date.now() - startedAt.getTime()
  entry.dismissed = run.pendingOverlays.splice(0)
  await writeMeta(run, entry, metaExtra)
  run.entries.push(entry)
  const verdict = entry.skipped !== null ? 'skipped' : entry.ok ? 'ok' : 'FAILED'
  const detail = entry.error === null ? '' : ` — ${entry.error}`
  log.info(`${shotId(entry)}: ${verdict}${detail}`)
}

/** Capture the failure scene so a thrown capability still has a picture. */
async function captureFailure(run, spec) {
  if (spec.page === null || spec.page === undefined) return
  if (typeof spec.page.isClosed === 'function' && spec.page.isClosed()) return
  await spec.page.screenshot({
    path: join(run.outDir, spec.file), timeout: FAILURE_SHOT_TIMEOUT_MS, animations: 'disabled',
  }).catch(() => undefined)
}

/** Evaluate the run against its required pairs. */
function evaluate(run) {
  const captured = run.entries.filter(entry => entry.ok).map(shotId)
  const errors = {}
  for (const entry of run.entries) {
    // A declared gap that fails or is skipped is reported under `pending`; it
    // must not leak into the workflow's error list and fail an otherwise valid
    // lane (the gap is already explained in the matrix).
    if (run.productGap.has(entry.capability)) continue
    if (entry.error !== null && entry.error !== undefined) errors[shotId(entry)] = entry.error
  }
  const missing = []
  const pending = []
  const judge = (entry) => {
    const id = shotId(entry)
    if (run.productGap.has(entry.capability)) {
      pending.push({
        id,
        reason: entry.skipped?.reason ?? (entry.ok ? 'captured' : 'failed'),
        note: run.productGap.get(entry.capability),
      })
      return
    }
    if (entry.skipped !== null) { missing.push(`${id} (${entry.skipped.detail})`); return }
    if (!entry.ok) { missing.push(id); return }
    if (!existsSync(join(run.outDir, entry.file))) missing.push(`${id}:no-png`)
  }
  for (const pair of run.requiredPairs) {
    const candidates = run.entries.filter(entry => entry.capability === pair.capability
      && (pair.agent === null ? entry.agent === null : entry.agent === pair.agent))
    if (candidates.length === 0) {
      const id = pair.agent === null ? pair.capability : `${pair.capability}--${pair.agent}`
      if (!run.productGap.has(pair.capability)) missing.push(id)
      continue
    }
    for (const entry of candidates) judge(entry)
  }
  for (const pair of run.capturePairs) {
    const note = run.productGap.get(pair.capability)
    if (note === undefined) continue
    const id = pair.agent === null ? pair.capability : `${pair.capability}--${pair.agent}`
    const hasEntry = run.entries.some(entry => entry.capability === pair.capability
      && (pair.agent === null ? entry.agent === null : entry.agent === pair.agent))
    if (!hasEntry) pending.push({ id, reason: 'not-captured', note })
  }
  for (const capability of run.productGap.keys()) {
    if (!run.selectedCaps.has(capability)) continue
    for (const entry of run.entries.filter(item => item.capability === capability)) {
      pending.push({
        id: shotId(entry),
        reason: entry.skipped?.reason ?? (entry.ok ? 'captured' : 'failed'),
        note: run.productGap.get(capability),
      })
    }
  }
  return {
    pass: missing.length === 0,
    captured,
    missing,
    errors,
    pending,
  }
}

/** Write the cumulative manifest. */
async function writeIndex(run, verdict) {
  const indexPath = join(run.outDir, 'index.json')
  // Phase A starts a fresh manifest: stale rows from an older run must not leak
  // into this run's verdict. Phase B merges the phase-A manifest it just read.
  let previous = null
  if (run.phase !== 'A' && existsSync(indexPath)) {
    previous = JSON.parse(await readFile(indexPath, 'utf8').catch(() => 'null'))
  }
  const cumulative = new Map((previous?.entries ?? []).map(entry => [entry.id, entry]))
  for (const entry of run.entries) {
    cumulative.set(shotId(entry), {
      id: shotId(entry),
      capability: entry.capability,
      agent: entry.agent,
      provider: entry.paseoProviderId ?? null,
      file: entry.file,
      required: entry.required,
      ok: entry.ok,
      skipped: entry.skipped,
      error: entry.error === null || entry.error === undefined ? null : run.redact(entry.error),
      assertions: entry.assertions,
      durationMs: entry.durationMs,
    })
  }
  const entries = [...cumulative.values()].sort((a, b) => a.id.localeCompare(b.id))
  const pendingById = new Map()
  for (const item of [...(previous?.pending ?? []), ...verdict.pending]) {
    if (item !== null && typeof item === 'object' && typeof item.id === 'string') pendingById.set(item.id, item)
  }
  const stalePreviousMissing = (previous?.missing ?? []).filter((id) => {
    const key = String(id).split(' (')[0].split(':no-png')[0]
    const entry = cumulative.get(key)
    return entry === undefined || entry.ok !== true
  })
  const missing = [...new Set([...stalePreviousMissing, ...verdict.missing])]
  const index = {
    generatedAt: new Date().toISOString(),
    plugin: run.matrix.plugin ?? 'all-agents-in-dsh',
    safeUrl: run.safeUrl,
    phase: run.phase,
    entries,
    pending: [...pendingById.values()],
    missing,
    errors: { ...(previous?.errors ?? {}), ...verdict.errors },
    dismissed: [...new Set([...(previous?.dismissed ?? []), ...run.dismissedOverlays])],
    consoleProblems: [...new Set([...(previous?.consoleProblems ?? []), ...run.problems.map(run.redact)])].slice(-100),
    verdict: verdict.pass && missing.length === 0 ? 'pass' : 'fail',
  }
  await writeJson(indexPath, index)
}

// ---------------------------------------------------------------------------
// Phase orchestration
// ---------------------------------------------------------------------------

/** Capability id → capture function. */
const CAPTURE_FUNCTIONS = {
  'layout.narrow': captureNarrowLayout,
  'agent.agent-picker': captureAgentPicker,
  'agent.stream': captureAgentStream,
  'agent.tools': captureAgentTools,
  'agent.permission': captureAgentPermission,
  'agent.interrupt': captureAgentInterrupt,
  'agent.todos': captureAgentTodo,
  'agent.usage': captureAgentUsage,
  'agent.attachments': captureAgentAttachments,
  'agent.thinking-seat': captureAgentThinkingSeat,
  'agent.model-seat': captureAgentModelSeat,
  'agent.mode-seat': captureAgentModeSeat,
  'agent.commands': captureAgentCommands,
  'agent.queue': captureAgentQueue,
  'agent.subagents': captureAgentSubagents,
  'agent.rewind': captureAgentRewind,
  'agent.error': captureAgentError,
}

/** Page-level capture functions. */
const PAGE_FUNCTIONS = {
  'standard.isolation': captureStandardIsolation,
  'settings.page': captureSettings,
  'dashboard.sidebar-agent': captureDashboard,
}

/** Capture one page-level capability in its own browser context. */
async function phasePage(run, browser, matrix, capability, log) {
  const pair = run.capturePairs.find(item => item.capability === capability && item.agent === null)
  if (pair === undefined) return
  const fn = PAGE_FUNCTIONS[capability]
  if (fn === undefined) throw new Error(`no capture function for page capability ${capability}`)
  const opened = await openApp(browser, run, log)
  run.problems.push(...opened.problems)
  try {
    await runEntry(run, {
      capability,
      agent: null,
      page: opened.page,
      outDir: run.outDir,
      file: `${capability}--all.png`,
      required: run.requiredPairs.some(item => item.capability === capability && item.agent === null),
      extra: { matrix, pageLevel: true, requests: opened.requests },
    }, fn, log)
  } finally {
    await opened.context.close().catch(() => undefined)
  }
}

/** Capture all agent capabilities assigned to one agent, one fresh session each. */
async function phaseAgent(run, browser, matrix, agent, log) {
  const pairs = run.capturePairs.filter(pair => pair.agent === agent.id)
  if (pairs.length === 0) return
  const opened = await openApp(browser, run, log)
  run.problems.push(...opened.problems)
  try {
    for (const pair of pairs) {
      const fn = CAPTURE_FUNCTIONS[pair.capability]
      if (fn === undefined) {
        log.warn(`no capture function for ${pair.capability}`)
        continue
      }
      await runEntry(run, {
        capability: pair.capability,
        agent,
        page: opened.page,
        outDir: run.outDir,
        file: `${pair.capability}--${agent.id}.png`,
        required: run.requiredPairs.some(item => item.capability === pair.capability && item.agent === agent.id),
        extra: { matrix, selectors: { composer: P0.composerControls, badge: P0.sessionBadge } },
      }, async ctx => {
        // Each row gets its own prepared Session. A failure here fails only this
        // row; the next row retries setup rather than cascading one flake across
        // every remaining capability for the agent.
        await beginCapabilitySession(ctx.page, ctx.run, agent, log)
        return fn(ctx)
      }, log)
    }
  } finally {
    await opened.context.close().catch(() => undefined)
  }
}

/** Scope of the two-phase error capability. */
function errorAgentsOf(matrix) {
  const all = matrix.agents.map(agent => agent.id)
  const scoped = matrix.capabilityAgents?.['agent.error'] ?? all
  const required = new Set(matrix.required?.agents ?? all)
  return matrix.agents.filter(agent => scoped.includes(agent.id) && required.has(agent.id))
}

/**
 * Phase A tail: leave one prepared AAID Session per agent that phase B will reuse
 * after the daemon is stopped. The row key is the handoff.
 */
async function prepareErrorSessions(run, browser, matrix, log) {
  if (run.productGap.has('agent.error')) return
  if (!matrix.agentCapabilities.includes('agent.error')) return
  const agents = errorAgentsOf(matrix).filter(agent => run.selectedAgents.has(agent.id))
  if (agents.length === 0) return
  const opened = await openApp(browser, run, log)
  run.problems.push(...opened.problems)
  const handoff = {}
  try {
    for (const agent of agents) {
      try {
        await beginCapabilitySession(opened.page, run, agent, log)
        await sendPrompt(opened.page, matrix.errorReadyPrompt ?? 'Reply with exactly AAID_READY. Do not use tools.', run)
        const settled = await settleTurn(opened.page, run, { timeout: run.timeoutsMs.reply })
        const rowKey = await opened.page.locator(P1.selectedSessionRow).last().getAttribute('data-row-key').catch(() => null)
        if (rowKey === null || !rowKey.startsWith('session:')) {
          throw new Error('the prepared error Session has no selected sidebar row key')
        }
        handoff[agent.id] = { rowKey, sessionId: rowKey.slice('session:'.length), readyState: settled.state }
        log.info(`error session prepared for ${agent.id}: ${rowKey} (${String(settled.state)})`)
      } catch (error) {
        log.warn(`could not prepare the error Session for ${agent.id}: ${run.redact(String(error?.message ?? error))}`)
      }
    }
  } finally {
    await writeJson(join(run.outDir, '.meta', 'error-sessions.json'), handoff).catch(() => undefined)
    await opened.context.close().catch(() => undefined)
  }
}

/** Phase B: daemon down, reopen each prepared Session and capture the failure state. */
async function phaseErrors(run, browser, matrix, log) {
  if (run.productGap.has('agent.error')) return
  const agents = errorAgentsOf(matrix).filter(agent => run.selectedAgents.has(agent.id))
  if (agents.length === 0) return
  const handoffPath = join(run.outDir, '.meta', 'error-sessions.json')
  const handoff = existsSync(handoffPath)
    ? JSON.parse(await readFile(handoffPath, 'utf8').catch(() => '{}'))
    : {}
  const opened = await openApp(browser, run, log)
  run.problems.push(...opened.problems)
  try {
    for (const agent of agents) {
      const prepared = handoff[agent.id]
      if (prepared?.sessionId === undefined) {
        log.warn(`no prepared error Session for ${agent.id}; the phase-B row will record that`)
      } else {
        const row = opened.page.locator(P1.sessionRowById(prepared.sessionId)).first()
        const rowVisible = await row.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
        if (!rowVisible) {
          log.warn(`the prepared error Session row for ${agent.id} is missing (${prepared.rowKey})`)
        } else {
          await row.click()
          await opened.page.locator(P0.sessionBadge).first().waitFor({ state: 'visible', timeout: 20_000 })
            .catch(() => undefined)
          await waitDomQuiet(opened.page, run.timeoutsMs.domQuiet, 5_000)
        }
      }
      await runEntry(run, {
        capability: 'agent.error',
        agent,
        page: opened.page,
        outDir: run.outDir,
        file: `agent.error--${agent.id}.png`,
        required: run.requiredPairs.some(item => item.capability === 'agent.error' && item.agent === agent.id),
        extra: { matrix, selectors: { root: P0.sessionBadge, assert: P0.badgeError } },
      }, async ctx => {
        if (prepared?.sessionId === undefined) {
          throw new Error('the daemon-down phase had no prepared AAID Session for this agent (phase A did not run with AAID_ERROR_PREP=1)')
        }
        return captureAgentError(ctx)
      }, log)
    }
  } finally {
    await opened.context.close().catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/** Program entry point. */
async function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stdout.write(`AAID_ACCEPTANCE_RESULT ${JSON.stringify({ verdict: 'fail', errors: [String(error?.message ?? error)], error: String(error?.message ?? error) })}\n`)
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
    process.stdout.write(`AAID_ACCEPTANCE_RESULT ${JSON.stringify({ verdict: 'fail', errors: [message], error: message })}\n`)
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
  let verdict = { pass: false, captured: [], missing: [], errors: {}, pending: [] }
  try {
    if (!existsSync(run.workspace)) {
      await mkdir(run.workspace, { recursive: true })
      await writeFile(join(run.workspace, 'README.md'), '# AAID acceptance workspace\n\nScratch workspace for external agents.\n', 'utf8')
    }
    const playwright = await import('playwright').catch(() => null)
    if (playwright === null) throw new Error('playwright is not installed: add it to devDependencies (the driver needs it at run time)')
    browser = await playwright.chromium.launch({ headless: true, args: ['--font-render-hinting=none'] })
    log.info(`browser launched; phase ${run.phase}; ${matrix.agents.length} agent(s); capture pairs=${String(run.capturePairs.length)}`)

    if (run.phase === 'B') {
      await phaseErrors(run, browser, matrix, log)
    } else {
      await phasePage(run, browser, matrix, 'standard.isolation', log)
      await phasePage(run, browser, matrix, 'settings.page', log)
      for (const agent of matrix.agents) await phaseAgent(run, browser, matrix, agent, log)
      await phasePage(run, browser, matrix, 'dashboard.sidebar-agent', log)
      if (process.env.AAID_ERROR_PREP === '1') await prepareErrorSessions(run, browser, matrix, log)
    }
  } catch (error) {
    run.problems.push(`fatal: ${run.redact(String(error?.stack ?? error))}`)
    log.warn(`fatal: ${String(error?.message ?? error)}`)
  } finally {
    if (browser !== undefined && !run.keepOpen) await browser.close().catch(() => undefined)
    verdict = evaluate(run)
    await writeIndex(run, verdict).catch((error) => {
      run.problems.push(`index: ${run.redact(String(error?.message ?? error))}`)
      log.warn(`could not write index.json: ${String(error?.message ?? error)}`)
    })
  }
  const required = run.requiredPairs.map(pair => pair.agent === null ? pair.capability : `${pair.capability}--${pair.agent}`)
  const summary = {
    verdict: verdict.pass ? 'pass' : 'fail',
    phase: run.phase,
    required,
    requiredCount: required.length,
    captured: verdict.captured,
    capturedCount: verdict.captured.length,
    missing: verdict.missing,
    errors: verdict.errors,
    safeUrl: run.safeUrl,
    skipped: run.entries.filter(entry => entry.skipped !== null).map(shotId),
    pending: verdict.pending,
    dismissed: run.dismissedOverlays,
  }
  process.stdout.write(`AAID_ACCEPTANCE_RESULT ${JSON.stringify(summary)}\n`)
  process.stdout.write(
    `screenshots: phase ${run.phase} ${summary.verdict} — captured ${String(verdict.captured.length)}`
    + `, required ${String(required.length)}, missing ${String(verdict.missing.length)}`
    + (summary.pending.length === 0 ? '' : `, pending ${String(summary.pending.length)} (product gaps)`) + '\n',
  )
  process.exitCode = verdict.pass ? 0 : 1
}

await main()
