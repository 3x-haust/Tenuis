import {
  MutationOperationSchema,
  validateMutationTransition,
  type MutationOperation,
  type MutationOperationState
} from '../shared/protocol'
import { EventStore, type RecoveryEvidence, type RecoveryEvidenceObservation } from './event-store'

export type RecoverySource = RecoveryEvidence['source']

/**
 * Coordinates project mutations over the runtime WAL. It deliberately has no
 * filesystem or Electron dependency: callers apply bytes only after the WAL
 * transition to `applying` is durable.
 */
export class MutationCoordinator {
  constructor(private readonly store: EventStore) {
    this.store.markApplyingIndeterminate()
  }

  register(operationInput: unknown): MutationOperation {
    const operation = MutationOperationSchema.parse(operationInput)
    for (const file of operation.files) {
      if (file.beforeDigest) this.store.getBlob(file.beforeDigest)
      if (file.afterDigest) this.store.getBlob(file.afterDigest)
    }
    return this.store.saveMutation(operation)
  }

  get(operationId: string): MutationOperation { return this.store.getMutation(operationId) }

  /** Persists exclusive project ownership before callers touch the workspace. */
  beginApplying(operationId: string): MutationOperation {
    return this.transition(operationId, 'applying')
  }

  finish(operationId: string, state: Extract<MutationOperationState, 'applied' | 'failed'>): MutationOperation {
    return this.transition(operationId, state)
  }

  issueRecoveryEvidence(operationId: string, observation: RecoveryEvidenceObservation): RecoveryEvidence {
    const operation = this.store.getMutation(operationId)
    if (operation.state !== 'indeterminate') throw new Error('recovery evidence is only valid for indeterminate operations')
    return this.store.issueRecoveryEvidence(operationId, observation)
  }

  resume(operationId: string, evidence: RecoveryEvidence): MutationOperation {
    return this.transition(operationId, 'applying', evidence)
  }

  recover(operationId: string, state: Extract<MutationOperationState, 'applied' | 'failed' | 'reverted'>, evidence: RecoveryEvidence): MutationOperation {
    return this.transition(operationId, state, evidence)
  }

  scanApplying(): MutationOperation[] { return this.store.markApplyingIndeterminate() }

  private transition(operationId: string, to: MutationOperationState, evidence?: RecoveryEvidence): MutationOperation {
    const operation = this.store.getMutation(operationId)
    const recoveryEvidence = evidence && {
      observedAt: evidence.observedAt,
      operationId: evidence.operationId,
      baseRevision: evidence.baseRevision,
      targetRevision: evidence.targetRevision,
      operationDigest: evidence.operationDigest,
      source: evidence.source,
      observedOutcome: evidence.observedOutcome,
      observedRevision: evidence.observedRevision,
      effectDigest: evidence.effectDigest,
      receiptDigest: evidence.receiptDigest,
      verdict: evidence.verdict
    }
    const transition = validateMutationTransition({ from: operation.state, to, ...(recoveryEvidence ? { recoveryEvidence } : {}) }, operation)
    return this.store.transitionMutation(operationId, transition, evidence)
  }
}
