import { spawn } from 'node:child_process'
import type { Account, Model, Provider } from '../shared/types'

export interface ModelCall {
  provider: Provider
  account: Account
  model: Model
  secret?: string
  system: string
  prompt: string
}

export interface ModelResponse {
  text: string
  inputTokens: number
  outputTokens: number
}

export class ProviderCallError extends Error {
  constructor(
    readonly kind: 'rate-limit' | 'quota' | 'availability' | 'auth' | 'request',
    message: string,
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'ProviderCallError'
  }
}

function requireSecret(call: ModelCall): string {
  if (!call.secret) throw new Error(`${call.account.name} 연결에 인증 정보가 없습니다.`)
  return call.secret
}

async function requestJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, init)
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    const message =
      (json.error as { message?: string } | undefined)?.message ??
      (json.message as string | undefined) ??
      `${response.status} ${response.statusText}`
    const retryAfter = response.headers.get('retry-after')
    const retryAfterMs = retryAfter
      ? /^\d+$/u.test(retryAfter)
        ? Number(retryAfter) * 1_000
        : Math.max(0, Date.parse(retryAfter) - Date.now())
      : undefined
    const normalized = message.toLowerCase()
    const kind = response.status === 429
      ? /quota|billing|credit/u.test(normalized) ? 'quota' : 'rate-limit'
      : response.status === 401 || response.status === 403
        ? 'auth'
        : response.status >= 500
          ? 'availability'
          : 'request'
    throw new ProviderCallError(kind, message, retryAfterMs)
  }
  return json
}

function usageFrom(value: unknown): { inputTokens: number; outputTokens: number } {
  const usage = (value ?? {}) as Record<string, number>
  return {
    inputTokens: usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount ?? 0,
    outputTokens: usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount ?? 0
  }
}

async function callOpenAI(call: ModelCall): Promise<ModelResponse> {
  const secret = requireSecret(call)
  const endpoint =
    call.provider.kind === 'openrouter'
      ? `${call.provider.baseUrl.replace(/\/$/, '')}/v1/chat/completions`
      : `${call.provider.baseUrl.replace(/\/$/, '')}/v1/responses`

  if (call.provider.kind === 'openrouter' || call.provider.kind === 'openai-compatible') {
    const json = await requestJson(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: call.model.remoteId,
        messages: [
          { role: 'system', content: call.system },
          { role: 'user', content: call.prompt }
        ]
      })
    })
    const choices = json.choices as Array<{ message?: { content?: string } }>
    const usage = usageFrom(json.usage)
    return { text: choices?.[0]?.message?.content ?? '', ...usage }
  }

  const json = await requestJson(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: call.model.remoteId,
      instructions: call.system,
      input: call.prompt
    })
  })
  const output = json.output as Array<{ content?: Array<{ text?: string }> }>
  const text =
    (json.output_text as string | undefined) ??
    output?.flatMap((item) => item.content ?? []).map((item) => item.text ?? '').join('') ??
    ''
  return { text, ...usageFrom(json.usage) }
}

async function callAnthropic(call: ModelCall): Promise<ModelResponse> {
  const json = await requestJson(`${call.provider.baseUrl.replace(/\/$/, '')}/v1/messages`, {
    method: 'POST',
    headers: {
      'x-api-key': requireSecret(call),
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: call.model.remoteId,
      max_tokens: 8192,
      system: call.system,
      messages: [{ role: 'user', content: call.prompt }]
    })
  })
  const content = json.content as Array<{ type: string; text?: string }>
  return {
    text: content?.filter((item) => item.type === 'text').map((item) => item.text ?? '').join('') ?? '',
    ...usageFrom(json.usage)
  }
}

async function callGoogle(call: ModelCall): Promise<ModelResponse> {
  const key = encodeURIComponent(requireSecret(call))
  const url = `${call.provider.baseUrl.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(call.model.remoteId)}:generateContent?key=${key}`
  const json = await requestJson(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: call.system }] },
      contents: [{ role: 'user', parts: [{ text: call.prompt }] }]
    })
  })
  const candidates = json.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }>
  const text = candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? ''
  return { text, ...usageFrom(json.usageMetadata) }
}

async function callCli(call: ModelCall): Promise<ModelResponse> {
  const command = call.account.command?.trim()
  if (!command) throw new Error('CLI 연결에 실행 명령이 설정되지 않았습니다.')
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/zsh', ['-lc', command], { env: process.env })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), 10 * 60_000)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ text: stdout.trim(), inputTokens: 0, outputTokens: 0 })
      else reject(new Error(stderr.trim() || `CLI가 종료 코드 ${code ?? 1}로 끝났습니다.`))
    })
    child.stdin.end(`${call.system}\n\n${call.prompt}`)
  })
}

export async function callModel(call: ModelCall): Promise<ModelResponse> {
  switch (call.provider.kind) {
    case 'openai-codex':
      throw new Error('Codex subscription requests run through the shared 3xhaustPi runtime.')
    case 'anthropic':
      return callAnthropic(call)
    case 'google':
      return callGoogle(call)
    case 'cli':
      return callCli(call)
    case 'openai':
    case 'openrouter':
    case 'openai-compatible':
      return callOpenAI(call)
  }
}

export { ProviderLeaseRouter } from './provider-lease-router'
