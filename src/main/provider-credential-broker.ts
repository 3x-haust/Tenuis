import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { z } from 'zod'

const execFileAsync = promisify(execFile)
const ApiKeyCredentialSchema = z.object({
  type: z.literal('api_key'),
  key: z.string().optional(),
  env: z.record(z.string(), z.string()).optional()
}).strict()
const OAuthCredentialSchema = z.object({
  type: z.literal('oauth'),
  access: z.string().min(1),
  refresh: z.string().min(1),
  expires: z.number().finite()
}).passthrough()
const ProviderCredentialSchema = z.union([ApiKeyCredentialSchema, OAuthCredentialSchema])

export interface ProviderCredentialBrokerOptions {
  nodePath?: string
  brokerPath?: string
  timeoutMs?: number
}

function defaultBrokerPath(): string {
  return createRequire(import.meta.url).resolve('3xhaustpi/credential-broker')
}

export class ProviderCredentialBroker {
  private readonly nodePath: string
  private readonly brokerPath: string
  private readonly timeoutMs: number
  private readonly reads = new Map<string, Promise<string | undefined>>()

  constructor(options: ProviderCredentialBrokerOptions = {}) {
    this.nodePath = options.nodePath ?? process.env.X3HAUSTDESKTOP_3XHAUSTPI_NODE ?? process.env.npm_node_execpath ?? 'node'
    this.brokerPath = options.brokerPath ?? defaultBrokerPath()
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  async read(providerId: string): Promise<string | undefined> {
    if (!/^[A-Za-z0-9._-]{1,128}$/u.test(providerId)) throw new Error('Provider ID is invalid.')
    const existing = this.reads.get(providerId)
    if (existing) return existing
    const pending = this.readUncached(providerId)
    this.reads.set(providerId, pending)
    const credential = await pending
    if (!credential) this.reads.delete(providerId)
    return credential
  }

  private async readUncached(providerId: string): Promise<string | undefined> {
    try {
      const result = await execFileAsync(this.nodePath, [this.brokerPath, providerId], {
        encoding: 'utf8',
        env: process.env,
        maxBuffer: 32_768,
        timeout: this.timeoutMs,
        windowsHide: true
      })
      const credential = ProviderCredentialSchema.parse(JSON.parse(result.stdout))
      return JSON.stringify(credential)
    } catch {
      return undefined
    }
  }
}
