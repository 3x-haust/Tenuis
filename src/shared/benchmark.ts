import { z } from 'zod'
import { CapabilityCacheDispositionSchema, CapabilityCacheDomainSchema, CapabilityCacheEligibilitySchema, type ValidatedCapabilityCall } from './protocol'

export {
  ComparisonBenchmarkReceiptSchema,
  runComparativeBenchmark,
} from './benchmark-comparison'
export type { ComparisonBenchmarkReceipt } from './benchmark-comparison'

const CountSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const ByteLengthSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const NullableDurationSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable()
const OutcomeSchema = z.enum(['passed', 'failed', 'incomplete'])
const CoverageStatusSchema = z.enum(['passed', 'failed', 'blocked', 'timed-out', 'cancelled', 'unavailable', 'not-run'])

export const BenchmarkCoverageSchema = z.object({
  capability: z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/i),
  status: CoverageStatusSchema
}).strict()
export type BenchmarkCoverage = z.infer<typeof BenchmarkCoverageSchema>

const DurationSummarySchema = z.object({ count: CountSchema, total: CountSchema, min: NullableDurationSchema, max: NullableDurationSchema, p50: NullableDurationSchema, p95: NullableDurationSchema, p99: NullableDurationSchema }).strict()
const RateSchema = z.number().min(0).max(1).nullable()
const CacheRateSchema = z.object({
  domain: CapabilityCacheDomainSchema,
  eligible: CountSchema,
  hit: CountSchema,
  miss: CountSchema,
  hitRate: RateSchema
}).strict()
export const BenchmarkReceiptV1Schema = z.object({
  benchmarkVersion: z.literal(1),
  outcome: OutcomeSchema,
  calls: z.object({ requested: CountSchema, completed: CountSchema, passed: CountSchema, failed: CountSchema, blocked: CountSchema, timedOut: CountSchema, cancelled: CountSchema, incomplete: CountSchema }).strict(),
  durationUs: DurationSummarySchema,
  retries: z.object({ total: CountSchema, callsWithRetries: CountSchema }).strict(),
  loopSuppression: z.object({ blocked: CountSchema, cacheHits: CountSchema }).strict(),
  observations: z.object({ count: CountSchema, byteLength: ByteLengthSchema }).strict(),
  patches: z.object({ count: CountSchema, byteLength: ByteLengthSchema, fileCount: CountSchema }).strict(),
  cache: z.array(z.object({ domain: CapabilityCacheDomainSchema, eligibility: CapabilityCacheEligibilitySchema, disposition: CapabilityCacheDispositionSchema, calls: CountSchema }).strict()),
  rates: z.object({
    capabilitySuccess: RateSchema,
    startedExecutionSuccess: RateSchema,
    cacheHitByDomain: z.array(CacheRateSchema),
    cacheHitByCapability: z.array(CacheRateSchema.extend({
      capability: z.string().min(1).max(128)
    }).strict())
  }).strict(),
  coverage: z.array(BenchmarkCoverageSchema)
}).strict().superRefine((receipt, context) => {
  if (receipt.calls.requested !== receipt.calls.completed) context.addIssue({ code: 'custom', message: 'receipt only accepts completed validated calls', path: ['calls'] })
  if (receipt.calls.incomplete !== receipt.calls.blocked + receipt.calls.timedOut + receipt.calls.cancelled) context.addIssue({ code: 'custom', message: 'incomplete count must be blocked, timed-out, and cancelled calls', path: ['calls', 'incomplete'] })
  if (receipt.durationUs.count === 0 && [receipt.durationUs.min, receipt.durationUs.max, receipt.durationUs.p50, receipt.durationUs.p95, receipt.durationUs.p99].some((value) => value !== null)) context.addIssue({ code: 'custom', message: 'empty duration summaries require null percentiles', path: ['durationUs'] })
  if (receipt.rates.capabilitySuccess !== (receipt.calls.requested === 0 ? null : receipt.calls.passed / receipt.calls.requested)) context.addIssue({ code: 'custom', message: 'capability success rate denominator is inconsistent', path: ['rates', 'capabilitySuccess'] })
  for (const rate of receipt.rates.cacheHitByDomain) {
    if (rate.eligible !== rate.hit + rate.miss || rate.hitRate !== (rate.eligible === 0 ? null : rate.hit / rate.eligible)) context.addIssue({ code: 'custom', message: 'cache hit rate denominator is inconsistent', path: ['rates', 'cacheHitByDomain'] })
  }
  for (const rate of receipt.rates.cacheHitByCapability) {
    if (rate.eligible !== rate.hit + rate.miss || rate.hitRate !== (rate.eligible === 0 ? null : rate.hit / rate.eligible)) context.addIssue({ code: 'custom', message: 'capability cache hit rate denominator is inconsistent', path: ['rates', 'cacheHitByCapability'] })
  }
  if (receipt.durationUs.count < 100 && receipt.durationUs.p99 !== null) context.addIssue({ code: 'custom', message: 'p99 requires at least 100 samples', path: ['durationUs', 'p99'] })
  const unavailable = receipt.coverage.some((entry) => entry.status === 'unavailable' || entry.status === 'not-run')
  const expectedOutcome = receipt.calls.failed > 0 ? 'failed' : receipt.calls.incomplete > 0 || unavailable ? 'incomplete' : 'passed'
  if (receipt.outcome !== expectedOutcome) context.addIssue({ code: 'custom', message: 'receipt outcome does not match durable outcome facts', path: ['outcome'] })
})
export type BenchmarkReceiptV1 = z.infer<typeof BenchmarkReceiptV1Schema>

function percentile(sorted: readonly number[], rank: number, minimumSamples = 1): number | null {
  if (sorted.length < minimumSamples) return null
  return sorted[Math.ceil(rank * sorted.length) - 1] ?? null
}
function coverageRank(status: BenchmarkCoverage['status']): number {
  return status === 'failed' ? 4 : status === 'blocked' || status === 'timed-out' || status === 'cancelled' ? 3 : status === 'unavailable' || status === 'not-run' ? 2 : 1
}


/** Produces a content-free, deterministic receipt from already validated lifecycle calls. */
export function aggregateBenchmarkReceipt(calls: readonly ValidatedCapabilityCall[], declaredCoverage: readonly BenchmarkCoverage[] = []): BenchmarkReceiptV1 {
  const coverage = new Map<string, BenchmarkCoverage['status']>()
  for (const entry of declaredCoverage) {
    const parsed = BenchmarkCoverageSchema.parse(entry)
    if (coverage.has(parsed.capability)) throw new Error('duplicate benchmark coverage capability')
    coverage.set(parsed.capability, parsed.status)
  }
  const durations: number[] = []
  const cache = new Map<string, { domain: z.infer<typeof CapabilityCacheDomainSchema>, eligibility: z.infer<typeof CapabilityCacheEligibilitySchema>, disposition: z.infer<typeof CapabilityCacheDispositionSchema>, calls: number }>()
  let passed = 0; let failed = 0; let blocked = 0; let timedOut = 0; let cancelled = 0; let retries = 0; let callsWithRetries = 0; let observations = 0; let observationBytes = 0; let patches = 0; let patchBytes = 0; let patchFiles = 0
  for (const call of calls) {
    durations.push(call.terminal.durationUs)
    retries += call.terminal.retryCount
    if (call.terminal.retryCount > 0) callsWithRetries++
    const status = call.terminal.resolution === 'succeeded' ? 'passed' : call.terminal.resolution
    if (!coverage.has(call.capability) || coverageRank(status) >= coverageRank(coverage.get(call.capability)!)) coverage.set(call.capability, status)
    if (status === 'passed') passed++
    else if (status === 'failed') failed++
    else if (status === 'blocked') blocked++
    else if (status === 'timed-out') timedOut++
    else cancelled++
    for (const observation of [...call.attempts.map((attempt) => attempt.observation), call.terminal.observation]) if (observation) { observations++; observationBytes += observation.byteLength }
    if (call.terminal.patch) { patches++; patchBytes += call.terminal.patch.byteLength; patchFiles += call.terminal.patch.fileCount }
    const key = `${call.cache.domain}\u0000${call.cache.eligibility}\u0000${call.cache.disposition}`
    const group = cache.get(key) ?? { ...call.cache, calls: 0 }
    group.calls++
    cache.set(key, group)
  }
  durations.sort((left, right) => left - right)
  const incomplete = blocked + timedOut + cancelled
  const hasUnavailableCoverage = [...coverage.values()].some((status) => status === 'unavailable' || status === 'not-run')
  const outcome = failed > 0 ? 'failed' : incomplete > 0 || hasUnavailableCoverage ? 'incomplete' : 'passed'
  const startedCalls = calls.filter((call) => call.attempts.length > 0)
  const cacheRates = new Map<z.infer<typeof CapabilityCacheDomainSchema>, { domain: z.infer<typeof CapabilityCacheDomainSchema>; eligible: number; hit: number; miss: number }>()
  const capabilityCacheRates = new Map<string, { capability: string; domain: z.infer<typeof CapabilityCacheDomainSchema>; eligible: number; hit: number; miss: number }>()
  for (const call of calls) {
    if (call.cache.eligibility !== 'eligible') continue
    const rate = cacheRates.get(call.cache.domain) ?? { domain: call.cache.domain, eligible: 0, hit: 0, miss: 0 }
    rate.eligible++
    if (call.cache.disposition === 'hit') rate.hit++
    else if (call.cache.disposition === 'miss') rate.miss++
    cacheRates.set(call.cache.domain, rate)
    const capabilityKey = `${call.capability}\u0000${call.cache.domain}`
    const capabilityRate = capabilityCacheRates.get(capabilityKey) ?? { capability: call.capability, domain: call.cache.domain, eligible: 0, hit: 0, miss: 0 }
    capabilityRate.eligible++
    if (call.cache.disposition === 'hit') capabilityRate.hit++
    else if (call.cache.disposition === 'miss') capabilityRate.miss++
    capabilityCacheRates.set(capabilityKey, capabilityRate)
  }
  return BenchmarkReceiptV1Schema.parse({
    benchmarkVersion: 1,
    outcome,
    calls: { requested: calls.length, completed: calls.length, passed, failed, blocked, timedOut, cancelled, incomplete },
    durationUs: { count: durations.length, total: durations.reduce((sum, duration) => sum + duration, 0), min: durations[0] ?? null, max: durations.at(-1) ?? null, p50: percentile(durations, 0.5), p95: percentile(durations, 0.95), p99: percentile(durations, 0.99, 100) },
    retries: { total: retries, callsWithRetries },
    loopSuppression: { blocked, cacheHits: calls.filter((call) => call.cache.disposition === 'hit').length },
    observations: { count: observations, byteLength: observationBytes },
    patches: { count: patches, byteLength: patchBytes, fileCount: patchFiles },
    cache: [...cache.values()].sort((left, right) => `${left.domain}\u0000${left.eligibility}\u0000${left.disposition}`.localeCompare(`${right.domain}\u0000${right.eligibility}\u0000${right.disposition}`)),
    rates: {
      capabilitySuccess: calls.length === 0 ? null : passed / calls.length,
      startedExecutionSuccess: startedCalls.length === 0 ? null : startedCalls.filter((call) => call.terminal.resolution === 'succeeded').length / startedCalls.length,
      cacheHitByDomain: [...cacheRates.values()]
        .map((rate) => ({ ...rate, hitRate: rate.eligible === 0 ? null : rate.hit / rate.eligible }))
        .sort((left, right) => left.domain.localeCompare(right.domain)),
      cacheHitByCapability: [...capabilityCacheRates.values()]
        .map((rate) => ({ ...rate, hitRate: rate.eligible === 0 ? null : rate.hit / rate.eligible }))
        .sort((left, right) => `${left.capability}\u0000${left.domain}`.localeCompare(`${right.capability}\u0000${right.domain}`))
    },
    coverage: [...coverage.entries()].map(([capability, status]) => ({ capability, status })).sort((left, right) => left.capability.localeCompare(right.capability))
  })
}
