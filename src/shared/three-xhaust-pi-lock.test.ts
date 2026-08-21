import { describe, expect, it } from 'vitest'
import { ThreeXhaustPiIntegrationLockSchema, threeXhaustPiIntegrationLock } from './three-xhaust-pi-lock'

describe('3xhaustPi integration lock', () => {
  it('pins the exact repository, CI provenance, receipts, and package bridge hashes', () => {
    expect(ThreeXhaustPiIntegrationLockSchema.parse(threeXhaustPiIntegrationLock)).toStrictEqual(threeXhaustPiIntegrationLock)
    expect(threeXhaustPiIntegrationLock.repository).toStrictEqual({
      name: '3x-haust/3xhaustPi',
      id: '1315937954',
      lineage: 'standalone-source-port',
      commit: '1aac40ab20799cc402cf489a2fac2463858c5735',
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
      runId: '32468738303',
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
        receiptSha256: '79ae816be8e9b7d36cc04eb9bfbcaae8c5c4af50e716008dd8845d34061e0e0c',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: '47fed9e2218ba092d4315f6ccd0d2f10d994d3eefcef14a3f1de3db7bbcab397' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'darwin-arm64',
        receiptSha256: '3a4471d5b2feb4c3c8eb584c87efa9bb50a411d49e1b065c046b66fa26466ad8',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: '41b43b7649658279cb9e903cf6817a938c67cd87c42a9fc4d4b106eec9f14c0c' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'win32-x64',
        receiptSha256: '9fe8df8a1bb6b81b47af852632b7a830409275780f12ad4c31a04195b04e619f',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: '7e0fab256ef5cb7d975a726719ba1b55b0dd7a84a86d582f226de8ace6c07ffb' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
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
