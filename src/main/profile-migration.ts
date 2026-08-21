import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
} from 'node:fs/promises'
import { backup, DatabaseSync } from 'node:sqlite'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const LEGACY_PROFILE_STEM = 'tenuis'
const LEGACY_ENGINE_ID = 'engine-tenuispi'
const LEGACY_INTEGRATION_ID = 'integration-tenuispi'
const LEGACY_EVENT_DATABASE = 'tenuis-runtime.sqlite'
const LEGACY_SESSION_DATABASE = 'tenuispi-state.sqlite'
const CANONICAL_PROFILE_STEM = '3xhaustdesktop'
const CANONICAL_ENGINE_ID = 'engine-3xhaustpi'
const CANONICAL_INTEGRATION_ID = 'integration-3xhaustpi'
const CANONICAL_EVENT_DATABASE = '3xhaustdesktop-runtime.sqlite'
const CANONICAL_SESSION_DATABASE = '3xhaustpi-state.sqlite'
const MAX_JSON_BYTES = 32 * 1024 * 1024
const MAX_FILE_BYTES = 512 * 1024 * 1024
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
const MAX_FILES = 100_000

export const PROFILE_MIGRATION_MARKER = '.3xhaustdesktop-profile-migration.json'

const ROOT_FILES = new Set([
  'state.json',
  'secrets.json',
  'state-secrets.recovery.json',
  'projects.json',
  'Preferences',
  'Secure Preferences',
  'Cookies',
  'Trust Tokens',
])
const DURABLE_DIRECTORIES = new Set([
  'runtime',
  'general-chat-runtime',
  'extension-sources',
  'Local Storage',
  'IndexedDB',
  'Session Storage',
  'WebStorage',
  'databases',
  'Network',
])

export interface ThreeXhaustDesktopMigrationStorage {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export interface ThreeXhaustDesktopProfilePaths {
  readonly canonicalDirectory: string
  readonly legacyDirectory: string
  readonly electronUserDataDirectory: string
}

export interface ThreeXhaustDesktopStartupProfile {
  readonly electronUserDataDirectory: string
  readonly migrateLegacyProfile: boolean
}

export interface ThreeXhaustDesktopProfileMigrationOptions {
  canonicalDirectory: string
  legacyDirectory: string
  storage: ThreeXhaustDesktopMigrationStorage
  now?: () => Date
}

export type ThreeXhaustDesktopProfileMigrationResult =
  | { status: 'no-source' | 'canonical-present'; restartRequired: false }
  | { status: 'migrated'; restartRequired: true; copiedPaths: readonly string[]; secretsMigrated: boolean }
  | { status: 'restart-completed'; restartRequired: false }

type CopyBudget = { files: number; bytes: number }
type Marker = {
  schemaVersion: 1
  source: 'predecessor-profile'
  completedAt: string
  restartRequired: boolean
  secretsMigrated: boolean
  copiedPaths: string[]
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

async function metadata(path: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

function assertInside(root: string, path: string): void {
  const remainder = relative(root, path)
  if (remainder === '' || remainder.startsWith(`..${sep}`) || remainder === '..' || resolve(root, remainder) !== path) {
    throw new Error('Profile migration path escapes its permitted root.')
  }
}

function normalizeProviderLeaseIdentity(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeProviderLeaseIdentity)
  if (!value || typeof value !== 'object') return value
  const output: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'engineId' && child === LEGACY_ENGINE_ID) output[key] = CANONICAL_ENGINE_ID
    else if (key === 'integrationId' && child === LEGACY_INTEGRATION_ID) output[key] = CANONICAL_INTEGRATION_ID
    else output[key] = normalizeProviderLeaseIdentity(child)
  }
  return output
}

function parseJsonBuffer(buffer: Buffer, label: string): unknown {
  if (buffer.byteLength > MAX_JSON_BYTES) throw new Error(`${label} exceeds the migration size limit.`)
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    throw new Error(`${label} is not valid JSON.`)
  }
}

async function readBoundedFile(path: string, label: string): Promise<Buffer> {
  const info = await lstat(path)
  if (info.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link.`)
  if (!info.isFile()) throw new Error(`${label} must be a regular file.`)
  if (info.size > MAX_FILE_BYTES) throw new Error(`${label} exceeds the migration size limit.`)
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function writeRestricted(path: string, content: Buffer | string): Promise<void> {
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await chmod(path, 0o600)
}

async function writeAtomicRestricted(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeRestricted(temporary, content)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

function accountForFile(budget: CopyBudget, size: number): void {
  budget.files += 1
  budget.bytes += size
  if (budget.files > MAX_FILES || budget.bytes > MAX_TOTAL_BYTES) {
    throw new Error('Profile migration exceeds its bounded durable-state budget.')
  }
}

async function copyRegularFile(source: string, destination: string, budget: CopyBudget): Promise<void> {
  const info = await lstat(source)
  if (info.isSymbolicLink()) throw new Error(`Profile migration refuses symbolic link: ${source}`)
  if (!info.isFile()) throw new Error(`Profile migration refuses unsupported file type: ${source}`)
  if (info.size > MAX_FILE_BYTES) throw new Error(`Profile migration file exceeds size limit: ${source}`)
  accountForFile(budget, info.size)
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  const output = await open(destination, 'wx', 0o600)
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let position = 0
    while (position < info.size) {
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, info.size - position), position)
      if (bytesRead === 0) throw new Error(`Profile migration source changed while reading: ${source}`)
      await output.write(buffer, 0, bytesRead)
      position += bytesRead
    }
    const after = await input.stat()
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error(`Profile migration source changed while reading: ${source}`)
    await output.sync()
  } finally {
    await Promise.allSettled([input.close(), output.close()])
  }
  await chmod(destination, 0o600)
}

function sqliteCheck(database: DatabaseSync, label: string): void {
  try {
    const rows = database.prepare('PRAGMA quick_check').all() as Array<Record<string, unknown>>
    if (rows.length !== 1 || Object.values(rows[0] ?? {})[0] !== 'ok') throw new Error('integrity check failed')
  } catch (error) {
    throw new Error(`SQLite integrity check failed for ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function backupSqlite(source: string, destination: string, budget: CopyBudget): Promise<void> {
  const info = await lstat(source)
  if (info.isSymbolicLink()) throw new Error(`Profile migration refuses symbolic link: ${source}`)
  if (!info.isFile()) throw new Error(`SQLite source is not a regular file: ${source}`)
  if (info.size > MAX_TOTAL_BYTES) throw new Error(`SQLite source exceeds size limit: ${source}`)
  accountForFile(budget, info.size)
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const sourceDatabase = new DatabaseSync(source, { readOnly: true })
  try {
    sqliteCheck(sourceDatabase, source)
    await backup(sourceDatabase, destination)
  } catch (error) {
    await rm(destination, { force: true }).catch(() => undefined)
    if (error instanceof Error && /SQLite/i.test(error.message)) throw error
    throw new Error(`SQLite backup failed for ${source}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    sourceDatabase.close()
  }
  const destinationDatabase = new DatabaseSync(destination, { readOnly: true })
  try {
    sqliteCheck(destinationDatabase, destination)
  } finally {
    destinationDatabase.close()
  }
  await chmod(destination, 0o600)
}

function mappedFileName(name: string): string | undefined {
  if (name.endsWith('-wal') || name.endsWith('-shm') || name.endsWith('-journal')) return undefined
  if (name === LEGACY_EVENT_DATABASE) return CANONICAL_EVENT_DATABASE
  if (name === LEGACY_SESSION_DATABASE) return CANONICAL_SESSION_DATABASE
  return name
}

function isSqliteFile(name: string): boolean {
  return name === 'Cookies' || /\.(?:sqlite|sqlite3|db)$/iu.test(name)
}

async function copyDirectory(sourceRoot: string, destinationRoot: string, budget: CopyBudget, copied: string[], profileRoot: string): Promise<void> {
  const info = await lstat(sourceRoot)
  if (info.isSymbolicLink()) throw new Error(`Profile migration refuses symbolic link: ${sourceRoot}`)
  if (!info.isDirectory()) throw new Error(`Profile migration expected a directory: ${sourceRoot}`)
  await mkdir(destinationRoot, { recursive: true, mode: 0o700 })
  await chmod(destinationRoot, 0o700)
  for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
    const source = resolve(sourceRoot, entry.name)
    assertInside(sourceRoot, source)
    if (entry.isSymbolicLink()) throw new Error(`Profile migration refuses symbolic link: ${source}`)
    const destinationName = mappedFileName(entry.name)
    if (!destinationName) continue
    const destination = join(destinationRoot, destinationName)
    if (entry.isDirectory()) {
      await copyDirectory(source, destination, budget, copied, profileRoot)
    } else if (entry.isFile()) {
      if (isSqliteFile(entry.name)) await backupSqlite(source, destination, budget)
      else await copyRegularFile(source, destination, budget)
      copied.push(relative(profileRoot, destination).split(sep).join('/'))
    } else {
      throw new Error(`Profile migration refuses unsupported file type: ${source}`)
    }
  }
}

function secretRecords(value: unknown, storage: ThreeXhaustDesktopMigrationStorage): Array<{ accountId: string; encrypted: string }> {
  if (!Array.isArray(value)) throw new Error('Legacy secrets are not an array.')
  return value.map((record) => {
    if (!record || typeof record !== 'object' || typeof (record as { accountId?: unknown }).accountId !== 'string' || typeof (record as { encrypted?: unknown }).encrypted !== 'string') {
      throw new Error('Legacy secrets contain an invalid record.')
    }
    const accountId = (record as { accountId: string }).accountId
    const plaintext = storage.decryptString(Buffer.from((record as { encrypted: string }).encrypted, 'base64'))
    return { accountId, encrypted: storage.encryptString(plaintext).toString('base64') }
  })
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function migrateJsonFile(source: string, destination: string, kind: 'state' | 'secrets' | 'journal' | 'plain', storage: ThreeXhaustDesktopMigrationStorage, budget: CopyBudget): Promise<void> {
  const buffer = await readBoundedFile(source, `Legacy ${kind}`)
  accountForFile(budget, buffer.byteLength)
  const parsed = parseJsonBuffer(buffer, `Legacy ${kind}`)
  let migrated: unknown = parsed
  if (kind === 'state') migrated = normalizeProviderLeaseIdentity(parsed)
  if (kind === 'secrets') migrated = secretRecords(parsed, storage)
  if (kind === 'journal') {
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { secrets?: unknown }).secrets)) throw new Error('Legacy recovery journal has an invalid format.')
    const journal = parsed as Record<string, unknown>
    const sourceState = journal.state
    const sourceSecrets = journal.secrets
    if (journal.version !== 1 || typeof journal.transactionId !== 'string' || !sourceState || typeof sourceState !== 'object' || typeof journal.stateDigest !== 'string' || typeof journal.secretsDigest !== 'string') {
      throw new Error('Legacy recovery journal has an invalid format.')
    }
    if (journal.stateDigest !== digest(sourceState) || journal.secretsDigest !== digest(sourceSecrets)) {
      throw new Error('Legacy recovery journal digest verification failed.')
    }
    const state = normalizeProviderLeaseIdentity(sourceState)
    const secrets = secretRecords(sourceSecrets, storage)
    migrated = { ...journal, state, secrets, stateDigest: digest(state), secretsDigest: digest(secrets) }
  }
  await writeRestricted(destination, JSON.stringify(migrated, null, 2))
}

function parseMarker(value: unknown): Marker | undefined {
  if (!value || typeof value !== 'object') return undefined
  const marker = value as Partial<Marker>
  if (marker.schemaVersion !== 1 || marker.source !== 'predecessor-profile' || typeof marker.completedAt !== 'string' || typeof marker.restartRequired !== 'boolean' || typeof marker.secretsMigrated !== 'boolean' || !Array.isArray(marker.copiedPaths) || marker.copiedPaths.some((path) => typeof path !== 'string')) return undefined
  return marker as Marker
}

async function completeRestartMarker(canonicalDirectory: string): Promise<boolean> {
  const markerPath = join(canonicalDirectory, PROFILE_MIGRATION_MARKER)
  const markerInfo = await metadata(markerPath)
  if (!markerInfo) return false
  if (markerInfo.isSymbolicLink() || !markerInfo.isFile()) throw new Error('Profile migration marker is not a regular file.')
  const marker = parseMarker(parseJsonBuffer(await readBoundedFile(markerPath, 'Profile migration marker'), 'Profile migration marker'))
  if (!marker?.restartRequired) return false
  await writeAtomicRestricted(markerPath, JSON.stringify({ ...marker, restartRequired: false }, null, 2))
  return true
}

export function resolveThreeXhaustDesktopProfilePaths(appDataDirectory: string): ThreeXhaustDesktopProfilePaths {
  const appData = resolve(appDataDirectory)
  const canonicalDirectory = join(appData, CANONICAL_PROFILE_STEM)
  const legacyDirectory = join(appData, LEGACY_PROFILE_STEM)
  let migrationBootstrapRequired = false
  try {
    lstatSync(canonicalDirectory)
  } catch (error) {
    if (!isMissing(error)) throw error
    try {
      migrationBootstrapRequired = lstatSync(legacyDirectory).isDirectory()
    } catch (legacyError) {
      if (!isMissing(legacyError)) throw legacyError
    }
  }
  return {
    canonicalDirectory,
    legacyDirectory,
    electronUserDataDirectory: migrationBootstrapRequired
      ? join(appData, `.${CANONICAL_PROFILE_STEM}.migration-bootstrap`)
      : canonicalDirectory,
  }
}

export function resolveThreeXhaustDesktopStartupProfile(
  appDataDirectory: string,
  explicitUserDataDirectory: string,
): ThreeXhaustDesktopStartupProfile {
  const explicit = explicitUserDataDirectory.trim()
  if (explicit !== '') {
    return {
      electronUserDataDirectory: resolve(explicit),
      migrateLegacyProfile: false,
    }
  }
  return {
    electronUserDataDirectory: resolveThreeXhaustDesktopProfilePaths(appDataDirectory).electronUserDataDirectory,
    migrateLegacyProfile: true,
  }
}

export async function migrateLegacyProfileFromAppData(
  appDataDirectory: string,
  storage: ThreeXhaustDesktopMigrationStorage,
): Promise<ThreeXhaustDesktopProfileMigrationResult> {
  const paths = resolveThreeXhaustDesktopProfilePaths(appDataDirectory)
  const result = await migrateLegacyProfile({
    canonicalDirectory: paths.canonicalDirectory,
    legacyDirectory: paths.legacyDirectory,
    storage,
  })
  if (!result.restartRequired && paths.electronUserDataDirectory === paths.canonicalDirectory) {
    await rm(join(dirname(paths.canonicalDirectory), `.${CANONICAL_PROFILE_STEM}.migration-bootstrap`), { recursive: true, force: true }).catch(() => undefined)
  }
  return result
}

export async function migrateLegacyProfile(options: ThreeXhaustDesktopProfileMigrationOptions): Promise<ThreeXhaustDesktopProfileMigrationResult> {
  const canonicalDirectory = resolve(options.canonicalDirectory)
  const legacyDirectory = resolve(options.legacyDirectory)
  const parent = dirname(canonicalDirectory)
  if (basename(canonicalDirectory) !== CANONICAL_PROFILE_STEM || basename(legacyDirectory) !== LEGACY_PROFILE_STEM || dirname(legacyDirectory) !== parent) {
    throw new Error('Profile migration paths must be canonical appData children.')
  }

  const canonicalInfo = await metadata(canonicalDirectory)
  if (canonicalInfo) {
    if (canonicalInfo.isSymbolicLink() || !canonicalInfo.isDirectory()) throw new Error('Canonical profile must be a real directory.')
    if (await completeRestartMarker(canonicalDirectory)) return { status: 'restart-completed', restartRequired: false }
    return { status: 'canonical-present', restartRequired: false }
  }

  const legacyInfo = await metadata(legacyDirectory)
  if (!legacyInfo) return { status: 'no-source', restartRequired: false }
  if (legacyInfo.isSymbolicLink() || !legacyInfo.isDirectory()) throw new Error('Legacy profile must be a real directory, not a symbolic link.')

  await mkdir(parent, { recursive: true, mode: 0o700 })
  const stage = join(parent, `.${CANONICAL_PROFILE_STEM}.migration-stage-${randomUUID()}`)
  const copiedPaths: string[] = []
  const budget: CopyBudget = { files: 0, bytes: 0 }
  const secretsMigrated = options.storage.isEncryptionAvailable()
  if (!secretsMigrated) {
    const secretState = await Promise.all([
      metadata(join(legacyDirectory, 'secrets.json')),
      metadata(join(legacyDirectory, 'state-secrets.recovery.json')),
    ])
    if (secretState.some(Boolean)) {
      throw new Error('Profile migration requires safe storage before encrypted state can be preserved.')
    }
  }
  try {
    await mkdir(stage, { mode: 0o700 })
    for (const entry of await readdir(legacyDirectory, { withFileTypes: true })) {
      if (!ROOT_FILES.has(entry.name) && !DURABLE_DIRECTORIES.has(entry.name)) continue
      const source = resolve(legacyDirectory, entry.name)
      assertInside(legacyDirectory, source)
      if (entry.isSymbolicLink()) throw new Error(`Profile migration refuses symbolic link: ${source}`)
      const destination = join(stage, entry.name)
      if (entry.isDirectory()) {
        await copyDirectory(source, destination, budget, copiedPaths, stage)
        continue
      }
      if (!entry.isFile()) throw new Error(`Profile migration refuses unsupported file type: ${source}`)
      if ((entry.name === 'secrets.json' || entry.name === 'state-secrets.recovery.json') && !secretsMigrated) continue
      if (entry.name === 'state.json') await migrateJsonFile(source, destination, 'state', options.storage, budget)
      else if (entry.name === 'secrets.json') await migrateJsonFile(source, destination, 'secrets', options.storage, budget)
      else if (entry.name === 'state-secrets.recovery.json') await migrateJsonFile(source, destination, 'journal', options.storage, budget)
      else if (entry.name.endsWith('.json') || entry.name === 'Preferences' || entry.name === 'Secure Preferences') await migrateJsonFile(source, destination, 'plain', options.storage, budget)
      else if (isSqliteFile(entry.name)) await backupSqlite(source, destination, budget)
      else await copyRegularFile(source, destination, budget)
      copiedPaths.push(entry.name)
    }
    copiedPaths.sort()
    const marker: Marker = {
      schemaVersion: 1,
      source: 'predecessor-profile',
      completedAt: (options.now ?? (() => new Date()))().toISOString(),
      restartRequired: true,
      secretsMigrated,
      copiedPaths,
    }
    await writeRestricted(join(stage, PROFILE_MIGRATION_MARKER), JSON.stringify(marker, null, 2))
    if (await metadata(canonicalDirectory)) throw new Error('Canonical profile appeared during migration; staged data was not published.')
    await rename(stage, canonicalDirectory)
    return { status: 'migrated', restartRequired: true, copiedPaths, secretsMigrated }
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
