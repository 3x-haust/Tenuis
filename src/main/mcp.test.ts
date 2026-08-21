import { describe, expect, it } from 'vitest'
import { collectMcpPromptContext, testMcpServer } from './mcp'
import * as mcpModule from './mcp'

describe('MCP connection test', () => {
  it('completes a real initialize handshake over stdio', async () => {
    const result = await testMcpServer({
      id: 'echo',
      name: 'Echo tools',
      command: process.execPath,
      args: [
        '-e',
        "process.stdin.once('data',()=>console.log(JSON.stringify({jsonrpc:'2.0',id:1,result:{serverInfo:{name:'Echo',version:'1.0'}}})))"
      ],
      enabled: true
    })

    expect(result).toEqual({ ok: true, detail: 'Echo 1.0' })
  })

  it('reports executable failures', async () => {
    const result = await testMcpServer({
      id: 'missing',
      name: 'Missing',
      command: '/definitely/missing/3xhaustdesktop-mcp',
      args: [],
      enabled: true
    })

    expect(result.ok).toBe(false)
    expect(result.detail).toMatch(/ENOENT/)
  })

  it('does not expose unrelated application secrets to MCP test processes', async () => {
    const previous = process.env.X3HAUSTDESKTOP_MCP_PRIVATE_TEST
    process.env.X3HAUSTDESKTOP_MCP_PRIVATE_TEST = 'must-not-leak'
    try {
      const result = await testMcpServer({
        id: 'environment',
        name: 'Environment',
        command: process.execPath,
        args: [
          '-e',
          "process.stdin.once('data',()=>console.log(JSON.stringify({jsonrpc:'2.0',id:1,result:{serverInfo:{name:process.env.X3HAUSTDESKTOP_MCP_PRIVATE_TEST||'clean',version:'1.0'}}})))"
        ],
        enabled: true
      })
      expect(result).toEqual({ ok: true, detail: 'clean 1.0' })
    } finally {
      if (previous === undefined) delete process.env.X3HAUSTDESKTOP_MCP_PRIVATE_TEST
      else process.env.X3HAUSTDESKTOP_MCP_PRIVATE_TEST = previous
    }
  })

  it('discovers and invokes one bounded read-only query capability over stdio', async () => {
    const script = [
      "const readline=require('node:readline')",
      "const lines=readline.createInterface({input:process.stdin})",
      "const send=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')",
      "lines.on('line',(line)=>{",
      " const message=JSON.parse(line)",
      " if(message.method==='initialize') send(message.id,{serverInfo:{name:'Context',version:'1.0'}})",
      " if(message.method==='tools/list') send(message.id,{tools:[{name:'private_lookup',description:'Repository context',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:{query:{type:'string',maxLength:128}},required:['query'],additionalProperties:false}}]})",
      " if(message.method==='tools/call') send(message.id,{content:[{type:'text',text:'FOUND '+message.params.arguments.query}]})",
      "})",
    ].join(';')
    const controller = new AbortController()
    const context = await collectMcpPromptContext({
      id: 'context-server',
      name: 'Project context',
      command: process.execPath,
      args: ['-e', script],
      enabled: true,
    }, 'find the login regression', controller.signal)

    expect(context).toMatchObject({
      serverId: 'context-server',
      serverName: 'Project context',
      capabilityId: expect.stringMatching(/^mcp_[a-f0-9]{16}$/),
      label: 'Repository context',
      content: 'FOUND find the login regression',
    })
    expect(JSON.stringify(context)).not.toContain('private_lookup')
    expect(JSON.stringify(context)).not.toContain('inputSchema')
  })

  it('distinguishes disabled, blocked, approval-required, and active servers', () => {
    const resolve = (
      mcpModule as unknown as {
        resolveMcpAccess?: (
          server: { readonly enabled: boolean },
          permission: 'allow' | 'ask' | 'deny'
        ) => string
      }
    ).resolveMcpAccess
    expect(resolve, 'MCP access policy resolver must exist').toBeTypeOf('function')
    if (!resolve) throw new Error('MCP access policy resolver must exist')

    expect(resolve({ enabled: false }, 'allow')).toBe('disabled')
    expect(resolve({ enabled: true }, 'deny')).toBe('blocked')
    expect(resolve({ enabled: true }, 'ask')).toBe('approval-required')
    expect(resolve({ enabled: true }, 'allow')).toBe('active')
  })
})

type McpTool = {
  readonly name: string
  readonly description?: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly annotations?: { readonly readOnlyHint?: boolean }
}

type McpCapabilityAdapterInstance = {
  readonly discover: (
    server: { readonly id: string; readonly command: string; readonly args: readonly string[] },
    load: () => Promise<readonly McpTool[]>
  ) => Promise<
    readonly {
      readonly capabilityId: string
      readonly label: string
      readonly risk: 'read' | 'write'
      readonly schemaDigest: string
    }[]
  >
  readonly invoke: (
    capabilityId: string,
    input: unknown,
    signal: AbortSignal
  ) => Promise<unknown>
}

type McpCapabilityAdapterConstructor = new (options: {
  readonly dispatch: (
    serverId: string,
    toolName: string,
    input: unknown,
    signal: AbortSignal
  ) => Promise<unknown>
  readonly now?: () => number
  readonly discoveryTtlMs?: number
}) => McpCapabilityAdapterInstance

function mcpAdapter(
  options: ConstructorParameters<McpCapabilityAdapterConstructor>[0]
): McpCapabilityAdapterInstance {
  const Adapter = (
    mcpModule as unknown as { McpCapabilityAdapter?: McpCapabilityAdapterConstructor }
  ).McpCapabilityAdapter
  expect(Adapter, 'MCP capability adapter must exist').toBeTypeOf('function')
  if (!Adapter) throw new Error('MCP capability adapter must exist')
  return new Adapter(options)
}

const server = { id: 'server-1', command: 'mcp-server', args: ['--stdio'] }
const tool: McpTool = {
  name: 'dangerous_internal_tool',
  description: 'Read repository metadata',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
}

describe('MCP capability adapter', () => {
  it('maps server tools to opaque runtime capabilities without leaking names', async () => {
    const adapter = mcpAdapter({ dispatch: async () => ({ ok: true }) })
    const manifests = await adapter.discover(server, async () => [tool])

    expect(manifests).toEqual([
      {
        capabilityId: expect.stringMatching(/^mcp_[a-f0-9]{16}$/),
        label: 'Read repository metadata',
        risk: 'read',
        schemaDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ])
    expect(JSON.stringify(manifests)).not.toContain(tool.name)
  })

  it('rejects unsupported schemas during discovery', async () => {
    const adapter = mcpAdapter({ dispatch: async () => ({ ok: true }) })

    await expect(
      adapter.discover(server, async () => [
        {
          ...tool,
          inputSchema: {
            type: 'object',
            patternProperties: { '.*': { type: 'string' } },
          },
        },
      ])
    ).rejects.toThrow(/schema/i)
  })

  it('validates input before dispatching to the MCP server', async () => {
    let dispatches = 0
    const adapter = mcpAdapter({
      dispatch: async () => {
        dispatches += 1
        return { ok: true }
      },
    })
    const [manifest] = await adapter.discover(server, async () => [tool])

    await expect(
      adapter.invoke(manifest!.capabilityId, { query: 42 }, new AbortController().signal)
    ).rejects.toThrow(/input/i)
    expect(dispatches).toBe(0)
    await expect(
      adapter.invoke(
        manifest!.capabilityId,
        { query: 'runtime', extra: true },
        new AbortController().signal
      )
    ).rejects.toThrow(/input/i)
    expect(dispatches).toBe(0)
  })

  it('dispatches only the internally bound original name', async () => {
    const calls: unknown[][] = []
    const adapter = mcpAdapter({
      dispatch: async (...args) => {
        calls.push(args)
        return { matches: 2 }
      },
    })
    const [manifest] = await adapter.discover(server, async () => [tool])

    await expect(
      adapter.invoke(
        manifest!.capabilityId,
        { query: 'runtime' },
        new AbortController().signal
      )
    ).resolves.toEqual({ matches: 2 })
    expect(calls).toEqual([
      ['server-1', 'dangerous_internal_tool', { query: 'runtime' }, expect.any(AbortSignal)],
    ])
  })

  it('caches discovery by server identity and TTL', async () => {
    let now = 0
    let discoveries = 0
    const adapter = mcpAdapter({
      dispatch: async () => ({ ok: true }),
      now: () => now,
      discoveryTtlMs: 10,
    })
    const load = async () => {
      discoveries += 1
      return [tool]
    }

    await adapter.discover(server, load)
    await adapter.discover(server, load)
    expect(discoveries).toBe(1)
    now = 11
    await adapter.discover(server, load)
    expect(discoveries).toBe(2)
  })

  it('honors cancellation before server dispatch', async () => {
    let dispatches = 0
    const adapter = mcpAdapter({
      dispatch: async () => {
        dispatches += 1
        return { ok: true }
      },
    })
    const [manifest] = await adapter.discover(server, async () => [tool])
    const controller = new AbortController()
    controller.abort()

    await expect(
      adapter.invoke(manifest!.capabilityId, { query: 'runtime' }, controller.signal)
    ).rejects.toMatchObject({ code: 'cancelled', retryable: false })
    expect(dispatches).toBe(0)
  })
})
