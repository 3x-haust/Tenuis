export type ProviderKind =
  | 'openai'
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
export type ViewId = 'tasks' | 'code' | 'review' | 'connections' | 'usage' | 'history' | 'settings'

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
  usage: AccountUsage
  modelIds: string[]
}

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
  permissions: PermissionPolicy
}

export interface Project {
  id: string
  name: string
  path: string
  openedAt: string
  defaultModelId?: string
  defaultPoolId?: string
  rules: string
  excludedPaths: string[]
  validationCommands: string[]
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
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'
  additions: number
  deletions: number
}

export interface FileDiff {
  path: string
  oldText: string
  newText: string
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
  modelId?: string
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
  projectId: string
  title: string
  prompt: string
  status: TaskStatus
  modelId: string | 'auto'
  accountId?: string
  poolId?: string
  pinnedRoute: boolean
  budgetUsd?: number
  spentUsd: number
  inputTokens: number
  outputTokens: number
  messages: ChatMessage[]
  events: TaskEvent[]
  changedFiles: string[]
  pendingChanges?: FileChange[]
  createdAt: string
  updatedAt: string
  error?: string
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

export interface AppState {
  providers: Provider[]
  accounts: Account[]
  models: Model[]
  pools: AccountPool[]
  projects: Project[]
  tasks: Task[]
  reviewComments: ReviewComment[]
  memories: MemoryItem[]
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

export interface TaskRequest {
  projectId: string
  prompt: string
  modelId: string | 'auto'
  poolId?: string
  budgetUsd?: number
  approvalMode: AppSettings['planningMode']
}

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

export interface TenuisApi {
  state: {
    get(): Promise<AppState>
    save(next: AppState): Promise<AppState>
    export(): Promise<string | null>
    import(): Promise<AppState | null>
  }
  accounts: {
    save(input: AccountInput): Promise<AppState>
    remove(accountId: string): Promise<AppState>
    hasSecret(accountId: string): Promise<boolean>
  }
  workspace: {
    open(): Promise<{ project: Project; tree: FileNode[] } | null>
    tree(projectPath: string): Promise<FileNode[]>
    read(projectPath: string, relativePath: string): Promise<string>
    write(projectPath: string, relativePath: string, content: string): Promise<void>
    search(projectPath: string, query: string): Promise<SearchHit[]>
    gitChanges(projectPath: string): Promise<GitChange[]>
    diff(projectPath: string, relativePath: string): Promise<FileDiff>
    run(projectPath: string, command: string): Promise<TerminalResult>
  }
  routing: {
    preview(request: RouteRequest): Promise<RouteDecision>
  }
  tasks: {
    create(request: TaskRequest): Promise<TaskResult>
    revise(taskId: string, commentIds: string[], modelId?: string): Promise<TaskResult>
    approve(taskId: string): Promise<AppState>
    cancel(taskId: string): Promise<AppState>
  }
  reviews: {
    save(comment: Omit<ReviewComment, 'id' | 'createdAt' | 'revision'>): Promise<AppState>
    update(commentId: string, status: ReviewStatus): Promise<AppState>
  }
}
