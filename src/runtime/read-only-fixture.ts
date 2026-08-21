import { z } from 'zod'

const DocumentSchema = z.object({
  documentId: z.string().min(1).max(128),
  text: z.string().max(1_000_000),
}).strict()
const DocumentsSchema = z.array(DocumentSchema).min(1).max(128)
const LimitSchema = z.number().int().min(1).max(1_000)

export const ReadOnlyFixtureRequestSchema = z.discriminatedUnion('capability', [
  z.object({
    capability: z.enum(['searchText', 'searchSymbol']),
    input: z.object({
      documents: DocumentsSchema,
      query: z.string().min(1).max(1_024),
      limit: LimitSchema,
    }).strict(),
  }).strict(),
  z.object({
    capability: z.literal('readRanges'),
    input: z.object({
      documents: DocumentsSchema,
      ranges: z.array(z.object({
        documentId: z.string().min(1).max(128),
        startLine: z.number().int().positive(),
        endLine: z.number().int().positive(),
      }).strict().refine(({ startLine, endLine }) => endLine >= startLine)).min(1).max(256),
    }).strict(),
  }).strict(),
  z.object({
    capability: z.literal('getDiagnostics'),
    input: z.object({
      diagnostics: z.array(z.object({
        documentId: z.string().min(1).max(128),
        line: z.number().int().positive(),
        severity: z.enum(['error', 'warning', 'information']),
        message: z.string().min(1).max(4_096),
      }).strict()).max(1_000),
    }).strict(),
  }).strict(),
])

export type ReadOnlyFixtureRequest = z.infer<typeof ReadOnlyFixtureRequestSchema>

const TextMatchSchema = z.object({
  documentId: z.string(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  preview: z.string(),
}).strict()
const SymbolMatchSchema = z.object({
  documentId: z.string(),
  line: z.number().int().positive(),
  name: z.string(),
  declaration: z.string(),
}).strict()
const RangeSchema = z.object({
  documentId: z.string(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  text: z.string(),
}).strict()
const DiagnosticSchema = z.object({
  documentId: z.string(),
  line: z.number().int().positive(),
  severity: z.enum(['error', 'warning', 'information']),
  message: z.string(),
}).strict()
export const ReadOnlyFixtureOutputSchema = z.union([
  z.object({ matches: z.array(TextMatchSchema) }).strict(),
  z.object({ symbols: z.array(SymbolMatchSchema) }).strict(),
  z.object({ documents: z.array(RangeSchema) }).strict(),
  z.object({ diagnostics: z.array(DiagnosticSchema) }).strict(),
])

export type FixtureExecutionResult =
  | { readonly status: 'succeeded'; readonly durationUs: number; readonly output: unknown }
  | {
      readonly status: 'failed' | 'timed-out' | 'cancelled'
      readonly durationUs: number
      readonly error: { readonly code: string; readonly summary: string }
    }

function execute(request: ReadOnlyFixtureRequest): unknown {
  if (request.capability === 'searchText') {
    const query = request.input.query.toLocaleLowerCase()
    const matches = []
    for (const document of request.input.documents) {
      for (const [index, line] of document.text.split('\n').entries()) {
        const column = line.toLocaleLowerCase().indexOf(query)
        if (column < 0) continue
        matches.push({
          documentId: document.documentId,
          line: index + 1,
          column: column + 1,
          preview: line,
        })
        if (matches.length >= request.input.limit) return { matches }
      }
    }
    return { matches }
  }
  if (request.capability === 'searchSymbol') {
    const symbols = []
    const pattern = /\b(?:class|function|const|let|var|interface|type|def)\s+([A-Za-z_]\w*)/g
    for (const document of request.input.documents) {
      for (const [index, line] of document.text.split('\n').entries()) {
        pattern.lastIndex = 0
        for (const match of line.matchAll(pattern)) {
          const name = match[1]!
          if (!name.toLocaleLowerCase().includes(request.input.query.toLocaleLowerCase())) continue
          symbols.push({
            documentId: document.documentId,
            line: index + 1,
            name,
            declaration: line.trim(),
          })
          if (symbols.length >= request.input.limit) return { symbols }
        }
      }
    }
    return { symbols }
  }
  if (request.capability === 'readRanges') {
    const byId = new Map(request.input.documents.map((document) => [document.documentId, document]))
    return {
      documents: request.input.ranges.map((range) => {
        const document = byId.get(range.documentId)
        if (!document) throw new Error('fixture document is unavailable')
        const lines = document.text.split('\n')
        return {
          ...range,
          text: lines.slice(range.startLine - 1, range.endLine).join('\n'),
        }
      }),
    }
  }
  if (request.capability === 'getDiagnostics') {
    return { diagnostics: request.input.diagnostics.map((diagnostic) => ({ ...diagnostic })) }
  }
  throw new Error('unsupported read-only fixture capability')
}

export function executeTypeScriptFixture(input: unknown): FixtureExecutionResult {
  const started = performance.now()
  try {
    const request = ReadOnlyFixtureRequestSchema.parse(input)
    const output = ReadOnlyFixtureOutputSchema.parse(execute(request))
    return { status: 'succeeded', durationUs: Math.round((performance.now() - started) * 1_000), output }
  } catch {
    return {
      status: 'failed',
      durationUs: Math.round((performance.now() - started) * 1_000),
      error: { code: 'invalid-fixture', summary: 'Read-only capability fixture is invalid.' },
    }
  }
}
