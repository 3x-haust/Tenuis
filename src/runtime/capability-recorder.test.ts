import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EventStore } from './event-store'
import { CapabilityRecorder } from './capability-recorder'

const digest = 'a'.repeat(64)
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), '3xhaustdesktop-capability-'))
  const path = join(directory, 'runtime.sqlite')
  let seq = 0
  let clock = 0n
  const store = new EventStore(path)
  const recorder = new CapabilityRecorder(store, { now: () => clock, allocate: () => ({ eventId: `event${++seq}`, sessionId: 'session1', seq, idempotencyKey: `nonce${seq}`.padEnd(16, 'x'), occurredAt: '2026-01-01T00:00:00.000Z' }) })
  return { path, store, recorder, tick: (us: number) => { clock += BigInt(us) * 1000n }, dispose: () => { store.close(); rmSync(directory, { recursive: true, force: true }) } }
}

describe('CapabilityRecorder', () => {
  it('durably records a miss lifecycle and validates it after reopening', () => {
    const test = fixture()
    try {
      const cache = { domain: 'project' as const, eligibility: 'eligible' as const, disposition: 'miss' as const }
      test.recorder.request({ logicalCallId: 'call1', capability: 'workspace.read', operationDigest: digest, cache })
      test.recorder.start('call1'); test.tick(12)
      test.recorder.finishAttempt({ logicalCallId: 'call1', attempt: 1, outcome: 'succeeded', observation: { byteLength: 1, digest } })
      test.tick(3); expect(test.recorder.finishCall({ logicalCallId: 'call1', resolution: 'succeeded', cache, observation: { byteLength: 1, digest } })).toEqual({ durationUs: 15, retryCount: 0 })
      test.store.close()
      const reopened = new EventStore(test.path)
      expect(CapabilityRecorder.validateReopened(reopened, 'session1')).toHaveLength(1)
      reopened.close()
    } finally { rmSync(join(test.path, '..'), { recursive: true, force: true }) }
  })

  it('does not execute cache hits and preserves only the first terminal result', () => {
    const test = fixture()
    try {
      const hit = { domain: 'project' as const, eligibility: 'eligible' as const, disposition: 'hit' as const }
      test.recorder.request({ logicalCallId: 'call1', capability: 'workspace.read', operationDigest: digest, cache: hit })
      expect(() => test.recorder.start('call1')).toThrow(/cannot start/)
      test.recorder.finishCall({ logicalCallId: 'call1', resolution: 'succeeded', cache: hit, observation: { byteLength: 1, digest } })
      test.recorder.finishCall({ logicalCallId: 'call1', resolution: 'failed', cache: hit })
      expect(test.recorder.lateDiagnostics()).toEqual([{ logicalCallId: 'call1', reason: 'late terminal ignored' }])
      expect(test.store.readFrame('session1', 1).events).toHaveLength(2)
    } finally { test.dispose() }
  })
})
