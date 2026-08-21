import { MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  RuntimePushSchema,
  RuntimeReadySchema,
  RuntimeRequestSchema,
  RuntimeResponseSchema,
  type RuntimePush,
  type RuntimeRequest,
  type RuntimeResponse
} from '../shared/runtime-wire'
import { PROTOCOL_VERSION } from '../shared/protocol'

type RuntimeStatus = 'stopped' | 'starting' | 'ready' | 'crashed'

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  timeout: NodeJS.Timeout
}

export interface RuntimeSupervisorOptions {
  entryPath: string
  dataDirectory: string
  lazy?: boolean
  requestTimeoutMs?: number
  startTimeoutMs?: number
  maxRestarts?: number
  stableUptimeMs?: number
}

export class RuntimeSupervisor {
  private child: UtilityProcess | null = null
  private port: MessagePortMain | null = null
  private pending = new Map<string, PendingRequest>()
  private eventListeners = new Set<(push: RuntimePush) => void>()
  private statusListeners = new Set<(status: RuntimeStatus) => void>()
  private status: RuntimeStatus = 'stopped'
  private stopping = false
  private restartCount = 0
  private startPromise: Promise<void> | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private stabilityTimer: NodeJS.Timeout | null = null
  private generation = 0
  private cancelStartup: ((error: Error) => void) | null = null
  private exitListener: (() => void) | null = null
  private readonly onMessage = (event: { data: unknown }): void => this.onPortMessage(event.data)
  private readonly requestTimeoutMs: number
  private readonly startTimeoutMs: number
  private readonly maxRestarts: number
  private readonly stableUptimeMs: number

  constructor(private readonly options: RuntimeSupervisorOptions) {
    if (options.lazy) this.status = 'ready'
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000
    this.startTimeoutMs = options.startTimeoutMs ?? 10_000
    this.maxRestarts = options.maxRestarts ?? 3
    this.stableUptimeMs = options.stableUptimeMs ?? 60_000
  }

  getStatus(): RuntimeStatus {
    return this.status
  }

  subscribeStatus(listener: (status: RuntimeStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  start(): Promise<void> {
    if (this.status === 'ready' && this.child && this.port) return Promise.resolve()
    if (this.startPromise) return this.startPromise
    this.cancelRestart()
    this.startPromise = this.spawn().finally(() => { this.startPromise = null })
    return this.startPromise
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.generation += 1
    this.cancelRestart()
    this.cancelStartup?.(new Error('runtime stopped'))
    try {
      if (this.status === 'ready' && this.port) {
        await this.sendRequest(
          { protocolVersion: PROTOCOL_VERSION, requestId: this.requestId(), type: 'runtime.shutdown' },
          false
        )
      }
    } catch {
      // Termination below is the fail-closed fallback when graceful shutdown is unavailable.
    }
    this.disposeCurrent(new Error('runtime stopped'), true)
    this.setStatus('stopped')
  }
  checkpointHealth(): void {
    if (this.status !== 'ready') return
    this.resetRestartBudget()
  }

  subscribe(listener: (push: RuntimePush) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  async request(request: RuntimeRequest): Promise<unknown> {
    if (this.options.lazy && !this.port) await this.start()
    return this.sendRequest(request, false)
  }

  private async sendRequest(request: RuntimeRequest, allowStarting: boolean): Promise<unknown> {
    const parsed = RuntimeRequestSchema.parse(request)
    if ((this.status !== 'ready' && (!allowStarting || this.status !== 'starting')) || !this.port) {
      throw new Error('runtime is unavailable')
    }
    if (this.pending.has(parsed.requestId)) throw new Error('duplicate runtime request id')

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(parsed.requestId)
        reject(new Error(`runtime request timed out: ${parsed.type}`))
      }, this.requestTimeoutMs)
      this.pending.set(parsed.requestId, { resolve, reject, timeout })
      this.port!.postMessage(parsed)
    })
  }

  private async spawn(): Promise<void> {
    const generation = this.generation
    let child: UtilityProcess | null = null
    let attachmentPort: MessagePortMain | null = null
    let attached = false
    let exitListener: (() => void) | null = null
    let setupComplete = false
    this.setStatus('starting')
    this.stopping = false
    try {
      child = utilityProcess.fork(this.options.entryPath, [], {
        serviceName: '3xhaustDesktop Agent Runtime',
        stdio: 'pipe',
      })
      this.child = child
      const channel = new MessageChannelMain()
      attachmentPort = channel.port1
      const port = channel.port2
      this.port = port
      port.start()
      port.on('message', this.onMessage)
      exitListener = () => this.onExit(child!)
      this.exitListener = exitListener
      child.on('exit', exitListener)
      child.postMessage({ protocolVersion: PROTOCOL_VERSION, type: 'runtime.attach' }, [attachmentPort])
      attached = true
      setupComplete = true

      await this.waitForReady(child, port, generation)
      await this.sendRequest({
        protocolVersion: PROTOCOL_VERSION,
        requestId: this.requestId(),
        type: 'runtime.initialize',
        dataDirectory: this.options.dataDirectory,
      }, true)
      if (this.child !== child || this.generation !== generation || this.stopping) {
        throw new Error('runtime startup was cancelled')
      }
      this.setStatus('ready')
      this.scheduleStabilityCheckpoint(child, generation)
    } catch (error) {
      const failure = error instanceof Error ? error : new Error('runtime startup failed')
      this.cancelRestart()
      this.cancelStabilityCheckpoint()
      this.cancelStartup?.(failure)
      if (!attached) attachmentPort?.close()
      if (this.child === child) this.disposeCurrent(failure, true)
      else if (!setupComplete && child) {
        if (exitListener) child.off('exit', exitListener)
        child.kill()
        this.rejectPending(failure)
      }
      this.setStatus('stopped')
      throw error
    }
  }

  private waitForReady(child: UtilityProcess, port: MessagePortMain, generation: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timeout)
        port.off('message', onReady)
        if (this.cancelStartup === cancel) this.cancelStartup = null
      }
      const cancel = (error: Error): void => {
        cleanup()
        reject(error)
      }
      const timeout = setTimeout(() => cancel(new Error('runtime start timed out')), this.startTimeoutMs)
      const onReady = (event: { data: unknown }): void => {
        const ready = RuntimeReadySchema.safeParse(event.data)
        if (!ready.success) return
        cleanup()
        if (this.child !== child || this.generation !== generation || this.stopping) {
          reject(new Error('runtime startup was cancelled'))
          return
        }
        resolve()
      }
      this.cancelStartup = cancel
      port.on('message', onReady)
    })
  }

  private onPortMessage(input: unknown): void {
    const pushed = RuntimePushSchema.safeParse(input)
    if (pushed.success) {
      for (const listener of this.eventListeners) listener(pushed.data)
      return
    }
    const parsed = RuntimeResponseSchema.safeParse(input)
    if (!parsed.success) return
    const response: RuntimeResponse = parsed.data
    const pending = this.pending.get(response.requestId)
    if (!pending) return
    clearTimeout(pending.timeout)
    this.pending.delete(response.requestId)
    if (response.ok) pending.resolve(response.result)
    else pending.reject(new Error(`${response.error.code}: ${response.error.message}`))
  }

  private onExit(child: UtilityProcess): void {
    if (this.child !== child) return
    const error = new Error('runtime crashed')
    this.cancelStartup?.(error)
    this.cancelStabilityCheckpoint()
    this.disposeCurrent(error, false)
    if (this.stopping) {
      this.setStatus('stopped')
      return
    }
    this.setStatus('crashed')
    if (this.restartCount >= this.maxRestarts) return
    const delay = 250 * 2 ** this.restartCount++
    const generation = this.generation
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.stopping || this.generation !== generation || this.status !== 'crashed') return
      void this.start().catch(() => {})
    }, delay)
  }

  private cancelRestart(): void {
    if (!this.restartTimer) return
    clearTimeout(this.restartTimer)
    this.restartTimer = null
  }

  private setStatus(status: RuntimeStatus): void {
    if (this.status === status) return
    this.status = status
    for (const listener of this.statusListeners) listener(status)
  }
  private scheduleStabilityCheckpoint(child: UtilityProcess, generation: number): void {
    this.cancelStabilityCheckpoint()
    this.stabilityTimer = setTimeout(() => {
      this.stabilityTimer = null
      if (this.child !== child || this.generation !== generation || this.stopping || this.status !== 'ready') return
      this.restartCount = 0
    }, this.stableUptimeMs)
  }

  private resetRestartBudget(): void {
    this.cancelStabilityCheckpoint()
    this.restartCount = 0
  }

  private cancelStabilityCheckpoint(): void {
    if (!this.stabilityTimer) return
    clearTimeout(this.stabilityTimer)
    this.stabilityTimer = null
  }


  private disposeCurrent(error: Error, kill: boolean): void {
    this.cancelStabilityCheckpoint()
    const child = this.child
    const port = this.port
    this.child = null
    this.port = null
    if (port) {
      port.off('message', this.onMessage)
      port.close()
    }
    if (child && this.exitListener) child.off('exit', this.exitListener)
    this.exitListener = null
    if (child && kill) child.kill()
    this.rejectPending(error)
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private requestId(): string {
    return `request-${randomUUID()}`
  }
}
