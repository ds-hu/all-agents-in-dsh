/**
 * PR 05 unit tests: unified source classification, attachment validation,
 * byte ceilings, MIME sniffing, duplicate filenames, upload cleanup, and
 * batch-level rejection without placeholder text or fake assistant bubbles.
 *
 * @module all-agents-in-dsh/test/input
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  EMBEDDED_ENGINE_MAX_IMAGE_BYTES,
  classifyMessageSource,
  prepareTurnInput,
  sniffRasterMimeType,
} from '../lib/host/runtime/input.js'
import { TurnDriver } from '../lib/host/runtime/turn-driver.js'
import { createDshEventCollector, createOrchestratableEngine } from './helpers.mjs'

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])

function makeUploader() {
  const uploaded = []
  const deleted = []
  let seq = 0
  return {
    uploaded,
    deleted,
    uploadFile: async (input) => {
      const id = `upload_${++seq}`
      uploaded.push({ id, ...input })
      return { id, fileName: input.fileName, mimeType: input.mimeType, size: input.bytes.byteLength, path: `/uploads/${id}/${input.fileName}` }
    },
    deleteUpload: async (id) => {
      deleted.push(id)
    },
  }
}

async function* singleChunk(bytes) {
  yield bytes
}

test('classifyMessageSource handles user, retry, internal, and missing/unverified sources safely', () => {
  assert.equal(classifyMessageSource({ id: '1', source: { kind: 'user' } }), 'user')
  assert.equal(classifyMessageSource({ id: '2', source: { kind: 'retry' } }), 'retry')
  assert.equal(classifyMessageSource({ id: '3', source: { kind: 'aaid-wake' } }), 'internal')
  assert.equal(classifyMessageSource({ id: '4', source: { kind: 'time-context' } }), 'internal')
  assert.equal(classifyMessageSource({ id: '5' }), 'unverified')
  assert.equal(classifyMessageSource({ id: '6', source: null }), 'unverified')
  assert.equal(classifyMessageSource({ id: '7', source: {} }), 'unverified')
  assert.equal(classifyMessageSource({ id: '8' }, { claimedByUser: true }), 'user')
})

test('sniffRasterMimeType detects PNG and JPEG headers', () => {
  assert.equal(sniffRasterMimeType(PNG_HEADER), 'image/png')
  assert.equal(sniffRasterMimeType(JPEG_HEADER), 'image/jpeg')
  assert.equal(sniffRasterMimeType(new Uint8Array([1, 2, 3])), undefined)
})

test('prepareTurnInput validates empty, corrupt, unreadable, duplicate filename, MIME mismatch, and actual-size overrun', async () => {
  const uploader = makeUploader()
  const reader = {
    readImage: async (ref) => {
      if (ref.attachmentId === 'mismatch') return { data: JPEG_HEADER }
      if (ref.attachmentId === 'overrun') return { data: new Uint8Array(EMBEDDED_ENGINE_MAX_IMAGE_BYTES + 1) }
      if (ref.attachmentId === 'unreadable') throw new Error('ENOENT')
      return { data: PNG_HEADER }
    },
    readFileStream: (ref) => {
      if (ref.name === 'empty.txt') return singleChunk(new Uint8Array(0))
      if (ref.name === 'unreadable.txt') return (async function* () { throw new Error('EACCES') })()
      return singleChunk(new TextEncoder().encode(`content:${ref.attachmentId}`))
    },
  }

  // Duplicate filenames deduplicate deterministically without overwriting.
  const dup = await prepareTurnInput([
    {
      id: 'm1',
      role: 'user',
      source: { kind: 'user' },
      content: [
        { type: 'file', attachment: { attachmentId: 'f1', name: 'notes.txt', bytes: 10 } },
        { type: 'file', attachment: { attachmentId: 'f2', name: 'notes.txt', bytes: 10 } },
      ],
    },
  ], { sessionId: 's1', signal: new AbortController().signal, reader, uploader })
  assert.equal(dup.failures.length, 0)
  assert.deepEqual(dup.attachments.map((a) => a.fileName), ['notes.txt', 'notes (2).txt'])
  assert.equal(uploader.deleted.length, 0)

  // Partial failure (good file + MIME mismatch) releases the uploaded temp file and reports both.
  const uploader2 = makeUploader()
  const partial = await prepareTurnInput([
    {
      id: 'm2',
      role: 'user',
      source: { kind: 'user' },
      content: [
        { type: 'file', attachment: { attachmentId: 'ok', name: 'good.txt', bytes: 10 } },
        { type: 'image', attachment: { attachmentId: 'mismatch', mediaType: 'image/png', bytes: JPEG_HEADER.byteLength } },
        { type: 'image', attachment: { attachmentId: 'overrun', mediaType: 'image/png', bytes: 128 } },
        { type: 'file', attachment: { attachmentId: 'e', name: 'empty.txt', bytes: 0 } },
        { type: 'file', attachment: null },
        { type: 'file', attachment: { attachmentId: 'u', name: 'unreadable.txt', bytes: 10 } },
      ],
    },
  ], { sessionId: 's1', signal: new AbortController().signal, reader, uploader: uploader2 })
  assert.equal(partial.attachments.length, 0)
  assert.equal(partial.images.length, 0)
  assert.equal(uploader2.uploaded.length, 1)
  assert.deepEqual(uploader2.deleted, ['upload_1'], 'unused upload must be cleaned up on batch failure')
  assert.ok(partial.failures.some((f) => f.reason.includes('media type mismatch')))
  assert.ok(partial.failures.some((f) => f.reason.includes('exceeds')))
  assert.ok(partial.failures.some((f) => f.reason.includes('empty')))
  assert.ok(partial.failures.some((f) => f.reason.includes('corrupt')))
  assert.ok(partial.failures.some((f) => f.reason.includes('EACCES')))
})

test('abort mid-read stops preparation and releases uploads created so far', async () => {
  const controller = new AbortController()
  const uploader = makeUploader()
  const reader = {
    readImage: async () => ({ data: PNG_HEADER }),
    readFileStream: (ref) => (async function* () {
      if (ref.attachmentId === 'second') {
        controller.abort()
        yield new Uint8Array(4)
        return
      }
      yield new Uint8Array(4)
    })(),
  }
  await assert.rejects(
    () => prepareTurnInput([
      {
        id: 'm1',
        role: 'user',
        source: { kind: 'user' },
        content: [
          { type: 'file', attachment: { attachmentId: 'first', name: 'a.txt', bytes: 4 } },
          { type: 'file', attachment: { attachmentId: 'second', name: 'b.txt', bytes: 4 } },
        ],
      },
    ], { sessionId: 's1', signal: controller.signal, reader, uploader }),
    (err) => err.name === 'AbortError',
  )
  assert.deepEqual(uploader.deleted, ['upload_1'])
})

test('TurnDriver refuses unverified source, preserves multi-message batches, skips empty output bubble, and blocks bad attachments', async () => {
  // 1. Unverified source refused without calling send.
  const c1 = createDshEventCollector()
  const e1 = createOrchestratableEngine({ collector: c1 })
  const d1 = new TurnDriver({
    ctx: c1.ctx, adapter: e1.adapter, bindings: c1.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: c1.logger, config: {}, ...c1.driverCallbacks,
  })
  c1.session.append('turn/start', { turn: 1 })
  await assert.rejects(
    () => d1.drive({
      agent: c1.agent, session: c1.session,
      messages: [{ id: 'u-mystery', role: 'user', content: [{ type: 'text', text: 'hidden?' }] }],
      turn: 1, step: 1, signal: new AbortController().signal,
    }),
    (err) => err.code === 'AAID_SOURCE_UNVERIFIED',
  )
  assert.equal(e1.sends.length, 0)

  // 2. Multi-message batch sends A (with file), B (plain text), C (image only, no placeholder text) in order without merging commands.
  const c2 = createDshEventCollector()
  let sentCount = 0
  const e2 = createOrchestratableEngine({
    collector: c2,
    sendReceipt: () => {
      sentCount += 1
      return { deliveryStatus: sentCount === 1 ? 'started' : 'queued', messageId: `p-${sentCount}` }
    },
  })
  const reader = {
    readImage: async () => ({ data: PNG_HEADER }),
    readFileStream: () => singleChunk(new TextEncoder().encode('file-body')),
  }
  const d2 = new TurnDriver({
    ctx: c2.ctx, adapter: e2.adapter, bindings: c2.bindings, attachments: reader,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: c2.logger, config: {}, ...c2.driverCallbacks,
  })
  c2.session.append('turn/start', { turn: 1 })
  const drive = d2.drive({
    agent: c2.agent, session: c2.session,
    messages: [
      { id: 'msg-a', role: 'user', source: { kind: 'user' }, content: [{ type: 'file', attachment: { attachmentId: 'fa', name: 'a.txt', bytes: 9 } }] },
      { id: 'msg-b', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '/review strict' }] },
      { id: 'msg-c', role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment: { attachmentId: 'ic', mediaType: 'image/png', bytes: PNG_HEADER.byteLength } }] },
    ],
    turn: 1, step: 1, signal: new AbortController().signal,
  })
  for (let i = 0; i < 20 && e2.sends.length < 3; i += 1) await new Promise((resolve) => setImmediate(resolve))
  e2.emit({ type: 'turn_completed', turnId: 't-empty' })
  await drive
  assert.equal(e2.sends.length, 3)
  assert.equal(e2.sends[0].opts.messageId, 'msg-a')
  assert.equal(e2.sends[0].opts.attachments?.length, 1)
  assert.equal(e2.sends[0].text, '')
  assert.equal(e2.sends[1].opts.messageId, 'msg-b')
  assert.equal(e2.sends[1].text, '/review strict')
  assert.equal(e2.sends[1].opts.attachments, undefined)
  assert.equal(e2.sends[2].opts.messageId, 'msg-c')
  assert.equal(e2.sends[2].opts.images?.length, 1)
  assert.equal(e2.sends[2].text, '', 'image-only message must not synthesize placeholder text')
  // Empty completed turn must not append a fake assistant message into DSH history.
  assert.equal(c2.session.events.some((e) => e.type === 'assistant/message'), false)

  // 3. Whitespace-only input sends nothing and adds no fake assistant bubble.
  const c3 = createDshEventCollector()
  const e3 = createOrchestratableEngine({ collector: c3 })
  const d3 = new TurnDriver({
    ctx: c3.ctx, adapter: e3.adapter, bindings: c3.bindings,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: c3.logger, config: {}, ...c3.driverCallbacks,
  })
  await d3.drive({
    agent: c3.agent, session: c3.session,
    messages: [{ id: 'ws', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '   \n\t  ' }] }],
    turn: 1, step: 1, signal: new AbortController().signal,
  })
  assert.equal(e3.sends.length, 0)
  assert.equal(c3.session.events.some((e) => e.type === 'assistant/message'), false)

  // 4. Corrupt attachment rejects send with AAID_ATTACHMENT_FAILED and zero fake bubbles.
  const c4 = createDshEventCollector()
  const e4 = createOrchestratableEngine({ collector: c4 })
  const d4 = new TurnDriver({
    ctx: c4.ctx, adapter: e4.adapter, bindings: c4.bindings, attachments: reader,
    interaction: { handleRequest: async () => ({ behavior: 'deny', message: 'no', interrupt: true }), cancel() {} },
    logger: c4.logger, config: {}, ...c4.driverCallbacks,
  })
  await assert.rejects(
    () => d4.drive({
      agent: c4.agent, session: c4.session,
      messages: [{ id: 'bad', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }, { type: 'file', attachment: null }] }],
      turn: 1, step: 1, signal: new AbortController().signal,
    }),
    (err) => err.code === 'AAID_ATTACHMENT_FAILED',
  )
  assert.equal(e4.sends.length, 0)
  assert.equal(c4.session.events.some((e) => e.type === 'assistant/message'), false)
})
