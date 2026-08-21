import { z } from 'zod'
import type { AppState, FileNode } from '../../../shared/types'

const identifier = z.string().min(1)
const timestamp = z.string().min(1)

const projectSchema = z.object({
  id: identifier,
  name: identifier,
  trust: z.enum(['trusted', 'untrusted']),
  git: z.object({
    isRepository: z.boolean(),
    branch: z.string().optional()
  }),
  openedAt: timestamp,
  rules: z.string(),
  excludedPaths: z.array(z.string()),
  validationCommands: z.array(z.string())
}).passthrough()

const attachmentSchema = z.object({
  id: identifier,
  kind: z.enum(['browser', 'code', 'image']),
  title: identifier,
  content: z.string()
})

export const composerDraftSchema = z.object({
  prompt: z.string().max(64_000),
  attachments: z.array(attachmentSchema.extend({ content: z.string().max(256_000) })).max(16)
}).strict()

const taskSchema = z.object({
  id: identifier,
  scope: z.enum(['project', 'chat']).optional(),
  projectId: identifier.optional(),
  title: identifier,
  prompt: z.string(),
  status: z.enum(['draft', 'running', 'awaiting-approval', 'completed', 'failed', 'cancelled']),
  messages: z.array(z.object({
    id: identifier,
    role: z.enum(['user', 'assistant', 'system']),
    content: z.string(),
    createdAt: timestamp,
    editedAt: timestamp.optional(),
    attachments: z.array(attachmentSchema).optional()
  }).passthrough()),
  queuedPrompts: z.array(z.object({
    prompt: z.string(),
    attachments: z.array(attachmentSchema),
    requestKey: z.string().optional()
  })),
  events: z.array(z.object({
    id: identifier,
    type: z.enum(['created', 'route', 'message', 'tool', 'file', 'validation', 'approval', 'error', 'completed']),
    title: z.string(),
    detail: z.string().optional(),
    createdAt: timestamp
  })),
  changedFiles: z.array(z.string()),
  pendingDiff: z.string().optional(),
  createdAt: timestamp,
  updatedAt: timestamp
}).passthrough().refine((task)=>task.scope==='chat'||Boolean(task.projectId),'project tasks require a project id')

const enabledResourceSchema = z.object({
  id: identifier,
  name: identifier,
  enabled: z.boolean()
}).passthrough()

export const appStateSchema = z.object({
  selection: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('general-chat'), threadId: identifier }),
    z.object({ kind: z.literal('project-task'), projectId: identifier, taskId: identifier }),
    z.object({ kind: z.literal('new-general-chat') }),
    z.object({ kind: z.literal('new-project-task'), projectId: identifier })
  ]),
  providers: z.array(z.object({
    id: identifier,
    name: identifier,
    kind: z.string(),
    enabled: z.boolean()
  }).passthrough()),
  accounts: z.array(z.object({
    id: identifier,
    providerId: identifier,
    activeSessions: z.number()
  }).passthrough()),
  models: z.array(z.object({ id: identifier }).passthrough()),
  pools: z.array(z.object({ id: identifier }).passthrough()),
  projects: z.array(projectSchema),
  tasks: z.array(taskSchema),
  checkpoints: z.array(z.object({
    id: identifier,
    taskId: identifier,
    projectId: identifier,
    title: identifier,
    createdAt: timestamp,
    files: z.array(z.object({ path: z.string(), content: z.string() }))
  })),
  reviewComments: z.array(z.object({ id: identifier }).passthrough()),
  memories: z.array(z.object({
    id: identifier,
    scope: z.enum(['global', 'project']),
    content: z.string(),
    createdAt: timestamp
  }).passthrough()),
  skills: z.array(enabledResourceSchema.extend({
    description: z.string(),
    instructions: z.string()
  })),
  mcpServers: z.array(enabledResourceSchema.extend({
    command: z.string(),
    args: z.array(z.string())
  })),
  settings: z.object({
    defaultModelId: z.string(),
    planningMode: z.enum(['direct', 'show', 'approve', 'approve-write']),
    harnessTokenLimit: z.number()
  }).passthrough()
}).passthrough()

const fileNodeSchema: z.ZodType<FileNode> = z.lazy(() => z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(['file', 'directory']),
  children: z.array(fileNodeSchema).optional()
}))

export const fileTreeSchema = z.array(fileNodeSchema)
export const runtimeStatusSchema = z.enum(['stopped', 'starting', 'ready', 'crashed'])

export function parseAppState(value: unknown): AppState {
  return appStateSchema.parse(value) as unknown as AppState
}
