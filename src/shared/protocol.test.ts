import { describe, expect, it } from 'vitest'
import { ApprovalSchema, BrowserAttachmentSchema, CapabilityObservationSchema, ComputerHostMessageSchema, ConnectionBindingSchema, DurableEventSchema, EngineCapabilitiesSchema, MAX_BROWSER_ATTACHMENT_TTL_MS, MutationOperationSchema, RendererFrameSchema, RuntimeCommandSchema, createCommitAck, parseApprovalDecision, validateBrowserAttachmentFreshness, validateCapabilityLifecycles, validateComputerHostMessage, validateComputerHostTransition, validateMutationTransition, validateRendererFrame } from './protocol'

const digest = 'a'.repeat(64)
const now = '2026-07-29T12:00:00.000Z'
const later = '2026-07-29T12:01:00.000Z'
const nonce = 'nonce-value-00001'
const meta = { protocolVersion: 1, requestId: 'request-1', idempotencyKey: nonce }
const event = { protocolVersion: 1, eventId: 'event-1', sessionId: 'session-1', seq: 1, idempotencyKey: nonce, occurredAt: now, payload: { kind: 'assistant.delta' as const, text: 'Working.' } }
const target = { role: 'button' as const, name: 'Save', observationDigest: digest }
const host = { protocolVersion: 1, hostId: 'host-1', sessionId: 'host-session-1', epoch: 1 }

describe('3xhaustDesktop protocol contracts', () => {
  it('parses every runtime command variant without host capabilities', () => {
    const runtime = [
      { ...meta, type: 'session.start', sessionId: 'session-1', taskId: 'task-1', connectionId: 'connection-1' }, { ...meta, type: 'session.cancel', sessionId: 'session-1', reason: 'stop' },
      { ...meta, type: 'session.continue', sessionId: 'session-1', input: 'go' }, { ...meta, type: 'tool.result', sessionId: 'session-1', callId: 'call-1', ok: true, output: 'done' }
    ]
    runtime.forEach((command) => expect(RuntimeCommandSchema.safeParse(command).success).toBe(true))
  })

  it('parses every durable event variant and requires durable idempotency', () => {
    const payloads = [
      { kind: 'session.started', taskId: 'task-1', connectionId: 'connection-1' }, { kind: 'assistant.delta', text: 'x' }, { kind: 'tool.requested', callId: 'call-1', tool: 'read' },
      { kind: 'tool.completed', callId: 'call-1', digest }, { kind: 'approval.requested', approvalId: 'approval-1', digest, summary: 'write' }, { kind: 'approval.decided', approvalId: 'approval-1', digest, decision: 'approve', decisionNonce: nonce },
      ...['planned', 'awaiting-approval', 'applying', 'applied', 'failed', 'indeterminate', 'reverted'].map((state) => ({ kind: 'mutation.updated' as const, operationId: 'operation-1', state })),
      { kind: 'session.failed', code: 'failed', message: 'failed' }, { kind: 'session.completed', outcome: 'completed' }
    ]
    payloads.forEach((payload, index) => expect(DurableEventSchema.safeParse({ ...event, eventId: `event-${index}`, seq: index + 1, payload }).success).toBe(true))
    expect(DurableEventSchema.safeParse({ ...event, idempotencyKey: undefined }).success).toBe(false)
  })

  it('enforces contiguous renderer frames and delivery offset continuity', () => {
    const second = { ...event, eventId: 'event-2', seq: 2 }
    const frame = { protocolVersion: 1, sessionId: 'session-1', fromSeq: 1, throughSeq: 2, events: [event, second] }
    expect(RendererFrameSchema.safeParse(frame).success).toBe(true)
    expect(() => validateRendererFrame(frame, 2)).toThrow(/gap or replay/)
    expect(RendererFrameSchema.safeParse({ ...frame, events: [event], throughSeq: 2 }).success).toBe(false)
    expect(RendererFrameSchema.safeParse({ ...frame, events: [event, { ...second, seq: 3 }] }).success).toBe(false)
  })

  it('builds approval claims without asserting atomic consumption, rejects expiry, and binds the session', () => {
    const approval = ApprovalSchema.parse({ protocolVersion: 1, approvalId: 'approval-1', sessionId: 'session-1', digest, targetRevision: digest, createdAt: '2026-07-29T14:00:00.000+02:00', expiresAt: '2026-07-29T14:01:00.000+02:00', operationIds: ['operation-1'] })
    const decision = { protocolVersion: 1, approvalId: 'approval-1', digest, targetRevision: digest, decision: 'approve', idempotencyKey: nonce, decisionNonce: 'decision-nonce-001' }
    expect(parseApprovalDecision(decision, approval, Date.parse(now))).toStrictEqual({ ...decision, sessionId: approval.sessionId, committedAt: now })
    expect(() => parseApprovalDecision(decision, approval, Date.parse(later))).toThrow(/expired/)
    expect(() => parseApprovalDecision({ ...decision, digest: 'b'.repeat(64) }, approval, Date.parse(now))).toThrow(/does not match/)
    expect(ApprovalSchema.safeParse({ ...approval, expiresAt: '2026-07-29T12:16:00.000Z' }).success).toBe(false)
  })

  it('creates acknowledgements only from parsed durable commits with matching IDs', () => {
    const commit = { protocolVersion: 1, event, committedAt: now, commitId: 'commit-nonce-0001' }
    expect(createCommitAck(commit, later)).toStrictEqual({ protocolVersion: 1, eventId: event.eventId, commitId: commit.commitId, acknowledgedAt: later })
    expect(() => createCommitAck({ ...commit, event: { ...event, eventId: 'invalid event id' } }, later)).toThrow()
  })

  it('uses schema-inferred immutable connection bindings and opaque credential references', () => {
    const binding = { protocolVersion: 1, connectionId: 'connection-1', integrationId: 'integration-1', engineId: 'engine-1', providerId: 'provider-1', accountId: 'account-1', modelId: 'model-1', profileId: 'profile-1', createdAt: now, credentialRef: 'cred_opaque-reference-0001' }
    expect(ConnectionBindingSchema.safeParse(binding).success).toBe(true)
    ;['sk-live-secret', 'cred_api-key-abcdefghijklmnop', 'cred_token-abcdefghijklmnop'].forEach((credentialRef) => expect(ConnectionBindingSchema.safeParse({ ...binding, credentialRef }).success).toBe(false))
  })

  it('requires destination-specific authoritative mutation recovery evidence', () => {
    const mutation = { operationId: 'operation-1', projectId: 'project-1', ownerId: 'account-1', baseRevision: digest, targetRevision: 'b'.repeat(64), state: 'indeterminate', files: [{ path: 'src/a.ts', state: 'modified', beforeDigest: digest, afterDigest: 'b'.repeat(64) }], digest }
    const recoveryEvidence = { observedAt: now, operationId: mutation.operationId, baseRevision: mutation.baseRevision, targetRevision: mutation.targetRevision, operationDigest: mutation.digest, source: 'workspace-scan' as const, observedOutcome: 'applied' as const, observedRevision: mutation.targetRevision, effectDigest: digest, verdict: 'target-observed' as const }
    expect(MutationOperationSchema.safeParse(mutation).success).toBe(true)
    expect(() => validateMutationTransition({ from: 'planned', to: 'applying' }, mutation)).toThrow(/source/)
    expect(() => validateMutationTransition({ from: 'indeterminate', to: 'applied' }, mutation)).toThrow(/evidence/)
    expect(validateMutationTransition({ from: 'indeterminate', to: 'applied', recoveryEvidence }, mutation).to).toBe('applied')
    expect(() => validateMutationTransition({ from: 'indeterminate', to: 'applied', recoveryEvidence: { ...recoveryEvidence, observedOutcome: 'reverted', observedRevision: mutation.baseRevision, verdict: 'base-observed' } }, mutation)).toThrow(/does not authorize/)
    expect(() => validateMutationTransition({ from: 'indeterminate', to: 'applying', recoveryEvidence }, mutation)).toThrow(/does not authorize/)
    expect(validateMutationTransition({ from: 'indeterminate', to: 'reverted', recoveryEvidence: { ...recoveryEvidence, observedOutcome: 'reverted', observedRevision: mutation.baseRevision, verdict: 'base-observed' } }, mutation).to).toBe('reverted')
    expect(validateMutationTransition({ from: 'indeterminate', to: 'failed', recoveryEvidence: { ...recoveryEvidence, observedOutcome: 'partial', observedRevision: undefined, verdict: 'failed-or-partial' } }, mutation).to).toBe('failed')
  })

  it('rejects stale browser navigation, cross-tab/cross-origin bindings, expiry, future capture, and malformed bindings', () => {
    const attachment = { protocolVersion: 1, attachmentId: 'attachment-1', ownerId: 'account-1', origin: 'https://example.test', tabId: 'tab-1', navigationEpoch: 3, capturedAt: now, expiresAt: later, byteLength: 100, trust: 'user-confirmed', contentDigest: digest }
    const binding = { ownerId: 'account-1', tabId: 'tab-1', origin: 'https://example.test', navigationEpoch: 3, trustedNowEpochMs: Date.parse(now) }
    expect(BrowserAttachmentSchema.safeParse(attachment).success).toBe(true)
    expect(validateBrowserAttachmentFreshness(attachment, binding)).toEqual(attachment)
    expect(() => validateBrowserAttachmentFreshness(attachment, { ...binding, navigationEpoch: 2 })).toThrow(/stale/)
    expect(() => validateBrowserAttachmentFreshness(attachment, { ...binding, tabId: 'tab-2' })).toThrow(/another tab/)
    expect(() => validateBrowserAttachmentFreshness(attachment, { ...binding, origin: 'https://other.test' })).toThrow(/another tab, origin/)
    expect(() => validateBrowserAttachmentFreshness(attachment, { ...binding, trustedNowEpochMs: Date.parse(later) })).toThrow(/expired/)
    expect(() => validateBrowserAttachmentFreshness({ ...attachment, capturedAt: later, expiresAt: '2026-07-29T12:02:00.000Z' }, binding)).toThrow(/future-dated/)
    expect(BrowserAttachmentSchema.safeParse({ ...attachment, expiresAt: new Date(Date.parse(now) + MAX_BROWSER_ATTACHMENT_TTL_MS + 1).toISOString() }).success).toBe(false)
    expect(() => validateBrowserAttachmentFreshness(attachment, { ...binding, trustedNowEpochMs: 0.5 })).toThrow()
    expect(BrowserAttachmentSchema.safeParse({ ...attachment, byteLength: 1_000_001 }).success).toBe(false)
  })

  it('enforces computer-host state ordering, authentication bindings, and hostile authenticated requests', () => {
    const action = { ...host, type: 'computer.act' as const, requestId: 'request-1', seq: 1, deadlineAt: Date.parse(later), idempotencyKey: nonce, action: { action: 'click' as const, target, button: 'left' as const, approvalDigest: digest } }
    const challenge = { ...host, type: 'computer.challenge' as const, helperNonce: nonce, challengeNonce: 'challenge-nonce-01', scopes: ['observe' as const, 'act' as const], permissions: ['click' as const] }
    const authenticate = { ...host, type: 'computer.authenticate' as const, challengeNonce: challenge.challengeNonce, proof: nonce }
    const authenticated = { ...host, type: 'computer.authenticated' as const, grantedScopes: ['act' as const], grantedPermissions: ['click' as const], expiresAt: Date.parse(later) }
    const challengedExpected = { hostId: 'host-1', sessionId: 'host-session-1', epoch: 1, nextSeq: 1, trustedNowEpochMs: Date.parse(now), state: 'challenged' as const, challenge: { challengeNonce: challenge.challengeNonce, proof: authenticate.proof, requestedScopes: ['observe' as const, 'act' as const], requestedPermissions: ['click' as const], expiresAt: Date.parse(later), proofVerified: false } }
    const authenticatingExpected = { ...challengedExpected, state: 'authenticating' as const, challenge: { ...challengedExpected.challenge, proofVerified: true } }
    const authenticatedExpected = { hostId: 'host-1', sessionId: 'host-session-1', epoch: 1, nextSeq: 1, trustedNowEpochMs: Date.parse(now), state: 'authenticated' as const, authentication: { expiresAt: Date.parse(later) }, scope: 'act' as const, permission: 'click' as const, approvalDigest: digest }
    const messages = [
      { protocolVersion: 1, type: 'computer.hello', hostId: 'host-1', helperVersion: '1.0.0', nonce }, challenge, authenticate, authenticated,
      { ...host, type: 'computer.observe', requestId: 'request-1', seq: 1, deadlineAt: Date.parse(later), displayId: 0, maxWidth: 100, maxHeight: 100 }, action,
      { ...host, type: 'computer.observation', requestId: 'request-1', seq: 1, capturedAt: Date.parse(now), digest, byteLength: 1 }, { ...host, type: 'computer.action-result', requestId: 'request-1', seq: 1, completedAt: Date.parse(now), digest },
      { ...host, type: 'computer.denied', requestId: 'request-1', seq: 1, code: 'permission-denied', message: 'no' }, { ...host, type: 'computer.error', requestId: 'request-1', seq: 1, code: 'internal', message: 'no' },
      { ...host, type: 'computer.indicator', state: 'visible' }, { ...host, type: 'computer.emergency-stop', reason: 'stop' }, { ...host, type: 'computer.revoked', reason: 'user-revoked' }, { ...host, type: 'computer.crash-cleanup', reason: 'helper-crash' }
    ]
    messages.forEach((message) => expect(ComputerHostMessageSchema.safeParse(message).success).toBe(true))
    expect(validateComputerHostMessage(action, authenticatedExpected)).toEqual(action)
    expect(validateComputerHostMessage(challenge, { ...authenticatedExpected, state: 'disconnected', authentication: undefined, helloNonce: nonce })).toEqual(challenge)
    expect(validateComputerHostMessage(authenticate, challengedExpected)).toEqual(authenticate)
    expect(validateComputerHostMessage(authenticated, authenticatingExpected)).toEqual(authenticated)
    expect(() => validateComputerHostMessage(challenge, { ...authenticatedExpected, state: 'disconnected', authentication: undefined, helloNonce: 'other-nonce-0001' })).toThrow(/helper nonce/)
    expect(() => validateComputerHostMessage(action, { ...authenticatedExpected, nextSeq: 2 })).toThrow(/sequence/)
    expect(() => validateComputerHostMessage(action, { ...authenticatedExpected, state: 'challenged' })).toThrow(/requires authenticated/)
    expect(() => validateComputerHostMessage({ ...authenticate, challengeNonce: 'challenge-nonce-02' }, challengedExpected)).toThrow(/challenge nonce/)
    expect(() => validateComputerHostMessage({ ...authenticate, proof: 'proof-value-00001' }, challengedExpected)).toThrow(/proof/)
    expect(() => validateComputerHostMessage(authenticate, { ...challengedExpected, state: 'authenticated', authentication: { expiresAt: Date.parse(later) } })).toThrow(/current state/)
    expect(() => validateComputerHostMessage(authenticated, challengedExpected)).toThrow(/current state/)
    expect(() => validateComputerHostMessage(authenticated, { ...authenticatingExpected, challenge: { ...authenticatingExpected.challenge, proofVerified: false } })).toThrow(/not been verified/)
    expect(() => validateComputerHostMessage(authenticated, { ...authenticatingExpected, challenge: { ...authenticatingExpected.challenge, requestedScopes: ['observe'] } })).toThrow(/unrequested scope/)
    expect(() => validateComputerHostMessage(authenticated, { ...authenticatingExpected, challenge: { ...authenticatingExpected.challenge, requestedPermissions: [] } })).toThrow(/unrequested permission/)
    expect(() => validateComputerHostMessage(authenticate, { ...challengedExpected, trustedNowEpochMs: Date.parse(later) })).toThrow(/challenge has expired/)
    expect(() => validateComputerHostMessage({ ...authenticated, expiresAt: Date.parse(now) }, authenticatingExpected)).toThrow(/expiry/)
    expect(() => validateComputerHostMessage(action, { ...authenticatedExpected, authentication: { expiresAt: Date.parse(now) } })).toThrow(/expired/)
    expect(() => validateComputerHostMessage(action, { hostId: 'host-1', sessionId: 'host-session-1', epoch: 1, nextSeq: 1, trustedNowEpochMs: Date.parse(now), scope: 'act', permission: 'click', approvalDigest: digest } as unknown as Parameters<typeof validateComputerHostMessage>[1])).toThrow()
    expect(() => validateComputerHostMessage({ ...action, deadlineAt: Date.parse(now) }, authenticatedExpected)).toThrow(/deadline/)
    ;[NaN, Infinity, -Infinity, -1, 0.5].forEach((trustedNowEpochMs) => expect(() => validateComputerHostMessage(action, { ...authenticatedExpected, trustedNowEpochMs })).toThrow(/trusted current time/))
    expect(() => validateComputerHostMessage({ ...action, action: { ...action.action, approvalDigest: undefined } }, authenticatedExpected)).toThrow(/approval/)
    expect(ComputerHostMessageSchema.safeParse({ ...action, protocolVersion: 2 }).success).toBe(false)
    expect(() => validateComputerHostTransition('authenticated', 'challenged')).toThrow(/transition/)
  })

  it('rejects unknown versions, malformed timestamps, and invalid capability envelopes', () => {
    expect(DurableEventSchema.safeParse({ ...event, occurredAt: '2026-07-29 12:00:00' }).success).toBe(false)
    expect(EngineCapabilitiesSchema.safeParse({ protocolVersion: 2 }).success).toBe(false)
  })
  it('validates durable capability lifecycle facts without raw observations', () => {
    const cache = { domain: 'session' as const, eligibility: 'eligible' as const, disposition: 'miss' as const }
    const capabilityEvents = [
      { ...event, eventId: 'capability-1', seq: 1, payload: { kind: 'capability.requested' as const, logicalCallId: 'logical-call-1', capability: 'workspace.read', operationDigest: digest, cache } },
      { ...event, eventId: 'capability-2', seq: 2, payload: { kind: 'capability.execution.started' as const, logicalCallId: 'logical-call-1', attempt: 1 } },
      { ...event, eventId: 'capability-3', seq: 3, payload: { kind: 'capability.execution.finished' as const, logicalCallId: 'logical-call-1', attempt: 1, outcome: 'failed' as const, durationUs: 2 } },
      { ...event, eventId: 'capability-4', seq: 4, payload: { kind: 'capability.execution.started' as const, logicalCallId: 'logical-call-1', attempt: 2 } },
      { ...event, eventId: 'capability-5', seq: 5, payload: { kind: 'capability.execution.finished' as const, logicalCallId: 'logical-call-1', attempt: 2, outcome: 'succeeded' as const, durationUs: 3, observation: { byteLength: 4, digest } } },
      { ...event, eventId: 'capability-6', seq: 6, payload: { kind: 'capability.finished' as const, logicalCallId: 'logical-call-1', resolution: 'succeeded' as const, retryCount: 1, durationUs: 5, cache, observation: { byteLength: 0 } } }
    ]
    const parsed = capabilityEvents.map((capabilityEvent) => DurableEventSchema.parse(capabilityEvent))
    expect(validateCapabilityLifecycles(parsed)).toHaveLength(1)
    expect(() => validateCapabilityLifecycles(parsed.slice(1))).toThrow(/request missing/)
    expect(() => validateCapabilityLifecycles(parsed.map((capabilityEvent, index) => index === 5 ? DurableEventSchema.parse({ ...capabilityEvent, payload: { ...capabilityEvent.payload, retryCount: 0 } }) : capabilityEvent))).toThrow(/retry count/)
    expect(CapabilityObservationSchema.safeParse({ byteLength: 0, digest }).success).toBe(false)
    expect(() => validateCapabilityLifecycles([...parsed, DurableEventSchema.parse({ ...event, eventId: 'capability-8', seq: 8, payload: { kind: 'capability.execution.started', logicalCallId: 'logical-call-1', attempt: 3 } })])).toThrow(/after terminal/)
    const blocked = [DurableEventSchema.parse({ ...capabilityEvents[0]!, payload: { ...capabilityEvents[0]!.payload, logicalCallId: 'logical-call-2' } }), DurableEventSchema.parse({ ...capabilityEvents[5]!, eventId: 'capability-7', seq: 7, payload: { kind: 'capability.finished', logicalCallId: 'logical-call-2', resolution: 'blocked', retryCount: 0, durationUs: 0, cache: { domain: 'none', eligibility: 'ineligible', disposition: 'bypass' } } })]
    expect(validateCapabilityLifecycles(blocked)).toHaveLength(1)
  })
})
