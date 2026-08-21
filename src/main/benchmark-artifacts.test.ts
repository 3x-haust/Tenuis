import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadExecutorComparison, loadLatestRealBenchmark } from './benchmark-artifacts'
import { ProjectRegistry } from './project-registry'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function arm() {
  return {
    requests: 20,
    successes: 20,
    failures: 0,
    timeoutCount: 0,
    uncachedInputTokens: 100,
    totalInputTokens: 1000,
    cacheReadTokens: 900,
    cacheWriteTokens: 0,
    providerReportedWarmCacheHitRequestRate: 1,
    providerReportedWarmCachedTokenRatio: 0.9,
    providerRequestCount: 20,
    maxInputTokensPerRequest: 100,
    modelOutputValidityRate: 1,
    providerRequests: 20,
    repairAttempts: 0,
    repairRate: 0,
    capabilityStarted: 20,
    capabilityCompleted: 20,
    capabilitySucceeded: 20,
    capabilitySuccessRate: 1,
    capabilityOrphanCount: 0,
    latencyMs: { count: 20, mean: 100, p50: 90, p95: 130, minimum: 80, maximum: 140, coefficientOfVariation: 0.1 },
    capabilityLatencyMs: { count: 20, mean: 2, p50: 1.5, p95: 3, minimum: 1, maximum: 4, coefficientOfVariation: 0.2 },
    throughputPerMinute: 600
  }
}

describe('real benchmark artifacts', () => {
  it('loads the latest complete report and skips a newer malformed artifact', async () => {
    const base = await mkdtemp(join(tmpdir(), '3xhaustdesktop-benchmark-'))
    roots.push(base)
    const projectRoot = join(base, 'project')
    const artifactRoot = join(projectRoot, 'artifacts', 'real-llm')
    await mkdir(artifactRoot, { recursive: true })
    await writeFile(join(artifactRoot, 'paired-100.json'), JSON.stringify({
      schemaVersion: 2,
      mode: 'paired-real-provider',
      provider: 'openai-codex',
      model: 'gpt-5.6-terra',
      requiredPairedSuccesses: 20,
      pairAttempts: 20,
      pairedSuccesses: 20,
      corpus: {
        version: 1,
        caseCount: 1,
        cases: [{
          id: 'fixture-symbol',
          capability: 'searchSymbol',
          querySha256: 'a'.repeat(64),
          evidenceCharacters: 4096,
          evidenceSha256: 'b'.repeat(64),
          attemptCount: 21,
          sampleCount: 40,
          semanticSuccesses: 20,
          directSuccesses: 20
        }]
      },
      semanticOnly: arm(),
      directTool: arm(),
      acceptance: {
        minimumPairedSuccesses: 20,
        minimumProviderReportedWarmCacheHitRequestRate: 0.98,
        minimumCapabilitySuccessRate: 0.98,
        maximumInputTokensPerRequest: 5000
      },
      accepted: true
    }))
    await writeFile(join(artifactRoot, 'paired-200.json'), '{')

    const registry = await ProjectRegistry.open(join(base, 'projects.json'))
    const project = await registry.register(projectRoot, { trust: 'trusted' })
    const report = await loadLatestRealBenchmark(registry, project.id)

    expect(report).toMatchObject({
      artifactName: 'paired-100.json',
      pairedSuccesses: 20,
      accepted: true,
      corpus: {
        caseCount: 1,
        cases: [{ id: 'fixture-symbol', capability: 'searchSymbol' }]
      },
      semanticOnly: {
        capabilityLatencyMs: { p95: 3 },
        providerReportedWarmCacheHitRequestRate: 1
      }
    })
  })

  it('returns null when a project has no benchmark directory', async () => {
    const base = await mkdtemp(join(tmpdir(), '3xhaustdesktop-benchmark-empty-'))
    roots.push(base)
    const projectRoot = join(base, 'project')
    await mkdir(projectRoot)
    const registry = await ProjectRegistry.open(join(base, 'projects.json'))
    const project = await registry.register(projectRoot)
    await expect(loadLatestRealBenchmark(registry, project.id)).resolves.toBeNull()
  })

  it('loads a bounded TS/Python executor comparison artifact', async () => {
    const base = await mkdtemp(join(tmpdir(), '3xhaustdesktop-executor-benchmark-'))
    roots.push(base)
    const projectRoot = join(base, 'project')
    await mkdir(join(projectRoot, 'artifacts'), { recursive: true })
    await writeFile(join(projectRoot, 'artifacts', 'executor-comparison.json'), JSON.stringify({
      receipt: {
        benchmarkVersion: 2,
        measurementStatus: 'complete',
        configuration: {
          fixtureDigest: 'a'.repeat(64),
          fixtureCount: 1,
          repetitions: 1,
          sampleCount: 1
        },
        integrity: { sameFixtures: true, sameSampleCount: true, outputMismatches: 0 },
        executors: [{
          id: 'typescript',
          concurrency: 1,
          wallTimeUs: 10,
          throughputPerSecond: 100000,
          measured: true,
          sampleCount: 1,
          successes: 1,
          failures: 0,
          successRate: 1,
          toolCalls: { attempted: 1, succeeded: 1, successRate: 1 },
          latencyUs: { count: 1, min: 10, max: 10, p50: 10, p95: 10, mean: 10, stability: 1 },
          capabilityCache: { status: 'measured', eligible: 1, hits: 0, misses: 1, hitRate: 0 },
          providerCache: { status: 'unmeasured', eligible: 0, hits: 0, misses: 0, hitRate: null }
        }],
        providers: []
      }
    }))

    const registry = await ProjectRegistry.open(join(base, 'projects.json'))
    const project = await registry.register(projectRoot)
    await expect(loadExecutorComparison(registry, project.id)).resolves.toMatchObject({
      measurementStatus: 'complete',
      executors: [{ id: 'typescript', concurrency: 1, successRate: 1 }]
    })
  })
})
