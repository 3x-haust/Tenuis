import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  ReadOnlyFixtureOutputSchema,
  ReadOnlyFixtureRequestSchema,
  type FixtureExecutionResult,
} from './read-only-fixture'
import { PYTHON_CAPABILITY_WORKER } from './python-worker-source'

export interface PythonCapabilityExecutorOptions {
  readonly pythonExecutable?: string
  readonly workerSource?: string
  readonly scheduleTimeout?: (callback: () => void, timeoutMs: number) => unknown
  readonly cancelTimeout?: (handle: unknown) => void
  readonly onDispatch?: (requestId: string) => void
}

type Pending = {
  readonly started: number
  readonly resolve: (result: FixtureExecutionResult) => void
  readonly timeout: unknown
  readonly removeAbort: () => void
}

const MAX_LINE_BYTES = 1_000_000

export class PythonCapabilityExecutor {
  private child: ChildProcessWithoutNullStreams | undefined
  private stdout = ''
  private stderrBytes = 0
  private sequence = 0
  private closing = false
  private readonly pending = new Map<string, Pending>()
  private readonly scheduleTimeout: (callback: () => void, timeoutMs: number) => unknown
  private readonly cancelTimeout: (handle: unknown) => void

  constructor(private readonly options: PythonCapabilityExecutorOptions = {}) {
    this.scheduleTimeout = options.scheduleTimeout ?? ((callback, timeoutMs) =>
      setTimeout(callback, timeoutMs))
    this.cancelTimeout = options.cancelTimeout ?? ((handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  processId(): number | undefined {
    return this.child?.pid
  }

  async execute(
    input: unknown,
    options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {}
  ): Promise<FixtureExecutionResult> {
    const started = performance.now()
    const parsed = ReadOnlyFixtureRequestSchema.safeParse(input)
    if (!parsed.success) return this.failure('failed', 'invalid-fixture', 'Read-only capability fixture is invalid.', started)
    const timeoutMs = options.timeoutMs ?? 30_000
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000) {
      return this.failure('failed', 'invalid-timeout', 'Python capability timeout is invalid.', started)
    }
    if (options.signal?.aborted) {
      return this.failure('cancelled', 'cancelled', 'Python capability execution was cancelled.', started)
    }
    const child = this.ensureProcess()
    const id = `python-${++this.sequence}`
    return new Promise((resolve) => {
      const settle = (
        status: 'timed-out' | 'cancelled',
        code: string,
        summary: string
      ): void => {
        const pending = this.take(id)
        if (pending) pending.resolve(this.failure(status, code, summary, pending.started))
      }
      const onAbort = (): void =>
        settle('cancelled', 'cancelled', 'Python capability execution was cancelled.')
      options.signal?.addEventListener('abort', onAbort, { once: true })
      const timeout = this.scheduleTimeout(
        () => settle('timed-out', 'timeout', 'Python capability execution timed out.'),
        timeoutMs
      )
      this.pending.set(id, {
        started,
        resolve,
        timeout,
        removeAbort: () => options.signal?.removeEventListener('abort', onAbort),
      })
      const envelope = `${JSON.stringify({ id, request: parsed.data })}\n`
      child.stdin.write(envelope, 'utf8', (error) => {
        if (error) {
          const pending = this.take(id)
          pending?.resolve(this.failure('failed', 'worker-write', 'Python worker is unavailable.', started))
          return
        }
        this.options.onDispatch?.(id)
      })
    })
  }

  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    const child = this.child
    this.child = undefined
    this.failAll('Python worker was closed.')
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      child.kill()
    })
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.closing) throw new Error('Python capability executor is closed')
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) return this.child
    const child = spawn(
      this.options.pythonExecutable ?? 'python3',
      ['-u', '-c', this.options.workerSource ?? PYTHON_CAPABILITY_WORKER],
      {
        shell: false,
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
        },
      }
    )
    this.child = child
    child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderrBytes += chunk.byteLength
      if (this.stderrBytes > MAX_LINE_BYTES) child.kill()
    })
    child.on('error', () => this.failAll('Python worker could not start.'))
    child.on('exit', () => {
      if (this.child === child) this.child = undefined
      this.failAll('Python worker exited.')
    })
    return child
  }

  private onStdout(chunk: Buffer): void {
    this.stdout += chunk.toString('utf8')
    if (Buffer.byteLength(this.stdout, 'utf8') > MAX_LINE_BYTES) {
      this.child?.kill()
      return
    }
    for (;;) {
      const boundary = this.stdout.indexOf('\n')
      if (boundary < 0) return
      const line = this.stdout.slice(0, boundary)
      this.stdout = this.stdout.slice(boundary + 1)
      this.onLine(line)
    }
  }

  private onLine(line: string): void {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return
    }
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string') return
    const pending = this.take(value.id)
    if (!pending) return
    if ('ok' in value && value.ok === true && 'output' in value) {
      const output = ReadOnlyFixtureOutputSchema.safeParse(value.output)
      if (output.success) {
        pending.resolve({
          status: 'succeeded',
          durationUs: this.duration(pending.started),
          output: output.data,
        })
        return
      }
    }
    pending.resolve(this.failure('failed', 'worker-response', 'Python worker returned an invalid response.', pending.started))
  }

  private take(id: string): Pending | undefined {
    const pending = this.pending.get(id)
    if (!pending) return undefined
    this.pending.delete(id)
    this.cancelTimeout(pending.timeout)
    pending.removeAbort()
    return pending
  }

  private failAll(summary: string): void {
    for (const [id, pending] of this.pending) {
      this.take(id)
      pending.resolve(this.failure('failed', 'worker-exit', summary, pending.started))
    }
  }

  private failure(
    status: 'failed' | 'timed-out' | 'cancelled',
    code: string,
    summary: string,
    started: number
  ): FixtureExecutionResult {
    return { status, durationUs: this.duration(started), error: { code, summary } }
  }

  private duration(started: number): number {
    return Math.max(0, Math.round((performance.now() - started) * 1_000))
  }
}
