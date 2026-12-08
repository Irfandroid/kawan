import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { streamChat } from '../electron/main/providers'
import type { ProviderConfig } from '../shared/types'

let server: Server | null = null

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  server = createServer(handler)
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  return address.port
}

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = null
})

function provider(port: number): ProviderConfig {
  return { id: 'test', name: 'Test', kind: 'openai', baseUrl: `http://127.0.0.1:${port}/v1` }
}

const baseArgs = {
  model: 'mock',
  messages: [{ role: 'user' as const, content: 'hi' }],
  tools: [],
  temperature: 0,
  signal: new AbortController().signal
}

describe('openai-compatible transport', () => {
  it('reads a non-streaming JSON body instead of returning empty text', async () => {
    const port = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'pong',
                tool_calls: [{ id: 'c1', function: { name: 'list_dir', arguments: '{"path":"."}' } }]
              }
            }
          ],
          usage: { prompt_tokens: 2, completion_tokens: 1 }
        })
      )
    })

    const result = await streamChat({ ...baseArgs, provider: provider(port), onDelta: () => undefined })
    expect(result.text).toBe('pong')
    expect(result.toolCalls[0].name).toBe('list_dir')
    expect(result.toolCalls[0].args).toBe('{"path":"."}')
    expect(result.usage).toEqual({ input: 2, output: 1 })
  })

  it('streams SSE content and tool call fragments', async () => {
    const port = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (payload: unknown): void => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ choices: [{ delta: { content: 'hel' } }] })
      send({ choices: [{ delta: { content: 'lo' } }] })
      send({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"pa' } }]
            }
          }
        ]
      })
      send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.md"}' } }] } }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })

    const chunks: string[] = []
    const result = await streamChat({ ...baseArgs, provider: provider(port), onDelta: (text) => chunks.push(text) })
    expect(chunks.join('')).toBe('hello')
    expect(result.text).toBe('hello')
    expect(result.toolCalls).toEqual([{ id: 'c1', name: 'read_file', args: '{"path":"a.md"}' }])
  })

  it('reports HTTP errors with status and body', async () => {
    const port = await serve((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad key' } }))
    })
    await expect(streamChat({ ...baseArgs, provider: provider(port), onDelta: () => undefined })).rejects.toThrow(
      /HTTP 401.*bad key/s
    )
  })

  it('surfaces an error object inside an SSE stream', async () => {
    const port = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ error: { message: 'quota exceeded' } })}\n\n`)
      res.end()
    })
    await expect(streamChat({ ...baseArgs, provider: provider(port), onDelta: () => undefined })).rejects.toThrow(
      /quota exceeded/
    )
  })
})
