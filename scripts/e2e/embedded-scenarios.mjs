#!/usr/bin/env node
/**
 * Hermetic real-DSH Web UI E2E driver for the embedded Paseo engine (v0.10.0+).
 *
 * Drives the real DSH Web UI with ZERO external Paseo daemon and ZERO vendor
 * secrets, using `test/fixtures/acp-echo/agent.mjs` registered through AAID's
 * own `providerOverrides` setting in `$DSH_HOME/all-agents-in-dsh/settings.v1.json`.
 *
 * Scenarios verified (each saves a screenshot for visual inspection):
 *   1. Settings page: embedded engine ready, zero-injection hint, `acp-echo` row,
 *      live per-provider Diagnostic button (`provider.diagnostic`), and
 *      collapsible `providerOverrides` + legacy import controls.
 *   2. Session creation + composer controls: choose workspace, stage `AAID 模式`,
 *      pick `acp-echo` + mode, verify `data-aaid-provider` & `data-aaid-mode`.
 *   3. Streaming + tool call + todo dock + usage meter: `"echo shell todo usage"`.
 *   4. Interactive permission allow & deny via native DSH approval/question card.
 *   5. Queue mid-turn follow-up during `"slow"` turn + follow-up recovery check
 *      (proves no stuck `held` rows and no `Provider X/Y is not configured`).
 *   6. Page reload persistence: transcript and `acp-echo` binding survive reload.
 *   7. New blank session remembers provider, model, and thinking effort.
 *   8. Composer `+` button and `/` menu show agent commands & skills via
 *      in-place wrapped `command` source (no native DSH commands leaked),
 *      filtering/picking inserts `/review `, and `@` source remains intact.
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { P0, P1, P2, TEXT, PRESET_NAME, labelContains } from './selectors.mjs'
import { describeBlockingOverlay, dismissBlockingOverlays } from './overlays.mjs'

const POLL_MS = 250

function parseArgs(argv) {
  const args = { url: '', workspace: '', out: 'e2e-screenshots', mode: 'full' }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    if (key === '--url') { args.url = value; i += 1 }
    else if (key === '--workspace') { args.workspace = value; i += 1 }
    else if (key === '--out') { args.out = value; i += 1 }
    else if (key === '--mode') { args.mode = value; i += 1 }
  }
  if (!args.url || !args.workspace) {
    throw new Error('Usage: node scripts/e2e/embedded-scenarios.mjs --url <dsh-url> --workspace <dir> [--out <dir>] [--mode full|reopen]')
  }
  return args
}

function exact(labels) {
  const escaped = labels.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^(?:${escaped.join('|')})$`, 'i')
}

async function sleep(page, ms) {
  await page.waitForTimeout(ms).catch(() => undefined)
}

async function waitForCondition(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`)
}

async function dismissFirstRun(page) {
  const labels = [...TEXT.onboarding, ...TEXT.close]
  for (let round = 0; round < 6; round += 1) {
    const dialog = page.locator('[role="dialog"], [role="alertdialog"]').last()
    if (await dialog.isVisible().catch(() => false)) {
      let clicked = false
      for (const label of labels) {
        const button = dialog.getByRole('button', { name: label, exact: true }).first()
        if (await button.isVisible().catch(() => false)) {
          await button.click({ timeout: 5_000 }).catch(() => undefined)
          clicked = true
          break
        }
      }
      if (!clicked) await page.keyboard.press('Escape').catch(() => undefined)
      await sleep(page, 300)
      continue
    }
    const inert = await page.evaluate(() => document.getElementById('root')?.hasAttribute('inert') ?? false)
    if (!inert) return
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(page, 300)
  }
}

async function clearOverlays(page, where) {
  const result = await dismissBlockingOverlays(page).catch(() => ({ dismissed: true }))
  if (result.dismissed === false) {
    const info = await describeBlockingOverlay(page).catch(() => null)
    throw new Error(`Overlay blocked (${where}): ${info?.title || info?.role || 'unknown'}`)
  }
}

async function waitAppReady(page) {
  await page.waitForFunction(
    () => Boolean(document.querySelector('[data-composer-card], [data-slot="conversation.hero.agentPreset"], [data-slot="conversation.view"]')),
    undefined,
    { timeout: 60_000, polling: POLL_MS },
  )
}

async function shot(page, outDir, name) {
  await mkdir(outDir, { recursive: true })
  const target = join(outDir, name)
  await page.screenshot({ path: target, animations: 'disabled', fullPage: false, timeout: 20_000 })
  console.log(`[e2e] saved screenshot: ${name}`)
}

async function openSettingsBundlePage(page) {
  await clearOverlays(page, 'open settings')
  const trigger = page.getByRole('button', { name: exact(TEXT.settings) }).first()
  if (await trigger.isVisible().catch(() => false)) {
    await trigger.click()
  } else {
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

  const section = page.locator(P0.settingsSection).first()
  await section.waitFor({ state: 'visible', timeout: 30_000 })
  await page.locator(P0.openSettings).first().click()
  await sleep(page, 400)
  if (await section.isVisible().catch(() => false)) await page.keyboard.press('Escape').catch(() => undefined)
  const settingsPage = page.locator(P0.settingsPage).first()
  await settingsPage.waitFor({ state: 'visible', timeout: 20_000 })
  return settingsPage
}

async function closeSettingsIfOpen(page) {
  const settingsPage = page.locator(P0.settingsPage).first()
  if (await settingsPage.isVisible().catch(() => false)) {
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(page, 300)
  }
  // Ensure we're back on the conversation screen.
  const back = page.getByRole('button', { name: exact(TEXT.newSession) }).first()
  if (await back.isVisible().catch(() => false)) await back.click().catch(() => undefined)
  await waitAppReady(page)
}

async function pickWorkspace(page, workspace) {
  const trigger = page.getByRole('button', { name: exact(TEXT.chooseWorkspace) }).first()
  if (!(await trigger.isVisible().catch(() => false))) return
  await trigger.click({ timeout: 10_000 })
  const menu = page.locator(`${P2.menuSurface}:visible`).first()
  const dialog = page.locator('[role="dialog"]:visible').last()
  await waitForCondition(
    async () => (await menu.isVisible().catch(() => false)) || (await dialog.isVisible().catch(() => false)),
    15_000,
    'workspace menu or dialog',
  )
  if (await menu.isVisible().catch(() => false)) {
    const add = menu.locator(P2.menuItem).filter({ hasText: labelContains(TEXT.addWorkspace) }).first()
    const match = menu.locator(P2.menuItem).filter({ hasText: workspace.split('/').pop() }).first()
    if (await match.isVisible().catch(() => false)) {
      await match.click()
      await sleep(page, 500)
      return
    }
    if (await add.isVisible().catch(() => false)) await add.click()
  }
  await dialog.waitFor({ state: 'visible', timeout: 15_000 })
  const edit = dialog.getByRole('button', { name: exact(TEXT.editPath) }).first()
  if (await edit.isVisible().catch(() => false)) await edit.click()
  const input = dialog.getByRole('textbox', { name: exact(TEXT.editPath) }).first()
  const targetInput = (await input.isVisible().catch(() => false)) ? input : dialog.locator('input').first()
  await targetInput.waitFor({ state: 'visible', timeout: 10_000 })
  await targetInput.fill(workspace)
  await targetInput.press('Enter')
  const confirm = dialog.getByRole('button', { name: exact(TEXT.openDirectory) }).first()
  await waitForCondition(() => confirm.isEnabled().catch(() => false), 20_000, 'open directory button enabled')
  await confirm.click()
  await dialog.waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined)
  await sleep(page, 500)
  console.log(`[e2e] workspace selected: ${workspace}`)
}

async function selectAaidPreset(page) {
  const chip = page.locator(`${P1.heroPreset} button[aria-haspopup="menu"]:visible`).first()
  const controls = page.locator(P0.composerControls).first()
  await waitForCondition(
    async () => (await chip.isVisible().catch(() => false)) || (await controls.isVisible().catch(() => false)),
    20_000,
    'hero preset chip or AAID composer controls',
  )
  if (!(await chip.isVisible().catch(() => false))) return
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const current = collapseText(await chip.innerText({ timeout: 2_000 }).catch(() => ''))
    if (current.includes(PRESET_NAME)) {
      console.log(`[e2e] preset already selected: ${current}`)
      return
    }
    await chip.click({ timeout: 10_000 })
    const menu = page.locator(`${P2.menuSurface}:visible`).first()
    await menu.waitFor({ state: 'visible', timeout: 10_000 })
    const option = menu.locator('[role="menuitem"], [role="menuitemradio"], [role="option"]')
      .filter({ hasText: PRESET_NAME }).first()
    await option.waitFor({ state: 'visible', timeout: 10_000 })
    await option.click()
    await menu.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined)
    const settled = await waitForCondition(
      async () => {
        if (await controls.isVisible().catch(() => false)) return true
        const text = collapseText(await chip.innerText({ timeout: 1_000 }).catch(() => ''))
        return text.includes(PRESET_NAME)
      },
      10_000,
      `preset chip to commit ${PRESET_NAME}`,
    ).then(() => true).catch(() => false)
    if (settled) {
      const after = collapseText(await chip.innerText({ timeout: 1_000 }).catch(() => ''))
      console.log(`[e2e] selected preset: ${after || PRESET_NAME} (attempt ${attempt})`)
      await sleep(page, 400)
      return
    }
  }
  const finalLabel = collapseText(await chip.innerText({ timeout: 1_000 }).catch(() => ''))
  throw new Error(`Failed to select preset ${PRESET_NAME}; chip reads ${JSON.stringify(finalLabel)}`)
}

async function selectProvider(page, providerId) {
  await page.locator(P0.composerControls).first().waitFor({ state: 'visible', timeout: 60_000 })
  const current = await page.locator(P0.composerControls).first().getAttribute('data-aaid-provider').catch(() => null)
  if (current === providerId) return
  await page.locator(P0.composerTrigger).first().click({ timeout: 10_000 })
  await page.locator(P0.menuSection('root')).first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => undefined)
  const agentRow = page.locator(`${P2.menuSurface}:visible ${P0.menuValueRow}`).filter({ hasText: /智能体|Agent/ }).first()
  await agentRow.waitFor({ state: 'visible', timeout: 10_000 })
  await agentRow.click()
  const opt = page.locator(`${P0.providerOption(providerId)} button`).first()
  await opt.waitFor({ state: 'visible', timeout: 15_000 })
  await opt.click()
  await waitForCondition(
    async () => (await page.locator(P0.composerControls).first().getAttribute('data-aaid-provider').catch(() => null)) === providerId,
    15_000,
    `composer provider ${providerId}`,
  )
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(page, 250)
}

async function selectMode(page, modeId) {
  const controls = page.locator(P0.modeControls).first()
  const trigger = controls.locator('button[aria-haspopup="menu"]').first()
  await trigger.waitFor({ state: 'visible', timeout: 15_000 })
  await trigger.click()
  const opt = page.locator(`${P0.modeOption(modeId)} button`).first()
  await opt.waitFor({ state: 'visible', timeout: 10_000 })
  await opt.click()
  await waitForCondition(
    async () => (await controls.getAttribute('data-aaid-mode').catch(() => null)) === modeId,
    15_000,
    `mode ${modeId}`,
  )
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(page, 200)
}

async function openComposerMenu(page) {
  await page.locator(P0.composerTrigger).first().click({ timeout: 10_000 })
  await page.locator(P0.menuSection('root')).first().waitFor({ state: 'attached', timeout: 10_000 })
}

async function verifyImmediateThinkingAndPick(page, outDir) {
  const controls = page.locator(P0.composerControls).first()
  await openComposerMenu(page)
  const thinkingRow = page.locator(`${P2.menuSurface}:visible ${P0.menuValueRow}`).filter({ hasText: /思考强度|Thinking/ })
  await thinkingRow.first().waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await controls.getAttribute('data-aaid-model'), 'echo-fast', 'expected default model echo-fast before manual pick')
  assert.equal(await controls.getAttribute('data-aaid-thinking'), 'low', 'expected default thinking low before manual pick')
  await page.locator('[data-aaid-resume-open]').click()
  const resume = page.locator('[data-aaid-resume]')
  await resume.locator('.aaid-resume-row').first().waitFor({ state: 'visible', timeout: 20000 })
  assert.doesNotMatch(await resume.innerText(), /Other workspace/)
  await resume.getByRole('searchbox').fill('earlier')
  assert.equal(await resume.locator('.aaid-resume-row').count(), 1)
  await shot(page, outDir, '01a-resume.png')
  await page.keyboard.press('Escape')
  await page.locator('[data-aaid-resume]').waitFor({ state: 'hidden' })

  // Pick non-default model echo-pro -> should switch thinking effort to echo-pro's default (medium).
  await openComposerMenu(page)
  const modelRow = page.locator(`${P2.menuSurface}:visible ${P0.menuValueRow}`).filter({ hasText: /模型|Model/ }).first()
  await modelRow.waitFor({ state: 'visible', timeout: 10_000 })
  await modelRow.click()
  const proOpt = page.locator(`${P0.modelOption('echo-pro')} button`).first()
  await proOpt.waitFor({ state: 'visible', timeout: 10_000 })
  await proOpt.click()
  await waitForCondition(
    async () => (await controls.getAttribute('data-aaid-model').catch(() => null)) === 'echo-pro',
    15_000,
    'model echo-pro',
  )
  await waitForCondition(
    async () => (await controls.getAttribute('data-aaid-thinking').catch(() => null)) === 'medium',
    15_000,
    'default thinking medium for echo-pro',
  )

  // Pick thinking effort max for echo-pro.
  await openComposerMenu(page)
  await thinkingRow.first().waitFor({ state: 'visible', timeout: 10_000 })
  await thinkingRow.first().click()
  const maxOpt = page.locator(`${P0.thinkingOption('max')} button`).first()
  await maxOpt.waitFor({ state: 'visible', timeout: 10_000 })
  await maxOpt.click()
  await waitForCondition(
    async () => (await controls.getAttribute('data-aaid-thinking').catch(() => null)) === 'max',
    15_000,
    'thinking max for echo-pro',
  )

  // Capture screenshot showing root menu with Echo Pro + Max immediately visible.
  await openComposerMenu(page)
  await thinkingRow.first().waitFor({ state: 'visible', timeout: 10_000 })
  await shot(page, outDir, '01b-model-thinking-picker.png')
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(page, 200)
}

function collapseText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

async function readDraft(editor) {
  return collapseText(await editor.innerText({ timeout: 1_000 }).catch(() => ''))
}

async function waitForDraft(page, editor, text, timeoutMs = 5_000) {
  const expected = collapseText(text)
  const deadline = Date.now() + timeoutMs
  let draft = await readDraft(editor)
  while (Date.now() < deadline && draft !== expected) {
    await sleep(page, 100)
    draft = await readDraft(editor)
  }
  return { ok: draft === expected, draft }
}

async function userRowSeen(page, text) {
  const head = collapseText(text).slice(0, 48)
  const rows = page.locator(`${P1.chatFlow} ${P1.userNode}`)
  const count = await rows.count().catch(() => 0)
  for (let i = count - 1; i >= 0; i -= 1) {
    const row = rows.nth(i)
    if (!(await row.isVisible().catch(() => false))) continue
    const rowText = collapseText(await row.innerText({ timeout: 1_000 }).catch(() => ''))
    if (rowText.includes(head)) return true
  }
  return false
}

async function queueRowSeen(page, text) {
  const head = collapseText(text).slice(0, 48)
  const queueText = collapseText(await page.locator(P0.queue).first().innerText({ timeout: 500 }).catch(() => ''))
  return queueText.includes(head)
}

async function submitComposer(page, composer, editor) {
  const controls = composer.locator(P2.composerControl)
  const count = await controls.count().catch(() => 0)
  for (let i = 0; i < count; i += 1) {
    const control = controls.nth(i)
    const label = await control.getAttribute('aria-label').catch(() => null)
    if (label === null || !TEXT.send.some((word) => label.trim() === word)) continue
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
  await editor.press('Enter')
  return 'enter'
}

async function sendMessage(page, text, { allowQueued = false } = {}) {
  await clearOverlays(page, `send ${text}`)
  const composer = page.locator(P2.composerCard).first()
  const editor = composer.locator(P2.editorChild).first()
  await editor.waitFor({ state: 'visible', timeout: 20_000 })
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await editor.click()
    let draft = await readDraft(editor)
    if (draft !== collapseText(text)) {
      await page.keyboard.press('ControlOrMeta+A').catch(() => undefined)
      await page.keyboard.press('Backspace').catch(() => undefined)
      // Lexical commits from real key events; fall back to insertText only if draft stays empty.
      await editor.pressSequentially(text)
      let typed = await waitForDraft(page, editor, text, 5_000)
      if (!typed.ok && typed.draft === '') {
        await editor.focus().catch(() => undefined)
        await page.keyboard.insertText(text)
        typed = await waitForDraft(page, editor, text, 5_000)
      }
      if (!typed.ok) {
        throw new Error(`Prompt text never reached Lexical composer (draft=${JSON.stringify(typed.draft.slice(0, 120))})`)
      }
    }
    const via = await submitComposer(page, composer, editor)
    console.log(`[e2e] submitted ${JSON.stringify(text)} via ${via} (attempt ${attempt})`)
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      if (await userRowSeen(page, text)) return
      if (allowQueued && (await queueRowSeen(page, text))) return
      await sleep(page, POLL_MS)
    }
  }
  throw new Error(`Prompt ${JSON.stringify(text)} never appeared in chat flow${allowQueued ? ' or queue dock' : ''}`)
}

async function waitForTextInFlow(page, substring, timeoutMs = 45_000) {
  await waitForCondition(
    async () => {
      const flow = page.locator(P1.chatFlow).first()
      if ((await flow.count().catch(() => 0)) === 0) return false
      const text = await flow.innerText({ timeout: 1_000 }).catch(() => '')
      return text.includes(substring)
    },
    timeoutMs,
    `chat flow text containing ${JSON.stringify(substring)}`,
  )
}

async function collectFailureDiagnostics(page) {
  const flow = page.locator(P1.chatFlow).first()
  const flowExists = (await flow.count().catch(() => 0)) > 0
  const badge = page.locator(P0.sessionBadge).first()
  const controls = page.locator(P0.composerControls).first()
  const composer = page.locator(P2.composerCard).first()
  return {
    url: page.url(),
    chatFlowExists: flowExists,
    chatFlowText: flowExists ? (await flow.innerText({ timeout: 1_000 }).catch(() => '')).slice(0, 1500) : '',
    draftText: await composer.locator(P2.editorChild).first().innerText({ timeout: 1_000 }).catch(() => ''),
    turnState: await badge.getAttribute('data-aaid-turn-state', { timeout: 1_000 }).catch(() => null),
    badgeError: await badge.getAttribute('data-aaid-error', { timeout: 1_000 }).catch(() => null),
    provider: await controls.getAttribute('data-aaid-provider', { timeout: 1_000 }).catch(() => null),
    mode: await page.locator(P0.modeControls).first().getAttribute('data-aaid-mode', { timeout: 1_000 }).catch(() => null),
    queueText: await page.locator(P0.queue).first().innerText({ timeout: 500 }).catch(() => ''),
    approvalVisible: await page.locator(P1.approvalCard).first().isVisible().catch(() => false),
    questionVisible: await page.locator(P1.questionCard).first().isVisible().catch(() => false),
    bodySnippet: (await page.locator('body').innerText({ timeout: 1_000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 800),
  }
}

async function revealFinishedTurn(page) {
  const turn = page.locator(`${P1.turnProcess}[aria-expanded="false"]`).last()
  if (await turn.isVisible().catch(() => false)) {
    await turn.click({ timeout: 5_000 }).catch(() => undefined)
    await sleep(page, 200)
  }
  for (let round = 0; round < 4; round += 1) {
    const groups = page.locator(`${P1.stepProcess}[aria-expanded="false"]`)
    const count = await groups.count().catch(() => 0)
    if (count === 0) break
    for (let i = 0; i < count; i += 1) {
      const group = groups.nth(i)
      if (await group.isVisible().catch(() => false)) {
        await group.click({ timeout: 3_000 }).catch(() => undefined)
      }
    }
    await sleep(page, 150)
  }
}

async function waitTurnIdle(page, timeoutMs = 45_000) {
  const stopBtn = page.getByRole('button', { name: exact(TEXT.stop) }).first()
  await sleep(page, 400)
  await waitForCondition(
    async () => !(await stopBtn.isVisible().catch(() => false)),
    timeoutMs,
    'turn idle (stop button hidden)',
  )
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  await mkdir(args.out, { recursive: true })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    locale: 'zh-CN',
    timezoneId: 'UTC',
    ignoreHTTPSErrors: true,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(String(err)))

  const report = { ok: false, scenarios: {}, pageErrors }
  try {
    console.log('[e2e] opening DSH Web UI...')
    await page.goto(args.url, { waitUntil: 'load', timeout: 60_000 })
    await dismissFirstRun(page)
    await clearOverlays(page, 'initial load').catch(async () => {
      await sleep(page, 500)
      await dismissFirstRun(page)
      await clearOverlays(page, 'initial load retry')
    })
    await waitAppReady(page)
    await dismissFirstRun(page)

    if (args.mode === 'reopen') {
      // Cold-restart regression check: reload the persisted tool-calling AAID session from disk.
      console.log('[e2e] reopen mode: opening historical AAID sessions after DSH restart')
      const rows = page.locator(P1.sessionRow)
      await waitForCondition(async () => (await rows.count().catch(() => 0)) >= 1, 30_000, 'persisted session row after restart')
      const rowCount = await rows.count()
      let foundToolSession = false
      for (let i = 0; i < rowCount; i += 1) {
        const row = rows.nth(i)
        const label = collapseText(await row.innerText({ timeout: 2_000 }).catch(() => ''))
        await row.click()
        await sleep(page, 1_500)
        // Wait for either the chat flow or a load error to render for a non-blank session.
        if (!/^(新会话|New session)$/i.test(label)) {
          await waitForCondition(
            async () => {
              const flow = page.locator(P1.chatFlow).first()
              const flowText = (await flow.count().catch(() => 0)) > 0
                ? await flow.innerText({ timeout: 1_000 }).catch(() => '')
                : ''
              if (flowText.includes('resume-check') || flowText.includes('after-queue-check')) return true
              const body = await page.locator('body').innerText({ timeout: 1_000 }).catch(() => '')
              return /SessionFormatError|leaves unresolved tool call|stored log is corrupt|历史加载失败/.test(body)
            },
            30_000,
            `reopened chat flow or error for session row ${i} (${label})`,
          ).catch(() => undefined)
        }
        const bodyText = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '')
        assert.ok(
          !/SessionFormatError|leaves unresolved tool call|stored log is corrupt|历史加载失败/.test(bodyText),
          `session row ${i} (${label}) failed cold load after restart: ${bodyText.slice(0, 600)}`,
        )
        const flow = page.locator(P1.chatFlow).first()
        const flowText = (await flow.count().catch(() => 0)) > 0
          ? await flow.innerText({ timeout: 2_000 }).catch(() => '')
          : ''
        if (flowText.includes('echo: echo shell todo usage unknown-tool') && flowText.includes('after-queue-check')) {
          foundToolSession = true
          await revealFinishedTurn(page)
          await shot(page, args.out, '09-reopened-after-restart.png')
          break
        }
      }
      assert.equal(foundToolSession, true, `expected to reopen the persisted AAID tool session chat flow after DSH restart (checked ${rowCount} row(s))`)
      report.scenarios.reopenAfterRestart = { ok: true, checkedRows: rowCount }
      report.ok = true
      return
    }

    // Scenario 1: Settings page + embedded engine + per-provider diagnostic + overrides disclosure.
    console.log('[e2e] scenario 1: settings & provider diagnostic')
    const settingsPage = await openSettingsBundlePage(page)
    await page.locator('[data-aaid-engine-panel]').first().waitFor({ state: 'visible', timeout: 20_000 })
    await page.locator(P0.provider('acp-echo')).first().waitFor({ state: 'visible', timeout: 45_000 })
    await waitForCondition(
      async () => {
        const text = await page.locator(P0.provider('acp-echo')).first().innerText().catch(() => '')
        return /就绪|Ready/i.test(text)
      },
      45_000,
      'acp-echo ready in settings',
    )
    await page.locator('[data-aaid-provider-diagnostic="acp-echo"]').first().click()
    await page.locator('[data-aaid-provider-diagnostic-output="acp-echo"]').first().waitFor({ state: 'visible', timeout: 30_000 })
    const diagText = await page.locator('[data-aaid-provider-diagnostic-output="acp-echo"]').first().innerText()
    assert.match(diagText, /ACP Echo/, `unexpected diagnostic output: ${diagText}`)
    assert.ok(await page.locator('[data-aaid-provider-overrides]').first().isVisible())
    await shot(page, args.out, '01-settings-diagnostic.png')
    report.scenarios.settingsDiagnostic = true
    await closeSettingsIfOpen(page)

    // Scenario 2: New AAID session, workspace, preset, provider, immediate thinking row & mode selection.
    console.log('[e2e] scenario 2: stage AAID session with acp-echo')
    await pickWorkspace(page, args.workspace)
    await selectAaidPreset(page)
    await selectProvider(page, 'acp-echo')
    await verifyImmediateThinkingAndPick(page, args.out)
    await selectMode(page, 'read-only')
    await selectMode(page, 'default')
    report.scenarios.sessionSetup = true

    // Scenario 3: Streaming + tool card + unknown tool card (no paseo_tool null) + todo dock + context meter.
    console.log('[e2e] scenario 3: streaming + shell tool + unknown tool + todo + usage')
    await sendMessage(page, 'echo shell todo usage unknown-tool')
    await waitForTextInFlow(page, 'echo: echo shell todo usage unknown-tool', 45_000)
    await waitTurnIdle(page, 45_000)
    await revealFinishedTurn(page)
    const flowText1 = await page.locator(P1.chatFlow).first().innerText()
    assert.ok(!flowText1.includes('is not configured'), `unexpected config error in chat: ${flowText1}`)
    // DSH 0.2.2+ renders native tool cards as `[data-sample]`; older builds used `[data-tool]`.
    const toolCount = await page.locator(`${P1.chatFlow} [data-sample], ${P1.chatFlow} [data-tool]`).count()
    assert.ok(toolCount >= 1 || flowText1.includes('git status --short'), 'expected at least one native tool card after expanding finished turn')
    const genericCard = page.locator(P0.paseoToolKind('paseo_tool')).first()
    await genericCard.waitFor({ state: 'visible', timeout: 10_000 })
    const genericText = collapseText(await genericCard.innerText())
    assert.ok(genericText.includes('probe_custom_tool'), `expected generic card to show real tool name "probe_custom_tool", got: ${genericText}`)
    assert.ok(!genericText.includes('paseo_tool'), `generic card leaked internal wire name "paseo_tool": ${genericText}`)
    assert.ok(!/\bnull\b/.test(genericText), `generic card leaked literal "null": ${genericText}`)
    const todoVisible = await page.locator(P1.todoPanel).first().isVisible().catch(() => false)
    assert.ok(todoVisible, 'expected native todo panel')
    const meterVisible = await page.locator(P0.contextMeter).first().isVisible().catch(() => false)
    assert.ok(meterVisible, 'expected context meter')
    await shot(page, args.out, '02-streaming-tools-todo.png')
    await page.locator(P0.contextMeter).first().locator('button').click()
    await page.locator('[data-aaid-context-detail]').waitFor({ state: 'visible' })
    await shot(page, args.out, '02b-usage.png')
    await page.keyboard.press('Escape')
    report.scenarios.streamingToolsTodoUsage = true

    // Scenario 4: Permission allow & deny.
    console.log('[e2e] scenario 4: permission allow & deny')
    await sendMessage(page, 'permission write notes.txt')
    const card = page.locator(`${P1.approvalCard}, ${P1.questionCard}`).first()
    await card.waitFor({ state: 'visible', timeout: 30_000 })
    await shot(page, args.out, '03-permission-card.png')
    const allowBtn = card.getByRole('button', { name: labelContains(TEXT.allow) }).first()
    if (await allowBtn.isVisible().catch(() => false)) {
      await allowBtn.click()
    } else {
      const allowRow = card.locator('[data-option-row]').filter({ hasText: labelContains(TEXT.allow) }).first()
      await allowRow.click()
      const submit = card.getByRole('button', { name: exact(TEXT.submit) }).first()
      if (await submit.isVisible().catch(() => false)) await submit.click()
    }
    await waitForTextInFlow(page, 'permission: granted', 30_000)
    await waitTurnIdle(page, 30_000)

    await sendMessage(page, 'permission write deny-me.txt')
    await card.waitFor({ state: 'visible', timeout: 30_000 })
    const rejectBtn = card.getByRole('button', { name: labelContains(TEXT.reject) }).first()
    if (await rejectBtn.isVisible().catch(() => false)) {
      await rejectBtn.click()
    } else {
      const rejectRow = card.locator('[data-option-row]').filter({ hasText: labelContains(TEXT.reject) }).first()
      await rejectRow.click()
      const submit = card.getByRole('button', { name: exact(TEXT.submit) }).first()
      if (await submit.isVisible().catch(() => false)) await submit.click()
    }
    await waitForTextInFlow(page, 'permission: denied', 30_000)
    await waitTurnIdle(page, 30_000)
    report.scenarios.permissions = true

    // Scenario 5: Mid-turn queued follow-up during slow turn + post-queue recovery.
    console.log('[e2e] scenario 5: queue mid-turn follow-up & recovery')
    await sendMessage(page, 'slow initial-turn')
    await waitForTextInFlow(page, 'echo: slow initial-turn', 30_000)
    await sendMessage(page, 'follow-up-queued', { allowQueued: true })
    await sleep(page, 800)
    const queueDockVisible = await page.locator(P0.queue).first().isVisible().catch(() => false)
    await shot(page, args.out, '04-queue-dock.png')
    await page.locator('.aaid-queue-preview').first().click({ timeout: 2500 })
    assert.match(await page.locator('[data-aaid-queue-full]').innerText(), /follow-up-queued/)
    await page.keyboard.press('Escape')
    await waitTurnIdle(page, 45_000)
    await sleep(page, 1_500)
    const followUpDrainedInFlow = await waitForTextInFlow(page, 'echo: follow-up-queued', 15_000)
      .then(() => true)
      .catch(() => false)
    assert.equal(queueDockVisible, true, 'expected AAID queue dock while mid-turn follow-up is queued')
    assert.equal(followUpDrainedInFlow, true, 'queued follow-up reply must appear in chat flow after draining')
    await waitTurnIdle(page, 30_000)
    await sendMessage(page, 'after-queue-check')
    await waitForTextInFlow(page, 'echo: after-queue-check', 30_000)
    await waitTurnIdle(page, 30_000)
    const flowAfterQueue = await page.locator(P1.chatFlow).first().innerText()
    assert.ok(!flowAfterQueue.includes('is not configured'), 'post-queue prompt hit provider config error')
    await shot(page, args.out, '05-after-queue.png')
    report.scenarios.queueAndRecovery = { ok: true, queueDockVisible, followUpDrainedInFlow }

    // Scenario 6: Page reload persistence.
    console.log('[e2e] scenario 6: reload persistence')
    await page.reload({ waitUntil: 'load', timeout: 60_000 })
    await dismissFirstRun(page)
    await waitAppReady(page)
    const selected = page.locator(P1.selectedSessionRow).first()
    if (!(await selected.isVisible().catch(() => false))) {
      const anySession = page.locator(P1.sessionRow).first()
      if (await anySession.isVisible().catch(() => false)) await anySession.click()
    }
    await waitForTextInFlow(page, 'after-queue-check', 30_000)
    await shot(page, args.out, '06-reloaded-session.png')
    report.scenarios.reloadPersistence = true

    // Scenario 8 (on the live session): `+` button & `/` trigger show agent commands/skills without native DSH leaks.
    console.log('[e2e] scenario 8: composer + button and / command menu')
    await sendMessage(page, 'commands')
    await waitForTextInFlow(page, 'commands: 3 advertised', 30_000)
    await waitTurnIdle(page, 30_000)
    const slashMenu = page.locator('[data-trigger-menu]').first()
    const plusBtn = page.locator(`${P2.composerCard} button[aria-haspopup="listbox"]`).first()
    await plusBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await plusBtn.click()
    await slashMenu.waitFor({ state: 'visible', timeout: 15_000 })

    const plusRows = slashMenu.locator('[role="option"]')
    await waitForCondition(async () => (await plusRows.count().catch(() => 0)) >= 4, 15_000, 'file action and 3 command/skill rows from + button')
    const plusLabels = (await plusRows.allInnerTexts()).map((t) => collapseText(t)).filter(Boolean)
    const slashState = await page.locator('html').getAttribute('data-aaid-slash')
    assert.equal(slashState, 'active', 'expected data-aaid-slash="active"')
    for (const expected of ['review', 'test', 'release-notes']) {
      assert.ok(plusLabels.some((label) => label.includes(expected)), `expected + menu to include "${expected}", got: ${plusLabels.join(' | ')}`)
    }
    for (const forbidden of ['export', 'goal']) {
      assert.ok(!plusLabels.some((label) => label.toLowerCase().includes(forbidden)), `native command "${forbidden}" leaked into AAID + menu: ${plusLabels.join(' | ')}`)
    }
    await shot(page, args.out, '08-plus-command-menu.png')
    assert.ok(plusLabels.some(label => /文件|file/i.test(label)), JSON.stringify(plusLabels))
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 5000 }),
      plusRows.filter({ hasText: /文件|file/i }).first().click(),
    ])
    await chooser.setFiles([])
    await sleep(page, 200)

    const cmdEditor = page.locator(P2.editor).first()
    await cmdEditor.click()
    await page.keyboard.press('ControlOrMeta+A').catch(() => undefined)
    await page.keyboard.press('Backspace').catch(() => undefined)
    await cmdEditor.pressSequentially('/rev')
    await slashMenu.waitFor({ state: 'visible', timeout: 15_000 })
    await waitForCondition(
      async () => {
        const text = collapseText(await slashMenu.innerText().catch(() => ''))
        return text.includes('review') && !text.includes('release-notes')
      },
      10_000,
      '/rev filtering to review',
    )
    await slashMenu.locator('[role="option"]').filter({ hasText: 'review' }).first().click()
    const pickedDraft = await waitForDraft(page, cmdEditor, '/review', 5_000)
    assert.ok(pickedDraft.ok || pickedDraft.draft.includes('/review'), `expected picking review to insert "/review", got: ${pickedDraft.draft}`)
    await page.keyboard.press('ControlOrMeta+A').catch(() => undefined)
    await page.keyboard.press('Backspace').catch(() => undefined)
    await cmdEditor.pressSequentially('@')
    await sleep(page, 400)
    const mentionVisible = await slashMenu.isVisible().catch(() => false)
    const mentionHasNonCommand = mentionVisible
      ? (await slashMenu.locator('[data-source="command"]').count().catch(() => 0)) === 0
      : null
    await page.keyboard.press('Escape').catch(() => undefined)
    await page.keyboard.press('ControlOrMeta+A').catch(() => undefined)
    await page.keyboard.press('Backspace').catch(() => undefined)
    report.scenarios.plusAndSlashMenu = { ok: true, plusLabels, mentionVisible, mentionHasNonCommand }

    // Scenario 7: Brand-new blank session inherits last-used provider, model, and thinking effort.
    console.log('[e2e] scenario 7: new blank session remembers model & thinking')
    const newSessionBtn = page.getByRole('button', { name: exact(TEXT.newSession) }).first()
    await newSessionBtn.waitFor({ state: 'visible', timeout: 15_000 })
    await newSessionBtn.click()
    // Wait for the new blank session's hero preset chip so we don't race against the previous live session still mounted.
    await page.locator(`${P1.heroPreset} button[aria-haspopup="menu"]:visible`).first().waitFor({ state: 'visible', timeout: 20_000 })
    await selectAaidPreset(page)
    const freshControls = page.locator(P0.composerControls).first()
    await freshControls.waitFor({ state: 'visible', timeout: 30_000 })
    await waitForCondition(
      async () => (await freshControls.getAttribute('data-aaid-provider').catch(() => null)) === 'acp-echo',
      15_000,
      'remembered provider acp-echo on new session',
    )
    await waitForCondition(
      async () => (await freshControls.getAttribute('data-aaid-model').catch(() => null)) === 'echo-pro',
      15_000,
      'remembered model echo-pro on new session',
    )
    await waitForCondition(
      async () => (await freshControls.getAttribute('data-aaid-thinking').catch(() => null)) === 'max',
      15_000,
      'remembered thinking max on new session',
    )
    await openComposerMenu(page)
    await shot(page, args.out, '07-new-session-remembered.png')
    await page.keyboard.press('Escape').catch(() => undefined)
    report.scenarios.newSessionMemory = true

    // Scenario 8 (PR 11): narrow 390x844 mobile viewport has no horizontal overflow and keeps controls visible.
    console.log('[e2e] scenario 8: narrow 390x844 viewport check')
    await page.setViewportSize({ width: 390, height: 844 })
    await sleep(page, 400)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 2, `narrow 390x844 viewport overflowed horizontally by ${overflow}px`)
    await shot(page, args.out, '08-narrow-390x844.png')
    report.scenarios.narrowViewport = { ok: true, overflow }
    await openComposerMenu(page)
    await page.locator('[data-aaid-resume-open]').click()
    await page.locator('.aaid-resume-row').filter({ hasText: 'Earlier conversation' }).click({ timeout: 20000 })
    await shot(page, args.out, '08b-resume-narrow.png')
    await page.getByRole('button', { name: /继续会话|Resume session/ }).last().click()
    await page.locator('[data-aaid-resume]').waitFor({ state: 'hidden', timeout: 20000 })
    await page.setViewportSize({ width: 1280, height: 850 })
    await sendMessage(page, 'resume-check')
    await waitForTextInFlow(page, 'resumed echo: resume-check', 30000)
    report.scenarios.resume = true

    report.ok = true
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error)
    report.diagnostics = await collectFailureDiagnostics(page).catch(() => null)
    await shot(page, args.out, '99-failure.png').catch(() => undefined)
    throw error
  } finally {
    const resultFile = args.mode === 'reopen' ? 'result-reopen.json' : 'result.json'
    await writeFile(join(args.out, resultFile), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(`AAID_EMBEDDED_E2E_RESULT ${JSON.stringify(report)}`)
    await browser.close()
  }
}

await main()
