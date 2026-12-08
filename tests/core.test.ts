import { describe, expect, it } from 'vitest'
import path from 'node:path'
import {
  drainLines,
  finalizeToolCalls,
  mergeToolCallDeltas,
  openAiJsonToResult,
  toOpenAiMessages,
  toOllamaMessages
} from '../electron/main/protocol'
import { pickChatModel } from '../electron/main/models'
import { resolveInside, truncate } from '../electron/main/paths'
import { deriveTitle } from '../electron/main/title'
import { isDue } from '../electron/main/schedule'
import { toolPolicy } from '../electron/main/tools'
import { openKey, sealKey } from '../electron/main/secret'
import { canceledToolMessages, compactionTail } from '../electron/main/history'
import { splitArgs, joinArgs } from '../shared/args'
import { validateSettings } from '../electron/main/validate'
import type { Agent, Automation, ChatMessage, ToolCall } from '../shared/types'

const root = path.resolve('C:/workspace/atlas')

describe('stream line splitting', () => {
  it('keeps a partial line until the next chunk completes it', () => {
    const first = drainLines('', 'data: {"a":1}\ndata: {"b"')
    expect(first.lines).toEqual(['data: {"a":1}'])
    expect(first.rest).toBe('data: {"b"')

    const second = drainLines(first.rest, ':2}\n')
    expect(second.lines).toEqual(['data: {"b":2}'])
    expect(second.rest).toBe('')
  })

  it('strips carriage returns from CRLF streams', () => {
    expect(drainLines('', 'one\r\ntwo\r\n').lines).toEqual(['one', 'two'])
  })
})

describe('openai tool call accumulation', () => {
  it('merges argument fragments and keeps the full name from the provider', () => {
    const acc = new Map<number, ToolCall>()
    mergeToolCallDeltas(acc, [{ index: 0, id: 'call_a', function: { name: 'read_file', arguments: '{"pa' } }])
    mergeToolCallDeltas(acc, [{ index: 0, function: { arguments: 'th":"a.md"}' } }])
    mergeToolCallDeltas(acc, [{ index: 1, id: 'call_b', function: { name: 'list_dir', arguments: '{}' } }])

    const calls = finalizeToolCalls(acc)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual({ id: 'call_a', name: 'read_file', args: '{"path":"a.md"}' })
    expect(calls[1].name).toBe('list_dir')
  })

  it('drops fragments without a name and fills missing ids', () => {
    const acc = new Map<number, ToolCall>()
    mergeToolCallDeltas(acc, [{ index: 2, function: { arguments: '{}' } }])
    mergeToolCallDeltas(acc, [{ index: 3, function: { name: 'web_fetch' } }])
    const calls = finalizeToolCalls(acc)
    expect(calls).toHaveLength(1)
    expect(calls[0].name).toBe('web_fetch')
    expect(calls[0].id.length).toBeGreaterThan(0)
    expect(calls[0].args).toBe('{}')
  })
})

describe('non-streaming OpenAI response', () => {
  it('maps a JSON completion with tool calls', () => {
    const deltas: string[] = []
    const result = openAiJsonToResult(
      {
        choices: [
          {
            message: {
              content: 'hi',
              tool_calls: [
                { id: 'c1', function: { name: 'read_file', arguments: '{"path":"a.md"}' } },
                { id: 'c2', function: { name: 'list_dir', arguments: { path: '.' } } }
              ]
            }
          }
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4 }
      },
      (chunk) => deltas.push(chunk)
    )
    expect(result.text).toBe('hi')
    expect(deltas).toEqual(['hi'])
    expect(result.toolCalls[0]).toEqual({ id: 'c1', name: 'read_file', args: '{"path":"a.md"}' })
    expect(result.toolCalls[1].args).toBe('{"path":"."}')
    expect(result.usage).toEqual({ input: 3, output: 4 })
  })

  it('surfaces provider errors and skips unnamed calls', () => {
    expect(() => openAiJsonToResult({ error: { message: 'bad key' } })).toThrow(/bad key/)
    const result = openAiJsonToResult({ choices: [{ message: { content: null, tool_calls: [{ id: 'x' }] } }] })
    expect(result.text).toBe('')
    expect(result.toolCalls).toHaveLength(0)
  })

  it('accepts object argument fragments in streaming deltas', () => {
    const acc = new Map<number, ToolCall>()
    mergeToolCallDeltas(acc, [{ index: 0, id: 'c', function: { name: 'list_dir', arguments: { path: '.' } } }])
    expect(finalizeToolCalls(acc)[0].args).toBe('{"path":"."}')
  })
})

describe('local model auto-pick', () => {
  it('skips embedding and rerank models', () => {
    expect(pickChatModel(['embeddinggemma:latest', 'bge-m3', 'qwen2.5:0.5b'])).toBe('qwen2.5:0.5b')
    expect(pickChatModel(['embeddinggemma:latest'])).toBe('')
    expect(pickChatModel([])).toBe('')
  })
})

describe('provider message conversion', () => {
  it('shapes assistant tool calls and tool results for OpenAI', () => {
    const shaped = toOpenAiMessages([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', args: '{"path":"x"}' }] },
      { role: 'tool', content: 'done', toolCallId: 'c1', toolName: 'read_file' }
    ]) as any[]

    expect(shaped[0]).toEqual({ role: 'user', content: 'hi' })
    expect(shaped[1].content).toBeNull()
    expect(shaped[1].tool_calls[0].function.name).toBe('read_file')
    expect(shaped[2]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'done' })
  })

  it('turns images into data URLs for OpenAI and raw base64 for Ollama', () => {
    const messages = [{ role: 'user' as const, content: 'look', images: ['data:image/png;base64,AAA'] }]
    const openai = toOpenAiMessages(messages) as any[]
    expect(openai[0].content[1].image_url.url).toBe('data:image/png;base64,AAA')

    const ollama = toOllamaMessages(messages) as any[]
    expect(ollama[0].images).toEqual(['AAA'])
  })

  it('parses tool call arguments into objects for Ollama', () => {
    const messages = [
      { role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'list_dir', args: '{"path":"."}' }] }
    ]
    const shaped = toOllamaMessages(messages) as any[]
    expect(shaped[0].tool_calls[0].function.arguments).toEqual({ path: '.' })
  })
})

describe('workspace path guard', () => {
  it('resolves nested paths inside the workspace', () => {
    const resolved = resolveInside(root, 'src/app.ts')
    expect(resolved.endsWith(path.join('src', 'app.ts'))).toBe(true)
  })

  it('rejects escaping the workspace', () => {
    expect(() => resolveInside(root, '../secrets.txt')).toThrow(/escapes/)
    expect(() => resolveInside(root, path.join('..', 'secrets.txt'))).toThrow(/escapes/)
  })

  it('allows outside paths only when explicitly permitted', () => {
    const outside = resolveInside(root, '../secrets.txt', true)
    expect(path.basename(outside)).toBe('secrets.txt')
  })
})

describe('tool policy', () => {
  const agent = (patch: Partial<Agent>): Agent => ({
    id: 'a',
    name: 'Atlas',
    emoji: 'x',
    color: '#fff',
    instructions: '',
    providerId: 'ollama',
    model: 'llama3.2',
    workspace: root,
    permission: 'workspace',
    skills: [],
    temperature: 0.4,
    autoApprove: false,
    createdAt: 0,
    ...patch
  })

  it('blocks writes for read-only teammates', () => {
    expect(toolPolicy(agent({ permission: 'read-only' }), 'write_file')).toEqual({ allowed: false, needsApproval: false })
    expect(toolPolicy(agent({ permission: 'read-only' }), 'run_command').allowed).toBe(false)
    expect(toolPolicy(agent({ permission: 'read-only' }), 'read_file')).toEqual({ allowed: true, needsApproval: false })
  })

  it('asks before workspace writes and commands', () => {
    expect(toolPolicy(agent({}), 'write_file')).toEqual({ allowed: true, needsApproval: true })
    expect(toolPolicy(agent({}), 'run_command')).toEqual({ allowed: true, needsApproval: true })
    expect(toolPolicy(agent({}), 'web_fetch')).toEqual({ allowed: true, needsApproval: true })
  })

  it('asks before MCP calls even with full access unless auto-approve is on', () => {
    expect(toolPolicy(agent({ permission: 'full' }), 'mcp__fs__read')).toEqual({ allowed: true, needsApproval: true })
    expect(toolPolicy(agent({ permission: 'full', autoApprove: true }), 'mcp__fs__read').needsApproval).toBe(false)
  })

  it('honours auto-approve and full access', () => {
    expect(toolPolicy(agent({ autoApprove: true }), 'run_command').needsApproval).toBe(false)
    expect(toolPolicy(agent({ permission: 'full' }), 'web_fetch').needsApproval).toBe(false)
  })
})

describe('titles and truncation', () => {
  it('collapses whitespace and shortens long messages', () => {
    expect(deriveTitle('  fix   the\nbuild ')).toBe('fix the build')
    expect(deriveTitle('a'.repeat(80)).endsWith('…')).toBe(true)
    expect(deriveTitle('a'.repeat(80)).length).toBe(53)
    expect(deriveTitle('   ')).toBe('New chat')
  })

  it('truncate keeps short text and marks long text', () => {
    expect(truncate('abc', 10)).toBe('abc')
    expect(truncate('abcdef', 3)).toContain('truncated 3')
  })
})

describe('api key sealing', () => {
  const codec = {
    available: true,
    encrypt: (plain: string) => Buffer.from(plain).toString('base64'),
    decrypt: (cipher: string) => Buffer.from(cipher, 'base64').toString()
  }

  it('seals plain keys and round-trips them', () => {
    const sealed = sealKey('sk-test', codec)
    expect(sealed).toBe(`enc:${Buffer.from('sk-test').toString('base64')}`)
    expect(openKey(sealed, codec)).toBe('sk-test')
  })

  it('is idempotent so repeated saves do not double-encrypt', () => {
    expect(sealKey(sealKey('sk-test', codec), codec)).toBe(sealKey('sk-test', codec))
  })

  it('leaves keys readable when the keychain is unavailable', () => {
    const noKeychain = { ...codec, available: false }
    expect(sealKey('sk-test', noKeychain)).toBe('sk-test')
    expect(openKey('enc:abc', noKeychain)).toBeUndefined()
    expect(openKey('plain', noKeychain)).toBe('plain')
  })

  it('returns undefined instead of throwing on corrupt ciphertext', () => {
    const broken = { ...codec, decrypt: () => { throw new Error('bad') } }
    expect(openKey('enc:zzz', broken)).toBeUndefined()
  })
})

describe('compaction and cancellation history', () => {
  const message = (id: string, role: ChatMessage['role'], extra: Partial<ChatMessage> = {}): ChatMessage => ({
    id,
    role,
    content: id,
    createdAt: 0,
    ...extra
  })

  it('keeps the tail starting at the last user message, never a tool result', () => {
    const history = [
      message('u1', 'user'),
      message('a1', 'assistant', { toolCalls: [{ id: 'c1', name: 'read_file', args: '{}' }] }),
      message('t1', 'tool', { toolCallId: 'c1' }),
      message('a2', 'assistant'),
      message('u2', 'user'),
      message('a3', 'assistant')
    ]
    const tail = compactionTail(history)
    expect(tail[0]).toEqual(history[4])
    expect(tail.every((m) => m.role !== 'tool')).toBe(true)
  })

  it('falls back to the last two messages when there is no user message', () => {
    const history = [message('a1', 'assistant'), message('a2', 'assistant'), message('a3', 'assistant')]
    expect(compactionTail(history).map((m) => m.id)).toEqual(['a2', 'a3'])
  })

  it('answers every unanswered tool call after a cancel', () => {
    const canceled = canceledToolMessages([
      { id: 'c1', name: 'write_file', args: '{}' },
      { id: 'c2', name: 'run_command', args: '{}' }
    ])
    expect(canceled).toHaveLength(2)
    expect(canceled[0].toolCallId).toBe('c1')
    expect(canceled[1].role).toBe('tool')
    expect(canceled[0].content).toMatch(/Canceled/)
  })
})

describe('mcp argument splitting', () => {
  it('keeps quoted paths as one argument', () => {
    expect(splitArgs('-y @modelcontextprotocol/server-filesystem "C:\\Program Files\\work"')).toEqual([
      '-y',
      '@modelcontextprotocol/server-filesystem',
      'C:\\Program Files\\work'
    ])
  })

  it('handles single quotes, empty strings and extra spaces', () => {
    expect(splitArgs("  --flag 'two words'   plain ")).toEqual(['--flag', 'two words', 'plain'])
    expect(splitArgs('"  "')).toEqual(['  '])
    expect(splitArgs('')).toEqual([])
  })

  it('round-trips args with spaces and quotes through joinArgs', () => {
    const args = ['-y', 'C:\\Program Files\\srv', 'a b', 'plain']
    expect(splitArgs(joinArgs(args))).toEqual(args)
    expect(joinArgs([])).toBe('')
  })
})

describe('settings validation at the IPC boundary', () => {
  const base = {
    providers: [
      { id: 'mock', name: 'Mock', kind: 'openai' as const, baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'sk-test' }
    ],
    mcpServers: [
      { id: 'mcp_a', name: 'echo', command: 'node', args: ['server.js'], env: { A: '1' }, enabled: true }
    ],
    defaultProviderId: 'missing',
    defaultModel: 'mock-1'
  }

  it('normalizes a valid payload and repoints a missing default provider', () => {
    const clean = validateSettings(base)
    expect(clean.defaultProviderId).toBe('mock')
    expect(clean.providers[0].apiKey).toBe('sk-test')
    expect(clean.mcpServers[0].env).toEqual({ A: '1' })
  })

  it('rejects empty, duplicate and non-http providers', () => {
    expect(() => validateSettings({ ...base, providers: [] })).toThrow(/at least one provider/)
    expect(() =>
      validateSettings({
        ...base,
        providers: [base.providers[0], { ...base.providers[0], name: 'Twin' }]
      })
    ).toThrow(/Duplicate/)
    expect(() =>
      validateSettings({ ...base, providers: [{ ...base.providers[0], baseUrl: 'ftp://example.com' }] })
    ).toThrow(/http/)
  })

  it('rejects an enabled MCP server without a command and duplicate server ids', () => {
    expect(() =>
      validateSettings({ ...base, mcpServers: [{ ...base.mcpServers[0], command: '   ' }] })
    ).toThrow(/need a command/)
    expect(() =>
      validateSettings({ ...base, mcpServers: [base.mcpServers[0], { ...base.mcpServers[0], name: 'twin' }] })
    ).toThrow(/Duplicate MCP server/)

    const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`K${i}`, 'v']))
    const clean = validateSettings({ ...base, mcpServers: [{ ...base.mcpServers[0], env: many }] })
    expect(Object.keys(clean.mcpServers[0].env ?? {})).toHaveLength(50)
  })

  it('rejects non-string keys and oversized values', () => {
    expect(() =>
      validateSettings({ ...base, providers: [{ ...base.providers[0], apiKey: 42 as unknown as string }] })
    ).toThrow(/api key/)
    expect(() => validateSettings({ ...base, defaultModel: 'x'.repeat(300_000) })).toThrow(/too long/)
  })
})

describe('automation schedule', () => {
  const base: Automation = {
    id: 'a1',
    name: 'Review',
    agentId: 'agt',
    prompt: 'go',
    enabled: true,
    createdAt: 0
  }

  it('fires interval jobs when the interval elapsed', () => {
    const now = 10 * 60_000
    expect(isDue({ ...base, everyMinutes: 5 }, now)).toBe(true)
    expect(isDue({ ...base, everyMinutes: 5, lastRun: now - 60_000 }, now)).toBe(false)
    expect(isDue({ ...base, everyMinutes: 5, lastRun: now - 6 * 60_000 }, now)).toBe(true)
  })

  it('fires daily jobs only after the local time passed', () => {
    const now = new Date(2026, 0, 5, 10, 0, 0).getTime()
    expect(isDue({ ...base, dailyAt: '09:00' }, now)).toBe(true)
    expect(isDue({ ...base, dailyAt: '11:00' }, now)).toBe(false)
    expect(isDue({ ...base, dailyAt: '09:00', lastRun: new Date(2026, 0, 5, 9, 5).getTime() }, now)).toBe(false)
    expect(isDue({ ...base, dailyAt: '09:00', lastRun: new Date(2026, 0, 4, 9, 5).getTime() }, now)).toBe(true)
  })

  it('ignores paused and unscheduled jobs', () => {
    expect(isDue({ ...base, enabled: false, everyMinutes: 1 }, Date.now())).toBe(false)
    expect(isDue(base, Date.now())).toBe(false)
    expect(isDue({ ...base, dailyAt: '99:00' }, Date.now())).toBe(false)
  })

  it('waits a full interval after creation instead of firing immediately', () => {
    const created = new Date(2026, 0, 5, 10, 0, 0).getTime()
    const fresh = { ...base, createdAt: created }
    expect(isDue({ ...fresh, everyMinutes: 60 }, created + 30 * 60_000)).toBe(false)
    expect(isDue({ ...fresh, everyMinutes: 60 }, created + 61 * 60_000)).toBe(true)
    // Created after today's slot: today's run is skipped, not back-filled.
    expect(isDue({ ...fresh, dailyAt: '09:00' }, created)).toBe(false)
    expect(isDue({ ...fresh, dailyAt: '09:00' }, new Date(2026, 0, 6, 9, 1).getTime())).toBe(true)
  })
})
