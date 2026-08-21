import { z } from 'zod'

const IdentifierSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
const DocumentIdSchema = IdentifierSchema
const LineSchema = z.number().int().positive().max(10_000_000)

const SearchIntentSchema = z
  .object({
    kind: z.literal('search'),
    mode: z.enum(['text', 'symbol']),
    query: z.string().min(1).max(512),
    documentIds: z.array(DocumentIdSchema).max(256).optional(),
  })
  .strict()

const ReadIntentSchema = z
  .object({
    kind: z.literal('read'),
    ranges: z
      .array(
        z
          .object({
            documentId: DocumentIdSchema,
            startLine: LineSchema,
            endLine: LineSchema,
          })
          .strict()
          .refine((range) => range.endLine >= range.startLine, 'endLine must not precede startLine')
      )
      .min(1)
      .max(64),
  })
  .strict()

const DiagnoseIntentSchema = z
  .object({
    kind: z.literal('diagnose'),
    documentIds: z.array(DocumentIdSchema).min(1).max(256),
  })
  .strict()

export const IntentSchema = z.discriminatedUnion('kind', [
  SearchIntentSchema,
  ReadIntentSchema,
  DiagnoseIntentSchema,
])

const PatchEditSchema = z
  .object({
    documentId: DocumentIdSchema,
    baseRevision: IdentifierSchema,
    startLine: LineSchema,
    endLine: LineSchema,
    oldText: z.string().max(1_000_000),
    newText: z.string().max(1_000_000),
  })
  .strict()
  .refine((edit) => edit.endLine >= edit.startLine, 'endLine must not precede startLine')

export const PatchProposalSchema = z
  .object({
    proposalId: IdentifierSchema,
    edits: z.array(PatchEditSchema).min(1).max(128),
  })
  .strict()

export const SemanticOutputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('intent'), payload: IntentSchema }).strict(),
  z.object({ kind: z.literal('patchProposal'), payload: PatchProposalSchema }).strict(),
])

export type SemanticOutput = z.infer<typeof SemanticOutputSchema>
export type CapabilityName =
  | 'searchText'
  | 'searchSymbol'
  | 'readRanges'
  | 'applyPatch'
  | 'getDiagnostics'
export type CapabilityRisk = 'read' | 'write'
export type CapabilityCachePolicy = 'revision' | 'bypass'

export interface CapabilityInvocation {
  readonly capability: CapabilityName
  readonly risk: CapabilityRisk
  readonly cache: CapabilityCachePolicy
  readonly timeoutMs: number
  readonly maxAttempts: number
  readonly idempotencyKey: string
  readonly input: Readonly<Record<string, unknown>>
}

export interface SemanticRecipe {
  readonly kind: 'inspect' | 'read' | 'modify' | 'verify'
  readonly invocations: readonly CapabilityInvocation[]
}

export interface SemanticCompileContext {
  readonly projectId: string
  readonly turnId: string
}

const CAPABILITY_POLICY: Readonly<
  Record<
    CapabilityName,
    Pick<CapabilityInvocation, 'risk' | 'cache' | 'timeoutMs' | 'maxAttempts'>
  >
> = {
  searchText: { risk: 'read', cache: 'revision', timeoutMs: 5_000, maxAttempts: 2 },
  searchSymbol: { risk: 'read', cache: 'revision', timeoutMs: 5_000, maxAttempts: 2 },
  readRanges: { risk: 'read', cache: 'revision', timeoutMs: 5_000, maxAttempts: 2 },
  applyPatch: { risk: 'write', cache: 'bypass', timeoutMs: 10_000, maxAttempts: 1 },
  getDiagnostics: { risk: 'read', cache: 'revision', timeoutMs: 15_000, maxAttempts: 1 },
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
    .join(',')}}`
}

function invocationId(value: unknown): string {
  let hash = 0x811c9dc5
  for (const character of stableSerialize(value)) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193)
  }
  return `inv_${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function createInvocation(
  capability: CapabilityName,
  context: SemanticCompileContext,
  input: Readonly<Record<string, unknown>>
): CapabilityInvocation {
  return {
    capability,
    ...CAPABILITY_POLICY[capability],
    idempotencyKey: invocationId({ capability, context, input }),
    input,
  }
}

export function compileSemanticOutput(
  candidate: unknown,
  context: SemanticCompileContext
): SemanticRecipe {
  const output = SemanticOutputSchema.parse(candidate)
  if (output.kind === 'patchProposal') {
    return {
      kind: 'modify',
      invocations: [
        createInvocation('applyPatch', context, {
          projectId: context.projectId,
          proposalId: output.payload.proposalId,
          edits: output.payload.edits,
        }),
      ],
    }
  }

  if (output.payload.kind === 'search') {
    const capability = output.payload.mode === 'text' ? 'searchText' : 'searchSymbol'
    return {
      kind: 'inspect',
      invocations: [
        createInvocation(capability, context, {
          projectId: context.projectId,
          query: output.payload.query,
          documentIds: output.payload.documentIds,
        }),
      ],
    }
  }
  if (output.payload.kind === 'read') {
    return {
      kind: 'read',
      invocations: [
        createInvocation('readRanges', context, {
          projectId: context.projectId,
          ranges: output.payload.ranges,
        }),
      ],
    }
  }
  return {
    kind: 'verify',
    invocations: [
      createInvocation('getDiagnostics', context, {
        projectId: context.projectId,
        documentIds: output.payload.documentIds,
      }),
    ],
  }
}
