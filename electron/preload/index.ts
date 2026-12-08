import { contextBridge, ipcRenderer } from 'electron'
import type {
  Agent,
  Automation,
  ChatEvent,
  ChatMessage,
  McpServerConfig,
  ModelInfo,
  ProviderConfig,
  Session,
  Settings,
  Skill,
  ToolSpec
} from '@shared/types'

const invoke = ipcRenderer.invoke.bind(ipcRenderer)

export interface McpRefresh {
  tools: ToolSpec[]
  errors: Array<{ server: string; message: string }>
}

export interface TreeNode {
  name: string
  path: string
  type: 'dir' | 'file'
  size?: number
  children?: TreeNode[]
}

const api = {
  settings: {
    get: (): Promise<Settings> => invoke('settings:get'),
    save: (next: Settings): Promise<Settings> => invoke('settings:save', next)
  },
  agents: {
    list: (): Promise<Agent[]> => invoke('agents:list'),
    create: (agent: Omit<Agent, 'id' | 'createdAt'>): Promise<Agent> => invoke('agents:create', agent),
    save: (agent: Agent): Promise<Agent> => invoke('agents:save', agent),
    remove: (id: string): Promise<boolean> => invoke('agents:remove', id)
  },
  sessions: {
    list: (agentId?: string): Promise<Session[]> => invoke('sessions:list', agentId),
    create: (agentId: string, title?: string): Promise<Session> => invoke('sessions:create', agentId, title),
    remove: (id: string): Promise<boolean> => invoke('sessions:remove', id)
  },
  chat: {
    history: (sessionId: string): Promise<ChatMessage[]> => invoke('chat:history', sessionId),
    send: (sessionId: string, text: string, attachments?: ChatMessage['attachments']): Promise<{ ok: boolean; error?: string }> =>
      invoke('chat:send', sessionId, text, attachments ?? []),
    cancel: (sessionId: string): Promise<boolean> => invoke('chat:cancel', sessionId),
    compact: (sessionId: string): Promise<{ ok: boolean; error?: string }> => invoke('chat:compact', sessionId),
    onEvent: (cb: (event: ChatEvent) => void): (() => void) => {
      const handler = (_e: unknown, event: ChatEvent): void => cb(event)
      ipcRenderer.on('chat:event', handler)
      return () => ipcRenderer.removeListener('chat:event', handler)
    }
  },
  models: {
    list: (providerId: string): Promise<ModelInfo[]> => invoke('models:list', providerId),
    test: (provider: ProviderConfig): Promise<{ ok: boolean; message: string }> => invoke('providers:test', provider)
  },
  fs: {
    list: (agentId: string): Promise<TreeNode[]> => invoke('fs:list', agentId),
    read: (agentId: string, rel: string): Promise<string> => invoke('fs:read', agentId, rel),
    write: (agentId: string, rel: string, content: string): Promise<boolean> => invoke('fs:write', agentId, rel, content),
    reveal: (agentId: string): Promise<boolean> => invoke('fs:reveal', agentId),
    pickDir: (current?: string): Promise<string | null> => invoke('fs:pickDir', current)
  },
  skills: {
    list: (): Promise<Skill[]> => invoke('skills:list'),
    create: (name: string): Promise<Skill> => invoke('skills:create', name),
    open: (id?: string): Promise<boolean> => invoke('skills:open', id)
  },
  mcp: {
    refresh: (): Promise<McpRefresh> => invoke('mcp:refresh'),
    save: (servers: McpServerConfig[]): Promise<McpRefresh> => invoke('mcp:save', servers)
  },
  automations: {
    list: (): Promise<Automation[]> => invoke('automations:list'),
    save: (item: Automation): Promise<Automation[]> => invoke('automations:save', item),
    run: (item: Automation): Promise<{ ok: boolean; error?: string; sessionId?: string }> => invoke('automations:run', item),
    remove: (id: string): Promise<boolean> => invoke('automations:remove', id)
  },
  approval: {
    respond: (id: string, allowed: boolean): Promise<boolean> => invoke('approval:respond', id, allowed)
  },
  app: {
    info: (): Promise<{ version: string; dataDir: string; platform: string }> => invoke('app:info'),
    openData: (): Promise<boolean> => invoke('app:openData')
  }
}

export type KawanApi = typeof api

contextBridge.exposeInMainWorld('kawan', api)
