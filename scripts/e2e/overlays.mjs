/**
 * Blocking-overlay detection and dismissal for the acceptance driver.
 *
 * WHY THIS MODULE: a modal that opens over the app does not fail the driver with
 * a useful error — it makes every subsequent Playwright click burn the full
 * actionability timeout on `subtree intercepts pointer events` and then reports a
 * selector problem that is not a selector problem. The first real acceptance run
 * failed 19 of 23 capabilities exactly this way: DSH's first-run
 * "get started" dialog was open above the window.
 *
 * Concrete case from the first acceptance run (48103823163): the DSH first-run
 * "get started" step is rendered by `dsh-client-ui-settings-account`'s
 * `SignInDialog` as `primitives.Modal` with `{ headless: true }` — the portaled
 * tree is a fixed `div[role="presentation"]` with a mask and a card, there is no
 * `role="dialog"` node, and `#root` is not inert. Both signals a label-based
 * dismissal would use are therefore absent.
 *
 * The driver therefore probes *before* each interaction that starts a capability.
 * When nothing is open the probe is a single `evaluate` with no locator waits, so
 * the happy path stays cheap; when something is open the helper tries the three
 * escapes a user has (Escape, click the mask, click the close affordance) and
 * either clears it or reports it so the driver can fail fast with the dialog's
 * title instead of a 20-second click timeout.
 *
 * Deliberate non-goals:
 * - It does not click arbitrary primary buttons: a "Continue" might start a
 *   sign-in flow and a "Delete" might delete something. Only dismissal controls.
 * - It is not called mid-flow where a card is legitimately expected (the
 *   permission capability captures a pending decision card on purpose).
 * - It does not remove the overlay node from the DOM: the app must agree the modal
 *   is gone, otherwise the next click would be swallowed by an orphaned mask.
 *
 * @module all-agents-in-dsh/scripts/e2e/overlays
 */

/** How many dismissal attempts before reporting the overlay as blocking. */
const DEFAULT_ATTEMPTS = 3

/** Pause between an attempt and the re-probe; also lets CSS exit transitions run. */
const DEFAULT_INTERVAL_MS = 250

/** Close-affordance names a person would recognise as "dismiss without deciding". */
const CLOSE_NAME = /^(关闭|关闭窗口|关闭对话框|Close|Dismiss|×|✕|⨯)$/i

/**
 * @typedef {object} OverlayProbe
 * @property {'presentation'|'dialog'|'alertdialog'} role - the element that blocks.
 * @property {string} title - the dialog heading (trimmed, ≤120 chars), or ''.
 * @property {string} intercept - text of the element at the viewport centre, ≤160 chars.
 */

/**
 * Inspect the page for a modal overlay that would swallow the next click.
 *
 * DSH's first-run "get started" step is a **headless** `primitives.Modal`: there
 * is no `role="dialog"` wrapper and `#root` is not inert, so the only reliable
 * signals are (a) the pointer probe — what `elementFromPoint` resolves to at two
 * points the card does not cover, walked up to an ancestor whose role is
 * `presentation` and whose position is `fixed` — and (b) a fixed, viewport-sized
 * `[role="presentation"]` that contains a heading or at least two buttons.
 *
 * The centre is not enough: a centred card sits exactly there, so a click there
 * would hit the card (which may be a sign-in form we must not submit). The probe
 * therefore also samples 12%/12% from the top-left, which is mask for every
 * centred modal DSH renders.
 *
 * @param {import('playwright').Page} page - page to inspect.
 * @returns {Promise<OverlayProbe|null>} the blocking overlay, or null when clear.
 */
export async function probeBlockingOverlay(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const roleOf = element => element?.getAttribute?.('role') ?? ''
    const textOf = element => (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
    const isVisible = element => {
      const rect = element.getBoundingClientRect()
      if (rect.width < 4 || rect.height < 4) return false
      const style = window.getComputedStyle(element)
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0.05
    }
    const coversViewport = element => {
      const rect = element.getBoundingClientRect()
      return rect.width >= vw * 0.5 && rect.height >= vh * 0.5
    }
    const isFixedPresentation = element => roleOf(element) === 'presentation'
      && window.getComputedStyle(element).position === 'fixed'
    const headingOf = element => {
      for (const node of element.querySelectorAll('h1, h2, h3, [role="heading"]')) {
        const value = textOf(node)
        if (value.length > 0) return value.slice(0, 120)
      }
      const label = element.getAttribute?.('aria-label') ?? ''
      return label.trim().slice(0, 120)
    }
    const presentationCard = element => {
      // A presentation container is a modal shell only when it is a viewport-sized
      // fixed layer with a heading or at least two controls inside; decorative
      // wrappers use the same role without either.
      if (roleOf(element) !== 'presentation') return false
      if (!isVisible(element) || !coversViewport(element)) return false
      if (window.getComputedStyle(element).position !== 'fixed') return false
      const headings = element.querySelectorAll('h1, h2, h3, [role="heading"]').length
      const buttons = element.querySelectorAll('button').length
      return headings > 0 || buttons >= 2
    }
    const looksLikeOverlay = element => {
      const role = roleOf(element)
      if (role === 'dialog' || role === 'alertdialog') return isVisible(element)
      return presentationCard(element)
    }
    const report = (element, hit) => {
      const card = element.matches('[role="dialog"], [role="alertdialog"]')
        ? element
        : element.querySelector('[role="dialog"], [role="alertdialog"]')
          ?? element.closest('[role="dialog"], [role="alertdialog"]')
          ?? element
      return {
        role: roleOf(element) || 'presentation',
        title: headingOf(card),
        intercept: textOf(hit).slice(0, 160),
      }
    }

    // 1. Pointer probe at two points the card cannot cover.
    for (const [x, y] of [[vw / 2, vh / 2], [vw * 0.12, vh * 0.12]]) {
      const hit = document.elementFromPoint(x, y)
      let node = hit
      while (node !== null && node !== document.documentElement) {
        if (looksLikeOverlay(node)) return report(node, hit)
        node = node.parentElement
      }
    }
    // The two pointer samples are the whole test on purpose: a fixed presentation
    // layer with `pointer-events: none` (toast stacks) does not intercept clicks,
    // so it is not blocking and must not be dismissed.
    return null
  }).catch(() => null)
}

/**
 * Find a point on the mask that the card does not cover.
 *
 * The card is centred, so 10 px inside the container's top-left corner is mask for
 * every modal DSH renders. Clicking the centre would hit the card instead, which
 * for the sign-in dialog means focusing a form we must not submit.
 *
 * @param {import('playwright').Page} page - page to inspect.
 * @returns {Promise<{x:number,y:number}|null>} clickable mask point, or null.
 */
async function maskPoint(page) {
  return page.evaluate(() => {
    const isVisible = element => {
      const rect = element.getBoundingClientRect()
      if (rect.width < 4 || rect.height < 4) return false
      const style = window.getComputedStyle(element)
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0.05
    }
    const vw = window.innerWidth
    const vh = window.innerHeight
    for (const mask of document.querySelectorAll('[role="presentation"]')) {
      if (!isVisible(mask)) continue
      const rect = mask.getBoundingClientRect()
      if (rect.width < vw * 0.5 || rect.height < vh * 0.5) continue
      if (window.getComputedStyle(mask).position !== 'fixed') continue
      return {
        x: Math.min(Math.max(rect.left + 10, 1), vw - 2),
        y: Math.min(Math.max(rect.top + 10, 1), vh - 2),
      }
    }
    return null
  }).catch(() => null)
}

/**
 * Click the mask outside the card, when there is one.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<boolean>} whether a mask click was dispatched.
 */
async function clickMask(page) {
  const point = await maskPoint(page)
  if (point === null) return false
  await page.mouse.click(point.x, point.y).catch(() => undefined)
  return true
}

/**
 * Click a close affordance inside a visible dialog.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<boolean>} whether a close control was clicked.
 */
async function clickClose(page) {
  const dialogs = page.locator('[role="dialog"], [role="alertdialog"]')
  const count = await dialogs.count().catch(() => 0)
  for (let index = 0; index < count; index += 1) {
    const dialog = dialogs.nth(index)
    if (!(await dialog.isVisible().catch(() => false))) continue
    const close = dialog.getByRole('button', { name: CLOSE_NAME }).first()
    if (await close.isVisible().catch(() => false)) {
      // Short timeout: this is a best-effort attempt, not the driver's real click.
      await close.click({ timeout: 1_500 }).catch(() => undefined)
      return true
    }
  }
  return false
}

/**
 * Report the overlay that is still blocking the page, for a fail-fast message.
 *
 * @param {import('playwright').Page} page - page.
 * @returns {Promise<OverlayProbe|null>} the overlay, or null when clear.
 */
export async function describeBlockingOverlay(page) {
  return probeBlockingOverlay(page)
}

/**
 * Dismiss a blocking overlay, up to `attempts` times, re-probing after each try.
 *
 * The escape order follows what a person would try: Escape, then click the mask,
 * then find an explicit close control. The helper never clicks a primary action.
 *
 * @param {import('playwright').Page} page - page to clear.
 * @param {{attempts?:number, intervalMs?:number, onTitle?:(title:string)=>void}} [options] - tuning hooks.
 * @returns {Promise<{dismissed:boolean, titles:string[]}>} outcome and the headings closed.
 */
export async function dismissBlockingOverlays(page, options = {}) {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS)
  const intervalMs = Math.max(0, options.intervalMs ?? DEFAULT_INTERVAL_MS)
  const reported = new Set()
  const titles = []
  const remember = title => {
    const cleaned = (title ?? '').trim().slice(0, 120)
    if (cleaned.length === 0 || reported.has(cleaned)) return
    reported.add(cleaned)
    titles.push(cleaned)
    options.onTitle?.(cleaned)
  }

  let state = await probeBlockingOverlay(page)
  if (state === null) return { dismissed: true, titles }
  let previous = state

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt === 0) await page.keyboard.press('Escape').catch(() => undefined)
    else if (attempt === 1) await clickMask(page)
    else await clickClose(page)
    await page.waitForTimeout(intervalMs)
    state = await probeBlockingOverlay(page)
    if (state === null) {
      remember(previous.title)
      return { dismissed: true, titles }
    }
    // A different overlay surfaced (nested confirm, cookie banner, …): the first
    // one is closed, keep the next one for the remaining attempts.
    if (state.title !== previous.title || state.role !== previous.role) remember(previous.title)
    previous = state
  }
  return { dismissed: false, titles }
}
