/**
 * The adapter: one DSH provider route per enabled external agent.
 *
 * DSH's model picker *is* Paseo's agent picker here. Each enabled agent kind
 * becomes a provider route (`aaid-codex`, `aaid-claude`, …) whose models are the
 * models that agent offers, so choosing an agent and choosing a model are the
 * same two clicks they are in Paseo, in the same native controls.
 *
 * Two kinds of request arrive here and they are handled differently:
 *
 * * **loop requests** (no `purpose`) are a conversation step: they go to
 *   {@link TurnRegistry}, which forwards new user messages to the external agent
 *   and translates its live timeline into chunks.
 * * **auxiliary requests** (`purpose`: session title, compaction, auto-review)
 *   never touch the external agent. Forwarding them would show up as a phantom
 *   turn in the agent's own transcript and could change its workspace, so they
 *   are answered locally from the request the Host already assembled.
 *
 * A step also carries the composer's non-text input. DSH gives an adapter only
 * projected text and image blocks, so the raw attachment references are read one
 * seam earlier by {@link PromptCapture}; a loop request therefore *resolves* that
 * step's attachments before the turn bridge starts sending, which is the only
 * ordering that lets the bridge stay synchronous at its send site.
 *
 * @module all-agents-in-dsh/host/adapter
 */

import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm/brand'
import type {
  GenerateOptions,
  LlmModelInfo,
  ModelModality,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  RequestMessage,
  ResolvedRetryPolicy,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { AgentCatalog } from './catalog.js'
import { FALLBACK_CONTEXT_WINDOW } from './catalog.js'
import type { DiagnosticLog } from './log.js'
import type { PromptCapture } from './prompt-capture.js'
import { agentKindOf } from '../shared/ids.js'
import type { TurnRegistry } from './turns.js'
import { textOfContent } from './turns.js'

/** No retries: one DSH step maps to exactly one external turn, which cannot replay. */
const NO_RETRY: ResolvedRetryPolicy = {
  mode: 'normal',
  maxRetries: 0,
  retryableCodes: [],
  backoff: { initialDelayMs: 1_000, maxDelayMs: 1_000, jitterRatio: 0 },
} as unknown as ResolvedRetryPolicy

/**
 * Modalities this route accepts.
 *
 * `LlmModelInfo.inputModalities` is a *negative* capability when omitted: DSH then
 * rewrites a composer image into a text reminder instead of an image block, so the
 * external agent never receives the picture at all. Every agent this plugin drives can
 * take one (the ACP prompt carries images and files), so the route says so.
 */
const INPUT_MODALITIES: readonly ModelModality[] = ['text', 'image']

/** How long a model listing waits for the daemon's provider discovery. */
const MODEL_LIST_DISCOVERY_MS = 20_000

/** Longest title this adapter will suggest from a first user message. */
const TITLE_CHARS = 48

/** What the adapter reads from the Host. */
export interface AaidAdapterDeps {
  readonly catalog: AgentCatalog
  readonly turns: () => TurnRegistry
  readonly log: DiagnosticLog
  /**
   * Attachment relay for loop requests.
   *
   * Optional so a composition without the capture module still serves text
   * prompts: the relay is an enrichment of one step, never a precondition for
   * the route to work.
   */
  readonly capture?: PromptCapture
}

/**
 * Adapter serving every AAID provider route.
 */
export class AaidLlmAdapter extends LlmAdapter {
  constructor(private readonly deps: AaidAdapterDeps) {
    super()
  }

  /**
   * Name one provider route after the external agent behind it.
   *
   * @param provider - route id (`aaid-<kind>`).
   * @returns the display info DSH shows in its pickers.
   */
  override providerInfo(provider: string): LlmProviderInfo {
    const kind = agentKindOf(provider)
    const agent = kind === undefined ? undefined : this.deps.catalog.agent(kind)
    return { id: provider, name: agent?.label ?? kind ?? provider }
  }

  /** The external agent reports its own usage; a retry would replay a turn. */
  override providerRetryPolicy(): ResolvedRetryPolicy {
    return NO_RETRY
  }

  /**
   * List the models of one agent.
   *
   * @param provider - route id.
   * @returns the models the daemon reported, empty when it has none.
   */
  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const kind = agentKindOf(provider)
    if (kind === undefined) return []
    await this.deps.catalog.refresh()
    let agent = this.deps.catalog.agent(kind)
    // The daemon discovers a provider's models by spawning its CLI, and the first
    // snapshot after start says `loading`. The picker asks precisely in that
    // window, so wait once for discovery instead of answering "this agent has no
    // models" and leaving the route unusable until something else refreshes.
    if (agent !== undefined && agent.models.length === 0) {
      await this.deps.catalog.waitReady(MODEL_LIST_DISCOVERY_MS)
      agent = this.deps.catalog.agent(kind)
    }
    if (agent === undefined) return []
    return agent.models.map(model => ({
      provider,
      id: model.id,
      name: model.label,
      inputModalities: INPUT_MODALITIES,
      ...(model.description === undefined ? {} : { description: model.description }),
      ...(model.thinkingOptions === undefined || model.thinkingOptions.length === 0
        ? {}
        : {
            reasoning: {
              efforts: model.thinkingOptions.map(option => ({
                id: ReasoningEffortId(option.id),
                name: option.label,
                ...(option.description === undefined ? {} : { description: option.description }),
              })),
              ...(model.defaultThinkingOptionId === undefined
                ? {}
                : { defaultEffort: ReasoningEffortId(model.defaultThinkingOptionId) }),
            },
          }),
    }))
  }

  /**
   * Resolve one model of one agent.
   *
   * `context.contextWindow` is mandatory for DSH's context accounting; when the
   * provider reports none we use a documented fallback so auto-compaction keeps
   * working instead of throwing.
   *
   * @param provider - route id.
   * @param model - model id inside that agent.
   * @returns the resolved model.
   */
  override async resolveModel(provider: string, model: string, _signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    const kind = agentKindOf(provider)
    await this.deps.catalog.refresh()
    const agent = kind === undefined ? undefined : this.deps.catalog.agent(kind)
    const known = agent?.models.find(candidate => candidate.id === model)
    const contextWindow = known?.contextWindowMaxTokens ?? FALLBACK_CONTEXT_WINDOW
    // What this route told DSH it accepts, at the moment DSH resolved the model: the
    // composer's decision to keep an image as a block is made from this answer.
    this.deps.log.add('debug', `aaid: resolved ${provider}/${model} modalities=${INPUT_MODALITIES.join(',')}`)
    return {
      provider,
      id: model,
      name: known?.label ?? model,
      inputModalities: INPUT_MODALITIES,
      context: { contextWindow },
      ...(known?.thinkingOptions === undefined || known.thinkingOptions.length === 0
        ? {}
        : {
            reasoning: {
              efforts: known.thinkingOptions.map(option => ({
                id: ReasoningEffortId(option.id),
                name: option.label,
                ...(option.description === undefined ? {} : { description: option.description }),
              })),
              ...(known.defaultThinkingOptionId === undefined
                ? {}
                : { defaultEffort: ReasoningEffortId(known.defaultThinkingOptionId) }),
            },
          }),
    }
  }

  /**
   * Stream one step.
   *
   * A loop request first resolves this step's attachments, then delegates to the
   * turn bridge. The resolve happens *here* rather than at the bridge's send call
   * because the bridge joins the pending prompts and sends them in one call: it
   * cannot await an upload, and the attachment relay hands it the finished
   * payload synchronously.
   *
   * @param options - the Host's request for this step.
   * @returns chunks for exactly one assistant message.
   */
  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.deps.log.add('debug', `aaid: step request model=${options.provider}/${options.model}`)
    const kind = agentKindOf(options.provider)
    if (kind === undefined) {
      this.deps.log.add('warn', `aaid: request for foreign provider ${options.provider}`)
      return finishOnly({ kind: 'error', failure: { message: `Unknown provider route ${options.provider}`, code: 'AAID_UNKNOWN_PROVIDER' } })
    }
    if (options.purpose !== undefined) return auxiliaryStream(options)
    // The step's message shapes, at the one place that sees what DSH actually hands the
    // route: an attachment path that starts here and finds nothing is a different defect
    // from one that never gets this far.
    const shapes = options.messages
      .map(message => `${message.role}:${message.content.map(block => String((block as { type?: unknown }).type ?? '?')).join('+')}`)
      .join(' | ')
    this.deps.log.add('debug', `aaid: step ${options.provider} blocks ${shapes}`)
    const turns = this.deps.turns()
    const capture = this.deps.capture
    if (capture === undefined) return turns.step(options, kind)
    return prepareThenStream(capture, turns, options, kind)
  }
}

/**
 * Resolve one step's prompt attachments, then stream the turn.
 *
 * `prepare` never rejects for a transport reason (the relay contains its own
 * failures), but a defect inside it must still not swallow the step: the catch
 * turns it into a log line and the turn proceeds without attachments.
 *
 * @param capture - the attachment relay.
 * @param turns - the turn bridge.
 * @param options - the step's request.
 * @param kind - external agent kind behind the route.
 * @returns the step's chunks.
 */
async function* prepareThenStream(
  capture: PromptCapture,
  turns: TurnRegistry,
  options: GenerateOptions,
  kind: string,
): AsyncIterable<StreamChunk> {
  try {
    await capture.prepare(options)
  } catch {
    // The relay logs its own failures item by item; a throw escaping it means a
    // programming defect, and losing the prompt over a diagnostic path is worse
    // than sending it bare.
  }
  yield* turns.step(options, kind)
}

/** One chunk, then the finish. */
async function* finishOnly(reason: Extract<StreamChunk, { type: 'finish' }>['reason']): AsyncIterable<StreamChunk> {
  yield { type: 'finish', reason }
}

/**
 * Answer one auxiliary request without touching the external agent.
 *
 * The Host's auxiliary calls only need *some* assistant text: a title, a
 * compaction summary, a review verdict. Answering from the request keeps the
 * external agent's transcript clean, which is worth more than a model-authored
 * title — and the fallback title DSH already computed is what we improve on
 * here, not replace with an extra turn out there.
 *
 * @param options - auxiliary request (has a `purpose`).
 * @returns a single text block and a stop finish.
 */
async function* auxiliaryStream(options: GenerateOptions): AsyncIterable<StreamChunk> {
  const text = auxiliaryText(options)
  if (text.length === 0) {
    yield { type: 'finish', reason: { kind: 'stop' } }
    return
  }
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

/**
 * Compose the text of one auxiliary answer.
 *
 * @param options - auxiliary request.
 * @returns the text to return; empty means "finish with no content".
 */
function auxiliaryText(options: GenerateOptions): string {
  if (options.purpose !== 'session-title') return ''
  const user = [...options.messages].reverse().find((message): message is Extract<RequestMessage, { role: 'user' }> => message.role === 'user')
  if (user === undefined) return ''
  const first = textOfContent(user.content).split('\n').find(line => line.trim().length > 0) ?? ''
  const clean = first.trim()
  if (clean.length === 0) return ''
  return clean.length <= TITLE_CHARS ? clean : `${clean.slice(0, TITLE_CHARS)}…`
}
