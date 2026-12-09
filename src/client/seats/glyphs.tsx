/**
 * Version-tolerant glyphs the seats need and the shared table does not cover.
 *
 * Why this exists next to `client/icons.tsx`: the shared `GLYPHS` table belongs
 * to another area (chat rows and tool cards) and states that area's vocabulary.
 * The composer seats need four glyphs that table does not carry — the model-data
 * glyph, the menu check, the drill chevron and the four permission-preset
 * glyphs — and adding them to the shared table would couple two areas through a
 * single enum. The probe itself is the same idea: the installed design system
 * exposes the same artwork under two naming generations (`…OutlineRegular` on
 * the current line, `…Outline14/16` before it), and importing either name
 * directly pins this bundle to one generation and breaks the other at runtime.
 *
 * A missing glyph degrades to nothing: a chip without its leading icon is
 * legible, a composer that throws while rendering is not.
 *
 * @module all-agents-in-dsh/client/seats/glyphs
 */

import type { ReactNode } from 'react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'

/** Minimal prop face every shipped glyph accepts. */
interface GlyphProps {
  readonly size?: number
  readonly className?: string
}

/** One shipped glyph component (possibly a memo/exotic component, hence not callable). */
type GlyphComponent = (props: GlyphProps) => ReactNode

/** The platform module table, probed by export name. */
const glyphTable = primitives as unknown as Readonly<Record<string, unknown>>

/**
 * Resolve the first exported glyph among candidate names.
 *
 * @param names - export names, newest generation first.
 * @returns the component, or undefined when this installation exports none.
 */
function resolveGlyph(names: readonly string[]): GlyphComponent | undefined {
  for (const name of names) {
    const candidate = glyphTable[name]
    if (typeof candidate === 'function' || (typeof candidate === 'object' && candidate !== null)) {
      return candidate as GlyphComponent
    }
  }
  return undefined
}

/**
 * Candidate export names per seat glyph, newest generation first.
 *
 * `data` marks the model seat's compact presentation (the composer row can hide
 * the text and leave the chip as an icon); `check`/`chevronRight` draw the
 * selected row and the drill affordance of the seats' own popover, which this
 * area renders itself; the four permission glyphs tint the native permission
 * chip's trigger and rows the way the shipped entry does.
 */
const SEAT_GLYPHS = {
  data: ['IconDataOutlineRegular', 'IconDataOutline16'],
  check: ['IconCheckOutlineRegular', 'IconCheckOutline16', 'IconCheckOutline14'],
  chevronRight: ['IconChevronRightOutlineRegular', 'IconChevronRightOutline14'],
  permissionReadOnly: ['PermissionIconReadOnlyRegular'],
  permissionWorkspaceWrite: ['PermissionIconWorkspaceWriteRegular'],
  permissionFullAccess: ['PermissionIconFullAccessRegular'],
  permissionAutoReview: ['PermissionIconAutoReviewRegular'],
} as const

/** One semantic seat glyph. */
export type SeatGlyphSlot = keyof typeof SEAT_GLYPHS

/**
 * Render one seat glyph.
 *
 * @param props - slot and pixel size.
 * @returns the glyph element, or null when the installation has no match.
 */
export function SeatGlyph({ slot, size = 16 }: {
  readonly slot: SeatGlyphSlot
  readonly size?: number
}): ReactNode {
  const Component = resolveGlyph(SEAT_GLYPHS[slot])
  if (Component === undefined) return null
  return <Component size={size} />
}
