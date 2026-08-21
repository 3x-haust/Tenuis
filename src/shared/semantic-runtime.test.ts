import { describe, expect, it } from 'vitest'
import * as protocol from './protocol'

type SemanticRuntimeApi = {
  readonly SemanticOutputSchema: {
    safeParse: (value: unknown) => { readonly success: boolean }
    parse: (value: unknown) => unknown
  }
  readonly compileSemanticOutput: (
    output: unknown,
    context: { readonly projectId: string; readonly turnId: string }
  ) => {
    readonly kind: string
    readonly invocations: readonly {
      readonly capability: string
      readonly risk: string
      readonly cache: string
      readonly timeoutMs: number
      readonly maxAttempts: number
      readonly idempotencyKey: string
      readonly input: Readonly<Record<string, unknown>>
    }[]
  }
}

function semanticRuntime(): SemanticRuntimeApi {
  const api = protocol as unknown as Partial<SemanticRuntimeApi>
  expect(api.SemanticOutputSchema, 'semantic output schema must exist').toBeDefined()
  expect(api.compileSemanticOutput, 'semantic compiler must exist').toBeTypeOf('function')
  if (!api.SemanticOutputSchema || !api.compileSemanticOutput) {
    throw new Error('semantic runtime API must exist')
  }
  return api as SemanticRuntimeApi
}

const context = { projectId: 'project-1', turnId: 'turn-1' }

describe('semantic runtime contract', () => {
  it('rejects runtime-owned fields from model output', () => {
    const { SemanticOutputSchema } = semanticRuntime()
    const base = {
      kind: 'intent',
      payload: { kind: 'search', mode: 'text', query: 'createSession' },
    }

    expect(SemanticOutputSchema.safeParse(base).success).toBe(true)
    for (const [field, value] of [
      ['path', '/tmp/private'],
      ['command', 'rm -rf /'],
      ['capability', 'applyPatch'],
      ['timeoutMs', 60_000],
      ['retries', 10],
      ['permission', 'allow'],
    ] as const) {
      expect(
        SemanticOutputSchema.safeParse({
          ...base,
          payload: { ...base.payload, [field]: value },
        }).success,
        field
      ).toBe(false)
    }
  })

  it.each([
    [
      { kind: 'intent', payload: { kind: 'search', mode: 'text', query: 'runtime.ready' } },
      'searchText',
    ],
    [
      { kind: 'intent', payload: { kind: 'search', mode: 'symbol', query: 'RuntimeSupervisor' } },
      'searchSymbol',
    ],
    [
      {
        kind: 'intent',
        payload: {
          kind: 'read',
          ranges: [{ documentId: 'document-1', startLine: 4, endLine: 12 }],
        },
      },
      'readRanges',
    ],
    [
      {
        kind: 'patchProposal',
        payload: {
          proposalId: 'proposal-1',
          edits: [
            {
              documentId: 'document-1',
              baseRevision: 'revision-1',
              startLine: 4,
              endLine: 5,
              oldText: 'before',
              newText: 'after',
            },
          ],
        },
      },
      'applyPatch',
    ],
    [
      { kind: 'intent', payload: { kind: 'diagnose', documentIds: ['document-1'] } },
      'getDiagnostics',
    ],
  ])('compiles semantic output into code-owned capability %s', (output, capability) => {
    const recipe = semanticRuntime().compileSemanticOutput(output, context)

    expect(recipe.invocations).toHaveLength(1)
    expect(recipe.invocations[0]?.capability).toBe(capability)
    expect(recipe.invocations[0]?.timeoutMs).toBeGreaterThan(0)
    expect(recipe.invocations[0]?.maxAttempts).toBeGreaterThan(0)
    expect(recipe.invocations[0]?.input).not.toHaveProperty('path')
    expect(recipe.invocations[0]?.input).not.toHaveProperty('command')
  })

  it('derives deterministic policy and idempotency metadata in code', () => {
    const api = semanticRuntime()
    const output = {
      kind: 'patchProposal',
      payload: {
        proposalId: 'proposal-1',
        edits: [
          {
            documentId: 'document-1',
            baseRevision: 'revision-1',
            startLine: 1,
            endLine: 1,
            oldText: 'before',
            newText: 'after',
          },
        ],
      },
    }

    const first = api.compileSemanticOutput(output, context)
    const second = api.compileSemanticOutput(output, context)

    expect(second).toEqual(first)
    expect(first.kind).toBe('modify')
    expect(first.invocations[0]).toMatchObject({
      capability: 'applyPatch',
      risk: 'write',
      cache: 'bypass',
      maxAttempts: 1,
    })
    expect(first.invocations[0]?.idempotencyKey).toMatch(/^inv_[a-f0-9]{8}$/)
  })

  it('rejects malformed semantic payloads before recipe compilation', () => {
    const api = semanticRuntime()

    expect(() =>
      api.compileSemanticOutput(
        {
          kind: 'intent',
          payload: { kind: 'read', ranges: [{ documentId: '../secret', startLine: 0, endLine: 3 }] },
        },
        context
      )
    ).toThrow()
  })
})
