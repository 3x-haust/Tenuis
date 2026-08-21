import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '../shared/protocol'

const fakes = vi.hoisted(() => ({
  children: [] as Array<{ emitExit(): void; killCount: number; exitListenerCount: number }>,
  ports: [] as Array<{ closed: boolean; listenerCount: number }>,
  attachmentPorts: [] as Array<{ closed: boolean; listenerCount: number }>,
  forkCount: 0,
  failFork: false,
  failChannel: false,
  failAttachPostMessage: false,
  sendReady: true,
  initializeFails: false,
  initializeDelayMs: 0,
}))

vi.mock('electron', () => {
  class Port {
    peer?: Port
    listeners = new Set<(event: { data: unknown }) => void>()
    closed = false
    get listenerCount(): number { return this.listeners.size }
    on(_event: 'message', listener: (event: { data: unknown }) => void): void { this.listeners.add(listener) }
    off(_event: 'message', listener: (event: { data: unknown }) => void): void { this.listeners.delete(listener) }
    start(): void {}
    close(): void { this.closed = true; this.listeners.clear() }
    postMessage(data: unknown): void { queueMicrotask(() => this.peer?.listeners.forEach((listener) => listener({ data }))) }
  }

  class MessageChannelMain {
    port1 = new Port()
    port2 = new Port()
    constructor() {
      if (fakes.failChannel) throw new Error('channel failed')
      this.port1.peer = this.port2
      this.port2.peer = this.port1
      fakes.attachmentPorts.push(this.port1)
      fakes.ports.push(this.port2)
    }
  }

  class Child {
    private exitListeners = new Set<() => void>()
    killCount = 0
    get exitListenerCount(): number { return this.exitListeners.size }
    on(event: 'exit', listener: () => void): void { if (event === 'exit') this.exitListeners.add(listener) }
    off(event: 'exit', listener: () => void): void { if (event === 'exit') this.exitListeners.delete(listener) }
    postMessage(_message: unknown, ports: Port[]): void {
      if (fakes.failAttachPostMessage) throw new Error('attach failed')
      const runtimePort = ports[0]!
      runtimePort.on('message', ({ data }) => {
        const request = data as { requestId: string; type: string }
        if (request.type === 'runtime.ignore') return
        if (request.type === 'runtime.initialize' && fakes.initializeFails) {
          const respond = (): void => runtimePort.postMessage({
            protocolVersion: PROTOCOL_VERSION,
            requestId: request.requestId,
            ok: false,
            error: { code: 'INITIALIZE_FAILED', message: 'initialization failed', retryable: false },
          })
          if (fakes.initializeDelayMs > 0) setTimeout(respond, fakes.initializeDelayMs)
          else respond()
          return
        }
        runtimePort.postMessage({ protocolVersion: PROTOCOL_VERSION, requestId: request.requestId, ok: true, result: { type: request.type } })
      })
      runtimePort.start()
      if (fakes.sendReady) {
        runtimePort.postMessage({ protocolVersion: PROTOCOL_VERSION, type: 'runtime.ready', runtimeInstanceId: `runtime-${fakes.forkCount}` })
      }
    }
    kill(): boolean { this.killCount += 1; this.emitExit(); return true }
    emitExit(): void { this.exitListeners.forEach((listener) => listener()) }
  }

  return {
    MessageChannelMain,
    utilityProcess: {
      fork: () => {
        fakes.forkCount += 1
        if (fakes.failFork) throw new Error('fork failed')
        const child = new Child()
        fakes.children.push(child)
        return child
      },
    },
  }
})

import { RuntimeSupervisor } from './runtime-supervisor'

const supervisors: RuntimeSupervisor[] = []

afterEach(async () => {
  await Promise.all(supervisors.splice(0).map((supervisor) => supervisor.stop()))
  vi.useRealTimers()
  fakes.children.length = 0
  fakes.ports.length = 0
  fakes.attachmentPorts.length = 0
  fakes.forkCount = 0
  fakes.failFork = false
  fakes.failChannel = false
  fakes.failAttachPostMessage = false
  fakes.sendReady = true
  fakes.initializeFails = false
  fakes.initializeDelayMs = 0
})

describe('RuntimeSupervisor', () => {
  it('keeps a lazy runtime process-free until the first real request', async () => {
    const supervisor = new RuntimeSupervisor({
      entryPath: '/runtime.js',
      dataDirectory: '/data',
      lazy: true,
      startTimeoutMs: 100,
      requestTimeoutMs: 100
    })
    supervisors.push(supervisor)

    expect(supervisor.getStatus()).toBe('ready')
    expect(fakes.forkCount).toBe(0)
    await expect(
      supervisor.request({ protocolVersion: 1, requestId: 'request-lazy-0001', type: 'runtime.ping' })
    ).resolves.toEqual({ type: 'runtime.ping' })
    expect(fakes.forkCount).toBe(1)
    expect(supervisor.getStatus()).toBe('ready')
  })

  it('starts through a transferred port and correlates strict requests', async () => {
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data', startTimeoutMs: 100, requestTimeoutMs: 100 })
    supervisors.push(supervisor)
    await supervisor.start()
    expect(supervisor.getStatus()).toBe('ready')
    await expect(supervisor.request({ protocolVersion: 1, requestId: 'request-ping-0001', type: 'runtime.ping' })).resolves.toEqual({ type: 'runtime.ping' })
  })

  it('rejects duplicate request IDs and restarts after a crash', async () => {
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data', startTimeoutMs: 100, requestTimeoutMs: 100, maxRestarts: 1 })
    supervisors.push(supervisor)
    await supervisor.start()
    const first = supervisor.request({ protocolVersion: 1, requestId: 'request-duplicate-1', type: 'runtime.ping' })
    await expect(supervisor.request({ protocolVersion: 1, requestId: 'request-duplicate-1', type: 'runtime.ping' })).rejects.toThrow(/duplicate/)
    await first
    fakes.children[0]!.emitExit()
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(fakes.forkCount).toBe(2)
    expect(supervisor.getStatus()).toBe('ready')
  })

  it('cancels crash backoff when stopped', async () => {
    vi.useFakeTimers()
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data', startTimeoutMs: 100, requestTimeoutMs: 100, maxRestarts: 1 })
    supervisors.push(supervisor)
    const started = supervisor.start()
    await vi.runAllTicks()
    await started
    fakes.children[0]!.emitExit()
    await supervisor.stop()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fakes.forkCount).toBe(1)
    expect(supervisor.getStatus()).toBe('stopped')
  })

  it('cleans up after a handshake timeout', async () => {
    vi.useFakeTimers()
    fakes.sendReady = false
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data', startTimeoutMs: 100, requestTimeoutMs: 100 })
    supervisors.push(supervisor)
    const starting = supervisor.start()
    const rejected = expect(starting).rejects.toThrow('runtime start timed out')
    expect(supervisor.getStatus()).toBe('starting')
    await vi.advanceTimersByTimeAsync(100)
    await rejected
    expect(supervisor.getStatus()).toBe('stopped')
    expect(fakes.children[0]!.killCount).toBe(1)
    expect(fakes.children[0]!.exitListenerCount).toBe(0)
    expect(fakes.ports[0]!.closed).toBe(true)
    expect(fakes.ports[0]!.listenerCount).toBe(0)
  })

  it('does not become ready and cleans up when initialize fails', async () => {
    fakes.initializeFails = true
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data', startTimeoutMs: 100, requestTimeoutMs: 100 })
    supervisors.push(supervisor)
    const starting = supervisor.start()
    expect(supervisor.getStatus()).toBe('starting')
    await expect(starting).rejects.toThrow('INITIALIZE_FAILED')
    expect(supervisor.getStatus()).toBe('stopped')
    expect(fakes.children[0]!.killCount).toBe(1)
    expect(fakes.children[0]!.exitListenerCount).toBe(0)
    expect(fakes.ports[0]!.closed).toBe(true)
    expect(fakes.ports[0]!.listenerCount).toBe(0)
  })

  it('can retry startup after a failed transaction', async () => {
    vi.useFakeTimers()
    fakes.sendReady = false
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data', startTimeoutMs: 100, requestTimeoutMs: 100 })
    supervisors.push(supervisor)
    const failed = supervisor.start()
    const rejected = expect(failed).rejects.toThrow('runtime start timed out')
    await vi.advanceTimersByTimeAsync(100)
    await rejected
    fakes.sendReady = true
    const retried = supervisor.start()
    await vi.runAllTicks()
    await retried
    expect(fakes.forkCount).toBe(2)
    expect(supervisor.getStatus()).toBe('ready')
  })
  it('cleans up a fork failure and can retry startup', async () => {
    fakes.failFork = true
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data' })
    supervisors.push(supervisor)

    await expect(supervisor.start()).rejects.toThrow('fork failed')
    expect(supervisor.getStatus()).toBe('stopped')
    expect(fakes.children).toHaveLength(0)

    fakes.failFork = false
    await supervisor.start()
    expect(fakes.forkCount).toBe(2)
    expect(supervisor.getStatus()).toBe('ready')
  })

  it('cleans up a channel creation failure and can retry startup', async () => {
    fakes.failChannel = true
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data' })
    supervisors.push(supervisor)

    await expect(supervisor.start()).rejects.toThrow('channel failed')
    expect(supervisor.getStatus()).toBe('stopped')
    expect(fakes.children[0]!.killCount).toBe(1)
    expect(fakes.children[0]!.exitListenerCount).toBe(0)
    expect(fakes.ports).toHaveLength(0)

    fakes.failChannel = false
    await supervisor.start()
    expect(fakes.forkCount).toBe(2)
    expect(supervisor.getStatus()).toBe('ready')
  })

  it('cleans up transferred attach postMessage failures without restarting', async () => {
    fakes.failAttachPostMessage = true
    const supervisor = new RuntimeSupervisor({ entryPath: '/runtime.js', dataDirectory: '/data' })
    supervisors.push(supervisor)

    await expect(supervisor.start()).rejects.toThrow('attach failed')
    expect(supervisor.getStatus()).toBe('stopped')
    expect(fakes.children[0]!.killCount).toBe(1)
    expect(fakes.children[0]!.exitListenerCount).toBe(0)
    expect(fakes.ports[0]!.closed).toBe(true)
    expect(fakes.ports[0]!.listenerCount).toBe(0)
    expect(fakes.attachmentPorts[0]!.closed).toBe(true)
    fakes.children[0]!.emitExit()
    expect(supervisor.getStatus()).toBe('stopped')

    fakes.failAttachPostMessage = false
    await supervisor.start()
    expect(fakes.forkCount).toBe(2)
    expect(supervisor.getStatus()).toBe('ready')
  })
  it('exhausts restart budget across ready-then-crash loops with exponential backoff', async () => {
    vi.useFakeTimers()
    const supervisor = new RuntimeSupervisor({
      entryPath: '/runtime.js',
      dataDirectory: '/data',
      startTimeoutMs: 100,
      requestTimeoutMs: 100,
      maxRestarts: 3,
      stableUptimeMs: 10_000,
    })
    supervisors.push(supervisor)

    const started = supervisor.start()
    await vi.runAllTicks()
    await started

    fakes.children[0]!.emitExit()
    await vi.advanceTimersByTimeAsync(249)
    expect(fakes.forkCount).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fakes.forkCount).toBe(2)

    fakes.children[1]!.emitExit()
    await vi.advanceTimersByTimeAsync(499)
    expect(fakes.forkCount).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(fakes.forkCount).toBe(3)

    fakes.children[2]!.emitExit()
    await vi.advanceTimersByTimeAsync(999)
    expect(fakes.forkCount).toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(fakes.forkCount).toBe(4)

    fakes.children[3]!.emitExit()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fakes.forkCount).toBe(4)
    expect(supervisor.getStatus()).toBe('crashed')
  })

  it('resets the restart budget after the stable uptime window', async () => {
    vi.useFakeTimers()
    const supervisor = new RuntimeSupervisor({
      entryPath: '/runtime.js',
      dataDirectory: '/data',
      startTimeoutMs: 100,
      requestTimeoutMs: 100,
      maxRestarts: 1,
      stableUptimeMs: 1_000,
    })
    supervisors.push(supervisor)

    const started = supervisor.start()
    await vi.runAllTicks()
    await started
    fakes.children[0]!.emitExit()
    await vi.advanceTimersByTimeAsync(250)
    expect(fakes.forkCount).toBe(2)

    await vi.advanceTimersByTimeAsync(1_000)
    fakes.children[1]!.emitExit()
    await vi.advanceTimersByTimeAsync(250)
    expect(fakes.forkCount).toBe(3)
    expect(supervisor.getStatus()).toBe('ready')
  })

  it('resets the restart budget at an explicit health checkpoint', async () => {
    vi.useFakeTimers()
    const supervisor = new RuntimeSupervisor({
      entryPath: '/runtime.js',
      dataDirectory: '/data',
      startTimeoutMs: 100,
      requestTimeoutMs: 100,
      maxRestarts: 1,
      stableUptimeMs: 10_000,
    })
    supervisors.push(supervisor)

    const started = supervisor.start()
    await vi.runAllTicks()
    await started
    fakes.children[0]!.emitExit()
    await vi.advanceTimersByTimeAsync(250)
    supervisor.checkpointHealth()
    fakes.children[1]!.emitExit()
    await vi.advanceTimersByTimeAsync(250)

    expect(fakes.forkCount).toBe(3)
    expect(supervisor.getStatus()).toBe('ready')
  })
  it('clears the stable uptime timer on stop without resurrecting the runtime', async () => {
    vi.useFakeTimers()
    const supervisor = new RuntimeSupervisor({
      entryPath: '/runtime.js',
      dataDirectory: '/data',
      startTimeoutMs: 100,
      requestTimeoutMs: 100,
      stableUptimeMs: 1_000,
    })
    supervisors.push(supervisor)

    const started = supervisor.start()
    await vi.runAllTicks()
    await started
    await supervisor.stop()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(fakes.forkCount).toBe(1)
    expect(supervisor.getStatus()).toBe('stopped')
  })

  it('does not let a cleared stability timer restore an exhausted budget', async () => {
    vi.useFakeTimers()
    const supervisor = new RuntimeSupervisor({
      entryPath: '/runtime.js',
      dataDirectory: '/data',
      startTimeoutMs: 100,
      requestTimeoutMs: 100,
      maxRestarts: 1,
      stableUptimeMs: 1_000,
    })
    supervisors.push(supervisor)

    const started = supervisor.start()
    await vi.runAllTicks()
    await started
    fakes.children[0]!.emitExit()
    await vi.advanceTimersByTimeAsync(250)
    fakes.children[1]!.emitExit()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(fakes.forkCount).toBe(2)
    expect(supervisor.getStatus()).toBe('crashed')
  })
})
