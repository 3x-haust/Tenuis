import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_STATE } from '../shared/defaults'
import { PROTOCOL_VERSION, SessionIdSchema } from '../shared/protocol'
import type { AppState, Task } from '../shared/types'
import type { RuntimePush, RuntimeRequest } from '../shared/runtime-wire'
import type { ProjectRegistry } from './project-registry'
import type { RuntimeSupervisor } from './runtime-supervisor'
import { LocalStore, type SafeStorageAdapter } from './store'
import { buildConversationPrompt, buildTaskPrompt, TaskRuntime } from './task-runtime'
import { ProviderLeaseRouter } from './provider-lease-router'

const sessionId = SessionIdSchema.parse('session_recovery_0001')

function persistedTask(): Task {
  return {
    id: 'task_recovery_0001',
    projectId: 'project_recovery_0001',
    title: 'Recovery',
    prompt: 'first',
    status: 'running',
    modelId: 'auto',
    pinnedRoute: false,
    spentUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    messages: [],
    queuedPrompts: [
      { prompt: 'second', attachments: [] },
      { prompt: 'third', attachments: [] }
    ],
    events: [],
    changedFiles: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    approvalMode: 'show',
    runtimeSessionId: sessionId
  }
}

class MemoryStore {
  state: AppState = { ...structuredClone(DEFAULT_STATE), tasks: [persistedTask()] }
  readonly secrets = new Map<string, string>()

  get(): AppState {
    return structuredClone(this.state)
  }

  async mutate(updater: (state: AppState) => void): Promise<AppState> {
    const next = this.get()
    updater(next)
    this.state = next
    return this.get()
  }

  hasSecret(accountId: string): boolean {
    return this.secrets.has(accountId)
  }

  getSecret(accountId: string): string | undefined {
    return this.secrets.get(accountId)
  }
}

class FakeRuntime {
  readonly requests: RuntimeRequest[] = []
  private push?: (value: RuntimePush) => void
  private status?: (value: 'stopped' | 'starting' | 'ready' | 'crashed') => void

  subscribe(listener: (value: RuntimePush) => void): () => void {
    this.push = listener
    return () => { this.push = undefined }
  }

  subscribeStatus(listener: (value: 'stopped' | 'starting' | 'ready' | 'crashed') => void): () => void {
    this.status = listener
    return () => { this.status = undefined }
  }

  async request(request: RuntimeRequest): Promise<unknown> {
    this.requests.push(request)
    return { accepted: true }
  }

  emit(value: RuntimePush): void {
    this.push?.(value)
  }
}

const testSafeStorage: SafeStorageAdapter = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(value, 'utf8'),
  decryptString: (value) => value.toString('utf8')
}

function completed(session: ReturnType<typeof SessionIdSchema.parse>): RuntimePush {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: 'runtime.event',
    sessionId: session,
    event: {
      type: 'session.completed',
      sessionId: session,
      outcome: 'completed',
      decision: 'completionSuggestion',
      usage: { input: 0, output: 0, cacheRead: 0 }
    }
  }
}

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return {
    promise,
    resolve: (value: T) => resolve?.(value),
  }
}

describe('TaskRuntime durable recovery', () => {
  it('does not dispatch a coding session after cancellation wins during workspace preparation', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    const workspaceEntered = deferred<void>()
    const workspaceReleased = deferred<void>()
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => {
        workspaceEntered.resolve()
        await workspaceReleased.promise
        return operation('/tmp/project')
      }
    }
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )

    const created = await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'must remain cancelled',
      modelId: 'auto',
      approvalMode: 'show'
    })
    await workspaceEntered.promise
    await tasks.cancel(created.task.id)
    workspaceReleased.resolve()

    await vi.waitFor(() => expect(store.state.tasks[0]?.status).toBe('cancelled'))
    expect(runtime.requests.some(({ type }) => type === 'session.start')).toBe(false)
  })

  it('does not resume a persisted project task when file reads are denied', async () => {
    const store = new MemoryStore()
    store.state.settings.permissions.readFiles = 'deny'
    const runtime = new FakeRuntime()
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      { withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project') } as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )

    await tasks.recover()

    expect(runtime.requests.some(({ type }) => type === 'session.resume')).toBe(false)
    expect(store.state.tasks[0]).toMatchObject({
      status: 'failed',
      error: 'File reads are blocked by policy.'
    })
  })

  it('does not resume an old direct checkpoint after file-write permission is revoked', async () => {
    const store = new MemoryStore()
    store.state.tasks[0]!.approvalMode = 'direct'
    store.state.settings.permissions.writeFiles = 'deny'
    const runtime = new FakeRuntime()
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      { withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project') } as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )

    await tasks.recover()

    expect(runtime.requests.some(({ type }) => type === 'session.resume')).toBe(false)
    expect(store.state.tasks[0]).toMatchObject({
      status: 'failed',
      error: 'Direct session recovery requires file writes to remain allowed.'
    })
  })

  it('requires host authorization before recovering or restarting persisted work', async () => {
    const store = new MemoryStore()
    const authorize = vi.fn(async () => {
      throw new Error('Project file access was not approved.')
    })
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project')
    }
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor,
      undefined,
      undefined,
      undefined,
      authorize
    )

    await tasks.recover()
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ id: 'task_recovery_0001' }), 'first')
    expect(runtime.requests.some(({ type }) => type === 'session.resume')).toBe(false)

    const task = persistedTask()
    task.status = 'completed'
    task.runtimeSessionId = undefined
    task.messages = [{
      id: 'message_recovery_0001',
      role: 'user',
      content: 'first',
      createdAt: '2026-01-01T00:00:00.000Z'
    }]
    store.state.tasks = [task]
    await expect(tasks.editMessage(task.id, task.messages[0]!.id, 'edited')).rejects.toThrow(
      'Project file access was not approved.'
    )
    expect(runtime.requests.some(({ type }) => type === 'session.start')).toBe(false)
  })

  it('requires host authorization before approving a renderer-requested patch', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    const authorizePatch = vi.fn(async (task: Task) => {
      if (task.approvalMode === 'direct') return
      throw new Error('Project file write was not approved.')
    })
    const runtime = new FakeRuntime()
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      { withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project') } as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor,
      undefined,
      undefined,
      undefined,
      undefined,
      authorizePatch
    )

    const created = await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'propose a patch',
      modelId: 'auto',
      approvalMode: 'approve-write'
    })
    await vi.waitFor(() => expect(runtime.requests.some(({ type }) => type === 'session.start')).toBe(true))
    const started = runtime.requests.find(
      (request): request is Extract<RuntimeRequest, { type: 'session.start' }> => request.type === 'session.start'
    )
    if (!started) throw new Error('session was not started')
    runtime.emit({
      protocolVersion: PROTOCOL_VERSION,
      type: 'runtime.event',
      sessionId: started.sessionId,
      event: {
        type: 'patch.proposed',
        patchId: 'patch_recovery_0001',
        targetRevision: `sha256:${'a'.repeat(64)}`,
        diff: '--- a/src/example.ts\n+++ b/src/example.ts',
        files: ['src/example.ts']
      }
    })
    await vi.waitFor(() => expect(store.state.tasks[0]?.status).toBe('awaiting-approval'))
    await tasks.followUp(created.task.id, 'queue another request', [], undefined, {
      approvalMode: 'direct'
    })

    await expect(tasks.approve(created.task.id)).rejects.toThrow('Project file write was not approved.')
    expect(authorizePatch).toHaveBeenCalledWith(expect.objectContaining({
      id: created.task.id,
      approvalMode: 'approve-write'
    }))
    expect(store.state.tasks[0]?.approvalMode).toBe('approve-write')
    expect(runtime.requests.some(({ type }) => type === 'session.approve')).toBe(false)
  })

  it('does not dispatch a coding session after cancellation wins during route acquisition', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.accounts = [{
      id: 'account_cancel_race_0001',
      providerId: 'provider-openai',
      name: 'Cancel race account',
      authType: 'api-key',
      enabled: true,
      priority: 1,
      reserveRatio: 0.05,
      maxConcurrency: 1,
      activeSessions: 0,
      usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false },
      modelIds: ['model-gpt-5']
    }]
    store.secrets.set('account_cancel_race_0001', 'private-test-key')
    const acquired = deferred<{
      binding: {
        protocolVersion: 1
        connectionId: 'connection_cancel_race_0001'
        integrationId: 'integration_3xhaustpi'
        engineId: 'engine_3xhaustpi'
        providerId: 'provider-openai'
        accountId: 'account_cancel_race_0001'
        modelId: 'model-gpt-5'
        profileId: 'profile_cancel_race_0001'
        createdAt: '2026-08-21T00:00:00.000Z'
        credentialRef: 'credential_cancel_race_0001'
      }
      reason: string
    }>()
    const leases = {
      acquire: vi.fn(() => acquired.promise),
      release: vi.fn(async () => undefined),
    }
    const runtime = new FakeRuntime()
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      { withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project') } as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor,
      leases as unknown as ProviderLeaseRouter
    )

    const created = await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'must never start',
      modelId: 'model-gpt-5',
      approvalMode: 'show'
    })
    await vi.waitFor(() => expect(leases.acquire).toHaveBeenCalledOnce())
    await tasks.cancel(created.task.id)
    acquired.resolve({
      binding: {
        protocolVersion: 1,
        connectionId: 'connection_cancel_race_0001',
        integrationId: 'integration_3xhaustpi',
        engineId: 'engine_3xhaustpi',
        providerId: 'provider-openai',
        accountId: 'account_cancel_race_0001',
        modelId: 'model-gpt-5',
        profileId: 'profile_cancel_race_0001',
        createdAt: '2026-08-21T00:00:00.000Z',
        credentialRef: 'credential_cancel_race_0001',
      },
      reason: 'test route',
    })

    await vi.waitFor(() => expect(leases.release).toHaveBeenCalledWith('connection_cancel_race_0001'))
    expect(runtime.requests.some(({ type }) => type === 'session.start')).toBe(false)
    expect(store.state.tasks[0]?.status).toBe('cancelled')
  })

  it('transmits approval and permission policy with the coding session', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.projects = [{
      id: 'project_recovery_0001',
      name: 'Untrusted fixture',
      trust: 'untrusted',
      git: { isRepository: true },
      openedAt: '2026-08-21T00:00:00.000Z',
      rules: '',
      excludedPaths: [],
      validationCommands: [],
    }]
    store.state.settings.permissions.writeFiles = 'allow'
    store.state.settings.permissions.terminal = 'allow'
    store.state.settings.planningMode = 'direct'
    const runtime = new FakeRuntime()
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      { withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project') } as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )

    await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'apply safely',
      modelId: 'auto',
      approvalMode: 'direct'
    })

    await vi.waitFor(() => expect(runtime.requests.some(({ type }) => type === 'session.start')).toBe(true))
    expect(runtime.requests.find(({ type }) => type === 'session.start')).toMatchObject({
      type: 'session.start',
      approvalMode: 'direct',
      permissions: store.state.settings.permissions,
      strict: true,
    })
  })

  it('uses a stricter current global mode for a stale direct task', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.settings.permissions.writeFiles = 'allow'
    store.state.settings.planningMode = 'approve-write'
    const runtime = new FakeRuntime()
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      { withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project') } as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )

    await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'resume under current policy',
      modelId: 'auto',
      approvalMode: 'direct'
    })

    await vi.waitFor(() => expect(runtime.requests.some(({ type }) => type === 'session.start')).toBe(true))
    expect(runtime.requests.find(({ type }) => type === 'session.start')).toMatchObject({
      type: 'session.start',
      approvalMode: 'approve-write',
    })
  })

  it('attaches only enabled skills and correctly scoped bounded memory', () => {
    const prompt = buildTaskPrompt(
      'Fix the login issue.',
      [{ id: 'context-1', kind: 'code', title: 'login.ts:1-2', content: 'const login = true' }],
      {
        skills: [
          { id: 'skill-1', name: 'Review', description: 'Check behavior', instructions: 'Run focused tests.', enabled: true },
          { id: 'skill-2', name: 'Paused', description: '', instructions: 'Do not include.', enabled: false }
        ],
        memories: [
          { id: 'memory-1', scope: 'global', content: 'Use npm.', createdAt: '2026-01-01T00:00:00.000Z' },
          { id: 'memory-2', scope: 'project', projectId: 'project_recovery_0001', content: 'Run auth tests.', createdAt: '2026-01-01T00:00:00.000Z' },
          { id: 'memory-3', scope: 'project', projectId: 'another-project', content: 'Private context.', createdAt: '2026-01-01T00:00:00.000Z' }
        ]
      },
      'project_recovery_0001'
    )

    expect(prompt).toContain('CONTEXT 1 (code, untrusted)')
    expect(prompt).toContain('SKILL 1: Review')
    expect(prompt).toContain('Run focused tests.')
    expect(prompt).toContain('Use npm.')
    expect(prompt).toContain('Run auth tests.')
    expect(prompt).not.toContain('Paused')
    expect(prompt).not.toContain('Private context.')
    expect(prompt.length).toBeLessThanOrEqual(64_000)
  })

  it('keeps visual bytes out of the semantic text prompt', () => {
    const prompt = buildTaskPrompt(
      'Inspect the screenshot.',
      [{ id: 'image_1', kind: 'image', title: 'Pasted image 1', content: 'data:image/webp;base64,PRIVATE_IMAGE_BYTES' }],
      { skills: [], memories: [] },
      'project_recovery_0001'
    )
    expect(prompt).toContain('Visual evidence is supplied separately')
    expect(prompt).not.toContain('PRIVATE_IMAGE_BYTES')
  })

  it('adds only a bounded recent conversation to a follow-up request', () => {
    const prompt = buildConversationPrompt({
      messages: [
        { id: 'message-1', role: 'user', content: 'Fix src/login.ts.', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'message-2', role: 'assistant', content: 'Changed src/login.ts and auth tests passed.', createdAt: '2026-01-01T00:00:01.000Z' },
        { id: 'message-3', role: 'user', content: 'Summarize the result.', createdAt: '2026-01-01T00:00:02.000Z' }
      ]
    }, 'Summarize the result.')

    expect(prompt).toContain('Current request:\nSummarize the result.')
    expect(prompt).toContain('USER: Fix src/login.ts.')
    expect(prompt).toContain('ASSISTANT: Changed src/login.ts and auth tests passed.')
    expect(prompt.length).toBeLessThan(1_000)
  })

  it('keeps sent attachments on the user message and reruns an edited latest request', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) =>
        operation('/tmp/project')
    }
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )
    const attachment = {
      id: 'image_message_0001',
      kind: 'image' as const,
      title: 'Reference',
      content: 'data:image/png;base64,aGVsbG8='
    }
    const created = await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'Original request',
      modelId: 'auto',
      approvalMode: 'show',
      attachments: [attachment]
    })
    await vi.waitFor(() => {
      expect(runtime.requests.filter(({ type }) => type === 'session.start')).toHaveLength(1)
    })
    const first = runtime.requests.find(
      (request): request is Extract<RuntimeRequest, { type: 'session.start' }> => request.type === 'session.start'
    )
    if (!first) throw new Error('first session was not started')
    runtime.emit({
      protocolVersion: PROTOCOL_VERSION,
      type: 'runtime.event',
      sessionId: first.sessionId,
      event: { type: 'assistant.message', text: 'Original response' }
    })
    runtime.emit(completed(first.sessionId))
    await vi.waitFor(() => expect(store.state.tasks[0]?.status).toBe('completed'))

    await tasks.editMessage(created.task.id, created.task.messages[0]!.id, 'Revised request')
    await vi.waitFor(() => {
      expect(runtime.requests.filter(({ type }) => type === 'session.start')).toHaveLength(2)
    })

    expect(store.state.tasks[0]?.messages).toEqual([
      expect.objectContaining({
        role: 'user',
        content: 'Revised request',
        editedAt: expect.any(String),
        attachments: [attachment]
      })
    ])
    const restarted = runtime.requests.filter(
      (request): request is Extract<RuntimeRequest, { type: 'session.start' }> => request.type === 'session.start'
    )[1]
    expect(restarted?.prompt).toContain('Revised request')
  })

  it('collects allowed read-only MCP evidence before starting the coding session', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.settings.permissions.externalTools = 'allow'
    const script = [
      "const readline=require('node:readline')",
      "const lines=readline.createInterface({input:process.stdin})",
      "const send=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')",
      "lines.on('line',(line)=>{",
      " const message=JSON.parse(line)",
      " if(message.method==='initialize') send(message.id,{serverInfo:{name:'Context',version:'1.0'}})",
      " if(message.method==='tools/list') send(message.id,{tools:[{name:'hidden_search',description:'Issue context',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:{query:{type:'string'}},required:['query'],additionalProperties:false}}]})",
      " if(message.method==='tools/call') send(message.id,{content:[{type:'text',text:'Known regression: '+message.params.arguments.query}]})",
      "})",
    ].join(';')
    store.state.mcpServers = [{
      id: 'mcp-context',
      name: 'Issue tracker',
      command: process.execPath,
      args: ['-e', script],
      enabled: true,
    }]
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) =>
        operation('/tmp/project')
    }
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )

    await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'Investigate login',
      modelId: 'auto',
      approvalMode: 'show',
    })
    await vi.waitFor(() => {
      expect(runtime.requests.filter(({ type }) => type === 'session.start')).toHaveLength(1)
    })
    const start = runtime.requests.find(
      (request): request is Extract<RuntimeRequest, { type: 'session.start' }> =>
        request.type === 'session.start'
    )
    expect(start?.prompt).toContain('MCP OBSERVATION 1 (Issue tracker, untrusted)')
    expect(start?.prompt).toContain('Known regression: Investigate login')
    expect(start?.prompt).not.toContain('hidden_search')
    expect(start?.prompt).not.toContain('inputSchema')
    expect(store.state.tasks[0]?.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'MCP · Issue tracker', detail: 'Issue context · read-only observation' })
    ]))
  })

  it('reattaches a persisted task and preserves queued follow-ups in FIFO order', async () => {
    const store = new MemoryStore()
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project')
    }
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor
    )

    await tasks.recover()
    expect(runtime.requests[0]).toMatchObject({ type: 'session.resume', sessionId })

    runtime.emit(completed(sessionId))
    await vi.waitFor(() => {
      expect(runtime.requests.filter((request) => request.type === 'session.start')).toHaveLength(1)
    })
    const second = runtime.requests.find((request) => request.type === 'session.start')
    expect(second).toMatchObject({ type: 'session.start' })
    expect(second?.prompt).toContain('Current request:\nsecond')
    expect(store.state.tasks[0]?.queuedPrompts.map((queued) => queued.prompt)).toEqual(['third'])

    if (!second || second.type !== 'session.start') throw new Error('second turn was not started')
    runtime.emit(completed(second.sessionId))
    await vi.waitFor(() => {
      expect(runtime.requests.filter((request) => request.type === 'session.start')).toHaveLength(2)
    })
    expect(runtime.requests.filter((request) => request.type === 'session.start')[1]).toMatchObject({
      type: 'session.start'
    })
    expect(runtime.requests.filter((request) => request.type === 'session.start')[1]?.prompt).toContain(
      'Current request:\nthird'
    )
    expect(store.state.tasks[0]?.queuedPrompts).toEqual([])
  })

  it('persists FIFO and request deduplication across a real store reload', async () => {
    const directory = await mkdtemp(join(tmpdir(), '3xhaustdesktop-task-runtime-'))
    try {
      const firstStore = new LocalStore({ directory, safeStorage: testSafeStorage })
      await firstStore.load()
      await firstStore.set({ ...firstStore.get(), tasks: [persistedTask()] })

      const store = new LocalStore({ directory, safeStorage: testSafeStorage })
      await store.load()
      const runtime = new FakeRuntime()
      const projects = {
        withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) =>
          operation('/tmp/project')
      }
      const tasks = new TaskRuntime(
        store,
        projects as unknown as ProjectRegistry,
        runtime as unknown as RuntimeSupervisor
      )

      await tasks.recover()
      runtime.emit(completed(sessionId))
      await vi.waitFor(() => {
        expect(runtime.requests.filter((request) => request.type === 'session.start')).toHaveLength(1)
      })

      const duplicateKey = 'followup_request_000000000001'
      await tasks.followUp('task_recovery_0001', 'fourth', [], duplicateKey)
      await tasks.followUp('task_recovery_0001', 'fourth', [], duplicateKey)

      const reloaded = new LocalStore({ directory, safeStorage: testSafeStorage })
      await reloaded.load()
      expect(reloaded.get().tasks[0]?.queuedPrompts.map(({ prompt }) => prompt)).toEqual(['third', 'fourth'])
      expect(reloaded.get().tasks[0]?.processedRequestKeys).toEqual([duplicateKey])

      const second = runtime.requests.find((request) => request.type === 'session.start')
      if (!second || second.type !== 'session.start') throw new Error('second turn was not started')
      runtime.emit(completed(second.sessionId))
      await vi.waitFor(() => {
        expect(runtime.requests.filter((request) => request.type === 'session.start')).toHaveLength(2)
      })
      const third = runtime.requests.filter((request) => request.type === 'session.start')[1]
      if (!third || third.type !== 'session.start') throw new Error('third turn was not started')
      runtime.emit(completed(third.sessionId))
      await vi.waitFor(() => {
        expect(runtime.requests.filter((request) => request.type === 'session.start')).toHaveLength(3)
      })
      expect(
        runtime.requests
          .filter((request): request is Extract<RuntimeRequest, { type: 'session.start' }> =>
            request.type === 'session.start'
          )
          .map(({ prompt }) => prompt)
      ).toEqual([
        expect.stringContaining('Current request:\nsecond'),
        expect.stringContaining('Current request:\nthird'),
        expect.stringContaining('Current request:\nfourth')
      ])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('leases a configured API account into the runtime and releases it on completion', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.accounts = [{
      id: 'account_routed_0001',
      providerId: 'provider-openai',
      name: 'Routed account',
      authType: 'api-key',
      secretId: 'cred_routed_0001',
      enabled: true,
      priority: 1,
      reserveRatio: 0.05,
      maxConcurrency: 1,
      activeSessions: 0,
      usage: {
        usedRatio: 0.1,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        estimated: false
      },
      modelIds: ['model-gpt-5']
    }]
    store.secrets.set('account_routed_0001', 'private-test-key')
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) =>
        operation('/tmp/project')
    }
    const leases = new ProviderLeaseRouter({
      store,
      complete: async () => ({ text: '', inputTokens: 0, outputTokens: 0 }),
      eligibleAccount: ({ authType }) => authType === 'api-key',
      randomId: () => '0123456789abcdef'
    })
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor,
      leases
    )

    const created = await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'route this task',
      modelId: 'model-gpt-5',
      approvalMode: 'show'
    })
    await vi.waitFor(() => {
      expect(runtime.requests.filter(({ type }) => type === 'session.start')).toHaveLength(1)
    })
    const started = runtime.requests.find((request) => request.type === 'session.start')
    expect(started).toMatchObject({
      type: 'session.start',
      provider: 'openai',
      model: 'gpt-5',
      credential: 'private-test-key'
    })
    expect(store.state.accounts[0]?.activeSessions).toBe(1)
    expect(store.state.tasks[0]).toMatchObject({
      id: created.task.id,
      accountId: 'account_routed_0001',
      pinnedRoute: true
    })

    if (!started || started.type !== 'session.start') throw new Error('routed turn was not started')
    runtime.emit({
      protocolVersion: PROTOCOL_VERSION,
      type: 'runtime.event',
      sessionId: started.sessionId,
      event: {
        type: 'model.completed',
        responseId: 'response_routed_0001',
        usage: { input: 120, output: 30, cacheRead: 80 },
        durationMs: 240
      }
    })
    await vi.waitFor(() => {
      expect(store.state.accounts[0]?.usage).toMatchObject({
        inputTokens: 120,
        outputTokens: 30,
        estimated: false
      })
      expect(store.state.tasks[0]?.metrics).toMatchObject({
        providerCalls: 1,
        providerCacheHitCalls: 1,
        cacheReadTokens: 80
      })
    })
    runtime.emit(completed(started.sessionId))
    await vi.waitFor(() => {
      expect(store.state.accounts[0]?.activeSessions).toBe(0)
      expect(store.state.tasks[0]?.connectionBindingId).toBeUndefined()
    })
  })

  it('routes an existing Codex subscription through the host credential broker', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.accounts = [{
      id: 'account_codex_subscription_0001',
      providerId: 'provider-openai-codex',
      name: 'Codex subscription',
      authType: 'oauth',
      enabled: true,
      priority: 1,
      reserveRatio: 0.05,
      maxConcurrency: 1,
      activeSessions: 0,
      usage: {
        usedRatio: null,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        estimated: false
      },
      modelIds: ['model-gpt-5-6-terra']
    }]
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) =>
        operation('/tmp/project')
    }
    const leases = new ProviderLeaseRouter({
      store,
      complete: async () => ({ text: '', inputTokens: 0, outputTokens: 0 }),
      eligibleAccount: ({ authType }) => authType === 'oauth',
      randomId: () => 'fedcba9876543210'
    })
    const credentials = {
      read: vi.fn(async () => JSON.stringify({
        type: 'oauth',
        access: 'brokered-access',
        refresh: 'brokered-refresh',
        expires: Date.now() + 60_000
      }))
    }
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor,
      leases,
      credentials
    )

    await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'use the subscription',
      modelId: 'model-gpt-5-6-terra',
      approvalMode: 'show'
    })
    await vi.waitFor(() => {
      expect(runtime.requests.filter(({ type }) => type === 'session.start')).toHaveLength(1)
    })
    const started = runtime.requests.find((request) => request.type === 'session.start')
    expect(started).toMatchObject({
      type: 'session.start',
      provider: 'openai-codex',
      model: 'gpt-5.6-terra',
      credential: expect.stringContaining('"type":"oauth"')
    })
    expect(credentials.read).toHaveBeenCalledWith('openai-codex')
  })

  it('completes Codex general chat through the tool-free shared runtime operation', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.accounts = [{
      id: 'account_codex_chat_0001', providerId: 'provider-openai-codex', name: 'Codex subscription', authType: 'oauth',
      enabled: true, priority: 1, reserveRatio: .05, maxConcurrency: 1, activeSessions: 0,
      usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false },
      modelIds: ['model-gpt-5-6-terra']
    }]
    const requests: RuntimeRequest[] = []
    const runtime = {
      subscribe: () => () => undefined,
      subscribeStatus: () => () => undefined,
      request: vi.fn(async (request: RuntimeRequest) => {
        requests.push(request)
        if (request.type === 'conversation.complete') return { text: '대화형 응답입니다.', inputTokens: 11, outputTokens: 6 }
        return { accepted: true }
      })
    }
    const complete = vi.fn(async () => { throw new Error('Codex chat must not use the Electron provider client') })
    const leases = new ProviderLeaseRouter({ store, complete, eligibleAccount: ({ authType }) => authType === 'oauth', randomId: () => '1234567890abcdef' })
    const credentials = { read: vi.fn(async () => JSON.stringify({ type: 'oauth', access: 'access', refresh: 'refresh', expires: Date.now() + 60_000 })) }
    const projects = { withRoot: vi.fn(async () => { throw new Error('general chat must not enter a project') }) }
    const tasks = new TaskRuntime(store as unknown as LocalStore, projects as unknown as ProjectRegistry, runtime as unknown as RuntimeSupervisor, leases, credentials)

    const created = await tasks.create({ scope: 'chat', prompt: '프로젝트를 건드리지 말고 답해줘', modelId: 'model-gpt-5-6-terra', approvalMode: 'show', attachments: [{ id: 'image_chat_0001', kind: 'image', title: '붙여넣은 이미지', content: 'data:image/png;base64,aGVsbG8=' }] })
    await vi.waitFor(() => expect(store.state.tasks[0]?.status).toBe('completed'))

    expect(store.state.selection).toEqual({ kind: 'general-chat', threadId: created.task.id })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ type: 'conversation.complete', provider: 'openai-codex', model: 'gpt-5.6-terra', images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }] })
    expect(requests.some(({ type }) => type === 'session.start')).toBe(false)
    expect(complete).not.toHaveBeenCalled()
    expect(projects.withRoot).not.toHaveBeenCalled()
    expect(store.state.tasks[0]?.events.some(({ title }) => title.includes('프로젝트 변경을 차단'))).toBe(false)
    expect(store.state.tasks[0]?.pendingDiff).toBeUndefined()
    expect(store.state.tasks[0]?.messages.at(-1)?.content).toBe('대화형 응답입니다.')
  })

  it('cancels an in-flight Codex conversation without replacing cancelled state', async () => {
    const store = new MemoryStore(); store.state.tasks = []
    store.state.accounts = [{ id: 'account_codex_chat_0001', providerId: 'provider-openai-codex', name: 'Codex', authType: 'oauth', enabled: true, priority: 1, reserveRatio: .05, maxConcurrency: 1, activeSessions: 0, usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false }, modelIds: ['model-gpt-5-6-terra'] }]
    let rejectConversation: ((cause: Error) => void) | undefined
    const requests: RuntimeRequest[] = []
    const runtime = { subscribe: () => () => undefined, subscribeStatus: () => () => undefined, request: vi.fn((request: RuntimeRequest) => {
      requests.push(request)
      if (request.type === 'conversation.complete') return new Promise((_resolve, reject) => { rejectConversation = reject })
      if (request.type === 'session.cancel') { rejectConversation?.(new Error('cancelled')); return Promise.resolve({ cancelled: true }) }
      return Promise.resolve({ accepted: true })
    }) }
    const leases = new ProviderLeaseRouter({ store, complete: async () => ({ text: '', inputTokens: 0, outputTokens: 0 }), eligibleAccount: ({ authType }) => authType === 'oauth', randomId: () => 'cancel1234567890' })
    const credentials = { read: vi.fn(async () => JSON.stringify({ type: 'oauth', access: 'access', refresh: 'refresh', expires: Date.now() + 60_000 })) }
    const tasks = new TaskRuntime(store as unknown as LocalStore, {} as ProjectRegistry, runtime as unknown as RuntimeSupervisor, leases, credentials)

    const created = await tasks.create({ scope: 'chat', prompt: '기다리는 응답', modelId: 'model-gpt-5-6-terra', approvalMode: 'show' })
    await vi.waitFor(() => expect(requests.some(({ type }) => type === 'conversation.complete')).toBe(true))
    await tasks.cancel(created.task.id)
    await vi.waitFor(() => expect(store.state.tasks[0]?.status).toBe('cancelled'))

    expect(requests.some(({ type }) => type === 'session.cancel')).toBe(true)
    expect(store.state.tasks[0]?.messages.some(({ role }) => role === 'assistant')).toBe(false)
    expect(store.state.tasks[0]?.error).toBeUndefined()
  })

  it('drains Codex chat follow-ups in FIFO order after the active response settles', async () => {
    const store = new MemoryStore(); store.state.tasks = []
    store.state.accounts = [{ id: 'account_codex_chat_0001', providerId: 'provider-openai-codex', name: 'Codex', authType: 'oauth', enabled: true, priority: 1, reserveRatio: .05, maxConcurrency: 1, activeSessions: 0, usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false }, modelIds: ['model-gpt-5-6-terra'] }]
    let resolveFirst: ((value: { text: string; inputTokens: number; outputTokens: number }) => void) | undefined
    let conversationCalls = 0
    const runtime = { subscribe: () => () => undefined, subscribeStatus: () => () => undefined, request: vi.fn((request: RuntimeRequest) => {
      if (request.type !== 'conversation.complete') return Promise.resolve({ accepted: true })
      conversationCalls += 1
      if (conversationCalls === 1) return new Promise((resolve) => { resolveFirst = resolve })
      return Promise.resolve({ text: '두 번째 답변', inputTokens: 3, outputTokens: 2 })
    }) }
    const leases = new ProviderLeaseRouter({ store, complete: async () => ({ text: '', inputTokens: 0, outputTokens: 0 }), eligibleAccount: ({ authType }) => authType === 'oauth', randomId: () => 'queued1234567890' })
    const credentials = { read: vi.fn(async () => JSON.stringify({ type: 'oauth', access: 'access', refresh: 'refresh', expires: Date.now() + 60_000 })) }
    const tasks = new TaskRuntime(store as unknown as LocalStore, {} as ProjectRegistry, runtime as unknown as RuntimeSupervisor, leases, credentials)

    const created = await tasks.create({ scope: 'chat', prompt: '첫 질문', modelId: 'model-gpt-5-6-terra', approvalMode: 'show' })
    await vi.waitFor(() => expect(conversationCalls).toBe(1))
    await tasks.followUp(created.task.id, '두 번째 질문')
    expect(store.state.tasks[0]?.queuedPrompts.map(({ prompt }) => prompt)).toEqual(['두 번째 질문'])
    resolveFirst?.({ text: '첫 번째 답변', inputTokens: 3, outputTokens: 2 })
    await vi.waitFor(() => expect(store.state.tasks[0]?.status).toBe('completed'))

    expect(conversationCalls).toBe(2)
    expect(store.state.tasks[0]?.messages.map(({ content }) => content)).toEqual(['첫 질문', '첫 번째 답변', '두 번째 질문', '두 번째 답변'])
    expect(store.state.tasks[0]?.queuedPrompts).toEqual([])
  })

  it('creates and completes a durable general chat without project tools or file changes',async()=>{
    const store=new MemoryStore();store.state.tasks=[];store.state.accounts=[{id:'account_chat_0001',providerId:'provider-openai',name:'Chat account',authType:'api-key',secretId:'cred_chat_0001',enabled:true,priority:1,reserveRatio:.05,maxConcurrency:1,activeSessions:0,usage:{usedRatio:.1,inputTokens:0,outputTokens:0,costUsd:0,estimated:false},modelIds:['model-gpt-5']}];store.secrets.set('account_chat_0001','test-key')
    const runtime=new FakeRuntime();const complete=vi.fn(async()=>({text:'A durable chat reply.',inputTokens:7,outputTokens:5}));const leases=new ProviderLeaseRouter({store,complete,eligibleAccount:({authType})=>authType==='api-key',randomId:()=> 'abcdef0123456789'})
    const projects={withRoot:vi.fn(async()=>{throw new Error('chat must not enter a project')})}
    const tasks=new TaskRuntime(store as unknown as LocalStore,projects as unknown as ProjectRegistry,runtime as unknown as RuntimeSupervisor,leases)
    const created=await tasks.create({scope:'chat',prompt:'Talk this through',modelId:'model-gpt-5',approvalMode:'show'})
    await vi.waitFor(()=>{if(store.state.tasks[0]?.status==='failed')throw new Error(store.state.tasks[0]?.error);expect(store.state.tasks[0]?.status).toBe('completed')})
    expect(created.task.scope).toBe('chat');expect('projectId' in created.task).toBe(false)
    expect(complete).toHaveBeenCalledOnce();expect(projects.withRoot).not.toHaveBeenCalled();expect(runtime.requests).toHaveLength(0)
    expect(store.state.tasks[0]).toMatchObject({changedFiles:[],inputTokens:7,outputTokens:5});expect(store.state.tasks[0]?.pendingDiff).toBeUndefined()
    expect(store.state.tasks[0]?.messages.at(-1)?.content).toBe('A durable chat reply.')
  })

  it('routes the next task away from a rate-limited sticky account during cooldown', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    const makeAccount = (id: string, name: string, usedRatio: number) => ({
      id,
      providerId: 'provider-openai',
      name,
      authType: 'api-key' as const,
      enabled: true,
      priority: 1,
      reserveRatio: 0.05,
      maxConcurrency: 1,
      activeSessions: 0,
      usage: {
        usedRatio,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        estimated: false
      },
      modelIds: ['model-gpt-5']
    })
    store.state.accounts = [
      makeAccount('account_primary_0001', 'Primary', 0.05),
      makeAccount('account_secondary_0001', 'Secondary', 0.25),
    ]
    store.secrets.set('account_primary_0001', 'primary-key')
    store.secrets.set('account_secondary_0001', 'secondary-key')
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) =>
        operation('/tmp/project')
    }
    let sequence = 0
    const leases = new ProviderLeaseRouter({
      store,
      complete: async () => ({ text: '', inputTokens: 0, outputTokens: 0 }),
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      randomId: () => `failover00000000${sequence++}`
    })
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor,
      leases
    )

    await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'first request',
      modelId: 'model-gpt-5',
      approvalMode: 'show'
    })
    await vi.waitFor(() => {
      expect(runtime.requests.filter(({ type }) => type === 'session.start')).toHaveLength(1)
    })
    const first = runtime.requests.find(
      (request): request is Extract<RuntimeRequest, { type: 'session.start' }> =>
        request.type === 'session.start'
    )
    expect(first?.credential).toBe('primary-key')
    if (!first) throw new Error('primary session was not started')
    runtime.emit({
      protocolVersion: PROTOCOL_VERSION,
      type: 'runtime.event',
      sessionId: first.sessionId,
      event: {
        type: 'session.failed',
        sessionId: first.sessionId,
        message: '429 rate limit exceeded'
      }
    })
    await vi.waitFor(() => {
      expect(store.state.accounts.find(({ id }) => id === 'account_primary_0001')).toMatchObject({
        activeSessions: 0,
        lastFailureKind: 'rate-limit',
        cooldownUntil: '2026-07-29T00:01:00.000Z'
      })
    })

    await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'second request',
      modelId: 'model-gpt-5',
      approvalMode: 'show'
    })
    await vi.waitFor(() => {
      expect(runtime.requests.filter(({ type }) => type === 'session.start')).toHaveLength(2)
    })
    const second = runtime.requests.filter(
      (request): request is Extract<RuntimeRequest, { type: 'session.start' }> =>
        request.type === 'session.start'
    )[1]
    expect(second?.credential).toBe('secondary-key')
    expect(store.state.tasks[0]?.accountId).toBe('account_secondary_0001')
  })

  it('does not poison a provider account when the local project harness fails', async () => {
    const store = new MemoryStore()
    store.state.tasks = []
    store.state.accounts = [{
      id: 'account_local_failure_0001', providerId: 'provider-openai', name: 'Primary', authType: 'api-key',
      enabled: true, priority: 1, reserveRatio: 0.05, maxConcurrency: 1, activeSessions: 0,
      usage: { usedRatio: 0.1, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false },
      modelIds: ['model-gpt-5']
    }]
    store.secrets.set('account_local_failure_0001', 'primary-key')
    const runtime = new FakeRuntime()
    const projects = {
      withRoot: async (_projectId: string, operation: (root: string) => Promise<unknown>) => operation('/tmp/project')
    }
    const leases = new ProviderLeaseRouter({
      store,
      complete: async () => ({ text: '', inputTokens: 0, outputTokens: 0 }),
      randomId: () => 'localfailure00001'
    })
    const tasks = new TaskRuntime(
      store as unknown as LocalStore,
      projects as unknown as ProjectRegistry,
      runtime as unknown as RuntimeSupervisor,
      leases
    )

    await tasks.create({
      scope: 'project',
      projectId: 'project_recovery_0001',
      prompt: 'build in an empty project',
      modelId: 'model-gpt-5',
      approvalMode: 'show'
    })
    await vi.waitFor(() => expect(runtime.requests.some(({ type }) => type === 'session.start')).toBe(true))
    const started = runtime.requests.find(
      (request): request is Extract<RuntimeRequest, { type: 'session.start' }> => request.type === 'session.start'
    )
    if (!started) throw new Error('session was not started')
    runtime.emit({
      protocolVersion: PROTOCOL_VERSION,
      type: 'runtime.event',
      sessionId: started.sessionId,
      event: { type: 'session.failed', sessionId: started.sessionId, message: 'No bounded text documents are available in the project' }
    })

    await vi.waitFor(() => expect(store.state.tasks[0]?.status).toBe('failed'))
    expect(store.state.accounts[0]?.activeSessions).toBe(0)
    expect(store.state.accounts[0]?.lastError).toBeUndefined()
    expect(store.state.accounts[0]?.lastFailureKind).toBeUndefined()
  })
})
