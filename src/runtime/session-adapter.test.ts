import { describe, expect, it } from 'vitest'
import {
  DurablePayloadSchema,
  type DurablePayload,
  type SemanticOutput,
} from '../shared/protocol'
import * as runtimeModule from './capability-cache'

type TurnMode = 'prompt' | 'steer' | 'followUp'

type SemanticEngine = {
  readonly prompt: (text: string, signal: AbortSignal) => Promise<unknown>
  readonly steer: (text: string, signal: AbortSignal) => Promise<unknown>
  readonly followUp: (text: string, signal: AbortSignal) => Promise<unknown>
  readonly abort: () => void
}

type SessionAdapterInstance = {
  readonly start: (input: {
    readonly sessionId: string
    readonly taskId: string
    readonly projectId: string
    readonly connectionBindingId: string
    readonly turnId: string
    readonly prompt: string
  }) => Promise<void>
  readonly steer: (sessionId: string, turnId: string, prompt: string) => Promise<void>
  readonly followUp: (sessionId: string, turnId: string, prompt: string) => Promise<void>
  readonly cancel: (sessionId: string) => Promise<void>
  readonly waitForIdle: (sessionId: string) => Promise<void>
}

type SessionAdapterConstructor = new (options: {
  readonly createEngine: (binding: {
    readonly projectId: string
    readonly connectionBindingId: string
  }) => Promise<SemanticEngine>
  readonly append: (sessionId: string, payload: DurablePayload) => Promise<void> | void
}) => SessionAdapterInstance

function adapter(options: ConstructorParameters<SessionAdapterConstructor>[0]): SessionAdapterInstance {
  const Adapter = (
    runtimeModule as unknown as { SemanticSessionAdapter?: SessionAdapterConstructor }
  ).SemanticSessionAdapter
  expect(Adapter, 'semantic session adapter must exist').toBeTypeOf('function')
  if (!Adapter) throw new Error('semantic session adapter must exist')
  return new Adapter(options)
}

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined
  let reject: ((reason: unknown) => void) | undefined
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return {
    promise,
    resolve: (value: T) => resolve?.(value),
    reject: (reason: unknown) => reject?.(reason),
  }
}

class FakeEngine implements SemanticEngine {
  readonly calls: { mode: TurnMode; text: string; signal: AbortSignal }[] = []
  readonly turns = [
    deferred<unknown>(),
    deferred<unknown>(),
    deferred<unknown>(),
  ]
  private readonly callWaiters: (() => void)[] = []
  abortCount = 0

  prompt(text: string, signal: AbortSignal): Promise<unknown> {
    return this.call('prompt', text, signal)
  }
  steer(text: string, signal: AbortSignal): Promise<unknown> {
    return this.call('steer', text, signal)
  }
  followUp(text: string, signal: AbortSignal): Promise<unknown> {
    return this.call('followUp', text, signal)
  }
  abort(): void {
    this.abortCount += 1
  }
  waitForCalls(count: number): Promise<void> {
    if (this.calls.length >= count) return Promise.resolve()
    return new Promise((resolve) => this.callWaiters.push(resolve))
  }
  private call(mode: TurnMode, text: string, signal: AbortSignal): Promise<unknown> {
    const turn = this.turns[this.calls.length]
    if (!turn) throw new Error('unexpected FakeEngine turn')
    this.calls.push({ mode, text, signal })
    for (const waiter of this.callWaiters.splice(0)) waiter()
    signal.addEventListener('abort', () => turn.reject({ code: 'cancelled' }), { once: true })
    return turn.promise
  }
}

const inspectOutput: SemanticOutput = {
  kind: 'intent',
  payload: { kind: 'search', mode: 'text', query: 'runtime.ready' },
}
const diagnoseOutput: SemanticOutput = {
  kind: 'intent',
  payload: { kind: 'diagnose', documentIds: ['document-1'] },
}

function fixture(engine = new FakeEngine()) {
  const events: { sessionId: string; payload: DurablePayload }[] = []
  const bindings: unknown[] = []
  const subject = adapter({
    createEngine: async (binding) => {
      bindings.push(binding)
      return engine
    },
    append: (sessionId, payload) => {
      events.push({ sessionId, payload: DurablePayloadSchema.parse(payload) })
    },
  })
  return { subject, engine, events, bindings }
}

const startInput = {
  sessionId: 'session-1',
  taskId: 'task-1',
  projectId: 'project-1',
  connectionBindingId: 'binding-1',
  turnId: 'turn-1',
  prompt: 'Inspect the runtime',
}

describe('SemanticSessionAdapter', () => {
  it('streams normalized semantic and recipe events without credentials or tools', async () => {
    const test = fixture()
    await test.subject.start(startInput)
    await test.engine.waitForCalls(1)
    test.engine.turns[0]!.resolve(inspectOutput)
    await test.subject.waitForIdle('session-1')

    expect(test.bindings).toEqual([
      { projectId: 'project-1', connectionBindingId: 'binding-1' },
    ])
    expect(test.events.map(({ payload }) => payload.kind)).toEqual([
      'session.started',
      'turn.started',
      'semantic.received',
      'recipe.compiled',
      'turn.completed',
    ])
    expect(JSON.stringify(test.events)).not.toMatch(/secret|api[_-]?key|toolName|command/i)
    expect(test.events[3]?.payload).toMatchObject({
      kind: 'recipe.compiled',
      turnId: 'turn-1',
      recipeKind: 'inspect',
      capabilities: ['searchText'],
    })
  })

  it('drains prompt, steer, and follow-up in FIFO order', async () => {
    const test = fixture()
    await test.subject.start(startInput)
    await test.engine.waitForCalls(1)
    await test.subject.steer('session-1', 'turn-2', 'Use the selected range')
    await test.subject.followUp('session-1', 'turn-3', 'Then diagnose it')

    test.engine.turns[0]!.resolve(inspectOutput)
    await test.engine.waitForCalls(2)
    test.engine.turns[1]!.resolve(inspectOutput)
    await test.engine.waitForCalls(3)
    test.engine.turns[2]!.resolve(diagnoseOutput)
    await test.subject.waitForIdle('session-1')

    expect(test.engine.calls.map(({ mode, text }) => [mode, text])).toEqual([
      ['prompt', 'Inspect the runtime'],
      ['steer', 'Use the selected range'],
      ['followUp', 'Then diagnose it'],
    ])
    expect(
      test.events
        .filter(({ payload }) => payload.kind === 'turn.started')
        .map(({ payload }) => payload)
    ).toEqual([
      { kind: 'turn.started', turnId: 'turn-1', mode: 'prompt' },
      { kind: 'turn.started', turnId: 'turn-2', mode: 'steer' },
      { kind: 'turn.started', turnId: 'turn-3', mode: 'followUp' },
    ])
  })

  it('coalesces duplicate turn IDs without duplicating engine work', async () => {
    const test = fixture()
    await test.subject.start(startInput)
    await test.engine.waitForCalls(1)
    await test.subject.followUp('session-1', 'turn-2', 'Next')
    await test.subject.followUp('session-1', 'turn-2', 'Next')
    test.engine.turns[0]!.resolve(inspectOutput)
    await test.engine.waitForCalls(2)
    test.engine.turns[1]!.resolve(diagnoseOutput)
    await test.subject.waitForIdle('session-1')

    expect(test.engine.calls).toHaveLength(2)
  })

  it('cancels the active turn and clears queued work', async () => {
    const test = fixture()
    await test.subject.start(startInput)
    await test.engine.waitForCalls(1)
    await test.subject.followUp('session-1', 'turn-2', 'Must not run')
    await test.subject.cancel('session-1')
    await test.subject.waitForIdle('session-1')

    expect(test.engine.abortCount).toBe(1)
    expect(test.engine.calls).toHaveLength(1)
    expect(test.events.at(-1)?.payload).toEqual({
      kind: 'session.completed',
      outcome: 'cancelled',
    })
  })

  it('normalizes malformed engine output into a failed session event', async () => {
    const test = fixture()
    await test.subject.start(startInput)
    await test.engine.waitForCalls(1)
    test.engine.turns[0]!.resolve({ toolName: 'workspace.read', path: '/tmp/private' })
    await test.subject.waitForIdle('session-1')

    expect(test.events.at(-2)?.payload).toMatchObject({
      kind: 'session.failed',
      code: 'invalid-semantic-output',
    })
    expect(test.events.at(-1)?.payload).toEqual({
      kind: 'session.completed',
      outcome: 'failed',
    })
  })
})
