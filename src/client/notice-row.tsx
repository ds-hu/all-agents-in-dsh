/**
 * Chat row for one notice about the external agent.
 *
 * Notices are the quiet end of the transcript: a model switch, a permission
 * prompt the agent hit, a mode change, or a connection failure. They render as
 * one inline line with a severity glyph, the message, and the notice's subject —
 * no card chrome, matching the shipped informational rows.
 *
 * @module all-agents-in-dsh/client/notice-row
 */

import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidNoticeKind, AaidNoticeLevel } from '../shared/events.js'
import { Glyph, type GlyphSlot } from './icons.js'
import type { AaidNoticeNode } from './kinds.js'
import type { AaidKey } from './locales.js'

/** Props of a notice row: its node plus the `aaid` locale seat. */
export type NoticeRowProps = {
  readonly node: AaidNoticeNode
} & PropsLocale<'aaid'>

/** Localized severity word per notice level (the glyph's accessible name). */
const LEVEL_KEY: Record<AaidNoticeLevel, AaidKey> = {
  info: 'notice.info',
  warning: 'notice.warning',
  error: 'notice.error',
}

/** Localized subject word per notice kind. */
const KIND_KEY: Record<AaidNoticeKind, AaidKey> = {
  connection: 'notice.connection',
  permission: 'notice.permission',
  model: 'notice.model',
  mode: 'notice.mode',
  thinking: 'notice.thinking',
  generic: 'notice.generic',
}

/**
 * Pick the severity glyph.
 *
 * @param level - notice severity.
 * @returns the glyph slot; info uses the neutral question-mark glyph so the row
 * still has a leading anchor when the installation has no info glyph.
 */
function levelGlyph(level: AaidNoticeLevel): GlyphSlot {
  switch (level) {
    case 'error': return 'failure'
    case 'warning': return 'warning'
    case 'info': return 'info'
  }
}

/**
 * Render one notice row.
 *
 * @param props - the assembled Chat node and the locale seat.
 * @returns the row.
 */
export function NoticeRow({ node, t }: NoticeRowProps) {
  const { level, kind, message } = node.data
  return (
    <div
      className="aaid-notice"
      data-kind="aaid-notice"
      data-level={level}
      data-notice={kind}
      data-aad-notice
      data-aad-notice-level={level}
    >
      <span className="aaid-notice-glyph" role="img" aria-label={t(LEVEL_KEY[level])}>
        <Glyph slot={levelGlyph(level)} size={14} />
      </span>
      <span className="aaid-notice-message">{message}</span>
      <span className="aaid-notice-kind">{t(KIND_KEY[kind])}</span>
    </div>
  )
}
