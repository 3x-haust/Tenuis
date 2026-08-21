import { describe, expect, it } from 'vitest'
import {
  isApprovalModeDowngrade,
  mostRestrictiveApprovalMode,
  requiresTrustedPatchApproval
} from './permission-policy'

describe('requiresTrustedPatchApproval', () => {
  it('keeps each advertised approval mode behavior distinct', () => {
    expect(requiresTrustedPatchApproval('direct', ['src/main/index.ts'])).toBe(false)
    expect(requiresTrustedPatchApproval('show', ['src/main/index.ts'])).toBe(false)
    expect(requiresTrustedPatchApproval('approve', ['src/renderer/src/App.tsx'])).toBe(false)
    expect(requiresTrustedPatchApproval('approve', ['src/main/index.ts'])).toBe(true)
    expect(requiresTrustedPatchApproval('approve-write', ['src/renderer/src/App.tsx'])).toBe(true)
  })

  it('recognizes renderer requests that weaken the trusted approval baseline', () => {
    expect(isApprovalModeDowngrade('approve-write', 'direct')).toBe(true)
    expect(isApprovalModeDowngrade('approve', 'show')).toBe(true)
    expect(isApprovalModeDowngrade('show', 'approve')).toBe(false)
    expect(mostRestrictiveApprovalMode('show', 'approve-write')).toBe('approve-write')
  })
})
