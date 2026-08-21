import { createHash } from 'node:crypto'

type JsonSchema = Readonly<Record<string, unknown>>

export interface McpToolDescriptor {
  readonly name: string
  readonly description?: string
  readonly inputSchema: JsonSchema
  readonly annotations?: { readonly readOnlyHint?: boolean }
}

export interface McpServerIdentity {
  readonly id: string
  readonly command: string
  readonly args: readonly string[]
}

export interface McpCapabilityManifest {
  readonly capabilityId: string
  readonly label: string
  readonly risk: 'read' | 'write'
  readonly schemaDigest: string
}

export interface McpCapabilityAdapterOptions {
  readonly dispatch: (
    serverId: string,
    toolName: string,
    input: unknown,
    signal: AbortSignal
  ) => Promise<unknown>
  readonly now?: () => number
  readonly discoveryTtlMs?: number
}

type Binding = {
  readonly serverId: string
  readonly toolName: string
  readonly schema: JsonSchema
}

type DiscoveryCache = {
  readonly expiresAt: number
  readonly manifests: readonly McpCapabilityManifest[]
}

const SCHEMA_KEYS = new Set([
  'additionalProperties',
  'description',
  'enum',
  'items',
  'maximum',
  'maxLength',
  'minimum',
  'minLength',
  'properties',
  'required',
  'type',
])
const SCHEMA_TYPES = new Set(['array', 'boolean', 'integer', 'number', 'object', 'string'])

export class McpCapabilityAdapterError extends Error {
  readonly retryable: boolean

  constructor(
    readonly code: string,
    message: string,
    retryable = false
  ) {
    super(message)
    this.name = 'McpCapabilityAdapterError'
    this.retryable = retryable
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`
  if (!isRecord(value)) return JSON.stringify(value)
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
    .join(',')}}`
}

function digest(value: unknown): string {
  return createHash('sha256').update(stableSerialize(value)).digest('hex')
}

function assertSchema(schema: unknown, location = 'input'): asserts schema is JsonSchema {
  if (!isRecord(schema)) throw new Error(`MCP schema ${location} must be an object`)
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYS.has(key)) throw new Error(`MCP schema ${location} uses unsupported keyword ${key}`)
  }
  if (typeof schema.type !== 'string' || !SCHEMA_TYPES.has(schema.type)) {
    throw new Error(`MCP schema ${location} has unsupported type`)
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) {
    throw new Error(`MCP schema ${location} enum must be an array`)
  }
  if (schema.type === 'object') {
    if (!isRecord(schema.properties)) {
      throw new Error(`MCP schema ${location} object properties are required`)
    }
    if (schema.additionalProperties !== false) {
      throw new Error(`MCP schema ${location} must reject additional properties`)
    }
    if (
      schema.required !== undefined &&
      (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string'))
    ) {
      throw new Error(`MCP schema ${location} required must contain strings`)
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      assertSchema(child, `${location}.${key}`)
    }
  }
  if (schema.type === 'array') assertSchema(schema.items, `${location}[]`)
}

function accepts(schema: JsonSchema, value: unknown): boolean {
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    return false
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return false
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) return false
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) return false
    return true
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false
    if (schema.type === 'integer' && !Number.isInteger(value)) return false
    if (typeof schema.minimum === 'number' && value < schema.minimum) return false
    if (typeof schema.maximum === 'number' && value > schema.maximum) return false
    return true
  }
  if (schema.type === 'boolean') return typeof value === 'boolean'
  if (schema.type === 'array') {
    return Array.isArray(value) && value.every((item) => accepts(schema.items as JsonSchema, item))
  }
  if (schema.type === 'object') {
    if (!isRecord(value) || !isRecord(schema.properties)) return false
    const properties = schema.properties
    const required = new Set<string>(
      Array.isArray(schema.required)
        ? schema.required.filter((key): key is string => typeof key === 'string')
        : []
    )
    if ([...required].some((key) => !(key in value))) return false
    if (Object.keys(value).some((key) => !(key in properties))) return false
    return Object.entries(value).every(([key, child]) =>
      accepts(properties[key] as JsonSchema, child)
    )
  }
  return false
}

export class McpCapabilityAdapter {
  private readonly bindings = new Map<string, Binding>()
  private readonly cache = new Map<string, DiscoveryCache>()
  private readonly now: () => number
  private readonly discoveryTtlMs: number

  constructor(private readonly options: McpCapabilityAdapterOptions) {
    this.now = options.now ?? Date.now
    this.discoveryTtlMs = options.discoveryTtlMs ?? 60_000
    if (!Number.isSafeInteger(this.discoveryTtlMs) || this.discoveryTtlMs <= 0) {
      throw new Error('MCP discovery TTL must be a positive safe integer')
    }
  }

  async discover(
    server: McpServerIdentity,
    load: () => Promise<readonly McpToolDescriptor[]>
  ): Promise<readonly McpCapabilityManifest[]> {
    const identity = digest(server)
    const cached = this.cache.get(identity)
    if (cached && cached.expiresAt > this.now()) return cached.manifests

    const tools = await load()
    const manifests = tools.map((tool): McpCapabilityManifest => {
      if (!tool.name || tool.name.length > 256) throw new Error('MCP tool name is invalid')
      assertSchema(tool.inputSchema)
      const schemaDigest = digest(tool.inputSchema)
      const capabilityId = `mcp_${digest({ identity, name: tool.name, schemaDigest }).slice(0, 16)}`
      const existing = this.bindings.get(capabilityId)
      if (existing && (existing.serverId !== server.id || existing.toolName !== tool.name)) {
        throw new Error('MCP capability identity collision')
      }
      this.bindings.set(capabilityId, {
        serverId: server.id,
        toolName: tool.name,
        schema: tool.inputSchema,
      })
      return {
        capabilityId,
        label: tool.description?.trim() || 'MCP capability',
        risk: tool.annotations?.readOnlyHint ? 'read' : 'write',
        schemaDigest,
      }
    })
    const frozen = Object.freeze(manifests.map((manifest) => Object.freeze(manifest)))
    this.cache.set(identity, { expiresAt: this.now() + this.discoveryTtlMs, manifests: frozen })
    return frozen
  }

  async invoke(capabilityId: string, input: unknown, signal: AbortSignal): Promise<unknown> {
    if (signal.aborted) throw new McpCapabilityAdapterError('cancelled', 'MCP capability was cancelled')
    const binding = this.bindings.get(capabilityId)
    if (!binding) throw new McpCapabilityAdapterError('unknown-capability', 'MCP capability is unavailable')
    if (!accepts(binding.schema, input)) {
      throw new McpCapabilityAdapterError('invalid-input', 'MCP capability input does not match its schema')
    }
    return this.options.dispatch(binding.serverId, binding.toolName, input, signal)
  }
}
