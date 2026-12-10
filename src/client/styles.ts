/**
 * Styles for every surface this bundle draws.
 *
 * Why `styles.ts` instead of CSS modules: the client bundle is built by
 * `tsdown` into one CommonJS file and loaded by `__ModuleLoader__` — there is no
 * CSS pipeline for plugin bundles, so the stylesheet travels as a string and is
 * injected once into `<head>` at module evaluation.
 *
 * Native fidelity rules applied throughout:
 * * every colour, radius and type size comes from a `--dsw-*` / `--dsh-*` token,
 *   so light/dark and the font-size preference follow the page;
 * * chat-flow rows ride the content-type axis (`--dsh-content-font-size-secondary`
 *   plus `--dsh-content-font-delta`) exactly like the shipped tool rows;
 * * rows are borderless and inline — the chat surface owns card chrome;
 * * touch targets stay at least 24px tall on phones.
 *
 * @module all-agents-in-dsh/client/styles
 */

/** Marker attribute naming the sheet, so a reload never injects a second copy. */
const STYLE_MARKER = 'all-agents-in-dsh/client'

/** The stylesheet, injected once per page. */
export const CLIENT_CSS = `
/* ---------------------------------------------------------------- plan row */

.aaid-plan {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.aaid-plan-head {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.aaid-plan-lead {
  display: grid;
  flex: none;
  place-items: center;
  color: var(--dsw-alias-label-tertiary);
}

.aaid-plan-title {
  flex: none;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.aaid-plan-progress {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-plan-chevron {
  display: grid;
  flex: none;
  place-items: center;
  color: var(--dsw-alias-label-tertiary);
}

.aaid-plan-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  max-height: 180px;
  overflow-y: auto;
  list-style: none;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

.aaid-plan-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-secondary);
}

.aaid-plan-item[data-status='completed'] .aaid-plan-text {
  color: var(--dsw-alias-label-tertiary);
}

.aaid-plan-glyph {
  display: grid;
  flex: none;
  place-items: center;
  width: 16px;
  height: calc(20px + var(--dsh-content-font-delta, 0px));
}

.aaid-plan-text {
  min-width: 0;
  overflow-wrap: anywhere;
}

/* -------------------------------------------------------------- notice row */

.aaid-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-secondary);
}

.aaid-notice-glyph {
  display: grid;
  flex: none;
  place-items: center;
  width: 16px;
  height: calc(20px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-tertiary);
}

.aaid-notice[data-level='warning'] .aaid-notice-glyph {
  color: var(--dsw-alias-state-warn-label);
}

.aaid-notice[data-level='error'] .aaid-notice-glyph {
  color: var(--dsw-alias-state-error-primary);
}

.aaid-notice-message {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.aaid-notice[data-level='error'] .aaid-notice-message {
  color: var(--dsw-alias-state-error-primary);
}

.aaid-notice-kind {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
}

/* --------------------------------------------------------------- tool card */

/* Card root: the chat flow lays rows out, so this only stacks the summary row
   above its expanded body. */
.aaid-tool {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* Collapsed summary shares the shipped tool-row language: a 2px separator dot
   and one ellipsized line. */
.aaid-tool-sep {
  flex: none;
  width: 2px;
  height: 2px;
  margin: 0 8px;
  border-radius: 1px;
  background: var(--dsw-alias-label-caption);
}

.aaid-tool-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-tool-summary[data-tone='error'] {
  color: var(--dsw-alias-state-error-primary);
}

.aaid-tool-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 4px 0 6px 4px;
  min-width: 0;
}

/* Quiet one-line metadata above a card body (sub-agent identity, query, …). */
.aaid-tool-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: 20px;
  overflow-wrap: anywhere;
}

.aaid-tool-note code {
  font-family: var(--ds-font-family-code);
  font-size: inherit;
}

/* ------------------------------------------------------------ session badge */

.aaid-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  height: 24px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
}

@media (hover: hover) {
  .aaid-badge:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.aaid-badge-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aaid-badge-model {
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-caption);
  text-overflow: ellipsis;
}

.aaid-badge-cancel {
  display: grid;
  position: relative;
  flex: none;
  place-items: center;
  width: 18px;
  height: 18px;
  margin-inline-start: 2px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

/* Keep the visual button small inside the 24px chip while the touch target
   reaches the 28px minimum. */
.aaid-badge-cancel::after {
  position: absolute;
  inset: -5px;
  content: '';
}

.aaid-badge-cancel:hover {
  background: var(--dsw-alias-button-ghost-active-fill);
  color: var(--dsw-alias-label-primary);
}

.aaid-badge-cancel:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

.aaid-badge:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

@media (max-width: 560px) {
  .aaid-badge-model {
    display: none;
  }

  .aaid-badge {
    max-width: 150px;
  }
}

/* --------------------------------------------------------- sidebar row mark */

/* The seat is the row's 16px state cell, so the mark is sized like the dot it
   may replace instead of like a chip. */
.aaid-rowmark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
}

/* ------------------------------------------------------ header not-connected */

/* Compact chip for the Session header actions row: that row clips its entries,
   so the message stays a word and the tooltip carries the detail. */
.aaid-header-notice {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
}

.aaid-header-notice-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---------------------------------------------------------------- settings */

.aaid-settings {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.5;
}

.aaid-settings-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aaid-settings-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.aaid-settings-desc {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}

.aaid-settings-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.aaid-settings-sectionhead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.aaid-settings-label {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.aaid-settings-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.aaid-settings-statusline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}

.aaid-settings-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}

.aaid-settings-state[data-state='connected'] {
  color: var(--dsw-alias-state-success-primary);
}

.aaid-settings-state[data-state='error'] {
  color: var(--dsw-alias-state-error-primary);
}

.aaid-settings-urlrow {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.aaid-settings-urlrow > * {
  flex: 1 1 220px;
  min-width: 0;
}

.aaid-settings-urlrow > button {
  flex: 0 0 auto;
}

.aaid-settings-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.aaid-settings-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.aaid-settings-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.aaid-settings-agent {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-height: 44px;
  padding: 8px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
}

.aaid-settings-agent:first-child {
  border-top: 0;
}

.aaid-settings-agentbody {
  display: flex;
  flex: 1 1 220px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.aaid-settings-agentname {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
}

.aaid-settings-agentmeta {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.aaid-settings-agenterror {
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.aaid-settings-agentdocs {
  color: var(--dsw-alias-state-business-primary);
  font-size: 12px;
  text-decoration: none;
}

.aaid-settings-agentdocs:hover {
  text-decoration: underline;
}

.aaid-settings-toggle {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
}

.aaid-settings-switchrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 36px;
  padding: 4px 0;
}

.aaid-settings-switchtext {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.aaid-settings-empty {
  margin: 0;
  padding: 12px 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}

.aaid-settings-diagnostics {
  margin: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code);
  font-size: 12px;
  line-height: 1.6;
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

.aaid-settings-footer {
  margin: 0;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}
`

/**
 * Inject the stylesheet once.
 *
 * The marker attribute makes this safe across plugin reloads and across two
 * mounted surfaces asking for it: the second call is a no-op.
 *
 * @param doc - document to inject into (defaults to the page the bundle runs in).
 */
export function injectClientStyles(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
  if (doc === undefined) return
  const selector = `style[data-plugin-css="${STYLE_MARKER}"]`
  if (doc.head.querySelector(selector) !== null) return
  const style = doc.createElement('style')
  style.setAttribute('data-plugin-css', STYLE_MARKER)
  style.setAttribute('data-plugin', 'all-agents-in-dsh')
  style.textContent = CLIENT_CSS
  doc.head.append(style)
}

/**
 * Inject one area's own stylesheet under this plugin's style scope.
 *
 * The composer seats, the approval card and the queue dock are owned by separate
 * modules so their rules can be written next to their components instead of
 * appended to one ever-growing sheet. The marker is derived from the area id, so
 * a plugin reload replaces rather than duplicates, and `data-plugin` keeps every
 * sheet attributable to this bundle in the page.
 *
 * @param area - short area id (`seats`, `approval`, `turn`, …).
 * @param css - the stylesheet text.
 * @param doc - document to inject into (tests pass a stub).
 */
export function injectAreaStyles(area: string, css: string, doc: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
  if (doc === undefined) return
  const marker = `${STYLE_MARKER}/${area}`
  const selector = `style[data-plugin-css="${marker}"]`
  const existing = doc.head.querySelector(selector)
  if (existing !== null) {
    existing.textContent = css
    return
  }
  const style = doc.createElement('style')
  style.setAttribute('data-plugin-css', marker)
  style.setAttribute('data-plugin', 'all-agents-in-dsh')
  style.textContent = css
  doc.head.append(style)
}
