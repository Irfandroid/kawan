import { promises as fs } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { Agent, ApprovalRequest, ToolSpec } from '@shared/types'
import { resolveInside, truncate } from './paths'

export interface ToolContext {
  agent: Agent
  signal: AbortSignal
  approve: (req: Omit<ApprovalRequest, 'id'>) => Promise<boolean>
}

export interface ToolResult {
  ok: boolean
  text: string
}

export const BUILTIN_TOOLS: ToolSpec[] = [
  {
    name: 'list_dir',
    description: 'List files and folders in the agent workspace. Use before reading or writing.',
    source: 'builtin',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative path, defaults to "."' } }
    }
  },
  {
    name: 'read_file',
    description: 'Read a UTF-8 text file. Output is prefixed with line numbers.',
    source: 'builtin',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        start_line: { type: 'number' },
        end_line: { type: 'number' }
      },
      required: ['path']
    }
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a text file with the full content. Requires approval.',
    source: 'builtin',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content']
    }
  },
  {
    name: 'run_command',
    description: 'Run a shell command and return stdout/stderr. Always requires approval.',
    source: 'builtin',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string', description: 'Relative working directory' }
      },
      required: ['command']
    }
  },
  {
    name: 'web_fetch',
    description: 'Fetch a URL and return readable text (HTML tags stripped).',
    source: 'builtin',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url']
    }
  }
]

export function toolPolicy(agent: Agent, name: string): { allowed: boolean; needsApproval: boolean } {
  const readTools = ['list_dir', 'read_file']
  const canWrite = agent.permission !== 'read-only'
  if (name.startsWith('mcp__')) {
    return { allowed: canWrite, needsApproval: canWrite && !agent.autoApprove }
  }
  if (readTools.includes(name)) return { allowed: true, needsApproval: false }
  switch (name) {
    case 'write_file':
      return { allowed: canWrite, needsApproval: canWrite && !agent.autoApprove }
    case 'run_command':
      return { allowed: canWrite, needsApproval: canWrite && !agent.autoApprove }
    case 'web_fetch':
      return { allowed: true, needsApproval: agent.permission !== 'full' && !agent.autoApprove }
    default:
      return { allowed: false, needsApproval: false }
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?(p|div|br|li|tr|h[1-6])[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function runCommand(command: string, cwd: string, signal: AbortSignal): Promise<ToolResult> {
  if (signal.aborted) return { ok: false, text: 'Command canceled before it started.' }
  return new Promise((resolve) => {
    const isWindows = process.platform === 'win32'
    const child = spawn(isWindows ? 'powershell.exe' : '/bin/sh', isWindows ? ['-NoProfile', '-Command', command] : ['-c', command], {
      cwd,
      windowsHide: true
    })
    let out = ''
    const push = (chunk: Buffer): void => {
      out += chunk.toString('utf8')
      if (out.length > 24000) {
        child.kill()
        out = truncate(out, 24000)
      }
    }
    child.stdout.on('data', push)
    child.stderr.on('data', push)
    const timer = setTimeout(() => {
      child.kill()
      out += '\n[killed after 120s]'
    }, 120000)
    const abort = (): void => {
      child.kill()
    }
    signal.addEventListener('abort', abort, { once: true })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      const text = out.trim() || '(no output)'
      resolve({ ok: code === 0, text: `exit ${code}\n${truncate(text, 24000)}` })
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, text: `spawn failed: ${err.message}` })
    })
  })
}

const MAX_FETCH_BYTES = 1_000_000

async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  while (bytes < maxBytes) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    text += decoder.decode(value, { stream: true })
  }
  await reader.cancel().catch(() => undefined)
  return bytes >= maxBytes ? `${text}\n… response truncated at ${maxBytes} bytes` : text
}

export async function executeTool(name: string, rawArgs: string, ctx: ToolContext): Promise<ToolResult> {
  let args: Record<string, unknown>
  try {
    const parsed = rawArgs.trim() ? JSON.parse(rawArgs) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('arguments must be an object')
    args = parsed
  } catch {
    return { ok: false, text: `Invalid JSON arguments: ${rawArgs.slice(0, 200)}` }
  }

  const policy = toolPolicy(ctx.agent, name)
  if (!policy.allowed) {
    return { ok: false, text: `Tool "${name}" is blocked by the "${ctx.agent.permission}" permission profile.` }
  }

  const root = ctx.agent.workspace
  const full = ctx.agent.permission === 'full'

  // Resolve every target before asking, so the approval shows the real path and cwd.
  let resolvedPath: string | undefined
  let resolvedCwd: string | undefined
  try {
    if (name === 'list_dir') resolvedPath = resolveInside(root, String(args.path ?? '.'), full)
    if (name === 'read_file') resolvedPath = resolveInside(root, String(args.path ?? '.'), full)
    if (name === 'write_file') resolvedPath = resolveInside(root, String(args.path ?? ''), full)
    if (name === 'run_command') resolvedCwd = resolveInside(root, String(args.cwd ?? '.'), full)
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) }
  }

  if (policy.needsApproval) {
    const detail =
      name === 'write_file'
        ? `${resolvedPath}\n\n${String(args.content ?? '').length} characters`
        : name === 'run_command'
          ? `cwd: ${resolvedCwd}\n$ ${String(args.command ?? '')}`
          : JSON.stringify(args, null, 2).slice(0, 800)
    const allowed = await ctx.approve({
      kind: name === 'run_command' ? 'command' : name === 'web_fetch' ? 'network' : name === 'write_file' ? 'write' : 'tool',
      title: `${ctx.agent.name} wants to run ${name}`,
      detail
    })
    if (!allowed) return { ok: false, text: 'The user denied this tool call.' }
  }

  try {
    switch (name) {
      case 'list_dir': {
        const dir = resolvedPath!
        const entries = await fs.readdir(dir, { withFileTypes: true })
        const rows = entries
          .filter((e) => e.name !== 'node_modules' && e.name !== '.git')
          .map((e) => `${e.isDirectory() ? 'dir ' : 'file'}  ${e.name}`)
          .sort()
        return { ok: true, text: `${dir}\n${rows.join('\n') || '(empty)'}` }
      }
      case 'read_file': {
        const file = resolvedPath!
        const stat = await fs.stat(file)
        if (stat.size > 2_000_000) return { ok: false, text: `File too large (${stat.size} bytes)` }
        const raw = await fs.readFile(file, 'utf8')
        const lines = raw.split('\n')
        const start = Math.min(lines.length, Math.max(1, Number(args.start_line) || 1))
        const requestedEnd = Number(args.end_line)
        const end = Number.isFinite(requestedEnd)
          ? Math.min(lines.length, Math.max(start, requestedEnd))
          : Math.min(lines.length, start + 399)
        const slice = lines
          .slice(start - 1, end)
          .map((line, i) => `${start + i}: ${line}`)
          .join('\n')
        return { ok: true, text: `${file} (lines ${start}-${end})\n${truncate(slice, 30000)}` }
      }
      case 'write_file': {
        const file = resolvedPath!
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, String(args.content ?? ''), 'utf8')
        return { ok: true, text: `Wrote ${file} (${String(args.content ?? '').length} chars)` }
      }
      case 'run_command': {
        const cwd = resolvedCwd!
        await fs.mkdir(cwd, { recursive: true })
        return await runCommand(String(args.command), cwd, ctx.signal)
      }
      case 'web_fetch': {
        const url = String(args.url)
        if (!/^https?:\/\//i.test(url)) return { ok: false, text: 'Only http(s) URLs are supported.' }
        const res = await fetch(url, {
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20000)]),
          headers: { 'user-agent': 'Kawan/0.1' }
        })
        const body = await readLimited(res, MAX_FETCH_BYTES)
        return { ok: res.ok, text: truncate(stripHtml(body), 24000) }
      }
      default:
        return { ok: false, text: `Unknown tool: ${name}` }
    }
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) }
  }
}
