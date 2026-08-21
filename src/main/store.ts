import { app, safeStorage } from 'electron'
import { chmod, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DEFAULT_STATE } from '../shared/defaults'
import { normalizeExtensionResources } from '../shared/extension-policy'
import type { AppSettings, AppState, SelectionIntent } from '../shared/types'

interface SecretRecord {
  accountId: string
  encrypted: string
}
interface RecoveryJournal {
  version: 1
  transactionId: string
  state: AppState
  secrets: SecretRecord[]
  stateDigest: string
  secretsDigest: string
}

export type SecretChange =
  | { accountId: string; operation: 'set'; secret: string }
  | { accountId: string; operation: 'remove' }

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export interface AtomicFile {
  writeFile(content: string, encoding: BufferEncoding): Promise<void>
  sync(): Promise<void>
  close(): Promise<void>
}

export interface LocalStoreFileSystem {
  mkdir(path: string, options: { recursive: true, mode: number }): Promise<unknown>
  open(path: string, flags: string, mode?: number): Promise<AtomicFile>
  rename(oldPath: string, newPath: string): Promise<void>
  chmod(path: string, mode: number): Promise<void>
  unlink(path: string): Promise<void>
}

export interface LocalStoreOptions {
  directory?: string
  safeStorage?: SafeStorageAdapter
  fileSystem?: Partial<LocalStoreFileSystem>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function arrayOrDefault<T>(value: unknown, fallback: T[]): T[] {
  return Array.isArray(value) ? value as T[] : structuredClone(fallback)
}

function arrayWithMissingDefaults<T extends { id: string }>(value: unknown, fallback: T[]): T[] {
  const current = arrayOrDefault(value, fallback)
  const ids = new Set(current.map(({ id }) => id))
  return [...current, ...structuredClone(fallback.filter(({ id }) => !ids.has(id)))]
}

function validApprovalMode(value: unknown): value is AppState['settings']['planningMode'] {
  return value === 'direct' || value === 'show' || value === 'approve' || value === 'approve-write'
}
function validPermissionMode(value: unknown): value is AppState['settings']['permissions']['readFiles'] {
  return value === 'allow' || value === 'ask' || value === 'deny'
}

function migrateSelection(value: unknown, tasks: AppState['tasks'], projects: AppState['projects']): SelectionIntent {
  if (isRecord(value)) {
    if (value.kind === 'general-chat' && typeof value.threadId === 'string' && tasks.some((task) => task.id === value.threadId && task.scope === 'chat')) return { kind: 'general-chat', threadId: value.threadId }
    if (value.kind === 'project-task' && typeof value.projectId === 'string' && typeof value.taskId === 'string' && tasks.some((task) => task.id === value.taskId && task.projectId === value.projectId)) return { kind: 'project-task', projectId: value.projectId, taskId: value.taskId }
    if (value.kind === 'new-general-chat') return { kind: 'new-general-chat' }
    if (value.kind === 'new-project-task' && typeof value.projectId === 'string' && projects.some((project) => project.id === value.projectId)) return { kind: 'new-project-task', projectId: value.projectId }
  }
  return { kind: 'new-general-chat' }
}

function mergePermissions(value: Record<string, unknown>): AppState['settings']['permissions'] {
  const defaults = structuredClone(DEFAULT_STATE.settings.permissions)
  return {
    readFiles: validPermissionMode(value.readFiles) ? value.readFiles : defaults.readFiles,
    writeFiles: validPermissionMode(value.writeFiles) ? value.writeFiles : defaults.writeFiles,
    deleteFiles: validPermissionMode(value.deleteFiles) ? value.deleteFiles : defaults.deleteFiles,
    terminal: validPermissionMode(value.terminal) ? value.terminal : defaults.terminal,
    git: validPermissionMode(value.git) ? value.git : defaults.git,
    network: validPermissionMode(value.network) ? value.network : defaults.network,
    externalTools: validPermissionMode(value.externalTools) ? value.externalTools : defaults.externalTools,
    computerUse: validPermissionMode(value.computerUse) ? value.computerUse : defaults.computerUse,
    outsideProject: validPermissionMode(value.outsideProject) ? value.outsideProject : defaults.outsideProject
  }
}


function mergeState(value: unknown): AppState {
  if (!isRecord(value)) throw new Error('Stored state is not an object.')
  const defaults = structuredClone(DEFAULT_STATE)
  const settings = isRecord(value.settings) ? value.settings : {}
  const permissions = isRecord(settings.permissions) ? settings.permissions : {}
  const extensions = normalizeExtensionResources(value)

  const projects = arrayOrDefault(value.projects, defaults.projects)
  const tasks = arrayOrDefault<unknown>(value.tasks, defaults.tasks).filter(isRecord).map((task) => {
      const storedMetrics = isRecord(task.metrics) ? task.metrics : undefined
      return {
        ...task,
        scope: task.scope === 'chat' ? 'chat' : 'project',
        ...(task.scope === 'chat' ? { projectId: undefined } : {}),
        reasoningEffort: task.reasoningEffort === 'low' || task.reasoningEffort === 'high' ? task.reasoningEffort : 'medium',
        queuedPrompts: Array.isArray(task.queuedPrompts) ? task.queuedPrompts : [],
        processedRequestKeys: Array.isArray(task.processedRequestKeys)
          ? task.processedRequestKeys.filter((key): key is string => typeof key === 'string').slice(-512)
          : [],
        ...(storedMetrics ? { metrics: {
          providerCalls: typeof storedMetrics.providerCalls === 'number' ? storedMetrics.providerCalls : 0,
          providerCacheHitCalls: typeof storedMetrics.providerCacheHitCalls === 'number' ? storedMetrics.providerCacheHitCalls : 0,
          inputTokens: typeof storedMetrics.inputTokens === 'number' ? storedMetrics.inputTokens : 0,
          outputTokens: typeof storedMetrics.outputTokens === 'number' ? storedMetrics.outputTokens : 0,
          cacheReadTokens: typeof storedMetrics.cacheReadTokens === 'number' ? storedMetrics.cacheReadTokens : 0,
          modelLatencyMs: typeof storedMetrics.modelLatencyMs === 'number' ? storedMetrics.modelLatencyMs : 0,
          toolCalls: typeof storedMetrics.toolCalls === 'number' ? storedMetrics.toolCalls : 0,
          toolSuccesses: typeof storedMetrics.toolSuccesses === 'number' ? storedMetrics.toolSuccesses : 0,
          toolDurationMs: typeof storedMetrics.toolDurationMs === 'number' ? storedMetrics.toolDurationMs : 0
        } } : {}),
        approvalMode: validApprovalMode(task.approvalMode) ? task.approvalMode : 'show'
      }
    }) as AppState['tasks']
  return {
    ...defaults,
    selection: migrateSelection(value.selection, tasks, projects),
    providers: arrayWithMissingDefaults(value.providers, defaults.providers),
    accounts: arrayOrDefault(value.accounts, defaults.accounts),
    models: arrayWithMissingDefaults(value.models, defaults.models),
    pools: arrayOrDefault(value.pools, defaults.pools),
    projects,
    checkpoints: arrayOrDefault(value.checkpoints, defaults.checkpoints),
    reviewComments: arrayOrDefault(value.reviewComments, defaults.reviewComments),
    memories: extensions.memories,
    skills: extensions.skills,
    mcpServers: extensions.mcpServers,
    tasks,
    settings: {
      ...defaults.settings,
      ...settings,
      planningMode: validApprovalMode(settings.planningMode) ? settings.planningMode : defaults.settings.planningMode,
      interfaceFontSize: typeof settings.interfaceFontSize === 'number' && settings.interfaceFontSize >= 12 && settings.interfaceFontSize <= 18 ? settings.interfaceFontSize : defaults.settings.interfaceFontSize,
      editorFontSize: typeof settings.editorFontSize === 'number' && settings.editorFontSize >= 11 && settings.editorFontSize <= 22 ? settings.editorFontSize : defaults.settings.editorFontSize,
      shortcuts: {
        ...defaults.settings.shortcuts,
        ...(isRecord(settings.shortcuts) ? Object.fromEntries(Object.entries(settings.shortcuts).filter(([, shortcut]) => typeof shortcut === 'string')) : {})
      },
      permissions: mergePermissions(permissions)
    }
  }
}

function parseSecretRecords(value: unknown, storage: SafeStorageAdapter): SecretRecord[] {
  if (!Array.isArray(value)) throw new Error('Stored secrets are not an array.')
  return value.map((candidate) => {
    if (!isRecord(candidate) || typeof candidate.accountId !== 'string' || typeof candidate.encrypted !== 'string') {
      throw new Error('Stored secrets contain an invalid record.')
    }
    if (storage.isEncryptionAvailable()) {
      try {
        storage.decryptString(Buffer.from(candidate.encrypted, 'base64'))
      } catch {
        throw new Error('Stored secrets contain invalid ciphertext.')
      }
    }
    return { accountId: candidate.accountId, encrypted: candidate.encrypted }
  })
}
function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function parseRecoveryJournal(value: unknown, storage: SafeStorageAdapter): RecoveryJournal {
  if (!isRecord(value)
    || value.version !== 1
    || typeof value.transactionId !== 'string'
    || value.transactionId.length === 0
    || typeof value.stateDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.stateDigest)
    || typeof value.secretsDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.secretsDigest)
    || !isRecord(value.state)
    || !Array.isArray(value.secrets)) {
    throw new Error('Recovery journal has an invalid format.')
  }
  const state = mergeState(value.state)
  const secrets = parseSecretRecords(value.secrets, storage)
  if (digest(state) !== value.stateDigest || digest(secrets) !== value.secretsDigest) {
    throw new Error('Recovery journal digest verification failed.')
  }
  return {
    version: 1,
    transactionId: value.transactionId,
    state,
    secrets,
    stateDigest: value.stateDigest,
    secretsDigest: value.secretsDigest
  }
}

export class LocalStore {
  private state: AppState = structuredClone(DEFAULT_STATE)
  private secrets = new Map<string, string>()
  private listeners = new Set<(state: AppState) => void>()
  private readonly diagnostics: string[] = []
  private readonly directory: string
  private readonly statePath: string
  private readonly secretsPath: string
  private readonly journalPath: string
  private readonly storage: SafeStorageAdapter
  private readonly fileSystem: LocalStoreFileSystem
  private writes: Promise<void> = Promise.resolve()

  constructor(options: LocalStoreOptions = {}) {
    this.directory = options.directory ?? app.getPath('userData')
    this.statePath = join(this.directory, 'state.json')
    this.secretsPath = join(this.directory, 'secrets.json')
    this.journalPath = join(this.directory, 'state-secrets.recovery.json')
    this.storage = options.safeStorage ?? safeStorage
    this.fileSystem = {
      mkdir,
      open,
      rename,
      chmod,
      unlink,
      ...options.fileSystem
    }
  }

  getDiagnostics(): readonly string[] {
    return [...this.diagnostics]
  }

  async load(): Promise<void> {
    await this.serialize(async () => {
      await this.fileSystem.mkdir(this.directory, { recursive: true, mode: 0o700 })
      await this.recoverJournal()
      await this.loadState()
      await this.loadSecrets()
    })
  }

  get(): AppState {
    return structuredClone(this.state)
  }

  async set(next: AppState): Promise<AppState> {
    return this.serialize(async () => {
      await this.recoverJournal()
      return this.saveState(mergeState(next))
    })
  }

  async updateSettings(settings: AppSettings): Promise<AppState> {
    return this.mutate((state) => {
      state.settings = structuredClone(settings)
    })
  }

  subscribe(listener: (state: AppState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async mutate(updater: (state: AppState) => void): Promise<AppState> {
    return this.serialize(async () => {
      await this.recoverJournal()
      const next = this.get()
      updater(next)
      return this.saveState(mergeState(next))
    })
  }

  async setSecret(accountId: string, secret: string): Promise<void> {
    await this.transactStateAndSecrets(() => undefined, [{ accountId, operation: 'set', secret }])
  }

  getSecret(accountId: string): string | undefined {
    const encrypted = this.secrets.get(accountId)
    if (!encrypted || !this.storage.isEncryptionAvailable()) return undefined
    try {
      return this.storage.decryptString(Buffer.from(encrypted, 'base64'))
    } catch {
      this.diagnostics.push(`Secret ${accountId} could not be decrypted.`)
      return undefined
    }
  }

  hasSecret(accountId: string): boolean {
    return this.storage.isEncryptionAvailable() && this.secrets.has(accountId)
  }

  async removeSecret(accountId: string): Promise<void> {
    await this.transactStateAndSecrets(() => undefined, [{ accountId, operation: 'remove' }])
  }

  async transactStateAndSecrets(
    stateUpdater: (state: AppState) => void,
    secretChanges: readonly SecretChange[]
  ): Promise<AppState> {
    return this.serialize(async () => {
      await this.recoverJournal()

      const nextState = this.get()
      stateUpdater(nextState)
      const candidateState = mergeState(nextState)
      const candidateSecrets = this.applySecretChanges(secretChanges)
      const records = [...candidateSecrets].map(([accountId, encrypted]) => ({ accountId, encrypted }))
      const journal: RecoveryJournal = {
        version: 1,
        transactionId: randomUUID(),
        state: candidateState,
        secrets: records,
        stateDigest: digest(candidateState),
        secretsDigest: digest(records)
      }

      await this.persistJournal(journal)
      await this.persistState(candidateState)
      await this.persistSecrets(candidateSecrets)
      this.commit(candidateState, candidateSecrets)
      await this.removeJournal()
      return this.get()
    })
  }

  private async loadState(): Promise<void> {
    try {
      this.state = mergeState(JSON.parse(await readFile(this.statePath, 'utf8')))
      const hadActiveReservations = this.state.accounts.some((account) => account.activeSessions !== 0)
      for (const account of this.state.accounts) account.activeSessions = 0
      if (hadActiveReservations) await this.persistState(this.state)
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await this.persistState(this.state)
        return
      }
      if (await this.backupCorrupt(this.statePath, 'state', error)) await this.persistState(this.state)
    }
  }

  private async loadSecrets(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.secretsPath, 'utf8'))
      if (!this.storage.isEncryptionAvailable()) {
        this.diagnostics.push('Secrets were not loaded because safe storage is unavailable.')
        return
      }
      const records = parseSecretRecords(parsed, this.storage)
      this.secrets = new Map(records.map((record) => [record.accountId, record.encrypted]))
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await this.persistSecrets(this.secrets)
        return
      }
      const candidate = new Map<string, string>()
      if (await this.backupCorrupt(this.secretsPath, 'secrets', error)) {
        await this.persistSecrets(candidate)
        this.secrets = candidate
      }
    }
  }

  private async saveState(next: AppState): Promise<AppState> {
    const candidate = structuredClone(next)
    await this.persistState(candidate)
    this.commit(candidate, this.secrets)
    return this.get()
  }

  private commit(state: AppState, secrets: ReadonlyMap<string, string>): void {
    this.state = structuredClone(state)
    this.secrets = new Map(secrets)
    const saved = this.get()
    for (const listener of this.listeners) listener(saved)
  }

  private applySecretChanges(changes: readonly SecretChange[]): Map<string, string> {
    const next = new Map(this.secrets)
    for (const change of changes) {
      if (change.operation === 'remove') {
        next.delete(change.accountId)
        continue
      }
      if (!this.storage.isEncryptionAvailable()) {
        throw new Error('운영체제의 안전한 비밀정보 저장소를 사용할 수 없습니다.')
      }
      next.set(change.accountId, this.storage.encryptString(change.secret).toString('base64'))
    }
    return next
  }

  private async recoverJournal(): Promise<void> {
    let journal: RecoveryJournal
    try {
      journal = parseRecoveryJournal(JSON.parse(await readFile(this.journalPath, 'utf8')), this.storage)
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      const message = error instanceof Error ? error.message : 'Unknown error'
      this.diagnostics.push(`Recovery journal was preserved and could not be applied: ${message}`)
      throw new Error(`Recovery journal could not be applied: ${message}`)
    }

    const secrets = new Map(journal.secrets.map((record) => [record.accountId, record.encrypted]))
    try {
      await this.persistState(journal.state)
      await this.persistSecrets(secrets)
      this.commit(journal.state, secrets)
      await this.removeJournal()
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      this.diagnostics.push(`Recovery journal ${journal.transactionId} was preserved for retry: ${message}`)
      throw error
    }
  }

  private async removeJournal(): Promise<void> {
    try {
      await this.fileSystem.unlink(this.journalPath)
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  private serialize<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.writes.then(operation, operation)
    this.writes = result.then(() => undefined, () => undefined)
    return result
  }

  private async backupCorrupt(path: string, label: string, error: unknown): Promise<boolean> {
    const suffix = new Date().toISOString().replace(/[:.]/g, '-')
    const backupPath = `${path}.corrupt-${suffix}-${randomUUID()}`
    const message = error instanceof Error ? error.message : 'Unknown error'
    try {
      await this.fileSystem.rename(path, backupPath)
      this.diagnostics.push(`${label} storage was corrupt or unreadable and was preserved at ${backupPath}: ${message}`)
      return true
    } catch (backupError) {
      const detail = backupError instanceof Error ? backupError.message : 'Unknown error'
      this.diagnostics.push(`${label} storage could not be read and could not be preserved: ${message}; backup failed: ${detail}`)
      return false
    }
  }

  private async persistJournal(journal: RecoveryJournal): Promise<void> {
    await this.writeAtomic(this.journalPath, JSON.stringify(journal, null, 2))
  }
  private async persistState(state: AppState): Promise<void> {
    await this.writeAtomic(this.statePath, JSON.stringify(state, null, 2))
  }

  private async persistSecrets(secrets: ReadonlyMap<string, string>): Promise<void> {
    const records = [...secrets].map(([accountId, encrypted]) => ({ accountId, encrypted }))
    await this.writeAtomic(this.secretsPath, JSON.stringify(records, null, 2))
  }

  private async writeAtomic(path: string, content: string): Promise<void> {
    await this.fileSystem.mkdir(this.directory, { recursive: true, mode: 0o700 })
    const temporaryPath = `${path}.${randomUUID()}.tmp`
    try {
      const file = await this.fileSystem.open(temporaryPath, 'wx', 0o600)
      try {
        await file.writeFile(content, 'utf8')
        await file.sync()
      } finally {
        await file.close()
      }
      await this.fileSystem.chmod(temporaryPath, 0o600)
      await this.fileSystem.rename(temporaryPath, path)
    } catch (error) {
      await this.fileSystem.unlink(temporaryPath).catch(() => undefined)
      throw error
    }
  }
}
