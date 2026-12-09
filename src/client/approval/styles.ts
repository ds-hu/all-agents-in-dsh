/**
 * Stylesheet of the pending-interaction seat.
 *
 * The card's chrome is the shipped component's own CSS module, so nothing here
 * touches the frame, the risk strip, the action row or the warning popover. What
 * this sheet draws is the *body*: it lives inside the card's detail seat, whose
 * wrapper is the card's monospace `.command` line, so every rule below first
 * undoes that inherited type and alignment before adding its own.
 *
 * Native fidelity rules (same as `client/styles.ts`): every colour, radius and
 * type size comes from a `--dsw-*` / `--dsh-*` token so light/dark and the
 * font-size preference follow the page, and rows stay borderless — the card owns
 * the only box.
 *
 * The sheet is injected under this bundle's style scope with the area id
 * `approval`, so a reload replaces it instead of appending a second copy.
 *
 * @module all-agents-in-dsh/client/approval/styles
 */

import { injectAreaStyles } from '../styles.js'

/** The area id this sheet is injected under. */
const AREA = 'approval'

/** Rules for the body the reused approval card carries. */
export const APPROVAL_CSS = `
/* ------------------------------------------------------------------- body */

.aaid-approval-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-family: var(--dsw-font-family);
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  text-align: start;
  word-break: normal;
  overflow-wrap: anywhere;
}

.aaid-approval-detail {
  margin: 0;
  font-family: var(--ds-font-family-code);
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary);
  white-space: pre-wrap;
  word-break: break-word;
}

.aaid-approval-copy {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}

.aaid-approval-plan {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

/* -------------------------------------------------------------- questions */

.aaid-approval-questions {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.aaid-approval-question {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.aaid-approval-question + .aaid-approval-question {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  padding-top: 12px;
}

.aaid-approval-question-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
}

.aaid-approval-question-tag {
  padding: 0 6px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: 400;
}

.aaid-approval-question-note {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: 400;
}

/* ---------------------------------------------------------------- options */

.aaid-approval-options {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aaid-approval-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-height: 24px;
  padding: 3px 0;
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.aaid-approval-option:hover {
  color: var(--dsw-alias-label-primary);
}

.aaid-approval-option[data-selected='true'] {
  color: var(--dsw-alias-label-primary);
}

.aaid-approval-option input {
  flex: none;
  margin: 3px 0 0;
  accent-color: var(--dsw-alias-state-business-primary);
}

.aaid-approval-option:focus-within {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

.aaid-approval-option-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.aaid-approval-option-label {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
  line-height: 20px;
}

.aaid-approval-option-desc {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.aaid-approval-danger {
  padding: 0 6px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-state-error-tertiary, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  font-weight: 400;
}

.aaid-approval-other {
  margin-top: 2px;
}

/* --------------------------------------------------- actions outside the card */

.aaid-approval-extra {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.aaid-approval-action {
  min-height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  cursor: pointer;
}

.aaid-approval-action:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.aaid-approval-action:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

/* -------------------------------------------------------------- feedback */

.aaid-approval-feedback {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.aaid-approval-error {
  color: var(--dsw-alias-state-error-primary);
}

/* -------------------------------------------------------- degraded card
 *
 * Only rendered when \`conversation.approval.card\` is not in the composition
 * (the shipped approval plugin absent). It reuses the card's own tokens so the
 * degraded decision still reads as a native surface rather than a debug frame.
 */

.aaid-approval-shell {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 8px calc(var(--dsh-composer-side-clearance) + 16px) 12px;
}

.aaid-approval-card {
  overflow: hidden;
  box-sizing: border-box;
  width: 100%;
  max-width: var(--dsh-chat-content-width);
  border: 1px solid var(--dsw-alias-state-warn-secondary);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-specific-input-major);
  box-shadow: var(--dsw-shadow-lv2);
}

.aaid-approval-strip {
  padding: 10px 16px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-primary);
  font-size: 13px;
  line-height: 18px;
}

.aaid-approval-card-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px 0;
}

.aaid-approval-title {
  color: var(--dsw-alias-label-primary);
  font-size: 15px;
  font-weight: 500;
  line-height: 24px;
}

.aaid-approval-card-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  padding: 14px 16px;
}

.aaid-approval-button {
  min-height: 28px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.aaid-approval-button:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.aaid-approval-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

.aaid-approval-button-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-on-color);
}
`

/**
 * Inject the seat's stylesheet once per page.
 *
 * Called from the registration effect so a plugin reload rewrites the same
 * `<style>` element instead of appending another one.
 */
export function injectApprovalStyles(): void {
  injectAreaStyles(AREA, APPROVAL_CSS)
}
