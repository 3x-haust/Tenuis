import { readdir, readFile, stat } from 'node:fs/promises'
import type { ProjectId } from '../shared/protocol'
import { ProjectRelativePathSchema } from '../shared/protocol'
import { parseRealBenchmarkReport, type RealBenchmarkReport } from '../shared/real-benchmark'
import {
  ComparisonBenchmarkReceiptSchema,
  type ComparisonBenchmarkReceipt
} from '../shared/benchmark-comparison'
import type { ProjectRegistry } from './project-registry'

const BENCHMARK_DIRECTORY = 'artifacts/real-llm'
const BENCHMARK_NAME = /^paired-(\d+)\.json$/u
const MAX_REPORT_BYTES = 16 * 1024 * 1024
const EXECUTOR_BENCHMARK_PATH = 'artifacts/executor-comparison.json'

export async function loadLatestRealBenchmark(
  projects: ProjectRegistry,
  projectId: ProjectId
): Promise<RealBenchmarkReport | null> {
  let directory: string
  try {
    directory = await projects.resolvePath(
      projectId,
      ProjectRelativePathSchema.parse(BENCHMARK_DIRECTORY)
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (error instanceof Error && /no existing parent|unavailable/iu.test(error.message)) return null
    throw error
  }

  let names: string[]
  try {
    names = await readdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }

  const candidates = names
    .map((name) => ({ name, timestamp: Number(BENCHMARK_NAME.exec(name)?.[1] ?? Number.NaN) }))
    .filter((entry) => Number.isSafeInteger(entry.timestamp) && entry.timestamp > 0)
    .sort((left, right) => right.timestamp - left.timestamp)

  for (const candidate of candidates) {
    try {
      const relativePath = ProjectRelativePathSchema.parse(`${BENCHMARK_DIRECTORY}/${candidate.name}`)
      const path = await projects.resolvePath(projectId, relativePath)
      const metadata = await stat(path)
      if (!metadata.isFile() || metadata.size > MAX_REPORT_BYTES) continue
      return parseRealBenchmarkReport(JSON.parse(await readFile(path, 'utf8')), {
        artifactName: candidate.name,
        capturedAt: metadata.mtime.toISOString()
      })
    } catch {
      // A partial or malformed report is skipped in favor of the next complete artifact.
    }
  }
  return null
}

export async function loadExecutorComparison(
  projects: ProjectRegistry,
  projectId: ProjectId
): Promise<ComparisonBenchmarkReceipt | null> {
  try {
    const path = await projects.resolvePath(
      projectId,
      ProjectRelativePathSchema.parse(EXECUTOR_BENCHMARK_PATH)
    )
    const metadata = await stat(path)
    if (!metadata.isFile() || metadata.size > MAX_REPORT_BYTES) return null
    const artifact = JSON.parse(await readFile(path, 'utf8')) as { receipt?: unknown }
    return ComparisonBenchmarkReceiptSchema.parse(artifact.receipt)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (error instanceof Error && /no existing parent|unavailable/iu.test(error.message)) return null
    return null
  }
}
