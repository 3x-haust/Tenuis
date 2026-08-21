import {
  ConnectionIdSchema,
  DurablePayloadSchema,
  SemanticOutputSchema,
  TaskIdSchema,
  compileSemanticOutput,
  type DurablePayload,
} from '../shared/protocol'

type TurnMode = 'prompt' | 'steer' | 'followUp'

export interface SemanticEngine {
  readonly prompt: (text: string, signal: AbortSignal) => Promise<unknown>
  readonly steer: (text: string, signal: AbortSignal) => Promise<unknown>
  readonly followUp: (text: string, signal: AbortSignal) => Promise<unknown>
  readonly abort: () => void
}

export interface SemanticSessionAdapterOptions {
  readonly createEngine: (binding: {
    readonly projectId: string
    readonly connectionBindingId: string
  }) => Promise<SemanticEngine>
  readonly append: (sessionId: string, payload: DurablePayload) => Promise<void> | void
}

export interface StartSemanticSessionInput {
  readonly sessionId: string
  readonly taskId: string
  readonly projectId: string
  readonly connectionBindingId: string
  readonly turnId: string
  readonly prompt: string
}

type QueuedTurn = {
  readonly turnId: string
  readonly mode: TurnMode
  readonly prompt: string
  readonly fingerprint: string
}

type SessionState = {
  readonly sessionId: string
  readonly projectId: string
  readonly engine: SemanticEngine
  readonly queue: QueuedTurn[]
  readonly seen: Map<string, string>
  draining?: Promise<void>
  controller?: AbortController
  cancelled: boolean
  failed: boolean
}

export class SemanticSessionAdapter {
  private readonly sessions = new Map<string, SessionState>()

  constructor(private readonly options: SemanticSessionAdapterOptions) {}

  async start(input: StartSemanticSessionInput): Promise<void> {
    if (this.sessions.has(input.sessionId)) throw new Error('semantic session already exists')
    const engine = await this.options.createEngine({
      projectId: input.projectId,
      connectionBindingId: input.connectionBindingId,
    })
    const state: SessionState = {
      sessionId: input.sessionId,
      projectId: input.projectId,
      engine,
      queue: [],
      seen: new Map(),
      cancelled: false,
      failed: false,
    }
    this.sessions.set(input.sessionId, state)
    await this.append(state, {
      kind: 'session.started',
      taskId: TaskIdSchema.parse(input.taskId),
      connectionId: ConnectionIdSchema.parse(input.connectionBindingId),
    })
    this.enqueue(state, { turnId: input.turnId, mode: 'prompt', prompt: input.prompt })
  }

  async steer(sessionId: string, turnId: string, prompt: string): Promise<void> {
    this.enqueue(this.requireSession(sessionId), { turnId, mode: 'steer', prompt })
  }

  async followUp(sessionId: string, turnId: string, prompt: string): Promise<void> {
    this.enqueue(this.requireSession(sessionId), { turnId, mode: 'followUp', prompt })
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.requireSession(sessionId)
    if (state.cancelled) return
    state.cancelled = true
    state.queue.length = 0
    state.controller?.abort()
    state.engine.abort()
    await this.append(state, { kind: 'session.completed', outcome: 'cancelled' })
  }

  async waitForIdle(sessionId: string): Promise<void> {
    const state = this.requireSession(sessionId)
    while (state.draining) await state.draining
  }

  private requireSession(sessionId: string): SessionState {
    const state = this.sessions.get(sessionId)
    if (!state) throw new Error('semantic session is unavailable')
    return state
  }

  private enqueue(
    state: SessionState,
    input: { readonly turnId: string; readonly mode: TurnMode; readonly prompt: string }
  ): void {
    if (state.cancelled || state.failed) throw new Error('semantic session is terminal')
    const prompt = input.prompt.trim()
    if (!prompt || prompt.length > 64_000) throw new Error('semantic turn prompt is invalid')
    const fingerprint = `${input.mode}\0${prompt}`
    const previous = state.seen.get(input.turnId)
    if (previous) {
      if (previous !== fingerprint) throw new Error('turn idempotency conflict')
      return
    }
    state.seen.set(input.turnId, fingerprint)
    state.queue.push({ ...input, prompt, fingerprint })
    this.kick(state)
  }

  private kick(state: SessionState): void {
    if (state.draining) return
    state.draining = this.drain(state).finally(() => {
      state.draining = undefined
      if (state.queue.length > 0 && !state.cancelled && !state.failed) this.kick(state)
    })
  }

  private async drain(state: SessionState): Promise<void> {
    while (state.queue.length > 0 && !state.cancelled && !state.failed) {
      const turn = state.queue.shift()!
      const controller = new AbortController()
      state.controller = controller
      await this.append(state, { kind: 'turn.started', turnId: turn.turnId, mode: turn.mode })
      try {
        const candidate = await state.engine[turn.mode](turn.prompt, controller.signal)
        if (state.cancelled) return
        const output = SemanticOutputSchema.parse(candidate)
        const recipe = compileSemanticOutput(output, {
          projectId: state.projectId,
          turnId: turn.turnId,
        })
        await this.append(state, {
          kind: 'semantic.received',
          turnId: turn.turnId,
          outputKind: output.kind,
        })
        await this.append(state, {
          kind: 'recipe.compiled',
          turnId: turn.turnId,
          recipeKind: recipe.kind,
          capabilities: recipe.invocations.map(({ capability }) => capability),
        })
        await this.append(state, { kind: 'turn.completed', turnId: turn.turnId })
      } catch (error) {
        if (state.cancelled) return
        state.failed = true
        state.queue.length = 0
        const invalid = this.isInvalidSemanticOutput(error)
        await this.append(state, {
          kind: 'session.failed',
          code: invalid ? 'invalid-semantic-output' : 'engine-failure',
          message: invalid
            ? 'The model response did not match the semantic contract.'
            : 'The model session failed before producing a semantic result.',
        })
        await this.append(state, { kind: 'session.completed', outcome: 'failed' })
      } finally {
        if (state.controller === controller) state.controller = undefined
      }
    }
  }

  private isInvalidSemanticOutput(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'issues' in error &&
      Array.isArray((error as { issues?: unknown }).issues)
    )
  }

  private async append(state: SessionState, payload: DurablePayload): Promise<void> {
    await this.options.append(state.sessionId, DurablePayloadSchema.parse(payload))
  }
}
