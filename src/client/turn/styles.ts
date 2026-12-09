/**
 * Stylesheet for the turn surfaces (queue track, background pill, per-turn
 * metrics, provider sub-agent footer, rewind/fork row).
 *
 * Why a separate area sheet: these components sit on native chat and composer
 * geometry, so their rules are written next to them instead of appended to the
 * one shared `aaid` sheet. `injectAreaStyles('turn', …)` marks the style element
 * with this area's id, so a plugin reload replaces the sheet rather than adding a
 * second copy.
 *
 * Native fidelity rules applied throughout (the same ones `styles.ts` states for
 * the chat rows):
 * * every colour, radius and elevation comes from a `--dsw-*` token, so light and
 *   dark follow the page;
 * * composer-dock entries borrow the shipped TodoPanel's card geometry (menu
 *   surface, panel elevation, dock inset), because they occupy the same row;
 * * turn-tail entries ride the content-type axis
 *   (`--dsh-content-font-size-secondary` plus `--dsh-content-font-delta`) exactly
 *   like the shipped action row next to them;
 * * icon buttons keep a 24px hit target on touch and reveal their state on hover
 *   only where hover exists.
 *
 * @module all-agents-in-dsh/client/turn/styles
 */

import { injectAreaStyles } from '../styles.js'

/**
 * Card geometry of one composer-dock entry.
 *
 * Restated from the shipped `TodoPanel.module.css` because a dock entry that
 * sizes itself differently from the todo panel makes the composer footer jump
 * when either of them appears.
 */
const DOCK_CARD = `
  box-sizing: border-box;
  width: calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));
  max-width: calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-specific-menu);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  box-shadow: var(--dsw-elevation-panel);
  margin: 0 auto;
  overflow: hidden;
`

/** The turn-area stylesheet. */
export const TURN_CSS = `
/* Screen-reader-only text: reasons that must exist but never draw. */
.aaid-turn-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* ------------------------------------------------------------ queue track */

.aaid-queue {
  ${DOCK_CARD}
  flex: none;
  /* Single hairline above the composer card, like the shipped dock entries:
     the entry below (the card) already carries its own elevation. */
  padding: 6px 12px;
}

.aaid-queue-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
}

.aaid-queue-title {
  flex: none;
  color: var(--dsw-alias-label-primary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 500;
  line-height: 20px;
}

.aaid-queue-count {
  flex: auto;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-queue-held {
  flex: none;
  color: var(--dsw-alias-state-warn-label);
}

.aaid-queue-toggle {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.aaid-queue-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 168px;
  margin: 4px 0 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

.aaid-queue-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 20px;
}

/* Who sent it, not what it says: tertiary text like the shipped dock's metadata
   rather than a chip, so a queue of foreign prompts stays a readable list. */
.aaid-queue-sender {
  flex: none;
  max-width: 40%;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-queue-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-queue-state {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 18px;
}

/* Per-row pause mark: the queue keeps it after a Stop, so the row that will not
   dispatch until the next prompt says so where it is listed. */
.aaid-queue-held-row {
  flex: none;
  color: var(--dsw-alias-state-warn-label);
  font-size: 11px;
  line-height: 18px;
}

.aaid-queue-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
}

/* Icon action shared by the queue rows: the shipped message-action square, one
   size down, so three of them fit on a phone without moving the preview out. */
.aaid-turn-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.aaid-turn-icon:disabled {
  cursor: default;
  opacity: 0.5;
}

.aaid-turn-icon:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

@media (hover: hover) {
  .aaid-turn-icon:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }

  .aaid-queue-toggle:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}

.aaid-turn-error {
  margin: 4px 0 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

/* -------------------------------------------------------- background pill */

.aaid-bg {
  display: inline-flex;
  flex: none;
  align-items: center;
}

.aaid-bg-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}

.aaid-bg-trigger:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

@media (hover: hover) {
  .aaid-bg-trigger:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}

/* Portaled to the body and anchored above the pill: the composer sits at the
   bottom of the window, so a downward menu would leave the viewport. */
.aaid-bg-menu {
  position: fixed;
  z-index: 100;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(320px, calc(100vw - 24px));
  max-height: min(360px, calc(100dvh - 96px));
  padding: 4px;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  position-area: none;
  top: max(12px, var(--dsh-frame-overlay-top, 12px));
  bottom: max(12px, calc(anchor(top) + 6px));
  left: max(12px, anchor(left));
  align-self: end;
  justify-self: start;
  height: fit-content;
  min-height: 0;
  margin: 0;
  overflow: auto;
  position-try-fallbacks: --aaid-bg-wide, --aaid-bg-below, --aaid-bg-viewport;
}

@position-try --aaid-bg-wide {
  top: max(12px, var(--dsh-frame-overlay-top, 12px));
  bottom: max(12px, calc(anchor(top) + 6px));
  left: 12px;
  right: 12px;
  justify-self: safe end;
}

@position-try --aaid-bg-below {
  top: max(12px, calc(anchor(bottom) + 6px));
  bottom: 12px;
  align-self: start;
}

@position-try --aaid-bg-viewport {
  position-area: none;
  inset: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 12px;
  margin: 0;
  align-self: start;
  justify-self: safe end;
}

.aaid-bg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 2px 4px 4px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}

.aaid-bg-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.aaid-bg-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 3px 4px 3px 8px;
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 20px;
}

.aaid-bg-text {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
}

.aaid-bg-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-bg-detail {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Two-press stop: the square keeps its size, and the armed state widens into a
   labelled pill so the confirming press is legible without hover. */
.aaid-bg-stop {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 20px;
  min-width: 20px;
  padding: 0 2px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-specific-menu);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}

.aaid-bg-stop[data-armed] {
  padding: 0 6px;
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}

.aaid-bg-stop:disabled {
  cursor: default;
  opacity: 0.5;
}

.aaid-bg-stop:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

@media (hover: hover) {
  .aaid-bg-row:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

/* ---------------------------------------------------------- turn metrics */

/* One quiet metadata line under the turn: the shipped turn tail keeps its
   tertiary information size for exactly this kind of row. */
.aaid-metrics {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-height: calc(20px + var(--dsh-content-font-delta, 0px));
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-tertiary);
}

.aaid-metrics[data-tone='ok'] {
  color: var(--dsw-alias-state-success-primary);
}

.aaid-metrics[data-tone='warning'] {
  color: var(--dsw-alias-state-warn-label);
}

.aaid-metrics[data-tone='danger'] {
  color: var(--dsw-alias-state-error-primary);
}

.aaid-metrics-usage {
  font-variant-numeric: tabular-nums;
}

/* ------------------------------------------------- provider sub-agent rows */

/* Rendered inside the shipped sub-agent catalog dropdown, below its tree, so the
   rows are menu material: no card, no outer padding. */
.aaid-sub {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 4px;
  padding-top: 4px;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
}

.aaid-sub-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 2px 4px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}

.aaid-sub-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.aaid-sub-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 3px 4px;
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 20px;
}

.aaid-sub-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-sub-state {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}

@media (hover: hover) {
  .aaid-sub-row:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

/* ------------------------------------------------------- rewind and fork */

/* Two quiet text actions on a finished turn. They read as turn metadata (the
   row shares the tail's information size) but stay reachable by keyboard, so
   they never hide behind the hover-revealed icon row. */
.aaid-tailact {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.aaid-tailact-button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: calc(24px + var(--dsh-content-font-delta, 0px));
  padding: 1px 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  white-space: nowrap;
  cursor: pointer;
}

.aaid-tailact-button:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

@media (hover: hover) {
  .aaid-tailact-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}

/* A control that cannot act yet stays clickable — it opens the menu that carries
   the reason — but reads as unavailable, which is what the dimmed label says. */
.aaid-tailact-button[data-unavailable] {
  color: var(--dsw-alias-label-caption);
  opacity: 0.7;
}

.aaid-tailact-busy {
  color: var(--dsw-alias-label-tertiary);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
}

/* Rewind mode rows inside the chooser menu: the mode on its own line and the
   consequence under it, because "conversation only" and "files only" differ by
   what survives, not by what happens. */
.aaid-rewind-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.aaid-rewind-hint {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  white-space: normal;
}
`

/**
 * Install the turn-area stylesheet once per page.
 *
 * The injection is an upsert keyed by the area marker, so calling it again on a
 * plugin reload rewrites the same style element instead of stacking copies.
 */
export function injectTurnStyles(): void {
  injectAreaStyles('turn', TURN_CSS)
}
