import {
  Activity,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleStop,
  Clock3,
  Code2,
  Cpu,
  FileDiff,
  FolderOpen,
  LoaderCircle,
  MessageSquare,
  Route,
  ShieldCheck,
  Sparkles,
  TriangleAlert
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Task } from '../../../shared/types'
import { useApp } from '../app-context'
import { Button, EmptyState, PageHeader } from '../components'

function statusIcon(status: Task['status']) {
  switch (status) {
    case 'running':
      return <LoaderCircle className="spin" size={14} />
    case 'completed':
      return <CheckCircle2 size={14} />
    case 'awaiting-approval':
      return <ShieldCheck size={14} />
    case 'failed':
      return <TriangleAlert size={14} />
    default:
      return <Clock3 size={14} />
  }
}

export function TasksView() {
  const {
    state,
    currentProject,
    currentTask,
    selectedTaskId,
    setSelectedTaskId,
    openProject,
    refresh,
    setActiveView
  } = useApp()
  const [prompt, setPrompt] = useState('')
  const [modelId, setModelId] = useState<string>(state.settings.defaultModelId)
  const [poolId, setPoolId] = useState(state.settings.defaultPoolId ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const tasks = useMemo(
    () => state.tasks.filter((task) => !currentProject || task.projectId === currentProject.id),
    [currentProject, state.tasks]
  )
  const selected = state.tasks.find((task) => task.id === selectedTaskId) ?? currentTask
  const selectedModel = state.models.find((model) => model.id === selected?.modelId)
  const selectedAccount = state.accounts.find((account) => account.id === selected?.accountId)

  async function submit() {
    if (!currentProject) return setError('Open a project before starting work.')
    if (!prompt.trim()) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await window.tenuis.tasks.create({
        projectId: currentProject.id,
        prompt: prompt.trim(),
        modelId,
        poolId: poolId || undefined,
        budgetUsd: state.settings.taskBudgetUsd,
        approvalMode: state.settings.planningMode
      })
      setPrompt('')
      setSelectedTaskId(result.task.id)
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function approve(taskId: string) {
    setBusy(true)
    try {
      await window.tenuis.tasks.approve(taskId)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  async function cancel(taskId: string) {
    await window.tenuis.tasks.cancel(taskId)
    await refresh()
  }

  return (
    <div className="task-layout">
      <aside className="task-list-panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">Project tasks</span>
            <strong>{currentProject?.name ?? 'No project'}</strong>
          </div>
          <span className="count-badge">{tasks.length}</span>
        </div>
        <div className="task-list">
          {tasks.map((task) => (
            <button
              className={selected?.id === task.id ? 'active' : ''}
              key={task.id}
              onClick={() => setSelectedTaskId(task.id)}
              type="button"
            >
              <span className={`task-status ${task.status}`}>{statusIcon(task.status)}</span>
              <span>
                <strong>{task.title}</strong>
                <small>
                  {state.models.find((model) => model.id === task.modelId)?.name ?? 'Auto'} ·{' '}
                  {new Date(task.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </small>
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
          {tasks.length === 0 && (
            <p className="empty-list-copy">Your project tasks will appear here.</p>
          )}
        </div>
      </aside>

      <section className="task-main">
        <PageHeader
          eyebrow={currentProject ? currentProject.name : 'Local workspace'}
          title={selected?.title ?? 'Start with a clear outcome'}
          description={
            selected
              ? `${selectedModel?.name ?? 'Auto'} through ${selectedAccount?.name ?? 'automatic routing'}`
              : 'Ask for a change, investigation or review. Tenuis keeps the files and evidence together.'
          }
          actions={
            selected?.changedFiles.length ? (
              <Button onClick={() => setActiveView('review')} variant="primary">
                <FileDiff size={15} /> Review {selected.changedFiles.length}
              </Button>
            ) : undefined
          }
        />

        {selected ? (
          <div className="task-detail">
            <div className="conversation">
              {selected.messages.map((message) => (
                <article className={`message ${message.role}`} key={message.id}>
                  <header>
                    <span>{message.role === 'user' ? 'You' : state.models.find((model) => model.id === message.modelId)?.name ?? 'Tenuis'}</span>
                    <time>{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                  </header>
                  <div>{message.content || 'No text response.'}</div>
                </article>
              ))}
              {selected.status === 'awaiting-approval' && (
                <article className="approval-card">
                  <div className="approval-icon">
                    <ShieldCheck size={20} />
                  </div>
                  <div>
                    <h3>Changes are ready to apply</h3>
                    <p>
                      {selected.pendingChanges?.length ?? 0} files are waiting for your approval. Review
                      the proposed file list before writing to the project.
                    </p>
                    <div className="approval-files">
                      {selected.pendingChanges?.map((change) => <span key={change.path}>{change.path}</span>)}
                    </div>
                  </div>
                  <div className="approval-actions">
                    <Button onClick={() => void cancel(selected.id)}>Discard</Button>
                    <Button disabled={busy} onClick={() => void approve(selected.id)} variant="primary">
                      <Check size={14} /> Apply changes
                    </Button>
                  </div>
                </article>
              )}
              {selected.error && (
                <article className="error-card">
                  <TriangleAlert size={18} />
                  <div>
                    <strong>Task stopped</strong>
                    <p>{selected.error}</p>
                  </div>
                </article>
              )}
            </div>
            <aside className="activity-panel">
              <div className="section-label">
                <span>
                  <Activity size={14} /> Activity
                </span>
              </div>
              <div className="timeline">
                {selected.events.map((item) => (
                  <div key={item.id}>
                    <span className={`event-dot ${item.type}`} />
                    <div>
                      <strong>{item.title}</strong>
                      {item.detail && <p>{item.detail}</p>}
                      <time>{new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                    </div>
                  </div>
                ))}
              </div>
              <div className="task-stat-grid">
                <span>
                  <Cpu size={14} />
                  <strong>{(selected.inputTokens + selected.outputTokens).toLocaleString()}</strong>
                  tokens
                </span>
                <span>
                  <Route size={14} />
                  <strong>{selectedAccount?.name ?? 'Auto'}</strong>
                  connection
                </span>
                <span>
                  <Code2 size={14} />
                  <strong>{selected.changedFiles.length}</strong>
                  files
                </span>
                <span>
                  <Sparkles size={14} />
                  <strong>${selected.spentUsd.toFixed(3)}</strong>
                  spent
                </span>
              </div>
            </aside>
          </div>
        ) : (
          <div className="task-welcome">
            {!currentProject && (
              <EmptyState
                icon={FolderOpen}
                title="Open a project first"
                description="Tasks run inside a local workspace with explicit filesystem boundaries."
                action={
                  <Button onClick={() => void openProject()} variant="primary">
                    Open project
                  </Button>
                }
              />
            )}
            {currentProject && (
              <div className="starter-grid">
                <button onClick={() => setPrompt('Inspect this project and explain its architecture.')} type="button">
                  <MessageSquare size={18} />
                  <strong>Understand the project</strong>
                  <span>Map the architecture and important flows.</span>
                </button>
                <button onClick={() => setPrompt('Find the highest-impact reliability issue and fix it.')} type="button">
                  <ShieldCheck size={18} />
                  <strong>Improve reliability</strong>
                  <span>Inspect, change and validate one root issue.</span>
                </button>
                <button onClick={() => setPrompt('Review the current Git changes and report concrete findings.')} type="button">
                  <FileDiff size={18} />
                  <strong>Review changes</strong>
                  <span>Inspect the diff with project context.</span>
                </button>
              </div>
            )}
          </div>
        )}

        <div className="composer">
          <textarea
            aria-label="Task request"
            disabled={busy || !currentProject}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void submit()
              }
            }}
            placeholder={currentProject ? `Ask Tenuis to work in ${currentProject.name}` : 'Open a project to start'}
            rows={3}
            value={prompt}
          />
          <footer>
            <div className="composer-selects">
              <select aria-label="Model" onChange={(event) => setModelId(event.target.value)} value={modelId}>
                <option value="auto">Auto model</option>
                {state.models.filter((model) => model.enabled).map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
              <select aria-label="Account pool" onChange={(event) => setPoolId(event.target.value)} value={poolId}>
                <option value="">Any connection</option>
                {state.pools.map((pool) => (
                  <option key={pool.id} value={pool.id}>
                    {pool.name}
                  </option>
                ))}
              </select>
            </div>
            {error && <span className="composer-error">{error}</span>}
            <button aria-label="Send task" disabled={busy || !prompt.trim() || !currentProject} onClick={() => void submit()} type="button">
              {busy ? <LoaderCircle className="spin" size={16} /> : <ArrowUp size={17} />}
            </button>
          </footer>
        </div>
      </section>
    </div>
  )
}
