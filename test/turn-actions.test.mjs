/**
 * Unit tests for per-turn assistant-action helpers (`turn-actions-logic.ts`)
 * and composer approval selector/adapter (`approval-panel.tsx`).
 *
 * @module all-agents-in-dsh/test/turn-actions
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  boundaryForTurn,
  findHostBranchButton,
  HOST_BRANCH_LABELS,
  turnOfAssistantMessage,
} from '../.tmp/test-client/client/surfaces/turn-actions-logic.js'
import {
  AAID_APPROVAL_PREFIX,
  AaidApprovalPanel,
  selectAaidApproval,
} from '../.tmp/test-client/client/surfaces/approval-panel.js'

test('turnOfAssistantMessage resolves closing turn-tail nodes and rejects non-matches', () => {
  const nodes = new Map([
    ['u1', { kind: 'user', data: { turn: 1 } }],
    ['t1', { kind: 'turn-tail', data: { turn: 1, branchUnavailable: false, closing: { finalNode: { messageId: 'm1' } } } }],
    ['t2', { kind: 'turn-tail', data: { turn: 2, branchUnavailable: true, closing: { finalNode: { messageId: 'm2' } } } }],
    ['t-bad', { kind: 'turn-tail', data: { turn: 0, closing: { finalNode: { messageId: 'm0' } } } }],
    ['t-open', { kind: 'turn-tail', data: { turn: 3, closing: null } }],
  ])
  const snapshot = { nodes }

  assert.deepEqual(turnOfAssistantMessage(snapshot, 'm1'), { turn: 1, branchUnavailable: false })
  assert.deepEqual(turnOfAssistantMessage(snapshot, 'm2'), { turn: 2, branchUnavailable: true })
  assert.equal(turnOfAssistantMessage(snapshot, 'm0'), undefined)
  assert.equal(turnOfAssistantMessage(snapshot, 'missing'), undefined)
  assert.equal(turnOfAssistantMessage(snapshot, ''), undefined)
  assert.equal(turnOfAssistantMessage(undefined, 'm1'), undefined)
})

test('boundaryForTurn returns matching historical turn boundary or undefined', () => {
  const view = {
    turnBoundaries: [
      { dshTurn: 1, boundaryRef: 'b1', at: 10 },
      { dshTurn: 3, boundaryRef: 'b3', at: 30 },
    ],
  }
  assert.deepEqual(boundaryForTurn(view, 1), { dshTurn: 1, boundaryRef: 'b1', at: 10 })
  assert.deepEqual(boundaryForTurn(view, 3), { dshTurn: 3, boundaryRef: 'b3', at: 30 })
  assert.equal(boundaryForTurn(view, 2), undefined)
  assert.equal(boundaryForTurn(view, undefined), undefined)
  assert.equal(boundaryForTurn(undefined, 1), undefined)
})

test('findHostBranchButton probes only when a turn-tail exists and matches localized labels', () => {
  const queries = []
  const fakeButton = { tagName: 'BUTTON' }
  const docWithTail = {
    querySelector(selector) {
      queries.push(selector)
      if (selector === '[data-turn-tail]') return {}
      return selector.includes(HOST_BRANCH_LABELS[0]) && selector.includes(':not([data-aaid-fork])')
        ? fakeButton
        : null
    },
  }
  assert.equal(findHostBranchButton(docWithTail), fakeButton)
  assert.equal(queries.length, 2)

  const docWithoutTail = {
    querySelector(selector) {
      assert.equal(selector, '[data-turn-tail]')
      return null
    },
  }
  assert.equal(findHostBranchButton(docWithoutTail), null)
  assert.equal(findHostBranchButton(undefined), null)
})

test('selectAaidApproval matches only aaid-perm:* single approval-intent questions', () => {
  const validPending = {
    kind: 'question',
    key: 'q-1',
    questions: [{
      id: `${AAID_APPROVAL_PREFIX}req-1`,
      question: 'Run npm test?',
      detail: '```sh\nnpm test\n```',
      intent: {
        kind: 'approval',
        approve: 'Allow',
        reject: 'Deny',
        remember: { approve: 'Always allow', reject: 'Always deny' },
        subject: { name: 'npm test' },
      },
    }],
    snapshot: () => ({ channel: 'live', closed: false }),
    answer: async () => {},
  }

  const matched = selectAaidApproval({ pendingInteraction: validPending })
  assert.ok(matched !== null)
  assert.equal(matched.item.id, 'aaid-perm:req-1')

  // Reject non-approval intents, generic aaid-choice questions, and native approvals.
  assert.equal(selectAaidApproval({
    pendingInteraction: { ...validPending, questions: [{ ...validPending.questions[0], id: 'aaid-choice:req-1' }] },
  }), null)
  assert.equal(selectAaidApproval({
    pendingInteraction: { ...validPending, questions: [{ ...validPending.questions[0], intent: { kind: 'plan-review', approve: 'Go' } }] },
  }), null)
  assert.equal(selectAaidApproval({
    pendingInteraction: { ...validPending, kind: 'approval' },
  }), null)
  assert.equal(selectAaidApproval({}), null)
})

test('AaidApprovalPanel delegates to conversation.approval.card and answers original labels', async () => {
  const answered = []
  let capturedName
  let capturedProps
  const matched = selectAaidApproval({
    pendingInteraction: {
      kind: 'question',
      key: 'k-99',
      questions: [{
        id: 'aaid-perm:99',
        question: 'Write file?',
        detail: 'Write `a.ts`',
        intent: {
          kind: 'approval',
          approve: 'Allow once',
          reject: 'Deny once',
          remember: { approve: 'Always allow', reject: 'Always deny' },
          subject: { name: 'a.ts' },
        },
      }],
      snapshot: () => ({ channel: 'live', closed: false }),
      answer: async (payload) => { answered.push(payload) },
    },
  })
  assert.ok(matched !== null)

  AaidApprovalPanel({
    matched,
    renderFactorySlot: (name, props) => {
      capturedName = name
      capturedProps = props
      return 'card'
    },
  })

  assert.equal(capturedName, 'conversation.approval.card')
  assert.equal(capturedProps.requestKey, 'k-99')
  assert.equal(capturedProps.title, 'Write file?')
  assert.equal(capturedProps.description, 'Write `a.ts`')
  assert.deepEqual(capturedProps.subject, { name: 'a.ts' })
  assert.equal(capturedProps.allowLabel, 'Allow once')
  assert.equal(capturedProps.canAnswer(), true)

  await capturedProps.onAllow()
  await capturedProps.onReject()
  await capturedProps.remember.onAllow()
  await capturedProps.remember.onReject()
  assert.deepEqual(answered, [
    { answers: [{ id: 'aaid-perm:99', selected: ['Allow once'] }] },
    { answers: [{ id: 'aaid-perm:99', selected: ['Deny once'] }] },
    { answers: [{ id: 'aaid-perm:99', selected: ['Always allow'] }] },
    { answers: [{ id: 'aaid-perm:99', selected: ['Always deny'] }] },
  ])
})
