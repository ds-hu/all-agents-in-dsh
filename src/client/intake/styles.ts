/**
 * Stylesheet of the intake area.
 *
 * Written next to the surfaces it styles and injected under this bundle's own
 * style scope (`data-plugin-css="all-agents-in-dsh/client/intake"`), so a plugin
 * reload replaces it instead of appending a second copy.
 *
 * The panel lives inside the shipped `Modal`, so the dialog chrome (mask, card,
 * header, close button, padding) is the platform's. Only the body inside it is
 * styled here, and every value is a design token so light and dark themes come
 * for free. Row metrics mirror the shipped menu's items on purpose: the `+` route
 * and the `/` route show the same rows, and they should look like the same list.
 *
 * @module all-agents-in-dsh/client/intake/styles
 */

/** The area's stylesheet. */
export const INTAKE_CSS = `
.aaid-intake-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

/* Search field. Matches the shipped input atom (32px, hairline stroke, layer-1
   fill) without importing it: the panel owns focus and the atom does not forward
   a ref. */
.aaid-intake-search {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  outline: none;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}

.aaid-intake-search:focus {
  border-color: var(--dsw-alias-brand-primary);
}

.aaid-intake-search::placeholder {
  color: var(--dsw-alias-label-dimmed);
}

/* Empty / loading / failed states share one quiet line. */
.aaid-intake-note {
  margin: 4px 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary);
}

.aaid-intake-note-error {
  color: var(--dsw-alias-state-error-primary);
}

.aaid-intake-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: min(46vh, 360px);
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

.aaid-intake-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 10px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  color: var(--dsw-alias-label-primary);
}

.aaid-intake-row:hover,
.aaid-intake-row-active {
  background: var(--dsw-alias-interactive-bg-hover);
}

.aaid-intake-row-glyph {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 22px;
  color: var(--dsw-alias-label-secondary);
}

.aaid-intake-row-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.aaid-intake-row-name {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The argument hint is typing help, not part of the name. */
.aaid-intake-row-hint {
  flex: none;
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-dimmed);
}

.aaid-intake-row-detail {
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The kind chip stays out of the way: a person scanning the list reads names and
   descriptions, and the icon already says which is which. */
.aaid-intake-row-kind {
  flex: none;
  align-self: center;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-module-platform);
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}

.aaid-intake-count {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-caption);
}
`
