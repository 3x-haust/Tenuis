import { describe, expect, it } from 'vitest'
import { DurableEventSchema, validateCapabilityLifecycles } from './protocol'
import { BenchmarkReceiptV1Schema, aggregateBenchmarkReceipt } from './benchmark'
import * as benchmarkModule from './benchmark'

const digest = 'a'.repeat(64)
const event = { protocolVersion: 1, sessionId: 'session-1', idempotencyKey: 'nonce-value-00001', occurredAt: '2026-07-29T12:00:00.000Z' }
const cache = { domain: 'session' as const, eligibility: 'eligible' as const, disposition: 'miss' as const }

function call(id: string, resolution: 'succeeded' | 'failed' | 'blocked' | 'timed-out' | 'cancelled', durationUs: number, domain: 'session' | 'project' = cache.domain) {
  const payloads = resolution === 'blocked' ? [
    { kind: 'capability.requested' as const, logicalCallId: id, capability: 'workspace.read', operationDigest: digest, cache },
    { kind: 'capability.finished' as const, logicalCallId: id, resolution, retryCount: 0, durationUs, cache: { domain: 'none' as const, eligibility: 'ineligible' as const, disposition: 'bypass' as const } }
  ] : [
    { kind: 'capability.requested' as const, logicalCallId: id, capability: 'workspace.read', operationDigest: digest, cache: { ...cache, domain } },
    { kind: 'capability.execution.started' as const, logicalCallId: id, attempt: 1 },
    { kind: 'capability.execution.finished' as const, logicalCallId: id, attempt: 1, outcome: resolution === 'succeeded' ? 'succeeded' as const : resolution, durationUs, observation: { byteLength: new TextEncoder().encode('한').byteLength, digest } },
    { kind: 'capability.finished' as const, logicalCallId: id, resolution, retryCount: 0, durationUs, cache: { ...cache, domain }, patch: resolution === 'succeeded' ? { byteLength: 3, digest, fileCount: 1 } : undefined }
  ]
  return validateCapabilityLifecycles(payloads.map((payload, index) => DurableEventSchema.parse({ ...event, eventId: `event-${id}-${index}`, seq: index + 1, payload })))[0]!
}

describe('benchmark receipt v1', () => {
  it('uses nearest-rank durations, UTF-8 byte facts, and deterministic ordering', () => {
    const calls = [call('call-1', 'succeeded', 10), call('call-2', 'succeeded', 20, 'project'), call('call-3', 'succeeded', 30)]
    const first = aggregateBenchmarkReceipt(calls)
    const second = aggregateBenchmarkReceipt([...calls].reverse())
    expect(first.durationUs).toMatchObject({ count: 3, total: 60, min: 10, max: 30, p50: 20, p95: 30, p99: null })
    expect(first.observations).toStrictEqual({ count: 3, byteLength: 9 })
    expect(first.cache).toHaveLength(2)
    expect(first.rates).toMatchObject({
      capabilitySuccess: 1,
      startedExecutionSuccess: 1,
      cacheHitByDomain: [
        { domain: 'project', eligible: 1, hit: 0, miss: 1, hitRate: 0 },
        { domain: 'session', eligible: 2, hit: 0, miss: 2, hitRate: 0 }
      ]
    })
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
  })

  it('keeps blocked distinct from failed and records unavailable coverage as incomplete', () => {
    expect(aggregateBenchmarkReceipt([call('call-4', 'blocked', 0)]).outcome).toBe('incomplete')
    expect(aggregateBenchmarkReceipt([call('call-5', 'failed', 1)]).outcome).toBe('failed')
    const unavailable = aggregateBenchmarkReceipt([], [{ capability: 'managed.browser', status: 'unavailable' }])
    expect(unavailable.outcome).toBe('incomplete')
    expect(unavailable.coverage).toStrictEqual([{ capability: 'managed.browser', status: 'unavailable' }])
  })

  it('rejects impossible lifecycle facts and receipt denominator contradictions', () => {
    expect(() => call('call-6', 'timed-out', 1)).not.toThrow()
    expect(BenchmarkReceiptV1Schema.safeParse({ benchmarkVersion: 1, outcome: 'passed', calls: { requested: 1, completed: 0, passed: 1, failed: 0, blocked: 0, timedOut: 0, cancelled: 0, incomplete: 0 }, durationUs: { count: 0, total: 0, min: 1, max: null, p50: null, p95: null, p99: null }, retries: { total: 0, callsWithRetries: 0 }, loopSuppression: { blocked: 0, cacheHits: 0 }, observations: { count: 0, byteLength: 0 }, patches: { count: 0, byteLength: 0, fileCount: 0 }, cache: [], coverage: [] }).success).toBe(false)
  })
})

type CacheState = 'cold' | 'warm'
type ReadOnlyFixtureRequest =
  | {
      readonly capability: 'searchText'
      readonly input: {
        readonly documents: readonly { readonly documentId: string; readonly text: string }[]
        readonly query: string
        readonly limit: number
      }
    }
  | {
      readonly capability: 'readRanges'
      readonly input: {
        readonly documents: readonly { readonly documentId: string; readonly text: string }[]
        readonly ranges: readonly {
          readonly documentId: string
          readonly startLine: number
          readonly endLine: number
        }[]
      }
    }
type FixtureExecutionResult =
  | { readonly status: 'succeeded'; readonly durationUs: number; readonly output: unknown }
  | {
      readonly status: 'failed' | 'timed-out' | 'cancelled'
      readonly durationUs: number
      readonly error: { readonly code: string; readonly summary: string }
    }
type BenchmarkRunResult = FixtureExecutionResult & {
  readonly capabilityCache: 'hit' | 'miss'
  readonly toolCalls: { readonly attempted: number; readonly succeeded: number }
}
type BenchmarkRunner = (
  fixture: ReadOnlyFixtureRequest,
  context: { readonly cacheState: CacheState; readonly sampleIndex: number }
) => Promise<BenchmarkRunResult> | BenchmarkRunResult
type ComparisonReceipt = {
  readonly benchmarkVersion: 2
  readonly measurementStatus: 'complete' | 'partial' | 'failed'
  readonly configuration: {
    readonly fixtureDigest: string
    readonly fixtureCount: number
    readonly repetitions: number
    readonly sampleCount: number
  }
  readonly integrity: {
    readonly sameFixtures: true
    readonly sameSampleCount: true
    readonly outputMismatches: number
  }
  readonly executors: readonly {
    readonly id: string
    readonly measured: true
    readonly sampleCount: number
    readonly successes: number
    readonly failures: number
    readonly successRate: number
    readonly toolCalls: { readonly attempted: number; readonly succeeded: number; readonly successRate: number | null }
    readonly latencyUs: {
      readonly count: number
      readonly min: number | null
      readonly max: number | null
      readonly p50: number | null
      readonly p95: number | null
      readonly mean: number | null
      readonly stability: number | null
    }
    readonly capabilityCache: {
      readonly status: 'measured'
      readonly eligible: number
      readonly hits: number
      readonly misses: number
      readonly hitRate: number | null
    }
    readonly providerCache: {
      readonly status: 'unmeasured'
      readonly eligible: 0
      readonly hits: 0
      readonly misses: 0
      readonly hitRate: null
    }
  }[]
  readonly providers: readonly {
    readonly providerId: string
    readonly status: 'unmeasured'
    readonly sampleCount: 0
    readonly successRate: null
  }[]
}

type RunComparison = (options: {
  readonly fixtures: readonly ReadOnlyFixtureRequest[]
  readonly repetitions: number
  readonly executors: readonly { readonly id: string; readonly run: BenchmarkRunner }[]
  readonly providers?: readonly { readonly providerId: string }[]
}) => Promise<ComparisonReceipt>

function comparisonRunner(): RunComparison {
  const run = (
    benchmarkModule as unknown as { runComparativeBenchmark?: RunComparison }
  ).runComparativeBenchmark
  expect(run, 'comparative benchmark runner must exist').toBeTypeOf('function')
  if (!run) throw new Error('comparative benchmark runner must exist')
  return run
}

const comparisonFixtures: readonly ReadOnlyFixtureRequest[] = [
  {
    capability: 'searchText',
    input: {
      documents: [{ documentId: 'document-1', text: 'alpha\nruntime ready\nomega' }],
      query: 'ready',
      limit: 10
    }
  },
  {
    capability: 'readRanges',
    input: {
      documents: [{ documentId: 'document-1', text: 'alpha\nruntime ready\nomega' }],
      ranges: [{ documentId: 'document-1', startLine: 1, endLine: 2 }]
    }
  }
]

function measured(result: FixtureExecutionResult, cacheState: CacheState): BenchmarkRunResult {
  return {
    ...result,
    capabilityCache: cacheState === 'cold' ? 'miss' : 'hit',
    toolCalls: {
      attempted: 1,
      succeeded: result.status === 'succeeded' ? 1 : 0
    }
  }
}

function localFixture(fixture: ReadOnlyFixtureRequest): FixtureExecutionResult {
  return {
    status: 'succeeded',
    durationUs: 10,
    output: { capability: fixture.capability, input: fixture.input }
  }
}

describe('comparative executor benchmark v2', () => {
  it('runs Python and TypeScript over identical fixtures, repetitions, and cache states', async () => {
    const runtimePath = new URL('../runtime/capability-cache.ts', import.meta.url).href
    const runtime = await import(runtimePath) as unknown as {
      PythonCapabilityExecutor: new () => {
        execute(input: unknown): Promise<FixtureExecutionResult>
        close(): Promise<void>
      }
      executeTypeScriptFixture(input: unknown): FixtureExecutionResult
    }
    const python = new runtime.PythonCapabilityExecutor()
    try {
      const receipt = await comparisonRunner()({
        fixtures: comparisonFixtures,
        repetitions: 2,
        executors: [
          {
            id: 'typescript',
            run: (fixture, context) =>
              measured(runtime.executeTypeScriptFixture(fixture), context.cacheState)
          },
          {
            id: 'python',
            run: async (fixture, context) =>
              measured(await python.execute(fixture), context.cacheState)
          }
        ],
        providers: [{ providerId: 'external-openai' }]
      })

      expect(receipt.configuration).toMatchObject({
        fixtureDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        fixtureCount: 2,
        repetitions: 2,
        sampleCount: 4
      })
      expect(receipt.integrity).toEqual({
        sameFixtures: true,
        sameSampleCount: true,
        outputMismatches: 0
      })
      expect(receipt.executors.map(({ id, sampleCount }) => ({ id, sampleCount }))).toEqual([
        { id: 'typescript', sampleCount: 4 },
        { id: 'python', sampleCount: 4 }
      ])
      expect(receipt.measurementStatus).toBe('partial')
      expect(receipt.providers).toEqual([
        {
          providerId: 'external-openai',
          status: 'unmeasured',
          sampleCount: 0,
          successRate: null
        }
      ])
    } finally {
      await python.close()
    }
  })

  it('measures latency percentiles, stability, tool success, and capability cache hits', async () => {
    const durations = [10, 20, 30, 40]
    const receipt = await comparisonRunner()({
      fixtures: comparisonFixtures,
      repetitions: 2,
      executors: ['typescript', 'python'].map((id) => ({
        id,
        run: (_fixture: ReadOnlyFixtureRequest, context: { cacheState: CacheState; sampleIndex: number }) =>
          measured({
            status: 'succeeded',
            durationUs: durations[context.sampleIndex]!,
            output: { sample: context.sampleIndex }
          }, context.cacheState)
      }))
    })

    for (const result of receipt.executors) {
      expect(result).toMatchObject({
        measured: true,
        sampleCount: 4,
        successes: 4,
        failures: 0,
        successRate: 1,
        toolCalls: { attempted: 4, succeeded: 4, successRate: 1 },
        latencyUs: { count: 4, min: 10, max: 40, p50: 20, p95: 40, mean: 25 },
        capabilityCache: {
          status: 'measured',
          eligible: 4,
          hits: 2,
          misses: 2,
          hitRate: 0.5
        },
        providerCache: {
          status: 'unmeasured',
          eligible: 0,
          hits: 0,
          misses: 0,
          hitRate: null
        }
      })
      expect(result.latencyUs.stability).toBeGreaterThan(0)
      expect(result.latencyUs.stability).toBeLessThanOrEqual(1)
    }
    expect(receipt.measurementStatus).toBe('complete')
  })

  it('marks failures and output mismatches instead of smoothing them into success', async () => {
    const receipt = await comparisonRunner()({
      fixtures: comparisonFixtures,
      repetitions: 1,
      executors: [
        {
          id: 'baseline',
          run: (fixture, context) =>
            measured(localFixture(fixture), context.cacheState)
        },
        {
          id: 'candidate',
          run: (_fixture, context) =>
            measured({
              status: context.sampleIndex === 0 ? 'failed' : 'succeeded',
              durationUs: 10,
              ...(context.sampleIndex === 0
                ? { error: { code: 'failed', summary: 'measured failure' } }
                : { output: { incorrect: true } })
            } as FixtureExecutionResult, context.cacheState)
        }
      ]
    })

    expect(receipt.measurementStatus).toBe('failed')
    expect(receipt.executors[1]).toMatchObject({
      successes: 1,
      failures: 1,
      successRate: 0.5,
      toolCalls: { attempted: 2, succeeded: 1, successRate: 0.5 }
    })
    expect(receipt.integrity.outputMismatches).toBe(2)
  })

  it('rejects dishonest cache observations that do not match the shared plan', async () => {
    await expect(comparisonRunner()({
      fixtures: comparisonFixtures,
      repetitions: 2,
      executors: [{
        id: 'dishonest',
        run: (fixture) => ({
          ...localFixture(fixture),
          capabilityCache: 'hit',
          toolCalls: { attempted: 1, succeeded: 1 }
        })
      }]
    })).rejects.toThrow(/cache/i)
  })

  it('rejects contradictory comparison receipt metrics', async () => {
    const receipt = await comparisonRunner()({
      fixtures: comparisonFixtures,
      repetitions: 1,
      executors: [{
        id: 'typescript',
        run: (fixture, context) =>
          measured(localFixture(fixture), context.cacheState)
      }]
    })
    const schema = (
      benchmarkModule as unknown as {
        ComparisonBenchmarkReceiptSchema?: { safeParse: (value: unknown) => { success: boolean } }
      }
    ).ComparisonBenchmarkReceiptSchema
    expect(schema, 'comparison receipt schema must exist').toBeDefined()
    expect(schema?.safeParse({
      ...receipt,
      configuration: { ...receipt.configuration, sampleCount: 99 }
    }).success).toBe(false)
  })
})
