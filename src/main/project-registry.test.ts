import { chmod, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProjectIdSchema, ProjectRelativePathSchema, type ProjectRelativePath } from '../shared/protocol'
import { normalizeRendererPayload } from '../shared/renderer-ipc'
import { ProjectRegistry, type ProjectRegistryFileSystem } from './project-registry'

const temporaryDirectories: string[] = []

async function fixture(): Promise<{ base: string; root: string; metadataPath: string }> {
  const base = await mkdtemp(join(tmpdir(), '3xhaustdesktop-project-registry-'))
  temporaryDirectories.push(base)
  const root = join(base, 'project')
  await mkdir(root)
  return { base, root, metadataPath: join(base, 'state', 'projects.json') }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('ProjectRegistry', () => {
  it('returns opaque project summaries without canonical roots', async () => {
    const { root, metadataPath } = await fixture()
    const registry = await ProjectRegistry.open(metadataPath)
    const project = await registry.register(root, { trust: 'trusted' })

    expect(project).toMatchObject({ name: 'project', trust: 'trusted', git: { isRepository: false } })
    expect(ProjectIdSchema.safeParse(project.id).success).toBe(true)
    expect(project).not.toHaveProperty('root')
    expect(JSON.stringify(registry.list())).not.toContain(root)
  })

  it('reopens persisted registrations without exposing roots', async () => {
    const { root, metadataPath } = await fixture()
    const first = await ProjectRegistry.open(metadataPath)
    const registered = await first.register(root)

    const reopened = await ProjectRegistry.open(metadataPath)
    expect(reopened.list()).toEqual([registered])
    const stored = JSON.parse(await readFile(metadataPath, 'utf8')) as { projects: Array<{ root: string }> }
    expect(stored.projects[0]?.root).toBeDefined()
  })
  it('does not commit registrations when temporary mode or rename fails', async () => {
    const { base, root, metadataPath } = await fixture()
    const initial = await ProjectRegistry.open(metadataPath)
    const registered = await initial.register(root)
    const initialBytes = await readFile(metadataPath, 'utf8')
    const failures = { mode: true, rename: false }
    const registry = await ProjectRegistry.open(metadataPath, {
      fileSystem: {
        chmod: async (path, mode) => {
          if (failures.mode) throw new Error('injected mode failure')
          await chmod(path, mode)
        },
        rename: async (oldPath, newPath) => {
          if (failures.rename) throw new Error('injected rename failure')
          await rename(oldPath, newPath)
        }
      } satisfies Partial<ProjectRegistryFileSystem>
    })
    const modeRoot = join(base, 'mode-project')
    await mkdir(modeRoot)

    await expect(registry.register(modeRoot)).rejects.toThrow('injected mode failure')
    expect(registry.list()).toEqual([registered])
    expect(await readFile(metadataPath, 'utf8')).toBe(initialBytes)
    expect((await readdir(join(base, 'state'))).some((name) => name.endsWith('.tmp'))).toBe(false)

    failures.mode = false
    const modeProject = await registry.register(modeRoot)
    expect(registry.list()).toEqual([registered, modeProject])

    const renameRoot = join(base, 'rename-project')
    await mkdir(renameRoot)
    const beforeRenameFailure = await readFile(metadataPath, 'utf8')
    failures.rename = true
    await expect(registry.register(renameRoot)).rejects.toThrow('injected rename failure')
    expect(registry.list()).toEqual([registered, modeProject])
    expect(await readFile(metadataPath, 'utf8')).toBe(beforeRenameFailure)
    expect((await readdir(join(base, 'state'))).some((name) => name.endsWith('.tmp'))).toBe(false)

    failures.rename = false
    const renameProject = await registry.register(renameRoot)
    expect(registry.list()).toEqual([registered, modeProject, renameProject])
    expect((await ProjectRegistry.open(metadataPath)).list()).toEqual([registered, modeProject, renameProject])
  })
  it('retains unavailable registrations until explicit unregister and recovers them when roots return', async () => {
    const { root, metadataPath } = await fixture()
    await writeFile(join(root, 'README.md'), 'available project')
    const first = await ProjectRegistry.open(metadataPath)
    const registered = await first.register(root)
    const missingId = ProjectIdSchema.parse('project_missing')
    const stored = JSON.parse(await readFile(metadataPath, 'utf8')) as {
      version: number
      projects: Array<Record<string, unknown>>
    }
    stored.projects.push({
      id: missingId,
      root: join(root, 'missing'),
      name: 'missing',
      trust: 'trusted',
      git: { isRepository: false }
    })
    const storedBytes = JSON.stringify(stored)
    await writeFile(metadataPath, storedBytes, 'utf8')

    const reopened = await ProjectRegistry.open(metadataPath)

    expect(await readFile(metadataPath, 'utf8')).toBe(storedBytes)
    expect(reopened.hasRegistration(registered.id)).toBe(true)
    expect(reopened.hasRegistration(missingId)).toBe(true)
    expect(reopened.isAvailable(registered.id)).toBe(true)
    expect(reopened.isAvailable(missingId)).toBe(false)
    expect(reopened.list()).toEqual([registered])
    expect(reopened.get(registered.id)).toEqual(registered)
    expect(reopened.getStatus()).toEqual({
      projectCount: 2,
      availableProjectCount: 1,
      diagnostics: expect.arrayContaining([expect.stringContaining('project_missing')])
    })
    expect(JSON.stringify(reopened.getStatus())).not.toContain(join(root, 'missing'))
    expect(() => reopened.get(missingId)).toThrow('unavailable')
    await expect(reopened.tree(missingId)).rejects.toThrow('unavailable')
    await expect(reopened.read(missingId, ProjectRelativePathSchema.parse('README.md'))).rejects.toThrow('unavailable')
    await expect(reopened.search(missingId, 'project')).rejects.toThrow('unavailable')
    await expect(reopened.git(missingId)).rejects.toThrow('unavailable')
    await expect(reopened.diff(missingId, ProjectRelativePathSchema.parse('README.md'))).rejects.toThrow('unavailable')

    await mkdir(join(root, 'missing'))
    const recovered = await ProjectRegistry.open(metadataPath)

    expect(recovered.hasRegistration(missingId)).toBe(true)
    expect(recovered.isAvailable(missingId)).toBe(true)
    expect(recovered.list()).toHaveLength(2)
    await recovered.unregister(missingId)
    const afterUnregister = JSON.parse(await readFile(metadataPath, 'utf8')) as {
      projects: Array<{ id: string }>
    }
    expect(afterUnregister.projects.map((project) => project.id)).toEqual([registered.id])
    expect((await ProjectRegistry.open(metadataPath)).hasRegistration(missingId)).toBe(false)
  })

  it('retains corrupt registry metadata as diagnostic evidence', async () => {
    const { metadataPath } = await fixture()
    const corrupt = '{"version":'
    await mkdir(join(metadataPath, '..'), { recursive: true })
    await writeFile(metadataPath, corrupt, 'utf8')

    const registry = await ProjectRegistry.open(metadataPath)

    expect(registry.list()).toEqual([])
    expect(registry.getStatus()).toEqual({
      projectCount: 0,
      availableProjectCount: 0,
      diagnostics: [expect.any(String)]
    })
    expect(await readFile(metadataPath, 'utf8')).toBe(corrupt)
  })

  it('rejects traversal and absolute project paths', async () => {
    const { root, metadataPath } = await fixture()
    const registry = await ProjectRegistry.open(metadataPath)
    const project = await registry.register(root)

    await expect(registry.resolvePath(project.id, '../outside' as ProjectRelativePath)).rejects.toThrow('normalized and relative')
    await expect(registry.resolvePath(project.id, '/etc/passwd' as ProjectRelativePath)).rejects.toThrow('normalized and relative')
  })

  it('rejects symlink escapes for existing files and creates', async () => {
    const { base, root, metadataPath } = await fixture()
    const outside = join(base, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'secret.txt'), 'secret')
    await symlink(outside, join(root, 'escape'))

    const registry = await ProjectRegistry.open(metadataPath)
    const project = await registry.register(root)
    await expect(registry.resolvePath(project.id, ProjectRelativePathSchema.parse('escape/secret.txt'))).rejects.toThrow('outside')
    await expect(registry.resolvePath(project.id, ProjectRelativePathSchema.parse('escape/new.txt'))).rejects.toThrow('outside')
  })
  it('excludes file and directory symlinks from renderer-reachable trees and searches', async () => {
    const { base, root, metadataPath } = await fixture()
    const outside = join(base, 'outside')
    await mkdir(join(outside, 'nested'), { recursive: true })
    await writeFile(join(root, 'visible.md'), 'visible project content')
    await writeFile(join(outside, 'secret.md'), 'outside file secret')
    await writeFile(join(outside, 'nested', 'secret.md'), 'outside directory secret')
    await symlink(join(outside, 'secret.md'), join(root, 'secret-link.md'))
    await symlink(outside, join(root, 'outside-directory-link'))

    const registry = await ProjectRegistry.open(metadataPath)
    const project = await registry.register(root)

    await expect(registry.tree(project.id)).resolves.toEqual([
      { name: 'visible.md', path: 'visible.md', kind: 'file' }
    ])
    await expect(registry.search(project.id, 'outside')).resolves.toEqual([])
    await expect(registry.search(project.id, 'visible project')).resolves.toEqual([
      { path: 'visible.md', line: 1, preview: 'visible project content' }
    ])
    await expect(registry.read(project.id, ProjectRelativePathSchema.parse('secret-link.md'))).rejects.toThrow('symbolic links')
  })

  it('bounds large workspace trees before they cross the renderer IPC limit', async () => {
    const { root, metadataPath } = await fixture()
    await Promise.all(Array.from({ length: 1_050 }, (_, index) =>
      writeFile(join(root, `file-${String(index).padStart(4, '0')}.ts`), `export const value${index} = ${index}\n`)
    ))
    const registry = await ProjectRegistry.open(metadataPath)
    const project = await registry.register(root)
    const tree = await registry.tree(project.id)

    expect(tree).toHaveLength(900)
    expect(() => normalizeRendererPayload(tree)).not.toThrow()
  })

  it('atomically saves an unchanged regular file and rejects stale editor buffers', async () => {
    const { root, metadataPath } = await fixture()
    const path = ProjectRelativePathSchema.parse('editor.ts')
    await writeFile(join(root, path), 'export const value = 1\n', { mode: 0o640 })
    const registry = await ProjectRegistry.open(metadataPath)
    const project = await registry.register(root)

    await expect(registry.write(project.id, path, 'export const value = 2\n', 'export const value = 1\n'))
      .resolves.toBe('export const value = 2\n')
    await expect(readFile(join(root, path), 'utf8')).resolves.toBe('export const value = 2\n')
    await expect(registry.write(project.id, path, 'export const value = 3\n', 'export const value = 1\n'))
      .rejects.toThrow('changed after it was opened')
    await expect(readFile(join(root, path), 'utf8')).resolves.toBe('export const value = 2\n')
  })

  it('rejects unknown project IDs', async () => {
    const { metadataPath } = await fixture()
    const registry = await ProjectRegistry.open(metadataPath)

    await expect(registry.resolvePath(ProjectIdSchema.parse('project_unknown'), ProjectRelativePathSchema.parse('file.txt'))).rejects.toThrow('not registered')
  })

  it('resolves normalized in-root paths from the registered canonical root', async () => {
    const { root, metadataPath } = await fixture()
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src', 'index.ts'), 'export {}')
    const registry = await ProjectRegistry.open(metadataPath)
    const project = await registry.register(root)

    await expect(registry.resolvePath(project.id, ProjectRelativePathSchema.parse('src/index.ts'))).resolves.toBe(join(await realpath(root), 'src', 'index.ts'))
  })
})
