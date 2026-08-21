import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { extname, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type {
  FileDiff,
  FileNode,
  GitChange,
  GitChangesResult,
  SearchHit,
  TerminalRunResult
} from '../shared/types'

const execFileAsync = promisify(execFile)
const IGNORED = new Set([
  '.git', '.cache', '.idea', '.next', '.nuxt', '.parcel-cache', '.pnpm-store', '.turbo', '.venv', '.vscode', '.yarn',
  'build', 'coverage', 'dist', 'DerivedData', 'node_modules', 'out', 'target', 'vendor', 'venv'
])
const TREE_ENTRY_LIMIT = 1_800
const TREE_DIRECTORY_CHILD_LIMIT = 900
const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.json', '.md', '.css', '.scss', '.html',
  '.py', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.cpp', '.h',
  '.yml', '.yaml', '.toml', '.sh'
])
const GIT_TIMEOUT_MS = 5_000
const GIT_MAX_BUFFER_BYTES = 1_000_000
const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? process.env.Path,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  GIT_PAGER: 'cat',
  PAGER: 'cat',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C'
}
const UNMERGED_STATUS_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

export type WorkspaceErrorCode = 'git-unavailable' | 'git-timeout'

export class WorkspaceError extends Error {
  constructor(readonly code: WorkspaceErrorCode, message: string) {
    super(message)
    this.name = 'WorkspaceError'
  }
}

function gitWorkspaceError(error: unknown): WorkspaceError {
  const execution = error as { code?: unknown; killed?: unknown; signal?: unknown }
  if (execution.killed === true || execution.signal === 'SIGTERM') {
    return new WorkspaceError('git-timeout', 'Git status timed out.')
  }
  return new WorkspaceError('git-unavailable', 'Git status is unavailable.')
}

function isNotRepositoryError(error: unknown): boolean {
  const stderr = (error as { stderr?: unknown }).stderr
  return typeof stderr === 'string' &&
    (stderr.includes('not a git repository') || stderr.includes('must be run in a work tree'))
}

function gitStatus(changeCode: string): GitChange['status'] {
  if (UNMERGED_STATUS_CODES.has(changeCode) || changeCode.includes('U')) return 'conflicted'
  if (changeCode === '??') return 'untracked'
  if (changeCode.includes('R')) return 'renamed'
  if (changeCode.includes('C')) return 'copied'
  if (changeCode.includes('A')) return 'added'
  if (changeCode.includes('D')) return 'deleted'
  return 'modified'
}

function malformedGitStatus(): never {
  throw new WorkspaceError('git-unavailable', 'Git status output is unavailable.')
}

function parseGitChanges(stdout: string): GitChangesResult {
  if (!stdout) return { status: 'clean', changes: [] }

  const records = stdout.split('\0')
  if (records.pop() !== '') return malformedGitStatus()

  const changes: GitChange[] = []
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!
    if (record.length < 4 || record[2] !== ' ') return malformedGitStatus()

    const code = record.slice(0, 2)
    const path = record.slice(3)
    const isUntracked = code === '??'
    const isOrdinary = /^[ MADRC]{2}$/.test(code) && code !== '  '
    const isUnmerged = UNMERGED_STATUS_CODES.has(code)
    if (!path || (!isUntracked && !isOrdinary && !isUnmerged)) return malformedGitStatus()

    const renamedOrCopied = code.includes('R') || code.includes('C')
    const previousPath = renamedOrCopied ? records[++index] : undefined
    if (renamedOrCopied && !previousPath) return malformedGitStatus()

    changes.push({
      path,
      ...(previousPath === undefined ? {} : { previousPath }),
      status: gitStatus(code),
      additions: 0,
      deletions: 0
    })
  }
  return { status: 'changes', changes }
}

function safePath(root: string, input: string): string {
  const target = resolve(root, input)
  const normalizedRoot = resolve(root)
  if (target !== normalizedRoot && !target.startsWith(`${normalizedRoot}${sep}`)) {
    throw new Error('프로젝트 바깥 경로에는 접근할 수 없습니다.')
  }
  return target
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`)
}

function sameFile(left: { dev: number | bigint; ino: number | bigint }, right: { dev: number | bigint; ino: number | bigint }): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

interface TreeBudget { remaining: number }

export async function buildTree(root: string): Promise<FileNode[]> {
  return buildTreeAt(root, root, 0, { remaining: TREE_ENTRY_LIMIT })
}

async function buildTreeAt(root: string, current: string, depth: number, budget: TreeBudget): Promise<FileNode[]> {
  if (depth > 8) return []
  const canonicalRoot = await realpath(root)
  const lexicalCurrent = safePath(root, current)
  const before = await lstat(lexicalCurrent)
  if (before.isSymbolicLink() || !before.isDirectory()) return []
  const canonicalBefore = await realpath(lexicalCurrent)
  if (!isInside(canonicalRoot, canonicalBefore)) throw new Error('프로젝트 바깥 경로에는 접근할 수 없습니다.')
  const entries = await readdir(lexicalCurrent, { withFileTypes: true })
  const after = await lstat(lexicalCurrent)
  const canonicalAfter = await realpath(lexicalCurrent)
  if (!sameFile(before, after) || canonicalAfter !== canonicalBefore || !isInside(canonicalRoot, canonicalAfter)) {
    throw new Error('프로젝트 디렉터리가 탐색 중 변경되었습니다.')
  }
  const nodes: FileNode[] = []

  let directoryEntries = 0
  for (const entry of entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
    return a.name.localeCompare(b.name)
  })) {
    if (budget.remaining <= 0 || directoryEntries >= TREE_DIRECTORY_CHILD_LIMIT) break
    if (IGNORED.has(entry.name) || entry.name.startsWith('.DS_Store')) continue
    const absolute = safePath(root, resolve(lexicalCurrent, entry.name))
    const info = await lstat(absolute)
    if (info.isSymbolicLink()) continue
    const path = relative(root, absolute)
    budget.remaining -= 1
    directoryEntries += 1
    if (info.isDirectory()) {
      nodes.push({
        name: entry.name,
        path,
        kind: 'directory',
        children: await buildTreeAt(root, absolute, depth + 1, budget)
      })
    } else if (info.isFile()) {
      nodes.push({ name: entry.name, path, kind: 'file' })
    }
  }
  return nodes
}

export async function readProjectFile(root: string, path: string): Promise<string> {
  const canonicalRoot = await realpath(root)
  const target = safePath(root, path)
  const before = await lstat(target)
  if (before.isSymbolicLink() || !before.isFile()) throw new Error('일반 파일만 읽을 수 있습니다.')
  const canonicalBefore = await realpath(target)
  if (!isInside(canonicalRoot, canonicalBefore)) throw new Error('프로젝트 바깥 경로에는 접근할 수 없습니다.')

  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    const after = await lstat(target)
    const canonicalAfter = await realpath(target)
    if (!opened.isFile() || opened.size > 2_000_000) throw new Error('이 파일은 텍스트 보기 한도를 초과합니다.')
    if (!sameFile(before, opened) || !sameFile(opened, after) || canonicalAfter !== canonicalBefore || !isInside(canonicalRoot, canonicalAfter)) {
      throw new Error('프로젝트 파일이 읽는 동안 변경되었습니다.')
    }
    return handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}
function flattenFiles(nodes: FileNode[]): string[] {
  return nodes.flatMap((node) =>
    node.kind === 'directory' ? flattenFiles(node.children ?? []) : [node.path]
  )
}

export async function searchProject(root: string, query: string): Promise<SearchHit[]> {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return []
  const files = flattenFiles(await buildTree(root)).filter((path) =>
    TEXT_EXTENSIONS.has(extname(path).toLocaleLowerCase())
  )
  const hits: SearchHit[] = []

  for (const path of files) {
    if (hits.length >= 200) break
    let text: string
    try {
      text = await readProjectFile(root, path)
    } catch {
      continue
    }
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (line.toLocaleLowerCase().includes(normalized)) {
        hits.push({ path, line: index + 1, preview: line.trim().slice(0, 220) })
        if (hits.length >= 200) break
      }
    }
  }
  return hits
}

export async function gitChanges(root: string): Promise<GitChangesResult> {
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1', '-z'], {
      cwd: root,
      env: GIT_ENV,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES
    })
    return parseGitChanges(stdout)
  } catch (error) {
    if (isNotRepositoryError(error)) return { status: 'not-repository', changes: [] }
    if (error instanceof WorkspaceError) throw error
    throw gitWorkspaceError(error)
  }
}

export async function fileDiff(root: string, path: string): Promise<FileDiff> {
  const newText = await readProjectFile(root, path).catch(() => '')
  try {
    const { stdout } = await execFileAsync('git', ['show', `HEAD:${path}`], { cwd: root })
    return { path, oldText: stdout, newText }
  } catch {
    return { path, oldText: '', newText }
  }
}

export async function runProjectCommand(root: string, command: string, timeoutMs = 30_000): Promise<TerminalRunResult> {
  const started = performance.now()
  const shell = process.env.SHELL || '/bin/zsh'
  try {
    const { stdout, stderr } = await execFileAsync(shell, ['-lc', command], {
      cwd: root,
      env: { ...process.env, TERM: 'xterm-256color', FORCE_COLOR: '0' },
      timeout: timeoutMs,
      maxBuffer: 262_144
    })
    return { command, exitCode: 0, stdout, stderr, durationMs: performance.now() - started, timedOut: false }
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: string | number; killed?: boolean }
    const timedOut = error.killed === true || error.code === 'ETIMEDOUT'
    return {
      command,
      exitCode: typeof error.code === 'number' ? error.code : null,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? error.message,
      durationMs: performance.now() - started,
      timedOut
    }
  }
}
