import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type {
  Agent,
  Attachment,
  Automation,
  ChatEvent,
  ChatMessage,
  McpServerConfig,
  Permission,
  ProviderConfig,
  Session,
  Settings,
  ToolSpec
} from '@shared/types'
import {
  deleteSessionData,
  ensureDefaults,
  ensureSkillScaffold,
  getAgent,
  getSettings,
  listAgents,
  listAutomations,
  listSessions,
  listSkills,
  newId,
  readMessages,
  removeAgentRecord,
  removeAutomationRecord,
  removeSessionRecord,
  patchAutomation,
  saveSettings,
  skillsDir,
  upsertAgent,
  upsertAutomation,
  upsertSession,
  workspaceRoot,
  dataDir
} from './store'
import { listModels, testProvider } from './providers'
import { BUILTIN_TOOLS } from './tools'
import { mcpManager } from './mcp'
import { ChatRunner } from './chat'
import { AutomationScheduler } from './automations'
import { resolveInside } from './paths'
import { assertText, assertHttpUrl, validateSettings } from './validate'

const pendingApprovals = new Map<string, (allowed: boolean) => void>()
let mcpTools: ToolSpec[] = []

const SESSION_ID = /^ses_[a-z0-9]{4,32}$/
const AGENT_ID = /^agt_[a-z0-9]{4,32}$/
const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const AUTOMATION_ID = /^auto_[a-z0-9]{4,32}$/
const PERMISSIONS: Permission[] = ['read-only', 'workspace', 'full']

function assertId(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid ${label}`)
  return value
}

async function workspaceOf(agentId: unknown): Promise<string> {
  const agent = await getAgent(assertId(agentId, AGENT_ID, 'agent id'))
  if (!agent) throw new Error('Agent not found')
  return agent.workspace
}

export function broadcast(event: ChatEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('chat:event', event)
  }
}

async function requestApproval(
  detail: { kind: 'command' | 'write' | 'network' | 'tool'; title: string; detail: string },
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) return false
  const id = newId('apr')
  broadcast({ type: 'approval', request: { id, ...detail } })
  return new Promise<boolean>((resolve) => {
    let timer: NodeJS.Timeout
    const settle = (allowed: boolean): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (!pendingApprovals.delete(id)) return
      broadcast({ type: 'approval-done', id, allowed })
      resolve(allowed)
    }
    const onAbort = (): void => settle(false)
    pendingApprovals.set(id, settle)
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => settle(false), 180_000)
  })
}

let chatRunner: ChatRunner
let scheduler: AutomationScheduler

export interface McpRefreshResult {
  tools: ToolSpec[]
  errors: Array<{ server: string; message: string }>
}

export async function refreshMcp(): Promise<McpRefreshResult> {
  const settings = await getSettings()
  const result = await mcpManager.refresh(settings.mcpServers)
  mcpTools = result.tools
  return result
}

export function registerIpc(): void {
  chatRunner = new ChatRunner({
    emit: broadcast,
    approve: (_agent, detail, signal) => requestApproval(detail, signal),
    tools: () => [...BUILTIN_TOOLS, ...mcpTools],
    providers: async () => (await getSettings()).providers
  })

  scheduler = new AutomationScheduler(async (item) => {
    const agent = await getAgent(item.agentId)
    if (!agent) throw new Error('Agent not found')
    const session: Session = {
      id: newId('ses'),
      agentId: agent.id,
      title: `${item.name} · ${new Date().toLocaleTimeString()}`,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    await upsertSession(session)
    const result = await chatRunner.send(session.id, item.prompt)
    if (!result.ok) throw new Error(result.error)
  })
  scheduler.start()

  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:save', async (_e, next: Settings) => {
    const saved = await saveSettings(validateSettings(next))
    return saved
  })

  ipcMain.handle('agents:list', () => listAgents())
  ipcMain.handle('agents:save', async (_e, agent: Agent) => {
    if (!PERMISSIONS.includes(agent.permission)) throw new Error('Invalid permission profile')
    const workspace = assertText(agent.workspace, 'workspace', 4000)
    if (!path.isAbsolute(workspace)) throw new Error('Workspace must be an absolute path')
    const clean: Agent = {
      ...agent,
      id: assertId(agent.id, AGENT_ID, 'agent id'),
      name: assertText(agent.name, 'agent name', 200),
      model: assertText(agent.model ?? '', 'model', 300),
      instructions: assertText(agent.instructions ?? '', 'instructions'),
      permission: agent.permission,
      workspace,
      skills: Array.isArray(agent.skills) ? agent.skills.map((id) => assertText(id, 'skill id', 100)) : [],
      temperature: Number.isFinite(agent.temperature) ? Math.min(2, Math.max(0, agent.temperature)) : 0.4,
      autoApprove: Boolean(agent.autoApprove)
    }
    await fs.mkdir(workspace, { recursive: true })
    await upsertAgent(clean)
    return clean
  })
  ipcMain.handle('agents:create', async (_e, agent: Omit<Agent, 'id' | 'createdAt'>) => {
    if (!PERMISSIONS.includes(agent.permission)) throw new Error('Invalid permission profile')
    const workspace = assertText(agent.workspace, 'workspace', 4000)
    if (!path.isAbsolute(workspace)) throw new Error('Workspace must be an absolute path')
    const created: Agent = {
      ...agent,
      id: newId('agt'),
      createdAt: Date.now(),
      name: assertText(agent.name, 'agent name', 200),
      model: assertText(agent.model ?? '', 'model', 300),
      instructions: assertText(agent.instructions ?? '', 'instructions'),
      workspace,
      skills: Array.isArray(agent.skills) ? agent.skills : [],
      temperature: Number.isFinite(agent.temperature) ? Math.min(2, Math.max(0, agent.temperature)) : 0.4,
      autoApprove: Boolean(agent.autoApprove)
    }
    await fs.mkdir(workspace, { recursive: true })
    await upsertAgent(created)
    return created
  })
  ipcMain.handle('agents:remove', async (_e, id: string) => {
    const agentId = assertId(id, AGENT_ID, 'agent id')
    await removeAgentRecord(agentId)
    const all = await listSessions()
    const doomed = all.filter((s) => s.agentId === agentId)
    await Promise.all(doomed.map((s) => chatRunner.stop(s.id)))
    for (const s of doomed) await deleteSessionData(s.id)
    for (const s of doomed) await removeSessionRecord(s.id)
    const automations = await listAutomations()
    for (const item of automations.filter((a) => a.agentId === agentId)) {
      await removeAutomationRecord(item.id)
    }
    return true
  })

  ipcMain.handle('sessions:list', (_e, agentId?: string) => listSessions(agentId ? assertId(agentId, AGENT_ID, 'agent id') : undefined))
  ipcMain.handle('sessions:create', async (_e, agentId: string, title?: string) => {
    const owner = assertId(agentId, AGENT_ID, 'agent id')
    const agent = await getAgent(owner)
    if (!agent) throw new Error('Agent not found')
    const session: Session = {
      id: newId('ses'),
      agentId: owner,
      title: title ? assertText(title, 'title', 200) : 'New chat',
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    await upsertSession(session)
    return session
  })
  ipcMain.handle('sessions:remove', async (_e, id: string) => {
    const sessionId = assertId(id, SESSION_ID, 'session id')
    await chatRunner.stop(sessionId)
    await removeSessionRecord(sessionId)
    await deleteSessionData(sessionId)
    return true
  })

  ipcMain.handle('chat:history', (_e, sessionId: string) => readMessages(assertId(sessionId, SESSION_ID, 'session id')))
  ipcMain.handle('chat:send', async (_e, sessionId: string, text: string, attachments: Attachment[]) => {
    const id = assertId(sessionId, SESSION_ID, 'session id')
    if (!Array.isArray(attachments) || attachments.length > 10) throw new Error('Too many attachments')
    let total = 0
    const clean: Attachment[] = attachments.map((attachment) => {
      const data = assertText(attachment?.data, 'attachment data', 16_000_000)
      total += data.length
      return {
        name: assertText(attachment?.name, 'attachment name', 300),
        kind: attachment?.kind === 'image' ? 'image' : 'text',
        mime: assertText(attachment?.mime ?? 'application/octet-stream', 'attachment type', 200),
        data,
        size: Number.isFinite(attachment?.size) ? Number(attachment.size) : data.length
      }
    })
    if (total > 32_000_000) throw new Error('Attachments are too large in total')
    return chatRunner.send(id, assertText(text, 'message', 200_000), clean)
  })
  ipcMain.handle('chat:cancel', (_e, sessionId: string) => chatRunner.cancel(assertId(sessionId, SESSION_ID, 'session id')))
  ipcMain.handle('chat:compact', (_e, sessionId: string) => chatRunner.compact(assertId(sessionId, SESSION_ID, 'session id')))

  ipcMain.handle('models:list', async (_e, providerId: string) => {
    const settings = await getSettings()
    const provider = settings.providers.find((p: ProviderConfig) => p.id === providerId)
    if (!provider) return []
    try {
      return await listModels(provider)
    } catch {
      return []
    }
  })
  ipcMain.handle('providers:test', async (_e, provider: ProviderConfig) => {
    if (!provider || typeof provider !== 'object') return { ok: false, message: 'Invalid provider' }
    const clean: ProviderConfig = {
      id: assertText(provider.id, 'provider id', 100),
      name: assertText(provider.name ?? 'Provider', 'provider name', 200),
      kind: provider.kind === 'ollama' ? 'ollama' : 'openai',
      baseUrl: assertHttpUrl(provider.baseUrl),
      apiKey: provider.apiKey ? assertText(provider.apiKey, 'api key', 4000) : undefined
    }
    return testProvider(clean)
  })

  ipcMain.handle('fs:list', async (_e, agentId: string) => {
    const workspace = await workspaceOf(agentId)
    await fs.mkdir(workspace, { recursive: true })
    return readTree(workspace, workspace, 0, { remaining: 3000 })
  })
  ipcMain.handle('fs:read', async (_e, agentId: string, rel: string) => {
    const workspace = await workspaceOf(agentId)
    const file = resolveInside(workspace, assertText(rel, 'path', 4000))
    const stat = await fs.stat(file)
    if (stat.size > 1_000_000) throw new Error('File is larger than 1 MB')
    return fs.readFile(file, 'utf8')
  })
  ipcMain.handle('fs:write', async (_e, agentId: string, rel: string, content: string) => {
    const workspace = await workspaceOf(agentId)
    const file = resolveInside(workspace, assertText(rel, 'path', 4000))
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, assertText(content, 'content', 2_000_000), 'utf8')
    return true
  })
  ipcMain.handle('fs:reveal', async (_e, agentId: string) => {
    const workspace = await workspaceOf(agentId)
    await shell.openPath(workspace)
    return true
  })
  ipcMain.handle('fs:pickDir', async (_e, current?: string) => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: typeof current === 'string' && path.isAbsolute(current) ? current : workspaceRoot()
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('skills:list', () => listSkills())
  ipcMain.handle('skills:create', async (_e, name: string) => {
    const label = assertText(name, 'skill name', 100).trim()
    if (!label) throw new Error('Skill name is required')
    const id = label.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || `skill-${Date.now().toString(36)}`
    if (!SKILL_ID.test(id)) throw new Error('Skill name must start with a letter or number')
    return ensureSkillScaffold(id, label)
  })
  ipcMain.handle('skills:open', async (_e, id?: string) => {
    const dir = id ? path.join(skillsDir(), assertId(id, SKILL_ID, 'skill id')) : skillsDir()
    await fs.mkdir(dir, { recursive: true })
    await shell.openPath(dir)
    return true
  })

  ipcMain.handle('mcp:refresh', () => refreshMcp())
  ipcMain.handle('mcp:save', async (_e, servers: McpServerConfig[]) => {
    const settings = await getSettings()
    const next = validateSettings({ ...settings, mcpServers: Array.isArray(servers) ? servers : [] })
    await saveSettings(next)
    return refreshMcp()
  })

  ipcMain.handle('automations:list', () => listAutomations())
  ipcMain.handle('automations:save', async (_e, item: Automation) => {
    assertId(item.id, AUTOMATION_ID, 'automation id')
    const agent = await getAgent(assertId(item.agentId, AGENT_ID, 'agent id'))
    if (!agent) throw new Error('Agent not found')
    const clean: Automation = {
      ...item,
      name: assertText(item.name, 'name', 200),
      prompt: assertText(item.prompt, 'prompt', 20_000),
      everyMinutes: item.everyMinutes ? Math.max(1, Math.min(10_080, Number(item.everyMinutes))) : undefined,
      dailyAt: item.dailyAt ? assertText(item.dailyAt, 'daily time', 5) : undefined,
      enabled: Boolean(item.enabled)
    }
    const items = await upsertAutomation(clean)
    return items
  })
  ipcMain.handle('automations:run', async (_e, item: Automation) => {
    const agent = await getAgent(assertId(item.agentId, AGENT_ID, 'agent id'))
    if (!agent) return { ok: false, error: 'Agent not found' }
    const session: Session = {
      id: newId('ses'),
      agentId: agent.id,
      title: `${assertText(item.name, 'name', 200)} · manual`,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    await upsertSession(session)
    const result = await chatRunner.send(session.id, assertText(item.prompt, 'prompt', 20_000))
    await patchAutomation(item.id, { lastRun: Date.now(), lastStatus: result.ok ? 'ok' : `error: ${result.error}`.slice(0, 200) })
    return { ...result, sessionId: session.id }
  })
  ipcMain.handle('automations:remove', async (_e, id: string) => {
    await removeAutomationRecord(assertId(id, AUTOMATION_ID, 'automation id'))
    return true
  })

  ipcMain.handle('approval:respond', (_e, id: string, allowed: boolean) => {
    const settle = pendingApprovals.get(id)
    if (!settle) return false
    settle(Boolean(allowed))
    return true
  })

  ipcMain.handle('app:info', async () => ({
    version: app.getVersion(),
    dataDir: dataDir(),
    platform: process.platform
  }))
  ipcMain.handle('app:openData', async () => {
    await shell.openPath(dataDir())
    return true
  })
}

interface TreeNode {
  name: string
  path: string
  type: 'dir' | 'file'
  size?: number
  children?: TreeNode[]
}

interface TreeBudget {
  remaining: number
}

async function readTree(root: string, current: string, depth: number, budget: TreeBudget): Promise<TreeNode[]> {
  if (depth > 6 || budget.remaining <= 0) return []
  const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
  const visible = entries
    .filter((e) => !['node_modules', '.git', 'dist', 'out', 'release'].includes(e.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, 120)
  const nodes: TreeNode[] = []
  for (const entry of visible) {
    if (budget.remaining <= 0) break
    budget.remaining -= 1
    const abs = path.join(current, entry.name)
    const rel = path.relative(root, abs).replace(/\\/g, '/')
    if (entry.isDirectory()) {
      nodes.push({ name: entry.name, path: rel, type: 'dir', children: await readTree(root, abs, depth + 1, budget) })
    } else {
      const stat = await fs.stat(abs).catch(() => null)
      nodes.push({ name: entry.name, path: rel, type: 'file', size: stat?.size })
    }
  }
  return nodes
}
