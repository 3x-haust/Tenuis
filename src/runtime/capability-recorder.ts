import { PROTOCOL_VERSION, validateCapabilityLifecycles, CapabilityCacheSchema, CapabilityObservationSchema, CapabilityPatchSchema, type DurableEvent } from '../shared/protocol'
import { EventStore } from './event-store'

type Cache = typeof CapabilityCacheSchema['_output']
type Observation = typeof CapabilityObservationSchema['_output']
type Patch = typeof CapabilityPatchSchema['_output']
type Resolution = 'succeeded' | 'failed' | 'blocked' | 'timed-out' | 'cancelled'
type AttemptOutcome = Exclude<Resolution, 'blocked'>

export type CapabilityEventAllocation = { eventId: string, sessionId: string, seq: number, idempotencyKey: string, occurredAt?: string }
export type CapabilityRecorderOptions = { allocate: () => CapabilityEventAllocation, now?: () => bigint }
type CallState = { logicalCallId: string, cache: Cache, requestedAt: bigint, attempts: Map<number, { startedAt: bigint, finished: boolean }>, terminal?: ReturnType<CapabilityRecorder['finishCall']>, observationExposed: boolean }

/** Records one valid capability lifecycle per logical call, without inventing execution facts. */
export class CapabilityRecorder {
  private readonly calls = new Map<string, CallState>()
  private readonly diagnostics: Array<{ logicalCallId: string, reason: string }> = []

  constructor(private readonly store: EventStore, private readonly options: CapabilityRecorderOptions) {}

  request(input: { logicalCallId: string, capability: string, operationDigest: string, cache: Cache }): void {
    if (this.calls.has(input.logicalCallId)) throw new Error('capability call already requested')
    this.append({ kind: 'capability.requested', ...input })
    this.calls.set(input.logicalCallId, { logicalCallId: input.logicalCallId, cache: input.cache, requestedAt: this.now(), attempts: new Map(), observationExposed: false })
  }

  start(logicalCallId: string): number {
    const call = this.open(logicalCallId)
    if (call.cache.disposition === 'hit' || call.cache.disposition === 'not-run' || call.cache.eligibility === 'ineligible') throw new Error('non-executed capability cannot start')
    if (call.observationExposed) throw new Error('capability retry is forbidden after observation exposure')
    const attempt = call.attempts.size + 1
    this.append({ kind: 'capability.execution.started', logicalCallId, attempt })
    call.attempts.set(attempt, { startedAt: this.now(), finished: false })
    return attempt
  }

  finishAttempt(input: { logicalCallId: string, attempt: number, outcome: AttemptOutcome, observation?: Observation }): void {
    const call = this.open(input.logicalCallId)
    const attempt = call.attempts.get(input.attempt)
    if (!attempt || attempt.finished) throw new Error('capability attempt was not started or was already finished')
    const durationUs = elapsed(attempt.startedAt, this.now())
    this.append({ kind: 'capability.execution.finished', ...input, durationUs })
    attempt.finished = true
    if (input.observation) call.observationExposed = true
  }

  finishCall(input: { logicalCallId: string, resolution: Resolution, cache: Cache, observation?: Observation, patch?: Patch }): { durationUs: number, retryCount: number } {
    const call = this.calls.get(input.logicalCallId)
    if (!call) throw new Error('capability call was not requested')
    if (call.terminal) { this.diagnostics.push({ logicalCallId: input.logicalCallId, reason: 'late terminal ignored' }); return call.terminal }
    const attempts = [...call.attempts.entries()]
    if (attempts.some(([, attempt]) => !attempt.finished)) throw new Error('capability terminal cannot precede attempt completion')
    if ((input.resolution === 'blocked' || input.cache.disposition === 'hit') && attempts.length) throw new Error('blocked and cache-hit calls cannot execute')
    if (input.cache.disposition === 'hit' && input.resolution !== 'succeeded') throw new Error('cache hit must succeed')
    if (input.cache.disposition === 'miss' && attempts.length === 0) throw new Error('cache miss must execute')
    const retryCount = Math.max(0, attempts.length - 1)
    const terminal = { durationUs: elapsed(call.requestedAt, this.now()), retryCount }
    this.append({ kind: 'capability.finished', ...input, ...terminal })
    call.terminal = terminal
    return terminal
  }

  lateDiagnostics(): readonly { logicalCallId: string, reason: string }[] { return this.diagnostics.map((item) => ({ ...item })) }

  /** Rebuilds durable events and rejects a corrupt or incomplete lifecycle after reopening a store. */
  static validateReopened(store: EventStore, sessionId: string): ReturnType<typeof validateCapabilityLifecycles> {
    const events: DurableEvent[] = []
    let fromSeq = 1
    for (;;) {
      try {
        const frame = store.readFrame(sessionId, fromSeq, 256)
        events.push(...frame.events)
        fromSeq = frame.throughSeq + 1
        if (frame.events.length < 256) break
      } catch (error) {
        if (events.length && error instanceof Error && error.message === 'no events available at the requested sequence') break
        throw error
      }
    }
    return validateCapabilityLifecycles(events)
  }

  private open(logicalCallId: string): CallState {
    const call = this.calls.get(logicalCallId)
    if (!call) throw new Error('capability call was not requested')
    if (call.terminal) throw new Error('capability call is already terminal')
    return call
  }

  private append(payload: object): void {
    const allocation = this.options.allocate()
    this.store.append({ protocolVersion: PROTOCOL_VERSION, eventId: allocation.eventId, sessionId: allocation.sessionId, seq: allocation.seq, idempotencyKey: allocation.idempotencyKey, occurredAt: allocation.occurredAt ?? new Date().toISOString(), payload })
  }

  private now(): bigint { return (this.options.now ?? process.hrtime.bigint)() }
}

function elapsed(start: bigint, end: bigint): number {
  if (end < start) throw new Error('monotonic clock moved backwards')
  const value = (end - start) / 1000n
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('capability duration exceeds safe integer range')
  return Number(value)
}
