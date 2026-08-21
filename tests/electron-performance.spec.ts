import { _electron as electron, expect, test } from '@playwright/test'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ThreeXhaustDesktopApi } from '../src/shared/types'

test('records settled Electron CPU and memory without renderer polling', async () => {
  const profile = await mkdtemp(join(tmpdir(), '3xhaustdesktop-electron-perf-'))
  await mkdir('artifacts', { recursive: true })
  const startedAt = performance.now()
  const application = await electron.launch({
    args: ['out/main/index.js', `--user-data-dir=${profile}`],
    cwd: process.cwd()
  })
  try {
    const page = await application.firstWindow()
    await expect(page).toHaveTitle('3xhaustDesktop')
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status())).toBe('ready')
    const readyMs = performance.now() - startedAt
    await page.waitForTimeout(3_000)
    const samples: Array<{
      cpuPercent: number
      workingSetMb: number
      processes: Array<{ type: string; cpuPercent: number; workingSetMb: number }>
    }> = []
    for (let index = 0; index < 10; index += 1) {
      const sample = await application.evaluate(({ app }) => {
        const metrics = app.getAppMetrics()
        return {
          cpuPercent: metrics.reduce((sum, item) => sum + item.cpu.percentCPUUsage, 0),
          workingSetMb: metrics.reduce((sum, item) => sum + item.memory.workingSetSize, 0) / 1024,
          processes: metrics.map((item) => ({
            type: item.type,
            cpuPercent: item.cpu.percentCPUUsage,
            workingSetMb: item.memory.workingSetSize / 1024
          }))
        }
      })
      samples.push(sample)
      await page.waitForTimeout(500)
    }
    const summary = {
      capturedAt: new Date().toISOString(),
      platform: process.platform,
      architecture: process.arch,
      readyMs,
      sampleCount: samples.length,
      idleCpuMeanPercent: samples.reduce((sum, sample) => sum + sample.cpuPercent, 0) / samples.length,
      idleCpuMaxPercent: Math.max(...samples.map((sample) => sample.cpuPercent)),
      workingSetMeanMb: samples.reduce((sum, sample) => sum + sample.workingSetMb, 0) / samples.length,
      workingSetMaxMb: Math.max(...samples.map((sample) => sample.workingSetMb)),
      rendererWorkingSetMeanMb: samples.reduce((sum, sample) =>
        sum + sample.processes.filter((process) => process.type === 'Tab').reduce((total, process) => total + process.workingSetMb, 0), 0
      ) / samples.length,
      samples
    }
    await writeFile('artifacts/electron-performance.json', `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
    await page.screenshot({ path: 'artifacts/g023-idle-performance.png' })
    expect(summary.idleCpuMeanPercent).toBeLessThan(5)
    expect(summary.workingSetMaxMb).toBeLessThan(700)
  } finally {
    await application.close()
    await rm(profile, { recursive: true, force: true })
  }
})

test('keeps the loaded IDE workspace settled and bounded', async () => {
  const profile = await mkdtemp(join(tmpdir(), '3xhaustdesktop-electron-ide-perf-'))
  const project = join(profile, 'coding-task')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  await mkdir('artifacts/live-qa', { recursive: true })
  const application = await electron.launch({
    args: ['out/main/index.js', `--user-data-dir=${profile}`, `--project=${project}`],
    cwd: process.cwd()
  })
  try {
    const page = await application.firstWindow()
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status())).toBe('ready')
    await page.getByRole('tab', { name: 'Code' }).click()
    await expect(page.getByLabel('Code editor')).toBeVisible()
    await page.waitForTimeout(2_000)

    const samples: Array<{ cpuPercent: number; workingSetMb: number; rendererWorkingSetMb: number }> = []
    for (let index = 0; index < 10; index += 1) {
      samples.push(await application.evaluate(({ app }) => {
        const metrics = app.getAppMetrics()
        return {
          cpuPercent: metrics.reduce((sum, item) => sum + item.cpu.percentCPUUsage, 0),
          workingSetMb: metrics.reduce((sum, item) => sum + item.memory.workingSetSize, 0) / 1024,
          rendererWorkingSetMb: metrics.filter((item) => item.type === 'Tab').reduce((sum, item) => sum + item.memory.workingSetSize, 0) / 1024
        }
      }))
      await page.waitForTimeout(500)
    }
    const summary = {
      capturedAt: new Date().toISOString(),
      sampleCount: samples.length,
      idleCpuMeanPercent: samples.reduce((sum, sample) => sum + sample.cpuPercent, 0) / samples.length,
      idleCpuMaxPercent: Math.max(...samples.map((sample) => sample.cpuPercent)),
      workingSetMeanMb: samples.reduce((sum, sample) => sum + sample.workingSetMb, 0) / samples.length,
      workingSetMaxMb: Math.max(...samples.map((sample) => sample.workingSetMb)),
      rendererWorkingSetMeanMb: samples.reduce((sum, sample) => sum + sample.rendererWorkingSetMb, 0) / samples.length,
      samples
    }
    await writeFile('artifacts/ide-performance.json', `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
    await page.screenshot({ path: 'artifacts/live-qa/ide-performance.png' })
    expect(summary.idleCpuMeanPercent).toBeLessThan(5)
    expect(summary.workingSetMaxMb).toBeLessThan(700)
    expect(summary.rendererWorkingSetMeanMb).toBeLessThan(250)
  } finally {
    await application.close()
    await rm(profile, { recursive: true, force: true })
  }
})
