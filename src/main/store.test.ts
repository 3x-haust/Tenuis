import { chmod, mkdtemp, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildExecutionContext } from '../shared/harness'
import type { AppState } from '../shared/types'
import { LocalStore, type LocalStoreFileSystem, type SafeStorageAdapter } from './store'

const directories: string[] = []

const safeStorage: SafeStorageAdapter = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(`encrypted:${value}`),
  decryptString: (value) => {
    const decoded = value.toString()
    if (!decoded.startsWith('encrypted:')) throw new Error('invalid ciphertext')
    return decoded.slice('encrypted:'.length)
  }
}

function failingFileSystem(failures: { write: boolean; mode: boolean; rename: boolean }): Partial<LocalStoreFileSystem> {
  return {
    open: async (path, flags, mode) => {
      const file = mode === undefined ? await open(path, flags) : await open(path, flags, mode)
      if (flags !== 'wx') return file
      return {
        writeFile: async (content, encoding) => {
          if (failures.write) throw new Error('injected write failure')
          await file.writeFile(content, encoding)
        },
        sync: () => file.sync(),
        close: () => file.close()
      }
    },
    chmod: async (path, mode) => {
      if (failures.mode) throw new Error('injected mode failure')
      await chmod(path, mode)
    },
    rename: async (oldPath, newPath) => {
      if (failures.rename) throw new Error('injected rename failure')
      await rename(oldPath, newPath)
    }
  }
}
function boundaryFailingFileSystem(boundary: 'journal' | 'state' | 'secrets' | 'cleanup'): Partial<LocalStoreFileSystem> {
  return {
    rename: async (oldPath, newPath) => {
      if ((boundary === 'journal' && newPath.endsWith('state-secrets.recovery.json'))
        || (boundary === 'state' && newPath.endsWith('state.json'))
        || (boundary === 'secrets' && newPath.endsWith('secrets.json'))) {
        throw new Error(`injected ${boundary} boundary failure`)
      }
      await rename(oldPath, newPath)
    },
    unlink: async (path) => {
      if (boundary === 'cleanup' && path.endsWith('state-secrets.recovery.json')) {
        throw new Error('injected cleanup boundary failure')
      }
      await unlink(path)
    }
  }
}

function account(id: string) {
  return {
    id,
    providerId: 'provider',
    name: id,
    authType: 'api-key' as const,
    secretId: id,
    enabled: true,
    priority: 0,
    reserveRatio: 0,
    maxConcurrency: 1,
    activeSessions: 0,
    usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false },
    modelIds: []
  }
}

async function fixture(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), '3xhaustdesktop-store-'))
  directories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

describe('LocalStore', () => {
  it('serializes concurrent mutations and persists their combined result', async () => {
    const directory = await fixture()
    const store = new LocalStore({ directory, safeStorage })
    await store.load()

    await Promise.all(Array.from({ length: 20 }, (_, index) => store.mutate((state) => {
      state.skills.push({ id: `skill-${index}`, name: `Skill ${index}`, description: '', instructions: '', enabled: true })
    })))

    expect(store.get().skills.map((skill) => skill.id)).toHaveLength(20)
    const reopened = new LocalStore({ directory, safeStorage })
    await reopened.load()
    expect(reopened.get().skills.map((skill) => skill.id)).toHaveLength(20)
  })

  it('patches settings without replacing newer task state', async () => {
    const directory = await fixture()
    const store = new LocalStore({ directory, safeStorage })
    await store.load()
    const staleSettings = store.get().settings
    await store.mutate((state) => {
      state.tasks.push({
        id: 'task-newer-state',
        scope: 'chat',
        title: 'Newer task',
        prompt: 'keep me',
        status: 'running',
        modelId: 'auto',
        pinnedRoute: false,
        spentUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        messages: [],
        queuedPrompts: [],
        events: [],
        changedFiles: [],
        createdAt: '2026-08-21T00:00:00.000Z',
        updatedAt: '2026-08-21T00:00:00.000Z',
        approvalMode: 'show',
      })
    })

    await store.updateSettings({ ...staleSettings, theme: 'light' })

    expect(store.get().settings.theme).toBe('light')
    expect(store.get().tasks.map(({ id }) => id)).toContain('task-newer-state')
  })

  it('backs up corrupt state JSON, records a diagnostic, and starts from safe defaults', async () => {
    const directory = await fixture()
    await writeFile(join(directory, 'state.json'), '{broken', { mode: 0o600 })
    const store = new LocalStore({ directory, safeStorage })

    await store.load()

    expect(store.get().settings.permissions.outsideProject).toBe('deny')
    expect(store.getDiagnostics()).toContainEqual(expect.stringContaining('state storage was corrupt or unreadable'))
    expect((await readdir(directory)).some((name) => name.startsWith('state.json.corrupt-'))).toBe(true)
  })

  it('writes encrypted secrets with restrictive mode through atomic replacement', async () => {
    const directory = await fixture()
    const store = new LocalStore({ directory, safeStorage })
    await store.load()
    await store.setSecret('account', 'first')
    const secretsPath = join(directory, 'secrets.json')
    const first = await stat(secretsPath)
    await store.setSecret('account', 'second')
    const second = await stat(secretsPath)

    expect(second.mode & 0o777).toBe(0o600)
    expect(second.ino).not.toBe(first.ino)
    expect(await readFile(secretsPath, 'utf8')).not.toContain('second')
    expect(store.getSecret('account')).toBe('second')
  })

  it('fails closed when encryption is unavailable', async () => {
    const directory = await fixture()
    const unavailable: SafeStorageAdapter = {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from('plaintext'),
      decryptString: () => 'plaintext'
    }
    const store = new LocalStore({ directory, safeStorage: unavailable })
    await store.load()

    await expect(store.setSecret('account', 'secret')).rejects.toThrow('안전한 비밀정보 저장소')
    expect(store.hasSecret('account')).toBe(false)
    expect(store.getSecret('account')).toBeUndefined()
  })

  it('persists scoped extension grants and drops malformed ambient resources', async () => {
    const directory = await fixture()
    const store = new LocalStore({ directory, safeStorage })
    await store.load()
    const candidate = store.get() as unknown as Record<string, unknown>
    candidate.skills = [
      { id: 'skill-valid', name: 'Review', description: 'Focused', instructions: 'Check changed code.', enabled: true },
      { id: 'skill-invalid', name: '', description: '', instructions: 42, enabled: true }
    ]
    candidate.memories = [
      { id: 'memory-global', scope: 'global', content: 'Use npm.', createdAt: '2026-07-29T00:00:00.000Z' },
      { id: 'memory-project', scope: 'project', projectId: 'project-1', content: 'Run unit tests.', createdAt: '2026-07-29T00:00:00.000Z' },
      { id: 'memory-other', scope: 'project', projectId: 'project-2', content: 'Private other project.', createdAt: '2026-07-29T00:00:00.000Z' },
      { id: 'memory-invalid', scope: 'project', content: 'Unscoped project memory.', createdAt: 'not-a-date' }
    ]
    candidate.mcpServers = [
      { id: 'mcp-valid', name: 'Repository index', command: 'node', args: ['server.js'], enabled: true },
      { id: 'mcp-invalid', name: 'Broken', command: null, args: 'server.js', enabled: true }
    ]
    ;(candidate.settings as AppState['settings']).permissions.computerUse = 'allow'
    ;(candidate.settings as AppState['settings']).permissions.externalTools = 'ask'

    await store.set(candidate as unknown as AppState)
    const reopened = new LocalStore({ directory, safeStorage })
    await reopened.load()
    const persisted = reopened.get()

    expect(persisted.skills.map(({ id }) => id)).toEqual(['skill-valid'])
    expect(persisted.memories.map(({ id }) => id)).toEqual([
      'memory-global',
      'memory-project',
      'memory-other'
    ])
    expect(persisted.mcpServers.map(({ id }) => id)).toEqual(['mcp-valid'])
    expect(persisted.settings.permissions.computerUse).toBe('allow')
    const approvalContext = buildExecutionContext(persisted, 'project-1', 'snapshot')
    expect(approvalContext).toContain('Check changed code.')
    expect(approvalContext).toContain('Use npm.')
    expect(approvalContext).toContain('Run unit tests.')
    expect(approvalContext).not.toContain('Private other project.')
    expect(approvalContext).not.toContain('Repository index')

    persisted.settings.permissions.externalTools = 'allow'
    expect(buildExecutionContext(persisted, 'project-1', 'snapshot')).toContain('Repository index')
  })

  it('keeps state in memory aligned with disk after injected persistence failures', async () => {
    const directory = await fixture()
    const initial = new LocalStore({ directory, safeStorage })
    await initial.load()

    const writeFailures = { write: true, mode: false, rename: false }
    const writeStore = new LocalStore({ directory, safeStorage, fileSystem: failingFileSystem(writeFailures) })
    await writeStore.load()
    await expect(writeStore.mutate((state) => {
      state.skills.push({ id: 'rejected-write', name: '', description: '', instructions: '', enabled: true })
    })).rejects.toThrow('injected write failure')
    expect(writeStore.get().skills).toEqual([])
    expect(JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')).skills).toEqual([])
    expect((await readdir(directory)).some((name) => name.endsWith('.tmp'))).toBe(false)

    writeFailures.write = false
    await writeStore.mutate((state) => {
      state.skills.push({ id: 'accepted-write', name: '', description: '', instructions: '', enabled: true })
    })

    const modeFailures = { write: false, mode: true, rename: false }
    const modeStore = new LocalStore({ directory, safeStorage, fileSystem: failingFileSystem(modeFailures) })
    await modeStore.load()
    await expect(modeStore.mutate((state) => {
      state.skills.push({ id: 'rejected-mode', name: '', description: '', instructions: '', enabled: true })
    })).rejects.toThrow('injected mode failure')
    expect(modeStore.get().skills.map((skill) => skill.id)).toEqual(['accepted-write'])
    expect(JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')).skills.map((skill: { id: string }) => skill.id))
      .toEqual(['accepted-write'])
    expect((await readdir(directory)).some((name) => name.endsWith('.tmp'))).toBe(false)

    modeFailures.mode = false
    await modeStore.mutate((state) => {
      state.skills.push({ id: 'accepted-mode', name: '', description: '', instructions: '', enabled: true })
    })

    const renameFailures = { write: false, mode: false, rename: true }
    const renameStore = new LocalStore({ directory, safeStorage, fileSystem: failingFileSystem(renameFailures) })
    await renameStore.load()
    await expect(renameStore.mutate((state) => {
      state.skills.push({ id: 'rejected-rename', name: '', description: '', instructions: '', enabled: true })
    })).rejects.toThrow('injected rename failure')
    expect(renameStore.get().skills.map((skill) => skill.id)).toEqual(['accepted-write', 'accepted-mode'])
    expect(JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')).skills.map((skill: { id: string }) => skill.id))
      .toEqual(['accepted-write', 'accepted-mode'])
    expect((await readdir(directory)).some((name) => name.endsWith('.tmp'))).toBe(false)

    renameFailures.rename = false
    await renameStore.mutate((state) => {
      state.skills.push({ id: 'accepted-rename', name: '', description: '', instructions: '', enabled: true })
    })
    expect(JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')).skills.map((skill: { id: string }) => skill.id))
      .toEqual(['accepted-write', 'accepted-mode', 'accepted-rename'])
  })

  it('keeps secrets in memory aligned with disk after injected encryption, write, and rename failures', async () => {
    const directory = await fixture()
    const initial = new LocalStore({ directory, safeStorage })
    await initial.load()
    await initial.setSecret('account', 'initial')

    let encryptionFails = true
    const failingEncryption: SafeStorageAdapter = {
      ...safeStorage,
      encryptString: (value) => {
        if (encryptionFails) throw new Error('injected encryption failure')
        return safeStorage.encryptString(value)
      }
    }
    const encryptionStore = new LocalStore({ directory, safeStorage: failingEncryption })
    await encryptionStore.load()
    await expect(encryptionStore.setSecret('rejected-encryption', 'rejected-encryption')).rejects.toThrow('injected encryption failure')
    expect(encryptionStore.getSecret('account')).toBe('initial')

    encryptionFails = false
    await encryptionStore.setSecret('accepted-encryption', 'accepted-encryption')
    const afterEncryption = new LocalStore({ directory, safeStorage })
    await afterEncryption.load()
    expect(afterEncryption.getSecret('accepted-encryption')).toBe('accepted-encryption')
    expect(afterEncryption.getSecret('rejected-encryption')).toBeUndefined()

    const writeFailures = { write: true, mode: false, rename: false }
    const writeStore = new LocalStore({ directory, safeStorage, fileSystem: failingFileSystem(writeFailures) })
    await writeStore.load()
    await expect(writeStore.setSecret('rejected-write', 'rejected-write')).rejects.toThrow('injected write failure')
    expect(writeStore.getSecret('rejected-write')).toBeUndefined()
    const afterWriteFailure = new LocalStore({ directory, safeStorage })
    await afterWriteFailure.load()
    expect(afterWriteFailure.getSecret('accepted-encryption')).toBe('accepted-encryption')
    expect(afterWriteFailure.getSecret('rejected-write')).toBeUndefined()

    writeFailures.write = false
    await writeStore.setSecret('accepted-write', 'accepted-write')

    const modeFailures = { write: false, mode: true, rename: false }
    const modeStore = new LocalStore({ directory, safeStorage, fileSystem: failingFileSystem(modeFailures) })
    await modeStore.load()
    await expect(modeStore.setSecret('rejected-mode', 'rejected-mode')).rejects.toThrow('injected mode failure')
    expect(modeStore.getSecret('rejected-mode')).toBeUndefined()
    const afterModeFailure = new LocalStore({ directory, safeStorage })
    await afterModeFailure.load()
    expect(afterModeFailure.getSecret('accepted-write')).toBe('accepted-write')
    expect(afterModeFailure.getSecret('rejected-mode')).toBeUndefined()

    modeFailures.mode = false
    await modeStore.setSecret('accepted-mode', 'accepted-mode')

    const renameFailures = { write: false, mode: false, rename: true }
    const renameStore = new LocalStore({ directory, safeStorage, fileSystem: failingFileSystem(renameFailures) })
    await renameStore.load()
    await expect(renameStore.setSecret('rejected-rename', 'rejected-rename')).rejects.toThrow('injected rename failure')
    expect(renameStore.getSecret('rejected-rename')).toBeUndefined()
    const afterRenameFailure = new LocalStore({ directory, safeStorage })
    await afterRenameFailure.load()
    expect(afterRenameFailure.getSecret('accepted-write')).toBe('accepted-write')
    expect(afterRenameFailure.getSecret('accepted-mode')).toBe('accepted-mode')
    expect(afterRenameFailure.getSecret('rejected-rename')).toBeUndefined()

    renameFailures.rename = false
    await renameStore.setSecret('accepted-rename', 'accepted-rename')
    const reopened = new LocalStore({ directory, safeStorage })
    await reopened.load()
    expect(reopened.getSecret('account')).toBe('initial')
    expect(reopened.getSecret('accepted-encryption')).toBe('accepted-encryption')
    expect(reopened.getSecret('accepted-write')).toBe('accepted-write')
    expect(reopened.getSecret('accepted-mode')).toBe('accepted-mode')
    expect(reopened.getSecret('accepted-rename')).toBe('accepted-rename')
    expect(reopened.getSecret('rejected-encryption')).toBeUndefined()
    expect(reopened.getSecret('rejected-write')).toBeUndefined()
    expect(reopened.getSecret('rejected-mode')).toBeUndefined()
    expect(reopened.getSecret('rejected-rename')).toBeUndefined()
  })
  it.each(['journal', 'state', 'secrets', 'cleanup'] as const)(
    'recovers a credential-create transaction after a %s boundary failure',
    async (boundary) => {
      const directory = await fixture()
      const store = new LocalStore({ directory, safeStorage })
      await store.load()
      const failing = new LocalStore({ directory, safeStorage, fileSystem: boundaryFailingFileSystem(boundary) })

      await expect(failing.transactStateAndSecrets((state) => {
        state.accounts.push(account('created'))
      }, [{ accountId: 'created', operation: 'set', secret: 'create-secret' }])).rejects.toThrow()

      const journalPath = join(directory, 'state-secrets.recovery.json')
      if (boundary === 'journal') {
        expect((await readdir(directory)).some((name) => name === 'state-secrets.recovery.json')).toBe(false)
      } else {
        const journal = await readFile(journalPath, 'utf8')
        expect(journal).not.toContain('create-secret')
        expect(journal).toContain(Buffer.from('encrypted:create-secret').toString('base64'))
      }

      const reopened = new LocalStore({ directory, safeStorage })
      await reopened.load()
      if (boundary === 'journal') {
        expect(reopened.get().accounts.map((candidate) => candidate.id)).not.toContain('created')
        expect(reopened.getSecret('created')).toBeUndefined()
      } else {
        expect(reopened.get().accounts.map((candidate) => candidate.id)).toContain('created')
        expect(reopened.getSecret('created')).toBe('create-secret')
      }
      expect((await readdir(directory)).some((name) => name === 'state-secrets.recovery.json')).toBe(false)
      await reopened.setSecret('later-create', 'later-secret')
      expect(reopened.getSecret('later-create')).toBe('later-secret')
    }
  )

  it.each(['journal', 'state', 'secrets', 'cleanup'] as const)(
    'recovers a credential-remove transaction after a %s boundary failure',
    async (boundary) => {
      const directory = await fixture()
      const initial = new LocalStore({ directory, safeStorage })
      await initial.load()
      await initial.transactStateAndSecrets((state) => {
        state.accounts.push(account('removed'))
      }, [{ accountId: 'removed', operation: 'set', secret: 'remove-secret' }])

      const failing = new LocalStore({ directory, safeStorage, fileSystem: boundaryFailingFileSystem(boundary) })
      await failing.load()
      await expect(failing.transactStateAndSecrets((state) => {
        state.accounts = state.accounts.filter((candidate) => candidate.id !== 'removed')
      }, [{ accountId: 'removed', operation: 'remove' }])).rejects.toThrow()

      const reopened = new LocalStore({ directory, safeStorage })
      await reopened.load()
      if (boundary === 'journal') {
        expect(reopened.get().accounts.map((candidate) => candidate.id)).toContain('removed')
        expect(reopened.getSecret('removed')).toBe('remove-secret')
      } else {
        expect(reopened.get().accounts.map((candidate) => candidate.id)).not.toContain('removed')
        expect(reopened.getSecret('removed')).toBeUndefined()
      }
      expect((await readdir(directory)).some((name) => name === 'state-secrets.recovery.json')).toBe(false)
      await reopened.setSecret('later-remove', 'later-secret')
      expect(reopened.getSecret('later-remove')).toBe('later-secret')
    }
  )
})
