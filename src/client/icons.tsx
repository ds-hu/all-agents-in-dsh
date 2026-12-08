/**
 * Version-tolerant access to the shared icon set.
 *
 * Why this indirection instead of named imports: the browser half ships in its
 * own bundle and may only `require` the platform table, so the icons must be
 * imported as values — and the installed DSH client packages expose the same
 * glyphs under two naming generations (`IconApiOutlineRegular` in the current
 * line, `IconApiOutline14/16` before it). Importing either name directly pins
 * the bundle to one generation and breaks the other at runtime.
 *
 * So the module reads the platform table dynamically: each semantic slot lists
 * its candidate export names newest-first, and a missing glyph degrades to
 * nothing rather than failing the whole bundle.
 *
 * @module all-agents-in-dsh/client/icons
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
 * Candidate export names per semantic slot.
 *
 * Names are the current generation first and the previous `14`/`16` generation
 * second, so one bundle renders on either DSH line.
 */
export const GLYPHS = {
  plan: ['IconChecklistOutlineRegular', 'IconChecklistOutline14'],
  chevronDown: ['IconChevronDownOutlineRegular', 'IconChevronDownOutline14'],
  chevronUp: ['IconChevronUpOutlineRegular', 'IconChevronUpOutline14'],
  info: ['IconInfoOutlineRegular', 'IconQuestionOutline14'],
  warning: ['IconWarningOutlineRegular', 'IconWarningOutline16'],
  failure: ['IconCloseCircleFillRegular', 'IconWarningOutline16'],
  close: ['IconCloseOutlineRegular', 'IconCloseOutline16'],
  shell: ['IconApiOutlineRegular', 'IconApiOutline14'],
  read: ['IconBrowseOutlineRegular', 'IconBrowseOutline16'],
  edit: ['IconEditOutlineRegular', 'IconEditOutline16'],
  search: ['IconSearchOutlineRegular', 'IconSearchOutline16'],
  fetch: ['IconGlobeOutlineRegular', 'IconGlobeOutline14'],
  task: ['IconUsersOutlineRegular', 'IconUserOutline16'],
  generic: ['IconInspectOutlineRegular', 'IconQuestionOutline14'],
  agent: ['IconAgentPresetOutlineRegular', 'IconAgentPresetOutline16'],
} as const

/** One semantic glyph slot. */
export type GlyphSlot = keyof typeof GLYPHS

/**
 * Render one semantic glyph.
 *
 * @param props - slot, pixel size and optional extra class.
 * @returns the glyph element, or null when the installation has no match.
 */
export function Glyph({ slot, size = 16, className }: {
  readonly slot: GlyphSlot
  readonly size?: number
  readonly className?: string
}): ReactNode {
  const Component = resolveGlyph(GLYPHS[slot])
  if (Component === undefined) return null
  return <Component size={size} className={className} />
}
