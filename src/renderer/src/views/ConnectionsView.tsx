import {
  Activity,
  Boxes,
  Cable,
  CheckCircle2,
  Cpu,
  KeyRound,
  MoreHorizontal,
  PauseCircle,
  Server,
  Trash2
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type {
  AccountInput,
  AccountPool,
  Model,
  Provider,
  ProviderKind,
  RoutingStrategy
} from '../../../shared/types'
import { useApp } from '../app-context'
import { AddButton, Button, Modal, PageHeader, Segmented } from '../components'

type Tab = 'accounts' | 'models' | 'pools' | 'providers'

function usageLabel(ratio: number | null): string {
  return ratio === null ? 'Learning usage' : `${Math.round(ratio * 100)}% used`
}

export function ConnectionsView() {
  const { state, refresh, saveState } = useApp()
  const [tab, setTab] = useState<Tab>('accounts')
  const [modal, setModal] = useState<'account' | 'model' | 'pool' | 'provider'>()
  const providerById = useMemo(
    () => new Map(state.providers.map((provider) => [provider.id, provider])),
    [state.providers]
  )

  async function toggleAccount(accountId: string) {
    const next = structuredClone(state)
    const account = next.accounts.find((item) => item.id === accountId)
    if (account) account.enabled = !account.enabled
    await saveState(next)
  }

  async function removeAccount(accountId: string) {
    await window.tenuis.accounts.remove(accountId)
    await refresh()
  }

  return (
    <div className="page connections-page">
      <PageHeader
        eyebrow="Routing fabric"
        title="Connections"
        description="Providers, accounts and models available to every project."
        actions={
          <AddButton onClick={() => setModal(tab === 'accounts' ? 'account' : tab === 'models' ? 'model' : tab === 'pools' ? 'pool' : 'provider')}>
            Add {tab === 'accounts' ? 'account' : tab === 'models' ? 'model' : tab === 'pools' ? 'pool' : 'provider'}
          </AddButton>
        }
      />
      <Segmented
        onChange={(value) => setTab(value as Tab)}
        options={[
          { value: 'accounts', label: `Accounts ${state.accounts.length}` },
          { value: 'models', label: `Models ${state.models.length}` },
          { value: 'pools', label: `Pools ${state.pools.length}` },
          { value: 'providers', label: `Providers ${state.providers.length}` }
        ]}
        value={tab}
      />

      {tab === 'accounts' && (
        <div className="connection-grid">
          {state.accounts.map((account) => {
            const provider = providerById.get(account.providerId)
            return (
              <article className={`connection-card ${account.enabled ? '' : 'disabled'}`} key={account.id}>
                <header>
                  <div className="provider-logo">{provider?.name.slice(0, 1) ?? '?'}</div>
                  <div>
                    <h3>{account.name}</h3>
                    <span>{provider?.name ?? 'Unknown provider'}</span>
                  </div>
                  <button aria-label="Account actions" type="button">
                    <MoreHorizontal size={16} />
                  </button>
                </header>
                <div className="connection-health">
                  <span>
                    {account.enabled ? <CheckCircle2 size={14} /> : <PauseCircle size={14} />}
                    {account.enabled ? 'Ready' : 'Paused'}
                  </span>
                  <span>{account.authType === 'api-key' ? 'API key' : account.authType.toUpperCase()}</span>
                </div>
                <div className="usage-track">
                  <span style={{ width: `${(account.usage.usedRatio ?? 0.08) * 100}%` }} />
                </div>
                <div className="connection-meta">
                  <span>{usageLabel(account.usage.usedRatio)}</span>
                  <span>{account.modelIds.length || 'All'} models</span>
                </div>
                {account.lastError && <p className="inline-error">{account.lastError}</p>}
                <footer>
                  <Button onClick={() => void toggleAccount(account.id)} variant="ghost">
                    {account.enabled ? 'Pause' : 'Resume'}
                  </Button>
                  <Button onClick={() => void removeAccount(account.id)} variant="ghost">
                    <Trash2 size={14} /> Remove
                  </Button>
                </footer>
              </article>
            )
          })}
          {state.accounts.length === 0 && (
            <button className="add-connection-card" onClick={() => setModal('account')} type="button">
              <Cable size={22} />
              <strong>Connect your first account</strong>
              <span>Add an API key, local endpoint or official CLI bridge.</span>
            </button>
          )}
        </div>
      )}

      {tab === 'models' && (
        <div className="data-table">
          <div className="table-head model-row">
            <span>Model</span>
            <span>Provider</span>
            <span>Context</span>
            <span>Capabilities</span>
            <span>Fallbacks</span>
          </div>
          {state.models.map((model) => (
            <div className="table-row model-row" key={model.id}>
              <span className="primary-cell">
                <span className="model-glyph">
                  <Cpu size={15} />
                </span>
                <span>
                  <strong>{model.name}</strong>
                  <small>{model.remoteId}</small>
                </span>
              </span>
              <span>{providerById.get(model.providerId)?.name}</span>
              <span>{Math.round(model.contextWindow / 1000)}K</span>
              <span className="tag-list">
                {model.supportsTools && <em>Tools</em>}
                {model.supportsImages && <em>Vision</em>}
                {model.supportsComputerUse && <em>Computer</em>}
              </span>
              <span>{model.fallbackModelIds.length}</span>
            </div>
          ))}
        </div>
      )}

      {tab === 'pools' && (
        <div className="pool-grid">
          {state.pools.map((pool) => (
            <article className="pool-card" key={pool.id}>
              <header>
                <span className="pool-icon">
                  <Boxes size={18} />
                </span>
                <div>
                  <h3>{pool.name}</h3>
                  <p>{pool.strategy.replaceAll('-', ' ')}</p>
                </div>
              </header>
              <div className="pool-stats">
                <span>
                  <strong>{pool.accountIds.length}</strong> accounts
                </span>
                <span>
                  <strong>{pool.modelIds.length || state.models.length}</strong> models
                </span>
                <span>
                  <strong>{pool.sessionSticky ? 'On' : 'Off'}</strong> sticky
                </span>
              </div>
              <div className="pool-members">
                {pool.accountIds.map((id) => (
                  <span key={id}>{state.accounts.find((account) => account.id === id)?.name ?? id}</span>
                ))}
              </div>
            </article>
          ))}
          <button className="add-connection-card" onClick={() => setModal('pool')} type="button">
            <Boxes size={22} />
            <strong>Create a routing pool</strong>
            <span>Combine compatible accounts with one selection policy.</span>
          </button>
        </div>
      )}

      {tab === 'providers' && (
        <div className="provider-list">
          {state.providers.map((provider) => (
            <article key={provider.id}>
              <span className="provider-logo">{provider.name.slice(0, 1)}</span>
              <div>
                <h3>{provider.name}</h3>
                <p>{provider.baseUrl}</p>
              </div>
              <span className="provider-kind">{provider.kind}</span>
              <span className={provider.enabled ? 'status-pill ready' : 'status-pill'}>
                {provider.enabled ? 'Enabled' : 'Disabled'}
              </span>
            </article>
          ))}
        </div>
      )}

      {modal === 'account' && <AccountModal onClose={() => setModal(undefined)} />}
      {modal === 'model' && <ModelModal onClose={() => setModal(undefined)} />}
      {modal === 'pool' && <PoolModal onClose={() => setModal(undefined)} />}
      {modal === 'provider' && <ProviderModal onClose={() => setModal(undefined)} />}
    </div>
  )
}

function AccountModal({ onClose }: { onClose(): void }) {
  const { state, refresh } = useApp()
  const [providerId, setProviderId] = useState(state.providers[0]?.id ?? '')
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [command, setCommand] = useState('')
  const [authType, setAuthType] = useState<AccountInput['account']['authType']>('api-key')
  const [modelIds, setModelIds] = useState<string[]>([])
  const [error, setError] = useState<string>()

  const provider = state.providers.find((item) => item.id === providerId)
  const models = state.models.filter((model) => model.providerId === providerId)

  async function save() {
    if (!name.trim()) return setError('Enter a connection name.')
    if (authType === 'api-key' && !secret.trim()) return setError('Enter an API key.')
    try {
      await window.tenuis.accounts.save({
        account: {
          providerId,
          name: name.trim(),
          authType,
          command: authType === 'cli' ? command : undefined,
          enabled: true,
          priority: state.accounts.length,
          reserveRatio: 0.02,
          maxConcurrency: 4,
          modelIds
        },
        secret: authType === 'api-key' ? secret : undefined
      })
      await refresh()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <Modal onClose={onClose} title="Connect account">
      <div className="form-stack">
        <label>
          <span>Provider</span>
          <select
            onChange={(event) => {
              setProviderId(event.target.value)
              setModelIds([])
            }}
            value={providerId}
          >
            {state.providers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Connection name</span>
          <input onChange={(event) => setName(event.target.value)} placeholder="Personal Max" value={name} />
        </label>
        <label>
          <span>Authentication</span>
          <select onChange={(event) => setAuthType(event.target.value as typeof authType)} value={authType}>
            <option value="api-key">API key</option>
            <option value="cli">CLI bridge</option>
            <option value="none">No authentication</option>
          </select>
        </label>
        {authType === 'api-key' && (
          <label>
            <span>API key</span>
            <div className="input-with-icon">
              <KeyRound size={15} />
              <input
                autoComplete="off"
                onChange={(event) => setSecret(event.target.value)}
                placeholder="Stored in the system keychain"
                type="password"
                value={secret}
              />
            </div>
          </label>
        )}
        {authType === 'cli' && (
          <label>
            <span>CLI command</span>
            <input
              onChange={(event) => setCommand(event.target.value)}
              placeholder="claude -p --output-format text"
              value={command}
            />
          </label>
        )}
        {models.length > 0 && (
          <fieldset>
            <legend>Available models</legend>
            <div className="checkbox-grid">
              {models.map((model) => (
                <label key={model.id}>
                  <input
                    checked={modelIds.includes(model.id)}
                    onChange={() =>
                      setModelIds((current) =>
                        current.includes(model.id)
                          ? current.filter((id) => id !== model.id)
                          : [...current, model.id]
                      )
                    }
                    type="checkbox"
                  />
                  {model.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <p className="form-note">
          <Server size={14} /> Requests are sent to {provider?.baseUrl}.
        </p>
        {error && <p className="inline-error">{error}</p>}
        <footer className="modal-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} variant="primary">
            Connect
          </Button>
        </footer>
      </div>
    </Modal>
  )
}

function ModelModal({ onClose }: { onClose(): void }) {
  const { state, saveState } = useApp()
  const [providerId, setProviderId] = useState(state.providers[0]?.id ?? '')
  const [name, setName] = useState('')
  const [remoteId, setRemoteId] = useState('')
  const [contextWindow, setContextWindow] = useState(128000)

  async function save() {
    if (!name.trim() || !remoteId.trim()) return
    const model: Model = {
      id: crypto.randomUUID(),
      providerId,
      remoteId: remoteId.trim(),
      name: name.trim(),
      contextWindow,
      inputCostPerMillion: 0,
      outputCostPerMillion: 0,
      supportsTools: true,
      supportsImages: false,
      supportsComputerUse: false,
      enabled: true,
      favorite: false,
      fallbackModelIds: []
    }
    const next = structuredClone(state)
    next.models.push(model)
    await saveState(next)
    onClose()
  }

  return (
    <Modal onClose={onClose} title="Add model">
      <div className="form-stack">
        <label>
          <span>Provider</span>
          <select onChange={(event) => setProviderId(event.target.value)} value={providerId}>
            {state.providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Display name</span>
          <input onChange={(event) => setName(event.target.value)} placeholder="Fast coding model" value={name} />
        </label>
        <label>
          <span>Model ID</span>
          <input onChange={(event) => setRemoteId(event.target.value)} placeholder="provider-model-id" value={remoteId} />
        </label>
        <label>
          <span>Context window</span>
          <input
            min={1000}
            onChange={(event) => setContextWindow(Number(event.target.value))}
            type="number"
            value={contextWindow}
          />
        </label>
        <footer className="modal-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} variant="primary">
            Add model
          </Button>
        </footer>
      </div>
    </Modal>
  )
}

function PoolModal({ onClose }: { onClose(): void }) {
  const { state, saveState } = useApp()
  const [name, setName] = useState('')
  const [accountIds, setAccountIds] = useState<string[]>([])
  const [strategy, setStrategy] = useState<RoutingStrategy>('most-remaining')

  async function save() {
    if (!name.trim() || accountIds.length === 0) return
    const providerIds = new Set(
      state.accounts.filter((account) => accountIds.includes(account.id)).map((account) => account.providerId)
    )
    const pool: AccountPool = {
      id: crypto.randomUUID(),
      name: name.trim(),
      accountIds,
      modelIds: state.models.filter((model) => providerIds.has(model.providerId)).map((model) => model.id),
      strategy,
      sessionSticky: true,
      allowPaidFallback: false
    }
    const next = structuredClone(state)
    next.pools.push(pool)
    await saveState(next)
    onClose()
  }

  return (
    <Modal onClose={onClose} title="Create account pool">
      <div className="form-stack">
        <label>
          <span>Pool name</span>
          <input onChange={(event) => setName(event.target.value)} placeholder="Claude subscriptions" value={name} />
        </label>
        <label>
          <span>Routing strategy</span>
          <select onChange={(event) => setStrategy(event.target.value as RoutingStrategy)} value={strategy}>
            <option value="most-remaining">Most remaining</option>
            <option value="priority">Priority</option>
            <option value="balanced">Balanced</option>
            <option value="lowest-cost">Lowest cost</option>
            <option value="lowest-latency">Lowest latency</option>
          </select>
        </label>
        <fieldset>
          <legend>Accounts</legend>
          <div className="checkbox-grid">
            {state.accounts.map((account) => (
              <label key={account.id}>
                <input
                  checked={accountIds.includes(account.id)}
                  onChange={() =>
                    setAccountIds((current) =>
                      current.includes(account.id)
                        ? current.filter((id) => id !== account.id)
                        : [...current, account.id]
                    )
                  }
                  type="checkbox"
                />
                {account.name}
              </label>
            ))}
          </div>
        </fieldset>
        <footer className="modal-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} variant="primary">
            Create pool
          </Button>
        </footer>
      </div>
    </Modal>
  )
}

function ProviderModal({ onClose }: { onClose(): void }) {
  const { state, saveState } = useApp()
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [kind, setKind] = useState<ProviderKind>('openai-compatible')

  async function save() {
    if (!name.trim() || !baseUrl.trim()) return
    const provider: Provider = {
      id: crypto.randomUUID(),
      name: name.trim(),
      kind,
      baseUrl: baseUrl.replace(/\/$/, ''),
      enabled: true,
      builtin: false
    }
    const next = structuredClone(state)
    next.providers.push(provider)
    await saveState(next)
    onClose()
  }

  return (
    <Modal onClose={onClose} title="Add provider">
      <div className="form-stack">
        <label>
          <span>Name</span>
          <input onChange={(event) => setName(event.target.value)} placeholder="Local gateway" value={name} />
        </label>
        <label>
          <span>Protocol</span>
          <select onChange={(event) => setKind(event.target.value as ProviderKind)} value={kind}>
            <option value="openai-compatible">OpenAI compatible</option>
            <option value="anthropic">Anthropic Messages</option>
            <option value="google">Google Generative Language</option>
            <option value="cli">CLI bridge</option>
          </select>
        </label>
        <label>
          <span>Base URL</span>
          <input onChange={(event) => setBaseUrl(event.target.value)} placeholder="http://127.0.0.1:11434" value={baseUrl} />
        </label>
        <footer className="modal-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} variant="primary">
            Add provider
          </Button>
        </footer>
      </div>
    </Modal>
  )
}
