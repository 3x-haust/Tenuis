import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { resumeCodingTask, runCodingTask, runConversation, type CodingTaskEvent, type CodingTaskPatchProposal } from '3xhaustpi/runtime'
import { parseApprovalDecision, PROTOCOL_VERSION } from '../shared/protocol'
import { RUNTIME_EVENT_DATABASE_NAME, RUNTIME_SESSION_DATABASE_NAME, RuntimePushSchema, RuntimeRequestSchema, RuntimeResponseSchema, shouldAutoApproveRuntimeSession, type RuntimeRequest } from '../shared/runtime-wire'
import { compileSemanticOutput } from '../shared/semantic-runtime'
import { EventStore } from './event-store'
import { MutationCoordinator } from './mutation-coordinator'

interface UtilityMessageEvent {
  data: unknown
  ports: Array<{
    on(event: 'message', listener: (event: { data: unknown }) => void): void
    postMessage(message: unknown): void
    start(): void
    close(): void
  }>
}

interface UtilityParentPort {
  on(event: 'message', listener: (event: UtilityMessageEvent) => void): void
}

const parentPort = (process as NodeJS.Process & { parentPort?: UtilityParentPort }).parentPort
if (!parentPort) throw new Error('3xhaustDesktop runtime requires an Electron utilityProcess parent port')

let runtimePort: UtilityMessageEvent['ports'][number] | null = null
let eventStore: EventStore | null = null
let mutationCoordinator: MutationCoordinator | null = null
let dataDirectory: string | null = null
interface ActiveCodingSession {
  controller: AbortController
  approval?: {
    patchId: string
    resolve(approved: boolean): void
  }
}
const activeCodingSessions = new Map<string, ActiveCodingSession>()

function publishCodingEvent(sessionId: string, event: CodingTaskEvent): void {
  runtimePort?.postMessage(RuntimePushSchema.parse({
    protocolVersion: PROTOCOL_VERSION,
    type: 'runtime.event',
    sessionId,
    event,
  }))
}

function approvalHandler(
  active: ActiveCodingSession,
  controller: AbortController
): (proposal: CodingTaskPatchProposal) => Promise<boolean> {
  return (proposal) => new Promise<boolean>((resolve) => {
    if (controller.signal.aborted) {
      resolve(false)
      return
    }
    active.approval = { patchId: proposal.patchId, resolve }
  })
}

parentPort.on('message', (event) => {
  const attach = event.data as { protocolVersion?: unknown; type?: unknown }
  if (attach.protocolVersion !== PROTOCOL_VERSION || attach.type !== 'runtime.attach' || event.ports.length !== 1 || runtimePort) return
  runtimePort = event.ports[0]!
  runtimePort.on('message', (message) => { void handle(message.data) })
  runtimePort.start()
  runtimePort.postMessage({ protocolVersion: PROTOCOL_VERSION, type: 'runtime.ready', runtimeInstanceId: `runtime-${randomUUID()}` })
})

async function handle(input: unknown): Promise<void> {
  const parsed = RuntimeRequestSchema.safeParse(input)
  if (!parsed.success) {
    respondError(requestIdFrom(input), 'invalid-request', parsed.error.issues[0]?.message ?? 'invalid runtime request', false)
    return
  }

  const request = parsed.data
  try {
    const result = await execute(request)
    runtimePort?.postMessage(RuntimeResponseSchema.parse({ protocolVersion: PROTOCOL_VERSION, requestId: request.requestId, ok: true, result }))
    if (request.type === 'runtime.shutdown') setImmediate(() => process.exit(0))
  } catch (error) {
    respondError(request.requestId, 'runtime-failure', error instanceof Error ? error.message : 'runtime request failed', false)
  }
}

async function execute(request: RuntimeRequest): Promise<unknown> {
  if (request.type === 'runtime.ping') return { alive: true, initialized: eventStore !== null }
  if (request.type === 'runtime.initialize') {
    const canonicalDirectory = resolve(request.dataDirectory)
    if (dataDirectory && dataDirectory !== canonicalDirectory) throw new Error('runtime data directory cannot change after initialization')
    if (!eventStore) {
      await mkdir(canonicalDirectory, { recursive: true, mode: 0o700 })
      eventStore = new EventStore(join(canonicalDirectory, RUNTIME_EVENT_DATABASE_NAME))
      mutationCoordinator = new MutationCoordinator(eventStore)
      dataDirectory = canonicalDirectory
    }
    return { initialized: true }
  }
  if (!eventStore || !mutationCoordinator || !dataDirectory) throw new Error('runtime is not initialized')
  if (request.type === 'event.append') return eventStore.append(request.event)
  if (request.type === 'event.frame') return eventStore.readFrame(request.sessionId, request.fromSeq, request.limit)
  if (request.type === 'approval.register') return eventStore.registerApproval(request.approval)
  if (request.type === 'approval.consume') {
    const claim = parseApprovalDecision(request.decision, request.approval, request.trustedNowEpochMs)
    return eventStore.consumeApprovalDecisionClaim(claim)
  }
  if (request.type === 'mutation.register') return mutationCoordinator.register(request.operation)
  if (request.type === 'semantic.compile') {
    return compileSemanticOutput(request.output, {
      projectId: request.projectId,
      turnId: request.turnId,
    })
  }
  if (request.type === 'conversation.complete') {
    if (activeCodingSessions.has(request.sessionId)) throw new Error('session is already running')
    const controller = new AbortController()
    activeCodingSessions.set(request.sessionId, { controller })
    try {
      return await runConversation({
        provider: request.provider,
        model: request.model,
        ...(request.credential ? { credential: request.credential } : {}),
        system: request.system,
        prompt: request.prompt,
        ...(request.images ? { images: request.images } : {}),
        sessionId: request.sessionId,
        signal: controller.signal,
      })
    } finally {
      activeCodingSessions.delete(request.sessionId)
    }
  }
  if (request.type === 'session.start') {
    if (activeCodingSessions.has(request.sessionId)) throw new Error('session is already running')
    const controller = new AbortController()
    const active: ActiveCodingSession = { controller }
    activeCodingSessions.set(request.sessionId, active)
    let terminalEventPublished = false
    void runCodingTask({
      projectRoot: request.projectRoot,
      objective: request.prompt,
      ...(request.images ? { images: request.images } : {}),
      approve: shouldAutoApproveRuntimeSession(request),
      strict: request.strict,
      statePath: join(dataDirectory, RUNTIME_SESSION_DATABASE_NAME),
      sessionId: request.sessionId,
      preserveProviderSession: true,
      signal: controller.signal,
      ...(request.provider ? { provider: request.provider } : {}),
      ...(request.model ? { model: request.model } : {}),
      ...(request.credential ? { credential: request.credential } : {}),
      onEvent: (event) => {
        if (event.type === 'session.failed' || event.type === 'session.completed') terminalEventPublished = true
        publishCodingEvent(request.sessionId, event)
      },
      requestApproval: approvalHandler(active, controller),
    }).catch((error) => {
      if (!terminalEventPublished) {
        publishCodingEvent(request.sessionId, {
          type: 'session.failed',
          sessionId: request.sessionId,
          message: error instanceof Error ? error.message : 'coding task failed before startup',
        })
      }
    }).finally(() => {
      activeCodingSessions.delete(request.sessionId)
    })
    return { kind: 'session.accepted', sessionId: request.sessionId, turnId: `turn_${randomUUID()}` }
  }
  if (request.type === 'session.resume') {
    if (activeCodingSessions.has(request.sessionId)) throw new Error('session is already running')
    const controller = new AbortController()
    const active: ActiveCodingSession = { controller }
    activeCodingSessions.set(request.sessionId, active)
    void resumeCodingTask({
      approve: shouldAutoApproveRuntimeSession(request),
      strict: request.strict,
      statePath: join(dataDirectory, RUNTIME_SESSION_DATABASE_NAME),
      sessionId: request.sessionId,
      preserveProviderSession: true,
      ...(request.credential ? { credential: request.credential } : {}),
      signal: controller.signal,
      onEvent: (event) => publishCodingEvent(request.sessionId, event),
      requestApproval: approvalHandler(active, controller),
    }).then((result) => {
      if (!result) throw new Error('durable session checkpoint is unavailable')
    }).catch((error) => {
      publishCodingEvent(request.sessionId, {
        type: 'session.failed',
        sessionId: request.sessionId,
        message: error instanceof Error ? error.message : 'session resume failed',
      })
    }).finally(() => {
      activeCodingSessions.delete(request.sessionId)
    })
    return { kind: 'session.accepted', sessionId: request.sessionId, turnId: `turn_${randomUUID()}` }
  }
  if (request.type === 'session.approve' || request.type === 'session.reject') {
    const active = activeCodingSessions.get(request.sessionId)
    if (!active?.approval || active.approval.patchId !== request.patchId) {
      throw new Error('approval is stale or unavailable')
    }
    const approval = active.approval
    delete active.approval
    approval.resolve(request.type === 'session.approve')
    return { accepted: true }
  }
  if (request.type === 'session.cancel') {
    const active = activeCodingSessions.get(request.sessionId)
    if (!active) return { cancelled: false }
    active.approval?.resolve(false)
    active.controller.abort()
    return { cancelled: true }
  }
  if (request.type === 'session.steer' || request.type === 'session.followUp') {
    throw new Error('follow-up turns are queued by the host until the active turn settles')
  }
  if (request.type === 'runtime.shutdown') {
    for (const active of activeCodingSessions.values()) {
      active.approval?.resolve(false)
      active.controller.abort()
    }
    activeCodingSessions.clear()
    eventStore.close()
    eventStore = null
    mutationCoordinator = null
    return { stopped: true }
  }
  return assertNever(request)
}

function respondError(requestId: string, code: string, message: string, retryable: boolean): void {
  runtimePort?.postMessage(RuntimeResponseSchema.parse({
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    ok: false,
    error: { code, message, retryable },
  }))
}

function requestIdFrom(input: unknown): string {
  if (typeof input === 'object' && input !== null && 'requestId' in input) {
    const value = (input as { requestId?: unknown }).requestId
    if (typeof value === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(value)) return value
  }
  return `invalid-${randomUUID()}`
}

function assertNever(value: never): never {
  throw new Error(`unsupported runtime request: ${JSON.stringify(value)}`)
}
