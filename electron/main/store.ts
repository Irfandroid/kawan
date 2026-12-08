import { app, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { openKey, sealKey, type SecretCodec } from './secret'
import { pickChatModel } from './models'
import type {
  Agent,
  Automation,
  ChatMessage,
  ProviderConfig,
  Session,
  Settings,
  Skill
} from '@shared/types'

export function dataDir(): string {
  return process.env.KAWAN_DATA || app.getPath('userData')
}

export function workspaceRoot(): string {
  return path.join(dataDir(), 'workspaces')
}

function file(name: string): string {
  return path.join(dataDir(), name)
}

async function readJson<T>(name: string, fallback: T): Promise<T> {
  const target = file(name)
  let raw: string
  try {
    raw = await fs.readFile(target, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error(`[store] cannot read ${target}: ${err instanceof Error ? err.message : String(err)}`)
    }
    return fallback
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    // Keep the broken file for inspection instead of letting the next save overwrite it.
    const backup = `${target}.corrupt-${Date.now()}`
    await fs.rename(target, backup).catch(() => undefined)
    console.error(`[store] ${target} was not valid JSON; moved to ${backup}`)
    return fallback
  }
}

/** Serialize read-modify-write cycles per file so concurrent updates cannot drop entries. */
const locks = new Map<string, Promise<unknown>>()

function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const run = previous.then(fn, fn)
  locks.set(
    key,
    run.catch(() => undefined)
  )
  return run
}

/** Write via temp file + rename so a crash never leaves half a JSON file behind. */
export async function writeJson(name: string, data: unknown): Promise<void> {
  await fs.mkdir(dataDir(), { recursive: true })
  const target = file(name)
  const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmp, target)
}

const DEFAULT_PROVIDERS: ProviderConfig[] = [
  { id: 'ollama', name: 'Ollama (local)', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' },
  { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1' },
  { id: 'openrouter', name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'lmstudio', name: 'LM Studio', kind: 'openai', baseUrl: 'http://127.0.0.1:1234/v1' },
  { id: 'xai', name: 'xAI', kind: 'openai', baseUrl: 'https://api.x.ai/v1' }
]

const keychain: SecretCodec = {
  get available() {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  },
  encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64'))
}

export async function getSettings(): Promise<Settings> {
  const s = await readJson<Partial<Settings>>('settings.json', {})
  const providers = (s.providers?.length ? s.providers : DEFAULT_PROVIDERS).map((provider) => ({
    ...provider,
    apiKey: openKey(provider.apiKey, keychain)
  }))
  return {
    providers,
    mcpServers: s.mcpServers ?? [],
    defaultProviderId: s.defaultProviderId ?? providers[0].id,
    defaultModel: s.defaultModel ?? ''
  }
}

export async function saveSettings(next: Settings): Promise<Settings> {
  const sealed: Settings = {
    ...next,
    providers: next.providers.map((provider) => ({ ...provider, apiKey: sealKey(provider.apiKey, keychain) }))
  }
  await writeJson('settings.json', sealed)
  return next
}

export async function listAgents(): Promise<Agent[]> {
  return readJson<Agent[]>('agents.json', [])
}

export async function upsertAgent(agent: Agent): Promise<Agent> {
  await withLock('agents.json', async () => {
    const agents = await listAgents()
    const index = agents.findIndex((a) => a.id === agent.id)
    if (index >= 0) agents[index] = agent
    else agents.push(agent)
    await writeJson('agents.json', agents)
  })
  return agent
}

export async function removeAgentRecord(id: string): Promise<void> {
  await withLock('agents.json', async () => {
    const agents = await listAgents()
    await writeJson('agents.json', agents.filter((a) => a.id !== id))
  })
}

export async function getAgent(id: string): Promise<Agent | undefined> {
  return (await listAgents()).find((a) => a.id === id)
}

export async function listSessions(agentId?: string): Promise<Session[]> {
  const all = await readJson<Session[]>('sessions.json', [])
  return all
    .filter((s) => !agentId || s.agentId === agentId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function removeSessionRecord(id: string): Promise<void> {
  await withLock('sessions.json', async () => {
    const all = await listSessions()
    await writeJson('sessions.json', all.filter((session) => session.id !== id))
  })
}

export async function upsertSession(session: Session): Promise<Session> {
  await withLock('sessions.json', async () => {
    const all = await listSessions()
    const i = all.findIndex((s) => s.id === session.id)
    if (i >= 0) all[i] = session
    else all.push(session)
    await writeJson('sessions.json', all)
  })
  return session
}

function messagesFile(sessionId: string): string {
  return file(path.join('messages', `${sessionId}.jsonl`))
}

export async function readMessages(sessionId: string): Promise<ChatMessage[]> {
  let raw: string
  try {
    raw = await fs.readFile(messagesFile(sessionId), 'utf8')
  } catch {
    return []
  }
  const messages: ChatMessage[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      messages.push(JSON.parse(line) as ChatMessage)
    } catch {
      // Skip a torn line instead of dropping the whole transcript.
    }
  }
  return messages
}

export async function appendMessage(sessionId: string, message: ChatMessage): Promise<void> {
  const target = messagesFile(sessionId)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.appendFile(target, `${JSON.stringify(message)}\n`, 'utf8')
}

export async function replaceMessages(sessionId: string, messages: ChatMessage[]): Promise<void> {
  const target = messagesFile(sessionId)
  await fs.mkdir(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  await fs.writeFile(tmp, messages.map((m) => `${JSON.stringify(m)}\n`).join(''), 'utf8')
  await fs.rename(tmp, target)
}

export async function deleteSessionData(sessionId: string): Promise<void> {
  await fs.rm(messagesFile(sessionId), { force: true })
}

export async function listAutomations(): Promise<Automation[]> {
  return readJson<Automation[]>('automations.json', [])
}

export async function upsertAutomation(item: Automation): Promise<Automation[]> {
  return withLock('automations.json', async () => {
    const items = await listAutomations()
    const index = items.findIndex((a) => a.id === item.id)
    if (index >= 0) items[index] = item
    else items.push(item)
    await writeJson('automations.json', items)
    return items
  })
}

export async function removeAutomationRecord(id: string): Promise<void> {
  await withLock('automations.json', async () => {
    const items = await listAutomations()
    await writeJson('automations.json', items.filter((a) => a.id !== id))
  })
}

export async function patchAutomation(id: string, patch: Partial<Automation>): Promise<void> {
  await withLock('automations.json', async () => {
    const items = await listAutomations()
    const index = items.findIndex((a) => a.id === id)
    if (index < 0) return
    items[index] = { ...items[index], ...patch }
    await writeJson('automations.json', items)
  })
}

export function skillsDir(): string {
  return path.join(dataDir(), 'skills')
}

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  if (!raw.startsWith('---')) return { meta: {}, body: raw }
  const end = raw.indexOf('\n---', 3)
  if (end < 0) return { meta: {}, body: raw }
  const meta: Record<string, string> = {}
  for (const line of raw.slice(3, end).split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '')
  }
  return { meta, body: raw.slice(end + 4).trimStart() }
}

export async function listSkills(): Promise<Skill[]> {
  const root = skillsDir()
  await fs.mkdir(root, { recursive: true })
  const entries = await fs.readdir(root, { withFileTypes: true })
  const skills: Skill[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    try {
      const raw = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8')
      const { meta, body } = parseFrontmatter(raw)
      skills.push({
        id: entry.name,
        name: meta.name || entry.name,
        description: meta.description || '',
        body,
        dir
      })
    } catch {
      // folder without SKILL.md: not a skill
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

export async function ensureSkillScaffold(id: string, name: string): Promise<Skill> {
  const dir = path.join(skillsDir(), id)
  await fs.mkdir(dir, { recursive: true })
  const target = path.join(dir, 'SKILL.md')
  const exists = await fs
    .readFile(target, 'utf8')
    .then(() => true)
    .catch(() => false)
  if (!exists) {
    await fs.writeFile(
      target,
      `---\nname: ${name}\ndescription: Describe when this skill applies.\n---\n\n# ${name}\n\nWrite the instructions the agent should follow here.\n`,
      'utf8'
    )
  }
  return { id, name, description: 'Describe when this skill applies.', body: '', dir }
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`
}

async function detectLocalModel(settings: Settings): Promise<string> {
  if (settings.defaultModel) return settings.defaultModel
  const ollama = settings.providers.find((p) => p.kind === 'ollama')
  if (!ollama) return ''
  try {
    const res = await fetch(`${ollama.baseUrl.replace(/\/+$/, '')}/api/tags`, { signal: AbortSignal.timeout(1500) })
    if (!res.ok) return ''
    const json: any = await res.json()
    return pickChatModel((json.models ?? []).map((model: any) => String(model.name ?? '')))
  } catch {
    return ''
  }
}

export async function ensureDefaults(): Promise<void> {
  await fs.mkdir(dataDir(), { recursive: true })
  await fs.mkdir(skillsDir(), { recursive: true })
  await fs.mkdir(workspaceRoot(), { recursive: true })
  const settingsPath = file('settings.json')
  const hasSettings = await fs
    .access(settingsPath)
    .then(() => true)
    .catch(() => false)
  // Only write on first run: rewriting at startup would erase keys the keychain failed to decrypt.
  if (!hasSettings) {
    const settings = await getSettings()
    const detected = await detectLocalModel(settings)
    if (detected) settings.defaultModel = detected
    await saveSettings(settings)
  }
  const settings = await getSettings()
  const agents = await listAgents()
  if (agents.length === 0) {
    const ws = path.join(workspaceRoot(), 'atlas')
    await fs.mkdir(ws, { recursive: true })
    const agent: Agent = {
      id: newId('agt'),
      name: 'Atlas',
      emoji: '🛰️',
      color: '#7cf5c0',
      instructions:
        'You are Atlas, a careful engineering teammate. Read files before changing them, keep diffs small, and state what you verified.',
      providerId: settings.providers[0].id,
      model: settings.defaultModel,
      workspace: ws,
      permission: 'workspace',
      skills: [],
      temperature: 0.4,
      autoApprove: false,
      createdAt: Date.now()
    }
    await upsertAgent(agent)
  }
}

