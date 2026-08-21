import { z } from 'zod'

export * from './semantic-runtime'

/** The only wire version accepted by the initial 3xhaustDesktop protocol. */
export const PROTOCOL_VERSION = 1 as const

const id = (name: string) => z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/i, `${name} must be an opaque identifier`)
export const ProtocolVersionSchema = z.literal(PROTOCOL_VERSION)
const SequenceSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const PositiveSequenceSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
const TimestampSchema = z.string().datetime({ offset: true })
const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/i, 'digest must be a SHA-256 hex digest')
const NonceSchema = z.string().min(16).max(128).regex(/^[a-zA-Z0-9_-]+$/, 'nonce must be opaque')
const ShortTextSchema = z.string().min(1).max(16_384)
const EpochMsSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const MAX_APPROVAL_LIFETIME_MS = 15 * 60 * 1000
const MAX_BROWSER_ATTACHMENT_BYTES = 1_000_000

export const ProjectIdSchema = id('project id').brand<'ProjectId'>()
export const TaskIdSchema = id('task id').brand<'TaskId'>()
export const SessionIdSchema = id('session id').brand<'SessionId'>()
export const AccountIdSchema = id('account id').brand<'AccountId'>()
export const ConnectionIdSchema = id('connection id').brand<'ConnectionId'>()
export const ApprovalIdSchema = id('approval id').brand<'ApprovalId'>()
export const EventIdSchema = id('event id').brand<'EventId'>()
export const OperationIdSchema = id('operation id').brand<'OperationId'>()
export const BrowserAttachmentIdSchema = id('browser attachment id').brand<'BrowserAttachmentId'>()
export const IntegrationIdSchema = id('integration id').brand<'IntegrationId'>()
export const EngineIdSchema = id('engine id').brand<'EngineId'>()
export const ProviderIdSchema = id('provider id').brand<'ProviderId'>()
export const ModelIdSchema = id('model id').brand<'ModelId'>()
export const ProfileIdSchema = id('profile id').brand<'ProfileId'>()
export const CredentialRefSchema = z.string().regex(/^cred_[A-Za-z0-9_-]{16,128}$/, 'credential reference must be an opaque cred_ reference').refine(
  (value) => !/(sk-|api[_-]?key|token|secret|bearer|password|oauth|ghp_|xox[baprs]-)/i.test(value),
  'credential reference must not contain secret material or provider-secret prefixes'
).brand<'CredentialRef'>()

export type ProjectId = z.infer<typeof ProjectIdSchema>
export type TaskId = z.infer<typeof TaskIdSchema>
export type SessionId = z.infer<typeof SessionIdSchema>
export type AccountId = z.infer<typeof AccountIdSchema>
export type ConnectionId = z.infer<typeof ConnectionIdSchema>
export type ApprovalId = z.infer<typeof ApprovalIdSchema>
export type EventId = z.infer<typeof EventIdSchema>
export type OperationId = z.infer<typeof OperationIdSchema>
export type BrowserAttachmentId = z.infer<typeof BrowserAttachmentIdSchema>

export const ProjectRelativePathSchema = z.string().min(1).max(1024).refine((path) =>
  !path.includes('\0') && !path.includes('\\') && !path.startsWith('/') && !/^[a-z]:/i.test(path) &&
  path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
  'path must be a normalized project-relative path'
).brand<'ProjectRelativePath'>()
export type ProjectRelativePath = z.infer<typeof ProjectRelativePathSchema>

const CommandMetaFields = { protocolVersion: ProtocolVersionSchema, requestId: id('request id'), idempotencyKey: NonceSchema }
export const RuntimeCommandSchema = z.discriminatedUnion('type', [
  z.object({ ...CommandMetaFields, type: z.literal('session.start'), sessionId: SessionIdSchema, taskId: TaskIdSchema, connectionId: ConnectionIdSchema }).strict(),
  z.object({ ...CommandMetaFields, type: z.literal('session.cancel'), sessionId: SessionIdSchema, reason: z.string().min(1).max(512) }).strict(),
  z.object({ ...CommandMetaFields, type: z.literal('session.continue'), sessionId: SessionIdSchema, input: ShortTextSchema }).strict(),
  z.object({ ...CommandMetaFields, type: z.literal('tool.result'), sessionId: SessionIdSchema, callId: id('tool call id'), ok: z.boolean(), output: z.string().max(1_000_000) }).strict()
])
export type RuntimeCommand = z.infer<typeof RuntimeCommandSchema>

export const CapabilityCacheDomainSchema = z.enum(['none', 'session', 'project', 'provider'])
export const CapabilityCacheEligibilitySchema = z.enum(['eligible', 'ineligible'])
export const CapabilityCacheDispositionSchema = z.enum(['hit', 'miss', 'bypass', 'not-run'])
export const CapabilityCacheSchema = z.object({
  domain: CapabilityCacheDomainSchema,
  eligibility: CapabilityCacheEligibilitySchema,
  disposition: CapabilityCacheDispositionSchema
}).strict().superRefine((cache, context) => {
  if (cache.domain === 'none' && cache.disposition !== 'bypass') context.addIssue({ code: 'custom', message: 'no cache domain must bypass cache' })
  if (cache.eligibility === 'ineligible' && !['bypass', 'not-run'].includes(cache.disposition)) context.addIssue({ code: 'custom', message: 'ineligible cache cannot hit or miss' })
  if (cache.eligibility === 'eligible' && cache.disposition === 'bypass') context.addIssue({ code: 'custom', message: 'eligible cache cannot bypass cache' })
})
export const CapabilityObservationSchema = z.object({
  byteLength: z.number().int().min(0).max(1_000_000),
  digest: DigestSchema.optional()
}).strict().superRefine((observation, context) => {
  if (observation.byteLength === 0 && observation.digest !== undefined) context.addIssue({ code: 'custom', message: 'empty observations must not have a digest' })
  if (observation.byteLength > 0 && observation.digest === undefined) context.addIssue({ code: 'custom', message: 'non-empty observations require a digest' })
})
export const CapabilityPatchSchema = z.object({
  byteLength: z.number().int().min(1).max(10_000_000),
  digest: DigestSchema,
  fileCount: z.number().int().min(1).max(100_000)
}).strict()
const LogicalCallIdSchema = id('logical call id')
const CapabilityNameSchema = z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/i, 'capability must be a bounded opaque name')
const AttemptSchema = z.number().int().min(1).max(1_000)
const DurationUsSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const CapabilityPayloads = [
  z.object({ kind: z.literal('capability.requested'), logicalCallId: LogicalCallIdSchema, capability: CapabilityNameSchema, operationDigest: DigestSchema, cache: CapabilityCacheSchema }).strict(),
  z.object({ kind: z.literal('capability.execution.started'), logicalCallId: LogicalCallIdSchema, attempt: AttemptSchema }).strict(),
  z.object({ kind: z.literal('capability.execution.finished'), logicalCallId: LogicalCallIdSchema, attempt: AttemptSchema, outcome: z.enum(['succeeded', 'failed', 'timed-out', 'cancelled']), durationUs: DurationUsSchema, observation: CapabilityObservationSchema.optional() }).strict(),
  z.object({ kind: z.literal('capability.finished'), logicalCallId: LogicalCallIdSchema, resolution: z.enum(['succeeded', 'failed', 'blocked', 'timed-out', 'cancelled']), retryCount: z.number().int().min(0).max(999), durationUs: DurationUsSchema, cache: CapabilityCacheSchema, observation: CapabilityObservationSchema.optional(), patch: CapabilityPatchSchema.optional() }).strict()
] as const
export const DurablePayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session.started'), taskId: TaskIdSchema, connectionId: ConnectionIdSchema }).strict(),
  z.object({ kind: z.literal('turn.started'), turnId: id('turn id'), mode: z.enum(['prompt', 'steer', 'followUp']) }).strict(),
  z.object({ kind: z.literal('semantic.received'), turnId: id('turn id'), outputKind: z.enum(['intent', 'patchProposal']) }).strict(),
  z.object({ kind: z.literal('recipe.compiled'), turnId: id('turn id'), recipeKind: z.enum(['inspect', 'read', 'modify', 'verify']), capabilities: z.array(CapabilityNameSchema).min(1).max(64) }).strict(),
  z.object({ kind: z.literal('turn.completed'), turnId: id('turn id') }).strict(),
  z.object({ kind: z.literal('assistant.delta'), text: z.string().min(1).max(32_768) }).strict(),
  z.object({ kind: z.literal('tool.requested'), callId: id('tool call id'), tool: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal('tool.completed'), callId: id('tool call id'), digest: DigestSchema }).strict(),
  z.object({ kind: z.literal('approval.requested'), approvalId: ApprovalIdSchema, digest: DigestSchema, summary: ShortTextSchema }).strict(),
  z.object({ kind: z.literal('approval.decided'), approvalId: ApprovalIdSchema, digest: DigestSchema, decision: z.enum(['approve', 'reject']), decisionNonce: NonceSchema }).strict(),
  z.object({ kind: z.literal('mutation.updated'), operationId: OperationIdSchema, state: z.enum(['planned', 'awaiting-approval', 'applying', 'applied', 'failed', 'indeterminate', 'reverted']) }).strict(),
  z.object({ kind: z.literal('session.failed'), code: z.string().min(1).max(128), message: ShortTextSchema }).strict(),
  z.object({ kind: z.literal('session.completed'), outcome: z.enum(['completed', 'cancelled', 'failed']) }).strict(),
  ...CapabilityPayloads
])
export type DurablePayload = z.infer<typeof DurablePayloadSchema>
export type CapabilityLifecyclePayload = Extract<DurablePayload, { kind: `capability.${string}` }>
export type ValidatedCapabilityCall = {
  logicalCallId: string
  capability: string
  operationDigest: string
  cache: z.infer<typeof CapabilityCacheSchema>
  attempts: Array<{ attempt: number, outcome: 'succeeded' | 'failed' | 'timed-out' | 'cancelled', durationUs: number, observation?: z.infer<typeof CapabilityObservationSchema> }>
  terminal: Extract<CapabilityLifecyclePayload, { kind: 'capability.finished' }>
}
type CapabilityAccumulator = {
  requested?: Extract<CapabilityLifecyclePayload, { kind: 'capability.requested' }>
  starts: Set<number>
  attempts: Map<number, Extract<CapabilityLifecyclePayload, { kind: 'capability.execution.finished' }>>
  terminal?: Extract<CapabilityLifecyclePayload, { kind: 'capability.finished' }>
}
export function validateCapabilityLifecycles(events: readonly DurableEvent[], requireComplete = true): ValidatedCapabilityCall[] {
  const calls = new Map<string, CapabilityAccumulator>()
  for (const event of events) {
    const payload = event.payload
    if (payload.kind !== 'capability.requested' && payload.kind !== 'capability.execution.started' && payload.kind !== 'capability.execution.finished' && payload.kind !== 'capability.finished') continue
    const call: CapabilityAccumulator = calls.get(payload.logicalCallId) ?? { starts: new Set(), attempts: new Map() }
    calls.set(payload.logicalCallId, call)
    if (payload.kind === 'capability.requested') {
      if (call.requested || call.terminal || call.starts.size) throw new Error('duplicate or late capability request')
      call.requested = payload
    } else if (!call.requested) {
      throw new Error('capability request missing')
    } else if (call.terminal) {
      throw new Error('capability event after terminal')
    } else if (payload.kind === 'capability.execution.started') {
      if (payload.attempt !== call.starts.size + 1 || call.starts.has(payload.attempt) || call.attempts.has(payload.attempt)) throw new Error('capability attempt starts must be contiguous')
      if (payload.attempt > 1 && !call.attempts.has(payload.attempt - 1)) throw new Error('capability retry starts before its prior attempt finishes')
      call.starts.add(payload.attempt)
    } else if (payload.kind === 'capability.execution.finished') {
      if (!call.starts.has(payload.attempt) || call.attempts.has(payload.attempt)) throw new Error('capability attempt finished without one start')
      call.attempts.set(payload.attempt, payload)
    } else {
      call.terminal = payload
    }
  }
  const validated: ValidatedCapabilityCall[] = []
  for (const call of calls.values()) {
    if (!call.requested) throw new Error('capability request missing')
    const attempts = [...call.attempts.values()].sort((a, b) => a.attempt - b.attempt)
    if (attempts.some((attempt, index) => attempt.attempt !== index + 1) || call.starts.size !== attempts.length) throw new Error('capability attempts must be contiguous')
    if (!call.terminal) {
      if (requireComplete) throw new Error('capability terminal missing')
      continue
    }
    const terminal = call.terminal
    if (terminal.retryCount !== Math.max(0, attempts.length - 1)) throw new Error('capability retry count does not match attempts')
    if (terminal.resolution === 'blocked' && attempts.length) throw new Error('blocked capability cannot start')
    if (terminal.cache.disposition === 'hit' && attempts.length) throw new Error('cache hit capability cannot start')
    if (terminal.resolution === 'succeeded' && terminal.cache.disposition !== 'hit' && attempts.at(-1)?.outcome !== 'succeeded') throw new Error('successful capability requires a successful final attempt')
    if (terminal.resolution !== 'succeeded' && attempts.at(-1)?.outcome === 'succeeded') throw new Error('unsuccessful capability cannot follow a successful attempt')
    if (attempts.length && terminal.resolution !== 'blocked' && attempts.at(-1)?.outcome !== terminal.resolution) throw new Error('capability terminal resolution must match its final attempt outcome')
    if (terminal.resolution === 'blocked' && terminal.cache.disposition === 'hit') throw new Error('blocked capability cannot be a cache hit')
    if (terminal.cache.disposition === 'hit' && terminal.resolution !== 'succeeded') throw new Error('cache hit capability must succeed')
    if (terminal.cache.disposition === 'miss' && attempts.length === 0) throw new Error('cache miss capability must start')
    if (terminal.durationUs < attempts.reduce((sum, attempt) => sum + attempt.durationUs, 0)) throw new Error('capability terminal duration cannot be shorter than its attempts')
    validated.push({
      logicalCallId: call.requested.logicalCallId,
      capability: call.requested.capability,
      operationDigest: call.requested.operationDigest,
      cache: terminal.cache,
      attempts: attempts.map(({ attempt, outcome, durationUs, observation }) => ({
        attempt,
        outcome,
        durationUs,
        ...(observation ? { observation } : {})
      })),
      terminal
    })
  }
  return validated
}
export const DurableEventSchema = z.object({ protocolVersion: ProtocolVersionSchema, eventId: EventIdSchema, sessionId: SessionIdSchema, seq: PositiveSequenceSchema, idempotencyKey: NonceSchema, occurredAt: TimestampSchema, payload: DurablePayloadSchema }).strict()
export type DurableEvent = z.infer<typeof DurableEventSchema>
export const DurableCommitSchema = z.object({ protocolVersion: ProtocolVersionSchema, event: DurableEventSchema, committedAt: TimestampSchema, commitId: NonceSchema }).strict()
export const DurableAckSchema = z.object({ protocolVersion: ProtocolVersionSchema, eventId: EventIdSchema, commitId: NonceSchema, acknowledgedAt: TimestampSchema }).strict()
/** Call only after durable storage returns the matching commit receipt. */
export function createCommitAck(commit: unknown, acknowledgedAt: string): z.infer<typeof DurableAckSchema> {
  const parsedCommit = DurableCommitSchema.parse(commit)
  TimestampSchema.parse(acknowledgedAt)
  return { protocolVersion: PROTOCOL_VERSION, eventId: parsedCommit.event.eventId, commitId: parsedCommit.commitId, acknowledgedAt }
}

export const RendererFrameSchema = z.object({ protocolVersion: ProtocolVersionSchema, sessionId: SessionIdSchema, fromSeq: PositiveSequenceSchema, throughSeq: PositiveSequenceSchema, events: z.array(DurableEventSchema).min(1).max(256) }).strict().superRefine((frame, context) => {
  if (frame.fromSeq > frame.throughSeq || frame.events.length !== frame.throughSeq - frame.fromSeq + 1) context.addIssue({ code: 'custom', message: 'frame bounds require contiguous events', path: ['events'] })
  frame.events.forEach((event, index) => { if (event.sessionId !== frame.sessionId || event.seq !== frame.fromSeq + index) context.addIssue({ code: 'custom', message: 'frame events must be contiguous and bound to the session', path: ['events', index] }) })
})
export type RendererFrame = z.infer<typeof RendererFrameSchema>
export function validateRendererFrame(frame: unknown, expectedNextSeq: number): RendererFrame {
  const parsed = RendererFrameSchema.parse(frame)
  if (parsed.fromSeq !== expectedNextSeq) throw new Error('renderer frame has an offset gap or replay')
  return parsed
}

export const ApprovalSchema = z.object({ protocolVersion: ProtocolVersionSchema, approvalId: ApprovalIdSchema, sessionId: SessionIdSchema, digest: DigestSchema, targetRevision: DigestSchema, createdAt: TimestampSchema, expiresAt: TimestampSchema, operationIds: z.array(OperationIdSchema).min(1).max(128) }).strict().superRefine((approval, context) => {
  const created = Date.parse(approval.createdAt); const expires = Date.parse(approval.expiresAt)
  if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= created) context.addIssue({ code: 'custom', message: 'approval expiry must follow its creation', path: ['expiresAt'] })
  if (expires - created > MAX_APPROVAL_LIFETIME_MS) context.addIssue({ code: 'custom', message: 'approval lifetime exceeds maximum', path: ['expiresAt'] })
})
export type Approval = z.infer<typeof ApprovalSchema>
export const ApprovalDecisionSchema = z.object({ protocolVersion: ProtocolVersionSchema, approvalId: ApprovalIdSchema, digest: DigestSchema, targetRevision: DigestSchema, decision: z.enum(['approve', 'reject']), idempotencyKey: NonceSchema, decisionNonce: NonceSchema }).strict()
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>
export const ApprovalDecisionClaimSchema = z.object({ protocolVersion: ProtocolVersionSchema, approvalId: ApprovalIdSchema, sessionId: SessionIdSchema, digest: DigestSchema, targetRevision: DigestSchema, decision: z.enum(['approve', 'reject']), idempotencyKey: NonceSchema, decisionNonce: NonceSchema, committedAt: TimestampSchema }).strict()
export type ApprovalDecisionClaim = z.infer<typeof ApprovalDecisionClaimSchema>
/** Validates a decision binding; durable storage must atomically consume this claim. */
export function parseApprovalDecision(input: unknown, expected: Approval, trustedCommitEpochMs: number): ApprovalDecisionClaim {
  const decision = ApprovalDecisionSchema.parse(input)
  const approval = ApprovalSchema.parse(expected)
  if (!Number.isSafeInteger(trustedCommitEpochMs) || trustedCommitEpochMs < 0) throw new Error('trusted commit time must be epoch milliseconds')
  if (Date.parse(approval.expiresAt) <= trustedCommitEpochMs) throw new Error('approval has expired')
  if (decision.approvalId !== approval.approvalId || decision.digest !== approval.digest || decision.targetRevision !== approval.targetRevision) throw new Error('approval is stale or does not match the requested revision')
  return ApprovalDecisionClaimSchema.parse({ ...decision, sessionId: approval.sessionId, committedAt: new Date(trustedCommitEpochMs).toISOString() })
}

export const EngineCapabilitiesSchema = z.object({ protocolVersion: ProtocolVersionSchema, engineVersion: z.string().min(1).max(64), supports: z.object({ streaming: z.boolean(), approvals: z.boolean(), browserAttachments: z.boolean(), computerUse: z.boolean(), mutationReview: z.boolean() }).strict(), limits: z.object({ maxConcurrentSessions: z.number().int().min(1).max(64), maxFrameEvents: z.number().int().min(1).max(256) }).strict() }).strict()
export type EngineCapabilities = z.infer<typeof EngineCapabilitiesSchema>

/** Immutable routing metadata; the reference is opaque and never contains credential material. */
export const ConnectionBindingSchema = z.object({ protocolVersion: ProtocolVersionSchema, connectionId: ConnectionIdSchema, integrationId: IntegrationIdSchema, engineId: EngineIdSchema, providerId: ProviderIdSchema, accountId: AccountIdSchema, modelId: ModelIdSchema, profileId: ProfileIdSchema, createdAt: TimestampSchema, credentialRef: CredentialRefSchema }).strict().readonly()
export type ConnectionBinding = z.infer<typeof ConnectionBindingSchema>

export const MutationFileStateSchema = z.enum(['unchanged', 'created', 'modified', 'deleted', 'conflicted'])
export const MutationOperationStateSchema = z.enum(['planned', 'awaiting-approval', 'applying', 'applied', 'failed', 'indeterminate', 'reverted'])
export type MutationFileState = z.infer<typeof MutationFileStateSchema>
export type MutationOperationState = z.infer<typeof MutationOperationStateSchema>
export const MutationRecoveryEvidenceSchema = z.object({
  observedAt: TimestampSchema,
  operationId: OperationIdSchema,
  baseRevision: DigestSchema,
  targetRevision: DigestSchema,
  operationDigest: DigestSchema,
  source: z.enum(['workspace-scan', 'vcs-status', 'engine-receipt']),
  observedOutcome: z.enum(['applied', 'reverted', 'failed', 'partial', 'unresolved']),
  observedRevision: DigestSchema.optional(),
  effectDigest: DigestSchema.optional(),
  receiptDigest: DigestSchema.optional(),
  verdict: z.enum(['target-observed', 'base-observed', 'failed-or-partial', 'unresolved-or-partial'])
}).strict().superRefine((evidence, context) => {
  if (!evidence.effectDigest && !evidence.receiptDigest) context.addIssue({ code: 'custom', message: 'recovery evidence requires an effect or receipt digest' })
})
export type MutationRecoveryEvidence = z.infer<typeof MutationRecoveryEvidenceSchema>
const MutationTransitionSchema = z.object({ from: MutationOperationStateSchema, to: MutationOperationStateSchema, recoveryEvidence: MutationRecoveryEvidenceSchema.optional() }).strict().superRefine((value, context) => {
  const allowed: Record<z.infer<typeof MutationOperationStateSchema>, readonly string[]> = { planned: ['awaiting-approval', 'applying', 'failed', 'reverted'], 'awaiting-approval': ['applying', 'failed', 'reverted'], applying: ['applied', 'failed', 'indeterminate'], applied: ['reverted'], failed: ['planned', 'reverted'], indeterminate: ['applying', 'applied', 'failed', 'reverted'], reverted: [] }
  if (!allowed[value.from].includes(value.to)) context.addIssue({ code: 'custom', message: 'invalid mutation state transition', path: ['to'] })
  if (value.from === 'indeterminate') {
    const evidence = value.recoveryEvidence
    if (!evidence) context.addIssue({ code: 'custom', message: 'indeterminate recovery requires evidence', path: ['recoveryEvidence'] })
    else if (
      (value.to === 'applied' && (evidence.observedOutcome !== 'applied' || evidence.observedRevision !== evidence.targetRevision || evidence.verdict !== 'target-observed')) ||
      (value.to === 'reverted' && (evidence.observedOutcome !== 'reverted' || evidence.observedRevision !== evidence.baseRevision || evidence.verdict !== 'base-observed')) ||
      (value.to === 'failed' && (!['failed', 'partial'].includes(evidence.observedOutcome) || evidence.verdict !== 'failed-or-partial')) ||
      (value.to === 'applying' && (!['unresolved', 'partial'].includes(evidence.observedOutcome) || evidence.verdict !== 'unresolved-or-partial'))
    ) context.addIssue({ code: 'custom', message: 'recovery evidence outcome does not authorize the destination state', path: ['recoveryEvidence'] })
  }
})
export const MutationOperationSchema = z.object({ operationId: OperationIdSchema, projectId: ProjectIdSchema, ownerId: AccountIdSchema, baseRevision: DigestSchema, targetRevision: DigestSchema, state: MutationOperationStateSchema, files: z.array(z.object({ path: ProjectRelativePathSchema, state: MutationFileStateSchema, beforeDigest: DigestSchema.optional(), afterDigest: DigestSchema.optional() }).strict()).min(1).max(256), digest: DigestSchema }).strict()
export type MutationOperation = z.infer<typeof MutationOperationSchema>
export function validateMutationTransition(input: unknown, expectedOperation: unknown): z.infer<typeof MutationTransitionSchema> {
  const transition = MutationTransitionSchema.parse(input)
  const operation = MutationOperationSchema.parse(expectedOperation)
  if (transition.from !== operation.state) throw new Error('mutation transition source does not match the operation state')
  const evidence = transition.recoveryEvidence
  if (transition.from === 'indeterminate' && (!evidence || evidence.operationId !== operation.operationId || evidence.baseRevision !== operation.baseRevision || evidence.targetRevision !== operation.targetRevision || evidence.operationDigest !== operation.digest)) throw new Error('indeterminate recovery evidence does not match the mutation operation')
  return transition
}

export const MAX_BROWSER_ATTACHMENT_TTL_MS = 5 * 60 * 1000
export const BrowserAttachmentSchema = z.object({ protocolVersion: ProtocolVersionSchema, attachmentId: BrowserAttachmentIdSchema, ownerId: AccountIdSchema, origin: z.string().url().max(2048).refine((origin) => new URL(origin).origin === origin, 'origin must not include a path'), tabId: id('browser tab id'), navigationEpoch: PositiveSequenceSchema, capturedAt: TimestampSchema, expiresAt: TimestampSchema, byteLength: z.number().int().min(1).max(MAX_BROWSER_ATTACHMENT_BYTES), trust: z.enum(['untrusted', 'user-confirmed']), contentDigest: DigestSchema }).strict().superRefine((attachment, context) => {
  const capturedAt = Date.parse(attachment.capturedAt); const expiresAt = Date.parse(attachment.expiresAt)
  if (expiresAt <= capturedAt) context.addIssue({ code: 'custom', message: 'attachment expiry must follow capture', path: ['expiresAt'] })
  if (expiresAt - capturedAt > MAX_BROWSER_ATTACHMENT_TTL_MS) context.addIssue({ code: 'custom', message: 'attachment lifetime exceeds maximum', path: ['expiresAt'] })
})
export type BrowserAttachment = z.infer<typeof BrowserAttachmentSchema>
export const ExpectedBrowserAttachmentBindingSchema = z.object({ ownerId: AccountIdSchema, tabId: id('browser tab id'), origin: z.string().url().max(2048).refine((origin) => new URL(origin).origin === origin, 'origin must not include a path'), navigationEpoch: PositiveSequenceSchema, trustedNowEpochMs: EpochMsSchema }).strict()
export type ExpectedBrowserAttachmentBinding = z.infer<typeof ExpectedBrowserAttachmentBindingSchema>
export function validateBrowserAttachmentFreshness(input: unknown, expectedBinding: unknown): BrowserAttachment {
  const attachment = BrowserAttachmentSchema.parse(input)
  const expected = ExpectedBrowserAttachmentBindingSchema.parse(expectedBinding)
  if (Date.parse(attachment.capturedAt) > expected.trustedNowEpochMs || attachment.ownerId !== expected.ownerId || attachment.tabId !== expected.tabId || attachment.origin !== expected.origin || attachment.navigationEpoch !== expected.navigationEpoch || Date.parse(attachment.expiresAt) <= expected.trustedNowEpochMs) throw new Error('browser attachment is stale, expired, future-dated, or belongs to another tab, origin, or navigation')
  return attachment
}

const HostIdSchema = id('computer host id'); const HostSessionIdSchema = id('computer host session id'); const HostEpochSchema = PositiveSequenceSchema
const ComputerScopeSchema = z.enum(['observe', 'act'])
const ComputerPermissionSchema = z.enum(['click', 'type', 'key', 'scroll'])
export type ComputerScope = z.infer<typeof ComputerScopeSchema>
export type ComputerPermission = z.infer<typeof ComputerPermissionSchema>
const SemanticTargetSchema = z.object({ role: z.enum(['button', 'link', 'field', 'menu-item', 'window']), name: z.string().min(1).max(512), observationDigest: DigestSchema }).strict()
const CoordinateSchema = z.object({ x: z.number().int().min(0).max(100_000), y: z.number().int().min(0).max(100_000) }).strict()
export const ComputerActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('click'), target: SemanticTargetSchema, coordinates: CoordinateSchema.optional(), button: z.enum(['left', 'right', 'middle']), approvalDigest: DigestSchema.optional() }).strict(),
  z.object({ action: z.literal('type'), target: SemanticTargetSchema, text: z.string().min(1).max(16_384), approvalDigest: DigestSchema.optional() }).strict(),
  z.object({ action: z.literal('key'), target: SemanticTargetSchema, key: z.enum(['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']), approvalDigest: DigestSchema.optional() }).strict(),
  z.object({ action: z.literal('scroll'), target: SemanticTargetSchema, deltaY: z.number().int().min(-10_000).max(10_000), approvalDigest: DigestSchema.optional() }).strict()
])
export type ComputerAction = z.infer<typeof ComputerActionSchema>
const HostEnvelope = { protocolVersion: ProtocolVersionSchema, hostId: HostIdSchema, sessionId: HostSessionIdSchema, epoch: HostEpochSchema }
export const ComputerHostMessageSchema = z.discriminatedUnion('type', [
  z.object({ protocolVersion: ProtocolVersionSchema, type: z.literal('computer.hello'), hostId: HostIdSchema, helperVersion: z.string().regex(/^1\.[0-9]+\.[0-9]+$/), nonce: NonceSchema }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.challenge'), helperNonce: NonceSchema, challengeNonce: NonceSchema, scopes: z.array(ComputerScopeSchema).min(1).max(2), permissions: z.array(ComputerPermissionSchema).max(4) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.authenticate'), challengeNonce: NonceSchema, proof: NonceSchema }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.authenticated'), grantedScopes: z.array(ComputerScopeSchema).min(1).max(2), grantedPermissions: z.array(ComputerPermissionSchema).max(4), expiresAt: EpochMsSchema }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.observe'), requestId: id('request id'), seq: PositiveSequenceSchema, deadlineAt: EpochMsSchema, displayId: z.number().int().min(0).max(15), maxWidth: z.number().int().min(1).max(4096), maxHeight: z.number().int().min(1).max(4096) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.act'), requestId: id('request id'), seq: PositiveSequenceSchema, deadlineAt: EpochMsSchema, idempotencyKey: NonceSchema, action: ComputerActionSchema }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.observation'), requestId: id('request id'), seq: PositiveSequenceSchema, capturedAt: EpochMsSchema, digest: DigestSchema, byteLength: z.number().int().min(1).max(MAX_BROWSER_ATTACHMENT_BYTES) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.action-result'), requestId: id('request id'), seq: PositiveSequenceSchema, completedAt: EpochMsSchema, digest: DigestSchema }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.denied'), requestId: id('request id'), seq: PositiveSequenceSchema, code: z.enum(['unauthenticated', 'scope-denied', 'permission-denied', 'approval-required', 'expired', 'emergency-stop']), message: z.string().min(1).max(512) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.error'), requestId: id('request id'), seq: PositiveSequenceSchema, code: z.enum(['invalid-request', 'unavailable', 'internal']), message: z.string().min(1).max(512) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.indicator'), state: z.enum(['visible', 'hidden']) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.emergency-stop'), reason: z.string().min(1).max(512) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.revoked'), reason: z.enum(['expired', 'user-revoked', 'policy-changed']) }).strict(),
  z.object({ ...HostEnvelope, type: z.literal('computer.crash-cleanup'), reason: z.enum(['helper-crash', 'transport-closed', 'host-restart']) }).strict()
])
export type ComputerHostMessage = z.infer<typeof ComputerHostMessageSchema>
export const ExpectedComputerChallengeStateSchema = z.object({
  challengeNonce: NonceSchema,
  proof: NonceSchema,
  requestedScopes: z.array(ComputerScopeSchema).min(1).max(2),
  requestedPermissions: z.array(ComputerPermissionSchema).max(4),
  expiresAt: EpochMsSchema,
  proofVerified: z.boolean()
}).strict()
export type ExpectedComputerChallengeState = z.infer<typeof ExpectedComputerChallengeStateSchema>

export const ExpectedComputerAuthenticationStateSchema = z.object({ expiresAt: EpochMsSchema }).strict()
export type ExpectedComputerAuthenticationState = z.infer<typeof ExpectedComputerAuthenticationStateSchema>

export type ExpectedComputerHostState = {
  hostId: string
  sessionId: string
  epoch: number
  nextSeq: number
  trustedNowEpochMs: number
  state: ComputerHostState
  helloNonce?: string
  challenge?: ExpectedComputerChallengeState
  authentication?: ExpectedComputerAuthenticationState
  scope?: ComputerScope
  permission?: ComputerPermission
  approvalDigest?: string
}
export function validateComputerHostMessage(input: unknown, expected: ExpectedComputerHostState): ComputerHostMessage {
  const message = ComputerHostMessageSchema.parse(input)
  if (!Number.isSafeInteger(expected.trustedNowEpochMs) || expected.trustedNowEpochMs < 0) throw new Error('trusted current time must be epoch milliseconds')
  ComputerHostStateSchema.parse(expected.state)
  if ('sessionId' in message && (message.hostId !== expected.hostId || message.sessionId !== expected.sessionId || message.epoch !== expected.epoch)) throw new Error('computer host message is outside the authenticated session')
  if ('seq' in message && message.seq !== expected.nextSeq) throw new Error('computer host message sequence gap or replay')
  if (message.type === 'computer.hello') {
    if (expected.state !== 'disconnected') throw new Error('computer host message is illegal in the current state')
  } else if (message.type === 'computer.challenge') {
    if (expected.state !== 'disconnected') throw new Error('computer host message is illegal in the current state')
    if (!expected.helloNonce || message.helperNonce !== NonceSchema.parse(expected.helloNonce)) throw new Error('computer challenge helper nonce does not match hello nonce')
  } else if (message.type === 'computer.authenticate') {
    if (expected.state !== 'challenged') throw new Error('computer host message is illegal in the current state')
    const challenge = ExpectedComputerChallengeStateSchema.parse(expected.challenge)
    if (challenge.expiresAt <= expected.trustedNowEpochMs) throw new Error('computer authentication challenge has expired')
    if (challenge.challengeNonce !== message.challengeNonce || challenge.proof !== message.proof) throw new Error('computer authentication challenge nonce or proof does not match')
  } else if (message.type === 'computer.authenticated') {
    if (expected.state !== 'authenticating') throw new Error('computer host message is illegal in the current state')
    const challenge = ExpectedComputerChallengeStateSchema.parse(expected.challenge)
    if (challenge.expiresAt <= expected.trustedNowEpochMs) throw new Error('computer authentication challenge has expired')
    if (challenge.proofVerified !== true) throw new Error('computer authentication proof has not been verified')
    if (message.grantedScopes.some((scope) => !challenge.requestedScopes.includes(scope))) throw new Error('computer authentication grants an unrequested scope')
    if (message.grantedPermissions.some((permission) => !challenge.requestedPermissions.includes(permission))) throw new Error('computer authentication grants an unrequested permission')
    if (message.expiresAt <= expected.trustedNowEpochMs) throw new Error('computer authentication expiry must be in the future')
  } else {
    if (expected.state !== 'authenticated') throw new Error('computer host message requires authenticated state')
    const authentication = ExpectedComputerAuthenticationStateSchema.parse(expected.authentication)
    if (authentication.expiresAt <= expected.trustedNowEpochMs) throw new Error('computer authentication has expired')
  }
  if ((message.type === 'computer.observe' || message.type === 'computer.act') && message.deadlineAt <= expected.trustedNowEpochMs) throw new Error('computer host request deadline expired')
  if (message.type === 'computer.observe' && expected.scope !== 'observe') throw new Error('computer observe scope denied')
  if (message.type === 'computer.act') { if (expected.scope !== 'act' || expected.permission !== message.action.action) throw new Error('computer action scope or permission denied'); if (expected.approvalDigest && message.action.approvalDigest !== expected.approvalDigest) throw new Error('sensitive computer action requires matching approval') }
  return message
}

export const ComputerHostStateSchema = z.enum(['disconnected', 'challenged', 'authenticating', 'authenticated', 'revoked', 'stopped', 'crashed'])
export type ComputerHostState = z.infer<typeof ComputerHostStateSchema>
export function validateComputerHostTransition(from: ComputerHostState, to: ComputerHostState): void {
  const allowed: Record<ComputerHostState, readonly ComputerHostState[]> = {
    disconnected: ['challenged'],
    challenged: ['authenticating', 'disconnected', 'crashed'],
    authenticating: ['authenticated', 'disconnected', 'crashed'],
    authenticated: ['revoked', 'stopped', 'crashed', 'disconnected'],
    revoked: ['disconnected'],
    stopped: ['disconnected'],
    crashed: ['disconnected']
  }
  if (!allowed[from].includes(to)) throw new Error('invalid computer host state transition')
}
export const isProjectRelativePath = (value: unknown): value is ProjectRelativePath => ProjectRelativePathSchema.safeParse(value).success
export const isSequence = (value: unknown): value is number => SequenceSchema.safeParse(value).success
