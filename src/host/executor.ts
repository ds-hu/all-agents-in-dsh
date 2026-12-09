/**
 * The AAID tool plane: DSH-native execution of calls the external agent has
 * **already made**.
 *
 * This is the piece that makes the native UI work. DSH only renders a tool card
 * when `ctx.tools.execute()` settles a real call, so the adapter emits
 * `tool-call` blocks and this executor settles them through the shared pipeline,
 * which is what appends the durable `tool/call` + `tool/result` events that every
 * native surface reads.
 *
 * Nothing here executes anything. Each synthetic tool's body awaits the outcome
 * the Paseo bridge already received for that exact `callId`; the external agent
 * is the only thing that ever ran the command, read the file, or applied the
 * edit. Double side effects are impossible by construction.
 *
 * The executor is mounted **inside the AAID agent preset**, so it only answers
 * calls in AAID sessions; a standard DSH session keeps the native executor.
 *
 * @module all-agents-in-dsh/host/executor
 */

import type { Context } from '@deepseek-ai/cordis'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import type {
  ToolBatchInput,
  ToolBatchResult,
  ToolDefinition,
  ToolExecution,
  ToolExecutionResult,
  ToolExecutor,
  ToolModelInput,
} from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline, executeToolBatch } from '@deepseek-ai/dsh-tools/pipeline'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  AAID_TOOL_NAMES,
  toolNameForMetaKind,
  type AaidToolMeta,
  type AaidToolName,
} from '../shared/tools.js'
import type { DiagnosticLog } from './log.js'
import type { TurnRegistry } from './turns.js'

/** What one synthetic call's canonical value carries out of execution. */
interface AaidToolValue {
  /** One-line model-facing text; also the collapsed card body. */
  readonly summary: string
  /** Display payload the browser cards narrow. */
  readonly meta: AaidToolMeta
  /** Whether the external call failed or was canceled. */
  readonly isError: boolean
}

/** Services the synthetic tools read at call time. */
export interface AaidToolEnvironment {
  /** The registry holding every Session's live external agent, when the Host is up. */
  turns(): TurnRegistry | undefined
  readonly log: DiagnosticLog
  /** Deployment cap on one batch's parallelism. */
  maxParallel(): number
}

/** Compact description per synthetic tool. Never sent to the external agent. */
const TOOL_DESCRIPTIONS: Record<AaidToolName, string> = {
  aaid_shell: 'A shell command the external coding agent ran in this workspace.',
  aaid_read: 'A file the external coding agent read.',
  aaid_edit: 'A file change the external coding agent applied.',
  aaid_write: 'A file the external coding agent wrote in full.',
  aaid_search: 'A search the external coding agent ran across files or the web.',
  aaid_fetch: 'A URL the external coding agent fetched.',
  aaid_task: 'A sub-agent or worktree step the external coding agent started.',
  aaid_tool: 'A tool call the external coding agent made that has no dedicated card.',
}

/** Loose argument schema: the agent's own arguments are opaque to us. */
function looseParameters(): Record<string, unknown> {
  return { type: 'object', additionalProperties: true, properties: {} }
}

/** Canonical value schema: our own shape, validated by the shared pipeline. */
function valueSchema(): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'meta', 'isError'],
    properties: {
      summary: { type: 'string' },
      meta: { type: 'object', additionalProperties: true },
      isError: { type: 'boolean' },
    },
  }
}

/**
 * Build one synthetic tool definition.
 *
 * The body never dispatches anything: it waits for the outcome the bridge
 * recorded for this exact call id. A missing outcome is a failure rather than a
 * retry, because re-running an external tool is exactly what must not happen.
 *
 * @param name - synthetic wire name.
 * @param env - Host services the body reads at call time.
 * @returns a registry-ready definition.
 */
function definitionFor(name: AaidToolName, env: AaidToolEnvironment): ToolDefinition {
  return {
    name,
    description: TOOL_DESCRIPTIONS[name],
    parameters: looseParameters(),
    output: {
      schema: valueSchema(),
      render(_args, value) {
        const payload = value as unknown as AaidToolValue
        return [{ type: 'text', text: payload.isError ? `Error: ${payload.summary}` : payload.summary }]
      },
      presentationMeta(_args, value) {
        const payload = value as unknown as AaidToolValue
        return payload.meta as unknown as JsonValue
      },
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const sessionId = exec.agent?.session?.id
      const external = sessionId === undefined ? undefined : env.turns()?.get(String(sessionId))
      if (external === undefined) {
        env.log.add('warn', `aaid: tool ${name} ran without a live external session`)
        return failure(name, 'The external agent is not attached to this Session any more.')
      }
      const outcome = await external.waitForTool(String(exec.callId), exec.signal)
      return {
        summary: summaryOf(outcome.content),
        meta: outcome.meta,
        isError: outcome.isError,
      } as unknown as JsonValue
    },
  }
}

/** One failed canonical value. */
function failure(name: AaidToolName, summary: string): JsonValue {
  return {
    summary,
    meta: { kind: 'generic', toolName: name, text: summary },
    isError: true,
  } as unknown as JsonValue
}

/** Flatten one tool result's content to a single line of text. */
function summaryOf(content: readonly { type: string; text?: string }[]): string {
  const text = content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
  return text.length === 0 ? 'done' : text
}

/**
 * Mark a call the external agent failed as a failed tool result.
 *
 * A tool's canonical value cannot say "this failed": the shared pipeline sets
 * `isError` from the dispatch outcome, so a body that merely returns
 * `{isError: true}` inside its value is recorded as a *successful* call with a
 * failure message — which is exactly what made a denied permission render as a
 * completed card. The two documented ways to fail (throwing, or blocking in
 * `tools/post-execute`) both discard the presentation `meta` every AAID card is
 * drawn from.
 *
 * An around-dispatch listener has neither problem: the pipeline normalizes its
 * result and keeps `meta`, so this wrapper is where the external agent's own
 * verdict becomes the durable `tool/result` verdict. It only ever looks at our
 * synthetic names, so an ordinary tool in the same scope is untouched.
 *
 * @param ctx - the preset scope's context that owns the synthetic tools.
 */
function promoteFailedValues(ctx: Context): void {
  ctx.on('tools/execute', (exec: ToolExecution, next: () => Promise<ToolExecutionResult>) =>
    next().then(result => promoteFailedResult(exec.name, result)))
}

/**
 * The pure half of {@link promoteFailedValues}, so the rule is testable without a
 * Cordis context.
 *
 * @param name - the wire name DSH dispatched.
 * @param result - the normalized dispatch result.
 * @returns the same result, or a failed one carrying the value's `meta`.
 */
export function promoteFailedResult(name: string, result: ToolExecutionResult): ToolExecutionResult {
  if (result.isError || !AAID_TOOL_NAMES.includes(name as AaidToolName)) return result
  const value = result.value as unknown as Partial<AaidToolValue>
  if (value.isError !== true) return result
  const summary = typeof value.summary === 'string' && value.summary.length > 0
    ? value.summary
    : 'the external call failed'
  return {
    content: [{ type: 'text', text: `Error: ${summary}` }],
    isError: true,
    ...value.meta === undefined ? {} : { meta: value.meta as unknown as JsonValue },
    error: {
      message: summary,
      info: { name: 'AaidExternalToolError', code: 'AAID_TOOL_FAILED' },
    },
  }
}

/**
 * Executor selected in every AAID session's preset scope.
 *
 * The pipeline is given a `get()` source, which is the documented seam for an
 * executor that owns the definitions it dispatches. Registry lookup is never
 * consulted, so a synthetic name can never resolve to a real DSH tool.
 */
export class AaidToolExecutor implements ToolExecutor {
  private readonly pipeline: ToolExecutionPipeline
  private readonly definitions: ReadonlyMap<string, ToolDefinition>

  /**
   * @param ctx - the preset scope's context; its lifetime bounds this executor.
   * @param env - Host services the tool bodies read.
   */
  constructor(ctx: Context, private readonly env: AaidToolEnvironment) {
    const definitions = new Map<string, ToolDefinition>()
    for (const name of AAID_TOOL_NAMES) definitions.set(name, definitionFor(name, env))
    this.definitions = definitions
    this.pipeline = new ToolExecutionPipeline(ctx, {
      get: candidate => definitions.get(candidate),
    })
    promoteFailedValues(ctx)
  }

  /**
   * Advertise the tools DSH may offer the model.
   *
   * @param tools - the visible registry tools of this scope (always empty in the
   *   AAID preset, which mounts no first-party tools).
   * @returns the model-facing schema list.
   */
  describe(tools: readonly ToolDefinition[]): ToolModelInput {
    return { schemas: tools.map(definition => projectToolSchema(definition, false)) }
  }

  /**
   * Settle one batch of external calls.
   *
   * @param input - the batch the Agent loop handed over.
   * @returns the settlement, including every call's result.
   */
  execute(input: ToolBatchInput): Promise<ToolBatchResult> {
    return executeToolBatch(input, this.pipeline, () => this.env.maxParallel())
  }
}

/** The wire names this executor can answer, for diagnostics and tests. */
export function aaidToolNames(): readonly AaidToolName[] {
  return AAID_TOOL_NAMES
}

/** Re-export the meta→name map so the Host has one source of truth. */
export { toolNameForMetaKind }
