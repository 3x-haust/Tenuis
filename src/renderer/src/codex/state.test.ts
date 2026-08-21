import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_STATE } from '../../../shared/defaults'
import type { AppState, Project, Task } from '../../../shared/types'
import { useWorkspace } from './state'

const project: Project = {
  id: 'project_state_0001', name: 'State project', trust: 'trusted', git: { isRepository: true, branch: 'main' },
  openedAt: '2026-08-04T00:00:00.000Z', rules: '', excludedPaths: [], validationCommands: []
}

function task(id: string, scope: 'chat' | 'project', draft = ''): Task {
  return {
    id, scope, ...(scope === 'project' ? { projectId: project.id } : {}), title: id, prompt: 'hello', status: 'completed',
    modelId: 'model-gpt-5-6-terra', pinnedRoute: false, spentUsd: 0, inputTokens: 0, outputTokens: 0,
    messages: [
      { id: `${id}_user`, role: 'user', content: 'hello', createdAt: '2026-08-04T00:00:00.000Z' },
      { id: `${id}_assistant`, role: 'assistant', content: `reply ${id}`, createdAt: '2026-08-04T00:00:01.000Z' }
    ],
    queuedPrompts: [], events: [], changedFiles: [], createdAt: '2026-08-04T00:00:00.000Z', updatedAt: '2026-08-04T00:00:01.000Z',
    approvalMode: 'show', ...(draft ? { draft } : {})
  }
}

function state(selection: AppState['selection'], tasks: Task[] = []): AppState {
  return { ...structuredClone(DEFAULT_STATE), projects: [project], tasks, selection }
}

describe('workspace selection and scoped drafts', () => {
  const values = new Map<string, string>()
  const selectionSet = vi.fn(() => new Promise<AppState>(() => undefined))

  beforeEach(() => {
    values.clear()
    selectionSet.mockClear()
    Object.assign(globalThis, {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear()
      },
      window: { threeXhaustDesktop: { selection: { set: selectionSet } } }
    })
    useWorkspace.setState({ data: undefined, projectId: undefined, taskId: undefined, pendingSelectionKey: undefined, prompt: '', attachments: [], scopedComposers: {}, surface: 'chat', error: undefined })
  })

  it('does not let late hydration steal a new-general or new-project selection', () => {
    const chat = task('task_chat_0001', 'chat')
    const old = state({ kind: 'general-chat', threadId: chat.id }, [chat])
    useWorkspace.getState().hydrate(old)

    useWorkspace.getState().newChat()
    useWorkspace.getState().hydrate(old)
    expect(useWorkspace.getState()).toMatchObject({ projectId: undefined, taskId: undefined, pendingSelectionKey: 'general:new' })

    useWorkspace.getState().selectProject(project.id)
    useWorkspace.getState().hydrate(old)
    expect(useWorkspace.getState()).toMatchObject({ projectId: project.id, taskId: undefined, pendingSelectionKey: `project:${project.id}:new` })
  })

  it('keeps unsent drafts isolated while switching between general, project, and existing threads', () => {
    const chat = task('task_chat_0001', 'chat', 'backend chat draft')
    const projectTask = task('task_project_0001', 'project', 'backend project draft')
    useWorkspace.getState().hydrate(state({ kind: 'new-general-chat' }, [chat, projectTask]))
    useWorkspace.getState().setPrompt('new general draft')
    useWorkspace.getState().setAttachments([{ id: 'image_draft_0001', kind: 'image', title: 'draft image', content: 'data:image/png;base64,aGVsbG8=' }])

    useWorkspace.getState().selectProject(project.id)
    useWorkspace.getState().setPrompt('new project draft')
    useWorkspace.getState().selectTask(chat.id)
    useWorkspace.getState().setPrompt('edited chat draft')
    useWorkspace.getState().selectTask(projectTask.id)
    expect(useWorkspace.getState().prompt).toBe('backend project draft')

    useWorkspace.getState().newChat()
    expect(useWorkspace.getState().prompt).toBe('new general draft')
    expect(useWorkspace.getState().attachments.map(({ id }) => id)).toEqual(['image_draft_0001'])
    useWorkspace.getState().selectProject(project.id)
    expect(useWorkspace.getState().prompt).toBe('new project draft')
    useWorkspace.getState().selectTask(chat.id)
    expect(useWorkspace.getState().prompt).toBe('edited chat draft')
  })

  it('turns the sidebar new-session selection into an authoritative scoped intent', () => {
    const projectTask = task('task_project_0001', 'project')
    useWorkspace.getState().hydrate(state({ kind: 'project-task', projectId: project.id, taskId: projectTask.id }, [projectTask]))

    useWorkspace.getState().selectTask(undefined)

    expect(selectionSet).toHaveBeenLastCalledWith({ kind: 'new-project-task', projectId: project.id })
    expect(useWorkspace.getState()).toMatchObject({ projectId: project.id, taskId: undefined, pendingSelectionKey: `project:${project.id}:new` })
  })

  it('rehydrates the selected thread, its messages, and the newest durable local draft', () => {
    const chat = task('task_chat_0001', 'chat', 'older backend draft')
    const persisted = state({ kind: 'general-chat', threadId: chat.id }, [chat])
    useWorkspace.getState().hydrate(persisted)
    useWorkspace.getState().setPrompt('newer local draft')

    useWorkspace.setState({ data: undefined, projectId: undefined, taskId: undefined, pendingSelectionKey: undefined, prompt: '' })
    useWorkspace.getState().hydrate(persisted)

    expect(useWorkspace.getState().taskId).toBe(chat.id)
    expect(useWorkspace.getState().prompt).toBe('newer local draft')
    expect(useWorkspace.getState().data?.tasks[0]?.messages.map(({ content }) => content)).toEqual(['hello', `reply ${chat.id}`])
  })

  it('rejects malformed or unbounded composer storage instead of hydrating arbitrary attachments', () => {
    values.set('3xhaustdesktop.draft.general:new', 'safe prompt fallback')
    values.set('3xhaustdesktop.composer.general:new', JSON.stringify({ prompt: 'unsafe', attachments: [{ id: 'bad', kind: 'shell', title: 'bad', content: 'x' }] }))

    useWorkspace.getState().hydrate(state({ kind: 'new-general-chat' }))

    expect(useWorkspace.getState().prompt).toBe('safe prompt fallback')
    expect(useWorkspace.getState().attachments).toEqual([])
  })
})
