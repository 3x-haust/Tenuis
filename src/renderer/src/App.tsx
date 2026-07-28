import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AppState, FileNode, ViewId } from '../../shared/types'
import { AppContext } from './app-context'
import { Sidebar } from './components'
import { CodeView } from './views/CodeView'
import { ConnectionsView } from './views/ConnectionsView'
import { HistoryView } from './views/HistoryView'
import { ReviewView } from './views/ReviewView'
import { SettingsView } from './views/SettingsView'
import { TasksView } from './views/TasksView'
import { UsageView } from './views/UsageView'

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [activeView, setActiveView] = useState<ViewId>('tasks')
  const [selectedProjectId, setSelectedProjectId] = useState<string>()
  const [selectedTaskId, setSelectedTaskId] = useState<string>()
  const [fileTree, setFileTree] = useState<FileNode[]>([])
  const [error, setError] = useState<string>()

  const refresh = useCallback(async () => {
    const next = await window.tenuis.state.get()
    setState(next)
    return next
  }, [])

  const reloadTree = useCallback(async () => {
    const project = state?.projects.find((item) => item.id === selectedProjectId)
    if (project) setFileTree(await window.tenuis.workspace.tree(project.path))
  }, [selectedProjectId, state?.projects])

  useEffect(() => {
    void refresh()
      .then((next) => {
        const project = next.projects[0]
        if (project) {
          setSelectedProjectId(project.id)
          return window.tenuis.workspace.tree(project.path)
        }
        return []
      })
      .then(setFileTree)
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
  }, [refresh])

  useEffect(() => {
    if (!state) return
    document.documentElement.dataset.theme = state.settings.theme
    document.documentElement.dataset.density = state.settings.density
  }, [state])

  const openProject = useCallback(async () => {
    const result = await window.tenuis.workspace.open()
    if (!result) return
    setSelectedProjectId(result.project.id)
    setFileTree(result.tree)
    await refresh()
    setActiveView('code')
  }, [refresh])

  const selectProject = useCallback(async (projectId: string) => {
    if (!state) return
    const project = state.projects.find((item) => item.id === projectId)
    if (!project) return
    setSelectedProjectId(projectId)
    setFileTree(await window.tenuis.workspace.tree(project.path))
  }, [state])

  const saveState = useCallback(async (next: AppState) => {
    const saved = await window.tenuis.state.save(next)
    setState(saved)
    return saved
  }, [])

  const currentProject = state?.projects.find((item) => item.id === selectedProjectId)
  const currentTask =
    state?.tasks.find((item) => item.id === selectedTaskId) ??
    state?.tasks.find((item) => item.projectId === selectedProjectId)

  const context = useMemo(
    () =>
      state
        ? {
            state,
            currentProject,
            currentTask,
            fileTree,
            activeView,
            selectedTaskId,
            setActiveView,
            setSelectedTaskId,
            selectProject,
            openProject,
            refresh,
            saveState,
            reloadTree
          }
        : null,
    [
      activeView,
      currentProject,
      currentTask,
      fileTree,
      openProject,
      refresh,
      reloadTree,
      saveState,
      selectProject,
      selectedTaskId,
      state
    ]
  )

  if (!context) {
    return (
      <main className="loading-screen">
        <div className="brand-mark">T</div>
        <span>Opening Tenuis</span>
        {error && <small>{error}</small>}
      </main>
    )
  }

  const views: Record<ViewId, React.ReactNode> = {
    tasks: <TasksView />,
    code: <CodeView />,
    review: <ReviewView />,
    connections: <ConnectionsView />,
    usage: <UsageView />,
    history: <HistoryView />,
    settings: <SettingsView />
  }

  return (
    <AppContext.Provider value={context}>
      <div className="app-shell">
        <Sidebar />
        <main className="main-content">{views[activeView]}</main>
      </div>
    </AppContext.Provider>
  )
}
