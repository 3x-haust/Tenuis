import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EventStore } from './event-store'
import { MutationOperationSchema } from '../shared/protocol'

const nonce = (value: string) => value.padEnd(16, 'x')
const at = '2026-01-01T00:00:00.000Z'
const event = (seq: number, sessionId = 'session1') => ({
  protocolVersion: 1 as const,
  eventId: `event${sessionId}${seq}`,
  sessionId,
  seq,
  idempotencyKey: nonce(`key${sessionId}${seq}`),
  occurredAt: at,
  payload: seq === 1 ? { kind: 'session.started' as const, taskId: 'task1', connectionId: 'connection1' } : { kind: 'assistant.delta' as const, text: String(seq) }
})

function fixture(): { path: string, store: EventStore, dispose: () => void } {
  const directory = mkdtempSync(join(tmpdir(), '3xhaustdesktop-event-store-'))
  const path = join(directory, 'runtime.sqlite')
  const store = new EventStore(path)
  return { path, store, dispose: () => { store.close(); rmSync(directory, { recursive: true, force: true }) } }
}

describe('EventStore', () => {
  it('commits before acknowledgement and survives reopening', () => {
    const test = fixture()
    const commit = test.store.append(event(1))
    test.store.close()
    const reopened = new EventStore(test.path)
    expect(reopened.readFrame('session1', 1).events).toEqual([event(1)])
    expect(commit.event.eventId).toBe('eventsession11')
    reopened.close()
    rmSync(join(test.path, '..'), { recursive: true, force: true })
  })

  it('rejects duplicate identifiers and sequence gaps fail closed', () => {
    const test = fixture()
    try {
      test.store.append(event(1))
      expect(() => test.store.append(event(1))).toThrow()
      test.store.append(event(2, 'session2'))
      expect(() => test.store.readFrame('session2', 1)).toThrow(/gap/)
    } finally { test.dispose() }
  })

  it('atomically consumes exactly one registered approval decision and permits only exact replay', () => {
    const test = fixture()
    const digest = 'a'.repeat(64)
    const approval = { protocolVersion: 1 as const, approvalId: 'approval1', sessionId: 'session1', digest, targetRevision: digest, createdAt: at, expiresAt: '2026-01-01T00:01:00.000Z', operationIds: ['operation1'] }
    const claim = { protocolVersion: 1 as const, approvalId: approval.approvalId, sessionId: approval.sessionId, digest, targetRevision: digest, decision: 'approve' as const, decisionNonce: nonce('decision1'), idempotencyKey: nonce('idempotent1'), committedAt: at }
    try {
      expect(test.store.registerApproval(approval)).toEqual(approval)
      expect(test.store.consumeApprovalDecisionClaim(claim)).toEqual(claim)
      expect(test.store.consumeApprovalDecisionClaim(claim)).toEqual(claim)
      expect(() => test.store.consumeApprovalDecisionClaim({ ...claim, decision: 'reject' })).toThrow(/already consumed/)
      const pending = { ...approval, approvalId: 'approval2' }
      expect(test.store.registerApproval(pending)).toEqual(pending)
      expect(() => test.store.consumeApprovalDecisionClaim({ ...claim, approvalId: pending.approvalId, sessionId: 'other-session', decisionNonce: nonce('decision3') })).toThrow(/does not match/)
      expect(() => test.store.consumeApprovalDecisionClaim({ ...claim, approvalId: pending.approvalId, committedAt: pending.expiresAt, decisionNonce: nonce('decision4') })).toThrow(/expired/)
      test.store.close()
      const reopened = new EventStore(test.path)
      expect(reopened.consumeApprovalDecisionClaim(claim)).toEqual(claim)
      expect(() => reopened.consumeApprovalDecisionClaim({ ...claim, decisionNonce: nonce('decision2') })).toThrow(/already consumed/)
      reopened.close()
      rmSync(join(test.path, '..'), { recursive: true, force: true })
    } catch (error) {
      test.dispose()
      throw error
    }
  })
  it('globally reserves approval nonces and idempotency keys across reopening', () => {
    const test = fixture()
    const digest = 'a'.repeat(64)
    const approval = (approvalId: string) => ({ protocolVersion: 1 as const, approvalId, sessionId: 'session1', digest, targetRevision: digest, createdAt: at, expiresAt: '2026-01-01T00:01:00.000Z', operationIds: ['operation1'] })
    const firstApproval = approval('approval1')
    const firstClaim = { protocolVersion: 1 as const, approvalId: firstApproval.approvalId, sessionId: firstApproval.sessionId, digest, targetRevision: digest, decision: 'approve' as const, decisionNonce: nonce('decision1'), idempotencyKey: nonce('idempotent1'), committedAt: at }
    const nonceCollisionApproval = approval('approval2')
    const keyCollisionApproval = approval('approval3')
    const retryApproval = approval('approval4')
    try {
      test.store.registerApproval(firstApproval)
      test.store.registerApproval(nonceCollisionApproval)
      test.store.registerApproval(keyCollisionApproval)
      test.store.registerApproval(retryApproval)
      expect(test.store.consumeApprovalDecisionClaim(firstClaim)).toEqual(firstClaim)
      expect(() => test.store.consumeApprovalDecisionClaim({ ...firstClaim, approvalId: nonceCollisionApproval.approvalId })).toThrow(/decision_nonce.*already claimed/)
      expect(() => test.store.consumeApprovalDecisionClaim({ ...firstClaim, approvalId: keyCollisionApproval.approvalId, decisionNonce: nonce('decision3') })).toThrow(/idempotency_key.*already claimed/)
      const retryClaim = { ...firstClaim, approvalId: retryApproval.approvalId, decisionNonce: nonce('decision3'), idempotencyKey: nonce('idempotent4') }
      expect(test.store.consumeApprovalDecisionClaim(retryClaim)).toEqual(retryClaim)
      test.store.close()
      const reopened = new EventStore(test.path)
      expect(reopened.consumeApprovalDecisionClaim(firstClaim)).toEqual(firstClaim)
      expect(() => reopened.consumeApprovalDecisionClaim({ ...firstClaim, approvalId: nonceCollisionApproval.approvalId })).toThrow(/decision_nonce.*already claimed/)
      reopened.close()
      rmSync(join(test.path, '..'), { recursive: true, force: true })
    } catch (error) {
      test.dispose()
      throw error
    }
  })
  it('requires caller-observed recovery facts and verifies the exact persisted evidence bytes', () => {
    const test = fixture()
    const digest = 'a'.repeat(64)
    const mutation = MutationOperationSchema.parse({ operationId: 'operation1', projectId: 'project1', ownerId: 'account1', baseRevision: digest, targetRevision: digest, state: 'indeterminate' as const, files: [{ path: 'src/a.ts', state: 'modified' as const, beforeDigest: digest, afterDigest: digest }], digest })
    try {
      test.store.saveMutation(mutation)
      expect(() => test.store.issueRecoveryEvidence(mutation.operationId, { source: 'workspace-scan', observedAt: at })).toThrow()
      const evidence = test.store.issueRecoveryEvidence(mutation.operationId, { source: 'workspace-scan', observedAt: at, observedOutcome: 'applied', observedRevision: digest, effectDigest: digest, verdict: 'target-observed' })
      expect(test.store.verifyRecoveryEvidence(evidence, mutation)).toBe(true)
      expect(test.store.verifyRecoveryEvidence({ ...evidence, observedOutcome: 'reverted' }, mutation)).toBe(false)
      expect(test.store.transitionMutation(mutation.operationId, { from: 'indeterminate', to: 'applied', recoveryEvidence: evidence }, evidence).state).toBe('applied')
    } finally { test.dispose() }
  })

  it('returns bounded contiguous frames', () => {
    const test = fixture()
    try {
      for (let seq = 1; seq <= 257; seq++) test.store.append(event(seq, 'session3'))
      const frame = test.store.readFrame('session3', 1)
      expect(frame.events).toHaveLength(256)
      expect(frame.throughSeq).toBe(256)
    } finally { test.dispose() }
  })

  it('verifies blobs and deterministically rebuilds projection offsets', () => {
    const test = fixture()
    try {
      const blob = test.store.putBlob(Buffer.from('correct bytes'))
      test.store.database.prepare("UPDATE blobs SET content = X'00' WHERE digest = ?").run(blob.digest)
      expect(() => test.store.getBlob(blob.digest)).toThrow(/verification/)
      test.store.append(event(1, 'session4'))
      test.store.append(event(2, 'session4'))
      const first: number[] = []
      const second: number[] = []
      test.store.rebuildProjection('messages', 'session4', (durableEvent) => first.push(durableEvent.seq))
      test.store.rebuildProjection('messages', 'session4', (durableEvent) => second.push(durableEvent.seq))
      expect(second).toEqual(first)
      expect(test.store.getProjectionOffset('messages', 'session4')).toBe(2)
    } finally { test.dispose() }
  })
})
