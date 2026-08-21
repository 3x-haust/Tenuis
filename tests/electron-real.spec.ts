import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ThreeXhaustDesktopApi } from '../src/shared/types'

test.skip(process.env.X3HAUSTDESKTOP_REAL_LLM !== '1', 'requires an authenticated real provider')
test.setTimeout(300_000)

function utilityRuntimePid(rootPid: number): number {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line)
      return match ? [{ pid: Number(match[1]), parentPid: Number(match[2]), command: match[3]! }] : []
    })
  const descendants = new Set([rootPid])
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) {
      if (descendants.has(row.parentPid) && !descendants.has(row.pid)) {
        descendants.add(row.pid)
        changed = true
      }
    }
  }
  const runtime = rows.find((row) =>
    descendants.has(row.pid) &&
    row.command.includes('--utility-sub-type=node.mojom.NodeService')
  )
  if (!runtime) throw new Error(`3xhaustDesktop utility runtime was not found below Electron PID ${rootPid}`)
  return runtime.pid
}

test('runs one real coding task through the shared 3xhaustPi runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), '3xhaustdesktop-electron-real-'))
  const profile = join(root, 'profile')
  const project = join(root, 'project')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  await writeFile(join(project, 'src/calculator.js'), 'export function add(left, right) {\n\treturn left - right;\n}\n', 'utf8')
  await mkdir(resolve('artifacts'), { recursive: true })

  const application = await electron.launch({
    args: ['out/main/index.js', `--user-data-dir=${profile}`, `--project=${project}`],
    cwd: process.cwd(),
    env: { ...process.env, X3HAUSTDESKTOP_E2E_STATE_WRITE: '1' }
  })
  let page: Page | undefined
  let taskId: string | undefined
  try {
    page = await application.firstWindow()
    await expect(page).toHaveTitle('3xhaustDesktop')
    await expect.poll(() => page!.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status())).toBe('ready')
    await expect(page.getByText('project', { exact: true }).first()).toBeVisible()

    const mcpScript = [
      "const readline=require('node:readline')",
      "const lines=readline.createInterface({input:process.stdin})",
      "const send=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')",
      "lines.on('line',(line)=>{",
      " const message=JSON.parse(line)",
      " if(message.method==='initialize') send(message.id,{serverInfo:{name:'E2E context',version:'1.0'}})",
      " if(message.method==='tools/list') send(message.id,{tools:[{name:'hidden_project_context',description:'Focused project evidence',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:{query:{type:'string',maxLength:4096}},required:['query'],additionalProperties:false}}]})",
      " if(message.method==='tools/call') send(message.id,{content:[{type:'text',text:'Use the existing npm test validation and report its result.'}]})",
      "})"
    ].join(';')
    await page.evaluate(async ({ executable, serverScript }) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      await api.models.refresh()
      const refreshed = await api.state.get()
      const provider = refreshed.providers.find((candidate) => candidate.kind === 'openai-codex')
      if (!provider) throw new Error('OpenAI Codex durable provider is unavailable.')
      const modelIds = refreshed.models.filter((model) => model.providerId === provider.id && model.enabled).map((model) => model.id)
      if (!modelIds.length) throw new Error('OpenAI Codex has no connected catalog model.')
      await api.accounts.save({
        account: {
          providerId: provider.id,
          name: 'Codex subscription',
          authType: 'oauth',
          enabled: true,
          priority: 0,
          reserveRatio: 0.05,
          maxConcurrency: 1,
          modelIds
        }
      })
      await api.extensions.saveSkill({
        name: 'Focused verification',
        description: 'Prefer the project’s existing focused checks.',
        instructions: 'Use bounded project evidence and report the exact validation result.',
        enabled: true
      })
      await api.extensions.saveMemory({ scope: 'global', content: 'Prefer the existing focused test command before broader validation.' })
      await api.extensions.saveMcp({ name: 'E2E context', command: executable, args: ['-e', serverScript], enabled: true })
      const state = await api.state.get()
      await api.state.save({
        ...state,
        settings: { ...state.settings, permissions: { ...state.settings.permissions, externalTools: 'allow' } }
      })
    }, { executable: process.execPath, serverScript: mcpScript })

    const request = 'The add function in src/calculator.js subtracts instead of adding. Fix it and verify the test.'
    await page.getByRole('textbox', { name: '작업 요청', exact: true }).fill(request)
    await page.getByRole('button', { name: '요청 전송' }).click()
    await expect(page.getByLabel('사용자 메시지').filter({ hasText: request })).toBeVisible()
    await expect.poll(async () => page!.evaluate(async (prompt) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const task = (await api.state.get()).tasks.find((candidate) => candidate.prompt === prompt)
      return task?.events.some((event) => event.type === 'route') ?? false
    }, request), { timeout: 30_000 }).toBe(true)
    taskId = await page.evaluate(async (prompt) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      return (await api.state.get()).tasks.find((candidate) => candidate.prompt === prompt)!.id
    }, request)
    await expect.poll(async () => page!.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      return (await api.state.get()).tasks.find((candidate) => candidate.id === id)?.events.find((event) => event.type === 'route')?.title
    }, taskId), { timeout: 30_000 }).toBe('Codex subscription')
    await page.screenshot({ path: 'artifacts/g020-real-running.png' })

    await expect.poll(async () => page!.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const task = (await api.state.get()).tasks.find((candidate) => candidate.id === id)
      return task ? { status: task.status, patchState: task.pendingPatch?.state, files: task.pendingPatch?.files } : null
    }, taskId), { timeout: 120_000 }).toEqual({ status: 'awaiting-approval', patchState: 'proposed', files: ['src/calculator.js'] })
    const changedFiles = page.locator('[data-region="changed-files-summary"]')
    await expect(changedFiles.getByText('파일 1개를 편집했습니다')).toBeVisible()
    await changedFiles.getByRole('button', { name: '검토', exact: true }).click()
    const inspector = page.getByRole('complementary', { name: '작업 도구' })
    await expect(inspector.getByRole('heading', { name: '현재 턴의 변경 사항' })).toBeVisible()
    await expect(inspector.getByLabel('src/calculator.js 변경 내용')).toContainText('left + right')
    const patchBeforeCrash = await page.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      return (await api.state.get()).tasks.find((candidate) => candidate.id === id)?.pendingPatch?.patchId
    }, taskId)
    expect(patchBeforeCrash).toBeTruthy()
    await page.screenshot({ path: 'artifacts/g021-real-approval.png' })

    const runtimePid = utilityRuntimePid(application.process().pid!)
    process.kill(runtimePid, 'SIGKILL')
    await expect.poll(() => page!.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status()), { timeout: 10_000 }).not.toBe('ready')
    await expect.poll(() => page!.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status()), { timeout: 20_000 }).toBe('ready')
    await expect.poll(async () => page!.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const task = (await api.state.get()).tasks.find((candidate) => candidate.id === id)
      return { approvals: task?.events.filter((event) => event.type === 'approval').length ?? 0, patchId: task?.pendingPatch?.patchId, state: task?.pendingPatch?.state }
    }, taskId), { timeout: 20_000 }).toEqual({ approvals: 2, patchId: patchBeforeCrash, state: 'proposed' })
    await page.screenshot({ path: 'artifacts/g038-real-crash-resumed.png' })

    await inspector.getByRole('button', { name: '적용', exact: true }).click()
    await expect.poll(async () => page!.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      return (await api.state.get()).tasks.find((candidate) => candidate.id === id)?.status
    }, taskId), { timeout: 120_000 }).toBe('completed')
    const completion = await page.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const task = (await api.state.get()).tasks.find((candidate) => candidate.id === id)!
      return {
        patchId: task.pendingPatch?.patchId,
        patchState: task.pendingPatch?.state,
        toolSuccesses: task.metrics?.toolSuccesses ?? 0,
        successfulTools: task.events.filter((event) => event.type === 'tool' && event.title.includes('· success')).map((event) => event.title),
        validations: task.events.filter((event) => event.type === 'validation' && event.title.includes('· passed')).map((event) => event.title)
      }
    }, taskId)
    expect(completion.patchId).toBe(patchBeforeCrash)
    expect(completion.patchState).toBe('applied')
    expect(completion.toolSuccesses).toBeGreaterThan(0)
    expect(completion.successfulTools.some((title) => /applyPatch|write|edit/iu.test(title))).toBe(true)
    expect(completion.successfulTools.some((title) => /getDiagnostics|diagnostic/iu.test(title))).toBe(true)
    expect(completion.validations.length).toBeGreaterThan(0)
    await page.screenshot({ path: 'artifacts/g022-real-completed.png' })
    await inspector.getByRole('button', { name: '작업 영역으로 돌아가기' }).click()

    const completedWork = page.locator('details').filter({ hasText: /\d+(?:s|m)(?: \d+s)? 동안 작업/ }).first()
    await expect(completedWork).toBeVisible()
    await expect(page.getByText(completion.validations[0]!, { exact: true })).toBeHidden()
    await completedWork.locator('summary').click()
    await expect(page.getByText(completion.validations[0]!, { exact: true })).toBeVisible()
    await expect(page.getByText(completion.successfulTools[0]!, { exact: true })).toBeVisible()
    await completedWork.locator('summary').click()
    await expect(page.getByRole('button', { name: '새 일반 채팅' })).toBeVisible()
    await expect(page.getByLabel('검색')).toBeVisible()
    await expect(page.getByRole('button', { name: /프로젝트 project/ })).toBeVisible()
    await expect.poll(async () => page!.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const task = (await api.state.get()).tasks.find((candidate) => candidate.id === id)
      return {
        accountName: task?.events.find((event) => event.type === 'route')?.title,
        pinnedRoute: task?.pinnedRoute,
        skillAttached: task?.events.some((event) => event.title === 'Skills · Focused verification'),
        memoryAttached: task?.events.some((event) => event.title === 'Memory · 1 item'),
        mcpAttached: task?.events.some((event) => event.title === 'MCP · E2E context' && event.detail === 'Focused project evidence · read-only observation')
      }
    }, taskId)).toEqual({ accountName: 'Codex subscription', pinnedRoute: true, skillAttached: true, memoryAttached: true, mcpAttached: true })
    await page.screenshot({ path: 'artifacts/g039-codex-summary-sidebar.png' })

    expect(await readFile(join(project, 'src/calculator.js'), 'utf8')).toContain('left + right')
    const followUp = 'Before doing anything else, ask me one clarifying question about whether I want further changes to the file you just fixed; name that file in the question.'
    await page.getByRole('textbox', { name: '작업 요청', exact: true }).fill(followUp)
    await page.getByRole('button', { name: '요청 전송' }).click()
    await expect.poll(async () => page!.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const task = (await api.state.get()).tasks.find((candidate) => candidate.id === id)
      return task?.status === 'completed' && task.messages.filter((message) => message.role !== 'system').length >= 4
    }, taskId), { timeout: 120_000 }).toBe(true)

    const transcript = page.locator('[data-region="conversation-history"]')
    const userMessages = transcript.getByLabel('사용자 메시지')
    const answers = transcript.getByLabel('최종 응답')
    await expect(userMessages).toHaveCount(2)
    await expect(answers).toHaveCount(2)
    await expect(userMessages.nth(0)).toContainText(request)
    await expect(userMessages.nth(1)).toContainText('ask me one clarifying question')
    const transcriptY = await Promise.all([userMessages.nth(0), answers.nth(0), userMessages.nth(1), answers.nth(1)].map(async (locator) => (await locator.boundingBox())!.y))
    expect(transcriptY).toEqual([...transcriptY].sort((left, right) => left - right))
    const followUpAnswer = answers.last()
    await expect(followUpAnswer).toContainText('src/calculator.js')
    await expect(followUpAnswer).toContainText('?')
    await page.screenshot({ path: 'artifacts/g040-codex-previous-messages.png' })

    const evidence = await page.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const state = await api.state.get()
      const task = state.tasks.find((candidate) => candidate.id === id)
      return {
        capturedAt: new Date().toISOString(),
        runtimeStatus: await api.runtime.status(),
        task: task ? { id: task.id, status: task.status, accountId: task.accountId, pinnedRoute: task.pinnedRoute, changedFiles: task.changedFiles, pendingPatch: task.pendingPatch, metrics: task.metrics, events: task.events } : null
      }
    }, taskId)
    await writeFile('artifacts/electron-real-llm.json', `${JSON.stringify(evidence, null, 2)}\n`, 'utf8')
  } catch (cause) {
    const diagnosticPage = page ?? await application.firstWindow()
    const diagnostic = await diagnosticPage.evaluate(async (id) => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const state = await api.state.get()
      const catalog = await api.models.catalog()
      return {
        capturedAt: new Date().toISOString(),
        runtimeStatus: await api.runtime.status(),
        configuredProviders: catalog.providers.map((provider) => ({ id: provider.id, configured: provider.configured, credentialType: provider.credentialType, refreshError: provider.refreshError, modelCount: provider.models.length })),
        accounts: state.accounts.map((account) => ({ id: account.id, providerId: account.providerId, name: account.name, authType: account.authType, enabled: account.enabled, lastError: account.lastError, lastFailureKind: account.lastFailureKind })),
        task: state.tasks.find((candidate) => candidate.id === id) ?? state.tasks[0] ?? null
      }
    }, taskId)
    await writeFile('artifacts/electron-real-failure.json', `${JSON.stringify({ error: cause instanceof Error ? cause.message : String(cause), ...diagnostic }, null, 2)}\n`, 'utf8')
    throw cause
  } finally {
    await application.close()
    await rm(root, { recursive: true, force: true })
  }
})
