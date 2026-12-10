/**
 * The two glyphs the intake rows wear, plus the `+`-entry marker.
 *
 * Why hand-drawn and not the shared icon set: the set has no "slash command" and
 * no "skill" glyph, and the closest semantic matches (`shell`, `task`) would read
 * as tool kinds. A leading slash and a sparkle are the two marks a person already
 * knows from this vocabulary.
 *
 * Every glyph carries the acceptance marker for its row kind. A menu row owner
 * that only renders the component it was handed cannot be annotated otherwise:
 * the shipped slash menu builds its rows itself, so the row's *glyph* is the one
 * element this bundle controls inside it. The harness therefore reads
 * `[data-aaid-command-kind]` (with `data-aaid-command-name` where the row is ours)
 * rather than guessing at shipped class names.
 *
 * @module all-agents-in-dsh/client/intake/glyphs
 */

import type { ReactNode } from 'react'
import type { AaidGlyphProps } from './faces.js'

/**
 * Render one 14px glyph frame.
 *
 * @param props - size and class forwarded by the row owner.
 * @param kind - command or skill.
 * @param name - command name, when the row is rendered by this bundle.
 * @param children - the glyph's path data.
 * @returns the framed glyph.
 */
function framed(
  { size = 14, className }: AaidGlyphProps,
  kind: 'command' | 'skill',
  name: string | undefined,
  children: ReactNode,
): ReactNode {
  return (
    <span
      className={className}
      data-aaid-command-kind={kind}
      {...(name === undefined ? {} : { 'data-aaid-command-name': name })}
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', inlineSize: size, blockSize: size }}
    >
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
        {children}
      </svg>
    </span>
  )
}

/**
 * Leading-slash mark: the external agent's own slash commands.
 *
 * @param props - size and class forwarded by the row owner.
 * @returns the glyph.
 */
export function CommandGlyph(props: AaidGlyphProps): ReactNode {
  return framed(props, 'command', undefined, (
    <path
      d="M9.6 2.6 6.4 13.4"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  ))
}

/**
 * Sparkle mark: the agent's skills, which are prompts rather than commands.
 *
 * @param props - size and class forwarded by the row owner.
 * @returns the glyph.
 */
export function SkillGlyph(props: AaidGlyphProps): ReactNode {
  return framed(props, 'skill', undefined, (
    <path
      d="M8 1.8l1.15 3.05L12.2 6l-3.05 1.15L8 10.2 6.85 7.15 3.8 6l3.05-1.15L8 1.8zM12.4 9.4l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6L10.2 12l1.6-.6.6-1.6z"
      fill="currentColor"
    />
  ))
}

/**
 * The `+`-menu marker: a slash inside a box, i.e. "this opens the command list".
 *
 * `data-aaid-plus-agent-command` rides this glyph because the `+` menu is the
 * shipped slash menu once more — the contribution's own row is drawn by the
 * platform, and its icon is the only element the contribution supplies.
 *
 * @param props - size and class forwarded by the row owner.
 * @returns the glyph.
 */
export function AgentEntryGlyph({ size = 14, className }: AaidGlyphProps): ReactNode {
  return (
    <span
      className={className}
      data-aaid-plus-agent-command=""
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', inlineSize: size, blockSize: size }}
    >
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
        <rect x="2.1" y="3.1" width="11.8" height="9.8" rx="2.4" stroke="currentColor" strokeWidth="1.3" />
        <path d="M9.5 6 6.4 10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    </span>
  )
}
