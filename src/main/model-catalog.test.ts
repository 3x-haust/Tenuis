import { describe, expect, it } from 'vitest'
import { DEFAULT_STATE } from '../shared/defaults'
import type { ProviderCatalogSnapshot } from '../shared/types'
import { applyProviderCatalog, reconcileProviderConnections } from './model-catalog'

const snapshot: ProviderCatalogSnapshot = {
  capturedAt: '2026-08-01T00:00:00.000Z',
  providers: [{
    id: 'openai-codex',
    name: 'OpenAI Codex',
    baseUrl: 'https://chatgpt.com/backend-api',
    configured: true,
    authMethods: ['oauth'],
    credentialType: 'oauth',
    credentialSource: 'System credential store',
    models: [{
      id: 'gpt-5.6-terra',
      name: 'GPT-5.6 Terra',
      provider: 'openai-codex',
      api: 'openai-codex-responses',
      baseUrl: 'https://chatgpt.com/backend-api',
      reasoning: true,
      input: ['text', 'image'],
      contextWindow: 272_000,
      maxTokens: 128_000,
      cost: { input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 3.125 }
    }]
  }]
}

describe('applyProviderCatalog', () => {
  it('migrates a configured legacy CLI connection to brokered OAuth', () => {
    const state = structuredClone(DEFAULT_STATE)
    state.accounts.push({
      id: 'account_cli_openai_codex', providerId: 'provider-openai-codex', name: 'OpenAI Codex connection',
      authType: 'cli', enabled: true, priority: 1, reserveRatio: 0.05, maxConcurrency: 1, activeSessions: 0,
      usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false }, modelIds: []
    })

    const connected = reconcileProviderConnections(state, snapshot)

    expect(state.accounts).toHaveLength(1)
    expect(state.accounts[0]?.authType).toBe('oauth')
    expect(connected).toEqual(new Set(['provider-openai-codex']))
  })

  it('creates one brokered connection when configured credential metadata has no account', () => {
    const state = structuredClone(DEFAULT_STATE)

    const connected = reconcileProviderConnections(state, snapshot)
    reconcileProviderConnections(state, snapshot)

    expect(state.accounts).toEqual([expect.objectContaining({
      id: 'account_cli_openai_codex',
      providerId: 'provider-openai-codex',
      authType: 'oauth'
    })])
    expect(connected).toEqual(new Set(['provider-openai-codex']))
  })

  it('replaces placeholder state with connected runtime models and preserves selections by remote id', () => {
    const state = structuredClone(DEFAULT_STATE)
    state.settings.defaultModelId = 'model-gpt-5-6-terra'
    state.accounts.push({
      id: 'account_runtime', providerId: 'provider-openai-codex', name: 'Runtime', authType: 'oauth', enabled: true,
      priority: 1, reserveRatio: 0, maxConcurrency: 1, activeSessions: 0,
      usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false },
      modelIds: ['model-gpt-5-6-terra']
    })
    applyProviderCatalog(state, snapshot, new Set(['provider-openai-codex']))
    expect(state.models).toEqual([expect.objectContaining({
      id: 'model-gpt-5-6-terra', remoteId: 'gpt-5.6-terra', contextWindow: 272_000,
      inputCostPerMillion: 2.5, outputCostPerMillion: 15, supportsImages: true
    })])
    expect(state.settings.defaultModelId).toBe('model-gpt-5-6-terra')
    expect(state.accounts[0]?.modelIds).toEqual(['model-gpt-5-6-terra'])
  })

  it('exposes no catalog models without a usable connection', () => {
    const state = structuredClone(DEFAULT_STATE)
    applyProviderCatalog(state, snapshot, new Set())
    expect(state.models).toEqual([])
    expect(state.settings.defaultModelId).toBe('auto')
  })
})
