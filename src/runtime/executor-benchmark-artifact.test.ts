import { mkdir, writeFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { runComparativeBenchmark } from '../shared/benchmark'
import { PythonCapabilityExecutor, executeTypeScriptFixture } from './capability-cache'

type Request =
  | {
      readonly capability: 'searchText' | 'searchSymbol'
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
        readonly ranges: readonly { readonly documentId: string; readonly startLine: number; readonly endLine: number }[]
      }
    }
  | {
      readonly capability: 'getDiagnostics'
      readonly input: {
        readonly diagnostics: readonly {
          readonly documentId: string
          readonly line: number
          readonly severity: 'error' | 'warning' | 'information'
          readonly message: string
        }[]
      }
    }

const documents = [
  { documentId: 'D1', text: 'export function ready() {\n  return runtime.ready\n}\n' },
  { documentId: 'D2', text: 'const runtimeReady = true\nconst unused = false\n' }
] as const

const fixtures: readonly Request[] = [
  { capability: 'searchText', input: { documents, query: 'ready', limit: 10 } },
  { capability: 'searchSymbol', input: { documents, query: 'ready', limit: 10 } },
  { capability: 'readRanges', input: { documents, ranges: [{ documentId: 'D1', startLine: 1, endLine: 2 }] } },
  {
    capability: 'getDiagnostics',
    input: {
      diagnostics: [{
        documentId: 'D2',
        line: 2,
        severity: 'warning',
        message: 'Unused declaration'
      }]
    }
  }
]

function measured<T extends {
  readonly status: 'succeeded' | 'failed' | 'timed-out' | 'cancelled'
  readonly durationUs: number
  readonly output?: unknown
  readonly error?: { readonly code: string; readonly summary: string }
}>(result: T, cacheState: 'cold' | 'warm') {
  return {
    ...result,
    capabilityCache: cacheState === 'cold' ? 'miss' as const : 'hit' as const,
    toolCalls: {
      attempted: 1,
      succeeded: result.status === 'succeeded' ? 1 : 0
    }
  }
}

describe('executor comparison evidence', () => {
  it('records 400 parity-checked samples for TypeScript and Python concurrency 1/4/8', async () => {
    const pythonPools = ([1, 4, 8] as const).map((concurrency) => ({
      concurrency,
      cursor: 0,
      workers: Array.from({ length: concurrency }, () => new PythonCapabilityExecutor())
    }))
    try {
      const receipt = await runComparativeBenchmark({
        fixtures,
        repetitions: 100,
        executors: [
          {
            id: 'typescript',
            run: (fixture, context) =>
              measured(executeTypeScriptFixture(fixture), context.cacheState)
          },
          ...pythonPools.map((pool) => ({
            id: `python-${pool.concurrency}`,
            concurrency: pool.concurrency,
            run: async (fixture: Request, context: { cacheState: 'cold' | 'warm' }) => {
              const worker = pool.workers[pool.cursor % pool.workers.length]!
              pool.cursor += 1
              return measured(await worker.execute(fixture), context.cacheState)
            }
          }))
        ]
      })
      expect(receipt.measurementStatus).toBe('complete')
      expect(receipt.integrity.outputMismatches).toBe(0)
      expect(receipt.executors.every((executor) =>
        executor.sampleCount === 400 &&
        executor.successRate === 1 &&
        executor.toolCalls.successRate === 1
      )).toBe(true)
      expect(receipt.executors.map(({ id, concurrency }) => ({ id, concurrency }))).toEqual([
        { id: 'typescript', concurrency: 1 },
        { id: 'python-1', concurrency: 1 },
        { id: 'python-4', concurrency: 4 },
        { id: 'python-8', concurrency: 8 }
      ])
      await mkdir('artifacts', { recursive: true })
      await writeFile(
        'artifacts/executor-comparison.json',
        `${JSON.stringify({
          capturedAt: new Date().toISOString(),
          scope: 'local read-only executor comparison; no provider calls',
          providerCache: 'unmeasured',
          receipt
        }, null, 2)}\n`,
        'utf8'
      )
    } finally {
      await Promise.all(pythonPools.flatMap(({ workers }) => workers.map((worker) => worker.close())))
    }
  })
})
