/**
 * Copy for the pending-interaction seat.
 *
 * This surface owns its own namespace instead of extending `aaid`: the approval
 * seat is the one area whose wording has to be decided next to the card it
 * draws (submit/implement/switch-mode are card labels, not chat-row copy), and
 * a namespace per area keeps a reload of one area from republishing the whole
 * table.
 *
 * The card's own chrome (`reject`, `allowOnce`, `allowAlways`, `waiting`) is
 * NOT here: that text belongs to the shipped `approval` namespace and comes with
 * the reused factory component, which is the point of reusing it.
 *
 * @module all-agents-in-dsh/client/approval/locales
 */

import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'

/** Locale namespace owned by the pending-interaction seat. */
export const APPROVAL_NS = 'aaidApproval'

/**
 * Simplified Chinese dictionary, the key-set source of truth.
 *
 * `as const` keeps the keys literal so {@link AaidApprovalKey} can be derived and
 * the English table is then checked for completeness against it.
 */
export const zh = {
  'question.submit': '提交',
  'question.other': '其它答案（可选）',
  'question.multi': '可多选',
  'question.incomplete': '每个问题都要回答后才能提交。',

  'plan.implement': '实施计划',

  'mode.switch': '切换模式',
  'mode.danger': '危险',

  'answer.failed': '提交失败：{message}',

  'code.copy': '复制',
  'code.copied': '已复制',
  'code.title': '代码',
  'code.wrap': '自动换行',
  'code.unwrap': '取消自动换行',
  'markdown.footnotes': '脚注',

  'fallback.waiting': '等待你的决定',
  'fallback.allow': '允许一次',
  'fallback.always': '总是允许',
  'fallback.reject': '拒绝',
} as const

/** The namespace's key union (the approved key domain of `t`). */
export type AaidApprovalKey = keyof typeof zh

/** English dictionary, complete against {@link zh}. */
export const en: Record<AaidApprovalKey, string> = {
  'question.submit': 'Submit',
  'question.other': 'Other answer (optional)',
  'question.multi': 'Select all that apply',
  'question.incomplete': 'Answer every question before submitting.',

  'plan.implement': 'Implement plan',

  'mode.switch': 'Switch mode',
  'mode.danger': 'Dangerous',

  'answer.failed': 'Could not answer: {message}',

  'code.copy': 'Copy',
  'code.copied': 'Copied',
  'code.title': 'Code',
  'code.wrap': 'Wrap lines',
  'code.unwrap': 'No wrapping',
  'markdown.footnotes': 'Footnotes',

  'fallback.waiting': 'Waiting for your decision',
  'fallback.allow': 'Allow once',
  'fallback.always': 'Always allow',
  'fallback.reject': 'Reject',
}

/**
 * The translator seat this namespace's entries receive.
 *
 * Restated instead of `PropsLocale<typeof APPROVAL_NS>`: the facade's slot
 * registration is structural, so the component types its own copy domain.
 */
export type ApprovalTranslate = (key: AaidApprovalKey, params?: Record<string, unknown>) => string

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy owned by the pending-interaction seat. */
    aaidApproval: AaidApprovalKey
  }
}
