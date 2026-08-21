import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { McpServer } from '../shared/types'
import {
  McpCapabilityAdapter,
  type McpToolDescriptor,
} from './mcp-capability-adapter'

export { McpCapabilityAdapter } from './mcp-capability-adapter'
export { resolveMcpAccess } from '../shared/extension-policy'

const MAX_MCP_STDOUT_BYTES = 2_000_000
const MAX_MCP_CONTEXT_BYTES = 16_000
const MCP_REQUEST_TIMEOUT_MS = 5_000

type JsonRpcResponse = {
  readonly id?: number
  readonly result?: unknown
  readonly error?: { readonly message?: string }
}

export interface McpPromptContext {
  readonly serverId: string
  readonly serverName: string
  readonly capabilityId: string
  readonly label: string
  readonly content: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function minimalEnvironment(): NodeJS.ProcessEnv {
  const names = [
    'HOME',
    'LANG',
    'LC_ALL',
    'PATH',
    'SHELL',
    'SystemRoot',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USERPROFILE',
    'WINDIR',
  ] as const
  return Object.fromEntries(
    names.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]])
  )
}

class McpLineClient {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (cause: Error) => void; timeout: NodeJS.Timeout }
  >()
  private nextId = 1
  private stdout = ''
  private stdoutBytes = 0
  private stderr = ''
  private closed = false

  constructor(server: McpServer) {
    this.child = spawn(server.command, server.args, {
      env: minimalEnvironment(),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk))
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = `${this.stderr}${chunk.toString()}`.slice(-4_096)
    })
    this.child.on('error', (cause) => this.failAll(cause))
    this.child.on('exit', (code, signal) => {
      if (this.closed) return
      const detail = this.stderr.trim()
      this.failAll(new Error(
        detail || `MCP server exited before replying (${signal ?? code ?? 'unknown'}).`
      ))
    })
  }

  async request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    if (this.closed) throw new Error('MCP transport is closed.')
    if (signal.aborted) throw new Error('MCP request was cancelled.')
    const id = this.nextId++
    const response = new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP ${method} request timed out.`))
      }, MCP_REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timeout })
    })
    const abort = () => {
      const pending = this.pending.get(id)
      if (!pending) return
      clearTimeout(pending.timeout)
      this.pending.delete(id)
      pending.reject(new Error('MCP request was cancelled.'))
    }
    signal.addEventListener('abort', abort, { once: true })
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    try {
      return await response
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.failAll(new Error('MCP transport closed.'))
    this.child.kill('SIGTERM')
  }

  private onStdout(chunk: Buffer): void {
    this.stdoutBytes += chunk.byteLength
    if (this.stdoutBytes > MAX_MCP_STDOUT_BYTES) {
      this.failAll(new Error('MCP server exceeded the bounded stdout limit.'))
      this.close()
      return
    }
    this.stdout += chunk.toString()
    const lines = this.stdout.split(/\r?\n/u)
    this.stdout = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      let message: JsonRpcResponse
      try {
        message = JSON.parse(line) as JsonRpcResponse
      } catch {
        continue
      }
      if (!Number.isSafeInteger(message.id)) continue
      const pending = this.pending.get(message.id!)
      if (!pending) continue
      clearTimeout(pending.timeout)
      this.pending.delete(message.id!)
      if (message.error) pending.reject(new Error(message.error.message || 'MCP request failed.'))
      else pending.resolve(message.result)
    }
  }

  private failAll(cause: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout)
      pending.reject(cause)
    }
    this.pending.clear()
  }
}

function parseTools(value: unknown): McpToolDescriptor[] {
  if (!isRecord(value) || !Array.isArray(value.tools)) {
    throw new Error('MCP tools/list response is invalid.')
  }
  return value.tools.map((tool): McpToolDescriptor => {
    if (!isRecord(tool) || typeof tool.name !== 'string' || !isRecord(tool.inputSchema)) {
      throw new Error('MCP tool descriptor is invalid.')
    }
    const annotations = isRecord(tool.annotations) &&
      typeof tool.annotations.readOnlyHint === 'boolean'
      ? { readOnlyHint: tool.annotations.readOnlyHint }
      : undefined
    return {
      name: tool.name,
      ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema,
      ...(annotations ? { annotations } : {}),
    }
  })
}

function queryInput(schema: Readonly<Record<string, unknown>>, prompt: string): unknown | undefined {
  if (schema.type !== 'object' || !isRecord(schema.properties)) return undefined
  const entries = Object.entries(schema.properties)
  const required = Array.isArray(schema.required)
    ? schema.required.filter((value): value is string => typeof value === 'string')
    : []
  if (entries.length === 0 && required.length === 0) return {}
  if (entries.length !== 1 || required.length > 1) return undefined
  const [name, child] = entries[0]!
  if (!isRecord(child) || child.type !== 'string') return undefined
  if (required.length === 1 && required[0] !== name) return undefined
  const maxLength = typeof child.maxLength === 'number'
    ? Math.max(1, Math.min(MAX_MCP_CONTEXT_BYTES, Math.floor(child.maxLength)))
    : 4_096
  return { [name]: prompt.slice(0, maxLength) }
}

function contextText(value: unknown): string {
  if (isRecord(value) && Array.isArray(value.content)) {
    const text = value.content
      .flatMap((item) =>
        isRecord(item) && item.type === 'text' && typeof item.text === 'string'
          ? [item.text]
          : []
      )
      .join('\n')
      .trim()
    if (text) return text.slice(0, MAX_MCP_CONTEXT_BYTES)
  }
  return JSON.stringify(value).slice(0, MAX_MCP_CONTEXT_BYTES)
}

export async function collectMcpPromptContext(
  server: McpServer,
  prompt: string,
  signal: AbortSignal
): Promise<McpPromptContext | null> {
  const client = new McpLineClient(server)
  try {
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: '3xhaustDesktop', version: '0.1.0' },
    }, signal)
    client.notify('notifications/initialized', {})
    const tools = parseTools(await client.request('tools/list', {}, signal))
    const callable = tools.find((tool) =>
      tool.annotations?.readOnlyHint === true && queryInput(tool.inputSchema, prompt) !== undefined
    )
    if (!callable) return null

    const adapter = new McpCapabilityAdapter({
      dispatch: async (_serverId, toolName, input, dispatchSignal) =>
        client.request('tools/call', { name: toolName, arguments: input }, dispatchSignal),
    })
    const manifests = await adapter.discover(
      { id: server.id, command: server.command, args: server.args },
      async () => tools
    )
    const index = tools.indexOf(callable)
    const manifest = manifests[index]
    const input = queryInput(callable.inputSchema, prompt)
    if (!manifest || input === undefined) return null
    const result = await adapter.invoke(manifest.capabilityId, input, signal)
    return {
      serverId: server.id,
      serverName: server.name,
      capabilityId: manifest.capabilityId,
      label: manifest.label,
      content: contextText(result),
    }
  } finally {
    client.close()
  }
}

export function testMcpServer(server: McpServer): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    const child = spawn(server.command, server.args, {
      env: minimalEnvironment(),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (ok: boolean, detail: string) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      child.kill('SIGTERM')
      resolve({ ok, detail })
    }
    const timeout = setTimeout(
      () => finish(false, stderr.trim() || 'MCP 서버가 initialize 요청에 응답하지 않았습니다.'),
      5000
    )

    child.on('error', (error) => finish(false, error.message))
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      const lines = stdout.split(/\r?\n/)
      stdout = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim().startsWith('{')) continue
        try {
          const message = JSON.parse(line) as {
            id?: number
            result?: { serverInfo?: { name?: string; version?: string } }
            error?: { message?: string }
          }
          if (message.id !== 1) continue
          if (message.error) finish(false, message.error.message ?? 'MCP initialize 실패')
          else {
            const info = message.result?.serverInfo
            finish(true, [info?.name ?? server.name, info?.version].filter(Boolean).join(' '))
          }
        } catch (error) {
          stderr += `Invalid MCP response: ${error instanceof Error ? error.message : String(error)}\n`
        }
      }
    })

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: '3xhaustDesktop', version: '0.1.0' }
        }
      })}\n`
    )
  })
}
