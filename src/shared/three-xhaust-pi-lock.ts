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
    commit: '1aac40ab20799cc402cf489a2fac2463858c5735',
    upstreamSource: {
      repository: 'earendil-works/pi',
      commit: 'e9e86e1c832de1edfff2d42041c8f9087d72a0cf',
    },
  },
  release: {
    workflow: '.github/workflows/3xhaust-compat.yml',
    runId: '32468738303',
    runAttempt: 1,
    rulesetId: 19960696,
    provenanceRequired: true,
    receipts: [
      {
        runner: 'linux-x64',
        artifact: '3xhaust-compat-1aac40ab20799cc402cf489a2fac2463858c5735-Linux-X64',
        receiptSha256: '79ae816be8e9b7d36cc04eb9bfbcaae8c5c4af50e716008dd8845d34061e0e0c',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: '47fed9e2218ba092d4315f6ccd0d2f10d994d3eefcef14a3f1de3db7bbcab397' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'darwin-arm64',
        artifact: '3xhaust-compat-1aac40ab20799cc402cf489a2fac2463858c5735-macOS-ARM64',
        receiptSha256: '3a4471d5b2feb4c3c8eb584c87efa9bb50a411d49e1b065c046b66fa26466ad8',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: '41b43b7649658279cb9e903cf6817a938c67cd87c42a9fc4d4b106eec9f14c0c' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'win32-x64',
        artifact: '3xhaust-compat-1aac40ab20799cc402cf489a2fac2463858c5735-Windows-X64',
        receiptSha256: '9fe8df8a1bb6b81b47af852632b7a830409275780f12ad4c31a04195b04e619f',
        packages: [
          { name: '@earendil-works/pi-ai', version: '0.82.1', contentSha256: '7e0fab256ef5cb7d975a726719ba1b55b0dd7a84a86d582f226de8ace6c07ffb' },
          { name: '@earendil-works/pi-agent-core', version: '0.82.1', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', version: '0.1.0', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
    ],
  },
})

export type ThreeXhaustPiIntegrationLock = z.infer<typeof ThreeXhaustPiIntegrationLockSchema>
