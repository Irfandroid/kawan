import type { ModelInfo, ProviderConfig, ToolCall, ToolSpec } from '@shared/types'
import {
  drainLines,
  finalizeToolCalls,
  formatUsage,
  mergeToolCallDeltas,
  openAiJsonToResult,
  toOllamaMessages,
  toOllamaTools,
  toOpenAiMessages,
  toOpenAiTools,
  type ProviderMessage,
  type StreamResult
} from './protocol'

export interface StreamArgs {
  provider: ProviderConfig
  model: string
  messages: ProviderMessage[]
  tools: ToolSpec[]
  temperature: number
  signal: AbortSignal
  onDelta: (text: string) => void
}

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

async function failure(res: Response): Promise<Error> {
  const body = await res.text().catch(() => '')
  return new Error(`HTTP ${res.status} ${res.statusText}${body ? `: ${body.slice(0, 400)}` : ''}`)
}

async function* lines(res: Response, signal: AbortSignal): AsyncGenerator<string> {
  if (!res.body) return
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (!signal.aborted) {
    const { done, value } = await reader.read()
    if (done) break
    const drained = drainLines(buffer, decoder.decode(value, { stream: true }))
    buffer = drained.rest
    for (const line of drained.lines) yield line
  }
  if (buffer.trim()) yield buffer
}

export async function streamChat(args: StreamArgs): Promise<StreamResult> {
  return args.provider.kind === 'ollama' ? streamOllama(args) : streamOpenAi(args)
}

async function streamOpenAi(args: StreamArgs): Promise<StreamResult> {
  const url = `${trimBase(args.provider.baseUrl)}/chat/completions`
  const res = await fetch(url, {
    method: 'POST',
    signal: args.signal,
    headers: {
      'content-type': 'application/json',
      ...(args.provider.apiKey ? { authorization: `Bearer ${args.provider.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: args.model,
      messages: toOpenAiMessages(args.messages),
      ...(args.tools.length ? { tools: toOpenAiTools(args.tools), tool_choice: 'auto' } : {}),
      temperature: args.temperature,
      stream: true
    })
  })
  if (!res.ok) throw await failure(res)

  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    return openAiJsonToResult(await res.json(), args.onDelta)
  }

  let text = ''
  let usage: StreamResult['usage']
  const calls = new Map<number, ToolCall>()

  for await (const line of lines(res, args.signal)) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    let json: any
    try {
      json = JSON.parse(payload)
    } catch {
      continue
    }
    if (json.usage) usage = formatUsage(json.usage)
    if (json.error) {
      throw new Error(typeof json.error === 'string' ? json.error : (json.error.message ?? JSON.stringify(json.error)))
    }
    const delta = json.choices?.[0]?.delta
    if (!delta) continue
    if (typeof delta.content === 'string' && delta.content) {
      text += delta.content
      args.onDelta(delta.content)
    }
    if (Array.isArray(delta.tool_calls)) mergeToolCallDeltas(calls, delta.tool_calls)
  }

  return { text, toolCalls: finalizeToolCalls(calls), usage }
}

async function streamOllama(args: StreamArgs): Promise<StreamResult> {
  const url = `${trimBase(args.provider.baseUrl)}/api/chat`
  const res = await fetch(url, {
    method: 'POST',
    signal: args.signal,
    headers: {
      'content-type': 'application/json',
      ...(args.provider.apiKey ? { authorization: `Bearer ${args.provider.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: args.model,
      messages: toOllamaMessages(args.messages),
      ...(args.tools.length ? { tools: toOllamaTools(args.tools) } : {}),
      options: { temperature: args.temperature },
      stream: true
    })
  })
  if (!res.ok) throw await failure(res)

  let text = ''
  const toolCalls: ToolCall[] = []
  let usage: StreamResult['usage']
  let index = 0

  for await (const line of lines(res, args.signal)) {
    if (!line.trim()) continue
    let json: any
    try {
      json = JSON.parse(line)
    } catch {
      continue
    }
    if (json.error) throw new Error(String(json.error))
    const chunk = json.message?.content
    if (typeof chunk === 'string' && chunk) {
      text += chunk
      args.onDelta(chunk)
    }
    for (const call of json.message?.tool_calls ?? []) {
      const fn = call.function ?? {}
      toolCalls.push({
        id: call.id || `ollama_call_${index++}`,
        name: String(fn.name ?? ''),
        args: typeof fn.arguments === 'string' && fn.arguments ? fn.arguments : JSON.stringify(fn.arguments ?? {})
      })
    }
    if (json.prompt_eval_count || json.eval_count) {
      usage = { input: json.prompt_eval_count, output: json.eval_count }
    }
  }

  return { text, toolCalls: toolCalls.filter((c) => c.name), usage }
}

export async function listModels(provider: ProviderConfig): Promise<ModelInfo[]> {
  const base = trimBase(provider.baseUrl)
  const url = provider.kind === 'ollama' ? `${base}/api/tags` : `${base}/models`
  const res = await fetch(url, {
    headers: provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {},
    signal: AbortSignal.timeout(8000)
  })
  if (!res.ok) throw await failure(res)
  const json: any = await res.json()
  if (provider.kind === 'ollama') {
    return (json.models ?? []).map((m: any) => ({ id: m.name, label: m.name }))
  }
  const items: Array<{ id?: string; name?: string }> = json.data ?? json.models ?? []
  return items
    .map((m) => ({ id: String(m.id ?? m.name), label: String(m.id ?? m.name) }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

export async function testProvider(provider: ProviderConfig): Promise<{ ok: boolean; message: string }> {
  try {
    const models = await listModels(provider)
    return { ok: true, message: `Connected. ${models.length} model${models.length === 1 ? '' : 's'} available.` }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
