import { describe, expect, it } from 'vitest'
import { ThreeXhaustPiIntegrationLockSchema, threeXhaustPiIntegrationLock } from './three-xhaust-pi-lock'

describe('3xhaustPi integration lock', () => {
  it('pins the exact repository, CI provenance, receipts, and package bridge hashes', () => {
    expect(ThreeXhaustPiIntegrationLockSchema.parse(threeXhaustPiIntegrationLock)).toStrictEqual(threeXhaustPiIntegrationLock)
    expect(threeXhaustPiIntegrationLock.repository).toStrictEqual({
      name: '3x-haust/3xhaustPi',
      id: '1315937954',
      lineage: 'standalone-source-port',
      commit: '7d1ea9954984f0c0641898f3cb600538e0e2487d',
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
      runId: '32471204480',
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
        receiptSha256: '3be58095520c054090467483c3467e75e39e7969e1da4d769c6547ac1c94baa1',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: '269984f77c1daf4e58ef000aee1f8e624dfcaaa97e5b11cb31c6d99cee09bc88' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'darwin-arm64',
        receiptSha256: '1637391369b639bbc5b8be075e70c0b659e6d58df83e0dfd21329f1d334f3fac',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: '24b4ccab30139301bc5c4c11f3480d4d2170a8cadf4685898147f5d87c6c6a5d' },
          { name: '@earendil-works/pi-agent-core', contentSha256: '98ce09c96c752999b84fba20c693315729e899fea2787474ee5aa0d0b092c41d' },
          { name: '@3xhaust/pi-session', contentSha256: '7072d24bbb0167c4403924d7577b22a605c6a9a655741099027dc444cd107734' },
        ],
      },
      {
        runner: 'win32-x64',
        receiptSha256: 'fb4901df02ce686ebc82cb1c573b9114dd8236ad19cf20e4d7001f0d6a1b5560',
        packages: [
          { name: '@earendil-works/pi-ai', contentSha256: '7285cdd97722cb25fa90db82879251b2b679c11ac8bdba9ce9816895215c2d24' },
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
