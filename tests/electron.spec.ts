import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ThreeXhaustDesktopApi } from '../src/shared/types'

let profile = ''

test.beforeEach(async () => { profile = await mkdtemp(join(tmpdir(), '3xhaustdesktop-electron-e2e-')) })
test.afterEach(async () => { await rm(profile, { recursive: true, force: true }) })

async function launch(project?: string, allowFixtureStateWrite = true): Promise<{ application: ElectronApplication; page: Page }> {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
  if (allowFixtureStateWrite) environment.X3HAUSTDESKTOP_E2E_STATE_WRITE = '1'
  else delete environment.X3HAUSTDESKTOP_E2E_STATE_WRITE
  const application = await electron.launch({
    args: ['out/main/index.js', `--user-data-dir=${profile}`, ...(project ? [`--project=${project}`] : [])],
    cwd: process.cwd(),
    env: environment
  })
  const page = await application.firstWindow()
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
  await expect(page).toHaveTitle('3xhaustDesktop')
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status())).toBe('ready')
  return { application, page }
}

test('boots the isolated runtime behind a narrow renderer bridge', async () => {
  const { application, page } = await launch()
  try {
    await expect(page).toHaveTitle('3xhaustDesktop')
    await expect(page.getByRole('heading', { name: '무엇을 도와드릴까요?' })).toBeVisible()
    await expect(page.getByRole('button', { name: '프로젝트 열기' }).first()).toBeVisible()
    const boundary = await page.evaluate(async () => {
      const scope = globalThis as unknown as Record<string, unknown>
      const api = scope.threeXhaustDesktop as ThreeXhaustDesktopApi & { workspace: Record<string, unknown> }
      const catalog = await api.models.catalog()
      return {
        runtimeStatus: await api.runtime.status(),
        catalogProviders: catalog.providers.length,
        hasDirectWrite: 'write' in api.workspace,
        hasDirectRun: 'run' in api.workspace,
        hasRequire: 'require' in scope,
        hasProcess: 'process' in scope,
        hasIpcRenderer: 'ipcRenderer' in scope,
        webviews: document.querySelectorAll('webview').length,
      }
    })
    expect(boundary).toMatchObject({ runtimeStatus: 'ready', hasDirectWrite: false, hasDirectRun: false, hasRequire: false, hasProcess: false, hasIpcRenderer: false, webviews: 0 })
    expect(boundary.catalogProviders).toBeGreaterThan(0)
    const nativeMenu = await application.evaluate(({ app, Menu }) => ({
      name: app.getName(),
      newTask: Menu.getApplicationMenu()?.getMenuItemById('3xhaustdesktop-new-task')?.label,
      openProject: Menu.getApplicationMenu()?.getMenuItemById('3xhaustdesktop-open-project')?.label,
    }))
    expect(nativeMenu).toEqual({ name: '3xhaustDesktop', newTask: 'New Task', openProject: 'Open Project…' })

    await page.getByRole('button', { name: '설정' }).first().click()
    await expect(page.getByRole('heading', { name: '연결', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '사용량', exact: true }).click()
    await expect(page.getByRole('heading', { name: '측정된 사용량' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '제공자별' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '모델별' })).toBeVisible()
    await page.getByRole('button', { name: '화면' }).click()
    await page.getByRole('button', { name: '어둡게', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByRole('button', { name: '설정 닫기' }).click()

    await expect(page.getByRole('navigation', { name: '프로젝트와 작업 탐색' })).toBeVisible()
    await expect(page.getByText('Files', { exact:true })).toBeVisible()
    await expect(page.getByLabel('음성 입력')).toHaveCount(0)
    await mkdir('artifacts/refinement-2026-08-04', { recursive:true })
    await page.screenshot({path:'artifacts/refinement-2026-08-04/general-chat-desktop.png'})
    await page.getByRole('navigation',{name:'프로젝트와 작업 탐색'}).screenshot({path:'artifacts/refinement-2026-08-04/sidebar.png'})
    await page.getByLabel('작업 요청 작성기').screenshot({path:'artifacts/refinement-2026-08-04/composer.png'})
    await page.getByRole('complementary',{name:'작업 도구'}).screenshot({path:'artifacts/refinement-2026-08-04/inspector-home.png'})
    const restingComposer=await page.getByLabel('작업 요청 작성기').boundingBox()
    expect(restingComposer?.height).toBeLessThanOrEqual(125)
    await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]?.setSize(720,820))
    await page.waitForTimeout(400)
    await expect(page.getByRole('navigation',{name:'프로젝트와 작업 탐색'})).toHaveAttribute('aria-hidden','false')
    await expect(page.locator('aside[aria-label="작업 도구"]')).toHaveAttribute('aria-hidden','true')
    await page.getByRole('navigation',{name:'프로젝트와 작업 탐색'}).screenshot({path:'artifacts/refinement-2026-08-04/narrow-sidebar-open.png'})
    await page.getByRole('navigation',{name:'프로젝트와 작업 탐색'}).getByRole('button',{name:'작업 영역으로 돌아가기'}).click()
    await page.waitForTimeout(400)
    await expect(page.locator('nav[aria-label="프로젝트와 작업 탐색"]')).toHaveAttribute('aria-hidden','true')
    await expect(page.locator('aside[aria-label="작업 도구"]')).toHaveAttribute('aria-hidden','true')
    await page.screenshot({path:'artifacts/refinement-2026-08-04/general-chat-narrow.png'})
  } finally { await application.close() }
})

test('patches settings without accepting stale renderer-owned project state', async () => {
  const project = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task')
  const { application, page } = await launch(project, false)
  try {
    const result = await page.evaluate(async () => {
      const api = (window as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const before = await api.state.get()
      await api.state.save({
        ...before,
        projects: [],
        settings: { ...before.settings, theme: 'light' }
      })
      return api.state.get()
    })
    expect(result.settings.theme).toBe('light')
    expect(result.projects).toHaveLength(1)
    expect(result.projects[0]?.name).toBe('coding-task')
  } finally {
    await application.close()
  }
})

test('collapses completed work into a durable expandable activity summary', async () => {
  const project = join(profile, 'coding-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  const { application, page } = await launch(project)
  try {
    await page.evaluate(async () => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const state = await api.state.get()
      const project = state.projects[0]
      if (!project) throw new Error('project missing')
      const now = Date.now()
      const referenceImage = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="140"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#8ab4ff"/><stop offset="1" stop-color="#7657d6"/></linearGradient></defs><rect width="180" height="140" rx="18" fill="url(#g)"/><path d="M42 42h96v56H42z" fill="#11141a" opacity=".82"/><path d="M58 58h42M58 70h64M58 82h52" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>')}`
      await api.state.save({ ...state, selection:{kind:'project-task',projectId:project.id,taskId:'completed-task'}, tasks: [{
        id: 'completed-task', projectId: project.id, title: 'Fix calculator regression', prompt: 'Fix calculator regression', status: 'completed', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 440, outputTokens: 96,
        messages: [
          { id: 'm1', role: 'user', content: 'Fix calculator regression', createdAt: new Date(now - 42_000).toISOString() },
          { id: 'm2', role: 'assistant', content: 'The calculator implementation now agrees with the focused test.', createdAt: new Date(now - 25_000).toISOString() },
          { id: 'm3', role: 'user', content: 'Summarize the final result.', createdAt: new Date(now - 9_000).toISOString() },
          { id: 'm4', role: 'assistant', content: '**Done.** The calculator implementation and focused test now agree.', createdAt: new Date(now).toISOString() }
        ], queuedPrompts: [],
        events: [{ id: 'e1', type: 'file', title: 'Read calculator', detail: 'src/calculator.js', createdAt: new Date(now - 35_000).toISOString() }, { id: 'e2', type: 'tool', title: 'applyPatch', detail: 'success', createdAt: new Date(now - 18_000).toISOString() }, { id: 'e3', type: 'validation', title: 'npm test', detail: '1 passed', createdAt: new Date(now - 4_000).toISOString() }, { id: 'e4', type: 'completed', title: 'Task completed', createdAt: new Date(now).toISOString() }],
        changedFiles: ['src/calculator.js','src/calculator.test.js','README.md','package.json'], pendingDiff:'--- a/src/calculator.js\n+++ b/src/calculator.js\n-old\n+new\n+guard\n--- a/src/calculator.test.js\n+++ b/src/calculator.test.js\n-old test\n+new test\n--- a/README.md\n+++ b/README.md\n+usage\n--- a/package.json\n+++ b/package.json\n-old script\n+new script', createdAt: new Date(now - 42_000).toISOString(), updatedAt: new Date(now).toISOString(), approvalMode: 'show'
      }], checkpoints: [] })
    })
    await expect(page.getByText('Summarize the final result.')).toBeVisible()
    await expect(page.getByText('Done.')).toBeVisible()
    await expect(page.getByText('Fix calculator regression', { exact: true }).last()).toBeVisible()
    const selectedTask=page.locator('[data-action="select-task"][data-task-id="completed-task"]')
    await expect(selectedTask).toHaveAttribute('aria-label',/선택됨/)
    await page.getByRole('button',{name:'Fix calculator regression 고정'}).click()
    await expect.poll(()=>page.evaluate(async()=>((await (globalThis as unknown as {threeXhaustDesktop:ThreeXhaustDesktopApi}).threeXhaustDesktop.state.get()).tasks.find(task=>task.id==='completed-task')?.pinned))).toBe(true)
    await expect(selectedTask).toHaveAttribute('aria-label',/선택됨/)
    await page.getByRole('button',{name:'Fix calculator regression 고정 해제'}).click()
    await expect.poll(()=>page.evaluate(async()=>((await (globalThis as unknown as {threeXhaustDesktop:ThreeXhaustDesktopApi}).threeXhaustDesktop.state.get()).tasks.find(task=>task.id==='completed-task')?.pinned))).toBe(false)
    await expect(selectedTask).toHaveAttribute('aria-label',/선택됨/)
    await expect(page.getByText(/previous message/i)).toHaveCount(0)
    await mkdir('artifacts/reference-rebuild', { recursive: true })
    await page.screenshot({ path: 'artifacts/reference-rebuild/13-message-turns-codex-dark.png' })
    const activity=page.locator('details').filter({hasText:'동안 작업'})
    await expect(activity).toBeVisible()
    await expect(page.getByText('applyPatch')).toBeHidden()
    const fileSummary=page.getByText('파일 4개를 편집했습니다')
    const fileSummaryRegion=page.locator('[data-region="changed-files-summary"]')
    await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]?.setSize(1440,1300))
    await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(.9))
    await page.waitForTimeout(300)
    await fileSummary.scrollIntoViewIfNeeded()
    await expect(fileSummary).toBeVisible()
    await expect(fileSummaryRegion.getByText('src/calculator.js',{exact:true})).toBeVisible()
    await expect(fileSummaryRegion.getByText('src/calculator.test.js',{exact:true})).toBeVisible()
    await expect(fileSummaryRegion.getByText('README.md',{exact:true})).toBeVisible()
    await expect(page.getByText('1개 더 보기')).toBeVisible()
    await expect(page.getByText('Done.')).toBeVisible()
    await mkdir('artifacts/refinement-2026-08-04',{recursive:true})
    await page.screenshot({path:'artifacts/refinement-2026-08-04/transcript-and-files.png'})
    const chronology=await page.locator('[data-region="conversation-history"] > *').allTextContents()
    expect(chronology.join('|')).toMatch(/Fix calculator regression.*calculator implementation.*Summarize the final result.*Done/s)
    await activity.locator('summary').click()
    await expect(page.getByText('applyPatch')).toBeVisible()
    await expect(page.getByText('npm test', { exact:true })).toBeVisible()
    await page.screenshot({ path: 'artifacts/reference-rebuild/14-message-history-expanded-dark.png' })
    const latestUser = page.getByLabel('사용자 메시지').last()
    await latestUser.getByRole('button', { name: '메시지 복사' }).click()
    await expect(latestUser.getByRole('button', { name: '메시지 복사됨' })).toBeVisible()
    await latestUser.getByRole('button', { name: '메시지 수정' }).click()
    await expect(page.getByLabel('메시지 수정')).toHaveValue('Summarize the final result.')
    await page.getByLabel('메시지 수정').fill('Summarize the verified result.')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText('Summarize the final result.')).toBeVisible()
  } finally { await application.close() }
})

test('edits a real workspace file and sends a line range back to the agent', async () => {
  test.setTimeout(60_000)
  const project = join(profile, 'coding-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  const { application, page } = await launch(project)
  try {
    await page.getByRole('tab', { name: 'Code' }).click()
    await expect(page.getByLabel('Code editor')).toBeVisible()
    await page.getByRole('button', { name: 'calculator.js', exact: true }).click()
    await page.getByRole('button', { name: '터미널 열기' }).click()
    await expect(page.getByText('3xhaustDesktop terminal · commands run in the project root.')).toBeVisible()
    await page.getByRole('button', { name: '터미널 닫기' }).click()
    await expect(page.getByText('3xhaustDesktop terminal · commands run in the project root.')).toBeHidden()
    const editor = page.locator('.cm-content[contenteditable="true"]')
    await expect(editor).toBeVisible()
    await editor.fill('export function add(left, right) {\n\treturn Number(left) + Number(right);\n}\n')
    await editor.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
    await expect.poll(() => page.evaluate(async () => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const state = await api.state.get()
      return api.workspace.read(state.projects[0]!.id, 'src/calculator.js')
    })).toContain('Number(left)')

    await page.getByRole('button', { name: '터미널 열기' }).click()
    await page.getByLabel('터미널 명령').fill('pwd')
    await page.getByLabel('터미널 명령').press('Enter')
    await expect(page.getByText(await realpath(project), { exact: false })).toBeVisible()
    await mkdir('artifacts/live-qa', { recursive: true })
    await page.screenshot({ path: 'artifacts/live-qa/ide-workspace.png' })

    await page.locator('.cm-lineNumbers .cm-gutterElement').filter({ hasText: /^2$/ }).click()
    await page.getByRole('button', { name: 'Agent에게 묻기' }).click()
    await expect(page.getByLabel('Code side chat')).toBeVisible()
    await expect(page.getByText('src/calculator.js:2-2', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Side chat request')).toHaveValue('')
    await expect(page.getByLabel('Code editor')).toBeVisible()
    await page.screenshot({ path: 'artifacts/live-qa/ide-side-chat.png' })
  } finally { await application.close() }
})

test('offers real workspace completions and a predictive inline preview', async () => {
  const project = join(profile, 'completion-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  const { application, page } = await launch(project)
  try {
    await page.getByRole('tab', { name: 'Code' }).click()
    await page.getByRole('button', { name: 'calculator.js', exact: true }).click()
    const editor = page.locator('.cm-content[contenteditable="true"]')
    await editor.fill('const calculatorResult = 1\ncalc')
    await expect(page.locator('.cm-ghost')).toContainText('ulatorResult')
    await editor.press('Control+Space')
    await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible()
    await expect(page.locator('.cm-completionLabel').filter({ hasText: 'calculatorResult' }).first()).toBeVisible()
    await mkdir('artifacts/ux-audit', { recursive: true })
    await page.screenshot({ path: 'artifacts/ux-audit/10-ide-completion-preview.png' })
    await editor.press('Enter')
    await expect(editor).toContainText('calculatorResult')
  } finally { await application.close() }
})

test('edits keyboard shortcuts from the full settings page', async () => {
  const { application, page } = await launch()
  try {
    await page.getByRole('button', { name: '설정' }).click()
    await page.getByRole('button', { name: '키보드 단축키' }).click()
    await expect(page.getByRole('heading', { name: '키보드 단축키' })).toBeVisible()
    const binding = page.getByRole('button', { name: 'New task 단축키 변경' })
    await binding.click()
    await binding.press(process.platform === 'darwin' ? 'Meta+Alt+N' : 'Control+Alt+N')
    await expect(binding).toContainText(process.platform === 'darwin' ? '⌘ Alt N' : 'Ctrl Alt N')
    await mkdir('artifacts/ux-audit', { recursive: true })
    await page.screenshot({ path: 'artifacts/ux-audit/11-editable-shortcuts.png' })
  } finally { await application.close() }
})

test('resizes both full-height sidebars with drag and keyboard controls', async () => {
  const project = join(profile, 'coding-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  const { application, page } = await launch(project)
  try {
    const inspector = page.getByRole('complementary', { name: '작업 도구' })
    const rightHandle = page.getByRole('separator', { name: '패널 너비 조절' })
    const rightBefore = await inspector.boundingBox()
    const rightGrip = await rightHandle.boundingBox()
    if (!rightBefore || !rightGrip) throw new Error('right inspector is not measurable')
    await page.mouse.move(rightGrip.x + rightGrip.width / 2, rightGrip.y + rightGrip.height / 2)
    await page.mouse.down()
    await page.mouse.move(rightGrip.x - 56, rightGrip.y + rightGrip.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await inspector.boundingBox())?.width ?? 0).toBeGreaterThan(rightBefore.width + 40)

    await rightHandle.press('ArrowRight')
    await expect(rightHandle).toHaveAttribute('aria-valuenow', /\d+/)

    const navigation = page.getByRole('navigation', { name: '프로젝트와 작업 탐색' })
    const leftHandle = page.getByRole('separator', { name: '사이드바 너비 조절' })
    const leftBefore = await navigation.boundingBox()
    await leftHandle.press('ArrowRight')
    await expect.poll(async () => (await navigation.boundingBox())?.width ?? 0).toBeGreaterThan(leftBefore?.width ?? 0)
    for(let index=0;index<50;index+=1){await leftHandle.press('ArrowRight');await rightHandle.press('ArrowLeft')}
    const leftWidth=(await navigation.boundingBox())?.width??0;const rightWidth=(await inspector.boundingBox())?.width??0;const viewportWidth=await page.evaluate(()=>innerWidth)
    expect(viewportWidth-leftWidth-rightWidth).toBeGreaterThanOrEqual(600)
  } finally { await application.close() }
})

test('keeps composer controls compact, dismisses menus, and accepts image context', async () => {
  const project = join(profile, 'coding-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  const { application, page } = await launch(project)
  try {
    const editor = page.getByRole('textbox', { name: '작업 요청', exact: true })
    const review = page.getByRole('button', { name: '검토 모드' })
    const reviewBounds = await review.boundingBox()
    expect(reviewBounds?.width ?? 999).toBeLessThan(180)

    await review.click()
    await expect(page.getByRole('menu', { name: '검토 모드 메뉴' })).toBeVisible()
    await page.screenshot({ path: 'artifacts/reference-rebuild/10-compact-review-menu-light.png' })
    await page.mouse.click(720, 20)
    await expect(page.getByRole('menu', { name: '검토 모드 메뉴' })).toBeHidden()

    await page.getByRole('button', { name: '컨텍스트 첨부' }).click()
    await expect(page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' })).toBeHidden()
    await expect(editor).toBeFocused()

    const catalogModelCount = await page.evaluate(async () => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const catalog = await api.models.refresh()
      return catalog.providers.filter((provider) => provider.configured).reduce((total, provider) => total + provider.models.length, 0)
    })
    await page.getByRole('button', { name: '모델 선택' }).click()
    await expect(page.getByRole('menu', { name: '모델 메뉴' })).toBeVisible()
    await expect(page.getByRole('menu', { name: '모델 메뉴' }).getByRole('menuitemradio')).toHaveCount(catalogModelCount + 1)
    await page.screenshot({ path: 'artifacts/reference-rebuild/12-live-model-catalog-dark.png' })
    await page.mouse.click(720, 20)

    await page.getByLabel('이미지 선택').setInputFiles(resolve('resources/3xhaustdesktop.png'))
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toBeVisible({ timeout: 8_000 })
    await page.screenshot({ path: 'artifacts/reference-rebuild/11-image-attachment-light.png' })
    await expect(page.getByRole('button', { name: '3xhaustdesktop.png 제거' })).toBeVisible()
    await expect(page.getByRole('button', { name: '요청 전송' })).toBeEnabled()
    await page.getByRole('button', { name: '3xhaustdesktop.png 제거' }).click()
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toBeHidden()
  } finally { await application.close() }
})
