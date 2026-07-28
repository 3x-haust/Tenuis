import { app, BrowserWindow, dialog, ipcMain, session } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Account, AccountInput, AppState, ReviewComment, ReviewStatus } from '../shared/types'
import { selectRoute } from '../shared/router'
import { LocalStore } from './store'
import { TaskService } from './tasks'
import {
  buildTree,
  createProject,
  fileDiff,
  gitChanges,
  readProjectFile,
  runCommand,
  searchProject,
  writeProjectFile
} from './workspace'

let mainWindow: BrowserWindow | null = null
const store = new LocalStore()
const tasks = new TaskService(store)
const isDev = Boolean(process.env.ELECTRON_RENDERER_URL)

function validateSender(frame: Electron.WebFrameMain | null): boolean {
  if (!frame) return false
  try {
    const url = new URL(frame.url)
    return isDev ? url.hostname === 'localhost' : url.protocol === 'file:'
  } catch {
    return false
  }
}

function secureHandle(channel: string, handler: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!validateSender(event.senderFrame)) throw new Error('허용되지 않은 IPC 요청입니다.')
    return handler(...args)
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 700,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#11110f',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  secureHandle('state:get', () => store.get())
  secureHandle('state:save', (next) => store.set(next as AppState))
  secureHandle('state:export', async () => {
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: 'Tenuis 설정 내보내기',
      defaultPath: 'tenuis-settings.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, JSON.stringify(store.get(), null, 2), 'utf8')
    return result.filePath
  })
  secureHandle('state:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: 'Tenuis 설정 가져오기',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    const path = result.filePaths[0]
    if (result.canceled || !path) return null
    const next = JSON.parse(await readFile(path, 'utf8')) as AppState
    return store.set(next)
  })

  secureHandle('accounts:save', async (raw) => {
    const input = raw as AccountInput
    const id = crypto.randomUUID()
    const account: Account = {
      ...input.account,
      id,
      activeSessions: 0,
      usage: {
        usedRatio: null,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        estimated: true
      }
    }
    if (input.secret) {
      await store.setSecret(id, input.secret)
      account.secretId = id
    }
    return store.mutate((state) => {
      state.accounts.push(account)
    })
  })
  secureHandle('accounts:remove', async (raw) => {
    const accountId = raw as string
    await store.removeSecret(accountId)
    return store.mutate((state) => {
      state.accounts = state.accounts.filter((account) => account.id !== accountId)
      for (const pool of state.pools) {
        pool.accountIds = pool.accountIds.filter((id) => id !== accountId)
      }
    })
  })
  secureHandle('accounts:has-secret', (raw) => store.hasSecret(raw as string))

  secureHandle('workspace:open', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '프로젝트 열기',
      properties: ['openDirectory', 'createDirectory']
    })
    const path = result.filePaths[0]
    if (result.canceled || !path) return null
    let project = store.get().projects.find((item) => item.path === path)
    if (!project) {
      project = createProject(path)
      await store.mutate((state) => {
        state.projects.unshift(project!)
      })
    }
    return { project, tree: await buildTree(path) }
  })
  secureHandle('workspace:tree', (raw) => buildTree(raw as string))
  secureHandle('workspace:read', (root, path) => readProjectFile(root as string, path as string))
  secureHandle('workspace:write', (root, path, content) =>
    writeProjectFile(root as string, path as string, content as string)
  )
  secureHandle('workspace:search', (root, query) =>
    searchProject(root as string, query as string)
  )
  secureHandle('workspace:git-changes', (root) => gitChanges(root as string))
  secureHandle('workspace:diff', (root, path) => fileDiff(root as string, path as string))
  secureHandle('workspace:run', (root, command) =>
    runCommand(root as string, command as string)
  )

  secureHandle('routing:preview', (request) => selectRoute(store.get(), request as never))
  secureHandle('tasks:create', (request) => tasks.create(request as never))
  secureHandle('tasks:approve', (taskId) => tasks.approve(taskId as string))
  secureHandle('tasks:cancel', (taskId) =>
    store.mutate((state) => {
      const task = state.tasks.find((item) => item.id === taskId)
      if (task) {
        task.status = 'cancelled'
        task.updatedAt = new Date().toISOString()
      }
    })
  )
  secureHandle('tasks:revise', (taskId, commentIds, modelId) => {
    const comments = store
      .get()
      .reviewComments.filter((comment) => (commentIds as string[]).includes(comment.id))
    return tasks.revise(taskId as string, comments, modelId as string | undefined)
  })

  secureHandle('reviews:save', (raw) =>
    store.mutate((state) => {
      const input = raw as Omit<ReviewComment, 'id' | 'createdAt' | 'revision'>
      state.reviewComments.push({
        ...input,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        revision: crypto.randomUUID()
      })
    })
  )
  secureHandle('reviews:update', (rawId, rawStatus) =>
    store.mutate((state) => {
      const comment = state.reviewComments.find((item) => item.id === rawId)
      if (comment) {
        comment.status = rawStatus as ReviewStatus
        if (comment.status === 'addressed') comment.addressedAt = new Date().toISOString()
      }
    })
  )
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false)
  )
  await store.load()
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
