import { contextBridge, ipcRenderer } from 'electron'
import {
  parseRendererIpcResponse,
  RENDERER_IPC_CHANNEL,
  RENDERER_PUSH_CHANNEL,
  RendererIpcRequestSchema,
  RendererPushSchema,
  type RendererIpcRequest
} from '../shared/renderer-ipc'
import type { AppState, GitExtensionCandidate, ThreeXhaustDesktopApi } from '../shared/types'

function opaqueId(prefix: string): string {
  return `${prefix}${crypto.randomUUID().replaceAll('-', '')}`
}

async function invoke<T = never>(operation: RendererIpcRequest['operation'], payload: Record<string, unknown> = {}): Promise<T> {
  const request = RendererIpcRequestSchema.parse({
    protocolVersion: 1,
    requestId: opaqueId('r'),
    idempotencyKey: opaqueId('k'),
    operation,
    ...payload
  })
  const response = await ipcRenderer.invoke(RENDERER_IPC_CHANNEL, request)
  return parseRendererIpcResponse(request, response) as T
}

const api: ThreeXhaustDesktopApi = {
  menu: {
    onCommand: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, command: Parameters<typeof listener>[0]) => listener(command)
      ipcRenderer.on('3xhaustdesktop:menu-command', handler)
      return () => ipcRenderer.removeListener('3xhaustdesktop:menu-command', handler)
    }
  },
  browser: {
    openExternal: (url) => invoke<void>('browser.openExternal', { url }),
    navigate: (url) => invoke('browser.navigate', { url }),
    back: () => invoke('browser.back'),
    forward: () => invoke('browser.forward'),
    reload: () => invoke('browser.reload'),
    status: () => invoke('browser.status'),
    observe: () => invoke('browser.observe'),
    observeAccessibility: () => invoke('browser.observeAccessibility'),
    act: (action) => invoke('browser.act', { action }),
    capture: () => invoke('browser.capture'),
    setVisible: (visible, bounds) =>
      invoke('browser.setVisible', { visible, ...(bounds === undefined ? {} : { bounds }) })
  },
  desktop: {
    listApplications: () => invoke('desktop.listApplications'),
    observe: (target) => invoke('desktop.observe', { target }),
    act: (target, action) => invoke('desktop.act', { target, action })
  },
  state: {
    get: () => invoke('state.get'),
    save: (state) => invoke('state.save', { state }),
    export: () => invoke('state.export'),
    import: () => invoke('state.import'),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
        const push = RendererPushSchema.parse(input)
        listener(push.state as AppState)
      }
      ipcRenderer.on(RENDERER_PUSH_CHANNEL, handler)
      return () => ipcRenderer.removeListener(RENDERER_PUSH_CHANNEL, handler)
    }
  },
  selection: {
    set: (intent) => invoke('ui.selection.set', { intent })
  },
  runtime: {
    status: () => invoke('runtime.status'),
    readEvents: (sessionId, fromSeq, limit) => invoke('runtime.readEvents', { sessionId, fromSeq, ...(limit === undefined ? {} : { limit }) })
  },
  models: {
    catalog: () => invoke('models.catalog'),
    refresh: () => invoke('models.refresh')
  },
  benchmarks: {
    latest: (projectId) => invoke('benchmarks.latest', { projectId }),
    executors: (projectId) => invoke('benchmarks.executors', { projectId })
  },
  accounts: {
    save: (input) => invoke('accounts.save', { input }),
    loginOAuth: (input) => invoke('accounts.loginOAuth', { input }),
    remove: (accountId) => invoke('accounts.remove', { accountId }),
    hasSecret: (accountId) => invoke('accounts.hasSecret', { accountId })
  },
  workspace: {
    open: () => invoke('workspace.open'),
    tree: (projectId) => invoke('workspace.tree', { projectId }),
    read: (projectId, relativePath) => invoke('workspace.read', { projectId, relativePath }),
    saveEditorBuffer: (projectId, relativePath, content, expectedContent) => invoke('workspace.saveEditorBuffer', { projectId, relativePath, content, expectedContent }),
    search: (projectId, query) => invoke('workspace.search', { projectId, query }),
    gitChanges: (projectId) => invoke('workspace.gitChanges', { projectId }),
    diff: (projectId, relativePath) => invoke('workspace.diff', { projectId, relativePath }),
    runCommand: (projectId, command, timeoutMs) => invoke('workspace.runCommand', { projectId, command, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
  },
  routing: {
    preview: (request) => invoke('routing.preview', { request })
  },
  tasks: {
    create: (request) => invoke('tasks.create', { request }),
    followUp: (taskId, prompt, attachments, configuration) => invoke('tasks.followUp', { taskId, prompt, ...(attachments === undefined ? {} : { attachments }), ...(configuration === undefined ? {} : { configuration }) }),
    updateMetadata: (taskId, metadata) => invoke('tasks.updateMetadata', { taskId, metadata }),
    editMessage: (taskId, messageId, content) => invoke('tasks.editMessage', { taskId, messageId, content }),
    revise: (taskId, commentIds, modelId) => invoke('tasks.revise', { taskId, commentIds, ...(modelId === undefined ? {} : { modelId }) }),
    approve: (taskId) => invoke('tasks.approve', { taskId }),
    reject: (taskId) => invoke('tasks.reject', { taskId }),
    cancel: (taskId) => invoke('tasks.cancel', { taskId })
  },
  checkpoints: {
    create: (taskId, title, paths) => invoke('checkpoints.create', { taskId, ...(title === undefined ? {} : { title }), ...(paths === undefined ? {} : { paths }) }),
    restore: (checkpointId, expectedFiles) => invoke('checkpoints.restore', { checkpointId, ...(expectedFiles === undefined ? {} : { expectedFiles }) })
  },
  patches: {
    apply: (patchId) => invoke('patches.apply', { patchId }),
    reject: (patchId) => invoke('patches.reject', { patchId }),
    close: (patchId) => invoke('patches.close', { patchId })
  },
  reviews: {
    save: (comment) => invoke('reviews.save', { comment }),
    update: (commentId, status) => invoke('reviews.update', { commentId, status })
  },
  extensions: {
    testMcp: (server) => invoke('extensions.testMcp', { server }),
    saveSkill: (input) => invoke('extensions.skill.save', { input }),
    removeSkill: (skillId) => invoke('extensions.skill.remove', { skillId }),
    saveMemory: (input) => invoke('extensions.memory.save', { input }),
    removeMemory: (memoryId) => invoke('extensions.memory.remove', { memoryId }),
    saveMcp: (input) => invoke('extensions.mcp.save', { input }),
    removeMcp: (serverId) => invoke('extensions.mcp.remove', { serverId }),
    git: {
      list: () => invoke<readonly GitExtensionCandidate[]>('extensions.git.list'),
      install: (source) => invoke<GitExtensionCandidate>('extensions.git.install', { source }),
      checkUpdate: (source) => invoke<GitExtensionCandidate>('extensions.git.checkUpdate', { source }),
      remove: (treeDigest) => invoke<null>('extensions.git.remove', { treeDigest }).then(() => undefined)
    }
  }
}

contextBridge.exposeInMainWorld('threeXhaustDesktop', Object.freeze(api))
