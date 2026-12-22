/**
 * Structural contracts shared by the Host coordinator, its RPC router and the
 * bootstrap module. Keeping them here means the coordinator file only holds
 * wiring, while each port's shape is documented next to its consumers.
 *
 * @module all-agents-in-dsh/host/host-contracts
 */

import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { DiagnosticLevel } from './log.js'

/** Input of one preset-scope `agent/pre-step` drive (CONTRACTS §2). */
export interface TurnDriveInput {
  readonly agent: Agent; readonly session: Session; readonly messages: readonly UserMessage[]
  readonly turn: number; readonly step: number; readonly signal: AbortSignal
  /** Captured DSH selection; retained for the port shape, never used as a Paseo route. */
  readonly modelSelection?: Readonly<ModelSelection>
}
export type { ConnectionState, SessionBindingState, TurnState } from '../shared/state-machines.js'
/** Phase-2 turn engine port; attached late via `attachTurnRuntime`. */
export interface TurnRuntimePort {
  drivePreStep(input: TurnDriveInput): Promise<'driven' | 'delegated'>
  forwardSteer(sessionId: string, message: UserMessage): Promise<void>
  forwardQueue(sessionId: string, message: UserMessage): Promise<void>
  interrupt(sessionId: string): Promise<void>
  closeSession(sessionId: string): void
  /** True only while the runtime's live `DriveContext` owns this Session. */
  isDriving(sessionId: string): boolean
}
/** One provider permission/question request handed to the interaction bridge. */
export interface PermissionRequestInput {
  readonly requestId: string; readonly kind?: 'tool' | 'plan' | 'question' | 'mode' | 'other'
  readonly title?: string; readonly detail?: string
  readonly questions?: readonly { readonly id: string; readonly question: string; readonly header?: string; readonly multiSelect?: boolean; readonly options?: readonly { readonly label: string; readonly description?: string }[] }[]
}
/** Answer of `InteractionPort.askPermission`; `deny` is the fail-closed default. */
export interface PermissionDecision { readonly behavior: 'allow' | 'deny' | 'always' | 'custom'; readonly optionId?: string; readonly text?: string; readonly selections?: Readonly<Record<string, readonly string[]>> }
/** Phase-2 `ctx.userQuestions.ask` bridge port; denies until attached. */
export interface InteractionPort {
  askPermission(sessionId: string, request: PermissionRequestInput): Promise<PermissionDecision>
  cancelInteraction(sessionId: string, interactionId: string): Promise<void>
  answerPending?(sessionId: string, answer: {
    readonly requestId: string; readonly optionId: string; readonly text?: string
    readonly selections?: Readonly<Record<string, readonly string[]>>
  }): Promise<void>
}
/** Subagent descriptor handed to the Phase-2 mirror. */
export interface SubagentDescriptorInput { readonly paseoSubagentId: string; readonly mode?: 'one-shot' | 'continuable'; readonly title?: string | null }
/** Handle of a mirrored DSH child Session. */
export interface AaidChildHandle { readonly childSessionId: string }
/** Phase-2 subagent mirror port; opens nothing until attached. */
export interface SubagentPort {
  openSubagent(sessionId: string, descriptor: SubagentDescriptorInput): Promise<AaidChildHandle | undefined>
  closeSubagent(sessionId: string, childSessionId: string): Promise<void>
}
/** One diagnostic row of `diagnostics()`. */
export interface AaidDiagnostic { readonly level: DiagnosticLevel; readonly message: string; readonly at: string }
/** Structural default-model service; the guard target (S21). */
interface AgentDefaultModelPort {
  currentSelection?(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  saveSelection(next: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }): Promise<void>
}
/** Native DSH fork ports, probed only when the user asks for a fork. */
interface SessionForkObservation {
  readonly header?: { readonly cwd?: string | undefined }
  readonly data: {
    fork(childId: SessionId, options: {
      readonly at: number
      readonly meta: Record<string, unknown>
    }): Promise<unknown>
  }
  readonly [Symbol.dispose]?: () => void
}
interface SessionQueryPort { observeSession(id: SessionId): Promise<SessionForkObservation> }
interface AgentPresetsPort {
  resolve(id?: string): Promise<{ readonly id: string }>
  mount(agentCtx: unknown, id: string): Promise<void>
}
interface AgentsPort { createFromData(data: unknown, options: unknown): Promise<unknown> }

