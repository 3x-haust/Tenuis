import type { Task } from '../shared/types'

const IMPORTANT_PATH = /^(?:\.github\/workflows\/|scripts\/|src\/main\/|src\/preload\/)|(?:^|\/)(?:package(?:-lock)?\.json|electron-builder\.[^.]+)$/u
const APPROVAL_MODE_RANK: Record<Task['approvalMode'], number> = {
  direct: 0,
  show: 1,
  approve: 2,
  'approve-write': 3,
}

export function isApprovalModeDowngrade(
  current: Task['approvalMode'],
  requested: Task['approvalMode']
): boolean {
  return APPROVAL_MODE_RANK[requested] < APPROVAL_MODE_RANK[current]
}

export function mostRestrictiveApprovalMode(
  left: Task['approvalMode'],
  right: Task['approvalMode']
): Task['approvalMode'] {
  return APPROVAL_MODE_RANK[left] >= APPROVAL_MODE_RANK[right] ? left : right
}

export function requiresTrustedPatchApproval(
  mode: Task['approvalMode'],
  changedFiles: readonly string[]
): boolean {
  if (mode === 'approve-write') return true
  if (mode !== 'approve') return false
  return changedFiles.length > 1 || changedFiles.some((path) => IMPORTANT_PATH.test(path))
}
