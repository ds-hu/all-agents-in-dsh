/**
 * Minimal AAID-owned composer atoms with no direct DSH primitive equivalent.
 *
 * Buttons, menus, modals, tooltips, state dots, disclosures, segmented
 * controls, switches, tags, code blocks, and settings chrome all come from
 * `dsh-ui.ts` (`@deepseek-ai/dsh-client-ui-primitives/client`).
 *
 * @module all-agents-in-dsh/client/ui/primitives
 */

import type { MouseEvent, ReactNode } from 'react'
import { IconChevronDownOutlineRegular } from './dsh-ui.js'

/** Props shared by composer chip triggers. */
export interface ChipProps {
  /** Main label text (truncates with ellipsis). */
  readonly label?: string
  /** Effective-value text beside the label. */
  readonly value?: string
  /** Leading icon element (16px). */
  readonly icon?: ReactNode
  /** Show the rotating chevron (default true). */
  readonly chevron?: boolean
  /** Whether the chevron reads open (default false). */
  readonly open?: boolean
  /** Disabled state. */
  readonly disabled?: boolean
  /** Click handler. */
  readonly onClick?: (event: MouseEvent) => void
  /** Accessible label override (defaults to label + value). */
  readonly 'aria-label'?: string
  /** Native title tooltip. */
  readonly title?: string
  /** Extra class appended to `.aaid-chip`. */
  readonly className?: string
  /** Alternate label content when `label` does not fit the text prop. */
  readonly children?: ReactNode
}

/**
 * 28px composer chip trigger matching DSH's native tool-row control metrics.
 */
export function Chip({
  label,
  value,
  icon,
  chevron = true,
  open = false,
  disabled,
  onClick,
  title,
  className,
  children,
  'aria-label': ariaLabel,
}: ChipProps): ReactNode {
  const text = children ?? label
  return (
    <button
      type="button"
      className={className === undefined ? 'aaid-chip' : `aaid-chip ${className}`}
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-expanded={chevron ? open : undefined}
      aria-haspopup={chevron ? 'menu' : undefined}
      aria-label={ariaLabel ?? (label === undefined ? undefined : value === undefined ? label : `${label}: ${value}`)}
    >
      {icon !== undefined && <span className="aaid-chip-icon">{icon}</span>}
      {text !== undefined && <span className="aaid-label">{text}</span>}
      {value !== undefined && <span className="aaid-chip-value">{value}</span>}
      {chevron && (
        <span className="aaid-chip-chevron" data-aaid-open={open ? 'true' : 'false'}>
          <IconChevronDownOutlineRegular size={12} />
        </span>
      )}
    </button>
  )
}

/** Props of {@link Spinner}. */
export interface SpinnerProps {
  /** Accessible name for the loading region (default `Loading`). */
  readonly label?: string
  /** Extra class appended to `.aaid-spinner`. */
  readonly className?: string
}

/** Compact CSS spinner for loading states. */
export function Spinner({ label = 'Loading', className }: SpinnerProps): ReactNode {
  return (
    <span
      className={className === undefined ? 'aaid-spinner' : `aaid-spinner ${className}`}
      role="status"
      aria-label={label}
    />
  )
}
