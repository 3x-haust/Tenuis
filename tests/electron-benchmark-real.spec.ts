import { _electron as electron, expect, test } from '@playwright/test'
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ThreeXhaustDesktopApi } from '../src/shared/types'

test.skip(process.env.X3HAUSTDESKTOP_REAL_BENCHMARK_UI !== '1', 'requires a completed real benchmark artifact')

test('loads the latest actual paired-model benchmark without a performance surface', async () => {
  const profile = await mkdtemp(join(tmpdir(), '3xhaustdesktop-electron-benchmark-'))
  const project = join(profile, 'project')
  await cp(resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task'), project, { recursive: true })
  const realSource = resolve('../3xhaustpi/artifacts/real-llm')
  const accepted = (await readdir(realSource))
    .filter((name) => /^paired-\d+\.json$/u.test(name))
    .sort((left, right) => Number(right.slice(7, -5)) - Number(left.slice(7, -5)))
  const acceptedName = (await Promise.all(accepted.map(async (name) => ({
    name,
    accepted: (JSON.parse(await readFile(join(realSource, name), 'utf8')) as { accepted?: boolean }).accepted === true
  })))).find(({ accepted: isAccepted }) => isAccepted)?.name
  if (!acceptedName) throw new Error('No accepted actual real-model benchmark artifact is available')
  await mkdir(join(project, 'artifacts', 'real-llm'), { recursive: true })
  await cp(join(realSource, acceptedName), join(project, 'artifacts', 'real-llm', acceptedName))
  await cp(resolve('artifacts/executor-comparison.json'), join(project, 'artifacts', 'executor-comparison.json'))
  const application = await electron.launch({
    args: ['out/main/index.js', `--user-data-dir=${profile}`, `--project=${project}`],
    cwd: process.cwd()
  })

  try {
    const page = await application.firstWindow()
    await expect(page).toHaveTitle('3xhaustDesktop')
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop.runtime.status())).toBe('ready')
    await expect(page.getByRole('button', { name: 'Performance' })).toHaveCount(0)

    const evidence = await page.evaluate(async () => {
      const api = (globalThis as unknown as { threeXhaustDesktop: ThreeXhaustDesktopApi }).threeXhaustDesktop
      const project = (await api.state.get()).projects[0]
      if (!project) throw new Error('project missing')
      const [real, executors] = await Promise.all([
        api.benchmarks.latest(project.id),
        api.benchmarks.executors(project.id)
      ])
      return { real, executors }
    })
    expect(evidence.real).not.toBeNull()
    expect(evidence.real).toMatchObject({
      provider: 'openai-codex',
      accepted: true,
      corpus: { caseCount: 5 },
      semanticOnly: {
        modelOutputValidityRate: 1,
        capabilitySuccessRate: 1
      }
    })
    expect(evidence.real!.model).toBeTruthy()
    expect(evidence.real!.pairedSuccesses).toBeGreaterThanOrEqual(20)
    expect(evidence.real!.semanticOnly.providerReportedWarmCacheHitRequestRate).toBeGreaterThanOrEqual(0.98)
    expect(evidence.real!.semanticOnly.providerReportedWarmCachedTokenRatio).toBeGreaterThanOrEqual(0.98)
    expect(evidence.executors).not.toBeNull()
    expect(evidence.executors).toMatchObject({
      measurementStatus: 'complete',
      integrity: { sameFixtures: true, sameSampleCount: true, outputMismatches: 0 }
    })
    expect(evidence.executors?.executors.some(executor => executor.id === 'python-4')).toBe(true)
    expect(evidence.executors?.executors.every(executor => executor.toolCalls.successRate === 1)).toBe(true)
  } finally {
    await application.close()
    await rm(profile, { recursive: true, force: true })
  }
})
