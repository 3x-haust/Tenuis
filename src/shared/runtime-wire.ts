import { z } from 'zod'
import { ApprovalDecisionSchema, ApprovalSchema, DurableEventSchema, MutationOperationSchema, ProtocolVersionSchema, RendererFrameSchema } from './protocol'
import { SemanticOutputSchema } from './semantic-runtime'

const RequestIdSchema = z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/)
const DataDirectorySchema = z.string().min(1).max(4096)
const SessionIdSchema = DurableEventSchema.shape.sessionId
const WireIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
const SemanticPromptSchema = z.string().min(1).max(64_000)
const ProjectRootSchema = z.string().min(1).max(4_096).refine((value) => !value.includes('\0'), 'project root contains a null byte')
const ProviderRouteSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
const ProviderCredentialSchema = z.string().min(1).max(16_384).refine((value) => !value.includes('\0'))
const ApprovalModeSchema = z.enum(['direct', 'show', 'approve', 'approve-write'])
const PermissionModeSchema = z.enum(['allow', 'ask', 'deny'])
const PermissionPolicySchema = z.object({
  readFiles: PermissionModeSchema,
  writeFiles: PermissionModeSchema,
  deleteFiles: PermissionModeSchema,
  terminal: PermissionModeSchema,
  git: PermissionModeSchema,
  network: PermissionModeSchema,
  externalTools: PermissionModeSchema,
  computerUse: PermissionModeSchema,
  outsideProject: PermissionModeSchema,
}).strict()
export const RUNTIME_EVENT_DATABASE_NAME = '3xhaustdesktop-runtime.sqlite' as const
export const RUNTIME_SESSION_DATABASE_NAME = '3xhaustpi-state.sqlite' as const

const RuntimeImageSchema = z.object({
  data: z.string().min(1).max(65_536).regex(/^[A-Za-z0-9+/=]+$/),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp'])
}).strict()

export const RuntimeRequestSchema = z.discriminatedUnion('type', [
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('runtime.ping') }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('runtime.initialize'), dataDirectory: DataDirectorySchema }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('event.append'), event: DurableEventSchema }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('event.frame'), sessionId: SessionIdSchema, fromSeq: z.number().int().positive(), limit: z.number().int().min(1).max(256) }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('approval.consume'), approval: ApprovalSchema, decision: ApprovalDecisionSchema, trustedNowEpochMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('approval.register'), approval: ApprovalSchema }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('mutation.register'), operation: MutationOperationSchema }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('session.start'),
    sessionId: SessionIdSchema,
    projectId: WireIdSchema.optional(),
    connectionBindingId: WireIdSchema,
    projectRoot: ProjectRootSchema,
    prompt: SemanticPromptSchema,
    images: z.array(RuntimeImageSchema).max(4).optional(),
    provider: ProviderRouteSchema.optional(),
    model: ProviderRouteSchema.optional(),
    credential: ProviderCredentialSchema.optional(),
    approvalMode: ApprovalModeSchema,
    permissions: PermissionPolicySchema,
    strict: z.boolean(),
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('conversation.complete'),
    sessionId: SessionIdSchema,
    provider: ProviderRouteSchema,
    model: ProviderRouteSchema,
    credential: ProviderCredentialSchema.optional(),
    system: SemanticPromptSchema,
    prompt: SemanticPromptSchema,
    images: z.array(RuntimeImageSchema).max(4).optional(),
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('session.resume'),
    sessionId: SessionIdSchema,
    credential: ProviderCredentialSchema.optional(),
    approvalMode: ApprovalModeSchema,
    permissions: PermissionPolicySchema,
    strict: z.boolean(),
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('session.steer'),
    sessionId: SessionIdSchema,
    prompt: SemanticPromptSchema,
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('session.followUp'),
    sessionId: SessionIdSchema,
    prompt: SemanticPromptSchema,
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('session.cancel'),
    sessionId: SessionIdSchema,
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('session.approve'),
    sessionId: SessionIdSchema,
    patchId: WireIdSchema,
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('session.reject'),
    sessionId: SessionIdSchema,
    patchId: WireIdSchema,
  }).strict(),
  z.object({
    protocolVersion: ProtocolVersionSchema,
    requestId: RequestIdSchema,
    type: z.literal('semantic.compile'),
    projectId: WireIdSchema,
    turnId: WireIdSchema,
    output: SemanticOutputSchema,
  }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, type: z.literal('runtime.shutdown') }).strict(),
])

const SemanticInvocationResultSchema = z.object({
  capability: z.enum(['searchText', 'searchSymbol', 'readRanges', 'applyPatch', 'getDiagnostics']),
  risk: z.enum(['read', 'write']),
  cache: z.enum(['revision', 'bypass']),
  timeoutMs: z.number().int().positive().max(120_000),
  maxAttempts: z.number().int().min(1).max(3),
  idempotencyKey: WireIdSchema,
  input: z.record(z.string(), z.unknown()),
}).strict()

const SemanticRecipeResultSchema = z.object({
  kind: z.enum(['inspect', 'read', 'modify', 'verify']),
  invocations: z.array(SemanticInvocationResultSchema).min(1).max(64),
}).strict()

export const SemanticRuntimeResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('session.accepted'),
    sessionId: SessionIdSchema,
    turnId: WireIdSchema,
  }).strict(),
  z.object({
    kind: z.literal('semantic.compiled'),
    sessionId: SessionIdSchema,
    turnId: WireIdSchema,
    recipe: SemanticRecipeResultSchema,
  }).strict(),
  z.object({
    kind: z.literal('observation'),
    invocationId: WireIdSchema,
    status: z.enum(['succeeded', 'failed', 'blocked', 'timed-out', 'cancelled']),
    summary: z.string().min(1).max(4_096),
    artifact: z.object({
      digest: z.string().length(64).regex(/^[a-f0-9]+$/),
      byteLength: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }).strict(),
  }).strict(),
])

export const RuntimeResponseSchema = z.discriminatedUnion('ok', [
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, ok: z.literal(true), result: z.unknown() }).strict(),
  z.object({ protocolVersion: ProtocolVersionSchema, requestId: RequestIdSchema, ok: z.literal(false), error: z.object({ code: z.string().min(1).max(128), message: z.string().min(1).max(2048), retryable: z.boolean() }).strict() }).strict(),
])

export const RuntimeReadySchema = z.object({
  protocolVersion: ProtocolVersionSchema,
  type: z.literal('runtime.ready'),
  runtimeInstanceId: RequestIdSchema,
}).strict()

const CodingTaskUsageSchema = z.object({
  input: z.number().int().min(0).nullable(),
  output: z.number().int().min(0).nullable(),
  cacheRead: z.number().int().min(0).nullable(),
}).strict()
const CodingCapabilitySchema = z.enum(['searchText', 'searchSymbol', 'readRanges', 'applyPatch', 'getDiagnostics'])
export const RuntimeCodingEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session.started'),
    sessionId: SessionIdSchema,
    provider: ProviderRouteSchema,
    model: ProviderRouteSchema,
    objective: SemanticPromptSchema,
  }).strict(),
  z.object({
    type: z.literal('model.completed'),
    responseId: WireIdSchema,
    usage: CodingTaskUsageSchema,
    durationMs: z.number().finite().min(0).max(1_800_000),
  }).strict(),
  z.object({ type: z.literal('capability.started'), capability: CodingCapabilitySchema }).strict(),
  z.object({
    type: z.literal('capability.completed'),
    capability: CodingCapabilitySchema,
    success: z.boolean(),
    durationMs: z.number().finite().min(0).max(1_800_000),
    summary: z.string().min(1).max(4_096),
  }).strict(),
  z.object({
    type: z.literal('patch.proposed'),
    patchId: WireIdSchema,
    targetRevision: z.string().length(71).regex(/^sha256:[a-f0-9]{64}$/),
    diff: z.string().min(1).max(1_000_000),
    files: z.array(z.string().min(1).max(4_096)).min(1).max(1_024),
  }).strict(),
  z.object({ type: z.literal('patch.decision'), patchId: WireIdSchema, approved: z.boolean() }).strict(),
  z.object({
    type: z.literal('diagnostics.completed'),
    success: z.boolean(),
    command: z.string().min(1).max(4_096),
    output: z.string().max(65_536),
    durationMs: z.number().finite().min(0).max(1_800_000),
  }).strict(),
  z.object({ type: z.literal('assistant.message'), text: z.string().min(1).max(65_536) }).strict(),
  z.object({
    type: z.literal('session.completed'),
    sessionId: SessionIdSchema,
    outcome: z.enum(['completed', 'rejected']),
    decision: z.string().min(1).max(128),
    usage: CodingTaskUsageSchema,
  }).strict(),
  z.object({
    type: z.literal('session.failed'),
    sessionId: SessionIdSchema,
    message: z.string().min(1).max(2_048),
  }).strict(),
])

export const RuntimePushSchema = z.object({
  protocolVersion: ProtocolVersionSchema,
  type: z.literal('runtime.event'),
  sessionId: SessionIdSchema,
  event: RuntimeCodingEventSchema,
}).strict()

export type RuntimeRequest = z.infer<typeof RuntimeRequestSchema>
export type RuntimeSessionRequest = Extract<RuntimeRequest, { type: 'session.start' | 'session.resume' }>
export type RuntimeResponse = z.infer<typeof RuntimeResponseSchema>
export type RuntimeReady = z.infer<typeof RuntimeReadySchema>
export type RuntimeCodingEvent = z.infer<typeof RuntimeCodingEventSchema>
export type RuntimePush = z.infer<typeof RuntimePushSchema>
export type RuntimeFrameResult = z.infer<typeof RendererFrameSchema>

export function shouldAutoApproveRuntimeSession(request: RuntimeSessionRequest): boolean {
  return request.approvalMode === 'direct' && request.permissions.writeFiles === 'allow'
}
