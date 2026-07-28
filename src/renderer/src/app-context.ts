import { createContext, useContext } from 'react'
import type { AppState, FileNode, Project, Task, ViewId } from '../../shared/types'

export interface AppContextValue {
  state: AppState
  currentProject?: Project
  currentTask?: Task
  fileTree: FileNode[]
  activeView: ViewId
  selectedTaskId?: string
  setActiveView(view: ViewId): void
  setSelectedTaskId(taskId?: string): void
  selectProject(projectId: string): Promise<void>
  openProject(): Promise<void>
  refresh(): Promise<AppState>
  saveState(next: AppState): Promise<AppState>
  reloadTree(): Promise<void>
}

export const AppContext = createContext<AppContextValue | null>(null)

export function useApp(): AppContextValue {
  const value = useContext(AppContext)
  if (!value) throw new Error('AppContext is not available.')
  return value
}
