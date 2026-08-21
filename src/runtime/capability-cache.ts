import { createHash } from 'node:crypto'
import { CapabilityCacheDomainSchema, CapabilityCacheEligibilitySchema } from '../shared/protocol'

export { CapabilityRuntime } from './capability-runtime'
export { SemanticSessionAdapter } from './session-adapter'
export { PythonCapabilityExecutor } from './python-executor'
export { executeTypeScriptFixture } from './read-only-fixture'
export { WorkspaceCapabilities } from './workspace-capabilities'

type CacheDomain = typeof CapabilityCacheDomainSchema['_output']
type CacheEligibility = typeof CapabilityCacheEligibilitySchema['_output']

export type CapabilityCacheRequest = {
  domain: Exclude<CacheDomain, 'none'>
  capability: string
  canonicalInput: Uint8Array
  workspaceRevision: string
  ttlMs: number
  mutable?: boolean
  sensitive?: boolean
  noStore?: boolean
}

export type CapabilityCacheReason = 'hit' | 'absent' | 'expired' | 'revision-mismatch' | 'corrupt' | 'mutable' | 'sensitive' | 'no-store'
export type CapabilityCacheFact = {
  domain: CacheDomain
  eligibility: CacheEligibility
  disposition: 'hit' | 'miss' | 'bypass'
  reason: CapabilityCacheReason
  keyDigest?: string
  observation?: { bytes: Uint8Array, digest: string }
}

type Entry = {
  keyDigest: string
  identityDigest: string
  workspaceRevision: string
  expiresAt: number
  bytes: Uint8Array
  digest: string
  access: number
}

/** Process-local, content-addressed LRU for safe read observations. */
export class CapabilityCache {
  private readonly entries = new Map<string, Entry>()
  private totalBytes = 0
  private access = 0

  constructor(private readonly limits: { maxEntries: number, maxBytes: number, now?: () => number }) {
    if (!Number.isSafeInteger(limits.maxEntries) || limits.maxEntries < 1) throw new Error('cache maxEntries must be a positive safe integer')
    if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 0) throw new Error('cache maxBytes must be a non-negative safe integer')
  }

  get(request: CapabilityCacheRequest): CapabilityCacheFact {
    const bypass = this.bypass(request)
    if (bypass) return bypass
    const keyDigest = this.keyDigest(request)
    const entry = this.entries.get(keyDigest)
    if (!entry) {
      const stale = [...this.entries.values()].find((candidate) => candidate.identityDigest === this.identityDigest(request))
      return stale ? this.evictAndMiss(request.domain, stale.keyDigest, 'revision-mismatch') : this.miss(request.domain, 'absent', keyDigest)
    }
    if (entry.workspaceRevision !== request.workspaceRevision) return this.evictAndMiss(request.domain, keyDigest, 'revision-mismatch')
    if (entry.expiresAt <= this.now()) return this.evictAndMiss(request.domain, keyDigest, 'expired')
    if (digest(entry.bytes) !== entry.digest) return this.evictAndMiss(request.domain, keyDigest, 'corrupt')
    entry.access = ++this.access
    return { domain: request.domain, eligibility: 'eligible', disposition: 'hit', reason: 'hit', keyDigest, observation: { bytes: new Uint8Array(entry.bytes), digest: entry.digest } }
  }

  put(request: CapabilityCacheRequest, bytes: Uint8Array): CapabilityCacheFact {
    const bypass = this.bypass(request)
    if (bypass) return bypass
    if (!Number.isSafeInteger(request.ttlMs) || request.ttlMs <= 0) throw new Error('cache ttlMs must be a positive safe integer')
    const copy = new Uint8Array(bytes)
    if (copy.byteLength > this.limits.maxBytes) return this.miss(request.domain, 'absent', this.keyDigest(request))
    const keyDigest = this.keyDigest(request)
    this.remove(keyDigest)
    const entry: Entry = { keyDigest, identityDigest: this.identityDigest(request), workspaceRevision: request.workspaceRevision, expiresAt: this.now() + request.ttlMs, bytes: copy, digest: digest(copy), access: ++this.access }
    this.entries.set(keyDigest, entry)
    this.totalBytes += copy.byteLength
    this.trim()
    return this.miss(request.domain, 'absent', keyDigest)
  }

  private bypass(request: CapabilityCacheRequest): CapabilityCacheFact | undefined {
    const reason = request.noStore ? 'no-store' : request.sensitive ? 'sensitive' : request.mutable ? 'mutable' : undefined
    return reason ? { domain: request.domain, eligibility: 'ineligible', disposition: 'bypass', reason } : undefined
  }

  private keyDigest(request: CapabilityCacheRequest): string {
    return digest(Buffer.from(`${this.identityDigest(request)}\0${request.workspaceRevision}`))
  }

  private identityDigest(request: CapabilityCacheRequest): string {
    if (!request.capability || request.capability.length > 128 || !request.workspaceRevision) throw new Error('cache capability and workspace revision are required')
    return digest(Buffer.from(`${request.domain}\0${request.capability}\0${digest(request.canonicalInput)}`))
  }

  private evictAndMiss(domain: CacheDomain, keyDigest: string, reason: Extract<CapabilityCacheReason, 'expired' | 'revision-mismatch' | 'corrupt'>): CapabilityCacheFact {
    this.remove(keyDigest)
    return this.miss(domain, reason, keyDigest)
  }

  private miss(domain: CacheDomain, reason: Exclude<CapabilityCacheReason, 'hit' | 'mutable' | 'sensitive' | 'no-store'>, keyDigest: string): CapabilityCacheFact {
    return { domain, eligibility: 'eligible', disposition: 'miss', reason, keyDigest }
  }

  private trim(): void {
    while (this.entries.size > this.limits.maxEntries || this.totalBytes > this.limits.maxBytes) {
      const oldest = [...this.entries.values()].sort((a, b) => a.access - b.access || a.keyDigest.localeCompare(b.keyDigest))[0]
      if (!oldest) return
      this.remove(oldest.keyDigest)
    }
  }

  private remove(keyDigest: string): void {
    const entry = this.entries.get(keyDigest)
    if (entry) { this.entries.delete(keyDigest); this.totalBytes -= entry.bytes.byteLength }
  }

  private now(): number { return (this.limits.now ?? Date.now)() }
}

function digest(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex') }
