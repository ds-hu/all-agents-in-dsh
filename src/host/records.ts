/**
 * The Session-log augmentation this bundle owns.
 *
 * A plugin record is the one durable way to put plugin data in a Session without
 * teaching the rest of the harness a new event type: it is ignorable on restore,
 * and `pluginRecordOf` reads it back with the payload type declared here.
 *
 * This file lives in the Host half, not in `shared/`, for two reasons that both
 * matter at build time:
 *
 * * only the Host writes and reads these records — the browser half matches them
 *   by their `plugin:` type string and needs no type merge;
 * * the browser half's TypeScript project must resolve every module any included
 *   file names, and a `declare module` for a package the browser never imports
 *   makes that project depend on a declaration graph it otherwise never touches.
 *
 * @module all-agents-in-dsh/host/records
 */

import type {
  AaidBindingRecord,
  AaidNoticeRecord,
  AaidPlanRecord,
  AaidTurnRecord,
} from '../shared/events.js'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Session ↔ external-agent binding, whole-value replace. */
    'plugin:all-agents-in-dsh/binding': AaidBindingRecord
    /** External agent's plan snapshot, whole-value replace. */
    'plugin:all-agents-in-dsh/plan': AaidPlanRecord
    /** One notice about the external agent or its connection, append-only. */
    'plugin:all-agents-in-dsh/notice': AaidNoticeRecord
    /** One completed external turn's usage and outcome. */
    'plugin:all-agents-in-dsh/turn': AaidTurnRecord
  }
}
