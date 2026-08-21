import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ThreeXhaustDesktopApi } from '../src/shared/types'

let root = ''

test.beforeEach(async () => { root = await mkdtemp(join(tmpdir(), '3xhaustdesktop-interaction-audit-')) })
test.afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function launch(): Promise<{ application: ElectronApplication; page: Page; project: string }> {
  const project = join(root, 'coding-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  await writeFile(join(project, 'README.md'), '# Audit fixture\n', 'utf8')
  const application = await electron.launch({ args: ['out/main/index.js', `--user-data-dir=${join(root, 'profile')}`, `--project=${project}`], cwd: process.cwd(), env: { ...process.env, X3HAUSTDESKTOP_E2E_STATE_WRITE: '1' } })
  const page = await application.firstWindow()
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 1000))
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status())).toBe('ready')
  await seedStates(page)
  return { application, page, project }
}

async function seedStates(page: Page) {
  await page.evaluate(async () => {
    const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
    const state = await api.state.get()
    const project = state.projects[0]
    if (!project) throw new Error('project missing')
    const now = Date.now()
    const stamp = (offset: number) => new Date(now + offset).toISOString()
    const diff = '--- a/src/calculator.js\n+++ b/src/calculator.js\n@@ -1,3 +1,3 @@\n export function add(left, right) {\n-  return left - right\n+  return left + right\n }'
    await api.state.save({
      ...state,
      selection: { kind: 'project-task', projectId: project.id, taskId: 'audit-completed' },
      tasks: [
        {
          id: 'audit-chat', scope: 'chat', title: 'General audit chat', prompt: 'General audit chat', status: 'completed', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 12, outputTokens: 8,
          messages: [{ id: 'chat-user', role: 'user', content: 'General audit chat', createdAt: stamp(-90_000) }, { id: 'chat-answer', role: 'assistant', content: 'General chat remains independent.', createdAt: stamp(-89_000) }], queuedPrompts: [], events: [], changedFiles: [], createdAt: stamp(-90_000), updatedAt: stamp(-89_000), approvalMode: 'show'
        },
        {
          id: 'audit-running', projectId: project.id, title: 'Running audit task', prompt: 'Running audit task', status: 'running', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 24, outputTokens: 3,
          messages: [{ id: 'running-user', role: 'user', content: 'Running audit task', createdAt: stamp(-70_000) }], queuedPrompts: [{ prompt: 'Queued audit follow-up', attachments: [] }], events: [{ id: 'running-event', type: 'tool', title: 'Inspect workspace', detail: 'Running', createdAt: stamp(-69_000) }], changedFiles: [], createdAt: stamp(-70_000), updatedAt: stamp(-60_000), approvalMode: 'show'
        },
        {
          id: 'audit-completed', projectId: project.id, title: 'Completed audit task', prompt: 'Complete the audit task', status: 'completed', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 140, outputTokens: 42,
          messages: [{ id: 'completed-user', role: 'user', content: 'Complete the audit task', createdAt: stamp(-50_000) }, { id: 'completed-answer', role: 'assistant', content: 'The calculator change was verified.', createdAt: stamp(-40_000) }], queuedPrompts: [], events: [{ id: 'read-event', type: 'file', title: 'Read calculator', detail: 'src/calculator.js', createdAt: stamp(-48_000) }, { id: 'test-event', type: 'validation', title: 'npm test', detail: 'passed', createdAt: stamp(-41_000) }, { id: 'done-event', type: 'completed', title: 'Task completed', createdAt: stamp(-40_000) }], changedFiles: ['src/calculator.js', 'test/calculator.test.js', 'README.md', 'package.json'], pendingDiff: `${diff}\n--- a/README.md\n+++ b/README.md\n+Audit`, createdAt: stamp(-50_000), updatedAt: stamp(-40_000), approvalMode: 'show'
        },
        {
          id: 'audit-review', projectId: project.id, title: 'Review audit patch', prompt: 'Review audit patch', status: 'awaiting-approval', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 80, outputTokens: 18,
          messages: [{ id: 'review-user', role: 'user', content: 'Review audit patch', createdAt: stamp(-30_000) }], queuedPrompts: [], events: [{ id: 'review-event', type: 'approval', title: 'Review 1 changed file', createdAt: stamp(-28_000) }], changedFiles: ['src/calculator.js'], pendingDiff: diff, createdAt: stamp(-30_000), updatedAt: stamp(-28_000), approvalMode: 'show'
        },
        {
          id: 'audit-review-apply', projectId: project.id, title: 'Apply audit patch', prompt: 'Apply audit patch', status: 'awaiting-approval', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 80, outputTokens: 18,
          messages: [{ id: 'apply-user', role: 'user', content: 'Apply audit patch', createdAt: stamp(-25_000) }], queuedPrompts: [], events: [{ id: 'apply-event', type: 'approval', title: 'Review 1 changed file', createdAt: stamp(-24_000) }], changedFiles: ['src/calculator.js'], pendingDiff: diff, createdAt: stamp(-25_000), updatedAt: stamp(-24_000), approvalMode: 'show'
        },
        {
          id: 'audit-archived', projectId: project.id, title: 'Archived audit task', prompt: 'Archived', status: 'completed', archived: true, modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 3, outputTokens: 2,
          messages: [{ id: 'archived-user', role: 'user', content: 'Archived', createdAt: stamp(-20_000) }], queuedPrompts: [], events: [], changedFiles: [], createdAt: stamp(-20_000), updatedAt: stamp(-19_000), approvalMode: 'show'
        }
      ],
      checkpoints: []
    })
  })
  await expect(page.locator('[data-action="select-task"][data-task-id="audit-completed"]')).toBeVisible()
}

test('audits navigation, agent states, composer controls, archive restore, and every settings page', async () => {
  test.setTimeout(120_000)
  const { application, page } = await launch()
  try {
    const navigation = page.getByRole('navigation', { name: '프로젝트와 작업 탐색' })
    const inspector = page.getByRole('complementary', { name: '작업 도구' })
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 900))
    await page.waitForTimeout(300)
    const launchers=inspector.locator('[data-region="inspector-launchers"] > button')
    await expect(launchers).toHaveCount(4)
    await expect(launchers.nth(0)).toContainText('Files')
    await expect(launchers.nth(1)).toContainText('Side chat')
    await expect(launchers.nth(2)).toContainText('Browser')
    await expect(launchers.nth(3)).toContainText('Terminal')
    const proof=await page.evaluate(()=>{
      const launch=document.querySelector<HTMLElement>('[data-region="inspector-launchers"] button')
      const metadata=document.querySelector<HTMLElement>('[data-region="inspector-launchers"] small')
      const unnamed=[...document.querySelectorAll<HTMLElement>('button:not([disabled])')].filter(element=>element.offsetParent!==null&&!element.getAttribute('aria-label')&&!element.textContent?.trim()&&!element.getAttribute('title')).length
      const shell=document.querySelector<HTMLElement>('[data-region="workspace-shell"]')
      const center=shell?.children[1] as HTMLElement|undefined
      const left=shell?.children[0] as HTMLElement|undefined
      const right=shell?.children[4] as HTMLElement|undefined
      return {launcherFont:launch?parseFloat(getComputedStyle(launch).fontSize):0,metadataFont:metadata?parseFloat(getComputedStyle(metadata).fontSize):0,unnamed,centerWidth:center?.getBoundingClientRect().width??0,leftWidth:left?.getBoundingClientRect().width??0,rightWidth:right?.getBoundingClientRect().width??0}
    })
    expect(proof.launcherFont).toBeGreaterThanOrEqual(13)
    expect(proof.metadataFont).toBeGreaterThanOrEqual(12)
    expect(proof.unnamed).toBe(0)
    expect(proof.centerWidth).toBeGreaterThan(proof.leftWidth)
    expect(proof.centerWidth).toBeGreaterThan(proof.rightWidth)
    await mkdir('artifacts/refinement-2026-08-04',{recursive:true})
    await page.screenshot({path:'artifacts/refinement-2026-08-04/visual-refinement-1280x900.png'})
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(390, 844))
    await page.waitForTimeout(300)
    await navigation.getByRole('button',{name:'작업 영역으로 돌아가기'}).click()
    await page.waitForTimeout(260)
    await page.screenshot({path:'artifacts/refinement-2026-08-04/visual-refinement-390x844.png'})
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 1000))
    await page.waitForTimeout(300)
    await page.getByRole('button',{name:'프로젝트와 작업 열기'}).click()
    await page.getByRole('button',{name:'작업 도구 열기'}).click()
    const search = navigation.getByLabel('검색')
    await search.fill('Running audit')
    await expect(navigation.getByText('Running audit task', { exact: true })).toBeVisible()
    await expect(navigation.getByText('Completed audit task', { exact: true })).toBeHidden()
    await search.fill('')

    const projectToggle = navigation.locator('[data-action="toggle-project"]')
    await projectToggle.click()
    await expect(projectToggle).toHaveAttribute('aria-expanded', 'false')
    await projectToggle.click()
    await expect(projectToggle).toHaveAttribute('aria-expanded', 'true')

    await navigation.locator('[data-action="select-task"][data-task-id="audit-chat"]').click()
    await expect(page.getByText('General chat remains independent.')).toBeVisible()
    await navigation.getByRole('button', { name: '새 일반 채팅' }).click()
    await expect(page.getByRole('heading', { name: '무엇을 도와드릴까요?' })).toBeVisible()
    const composer = page.getByRole('textbox', { name: '작업 요청', exact: true })
    await composer.fill('unsent general draft')
    await page.getByRole('button', { name: '컨텍스트 첨부' }).click()
    const durableImageChooser = page.waitForEvent('filechooser')
    await page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' }).getByRole('menuitem', { name: /이미지/ }).click()
    await (await durableImageChooser).setFiles(resolve('resources/3xhaustdesktop.png'))
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toBeVisible()
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).selection.kind)).toBe('new-general-chat')
    await expect(navigation.locator('[data-action="select-task"][data-task-id="audit-chat"]')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: '무엇을 도와드릴까요?' })).toBeVisible()
    await expect(composer).toHaveValue('unsent general draft')
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toBeVisible()
    await navigation.getByText('새 채팅', { exact: true }).click()
    await expect(page.getByRole('heading', { name: '무엇을 도와드릴까요?' })).toBeVisible()
    await expect(composer).toHaveValue('unsent general draft')
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toBeVisible()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n')
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).selection.kind)).toBe('new-general-chat')

    await navigation.getByRole('button', { name: 'coding-task에 새 작업' }).click()
    await expect(page.getByRole('heading', { name: 'What are we building?' })).toBeVisible()
    await composer.fill('unsent project draft')
    await page.reload()
    await expect(page.getByRole('heading', { name: 'What are we building?' })).toBeVisible()
    await expect(composer).toHaveValue('unsent project draft')
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toHaveCount(0)
    await navigation.getByText('새 세션', { exact: true }).click()
    await expect(page.getByRole('heading', { name: 'What are we building?' })).toBeVisible()
    await expect(composer).toHaveValue('unsent project draft')
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).selection.kind)).toBe('new-project-task')
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n')
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).selection.kind)).toBe('new-project-task')

    await composer.fill('')
    for (const [name, value] of [['Build a feature', 'Build a focused feature: '], ['Fix a bug', 'Fix this failing flow: '], ['Review changes', 'Review the current changes and suggest improvements.']] as const) {
      await page.getByRole('button', { name: new RegExp(name) }).click()
      await expect(composer).toHaveValue(value)
    }
    await composer.fill('')
    const modelButton = page.getByRole('button', { name: '모델 선택' })
    await modelButton.click()
    const modelMenu = page.getByRole('menu', { name: '모델 메뉴' })
    await expect(modelMenu).toBeVisible()
    await modelMenu.getByRole('menuitemradio').first().click()
    await expect(modelMenu).toBeHidden()
    await expect(composer).toBeFocused()

    const reviewMenu = page.getByRole('menu', { name: '검토 모드 메뉴' })
    for (let index = 0; index < 3; index += 1) {
      await page.getByRole('button', { name: '검토 모드' }).click()
      await reviewMenu.getByRole('menuitemradio').nth(index).click()
      await expect(reviewMenu).toBeHidden()
    }
    for (const effort of ['low', 'medium', 'high']) await page.getByLabel('노력 수준').selectOption(effort)
    await expect(page.getByLabel('노력 수준')).toHaveValue('high')

    await page.getByRole('button', { name: '컨텍스트 첨부' }).click()
    await expect(page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' })).toBeHidden()
    await expect(composer).toBeFocused()
    await page.getByRole('button', { name: '검토 모드' }).click()
    await page.mouse.click(800, 80)
    await expect(reviewMenu).toBeHidden()

    await page.getByRole('button', { name: '컨텍스트 첨부' }).click()
    const imageChooser = page.waitForEvent('filechooser')
    await page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' }).getByRole('menuitem', { name: /이미지/ }).click()
    await (await imageChooser).setFiles(resolve('resources/3xhaustdesktop.png'))
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toBeVisible()
    await page.getByRole('button', { name: '3xhaustdesktop.png 제거' }).click()
    await page.getByRole('button', { name: '컨텍스트 첨부' }).click()
    await page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' }).getByRole('menuitem', { name: /브라우저 관찰/ }).click()
    await expect(inspector.getByLabel('브라우저 주소')).toBeVisible()
    await inspector.getByRole('tab', { name: '도구', exact: true }).click()
    await page.getByRole('button', { name: '컨텍스트 첨부' }).click()
    await page.getByRole('menu', { name: '컨텍스트 첨부 메뉴' }).getByRole('menuitem', { name: /파일 또는 선택 영역/ }).click()
    await expect(page.getByLabel('Code editor')).toBeVisible()
    await navigation.getByRole('tab', { name: 'Agent' }).click()
    const clipboardImage = await readFile(resolve('resources/3xhaustdesktop.png'))
    await composer.evaluate((element, bytes) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array(bytes)], 'clipboard.png', { type: 'image/png' }))
      const event = new Event('paste', { bubbles: true })
      Object.defineProperty(event, 'clipboardData', { value: transfer })
      element.dispatchEvent(event)
    }, [...clipboardImage])
    await expect(page.getByRole('img', { name: 'clipboard.png' })).toBeVisible()
    await page.getByRole('button', { name: 'clipboard.png 제거' }).click()

    await navigation.locator('[data-action="select-task"][data-task-id="audit-running"]').click()
    await expect(page.getByRole('button', { name: '작업 중지' })).toBeVisible()
    await expect(page.getByText('작업 중: 다음 단계를 확인하고 있습니다.')).toBeVisible()
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-running')?.queuedPrompts.length)).toBe(1)
    await page.getByRole('button', { name: '작업 중지' }).click()
    await expect.poll(async () => (await page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-running')?.status)) !== 'running' || await page.getByRole('alert').isVisible()).toBe(true)
    if (await page.getByRole('alert').isVisible()) await page.getByRole('button', { name: '오류 닫기' }).click()

    await navigation.locator('[data-action="select-task"][data-task-id="audit-completed"]').click()
    const selected = navigation.locator('[data-action="select-task"][data-task-id="audit-completed"]')
    await page.getByRole('button', { name: 'Completed audit task 고정' }).click()
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-completed')?.pinned)).toBe(true)
    await expect(selected).toHaveAttribute('aria-label', /선택됨/)
    await page.getByRole('button', { name: 'Completed audit task 고정 해제' }).click()
    const activity = page.locator('details').filter({ hasText: '동안 작업' })
    await activity.locator('summary').click()
    await expect(page.getByText('npm test', { exact: true })).toBeVisible()
    await activity.locator('summary').click()
    const changeSummary = page.locator('[data-region="changed-files-summary"]')
    await changeSummary.getByRole('button', { name: '1개 더 보기' }).click()
    await expect(changeSummary.getByText('package.json', { exact: true })).toBeVisible()
    await changeSummary.getByRole('button', { name: '접기' }).click()
    const userMessage = page.getByLabel('사용자 메시지').last()
    await userMessage.getByRole('button', { name: '메시지 복사' }).click()
    await expect(userMessage.getByRole('button', { name: '메시지 복사됨' })).toBeVisible()
    await userMessage.getByRole('button', { name: '메시지 수정' }).click()
    const messageEditor = page.getByRole('textbox', { name: '메시지 수정' })
    await messageEditor.press('Escape')
    await expect(messageEditor).toBeHidden()
    await page.getByLabel('최종 응답').getByRole('button', { name: '응답 복사' }).click()
    await expect(page.getByLabel('최종 응답').getByRole('button', { name: '응답 복사됨' })).toBeVisible()

    page.once('dialog', dialog => void dialog.accept())
    await page.getByRole('button', { name: 'Completed audit task 보관' }).click()
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-completed')?.archived)).toBe(true)
    await page.getByRole('button', { name: '오류 닫기' }).click()

    await navigation.getByRole('button', { name: '설정' }).click()
    await page.getByRole('button', { name: '새로고침' }).click()
    await expect(page.getByText('OAuth', { exact: true })).toHaveCount(0)
    await expect(page.getByText('api_key', { exact: true })).toHaveCount(0)
    await expect(page.getByText(/계정 로그인|API 키 연결/).first()).toBeVisible()
    const apiKey = page.getByRole('button', { name: 'API 키 등록' }).first()
    await apiKey.click()
    await page.getByRole('form', { name: /API 키 설정/ }).getByRole('button', { name: '취소' }).click()
    await page.getByRole('button', { name: '사용량', exact: true }).click()
    for (const label of ['최근 7일', '최근 30일', '전체 기간']) await page.getByRole('tab', { name: label }).click()
    await page.getByRole('button', { name: '보관된 작업' }).click()
    const dialogs: string[] = []
    page.once('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.accept() })
    await page.getByRole('button', { name: '복원' }).first().click()
    await expect.poll(() => dialogs.length).toBe(1)
    await page.getByRole('button', { name: 'Skills, MCP와 메모리' }).click()
    await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '실행 정책' }).click()
    await expect(page.getByRole('heading', { name: '3xhaustPi harness' })).toBeVisible()
    await page.getByRole('button', { name: '권한', exact: true }).click()
    await page.getByLabel('readFiles 권한').selectOption('ask')
    await expect(page.getByLabel('readFiles 권한')).toHaveValue('ask')
    await page.getByRole('button', { name: '브라우저와 Computer Use' }).click()
    await page.getByLabel('network 권한').selectOption('deny')
    await expect(page.getByLabel('network 권한')).toHaveValue('deny')
    await page.getByRole('button', { name: '화면' }).click()
    await page.getByRole('button', { name: '밝게', exact: true }).click()
    await page.getByRole('button', { name: '시스템', exact: true }).click()
    await page.getByRole('button', { name: '어둡게', exact: true }).click()
    await page.getByLabel('인터페이스 글자 크기').selectOption('16')
    await page.getByLabel('편집기 글자 크기').selectOption('18')
    await page.getByLabel('화면 밀도').selectOption('compact')
    await page.getByRole('button', { name: '키보드 단축키' }).click()
    const shortcut = page.getByRole('button', { name: 'New task 단축키 변경' })
    await shortcut.click()
    await shortcut.press('Escape')
    await page.getByRole('button', { name: 'New task 단축키 초기화' }).click()
    await page.getByRole('button', { name: '고급' }).click()
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '설정 닫기' }).click()
    await expect(navigation).toBeVisible()

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(page.locator('[data-region="workspace-shell"]')).toHaveCSS('transition-duration', '0.22s')
    await navigation.getByRole('button', { name: '작업 영역으로 돌아가기' }).click()
    await expect(page.getByRole('button', { name: '프로젝트와 작업 열기' })).toBeFocused()
    await page.getByRole('button', { name: '프로젝트와 작업 열기' }).click()
    await expect(navigation).toBeVisible()

    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(720, 820))
    await page.waitForTimeout(350)
    await navigation.getByRole('button', { name: '작업 영역으로 돌아가기' }).click()
    await expect(page.getByRole('button', { name: '프로젝트와 작업 열기' })).toBeFocused()
    await page.getByRole('button', { name: '프로젝트와 작업 열기' }).click()
    await page.keyboard.press('Escape')
    await expect(navigation).toBeHidden()
    await expect(page.getByRole('button', { name: '프로젝트와 작업 열기' })).toBeFocused()
  } finally {
    await application.close()
  }
})

test('audits IDE, diff, files, side chat, browser, terminal, checkpoints, and pane controls', async () => {
  test.setTimeout(120_000)
  const { application, page } = await launch()
  try {
    const navigation = page.getByRole('navigation', { name: '프로젝트와 작업 탐색' })
    const inspector = page.getByRole('complementary', { name: '작업 도구' })
    await navigation.getByRole('tab', { name: 'Code' }).click()
    await expect(page.getByLabel('Code editor')).toBeVisible()

    await page.getByRole('button', { name: '검색', exact: true }).click()
    await page.getByLabel('Search project').fill('add')
    await expect(page.getByText(/calculator\.js:\d+/).first()).toBeVisible()
    await page.getByText(/calculator\.js:\d+/).first().click()
    await page.getByRole('button', { name: '소스 제어' }).click()
    await expect(page.getByText(/Working tree clean|Folder is not a Git repository|calculator\.js/).first()).toBeVisible()
    await page.getByRole('button', { name: '탐색기' }).click()
    await page.getByLabel('파일 필터').fill('calculator')
    await expect(page.getByRole('button', { name: 'calculator.js', exact: true })).toBeVisible()
    await page.getByLabel('파일 필터').fill('')

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p')
    const quickOpen = page.getByLabel('Quick open')
    await expect(quickOpen).toBeVisible()
    await quickOpen.fill('calculator.test')
    await quickOpen.press('Escape')
    await expect(quickOpen).toBeHidden()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p')
    await page.getByLabel('Quick open').fill('calculator')
    await page.getByLabel('Quick open').press('Enter')
    await expect(page.getByLabel('Quick open')).toBeHidden()

    await page.getByRole('button', { name: '터미널 열기' }).click()
    const bottomTerminal = page.getByText('3xhaustDesktop terminal · commands run in the project root.')
    await expect(bottomTerminal).toBeVisible()
    const bottomCommand = page.getByLabel('터미널 명령')
    await bottomCommand.fill('pwd')
    await bottomCommand.press('Enter')
    await expect(page.getByText(/\[exit 0 ·/)).toBeVisible()
    await bottomCommand.press('ArrowUp')
    await expect(bottomCommand).toHaveValue('pwd')
    await page.getByRole('button', { name: '터미널 출력 지우기' }).click()
    await page.getByRole('button', { name: '터미널 닫기' }).click()
    await expect(bottomTerminal).toBeHidden()

    await page.getByRole('button', { name: 'calculator.js', exact: true }).click()
    const editor = page.locator('.cm-content[contenteditable="true"]')
    await editor.fill('export function add(left, right) {\n  return Number(left) + Number(right)\n}\n')
    await page.locator('.cm-lineNumbers .cm-gutterElement').filter({ hasText: /^2$/ }).click()
    await page.getByRole('button', { name: '저장', exact: true }).click()
    await expect(page.getByText('saved', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Agent에게 묻기' }).click()
    await expect(page.getByLabel('Code side chat')).toBeVisible()
    await page.getByLabel('Side chat request').fill('Explain this line')
    await expect(page.getByRole('button', { name: 'Send side chat' })).toBeEnabled()
    const messagesBeforeSideChat = await page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-completed')?.messages.length ?? 0)
    await page.getByRole('button', { name: 'Send side chat' }).click()
    await expect.poll(async () => (await page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-completed')?.messages.length ?? 0)) > messagesBeforeSideChat || await page.getByRole('alert').isVisible()).toBe(true)
    if (await page.getByRole('alert').isVisible()) await page.getByRole('button', { name: '오류 닫기' }).click()
    await page.getByRole('button', { name: 'Close side chat' }).click()
    await expect(page.getByLabel('Code side chat')).toBeHidden()
    await page.getByRole('button', { name: '줄 작업 닫기' }).click()

    const testFile = page.getByRole('button', { name: 'calculator.test.js', exact: true })
    if (!await testFile.isVisible()) await page.getByRole('button', { name: 'test', exact: true }).click()
    await testFile.click()
    await page.getByRole('button', { name: 'test/calculator.test.js 닫기' }).click()
    await expect(page.getByRole('tab', { name: /calculator\.test\.js/ })).toBeHidden()

    await inspector.getByRole('button', { name: /Files/ }).click()
    await expect(inspector.getByText('현재 작업 파일')).toBeVisible()
    await inspector.getByRole('button', { name: 'Code에서 파일 보기' }).click()
    await inspector.getByRole('tab', { name: '도구', exact: true }).click()
    await inspector.getByRole('button', { name: /Side chat/ }).click()
    await expect(page.getByLabel('Code side chat')).toBeVisible()
    await page.getByRole('button', { name: 'Close side chat' }).click()

    await inspector.getByRole('button', { name: /Browser/ }).click()
    await page.getByLabel('브라우저 주소').fill('https://example.com')
    await page.getByLabel('브라우저 주소').press('Enter')
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.browser.status()).url), { timeout: 30_000 }).toContain('example.com')
    await page.getByRole('button', { name: '새로고침' }).click()
    await expect(inspector.getByRole('button', { name: '첨부' })).toBeEnabled()
    await inspector.getByRole('button', { name: '첨부' }).click()
    await navigation.getByRole('tab', { name: 'Agent' }).click()
    await page.getByRole('button', { name: '이 모델의 컨텍스트 사용량을 확인할 수 없습니다.' }).click()
    await expect(inspector.getByText('이번 실행')).toBeVisible()
    await expect(inspector.getByText('Example Domain')).toBeVisible()
    await navigation.getByRole('tab', { name: 'Code' }).click()

    await inspector.getByRole('tab', { name: '도구', exact: true }).click()
    await inspector.getByRole('button', { name: /Terminal/ }).click()
    const inspectorCommand = inspector.getByLabel('터미널 명령')
    await inspectorCommand.fill('pwd')
    await inspector.getByRole('button', { name: '실행', exact: true }).click()
    await expect(inspector.getByText('종료 코드 0')).toBeVisible()
    await inspector.getByRole('button', { name: '터미널 출력 지우기' }).click()
    await expect(inspector.getByText('실행 중인 명령이 없습니다')).toBeVisible()

    await inspector.getByRole('tab', { name: '도구', exact: true }).click()
    await inspector.getByRole('tab', { name: /체크포인트/ }).click()
    await inspector.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).checkpoints.length)).toBeGreaterThan(0)
    const checkpoint = inspector.locator('button').filter({ hasText: 'Task completed' }).first()
    await checkpoint.click()
    await inspector.getByRole('button', { name: 'Restore files' }).click()
    await expect(page.getByRole('alert')).toHaveCount(0)

    await navigation.getByRole('tab', { name: 'Agent' }).click()
    await navigation.locator('[data-action="select-task"][data-task-id="audit-review"]').click()
    await page.locator('[data-region="changed-files-summary"]').getByRole('button', { name: '검토', exact: true }).click()
    const taskLabel = await navigation.locator('[data-action="select-task"][data-task-id="audit-review"]').getAttribute('aria-label')
    await page.locator('[data-action="select-changed-file"][data-file-id="src/calculator.js"]').click()
    expect(await navigation.locator('[data-action="select-task"][data-task-id="audit-review"]').getAttribute('aria-label')).toBe(taskLabel)
    await expect(page.getByLabel('src/calculator.js 변경 내용')).toContainText('left + right')
    await inspector.getByRole('button', { name: '거절', exact: true }).click()
    await expect.poll(async () => (await page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-review')?.status)) !== 'awaiting-approval' || await page.getByRole('alert').isVisible()).toBe(true)
    if (await page.getByRole('alert').isVisible()) await page.getByRole('button', { name: '오류 닫기' }).click()
    await navigation.locator('[data-action="select-task"][data-task-id="audit-review-apply"]').click()
    await page.locator('[data-region="changed-files-summary"]').getByRole('button', { name: '검토', exact: true }).click()
    await inspector.getByRole('button', { name: '적용', exact: true }).click()
    await expect.poll(async () => (await page.evaluate(async () => (await (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.state.get()).tasks.find(task => task.id === 'audit-review-apply')?.status)) !== 'awaiting-approval' || await page.getByRole('alert').isVisible()).toBe(true)
    if (await page.getByRole('alert').isVisible()) await page.getByRole('button', { name: '오류 닫기' }).click()

    const leftHandle = page.getByRole('separator', { name: '사이드바 너비 조절' })
    const rightHandle = page.getByRole('separator', { name: '패널 너비 조절' })
    await leftHandle.press('ArrowRight')
    await rightHandle.press('ArrowLeft')
    await leftHandle.dblclick()
    await rightHandle.dblclick()
    await expect(leftHandle).toHaveAttribute('aria-valuenow', '252')
    await expect(rightHandle).toHaveAttribute('aria-valuenow', '360')
  } finally {
    await application.close()
  }
})
