import { describe, expect, it } from 'vitest'
import { DEFAULT_STATE } from './defaults'
import { selectRoute } from './router'
import type { Account, AccountPool, AppState } from './types'

function account(id: string, usedRatio: number, priority = 0): Account {
  return {
    id,
    providerId: 'provider-openai',
    name: id,
    authType: 'api-key',
    enabled: true,
    priority,
    reserveRatio: 0,
    maxConcurrency: 2,
    activeSessions: 0,
    usage: {
      usedRatio,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      estimated: true
    },
    modelIds: ['model-gpt-5']
  }
}

function state(accounts: Account[], pool: AccountPool): AppState {
  return {
    ...structuredClone(DEFAULT_STATE),
    accounts,
    pools: [pool]
  }
}

describe('selectRoute', () => {
  it('chooses the account with the most remaining quota', () => {
    const pool: AccountPool = {
      id: 'pool',
      name: 'Work',
      accountIds: ['low', 'high'],
      modelIds: ['model-gpt-5'],
      strategy: 'most-remaining',
      sessionSticky: true,
      allowPaidFallback: false
    }

    expect(
      selectRoute(state([account('low', 0.8), account('high', 0.1)], pool), {
        modelId: 'model-gpt-5',
        poolId: pool.id
      }).account.id
    ).toBe('high')
  })

  it('keeps an existing route only for sticky pools', () => {
    const pool: AccountPool = {
      id: 'pool',
      name: 'Work',
      accountIds: ['low', 'high'],
      modelIds: ['model-gpt-5'],
      strategy: 'most-remaining',
      sessionSticky: false,
      allowPaidFallback: false
    }

    expect(
      selectRoute(state([account('low', 0.8), account('high', 0.1)], pool), {
        modelId: 'model-gpt-5',
        poolId: pool.id,
        existingAccountId: 'low'
      }).account.id
    ).toBe('high')
  })
})
