import { _electron as electron, expect, test } from '@playwright/test'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ThreeXhaustDesktopApi } from '../src/shared/types'

const evidence = 'artifacts/full-rebuild-2026-08-03'

test('renders the full-height three-region workbench and task-local tools at fixed viewports', async () => {
  test.setTimeout(120_000)
  const profile = await mkdtemp(join(tmpdir(), '3xhaustdesktop-full-rebuild-'))
  const projectPath = join(profile, 'coding-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), projectPath, { recursive: true })
  await mkdir(evidence, { recursive: true })
  const application = await electron.launch({ args: ['out/main/index.js', `--user-data-dir=${profile}`, `--project=${projectPath}`], cwd: process.cwd(), env: { ...process.env, X3HAUSTDESKTOP_E2E_STATE_WRITE: '1' } })
  try {
    const page = await application.firstWindow()
    const viewport = async (width: number, height: number) => {
      await application.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height), { width, height })
      await expect.poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual({ width, height })
    }
    const expectNoPageOverflow = async () => expect.poll(() => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))).toEqual(await page.evaluate(() => ({ scroll: document.documentElement.clientWidth, client: document.documentElement.clientWidth })))
    await viewport(1280, 900)
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status())).toBe('ready')
    await page.evaluate(async () => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const state = await api.state.get(); const project = state.projects[0]; if (!project) throw new Error('project missing')
      const now = Date.now()
      const implementation = `export function add(left, right) {\n  const first = Number(left)\n  const second = Number(right)\n\n  if (!Number.isFinite(first) || !Number.isFinite(second)) {\n    throw new TypeError('add expects finite numbers')\n  }\n\n  return first + second\n}\n\nexport function sum(values) {\n  return values.reduce((total, value) => add(total, value), 0)\n}\n`
      const current = await api.workspace.read(project.id, 'src/calculator.js')
      await api.workspace.saveEditorBuffer(project.id, 'src/calculator.js', implementation, current)
      const implementationDiff = `--- a/src/calculator.js\n+++ b/src/calculator.js\n@@ -1,3 +1,14 @@\n export function add(left, right) {\n-  return left + right\n+  const first = Number(left)\n+  const second = Number(right)\n+  if (!Number.isFinite(first) || !Number.isFinite(second)) {\n+    throw new TypeError('add expects finite numbers')\n+  }\n+  return first + second\n }\n+\n+export function sum(values) {\n+  return values.reduce((total, value) => add(total, value), 0)\n+}`
      const testDiff = `--- a/test/calculator.test.js\n+++ b/test/calculator.test.js\n@@ -1,4 +1,15 @@\n import { add } from '../src/calculator.js'\n+import { sum } from '../src/calculator.js'\n \n test('adds numbers', () => {\n-  expect(add(2, 3)).toBe(5)\n+  expect(add('2', 3)).toBe(5)\n+})\n+\n+test('rejects invalid operands', () => {\n+  const invalid = () => add('two', 3)\n+  expect(invalid).toThrow()\n+})\n+\n+test('sums a list', () => {\n+  expect(sum([1, 2, 3, 4])).toBe(10)\n })`
      await api.state.save({ ...state, selection:{kind:'project-task',projectId:project.id,taskId:'task-active'}, settings: { ...state.settings, theme: 'dark' }, tasks: [
        { id: 'task-previous', projectId: project.id, title: 'Previous object-bound task', prompt: 'Previous', status: 'completed', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 30, outputTokens: 12, messages: [{ id: 'p1', role: 'user', content: 'Previous task message', createdAt: new Date(now - 80_000).toISOString() }], queuedPrompts: [], events: [], changedFiles: [], createdAt: new Date(now - 80_000).toISOString(), updatedAt: new Date(now - 70_000).toISOString(), approvalMode: 'show' },
        { id: 'task-active', projectId: project.id, title: '현재 턴 검토와 터미널 연결', prompt: '현재 턴만 검토하십시오.', status: 'completed', modelId: 'auto', pinnedRoute: false, spentUsd: 0, inputTokens: 1842, outputTokens: 318, messages: [{ id: 'm1', role: 'user', content: '터미널과 변경 사항이 현재 작업을 벗어나지 않게 정리하고, 변경한 파일만 확인할 수 있게 해주세요.', createdAt: new Date(now - 48_000).toISOString() }, { id: 'm2', role: 'assistant', content: '현재 작업과 턴을 먼저 고정했습니다. Agent와 Code를 바꾸거나 도구를 열어도 같은 작업의 초안과 파일 선택을 유지합니다.', createdAt: new Date(now - 20_000).toISOString() }], queuedPrompts: [], events: [{ id: 'e1', type: 'file', title: '읽는 중: src/calculator.js', detail: 'src/calculator.js', createdAt: new Date(now - 38_000).toISOString() }, { id: 'e2', type: 'validation', title: '집중 검사', detail: '통과', createdAt: new Date(now - 3_000).toISOString() }], changedFiles: ['src/calculator.js', 'test/calculator.test.js'], pendingDiff: `${implementationDiff}\n${testDiff}`, createdAt: new Date(now - 48_000).toISOString(), updatedAt: new Date(now).toISOString(), approvalMode: 'show' }
      ], checkpoints: [] })
    })

    const left = page.getByRole('navigation', { name: '프로젝트와 작업 탐색' })
    const right = page.getByRole('complementary', { name: '작업 도구' })
    await expect(page.locator('[data-action="select-task"][data-task-id="task-previous"]')).toBeVisible()
    expect((await left.boundingBox())?.height).toBeGreaterThan(800)
    expect((await right.boundingBox())?.height).toBeGreaterThan(800)
    const sidebarTree=page.locator('[data-region="sidebar-tree"]')
    await expect.poll(()=>sidebarTree.evaluate(node=>({scrollWidth:node.scrollWidth,clientWidth:node.clientWidth}))).toEqual(await sidebarTree.evaluate(node=>({scrollWidth:node.clientWidth,clientWidth:node.clientWidth})))
    await page.screenshot({ path: `${evidence}/agent-desktop-1280x900.png` })
    const controlInventory=await page.locator('button,input,select,textarea,[role="button"],[role="tab"],[role="separator"]').evaluateAll(controls=>controls.map(control=>({tag:control.tagName.toLowerCase(),name:(control.getAttribute('aria-label')||control.getAttribute('title')||control.textContent||'').trim(),action:(control as HTMLElement).dataset.action,controlId:(control as HTMLElement).dataset.controlId,disabled:(control as HTMLButtonElement).disabled||control.getAttribute('aria-disabled')==='true'})))
    expect(controlInventory.length).toBeGreaterThan(20)
    expect(controlInventory.filter(control=>!control.name||!control.action||!control.controlId)).toEqual([])
    expect(await page.locator('button:visible').evaluateAll(buttons=>buttons.filter(button=>!button.textContent?.trim()&&button.getAttribute('aria-label')&&!button.getAttribute('title')).length)).toBe(0)
    await writeFile(`${evidence}/control-inventory.json`,JSON.stringify(controlInventory,null,2),'utf8')
    await expectNoPageOverflow()
    await page.getByRole('button', { name: '작업 영역으로 돌아가기' }).last().click(); await page.getByRole('button', { name: '작업 영역으로 돌아가기' }).first().click(); const shellIdentity=page.getByText('3xhaustDesktop · coding-task · 현재 턴 검토와 터미널 연결',{exact:true}); await expect(shellIdentity).toBeVisible(); await expect(shellIdentity).toHaveCount(1); await expect(page.getByText('터미널과 변경 사항이 현재 작업을 벗어나지 않게 정리하고, 변경한 파일만 확인할 수 있게 해주세요.')).toBeVisible(); await page.screenshot({ path: `${evidence}/sidebars-collapsed.png` }); await page.screenshot({ path: `${evidence}/agent-collapsed-identity.png` })
    await page.getByRole('button', { name: '프로젝트와 작업 열기' }).click(); await page.getByRole('button', { name: '작업 도구 열기' }).click(); await page.waitForTimeout(240)

    const leftHandle = page.getByRole('separator', { name: '사이드바 너비 조절' })
    const rightHandle = page.getByRole('separator', { name: '패널 너비 조절' })
    const leftBefore = Number(await leftHandle.getAttribute('aria-valuenow')); await leftHandle.press('ArrowRight'); await expect.poll(async()=>Number(await leftHandle.getAttribute('aria-valuenow'))).toBeGreaterThan(leftBefore)
    const rightBefore = Number(await rightHandle.getAttribute('aria-valuenow')); await rightHandle.press('ArrowLeft'); await expect.poll(async()=>Number(await rightHandle.getAttribute('aria-valuenow'))).toBeGreaterThan(rightBefore)
    for(let index=0;index<40;index+=1){await leftHandle.press('ArrowRight');await rightHandle.press('ArrowLeft')}
    expect(Number(await leftHandle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(420)
    expect(Number(await rightHandle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(520)
    await page.waitForTimeout(240);const resizedLeft=(await left.boundingBox())!.width;const resizedRight=(await right.boundingBox())!.width
    expect(1280-resizedLeft-resizedRight).toBeGreaterThanOrEqual(600)
    expect(1280-resizedLeft-resizedRight).toBeGreaterThan(resizedLeft)
    expect(1280-resizedLeft-resizedRight).toBeGreaterThan(resizedRight)
    await page.screenshot({ path: `${evidence}/sidebars-resized-1280x900.png` })
    await leftHandle.dblclick(); await rightHandle.dblclick()
    await expect.poll(async()=>Number(await leftHandle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(252)
    await expect.poll(async()=>Number(await rightHandle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(360)
    const resetLeft=(await left.boundingBox())!.width; const resetRight=(await right.boundingBox())!.width
    expect(1280-resetLeft-resetRight).toBeGreaterThanOrEqual(720)

    await expect(right.getByText('Files',{exact:true})).toBeVisible()
    await expect(right.getByText('Side chat',{exact:true})).toBeVisible()
    await page.locator('[data-region="changed-files-summary"]').getByRole('button',{name:'검토',exact:true}).click()
    await expect.poll(async()=>Math.round((await right.boundingBox())?.width??0)).toBeGreaterThanOrEqual(420)
    expect(Math.round((await right.boundingBox())?.width??0)).toBeLessThanOrEqual(428)
    const changesSignature=page.getByRole('heading',{name:'현재 턴의 변경 사항'})
    await expect(changesSignature).toHaveCSS('font-size','22px')
    await expect(changesSignature).toHaveCSS('font-weight','800')
    await expect(changesSignature).toHaveCSS('letter-spacing','-1.21px')
    const taskBeforeFileSelection = await page.locator('[data-action="select-task"][data-task-id="task-active"]').getAttribute('aria-label')
    await page.locator('[data-action="select-changed-file"][data-file-id="test/calculator.test.js"]').click()
    expect(await page.locator('[data-action="select-task"][data-task-id="task-active"]').getAttribute('aria-label')).toBe(taskBeforeFileSelection)
    const diff = page.getByLabel('test/calculator.test.js 변경 내용')
    await expect(diff).toContainText('--- a/test/calculator.test.js')
    await expect(diff).not.toContainText('--- a/src/calculator.js')
    await expect(diff).toHaveCSS('overflow-x', 'scroll')
    await expectNoPageOverflow()
    await page.screenshot({ path: `${evidence}/changes-desktop-1280x900.png` })
    await page.getByRole('button', { name: 'Code로 돌아가기' }).click()
    await expect(page.getByLabel('Code editor')).toBeVisible()
    await page.screenshot({ path: `${evidence}/code-desktop-1280x900.png` })

    await expectNoPageOverflow()
    await page.getByRole('button', { name: '작업 도구 열기' }).click()
    await right.getByRole('tab', { name: '도구', exact: true }).click()
    await right.getByRole('button', { name: /Terminal/ }).click()
    await page.getByLabel('터미널 명령').fill('pwd')
    await page.getByRole('button', { name: '실행', exact: true }).click()
    await expect(page.getByText('종료 코드 0')).toBeVisible()
    await page.screenshot({ path: `${evidence}/terminal-desktop-1280x900.png` })
    await expectNoPageOverflow()

    await page.getByRole('tab', { name: 'Agent' }).click()
    await page.getByLabel('이미지 선택').setInputFiles(resolve('resources/3xhaustdesktop.png'))
    await expect(page.getByRole('img', { name: '3xhaustdesktop.png' })).toBeVisible()
    await page.screenshot({ path: `${evidence}/composer-image.png` })
    await page.getByRole('button', { name: '3xhaustdesktop.png 제거' }).click()

    await page.getByRole('button', { name: '설정' }).click()
    await expect(page.getByRole('heading', { name: '연결', exact: true })).toBeVisible(); await page.waitForTimeout(240)
    const apiKeyButton=page.getByRole('button',{name:'API 키 등록'}).first();await expect(apiKeyButton).toBeVisible();await apiKeyButton.click()
    const apiKeyForm=page.getByRole('form',{name:/API 키 설정/});await expect(apiKeyForm).toBeVisible();const apiKeyInput=apiKeyForm.getByPlaceholder('API 키 입력');await expect(apiKeyInput).toHaveAttribute('type','password');await expect(apiKeyForm.getByRole('button',{name:'안전하게 저장'})).toBeDisabled();await apiKeyInput.fill('not-saved-test-value');await expect(apiKeyForm.getByRole('button',{name:'안전하게 저장'})).toBeEnabled();await page.screenshot({path:`${evidence}/settings-api-key-form.png`});await apiKeyForm.getByRole('button',{name:'취소'}).click();await expect(apiKeyForm).toBeHidden()
    await page.screenshot({ path: `${evidence}/settings-connections.png` })
    await page.getByRole('button', { name: '사용량', exact: true }).click(); await expect(page.getByText(/cache hit|token reuse|tool success|latency|benchmark/i)).toHaveCount(0)
    const usageDays=page.locator('[data-action="inspect-usage-day"]');await expect(usageDays).toHaveCount(30)
    const expectedUsageRange=await page.evaluate(()=>{const key=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;const end=new Date();const start=new Date(end);start.setDate(start.getDate()-29);return{start:key(start),end:key(end)}})
    await expect(usageDays.first()).toHaveAttribute('data-date',expectedUsageRange.start);await expect(usageDays.last()).toHaveAttribute('data-date',expectedUsageRange.end)
    await page.screenshot({ path: `${evidence}/settings-usage.png` })
    await page.getByRole('button', { name: '보관된 작업' }).click(); await page.screenshot({ path: `${evidence}/settings-archived.png` })
    await page.getByRole('button', { name: 'Skills, MCP와 메모리' }).click(); await page.screenshot({ path: `${evidence}/settings-extensions.png` })
    await page.getByRole('button', { name: '화면' }).click(); await page.getByRole('button', { name: '밝게', exact: true }).click(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'light'); await page.screenshot({ path: `${evidence}/light-theme.png` }); await page.getByRole('button', { name: '어둡게', exact: true }).click(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByRole('button', { name: '설정 닫기' }).click()

    await viewport(390, 844)
    await page.getByRole('tab', { name: 'Agent' }).click()
    await page.getByRole('button', { name: '작업 영역으로 돌아가기' }).first().click()
    await expect(page.getByLabel('작업 요청 작성기')).toBeVisible()
    await page.emulateMedia({reducedMotion:'reduce'})
    const temporalMotion=await page.locator('body *').evaluateAll(nodes=>nodes.filter(node=>{const style=getComputedStyle(node);return style.animationName!=='none'&&style.animationDuration!=='0s'}).length)
    expect(temporalMotion).toBe(0)
    const unnamedControls=await page.locator('button:visible').evaluateAll(buttons=>buttons.filter(button=>!((button.getAttribute('aria-label')||button.textContent||button.getAttribute('title')||'').trim())).length)
    expect(unnamedControls).toBe(0)
    await page.screenshot({ path: `${evidence}/agent-narrow-390x844.png` })
    await expect(left).toBeHidden(); const drawerInvoker=page.getByRole('button',{name:'프로젝트와 작업 열기'}); await drawerInvoker.click(); await expect(left).toBeVisible(); await expect(page.getByRole('button',{name:'작업 영역으로 돌아가기'}).first()).toBeVisible(); await expect.poll(()=>sidebarTree.evaluate(node=>({scrollWidth:node.scrollWidth,clientWidth:node.clientWidth}))).toEqual(await sidebarTree.evaluate(node=>({scrollWidth:node.clientWidth,clientWidth:node.clientWidth}))); await page.screenshot({ path: `${evidence}/sidebar-narrow-open.png` }); await page.screenshot({ path: `${evidence}/narrow-drawer-return.png` }); await page.keyboard.press('Escape'); await expect(left).toBeHidden(); await expect(drawerInvoker).toBeFocused(); await expectNoPageOverflow()
  } finally { await application.close(); await rm(profile, { recursive: true, force: true }) }
})
