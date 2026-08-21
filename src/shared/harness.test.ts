import { describe, expect, it } from 'vitest'
import { DEFAULT_STATE } from './defaults'
import {
  approximateTokens,
  buildExecutionContext,
  SYSTEM_HARNESS
} from './harness'
import * as harnessModule from './harness'

type HarnessBudgetReceipt = {
  readonly method: 'utf8-byte-upper-bound-v1'
  readonly tokenLimit: number
  readonly conservativeTokens: number
  readonly utf8Bytes: number
  readonly sha256: string
  readonly withinBudget: boolean
}

async function measure(text: string, tokenLimit = 5000): Promise<HarnessBudgetReceipt> {
  const measureHarnessBudget = (
    harnessModule as unknown as {
      measureHarnessBudget?: (input: string, limit?: number) => Promise<HarnessBudgetReceipt>
    }
  ).measureHarnessBudget
  expect(measureHarnessBudget, 'harness budget measurer must exist').toBeTypeOf('function')
  if (!measureHarnessBudget) throw new Error('harness budget measurer must exist')
  return measureHarnessBudget(text, tokenLimit)
}

describe('agent harness', () => {
  it('keeps the semantic-only harness below 5K with a conservative receipt', async () => {
    const receipt = await measure(SYSTEM_HARNESS)

    expect(receipt).toEqual({
      method: 'utf8-byte-upper-bound-v1',
      tokenLimit: 5000,
      conservativeTokens: Buffer.byteLength(SYSTEM_HARNESS, 'utf8'),
      utf8Bytes: Buffer.byteLength(SYSTEM_HARNESS, 'utf8'),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      withinBudget: true
    })
    expect(approximateTokens(SYSTEM_HARNESS)).toBe(receipt.conservativeTokens)
    expect(SYSTEM_HARNESS).toMatch(/intent|patchProposal/)
    expect(SYSTEM_HARNESS).toContain("3xhaustDesktop's semantic planning engine")
    expect(SYSTEM_HARNESS).not.toMatch(/read_file|apply_patch|\bbash\b|shell command/i)
  })

  it('counts multilingual UTF-8 conservatively and reports over-budget input', async () => {
    const text = '가🙂a'
    expect(approximateTokens(text)).toBe(Buffer.byteLength(text, 'utf8'))
    await expect(measure(text, Buffer.byteLength(text, 'utf8') - 1)).resolves.toMatchObject({
      conservativeTokens: Buffer.byteLength(text, 'utf8'),
      withinBudget: false
    })
  })

  it('rejects invalid token limits instead of producing misleading receipts', async () => {
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(measure('harness', limit)).rejects.toThrow(/limit/i)
    }
  })

  it('adds enabled skills and scoped memory without bloating the harness', () => {
    const state = structuredClone(DEFAULT_STATE)
    state.skills = [
      {
        id: 'skill-review',
        name: 'Focused review',
        description: 'Review only changed code',
        instructions: 'Prioritize correctness findings.',
        enabled: true
      }
    ]
    state.memories = [
      {
        id: 'memory-project',
        scope: 'project',
        projectId: 'project-1',
        content: 'Use npm for package commands.',
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ]

    const context = buildExecutionContext(state, 'project-1', 'src/main.ts changed')

    expect(context).toContain('Focused review')
    expect(context).toContain('Use npm for package commands.')
    expect(context).toContain('src/main.ts changed')
  })
})
