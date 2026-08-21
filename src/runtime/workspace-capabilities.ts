import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import type { ProjectRegistry } from '../main/project-registry'
import {
  ProjectIdSchema,
  ProjectRelativePathSchema,
  type ProjectId,
  type ProjectRelativePath,
} from '../shared/protocol'
import type { CapabilityInvocation } from '../shared/semantic-runtime'
import type { CapabilityResult } from './capability-runtime'

const DocumentIdSchema = z.string().min(1).max(256)
const ProjectInputSchema = z.object({ projectId: ProjectIdSchema }).passthrough()
const SearchInputSchema = z
  .object({
    projectId: ProjectIdSchema,
    query: z.string().min(1).max(512),
    documentIds: z.array(DocumentIdSchema).max(256).optional(),
  })
  .strict()
const ReadInputSchema = z
  .object({
    projectId: ProjectIdSchema,
    ranges: z
      .array(
        z
          .object({
            documentId: DocumentIdSchema,
            startLine: z.number().int().positive(),
            endLine: z.number().int().positive(),
          })
          .strict()
      )
      .min(1)
      .max(64),
  })
  .strict()
const PatchInputSchema = z
  .object({
    projectId: ProjectIdSchema,
    proposalId: z.string().min(1).max(128),
    edits: z
      .array(
        z
          .object({
            documentId: DocumentIdSchema,
            baseRevision: z.string().length(64).regex(/^[a-f0-9]+$/),
            startLine: z.number().int().positive(),
            endLine: z.number().int().positive(),
            oldText: z.string(),
            newText: z.string(),
          })
          .strict()
      )
      .min(1)
      .max(128),
  })
  .strict()
const DiagnosticsInputSchema = z
  .object({
    projectId: ProjectIdSchema,
    documentIds: z.array(DocumentIdSchema).min(1).max(256),
  })
  .strict()

export class WorkspaceCapabilityError extends Error {
  readonly retryable: boolean

  constructor(
    readonly code: string,
    message: string,
    retryable = false
  ) {
    super(message)
    this.name = 'WorkspaceCapabilityError'
    this.retryable = retryable
  }
}

export interface WorkspaceCapabilitiesOptions {
  readonly registry: ProjectRegistry
  readonly resolveDocument: (projectId: string, documentId: string) => string
  readonly documentIdForPath: (projectId: string, path: string) => string
  readonly diagnostics: (
    projectId: string,
    documentId: string
  ) => Promise<readonly { severity: string; message: string; line: number }[]>
}

function encoded(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value))
}

function revision(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new WorkspaceCapabilityError('cancelled', 'Capability was cancelled')
}

function symbolPattern(query: string): RegExp {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b(?:class|interface|type|function|const|let|var|enum|namespace)\\s+${escaped}\\b`)
}

export class WorkspaceCapabilities {
  constructor(private readonly options: WorkspaceCapabilitiesOptions) {}

  async execute(
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ): Promise<CapabilityResult> {
    assertActive(signal)
    if (invocation.capability === 'searchText' || invocation.capability === 'searchSymbol') {
      return this.search(invocation, signal)
    }
    if (invocation.capability === 'readRanges') return this.readRanges(invocation, signal)
    if (invocation.capability === 'applyPatch') return this.applyPatch(invocation, signal)
    if (invocation.capability === 'getDiagnostics') return this.getDiagnostics(invocation, signal)
    throw new WorkspaceCapabilityError('unsupported-capability', 'Capability is not a workspace v1 adapter')
  }

  private path(projectId: ProjectId, documentId: string): ProjectRelativePath {
    return ProjectRelativePathSchema.parse(this.options.resolveDocument(projectId, documentId))
  }

  private async search(
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ): Promise<CapabilityResult> {
    const input = SearchInputSchema.parse(invocation.input)
    const allowed = input.documentIds
      ? new Set(input.documentIds.map((documentId) => this.path(input.projectId, documentId)))
      : undefined
    const declaration = invocation.capability === 'searchSymbol' ? symbolPattern(input.query) : undefined
    const hits = (await this.options.registry.search(input.projectId, input.query))
      .filter((hit) => (!allowed || allowed.has(ProjectRelativePathSchema.parse(hit.path))) && (!declaration || declaration.test(hit.preview)))
      .map((hit) => ({
        documentId: this.options.documentIdForPath(input.projectId, hit.path),
        line: hit.line,
        preview: hit.preview,
      }))
    assertActive(signal)
    return {
      summary: `${hits.length} ${invocation.capability === 'searchSymbol' ? 'symbol' : 'text'} matches`,
      bytes: encoded(hits),
    }
  }

  private async readRanges(
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ): Promise<CapabilityResult> {
    const input = ReadInputSchema.parse(invocation.input)
    const ranges = []
    for (const range of input.ranges) {
      if (range.endLine < range.startLine) {
        throw new WorkspaceCapabilityError('invalid-range', 'Line range is reversed')
      }
      const text = await this.options.registry.read(
        input.projectId,
        this.path(input.projectId, range.documentId)
      )
      assertActive(signal)
      ranges.push({
        ...range,
        content: text.split(/\r?\n/).slice(range.startLine - 1, range.endLine).join('\n'),
      })
    }
    return { summary: `Read ${ranges.length} document ranges`, bytes: encoded(ranges) }
  }

  private async applyPatch(
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ): Promise<CapabilityResult> {
    const input = PatchInputSchema.parse(invocation.input)
    const grouped = new Map<string, typeof input.edits>()
    for (const edit of input.edits) {
      grouped.set(edit.documentId, [...(grouped.get(edit.documentId) ?? []), edit])
    }
    const receipts = []

    for (const [documentId, edits] of grouped) {
      const path = this.path(input.projectId, documentId)
      const current = await this.options.registry.read(input.projectId, path)
      const previousRevision = revision(current)
      if (edits.some((edit) => edit.baseRevision !== previousRevision)) {
        throw new WorkspaceCapabilityError(
          'stale-revision',
          `Document ${documentId} changed after the proposal`
        )
      }
      const lines = current.split(/\r?\n/)
      for (const edit of [...edits].sort((left, right) => right.startLine - left.startLine)) {
        if (edit.endLine < edit.startLine) {
          throw new WorkspaceCapabilityError('invalid-range', 'Patch line range is reversed')
        }
        const selected = lines.slice(edit.startLine - 1, edit.endLine).join('\n')
        if (selected !== edit.oldText) {
          throw new WorkspaceCapabilityError('patch-conflict', 'Patch oldText does not match')
        }
        lines.splice(edit.startLine - 1, edit.endLine - edit.startLine + 1, ...edit.newText.split('\n'))
      }
      assertActive(signal)
      const next = lines.join('\n')
      await writeFile(await this.options.registry.resolvePath(input.projectId, path), next, 'utf8')
      receipts.push({ documentId, previousRevision, revision: revision(next) })
    }
    return { summary: `Applied ${receipts.length} document patches`, bytes: encoded(receipts) }
  }

  private async getDiagnostics(
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ): Promise<CapabilityResult> {
    const input = DiagnosticsInputSchema.parse(invocation.input)
    const results = []
    for (const documentId of input.documentIds) {
      this.path(input.projectId, documentId)
      results.push({
        documentId,
        diagnostics: await this.options.diagnostics(input.projectId, documentId),
      })
      assertActive(signal)
    }
    return { summary: `Collected diagnostics for ${results.length} documents`, bytes: encoded(results) }
  }
}
