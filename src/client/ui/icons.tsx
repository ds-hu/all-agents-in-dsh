/**
 * Minimal plugin-owned inline SVG glyphs without a 1:1 DSH primitive sprite.
 *
 * All standard UI icons (chevrons, check, close, branch, terminal, agents,
 * sliders, user, archive, trash, send, queue, refresh, layers) come from
 * `dsh-ui.ts`. Only the external-agent bot mark and rollback arrow remain
 * local so their semantics stay distinct from multi-agent and reload icons.
 *
 * @module all-agents-in-dsh/client/ui/icons
 */

import type { ReactNode, SVGProps } from 'react'

/** Props accepted by every local AAID icon. */
export type AaidIconProps = SVGProps<SVGSVGElement>

/** One icon component: props in, decorative SVG out. */
export type AaidIconComponent = (props: AaidIconProps) => ReactNode

function createIcon(children: ReactNode): AaidIconComponent {
  return function AaidIcon({
    width = 16,
    height = 16,
    viewBox = '0 0 16 16',
    'aria-hidden': ariaHidden = true,
    focusable = false,
    ...props
  }: AaidIconProps): ReactNode {
    return (
      <svg
        width={width}
        height={height}
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={ariaHidden}
        focusable={focusable}
        {...props}
      >
        {children}
      </svg>
    )
  }
}

/** Single external-agent bot glyph (sidebar marker, header badge, mark fallback). */
export const BotIcon = createIcon(
  <>
    <rect x="3" y="5" width="10" height="8" rx="2" />
    <path d="M8 5V2.8" />
    <circle cx="8" cy="2.4" r="0.7" fill="currentColor" stroke="none" />
    <circle cx="6" cy="9" r="0.8" fill="currentColor" stroke="none" />
    <circle cx="10" cy="9" r="0.8" fill="currentColor" stroke="none" />
    <path d="M6.2 11.4h3.6" />
  </>,
)

/** Counter-clockwise rollback arrow glyph (distinct from refresh/reload). */
export const RewindIcon = createIcon(
  <>
    <path d="M3.2 8a4.8 4.8 0 1 1 1.4 3.4" />
    <path d="M2.8 3.4v3.2h3.2" />
  </>,
)
