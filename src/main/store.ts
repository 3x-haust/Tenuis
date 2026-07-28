import { app, safeStorage } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_STATE } from '../shared/defaults'
import type { AppState } from '../shared/types'

interface SecretRecord {
  accountId: string
  encrypted: string
}

function mergeState(value: Partial<AppState>): AppState {
  return {
    ...structuredClone(DEFAULT_STATE),
    ...value,
    providers: value.providers ?? structuredClone(DEFAULT_STATE.providers),
    models: value.models ?? structuredClone(DEFAULT_STATE.models),
    settings: {
      ...structuredClone(DEFAULT_STATE.settings),
      ...(value.settings ?? {}),
      permissions: {
        ...structuredClone(DEFAULT_STATE.settings.permissions),
        ...(value.settings?.permissions ?? {})
      }
    }
  }
}

export class LocalStore {
  private state: AppState = structuredClone(DEFAULT_STATE)
  private secrets = new Map<string, string>()
  private readonly directory = app.getPath('userData')
  private readonly statePath = join(this.directory, 'state.json')
  private readonly secretsPath = join(this.directory, 'secrets.json')

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true })
    try {
      const raw = await readFile(this.statePath, 'utf8')
      this.state = mergeState(JSON.parse(raw) as Partial<AppState>)
    } catch {
      await this.persist()
    }

    try {
      const raw = await readFile(this.secretsPath, 'utf8')
      const records = JSON.parse(raw) as SecretRecord[]
      for (const record of records) this.secrets.set(record.accountId, record.encrypted)
    } catch {
      await this.persistSecrets()
    }
  }

  get(): AppState {
    return structuredClone(this.state)
  }

  async set(next: AppState): Promise<AppState> {
    this.state = mergeState(next)
    await this.persist()
    return this.get()
  }

  async mutate(updater: (state: AppState) => void): Promise<AppState> {
    const next = this.get()
    updater(next)
    return this.set(next)
  }

  async setSecret(accountId: string, secret: string): Promise<void> {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('운영체제의 안전한 비밀정보 저장소를 사용할 수 없습니다.')
    }
    this.secrets.set(accountId, safeStorage.encryptString(secret).toString('base64'))
    await this.persistSecrets()
  }

  getSecret(accountId: string): string | undefined {
    const encrypted = this.secrets.get(accountId)
    if (!encrypted || !safeStorage.isEncryptionAvailable()) return undefined
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  }

  hasSecret(accountId: string): boolean {
    return this.secrets.has(accountId)
  }

  async removeSecret(accountId: string): Promise<void> {
    this.secrets.delete(accountId)
    await this.persistSecrets()
  }

  private async persist(): Promise<void> {
    await writeFile(this.statePath, JSON.stringify(this.state, null, 2), 'utf8')
  }

  private async persistSecrets(): Promise<void> {
    const records = [...this.secrets].map(([accountId, encrypted]) => ({ accountId, encrypted }))
    await writeFile(this.secretsPath, JSON.stringify(records, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    })
  }
}
