import { describe, expect, it } from 'vitest'
import { CapabilityCache } from './capability-cache'

const request = (overrides = {}) => ({ domain: 'project' as const, capability: 'workspace.read', canonicalInput: Buffer.from('canonical-input'), workspaceRevision: 'a'.repeat(64), ttlMs: 10, ...overrides })

describe('CapabilityCache', () => {
  it('returns exact copied bytes for a valid content-addressed hit', () => {
    let now = 0
    const cache = new CapabilityCache({ maxEntries: 2, maxBytes: 100, now: () => now })
    const bytes = Buffer.from('observation')
    cache.put(request(), bytes)
    bytes[0] = 0
    const hit = cache.get(request())
    expect(hit).toMatchObject({ disposition: 'hit', reason: 'hit', eligibility: 'eligible' })
    expect(Buffer.from(hit.observation!.bytes).toString()).toBe('observation')
    now = 11
    expect(cache.get(request())).toMatchObject({ disposition: 'miss', reason: 'expired' })
  })

  it('bypasses unsafe observations and deterministically evicts LRU entries', () => {
    const cache = new CapabilityCache({ maxEntries: 1, maxBytes: 100 })
    expect(cache.put(request({ mutable: true }), Buffer.from('x'))).toMatchObject({ disposition: 'bypass', reason: 'mutable' })
    cache.put(request({ canonicalInput: Buffer.from('first') }), Buffer.from('1'))
    cache.put(request({ canonicalInput: Buffer.from('second') }), Buffer.from('2'))
    expect(cache.get(request({ canonicalInput: Buffer.from('first') }))).toMatchObject({ disposition: 'miss', reason: 'absent' })
  })

  it('evicts revision-mismatched and digest-corrupt entries as typed misses', () => {
    const cache = new CapabilityCache({ maxEntries: 2, maxBytes: 100 })
    cache.put(request(), Buffer.from('one'))
    expect(cache.get(request({ workspaceRevision: 'b'.repeat(64) }))).toMatchObject({ reason: 'revision-mismatch' })
    cache.put(request(), Buffer.from('two'))
    const entry = [...(cache as unknown as { entries: Map<string, { bytes: Uint8Array }> }).entries.values()][0]!
    entry.bytes[0] = 0
    expect(cache.get(request())).toMatchObject({ reason: 'corrupt' })
  })
})
