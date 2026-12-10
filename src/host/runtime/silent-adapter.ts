/**
 * The invisible `aaid` LLM adapter.
 *
 * AAID turns run through the preset-scoped `agent/pre-step` driver, never the
 * LLM loop, so no real answer is needed from this route. It only satisfies
 * two DSH preflights: image admission (`commands.ts:352`, which calls
 * `resolveModelInfo` and rejects only when modalities omit `'image'`) and
 * the native fallback step (`agent.ts:297-299`, which throws only when no
 * provider/model selection exists; `preStep` never calls `llm.stream`).
 * `listModels('aaid')` is pinned to `[]` — DSH drops empty catalog groups,
 * so no AAID row reaches the native selector or `/model`.
 *
 * @module all-agents-in-dsh/host/runtime/silent-adapter
 */

import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type {
  AdapterRegistrationHandle,
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  RequestMessage,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { SILENT_PROVIDER } from '../../shared/ids.js'

/** Display name of the silent route and of every resolved silent model. */
const PROVIDER_NAME = 'AAID internal'

/**
 * Fallback context window. `normalizeModelInfo` (`dsh-llm/src/index.ts:814`)
 * rejects a non-positive/non-integer value and DSH accounting expects one;
 * 200_000 matches the repo's legacy fallback. Never enforced against a real
 * prompt — no request is dispatched on this route.
 */
const DEFAULT_CONTEXT_WINDOW = 200_000

/** Output cap reported for the route (positive safe integer per `normalizeModelInfo:840`). */
const DEFAULT_MAX_TOKENS = 64

/** Longest title this adapter suggests; titles are single-line. */
const TITLE_MAX_CHARS = 60

/** Title used when there is no user-visible text to derive one from. */
const FALLBACK_TITLE = 'New session'

/** Modalities declared so image prompts are admitted (`commands.ts:353`). */
const INPUT_MODALITIES: readonly ('text' | 'image')[] = ['text', 'image']

/** Options for {@link SilentAaidAdapter} / {@link registerSilentAdapter}. */
export interface SilentAdapterOptions {
  /** Optional diagnostic logger; receives stream-skip decisions, never content. */
  readonly logger?: { readonly debug?: (message: string) => void; readonly warn?: (message: string) => void }
  /** Context window reported by `resolveModel` (positive integer, default 200_000). */
  readonly contextWindow?: number
}

/** Minimal `ctx.llm` face needed to register the silent adapter. */
export interface SilentAdapterHostContext {
  /** The LLM service owning adapter registration. */
  readonly llm: {
    /**
     * @param providers - every provider route this adapter serves.
     * @param adapter - the adapter that streams calls for those routes.
     * @returns the registration handle (disposer carrying `replace`).
     */
    registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle
  }
}

/** The invisible adapter behind the `aaid` route: stateless, network-free. */
export class SilentAaidAdapter extends LlmAdapter {
  private readonly logger: SilentAdapterOptions['logger']
  private readonly contextWindow: number

  /** @param options - optional logger and context-window override. */
  constructor(options?: SilentAdapterOptions) {
    super()
    const contextWindow = options?.contextWindow ?? DEFAULT_CONTEXT_WINDOW
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
      throw new Error(`silent-adapter: contextWindow must be a positive integer, got ${contextWindow}`)
    }
    this.logger = options?.logger
    this.contextWindow = contextWindow
  }

  /** @returns `{ id: 'aaid', name: 'AAID internal' }` for the registered route. */
  override providerInfo(_provider: string): LlmProviderInfo {
    return { id: SILENT_PROVIDER, name: PROVIDER_NAME }
  }

  /**
   * Always `[]` — the zero-leak guarantee. The route stays resolvable by
   * exact id via `resolveModel`; it is merely never advertised.
   * @returns an empty list, resolved immediately.
   */
  override listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([])
  }

  /**
   * Exact-route metadata for any model id. `normalizeModelInfo` requires a
   * non-empty `name`, positive-integer `contextWindow`, and positive
   * safe-integer `defaultMaxTokens`; declaring `['text', 'image']` admits
   * image prompts (`commands.ts:353`). No `reasoning` is declared, so a
   * requested effort is rejected rather than silently accepted.
   * @returns provider/model identity plus context and output-cap metadata.
   */
  override resolveModel(provider: string, model: string, _signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider: SILENT_PROVIDER,
      id: model,
      name: PROVIDER_NAME,
      inputModalities: INPUT_MODALITIES,
      context: { contextWindow: this.contextWindow },
      defaultMaxTokens: DEFAULT_MAX_TOKENS,
    })
  }

  /**
   * `purpose === 'session-title'`: one text block with a locally derived
   * title, then `finish/stop`. Any other purpose (compaction, auto-review,
   * ordinary): only `finish/stop`. The adapter boundary tolerates a stream
   * ending without a finish (`BlockAssembler.finish` defaults to `stop`),
   * but consumers fail closed on missing finishes/content (compaction
   * throws "no text summary", auto-review throws "no terminal finish"), so
   * an explicit empty `stop` is the graceful shape. Never calls an external
   * agent, never throws for a normal purpose. Honors `options.signal`
   * before and between chunks with `DOMException('aborted', 'AbortError')`.
   * @param options - the fully assembled request.
   * @returns the chunk stream, obeying the `StreamChunk` contract.
   */
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    throwIfAborted(options.signal)
    if (options.purpose !== 'session-title') {
      this.logger?.debug?.(`aaid silent adapter: finishing ${options.purpose ?? 'ordinary'} request with no content`)
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const title = titleFromMessages(options.messages)
    throwIfAborted(options.signal)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    throwIfAborted(options.signal)
    yield { type: 'text-delta', index: 0, text: title }
    throwIfAborted(options.signal)
    yield { type: 'block-end', index: 0, block: { type: 'text', text: title } }
    throwIfAborted(options.signal)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/**
 * Register the silent adapter for the `aaid` route. The handle is also tied
 * to the caller's fiber by `registerAdapter` itself. Register once at plugin
 * `apply` scope — the route is process-global but invisible (empty catalog).
 * @param ctx - context exposing the LLM service.
 * @param options - optional logger / context-window override.
 * @returns the adapter registration handle.
 */
export function registerSilentAdapter(
  ctx: SilentAdapterHostContext,
  options?: SilentAdapterOptions,
): AdapterRegistrationHandle {
  return ctx.llm.registerAdapter([SILENT_PROVIDER], new SilentAaidAdapter(options))
}

/** Structural face of the host's process-wide default-model service. */
interface AgentDefaultModelLike {
  /** Save the complete default model selection. */
  saveSelection(next: ModelSelection): Promise<void>
}

/** Marks the service instance this guard has already wrapped. */
const GUARDED = Symbol.for('all-agents-in-dsh.silent-adapter.guarded')

/** Cordis's symbol for unwrapping a traceable service proxy to its raw instance. */
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

/**
 * Prevent `provider === 'aaid'` from being persisted as the process-wide
 * default model (`agentDefaultModel.saveSelection` is deployment-wide).
 * Per-session `model/selection` facts are unaffected; only the global write
 * becomes a resolved no-op (the host's own "no config editor" shape).
 *
 * Placement: call once from the Host plugin's `apply`, next to
 * {@link registerSilentAdapter} — never from the preset scope. Wraps the
 * live instance in place (never replaces it: the host's `Volatile` config
 * references must stay host-owned or every dependent row bounces). Wrapped
 * via `ctx.effect`, so unloading restores the original descriptor; calling
 * twice no-ops. No-ops entirely when the service is absent.
 * @param ctx - the Host plugin context.
 * @returns a disposer restoring the original `saveSelection` (no-op if absent).
 */
export function installDefaultModelGuard(ctx: Context): () => void {
  const service = ctx.get('agentDefaultModel') as AgentDefaultModelLike | undefined
  if (service === undefined || typeof service.saveSelection !== 'function') return () => undefined
  const target = unwrapService(service)
  if (target === undefined || target[GUARDED] === true) return () => undefined
  const ownDesc = Object.getOwnPropertyDescriptor(target, 'saveSelection')
  if (ownDesc !== undefined && !('value' in ownDesc)) return () => undefined
  const original = ownDesc?.value ?? target.saveSelection
  if (typeof original !== 'function') return () => undefined

  let disposed = false
  const install = (): (() => void) => {
    if (target[GUARDED] === true) return () => undefined
    target[GUARDED] = true
    // Regular function: Cordis passes the caller's shadow as `this`;
    // `Reflect.apply` forwards it untouched to the host implementation.
    const wrapped = async function (this: unknown, next: ModelSelection): Promise<void> {
      if (next?.provider === SILENT_PROVIDER) return
      return Reflect.apply(original as (next: ModelSelection) => Promise<void>, this, [next])
    }
    target.saveSelection = wrapped
    return () => {
      if (disposed) return
      disposed = true
      if (target.saveSelection === wrapped) {
        if (ownDesc !== undefined) Object.defineProperty(target, 'saveSelection', ownDesc)
        else delete target.saveSelection
      }
      delete target[GUARDED]
    }
  }
  if (typeof ctx.effect === 'function') {
    let restore: (() => void) | undefined
    ctx.effect(() => {
      restore = install()
      return () => restore?.()
    }, 'all-agents-in-dsh: default-model guard')
    return () => restore?.()
  }
  return install()
}

/** Unwrap a Cordis traceable proxy to its raw instance record. */
function unwrapService(service: unknown): Record<string | symbol, unknown> | undefined {
  if (service === null || typeof service !== 'object') return undefined
  const raw = (service as Record<symbol, unknown>)[CORDIS_ORIGINAL]
  return (raw !== null && typeof raw === 'object' ? raw : service) as Record<string | symbol, unknown>
}

/** Throw `DOMException('aborted', 'AbortError')` when `signal` has aborted. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new DOMException('aborted', 'AbortError')
}

/**
 * Title from the most recent user-visible text. Only `user` messages count;
 * image-only messages are skipped (an earlier prompt may still name it).
 * @returns a single-line title of at most 60 chars, or `'New session'`.
 */
function titleFromMessages(messages: readonly RequestMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    const candidate = titleCandidate(textOfContent(message.content))
    if (candidate.length > 0) return candidate
  }
  return FALLBACK_TITLE
}

/** Join text blocks of one content value (tolerates string content at runtime). */
function textOfContent(content: RequestMessage['content']): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(text => text.length > 0)
    .join('\n')
}

/**
 * Reduce raw user text to a title candidate: unwrap executor JSON framing,
 * take the first non-empty line, collapse whitespace, bound to 60 chars
 * (ellipsis when truncated). Terminal-control stripping and UTF-8 byte
 * bounds stay with the title service's normalization.
 */
function titleCandidate(text: string): string {
  const line = unwrapTitleFraming(text).split(/\r?\n/u).map(item => item.trim()).find(item => item.length > 0) ?? ''
  const collapsed = line.replace(/\s+/gu, ' ').trim()
  if (collapsed.length === 0) return ''
  return collapsed.length <= TITLE_MAX_CHARS ? collapsed : `${collapsed.slice(0, TITLE_MAX_CHARS - 1)}…`
}

/**
 * Unwrap title-executor JSON framing: first-prompt sends
 * `Generate the session title … [{"seq":…,"text":"…"}]`, all-prompts sends
 * `Update the session title … {"currentTitle":…,"messages":[…]}`.
 * @returns the last framed message text, or the input unchanged.
 */
function unwrapTitleFraming(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith('Generate the session title') && !trimmed.startsWith('Update the session title')) return text
  const starts = [trimmed.indexOf('['), trimmed.indexOf('{')].filter(index => index >= 0)
  if (starts.length === 0) return text
  try {
    const framed = framedTexts(JSON.parse(trimmed.slice(Math.min(...starts))))
    return framed.length > 0 ? (framed[framed.length - 1] ?? text) : text
  } catch {
    return text
  }
}

/** Extract `text` fields from one framed title payload (array or object form). */
function framedTexts(parsed: unknown): string[] {
  const record = parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined
  const entries = Array.isArray(parsed) ? parsed : Array.isArray(record?.['messages']) ? record['messages'] as unknown[] : []
  return entries.flatMap(entry => {
    if (entry === null || typeof entry !== 'object') return []
    const text = (entry as { text?: unknown }).text
    return typeof text === 'string' ? [text] : []
  })
}
