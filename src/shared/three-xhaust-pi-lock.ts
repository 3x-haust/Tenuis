import { z } from 'zod'

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const gitCommit = z.string().regex(/^[a-f0-9]{40}$/)
const repositoryId = z.string().regex(/^\d+$/)

const PackageLockSchema = z.object({
  name: z.enum(['@earendil-works/pi-ai', '@earendil-works/pi-agent-core', '@3xhaust/pi-session']),
  version: z.string().min(1),
  contentSha256: sha256,
}).strict()

const PlatformReceiptSchema = z.object({
  runner: z.enum(['linux-x64', 'darwin-arm64', 'win32-x64']),
  artifact: z.string().min(1),
  receiptSha256: sha256,
  packages: z.array(PackageLockSchema).length(3),
}).strict()

export const ThreeXhaustPiIntegrationLockSchema = z.object({
  schemaVersion: z.literal(1),
  repository: z.object({
    name: z.literal('3x-haust/3xhaustPi'),
    id: repositoryId,
    lineage: z.literal('standalone-source-port'),
    commit: gitCommit,
    upstreamSource: z.object({
      repository: z.literal('earendil-works/pi'),
      commit: gitCommit,
    }).strict(),
  }).strict(),
  release: z.object({
    workflow: z.literal('.github/workflows/3xhaust-compat.yml'),
    runId: repositoryId,
    runAttempt: z.literal(1),
    rulesetId: z.number().int().positive(),
    provenanceRequired: z.literal(true),
    receipts: z.array(PlatformReceiptSchema).length(3),
  }).strict(),
}).strict().superRefine((lock, context) => {
  const runners = new Set(lock.release.receipts.map((receipt) => receipt.runner))
  if (runners.size !== lock.release.receipts.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['release', 'receipts'], message: 'receipt runners must be unique' })
  }

  for (const receipt of lock.release.receipts) {
    const names = new Set(receipt.packages.map((entry) => entry.name))
    if (names.size !== receipt.packages.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['release', 'receipts'], message: `package names must be unique for ${receipt.runner}` })
    }
  }
})

export const threeXhaustPiIntegrationLock = ThreeXhaustPiIntegrationLockSchema.parse({
  schemaVersion: 1,
  repository: {
    name: '3x-haust/3xhaustPi',
    id: '1315937954',
    lineage: 'standalone-source-port',
    commit: '7d1ea9954984f0c0641898f3cb600538e0e2487d',
    upstreamSource: {
      repository: 'earendil-works/pi',
      commit: 'e9e86e1c832de1edfff2d42041c8f9087d72a0cf',
    },
  },
  release: {
    workflow: '.github/workflows/3xhaust-compat.yml',
    runId: '32471204480',
    runAttempt: 1,
    rulesetId: 19960696,
    provenanceRequired: true,
    receipts: [
      {
        runner: 'linux-x64',
        artifact: '3xhaust-compat-7d1ea9954984f0c0641898f3cb600538e0e2487d-Linux-X64',
        receiptSha256: '3be58095520c054090467483c3467e75e39e7969e1da4d769c6547ac1c94baa1',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: '269984f77c1daf4e58ef000aee1f8e624dfcaaa97e5b11cb31c6d99cee09bc88' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'darwin-arm64',
        artifact: '3xhaust-compat-7d1ea9954984f0c0641898f3cb600538e0e2487d-macOS-ARM64',
        receiptSha256: '1637391369b639bbc5b8be075e70c0b659e6d58df83e0dfd21329f1d334f3fac',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: '24b4ccab30139301bc5c4c11f3480d4d2170a8cadf4685898147f5d87c6c6a5d' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'win32-x64',
        artifact: '3xhaust-compat-7d1ea9954984f0c0641898f3cb600538e0e2487d-Windows-X64',
        receiptSha256: 'fb4901df02ce686ebc82cb1c573b9114dd8236ad19cf20e4d7001f0d6a1b5560',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: '7285cdd97722cb25fa90db82879251b2b679c11ac8bdba9ce9816895215c2d24' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
    ],
  },
})

export type ThreeXhaustPiIntegrationLock = z.infer<typeof ThreeXhaustPiIntegrationLockSchema>
