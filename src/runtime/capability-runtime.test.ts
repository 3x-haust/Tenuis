import { describe, expect, it } from 'vitest'
import type { CapabilityInvocation } from '../shared/semantic-runtime'
import { CapabilityCache } from './capability-cache'
import * as capabilityModule from './capability-cache'

type CapabilityResult = {
  readonly summary: string
  readonly bytes: Uint8Array
}

type CapabilityObservation = {
  readonly status: 'succeeded' | 'failed' | 'blocked' | 'timed-out' | 'cancelled'
  readonly summary: string
  readonly attempts: number
  readonly cache: 'hit' | 'miss' | 'bypass'
  readonly artifact?: { readonly digest: string; readonly byteLength: number }
}

type RuntimeOptions = {
  readonly cache: CapabilityCache
  readonly authorize: (invocation: CapabilityInvocation) => Promise<boolean>
  readonly execute: (
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ) => Promise<CapabilityResult>
  readonly workspaceRevision: (projectId: string) => string
  readonly revisionIsCurrent?: (invocation: CapabilityInvocation) => boolean
  readonly scheduleTimeout?: (callback: () => void, timeoutMs: number) => () => void
}

type CapabilityRuntimeInstance = {
  readonly run: (invocation: CapabilityInvocation) => Promise<CapabilityObservation>
}

type CapabilityRuntimeConstructor = new (options: RuntimeOptions) => CapabilityRuntimeInstance

function runtimeConstructor(): CapabilityRuntimeConstructor {
  const constructor = (
    capabilityModule as unknown as { CapabilityRuntime?: CapabilityRuntimeConstructor }
  ).CapabilityRuntime
  expect(constructor, 'capability runtime must exist').toBeTypeOf('function')
  if (!constructor) throw new Error('capability runtime must exist')
  return constructor
}

function invocation(
  overrides: Partial<CapabilityInvocation> = {}
): CapabilityInvocation {
  return {
    capability: 'searchText',
    risk: 'read',
    cache: 'revision',
    timeoutMs: 5_000,
    maxAttempts: 2,
    idempotencyKey: 'inv_1234abcd',
    input: { projectId: 'project-1', query: 'runtime.ready' },
    ...overrides,
  }
}

function runtime(
  overrides: Partial<RuntimeOptions> = {}
): CapabilityRuntimeInstance {
  const Runtime = runtimeConstructor()
  return new Runtime({
    cache: new CapabilityCache({ maxEntries: 16, maxBytes: 1_000_000 }),
    authorize: async () => true,
    execute: async () => ({ summary: 'Found two matches', bytes: Buffer.from('raw result') }),
    workspaceRevision: () => 'a'.repeat(64),
    ...overrides,
  })
}

describe('CapabilityRuntime', () => {
  it('blocks denied risk before executing', async () => {
    let executions = 0
    const subject = runtime({
      authorize: async () => false,
      execute: async () => {
        executions += 1
        return { summary: 'must not execute', bytes: Buffer.from('no') }
      },
    })

    await expect(subject.run(invocation({ risk: 'write', cache: 'bypass' }))).resolves.toMatchObject({
      status: 'blocked',
      attempts: 0,
      cache: 'bypass',
    })
    expect(executions).toBe(0)
  })

  it('coalesces concurrent idempotent calls and rejects key conflicts', async () => {
    let executions = 0
    let release: ((result: CapabilityResult) => void) | undefined
    let markStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const subject = runtime({
      execute: async () => {
        executions += 1
        markStarted?.()
        return new Promise<CapabilityResult>((resolve) => {
          release = resolve
        })
      },
    })
    const first = subject.run(invocation())
    const duplicate = subject.run(invocation())

    await started
    expect(executions).toBe(1)
    release?.({ summary: 'done', bytes: Buffer.from('result') })
    await expect(Promise.all([first, duplicate])).resolves.toHaveLength(2)
    expect(executions).toBe(1)
    await expect(
      subject.run(invocation({ input: { projectId: 'project-1', query: 'different' } }))
    ).rejects.toThrow('idempotency')
  })

  it('serves revision-bound cache hits without executing again', async () => {
    let executions = 0
    const subject = runtime({
      execute: async () => {
        executions += 1
        return { summary: 'fresh result', bytes: Buffer.from('cached bytes') }
      },
    })

    await expect(subject.run(invocation({ idempotencyKey: 'inv_first001' }))).resolves.toMatchObject({
      status: 'succeeded',
      cache: 'miss',
    })
    await expect(subject.run(invocation({ idempotencyKey: 'inv_second02' }))).resolves.toMatchObject({
      status: 'succeeded',
      cache: 'hit',
    })
    expect(executions).toBe(1)
  })

  it('retries declared transient failures only', async () => {
    let attempts = 0
    const subject = runtime({
      execute: async () => {
        attempts += 1
        if (attempts === 1) throw { code: 'temporary', retryable: true }
        return { summary: 'recovered', bytes: Buffer.from('ok') }
      },
    })

    await expect(subject.run(invocation())).resolves.toMatchObject({
      status: 'succeeded',
      attempts: 2,
    })
    expect(attempts).toBe(2)

    const terminal = runtime({
      execute: async () => {
        throw { code: 'conflict', retryable: false }
      },
    })
    await expect(terminal.run(invocation())).resolves.toMatchObject({
      status: 'failed',
      attempts: 1,
    })
  })

  it('aborts at the code-owned timeout without fixed waits', async () => {
    let expire: (() => void) | undefined
    let observedTimeout = 0
    let markScheduled: (() => void) | undefined
    const scheduled = new Promise<void>((resolve) => {
      markScheduled = resolve
    })
    const subject = runtime({
      scheduleTimeout: (callback, timeoutMs) => {
        observedTimeout = timeoutMs
        expire = callback
        markScheduled?.()
        return () => undefined
      },
      execute: async (_request, signal) =>
        new Promise<CapabilityResult>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject({ code: 'aborted', retryable: false }), {
            once: true,
          })
        }),
    })

    const pending = subject.run(invocation({ timeoutMs: 73 }))
    await scheduled
    expect(observedTimeout).toBe(73)
    expire?.()
    await expect(pending).resolves.toMatchObject({
      status: 'timed-out',
      attempts: 1,
    })
  })

  it('rejects stale patch revisions before mutation', async () => {
    let executions = 0
    const subject = runtime({
      revisionIsCurrent: () => false,
      execute: async () => {
        executions += 1
        return { summary: 'must not mutate', bytes: Buffer.from('no') }
      },
    })

    await expect(
      subject.run(invocation({ capability: 'applyPatch', risk: 'write', cache: 'bypass' }))
    ).resolves.toMatchObject({
      status: 'failed',
      summary: expect.stringMatching(/stale/i),
      attempts: 0,
    })
    expect(executions).toBe(0)
  })

  it('returns bounded artifact metadata without raw bytes', async () => {
    const observation = await runtime().run(invocation())

    expect(observation).toMatchObject({
      status: 'succeeded',
      summary: 'Found two matches',
      artifact: { byteLength: 10, digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    })
    expect(observation).not.toHaveProperty('bytes')
    expect(observation).not.toHaveProperty('rawOutput')
  })
})
