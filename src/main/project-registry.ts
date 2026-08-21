import { execFile } from 'node:child_process'
import { chmod, lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  ProjectIdSchema,
  ProjectRelativePathSchema,
  type ProjectId,
  type ProjectRelativePath
} from '../shared/protocol'
import {
  buildTree,
  fileDiff,
  gitChanges,
  readProjectFile,
  searchProject
} from './workspace'
import type { FileDiff, FileNode, GitChangesResult, SearchHit } from '../shared/types'

const execFileAsync = promisify(execFile)
const REGISTRY_VERSION = 1
export interface ProjectRegistryFileSystem {
  mkdir: typeof mkdir
  writeFile: typeof writeFile
  chmod: typeof chmod
  rename: typeof rename
  unlink: typeof unlink
}

export interface ProjectRegistryOptions {
  fileSystem?: Partial<ProjectRegistryFileSystem>
}


type ProjectTrust = 'trusted' | 'untrusted'

export interface ProjectGitMetadata {
  isRepository: boolean
  branch?: string
}

export interface ProjectSummary {
  id: ProjectId
  name: string
  trust: ProjectTrust
  git: ProjectGitMetadata
}

export interface ProjectRegistryStatus {
  projectCount: number
  availableProjectCount: number
  diagnostics: readonly string[]
}

interface StoredProject extends ProjectSummary {
  root: string
}

interface StoredRegistry {
  version: typeof REGISTRY_VERSION
  projects: StoredProject[]
  diagnostics?: string[]
}


export class ProjectRegistryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectRegistryError'
  }
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`)
}
async function rejectSymbolicLinks(root: string, target: string): Promise<void> {
  let current = root
  for (const segment of relative(root, target).split(sep)) {
    current = resolve(current, segment)
    if ((await lstat(current)).isSymbolicLink()) {
      throw new ProjectRegistryError('Project path contains symbolic links and may resolve outside the registered root.')
    }
  }
}

function projectId(): ProjectId {
  return ProjectIdSchema.parse(`project_${crypto.randomUUID()}`)
}

function summary(project: StoredProject): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    trust: project.trust,
    git: { ...project.git }
  }
}

function parseStoredRegistry(input: unknown): StoredRegistry {
  if (!input || typeof input !== 'object') throw new ProjectRegistryError('Project registry metadata is invalid.')
  const value = input as Record<string, unknown>
  if (value.version !== REGISTRY_VERSION) {
    throw new ProjectRegistryError('Project registry metadata version is unsupported.')
  }
  if (!Array.isArray(value.projects)) throw new ProjectRegistryError('Project registry projects are invalid.')
  if (value.diagnostics !== undefined && (!Array.isArray(value.diagnostics) || value.diagnostics.some((diagnostic) => typeof diagnostic !== 'string'))) {
    throw new ProjectRegistryError('Project registry diagnostics are invalid.')
  }


  const projects = value.projects.map((candidate): StoredProject => {
    if (!candidate || typeof candidate !== 'object') throw new ProjectRegistryError('Project registry contains an invalid record.')
    const record = candidate as Record<string, unknown>
    const id = ProjectIdSchema.safeParse(record.id)
    if (!id.success || typeof record.root !== 'string' || typeof record.name !== 'string' ||
      (record.trust !== 'trusted' && record.trust !== 'untrusted') || !record.git || typeof record.git !== 'object') {
      throw new ProjectRegistryError('Project registry contains an invalid record.')
    }
    const git = record.git as Record<string, unknown>
    if (typeof git.isRepository !== 'boolean' || (git.branch !== undefined && typeof git.branch !== 'string')) {
      throw new ProjectRegistryError('Project registry contains an invalid record.')
    }
    return { id: id.data, root: record.root, name: record.name, trust: record.trust, git: { isRepository: git.isRepository, ...(git.branch === undefined ? {} : { branch: git.branch }) } }
  })

  if (new Set(projects.map((project) => project.id)).size !== projects.length) {
    throw new ProjectRegistryError('Project registry contains duplicate project IDs.')
  }
  return { version: REGISTRY_VERSION, projects, ...(value.diagnostics === undefined ? {} : { diagnostics: value.diagnostics }) }

}

async function inspectGit(root: string): Promise<ProjectGitMetadata> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root })
    if (stdout.trim() !== 'true') return { isRepository: false }
    const branch = await execFileAsync('git', ['branch', '--show-current'], { cwd: root })
    return { isRepository: true, ...(branch.stdout.trim() ? { branch: branch.stdout.trim() } : {}) }
  } catch {
    return { isRepository: false }
  }
}

/** Main-process authority for user-selected project roots. */
export class ProjectRegistry {
  private readonly projects = new Map<ProjectId, StoredProject>()
  private readonly availableProjects = new Set<ProjectId>()
  private readonly diagnostics: string[] = []

  private readonly fileSystem: ProjectRegistryFileSystem

  private constructor(private readonly metadataPath: string, options: ProjectRegistryOptions) {
    this.fileSystem = {
      mkdir,
      writeFile,
      chmod,
      rename,
      unlink,
      ...options.fileSystem
    }
  }

  static async open(metadataPath: string, options: ProjectRegistryOptions = {}): Promise<ProjectRegistry> {
    const registry = new ProjectRegistry(metadataPath, options)
    await registry.load()
    return registry
  }

  getDiagnostics(): readonly string[] {
    return [...this.diagnostics]
  }
  getStatus(): ProjectRegistryStatus {
    return {
      projectCount: this.projects.size,
      availableProjectCount: this.availableProjects.size,
      diagnostics: this.getDiagnostics()
    }
  }

  hasRegistration(id: ProjectId): boolean {
    return ProjectIdSchema.safeParse(id).success && this.projects.has(id)
  }

  isAvailable(id: ProjectId): boolean {
    return this.hasRegistration(id) && this.availableProjects.has(id)
  }


  list(): ProjectSummary[] {
    return [...this.projects.values()]
      .filter((project) => this.availableProjects.has(project.id))
      .map(summary)
  }

  get(id: ProjectId): ProjectSummary {
    return summary(this.requireAvailableProject(id))
  }

  async register(root: string, options: { name?: string; trust?: ProjectTrust } = {}): Promise<ProjectSummary> {
    const canonicalRoot = await this.canonicalDirectory(root)
    const existing = [...this.projects.values()].find((project) => project.root === canonicalRoot)
    if (existing) {
      this.availableProjects.add(existing.id)
      return summary(existing)
    }

    const record: StoredProject = {
      id: projectId(),
      root: canonicalRoot,
      name: options.name?.trim() || basename(canonicalRoot),
      trust: options.trust ?? 'untrusted',
      git: await inspectGit(canonicalRoot)
    }
    this.projects.set(record.id, record)
    this.availableProjects.add(record.id)
    try {
      await this.persist()
    } catch (error) {
      this.projects.delete(record.id)
      this.availableProjects.delete(record.id)
      throw error
    }
    return summary(record)
  }
  async unregister(id: ProjectId): Promise<void> {
    const project = this.requireProject(id)
    const wasAvailable = this.availableProjects.delete(id)
    this.projects.delete(id)
    try {
      await this.persist()
    } catch (error) {
      this.projects.set(id, project)
      if (wasAvailable) this.availableProjects.add(id)
      throw error
    }
  }


  async withRoot<T>(id: ProjectId, operation: (root: string) => Promise<T> | T): Promise<T> {
    return operation(this.requireAvailableProject(id).root)
  }

  async resolvePath(id: ProjectId, path: ProjectRelativePath): Promise<string> {
    const project = this.requireAvailableProject(id)
    if (!ProjectRelativePathSchema.safeParse(path).success) {
      throw new ProjectRegistryError('Project path must be normalized and relative.')
    }

    const target = resolve(project.root, path)
    if (!isInside(project.root, target)) throw new ProjectRegistryError('Project path escapes the registered root.')

    let existing = target
    while (true) {
      try {
        await lstat(existing)
        break
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        const parent = dirname(existing)
        if (parent === existing) throw new ProjectRegistryError('Project path has no existing parent.')
        existing = parent
      }
    }
    await rejectSymbolicLinks(project.root, existing)

    const canonicalExisting = await realpath(existing)
    if (!isInside(project.root, canonicalExisting)) {
      throw new ProjectRegistryError('Project path resolves outside the registered root.')
    }
    return target
  }

  async tree(id: ProjectId): Promise<FileNode[]> {
    return this.withRoot(id, (root) => buildTree(root))
  }

  async read(id: ProjectId, path: ProjectRelativePath): Promise<string> {
    const target = await this.resolvePath(id, path)
    return readProjectFile(this.requireProject(id).root, relative(this.requireProject(id).root, target))
  }

  async write(id: ProjectId, path: ProjectRelativePath, content: string, expectedContent: string): Promise<string> {
    const project = this.requireProject(id)
    const target = await this.resolvePath(id, path)
    const info = await lstat(target)
    if (info.isSymbolicLink() || !info.isFile()) throw new ProjectRegistryError('Only regular project files can be saved.')
    const relativePath = relative(project.root, target)
    const current = await readProjectFile(project.root, relativePath)
    if (current !== expectedContent) throw new ProjectRegistryError('The file changed after it was opened. Reload it before saving.')
    const temporaryPath = `${target}.${crypto.randomUUID()}.tmp`
    const mode = info.mode & 0o777
    try {
      await this.fileSystem.writeFile(temporaryPath, content, { encoding: 'utf8', mode, flag: 'wx' })
      await this.fileSystem.chmod(temporaryPath, mode)
      await this.fileSystem.rename(temporaryPath, target)
    } catch (error) {
      await this.fileSystem.unlink(temporaryPath).catch(() => undefined)
      throw error
    }
    return content
  }

  async search(id: ProjectId, query: string): Promise<SearchHit[]> {
    return this.withRoot(id, (root) => searchProject(root, query))
  }

  async git(id: ProjectId): Promise<GitChangesResult> {
    return this.withRoot(id, (root) => gitChanges(root))
  }

  async diff(id: ProjectId, path: ProjectRelativePath): Promise<FileDiff> {
    const target = await this.resolvePath(id, path)
    return fileDiff(this.requireProject(id).root, relative(this.requireProject(id).root, target))
  }

  private requireProject(id: ProjectId): StoredProject {
    if (!ProjectIdSchema.safeParse(id).success) throw new ProjectRegistryError('Project ID is invalid.')
    const project = this.projects.get(id)
    if (!project) throw new ProjectRegistryError('Project is not registered.')
    return project
  }

  private requireAvailableProject(id: ProjectId): StoredProject {
    const project = this.requireProject(id)
    if (!this.availableProjects.has(id)) {
      throw new ProjectRegistryError('Project root is currently unavailable.')
    }
    return project
  }

  private async canonicalDirectory(root: string): Promise<string> {
    const canonicalRoot = await realpath(root)
    if (!(await stat(canonicalRoot)).isDirectory()) throw new ProjectRegistryError('Project root must be a directory.')
    return canonicalRoot
  }

  private async load(): Promise<void> {
    let parsed: StoredRegistry
    try {
      parsed = parseStoredRegistry(JSON.parse(await readFile(this.metadataPath, 'utf8')))
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      this.diagnostics.push(error instanceof Error ? error.message : 'Project registry metadata could not be loaded.')
      return
    }

    this.diagnostics.push(...(parsed.diagnostics ?? []))

    for (const project of parsed.projects) {
      this.projects.set(project.id, project)
      try {
        await this.canonicalDirectory(project.root)
        this.availableProjects.add(project.id)
      } catch {
        this.diagnostics.push(`Project ${project.id} is unavailable because its root could not be accessed.`)
      }
    }
  }

  private async persist(): Promise<void> {
    await this.fileSystem.mkdir(dirname(this.metadataPath), { recursive: true, mode: 0o700 })
    const temporaryPath = `${this.metadataPath}.${crypto.randomUUID()}.tmp`
    const data = JSON.stringify({
      version: REGISTRY_VERSION,
      projects: [...this.projects.values()] satisfies StoredProject[],
      ...(this.diagnostics.length === 0 ? {} : { diagnostics: this.diagnostics })
    })
    try {
      await this.fileSystem.writeFile(temporaryPath, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await this.fileSystem.chmod(temporaryPath, 0o600)
      await this.fileSystem.rename(temporaryPath, this.metadataPath)
    } catch (error) {
      await this.fileSystem.unlink(temporaryPath).catch(() => undefined)
      throw error
    }
  }
}
