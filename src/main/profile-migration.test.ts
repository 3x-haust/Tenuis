import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PROFILE_MIGRATION_MARKER,
  migrateLegacyProfile,
  resolveThreeXhaustDesktopProfilePaths,
  resolveThreeXhaustDesktopStartupProfile,
  type ThreeXhaustDesktopMigrationStorage,
} from './profile-migration'

const roots: string[] = []
const legacyStem = ['te', 'nuis'].join('')

const storage: ThreeXhaustDesktopMigrationStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(`canonical:${value}`),
  decryptString: (value) => {
    const text = value.toString()
    if (!text.startsWith('legacy:') && !text.startsWith('canonical:')) throw new Error('invalid ciphertext')
    return text.slice(text.indexOf(':') + 1)
  },
}

async function fixture(): Promise<{ appData: string; canonical: string; legacy: string }> {
  const appData = await mkdtemp(join(tmpdir(), '3xhaustdesktop-profile-migration-'))
  roots.push(appData)
  return {
    appData,
    canonical: join(appData, '3xhaustdesktop'),
    legacy: join(appData, legacyStem),
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function createDatabase(path: string): void {
  const database = new DatabaseSync(path)
  database.exec('CREATE TABLE durable_state (value TEXT NOT NULL); INSERT INTO durable_state VALUES (\'preserved\')')
  database.close()
}

function readDatabase(path: string): string {
  const database = new DatabaseSync(path, { readOnly: true })
  const row = database.prepare('SELECT value FROM durable_state').get() as { value: string }
  database.close()
  return row.value
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('persisted profile migration', () => {
  it('uses an isolated Electron bootstrap profile only while an unpublished source needs migration', async () => {
    const { appData, canonical, legacy } = await fixture()
    expect(resolveThreeXhaustDesktopProfilePaths(appData)).toMatchObject({
      canonicalDirectory: canonical,
      legacyDirectory: legacy,
      electronUserDataDirectory: canonical,
    })

    await mkdir(legacy)
    expect(resolveThreeXhaustDesktopProfilePaths(appData).electronUserDataDirectory).toBe(join(appData, '.3xhaustdesktop.migration-bootstrap'))

    await mkdir(canonical)
    expect(resolveThreeXhaustDesktopProfilePaths(appData).electronUserDataDirectory).toBe(canonical)
  })

  it('honors an explicit Electron user-data directory without reading or migrating the real profile', async () => {
    const { appData, legacy } = await fixture()
    const isolatedProfile = join(appData, 'isolated-e2e-profile')
    await mkdir(legacy)
    await writeFile(join(legacy, 'state.json'), '{"legacy":true}')

    expect(resolveThreeXhaustDesktopStartupProfile(appData, isolatedProfile)).toEqual({
      electronUserDataDirectory: isolatedProfile,
      migrateLegacyProfile: false,
    })
    expect(await readdir(legacy)).toEqual(['state.json'])
  })

  it('stages durable state, rewraps secrets, backs up SQLite, and requires one restart', async () => {
    const { canonical, legacy } = await fixture()
    await mkdir(join(legacy, 'runtime'), { recursive: true })
    await mkdir(join(legacy, 'Local Storage', 'leveldb'), { recursive: true })
    await writeFile(join(legacy, 'state.json'), JSON.stringify({
      providerLeases: [{ engineId: `engine-${legacyStem}pi`, integrationId: `integration-${legacyStem}pi` }],
      settings: { theme: 'dark' },
    }))
    await writeFile(join(legacy, 'secrets.json'), JSON.stringify([
      { accountId: 'account-1', encrypted: Buffer.from('legacy:top-secret').toString('base64') },
    ]))
    const recoveryState = { providerLeases: [{ engineId: `engine-${legacyStem}pi` }] }
    const recoverySecrets = [{ accountId: 'account-2', encrypted: Buffer.from('legacy:recovery-secret').toString('base64') }]
    await writeFile(join(legacy, 'state-secrets.recovery.json'), JSON.stringify({
      version: 1,
      transactionId: 'transaction-1',
      state: recoveryState,
      secrets: recoverySecrets,
      stateDigest: digest(recoveryState),
      secretsDigest: digest(recoverySecrets),
    }))
    await writeFile(join(legacy, 'projects.json'), '{"projects":[]}')
    await writeFile(join(legacy, 'Local Storage', 'leveldb', '000003.log'), 'durable browser state')
    await writeFile(join(legacy, 'Cache'), 'not durable').catch(async () => {
      await mkdir(join(legacy, 'Cache'))
      await writeFile(join(legacy, 'Cache', 'entry'), 'not durable')
    })
    createDatabase(join(legacy, 'runtime', `${legacyStem}-runtime.sqlite`))
    createDatabase(join(legacy, 'runtime', `${legacyStem}pi-state.sqlite`))

    const sourceBefore = await readFile(join(legacy, 'state.json'), 'utf8')
    const result = await migrateLegacyProfile({ canonicalDirectory: canonical, legacyDirectory: legacy, storage })

    expect(result).toMatchObject({ status: 'migrated', restartRequired: true })
    expect(JSON.parse(await readFile(join(canonical, 'state.json'), 'utf8'))).toMatchObject({
      providerLeases: [{ engineId: 'engine-3xhaustpi', integrationId: 'integration-3xhaustpi' }],
    })
    const secretRecords = JSON.parse(await readFile(join(canonical, 'secrets.json'), 'utf8')) as Array<{ encrypted: string }>
    expect(Buffer.from(secretRecords[0]!.encrypted, 'base64').toString()).toBe('canonical:top-secret')
    const recovery = JSON.parse(await readFile(join(canonical, 'state-secrets.recovery.json'), 'utf8')) as {
      state: unknown
      secrets: Array<{ encrypted: string }>
      stateDigest: string
      secretsDigest: string
    }
    expect(recovery.state).toEqual({ providerLeases: [{ engineId: 'engine-3xhaustpi' }] })
    expect(Buffer.from(recovery.secrets[0]!.encrypted, 'base64').toString()).toBe('canonical:recovery-secret')
    expect(recovery.stateDigest).toBe(digest(recovery.state))
    expect(recovery.secretsDigest).toBe(digest(recovery.secrets))
    expect(readDatabase(join(canonical, 'runtime', '3xhaustdesktop-runtime.sqlite'))).toBe('preserved')
    expect(readDatabase(join(canonical, 'runtime', '3xhaustpi-state.sqlite'))).toBe('preserved')
    expect(await readFile(join(canonical, 'Local Storage', 'leveldb', '000003.log'), 'utf8')).toBe('durable browser state')
    expect(await stat(join(canonical, 'Cache')).then(() => true, () => false)).toBe(false)
    expect(await readFile(join(legacy, 'state.json'), 'utf8')).toBe(sourceBefore)
    expect(JSON.parse(await readFile(join(canonical, PROFILE_MIGRATION_MARKER), 'utf8'))).toMatchObject({ restartRequired: true })

    await expect(migrateLegacyProfile({ canonicalDirectory: canonical, legacyDirectory: legacy, storage })).resolves.toMatchObject({
      status: 'restart-completed',
      restartRequired: false,
    })
    expect(JSON.parse(await readFile(join(canonical, PROFILE_MIGRATION_MARKER), 'utf8'))).toMatchObject({ restartRequired: false })
  })

  it('always keeps an established canonical profile and never reads over it', async () => {
    const { canonical, legacy } = await fixture()
    await mkdir(canonical, { recursive: true })
    await mkdir(legacy, { recursive: true })
    await writeFile(join(canonical, 'state.json'), '{"canonical":true}')
    await writeFile(join(legacy, 'state.json'), '{"canonical":false}')

    await expect(migrateLegacyProfile({ canonicalDirectory: canonical, legacyDirectory: legacy, storage })).resolves.toMatchObject({
      status: 'canonical-present',
      restartRequired: false,
    })
    expect(await readFile(join(canonical, 'state.json'), 'utf8')).toBe('{"canonical":true}')
  })

  it('rejects symlinks without publishing a partial canonical profile or touching the source', async () => {
    const { appData, canonical, legacy } = await fixture()
    const outside = join(appData, 'outside.json')
    await mkdir(legacy, { recursive: true })
    await writeFile(outside, 'outside')
    await symlink(outside, join(legacy, 'state.json'))

    await expect(migrateLegacyProfile({ canonicalDirectory: canonical, legacyDirectory: legacy, storage })).rejects.toThrow(/symbolic link/i)
    expect(await stat(canonical).then(() => true, () => false)).toBe(false)
    expect(await readFile(outside, 'utf8')).toBe('outside')
    expect((await readdir(appData)).some((name) => name.includes('.migration-stage-'))).toBe(false)
  })

  it('fails closed on corrupt SQLite and removes staging output', async () => {
    const { appData, canonical, legacy } = await fixture()
    await mkdir(join(legacy, 'runtime'), { recursive: true })
    await writeFile(join(legacy, 'runtime', `${legacyStem}-runtime.sqlite`), 'not sqlite')

    await expect(migrateLegacyProfile({ canonicalDirectory: canonical, legacyDirectory: legacy, storage })).rejects.toThrow(/SQLite/i)
    expect(await stat(canonical).then(() => true, () => false)).toBe(false)
    expect((await readdir(appData)).some((name) => name.includes('.migration-stage-'))).toBe(false)
  })

  it('preserves a recovery journal for retry when safe storage is unavailable', async () => {
    const { canonical, legacy } = await fixture()
    await mkdir(legacy, { recursive: true })
    const recoveryState = { settings: { theme: 'dark' } }
    const recoverySecrets = [{ accountId: 'account-1', encrypted: Buffer.from('legacy:recovery-secret').toString('base64') }]
    await writeFile(join(legacy, 'state-secrets.recovery.json'), JSON.stringify({
      version: 1,
      transactionId: 'transaction-safe-storage',
      state: recoveryState,
      secrets: recoverySecrets,
      stateDigest: digest(recoveryState),
      secretsDigest: digest(recoverySecrets),
    }))
    const unavailable: ThreeXhaustDesktopMigrationStorage = {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from('unavailable'),
      decryptString: () => {
        throw new Error('unavailable')
      },
    }

    await expect(
      migrateLegacyProfile({ canonicalDirectory: canonical, legacyDirectory: legacy, storage: unavailable })
    ).rejects.toThrow(/safe storage|encryption/i)
    expect(await stat(canonical).then(() => true, () => false)).toBe(false)
    expect(await stat(join(legacy, 'state-secrets.recovery.json')).then(() => true, () => false)).toBe(true)
  })
})
