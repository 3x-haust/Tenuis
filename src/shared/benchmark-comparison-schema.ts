import { z } from 'zod'

export const BenchmarkExecutorIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
const CountSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const RateSchema = z.number().min(0).max(1).nullable()
const DurationSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const NullableDurationSchema = DurationSchema.nullable()

const LatencySchema = z.object({
  count: CountSchema,
  min: NullableDurationSchema,
  max: NullableDurationSchema,
  p50: NullableDurationSchema,
  p95: NullableDurationSchema,
  mean: z.number().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  stability: RateSchema,
}).strict().superRefine((latency, context) => {
  const summaries = [latency.min, latency.max, latency.p50, latency.p95, latency.mean, latency.stability]
  if (latency.count === 0 && summaries.some((value) => value !== null)) {
    context.addIssue({ code: 'custom', message: 'empty latency metrics require null summaries' })
  }
  if (latency.count > 0 && summaries.some((value) => value === null)) {
    context.addIssue({ code: 'custom', message: 'measured latency metrics require summaries' })
  }
})

const MeasuredCacheSchema = z.object({
  status: z.literal('measured'),
  eligible: CountSchema,
  hits: CountSchema,
  misses: CountSchema,
  hitRate: RateSchema,
}).strict().superRefine((cache, context) => {
  if (cache.eligible !== cache.hits + cache.misses) {
    context.addIssue({ code: 'custom', message: 'cache eligibility denominator is inconsistent' })
  }
  const expected = cache.eligible === 0 ? null : cache.hits / cache.eligible
  if (cache.hitRate !== expected) {
    context.addIssue({ code: 'custom', message: 'cache hit rate is inconsistent' })
  }
})

const ExecutorMetricsSchema = z.object({
  id: BenchmarkExecutorIdSchema,
  concurrency: z.union([z.literal(1), z.literal(4), z.literal(8)]),
  wallTimeUs: DurationSchema,
  throughputPerSecond: z.number().min(0).max(Number.MAX_SAFE_INTEGER),
  measured: z.literal(true),
  sampleCount: CountSchema,
  successes: CountSchema,
  failures: CountSchema,
  successRate: z.number().min(0).max(1),
  toolCalls: z.object({
    attempted: CountSchema,
    succeeded: CountSchema,
    successRate: RateSchema,
  }).strict(),
  latencyUs: LatencySchema,
  capabilityCache: MeasuredCacheSchema,
  providerCache: z.object({
    status: z.literal('unmeasured'),
    eligible: z.literal(0),
    hits: z.literal(0),
    misses: z.literal(0),
    hitRate: z.null(),
  }).strict(),
}).strict().superRefine((metrics, context) => {
  if (metrics.sampleCount !== metrics.successes + metrics.failures) {
    context.addIssue({ code: 'custom', message: 'executor sample denominator is inconsistent' })
  }
  if (metrics.successRate !== (metrics.sampleCount === 0 ? 0 : metrics.successes / metrics.sampleCount)) {
    context.addIssue({ code: 'custom', message: 'executor success rate is inconsistent' })
  }
  if (metrics.toolCalls.succeeded > metrics.toolCalls.attempted) {
    context.addIssue({ code: 'custom', message: 'tool successes exceed attempts' })
  }
  const toolRate = metrics.toolCalls.attempted === 0
    ? null
    : metrics.toolCalls.succeeded / metrics.toolCalls.attempted
  if (metrics.toolCalls.successRate !== toolRate) {
    context.addIssue({ code: 'custom', message: 'tool success rate is inconsistent' })
  }
  if (metrics.latencyUs.count !== metrics.sampleCount) {
    context.addIssue({ code: 'custom', message: 'latency sample count is inconsistent' })
  }
})

export const ComparisonBenchmarkReceiptSchema = z.object({
  benchmarkVersion: z.literal(2),
  measurementStatus: z.enum(['complete', 'partial', 'failed']),
  configuration: z.object({
    fixtureDigest: z.string().length(64).regex(/^[a-f0-9]+$/),
    fixtureCount: z.number().int().min(1).max(1_000),
    repetitions: z.number().int().min(1).max(1_000),
    sampleCount: z.number().int().min(1).max(1_000_000),
  }).strict(),
  integrity: z.object({
    sameFixtures: z.literal(true),
    sameSampleCount: z.literal(true),
    outputMismatches: CountSchema,
  }).strict(),
  executors: z.array(ExecutorMetricsSchema).min(1).max(8),
  providers: z.array(z.object({
    providerId: BenchmarkExecutorIdSchema,
    status: z.literal('unmeasured'),
    sampleCount: z.literal(0),
    successRate: z.null(),
  }).strict()).max(64),
}).strict().superRefine((receipt, context) => {
  const expectedSamples = receipt.configuration.fixtureCount * receipt.configuration.repetitions
  if (receipt.configuration.sampleCount !== expectedSamples) {
    context.addIssue({ code: 'custom', message: 'configured sample count is inconsistent' })
  }
  if (receipt.executors.some(({ sampleCount }) => sampleCount !== expectedSamples)) {
    context.addIssue({ code: 'custom', message: 'executor sample counts are inconsistent' })
  }
  if (new Set(receipt.executors.map(({ id }) => id)).size !== receipt.executors.length) {
    context.addIssue({ code: 'custom', message: 'executor identifiers must be unique' })
  }
  if (new Set(receipt.providers.map(({ providerId }) => providerId)).size !== receipt.providers.length) {
    context.addIssue({ code: 'custom', message: 'provider identifiers must be unique' })
  }
  if (receipt.integrity.outputMismatches > expectedSamples * Math.max(1, receipt.executors.length - 1)) {
    context.addIssue({ code: 'custom', message: 'output mismatch count is impossible' })
  }
  const failed = receipt.integrity.outputMismatches > 0 ||
    receipt.executors.some(({ failures }) => failures > 0)
  const expectedStatus = failed ? 'failed' : receipt.providers.length > 0 ? 'partial' : 'complete'
  if (receipt.measurementStatus !== expectedStatus) {
    context.addIssue({ code: 'custom', message: 'measurement status contradicts observed facts' })
  }
})
export type ComparisonBenchmarkReceipt = z.infer<typeof ComparisonBenchmarkReceiptSchema>

export const BenchmarkRunResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('succeeded'),
    durationUs: DurationSchema,
    output: z.unknown(),
    capabilityCache: z.enum(['hit', 'miss']),
    toolCalls: z.object({ attempted: CountSchema, succeeded: CountSchema }).strict(),
  }).strict(),
  z.object({
    status: z.enum(['failed', 'timed-out', 'cancelled']),
    durationUs: DurationSchema,
    error: z.object({ code: z.string(), summary: z.string() }).strict(),
    capabilityCache: z.enum(['hit', 'miss']),
    toolCalls: z.object({ attempted: CountSchema, succeeded: CountSchema }).strict(),
  }).strict(),
]).superRefine((result, context) => {
  if (result.toolCalls.succeeded > result.toolCalls.attempted) {
    context.addIssue({ code: 'custom', message: 'tool successes exceed attempts' })
  }
})
export type BenchmarkRunResult = z.infer<typeof BenchmarkRunResultSchema>
