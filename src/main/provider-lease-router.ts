import { randomUUID } from 'node:crypto'
import {
  ConnectionBindingSchema,
  PROTOCOL_VERSION,
  type ConnectionBinding,
} from '../shared/protocol'
import { selectRoute } from '../shared/router'
import type {
  Account,
  AppState,
  RouteDecision,
  RouteRequest,
} from '../shared/types'
import type { ModelCall, ModelResponse } from './providers'

export interface ProviderLeaseStore {
  readonly get: () => AppState
  readonly mutate: (updater: (state: AppState) => void) => Promise<AppState>
  readonly hasSecret: (accountId: string) => boolean
  readonly getSecret: (accountId: string) => string | undefined
}

export interface ProviderLeaseRouterOptions {
  readonly store: ProviderLeaseStore
  readonly complete: (call: ModelCall) => Promise<ModelResponse>
  readonly eligibleAccount?: (account: Account) => boolean
  readonly now?: () => Date
  readonly randomId?: () => string
}

type ActiveLease = {
  readonly binding: ConnectionBinding
  readonly route: RouteDecision
  releasing?: Promise<void>
}

export class ProviderLeaseRouter {
  private readonly leases = new Map<string, ActiveLease>()
  private readonly now: () => Date
  private readonly randomId: () => string

  constructor(private readonly options: ProviderLeaseRouterOptions) {
    this.now = options.now ?? (() => new Date())
    this.randomId = options.randomId ?? randomUUID
  }

  async acquire(request: RouteRequest): Promise<{
    readonly binding: ConnectionBinding
    readonly reason: string
  }> {
    const opaqueId = this.nextOpaqueId()
    let route: RouteDecision | undefined
    await this.options.store.mutate((state) => {
      const eligibleState = {
        ...state,
        accounts: state.accounts.filter(
          (account) =>
            (this.options.eligibleAccount?.(account) ?? true) &&
            (
              account.authType === 'cli' ||
              account.authType === 'oauth' ||
              account.authType === 'none' ||
              this.options.store.hasSecret(account.id)
            )
        ),
      }
      route = selectRoute(eligibleState, request, this.now().getTime())
      const reserved = state.accounts.find(({ id }) => id === route!.account.id)
      if (!reserved || reserved.activeSessions >= reserved.maxConcurrency) {
        throw new Error('selected provider account has no available capacity')
      }
      if (
        reserved.cooldownUntil &&
        Date.parse(reserved.cooldownUntil) <= this.now().getTime() &&
        (
          reserved.lastFailureKind === 'rate-limit' ||
          reserved.lastFailureKind === 'quota' ||
          reserved.lastFailureKind === 'availability'
        )
      ) {
        reserved.lastError = undefined
        reserved.lastFailureKind = undefined
        reserved.cooldownUntil = undefined
      }
      if (reserved.lastFailureKind === 'request') {
        reserved.lastError = undefined
        reserved.lastFailureKind = undefined
        reserved.cooldownUntil = undefined
      }
      reserved.activeSessions += 1
    })
    if (!route) throw new Error('provider route was not selected')

    const binding = ConnectionBindingSchema.parse({
      protocolVersion: PROTOCOL_VERSION,
      connectionId: `connection-${opaqueId}`,
      integrationId: `integration-${route.provider.kind}`,
      engineId: 'engine-3xhaustpi',
      providerId: route.provider.id,
      accountId: route.account.id,
      modelId: route.model.id,
      profileId: 'profile-semantic',
      createdAt: this.now().toISOString(),
      credentialRef: `cred_${opaqueId}`,
    })
    if (this.leases.has(binding.connectionId)) {
      await this.decrementReservation(route.account.id)
      throw new Error('provider lease id collision')
    }
    this.leases.set(binding.connectionId, { binding, route })
    return { binding, reason: route.reason }
  }

  async complete(
    connectionId: string,
    input: { readonly system: string; readonly prompt: string }
  ): Promise<ModelResponse> {
    const lease = this.requireLease(connectionId)
    const startedAt = this.now().getTime()
    try {
      const result = await this.options.complete({
        provider: lease.route.provider,
        account: lease.route.account,
        model: lease.route.model,
        secret: this.options.store.getSecret(lease.route.account.id),
        system: input.system,
        prompt: input.prompt,
      })
      const finishedAt = this.now()
      await this.options.store.mutate((state) => {
        const account = state.accounts.find(({ id }) => id === lease.route.account.id)
        if (!account) throw new Error('leased provider account was removed')
        account.usage.inputTokens += result.inputTokens
        account.usage.outputTokens += result.outputTokens
        account.usage.costUsd +=
          (result.inputTokens * lease.route.model.inputCostPerMillion +
            result.outputTokens * lease.route.model.outputCostPerMillion) /
          1_000_000
        account.usage.lastUpdatedAt = finishedAt.toISOString()
        account.usage.estimated = false
        account.latencyMs = Math.max(0, finishedAt.getTime() - startedAt)
        account.lastError = undefined
        account.lastFailureKind = undefined
        account.cooldownUntil = undefined
      })
      return result
    } catch (cause) {
      await this.reportFailure(connectionId, cause)
      throw new Error('provider request failed')
    }
  }

  async reportFailure(
    connectionId: string,
    cause: unknown
  ): Promise<{ readonly retryable: boolean; readonly cooldownUntil?: string }> {
    const lease = this.requireLease(connectionId)
    const failure = this.classifyFailure(cause)
    const now = this.now()
    const cooldownUntil = failure.cooldownMs
      ? new Date(now.getTime() + failure.cooldownMs).toISOString()
      : undefined
    await this.options.store.mutate((state) => {
      const account = state.accounts.find(({ id }) => id === lease.route.account.id)
      if (!account) return
      account.lastError = `provider ${failure.kind}`
      account.lastFailureKind = failure.kind
      account.cooldownUntil = cooldownUntil
    })
    return { retryable: failure.retryable, ...(cooldownUntil ? { cooldownUntil } : {}) }
  }

  async release(connectionId: string): Promise<void> {
    const lease = this.leases.get(connectionId)
    if (!lease) return
    if (!lease.releasing) {
      lease.releasing = this.decrementReservation(lease.route.account.id).then(() => {
        this.leases.delete(connectionId)
      })
    }
    await lease.releasing
  }

  private requireLease(connectionId: string): ActiveLease {
    const lease = this.leases.get(connectionId)
    if (!lease || lease.releasing) throw new Error('provider lease is unavailable')
    return lease
  }

  private async decrementReservation(accountId: string): Promise<void> {
    await this.options.store.mutate((state) => {
      const account = state.accounts.find(({ id }) => id === accountId)
      if (account) account.activeSessions = Math.max(0, account.activeSessions - 1)
    })
  }

  private nextOpaqueId(): string {
    const value = this.randomId().replace(/[^A-Za-z0-9_-]/g, '')
    if (value.length < 16 || value.length > 96) throw new Error('provider lease id source is invalid')
    return value
  }

  private classifyFailure(cause: unknown): {
    kind: NonNullable<Account['lastFailureKind']>
    retryable: boolean
    cooldownMs?: number
  } {
    const providerFailure = cause instanceof Error &&
      cause.name === 'ProviderCallError' &&
      'kind' in cause
      ? cause as Error & {
          kind: NonNullable<Account['lastFailureKind']>
          retryAfterMs?: number
        }
      : undefined
    if (providerFailure) {
      if (providerFailure.kind === 'auth' || providerFailure.kind === 'request') {
        return { kind: providerFailure.kind, retryable: false }
      }
      const fallback = providerFailure.kind === 'availability'
        ? 30_000
        : providerFailure.kind === 'quota'
          ? 15 * 60_000
          : 60_000
      return {
        kind: providerFailure.kind,
        retryable: true,
        cooldownMs: Math.max(
          1_000,
          Math.min(24 * 60 * 60_000, providerFailure.retryAfterMs ?? fallback)
        ),
      }
    }
    const message = cause instanceof Error ? cause.message.toLowerCase() : String(cause).toLowerCase()
    if (/429|rate.?limit|too many requests/u.test(message)) {
      return { kind: 'rate-limit', retryable: true, cooldownMs: 60_000 }
    }
    if (/quota|billing|credit/u.test(message)) {
      return { kind: 'quota', retryable: true, cooldownMs: 15 * 60_000 }
    }
    if (/timeout|temporar|unavailable|overloaded|5\d\d/u.test(message)) {
      return { kind: 'availability', retryable: true, cooldownMs: 30_000 }
    }
    if (/401|403|auth|credential|api.?key/u.test(message)) {
      return { kind: 'auth', retryable: false }
    }
    return { kind: 'request', retryable: false }
  }
}
