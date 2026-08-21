import { describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import { DEFAULT_STATE } from '../shared/defaults'
import { ConnectionBindingSchema } from '../shared/protocol'
import type {
  Account,
  AppState,
  RouteRequest,
} from '../shared/types'
import * as providerModule from './providers'

type Completion = {
  readonly text: string
  readonly inputTokens: number
  readonly outputTokens: number
}

type LeaseRouter = {
  readonly acquire: (request: RouteRequest) => Promise<{
    readonly binding: unknown
    readonly reason: string
  }>
  readonly complete: (
    connectionId: string,
    input: { readonly system: string; readonly prompt: string }
  ) => Promise<Completion>
  readonly release: (connectionId: string) => Promise<void>
  readonly reportFailure: (
    connectionId: string,
    cause: unknown
  ) => Promise<{ readonly retryable: boolean; readonly cooldownUntil?: string }>
}

type LeaseRouterConstructor = new (options: {
  readonly store: FakeLeaseStore
  readonly complete: (call: {
    readonly account: Account
    readonly secret?: string
  }) => Promise<Completion>
  readonly now?: () => Date
  readonly randomId?: () => string
}) => LeaseRouter

function router(options: ConstructorParameters<LeaseRouterConstructor>[0]): LeaseRouter {
  const Router = (
    providerModule as unknown as { ProviderLeaseRouter?: LeaseRouterConstructor }
  ).ProviderLeaseRouter
  expect(Router, 'provider lease router must exist').toBeTypeOf('function')
  if (!Router) throw new Error('provider lease router must exist')
  return new Router(options)
}

class FakeLeaseStore {
  private serial = Promise.resolve()

  constructor(
    private state: AppState,
    private readonly secrets = new Map<string, string>()
  ) {}

  get(): AppState {
    return structuredClone(this.state)
  }

  hasSecret(accountId: string): boolean {
    return this.secrets.has(accountId)
  }

  getSecret(accountId: string): string | undefined {
    return this.secrets.get(accountId)
  }

  async mutate(updater: (state: AppState) => void): Promise<AppState> {
    let result: AppState | undefined
    this.serial = this.serial.then(() => {
      const next = this.get()
      updater(next)
      this.state = next
      result = this.get()
    })
    await this.serial
    return result!
  }
}

function account(input: Partial<Account> & Pick<Account, 'id'>): Account {
  const { id, ...overrides } = input
  return {
    id,
    providerId: 'provider-openai',
    name: input.id,
    authType: 'api-key',
    enabled: true,
    priority: 1,
    reserveRatio: 0.05,
    maxConcurrency: 1,
    activeSessions: 0,
    usage: {
      usedRatio: 0.25,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      estimated: false,
    },
    modelIds: ['model-gpt-5'],
    ...overrides,
  }
}

function state(accounts: Account[]): AppState {
  return {
    ...structuredClone(DEFAULT_STATE),
    accounts,
    pools: [{
      id: 'pool-1',
      name: 'OpenAI pool',
      accountIds: accounts.map(({ id }) => id),
      modelIds: ['model-gpt-5'],
      strategy: 'most-remaining',
      sessionSticky: true,
      allowPaidFallback: false,
    }],
  }
}

const routeRequest: RouteRequest = {
  modelId: 'model-gpt-5',
  poolId: 'pool-1',
  projectId: 'project-1',
  taskId: 'task-1',
}

describe('ProviderLeaseRouter', () => {
  it('classifies an actual HTTP 429 response and Retry-After header', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(429, {
        'content-type': 'application/json',
        'retry-after': '2',
      })
      response.end(JSON.stringify({ error: { message: 'rate limit exceeded' } }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('provider fixture did not bind')
    try {
      await expect(providerModule.callModel({
        provider: {
          ...DEFAULT_STATE.providers.find(({ id }) => id === 'provider-openai')!,
          baseUrl: `http://127.0.0.1:${address.port}`,
        },
        account: account({ id: 'http-account' }),
        model: DEFAULT_STATE.models.find(({ id }) => id === 'model-gpt-5')!,
        secret: 'fixture-secret',
        system: 'system',
        prompt: 'prompt',
      })).rejects.toMatchObject({
        name: 'ProviderCallError',
        kind: 'rate-limit',
        retryAfterMs: 2_000,
      })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('leases the most available credentialed account through an opaque binding', async () => {
    const store = new FakeLeaseStore(
      state([
        account({ id: 'busy', usage: { ...account({ id: 'x' }).usage, usedRatio: 0.8 } }),
        account({ id: 'ready', usage: { ...account({ id: 'x' }).usage, usedRatio: 0.1 } }),
      ]),
      new Map([['busy', 'busy-secret'], ['ready', 'ready-secret']])
    )
    const subject = router({
      store,
      complete: async () => ({ text: 'ok', inputTokens: 1, outputTokens: 1 }),
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      randomId: () => '0123456789abcdef',
    })

    const lease = await subject.acquire(routeRequest)
    const binding = ConnectionBindingSchema.parse(lease.binding)

    expect(binding.accountId).toBe('ready')
    expect(binding.engineId).toBe('engine-3xhaustpi')
    expect(binding.credentialRef).toBe('cred_0123456789abcdef')
    expect(store.get().accounts.find(({ id }) => id === 'ready')?.activeSessions).toBe(1)
    expect(JSON.stringify(lease)).not.toContain('ready-secret')
  })

  it('atomically spreads concurrent leases across capacity', async () => {
    const store = new FakeLeaseStore(
      state([account({ id: 'first' }), account({ id: 'second' })]),
      new Map([['first', 'secret-1'], ['second', 'secret-2']])
    )
    let sequence = 0
    const subject = router({
      store,
      complete: async () => ({ text: 'ok', inputTokens: 0, outputTokens: 0 }),
      randomId: () => `000000000000000${sequence++}`,
    })

    const leases = await Promise.all([
      subject.acquire(routeRequest),
      subject.acquire(routeRequest),
    ])

    expect(new Set(leases.map(({ binding }) => ConnectionBindingSchema.parse(binding).accountId))).toEqual(
      new Set(['first', 'second'])
    )
    expect(store.get().accounts.map(({ activeSessions }) => activeSessions)).toEqual([1, 1])
  })

  it('releases a lease idempotently', async () => {
    const store = new FakeLeaseStore(
      state([account({ id: 'ready' })]),
      new Map([['ready', 'secret']])
    )
    const subject = router({
      store,
      complete: async () => ({ text: 'ok', inputTokens: 0, outputTokens: 0 }),
      randomId: () => '0123456789abcdef',
    })
    const { binding } = await subject.acquire(routeRequest)
    const { connectionId } = ConnectionBindingSchema.parse(binding)

    await subject.release(connectionId)
    await subject.release(connectionId)

    expect(store.get().accounts[0]?.activeSessions).toBe(0)
  })

  it('keeps credentials inside the provider call and records measured usage', async () => {
    const store = new FakeLeaseStore(
      state([account({ id: 'ready' })]),
      new Map([['ready', 'private-api-key']])
    )
    const calls: { accountId: string; secret?: string }[] = []
    const subject = router({
      store,
      complete: async (call) => {
        calls.push({ accountId: call.account.id, secret: call.secret })
        return { text: 'semantic json', inputTokens: 13, outputTokens: 8 }
      },
      now: () => new Date('2026-07-29T01:02:03.000Z'),
      randomId: () => '0123456789abcdef',
    })
    const { binding } = await subject.acquire(routeRequest)

    const result = await subject.complete(ConnectionBindingSchema.parse(binding).connectionId, {
      system: 'thin harness',
      prompt: 'inspect',
    })

    expect(result).toEqual({ text: 'semantic json', inputTokens: 13, outputTokens: 8 })
    expect(calls).toEqual([{ accountId: 'ready', secret: 'private-api-key' }])
    expect(store.get().accounts[0]?.usage).toMatchObject({
      inputTokens: 13,
      outputTokens: 8,
      lastUpdatedAt: '2026-07-29T01:02:03.000Z',
    })
    expect(JSON.stringify(result)).not.toContain('private-api-key')
  })

  it('excludes API accounts whose secrets are unavailable', async () => {
    const store = new FakeLeaseStore(
      state([
        account({ id: 'missing', priority: 0 }),
        account({ id: 'available', priority: 2 }),
      ]),
      new Map([['available', 'secret']])
    )
    const subject = router({
      store,
      complete: async () => ({ text: 'ok', inputTokens: 0, outputTokens: 0 }),
      randomId: () => '0123456789abcdef',
    })

    const { binding } = await subject.acquire(routeRequest)

    expect(ConnectionBindingSchema.parse(binding).accountId).toBe('available')
  })

  it('marks failed accounts unavailable without leaking provider errors into bindings', async () => {
    const store = new FakeLeaseStore(
      state([account({ id: 'ready' })]),
      new Map([['ready', 'secret']])
    )
    const subject = router({
      store,
      complete: async () => {
        throw new Error('provider rejected private-api-key')
      },
      randomId: () => '0123456789abcdef',
    })
    const { binding } = await subject.acquire(routeRequest)

    await expect(
      subject.complete(ConnectionBindingSchema.parse(binding).connectionId, {
        system: 'thin harness',
        prompt: 'inspect',
      })
    ).rejects.toThrow('provider request failed')

    expect(store.get().accounts[0]).toMatchObject({
      lastError: 'provider auth',
      lastFailureKind: 'auth',
      cooldownUntil: undefined,
    })
    expect(JSON.stringify(binding)).not.toContain('private-api-key')
  })

  it('moves sticky routing to another account during cooldown and restores it after expiry', async () => {
    let now = new Date('2026-07-29T00:00:00.000Z')
    let sequence = 0
    const store = new FakeLeaseStore(
      state([
        account({ id: 'primary', usage: { ...account({ id: 'x' }).usage, usedRatio: 0.05 } }),
        account({ id: 'secondary', usage: { ...account({ id: 'x' }).usage, usedRatio: 0.25 } }),
      ]),
      new Map([['primary', 'primary-secret'], ['secondary', 'secondary-secret']])
    )
    const subject = router({
      store,
      complete: async () => ({ text: 'ok', inputTokens: 0, outputTokens: 0 }),
      now: () => now,
      randomId: () => `cooldown0000000${sequence++}`,
    })

    const first = await subject.acquire({ ...routeRequest, existingAccountId: 'primary' })
    const firstBinding = ConnectionBindingSchema.parse(first.binding)
    expect(firstBinding.accountId).toBe('primary')
    const failure = await subject.reportFailure(
      firstBinding.connectionId,
      new providerModule.ProviderCallError('rate-limit', '429', 2_000)
    )
    expect(failure).toEqual({
      retryable: true,
      cooldownUntil: '2026-07-29T00:00:02.000Z',
    })
    await subject.release(firstBinding.connectionId)

    const fallback = await subject.acquire({ ...routeRequest, existingAccountId: 'primary' })
    expect(ConnectionBindingSchema.parse(fallback.binding).accountId).toBe('secondary')
    await subject.release(ConnectionBindingSchema.parse(fallback.binding).connectionId)

    now = new Date('2026-07-29T00:00:02.001Z')
    const restored = await subject.acquire({ ...routeRequest, existingAccountId: 'primary' })
    expect(ConnectionBindingSchema.parse(restored.binding).accountId).toBe('primary')
    expect(store.get().accounts.find(({ id }) => id === 'primary')).toMatchObject({
      lastError: undefined,
      lastFailureKind: undefined,
      cooldownUntil: undefined,
    })
  })
})
