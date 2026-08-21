import { z } from 'zod'

const RateSchema = z.number().finite().min(0).max(1).nullable()
const NonNegativeSchema = z.number().finite().min(0)
const CountSchema = z.number().int().min(0)

const DistributionSchema = z.object({
  count: CountSchema,
  mean: NonNegativeSchema.nullable(),
  p50: NonNegativeSchema.nullable(),
  p95: NonNegativeSchema.nullable(),
  minimum: NonNegativeSchema.nullable(),
  maximum: NonNegativeSchema.nullable(),
  coefficientOfVariation: NonNegativeSchema.nullable()
}).strict()

const RawCorpusCaseSchema = z.object({
  id: z.string().min(1).max(128),
  capability: z.enum(['searchText', 'searchSymbol']),
  querySha256: z.string().regex(/^[a-f0-9]{64}$/u),
  sampleCount: CountSchema,
  semanticSuccesses: CountSchema,
  directSuccesses: CountSchema
}).passthrough()

const RawCorpusSchema = z.object({
  version: CountSchema,
  caseCount: CountSchema,
  cases: z.array(RawCorpusCaseSchema).max(128)
}).strict()

const RawArmSummarySchema = z.object({
  requests: CountSchema,
  successes: CountSchema,
  failures: CountSchema.optional(),
  timeoutCount: CountSchema.optional(),
  uncachedInputTokens: CountSchema,
  totalInputTokens: CountSchema,
  cacheReadTokens: CountSchema,
  cacheWriteTokens: CountSchema,
  providerReportedWarmCacheHitRequestRate: RateSchema,
  providerReportedWarmCachedTokenRatio: RateSchema,
  providerRequestCount: CountSchema,
  maxInputTokensPerRequest: CountSchema,
  modelOutputValidityRate: RateSchema,
  providerRequests: CountSchema.optional(),
  repairAttempts: CountSchema.optional(),
  repairRate: RateSchema.optional(),
  normalizationAttempts: CountSchema.optional(),
  normalizationRate: RateSchema.optional(),
  capabilityStarted: CountSchema,
  capabilityCompleted: CountSchema.optional(),
  capabilitySucceeded: CountSchema,
  capabilitySuccessRate: RateSchema,
  capabilityOrphanCount: CountSchema.optional(),
  latencyMs: DistributionSchema.optional(),
  capabilityLatencyMs: DistributionSchema.optional(),
  throughputPerMinute: NonNegativeSchema.nullable().optional(),
  meanLatencyMs: NonNegativeSchema.optional()
}).passthrough()

const RawReportSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  mode: z.literal('paired-real-provider'),
  provider: z.string().min(1).max(256),
  model: z.string().min(1).max(256),
  requiredPairedSuccesses: CountSchema,
  pairAttempts: CountSchema,
  pairedSuccesses: CountSchema,
  corpus: RawCorpusSchema.optional(),
  semanticOnly: RawArmSummarySchema,
  directTool: RawArmSummarySchema,
  acceptance: z.object({
    minimumPairedSuccesses: CountSchema,
    minimumProviderReportedWarmCacheHitRequestRate: RateSchema.unwrap(),
    minimumCapabilitySuccessRate: RateSchema.unwrap(),
    minimumModelOutputValidityRate: RateSchema.unwrap().optional(),
    maximumInputTokensPerRequest: CountSchema
  }).passthrough(),
  accepted: z.boolean()
}).passthrough()

export type BenchmarkDistribution = z.infer<typeof DistributionSchema>

export interface RealBenchmarkArmSummary {
  requests: number
  successes: number
  failures: number
  timeoutCount: number
  uncachedInputTokens: number
  totalInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  providerReportedWarmCacheHitRequestRate: number | null
  providerReportedWarmCachedTokenRatio: number | null
  providerRequestCount: number
  maxInputTokensPerRequest: number
  modelOutputValidityRate: number | null
  providerRequests: number
  repairAttempts: number
  repairRate: number | null
  normalizationAttempts: number
  normalizationRate: number | null
  capabilityStarted: number
  capabilityCompleted: number
  capabilitySucceeded: number
  capabilitySuccessRate: number | null
  capabilityOrphanCount: number
  latencyMs: BenchmarkDistribution
  capabilityLatencyMs: BenchmarkDistribution
  throughputPerMinute: number | null
}

export interface RealBenchmarkReport {
  schemaVersion: 1 | 2
  mode: 'paired-real-provider'
  provider: string
  model: string
  requiredPairedSuccesses: number
  pairAttempts: number
  pairedSuccesses: number
  corpus: {
    version: number
    caseCount: number
    cases: {
      id: string
      capability: 'searchText' | 'searchSymbol'
      querySha256: string
      sampleCount: number
      semanticSuccesses: number
      directSuccesses: number
    }[]
  } | null
  semanticOnly: RealBenchmarkArmSummary
  directTool: RealBenchmarkArmSummary
  acceptance: {
    minimumPairedSuccesses: number
    minimumProviderReportedWarmCacheHitRequestRate: number
    minimumCapabilitySuccessRate: number
    minimumModelOutputValidityRate: number
    maximumInputTokensPerRequest: number
  }
  accepted: boolean
  artifactName: string
  capturedAt: string
}

const emptyDistribution = (): BenchmarkDistribution => ({
  count: 0,
  mean: null,
  p50: null,
  p95: null,
  minimum: null,
  maximum: null,
  coefficientOfVariation: null
})

function normalizeArm(input: z.infer<typeof RawArmSummarySchema>): RealBenchmarkArmSummary {
  const legacyLatency = input.meanLatencyMs === undefined
    ? emptyDistribution()
    : {
        count: input.requests,
        mean: input.meanLatencyMs,
        p50: null,
        p95: null,
        minimum: null,
        maximum: null,
        coefficientOfVariation: null
      }
  return {
    requests: input.requests,
    successes: input.successes,
    failures: input.failures ?? Math.max(0, input.requests - input.successes),
    timeoutCount: input.timeoutCount ?? 0,
    uncachedInputTokens: input.uncachedInputTokens,
    totalInputTokens: input.totalInputTokens,
    cacheReadTokens: input.cacheReadTokens,
    cacheWriteTokens: input.cacheWriteTokens,
    providerReportedWarmCacheHitRequestRate: input.providerReportedWarmCacheHitRequestRate,
    providerReportedWarmCachedTokenRatio: input.providerReportedWarmCachedTokenRatio,
    providerRequestCount: input.providerRequestCount,
    maxInputTokensPerRequest: input.maxInputTokensPerRequest,
    modelOutputValidityRate: input.modelOutputValidityRate,
    providerRequests: input.providerRequests ?? input.providerRequestCount,
    repairAttempts: input.repairAttempts ?? 0,
    repairRate: input.repairRate ?? 0,
    normalizationAttempts: input.normalizationAttempts ?? 0,
    normalizationRate: input.normalizationRate ?? 0,
    capabilityStarted: input.capabilityStarted,
    capabilityCompleted: input.capabilityCompleted ?? input.capabilityStarted,
    capabilitySucceeded: input.capabilitySucceeded,
    capabilitySuccessRate: input.capabilitySuccessRate,
    capabilityOrphanCount: input.capabilityOrphanCount ?? 0,
    latencyMs: input.latencyMs ?? legacyLatency,
    capabilityLatencyMs: input.capabilityLatencyMs ?? emptyDistribution(),
    throughputPerMinute: input.throughputPerMinute
      ?? (input.meanLatencyMs && input.meanLatencyMs > 0 ? 60_000 / input.meanLatencyMs : null)
  }
}

export function parseRealBenchmarkReport(
  input: unknown,
  metadata: { artifactName: string; capturedAt: string }
): RealBenchmarkReport {
  const parsed = RawReportSchema.parse(input)
  return {
    schemaVersion: parsed.schemaVersion,
    mode: parsed.mode,
    provider: parsed.provider,
    model: parsed.model,
    requiredPairedSuccesses: parsed.requiredPairedSuccesses,
    pairAttempts: parsed.pairAttempts,
    pairedSuccesses: parsed.pairedSuccesses,
    corpus: parsed.corpus
      ? {
          version: parsed.corpus.version,
          caseCount: parsed.corpus.caseCount,
          cases: parsed.corpus.cases.map((benchmarkCase) => ({ ...benchmarkCase }))
        }
      : null,
    semanticOnly: normalizeArm(parsed.semanticOnly),
    directTool: normalizeArm(parsed.directTool),
    acceptance: {
      minimumPairedSuccesses: parsed.acceptance.minimumPairedSuccesses,
      minimumProviderReportedWarmCacheHitRequestRate: parsed.acceptance.minimumProviderReportedWarmCacheHitRequestRate,
      minimumCapabilitySuccessRate: parsed.acceptance.minimumCapabilitySuccessRate,
      minimumModelOutputValidityRate: parsed.acceptance.minimumModelOutputValidityRate ?? 0.98,
      maximumInputTokensPerRequest: parsed.acceptance.maximumInputTokensPerRequest
    },
    accepted: parsed.accepted,
    artifactName: metadata.artifactName,
    capturedAt: metadata.capturedAt
  }
}
