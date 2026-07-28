import { contextBridge, ipcRenderer } from 'electron'
import type { TenuisApi } from '../shared/types'

const api: TenuisApi = {
  state: {
    get: () => ipcRenderer.invoke('state:get'),
    save: (next) => ipcRenderer.invoke('state:save', next),
    export: () => ipcRenderer.invoke('state:export'),
    import: () => ipcRenderer.invoke('state:import')
  },
  accounts: {
    save: (input) => ipcRenderer.invoke('accounts:save', input),
    remove: (accountId) => ipcRenderer.invoke('accounts:remove', accountId),
    hasSecret: (accountId) => ipcRenderer.invoke('accounts:has-secret', accountId)
  },
  workspace: {
    open: () => ipcRenderer.invoke('workspace:open'),
    tree: (projectPath) => ipcRenderer.invoke('workspace:tree', projectPath),
    read: (projectPath, relativePath) =>
      ipcRenderer.invoke('workspace:read', projectPath, relativePath),
    write: (projectPath, relativePath, content) =>
      ipcRenderer.invoke('workspace:write', projectPath, relativePath, content),
    search: (projectPath, query) => ipcRenderer.invoke('workspace:search', projectPath, query),
    gitChanges: (projectPath) => ipcRenderer.invoke('workspace:git-changes', projectPath),
    diff: (projectPath, relativePath) =>
      ipcRenderer.invoke('workspace:diff', projectPath, relativePath),
    run: (projectPath, command) => ipcRenderer.invoke('workspace:run', projectPath, command)
  },
  routing: {
    preview: (request) => ipcRenderer.invoke('routing:preview', request)
  },
  tasks: {
    create: (request) => ipcRenderer.invoke('tasks:create', request),
    revise: (taskId, commentIds, modelId) =>
      ipcRenderer.invoke('tasks:revise', taskId, commentIds, modelId),
    approve: (taskId) => ipcRenderer.invoke('tasks:approve', taskId),
    cancel: (taskId) => ipcRenderer.invoke('tasks:cancel', taskId)
  },
  reviews: {
    save: (comment) => ipcRenderer.invoke('reviews:save', comment),
    update: (commentId, status) => ipcRenderer.invoke('reviews:update', commentId, status)
  }
}

contextBridge.exposeInMainWorld('tenuis', api)
