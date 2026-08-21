import { describe, expect, it } from 'vitest'
import { ThreeXhaustPiIntegrationLockSchema, threeXhaustPiIntegrationLock } from './three-xhaust-pi-lock'

describe('3xhaustPi integration lock', () => {
  it('pins the exact repository, CI provenance, receipts, and package bridge hashes', () => {
    expect(ThreeXhaustPiIntegrationLockSchema.parse(threeXhaustPiIntegrationLock)).toStrictEqual(threeXhaustPiIntegrationLock)
    expect(threeXhaustPiIntegrationLock.repository).toStrictEqual({
      name: '3x-haust/3xhaustPi',
      id: '1315937954',
      lineage: 'standalone-source-port',
      commit: '732ed2fd08085dbcb36eaeada35df4e3c48dd70b',
      upstreamSource: { repository: 'earendil-works/pi', commit: 'e9e86e1c832de1edfff2d42041c8f9087d72a0cf' },
    })
    expect({
      workflow: threeXhaustPiIntegrationLock.release.workflow,
      runId: threeXhaustPiIntegrationLock.release.runId,
      runAttempt: threeXhaustPiIntegrationLock.release.runAttempt,
      rulesetId: threeXhaustPiIntegrationLock.release.rulesetId,
      provenanceRequired: threeXhaustPiIntegrationLock.release.provenanceRequired,
    }).toStrictEqual({
      workflow: '.github/workflows/3xhaust-compat.yml',
      runId: '30441229285',
      runAttempt: 1,
      rulesetId: 19960696,
      provenanceRequired: true,
    })
    expect(threeXhaustPiIntegrationLock.release.receipts.map(({ runner, receiptSha256, packages }) => ({
      runner,
      receiptSha256,
      packages: packages.map(({ name, contentSha256 }) => ({ name, contentSha256 })),
    }))).toStrictEqual([
      {
        runner: 'linux-x64',
        receiptSha256: 'b1e734550dc7250c91c498e759c21f882c115ac9817585c024ca1893c3935afe',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: '551681f85529c1d0a95991b91c7eb62eba7acd7de1c078e766be4712aad0e299' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: 'b3a55e744082ead0c6278184d7502eadd520c4b83e054293389a9af6aa2e20c7' },
        ],
      },
      {
        runner: 'darwin-arm64',
        receiptSha256: '1bd2061bfcba35e08080f518f5cfde364d129b841de7d8724ea424024bd400a4',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: 'de1d82294ac82618efa41064c6b0407b8fc5f8a73a3449caac1dbc4cf441d6c2' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: 'b3a55e744082ead0c6278184d7502eadd520c4b83e054293389a9af6aa2e20c7' },
        ],
      },
      {
        runner: 'win32-x64',
        receiptSha256: '34e80a9a148e0ad4b5bb97eb9259d2c96312d59f2441aea17d925a199e4b0c33',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: 'd7f1767e2ea477e807f080abc8e31c0358d0e51327008640274d3ae3db5249bf' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: 'b3a55e744082ead0c6278184d7502eadd520c4b83e054293389a9af6aa2e20c7' },
        ],
      },
    ])
  })

  it('rejects an unpinned repository identity or commit', () => {
    expect(ThreeXhaustPiIntegrationLockSchema.safeParse({
      ...threeXhaustPiIntegrationLock,
      repository: { ...threeXhaustPiIntegrationLock.repository, name: 'earendil-works/pi' },
    }).success).toBe(false)
    expect(ThreeXhaustPiIntegrationLockSchema.safeParse({
      ...threeXhaustPiIntegrationLock,
      repository: { ...threeXhaustPiIntegrationLock.repository, commit: 'main' },
    }).success).toBe(false)
  })

  it('rejects duplicate platform receipts and package entries', () => {
    const linux = threeXhaustPiIntegrationLock.release.receipts[0]!
    const mac = threeXhaustPiIntegrationLock.release.receipts[1]!
    const windows = threeXhaustPiIntegrationLock.release.receipts[2]!
    expect(ThreeXhaustPiIntegrationLockSchema.safeParse({
      ...threeXhaustPiIntegrationLock,
      release: { ...threeXhaustPiIntegrationLock.release, receipts: [linux, linux, windows] },
    }).success).toBe(false)
    expect(ThreeXhaustPiIntegrationLockSchema.safeParse({
      ...threeXhaustPiIntegrationLock,
      release: {
        ...threeXhaustPiIntegrationLock.release,
        receipts: [
          { ...linux, packages: [linux.packages[0], linux.packages[0], linux.packages[2]] },
          mac,
          windows,
        ],
      },
    }).success).toBe(false)
  })
})
