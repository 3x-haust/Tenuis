import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CapabilityInvocation } from '../shared/semantic-runtime'
import { ProjectRegistry } from '../main/project-registry'
import * as capabilityModule from './capability-cache'

type WorkspaceCapabilitiesInstance = {
  readonly execute: (
    invocation: CapabilityInvocation,
    signal: AbortSignal
  ) => Promise<{ readonly summary: string; readonly bytes: Uint8Array }>
}

type WorkspaceCapabilitiesConstructor = new (options: {
  readonly registry: ProjectRegistry
  readonly resolveDocument: (projectId: string, documentId: string) => string
  readonly documentIdForPath: (projectId: string, path: string) => string
  readonly diagnostics: (
    projectId: string,
    documentId: string
  ) => Promise<readonly { severity: string; message: string; line: number }[]>
}) => WorkspaceCapabilitiesInstance

function workspaceCapabilities(): WorkspaceCapabilitiesConstructor {
  const constructor = (
    capabilityModule as unknown as {
      WorkspaceCapabilities?: WorkspaceCapabilitiesConstructor
    }
  ).WorkspaceCapabilities
  expect(constructor, 'workspace capability adapters must exist').toBeTypeOf('function')
  if (!constructor) throw new Error('workspace capability adapters must exist')
  return constructor
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), '3xhaustdesktop-workspace-capability-'))
  const root = join(directory, 'project')
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(
    join(root, 'src', 'alpha.ts'),
    ['export function alpha() {', '  return "alpha"', '}', 'const alphabet = "not a symbol"', ''].join(
      '\n'
    )
  )
  await writeFile(join(root, 'src', 'beta.ts'), 'export const beta = alpha()\n')
  const registry = await ProjectRegistry.open(join(directory, 'projects.json'))
  const project = await registry.register(root, { trust: 'trusted' })
  const Capabilities = workspaceCapabilities()
  const capabilities = new Capabilities({
    registry,
    resolveDocument: (_projectId, documentId) => documentId,
    documentIdForPath: (_projectId, path) => path,
    diagnostics: async (_projectId, documentId) => [
      { severity: 'warning', message: `Diagnostic for ${documentId}`, line: 2 },
    ],
  })
  return {
    capabilities,
    projectId: project.id,
    root,
    dispose: () => rm(directory, { recursive: true, force: true }),
  }
}

function invocation(
  capability: CapabilityInvocation['capability'],
  input: Readonly<Record<string, unknown>>
): CapabilityInvocation {
  return {
    capability,
    risk: capability === 'applyPatch' ? 'write' : 'read',
    cache: capability === 'applyPatch' ? 'bypass' : 'revision',
    timeoutMs: 5_000,
    maxAttempts: capability === 'applyPatch' ? 1 : 2,
    idempotencyKey: `inv_${capability}`,
    input,
  }
}

function decode(bytes: Uint8Array): unknown {
  return JSON.parse(Buffer.from(bytes).toString('utf8'))
}

describe('WorkspaceCapabilities', () => {
  it('searches text without exposing absolute project roots', async () => {
    const test = await fixture()
    try {
      const result = await test.capabilities.execute(
        invocation('searchText', { projectId: test.projectId, query: 'alpha' }),
        new AbortController().signal
      )
      const hits = decode(result.bytes)

      expect(hits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ documentId: 'src/alpha.ts', line: 1 }),
          expect.objectContaining({ documentId: 'src/beta.ts', line: 1 }),
        ])
      )
      expect(JSON.stringify(hits)).not.toContain(test.root)
    } finally {
      await test.dispose()
    }
  })

  it('searches symbol-shaped declarations rather than substrings', async () => {
    const test = await fixture()
    try {
      const result = await test.capabilities.execute(
        invocation('searchSymbol', { projectId: test.projectId, query: 'alpha' }),
        new AbortController().signal
      )

      expect(decode(result.bytes)).toEqual([
        expect.objectContaining({
          documentId: 'src/alpha.ts',
          line: 1,
          preview: 'export function alpha() {',
        }),
      ])
    } finally {
      await test.dispose()
    }
  })

  it('reads exact line ranges through document identifiers', async () => {
    const test = await fixture()
    try {
      const result = await test.capabilities.execute(
        invocation('readRanges', {
          projectId: test.projectId,
          ranges: [{ documentId: 'src/alpha.ts', startLine: 1, endLine: 2 }],
        }),
        new AbortController().signal
      )

      expect(decode(result.bytes)).toEqual([
        {
          documentId: 'src/alpha.ts',
          startLine: 1,
          endLine: 2,
          content: 'export function alpha() {\n  return "alpha"',
        },
      ])
    } finally {
      await test.dispose()
    }
  })

  it('applies revision-bound patches and rejects stale replay', async () => {
    const test = await fixture()
    try {
      const before = 'export const beta = alpha()\n'
      const revision = createHash('sha256').update(before).digest('hex')
      const request = invocation('applyPatch', {
        projectId: test.projectId,
        proposalId: 'proposal-1',
        edits: [
          {
            documentId: 'src/beta.ts',
            baseRevision: revision,
            startLine: 1,
            endLine: 1,
            oldText: 'export const beta = alpha()',
            newText: 'export const beta = alpha() + 1',
          },
        ],
      })

      const result = await test.capabilities.execute(request, new AbortController().signal)
      expect(decode(result.bytes)).toEqual([
        expect.objectContaining({
          documentId: 'src/beta.ts',
          previousRevision: revision,
          revision: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      ])
      await expect(
        test.capabilities.execute(request, new AbortController().signal)
      ).rejects.toMatchObject({ code: 'stale-revision', retryable: false })
    } finally {
      await test.dispose()
    }
  })

  it('keeps traversal outside the registered project boundary', async () => {
    const test = await fixture()
    try {
      await expect(
        test.capabilities.execute(
          invocation('readRanges', {
            projectId: test.projectId,
            ranges: [{ documentId: '../secret.txt', startLine: 1, endLine: 1 }],
          }),
          new AbortController().signal
        )
      ).rejects.toThrow(/normalized|relative|outside|escapes/i)
    } finally {
      await test.dispose()
    }
  })

  it('normalizes diagnostics and honors pre-aborted requests', async () => {
    const test = await fixture()
    try {
      const diagnostics = await test.capabilities.execute(
        invocation('getDiagnostics', {
          projectId: test.projectId,
          documentIds: ['src/alpha.ts'],
        }),
        new AbortController().signal
      )
      expect(decode(diagnostics.bytes)).toEqual([
        {
          documentId: 'src/alpha.ts',
          diagnostics: [
            { severity: 'warning', message: 'Diagnostic for src/alpha.ts', line: 2 },
          ],
        },
      ])

      const controller = new AbortController()
      controller.abort()
      await expect(
        test.capabilities.execute(
          invocation('searchText', { projectId: test.projectId, query: 'alpha' }),
          controller.signal
        )
      ).rejects.toMatchObject({ code: 'cancelled', retryable: false })
    } finally {
      await test.dispose()
    }
  })
})
