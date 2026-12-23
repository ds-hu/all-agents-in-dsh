/**
 * The single controlled stylesheet of the AAID browser half.
 *
 * This sheet replaces the five area sheets (`client/styles.ts`, `seats/`,
 * `intake/`, `turn/`, `approval/`) the rewrite deletes. It is injected once
 * per document by {@link injectAaidStyles}, which returns a cleanup function
 * the caller wraps in `ctx.effect`, so a plugin reload/unmount removes the
 * `<style>` element instead of leaking a copy.
 *
 * Design decision (unspecified by the plan, chosen conservatively): the
 * `data-aaid-style` attribute — not the legacy `data-plugin-css` marker — is
 * the stable test hook, because the rewrite's acceptance tests must be able
 * to assert "no AAID style remains in the DOM" without depending on the old
 * bundle's marker name. The attribute value is the constant
 * {@link AAID_STYLE_MARKER}.
 *
 * Native fidelity (DSH-native look, per `docs/research/dsh-native-surfaces.md`
 * sections C/G):
 * * every colour comes from a `--dsw-alias-*` semantic token (with a safe
 *   fallback), so `body[data-ds-dark-theme]` styling follows automatically —
 *   no theme media queries, no hardcoded colours;
 * * fonts read `--dsw-font-family` / `--ds-font-family-code` and sizes ride
 *   the content axis (`--dsh-content-font-size(-secondary)` +
 *   `--dsh-content-font-delta`), exactly like the shipped tool rows;
 * * composer chrome copies the shipped chip metrics (28px tall, 13/20 label,
 *   `radius-sm`) because AAID chips sit in the same row as native controls;
 * * narrow layout mirrors the shipped rules rather than inventing new cuts:
 *   the anonymous inline-size container query on the native composer row
 *   (460px, PermissionSelect), the phone-width media cut (767px, the native
 *   settings sheets) and the dock's inline 20px reading (ContextMeter);
 * * radii use `--dsw-radius-*` tokens; scrollbars reuse the `--dsh-scrollbar-*`
 *   bridge the shipped sheets define.
 *
 * Class contract: every class is prefixed `.aaid-`; every DOM hook is a
 * `data-aaid-*` attribute (the historical `data-aad-*` misspelling is gone).
 * State is expressed with `data-state` / `data-tone` / `data-open` /
 * `data-armed` / `data-selected` attributes so tests can assert on the DOM
 * without a screenshot.
 *
 * @module all-agents-in-dsh/client/ui/styles
 */

/** Value of the `data-aaid-style` attribute on the injected `<style>` element. */
export const AAID_STYLE_MARKER = 'all-agents-in-dsh/ui'

/** Attribute name marking the injected sheet (tests query `style[data-aaid-style]`). */
export const AAID_STYLE_ATTR = 'data-aaid-style'

/**
 * The stylesheet text.
 *
 * Organised by surface: base primitives, chips/buttons, menu/popover/modal,
 * state dots/spinner/tooltip, segmented control, then the light layout
 * helpers (composer tracks, cards, interaction body, settings rows) the
 * surfaces compose from. ~380 lines on purpose: primitives stay token-only
 * and surfaces own their one-off layout on top.
 */
export const AAID_CSS = `
/* ---------------------------------------------------------- base / helpers */

/* Screen-reader-only text: reasons that must exist but never draw. */
.aaid-sidebar-agent {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary, currentColor);
}

.aaid-visually-hidden {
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

.aaid-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
}

.aaid-icon svg {
  display: block;
}

/* Ellipsised one-line label used by chips, rows and badges. */
.aaid-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Quiet metadata line under a turn or above a card body. */
.aaid-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary, #888);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  overflow-wrap: anywhere;
}

.aaid-error-text {
  margin: 0;
  color: var(--dsw-alias-state-error-primary, #c0392b);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  overflow-wrap: anywhere;
}

/* --------------------------------------------------------------- chip/badge */

/* Composer chip: the shipped model/permission trigger metrics (28px tall,
   4px gap, radius-sm), because it sits in the same row. */
.aaid-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 260px;
  height: 28px;
  padding: 0 4px 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #555);
  font-family: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 20px;
  cursor: pointer;
}

.aaid-chip[data-aaid-variant='plain'] {
  max-width: 220px;
}

@media (hover: hover) {
  .aaid-chip:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
  }
}

.aaid-chip:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: 1px;
}

.aaid-chip:disabled {
  color: var(--dsw-alias-label-dimmed, #999);
  cursor: default;
}

.aaid-chip-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
}

.aaid-chip-chevron {
  display: inline-flex;
  flex: none;
  align-items: center;
  color: var(--dsw-alias-label-caption, #999);
  transition: transform 120ms ease;
}

.aaid-chip-chevron[data-aaid-open='true'] {
  transform: rotate(180deg);
}

/* Effective value beside the name (thinking level, a choice): shrinks first. */
.aaid-chip-value {
  flex-shrink: 1000;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-caption, #999);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Narrow composer row: the shipped InputBar row is an anonymous inline-size
   container and its PermissionSelect collapses to icon-only at 460px, so the
   same unstyled cut works from this global sheet. Only chips that actually
   carry a glyph shed text; the label/value nodes stay in the DOM, because the
   accessible name is the chip's aria-label (and title stays on the trigger). */

/* Composer agent trigger: one native 28px row naming bound agent, model and
   thinking effort. The model is the only ellipsising cell beside the mark. */
.aaid-composer-trigger {
  max-width: 320px;
}

@container (max-width: 460px) {
  .aaid-chip:has(.aaid-chip-icon) {
    max-width: 96px;
    padding: 0 2px 0 6px;
    gap: 2px;
  }

  .aaid-chip:has(.aaid-chip-icon) .aaid-label,
  .aaid-chip:has(.aaid-chip-icon) .aaid-chip-value {
    display: none;
  }

  /* Composer agent trigger: keep brand mark + ellipsised model + chevron in
     one 28px row; the agent name and thinking caption shed their width so
     the native send button stays reachable at phone size. */
  .aaid-composer-trigger {
    max-width: calc(100cqw - 150px);
  }

  .aaid-composer-trigger .aaid-composer-agent-name,
  .aaid-composer-trigger .aaid-composer-thinking-caption {
    display: none;
  }
}

.aaid-composer-trigger-model {
  flex-shrink: 1000;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-secondary, #555);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-composer-thinking-caption {
  flex: none;
  color: var(--dsw-alias-label-caption, #999);
  white-space: nowrap;
}

/* Brand marks: color assets sit in a subtle rounded ring so a white tile
   (Codex) stays visible on a light theme; mono assets mask in currentColor. */
.aaid-agent-mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: var(--dsw-radius-sm, 8px);
  line-height: 0;
}

.aaid-agent-mark-color {
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2, #ddd);
}

.aaid-agent-mark-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.aaid-agent-mark-mono {
  background: currentColor;
  -webkit-mask-position: center;
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-size: contain;
  mask-position: center;
  mask-repeat: no-repeat;
  mask-size: contain;
}

/* Drill-in root rows: current value sits before the chevron, vertically centered. */
.aaid-menu-value-row {
  align-items: center;
}

.aaid-menu-value {
  flex: none;
  max-width: 160px;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary, #777);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-menu-value-chevron {
  display: inline-flex;
  flex: none;
  align-items: center;
  color: var(--dsw-alias-label-tertiary, #777);
}

.aaid-menu-back-row {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--dsw-alias-label-secondary, #555);
}

.aaid-menu-back-row .aaid-menu-item-title {
  font-weight: 600;
}

/* Pill/badge variant (session header, held queue): 24px, hairline border. */
.aaid-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  height: 24px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l1, #ddd);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-secondary, #555);
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
}

/* The bot mark names the external-agent session even when the header's native
   preset chip has collapsed; the dot carries the turn state. */
.aaid-badge-identity {
  display: inline-flex;
  flex: none;
  align-items: center;
  color: var(--dsw-alias-label-tertiary, #777);
}

/* Phone-width header: the 767px cut is the shipped narrow breakpoint (settings
   sheets). The dot keeps its own aria-label and the cancel icon button keeps
   its row seat; only the header badge's word is dropped and the pill tightens.
   The badge title (set on the element) still explains the state on hover. */
@media (max-width: 767px) {
  [data-aaid-session-badge] > .aaid-badge {
    padding: 0 4px;
  }

  [data-aaid-session-badge] > .aaid-badge > .aaid-label {
    display: none;
  }
}

/* Header actions (fork / rewind): DSH keeps its header controls icon-sized on
   phones and lets the title keep the freed width. The accessible name lives on
   the button, so dropping the visible word changes nothing for a screen reader.
   The 767px cut is the same shipped narrow breakpoint as the badge above. */
@media (max-width: 767px) {
  .aaid-header-action {
    flex: none;
    width: 24px;
    min-width: 24px;
    padding: 0;
    gap: 0;
  }

  .aaid-header-action .aaid-label {
    display: none;
  }
}

/* ------------------------------------------------------------------ button */

.aaid-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, #ddd);
  border-radius: var(--dsw-radius-lg, 16px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #222);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
  white-space: nowrap;
}

.aaid-btn[data-aaid-variant='primary'] {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-state-business-primary, #3b82f6));
  color: var(--dsw-alias-label-on-color, #fff);
}

.aaid-btn[data-aaid-variant='ghost'] {
  border-color: transparent;
  color: var(--dsw-alias-label-secondary, #555);
}

.aaid-btn[data-aaid-variant='danger'] {
  border-color: transparent;
  background: var(--dsw-alias-state-error-primary, #c0392b);
  color: var(--dsw-alias-label-on-color, #fff);
}

.aaid-btn[data-aaid-size='sm'] {
  min-height: 24px;
  padding: 0 8px;
  font-size: 12px;
}

@media (hover: hover) {
  .aaid-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
  }

  .aaid-btn[data-aaid-variant='primary']:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-state-business-primary, #3b82f6));
  }
}

.aaid-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: 1px;
}

.aaid-btn:disabled {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  border-color: var(--dsw-alias-border-l2, #e5e7eb);
  cursor: not-allowed;
}

/* Icon-only button: 24px square (28px in the composer row via data-aaid-size). */
.aaid-iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #777);
  cursor: pointer;
}

.aaid-iconbtn[data-aaid-size='md'] {
  width: 28px;
  height: 28px;
}

@media (hover: hover) {
  .aaid-iconbtn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
    color: var(--dsw-alias-label-secondary, #555);
  }
}

.aaid-iconbtn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: 1px;
}

.aaid-iconbtn:disabled {
  cursor: default;
  opacity: 0.5;
}

/* ------------------------------------------------------------ menu/popover */

/* Portaled panel: menu surface, panel elevation, hairline stroke. Position is
   set inline by the anchor computation; this class owns only the chrome. */
.aaid-menu {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 200px;
  max-width: min(360px, calc(100vw - 24px));
  max-height: min(420px, calc(100dvh - 96px));
  padding: 4px;
  overflow-x: hidden;
  overflow-y: auto;
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #222);
  box-shadow: var(--dsw-elevation-panel, 0 8px 32px rgba(0, 0, 0, 0.18));
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, rgba(0, 0, 0, 0.25));
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, rgba(0, 0, 0, 0.4));
}

.aaid-menu-item {
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  text-align: start;
  cursor: pointer;
}

.aaid-menu-item[data-aaid-highlighted='true'],
.aaid-menu-item:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
}

.aaid-menu-item:disabled {
  color: var(--dsw-alias-label-dimmed, #999);
  cursor: default;
}

.aaid-menu-item:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: -1px;
}

.aaid-menu-item-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 20px;
  color: var(--dsw-alias-label-tertiary, #777);
}

.aaid-menu-item-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.aaid-menu-item-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-menu-item-hint {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary, #777);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(16px + var(--dsh-content-font-delta, 0px));
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-menu-item-check {
  display: inline-flex;
  flex: none;
  align-items: center;
  margin-inline-start: auto;
  color: var(--dsw-alias-state-business-primary, #3b82f6);
}

.aaid-menu-separator {
  height: 0;
  margin: 4px 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, #ddd);
}

.aaid-menu-heading {
  margin: 4px 8px 2px;
  color: var(--dsw-alias-label-tertiary, #777);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
}

.aaid-popover {
  /* Same chrome as the menu panel; the popover body owns its padding. */
  padding: 10px 12px;
}

/* -------------------------------------------------------------------- modal */

.aaid-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 16px;
  background: var(--dsw-alias-bg-mask-2, rgba(0, 0, 0, 0.45));
}

.aaid-modal {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(520px, 100%);
  max-height: calc(100dvh - 32px);
  overflow: hidden;
  border: 0.5px solid var(--dsw-alias-border-l2, #ddd);
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #222);
  box-shadow: var(--dsw-elevation-panel, 0 8px 32px rgba(0, 0, 0, 0.18));
}

.aaid-modal-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 16px 0;
}

.aaid-modal-title {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
}

.aaid-modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.5;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, rgba(0, 0, 0, 0.25));
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, rgba(0, 0, 0, 0.4));
}

.aaid-modal-foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 0 16px 14px;
}

/* ------------------------------------------------------- state dot/spinner */

/* 8px status dot: ongoing pulses, done/error/warn/idle are steady. */
.aaid-dot {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dsw-alias-label-caption, #999);
}

.aaid-dot[data-aaid-state='ongoing'] {
  background: var(--dsw-alias-state-business-primary, #3b82f6);
  animation: aaid-dot-pulse 1.4s ease-in-out infinite;
}

.aaid-dot[data-aaid-state='done'] {
  background: var(--dsw-alias-state-done-primary, var(--dsw-alias-state-success-primary, #2e9e62));
}

.aaid-dot[data-aaid-state='success'] {
  background: var(--dsw-alias-state-success-primary, #2e9e62);
}

.aaid-dot[data-aaid-state='error'] {
  background: var(--dsw-alias-state-error-primary, #c0392b);
}

.aaid-dot[data-aaid-state='warning'] {
  background: var(--dsw-alias-state-warn-primary, #d9930d);
}

.aaid-dot[data-aaid-state='idle'] {
  background: var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-caption, #999));
}

@keyframes aaid-dot-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

.aaid-spinner {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  border: 2px solid var(--dsw-alias-border-l3, #ccc);
  border-top-color: var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, #3b82f6));
  border-radius: 50%;
  animation: aaid-spin 0.8s linear infinite;
}

@keyframes aaid-spin {
  to { transform: rotate(360deg); }
}

/* ----------------------------------------------------------------- tooltip */

.aaid-tooltip {
  position: fixed;
  z-index: 1001;
  max-width: 280px;
  padding: 4px 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-tooltip-bg, var(--dsw-alias-bg-layer-3, #333));
  color: var(--dsw-alias-tooltip-label, #fff);
  font-size: 12px;
  line-height: 16px;
  pointer-events: none;
  overflow-wrap: anywhere;
}

/* --------------------------------------------------------------- segmented */

.aaid-segmented {
  display: inline-flex;
  padding: 2px;
  gap: 2px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-layer-2, #eee);
}

.aaid-segmented-option {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #555);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
}

.aaid-segmented-option[data-aaid-selected='true'] {
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #222);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.aaid-segmented-option:disabled {
  color: var(--dsw-alias-label-dimmed, #999);
  cursor: default;
}

.aaid-segmented-option:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: 1px;
}

/* ------------------------------------------------ composer control groups */

/* Mode + provider feature cluster (conversation.input.left). The native
   tools row cannot wrap, so this group wraps its own toggles instead of
   pushing the trailing controls out of the composer card. */
.aaid-mode-controls {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

/* ------------------------------------------------- composer tracks / cards */

/* Full-width composer-dock card (queue track, fallback card, banners):
   borrows the shipped TodoPanel geometry so entries do not jump the footer. */
.aaid-track {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 12px;
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: var(--dsw-elevation-panel, 0 8px 32px rgba(0, 0, 0, 0.18));
  color: var(--dsw-alias-label-secondary, #555);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
}

.aaid-track-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
}

.aaid-track-title {
  flex: none;
  color: var(--dsw-alias-label-primary, #222);
  font-weight: 500;
}

.aaid-track-count {
  flex: auto;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary, #777);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-track-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 4px 0 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, rgba(0, 0, 0, 0.25));
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, rgba(0, 0, 0, 0.4));
}

.aaid-track-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
}

/* Queue dock tucked directly above the composer card, matching DSH QueueDock. */
.aaid-queue-dock {
  box-sizing: border-box;
  flex: none;
  width: calc(
    100% -
    var(--dsh-composer-side-clearance, 0px) -
    var(--dsh-composer-side-clearance, 0px) -
    var(--dsh-composer-dock-inset, 0px) -
    var(--dsh-composer-dock-inset, 0px)
  );
  max-width: calc(
    var(--dsh-composer-card-max-width, 768px) -
    var(--dsh-composer-dock-inset, 0px) -
    var(--dsh-composer-dock-inset, 0px)
  );
  margin: 0 auto calc(0px - var(--dsh-composer-stack-gap, 0px) - 3px);
  padding: 0 var(--dsh-composer-dock-inset, 0px);
}

.aaid-queue-panel {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  width: 100%;
  padding: 2px 0;
  border-radius: var(--dsw-radius-lg, 16px) var(--dsw-radius-lg, 16px) 0 0;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, rgba(0, 0, 0, 0.25));
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, rgba(0, 0, 0, 0.4));
}

.aaid-queue-panel::before {
  position: absolute;
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #fff));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  content: '';
  pointer-events: none;
}

.aaid-queue-panel::after {
  position: absolute;
  inset: 0;
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
  border-bottom: none;
  border-radius: inherit;
  content: '';
  pointer-events: none;
}

.aaid-queue-head {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 36px;
  padding: 4px 12px;
  border: none;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #222);
  font-family: var(--dsw-font-family, inherit);
  text-align: left;
  cursor: pointer;
}

.aaid-queue-head:disabled { cursor: default; }

.aaid-queue-head:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: -2px;
}

.aaid-queue-lead,
.aaid-queue-chevron {
  display: grid;
  flex: none;
  place-items: center;
  color: var(--dsw-alias-label-tertiary, #777);
}

.aaid-queue-count {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  line-height: 24px;
}

.aaid-queue-list {
  max-height: 180px;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}

.aaid-queue-row {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 4px 5px 4px 12px;
  border-radius: var(--dsw-radius-md, 12px);
}

.aaid-queue-row + .aaid-queue-row {
  box-shadow: inset 0 1px 0 var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
}

.aaid-queue-preview {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary-dimmed, var(--dsw-alias-label-primary, #222));
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 20px;
}

.aaid-queue-status {
  flex: none;
  color: var(--dsw-alias-label-tertiary, #777);
  font-size: var(--dsh-content-font-size-secondary, 12px);
  white-space: nowrap;
}

.aaid-queue-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
}

.aaid-queue-action {
  display: grid;
  flex: none;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #777);
  cursor: pointer;
}

@media (hover: hover) {
  .aaid-queue-action:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-secondary, #444);
  }
}

.aaid-queue-action:disabled {
  cursor: default;
  opacity: 0.45;
}

.aaid-queue-action:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: -2px;
}

.aaid-queue-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 2px 12px 6px;
  color: var(--dsw-alias-label-tertiary, #777);
  font-size: var(--dsh-content-font-size-secondary, 12px);
}

.aaid-queue-error {
  padding: 2px 12px 6px;
}

/* Compact context-occupancy ring in conversation.composer.dock (below card),
   matching DSH's native ContextMeter resting button and elevated dialog. */
.aaid-context-meter {
  display: inline-flex;
  flex: none;
  align-items: center;
}

.aaid-context-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 1px 8px;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #777);
  font-family: inherit;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  white-space: nowrap;
  cursor: pointer;
}

.aaid-context-trigger[aria-expanded='true'] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
  color: var(--dsw-alias-label-secondary, #444);
}

@media (hover: hover) {
  .aaid-context-trigger:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-secondary, #444);
  }
}

.aaid-context-trigger:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: 1px;
}

.aaid-context-panel {
  box-sizing: border-box;
  width: min(264px, calc(100vw - 24px));
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
  padding: 12px;
  border: 0;
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #fff));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
  box-shadow: var(--dsw-elevation-prominent, 0 8px 32px rgba(0, 0, 0, 0.18));
  color: var(--dsw-alias-label-secondary, #444);
  font-family: var(--dsw-font-family, inherit);
  font-size: 12px;
  line-height: 20px;
}

.aaid-context-meter-bar {
  display: block;
  width: 100%;
  height: 4px;
  margin: 8px 0 10px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.08));
}

.aaid-context-meter-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary, #3b82f6);
}

.aaid-context-meter-fill[data-aaid-context-tone='warning'] {
  background: var(--dsw-alias-state-warn-primary, #d9930d);
}

.aaid-context-meter-fill[data-aaid-context-tone='error'] {
  background: var(--dsw-alias-state-error-primary, #c0392b);
}

.aaid-context-meter-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aaid-context-ring {
  display: inline-flex;
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
}

.aaid-context-ring-track { stroke: var(--dsw-alias-border-l3, #d4d8e0); }

.aaid-context-ring-fill { stroke: var(--dsw-alias-label-tertiary, #777); }

.aaid-context-ring[data-aaid-context-tone='warning'] .aaid-context-ring-fill { stroke: var(--dsw-alias-state-warn-primary, #d9930d); }
.aaid-context-ring[data-aaid-context-tone='error'] .aaid-context-ring-fill { stroke: var(--dsw-alias-state-error-primary, #c0392b); }

.aaid-context-detail-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  color: var(--dsw-alias-label-primary, #222);
  font-weight: 500;
}

.aaid-context-detail-percent { font-variant-numeric: tabular-nums; }

.aaid-context-detail-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  padding: 1px 0;
  font-variant-numeric: tabular-nums;
}

.aaid-metric-value {
  color: var(--dsw-alias-label-primary, #222);
  font-variant-numeric: tabular-nums;
}

.aaid-metric-value[data-aaid-metric-tone='ok'] { color: var(--dsw-alias-state-success-primary, #1a7f37); }
.aaid-metric-value[data-aaid-metric-tone='warning'] { color: var(--dsw-alias-state-warn-primary, #d9930d); }
.aaid-metric-value[data-aaid-metric-tone='danger'] { color: var(--dsw-alias-state-error-primary, #c0392b); }

/* Session-panel row-end actions for unmirrored provider sub-agents. */
.aaid-activity-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.aaid-activity-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs, 4px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #777);
  cursor: pointer;
}

@media (hover: hover) {
  .aaid-activity-action:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
    color: var(--dsw-alias-label-secondary, #444);
  }
}

.aaid-activity-action:disabled {
  cursor: default;
  opacity: 0.45;
}

/* Persisted rewind boundary banner in conversation.input.dock. */
.aaid-rewind-notice {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  width: 100%;
  max-width: var(--dsh-composer-card-max-width, 768px);
  margin: 0 auto;
  padding: 0 2px;
}

.aaid-rewind-notice-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

/* Suppress DSH's native branch button on AAID sessions so forks always preserve
   the AAID preset and provider handoff seedPrompt (mirrors dsh-ntr). */
html[data-aaid-session] [data-turn-tail] button[aria-label="在新对话中分支"]:not([data-aaid-fork]),
html[data-aaid-session] [data-turn-tail] button[aria-label="Branch into a new conversation"]:not([data-aaid-fork]) {
  display: none;
}

/* Per-turn Rewind / Fork buttons inside conversation.chat.assistant-actions,
   matching DSH's MessageIconActions.module.css metrics. */
.aaid-turn-action-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.aaid-turn-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(28px + var(--dsh-content-font-delta, 0px));
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  padding: 6px;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #777);
  cursor: pointer;
}

.aaid-turn-action svg {
  flex: none;
  width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
}

@media (hover: hover) {
  .aaid-turn-action:hover:not(:disabled):not([data-unavailable]) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-secondary, #444);
  }
}

.aaid-turn-action[data-unavailable] {
  cursor: default;
  opacity: 0.4;
}

.aaid-turn-action:disabled {
  cursor: default;
  opacity: 0.45;
}

.aaid-turn-action-error {
  font-size: 12px;
}

/* Inline handoff receipt: the provider switch takes effect with the next prompt. */
.aaid-handoff-banner {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-2, #eee);
  color: var(--dsw-alias-label-secondary, #555);
  font-size: var(--dsh-content-font-size-secondary, 12px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Inline banner above the composer (disconnected / rate-limited / switched). */
.aaid-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 4px 12px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-layer-2, #eee);
  color: var(--dsw-alias-label-secondary, #555);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
}

.aaid-banner[data-aaid-tone='warning'] {
  background: var(--dsw-alias-state-warn-tertiary, #fdf3e3);
  color: var(--dsw-alias-state-warn-primary, #8a5a00);
}

.aaid-banner[data-aaid-tone='error'] {
  background: var(--dsw-alias-state-error-tertiary, #fdeceb);
  color: var(--dsw-alias-state-error-primary, #c0392b);
}

/* Interaction card body (multi-choice approval/plan): the card owns chrome. */
.aaid-card-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  font-family: var(--dsw-font-family, inherit);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-secondary, #555);
  overflow-wrap: anywhere;
}

.aaid-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* ------------------------------------------------------------- settings rows */

.aaid-settings {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
  color: var(--dsw-alias-label-primary, #222);
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.5;
}

.aaid-settings-desc {
  margin: 0;
  color: var(--dsw-alias-label-secondary, #555);
  font-size: 13px;
}

.aaid-settings-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.aaid-settings-label {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.aaid-settings-hint {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0;
  min-width: 0;
  color: var(--dsw-alias-label-tertiary, #777);
  font-size: 12px;
}

.aaid-settings-hint input {
  flex: 1 1 120px;
  min-width: 0;
}

.aaid-settings-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-height: 44px;
  padding: 8px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l1, #ddd);
}

.aaid-settings-switchrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-height: 36px;
  padding: 4px 0;
}

.aaid-settings-switchrow > span {
  flex: 1 1 160px;
  min-width: 0;
}

.aaid-settings-switchrow > :last-child {
  flex: 0 0 auto;
}

`

/**
 * Inject the UI-kit stylesheet into a document, once per document.
 *
 * Idempotent: a second call while the sheet is present is a no-op (the
 * `data-aaid-style` attribute is the marker, so tests can assert presence
 * and absence). The returned cleanup removes the element; callers wrap the
 * pair in `ctx.effect`:
 *
 * ```ts
 * ctx.effect(() => injectAaidStyles(), 'aaid: ui styles')
 * ```
 *
 * @param doc - document to inject into (defaults to the bundle's page; tests may pass a stub).
 * @returns cleanup function removing the `<style>` element (safe to call twice).
 */
export function injectAaidStyles(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): () => void {
  if (doc === undefined) return () => undefined
  const selector = `style[${AAID_STYLE_ATTR}="${AAID_STYLE_MARKER}"]`
  const existing = doc.head.querySelector(selector)
  if (existing !== null) {
    return () => {
      existing.remove()
    }
  }
  const style = doc.createElement('style')
  style.setAttribute(AAID_STYLE_ATTR, AAID_STYLE_MARKER)
  style.setAttribute('data-plugin', 'all-agents-in-dsh')
  style.textContent = AAID_CSS
  doc.head.append(style)
  return () => {
    style.remove()
  }
}
