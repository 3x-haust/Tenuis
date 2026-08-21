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
    commit: '732ed2fd08085dbcb36eaeada35df4e3c48dd70b',
    upstreamSource: {
      repository: 'earendil-works/pi',
      commit: 'e9e86e1c832de1edfff2d42041c8f9087d72a0cf',
    },
  },
  release: {
    workflow: '.github/workflows/3xhaust-compat.yml',
    runId: '30441229285',
    runAttempt: 1,
    rulesetId: 19960696,
    provenanceRequired: true,
    receipts: [
      {
        runner: 'linux-x64',
        artifact: '3xhaust-compat-732ed2fd08085dbcb36eaeada35df4e3c48dd70b-Linux-X64',
        receiptSha256: 'b1e734550dc7250c91c498e759c21f882c115ac9817585c024ca1893c3935afe',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: '551681f85529c1d0a95991b91c7eb62eba7acd7de1c078e766be4712aad0e299' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: 'b3a55e744082ead0c6278184d7502eadd520c4b83e054293389a9af6aa2e20c7' },
        ],
      },
      {
        runner: 'darwin-arm64',
        artifact: '3xhaust-compat-732ed2fd08085dbcb36eaeada35df4e3c48dd70b-macOS-ARM64',
        receiptSha256: '1bd2061bfcba35e08080f518f5cfde364d129b841de7d8724ea424024bd400a4',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: 'de1d82294ac82618efa41064c6b0407b8fc5f8a73a3449caac1dbc4cf441d6c2' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: 'b3a55e744082ead0c6278184d7502eadd520c4b83e054293389a9af6aa2e20c7' },
        ],
      },
      {
        runner: 'win32-x64',
        artifact: '3xhaust-compat-732ed2fd08085dbcb36eaeada35df4e3c48dd70b-Windows-X64',
        receiptSha256: '34e80a9a148e0ad4b5bb97eb9259d2c96312d59f2441aea17d925a199e4b0c33',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: 'd7f1767e2ea477e807f080abc8e31c0358d0e51327008640274d3ae3db5249bf' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: 'b3a55e744082ead0c6278184d7502eadd520c4b83e054293389a9af6aa2e20c7' },
        ],
      },
    ],
  },
})

export type ThreeXhaustPiIntegrationLock = z.infer<typeof ThreeXhaustPiIntegrationLockSchema>
