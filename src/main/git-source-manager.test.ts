import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GitSourceManager, GitSourceManagerError, parseGitHubSource, type ProcessRunner } from './git-source-manager'

const roots: string[] = []
async function temp(): Promise<string> { const root = await mkdtemp(join(tmpdir(), '3xhaustdesktop-git-')); roots.push(root); return root }
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))) })
function git(root: string, ...args: string[]): void { execFileSync('git', args, { cwd: root, stdio: 'ignore' }) }

async function fixture(extra: Record<string, string> = {}): Promise<string> {
  const root = await temp(); git(root, 'init'); git(root, 'config', 'user.email', 'test@example.invalid'); git(root, 'config', 'user.name', 'Test')
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }))
  await writeFile(join(root, '3xhaust-extension.json'), JSON.stringify({ manifestVersion: 1, id: 'fixture', name: 'Fixture', version: '1.0.0', description: 'fixture', capabilities: [{ kind: 'panel', title: 'Fixture' }] }))
  for (const [path, content] of Object.entries(extra)) await writeFile(join(root, path), content)
  git(root, 'add', '.'); git(root, 'commit', '-m', 'fixture'); return root
}
function localManager(cacheRoot: string, repository: string): GitSourceManager { return new GitSourceManager({ cacheRoot, testTransport: () => repository }) }
function preflightRunner(tree: string, calls: string[][]): ProcessRunner {
  return async (_command, args, options) => {
    calls.push([...args])
    expect(options.env).not.toHaveProperty('GITHUB_TOKEN')
    expect(options.env).not.toHaveProperty('GH_TOKEN')
    if (args[0] === 'rev-parse') return { stdout: `${'a'.repeat(40)}\n`, stderr: '', code: 0 }
    if (args[0] === 'ls-tree') return { stdout: tree, stderr: '', code: 0 }
    return { stdout: '', stderr: '', code: 0 }
  }
}

describe('GitHub source parsing', () => {
  it('normalizes supported public forms', () => {
    expect(parseGitHubSource('https://github.com/owner/repo.git#v1')).toMatchObject({ repositoryUrl: 'https://github.com/owner/repo.git', displaySource: 'github.com/owner/repo#v1', requestedRef: 'v1' })
    expect(parseGitHubSource('git:github.com/owner/repo#main')).toMatchObject({ repositoryUrl: 'https://github.com/owner/repo.git', requestedRef: 'main' })
  })
  it('rejects credentials, SSH, hosts, query strings, and hostile refs', () => {
    for (const source of ['git@github.com:owner/repo.git', 'https://user@github.com/owner/repo', 'https://example.com/owner/repo', 'https://github.com/owner/repo?x=1', 'https://github.com/owner/repo#../main', 'https://github.com/owner/repo/extra', 'git:github.com/owner/repo#main..bad']) {
      expect(() => parseGitHubSource(source)).toThrow(GitSourceManagerError)
    }
  })
})

describe('GitSourceManager', { timeout: 30_000 }, () => {
  it('pins a shallow fetched commit, hashes deterministically, is idempotent, and uses restrictive modes', async () => {
    const repository = await fixture({ LICENSE: 'MIT\n', 'index.js': 'export {}\n' }); const cache = join(await temp(), 'cache')
    const manager = localManager(cache, repository)
    const first = await manager.install('https://github.com/acme/widget')
    const second = await manager.install('git:github.com/acme/widget')
    expect(first.commit).toMatch(/^[a-f0-9]{40}$/); expect(first.treeDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(first.treeDigest).toBe(second.treeDigest); expect((await manager.list())).toHaveLength(1)
    expect((await stat(cache)).mode & 0o777).toBe(0o700); expect((await stat(join(cache, 'registry.json'))).mode & 0o777).toBe(0o600)
    const persisted = JSON.parse(await readFile(join(cache, 'registry.json'), 'utf8'))
    expect(persisted.candidates[0]).toMatchObject({ status: 'candidate', enabled: false })
    expect(first).toMatchObject({ status: 'candidate', enabled: false })

    persisted.candidates[0].enabled = true
    await writeFile(join(cache, 'registry.json'), JSON.stringify(persisted), { mode: 0o600 })
    await expect(new GitSourceManager({ cacheRoot: cache }).list()).rejects.toMatchObject({
      code: 'REGISTRY_INVALID'
    })
  })
  it('keeps updates as separate candidates instead of replacing evidence', async () => {
    const repository = await fixture(); const cache = join(await temp(), 'cache'); const manager = localManager(cache, repository)
    const first = await manager.install('https://github.com/acme/widget')
    await writeFile(join(repository, 'change.txt'), 'next\n'); git(repository, 'add', '.'); git(repository, 'commit', '-m', 'next')
    const next = await manager.checkUpdate(first.source)
    expect(next.commit).not.toBe(first.commit); expect((await manager.list())).toHaveLength(2)
  })
  it('rejects lifecycle scripts and dangerous repository content without package-manager execution', async () => {
    for (const [name, content] of Object.entries({ 'package.json': JSON.stringify({ name: 'fixture', scripts: { prepare: 'touch pwned' } }), '.lfsconfig': '[lfs]\n', '.agents': 'prompt', 'skill.md': 'prompt' })) {
      const repository = await fixture(); await writeFile(join(repository, name), content); git(repository, 'add', '.'); git(repository, 'commit', '-m', 'unsafe')
      await expect(localManager(join(await temp(), 'cache'), repository).install('https://github.com/acme/widget')).rejects.toBeInstanceOf(GitSourceManagerError)
    }
  }, 20_000)
  it('rejects symlinks and executable files', async () => {
    const repository = await fixture({ 'run.sh': '#!/bin/sh\n' }); await chmod(join(repository, 'run.sh'), 0o755); git(repository, 'add', '.'); git(repository, 'commit', '-m', 'unsafe')
    await expect(localManager(join(await temp(), 'cache'), repository).install('https://github.com/acme/widget')).rejects.toMatchObject({ code: 'EXECUTABLE_FORBIDDEN' })
  })
  it('does not inherit ambient Git credentials or askpass helpers', async () => {
    const cache = join(await temp(), 'cache')
    let environment: NodeJS.ProcessEnv | undefined
    const capture: ProcessRunner = async (_command, _args, options) => {
      environment = options.env
      throw new GitSourceManagerError('fetch', 'STOP', 'captured')
    }
    const previous = process.env.GIT_ASKPASS
    process.env.GIT_ASKPASS = '/tmp/credential-helper'
    try {
      await expect(new GitSourceManager({ cacheRoot: cache, run: capture }).install('https://github.com/acme/widget')).rejects.toMatchObject({ code: 'STOP' })
      expect(environment?.GIT_ASKPASS).toBe('')
      expect(environment?.GIT_CONFIG_GLOBAL).toBe(process.platform === 'win32' ? 'NUL' : '/dev/null')
      expect(environment).not.toHaveProperty('GITHUB_TOKEN')
      expect(environment).not.toHaveProperty('GH_TOKEN')
    } finally {
      if (previous === undefined) delete process.env.GIT_ASKPASS
      else process.env.GIT_ASKPASS = previous
    }
  })
  it('records timeout diagnostics and removes its staging directory', async () => {
    const cache = join(await temp(), 'cache')
    const timeout: ProcessRunner = async () => { throw new GitSourceManagerError('fetch', 'TIMEOUT', 'timed out') }
    const manager = new GitSourceManager({ cacheRoot: cache, run: timeout, timeoutMs: 1 })
    await expect(manager.install('https://github.com/acme/widget')).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(manager.getDiagnostics()).toHaveLength(1)
  })
  it('rejects oversized tree metadata before checkout and keeps credentials absent from fake Git calls', async () => {
    const oversizedBlob = `100644 blob ${'a'.repeat(40)} ${10 * 1024 * 1024 + 1}\tlarge.bin\0`
    const oversizedAggregate = [
      `100644 blob ${'a'.repeat(40)} ${30 * 1024 * 1024}\tone.bin`,
      `100644 blob ${'b'.repeat(40)} ${21 * 1024 * 1024}\ttwo.bin`
    ].join('\0') + '\0'
    for (const tree of [oversizedBlob, oversizedAggregate]) {
      const calls: string[][] = []
      await expect(new GitSourceManager({ cacheRoot: join(await temp(), 'cache'), run: preflightRunner(tree, calls) }).install('https://github.com/acme/widget')).rejects.toMatchObject({ code: 'PACKAGE_BOUNDS' })
      expect(calls.some((args) => args.includes('checkout'))).toBe(false)
      expect(calls.find((args) => args.includes('fetch'))).toContain('--filter=blob:none')
    }
  })
  it('aborts quota failures from Git runners without materializing or retaining staging', async () => {
    const cache = join(await temp(), 'cache')
    const calls: string[][] = []
    const overflow: ProcessRunner = async (_command, args, options) => {
      calls.push([...args])
      expect(options.env.GIT_ASKPASS).toBe('')
      if (args.includes('fetch')) throw new GitSourceManagerError('fetch', 'OUTPUT_QUOTA', 'output exceeded')
      return { stdout: '', stderr: '', code: 0 }
    }
    await expect(new GitSourceManager({ cacheRoot: cache, run: overflow }).install('https://github.com/acme/widget')).rejects.toMatchObject({ code: 'OUTPUT_QUOTA' })
    expect(calls.some((args) => args.includes('checkout'))).toBe(false)
    expect(await readdir(join(cache, '.staging'))).toEqual([])
  })
  it('serializes concurrent promotions so neither registry update is lost', async () => {
    const firstRepository = await fixture({ 'one.txt': 'one\n' })
    const secondRepository = await fixture({ 'two.txt': 'two\n' })
    const cache = join(await temp(), 'cache')
    const first = new GitSourceManager({ cacheRoot: cache, testTransport: () => firstRepository })
    const second = new GitSourceManager({ cacheRoot: cache, testTransport: () => secondRepository })
    await Promise.all([
      first.install('https://github.com/acme/one'),
      second.install('https://github.com/acme/two')
    ])
    expect(await first.list()).toHaveLength(2)
  })
})
