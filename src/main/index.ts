import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, session, shell } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  Account,
  AccountInput,
  AppState,
  McpServer,
  McpServerInput,
  MemoryInput,
  PermissionMode,
  Project,
  ProviderCatalogSnapshot,
  ReviewComment,
  ReviewStatus,
  SkillInput,
  Task,
  TaskRequest
} from '../shared/types'
import { PROTOCOL_VERSION, ProjectIdSchema, ProjectRelativePathSchema, RendererFrameSchema } from '../shared/protocol'
import { selectRoute } from '../shared/router'
import {
  MENU_COMMAND_CHANNEL,
  normalizeRendererPayload,
  RENDERER_IPC_CHANNEL,
  RENDERER_PUSH_CHANNEL,
  RendererIpcRequestSchema,
  RendererIpcResponseSchema,
  RendererPushSchema,
  type RendererIpcRequest,
  type RendererIpcResponse
} from '../shared/renderer-ipc'
import { LocalStore } from './store'
import { ProjectRegistry, type ProjectSummary } from './project-registry'
import { RuntimeSupervisor } from './runtime-supervisor'
import { GitSourceManager, GitSourceManagerError, type Candidate } from './git-source-manager'
import { TaskRuntime } from './task-runtime'
import { AgentBrowser } from './agent-browser'
import { loadExecutorComparison, loadLatestRealBenchmark } from './benchmark-artifacts'
import { testMcpServer } from './mcp'
import { resolveMcpAccess } from '../shared/extension-policy'
import { callModel, ProviderLeaseRouter } from './providers'
import { ProviderCredentialBroker } from './provider-credential-broker'
import { DesktopAccessibilityHost } from '3xhaustpi/desktop-runtime'
import { loginProviderOAuth, readProviderCatalog } from '3xhaustpi/auth-runtime'
import { applyProviderCatalog, reconcileProviderConnections } from './model-catalog'
import { runProjectCommand } from './workspace'
import { migrateLegacyProfileFromAppData, resolveThreeXhaustDesktopStartupProfile } from './profile-migration'
import {
  isApprovalModeDowngrade,
  mostRestrictiveApprovalMode,
  requiresTrustedPatchApproval
} from './permission-policy'

const appDataDirectory = app.getPath('appData')
const startupProfile = resolveThreeXhaustDesktopStartupProfile(
  appDataDirectory,
  app.commandLine.getSwitchValue('user-data-dir'),
)
app.setName('3xhaustDesktop')
app.setPath('userData', startupProfile.electronUserDataDirectory)

let mainWindow: BrowserWindow | null = null
let quitting = false
let store: LocalStore
const isDev = Boolean(process.env.ELECTRON_RENDERER_URL)
let projects: ProjectRegistry
let runtime: RuntimeSupervisor
let gitSources: GitSourceManager
let taskRuntime: TaskRuntime
let agentBrowser: AgentBrowser | null = null
const desktopAccessibility = new DesktopAccessibilityHost()
let providerCatalog: ProviderCatalogSnapshot = { capturedAt: new Date(0).toISOString(), providers: [] }
type MenuCommand = 'open-project' | 'new-task' | 'settings' | 'toggle-sidebar' | 'toggle-inspector' | 'toggle-agent-code' | 'toggle-terminal'

function sendMenuCommand(command: MenuCommand): void {
  mainWindow?.webContents.send(MENU_COMMAND_CHANNEL, command)
}

function installApplicationMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ label: '3xhaustDesktop', submenu: [{ role: 'about' as const }, { type: 'separator' as const }, { id: '3xhaustdesktop-settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => sendMenuCommand('settings') }, { type: 'separator' as const }, { role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const }, { type: 'separator' as const }, { role: 'quit' as const }] }] : []),
    { label: 'File', submenu: [
      { id: '3xhaustdesktop-new-task', label: 'New Task', accelerator: 'CmdOrCtrl+N', click: () => sendMenuCommand('new-task') },
      { id: '3xhaustdesktop-open-project', label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => sendMenuCommand('open-project') },
      { type: 'separator' }, { role: 'close' }
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [
      { label: 'Toggle Workspace Sidebar', accelerator: 'CmdOrCtrl+B', click: () => sendMenuCommand('toggle-sidebar') },
      { label: 'Toggle Inspector', accelerator: 'CmdOrCtrl+Shift+B', click: () => sendMenuCommand('toggle-inspector') },
      { label: 'Switch Agent / Code', accelerator: 'CmdOrCtrl+Shift+A', click: () => sendMenuCommand('toggle-agent-code') },
      { label: 'Toggle Terminal', accelerator: 'CmdOrCtrl+`', click: () => sendMenuCommand('toggle-terminal') },
      { type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }
    ] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(process.platform === 'darwin' ? [{ type: 'separator' as const }, { role: 'front' as const }] : [{ role: 'close' as const }])] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function applyCurrentProviderCatalog(): Promise<void> {
  await store.mutate((draft) => {
    const connectedProviderIds = reconcileProviderConnections(draft, providerCatalog, (accountId) => store.hasSecret(accountId))
    applyProviderCatalog(draft, providerCatalog, connectedProviderIds)
  })
}

async function refreshProviderCatalog(): Promise<ProviderCatalogSnapshot> {
  const state = store.get()
  try {
    providerCatalog = await readProviderCatalog(state.providers.map(({ kind }) => kind))
  } catch (cause) {
    providerCatalog = {
      capturedAt: new Date().toISOString(),
      providers: state.providers.map((provider) => ({
        id: provider.kind,
        name: provider.name,
        baseUrl: provider.baseUrl,
        configured: false,
        authMethods: [],
        refreshError: cause instanceof Error ? cause.message : String(cause),
        models: []
      }))
    }
  }
  await applyCurrentProviderCatalog()
  return providerCatalog
}

function validateSender(event: Electron.IpcMainInvokeEvent): boolean {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) return false
  try {
    const actual = new URL(event.senderFrame.url)
    if (isDev && process.env.ELECTRON_RENDERER_URL) {
      return actual.origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
    }
    const expected = pathToFileURL(join(__dirname, '../renderer/index.html'))
    return actual.protocol === 'file:' && actual.pathname === expected.pathname
  } catch {
    return false
  }
}

function secureHandle(channel: string, handler: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!validateSender(event)) throw new Error('허용되지 않은 IPC 요청입니다.')
    return handler(...args)
  })
}

function createWindow(): void {
  const icon = nativeImage.createFromPath(join(__dirname, '../../resources/3xhaustdesktop.png'))
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 390,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#11110f',
    ...(icon.isEmpty() ? {} : { icon }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  })

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  agentBrowser = new AgentBrowser(mainWindow)
  mainWindow.on('close', (event) => {
    const unsafe = store.get().tasks.some((task) => task.status === 'running' || task.status === 'awaiting-approval')
    if (unsafe && !quitting) {
      const choice = dialog.showMessageBoxSync(mainWindow!, {
        type: 'warning',
        title: '3xhaustDesktop 닫기',
        message: '진행 중이거나 검토가 필요한 작업이 있습니다.',
        detail: '창을 닫으면 3xhaustDesktop이 종료됩니다.',
        buttons: ['취소', '3xhaustDesktop 종료'],
        defaultId: 0,
        cancelId: 0
      })
      if (choice === 0) { event.preventDefault(); return }
    }
    agentBrowser?.destroy()
  })
  mainWindow.on('closed', () => {
    agentBrowser = null
    mainWindow = null
  })

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function projectFromSummary(summary: ProjectSummary, existing?: Project): Project {
  return {
    id: summary.id,
    name: summary.name,
    trust: summary.trust,
    git: summary.git,
    openedAt: existing?.openedAt ?? new Date().toISOString(),
    defaultModelId: existing?.defaultModelId,
    defaultPoolId: existing?.defaultPoolId,
    rules: existing?.rules ?? '',
    excludedPaths: existing?.excludedPaths ?? [],
    validationCommands: existing?.validationCommands ?? [],
  }
}

function startupProjectPath(): string | undefined {
  const argument = process.argv.find((value) => value.startsWith('--project='))
  const path = argument?.slice('--project='.length).trim()
  return path || undefined
}

function stripProjectRoots(input: AppState): AppState {
  const clone = structuredClone(input)
  if (!Array.isArray(clone.projects)) throw new Error('프로젝트 상태가 유효하지 않습니다.')
  clone.projects = clone.projects.map((candidate) => {
    const { path: _discarded, ...project } = candidate as Project & { path?: unknown }
    return project
  })
  return clone
}

async function trustedMainApproval(title: string, detail: string): Promise<void> {
  if (!mainWindow) throw new Error('A trusted application window is required for approval.')
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title,
    message: title,
    detail,
    buttons: ['Cancel', 'Allow once'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  if (result.response !== 1) throw new Error(`${title} was not approved.`)
}

async function authorizePermission(
  permission: PermissionMode,
  title: string,
  detail: string
): Promise<void> {
  if (process.env.X3HAUSTDESKTOP_E2E_STATE_WRITE === '1') return
  if (permission === 'deny') throw new Error(`${title} is blocked by policy.`)
  if (permission === 'ask') await trustedMainApproval(title, detail)
}

async function authorizeApprovalModeDowngrade(
  current: Task['approvalMode'],
  requested: Task['approvalMode'],
  detail: string
): Promise<void> {
  if (process.env.X3HAUSTDESKTOP_E2E_STATE_WRITE === '1') return
  if (isApprovalModeDowngrade(current, requested)) {
    await trustedMainApproval('Use a less restrictive approval mode', detail)
  }
}

function requiresPrivateNetworkApproval(url: string): boolean {
  const hostname = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/gu, '')
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '::1') return true
  if (/^(?:127|10)\./u.test(hostname) || /^169\.254\./u.test(hostname) || /^192\.168\./u.test(hostname)) return true
  const match = /^172\.(\d{1,3})\./u.exec(hostname)
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true
  return /^(?:fc|fd|fe8|fe9|fea|feb)[0-9a-f:]*$/u.test(hostname)
}

async function authorizeNetwork(url: string): Promise<void> {
  const permission = store.get().settings.permissions.network
  await authorizePermission(permission, 'Network access', url)
  if (permission === 'allow' && requiresPrivateNetworkApproval(url)) {
    await trustedMainApproval('Private network access', url)
  }
}

async function authorizeProjectTask(request: TaskRequest): Promise<void> {
  if (request.scope !== 'project') {
    await authorizePermission(store.get().settings.permissions.network, 'Network access', request.prompt.slice(0, 512))
    return
  }
  const permissions = store.get().settings.permissions
  await authorizePermission(permissions.readFiles, 'Project file access', request.prompt.slice(0, 512))
  await authorizePermission(permissions.network, 'Network access', request.prompt.slice(0, 512))
}

async function authorizeStoredTask(task: Task, prompt: string): Promise<void> {
  const scope = task.scope ?? (task.projectId ? 'project' : 'chat')
  if (scope === 'project') {
    if (!task.projectId) throw new Error('Project task is missing its project.')
    await authorizeProjectTask({
      scope: 'project',
      projectId: task.projectId,
      prompt,
      modelId: task.modelId,
      reasoningEffort: task.reasoningEffort,
      approvalMode: task.approvalMode,
    })
    return
  }
  await authorizeProjectTask({
    scope: 'chat',
    prompt,
    modelId: task.modelId,
    reasoningEffort: task.reasoningEffort,
    approvalMode: task.approvalMode,
  })
}

async function authorizePatchApproval(task: Task): Promise<void> {
  const settings = store.get().settings
  const permission = settings.permissions.writeFiles
  const detail = task.changedFiles.length > 0
    ? task.changedFiles.join('\n')
    : `Apply the pending patch for ${task.title}`
  await authorizePermission(permission, 'Project file write', detail)
  const approvalMode = mostRestrictiveApprovalMode(task.approvalMode, settings.planningMode)
  if (permission === 'allow' && requiresTrustedPatchApproval(approvalMode, task.changedFiles)) {
    await trustedMainApproval('Approve code changes', detail)
  }
}

const rendererIpcCache = new Map<string, { fingerprint: string; response: RendererIpcResponse }>()
function candidateSummary(candidate: Candidate): Candidate {
  return {
    source: candidate.source,
    repositoryUrl: candidate.repositoryUrl,
    ...(candidate.requestedRef ? { requestedRef: candidate.requestedRef } : {}),
    commit: candidate.commit,
    treeDigest: candidate.treeDigest,
    manifestDigest: candidate.manifestDigest,
    ...(candidate.licenseDigest ? { licenseDigest: candidate.licenseDigest } : {}),
    installedAt: candidate.installedAt,
    status: 'candidate',
    enabled: false
  }
}

function gitSourceError(error: GitSourceManagerError): { code: 'invalid-request' | 'forbidden' | 'unavailable' | 'internal'; message: string; retryable: boolean } {
  switch (error.code) {
    case 'SOURCE_UNTRUSTED':
      return { code: 'forbidden', message: 'Only public GitHub sources are allowed.', retryable: false }
    case 'SOURCE_INVALID':
    case 'DIGEST_INVALID':
      return { code: 'invalid-request', message: 'The Git source request is invalid.', retryable: false }
    case 'TIMEOUT':
    case 'GIT_FAILED':
    case 'COMMAND_FAILED':
      return { code: 'unavailable', message: 'The Git source could not be retrieved.', retryable: true }
    default:
      return { code: 'internal', message: 'The Git source operation could not be completed.', retryable: false }
  }
}
async function runGitSourceOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof GitSourceManagerError) throw error
    throw new GitSourceManagerError('operation', 'INTERNAL', 'Git source operation failed.')
  }
}


function rendererError(error: unknown): { code: 'invalid-request' | 'unavailable' | 'forbidden' | 'internal'; message: string; retryable: boolean } {
  if (error instanceof GitSourceManagerError) return gitSourceError(error)
  return {
    code: error instanceof Error && /unavailable|disabled|configured/.test(error.message) ? 'unavailable' : 'invalid-request',
    message: error instanceof Error ? error.message : 'Renderer request failed.',
    retryable: false
  }
}

async function dispatchRendererRequest(request: RendererIpcRequest): Promise<unknown> {
  switch (request.operation) {
    case 'browser.openExternal':
      await authorizeNetwork(request.url)
      return shell.openExternal(request.url)
    case 'browser.navigate':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      await authorizeNetwork(request.url)
      return agentBrowser.navigate(request.url)
    case 'browser.back':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      await authorizePermission(store.get().settings.permissions.network, 'Browser navigation', 'Navigate backward')
      return agentBrowser.back()
    case 'browser.forward':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      await authorizePermission(store.get().settings.permissions.network, 'Browser navigation', 'Navigate forward')
      return agentBrowser.forward()
    case 'browser.reload':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      await authorizePermission(store.get().settings.permissions.network, 'Browser navigation', 'Reload the current page')
      return agentBrowser.reload()
    case 'browser.status':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      return agentBrowser.status()
    case 'browser.observe':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      return agentBrowser.observe()
    case 'browser.observeAccessibility':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      if (store.get().settings.permissions.computerUse === 'deny') {
        throw new Error('Computer Use is blocked by policy.')
      }
      return agentBrowser.observeAccessibility()
    case 'browser.act':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      if (store.get().settings.permissions.computerUse !== 'allow') {
        throw new Error('Computer Use actions require explicit allow permission.')
      }
      return agentBrowser.act(request.action)
    case 'browser.capture':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      return agentBrowser.capture()
    case 'browser.setVisible':
      if (!agentBrowser) throw new Error('Agent browser is unavailable.')
      return agentBrowser.setVisible(request.visible, request.bounds)
    case 'desktop.listApplications':
      if (store.get().settings.permissions.computerUse === 'deny') {
        throw new Error('Computer Use is blocked by policy.')
      }
      return desktopAccessibility.listApplications()
    case 'desktop.observe':
      if (store.get().settings.permissions.computerUse === 'deny') {
        throw new Error('Computer Use is blocked by policy.')
      }
      return desktopAccessibility.observe(request.target)
    case 'desktop.act':
      if (store.get().settings.permissions.computerUse !== 'allow') {
        throw new Error('Computer Use actions require explicit allow permission.')
      }
      return desktopAccessibility.act(request.target, request.action)
    case 'state.get':
      return stripProjectRoots(store.get())
    case 'state.save':
      {
        const candidate = stripProjectRoots(request.state as AppState)
        if (process.env.X3HAUSTDESKTOP_E2E_STATE_WRITE === '1') {
          await store.set(candidate)
        } else {
          const currentSettings = store.get().settings
          const currentPermissions = currentSettings.permissions
          const changedPermissions = Object.entries(candidate.settings.permissions)
            .filter(([key, value]) => currentPermissions[key as keyof typeof currentPermissions] !== value)
            .map(([key, value]) => `${key}: ${currentPermissions[key as keyof typeof currentPermissions]} → ${value}`)
          if (isApprovalModeDowngrade(currentSettings.planningMode, candidate.settings.planningMode)) {
            changedPermissions.push(
              `planningMode: ${currentSettings.planningMode} → ${candidate.settings.planningMode}`
            )
          }
          if (changedPermissions.length > 0) {
            await trustedMainApproval('Change security permissions', changedPermissions.join('\n'))
          }
          await store.updateSettings(candidate.settings)
        }
      }
      await applyCurrentProviderCatalog()
      return stripProjectRoots(store.get())
    case 'ui.selection.set':
      return store.mutate((state) => {
        const intent = request.intent
        if (intent.kind === 'general-chat' && !state.tasks.some((task) => task.id === intent.threadId && task.scope === 'chat' && !task.archived)) throw new Error('General chat is unavailable.')
        if (intent.kind === 'project-task' && !state.tasks.some((task) => task.id === intent.taskId && task.projectId === intent.projectId && !task.archived)) throw new Error('Project task is unavailable.')
        if (intent.kind === 'new-project-task' && !state.projects.some((project) => project.id === intent.projectId)) throw new Error('Project is unavailable.')
        state.selection = intent
      })
    case 'state.export': {
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: '3xhaustDesktop 설정 내보내기',
        defaultPath: '3xhaustdesktop-settings.json',
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return null
      await writeFile(result.filePath, JSON.stringify(stripProjectRoots(store.get()), null, 2), 'utf8')
      return result.filePath
    }
    case 'state.import': {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: '3xhaustDesktop 설정 가져오기',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      const path = result.filePaths[0]
      if (result.canceled || !path) return null
      const imported = JSON.parse(await readFile(path, 'utf8')) as AppState
      await store.set(await migrateLegacyProjects(imported))
      return stripProjectRoots(store.get())

    }
    case 'runtime.status':
      return runtime.getStatus()
    case 'models.catalog':
      return providerCatalog
    case 'models.refresh':
      return refreshProviderCatalog()
    case 'runtime.readEvents': {
      const result = await runtime.request({
        protocolVersion: PROTOCOL_VERSION,
        requestId: `request-${crypto.randomUUID()}`,
        type: 'event.frame',
        sessionId: request.sessionId,
        fromSeq: request.fromSeq,
        limit: request.limit ?? 256
      })
      return RendererFrameSchema.parse(result)
    }
    case 'benchmarks.latest':
      return loadLatestRealBenchmark(projects, request.projectId)
    case 'benchmarks.executors':
      return loadExecutorComparison(projects, request.projectId)
    case 'accounts.save': {
      const input = request.input as AccountInput
      const id = `account_${crypto.randomUUID()}`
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
      if (input.secret) account.secretId = `cred_${crypto.randomUUID()}`
      await store.transactStateAndSecrets(
        (state) => { state.accounts.push(account) },
        input.secret ? [{ accountId: id, operation: 'set', secret: input.secret }] : []
      )
      await refreshProviderCatalog()
      return stripProjectRoots(store.get())
    }
    case 'accounts.loginOAuth': {
      const input = request.input as AccountInput
      if (input.account.authType !== 'oauth') throw new Error('OAuth login requires an OAuth account.')
      const provider = store.get().providers.find(({ id }) => id === input.account.providerId)
      if (!provider) throw new Error('Provider is unavailable.')
      await loginProviderOAuth(provider.kind, (authEvent) => {
        if (authEvent.type === 'auth_url') {
          void shell.openExternal(authEvent.url)
        } else if (authEvent.type === 'device_code') {
          void shell.openExternal(authEvent.verificationUri)
          if (mainWindow) {
            void dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: `${provider.name} login`,
              message: `Enter code ${authEvent.userCode}`,
              detail: 'The sign-in page opened in your browser. This window closes automatically after authentication.',
              buttons: ['OK']
            })
          }
        }
      })
      const id = `account_${crypto.randomUUID()}`
      const account: Account = {
        ...input.account,
        id,
        authType: 'oauth',
        activeSessions: 0,
        usage: {
          usedRatio: null,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          estimated: true
        }
      }
      await store.transactStateAndSecrets(
        (state) => { state.accounts.push(account) },
        []
      )
      await refreshProviderCatalog()
      return stripProjectRoots(store.get())
    }
    case 'accounts.remove':
      await store.transactStateAndSecrets(
        (state) => {
          state.accounts = state.accounts.filter((account) => account.id !== request.accountId)
          for (const pool of state.pools) pool.accountIds = pool.accountIds.filter((id) => id !== request.accountId)
        },
        [{ accountId: request.accountId, operation: 'remove' }]
      )
      await refreshProviderCatalog()
      return stripProjectRoots(store.get())
    case 'accounts.hasSecret':
      return store.hasSecret(request.accountId)
    case 'workspace.open': {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: '프로젝트 열기',
        properties: ['openDirectory', 'createDirectory']
      })
      const path = result.filePaths[0]
      if (result.canceled || !path) return null
      const summary = await projects.register(path)
      const existing = store.get().projects.find((item) => item.id === summary.id)
      const project = projectFromSummary(summary, existing)
      if (!existing) {
        await store.mutate((state) => {
          state.projects.unshift(project)
        })
      }
      return { project, tree: await projects.tree(summary.id) }
    }
    case 'workspace.tree':
      await authorizePermission(store.get().settings.permissions.readFiles, 'Project file access', `List ${request.projectId}`)
      return projects.tree(request.projectId)
    case 'workspace.read':
      await authorizePermission(store.get().settings.permissions.readFiles, 'Project file access', request.relativePath)
      return projects.read(request.projectId, request.relativePath)
    case 'workspace.saveEditorBuffer':
      await authorizePermission(store.get().settings.permissions.writeFiles, 'Project file write', request.relativePath)
      return projects.write(request.projectId, request.relativePath, request.content, request.expectedContent)
    case 'workspace.search':
      await authorizePermission(store.get().settings.permissions.readFiles, 'Project file access', request.query)
      return projects.search(request.projectId, request.query.trim())
    case 'workspace.gitChanges':
      await authorizePermission(store.get().settings.permissions.git, 'Git access', `Inspect changes in ${request.projectId}`)
      return projects.git(request.projectId)
    case 'workspace.diff':
      await authorizePermission(store.get().settings.permissions.git, 'Git access', request.relativePath)
      return projects.diff(request.projectId, request.relativePath)
    case 'workspace.runCommand': {
      if (projects.get(request.projectId).trust !== 'trusted') {
        throw new Error('Terminal commands are blocked for untrusted projects.')
      }
      await authorizePermission(
        store.get().settings.permissions.terminal,
        'Run project command',
        `${request.command}\nTimeout: ${request.timeoutMs ?? 120_000} ms`
      )
      return projects.withRoot(request.projectId, (root) => runProjectCommand(root, request.command, request.timeoutMs))
    }
    case 'routing.preview':
      return selectRoute(store.get(), request.request)
    case 'tasks.create':
      {
        const taskRequest = request.request as TaskRequest
        await authorizeApprovalModeDowngrade(
          store.get().settings.planningMode,
          taskRequest.approvalMode,
          `Start this task with ${taskRequest.approvalMode} approval.`
        )
        await authorizeProjectTask(taskRequest)
        return taskRuntime.create(taskRequest, request.idempotencyKey)
      }
    case 'tasks.followUp':
      {
        const task = store.get().tasks.find((candidate) => candidate.id === request.taskId)
        if (!task) throw new Error('Task is unavailable.')
        const requestedApprovalMode = request.configuration?.approvalMode
        if (
          requestedApprovalMode &&
          (task.status === 'running' || task.status === 'awaiting-approval') &&
          requestedApprovalMode !== task.approvalMode
        ) {
          throw new Error('Approval mode cannot change while a task is active.')
        }
        if (requestedApprovalMode) {
          await authorizeApprovalModeDowngrade(
            mostRestrictiveApprovalMode(task.approvalMode, store.get().settings.planningMode),
            requestedApprovalMode,
            `Continue ${task.title} with ${requestedApprovalMode} approval.`
          )
        }
        const projectId = task.projectId
        if (task.scope !== 'chat' && !projectId) throw new Error('Project task scope is invalid.')
        if (task.scope === 'chat') {
          await authorizeProjectTask({
            scope: 'chat',
            prompt: request.prompt,
            modelId: request.configuration?.modelId ?? task.modelId,
            approvalMode: request.configuration?.approvalMode ?? task.approvalMode,
          })
        } else if (projectId) {
          await authorizeProjectTask({
            scope: 'project',
            projectId,
            prompt: request.prompt,
            modelId: request.configuration?.modelId ?? task.modelId,
            approvalMode: request.configuration?.approvalMode ?? task.approvalMode,
          })
        }
      }
      return taskRuntime.followUp(request.taskId, request.prompt, request.attachments, request.idempotencyKey, request.configuration)
    case 'tasks.updateMetadata':
      return store.mutate((state) => {
        const task = state.tasks.find((candidate) => candidate.id === request.taskId)
        if (!task) throw new Error('Task is unavailable.')
        Object.assign(task, request.metadata)
        task.updatedAt = new Date().toISOString()
        if (request.metadata.archived && state.selection.kind === 'general-chat' && state.selection.threadId === task.id) state.selection = { kind: 'new-general-chat' }
        if (request.metadata.archived && state.selection.kind === 'project-task' && state.selection.taskId === task.id) state.selection = task.projectId ? { kind: 'new-project-task', projectId: task.projectId } : { kind: 'new-general-chat' }
      })
    case 'tasks.editMessage':
      return taskRuntime.editMessage(request.taskId, request.messageId, request.content, request.idempotencyKey)
    case 'tasks.revise': {
      const task = store.get().tasks.find((candidate) => candidate.id === request.taskId)
      if (!task) throw new Error('Task is unavailable.')
      const prompt = store.get().reviewComments
        .filter((comment) => request.commentIds.includes(comment.id))
        .map((comment) => `${comment.filePath}:${comment.startLine}-${comment.endLine} ${comment.body}`)
      const revisionPrompt = prompt.length
        ? `다음 리뷰 의견을 반영해 수정해 주세요.\n${prompt.join('\n')}`
        : '제안한 변경을 다시 검토하고 더 나은 패치를 만들어 주세요.'
      await authorizeStoredTask(task, revisionPrompt)
      await taskRuntime.reject(request.taskId)
      return taskRuntime.followUp(
        request.taskId,
        revisionPrompt,
        [],
        request.idempotencyKey
      )
    }
    case 'tasks.approve':
      return taskRuntime.approve(request.taskId)
    case 'tasks.reject':
      return taskRuntime.reject(request.taskId)
    case 'tasks.cancel':
      return taskRuntime.cancel(request.taskId)
    case 'checkpoints.create': {
      await authorizePermission(store.get().settings.permissions.readFiles, 'Project file access', `Create checkpoint for ${request.taskId}`)
      const state = store.get()
      const task = state.tasks.find((candidate) => candidate.id === request.taskId)
      if (!task?.projectId || task.scope === 'chat') throw new Error('Checkpoints require a project task.')
      const paths = request.paths ?? (task.changedFiles.length ? task.changedFiles : [])
      const projectId = ProjectIdSchema.parse(task.projectId)
      const files = await Promise.all(paths.map(async (path) => ({ path, content: await projects.read(projectId, ProjectRelativePathSchema.parse(path)) })))
      const checkpoint = { id: `checkpoint_${crypto.randomUUID()}`, taskId: task.id, projectId: task.projectId, title: request.title ?? `Checkpoint ${state.checkpoints.filter((candidate) => candidate.taskId === task.id).length + 1}`, createdAt: new Date().toISOString(), files }
      await store.mutate((draft) => { draft.checkpoints.push(checkpoint) })
      return checkpoint
    }
    case 'checkpoints.restore': {
      await authorizePermission(store.get().settings.permissions.writeFiles, 'Project file write', `Restore checkpoint ${request.checkpointId}`)
      const state = store.get()
      const checkpoint = state.checkpoints.find((candidate) => candidate.id === request.checkpointId)
      if (!checkpoint) throw new Error('Checkpoint is unavailable.')
      const expected = new Map<string,string>(request.expectedFiles?.map((file) => [file.path, file.content] as [string,string]) ?? [])
      const projectId = ProjectIdSchema.parse(checkpoint.projectId)
      const originals = await Promise.all(checkpoint.files.map(async (file) => ({ path: file.path, content: await projects.read(projectId, ProjectRelativePathSchema.parse(file.path)) })))
      for (const current of originals) if (expected.has(current.path) && expected.get(current.path) !== current.content) throw new Error(`Checkpoint restore conflict: ${current.path}`)
      const written: string[] = []
      try {
        for (const file of checkpoint.files) {
          const current = originals.find((candidate) => candidate.path === file.path)!
          await projects.write(projectId, ProjectRelativePathSchema.parse(file.path), file.content, current.content)
          written.push(file.path)
        }
      } catch (cause) {
        for (const path of written.reverse()) {
          const original = originals.find((candidate) => candidate.path === path)!
          const relativePath = ProjectRelativePathSchema.parse(path)
          const current = await projects.read(projectId, relativePath)
          await projects.write(projectId, relativePath, original.content, current)
        }
        throw cause
      }
      return stripProjectRoots(store.get())
    }
    case 'patches.apply': return taskRuntime.applyPatch(request.patchId)
    case 'patches.reject': return taskRuntime.rejectPatch(request.patchId)
    case 'patches.close': return taskRuntime.closePatch(request.patchId)
    case 'reviews.save':
      return store.mutate((state) => {
        state.reviewComments.push({
          ...(request.comment as Omit<ReviewComment, 'id' | 'createdAt' | 'revision'>),
          id: `comment_${crypto.randomUUID()}`,
          createdAt: new Date().toISOString(),
          revision: `revision_${crypto.randomUUID()}`
        })
      })
    case 'reviews.update':
      return store.mutate((state) => {
        const comment = state.reviewComments.find((item) => item.id === request.commentId)
        if (comment) {
          comment.status = request.status as ReviewStatus
          if (comment.status === 'addressed') comment.addressedAt = new Date().toISOString()
        }
      })
    case 'extensions.git.list':
      return (await runGitSourceOperation(() => gitSources.list())).map(candidateSummary)
    case 'extensions.git.install':
      return candidateSummary(await runGitSourceOperation(() => gitSources.install(request.source)))
    case 'extensions.git.checkUpdate':
      return candidateSummary(await runGitSourceOperation(() => gitSources.checkUpdate(request.source)))
    case 'extensions.git.remove':
      await runGitSourceOperation(() => gitSources.remove(request.treeDigest))
      return null
    case 'extensions.testMcp': {
      const server = request.server as McpServer
      const access = resolveMcpAccess(server, store.get().settings.permissions.externalTools)
      if (access === 'disabled') throw new Error('Enable the MCP server before testing it.')
      if (access === 'blocked') throw new Error('External tool permission blocks MCP processes.')
      if (access === 'approval-required') {
        await trustedMainApproval(
          'Run MCP connection test',
          [server.command, ...server.args].join(' ')
        )
      }
      // This request is a one-shot, user-initiated connection test. It never exposes
      // the server schema or process handle to the renderer or model.
      return testMcpServer(server)
    }
    case 'extensions.skill.save': {
      const input = request.input as SkillInput
      return store.mutate((state) => {
        const id = input.id ?? `skill_${crypto.randomUUID().replaceAll('-', '')}`
        const skill = { ...input, id }
        const index = state.skills.findIndex((candidate) => candidate.id === id)
        if (index >= 0) state.skills[index] = skill
        else state.skills.push(skill)
      })
    }
    case 'extensions.skill.remove':
      return store.mutate((state) => {
        state.skills = state.skills.filter((skill) => skill.id !== request.skillId)
      })
    case 'extensions.memory.save': {
      const input = request.input as MemoryInput
      return store.mutate((state) => {
        state.memories.push({
          ...input,
          id: `memory_${crypto.randomUUID().replaceAll('-', '')}`,
          createdAt: new Date().toISOString()
        })
      })
    }
    case 'extensions.memory.remove':
      return store.mutate((state) => {
        state.memories = state.memories.filter((memory) => memory.id !== request.memoryId)
      })
    case 'extensions.mcp.save': {
      const input = request.input as McpServerInput
      return store.mutate((state) => {
        const id = input.id ?? `mcp_${crypto.randomUUID().replaceAll('-', '')}`
        const server = { ...input, id }
        const index = state.mcpServers.findIndex((candidate) => candidate.id === id)
        if (index >= 0) state.mcpServers[index] = server
        else state.mcpServers.push(server)
      })
    }
    case 'extensions.mcp.remove':
      return store.mutate((state) => {
        state.mcpServers = state.mcpServers.filter((server) => server.id !== request.serverId)
      })
    default:
      return assertNever(request)
  }
}

function registerIpc(): void {
  secureHandle(RENDERER_IPC_CHANNEL, async (input) => {
    const request = RendererIpcRequestSchema.parse(input)
    const fingerprint = JSON.stringify(request)
    const cached = rendererIpcCache.get(request.idempotencyKey)
    if (cached) {
      if (cached.fingerprint !== fingerprint) {
        return RendererIpcResponseSchema.parse({
          protocolVersion: PROTOCOL_VERSION,
          requestId: request.requestId,
          idempotencyKey: request.idempotencyKey,
          status: 'error',
          error: { code: 'conflict', message: 'Idempotency key was reused for another request.', retryable: false }
        })
      }
      return cached.response
    }

    let response: RendererIpcResponse
    try {
      const result = await dispatchRendererRequest(request)
      response = RendererIpcResponseSchema.parse({
        protocolVersion: PROTOCOL_VERSION,
        requestId: request.requestId,
        idempotencyKey: request.idempotencyKey,
        status: 'ok',
        result: normalizeRendererPayload(result)
      })
    } catch (error) {
      response = RendererIpcResponseSchema.parse({
        protocolVersion: PROTOCOL_VERSION,
        requestId: request.requestId,
        idempotencyKey: request.idempotencyKey,
        status: 'error',
        error: rendererError(error)
      })
    }
    rendererIpcCache.set(request.idempotencyKey, { fingerprint, response })
    if (rendererIpcCache.size > 2_048) rendererIpcCache.delete(rendererIpcCache.keys().next().value!)
    return response
  })
}

function assertNever(value: never): never {
  throw new Error(`Unsupported renderer operation: ${JSON.stringify(value)}`)
}

async function migrateLegacyProjects(input: AppState): Promise<AppState> {
  const state = structuredClone(input)
  if (!Array.isArray(state.projects) || !Array.isArray(state.tasks)) {
    throw new Error('프로젝트 상태가 유효하지 않습니다.')
  }

  const idMap = new Map<string, string>()
  const migrated: Project[] = []

  for (const candidate of state.projects as Array<Project & { path?: unknown }>) {
    if (typeof candidate.path === 'string') {
      try {
        const summary = await projects.register(candidate.path, { name: candidate.name, trust: 'trusted' })
        idMap.set(candidate.id, summary.id)
        migrated.push(projectFromSummary(summary, candidate))
      } catch {
        // Invalid or missing legacy roots cannot remain project authority.
      }
      continue
    }
    const parsedId = ProjectIdSchema.safeParse(candidate.id)
    if (!parsedId.success) continue
    try {
      const summary = projects.get(parsedId.data)
      idMap.set(candidate.id, summary.id)
      migrated.push(projectFromSummary(summary, candidate))
    } catch {
      if (projects.hasRegistration(parsedId.data)) {
        idMap.set(candidate.id, parsedId.data)
        migrated.push({ ...candidate, id: parsedId.data })
      }
    }
  }

  for (const summary of projects.list()) {
    if (!migrated.some((project) => project.id === summary.id)) migrated.push(projectFromSummary(summary))
  }

  const projectIds = new Set(migrated.map((project) => project.id))
  state.projects = migrated
  state.tasks = state.tasks
    .map((task) => task.scope === 'chat'
      ? { ...task, projectId: undefined }
      : { ...task, scope: 'project' as const, projectId: task.projectId ? idMap.get(task.projectId) ?? task.projectId : undefined })
    .filter((task) => task.scope === 'chat' || (task.projectId !== undefined && projectIds.has(task.projectId)))
  state.memories = state.memories
    .map((memory) => memory.projectId ? { ...memory, projectId: idMap.get(memory.projectId) ?? memory.projectId } : memory)
    .filter((memory) => memory.scope !== 'project' || (memory.projectId !== undefined && projectIds.has(memory.projectId)))
  return stripProjectRoots(state)
}


app.whenReady().then(async () => {
  if (startupProfile.migrateLegacyProfile) {
    const profileMigration = await migrateLegacyProfileFromAppData(appDataDirectory, safeStorage)
    if (profileMigration.restartRequired) {
      app.relaunch()
      app.exit(0)
      return
    }
  }
  app.setAboutPanelOptions({ applicationName: '3xhaustDesktop', applicationVersion: app.getVersion(), copyright: '3xhaustDesktop' })
  installApplicationMenu()
  if (process.platform === 'darwin') {
    const icon = nativeImage.createFromPath(join(__dirname, '../../resources/3xhaustdesktop.png'))
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false)
  )
  store = new LocalStore()
  await store.load()
  projects = await ProjectRegistry.open(join(app.getPath('userData'), 'projects.json'))
  const startupPath = startupProjectPath()
  if (startupPath) {
    const summary = await projects.register(startupPath, { trust: 'trusted' })
    if (!store.get().projects.some((project) => project.id === summary.id)) {
      await store.mutate((state) => {
        state.projects.unshift(projectFromSummary(summary))
        if (state.selection.kind === 'new-general-chat' && state.tasks.length === 0) state.selection = { kind: 'new-project-task', projectId: summary.id }
      })
    }
  }
  gitSources = new GitSourceManager({
    cacheRoot: join(app.getPath('userData'), 'extension-sources')
  })
  for (const diagnostic of projects.getStatus().diagnostics) console.error(`[ProjectRegistry] ${diagnostic}`)
  await store.set(await migrateLegacyProjects(store.get()))
  await refreshProviderCatalog()
  runtime = new RuntimeSupervisor({
    entryPath: join(__dirname, 'runtime.js'),
    dataDirectory: join(app.getPath('userData'), 'runtime'),
    lazy: true
  })
  const providerLeases = new ProviderLeaseRouter({
    store,
    complete: callModel,
    eligibleAccount: (account) =>
      account.authType === 'api-key' ||
      account.authType === 'oauth' ||
      account.authType === 'none'
  })
  taskRuntime = new TaskRuntime(
    store,
    projects,
    runtime,
    providerLeases,
    new ProviderCredentialBroker(),
    join(app.getPath('userData'), 'general-chat-runtime'),
    authorizeStoredTask,
    authorizePatchApproval
  )
  store.subscribe((state) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const push = RendererPushSchema.parse({
      protocolVersion: PROTOCOL_VERSION,
      type: 'state.changed',
      eventId: `state_${crypto.randomUUID().replaceAll('-', '')}`,
      emittedAt: new Date().toISOString(),
      state: normalizeRendererPayload(stripProjectRoots(state))
    })
    mainWindow.webContents.send(RENDERER_PUSH_CHANNEL, push)
  })
  registerIpc()
  createWindow()
  await taskRuntime.recover()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})

app.on('before-quit', () => {
  quitting = true
  agentBrowser?.destroy()
  void runtime?.stop()
})
