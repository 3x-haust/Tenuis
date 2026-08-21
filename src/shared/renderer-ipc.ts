import { z } from 'zod'
import {
  AccountIdSchema,
  ComputerActionSchema,
  ModelIdSchema,
  ProjectIdSchema,
  ProjectRelativePathSchema,
  ProtocolVersionSchema,
  SessionIdSchema,
  TaskIdSchema
} from './protocol'

export const RENDERER_IPC_CHANNEL = '3xhaustdesktop:invoke' as const
export const RENDERER_PUSH_CHANNEL = '3xhaustdesktop:push' as const
export const MENU_COMMAND_CHANNEL = '3xhaustdesktop:menu-command' as const

const OpaqueIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/i, 'must be an opaque identifier')
const IdempotencyKeySchema = z.string().min(16).max(128).regex(/^[a-zA-Z0-9_-]+$/, 'must be an opaque idempotency key')
const SequenceSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
const LimitSchema = z.number().int().min(1).max(256)
const UrlSchema = z.string().url().max(2048).refine((value) => {
  const protocol = new URL(value).protocol
  return protocol === 'http:' || protocol === 'https:'
}, 'URL must use HTTP or HTTPS')
const QuerySchema = z.string().min(1).max(1024)
const WorkspaceTextSchema = z.string().max(65_536)
const TerminalCommandSchema = z.string().trim().min(1).max(2_048).refine((value) => !value.includes('\0'), 'must not contain a null byte')
const TerminalTimeoutSchema = z.number().int().min(1_000).max(120_000)
const PromptSchema = z.string().min(1).max(16_384)
const GitExtensionSourceSchema = z.string().min(1).max(512)
const GitExtensionTreeDigestSchema = z.string().regex(/^[a-fA-F0-9]{64}$/, 'must be a 64-character hexadecimal digest')
const GitPathSchema = z.string().min(1).max(32_768).refine((value) => !value.includes('\0'), 'must not contain a null byte')
const GitChangeSchema = z.object({
  path: GitPathSchema,
  previousPath: GitPathSchema.optional(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed', 'copied', 'conflicted', 'untracked']),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0)
}).strict()
export const GitChangesResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('clean'), changes: z.array(GitChangeSchema).length(0) }).strict(),
  z.object({ status: z.literal('changes'), changes: z.array(GitChangeSchema).min(1).max(16_384) }).strict(),
  z.object({ status: z.literal('not-repository'), changes: z.array(GitChangeSchema).length(0) }).strict()
])

function validateBoundedPayload(value: unknown, context: z.RefinementCtx): void {
  const seen = new Set<unknown>()
  let nodes = 0
  const visit = (current: unknown, depth: number): boolean => {
    nodes += 1
    if (nodes > 10_000 || depth > 32) return false
    if (typeof current === 'string') return current.length <= 65_536
    if (current === null || typeof current === 'boolean') return true
    if (typeof current === 'number') return Number.isFinite(current)
    if (typeof current !== 'object' || seen.has(current)) return false
    seen.add(current)
    if (Array.isArray(current)) return current.length <= 1_024 && current.every((item) => visit(item, depth + 1))
    if (Object.getPrototypeOf(current) !== Object.prototype && Object.getPrototypeOf(current) !== null) return false
    const entries = Object.entries(current)
    return entries.length <= 256 && entries.every(([key, item]) => key.length <= 256 && visit(item, depth + 1))
  }
  if (!visit(value, 0)) context.addIssue({ code: 'custom', message: 'payload must be bounded JSON-compatible data' })
}

const OMIT_PAYLOAD_VALUE = Symbol('omit-renderer-payload-value')

export function normalizeRendererPayload(value: unknown): unknown {
  const ancestors = new Set<object>()
  let nodes = 0
  const visit = (current: unknown, depth: number): unknown | typeof OMIT_PAYLOAD_VALUE => {
    nodes += 1
    if (nodes > 10_000 || depth > 32) throw new Error('Renderer payload exceeds structural limits.')
    if (current === undefined) return OMIT_PAYLOAD_VALUE
    if (typeof current === 'string') {
      if (current.length > 65_536) throw new Error('Renderer payload contains oversized text.')
      return current
    }
    if (current === null || typeof current === 'boolean') return current
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) throw new Error('Renderer payload contains an invalid number.')
      return current
    }
    if (typeof current !== 'object') throw new Error('Renderer payload contains an unsupported value.')
    if (ancestors.has(current)) throw new Error('Renderer payload contains a cycle.')
    if (
      Object.getPrototypeOf(current) !== Object.prototype &&
      Object.getPrototypeOf(current) !== null &&
      !Array.isArray(current)
    ) throw new Error('Renderer payload contains a non-plain object.')
    ancestors.add(current)
    try {
      if (Array.isArray(current)) {
        if (current.length > 1_024) throw new Error('Renderer payload array is too large.')
        return current.map((item) => {
          const normalized = visit(item, depth + 1)
          return normalized === OMIT_PAYLOAD_VALUE ? null : normalized
        })
      }
      const entries = Object.entries(current)
      if (entries.length > 256) throw new Error('Renderer payload object is too large.')
      const normalized: Record<string, unknown> = {}
      for (const [key, item] of entries) {
        if (key.length > 256) throw new Error('Renderer payload key is too large.')
        const child = visit(item, depth + 1)
        if (child !== OMIT_PAYLOAD_VALUE) normalized[key] = child
      }
      return normalized
    } finally {
      ancestors.delete(current)
    }
  }
  const normalized = visit(value, 0)
  return normalized === OMIT_PAYLOAD_VALUE ? null : normalized
}

/** Broad legacy domain values are contained to bounded, JSON-compatible payloads at the IPC boundary. */
export const BoundedPayloadSchema = z.unknown().superRefine(validateBoundedPayload)
const ModelSelectionSchema = z.union([z.literal('auto'), ModelIdSchema])
const ApprovalModeSchema = z.enum(['direct', 'show', 'approve', 'approve-write'])
const ReasoningEffortSchema = z.enum(['low', 'medium', 'high'])
const SelectionIntentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('general-chat'), threadId: TaskIdSchema }).strict(),
  z.object({ kind: z.literal('project-task'), projectId: ProjectIdSchema, taskId: TaskIdSchema }).strict(),
  z.object({ kind: z.literal('new-general-chat') }).strict(),
  z.object({ kind: z.literal('new-project-task'), projectId: ProjectIdSchema }).strict()
])
const RouteRequestSchema = z.object({
  modelId: ModelSelectionSchema,
  poolId: OpaqueIdSchema.optional(),
  projectId: ProjectIdSchema.optional(),
  taskId: TaskIdSchema.optional(),
  requiredContext: z.number().int().min(1).max(10_000_000).optional(),
  requiresTools: z.boolean().optional(),
  existingAccountId: AccountIdSchema.optional()
}).strict()
const ContextAttachmentSchema = z.object({
  id: OpaqueIdSchema,
  kind: z.enum(['browser', 'code', 'image']),
  title: z.string().min(1).max(1024),
  content: z.string().max(65_536)
}).strict()
const TaskRequestFields = {
  prompt: PromptSchema,
  modelId: ModelSelectionSchema,
  poolId: OpaqueIdSchema.optional(),
  budgetUsd: z.number().finite().min(0).max(1_000_000).optional(),
  approvalMode: ApprovalModeSchema,
  reasoningEffort: ReasoningEffortSchema,
  attachments: z.array(ContextAttachmentSchema).max(256).optional()
}
const TaskRequestSchema = z.discriminatedUnion('scope', [
  z.object({ ...TaskRequestFields, scope: z.literal('project'), projectId: ProjectIdSchema }).strict(),
  z.object({ ...TaskRequestFields, scope: z.literal('chat') }).strict()
])
const ReviewCommentSchema = z.object({
  taskId: TaskIdSchema,
  filePath: ProjectRelativePathSchema,
  side: z.enum(['old', 'new']),
  startLine: z.number().int().min(1).max(10_000_000),
  endLine: z.number().int().min(1).max(10_000_000),
  context: z.string().max(65_536),
  body: z.string().min(1).max(16_384),
  status: z.enum(['open', 'addressed', 'dismissed']),
  addressedAt: z.string().datetime({ offset: true }).optional()
}).strict().refine((comment) => comment.endLine >= comment.startLine, 'end line must follow start line')
const McpServerSchema = z.object({
  id: OpaqueIdSchema,
  name: z.string().min(1).max(256),
  command: z.string().min(1).max(1024),
  args: z.array(z.string().max(4096)).max(64),
  enabled: z.boolean()
}).strict()
const SkillInputSchema = z.object({
  id: OpaqueIdSchema.optional(),
  name: z.string().trim().min(1).max(256),
  description: z.string().trim().max(1_024),
  instructions: z.string().trim().min(1).max(16_384),
  enabled: z.boolean()
}).strict()
const MemoryInputSchema = z.discriminatedUnion('scope', [
  z.object({
    scope: z.literal('global'),
    content: z.string().trim().min(1).max(16_384)
  }).strict(),
  z.object({
    scope: z.literal('project'),
    projectId: ProjectIdSchema,
    content: z.string().trim().min(1).max(16_384)
  }).strict()
])
const McpServerInputSchema = z.object({
  id: OpaqueIdSchema.optional(),
  name: z.string().trim().min(1).max(256),
  command: z.string().trim().min(1).max(1_024),
  args: z.array(z.string().max(4_096)).max(64),
  enabled: z.boolean()
}).strict()

const RequestFields = {
  protocolVersion: ProtocolVersionSchema,
  requestId: OpaqueIdSchema,
  idempotencyKey: IdempotencyKeySchema
}
const BrowserBoundsSchema = z.object({
  x: z.number().finite().min(0).max(10_000),
  y: z.number().finite().min(0).max(10_000),
  width: z.number().finite().min(1).max(10_000),
  height: z.number().finite().min(1).max(10_000)
}).strict()
const DesktopApplicationTargetSchema = z.object({
  pid: z.number().int().min(1).max(2_147_483_647)
}).strict()

export const RendererIpcRequestSchema = z.discriminatedUnion('operation', [
  z.object({ ...RequestFields, operation: z.literal('browser.openExternal'), url: UrlSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.navigate'), url: UrlSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.back') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.forward') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.reload') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.status') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.observe') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.observeAccessibility') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.act'), action: ComputerActionSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('browser.capture') }).strict(),
  z.object({
    ...RequestFields,
    operation: z.literal('browser.setVisible'),
    visible: z.boolean(),
    bounds: BrowserBoundsSchema.optional()
  }).strict(),
  z.object({ ...RequestFields, operation: z.literal('desktop.listApplications') }).strict(),
  z.object({
    ...RequestFields,
    operation: z.literal('desktop.observe'),
    target: DesktopApplicationTargetSchema
  }).strict(),
  z.object({
    ...RequestFields,
    operation: z.literal('desktop.act'),
    target: DesktopApplicationTargetSchema,
    action: ComputerActionSchema
  }).strict(),
  z.object({ ...RequestFields, operation: z.literal('state.get') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('state.save'), state: BoundedPayloadSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('ui.selection.set'), intent: SelectionIntentSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('state.export') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('state.import') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('runtime.status') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('models.catalog') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('models.refresh') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('runtime.readEvents'), sessionId: SessionIdSchema, fromSeq: SequenceSchema, limit: LimitSchema.optional() }).strict(),
  z.object({ ...RequestFields, operation: z.literal('benchmarks.latest'), projectId: ProjectIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('benchmarks.executors'), projectId: ProjectIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('accounts.save'), input: BoundedPayloadSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('accounts.loginOAuth'), input: BoundedPayloadSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('accounts.remove'), accountId: AccountIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('accounts.hasSecret'), accountId: AccountIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.open') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.tree'), projectId: ProjectIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.read'), projectId: ProjectIdSchema, relativePath: ProjectRelativePathSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.saveEditorBuffer'), projectId: ProjectIdSchema, relativePath: ProjectRelativePathSchema, content: WorkspaceTextSchema, expectedContent: WorkspaceTextSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.search'), projectId: ProjectIdSchema, query: QuerySchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.gitChanges'), projectId: ProjectIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.diff'), projectId: ProjectIdSchema, relativePath: ProjectRelativePathSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('workspace.runCommand'), projectId: ProjectIdSchema, command: TerminalCommandSchema, timeoutMs: TerminalTimeoutSchema.optional() }).strict(),
  z.object({ ...RequestFields, operation: z.literal('routing.preview'), request: RouteRequestSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.create'), request: TaskRequestSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.followUp'), taskId: TaskIdSchema, prompt: PromptSchema, attachments: z.array(ContextAttachmentSchema).max(256).optional(), configuration: z.object({ modelId: ModelSelectionSchema.optional(), reasoningEffort: ReasoningEffortSchema.optional(), approvalMode: ApprovalModeSchema.optional() }).strict().optional() }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.updateMetadata'), taskId: TaskIdSchema, metadata: z.object({ title: z.string().trim().min(1).max(160).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(), draft: z.string().max(64_000).optional() }).strict() }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.editMessage'), taskId: TaskIdSchema, messageId: OpaqueIdSchema, content: PromptSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.revise'), taskId: TaskIdSchema, commentIds: z.array(OpaqueIdSchema).min(1).max(256), modelId: OpaqueIdSchema.optional() }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.approve'), taskId: TaskIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.reject'), taskId: TaskIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('tasks.cancel'), taskId: TaskIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('checkpoints.create'), taskId: TaskIdSchema, title: z.string().trim().min(1).max(160).optional(), paths: z.array(ProjectRelativePathSchema).max(1024).optional() }).strict(),
  z.object({ ...RequestFields, operation: z.literal('checkpoints.restore'), checkpointId: OpaqueIdSchema, expectedFiles: z.array(z.object({ path: ProjectRelativePathSchema, content: WorkspaceTextSchema }).strict()).max(1024).optional() }).strict(),
  z.object({ ...RequestFields, operation: z.enum(['patches.apply', 'patches.reject', 'patches.close']), patchId: OpaqueIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('reviews.save'), comment: ReviewCommentSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('reviews.update'), commentId: OpaqueIdSchema, status: z.enum(['open', 'addressed', 'dismissed']) }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.testMcp'), server: McpServerSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.skill.save'), input: SkillInputSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.skill.remove'), skillId: OpaqueIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.memory.save'), input: MemoryInputSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.memory.remove'), memoryId: OpaqueIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.mcp.save'), input: McpServerInputSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.mcp.remove'), serverId: OpaqueIdSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.git.list') }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.git.install'), source: GitExtensionSourceSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.git.checkUpdate'), source: GitExtensionSourceSchema }).strict(),
  z.object({ ...RequestFields, operation: z.literal('extensions.git.remove'), treeDigest: GitExtensionTreeDigestSchema }).strict(),
])
export type RendererIpcRequest = z.infer<typeof RendererIpcRequestSchema>

const ErrorSchema = z.object({
  code: z.enum(['invalid-request', 'forbidden', 'conflict', 'not-found', 'expired', 'unavailable', 'internal']),
  message: z.string().min(1).max(1024),
  retryable: z.boolean()
}).strict()

export const RendererIpcResponseSchema = z.discriminatedUnion('status', [
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: OpaqueIdSchema, idempotencyKey: IdempotencyKeySchema, status: z.literal('ok'), result: BoundedPayloadSchema }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: OpaqueIdSchema, idempotencyKey: IdempotencyKeySchema, status: z.literal('error'), error: ErrorSchema }).strict()
])
export type RendererIpcResponse = z.infer<typeof RendererIpcResponseSchema>
export const RendererPushSchema = z.object({
  protocolVersion: ProtocolVersionSchema,
  type: z.literal('state.changed'),
  eventId: OpaqueIdSchema,
  emittedAt: z.string().datetime({ offset: true }),
  state: BoundedPayloadSchema
}).strict()
export type RendererPush = z.infer<typeof RendererPushSchema>

export function parseRendererIpcResponse(request: RendererIpcRequest, response: unknown): unknown {
  const parsed = RendererIpcResponseSchema.parse(response)
  if (parsed.requestId !== request.requestId || parsed.idempotencyKey !== request.idempotencyKey) {
    throw new Error('IPC response does not match its request')
  }
  if (parsed.status === 'error') throw new Error(`${parsed.error.code}: ${parsed.error.message}`)
  return parsed.result
}
