import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EventStore } from './event-store'
import { MutationCoordinator } from './mutation-coordinator'

const digest = (letter: string) => letter.repeat(64)

function fixture(): { store: EventStore, coordinator: MutationCoordinator, dispose: () => void } {
  const directory = mkdtempSync(join(tmpdir(), '3xhaustdesktop-mutation-store-'))
  const store = new EventStore(join(directory, 'runtime.sqlite'))
  return { store, coordinator: new MutationCoordinator(store), dispose: () => { store.close(); rmSync(directory, { recursive: true, force: true }) } }
}

function operation(operationId: string, afterDigest: string) {
  return {
    operationId,
    projectId: 'project1',
    ownerId: 'account1',
    baseRevision: digest('a'),
    targetRevision: digest('b'),
    state: 'planned' as const,
    files: [{ path: 'src/file.ts', state: 'modified' as const, beforeDigest: digest('c'), afterDigest }],
    digest: digest('d')
  }
}

describe('MutationCoordinator', () => {
  it('denies concurrent applying ownership for a project', () => {
    const test = fixture()
    try {
      const content = Buffer.from('after')
      const blob = test.store.putBlob(content)
      // The before-image is also content-addressed and must exist before registration.
      const before = test.store.putBlob(Buffer.from('before'))
      const first = operation('operation1', blob.digest)
      first.files[0]!.beforeDigest = before.digest
      const second = operation('operation2', blob.digest)
      second.files[0]!.beforeDigest = before.digest
      test.coordinator.register(first)
      test.coordinator.register(second)
      test.coordinator.beginApplying('operation1')
      expect(() => test.coordinator.beginApplying('operation2')).toThrow()
      expect(test.coordinator.get('operation2').state).toBe('planned')
    } finally { test.dispose() }
  })

  it('marks crashed application indeterminate and rejects fabricated recovery evidence', () => {
    const test = fixture()
    try {
      const after = test.store.putBlob(Buffer.from('after'))
      const before = test.store.putBlob(Buffer.from('before'))
      const planned = operation('operation3', after.digest)
      planned.files[0]!.beforeDigest = before.digest
      test.coordinator.register(planned)
      test.coordinator.beginApplying('operation3')
      const restarted = new MutationCoordinator(test.store)
      expect(restarted.get('operation3').state).toBe('indeterminate')
      const trusted = restarted.issueRecoveryEvidence('operation3', { source: 'workspace-scan', observedAt: '2026-01-01T00:00:00.000Z', observedOutcome: 'partial', observedRevision: planned.baseRevision, effectDigest: after.digest, verdict: 'unresolved-or-partial' })
      expect(() => restarted.resume('operation3', { ...trusted, evidenceId: 'fabricated-evidence' })).toThrow(/store-issued/)
      expect(restarted.resume('operation3', trusted).state).toBe('applying')
    } finally { test.dispose() }
  })
})
