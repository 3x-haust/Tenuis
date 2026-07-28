import { CheckCircle2, Clock3, History, Search, TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useApp } from '../app-context'
import { EmptyState, PageHeader } from '../components'

export function HistoryView() {
  const { state, setActiveView, setSelectedTaskId } = useApp()
  const [query, setQuery] = useState('')
  const tasks = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return state.tasks
    return state.tasks.filter(
      (task) =>
        task.title.toLowerCase().includes(normalized) ||
        task.prompt.toLowerCase().includes(normalized)
    )
  }, [query, state.tasks])

  return (
    <div className="page">
      <PageHeader
        eyebrow="Local record"
        title="History"
        description="Revisit model choices, changes, validation and cost for every task."
        actions={
          <div className="header-search">
            <Search size={14} />
            <input
              aria-label="Search history"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search tasks"
              value={query}
            />
          </div>
        }
      />
      {tasks.length ? (
        <div className="history-list">
          {tasks.map((task) => {
            const project = state.projects.find((item) => item.id === task.projectId)
            const model = state.models.find((item) => item.id === task.modelId)
            return (
              <button
                key={task.id}
                onClick={() => {
                  setSelectedTaskId(task.id)
                  setActiveView('tasks')
                }}
                type="button"
              >
                <span className={`history-icon ${task.status}`}>
                  {task.status === 'completed' ? (
                    <CheckCircle2 size={17} />
                  ) : task.status === 'failed' ? (
                    <TriangleAlert size={17} />
                  ) : (
                    <Clock3 size={17} />
                  )}
                </span>
                <span className="history-copy">
                  <strong>{task.title}</strong>
                  <small>
                    {project?.name} · {model?.name ?? 'Auto'}
                  </small>
                </span>
                <span className="history-stats">
                  <strong>{task.changedFiles.length}</strong>
                  <small>files</small>
                </span>
                <span className="history-stats">
                  <strong>{(task.inputTokens + task.outputTokens).toLocaleString()}</strong>
                  <small>tokens</small>
                </span>
                <span className="history-stats">
                  <strong>${task.spentUsd.toFixed(3)}</strong>
                  <small>cost</small>
                </span>
                <time>
                  {new Date(task.updatedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                </time>
              </button>
            )
          })}
        </div>
      ) : (
        <EmptyState
          icon={History}
          title={query ? 'No matching tasks' : 'History starts with your first task'}
          description={
            query
              ? 'Try a different project, model or task phrase.'
              : 'Task decisions, changes and evidence stay available locally.'
          }
        />
      )}
    </div>
  )
}
