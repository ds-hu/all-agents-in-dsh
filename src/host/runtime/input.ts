/**
 * Pure message source classification and atomic input/attachment preparation
 * shared by `TurnDriver` (normal drive, mid-turn forward, provider switch)
 * and the preset inbox listener.
 *
 * Zero-injection & all-or-nothing rules:
 *   - Only verified `'user'` and `'retry'` sources leave the Host. Missing
 *     `source` is `'unverified'` unless the caller supplies explicit claim proof.
 *   - Non-empty user text is preserved verbatim (never trimmed).
 *   - Image size baseline is 10 MiB, clamped to the embedded engine's 5 MiB
 *     limit (no native photon-node resizer). File size limit is 25 MiB, max 10
 *     attachments per batch, 50 MiB total across the batch.
 *   - Streams are bounded by remaining budget and actual image byte lengths are
 *     re-checked after reading; raster magic-byte mismatches are rejected.
 *   - Duplicate filenames within a batch are deduplicated deterministically.
 *   - Any attachment failure aborts submission of the entire batch and releases
 *     unused temporary uploads created during preparation.
 *
 * @module all-agents-in-dsh/host/runtime/input
 */

import { basename, extname } from 'node:path'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type { PaseoSendOptions } from '../paseo/model.js'

/** Baseline image limit from the protocol contract (10 MiB). */
export const BASELINE_MAX_IMAGE_BYTES = 10 * 1024 * 1024
/** Embedded engine image ceiling without native resizing (5 MiB). */
export const EMBEDDED_ENGINE_MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** Single uploaded file ceiling (25 MiB). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024
/** Maximum number of images + files accepted in one prepared batch. */
export const MAX_ATTACHMENTS = 10
/** Maximum combined byte budget across all images + files in one batch (50 MiB). */
export const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024

/** Source classification returned for every DSH message entering AAID. */
export type MessageSourceClass = 'user' | 'retry' | 'internal' | 'unverified'

/** Image attachment wire shape sent to Paseo. */
export type PaseoWireImage = NonNullable<PaseoSendOptions['images']>[number]
/** File attachment wire shape sent to Paseo. */
export type PaseoWireAttachment = NonNullable<PaseoSendOptions['attachments']>[number]

type ImageRef = Extract<ContentBlock, { type: 'image' }>['attachment']
type FileRef = Extract<ContentBlock, { type: 'file' }>['attachment']

/** Attachment reader port satisfied by `ctx.attachments`. */
export interface TurnAttachmentReader {
  readImage(ref: ImageRef, signal?: AbortSignal): Promise<{ data: Uint8Array }>
  readFileStream(ref: FileRef, signal?: AbortSignal): AsyncIterable<Uint8Array>
}

/** Upload port satisfied by `PaseoClientAdapter`. */
export interface InputUploadPort {
  uploadFile(input: { fileName: string; mimeType: string; bytes: Uint8Array }): Promise<{
    readonly id: string
    readonly fileName: string
    readonly mimeType: string
    readonly size: number
    readonly path: string
  }>
  deleteUpload?(id: string): Promise<void>
}

/** One structured attachment failure reported without sending placeholder text. */
export interface AttachmentFailure {
  readonly messageId: string
  readonly name: string
  readonly reason: string
}

/** Frozen per-message payload preserving original order and message id. */
export interface PreparedMessageBatch {
  readonly messageId: string
  readonly source: 'user' | 'retry'
  readonly text: string
  readonly images: readonly PaseoWireImage[]
  readonly attachments: readonly PaseoWireAttachment[]
  readonly uploadedIds: readonly string[]
}

/** Result of preparing one claimed batch (or single forwarded message). */
export interface PreparedInput {
  /** Number of verified user/retry messages admitted. */
  readonly admitted: number
  /** Alias matching historical log wording. */
  readonly claimed: number
  /** Ordered list of all admitted DSH message ids. */
  readonly sourceMessageIds: readonly string[]
  /** First admitted message id (wire correlation fallback). */
  readonly firstMessageId: string | undefined
  /** Per-message payloads in original order so distinct commands are never merged. */
  readonly batches: readonly PreparedMessageBatch[]
  /** Combined verbatim text across batches (for diagnostics/single-message callers). */
  readonly text: string
  /** Combined images across batches. */
  readonly images: readonly PaseoWireImage[]
  /** Combined file attachments across batches. */
  readonly attachments: readonly PaseoWireAttachment[]
  /** Every temporary upload id created during this preparation (for cleanup on abort/error). */
  readonly uploadedIds: readonly string[]
  /** Structured failures across the entire batch; non-empty blocks submission. */
  readonly failures: readonly AttachmentFailure[]
  /** Internal injected source kinds rejected during preparation. */
  readonly rejectedSources: readonly string[]
  /** Number of messages rejected because source was missing or unverified. */
  readonly unverifiedCount: number
  /** True when at least one message lacked verifiable source metadata. */
  readonly hasUnverifiedSource: boolean
}

/** Options controlling {@link prepareTurnInput}. */
export interface PrepareTurnInputOptions {
  readonly sessionId: string
  readonly signal: AbortSignal
  readonly reader?: TurnAttachmentReader
  readonly uploader: InputUploadPort
  /** Lower engine/provider image byte limit (clamped to {@link BASELINE_MAX_IMAGE_BYTES}). */
  readonly maxImageBytes?: number
  /** Set of message ids whose user submission was explicitly recorded at claim time. */
  readonly verifiedClaimIds?: ReadonlySet<string>
  readonly onDebug?: (message: string) => void
  readonly onWarn?: (message: string) => void
}

/**
 * Safely classify a DSH message's origin without assuming `message.source` exists.
 *
 * Returns `'unverified'` when `source` or `source.kind` is absent/empty unless
 * `claimedByUser` proves the message came from an explicit user claim record.
 */
export function classifyMessageSource(
  message: unknown,
  opts?: { readonly claimedByUser?: boolean },
): MessageSourceClass {
  if (typeof message !== 'object' || message === null) return 'unverified'
  const rawSource = (message as { source?: unknown }).source
  if (typeof rawSource === 'object' && rawSource !== null) {
    const rawKind = (rawSource as { kind?: unknown }).kind
    if (rawKind === 'user') return 'user'
    if (rawKind === 'retry') return 'retry'
    if (typeof rawKind === 'string' && rawKind.trim().length > 0) return 'internal'
  }
  return opts?.claimedByUser === true ? 'user' : 'unverified'
}

/** Whether a claimed message carries a non-whitespace prompt or an attachment block. */
export function messageHasForwardableContent(message: UserMessage): boolean {
  if (!Array.isArray(message.content)) return false
  return message.content.some((block) =>
    (block.type === 'text' && block.text.trim().length > 0)
    || block.type === 'image'
    || block.type === 'file')
}

/** Format structured attachment failures into one user-facing diagnostic line. */
export function formatAttachmentFailures(failures: readonly AttachmentFailure[]): string {
  return failures.map((f) => `${f.name}: ${f.reason}`).join('; ')
}

/**
 * Best-effort raster magic-byte sniffer for catching declared/actual MIME mismatches.
 * Returns `undefined` for unrecognized/short synthetic buffers.
 */
export function sniffRasterMimeType(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.byteLength >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif'
  }
  if (bytes.byteLength >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp'
  }
  return undefined
}

/** Best-effort cleanup of unused temporary uploads created by a failed/aborted preparation. */
export async function releasePreparedUploads(
  uploader: InputUploadPort,
  uploadedIds: readonly string[],
  onWarn?: (message: string) => void,
): Promise<void> {
  if (uploadedIds.length === 0 || typeof uploader.deleteUpload !== 'function') return
  for (const id of uploadedIds) {
    try {
      await uploader.deleteUpload(id)
    } catch (error: unknown) {
      onWarn?.(`aaid: failed to delete unused upload ${id}: ${errorMessage(error)}`)
    }
  }
}

/** Normalize an image media type (`image/jpg` -> `image/jpeg`). */
function normalizeImageMimeType(raw: string): string {
  const lower = raw.trim().toLowerCase()
  return lower === 'image/jpg' ? 'image/jpeg' : lower
}

/** Deterministically rename duplicate filenames within one batch without overwriting. */
function uniqueFileName(rawName: string, used: Set<string>): string {
  const base = rawName.trim() || 'attachment'
  const lower = base.toLowerCase()
  if (!used.has(lower)) {
    used.add(lower)
    return base
  }
  const ext = extname(base)
  const stem = basename(base, ext)
  for (let index = 2; ; index += 1) {
    const candidate = `${stem} (${index})${ext}`
    const candidateLower = candidate.toLowerCase()
    if (!used.has(candidateLower)) {
      used.add(candidateLower)
      return candidate
    }
  }
}

/** Validate declared byte metadata before reading from disk/storage. */
function validateDeclaredBytes(
  rawBytes: unknown,
  maxBytes: number,
  totalBytes: number,
): string | undefined {
  if (rawBytes === undefined) return undefined
  if (typeof rawBytes !== 'number' || !Number.isSafeInteger(rawBytes) || rawBytes < 0) {
    return 'corrupt attachment size metadata'
  }
  if (rawBytes === 0) return 'empty attachment'
  if (rawBytes > maxBytes) return `attachment exceeds ${maxBytes} bytes limit`
  if (totalBytes + rawBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    return `batch exceeds ${MAX_TOTAL_ATTACHMENT_BYTES} bytes total limit`
  }
  return undefined
}

/** Read a file stream while enforcing both the single-file and remaining-batch byte ceilings. */
async function collectBounded(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of stream) {
    throwIfAborted(signal)
    total += chunk.byteLength
    if (total > maxBytes) throw new Error(`attachment exceeds ${maxBytes} bytes`)
    chunks.push(chunk)
  }
  if (total === 0) throw new Error('empty attachment')
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** File-name to media type fallback for uploaded attachments. */
function mimeTypeOf(name: string): string {
  const extension = extname(name).toLowerCase().slice(1)
  const table: Readonly<Record<string, string>> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
    svg: 'image/svg+xml', pdf: 'application/pdf', md: 'text/markdown', markdown: 'text/markdown',
    txt: 'text/plain', log: 'text/plain', json: 'application/json', jsonc: 'application/json', json5: 'application/json',
    yaml: 'text/yaml', yml: 'text/yaml', toml: 'text/plain', csv: 'text/csv',
    html: 'text/html', htm: 'text/html', css: 'text/css', xml: 'application/xml',
    ts: 'text/typescript', tsx: 'text/typescript', js: 'text/javascript', jsx: 'text/javascript', zip: 'application/zip',
  }
  return table[extension] ?? 'application/octet-stream'
}

/** Safe display label for an attachment block (tolerating corrupt refs). */
function attachmentDisplayName(block: ContentBlock & { type: 'image' | 'file' }): string {
  const ref = (block as { attachment?: unknown }).attachment
  if (typeof ref !== 'object' || ref === null) return block.type === 'image' ? 'image' : 'file'
  const record = ref as { name?: unknown; attachmentId?: unknown }
  if (typeof record.name === 'string' && record.name.trim().length > 0) return record.name
  if (typeof record.attachmentId === 'string' && record.attachmentId.trim().length > 0) return record.attachmentId
  return block.type === 'image' ? 'image' : 'file'
}

/** Clamp configured image ceiling to the baseline and handle invalid values safely. */
function resolveMaxImageBytes(override: number | undefined): number {
  if (override === undefined || !Number.isSafeInteger(override) || override <= 0) {
    return EMBEDDED_ENGINE_MAX_IMAGE_BYTES
  }
  return Math.min(BASELINE_MAX_IMAGE_BYTES, override)
}

/**
 * Prepare and validate all admitted messages in one batch before calling send.
 *
 * Guarantees:
 * - Freezes `sourceMessageIds` and preserves original message/block order.
 * - Rejects internal and unverified sources cleanly.
 * - On any attachment failure or abort, deletes temporary uploads created during
 *   this call and never synthesizes placeholder text.
 */
export async function prepareTurnInput(
  messages: readonly UserMessage[],
  options: PrepareTurnInputOptions,
): Promise<PreparedInput> {
  const { sessionId, signal, reader, uploader, verifiedClaimIds, onDebug, onWarn } = options
  const maxImageBytes = resolveMaxImageBytes(options.maxImageBytes)

  const sourceMessageIds: string[] = []
  const batches: PreparedMessageBatch[] = []
  const allImages: PaseoWireImage[] = []
  const allAttachments: PaseoWireAttachment[] = []
  const allUploadedIds: string[] = []
  const failures: AttachmentFailure[] = []
  const rejectedSources = new Set<string>()
  const usedFileNames = new Set<string>()
  let totalBytes = 0
  let totalCount = 0
  let unverifiedCount = 0

  try {
    for (const message of messages) {
      throwIfAborted(signal)
      const messageId = String(message.id)
      const sourceClass = classifyMessageSource(message, {
        claimedByUser: verifiedClaimIds?.has(messageId) === true,
      })
      if (sourceClass === 'internal') {
        const rawKind = (message as { source?: { kind?: unknown } }).source?.kind
        const label = typeof rawKind === 'string' ? rawKind : 'internal'
        if (!rejectedSources.has(label)) {
          rejectedSources.add(label)
          onDebug?.(`aaid: rejected injected message source "${label}" for ${sessionId}`)
        }
        continue
      }
      if (sourceClass === 'unverified') {
        unverifiedCount += 1
        onWarn?.(`aaid: rejected unverified message source for ${messageId} in ${sessionId}`)
        continue
      }

      sourceMessageIds.push(messageId)
      const textParts: string[] = []
      const msgImages: PaseoWireImage[] = []
      const msgAttachments: PaseoWireAttachment[] = []
      const msgUploadedIds: string[] = []

      const content = Array.isArray(message.content) ? message.content : []
      for (const block of content) {
        throwIfAborted(signal)
        if (block.type === 'text') {
          textParts.push(block.text)
          continue
        }
        if (block.type !== 'image' && block.type !== 'file') {
          onDebug?.(`aaid: dropped ${block.type} block from claimed content for ${sessionId}`)
          continue
        }

        const displayName = attachmentDisplayName(block)
        const ref = (block as { attachment?: unknown }).attachment
        if (typeof ref !== 'object' || ref === null) {
          failures.push({ messageId, name: displayName, reason: 'corrupt attachment reference' })
          continue
        }
        if (totalCount >= MAX_ATTACHMENTS) {
          failures.push({ messageId, name: displayName, reason: `too many attachments (limit ${MAX_ATTACHMENTS})` })
          continue
        }
        if (reader === undefined) {
          failures.push({ messageId, name: displayName, reason: 'no attachment service available' })
          continue
        }

        const maxForType = block.type === 'image' ? maxImageBytes : MAX_FILE_BYTES
        const declaredBytes = (ref as { bytes?: unknown }).bytes
        const metaError = validateDeclaredBytes(declaredBytes, maxForType, totalBytes)
        if (metaError !== undefined) {
          failures.push({ messageId, name: displayName, reason: metaError })
          continue
        }

        const remainingBudget = MAX_TOTAL_ATTACHMENT_BYTES - totalBytes
        const readLimit = Math.min(maxForType, remainingBudget)
        if (readLimit <= 0) {
          failures.push({ messageId, name: displayName, reason: `batch exceeds ${MAX_TOTAL_ATTACHMENT_BYTES} bytes total limit` })
          continue
        }

        try {
          if (block.type === 'image') {
            const imageRef = ref as ImageRef
            if (typeof imageRef.attachmentId !== 'string' || imageRef.attachmentId.trim().length === 0) {
              throw new Error('corrupt image reference')
            }
            const declaredMime = typeof imageRef.mediaType === 'string' && imageRef.mediaType.trim().length > 0
              ? normalizeImageMimeType(imageRef.mediaType)
              : ''
            if (declaredMime === '') {
              throw new Error('missing image media type')
            }
            const stored = await reader.readImage(imageRef, signal)
            throwIfAborted(signal)
            const actualBytes = stored.data.byteLength
            if (actualBytes === 0) throw new Error('empty image attachment')
            if (actualBytes > maxImageBytes) {
              throw new Error(`image exceeds ${maxImageBytes} bytes limit (${actualBytes} bytes)`)
            }
            if (totalBytes + actualBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
              throw new Error(`batch exceeds ${MAX_TOTAL_ATTACHMENT_BYTES} bytes total limit`)
            }
            const sniffed = sniffRasterMimeType(stored.data)
            if (sniffed !== undefined && sniffed !== declaredMime) {
              throw new Error(`media type mismatch (declared ${declaredMime}, actual ${sniffed})`)
            }
            const wireImage: PaseoWireImage = {
              data: Buffer.from(stored.data).toString('base64'),
              mimeType: declaredMime,
            }
            msgImages.push(wireImage)
            allImages.push(wireImage)
            totalBytes += actualBytes
            totalCount += 1
          } else {
            const fileRef = ref as FileRef
            if (typeof fileRef.name !== 'string' || fileRef.name.trim().length === 0) {
              throw new Error('corrupt file reference')
            }
            const uploadName = uniqueFileName(fileRef.name, usedFileNames)
            const bytes = await collectBounded(reader.readFileStream(fileRef, signal), readLimit, signal)
            throwIfAborted(signal)
            const mimeType = mimeTypeOf(fileRef.name)
            const uploaded = await uploader.uploadFile({ fileName: uploadName, mimeType, bytes })
            msgUploadedIds.push(uploaded.id)
            allUploadedIds.push(uploaded.id)
            throwIfAborted(signal)
            const wireFile: PaseoWireAttachment = {
              type: 'uploaded_file',
              id: uploaded.id,
              fileName: uploaded.fileName.length > 0 ? uploaded.fileName : uploadName,
              mimeType: uploaded.mimeType.length > 0 ? uploaded.mimeType : mimeType,
              size: uploaded.size > 0 ? uploaded.size : bytes.byteLength,
              path: uploaded.path,
            }
            msgAttachments.push(wireFile)
            allAttachments.push(wireFile)
            totalBytes += bytes.byteLength
            totalCount += 1
          }
        } catch (error: unknown) {
          if (signal.aborted || isAbortError(error)) throw error
          const reason = errorMessage(error)
          failures.push({ messageId, name: displayName, reason })
          onWarn?.(`aaid: attachment ${displayName} could not be sent for ${sessionId}: ${reason}`)
        }
      }

      const text = textParts.join('\n')
      batches.push({
        messageId,
        source: sourceClass,
        text,
        images: msgImages,
        attachments: msgAttachments,
        uploadedIds: msgUploadedIds,
      })
    }
  } catch (error: unknown) {
    // Abort or unexpected failure: never orphan temporary uploads from this batch.
    await releasePreparedUploads(uploader, allUploadedIds, onWarn)
    throw error
  }

  // All-or-nothing batch rule: if any attachment failed, release temporary uploads
  // so callers keep user input intact instead of partially sending or inventing placeholders.
  if (failures.length > 0) {
    await releasePreparedUploads(uploader, allUploadedIds, onWarn)
    return {
      admitted: sourceMessageIds.length,
      claimed: sourceMessageIds.length,
      sourceMessageIds,
      firstMessageId: sourceMessageIds[0],
      batches: [],
      text: '',
      images: [],
      attachments: [],
      uploadedIds: [],
      failures,
      rejectedSources: [...rejectedSources],
      unverifiedCount,
      hasUnverifiedSource: unverifiedCount > 0,
    }
  }

  const nonEmptyTexts = batches.map((b) => b.text).filter((t) => t.length > 0)
  return {
    admitted: sourceMessageIds.length,
    claimed: sourceMessageIds.length,
    sourceMessageIds,
    firstMessageId: sourceMessageIds[0],
    batches,
    text: nonEmptyTexts.join('\n\n'),
    images: allImages,
    attachments: allAttachments,
    uploadedIds: allUploadedIds,
    failures: [],
    rejectedSources: [...rejectedSources],
    unverifiedCount,
    hasUnverifiedSource: unverifiedCount > 0,
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('The turn was aborted.', 'AbortError')
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
