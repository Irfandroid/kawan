import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { McpServerConfig, ToolSpec } from '@shared/types'

interface JsonRpcResponse {
  id?: number
  result?: any
  error?: { code: number; message: string }
}

function sanitize(part: string): string {
  // Some providers only accept [a-zA-Z0-9_], so normalise separators instead of keeping dashes.
  return part.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 32)
}

export class McpClient {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private nextId = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private tools: ToolSpec[] = []

  constructor(private config: McpServerConfig) {}

  get ready(): boolean {
    return this.proc !== null && !this.proc.killed
  }

  async start(): Promise<void> {
    if (this.ready) return
    if (!this.config.command) throw new Error(`MCP server "${this.config.name}" has no command`)
    const proc = spawn(this.config.command, this.config.args, {
      env: { ...process.env, ...(this.config.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.proc = proc as ChildProcessWithoutNullStreams
    this.buffer = ''

    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => this.onData(chunk))
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      const text = String(chunk).trim()
      if (text) console.error(`[mcp:${this.config.name}] ${text.slice(0, 500)}`)
    })
    proc.on('exit', () => this.failAll(new Error(`MCP server "${this.config.name}" exited`)))
    proc.on('error', (err) => this.failAll(err))
    proc.stdin.on('error', (err) => this.failAll(err))

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'kawan', version: '0.1.0' }
    })
    this.notify('notifications/initialized', {})
  }

  private onData(chunk: string): void {
    const merged = this.buffer + chunk
    if (merged.length > 8_000_000) {
      this.failAll(new Error(`MCP server "${this.config.name}" sent an oversized response`))
      return
    }
    const parts = merged.split('\n')
    this.buffer = parts.pop() ?? ''
    for (const line of parts) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let msg: JsonRpcResponse
      try {
        msg = JSON.parse(trimmed)
      } catch {
        continue
      }
      if (msg.id == null) continue
      const pending = this.pending.get(msg.id)
      if (!pending) continue
      this.pending.delete(msg.id)
      if (msg.error) pending.reject(new Error(msg.error.message))
      else pending.resolve(msg.result)
    }
  }

  private write(payload: unknown): void {
    if (!this.proc) throw new Error(`MCP server "${this.config.name}" is not running`)
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  /** A dead or missing server must reject waiters, never crash the main process. */
  private failAll(err: Error): void {
    this.proc = null
    for (const [, pending] of this.pending) pending.reject(err)
    this.pending.clear()
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  request(method: string, params: unknown, timeoutMs = 60000): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP request "${method}" timed out`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        }
      })
      try {
        this.write({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async listTools(): Promise<ToolSpec[]> {
    await this.start()
    const result = await this.request('tools/list', {})
    const prefix = `mcp__${sanitize(this.config.name)}__`
    this.tools = (result?.tools ?? []).map((tool: any) => ({
      name: `${prefix}${sanitize(String(tool.name))}`,
      description: String(tool.description ?? ''),
      parameters: tool.inputSchema ?? { type: 'object', properties: {} },
      source: 'mcp' as const
    }))
    return this.tools
  }

  async call(toolName: string, args: Record<string, unknown>): Promise<string> {
    const prefix = `mcp__${sanitize(this.config.name)}__`
    const remoteName = toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName
    const result = await this.request('tools/call', { name: remoteName, arguments: args })
    const content = result?.content
    if (Array.isArray(content)) {
      return content
        .map((part: any) => (part?.type === 'text' ? part.text : JSON.stringify(part)))
        .join('\n')
        .slice(0, 20000)
    }
    return JSON.stringify(result ?? null).slice(0, 20000)
  }

  stop(): void {
    this.proc?.kill()
    this.proc = null
  }
}

export class McpManager {
  private clients = new Map<string, McpClient>()
  private toolIndex = new Map<string, McpClient>()
  private queue: Promise<unknown> = Promise.resolve()

  /** Serialize refreshes so two saves cannot spawn and kill each other's servers. */
  refresh(servers: McpServerConfig[]): Promise<{ tools: ToolSpec[]; errors: Array<{ server: string; message: string }> }> {
    const run = this.queue.then(
      () => this.doRefresh(servers),
      () => this.doRefresh(servers)
    )
    this.queue = run.catch(() => undefined)
    return run
  }

  private async doRefresh(
    servers: McpServerConfig[]
  ): Promise<{ tools: ToolSpec[]; errors: Array<{ server: string; message: string }> }> {
    this.stopAll()
    const tools: ToolSpec[] = []
    const errors: Array<{ server: string; message: string }> = []
    for (const server of servers.filter((s) => s.enabled)) {
      const client = new McpClient(server)
      this.clients.set(server.id, client)
      try {
        for (const tool of await client.listTools()) {
          tools.push(tool)
          this.toolIndex.set(tool.name, client)
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        errors.push({ server: server.name, message })
        console.error(`[mcp] ${server.name}: ${message}`)
      }
    }
    return { tools, errors }
  }

  async call(toolName: string, args: Record<string, unknown>): Promise<string> {
    const client = this.toolIndex.get(toolName)
    if (!client) throw new Error(`Unknown MCP tool: ${toolName}`)
    return client.call(toolName, args)
  }

  stopAll(): void {
    for (const client of this.clients.values()) client.stop()
    this.clients.clear()
    this.toolIndex.clear()
  }
}

export const mcpManager = new McpManager()
