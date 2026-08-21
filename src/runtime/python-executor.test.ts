import { afterEach, describe, expect, it } from 'vitest'
import * as runtimeModule from './capability-cache'

type DocumentFixture = { readonly documentId: string; readonly text: string }
type ReadOnlyRequest =
  | {
      readonly capability: 'searchText' | 'searchSymbol'
      readonly input: {
        readonly documents: readonly DocumentFixture[]
        readonly query: string
        readonly limit: number
      }
    }
  | {
      readonly capability: 'readRanges'
      readonly input: {
        readonly documents: readonly DocumentFixture[]
        readonly ranges: readonly {
          readonly documentId: string
          readonly startLine: number
          readonly endLine: number
        }[]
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

type ExecutionResult =
  | { readonly status: 'succeeded'; readonly durationUs: number; readonly output: unknown }
  | {
      readonly status: 'failed' | 'timed-out' | 'cancelled'
      readonly durationUs: number
      readonly error: { readonly code: string; readonly summary: string }
    }

type PythonExecutorInstance = {
  readonly execute: (
    request: ReadOnlyRequest,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }
  ) => Promise<ExecutionResult>
  readonly processId: () => number | undefined
  readonly close: () => Promise<void>
}

type PythonExecutorConstructor = new (options?: {
  readonly pythonExecutable?: string
  readonly workerSource?: string
  readonly scheduleTimeout?: (callback: () => void, timeoutMs: number) => unknown
  readonly cancelTimeout?: (handle: unknown) => void
  readonly onDispatch?: (requestId: string) => void
}) => PythonExecutorInstance

function executor(
  options?: ConstructorParameters<PythonExecutorConstructor>[0]
): PythonExecutorInstance {
  const Executor = (
    runtimeModule as unknown as { PythonCapabilityExecutor?: PythonExecutorConstructor }
  ).PythonCapabilityExecutor
  expect(Executor, 'Python capability executor must exist').toBeTypeOf('function')
  if (!Executor) throw new Error('Python capability executor must exist')
  const instance = new Executor(options)
  executors.push(instance)
  return instance
}

function baseline(request: ReadOnlyRequest): ExecutionResult {
  const execute = (
    runtimeModule as unknown as {
      executeTypeScriptFixture?: (input: ReadOnlyRequest) => ExecutionResult
    }
  ).executeTypeScriptFixture
  expect(execute, 'TypeScript fixture executor must exist').toBeTypeOf('function')
  if (!execute) throw new Error('TypeScript fixture executor must exist')
  return execute(request)
}

function output(result: ExecutionResult): unknown {
  expect(result.status).toBe('succeeded')
  if (result.status !== 'succeeded') throw new Error(result.error.summary)
  return result.output
}

const documents: readonly DocumentFixture[] = [
  {
    documentId: 'document-1',
    text: 'export function ready() {\n  return runtime.ready\n}\n',
  },
  {
    documentId: 'document-2',
    text: 'const runtimeReady = true\nconst other = false\n',
  },
]

const requests: readonly ReadOnlyRequest[] = [
  {
    capability: 'searchText',
    input: { documents, query: 'ready', limit: 10 },
  },
  {
    capability: 'searchSymbol',
    input: { documents, query: 'ready', limit: 10 },
  },
  {
    capability: 'readRanges',
    input: {
      documents,
      ranges: [{ documentId: 'document-1', startLine: 1, endLine: 2 }],
    },
  },
  {
    capability: 'getDiagnostics',
    input: {
      diagnostics: [{
        documentId: 'document-2',
        line: 2,
        severity: 'warning',
        message: 'Unused declaration',
      }],
    },
  },
]

const executors: PythonExecutorInstance[] = []
afterEach(async () => {
  await Promise.all(executors.splice(0).map((candidate) => candidate.close()))
})

describe('PythonCapabilityExecutor', () => {
  it('matches the TypeScript executor over the identical read-only corpus', async () => {
    const python = executor()

    for (const request of requests) {
      const pythonResult = await python.execute(request)
      expect(output(pythonResult)).toEqual(output(baseline(request)))
    }
  })

  it('reuses one persistent worker for concurrent newline-delimited requests', async () => {
    const python = executor()

    const results = await Promise.all(requests.map((request) => python.execute(request)))
    const pid = python.processId()

    expect(pid).toBeTypeOf('number')
    expect(new Set(results.map(({ status }) => status))).toEqual(new Set(['succeeded']))
    expect(results.map(output)).toEqual(requests.map((request) => output(baseline(request))))
    expect(python.processId()).toBe(pid)
  })

  it('normalizes a bounded timeout without terminating the persistent worker', async () => {
    let timeout: (() => void) | undefined
    let markDispatched: (() => void) | undefined
    const dispatched = new Promise<void>((resolve) => {
      markDispatched = resolve
    })
    const python = executor({
      workerSource: 'import sys\nfor _line in sys.stdin:\n    pass\n',
      scheduleTimeout: (callback) => {
        timeout = callback
        return 'timeout-handle'
      },
      cancelTimeout: () => undefined,
      onDispatch: () => markDispatched?.(),
    })

    const pending = python.execute(requests[0]!, { timeoutMs: 25 })
    await dispatched
    expect(timeout).toBeTypeOf('function')
    timeout?.()

    await expect(pending).resolves.toMatchObject({
      status: 'timed-out',
      error: { code: 'timeout', summary: 'Python capability execution timed out.' },
    })
    expect(python.processId()).toBeTypeOf('number')
  })

  it('cancels an active request at an exact dispatch barrier', async () => {
    let markDispatched: (() => void) | undefined
    const dispatched = new Promise<void>((resolve) => {
      markDispatched = resolve
    })
    const python = executor({
      workerSource: 'import sys\nfor _line in sys.stdin:\n    pass\n',
      onDispatch: () => markDispatched?.(),
    })
    const controller = new AbortController()

    const pending = python.execute(requests[0]!, {
      timeoutMs: 1_000,
      signal: controller.signal,
    })
    await dispatched
    controller.abort()

    await expect(pending).resolves.toMatchObject({
      status: 'cancelled',
      error: { code: 'cancelled', summary: 'Python capability execution was cancelled.' },
    })
  })
})
