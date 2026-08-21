import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runProjectCommand } from './workspace'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('workspace terminal command', () => {
  it('runs an explicit user command in the project root', async () => {
    const root = await mkdtemp(join(tmpdir(), '3xhaustdesktop-terminal-'))
    roots.push(root)

    const result = await runProjectCommand(root, 'pwd')

    expect(result).toMatchObject({ command: 'pwd', exitCode: 0, timedOut: false })
    expect(result.stdout.trim()).toBe(await realpath(root))
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('returns bounded failure output without throwing', async () => {
    const root = await mkdtemp(join(tmpdir(), '3xhaustdesktop-terminal-'))
    roots.push(root)

    const result = await runProjectCommand(root, 'exit 7')

    expect(result.exitCode).toBe(7)
    expect(result.timedOut).toBe(false)
  })
})
