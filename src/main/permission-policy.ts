import type { Task } from '../shared/types'

const IMPORTANT_PATH = /^(?:\.github\/workflows\/|scripts\/|src\/main\/|src\/preload\/)|(?:^|\/)(?:package(?:-lock)?\.json|electron-builder\.[^.]+)$/u

export function requiresTrustedPatchApproval(
  mode: Task['approvalMode'],
  changedFiles: readonly string[]
): boolean {
  if (mode === 'approve-write') return true
  if (mode !== 'approve') return false
  return changedFiles.length > 1 || changedFiles.some((path) => IMPORTANT_PATH.test(path))
}
