/**
 * Registry map for the five `paseo_*` tool cards.
 *
 * The client entry registers each entry under
 * `tool.call.toolview` with the wire name as the dispatch key and the
 * `aaid` locale (`locale: NS`), which is what puts the typed `t` seat on
 * the props. A keyed hit replaces DSH's generic row for that wire name;
 * unclaimed names keep the shipped generic card.
 *
 * @module all-agents-in-dsh/client/tools
 */

import { PaseoMcpView } from './paseo-mcp.js'
import { PaseoPlanView } from './paseo-plan.js'
import { PaseoSubagentView } from './paseo-subagent.js'
import { PaseoToolView } from './paseo-tool.js'
import { PaseoWorktreeView } from './paseo-worktree.js'
import type { PaseoToolViewComponent, PaseoToolWireName } from './types.js'

export { PaseoMcpView } from './paseo-mcp.js'
export { PaseoPlanView } from './paseo-plan.js'
export { PaseoSubagentView } from './paseo-subagent.js'
export { PaseoToolView } from './paseo-tool.js'
export { PaseoWorktreeView } from './paseo-worktree.js'
export { PaseoToolCardShell, summarizeJson, summarizeJsonLine } from './types.js'
export type {
  PaseoCallState,
  PaseoToolBlock,
  PaseoToolDisclosure,
  PaseoToolPhase,
  PaseoToolViewComponent,
  PaseoToolViewProps,
  PaseoToolWireName,
  PaseoUseDisclosure,
} from './types.js'

/**
 * The five Paseo-only wire names mapped to their tool cards, keyed exactly
 * as the DSH `tool.call.toolview` slot dispatches them.
 */
export const AAID_TOOL_VIEWS: Record<PaseoToolWireName, PaseoToolViewComponent> = {
  paseo_subagent: PaseoSubagentView,
  paseo_worktree_setup: PaseoWorktreeView,
  paseo_plan: PaseoPlanView,
  paseo_mcp: PaseoMcpView,
  paseo_tool: PaseoToolView,
}
