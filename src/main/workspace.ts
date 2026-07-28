import { execFile, spawn } from 'node:child_process'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type {
  FileDiff,
  FileNode,
  GitChange,
  SearchHit,
  TerminalResult
} from '../shared/types'

const execFileAsync = promisify(execFile)
const IGNORED = new Set(['.git', 'node_modules', 'out', 'dist', 'coverage', '.next'])
const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.json',
  '.md',
  '.css',
  '.scss',
  '.html',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.cpp',
  '.h',
  '.yml',
  '.yaml',
  '.toml',
  '.sh'
])

function safePath(root: string, input: string): string {
  const target = resolve(root, input)
  const normalizedRoot = resolve(root)
  if (target !== normalizedRoot && !target.startsWith(`${normalizedRoot}${sep}`)) {
    throw new Error('프로젝트 바깥 경로에는 접근할 수 없습니다.')
  }
  return target
}

export async function buildTree(root: string, current = root, depth = 0): Promise<FileNode[]> {
  if (depth > 8) return []
  const entries = await readdir(current, { withFileTypes: true })
  const nodes: FileNode[] = []

  for (const entry of entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
    return a.name.localeCompare(b.name)
  })) {
    if (IGNORED.has(entry.name) || entry.name.startsWith('.DS_Store')) continue
    const absolute = safePath(root, resolve(current, entry.name))
    const path = relative(root, absolute)
    if (entry.isDirectory()) {
      nodes.push({
        name: entry.name,
        path,
        kind: 'directory',
        children: await buildTree(root, absolute, depth + 1)
      })
    } else {
      nodes.push({ name: entry.name, path, kind: 'file' })
    }
  }
  return nodes
}

export async function readProjectFile(root: string, path: string): Promise<string> {
  const target = safePath(root, path)
  const info = await stat(target)
  if (!info.isFile() || info.size > 2_000_000) throw new Error('이 파일은 텍스트 보기 한도를 초과합니다.')
  return readFile(target, 'utf8')
}

export async function writeProjectFile(root: string, path: string, content: string): Promise<void> {
  const target = safePath(root, path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, 'utf8')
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

export async function gitChanges(root: string): Promise<GitChange[]> {
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1'], { cwd: root })
    return stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const code = line.slice(0, 2)
        const rawPath = line.slice(3)
        const path = rawPath.includes(' -> ') ? rawPath.split(' -> ')[1]! : rawPath
        const status: GitChange['status'] =
          code === '??'
            ? 'untracked'
            : code.includes('A')
              ? 'added'
              : code.includes('D')
                ? 'deleted'
                : code.includes('R')
                  ? 'renamed'
                  : 'modified'
        return { path, status, additions: 0, deletions: 0 }
      })
  } catch {
    return []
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

export async function runCommand(root: string, command: string): Promise<TerminalResult> {
  safePath(root, '.')
  return new Promise((resolveResult) => {
    const child = spawn('/bin/zsh', ['-lc', command], {
      cwd: root,
      env: { ...process.env, TERM: 'dumb', NO_COLOR: '1' }
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), 120_000)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveResult({ command, stdout, stderr, exitCode: code ?? 1 })
    })
  })
}

export async function projectSnapshot(root: string, maxCharacters = 60_000): Promise<string> {
  const tree = await buildTree(root)
  const files = flattenFiles(tree)
    .filter((path) => TEXT_EXTENSIONS.has(extname(path).toLocaleLowerCase()))
    .slice(0, 120)
  const sections = [`Files:\n${files.join('\n')}`]
  let total = sections[0]!.length

  for (const path of files) {
    if (total >= maxCharacters) break
    try {
      const content = await readProjectFile(root, path)
      const section = `\n\n--- ${path} ---\n${content.slice(0, 12_000)}`
      sections.push(section)
      total += section.length
    } catch {}
  }
  return sections.join('').slice(0, maxCharacters)
}

export function createProject(path: string) {
  return {
    id: crypto.randomUUID(),
    name: basename(path),
    path,
    openedAt: new Date().toISOString(),
    rules: '',
    excludedPaths: [],
    validationCommands: []
  }
}
