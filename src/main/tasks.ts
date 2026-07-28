import type {
  AppState,
  FileChange,
  ReviewComment,
  Task,
  TaskRequest,
  TaskResult
} from '../shared/types'
import { buildRevisionPrompt, buildTaskPrompt, SYSTEM_HARNESS } from '../shared/harness'
import { selectRoute } from '../shared/router'
import { callModel } from './providers'
import { LocalStore } from './store'
import { projectSnapshot, writeProjectFile } from './workspace'

function now(): string {
  return new Date().toISOString()
}

function event(type: Task['events'][number]['type'], title: string, detail?: string) {
  return { id: crypto.randomUUID(), type, title, detail, createdAt: now() }
}

function parseChanges(text: string): FileChange[] {
  const match = text.match(/<tenuis_changes>\s*([\s\S]*?)\s*<\/tenuis_changes>/)
  if (!match?.[1]) return []
  try {
    const value = JSON.parse(match[1]) as unknown
    if (!Array.isArray(value)) return []
    return value.filter(
      (item): item is FileChange =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as FileChange).path === 'string' &&
        typeof (item as FileChange).content === 'string'
    )
  } catch {
    return []
  }
}

function visibleText(text: string): string {
  return text.replace(/\s*<tenuis_changes>[\s\S]*?<\/tenuis_changes>\s*/, '').trim()
}

async function applyChanges(projectPath: string, changes: FileChange[]): Promise<void> {
  for (const change of changes) {
    await writeProjectFile(projectPath, change.path, change.content)
  }
}

function calculateCost(state: AppState, modelId: string, input: number, output: number): number {
  const model = state.models.find((item) => item.id === modelId)
  if (!model) return 0
  return (
    (input / 1_000_000) * model.inputCostPerMillion +
    (output / 1_000_000) * model.outputCostPerMillion
  )
}

export class TaskService {
  constructor(private readonly store: LocalStore) {}

  async create(request: TaskRequest): Promise<TaskResult> {
    const state = this.store.get()
    const project = state.projects.find((item) => item.id === request.projectId)
    if (!project) throw new Error('프로젝트를 찾을 수 없습니다.')
    const route = selectRoute(state, {
      modelId: request.modelId,
      poolId: request.poolId,
      requiresTools: false
    })
    const createdAt = now()
    const task: Task = {
      id: crypto.randomUUID(),
      projectId: project.id,
      title: request.prompt.trim().split(/\r?\n/)[0]!.slice(0, 72),
      prompt: request.prompt,
      status: 'running',
      modelId: route.model.id,
      accountId: route.account.id,
      poolId: route.pool?.id,
      pinnedRoute: true,
      budgetUsd: request.budgetUsd,
      spentUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      messages: [
        {
          id: crypto.randomUUID(),
          role: 'user',
          content: request.prompt,
          createdAt
        }
      ],
      events: [
        event('created', '작업을 시작했습니다.'),
        event('route', `${route.model.name} · ${route.account.name}`, route.reason)
      ],
      changedFiles: [],
      createdAt,
      updatedAt: createdAt
    }
    await this.store.mutate((next) => {
      next.tasks.unshift(task)
    })

    try {
      const context = await projectSnapshot(project.path)
      const response = await callModel({
        ...route,
        secret: this.store.getSecret(route.account.id),
        system: SYSTEM_HARNESS,
        prompt: buildTaskPrompt(project, request.prompt, context)
      })
      const changes = parseChanges(response.text)
      const requiresApproval =
        changes.length > 0 &&
        (request.approvalMode === 'approve' || request.approvalMode === 'approve-write')
      if (changes.length > 0 && !requiresApproval) await applyChanges(project.path, changes)
      const cost = calculateCost(state, route.model.id, response.inputTokens, response.outputTokens)

      const next = await this.store.mutate((draft) => {
        const current = draft.tasks.find((item) => item.id === task.id)
        if (!current) return
        current.status = requiresApproval ? 'awaiting-approval' : 'completed'
        current.pendingChanges = requiresApproval ? changes : undefined
        current.changedFiles = changes.map((change) => change.path)
        current.inputTokens = response.inputTokens
        current.outputTokens = response.outputTokens
        current.spentUsd = cost
        current.updatedAt = now()
        current.messages.push({
          id: crypto.randomUUID(),
          role: 'assistant',
          content: visibleText(response.text),
          modelId: route.model.id,
          createdAt: now()
        })
        if (changes.length) {
          current.events.push(
            event(
              'file',
              requiresApproval ? '변경 승인을 기다립니다.' : `${changes.length}개 파일을 변경했습니다.`,
              changes.map((change) => change.path).join(', ')
            )
          )
        }
        current.events.push(
          event(
            requiresApproval ? 'approval' : 'completed',
            requiresApproval ? '변경 적용 전 승인이 필요합니다.' : '작업을 완료했습니다.'
          )
        )
        const account = draft.accounts.find((item) => item.id === route.account.id)
        if (account) {
          account.usage.inputTokens += response.inputTokens
          account.usage.outputTokens += response.outputTokens
          account.usage.costUsd += cost
          account.usage.lastUpdatedAt = now()
        }
      })
      const completed = next.tasks.find((item) => item.id === task.id)!
      return { task: completed, assistantText: visibleText(response.text) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const next = await this.store.mutate((draft) => {
        const current = draft.tasks.find((item) => item.id === task.id)
        if (!current) return
        current.status = 'failed'
        current.error = message
        current.updatedAt = now()
        current.events.push(event('error', '작업을 완료하지 못했습니다.', message))
        const account = draft.accounts.find((item) => item.id === route.account.id)
        if (account) account.lastError = message
      })
      return { task: next.tasks.find((item) => item.id === task.id)!, assistantText: message }
    }
  }

  async approve(taskId: string): Promise<AppState> {
    const state = this.store.get()
    const task = state.tasks.find((item) => item.id === taskId)
    const project = task ? state.projects.find((item) => item.id === task.projectId) : undefined
    if (!task || !project) throw new Error('승인할 작업을 찾을 수 없습니다.')
    await applyChanges(project.path, task.pendingChanges ?? [])
    return this.store.mutate((draft) => {
      const current = draft.tasks.find((item) => item.id === taskId)
      if (!current) return
      current.status = 'completed'
      current.pendingChanges = undefined
      current.updatedAt = now()
      current.events.push(event('completed', '변경을 적용했습니다.'))
    })
  }

  async revise(taskId: string, comments: ReviewComment[], modelId?: string): Promise<TaskResult> {
    const state = this.store.get()
    const original = state.tasks.find((item) => item.id === taskId)
    const project = original ? state.projects.find((item) => item.id === original.projectId) : undefined
    if (!original || !project) throw new Error('수정할 작업을 찾을 수 없습니다.')
    const route = selectRoute(state, {
      modelId: modelId ?? original.modelId,
      poolId: original.poolId,
      existingAccountId: modelId ? undefined : original.accountId
    })
    const context = await projectSnapshot(project.path)
    const response = await callModel({
      ...route,
      secret: this.store.getSecret(route.account.id),
      system: SYSTEM_HARNESS,
      prompt: buildRevisionPrompt(original.prompt, comments, context)
    })
    const changes = parseChanges(response.text)
    await applyChanges(project.path, changes)
    const cost = calculateCost(state, route.model.id, response.inputTokens, response.outputTokens)
    const next = await this.store.mutate((draft) => {
      const task = draft.tasks.find((item) => item.id === taskId)
      if (!task) return
      task.status = 'completed'
      task.modelId = route.model.id
      task.accountId = route.account.id
      task.changedFiles = [...new Set([...task.changedFiles, ...changes.map((item) => item.path)])]
      task.inputTokens += response.inputTokens
      task.outputTokens += response.outputTokens
      task.spentUsd += cost
      task.updatedAt = now()
      task.messages.push({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: visibleText(response.text),
        modelId: route.model.id,
        createdAt: now()
      })
      task.events.push(
        event('message', `${comments.length}개 리뷰 코멘트를 처리했습니다.`, route.model.name)
      )
      for (const comment of draft.reviewComments) {
        if (comments.some((item) => item.id === comment.id)) {
          comment.status = 'addressed'
          comment.addressedAt = now()
        }
      }
    })
    return {
      task: next.tasks.find((item) => item.id === taskId)!,
      assistantText: visibleText(response.text)
    }
  }
}
