import type { ToolCall, ToolSpec } from '@shared/types'

export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  toolName?: string
  toolCalls?: ToolCall[]
  images?: string[]
}

export interface StreamResult {
  text: string
  toolCalls: ToolCall[]
  usage?: { input?: number; output?: number }
}

/** Split a text stream into complete lines, keeping the partial tail for the next chunk. */
export function drainLines(buffer: string, chunk: string): { lines: string[]; rest: string } {
  const merged = buffer + chunk
  const parts = merged.split('\n')
  const rest = parts.pop() ?? ''
  return { lines: parts.map((l) => l.replace(/\r$/, '')), rest }
}

/** Accumulate streamed OpenAI tool-call fragments keyed by their index. */
export function mergeToolCallDeltas(
  acc: Map<number, ToolCall>,
  deltas: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string | Record<string, unknown> } }>
): void {
  for (const delta of deltas) {
    const index = delta.index ?? 0
    const current = acc.get(index) ?? { id: '', name: '', args: '' }
    if (delta.id) current.id = delta.id
    // Providers send the full name once (some resend it); only arguments are fragmented.
    if (delta.function?.name) current.name = delta.function.name
    const fragment = delta.function?.arguments
    if (typeof fragment === 'string') current.args += fragment
    else if (fragment) current.args += JSON.stringify(fragment)
    acc.set(index, current)
  }
}

export function finalizeToolCalls(acc: Map<number, ToolCall>): ToolCall[] {
  return [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, call]) => ({
      id: call.id || `call_${index}_${Math.random().toString(36).slice(2, 8)}`,
      name: call.name,
      args: call.args || '{}'
    }))
    .filter((call) => call.name.length > 0)
}

export function toOpenAiMessages(messages: ProviderMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.args }
        }))
      }
    }
    if (m.images?.length) {
      return {
        role: m.role,
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.images.map((url) => ({ type: 'image_url', image_url: { url } }))
        ]
      }
    }
    return { role: m.role, content: m.content }
  })
}

export function toOpenAiTools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }))
}

export function toOllamaTools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }))
}

export function toOllamaMessages(messages: ProviderMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', content: m.content, tool_name: m.toolName }
    }
    // Ollama takes raw base64, OpenAI takes data URLs. Keep the protocol neutral and strip here.
    const images = (m.images ?? []).map((img) => (img.includes(',') ? img.slice(img.indexOf(',') + 1) : img))
    return {
      role: m.role,
      content: m.content,
      ...(images.length ? { images } : {}),
      ...(m.toolCalls?.length
        ? {
            tool_calls: m.toolCalls.map((c) => ({
              function: { name: c.name, arguments: safeJson(c.args) }
            }))
          }
        : {})
    }
  })
}

function safeJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function formatUsage(usage?: { prompt_tokens?: number; completion_tokens?: number }): {
  input?: number
  output?: number
} | undefined {
  if (!usage) return undefined
  return { input: usage.prompt_tokens, output: usage.completion_tokens }
}

/** Some compatible servers ignore `stream: true` and answer with one JSON body. */
export function openAiJsonToResult(json: any, onDelta?: (text: string) => void): StreamResult {
  if (json?.error) {
    throw new Error(typeof json.error === 'string' ? json.error : (json.error.message ?? JSON.stringify(json.error)))
  }
  const message = json?.choices?.[0]?.message ?? {}
  const text = typeof message.content === 'string' ? message.content : ''
  if (text) onDelta?.(text)
  const toolCalls = (message.tool_calls ?? [])
    .map((call: any, index: number) => ({
      id: String(call?.id ?? `call_${index}`),
      name: String(call?.function?.name ?? ''),
      args:
        typeof call?.function?.arguments === 'string'
          ? call.function.arguments
          : JSON.stringify(call?.function?.arguments ?? {})
    }))
    .filter((call: ToolCall) => call.name.length > 0)
  return { text, toolCalls, usage: formatUsage(json?.usage) }
}
