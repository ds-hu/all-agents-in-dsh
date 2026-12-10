/**
 * Prompt attachments: carry the composer's images and files out to the external
 * agent instead of dropping them at the boundary.
 *
 * WHY THIS MODULE EXISTS. An AAID conversation is relayed, not generated: the
 * adapter forwards the person's words to the external agent over Paseo. DSH's
 * own attachment vocabulary does not survive that relay by itself —
 *
 * * a `FileBlock` never reaches an adapter at all: `@deepseek-ai/dsh-llm`
 *   projects every file to deterministic handle text (name, byte size, saved
 *   path) before the adapter is called, because no provider receives files
 *   natively, and
 * * an image survives as an `ImageBlock` only while the route declares the
 *   image modality; the external agent's own model decides that, not DSH.
 *
 * Either way the bytes are *references*, and the external agent runs in another
 * process with its own filesystem view, so passing the text along would hand it
 * a path it may not be able to read.
 *
 * WHERE THE REFS ARE READ. The `llm/stream` waterfall fires with the request the
 * Host assembled — before any projection — and its listeners wrap the adapter
 * dispatch (`dsh-llm` `streamWithRegistration`). Reading there is the only place
 * the durable `ImageBlock.attachment` / `FileBlock.attachment` references are
 * still structured; {@link PromptCapture.install} registers exactly that
 * listener and does nothing else with the stream (it never rewrites, delays or
 * vetoes it — `next()` is called unconditionally).
 *
 * WHY ONE RECORD PER SESSION, NOT A QUEUE KEYED BY STEP. A Session runs one step
 * at a time: the waterfall stores the capture for a step, and the adapter's
 * {@link PromptCapture.prepare} for *that same step* runs downstream of it in the
 * same dispatch, before the turn bridge sends anything. So "the most recent
 * capture of this Session" is exactly "this step's capture", and a queue would
 * only add a way to mis-pair a record with a later step. The record keeps a
 * timestamp so a step that never sent (a refused turn, a crashed run) cannot
 * hand its attachments to an unrelated prompt minutes later.
 *
 * WHY RESOLUTION IS EAGER AND SYNCHRONOUS-TO-READ. The send site lives in the
 * turn bridge, which must not gain an async hop: it joins the pending prompts
 * and sends them once. So the adapter resolves bytes *before* the step starts
 * ({@link PromptCapture.prepare}) and the bridge reads the finished payload with
 * {@link PromptCapture.outbound}. Nothing in the send path can await, which is
 * what keeps a failed upload from turning into a failed turn.
 *
 * NOTHING HERE IS LOAD-BEARING. A missing attachment service, an unreadable
 * reference, a daemon that refuses an upload, or an over-limit batch all degrade
 * to "the prompt goes without that item" plus one log line. Losing the text of a
 * message because its image could not be encoded would be a worse failure than
 * the one it reports.
 *
 * @module all-agents-in-dsh/host/prompt-capture
 */

import type { Context } from '@deepseek-ai/cordis'
import type { FileBlock, GenerateOptions, ImageBlock } from '@deepseek-ai/dsh-llm'
import type { DiagnosticLog } from './log.js'
import type { PaseoUploadedFile } from './paseo/model.js'

/** One raster the daemon accepts inline, base64-encoded. */
export interface PaseoWireImage {
  /** Canonical base64 of the normalized image bytes. */
  readonly data: string
  /** Verified media type (`image/png`, …). */
  readonly mimeType: string
}

/** One file the daemon now holds on its own filesystem, in wire shape. */
export interface PaseoWireFile extends PaseoUploadedFile {
  /** Discriminator the send request requires on every attached file. */
  readonly type: 'uploaded_file'
  /** Set for a file the daemon should hand the agent as an image. */
  readonly role?: 'image'
}

/** Everything one prompt carries besides its text. */
export interface PaseoPromptAttachments {
  /** Images sent inline with the prompt, in composer order. */
  readonly images?: readonly PaseoWireImage[]
  /** Files uploaded first and referenced afterwards, in composer order. */
  readonly attachments?: readonly PaseoWireFile[]
}

/**
 * What this module needs from the attachment service (`ctx.attachments`).
 *
 * Structural on purpose: the service is a Host platform package, and the plugin
 * only needs these three members — restating them keeps the plugin buildable
 * against a DSH line whose service class gained unrelated members.
 */
export interface CaptureAttachmentSource {
  /** Verified bytes of one normalized image reference. */
  readImage(ref: ImageBlock['attachment'], signal?: AbortSignal): Promise<{ data: Uint8Array }>
  /** Exact bytes of one verbatim file reference, in order. */
  readFileStream(ref: FileBlock['attachment'], signal?: AbortSignal): AsyncIterable<Uint8Array>
  /** Deployment image policy: how many images one message may carry, and how many bytes they may total. */
  readonly imageLimits: {
    readonly maxImagesPerMessage: number
    readonly maxMessageImageBytes: number
  }
}

/** What this module needs from the Paseo link: one upload call. */
export interface CaptureUploader {
  /** Stream one file into the daemon and return its handle. */
  uploadFile(input: { fileName: string; mimeType: string; bytes: Uint8Array }): Promise<PaseoUploadedFile>
}

/** What the capture reads from the Host. */
export interface PromptCaptureDeps {
  /**
   * Attachment service, read at use time.
   *
   * A getter rather than a value because the service may be provided after this
   * module is constructed (a headless profile with no composer mounts none), and
   * because "the deployment has no attachment service" must degrade per prompt —
   * never to a failed construction that takes the whole Host half down.
   */
  readonly attachments: () => CaptureAttachmentSource | undefined
  /** Paseo link used to place files on the daemon. */
  readonly link: CaptureUploader
  /** Diagnostic ring shared with the rest of the Host half. */
  readonly log: DiagnosticLog
}

/**
 * How long a captured reference set stays usable.
 *
 * A step's capture is consumed within the same dispatch, so this only bounds the
 * window in which a *failed* step could leave a record behind; one minute is far
 * longer than a dispatch and far shorter than a person's next prompt.
 */
const CAPTURE_TTL_MS = 60_000

/**
 * How long one step may spend encoding and uploading attachments.
 *
 * The send is the critical path of a turn — the person is waiting in front of a
 * spinner — so a slow daemon must not hold it: past this point the prompt leaves
 * without whatever had not finished.
 */
const PREPARE_TIMEOUT_MS = 20_000

/** How many Sessions may hold an unresolved capture at once (a leak bound, not a queue). */
const MAX_PENDING_SESSIONS = 64

/** One step's captured references, kept until the step consumes them. */
interface CapturedStep {
  /** When the request was seen; the freshness check reads this. */
  readonly at: number
  /** The images of that step's last user message. */
  readonly images: readonly ImageBlock[]
  /** The files of that step's last user message. */
  readonly files: readonly FileBlock[]
}

/** One resolved payload, remembered so a retried send still carries its attachments. */
interface ResolvedStep {
  /** The capture this payload was resolved from (`CapturedStep.at`). */
  readonly at: number
  /** The wire payload. */
  readonly payload: PaseoPromptAttachments
}

/**
 * Captures one step's prompt attachments and resolves them into Paseo wire shape.
 *
 * One instance per Host row; {@link install} owns the `llm/stream` listener and
 * every map is cleared by {@link dispose} so a plugin reload leaves nothing
 * behind.
 */
export class PromptCapture {
  /** Last capture per Session id. */
  private readonly steps = new Map<string, CapturedStep>()
  /** Last resolved payload per Session id, keyed by the capture it came from. */
  private readonly resolved = new Map<string, ResolvedStep>()
  private disposed = false

  constructor(private readonly deps: PromptCaptureDeps) {}

  /**
   * Register the request observer.
   *
   * The listener is a pure pass-through on the waterfall: it records, then hands
   * the stream to `next()` unchanged. A failure inside the recording is logged
   * and swallowed — a diagnostic side channel must never break a turn.
   *
   * @param ctx - Host context whose `llm` service dispatches the waterfall.
   * @returns the listener's disposer (owned by the caller's effect).
   */
  install(ctx: Context): () => void {
    return ctx.on('llm/stream', (options, next) => {
      try {
        this.observe(options)
      } catch (error) {
        this.deps.log.add('warn', `aaid: prompt capture failed for one request: ${describe(error)}`)
      }
      return next()
    })
  }

  /**
   * Resolve this step's attachments into wire shape.
   *
   * Called by the adapter before the turn bridge starts sending. Idempotent for
   * one capture: a retried step reuses the payload already resolved from it.
   *
   * @param options - the step's request (only identity and purpose are read).
   */
  async prepare(options: GenerateOptions): Promise<void> {
    if (this.disposed) return
    if (options.purpose !== undefined) return
    const sessionId = options.sessionId
    if (sessionId === undefined) return
    const captured = this.steps.get(sessionId)
    if (captured === undefined) {
      this.resolved.delete(sessionId)
      return
    }
    if (Date.now() - captured.at > CAPTURE_TTL_MS) {
      this.steps.delete(sessionId)
      this.resolved.delete(sessionId)
      return
    }
    const already = this.resolved.get(sessionId)
    if (already !== undefined && already.at === captured.at) return
    const deadline = AbortSignal.timeout(PREPARE_TIMEOUT_MS)
    // The step's own cancellation wins over the budget: a person who stopped the
    // turn must not keep waiting on an upload for this one.
    const signal = options.signal === undefined ? deadline : AbortSignal.any([deadline, options.signal])
    const payload = await this.resolve(captured, signal)
    if (this.disposed) return
    this.resolved.set(sessionId, { at: captured.at, payload })
  }

  /**
   * The payload the next send of this Session must carry.
   *
   * Not single-use: the bridge retries a send it could not accept, and a retry
   * that silently dropped the pictures would be worse than one that repeats an
   * upload. The entry is replaced by the next step's capture and expires with it.
   *
   * @param sessionId - DSH Session identity.
   * @returns the wire payload, or undefined when this step carries nothing.
   */
  outbound(sessionId: string): PaseoPromptAttachments | undefined {
    if (this.disposed) return undefined
    const entry = this.resolved.get(sessionId)
    if (entry === undefined) return undefined
    if (Date.now() - entry.at > CAPTURE_TTL_MS) {
      this.resolved.delete(sessionId)
      return undefined
    }
    return entry.payload
  }

  /** Drop every captured reference and resolved payload. */
  dispose(): void {
    this.disposed = true
    this.steps.clear()
    this.resolved.clear()
  }

  /**
   * Record the references of one request.
   *
   * Only the *last* user message is read: a relay forwards what was not forwarded
   * yet, and the step whose turn is starting is the last one. Historical user
   * messages already reached the agent with their own step.
   *
   * @param options - the request as the Host assembled it (pre-projection).
   */
  private observe(options: GenerateOptions): void {
    if (this.disposed) return
    if (options.purpose !== undefined) return
    const sessionId = options.sessionId
    if (sessionId === undefined) return
    const message = lastAttachedUserMessage(options)
    if (message === undefined) return
    const images: ImageBlock[] = []
    const files: FileBlock[] = []
    for (const block of message.content) {
      if (block.type === 'image') {
        // An offloaded image is one the Host already replaced with placeholder
        // text on this route; forwarding bytes it refused to send would smuggle
        // it past that decision.
        if (block.offloaded !== true) images.push(block)
        continue
      }
      if (block.type === 'file') files.push(block)
    }
    if (images.length === 0 && files.length === 0) {
      // The whole attachment path hangs off this one read: when it finds nothing the prompt
      // still goes out, so silence here is indistinguishable from an adapter that never
      // declared it accepts images. One line per step names the blocks that were seen.
      // The block *types* are the interesting part: a client that receives pictures under a
      // shape this loop does not know looks exactly like a client that received none.
      const shapes = options.messages
        .filter(message => message.role === 'user')
        .map(message => message.content.map(block => String((block as { type?: unknown }).type ?? '?')).join('+'))
        .join(' | ')
      this.deps.log.add('debug', `aaid: step for ${sessionId} carries no attachment block (user content: ${shapes})`)
      this.steps.delete(sessionId)
      return
    }
    this.deps.log.add('debug', `aaid: step for ${sessionId} carries ${String(images.length)} image(s), ${String(files.length)} file(s)`)
    this.steps.set(sessionId, { at: Date.now(), images, files })
    this.prune()
  }

  /** Keep the pending table bounded by dropping the oldest Sessions. */
  private prune(): void {
    if (this.steps.size <= MAX_PENDING_SESSIONS) return
    const oldest = [...this.steps.entries()]
      .sort((left, right) => left[1].at - right[1].at)
      .slice(0, this.steps.size - MAX_PENDING_SESSIONS)
    for (const [sessionId] of oldest) this.steps.delete(sessionId)
  }

  /**
   * Encode one capture into the daemon's wire shape.
   *
   * Every item is resolved independently so one unreadable reference costs that
   * item only. The deployment's image policy is applied here rather than at the
   * composer because the composer's limits describe what DSH's *own* providers
   * accept; the external agent's model is not that provider, but its limits are
   * the only ones the deployment declared.
   *
   * @param captured - the step's references.
   * @param signal - the step's deadline plus its own cancellation.
   * @returns the payload for this step (possibly empty).
   */
  private async resolve(captured: CapturedStep, signal: AbortSignal): Promise<PaseoPromptAttachments> {
    const images = await this.resolveImages(captured.images, signal)
    const files = await this.resolveFiles(captured.files, signal)
    return {
      ...(images.length === 0 ? {} : { images }),
      ...(files.length === 0 ? {} : { attachments: files }),
    }
  }

  /**
   * Encode the step's images within the deployment's per-message policy.
   *
   * @param blocks - image blocks in composer order.
   * @param signal - the step's upload deadline.
   * @returns the images the daemon accepts, in order.
   */
  private async resolveImages(blocks: readonly ImageBlock[], signal: AbortSignal): Promise<PaseoWireImage[]> {
    const source = this.deps.attachments()
    if (source === undefined) {
      if (blocks.length > 0) this.deps.log.add('warn', 'aaid: no attachment service is mounted; sending the prompt without its images')
      return []
    }
    const limits = source.imageLimits
    const out: PaseoWireImage[] = []
    let totalBytes = 0
    let dropped = 0
    for (const block of blocks) {
      if (out.length >= limits.maxImagesPerMessage) {
        dropped += 1
        continue
      }
      if (totalBytes + block.attachment.bytes > limits.maxMessageImageBytes) {
        dropped += 1
        continue
      }
      try {
        const stored = await source.readImage(block.attachment, signal)
        const base64 = Buffer.from(stored.data).toString('base64')
        out.push({ data: base64, mimeType: block.attachment.mediaType })
        totalBytes += block.attachment.bytes
      } catch (error) {
        dropped += 1
        this.deps.log.add('warn', `aaid: image ${block.attachment.attachmentId} could not be sent: ${describe(error)}`)
      }
    }
    if (dropped > 0) {
      this.deps.log.add(
        'warn',
        `aaid: ${dropped} image(s) dropped for this prompt (limit ${limits.maxImagesPerMessage} per message, `
        + `${limits.maxMessageImageBytes} bytes total); the prompt itself is sent`,
      )
    }
    return out
  }

  /**
   * Upload the step's files to the daemon and describe them for the send.
   *
   * @param blocks - file blocks in composer order.
   * @param signal - the step's upload deadline.
   * @returns the uploaded handles, in order.
   */
  private async resolveFiles(blocks: readonly FileBlock[], signal: AbortSignal): Promise<PaseoWireFile[]> {
    if (blocks.length === 0) return []
    const source = this.deps.attachments()
    if (source === undefined) {
      this.deps.log.add('warn', 'aaid: no attachment service is mounted; sending the prompt without its files')
      return []
    }
    const out: PaseoWireFile[] = []
    for (const block of blocks) {
      try {
        const bytes = await collect(source.readFileStream(block.attachment, signal))
        const mimeType = mimeOfName(block.attachment.name)
        const uploaded = await this.deps.link.uploadFile({ fileName: block.attachment.name, mimeType, bytes })
        out.push({
          type: 'uploaded_file',
          ...uploaded,
          ...(mimeType.startsWith('image/') ? { role: 'image' as const } : {}),
        })
      } catch (error) {
        this.deps.log.add('warn', `aaid: file "${block.attachment.name}" could not be sent: ${describe(error)}`)
      }
    }
    return out
  }
}

/**
 * The last user message of one request.
 *
 * @param options - the assembled request.
 * @returns that message, or undefined when the request carries no user turn.
 */
function lastAttachedUserMessage(
  options: GenerateOptions,
): Extract<GenerateOptions['messages'][number], { role: 'user' }> | undefined {
  // The newest user message is not always the one the person wrote: DSH appends its own
  // per-step reminders as user messages, so a picture the person attached rides an earlier
  // message than the last one. Reading only the last message meant every attachment was
  // reported as absent while DSH was carrying it the whole time.
  for (let at = options.messages.length - 1; at >= 0; at -= 1) {
    const message = options.messages[at]
    if (message === undefined) continue
    if (message.role !== 'user') continue
    const carries = message.content.some(block => block.type === 'image' || block.type === 'file')
    if (carries) return message
  }
  return undefined
}

/**
 * Read one stream to completion.
 *
 * File bytes are only ever consumed whole (an upload is one call), so the
 * streaming read is drained here rather than rewritten as a second API.
 *
 * @param stream - the attachment service's chunked read.
 * @returns the exact bytes, concatenated.
 */
async function collect(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of stream) {
    chunks.push(chunk)
    total += chunk.byteLength
  }
  const bytes = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

/**
 * Guess the media type of an attached file from its name.
 *
 * DSH stores verbatim files without a media type (a file is bytes, not a
 * format), while the daemon wants one for the agent's viewer. The table covers
 * what a coding-agent prompt actually carries; everything else goes as opaque
 * bytes, which every viewer treats as "download this".
 *
 * @param name - the sanitized display name.
 * @returns an IANA media type, never empty.
 */
function mimeOfName(name: string): string {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  const extension = dot < 0 ? '' : lower.slice(dot + 1)
  switch (extension) {
    case 'png': return 'image/png'
    case 'jpg':
    case 'jpeg': return 'image/jpeg'
    case 'webp': return 'image/webp'
    case 'gif': return 'image/gif'
    case 'svg': return 'image/svg+xml'
    case 'pdf': return 'application/pdf'
    case 'md':
    case 'markdown': return 'text/markdown'
    case 'txt':
    case 'log': return 'text/plain'
    case 'json': return 'application/json'
    case 'jsonc':
    case 'json5': return 'application/json'
    case 'yaml':
    case 'yml': return 'text/yaml'
    case 'toml': return 'text/plain'
    case 'csv': return 'text/csv'
    case 'html':
    case 'htm': return 'text/html'
    case 'css': return 'text/css'
    case 'xml': return 'application/xml'
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts': return 'text/typescript'
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs': return 'text/javascript'
    case 'py': return 'text/x-python'
    case 'rs': return 'text/rust'
    case 'go': return 'text/x-go'
    case 'java': return 'text/x-java-source'
    case 'sh':
    case 'bash':
    case 'zsh': return 'application/x-sh'
    case 'zip': return 'application/zip'
    case 'gz':
    case 'tgz': return 'application/gzip'
    default: return 'application/octet-stream'
  }
}

/**
 * Render any thrown value for one log line.
 *
 * @param error - the thrown value.
 * @returns a printable message.
 */
function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '[unrenderable thrown value]'
  }
}
