import { describe, expect, it } from 'vitest'
import { RUNTIME_EVENT_DATABASE_NAME, RUNTIME_SESSION_DATABASE_NAME, RuntimeReadySchema, RuntimeRequestSchema, RuntimeResponseSchema, shouldAutoApproveRuntimeSession } from './runtime-wire'
import * as runtimeWire from './runtime-wire'

const requestId = 'request-runtime-0001'
const sessionPolicy = {
  approvalMode: 'show',
  permissions: {
    readFiles: 'allow',
    writeFiles: 'ask',
    deleteFiles: 'ask',
    terminal: 'ask',
    git: 'ask',
    network: 'allow',
    externalTools: 'ask',
    computerUse: 'ask',
    outsideProject: 'deny',
  },
  strict: true,
} as const

describe('runtime wire protocol', () => {
  it('uses canonical runtime database names', () => {
    expect(RUNTIME_EVENT_DATABASE_NAME).toBe('3xhaustdesktop-runtime.sqlite')
    expect(RUNTIME_SESSION_DATABASE_NAME).toBe('3xhaustpi-state.sqlite')
  })

  it('accepts only versioned strict requests', () => {
    expect(RuntimeRequestSchema.safeParse({ protocolVersion: 1, requestId, type: 'runtime.ping' }).success).toBe(true)
    expect(RuntimeRequestSchema.safeParse({ protocolVersion: 2, requestId, type: 'runtime.ping' }).success).toBe(false)
    expect(RuntimeRequestSchema.safeParse({ protocolVersion: 1, requestId, type: 'runtime.ping', shell: 'whoami' }).success).toBe(false)
  })

  it('auto-approves only direct sessions with explicit write permission', () => {
    const direct = RuntimeRequestSchema.parse({
      protocolVersion: 1,
      requestId,
      type: 'session.resume',
      sessionId: 'session_runtime_policy_0001',
      ...sessionPolicy,
      approvalMode: 'direct',
      permissions: { ...sessionPolicy.permissions, writeFiles: 'allow' },
    })
    if (direct.type !== 'session.resume') throw new Error('Expected a session resume request.')
    expect(shouldAutoApproveRuntimeSession(direct)).toBe(true)
    expect(shouldAutoApproveRuntimeSession({ ...direct, approvalMode: 'show' })).toBe(false)
    expect(shouldAutoApproveRuntimeSession({
      ...direct,
      permissions: { ...direct.permissions, writeFiles: 'ask' },
    })).toBe(false)
  })

  it('bounds event frame requests', () => {
    expect(RuntimeRequestSchema.safeParse({ protocolVersion: 1, requestId, type: 'event.frame', sessionId: 'session-1', fromSeq: 1, limit: 256 }).success).toBe(true)
    expect(RuntimeRequestSchema.safeParse({ protocolVersion: 1, requestId, type: 'event.frame', sessionId: 'session-1', fromSeq: 1, limit: 257 }).success).toBe(false)
  })

  it('uses correlated success, error, and ready envelopes', () => {
    expect(RuntimeResponseSchema.safeParse({ protocolVersion: 1, requestId, ok: true, result: { alive: true } }).success).toBe(true)
    expect(RuntimeResponseSchema.safeParse({ protocolVersion: 1, requestId, ok: false, error: { code: 'unavailable', message: 'stopped', retryable: true } }).success).toBe(true)
    expect(RuntimeReadySchema.safeParse({ protocolVersion: 1, type: 'runtime.ready', runtimeInstanceId: 'runtime-instance-1' }).success).toBe(true)
  })

  it('accepts strict semantic session lifecycle commands', () => {
    expect(
      RuntimeRequestSchema.safeParse({
        protocolVersion: 1,
        requestId,
        type: 'session.start',
        sessionId: 'session-1',
        projectId: 'project-1',
        connectionBindingId: 'binding-1',
        projectRoot: '/tmp/3xhaustdesktop-project',
        prompt: 'Inspect the runtime',
        provider: 'openai-codex',
        model: 'gpt-5.6-terra',
        ...sessionPolicy,
      }).success
    ).toBe(true)
    for (const type of ['session.steer', 'session.followUp'] as const) {
      expect(
        RuntimeRequestSchema.safeParse({
          protocolVersion: 1,
          requestId,
          type,
          sessionId: 'session-1',
          prompt: 'Continue with the selected range',
        }).success,
        type
      ).toBe(true)
    }
    expect(
      RuntimeRequestSchema.safeParse({
        protocolVersion: 1,
        requestId,
        type: 'session.cancel',
        sessionId: 'session-1',
      }).success
    ).toBe(true)
  })

  it('accepts bounded image content without accepting arbitrary attachment payloads', () => {
    const start = {
      protocolVersion: 1,
      requestId,
      type: 'session.start',
      sessionId: 'session-1',
      projectId: 'project-1',
      connectionBindingId: 'binding-1',
      projectRoot: '/tmp/3xhaustdesktop-project',
      prompt: 'Inspect the screenshot',
      ...sessionPolicy,
    }
    expect(RuntimeRequestSchema.safeParse({
      ...start,
      images: [{ mimeType: 'image/webp', data: 'YWJjZA==' }],
    }).success).toBe(true)
    expect(RuntimeRequestSchema.safeParse({
      ...start,
      images: [{ mimeType: 'image/svg+xml', data: '<svg onload="alert(1)" />' }],
    }).success).toBe(false)
    expect(RuntimeRequestSchema.safeParse({
      ...start,
      images: Array.from({ length: 5 }, () => ({ mimeType: 'image/png', data: 'YWJjZA==' })),
    }).success).toBe(false)
  })

  it('carries semantic output without runtime-owned escape hatches', () => {
    const semanticCompile = {
      protocolVersion: 1,
      requestId,
      type: 'semantic.compile',
      projectId: 'project-1',
      turnId: 'turn-1',
      output: {
        kind: 'intent',
        payload: { kind: 'search', mode: 'text', query: 'runtime.ready' },
      },
    }

    expect(RuntimeRequestSchema.safeParse(semanticCompile).success).toBe(true)
    expect(RuntimeRequestSchema.safeParse({ ...semanticCompile, shell: 'whoami' }).success).toBe(false)
    expect(
      RuntimeRequestSchema.safeParse({
        ...semanticCompile,
        output: {
          kind: 'intent',
          payload: {
            kind: 'search',
            mode: 'text',
            query: 'runtime.ready',
            capability: 'applyPatch',
          },
        },
      }).success
    ).toBe(false)
  })

  it('bounds semantic prompts and identifiers', () => {
    expect(
      RuntimeRequestSchema.safeParse({
        protocolVersion: 1,
        requestId,
        type: 'session.followUp',
        sessionId: '../session',
        prompt: 'valid',
      }).success
    ).toBe(false)
    expect(
      RuntimeRequestSchema.safeParse({
        protocolVersion: 1,
        requestId,
        type: 'session.followUp',
        sessionId: 'session-1',
        prompt: 'x'.repeat(64_001),
      }).success
    ).toBe(false)
  })

  it('normalizes semantic runtime results before crossing the wire', () => {
    const schema = (
      runtimeWire as unknown as {
        SemanticRuntimeResultSchema?: { safeParse: (value: unknown) => { success: boolean } }
      }
    ).SemanticRuntimeResultSchema

    expect(schema, 'semantic runtime result schema must exist').toBeDefined()
    if (!schema) throw new Error('semantic runtime result schema must exist')
    expect(
      schema.safeParse({
        kind: 'semantic.compiled',
        sessionId: 'session-1',
        turnId: 'turn-1',
        recipe: {
          kind: 'inspect',
          invocations: [
            {
              capability: 'searchText',
              risk: 'read',
              cache: 'revision',
              timeoutMs: 5_000,
              maxAttempts: 2,
              idempotencyKey: 'inv_1234abcd',
              input: { projectId: 'project-1', query: 'runtime.ready' },
            },
          ],
        },
      }).success
    ).toBe(true)
    expect(
      schema.safeParse({
        kind: 'observation',
        invocationId: 'inv_1234abcd',
        status: 'succeeded',
        summary: 'Found 2 matches',
        artifact: { digest: 'a'.repeat(64), byteLength: 200 },
        rawStdout: 'must not cross the wire',
      }).success
    ).toBe(false)
  })
})
