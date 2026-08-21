import { describe, expect, it } from 'vitest'
import { requiresTrustedPatchApproval } from './permission-policy'

describe('requiresTrustedPatchApproval', () => {
  it('keeps each advertised approval mode behavior distinct', () => {
    expect(requiresTrustedPatchApproval('direct', ['src/main/index.ts'])).toBe(false)
    expect(requiresTrustedPatchApproval('show', ['src/main/index.ts'])).toBe(false)
    expect(requiresTrustedPatchApproval('approve', ['src/renderer/src/App.tsx'])).toBe(false)
    expect(requiresTrustedPatchApproval('approve', ['src/main/index.ts'])).toBe(true)
    expect(requiresTrustedPatchApproval('approve-write', ['src/renderer/src/App.tsx'])).toBe(true)
  })
})
