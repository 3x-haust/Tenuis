import { describe, expect, it } from 'vitest'
import { DEFAULT_STATE } from '../src/shared/defaults'
import { approximateTokens, SYSTEM_HARNESS } from '../src/shared/harness'
import { selectRoute } from '../src/shared/router'
import type { Account } from '../src/shared/types'

function account(id: string, usedRatio: number, priority = 0): Account {
  return {
    id,
    providerId: 'provider-openai',
    name: id,
    authType: 'api-key',
    enabled: true,
    priority,
    reserveRatio: 0.02,
    maxConcurrency: 4,
    activeSessions: 0,
    usage: {
      usedRatio,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      estimated: false
    },
    modelIds: ['model-gpt-5']
  }
}

describe('core runtime', () => {
  it('keeps the shared harness below the product limit', () => {
    expect(approximateTokens(SYSTEM_HARNESS)).toBeLessThan(5000)
  })

  it('routes to available capacity while preserving an existing session', () => {
    const state = structuredClone(DEFAULT_STATE)
    state.accounts = [account('nearly-full', 0.96), account('available', 0.2)]
    state.pools = [
      {
        id: 'pool',
        name: 'Primary',
        accountIds: ['nearly-full', 'available'],
        modelIds: ['model-gpt-5'],
        strategy: 'most-remaining',
        sessionSticky: true,
        allowPaidFallback: false
      }
    ]

    const first = selectRoute(state, {
      modelId: 'model-gpt-5',
      poolId: 'pool'
    })
    const sticky = selectRoute(state, {
      modelId: 'model-gpt-5',
      poolId: 'pool',
      existingAccountId: 'nearly-full'
    })

    expect(first.account.id).toBe('available')
    expect(sticky.account.id).toBe('nearly-full')
  })
})
