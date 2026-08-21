import { z } from 'zod'
import type {
  AppState,
  McpServer,
  MemoryItem,
  PermissionMode,
  Skill,
} from './types'

const IdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
const TextSchema = z.string().min(1).max(16_384)

const SkillSchema = z.object({
  id: IdSchema,
  name: z.string().max(256),
  description: z.string().max(1_024),
  instructions: z.string().max(16_384),
  enabled: z.boolean(),
}).strict()

const MemorySchema = z.discriminatedUnion('scope', [
  z.object({
    id: IdSchema,
    scope: z.literal('global'),
    content: TextSchema,
    createdAt: z.string().datetime({ offset: true }),
  }).strict(),
  z.object({
    id: IdSchema,
    scope: z.literal('project'),
    projectId: IdSchema,
    content: TextSchema,
    createdAt: z.string().datetime({ offset: true }),
  }).strict(),
])

const McpServerSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(256),
  command: z.string().min(1).max(1_024),
  args: z.array(z.string().max(4_096)).max(64),
  enabled: z.boolean(),
}).strict()

function parseArray<T>(value: unknown, schema: z.ZodType<T>): T[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((candidate) => {
    const parsed = schema.safeParse(candidate)
    return parsed.success ? [parsed.data] : []
  })
}

export function normalizeExtensionResources(value: {
  readonly skills?: unknown
  readonly memories?: unknown
  readonly mcpServers?: unknown
}): {
  readonly skills: Skill[]
  readonly memories: MemoryItem[]
  readonly mcpServers: McpServer[]
} {
  return {
    skills: parseArray(value.skills, SkillSchema),
    memories: parseArray(value.memories, MemorySchema),
    mcpServers: parseArray(value.mcpServers, McpServerSchema),
  }
}

export type ExtensionAccess = 'disabled' | 'blocked' | 'approval-required' | 'active'

export function resolveMcpAccess(
  server: Pick<McpServer, 'enabled'>,
  permission: PermissionMode
): ExtensionAccess {
  if (!server.enabled) return 'disabled'
  if (permission === 'deny') return 'blocked'
  if (permission === 'ask') return 'approval-required'
  return 'active'
}

export function activeMcpServers(state: AppState): McpServer[] {
  return state.mcpServers.filter(
    (server) => resolveMcpAccess(server, state.settings.permissions.externalTools) === 'active'
  )
}
