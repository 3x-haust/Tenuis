import type {
  Account,
  AccountPool,
  AppState,
  Model,
  RouteDecision,
  RouteRequest
} from './types'

function remaining(account: Account): number {
  if (account.usage.usedRatio === null) return 0.5
  return Math.max(0, 1 - account.usage.usedRatio)
}

function eligible(account: Account, model: Model, nowEpochMs: number): boolean {
  const available = remaining(account) > account.reserveRatio
  const servesModel = account.modelIds.length === 0 || account.modelIds.includes(model.id)
  const cooldown = account.cooldownUntil ? Date.parse(account.cooldownUntil) : 0
  const retryableFailure = account.lastFailureKind === 'rate-limit' ||
    account.lastFailureKind === 'quota' ||
    account.lastFailureKind === 'availability'
  const failureAllowsRetry = !account.lastError ||
    account.lastFailureKind === 'request' ||
    (retryableFailure && cooldown <= nowEpochMs)
  return (
    account.enabled &&
    failureAllowsRetry &&
    cooldown <= nowEpochMs &&
    available &&
    servesModel &&
    account.activeSessions < account.maxConcurrency
  )
}

function scoreAccount(account: Account, pool?: AccountPool): number {
  switch (pool?.strategy) {
    case 'most-remaining':
      return remaining(account) * 100 - account.activeSessions
    case 'lowest-latency':
      return 100000 - (account.latencyMs ?? 5000) - account.activeSessions * 100
    case 'balanced':
      return remaining(account) * 60 - account.activeSessions * 10 - account.priority
    case 'lowest-cost':
      return -account.priority
    case 'priority':
    default:
      return 1000 - account.priority * 10 + remaining(account)
  }
}

function modelCandidates(state: AppState, request: RouteRequest, pool?: AccountPool): Model[] {
  const enabled = state.models.filter((model) => model.enabled)
  const inPool = pool?.modelIds.length
    ? enabled.filter((model) => pool.modelIds.includes(model.id))
    : enabled

  if (request.modelId === 'auto') {
    return [...inPool].sort(
      (a, b) =>
        Number(b.favorite) - Number(a.favorite) +
        (a.inputCostPerMillion - b.inputCostPerMillion) * 0.01
    )
  }

  const selected = enabled.find((model) => model.id === request.modelId)
  if (!selected) return []
  const fallbacks = selected.fallbackModelIds
    .map((id) => enabled.find((model) => model.id === id))
    .filter((model): model is Model => Boolean(model))
  return [selected, ...fallbacks]
}

export function selectRoute(
  state: AppState,
  request: RouteRequest,
  nowEpochMs = Date.now()
): RouteDecision {
  const pool = request.poolId ? state.pools.find((item) => item.id === request.poolId) : undefined
  const models = modelCandidates(state, request, pool)

  if (models.length === 0) {
    throw new Error('선택할 수 있는 모델이 없습니다.')
  }

  for (const model of models) {
    if (request.requiredContext && model.contextWindow < request.requiredContext) continue
    if (request.requiresTools && !model.supportsTools) continue

    const accounts = state.accounts
      .filter((account) => account.providerId === model.providerId)
      .filter((account) => !pool?.accountIds.length || pool.accountIds.includes(account.id))
      .filter((account) => eligible(account, model, nowEpochMs))

    const sticky = request.existingAccountId && pool?.sessionSticky !== false
      ? accounts.find((account) => account.id === request.existingAccountId)
      : undefined
    const account = sticky ?? [...accounts].sort((a, b) => scoreAccount(b, pool) - scoreAccount(a, pool))[0]
    if (!account) continue

    const provider = state.providers.find((item) => item.id === model.providerId)
    if (!provider?.enabled) continue

    return {
      model,
      account,
      provider,
      pool,
      reason: sticky
        ? '세션 연결을 유지했습니다.'
        : `${pool?.name ?? provider.name}에서 사용 가능한 연결을 선택했습니다.`
    }
  }

  throw new Error('사용 가능한 계정이 없습니다. 연결 상태와 잔여 사용량을 확인하세요.')
}
