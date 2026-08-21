import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { aggregateBenchmarkReceipt, BenchmarkReceiptV1Schema } from '../shared/benchmark'
import { CapabilityCache } from './capability-cache'
import { CapabilityRecorder } from './capability-recorder'
import { EventStore } from './event-store'

const revision = (seed: number) => seed.toString(16).padStart(64, '0')
const operationDigest = 'b'.repeat(64)

describe('synthetic-local-foundation-v1', () => {
  it('measures real local cache executor avoidance and emits a validated incomplete receipt', () => {
    const directory = mkdtempSync(join(tmpdir(), '3xhaustdesktop-synthetic-benchmark-'))
    const path = join(directory, 'runtime.sqlite')
    let store = new EventStore(path)
    let seq = 0
    let executorCalls = 0
    let clock = 0n
    const recorder = new CapabilityRecorder(store, {
      now: () => clock,
      allocate: () => ({ eventId: `event${++seq}`, sessionId: 'session1', seq, idempotencyKey: `benchmark${seq}`.padEnd(16, 'x'), occurredAt: '2026-01-01T00:00:00.000Z' })
    })
    const execute = (id: string, cache: { domain: 'project', eligibility: 'eligible', disposition: 'miss' }) => {
      executorCalls++; recorder.start(id); clock += 1_000n
      recorder.finishAttempt({ logicalCallId: id, attempt: 1, outcome: 'succeeded', observation: { byteLength: 1, digest: operationDigest } })
      recorder.finishCall({ logicalCallId: id, resolution: 'succeeded', cache, observation: { byteLength: 1, digest: operationDigest } })
    }
    const finish = (id: string, capability: string, cache: { domain: 'project' | 'none', eligibility: 'eligible' | 'ineligible', disposition: 'hit' | 'miss' | 'bypass' }) => {
      recorder.request({ logicalCallId: id, capability, operationDigest, cache })
      if (cache.disposition === 'miss') execute(id, cache as { domain: 'project', eligibility: 'eligible', disposition: 'miss' })
      else recorder.finishCall({ logicalCallId: id, resolution: cache.disposition === 'hit' ? 'succeeded' : 'blocked', cache, ...(cache.disposition === 'hit' ? { observation: { byteLength: 1, digest: operationDigest } } : {}) })
    }
    try {
      for (let seed = 1; seed <= 5; seed++) {
        let now = 0
        const cache = new CapabilityCache({ maxEntries: 200, maxBytes: 10_000, now: () => now })
        const base = (index: number, workspaceRevision = revision(seed)) => ({ domain: 'project' as const, capability: 'workspace.read', canonicalInput: Buffer.from(`${seed}:${index}`), workspaceRevision, ttlMs: 10 })
        for (let index = 0; index < 100; index++) {
          const request = base(index)
          const miss = cache.get(request)
          expect(miss.disposition).toBe('miss')
          cache.put(request, Buffer.from('x'))
          finish(`cold${seed}_${index}`, 'workspace.read.cold', { domain: 'project', eligibility: 'eligible', disposition: 'miss' })
        }
        for (let index = 0; index < 20; index++) finish(`bypass${seed}_${index}`, 'workspace.read.bypass', { domain: 'none', eligibility: 'ineligible', disposition: 'bypass' })
        for (let index = 0; index < 80; index++) {
          const hit = cache.get(base(index))
          expect(hit.disposition).toBe('hit')
          finish(`warmhit${seed}_${index}`, 'workspace.read.warm', { domain: 'project', eligibility: 'eligible', disposition: 'hit' })
        }
        for (let index = 80; index < 90; index++) {
          expect(cache.get(base(index, revision(seed + 10)))).toMatchObject({ disposition: 'miss', reason: 'revision-mismatch' })
          finish(`warmrevision${seed}_${index}`, 'workspace.read.warm', { domain: 'project', eligibility: 'eligible', disposition: 'miss' })
        }
        for (let index = 90; index < 95; index++) {
          now = 11
          expect(cache.get(base(index))).toMatchObject({ disposition: 'miss', reason: 'expired' })
          finish(`warmexpired${seed}_${index}`, 'workspace.read.warm', { domain: 'project', eligibility: 'eligible', disposition: 'miss' })
        }
        now = 0
        for (let index = 95; index < 100; index++) {
          const found = cache.get(base(index))
          const entry = (cache as unknown as { entries: Map<string, { bytes: Uint8Array }> }).entries.get(found.keyDigest!)!
          entry.bytes[0] = 0
          expect(cache.get(base(index))).toMatchObject({ disposition: 'miss', reason: 'corrupt' })
          finish(`warmcorrupt${seed}_${index}`, 'workspace.read.warm', { domain: 'project', eligibility: 'eligible', disposition: 'miss' })
        }
      }
      store.close(); store = new EventStore(path)
      const calls = CapabilityRecorder.validateReopened(store, 'session1')
      const receipt = aggregateBenchmarkReceipt(calls, [
        { capability: 'provider', status: 'unavailable' }, { capability: 'browser', status: 'not-run' },
        { capability: 'native', status: 'not-run' }, { capability: 'patch', status: 'unavailable' }
      ])
      expect(executorCalls).toBe(600)
      expect(receipt).toMatchObject({ outcome: 'incomplete', calls: { requested: 1100, completed: 1100, passed: 1000, blocked: 100, incomplete: 100 }, loopSuppression: { blocked: 100, cacheHits: 400 } })
      expect(receipt.cache).toEqual([
        { domain: 'none', eligibility: 'ineligible', disposition: 'bypass', calls: 100 },
        { domain: 'project', eligibility: 'eligible', disposition: 'hit', calls: 400 },
        { domain: 'project', eligibility: 'eligible', disposition: 'miss', calls: 600 }
      ])
      expect(receipt.rates.cacheHitByCapability).toEqual([
        { capability: 'workspace.read.cold', domain: 'project', eligible: 500, hit: 0, miss: 500, hitRate: 0 },
        { capability: 'workspace.read.warm', domain: 'project', eligible: 500, hit: 400, miss: 100, hitRate: 0.8 }
      ])
      expect(receipt.coverage).toEqual(expect.arrayContaining([{ capability: 'provider', status: 'unavailable' }, { capability: 'browser', status: 'not-run' }, { capability: 'native', status: 'not-run' }, { capability: 'patch', status: 'unavailable' }]))
      if (process.env.X3HAUSTDESKTOP_BENCHMARK_REPORT) writeFileSync(process.env.X3HAUSTDESKTOP_BENCHMARK_REPORT, JSON.stringify(BenchmarkReceiptV1Schema.parse(receipt)))
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }) }
  }, 30_000)
})
