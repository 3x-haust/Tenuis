import { Activity, CircleDollarSign, Cpu, Gauge, TimerReset, Zap } from 'lucide-react'
import { useMemo } from 'react'
import { useApp } from '../app-context'
import { Metric, PageHeader } from '../components'

export function UsageView() {
  const { state } = useApp()
  const totals = useMemo(
    () =>
      state.accounts.reduce(
        (result, account) => ({
          input: result.input + account.usage.inputTokens,
          output: result.output + account.usage.outputTokens,
          cost: result.cost + account.usage.costUsd
        }),
        { input: 0, output: 0, cost: 0 }
      ),
    [state.accounts]
  )
  const active = state.accounts.filter((account) => account.enabled)
  const maxTokens = Math.max(
    1,
    ...state.models.map((model) =>
      state.accounts
        .filter((account) => account.providerId === model.providerId)
        .reduce((sum, account) => sum + account.usage.inputTokens + account.usage.outputTokens, 0)
    )
  )

  return (
    <div className="page">
      <PageHeader
        eyebrow="Resource control"
        title="Usage"
        description="Observed tokens, spend and account capacity across local work."
      />
      <div className="metrics-grid">
        <Metric
          detail={`${totals.input.toLocaleString()} input · ${totals.output.toLocaleString()} output`}
          icon={Zap}
          label="Total tokens"
          value={(totals.input + totals.output).toLocaleString()}
        />
        <Metric icon={CircleDollarSign} label="API spend" value={`$${totals.cost.toFixed(3)}`} />
        <Metric icon={Activity} label="Active connections" value={`${active.length}`} />
        <Metric
          detail={`${state.tasks.filter((task) => task.status === 'running').length} running`}
          icon={Gauge}
          label="Tasks"
          value={`${state.tasks.length}`}
        />
      </div>

      <div className="usage-columns">
        <section className="surface">
          <header className="surface-header">
            <div>
              <h2>Account capacity</h2>
              <p>Provider values are marked as estimated until an upstream signal is observed.</p>
            </div>
            <TimerReset size={18} />
          </header>
          <div className="capacity-list">
            {state.accounts.map((account) => {
              const provider = state.providers.find((item) => item.id === account.providerId)
              const ratio = account.usage.usedRatio ?? 0
              return (
                <div key={account.id}>
                  <header>
                    <span>
                      <strong>{account.name}</strong>
                      <small>{provider?.name}</small>
                    </span>
                    <span>
                      {account.usage.usedRatio === null
                        ? 'No quota signal'
                        : `${Math.round(ratio * 100)}% used`}
                    </span>
                  </header>
                  <div className="large-progress">
                    <span style={{ width: `${ratio * 100}%` }} />
                  </div>
                  <footer>
                    <span>{(account.usage.inputTokens + account.usage.outputTokens).toLocaleString()} tokens</span>
                    <span>${account.usage.costUsd.toFixed(3)}</span>
                  </footer>
                </div>
              )
            })}
            {state.accounts.length === 0 && <p className="empty-list-copy">Connect an account to begin tracking usage.</p>}
          </div>
        </section>

        <section className="surface">
          <header className="surface-header">
            <div>
              <h2>Model distribution</h2>
              <p>Token volume grouped by each model provider.</p>
            </div>
            <Cpu size={18} />
          </header>
          <div className="model-usage-chart">
            {state.models.map((model) => {
              const tokens = state.accounts
                .filter((account) => account.providerId === model.providerId)
                .reduce((sum, account) => sum + account.usage.inputTokens + account.usage.outputTokens, 0)
              return (
                <div key={model.id}>
                  <span>{model.name}</span>
                  <div>
                    <i style={{ width: `${Math.max(2, (tokens / maxTokens) * 100)}%` }} />
                  </div>
                  <strong>{tokens.toLocaleString()}</strong>
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}
