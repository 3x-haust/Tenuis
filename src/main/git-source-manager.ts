import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { EXTENSION_MANIFEST_NAME, readExtensionManifest } from './extension-manifest-migration'

const REGISTRY_VERSION = 1
const MAX_FILES = 2_000
const MAX_FILE_BYTES = 10 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TOTAL_FILE_BYTES = 50 * 1024 * 1024
const MAX_STAGING_BYTES = 128 * 1024 * 1024
const MAX_GIT_OUTPUT_BYTES = 1024 * 1024
const SAFE_EXECUTABLES = new Set<string>()

export interface GitSource {
  source: string
  repositoryUrl: string
  displaySource: string
  requestedRef?: string
}

export interface Candidate {
  source: string
  repositoryUrl: string
  requestedRef?: string
  commit: string
  treeDigest: string
  manifestDigest: string
  licenseDigest?: string
  installedAt: string
  status: 'candidate'
  enabled: false
}

interface Registry {
  version: typeof REGISTRY_VERSION
  candidates: Candidate[]
}

export interface ProcessResult { stdout: string; stderr: string; code: number }
export interface ProcessOptions { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs: number }
export type ProcessRunner = (command: string, args: readonly string[], options: ProcessOptions) => Promise<ProcessResult>
const registryLocks = new Map<string, Promise<void>>()

export interface GitSourceManagerOptions {
  cacheRoot: string
  run?: ProcessRunner
  timeoutMs?: number
  /** Explicit test-only transport override. Production inputs remain GitHub-only. */
  testTransport?: (source: GitSource) => string
}

export class GitSourceManagerError extends Error {
  constructor(readonly stage: string, readonly code: string, message: string) {
    super(message)
    this.name = 'GitSourceManagerError'
  }
}

function fail(stage: string, code: string, message: string): never { throw new GitSourceManagerError(stage, code, message) }

function validSegment(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/.test(value) && !value.includes('..') && !value.endsWith('.')
}

function validRef(ref: string): boolean {
  if (!ref || ref.length > 255 || ref.includes('%') || ref.startsWith('/') || ref.endsWith('/') || ref.startsWith('.') || ref.endsWith('.') || ref.includes('..') || ref.includes('@{') || /[\x00-\x20~^:?*\\[\\]/.test(ref)) return false
  return ref.split('/').every((part) => part.length > 0 && !part.endsWith('.lock'))
}

/** Parses only public GitHub HTTPS and git: shorthand sources. */
export function parseGitHubSource(input: string): GitSource {
  if (typeof input !== 'string' || input.trim() !== input || !input) fail('parse', 'SOURCE_INVALID', 'A public GitHub source is required.')
  let owner: string
  let repo: string
  let ref: string | undefined
  if (input.startsWith('https://')) {
    let url: URL
    try { url = new URL(input) } catch { return fail('parse', 'SOURCE_INVALID', 'Source URL is invalid.') }
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search) fail('parse', 'SOURCE_UNTRUSTED', 'Only public GitHub HTTPS sources are allowed.')
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length !== 2) fail('parse', 'SOURCE_INVALID', 'Source must name exactly an owner and repository.')
    owner = parts[0]!
    repo = parts[1]!
    if (repo.endsWith('.git')) repo = repo.slice(0, -4)
    ref = url.hash ? url.hash.slice(1) : undefined
  } else {
    const match = /^git:github\.com\/([^/#]+)\/([^/#]+)(?:#([^#]+))?$/.exec(input)
    if (!match) fail('parse', 'SOURCE_UNTRUSTED', 'Only public GitHub sources are allowed.')
    owner = match[1]!
    repo = match[2]!
    ref = match[3]
    if (repo.endsWith('.git')) repo = repo.slice(0, -4)
  }
  if (!validSegment(owner!) || !validSegment(repo!) || (ref !== undefined && !validRef(ref))) fail('parse', 'SOURCE_INVALID', 'Source owner, repository, or ref is malformed.')
  const repositoryUrl = `https://github.com/${owner}/${repo}.git`
  return { source: input, repositoryUrl, displaySource: `github.com/${owner}/${repo}${ref ? `#${ref}` : ''}`, ...(ref ? { requestedRef: ref } : {}) }
}

function gitEnvironment(): NodeJS.ProcessEnv {
  const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TMPDIR: process.env.TMPDIR,
    TMP: process.env.TMP,
    TEMP: process.env.TEMP,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: nullDevice,
    GIT_CONFIG_KEY_1: 'credential.helper',
    GIT_CONFIG_VALUE_1: '',
    GIT_CONFIG_KEY_2: 'credential.interactive',
    GIT_CONFIG_VALUE_2: 'never',
    GIT_CONFIG_KEY_3: 'core.askPass',
    GIT_CONFIG_VALUE_3: '',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GCM_INTERACTIVE: 'Never',
    GIT_LFS_SKIP_SMUDGE: '1'
  }
}

async function directorySize(root: string): Promise<number> {
  let bytes = 0
  const visit = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      const info = await lstat(full)
      if (info.isDirectory()) await visit(full)
      else bytes += info.size
      if (bytes > MAX_STAGING_BYTES) return
    }
  }
  try { await visit(root) } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return bytes
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      process.kill(-child.pid!, 'SIGKILL')
    }
  } catch { child.kill('SIGKILL') }
}

const realRun: ProcessRunner = (command, args, options) => new Promise((resolveRun, rejectRun) => {
  const child = spawn(command, [...args], { cwd: options.cwd, env: options.env, detached: process.platform !== 'win32', windowsHide: true })
  let stdout = ''; let stderr = ''; let outputBytes = 0; let settled = false; let checking = false
  const finish = (error?: Error, result?: ProcessResult) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    clearInterval(quotaTimer)
    error ? rejectRun(error) : resolveRun(result!)
  }
  const abort = (code: string, message: string) => {
    if (settled) return
    killProcessTree(child)
    finish(new GitSourceManagerError('fetch', code, message))
  }
  const append = (stream: 'stdout' | 'stderr', data: Buffer) => {
    outputBytes += data.length
    if (outputBytes > MAX_GIT_OUTPUT_BYTES) return abort('OUTPUT_QUOTA', 'Git command exceeded its output quota.')
    if (stream === 'stdout') stdout += data.toString('utf8')
    else stderr += data.toString('utf8')
  }
  child.stdout.on('data', (data: Buffer) => append('stdout', data))
  child.stderr.on('data', (data: Buffer) => append('stderr', data))
  child.on('error', (error) => finish(error))
  child.on('close', (code) => {
    if (!options.cwd) return finish(undefined, { stdout, stderr, code: code ?? -1 })
    void directorySize(options.cwd).then((bytes) => {
      if (bytes > MAX_STAGING_BYTES) abort('STAGING_QUOTA', 'Git staging exceeded its disk quota.')
      else finish(undefined, { stdout, stderr, code: code ?? -1 })
    }).catch((error: unknown) => abort('STAGING_QUOTA', error instanceof Error ? error.message : 'Unable to measure Git staging usage.'))
  })
  const quotaTimer = setInterval(() => {
    if (checking || !options.cwd || settled) return
    checking = true
    void directorySize(options.cwd).then((bytes) => {
      if (bytes > MAX_STAGING_BYTES) abort('STAGING_QUOTA', 'Git staging exceeded its disk quota.')
    }).catch((error: unknown) => abort('STAGING_QUOTA', error instanceof Error ? error.message : 'Unable to measure Git staging usage.')).finally(() => { checking = false })
  }, 20)
  const timer = setTimeout(() => abort('TIMEOUT', `Git command exceeded ${options.timeoutMs}ms.`), options.timeoutMs)
})

function sha256(data: Buffer | string): string { return createHash('sha256').update(data).digest('hex') }
function inside(root: string, path: string): boolean { return path === root || path.startsWith(`${root}${sep}`) }
function parseJson(content: Buffer, name: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(content.toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('validate', 'MANIFEST_INVALID', `${name} must be a JSON object.`)
    return value as Record<string, unknown>
  } catch (error) {
    if (error instanceof GitSourceManagerError) throw error
    return fail('validate', 'MANIFEST_INVALID', `${name} is not valid JSON.`)
  }
}

function parseCandidate(value: unknown): Candidate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('registry', 'REGISTRY_INVALID', 'Registry candidate is invalid.')
  }
  const candidate = value as Record<string, unknown>
  const allowed = new Set([
    'source',
    'repositoryUrl',
    'requestedRef',
    'commit',
    'treeDigest',
    'manifestDigest',
    'licenseDigest',
    'installedAt',
    'status',
    'enabled',
  ])
  if (
    Object.keys(candidate).some((key) => !allowed.has(key)) ||
    typeof candidate.source !== 'string' ||
    candidate.source.length < 1 ||
    candidate.source.length > 512 ||
    typeof candidate.repositoryUrl !== 'string' ||
    !/^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.git$/.test(candidate.repositoryUrl) ||
    (candidate.requestedRef !== undefined &&
      (typeof candidate.requestedRef !== 'string' || !validRef(candidate.requestedRef))) ||
    typeof candidate.commit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(candidate.commit) ||
    typeof candidate.treeDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(candidate.treeDigest) ||
    typeof candidate.manifestDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(candidate.manifestDigest) ||
    (candidate.licenseDigest !== undefined &&
      (typeof candidate.licenseDigest !== 'string' || !/^[a-f0-9]{64}$/.test(candidate.licenseDigest))) ||
    typeof candidate.installedAt !== 'string' ||
    !Number.isFinite(Date.parse(candidate.installedAt)) ||
    candidate.status !== 'candidate' ||
    (candidate.enabled !== undefined && candidate.enabled !== false)
  ) {
    fail('registry', 'REGISTRY_INVALID', 'Registry candidate is invalid.')
  }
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
    enabled: false,
  } as Candidate
}


export class GitSourceManager {
  private readonly run: ProcessRunner
  private readonly timeoutMs: number
  private readonly diagnostics: GitSourceManagerError[] = []
  private readonly registryPath: string
  private readonly objectsPath: string

  constructor(private readonly options: GitSourceManagerOptions) {
    this.run = options.run ?? realRun
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.registryPath = join(options.cacheRoot, 'registry.json')
    this.objectsPath = join(options.cacheRoot, 'objects')
  }

  getDiagnostics(): readonly GitSourceManagerError[] { return [...this.diagnostics] }

  async list(): Promise<Candidate[]> { return [...(await this.load()).candidates] }

  async remove(treeDigest: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(treeDigest)) fail('remove', 'DIGEST_INVALID', 'Object digest is invalid.')
    await this.withRegistryLock(async () => {
      const registry = await this.load()
      const next = registry.candidates.filter((candidate) => candidate.treeDigest !== treeDigest)
      if (next.length === registry.candidates.length) return
      await this.persist({ version: REGISTRY_VERSION, candidates: next })
      await rm(join(this.objectsPath, treeDigest), { recursive: true, force: true })
    })
  }

  async inspect(sourceInput: string): Promise<Candidate> { return this.acquire(sourceInput, false) }
  async install(sourceInput: string): Promise<Candidate> { return this.acquire(sourceInput, true) }
  async checkUpdate(sourceInput: string): Promise<Candidate> { return this.acquire(sourceInput, true) }

  private async acquire(sourceInput: string, promote: boolean): Promise<Candidate> {
    const source = parseGitHubSource(sourceInput)
    const stage = join(this.options.cacheRoot, '.staging', randomUUID())
    try {
      await mkdir(stage, { recursive: true, mode: 0o700 }); await chmod(stage, 0o700)
      const transport = this.options.testTransport?.(source) ?? source.repositoryUrl
      await this.git(stage, ['init'])
      await this.git(stage, ['remote', 'add', 'origin', transport])
      await this.git(stage, ['-c', 'protocol.version=2', 'fetch', '--depth=1', '--no-tags', '--filter=blob:none', 'origin', source.requestedRef ?? 'HEAD'])
      const commit = (await this.git(stage, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).trim()
      if (!/^[a-f0-9]{40}$/.test(commit)) fail('fetch', 'COMMIT_INVALID', 'Fetched revision is not an exact SHA-1 commit.')
      await this.preflightTree(stage)
      await this.git(stage, ['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', '--no-recurse-submodules', 'FETCH_HEAD'])
      const analysis = await this.validate(stage)
      await rm(join(stage, '.git'), { recursive: true, force: true })
      const candidateSource = `${source.repositoryUrl.slice(0, -4)}${source.requestedRef ? `#${source.requestedRef}` : ''}`
      const candidate: Candidate = { source: candidateSource, repositoryUrl: source.repositoryUrl, ...(source.requestedRef ? { requestedRef: source.requestedRef } : {}), commit, ...analysis, installedAt: new Date().toISOString(), status: 'candidate', enabled: false }
      return promote ? await this.promote(stage, candidate) : candidate
    } catch (error) {
      const diagnostic = error instanceof GitSourceManagerError ? error : new GitSourceManagerError('git', 'COMMAND_FAILED', error instanceof Error ? error.message : 'Git source operation failed.')
      this.diagnostics.push(diagnostic)
      throw diagnostic
    } finally { await rm(stage, { recursive: true, force: true }) }
  }

  private async git(cwd: string, args: string[]): Promise<string> {
    const result = await this.run('git', args, { cwd, env: gitEnvironment(), timeoutMs: this.timeoutMs })
    if (result.code !== 0) fail('fetch', 'GIT_FAILED', result.stderr.trim() || `git ${args[0]} failed.`)
    return result.stdout
  }
  private async preflightTree(cwd: string): Promise<void> {
    const entries = (await this.git(cwd, ['ls-tree', '-r', '-l', '-z', '--full-tree', 'FETCH_HEAD'])).split('\0')
    let files = 0
    let bytes = 0
    for (const entry of entries) {
      if (!entry) continue
      const match = /^([0-7]{6}) (blob|commit) ([0-9a-f]{40,64})\s+([0-9]+|-)\t/.exec(entry)
      if (!match) fail('validate', 'TREE_METADATA_INVALID', 'Fetched tree metadata is malformed.')
      const mode = match[1]!
      if (match[2] === 'commit' || mode === '160000') fail('validate', 'GITLINK_FORBIDDEN', 'Submodules are not allowed.')
      if (mode === '120000') fail('validate', 'SYMLINK_FORBIDDEN', 'Symlinks are not allowed.')
      if ((Number.parseInt(mode, 8) & 0o111) !== 0) fail('validate', 'EXECUTABLE_FORBIDDEN', 'Executable files are not allowed.')
      if (match[2] !== 'blob' || match[4] === '-') fail('validate', 'TREE_METADATA_INVALID', 'Fetched tree contains an unsupported entry.')
      const size = Number(match[4])
      if (!Number.isSafeInteger(size) || size > MAX_FILE_BYTES || ++files > MAX_FILES || (bytes += size) > MAX_TOTAL_FILE_BYTES) fail('validate', 'PACKAGE_BOUNDS', 'Package exceeds conservative file limits.')
    }
  }


  private async validate(root: string): Promise<{ treeDigest: string; manifestDigest: string; licenseDigest?: string }> {
    const files: Array<{ path: string; digest: string }> = []
    let packageJson: Record<string, unknown> | undefined
    let licenseDigest: string | undefined
    let totalBytes = 0
    const visit = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name === '.git') continue
        const full = join(directory, entry.name); const path = relative(root, full)
        if (!inside(root, resolve(full)) || path.split(sep).some((part) => part === '..')) fail('validate', 'PATH_ESCAPE', 'Package path escapes its root.')
        const info = await lstat(full)
        if (info.isSymbolicLink()) fail('validate', 'SYMLINK_FORBIDDEN', `Symlink forbidden: ${path}`)
        if (info.isDirectory()) {
          if (['.agents', '.factory', '.codex', 'skills', 'harness', 'prompts'].includes(entry.name.toLowerCase())) fail('validate', 'AUTOMATION_FORBIDDEN', `Automation content forbidden: ${path}`)
          await visit(full); continue
        }
        if (!info.isFile()) fail('validate', 'FILE_TYPE_FORBIDDEN', `Unsupported package entry: ${path}`)
        if (files.length >= MAX_FILES || info.size > MAX_FILE_BYTES || (totalBytes += info.size) > MAX_TOTAL_FILE_BYTES) fail('validate', 'PACKAGE_BOUNDS', 'Package exceeds conservative file limits.')
        if ((info.mode & 0o111) !== 0 && !SAFE_EXECUTABLES.has(path)) fail('validate', 'EXECUTABLE_FORBIDDEN', `Executable file forbidden: ${path}`)
        const lower = path.toLowerCase(); const base = basename(lower)
        if (lower === '.gitmodules' || lower === '.lfsconfig') fail('validate', 'GIT_METADATA_FORBIDDEN', `Git metadata forbidden: ${path}`)
        if (/(^|\/)(\.agents|\.factory|\.codex|skills?|harness|prompts?)(\/|$)/.test(lower) || /(^|\/)(skill|agents?|system)[-_]?(prompt|instruction)?\.md$/.test(lower) || /(^|\/)(agent|system)[-_]?(prompt|instruction)/.test(lower)) fail('validate', 'AUTOMATION_FORBIDDEN', `Automation content forbidden: ${path}`)
        const content = await readFile(full)
        const digest = sha256(content); files.push({ path: path.split(sep).join('/'), digest })
        if (path === 'package.json') packageJson = parseJson(content, 'package.json')
        if (/^(license|copying)(\.[a-z0-9_-]+)?$/i.test(base)) licenseDigest = digest
      }
    }
    await visit(root)
    if (!packageJson) fail('validate', 'MANIFEST_MISSING', `Root package.json and ${EXTENSION_MANIFEST_NAME} are required.`)
    let extension: Record<string, unknown>
    try {
      extension = (await readExtensionManifest(root)).manifest
    } catch (error) {
      fail('validate', 'MANIFEST_MISSING', error instanceof Error ? error.message : `Root ${EXTENSION_MANIFEST_NAME} is required.`)
    }
    this.validatePackageJson(packageJson); this.validateExtension(extension)
    files.sort((a, b) => a.path.localeCompare(b.path))
    const treeDigest = sha256(files.map((file) => `${file.path}\0${file.digest}\n`).join(''))
    return { treeDigest, manifestDigest: sha256(JSON.stringify(extension)), ...(licenseDigest ? { licenseDigest } : {}) }
  }

  private validatePackageJson(value: Record<string, unknown>): void {
    const scripts = value.scripts
    if (scripts !== undefined) {
      if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) fail('validate', 'PACKAGE_INVALID', 'package.json scripts are invalid.')
      for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) if (name in scripts) fail('validate', 'LIFECYCLE_FORBIDDEN', `Package lifecycle script forbidden: ${name}`)
    }
    const files = value.files
    if (files !== undefined && (!Array.isArray(files) || files.some((path) => typeof path !== 'string' || path.startsWith('/') || path.includes('..') || path.includes('\\')))) fail('validate', 'MANIFEST_PATH_FORBIDDEN', 'package.json files must be root-relative.')
  }

  private validateExtension(value: Record<string, unknown>): void {
    const allowed = new Set(['manifestVersion', 'id', 'name', 'version', 'description', 'capabilities'])
    if (Object.keys(value).some((key) => !allowed.has(key)) || value.manifestVersion !== 1 || ['id', 'name', 'version', 'description'].some((key) => typeof value[key] !== 'string' || !(value[key] as string).trim()) || !Array.isArray(value.capabilities)) fail('validate', 'EXTENSION_MANIFEST_INVALID', `${EXTENSION_MANIFEST_NAME} must be strict manifest version 1.`)
    const declarative = (item: unknown): boolean => {
      if (typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' || item === null) return true
      if (Array.isArray(item)) return item.every(declarative)
      if (!item || typeof item !== 'object') return false
      return Object.entries(item as Record<string, unknown>).every(([key, child]) => !/(command|exec|script|run|shell|hook)/i.test(key) && declarative(child))
    }
    if (!value.capabilities.every(declarative)) fail('validate', 'CAPABILITY_EXECUTABLE', 'Capabilities must be declarative metadata only.')
  }

  private async promote(stage: string, candidate: Candidate): Promise<Candidate> {
    return this.withRegistryLock(async () => {
      await mkdir(this.objectsPath, { recursive: true, mode: 0o700 }); await chmod(this.objectsPath, 0o700)
      const object = join(this.objectsPath, candidate.treeDigest)
      let created = false
      try { await stat(object) } catch {
        const temp = join(this.objectsPath, `.${candidate.treeDigest}.${randomUUID()}`)
        await rename(stage, temp); await chmod(temp, 0o700); await rename(temp, object)
        created = true
      }
      try {
        const registry = await this.load()
        const existing = registry.candidates.find((record) => record.treeDigest === candidate.treeDigest && record.commit === candidate.commit)
        if (existing) return existing
        registry.candidates.push(candidate)
        await this.persist(registry)
        return candidate
      } catch (error) {
        if (created) await rm(object, { recursive: true, force: true })
        throw error
      }
    })
  }

  private async withRegistryLock<T>(operation: () => Promise<T>): Promise<T> {
    const key = resolve(this.options.cacheRoot)
    const previous = registryLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolveRelease) => { release = resolveRelease })
    registryLocks.set(key, current)
    await previous
    try { return await operation() } finally {
      release()
      if (registryLocks.get(key) === current) registryLocks.delete(key)
    }
  }

  private async load(): Promise<Registry> {
    try {
      const value: unknown = JSON.parse(await readFile(this.registryPath, 'utf8'))
      if (!value || typeof value !== 'object' || (value as Registry).version !== REGISTRY_VERSION || !Array.isArray((value as Registry).candidates)) fail('registry', 'REGISTRY_INVALID', 'Registry is invalid.')
      return {
        version: REGISTRY_VERSION,
        candidates: (value as Registry).candidates.map(parseCandidate),
      }
    } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: REGISTRY_VERSION, candidates: [] }; throw error }
  }

  private async persist(registry: Registry): Promise<void> {
    await mkdir(this.options.cacheRoot, { recursive: true, mode: 0o700 }); await chmod(this.options.cacheRoot, 0o700)
    const temporary = join(dirname(this.registryPath), `.registry.${randomUUID()}`)
    await writeFile(temporary, `${JSON.stringify(registry)}\n`, { mode: 0o600 }); await chmod(temporary, 0o600); await rename(temporary, this.registryPath)
  }
}
