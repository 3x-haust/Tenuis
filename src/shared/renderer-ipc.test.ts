import { describe, expect, it } from 'vitest'
import {
  GitChangesResultSchema,
  MENU_COMMAND_CHANNEL,
  parseRendererIpcResponse,
  RENDERER_IPC_CHANNEL,
  RENDERER_PUSH_CHANNEL,
  RendererIpcRequestSchema,
  RendererIpcResponseSchema,
  RendererPushSchema
} from './renderer-ipc'
import * as rendererIpcModule from './renderer-ipc'

const meta = {
  protocolVersion: 1,
  requestId: 'request-1',
  idempotencyKey: 'abcdefghijklmnop'
}
const projectId = 'project-1'
const taskId = 'task-1'
const accountId = 'account-1'

const gitSource = 'https://github.com/example/extension.git#v1'
const treeDigest = 'a'.repeat(64)
const computerTarget = {
  role: 'button',
  name: 'Run',
  observationDigest: 'b'.repeat(64)
} as const

const requests: unknown[] = [
  { ...meta, operation: 'browser.openExternal', url: 'https://example.com/path' },
  { ...meta, operation: 'browser.navigate', url: 'https://example.com/path' },
  { ...meta, operation: 'browser.back' },
  { ...meta, operation: 'browser.forward' },
  { ...meta, operation: 'browser.reload' },
  { ...meta, operation: 'browser.status' },
  { ...meta, operation: 'browser.observe' },
  { ...meta, operation: 'browser.observeAccessibility' },
  { ...meta, operation: 'browser.act', action: { action: 'click', target: computerTarget, button: 'left' } },
  { ...meta, operation: 'browser.capture' },
  { ...meta, operation: 'browser.setVisible', visible: true, bounds: { x: 10, y: 20, width: 300, height: 400 } },
  { ...meta, operation: 'desktop.listApplications' },
  { ...meta, operation: 'desktop.observe', target: { pid: 123 } },
  { ...meta, operation: 'desktop.act', target: { pid: 123 }, action: { action: 'click', target: computerTarget, button: 'left' } },
  { ...meta, operation: 'state.get' },
  { ...meta, operation: 'state.save', state: { settings: { theme: 'dark' } } },
  { ...meta, operation: 'ui.selection.set', intent: { kind: 'new-project-task', projectId } },
  { ...meta, operation: 'state.export' },
  { ...meta, operation: 'state.import' },
  { ...meta, operation: 'runtime.status' },
  { ...meta, operation: 'models.catalog' },
  { ...meta, operation: 'models.refresh' },
  { ...meta, operation: 'runtime.readEvents', sessionId: 'session-1', fromSeq: 1, limit: 256 },
  { ...meta, operation: 'benchmarks.latest', projectId },
  { ...meta, operation: 'benchmarks.executors', projectId },
  { ...meta, operation: 'accounts.save', input: { account: { name: 'Account' } } },
  { ...meta, operation: 'accounts.remove', accountId },
  { ...meta, operation: 'accounts.hasSecret', accountId },
  { ...meta, operation: 'workspace.open' },
  { ...meta, operation: 'workspace.tree', projectId },
  { ...meta, operation: 'workspace.read', projectId, relativePath: 'src/index.ts' },
  { ...meta, operation: 'workspace.search', projectId, query: 'renderer IPC' },
  { ...meta, operation: 'workspace.gitChanges', projectId },
  { ...meta, operation: 'workspace.diff', projectId, relativePath: 'src/index.ts' },
  { ...meta, operation: 'workspace.runCommand', projectId, command: 'npm test', timeoutMs: 30_000 },
  { ...meta, operation: 'routing.preview', request: { modelId: 'auto' } },
  { ...meta, operation: 'tasks.create', request: { scope: 'project', projectId, prompt: 'Add a test', modelId: 'auto', reasoningEffort: 'medium', approvalMode: 'show' } },
  { ...meta, operation: 'tasks.create', request: { scope: 'chat', prompt: 'Talk this through', modelId: 'auto', reasoningEffort: 'medium', approvalMode: 'show' } },
  { ...meta, operation: 'tasks.followUp', taskId, prompt: 'Continue', attachments: [] },
  { ...meta, operation: 'tasks.updateMetadata', taskId, metadata: { title: 'Renamed', pinned: true } },
  { ...meta, operation: 'tasks.editMessage', taskId, messageId: 'message-1', content: 'Continue with the revised request' },
  { ...meta, operation: 'tasks.revise', taskId, commentIds: ['comment-1'], modelId: 'model-1' },
  { ...meta, operation: 'tasks.approve', taskId },
  { ...meta, operation: 'tasks.reject', taskId },
  { ...meta, operation: 'tasks.cancel', taskId },
  { ...meta, operation: 'checkpoints.create', taskId, title: 'Before refactor', paths: ['src/index.ts'] },
  { ...meta, operation: 'checkpoints.restore', checkpointId: 'checkpoint-1', expectedFiles: [{ path: 'src/index.ts', content: 'before' }] },
  { ...meta, operation: 'patches.apply', patchId: 'patch-1' },
  { ...meta, operation: 'patches.reject', patchId: 'patch-1' },
  { ...meta, operation: 'patches.close', patchId: 'patch-1' },
  { ...meta, operation: 'reviews.save', comment: { taskId, filePath: 'src/index.ts', side: 'new', startLine: 1, endLine: 1, context: 'const value = 1', body: 'Looks good', status: 'open' } },
  { ...meta, operation: 'reviews.update', commentId: 'comment-1', status: 'addressed' },
  { ...meta, operation: 'extensions.testMcp', server: { id: 'server-1', name: 'Server', command: 'node', args: ['server.js'], enabled: true } },
  { ...meta, operation: 'extensions.skill.save', input: { name: 'Review', description: 'Review changes', instructions: 'Check focused behavior.', enabled: true } },
  { ...meta, operation: 'extensions.skill.remove', skillId: 'skill-1' },
  { ...meta, operation: 'extensions.memory.save', input: { scope: 'project', projectId, content: 'Run focused tests.' } },
  { ...meta, operation: 'extensions.memory.remove', memoryId: 'memory-1' },
  { ...meta, operation: 'extensions.mcp.save', input: { name: 'Server', command: 'node', args: ['server.js'], enabled: false } },
  { ...meta, operation: 'extensions.mcp.remove', serverId: 'server-1' },
  { ...meta, operation: 'extensions.git.list' },
  { ...meta, operation: 'extensions.git.install', source: gitSource },
  { ...meta, operation: 'extensions.git.checkUpdate', source: gitSource },
  { ...meta, operation: 'extensions.git.remove', treeDigest }
]

describe('renderer IPC protocol', () => {
  it('uses the canonical desktop channel namespace', () => {
    expect(RENDERER_IPC_CHANNEL).toBe('3xhaustdesktop:invoke')
    expect(RENDERER_PUSH_CHANNEL).toBe('3xhaustdesktop:push')
    expect(MENU_COMMAND_CHANNEL).toBe('3xhaustdesktop:menu-command')
  })

  it('accepts every supported operation variant', () => {
    expect(requests).toHaveLength(63)
    for (const request of requests) expect(RendererIpcRequestSchema.parse(request)).toEqual(request)
  })

  it('rejects unknown versions, operations, and extra fields', () => {
    expect(() => RendererIpcRequestSchema.parse({ ...meta, protocolVersion: 2, operation: 'state.get' })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'workspace.delete' })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'state.get', authority: 'process' })).toThrow()
  })

  it('rejects unsafe paths and malformed identifiers or URLs', () => {
    for (const relativePath of ['/etc/passwd', '../secret', 'src/../secret', 'C:/secret', 'src\\secret']) {
      expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'workspace.read', projectId, relativePath })).toThrow()
    }
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'workspace.tree', projectId: 'bad id' })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'browser.openExternal', url: 'file:///etc/passwd' })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'browser.navigate', url: 'file:///etc/passwd' })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'browser.openExternal', url: 'not a URL' })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'runtime.readEvents', sessionId: 'not a session', fromSeq: 0 })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'runtime.readEvents', sessionId: 'session-1', fromSeq: 0 })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, idempotencyKey: 'short', operation: 'state.get' })).toThrow()
  })

  it('bounds queries and broad legacy payloads', () => {
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'workspace.search', projectId, query: 'x'.repeat(1025) })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'state.save', state: 'x'.repeat(65_537) })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'state.save', state: Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`field${index}`, index])) })).toThrow()
  })
  it('strictly validates Git extension sources and digests', () => {
    for (const source of ['', 'x'.repeat(513), null, undefined, 1, { repositoryUrl: gitSource }]) {
      expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'extensions.git.install', source })).toThrow()
    }
    expect(RendererIpcRequestSchema.parse({ ...meta, operation: 'extensions.git.install', source: 'x'.repeat(512) })).toMatchObject({ source: 'x'.repeat(512) })
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'extensions.git.checkUpdate', source: gitSource, ref: 'main' })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'extensions.git.remove', treeDigest: 'a'.repeat(63) })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'extensions.git.remove', treeDigest: 'g'.repeat(64) })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({ ...meta, operation: 'extensions.git.remove', treeDigest, source: gitSource })).toThrow()
  })

  it('strictly bounds extension resource mutations', () => {
    expect(() => RendererIpcRequestSchema.parse({
      ...meta,
      operation: 'extensions.skill.save',
      input: { name: '', description: '', instructions: 'x', enabled: true }
    })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({
      ...meta,
      operation: 'extensions.memory.save',
      input: { scope: 'project', content: 'missing project' }
    })).toThrow()
    expect(() => RendererIpcRequestSchema.parse({
      ...meta,
      operation: 'extensions.mcp.save',
      input: { name: 'Server', command: 'node', args: Array.from({ length: 65 }, () => 'x'), enabled: false }
    })).toThrow()
  })

  it('requires strict, correlated response envelopes', () => {
    const request = RendererIpcRequestSchema.parse({ ...meta, operation: 'state.get' })
    const response = { ...meta, status: 'ok', result: { projects: [] } }
    expect(RendererIpcResponseSchema.parse(response)).toEqual(response)
    expect(parseRendererIpcResponse(request, response)).toEqual({ projects: [] })
    expect(() => parseRendererIpcResponse(request, { ...response, requestId: 'request-2' })).toThrow('does not match')
    expect(() => RendererIpcResponseSchema.parse({ ...response, extra: true })).toThrow()
  })
  it('distinguishes clean, changed, and non-repository Git results', () => {
    const change = { path: 'renamed-한글.ts', previousPath: 'old-한글.ts', status: 'renamed', additions: 0, deletions: 0 }
    expect(GitChangesResultSchema.parse({ status: 'clean', changes: [] })).toEqual({ status: 'clean', changes: [] })
    expect(GitChangesResultSchema.parse({ status: 'changes', changes: [change] })).toEqual({ status: 'changes', changes: [change] })
    expect(GitChangesResultSchema.parse({ status: 'not-repository', changes: [] })).toEqual({ status: 'not-repository', changes: [] })
    expect(() => GitChangesResultSchema.parse({ status: 'clean', changes: [change] })).toThrow()
    expect(() => GitChangesResultSchema.parse({ status: 'changes', changes: [] })).toThrow()
    expect(() => GitChangesResultSchema.parse({ status: 'not-repository', changes: [change] })).toThrow()
  })

  it('validates versioned state pushes', () => {
    const push = { protocolVersion: 1 as const, type: 'state.changed' as const, eventId: 'event1', emittedAt: '2026-01-01T00:00:00.000Z', state: { projects: [] } }
    expect(RendererPushSchema.parse(push)).toEqual(push)
    expect(() => RendererPushSchema.parse({ ...push, protocolVersion: 2 })).toThrow()
    expect(() => RendererPushSchema.parse({ ...push, state: () => undefined })).toThrow()
    expect(() => RendererPushSchema.parse({ ...push, authority: 'ipcRenderer' })).toThrow()
  })

  it('normalizes nested optional values before validating renderer payloads', () => {
    const normalize = (
      rendererIpcModule as unknown as {
        normalizeRendererPayload?: (value: unknown) => unknown
      }
    ).normalizeRendererPayload
    expect(normalize, 'renderer payload normalizer must exist').toBeTypeOf('function')
    if (!normalize) throw new Error('renderer payload normalizer must exist')

    const result = normalize({
      projects: [{
        id: 'project-1',
        defaultModelId: undefined,
        git: { isRepository: true, branch: undefined }
      }],
      optionalArray: ['kept', undefined]
    })

    expect(result).toEqual({
      projects: [{ id: 'project-1', git: { isRepository: true } }],
      optionalArray: ['kept', null]
    })
    expect(() => RendererIpcResponseSchema.parse({
      ...meta,
      status: 'ok',
      result
    })).not.toThrow()
  })

  it('rejects unsafe values while normalizing renderer payloads', () => {
    const normalize = (
      rendererIpcModule as unknown as {
        normalizeRendererPayload?: (value: unknown) => unknown
      }
    ).normalizeRendererPayload
    expect(normalize, 'renderer payload normalizer must exist').toBeTypeOf('function')
    if (!normalize) throw new Error('renderer payload normalizer must exist')

    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    for (const candidate of [
      { callback: () => undefined },
      { value: Number.POSITIVE_INFINITY },
      { value: 1n },
      cyclic
    ]) {
      expect(() => normalize(candidate)).toThrow(/payload/i)
    }
  })
})
