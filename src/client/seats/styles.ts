/**
 * Stylesheet of the composer seats.
 *
 * Plugin bundles have no CSS pipeline (a `.module.css` import would need a
 * bundler plugin the DSH client runtime does not run), so the sheet is a plain
 * string injected once into the page head, exactly like `client/styles.ts` does
 * for the rows and the settings page. `injectAreaStyles` keys it by area, so a
 * hot reload of this plugin replaces the sheet instead of stacking another copy.
 *
 * Native-fidelity rules applied throughout:
 * * every colour, radius and type size comes from a `--dsw-*` / `--dsh-*` token,
 *   so light/dark and the font-size preference follow the page;
 * * the chip copies the shipped model/permission chip's metrics (28px tall,
 *   13/20 label, 4px gap, 12px caption chevron, `radius-sm`), because it sits in
 *   the same row and a 1px drift is visible next to the send button;
 * * the model chip alone honours the composer's own display variables
 *   (`--dsh-composer-model-text-display`, `--dsh-composer-model-icon-display`):
 *   the row hides its label when it cannot fit, and the permission chip must not
 *   inherit that rule or it would vanish on narrow cards;
 * * the mode chip collapses to its glyph on a narrow card through the row's own
 *   size container, mirroring the shipped permission chip;
 * * two rules double their own class name (`.aaid-seat-menu-row.aaid-seat-menu-row`)
 *   because they must beat the design system's `.itemLabel`, whose specificity is
 *   equal and whose `nowrap`/`ellipsis` would crop a two-line row. Doubling is
 *   order-independent, so the outcome does not depend on which sheet loads last.
 *
 * @module all-agents-in-dsh/client/seats/styles
 */

import { injectAreaStyles } from '../styles.js'

/** Stylesheet of the composer seats. */
export const SEAT_CSS = `
/* ---- chip ----------------------------------------------------------------
   One trigger for all three seats: the shipped composer control height,
   radius, type and reset.

   The 13/20 pair is a literal, not the content-size token, and deliberately so:
   the chips this one sits beside (the shipped model and permission triggers)
   pin that exact pair, so a reader who raised the Settings font size would see
   this chip grow out of a row that did not. Menu rows below do ride the token,
   because the card is this area's own surface. */
.aaid-seat-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 240px;
  height: 28px;
  padding: 0 4px 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  font-family: inherit;
  cursor: pointer;
}

/* Width caps and weights are copied per seat from the chip each one replaces —
   they sit in the same row, so a 4px mismatch reads as a broken alignment. */
.aaid-seat-chip-model {
  max-width: 360px;
}

.aaid-seat-chip-mode {
  max-width: 220px;
  font-weight: 500;
}

/* The shipped permission chip draws its 16px glyphs one step smaller on the
   exposed trigger and keeps the full size in the menu rows. */
.aaid-seat-chip-mode .aaid-seat-chip-icon svg {
  width: 14px;
  height: 14px;
}

@media (hover: hover) {
  .aaid-seat-chip:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.aaid-seat-chip:focus-visible {
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}

.aaid-seat-chip:disabled {
  color: var(--dsw-alias-label-dimmed);
  cursor: default;
}

.aaid-seat-chip-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
}

.aaid-seat-chip-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Effective value beside the name (the thinking level, a feature's choice):
   shrinks first so the name keeps its pixels, and the chevron stays snug. */
.aaid-seat-chip-effort {
  flex-shrink: 1000;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-caption);
}

.aaid-seat-chip-chevron {
  display: inline-flex;
  flex: none;
  align-items: center;
  color: var(--dsw-alias-label-caption);
  transition: transform 120ms ease;
}

.aaid-seat-chip-chevron[data-open] {
  transform: rotate(180deg);
}

/* The model seat follows the composer row's own compact decision: the row
   measures demand and hides this chip's text, leaving the glyph. */
.aaid-seat-chip-model .aaid-seat-chip-icon {
  display: var(--dsh-composer-model-icon-display, none);
}

.aaid-seat-chip-model .aaid-seat-chip-label,
.aaid-seat-chip-model .aaid-seat-chip-effort {
  display: var(--dsh-composer-model-text-display, block);
}

/* The mode chip keeps its glyph and drops the label once the card is narrow,
   matching the shipped permission chip's own container rule (same 460px
   breakpoint, and only when there is a glyph left to read). The composer row
   declares an anonymous inline-size container, which any @container rule in any
   sheet can query. */
@container (max-width: 460px) {
  .aaid-seat-chip-mode:has(.aaid-seat-chip-icon) .aaid-seat-chip-label {
    display: none;
  }
}

/* ---- menu rows -----------------------------------------------------------
   The card, its elevation and its scrollbar are the design system's menu; only
   the row body is ours, so a two-line row (name + supporting sentence) reads
   like the shipped model list.

   .aaid-seat-menu is the one class without rules: the seats pass it to the
   primitive menu as the stable hook that identifies their popover (visual
   acceptance scopes its screenshots by it), which no token-driven declaration
   needs to say. */
.aaid-seat-menu-row.aaid-seat-menu-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  white-space: normal;
}

.aaid-seat-menu-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.aaid-seat-menu-heading {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  color: var(--dsh-text-secondary, currentColor);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(18px + var(--dsh-content-font-delta, 0px));
}

.aaid-seat-menu-name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(18px + var(--dsh-content-font-delta, 0px));
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-seat-menu-value {
  flex: none;
  margin-left: auto;
  color: var(--dsw-alias-label-caption);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(16px + var(--dsh-content-font-delta, 0px));
}

.aaid-seat-menu-hint {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(16px + var(--dsh-content-font-delta, 0px));
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The right-hand note ("needs a new chat", a pick's effort): printable but not
   at the cost of the name beside it, so it shrinks and truncates first. */
.aaid-seat-menu-badge-text {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 58%;
  margin-left: auto;
  overflow: hidden;
  color: var(--dsw-alias-label-caption);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 2px);
  line-height: calc(16px + var(--dsh-content-font-delta, 0px));
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* A tag sitting beside a long model name keeps its own width; the name is what
   has to truncate. */
.aaid-seat-menu-badge {
  flex: none;
}

.aaid-seat-menu-chevron {
  display: inline-flex;
  flex: none;
  margin-left: auto;
  align-items: center;
  color: var(--dsw-alias-label-caption);
}

.aaid-seat-menu-back {
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(18px + var(--dsh-content-font-delta, 0px));
}

.aaid-seat-menu-error {
  display: block;
  color: var(--dsw-alias-state-error-primary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(18px + var(--dsh-content-font-delta, 0px));
  white-space: normal;
}

/* ---- provider feature controls -------------------------------------------
   They ride the left cluster beside attach/Plan, so they keep the same 28px
   height and never wrap mid-chip. */
.aaid-seat-features {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.aaid-seat-feature {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 220px;
  color: var(--dsw-alias-label-secondary);
  /* Same literal pair as the chip: this row is chrome beside shipped composer
     controls, not chat content. */
  font-size: 13px;
  line-height: 20px;
}

.aaid-seat-feature-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-seat-feature[data-pending] {
  opacity: 0.6;
}

.aaid-seat-feature-error {
  max-width: 260px;
  overflow: hidden;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Phones: the shipped controls keep >= 24px touch targets; the chip already
   meets that, this only widens the hit area of the feature row. */
@media (max-width: 560px) {
  .aaid-seat-feature {
    min-height: 28px;
  }
}
`

/**
 * Inject the seats' stylesheet once per document.
 *
 * @param doc - target document (tests may pass their own).
 */
export function injectSeatStyles(doc?: Document): void {
  injectAreaStyles('seats', SEAT_CSS, doc)
}
