import {
  BenchmarkExecutorIdSchema,
  BenchmarkRunResultSchema,
  ComparisonBenchmarkReceiptSchema,
  type BenchmarkRunResult,
  type ComparisonBenchmarkReceipt,
} from './benchmark-comparison-schema'

export {
  ComparisonBenchmarkReceiptSchema,
  type ComparisonBenchmarkReceipt,
} from './benchmark-comparison-schema'

type SampleContext = { readonly cacheState: 'cold' | 'warm'; readonly sampleIndex: number }
export interface ComparativeBenchmarkOptions<T> {
  readonly fixtures: readonly T[]
  readonly repetitions: number
  readonly executors: readonly {
    readonly id: string
    readonly concurrency?: 1 | 4 | 8
    readonly run: (
      fixture: T,
      context: SampleContext
    ) => Promise<BenchmarkRunResult> | BenchmarkRunResult
  }[]
  readonly providers?: readonly { readonly providerId: string }[]
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

async function sha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(stable(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function nearest(sorted: readonly number[], rank: number): number | null {
  return sorted[Math.ceil(sorted.length * rank) - 1] ?? null
}

function metrics(
  id: string,
  concurrency: 1 | 4 | 8,
  wallTimeUs: number,
  results: readonly BenchmarkRunResult[]
) {
  const durations = results.map(({ durationUs }) => durationUs).sort((a, b) => a - b)
  const mean = durations.length
    ? durations.reduce((sum, duration) => sum + duration, 0) / durations.length
    : null
  const deviation = mean === null
    ? null
    : Math.sqrt(
      durations.reduce((sum, duration) => sum + (duration - mean) ** 2, 0) /
      durations.length
    )
  const stability = mean === null
    ? null
    : mean === 0
      ? 1
      : Math.max(0, 1 - Math.min(1, deviation! / mean))
  const successes = results.filter(({ status }) => status === 'succeeded').length
  const attempted = results.reduce((sum, result) => sum + result.toolCalls.attempted, 0)
  const toolSucceeded = results.reduce((sum, result) => sum + result.toolCalls.succeeded, 0)
  const hits = results.filter(({ capabilityCache }) => capabilityCache === 'hit').length
  const misses = results.length - hits
  return {
    id,
    concurrency,
    wallTimeUs,
    throughputPerSecond: wallTimeUs === 0 ? 0 : results.length / (wallTimeUs / 1_000_000),
    measured: true as const,
    sampleCount: results.length,
    successes,
    failures: results.length - successes,
    successRate: results.length === 0 ? 0 : successes / results.length,
    toolCalls: {
      attempted,
      succeeded: toolSucceeded,
      successRate: attempted === 0 ? null : toolSucceeded / attempted,
    },
    latencyUs: {
      count: durations.length,
      min: durations[0] ?? null,
      max: durations.at(-1) ?? null,
      p50: nearest(durations, 0.5),
      p95: nearest(durations, 0.95),
      mean,
      stability,
    },
    capabilityCache: {
      status: 'measured' as const,
      eligible: results.length,
      hits,
      misses,
      hitRate: results.length === 0 ? null : hits / results.length,
    },
    providerCache: {
      status: 'unmeasured' as const,
      eligible: 0 as const,
      hits: 0 as const,
      misses: 0 as const,
      hitRate: null,
    },
  }
}

export async function runComparativeBenchmark<T>(
  options: ComparativeBenchmarkOptions<T>
): Promise<ComparisonBenchmarkReceipt> {
  if (
    !Number.isSafeInteger(options.repetitions) ||
    options.repetitions < 1 ||
    options.repetitions > 1_000
  ) throw new Error('benchmark repetitions are invalid')
  if (options.fixtures.length < 1 || options.fixtures.length > 1_000) {
    throw new Error('benchmark fixtures are invalid')
  }
  if (options.executors.length < 1 || options.executors.length > 8) {
    throw new Error('benchmark executors are invalid')
  }
  const plan = Array.from({ length: options.repetitions }, (_, repetition) =>
    options.fixtures.map((fixture, fixtureIndex) => ({
      fixture,
      cacheState: repetition === 0 ? 'cold' as const : 'warm' as const,
      sampleIndex: repetition * options.fixtures.length + fixtureIndex,
    }))
  ).flat()
  const measured: Array<{
    id: string
    concurrency: 1 | 4 | 8
    wallTimeUs: number
    results: BenchmarkRunResult[]
  }> = []
  for (const executor of options.executors) {
    BenchmarkExecutorIdSchema.parse(executor.id)
    const concurrency = executor.concurrency ?? 1
    const executorStarted = performance.now()
    const results: BenchmarkRunResult[] = []
    for (let offset = 0; offset < plan.length; offset += concurrency) {
      const batch = plan.slice(offset, offset + concurrency)
      const batchResults = await Promise.all(batch.map(async (sample) => {
        const result = BenchmarkRunResultSchema.parse(await executor.run(sample.fixture, sample))
        const expectedCache = sample.cacheState === 'cold' ? 'miss' : 'hit'
        if (result.capabilityCache !== expectedCache) {
          throw new Error(`executor ${executor.id} reported a dishonest cache observation`)
        }
        return result
      }))
      for (const result of batchResults) {
        results.push(result)
      }
    }
    measured.push({
      id: executor.id,
      concurrency,
      wallTimeUs: Math.max(0, Math.round((performance.now() - executorStarted) * 1_000)),
      results
    })
  }
  let outputMismatches = 0
  const reference = measured[0]!.results
  for (const candidate of measured.slice(1)) {
    for (let index = 0; index < reference.length; index++) {
      const left = reference[index]!
      const right = candidate.results[index]!
      if (
        left.status !== 'succeeded' ||
        right.status !== 'succeeded' ||
        stable(left.output) !== stable(right.output)
      ) outputMismatches++
    }
  }
  const executors = measured.map(({ id, concurrency, wallTimeUs, results }) =>
    metrics(id, concurrency, wallTimeUs, results))
  const providers = (options.providers ?? []).map(({ providerId }) => ({
    providerId,
    status: 'unmeasured' as const,
    sampleCount: 0 as const,
    successRate: null,
  }))
  const failed = outputMismatches > 0 || executors.some(({ failures }) => failures > 0)
  return ComparisonBenchmarkReceiptSchema.parse({
    benchmarkVersion: 2,
    measurementStatus: failed ? 'failed' : providers.length ? 'partial' : 'complete',
    configuration: {
      fixtureDigest: await sha256(options.fixtures),
      fixtureCount: options.fixtures.length,
      repetitions: options.repetitions,
      sampleCount: plan.length,
    },
    integrity: { sameFixtures: true, sameSampleCount: true, outputMismatches },
    executors,
    providers,
  })
}
