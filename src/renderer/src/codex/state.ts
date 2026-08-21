import { create } from 'zustand'
import type { AppState, ContextAttachment, FileNode, ProviderCatalogSnapshot } from '../../../shared/types'
import { appStateSchema, composerDraftSchema, fileTreeSchema, runtimeStatusSchema } from '../workbench/schema'
import { readCanonicalStorage } from './legacy-storage'

export type Surface = 'chat' | 'review' | 'code'
export type Inspector = 'tools' | 'files' | 'changes' | 'browser' | 'context' | 'terminal' | 'checkpoints'
export type SettingsSection = 'engines' | 'usage' | 'archived' | 'extensions' | 'harness' | 'permissions' | 'browser' | 'appearance' | 'shortcuts' | 'advanced'

interface WorkspaceState {
  data?: AppState
  catalog?: ProviderCatalogSnapshot
  runtime: 'checking' | 'stopped' | 'starting' | 'ready' | 'crashed'
  projectId?: string
  taskId?: string
  surface: Surface
  inspector: Inspector
  leftOpen: boolean
  rightOpen: boolean
  leftWidth: number
  rightWidth: number
  settingsOpen: boolean
  settingsSection: SettingsSection
  sideChatOpen: boolean
  bottomPanelOpen: boolean
  prompt: string
  attachments: ContextAttachment[]
  tree: FileNode[]
  selectedFile?: string
  fileContent: string
  busy: boolean
  reasoningEffort: 'low'|'medium'|'high'
  error?: string
  pendingSelectionKey?: string
  scopedComposers: Record<string, { prompt: string; attachments: ContextAttachment[] }>
  hydrate(value: unknown): void
  setCatalog(value: ProviderCatalogSnapshot): void
  setRuntime(value: unknown): void
  selectProject(projectId: string, taskId?: string): void
  newChat(): void
  selectTask(taskId?: string): void
  setSurface(surface: Surface): void
  openInspector(inspector: Inspector): void
  setLeftOpen(value: boolean): void
  setRightOpen(value: boolean): void
  setLeftWidth(value: number): void
  setRightWidth(value: number): void
  openSettings(section?: SettingsSection): void
  closeSettings(): void
  setSideChatOpen(value: boolean): void
  setBottomPanelOpen(value: boolean): void
  setPrompt(value: string): void
  setAttachments(value: ContextAttachment[]): void
  setTree(value: unknown): void
  setFile(path?: string, content?: string): void
  setBusy(value: boolean): void
  setReasoningEffort(value:'low'|'medium'|'high'):void
  setError(value?: string): void
}

const LEFT_WIDTH_DEFAULT = 252
const RIGHT_WIDTH_DEFAULT = 380

function storedWidth(key: string, fallback: number, minimum: number, maximum: number) {
  const value = typeof localStorage === 'undefined' ? NaN : Number(readCanonicalStorage(localStorage, key))
  return Number.isFinite(value) ? Math.min(maximum, Math.max(minimum, value)) : fallback
}

function rememberWidth(key: string, value: number) {
  if (typeof localStorage !== 'undefined') localStorage.setItem(key, String(Math.round(value)))
}

function scopeKey(projectId?: string, taskId?: string) {
  return taskId ? `task:${taskId}` : projectId ? `project:${projectId}:new` : 'general:new'
}

function intentKey(intent: AppState['selection']) {
  if (intent.kind === 'general-chat') return scopeKey(undefined, intent.threadId)
  if (intent.kind === 'project-task') return scopeKey(intent.projectId, intent.taskId)
  if (intent.kind === 'new-project-task') return scopeKey(intent.projectId)
  return scopeKey()
}

function readDraft(key: string, fallback = '') {
  if (typeof localStorage === 'undefined') return fallback
  return readCanonicalStorage(localStorage, `3xhaustdesktop.draft.${key}`) ?? fallback
}

function rememberDraft(key: string, value: string) {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(`3xhaustdesktop.draft.${key}`, value)
}

function readComposer(key: string, fallback = ''): { prompt: string; attachments: ContextAttachment[] } {
  if (typeof localStorage !== 'undefined') {
    try {
      const serialized=readCanonicalStorage(localStorage, `3xhaustdesktop.composer.${key}`)
      if(serialized&&serialized.length<=1_000_000){const parsed=composerDraftSchema.parse(JSON.parse(serialized));return {prompt:parsed.prompt,attachments:parsed.attachments}}
    } catch {
      // A malformed or quota-truncated local draft falls back to the durable task draft.
    }
  }
  return {prompt:readDraft(key,fallback),attachments:[]}
}

function rememberComposer(key: string, prompt: string, attachments: ContextAttachment[]) {
  rememberDraft(key,prompt)
  if(typeof localStorage==='undefined')return
  try{const serialized=JSON.stringify(composerDraftSchema.parse({prompt,attachments}));if(serialized.length<=1_000_000)localStorage.setItem(`3xhaustdesktop.composer.${key}`,serialized);else localStorage.removeItem(`3xhaustdesktop.composer.${key}`)}catch{
    // The prompt remains durable even when a large image exceeds browser storage quota.
  }
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  runtime: 'checking',
  surface: 'chat',
  inspector: 'tools',
  leftOpen: true,
  rightOpen: true,
  leftWidth: storedWidth('3xhaustdesktop.leftWidth', LEFT_WIDTH_DEFAULT, 210, 420),
  rightWidth: storedWidth('3xhaustdesktop.rightWidth', Math.min(RIGHT_WIDTH_DEFAULT, 360), 280, 520),
  settingsOpen: false,
  settingsSection: 'engines',
  sideChatOpen: false,
  bottomPanelOpen: false,
  prompt: '',
  attachments: [],
  scopedComposers: {},
  tree: [],
  fileContent: '',
  busy: false,
  reasoningEffort: 'medium',
  hydrate(value) {
    const data = appStateSchema.parse(value) as unknown as AppState
    set((current) => {
      const intent = data.selection
      const incomingKey = intentKey(intent)
      const waitingForSelection = current.pendingSelectionKey && current.pendingSelectionKey !== incomingKey
      const taskId = waitingForSelection ? current.taskId : intent.kind === 'general-chat' ? intent.threadId : intent.kind === 'project-task' ? intent.taskId : undefined
      const projectId = waitingForSelection ? current.projectId : intent.kind === 'project-task' || intent.kind === 'new-project-task' ? intent.projectId : undefined
      const task = taskId ? data.tasks.find((candidate) => candidate.id === taskId && !candidate.archived) : undefined
      const previousTask = current.data?.tasks.find((candidate) => candidate.id === taskId)
      const enteredApproval = task?.status === 'awaiting-approval' && previousTask?.status !== 'awaiting-approval'
      const nextKey = scopeKey(projectId, taskId)
      const changedScope = current.data===undefined||nextKey !== scopeKey(current.projectId, current.taskId)
      const scoped = current.scopedComposers[nextKey]??readComposer(nextKey,task?.draft??'')
      return {
        data,
        projectId,
        taskId,
        pendingSelectionKey: current.pendingSelectionKey === incomingKey ? undefined : current.pendingSelectionKey,
        rightOpen: enteredApproval ? true : current.rightOpen,
        inspector: enteredApproval ? 'changes' : current.inspector,
        prompt: changedScope ? scoped.prompt : current.prompt,
        attachments: changedScope ? scoped.attachments : current.attachments,
      }
    })
  },
  setCatalog(catalog) { set({ catalog }) },
  setRuntime(value) { set({ runtime: runtimeStatusSchema.parse(value) }) },
  selectProject(projectId, taskId) {
    const intent = taskId ? { kind:'project-task' as const, projectId, taskId } : { kind:'new-project-task' as const, projectId }
    const key = intentKey(intent)
    const scoped=get().scopedComposers[key]??readComposer(key)
    set({ projectId, taskId, pendingSelectionKey:key, prompt:scoped.prompt, attachments:scoped.attachments, surface:'chat' })
    void window.threeXhaustDesktop.selection.set(intent).then((value)=>get().hydrate(value)).catch((cause)=>set({pendingSelectionKey:undefined,error:cause instanceof Error?cause.message:String(cause)}))
  },
  newChat() {
    const intent = {kind:'new-general-chat' as const}
    const key = intentKey(intent)
    const scoped=get().scopedComposers[key]??readComposer(key)
    set({ projectId: undefined, taskId: undefined, pendingSelectionKey:key, surface: 'chat', prompt: scoped.prompt, attachments: scoped.attachments, tree: [], selectedFile: undefined, fileContent: '', sideChatOpen: false })
    void window.threeXhaustDesktop.selection.set(intent).then((value)=>get().hydrate(value)).catch((cause)=>set({pendingSelectionKey:undefined,error:cause instanceof Error?cause.message:String(cause)}))
  },
  selectTask(taskId) {
    if(!taskId){const current=get();if(current.projectId)current.selectProject(current.projectId);else current.newChat();return}
    set((current)=>{
      const task=current.data?.tasks.find(item=>item.id===taskId)
      if(!task){const key=scopeKey(current.projectId,taskId);const scoped=current.scopedComposers[key]??readComposer(key);return {taskId,prompt:scoped.prompt,attachments:scoped.attachments,surface:'chat'}}
      const intent=task.scope==='chat'?{kind:'general-chat' as const,threadId:task.id}:{kind:'project-task' as const,projectId:task.projectId!,taskId:task.id}
      const key=intentKey(intent)
      void window.threeXhaustDesktop.selection.set(intent).then((value)=>get().hydrate(value)).catch((cause)=>set({pendingSelectionKey:undefined,error:cause instanceof Error?cause.message:String(cause)}))
      const scoped=current.scopedComposers[key]??readComposer(key,task.draft??'')
      return { taskId, projectId:task.scope==='chat'?undefined:task.projectId, pendingSelectionKey:key, prompt:scoped.prompt, attachments:scoped.attachments, surface:'chat', ...(task.scope==='chat'?{tree:[],selectedFile:undefined,fileContent:'',sideChatOpen:false}:{}) }
    })
  },
  setSurface(surface) { set({ surface }) },
  openInspector(inspector) { set((current)=>({ inspector, rightOpen: true, leftOpen:typeof window!=='undefined'&&window.innerWidth<=760?false:current.leftOpen, rightWidth:inspector==='changes'?Math.min(428,Math.max(420,current.rightWidth)):inspector==='terminal'?Math.max(320,current.rightWidth):current.rightWidth })) },
  setLeftOpen(leftOpen) { set((current)=>({ leftOpen, rightOpen:leftOpen&&typeof window!=='undefined'&&window.innerWidth<=760?false:current.rightOpen })) },
  setRightOpen(rightOpen) { set((current)=>({ rightOpen, leftOpen:rightOpen&&typeof window!=='undefined'&&window.innerWidth<=760?false:current.leftOpen })) },
  setLeftWidth(leftWidth) {
    const value = Math.min(420, Math.max(210, Math.round(leftWidth)))
    rememberWidth('3xhaustdesktop.leftWidth', value)
    set({ leftWidth: value })
  },
  setRightWidth(rightWidth) {
    const value = Math.min(520, Math.max(280, Math.round(rightWidth)))
    rememberWidth('3xhaustdesktop.rightWidth', value)
    set({ rightWidth: value })
  },
  openSettings(settingsSection = 'engines') { set({ settingsOpen: true, settingsSection }) },
  closeSettings() { set({ settingsOpen: false }) },
  setSideChatOpen(sideChatOpen) { set({ sideChatOpen }) },
  setBottomPanelOpen(bottomPanelOpen) { set({ bottomPanelOpen }) },
  setPrompt(prompt) { const current=get();const key=scopeKey(current.projectId,current.taskId);rememberComposer(key,prompt,current.attachments);set({ prompt, scopedComposers:{...current.scopedComposers,[key]:{prompt,attachments:current.attachments}} }) },
  setAttachments(attachments) { const current=get();const key=scopeKey(current.projectId,current.taskId);rememberComposer(key,current.prompt,attachments);set({ attachments, scopedComposers:{...current.scopedComposers,[key]:{prompt:current.prompt,attachments}} }) },
  setTree(value) { set({ tree: fileTreeSchema.parse(value) }) },
  setFile(selectedFile, fileContent = '') { set({ selectedFile, fileContent }) },
  setBusy(busy) { set({ busy }) },
  setReasoningEffort(reasoningEffort){set({reasoningEffort})},
  setError(error) { set({ error }) },
}))
