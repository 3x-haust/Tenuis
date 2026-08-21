export type ProviderKind =
  | 'openai'
  | 'openai-codex'
  | 'anthropic'
  | 'google'
  | 'openrouter'
  | 'openai-compatible'
  | 'cli'

export type RoutingStrategy =
  | 'priority'
  | 'most-remaining'
  | 'lowest-cost'
  | 'lowest-latency'
  | 'balanced'

export type PermissionMode = 'allow' | 'ask' | 'deny'
export type TaskStatus = 'draft' | 'running' | 'awaiting-approval' | 'completed' | 'failed' | 'cancelled'
export type ReviewStatus = 'open' | 'addressed' | 'dismissed'
export type ReasoningEffort = 'low' | 'medium' | 'high'
export type SelectionIntent =
  | { kind: 'general-chat'; threadId: string }
  | { kind: 'project-task'; projectId: string; taskId: string }
  | { kind: 'new-general-chat' }
  | { kind: 'new-project-task'; projectId: string }
export type ViewId =
  | 'tasks'
  | 'code'
  | 'browser'
  | 'review'
  | 'connections'
  | 'usage'
  | 'history'
  | 'settings'

export interface Provider {
  id: string
  name: string
  kind: ProviderKind
  baseUrl: string
  enabled: boolean
  builtin: boolean
}

export interface AccountUsage {
  usedRatio: number | null
  inputTokens: number
  outputTokens: number
  costUsd: number
  resetAt?: string
  lastUpdatedAt?: string
  estimated: boolean
}

export interface Account {
  id: string
  providerId: string
  name: string
  authType: 'api-key' | 'oauth' | 'cli' | 'none'
  secretId?: string
  organization?: string
  command?: string
  enabled: boolean
  priority: number
  reserveRatio: number
  maxConcurrency: number
  activeSessions: number
  latencyMs?: number
  lastError?: string
  lastFailureKind?: 'rate-limit' | 'quota' | 'availability' | 'auth' | 'request'
  cooldownUntil?: string
  usage: AccountUsage
  modelIds: string[]
}
/** Wire contract inferred from the authoritative protocol schema. */
export type ConnectionBinding = import('./protocol').ConnectionBinding
export type MutationFileState = import('./protocol').MutationFileState
export type MutationOperationState = import('./protocol').MutationOperationState

export interface Model {
  id: string
  providerId: string
  remoteId: string
  name: string
  contextWindow: number
  inputCostPerMillion: number
  outputCostPerMillion: number
  supportsTools: boolean
  supportsImages: boolean
  supportsComputerUse: boolean
  enabled: boolean
  favorite: boolean
  fallbackModelIds: string[]
}

export interface ProviderCatalogModel {
  id: string
  name: string
  provider: string
  api: string
  baseUrl: string
  reasoning: boolean
  input: readonly ('text' | 'image')[]
  contextWindow: number
  maxTokens: number
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

export interface ProviderCatalogEntry {
  id: string
  name: string
  baseUrl?: string
  configured: boolean
  authMethods: readonly ('api_key' | 'oauth')[]
  credentialType?: 'api_key' | 'oauth'
  credentialSource?: string
  refreshError?: string
  models: readonly ProviderCatalogModel[]
}

export interface ProviderCatalogSnapshot {
  capturedAt: string
  providers: readonly ProviderCatalogEntry[]
}

export interface AccountPool {
  id: string
  name: string
  accountIds: string[]
  modelIds: string[]
  strategy: RoutingStrategy
  sessionSticky: boolean
  allowPaidFallback: boolean
  fallbackPoolId?: string
}

export interface PermissionPolicy {
  readFiles: PermissionMode
  writeFiles: PermissionMode
  deleteFiles: PermissionMode
  terminal: PermissionMode
  git: PermissionMode
  network: PermissionMode
  externalTools: PermissionMode
  computerUse: PermissionMode
  outsideProject: PermissionMode
}

export interface AppSettings {
  theme: 'dark' | 'light' | 'system'
  density: 'comfortable' | 'compact'
  defaultModelId: string | 'auto'
  defaultPoolId?: string
  reviewModelId: string | 'same' | 'auto'
  planningMode: 'direct' | 'show' | 'approve' | 'approve-write'
  dailyBudgetUsd?: number
  taskBudgetUsd?: number
  harnessTokenLimit: number
  interfaceFontSize: number
  editorFontSize: number
  shortcuts: Record<KeyboardShortcutAction, string>
  permissions: PermissionPolicy
}

export type KeyboardShortcutAction =
  | 'newTask'
  | 'toggleSidebar'
  | 'toggleInspector'
  | 'toggleAgentCode'
  | 'quickOpen'
  | 'workspaceSearch'
  | 'toggleTerminal'
  | 'openSettings'

export interface Project {
  id: string
  name: string
  trust: 'trusted' | 'untrusted'
  git: {
    isRepository: boolean
    branch?: string
  }
  openedAt: string
  defaultModelId?: string
  defaultPoolId?: string
  rules: string
  excludedPaths: string[]
  validationCommands: string[]
  pinned?: boolean
}

export interface FileNode {
  name: string
  path: string
  kind: 'file' | 'directory'
  children?: FileNode[]
}

export interface SearchHit {
  path: string
  line: number
  preview: string
}

export interface GitChange {
  path: string
  previousPath?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'conflicted' | 'untracked'
  additions: number
  deletions: number
}

export type GitChangesResult =
  | { status: 'clean'; changes: [] }
  | { status: 'changes'; changes: GitChange[] }
  | { status: 'not-repository'; changes: [] }

export interface FileDiff {
  path: string
  oldText: string
  newText: string
}

export interface TerminalRunResult {
  command: string
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
}

export interface ReviewComment {
  id: string
  taskId: string
  filePath: string
  side: 'old' | 'new'
  startLine: number
  endLine: number
  context: string
  body: string
  status: ReviewStatus
  revision: string
  createdAt: string
  addressedAt?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  createdAt: string
  editedAt?: string
  modelId?: string
  attachments?: ContextAttachment[]
}

export interface TaskEvent {
  id: string
  type:
    | 'created'
    | 'route'
    | 'message'
    | 'tool'
    | 'file'
    | 'validation'
    | 'approval'
    | 'error'
    | 'completed'
  title: string
  detail?: string
  createdAt: string
}

export interface Task {
  id: string
  /** Absent on legacy records, where project scope is implied. */
  scope?: 'project' | 'chat'
  projectId?: string
  title: string
  prompt: string
  status: TaskStatus
  modelId: string | 'auto'
  reasoningEffort?: ReasoningEffort
  accountId?: string
  poolId?: string
  pinnedRoute: boolean
  budgetUsd?: number
  spentUsd: number
  inputTokens: number
  outputTokens: number
  messages: ChatMessage[]
  queuedPrompts: QueuedPrompt[]
  processedRequestKeys?: string[]
  events: TaskEvent[]
  changedFiles: string[]
  pendingChanges?: FileChange[]
  pendingDiff?: string
  pendingPatch?: PendingPatch
  metrics?: {
    providerCalls: number
    providerCacheHitCalls: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    modelLatencyMs: number
    toolCalls: number
    toolSuccesses: number
    toolDurationMs: number
  }
  createdAt: string
  updatedAt: string
  error?: string
  approvalMode: AppSettings['planningMode']
  pinned?: boolean
  archived?: boolean
  draft?: string
  scheduledAt?: string
  runtimeSessionId?: string
  connectionBindingId?: string
}

export interface PendingPatch {
  patchId: string
  turnId: string
  revisionId: string
  files: string[]
  diff: string
  state: 'proposed' | 'applied' | 'rejected' | 'closed'
  createdAt: string
  decidedAt?: string
}

export interface FileChange {
  path: string
  content: string
}

export interface MemoryItem {
  id: string
  scope: 'global' | 'project'
  projectId?: string
  content: string
  createdAt: string
}

export interface Skill {
  id: string
  name: string
  description: string
  instructions: string
  enabled: boolean
}

export interface McpServer {
  id: string
  name: string
  command: string
  args: string[]
  enabled: boolean
}

export interface ContextAttachment {
  id: string
  kind: 'browser' | 'code' | 'image'
  title: string
  content: string
}

export interface QueuedPrompt {
  prompt: string
  attachments: ContextAttachment[]
  requestKey?: string
}

export interface TaskCheckpoint {
  id: string
  taskId: string
  projectId: string
  title: string
  createdAt: string
  files: Array<{ path: string; content: string }>
}

export interface AppState {
  selection: SelectionIntent
  providers: Provider[]
  accounts: Account[]
  models: Model[]
  pools: AccountPool[]
  projects: Project[]
  tasks: Task[]
  checkpoints: TaskCheckpoint[]
  reviewComments: ReviewComment[]
  memories: MemoryItem[]
  skills: Skill[]
  mcpServers: McpServer[]
  settings: AppSettings
}

export interface RouteRequest {
  modelId: string | 'auto'
  poolId?: string
  projectId?: string
  taskId?: string
  requiredContext?: number
  requiresTools?: boolean
  existingAccountId?: string
}

export interface RouteDecision {
  model: Model
  account: Account
  provider: Provider
  pool?: AccountPool
  reason: string
}

export interface AccountInput {
  account: Omit<Account, 'id' | 'secretId' | 'usage' | 'activeSessions'>
  secret?: string
}

export interface SkillInput {
  id?: string
  name: string
  description: string
  instructions: string
  enabled: boolean
}

export type MemoryInput =
  | { scope: 'global'; content: string }
  | { scope: 'project'; projectId: string; content: string }

export interface McpServerInput {
  id?: string
  name: string
  command: string
  args: string[]
  enabled: boolean
}

interface TaskRequestBase {
  prompt: string
  modelId: string | 'auto'
  poolId?: string
  budgetUsd?: number
  approvalMode: AppSettings['planningMode']
  reasoningEffort?: ReasoningEffort
  attachments?: ContextAttachment[]
}

export type TaskRequest =
  | (TaskRequestBase & { scope: 'project'; projectId: string })
  | (TaskRequestBase & { scope: 'chat'; projectId?: never })

export interface TaskResult {
  task: Task
  assistantText: string
}

export interface TerminalResult {
  command: string
  stdout: string
  stderr: string
  exitCode: number
}
export interface GitExtensionCandidate {
  readonly source: string
  readonly repositoryUrl: string
  readonly requestedRef?: string
  readonly commit: string
  readonly treeDigest: string
  readonly manifestDigest: string
  readonly licenseDigest?: string
  readonly installedAt: string
  readonly status: 'candidate'
  readonly enabled: false
}

export interface ThreeXhaustDesktopApi {
  menu: {
    onCommand(listener: (command: 'open-project' | 'new-task' | 'settings' | 'toggle-sidebar' | 'toggle-inspector' | 'toggle-agent-code' | 'toggle-terminal') => void): () => void
  }
  browser: {
    openExternal(url: string): Promise<void>
    navigate(url: string): Promise<AgentBrowserStatus>
    back(): Promise<AgentBrowserStatus>
    forward(): Promise<AgentBrowserStatus>
    reload(): Promise<AgentBrowserStatus>
    status(): Promise<AgentBrowserStatus>
    observe(): Promise<AgentBrowserObservation>
    observeAccessibility(): Promise<AgentBrowserAccessibilityObservation>
    act(action: import('./protocol').ComputerAction): Promise<AgentBrowserActionResult>
    capture(): Promise<string>
    setVisible(visible: boolean, bounds?: BrowserBounds): Promise<AgentBrowserStatus>
  }
  desktop: {
    listApplications(): Promise<DesktopApplicationList>
    observe(target: DesktopApplicationTarget): Promise<DesktopAccessibilityObservation>
    act(target: DesktopApplicationTarget, action: import('./protocol').ComputerAction): Promise<DesktopActionResult>
  }
  state: {
    get(): Promise<AppState>
    save(next: AppState): Promise<AppState>
    export(): Promise<string | null>
    import(): Promise<AppState | null>
    onChanged(listener: (state: AppState) => void): () => void
  }
  selection: {
    set(intent: SelectionIntent): Promise<AppState>
  }
  runtime: {
    status(): Promise<'stopped' | 'starting' | 'ready' | 'crashed'>
    readEvents(sessionId: string, fromSeq: number, limit?: number): Promise<import('./protocol').RendererFrame>
  }
  models: {
    catalog(): Promise<ProviderCatalogSnapshot>
    refresh(): Promise<ProviderCatalogSnapshot>
  }
  benchmarks: {
    latest(projectId: string): Promise<import('./real-benchmark').RealBenchmarkReport | null>
    executors(projectId: string): Promise<import('./benchmark-comparison').ComparisonBenchmarkReceipt | null>
  }
  accounts: {
    save(input: AccountInput): Promise<AppState>
    loginOAuth(input: AccountInput): Promise<AppState>
    remove(accountId: string): Promise<AppState>
    hasSecret(accountId: string): Promise<boolean>
  }
  workspace: {
    open(): Promise<{ project: Project; tree: FileNode[] } | null>
    tree(projectId: string): Promise<FileNode[]>
    read(projectId: string, relativePath: string): Promise<string>
    saveEditorBuffer(projectId: string, relativePath: string, content: string, expectedContent: string): Promise<string>
    search(projectId: string, query: string): Promise<SearchHit[]>
    gitChanges(projectId: string): Promise<GitChangesResult>
    diff(projectId: string, relativePath: string): Promise<FileDiff>
    runCommand(projectId: string, command: string, timeoutMs?: number): Promise<TerminalRunResult>
  }
  routing: {
    preview(request: RouteRequest): Promise<RouteDecision>
  }
  tasks: {
    create(request: TaskRequest): Promise<TaskResult>
    followUp(taskId: string, prompt: string, attachments?: ContextAttachment[], configuration?: { modelId?: string | 'auto'; reasoningEffort?: ReasoningEffort; approvalMode?: AppSettings['planningMode'] }): Promise<Task>
    updateMetadata(taskId: string, metadata: { title?: string; pinned?: boolean; archived?: boolean; draft?: string }): Promise<AppState>
    editMessage(taskId: string, messageId: string, content: string): Promise<Task>
    revise(taskId: string, commentIds: string[], modelId?: string): Promise<TaskResult>
    approve(taskId: string): Promise<AppState>
    reject(taskId: string): Promise<AppState>
    cancel(taskId: string): Promise<AppState>
  }
  checkpoints: {
    create(taskId: string, title?: string, paths?: string[]): Promise<TaskCheckpoint>
    restore(checkpointId: string, expectedFiles?: Array<{ path: string; content: string }>): Promise<AppState>
  }
  patches: {
    apply(patchId: string): Promise<AppState>
    reject(patchId: string): Promise<AppState>
    close(patchId: string): Promise<AppState>
  }
  reviews: {
    save(comment: Omit<ReviewComment, 'id' | 'createdAt' | 'revision'>): Promise<AppState>
    update(commentId: string, status: ReviewStatus): Promise<AppState>
  }
  extensions: {
    testMcp(server: McpServer): Promise<{ ok: boolean; detail: string }>
    saveSkill(input: SkillInput): Promise<AppState>
    removeSkill(skillId: string): Promise<AppState>
    saveMemory(input: MemoryInput): Promise<AppState>
    removeMemory(memoryId: string): Promise<AppState>
    saveMcp(input: McpServerInput): Promise<AppState>
    removeMcp(serverId: string): Promise<AppState>
    git: {
      list(): Promise<readonly GitExtensionCandidate[]>
      install(source: string): Promise<GitExtensionCandidate>
      checkUpdate(source: string): Promise<GitExtensionCandidate>
      remove(treeDigest: string): Promise<void>
    }
  }
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface AgentBrowserStatus {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
}

export interface AgentBrowserObservation extends AgentBrowserStatus {
  text: string
  capturedAt: string
}

export interface AgentBrowserAccessibilityObservation {
  digest: string
  capturedAt: string
  elements: Array<{
    role: 'button' | 'link' | 'field' | 'menu-item' | 'window'
    name: string
  }>
}

export interface AgentBrowserActionResult {
  method: 'accessibility' | 'coordinates'
  digest: string
}

export interface DesktopApplication {
  pid: number
  name: string
  bundleId: string
  active: boolean
}

export interface DesktopApplicationTarget {
  pid: number
}

export interface DesktopApplicationList {
  platform: 'darwin' | 'win32' | 'linux'
  trusted: boolean
  applications: DesktopApplication[]
}

export interface DesktopAccessibilityObservation {
  application: {
    pid: number
    name: string
    frontmost: boolean
  }
  digest: string
  capturedAt: string
  durationMs: number
  elements: Array<{
    role: 'button' | 'link' | 'field' | 'menu-item' | 'window'
    name: string
  }>
}

export interface DesktopActionResult {
  method: 'accessibility' | 'coordinates'
  digest: string
  completedAt: string
  durationMs: number
}
