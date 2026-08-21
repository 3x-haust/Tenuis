import { createHash } from 'node:crypto'
import type { Account, AppState, Model, ProviderCatalogSnapshot } from '../shared/types'

function catalogAuthType(
  credentialType: ProviderCatalogSnapshot['providers'][number]['credentialType']
): Account['authType'] {
  if (credentialType === 'oauth') return 'oauth'
  if (credentialType === 'api_key') return 'api-key'
  return 'cli'
}

/**
 * Reconciles durable connection records with the credential metadata reported by
 * 3xhaustPi. Older builds persisted shared CLI credentials as `authType: cli`.
 * Leaving those records untouched makes the host skip credential brokering and
 * causes the Electron utility process to open Keychain itself, where it can
 * block indefinitely waiting for an interactive permission dialog.
 */
export function reconcileProviderConnections(
  state: AppState,
  snapshot: ProviderCatalogSnapshot,
  hasSecret: (accountId: string) => boolean = () => false
): Set<string> {
  const catalogByKind = new Map(snapshot.providers.map((provider) => [provider.id, provider]))
  const connectedProviderIds = new Set<string>()

  for (const provider of state.providers) {
    const catalog = catalogByKind.get(provider.kind)
    const accounts = state.accounts.filter((account) => account.providerId === provider.id)

    if (catalog?.configured && catalog.credentialType) {
      const nextAuthType = catalogAuthType(catalog.credentialType)
      for (const account of accounts) {
        if (account.authType === 'cli') account.authType = nextAuthType
      }
    }

    if (catalog?.configured && accounts.length === 0) {
      const account: Account = {
        id: `account_cli_${provider.kind.replace(/[^a-z0-9]+/giu, '_')}`,
        providerId: provider.id,
        name: `${provider.name} connection`,
        authType: catalogAuthType(catalog.credentialType),
        enabled: true,
        priority: 1,
        reserveRatio: 0.05,
        maxConcurrency: 1,
        activeSessions: 0,
        usage: { usedRatio: null, inputTokens: 0, outputTokens: 0, costUsd: 0, estimated: false },
        modelIds: []
      }
      state.accounts.push(account)
      accounts.push(account)
    }

    if (accounts.some((account) =>
      account.enabled && (
        account.authType === 'none' ||
        (catalog?.configured === true && (account.authType === 'oauth' || account.authType === 'cli')) ||
        (account.authType === 'api-key' && (hasSecret(account.id) || catalog?.configured === true))
      )
    )) {
      connectedProviderIds.add(provider.id)
    }
  }

  return connectedProviderIds
}

function modelId(remoteId: string, providerKind: string, occupied: Set<string>): string {
  const slug = remoteId.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')
  let candidate = `model-${slug}`
  if (candidate.length > 64 || !/^[a-z][a-z0-9_-]{0,63}$/iu.test(candidate) || occupied.has(candidate)) {
    const digest = createHash('sha256').update(`${providerKind}/${remoteId}`).digest('hex').slice(0, 24)
    candidate = `model_${digest}`
  }
  occupied.add(candidate)
  return candidate
}

function replaceModelId(
  id: string | undefined,
  oldModels: readonly Model[],
  nextByRemote: ReadonlyMap<string, Model>
): string | undefined {
  if (!id || id === 'auto' || id === 'same') return id
  const old = oldModels.find((model) => model.id === id)
  if (!old) return undefined
  return nextByRemote.get(`${old.providerId}/${old.remoteId}`)?.id
}

/** Replaces persisted catalog entries with models currently usable by real configured connections. */
export function applyProviderCatalog(
  state: AppState,
  snapshot: ProviderCatalogSnapshot,
  connectedProviderIds: ReadonlySet<string>
): void {
  const oldModels = state.models
  const occupied = new Set<string>()
  const providerByKind = new Map<string, AppState['providers'][number]>(state.providers.map((provider) => [provider.kind, provider]))
  const nextModels: Model[] = []

  for (const catalogProvider of snapshot.providers) {
    const provider = providerByKind.get(catalogProvider.id)
    if (!provider) continue
    provider.name = catalogProvider.name
    if (catalogProvider.baseUrl) provider.baseUrl = catalogProvider.baseUrl
    if (!connectedProviderIds.has(provider.id)) continue
    for (const catalogModel of catalogProvider.models) {
      nextModels.push({
        id: modelId(catalogModel.id, catalogProvider.id, occupied),
        providerId: provider.id,
        remoteId: catalogModel.id,
        name: catalogModel.name,
        contextWindow: catalogModel.contextWindow,
        inputCostPerMillion: catalogModel.cost.input,
        outputCostPerMillion: catalogModel.cost.output,
        supportsTools: true,
        supportsImages: catalogModel.input.includes('image'),
        supportsComputerUse: false,
        enabled: true,
        favorite: false,
        fallbackModelIds: []
      })
    }
  }

  const nextByRemote = new Map(nextModels.map((model) => [`${model.providerId}/${model.remoteId}`, model]))
  state.models = nextModels
  const selectedDefault = replaceModelId(state.settings.defaultModelId, oldModels, nextByRemote)
  state.settings.defaultModelId = selectedDefault && nextModels.some(({ id }) => id === selectedDefault) ? selectedDefault : 'auto'
  const selectedReview = replaceModelId(state.settings.reviewModelId, oldModels, nextByRemote)
  state.settings.reviewModelId = selectedReview && nextModels.some(({ id }) => id === selectedReview) ? selectedReview : 'same'

  for (const project of state.projects) {
    project.defaultModelId = replaceModelId(project.defaultModelId, oldModels, nextByRemote)
  }
  for (const task of state.tasks) {
    task.modelId = replaceModelId(task.modelId, oldModels, nextByRemote) ?? 'auto'
  }
  for (const account of state.accounts) {
    const available = nextModels.filter((model) => model.providerId === account.providerId).map(({ id }) => id)
    if (account.modelIds.length === 0) continue
    const mapped = account.modelIds
      .map((id) => replaceModelId(id, oldModels, nextByRemote))
      .filter((id): id is string => id !== undefined && available.includes(id))
    account.modelIds = mapped.length ? [...new Set(mapped)] : available
  }
  for (const pool of state.pools) {
    if (pool.modelIds.length === 0) continue
    pool.modelIds = [...new Set(pool.modelIds
      .map((id) => replaceModelId(id, oldModels, nextByRemote))
      .filter((id): id is string => id !== undefined && nextModels.some((model) => model.id === id)))]
  }
}
