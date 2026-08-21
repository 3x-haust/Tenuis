import type { AppState, ContextAttachment, Project, ReviewComment } from './types'
import { activeMcpServers } from './extension-policy'

export const SYSTEM_HARNESS = `You are 3xhaustDesktop's semantic planning engine.
Turn the user's request and supplied project evidence into exactly one JSON object.
Return no prose, markdown, code fences, or extra fields.

The object kind is "intent" or "patchProposal".
For "intent", payload is exactly one of:
- {"kind":"search","mode":"text"|"symbol","query":"bounded query"}
- {"kind":"read","documentIds":["opaque document id"]}
- {"kind":"diagnose","documentIds":["opaque document id"]}
For "patchProposal", payload contains one opaque documentId, one baseRevision, and edits.
Each edit contains oldText and newText only.

Never select or name tools, capabilities, filesystem paths, commands, permissions, retries, or timeouts.
Never invent observations. Use only supplied evidence and opaque document IDs.
The 3xhaustDesktop runtime owns recipes, policy, execution, caching, retries, and validation.
Preserve the user's scope and prefer the smallest semantic request that can advance it.`

export interface HarnessBudgetReceipt {
  readonly method: 'utf8-byte-upper-bound-v1'
  readonly tokenLimit: number
  readonly conservativeTokens: number
  readonly utf8Bytes: number
  readonly sha256: string
  readonly withinBudget: boolean
}

export function approximateTokens(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

export async function measureHarnessBudget(
  text: string,
  tokenLimit = 5_000
): Promise<HarnessBudgetReceipt> {
  if (!Number.isSafeInteger(tokenLimit) || tokenLimit <= 0) {
    throw new Error('Harness token limit must be a positive safe integer.')
  }
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const sha256 = [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
  return {
    method: 'utf8-byte-upper-bound-v1',
    tokenLimit,
    conservativeTokens: bytes.byteLength,
    utf8Bytes: bytes.byteLength,
    sha256,
    withinBudget: bytes.byteLength < tokenLimit,
  }
}

export function buildExecutionContext(
  state: AppState,
  projectId: string,
  projectSnapshot: string,
  attachments: ContextAttachment[] = []
): string {
  const skills = state.skills
    .filter((skill) => skill.enabled)
    .map((skill) => `${skill.name}: ${skill.instructions}`)
  const memories = state.memories
    .filter(
      (memory) =>
        memory.scope === 'global' ||
        (memory.scope === 'project' && memory.projectId === projectId)
    )
    .map((memory) => memory.content)
  const attached = attachments.map(
    (attachment) => `${attachment.kind.toUpperCase()} · ${attachment.title}\n${attachment.content}`
  )
  const mcpServers = activeMcpServers(state).map((server) => server.name)

  return [
    projectSnapshot,
    skills.length ? `Enabled skills:\n${skills.join('\n')}` : '',
    memories.length ? `Relevant memory:\n${memories.join('\n')}` : '',
    mcpServers.length ? `Connected MCP tools:\n${mcpServers.join('\n')}` : '',
    attached.length ? `Attached live context:\n${attached.join('\n\n')}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function buildTaskPrompt(project: Project, userPrompt: string, context: string): string {
  return [
    `Project: ${project.name}`,
    project.rules ? `Project rules:\n${project.rules}` : '',
    `User request:\n${userPrompt}`,
    context ? `Relevant project context:\n${context}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function buildRevisionPrompt(
  taskPrompt: string,
  comments: ReviewComment[],
  context: string
): string {
  const review = comments
    .map(
      (comment, index) =>
        `[Comment ${index + 1}]\nFile: ${comment.filePath}\nLines: ${comment.startLine}-${comment.endLine}\nContext:\n${comment.context}\nRequest: ${comment.body}`
    )
    .join('\n\n')

  return `${taskPrompt}\n\nResolve these review comments without changing unrelated code:\n\n${review}\n\nCurrent context:\n${context}`
}
