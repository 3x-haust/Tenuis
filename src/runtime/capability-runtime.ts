import { createHash } from 'node:crypto'
import type { CapabilityInvocation } from '../shared/semantic-runtime'
import type { CapabilityCache } from './capability-cache'

export interface CapabilityResult {
  readonly summary: string
  readonly bytes: Uint8Array
}

export interface CapabilityObservation {
  readonly status: 'succeeded' | 'failed' | 'blocked' | 'timed-out' | 'cancelled'
  readonly summary: string
  readonly attempts: number
  readonly cache: 'hit' | 'miss' | 'bypass'
  readonly artifact?: { readonly digest: string; readonly byteLength: number }
}

export interface CapabilityRuntimeOptions {
  readonly cache: CapabilityCache
  readonly authorize: (invocation: CapabilityInvocation) => Promise<boolean>
  readonly execute: (
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ) => Promise<CapabilityResult>
  readonly workspaceRevision: (projectId: string) => string
  readonly revisionIsCurrent?: (invocation: CapabilityInvocation) => boolean
  readonly scheduleTimeout?: (callback: () => void, timeoutMs: number) => () => void
}

type StoredCall = {
  readonly fingerprint: string
  readonly observation: CapabilityObservation
}

type PendingCall = {
  readonly fingerprint: string
  readonly promise: Promise<CapabilityObservation>
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
    .join(',')}}`
}

function digest(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function projectId(invocation: CapabilityInvocation): string {
  const value = invocation.input.projectId
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('capability invocation requires projectId')
  }
  return value
}

function failure(error: unknown): { code: string; retryable: boolean } {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as { code?: unknown; retryable?: unknown }
    if (typeof candidate.code === 'string' && typeof candidate.retryable === 'boolean') {
      return { code: candidate.code, retryable: candidate.retryable }
    }
  }
  return { code: 'executor-error', retryable: false }
}

export class CapabilityRuntime {
  private readonly inFlight = new Map<string, PendingCall>()
  private readonly completed = new Map<string, StoredCall>()
  private readonly scheduleTimeout: NonNullable<CapabilityRuntimeOptions['scheduleTimeout']>

  constructor(private readonly options: CapabilityRuntimeOptions) {
    this.scheduleTimeout =
      options.scheduleTimeout ??
      ((callback, timeoutMs) => {
        const timer = setTimeout(callback, timeoutMs)
        return () => clearTimeout(timer)
      })
  }

  async run(invocation: CapabilityInvocation): Promise<CapabilityObservation> {
    const fingerprint = digest(
      stableSerialize({
        capability: invocation.capability,
        risk: invocation.risk,
        cache: invocation.cache,
        timeoutMs: invocation.timeoutMs,
        maxAttempts: invocation.maxAttempts,
        input: invocation.input,
      })
    )
    const completed = this.completed.get(invocation.idempotencyKey)
    if (completed) {
      if (completed.fingerprint !== fingerprint) throw new Error('idempotency key conflicts with completed call')
      return completed.observation
    }
    const pending = this.inFlight.get(invocation.idempotencyKey)
    if (pending) {
      if (pending.fingerprint !== fingerprint) throw new Error('idempotency key conflicts with in-flight call')
      return pending.promise
    }

    const promise = this.executeInvocation(invocation)
    this.inFlight.set(invocation.idempotencyKey, { fingerprint, promise })
    try {
      const observation = await promise
      this.completed.set(invocation.idempotencyKey, { fingerprint, observation })
      return observation
    } finally {
      this.inFlight.delete(invocation.idempotencyKey)
    }
  }

  private async executeInvocation(
    invocation: CapabilityInvocation
  ): Promise<CapabilityObservation> {
    const cacheMode = invocation.cache === 'revision' ? 'miss' : 'bypass'
    if (
      invocation.capability === 'applyPatch' &&
      this.options.revisionIsCurrent &&
      !this.options.revisionIsCurrent(invocation)
    ) {
      return {
        status: 'failed',
        summary: 'Patch proposal is stale for the current workspace revision',
        attempts: 0,
        cache: cacheMode,
      }
    }
    if (!(await this.options.authorize(invocation))) {
      return {
        status: 'blocked',
        summary: 'Capability execution was denied by policy',
        attempts: 0,
        cache: cacheMode,
      }
    }

    const revision = this.options.workspaceRevision(projectId(invocation))
    const cacheRequest = {
      domain: 'project' as const,
      capability: invocation.capability,
      canonicalInput: Buffer.from(stableSerialize(invocation.input)),
      workspaceRevision: revision,
      ttlMs: 30_000,
      noStore: invocation.cache === 'bypass',
    }
    const cached = this.options.cache.get(cacheRequest)
    if (cached.disposition === 'hit' && cached.observation) {
      return {
        status: 'succeeded',
        summary: 'Cached capability result',
        attempts: 0,
        cache: 'hit',
        artifact: {
          digest: cached.observation.digest,
          byteLength: cached.observation.bytes.byteLength,
        },
      }
    }

    for (let attempt = 1; attempt <= invocation.maxAttempts; attempt += 1) {
      const controller = new AbortController()
      let timedOut = false
      let rejectTimeout: ((reason: unknown) => void) | undefined
      const timeout = new Promise<never>((_resolve, reject) => {
        rejectTimeout = reject
      })
      const cancelTimeout = this.scheduleTimeout(() => {
        timedOut = true
        controller.abort()
        rejectTimeout?.({ code: 'timed-out', retryable: false })
      }, invocation.timeoutMs)

      try {
        const result = await Promise.race([
          this.options.execute(invocation, controller.signal),
          timeout,
        ])
        cancelTimeout()
        if (invocation.cache === 'revision') this.options.cache.put(cacheRequest, result.bytes)
        return {
          status: 'succeeded',
          summary: result.summary.slice(0, 4_096),
          attempts: attempt,
          cache: cached.disposition === 'bypass' ? 'bypass' : 'miss',
          artifact: { digest: digest(result.bytes), byteLength: result.bytes.byteLength },
        }
      } catch (error) {
        cancelTimeout()
        if (timedOut) {
          return {
            status: 'timed-out',
            summary: 'Capability execution exceeded its deadline',
            attempts: attempt,
            cache: cacheMode,
          }
        }
        const classified = failure(error)
        if (!classified.retryable || attempt === invocation.maxAttempts) {
          return {
            status: 'failed',
            summary: `Capability execution failed: ${classified.code}`,
            attempts: attempt,
            cache: cacheMode,
          }
        }
      }
    }
    throw new Error('capability attempts exhausted without a terminal observation')
  }
}
