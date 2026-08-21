import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  ApprovalDecisionClaimSchema,
  ApprovalSchema,
  DurableCommitSchema,
  DurableEventSchema,
  MutationOperationSchema,
  MutationRecoveryEvidenceSchema,
  validateMutationTransition,
  PROTOCOL_VERSION,
  RendererFrameSchema,
  type ApprovalDecisionClaim,
  type DurableEvent,
  type MutationOperation,
  type MutationRecoveryEvidence,
  type ProjectId,
  type RendererFrame
} from '../shared/protocol'

const SCHEMA_VERSION = 4
const MAX_FRAME_EVENTS = 256

type EventRow = { event_json: string }
type BlobRow = { content: Uint8Array }
type OffsetRow = { seq: number }
type OperationRow = { operation_json: string }
type RecoveryRow = { operation_id: string, evidence_json: string }
type ApprovalRow = { approval_json: string, decision_claim_json: string | null }
type ApprovalClaimRow = { approval_id: string, decision_claim_json: string }

export type StoredBlob = { digest: string, byteLength: number }
export type StoredCheckpoint = StoredBlob & { name: string, createdAt: string }
export type RecoveryEvidence = MutationRecoveryEvidence & { evidenceId: string }
export type RecoveryEvidenceObservation = Omit<MutationRecoveryEvidence, 'operationId' | 'baseRevision' | 'targetRevision' | 'operationDigest'>

/** The runtime-owned durable data plane. All public reads validate persisted data. */
export class EventStore {
  readonly database: DatabaseSync

  constructor(databasePath: string) {
    this.database = new DatabaseSync(databasePath)
    this.database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.migrate()
  }

  close(): void { this.database.close() }

  append(eventInput: unknown): ReturnType<typeof DurableCommitSchema.parse> {
    const event = DurableEventSchema.parse(eventInput)
    const committedAt = new Date().toISOString()
    const commitId = randomUUID()
    this.transaction(() => {
      this.database.prepare('INSERT INTO events (event_id, session_id, seq, idempotency_key, occurred_at, event_json, committed_at, commit_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(event.eventId, event.sessionId, event.seq, event.idempotencyKey, event.occurredAt, JSON.stringify(event), committedAt, commitId)
    })
    return DurableCommitSchema.parse({ protocolVersion: PROTOCOL_VERSION, event, committedAt, commitId })
  }

  readFrame(sessionId: string, fromSeq: number, limit = MAX_FRAME_EVENTS): RendererFrame {
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 1) throw new Error('frame sequence must be positive')
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_FRAME_EVENTS) throw new Error('frame limit must be between 1 and 256')
    const rows = this.database.prepare('SELECT event_json FROM events WHERE session_id = ? AND seq >= ? ORDER BY seq ASC LIMIT ?').all(sessionId, fromSeq, limit) as EventRow[]
    if (rows.length === 0) throw new Error('no events available at the requested sequence')
    const events = rows.map((row) => DurableEventSchema.parse(JSON.parse(row.event_json)))
    if (events[0]!.seq !== fromSeq || events.some((event, index) => event.seq !== fromSeq + index)) throw new Error('durable event stream contains a sequence gap')
    return RendererFrameSchema.parse({ protocolVersion: PROTOCOL_VERSION, sessionId, fromSeq, throughSeq: events.at(-1)!.seq, events })
  }

  getProjectionOffset(projectionName: string, sessionId: string): number {
    const row = this.database.prepare('SELECT seq FROM projection_offsets WHERE projection_name = ? AND session_id = ?').get(projectionName, sessionId) as OffsetRow | undefined
    return row?.seq ?? 0
  }

  setProjectionOffset(projectionName: string, sessionId: string, seq: number): void {
    if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('projection offset must be a non-negative integer')
    this.transaction(() => {
      this.database.prepare('INSERT INTO projection_offsets (projection_name, session_id, seq) VALUES (?, ?, ?) ON CONFLICT(projection_name, session_id) DO UPDATE SET seq = excluded.seq')
        .run(projectionName, sessionId, seq)
    })
  }

  /** Replays a session in durable order and atomically records the resulting offset. */
  rebuildProjection(projectionName: string, sessionId: string, apply: (event: DurableEvent) => void): void {
    if (typeof apply !== 'function') throw new Error('projection apply function is required')
    this.transaction(() => {
      const rows = this.database.prepare('SELECT event_json FROM events WHERE session_id = ? ORDER BY seq ASC').all(sessionId) as EventRow[]
      let expected = 1
      for (const row of rows) {
        const event = DurableEventSchema.parse(JSON.parse(row.event_json))
        if (event.seq !== expected++) throw new Error('cannot rebuild projection from a gapped event stream')
        apply(event)
      }
      const offset = expected - 1
      this.database.prepare('INSERT INTO projection_offsets (projection_name, session_id, seq) VALUES (?, ?, ?) ON CONFLICT(projection_name, session_id) DO UPDATE SET seq = excluded.seq')
        .run(projectionName, sessionId, offset)
    })
  }
  repairProjection(projectionName: string, sessionId: string, apply: (event: DurableEvent) => void): void {
    this.rebuildProjection(projectionName, sessionId, apply)
  }

  putBlob(content: Uint8Array): StoredBlob {
    const bytes = Buffer.from(content)
    const digest = sha256(bytes)
    this.transaction(() => {
      this.database.prepare('INSERT INTO blobs (digest, content, byte_length) VALUES (?, ?, ?) ON CONFLICT(digest) DO NOTHING').run(digest, bytes, bytes.byteLength)
    })
    return { digest, byteLength: bytes.byteLength }
  }

  getBlob(digest: string): Uint8Array {
    assertDigest(digest)
    const row = this.database.prepare('SELECT content FROM blobs WHERE digest = ?').get(digest) as BlobRow | undefined
    if (!row) throw new Error('blob not found')
    const content = Buffer.from(row.content)
    if (sha256(content) !== digest.toLowerCase()) throw new Error('blob digest verification failed')
    return content
  }

  putCheckpoint(name: string, content: Uint8Array): StoredCheckpoint {
    if (!name || name.length > 256) throw new Error('checkpoint name is required')
    const blob = this.putBlob(content)
    const createdAt = new Date().toISOString()
    this.transaction(() => {
      this.database.prepare('INSERT INTO checkpoints (name, digest, created_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET digest = excluded.digest, created_at = excluded.created_at').run(name, blob.digest, createdAt)
    })
    return { ...blob, name, createdAt }
  }

  getCheckpoint(name: string): StoredCheckpoint {
    const row = this.database.prepare('SELECT name, digest, created_at FROM checkpoints WHERE name = ?').get(name) as { name: string, digest: string, created_at: string } | undefined
    if (!row) throw new Error('checkpoint not found')
    const content = this.getBlob(row.digest)
    return { name: row.name, digest: row.digest, byteLength: content.byteLength, createdAt: row.created_at }
  }

  registerApproval(approvalInput: unknown): ReturnType<typeof ApprovalSchema.parse> {
    const approval = ApprovalSchema.parse(approvalInput)
    this.transaction(() => {
      this.database.prepare('INSERT INTO pending_approvals (approval_id, approval_json, decision_claim_json) VALUES (?, ?, NULL)')
        .run(approval.approvalId, JSON.stringify(approval))
    })
    return approval
  }

  /** Atomically compares and consumes one registered approval decision. */
  consumeApprovalDecisionClaim(claimInput: unknown): ApprovalDecisionClaim {
    const claim = ApprovalDecisionClaimSchema.parse(claimInput)
    return this.transaction(() => {
      const row = this.database.prepare('SELECT approval_json, decision_claim_json FROM pending_approvals WHERE approval_id = ?').get(claim.approvalId) as ApprovalRow | undefined
      if (!row) throw new Error('approval is not registered')
      const approval = ApprovalSchema.parse(JSON.parse(row.approval_json))
      if (Date.parse(approval.expiresAt) <= Date.parse(claim.committedAt)) throw new Error('approval has expired')
      if (claim.sessionId !== approval.sessionId || claim.digest !== approval.digest || claim.targetRevision !== approval.targetRevision) throw new Error('approval decision does not match the registered approval')
      if (row.decision_claim_json) {
        const committed = ApprovalDecisionClaimSchema.parse(JSON.parse(row.decision_claim_json))
        if (row.decision_claim_json === JSON.stringify(claim)) return committed
        throw new Error('approval decision was already consumed')
      }
      const claimJson = JSON.stringify(claim)
      this.claimApprovalDecisionValue('decision_nonce', claim.decisionNonce, claim.approvalId, claimJson)
      this.claimApprovalDecisionValue('idempotency_key', claim.idempotencyKey, claim.approvalId, claimJson)
      const result = this.database.prepare('UPDATE pending_approvals SET decision_claim_json = ? WHERE approval_id = ? AND decision_claim_json IS NULL')
        .run(claimJson, claim.approvalId)
      if (result.changes !== 1) throw new Error('approval decision was already consumed')
      return claim
    })
  }

  saveMutation(operationInput: unknown): MutationOperation {
    const operation = MutationOperationSchema.parse(operationInput)
    this.transaction(() => {
      this.database.prepare('INSERT INTO mutation_operations (operation_id, project_id, state, operation_json) VALUES (?, ?, ?, ?)').run(operation.operationId, operation.projectId, operation.state, JSON.stringify(operation))
    })
    return operation
  }

  getMutation(operationId: string): MutationOperation {
    const row = this.database.prepare('SELECT operation_json FROM mutation_operations WHERE operation_id = ?').get(operationId) as OperationRow | undefined
    if (!row) throw new Error('mutation operation not found')
    return MutationOperationSchema.parse(JSON.parse(row.operation_json))
  }

  listApplyingMutations(): MutationOperation[] {
    return (this.database.prepare("SELECT operation_json FROM mutation_operations WHERE state = 'applying' ORDER BY operation_id").all() as OperationRow[])
      .map((row) => MutationOperationSchema.parse(JSON.parse(row.operation_json)))
  }

  transitionMutation(operationId: string, transitionInput: unknown, evidence?: RecoveryEvidence): MutationOperation {
    let updated!: MutationOperation
    this.transaction(() => {
      const current = this.getMutation(operationId)
      const candidate = transitionInput && typeof transitionInput === 'object' && 'recoveryEvidence' in transitionInput
        ? (() => {
            const { evidenceId: _evidenceId, ...recoveryEvidence } = (transitionInput as { recoveryEvidence: RecoveryEvidence }).recoveryEvidence
            return { ...(transitionInput as object), recoveryEvidence }
          })()
        : transitionInput
      const transition = validateMutationTransition(candidate, current)
      if (current.state === 'indeterminate' && (!evidence || !this.verifyRecoveryEvidence(evidence, current))) {
        throw new Error('indeterminate recovery requires store-issued evidence')
      }
      if (transition.to === 'applying') {
        this.acquireProjectApplying(current.projectId, current.operationId)
      }
      updated = MutationOperationSchema.parse({ ...current, state: transition.to })
      this.database.prepare('UPDATE mutation_operations SET state = ?, operation_json = ? WHERE operation_id = ?').run(transition.to, JSON.stringify(updated), operationId)
      if (current.state === 'applying') {
        this.releaseProjectApplying(current.projectId, current.operationId)
      }
    })
    return updated
  }

  private acquireProjectApplying(projectId: ProjectId, operationId: string): void {
    this.database.prepare('INSERT INTO mutation_applying (project_id, operation_id) VALUES (?, ?)').run(projectId, operationId)
  }

  private releaseProjectApplying(projectId: ProjectId, operationId: string): void {
    const result = this.database.prepare('DELETE FROM mutation_applying WHERE project_id = ? AND operation_id = ?').run(projectId, operationId)
    if (result.changes !== 1) throw new Error('operation does not own project applying lock')
  }

  issueRecoveryEvidence(operationId: string, observationInput: unknown): RecoveryEvidence {
    const operation = this.getMutation(operationId)
    const observed = MutationRecoveryEvidenceSchema.parse({
      ...(observationInput as object),
      operationId: operation.operationId,
      baseRevision: operation.baseRevision,
      targetRevision: operation.targetRevision,
      operationDigest: operation.digest
    })
    const evidence: RecoveryEvidence = { evidenceId: randomUUID(), ...observed }
    this.transaction(() => {
      this.database.prepare('INSERT INTO recovery_evidence (evidence_id, operation_id, evidence_json) VALUES (?, ?, ?)').run(evidence.evidenceId, operationId, JSON.stringify(evidence))
    })
    return evidence
  }

  verifyRecoveryEvidence(evidence: RecoveryEvidence, operation: MutationOperation): boolean {
    const row = this.database.prepare('SELECT operation_id, evidence_json FROM recovery_evidence WHERE evidence_id = ?').get(evidence.evidenceId) as RecoveryRow | undefined
    if (!row || row.operation_id !== operation.operationId || row.evidence_json !== JSON.stringify(evidence)) return false
    const persisted = JSON.parse(row.evidence_json) as { evidenceId?: unknown } & Record<string, unknown>
    if (persisted.evidenceId !== evidence.evidenceId) return false
    const { evidenceId: _, ...storedInput } = persisted
    const stored = MutationRecoveryEvidenceSchema.parse(storedInput)
    return stored.operationId === operation.operationId && stored.baseRevision === operation.baseRevision && stored.targetRevision === operation.targetRevision && stored.operationDigest === operation.digest
  }

  markApplyingIndeterminate(): MutationOperation[] {
    const applying = this.listApplyingMutations()
    this.transaction(() => {
      for (const operation of applying) {
        const updated = MutationOperationSchema.parse({ ...operation, state: 'indeterminate' })
        this.database.prepare('UPDATE mutation_operations SET state = ?, operation_json = ? WHERE operation_id = ?').run('indeterminate', JSON.stringify(updated), operation.operationId)
      }
      this.database.prepare('DELETE FROM mutation_applying').run()
    })
    return applying.map((operation) => MutationOperationSchema.parse({ ...operation, state: 'indeterminate' }))
  }

  private migrate(): void {
    this.transaction(() => {
      this.database.exec('CREATE TABLE IF NOT EXISTS runtime_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);')
      const row = this.database.prepare("SELECT value FROM runtime_meta WHERE key = 'schema_version'").get() as { value: string } | undefined
      const version = row ? Number(row.value) : 0
      if (!Number.isInteger(version) || version > SCHEMA_VERSION) throw new Error('runtime database schema is newer than this runtime')
      if (version < 1) {
        this.database.exec(`
          CREATE TABLE events (event_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, seq INTEGER NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, occurred_at TEXT NOT NULL, event_json TEXT NOT NULL, committed_at TEXT NOT NULL, commit_id TEXT NOT NULL UNIQUE, UNIQUE(session_id, seq));
          CREATE TABLE projection_offsets (projection_name TEXT NOT NULL, session_id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(projection_name, session_id));
          CREATE TABLE blobs (digest TEXT PRIMARY KEY, content BLOB NOT NULL, byte_length INTEGER NOT NULL);
          CREATE TABLE checkpoints (name TEXT PRIMARY KEY, digest TEXT NOT NULL REFERENCES blobs(digest), created_at TEXT NOT NULL);
          CREATE TABLE mutation_operations (operation_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, state TEXT NOT NULL, operation_json TEXT NOT NULL);
          CREATE TABLE mutation_applying (project_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE REFERENCES mutation_operations(operation_id));
          CREATE TABLE recovery_evidence (evidence_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL REFERENCES mutation_operations(operation_id), evidence_json TEXT NOT NULL);
        `)
        this.database.prepare("INSERT INTO runtime_meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION))
      }
      if (version < 2) {
        this.database.exec('CREATE TABLE IF NOT EXISTS approval_nonce_claims (nonce TEXT PRIMARY KEY, approval_id TEXT NOT NULL, claimed_at TEXT NOT NULL);')
        this.database.prepare("INSERT INTO runtime_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(SCHEMA_VERSION))
      }
      if (version < 3) {
        this.database.exec('CREATE TABLE IF NOT EXISTS pending_approvals (approval_id TEXT PRIMARY KEY, approval_json TEXT NOT NULL, decision_claim_json TEXT);')
        this.database.prepare("INSERT INTO runtime_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(SCHEMA_VERSION))
      }
      if (version < 4) {
        this.database.exec(`
          CREATE TABLE approval_decision_claims (
            claim_kind TEXT NOT NULL CHECK(claim_kind IN ('decision_nonce', 'idempotency_key')),
            claim_value TEXT NOT NULL,
            approval_id TEXT NOT NULL REFERENCES pending_approvals(approval_id),
            decision_claim_json TEXT NOT NULL,
            PRIMARY KEY(claim_kind, claim_value)
          );
        `)
        const approvals = this.database.prepare('SELECT approval_id, decision_claim_json FROM pending_approvals WHERE decision_claim_json IS NOT NULL').all() as (ApprovalRow & { approval_id: string })[]
        for (const approval of approvals) {
          const claim = ApprovalDecisionClaimSchema.parse(JSON.parse(approval.decision_claim_json!))
          if (claim.approvalId !== approval.approval_id) throw new Error('committed approval decision does not match its approval')
          this.claimApprovalDecisionValue('decision_nonce', claim.decisionNonce, claim.approvalId, approval.decision_claim_json!)
          this.claimApprovalDecisionValue('idempotency_key', claim.idempotencyKey, claim.approvalId, approval.decision_claim_json!)
        }
        this.database.prepare("INSERT INTO runtime_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(SCHEMA_VERSION))
      }
    })
  }

  private claimApprovalDecisionValue(kind: 'decision_nonce' | 'idempotency_key', value: string, approvalId: string, claimJson: string): void {
    const existing = this.database.prepare('SELECT approval_id, decision_claim_json FROM approval_decision_claims WHERE claim_kind = ? AND claim_value = ?').get(kind, value) as ApprovalClaimRow | undefined
    if (existing) {
      if (existing.approval_id === approvalId && existing.decision_claim_json === claimJson) return
      throw new Error(`approval ${kind} was already claimed`)
    }
    this.database.prepare('INSERT INTO approval_decision_claims (claim_kind, claim_value, approval_id, decision_claim_json) VALUES (?, ?, ?, ?)')
      .run(kind, value, approvalId, claimJson)
  }

  private transaction<T>(work: () => T): T {
    this.database.exec('BEGIN IMMEDIATE')
    try { const result = work(); this.database.exec('COMMIT'); return result } catch (error) { this.database.exec('ROLLBACK'); throw error }
  }
}

function sha256(content: Uint8Array): string { return createHash('sha256').update(content).digest('hex') }
function assertDigest(digest: string): void { if (!/^[a-f0-9]{64}$/i.test(digest)) throw new Error('digest must be a SHA-256 hex digest') }
