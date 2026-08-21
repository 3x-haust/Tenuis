import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderCredentialBroker } from './provider-credential-broker'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })
  ))
})

describe('ProviderCredentialBroker', () => {
  it('validates and returns a host-only OAuth credential envelope', async () => {
    const directory = await mkdtemp(join(tmpdir(), '3xhaustdesktop-credential-broker-'))
    temporaryDirectories.push(directory)
    const brokerPath = join(directory, 'broker.mjs')
    await writeFile(
      brokerPath,
      `process.stdout.write(JSON.stringify({type:'oauth',access:'fixture-access',refresh:'fixture-refresh',expires:${Date.now() + 60_000}}))\n`,
      'utf8'
    )
    const broker = new ProviderCredentialBroker({
      nodePath: process.execPath,
      brokerPath,
      timeoutMs: 2_000
    })

    expect(JSON.parse((await broker.read('openai-codex')) ?? '')).toMatchObject({
      type: 'oauth',
      access: 'fixture-access',
      refresh: 'fixture-refresh'
    })
  })

  it('fails closed for malformed provider IDs and invalid broker output', async () => {
    const directory = await mkdtemp(join(tmpdir(), '3xhaustdesktop-credential-broker-'))
    temporaryDirectories.push(directory)
    const brokerPath = join(directory, 'broker.mjs')
    await writeFile(brokerPath, "process.stdout.write('{}')\n", 'utf8')
    const broker = new ProviderCredentialBroker({
      nodePath: process.execPath,
      brokerPath,
      timeoutMs: 2_000
    })

    await expect(broker.read('../openai')).rejects.toThrow('Provider ID is invalid')
    await expect(broker.read('openai-codex')).resolves.toBeUndefined()
  })

  it('coalesces concurrent reads and reuses a successful credential for the app lifetime', async () => {
    const directory = await mkdtemp(join(tmpdir(), '3xhaustdesktop-credential-broker-'))
    temporaryDirectories.push(directory)
    const brokerPath = join(directory, 'broker.mjs')
    const invocationPath = join(directory, 'invocations.txt')
    await writeFile(
      brokerPath,
      `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(invocationPath)}, 'x')\nawait new Promise(resolve => setTimeout(resolve, 50))\nprocess.stdout.write(JSON.stringify({type:'oauth',access:'fixture-access',refresh:'fixture-refresh',expires:${Date.now() + 60_000}}))\n`,
      'utf8'
    )
    const broker = new ProviderCredentialBroker({
      nodePath: process.execPath,
      brokerPath,
      timeoutMs: 2_000
    })

    const [first, second] = await Promise.all([
      broker.read('openai-codex'),
      broker.read('openai-codex')
    ])
    const third = await broker.read('openai-codex')

    expect(first).toBe(second)
    expect(second).toBe(third)
    expect(await import('node:fs/promises').then(({ readFile }) => readFile(invocationPath, 'utf8'))).toBe('x')
  })
})
