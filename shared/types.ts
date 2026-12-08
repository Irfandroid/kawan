export type Permission = 'read-only' | 'workspace' | 'full'

export interface ProviderConfig {
  id: string
  name: string
  kind: 'openai' | 'ollama'
  baseUrl: string
  apiKey?: string
}

export interface McpServerConfig {
  id: string
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  enabled: boolean
}

export interface Agent {
  id: string
  name: string
  emoji: string
  color: string
  instructions: string
  providerId: string
  model: string
  workspace: string
  permission: Permission
  skills: string[]
  temperature: number
  autoApprove: boolean
  createdAt: number
}

export interface Session {
  id: string
  agentId: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface Attachment {
  name: string
  kind: 'text' | 'image'
  mime: string
  data: string
  size: number
}

export interface ToolCall {
  id: string
  name: string
  args: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  createdAt: number
  toolCalls?: ToolCall[]
  toolCallId?: string
  name?: string
  attachments?: Attachment[]
  error?: string
  model?: string
  usage?: { input?: number; output?: number }
}

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
  source: 'builtin' | 'mcp'
}

export interface Skill {
  id: string
  name: string
  description: string
  body: string
  dir: string
}

export interface Automation {
  id: string
  name: string
  agentId: string
  prompt: string
  everyMinutes?: number
  dailyAt?: string
  enabled: boolean
  lastRun?: number
  lastStatus?: string
  createdAt: number
}

export interface Settings {
  providers: ProviderConfig[]
  mcpServers: McpServerConfig[]
  defaultProviderId: string
  defaultModel: string
}

export interface ApprovalRequest {
  id: string
  kind: 'command' | 'write' | 'network' | 'tool'
  title: string
  detail: string
}

export type ChatEvent =
  | { type: 'start'; sessionId: string; messageId: string }
  | { type: 'delta'; sessionId: string; messageId: string; text: string }
  | { type: 'tool-start'; sessionId: string; call: { id: string; name: string; args: string } }
  | { type: 'tool-result'; sessionId: string; callId: string; name: string; result: string; ok: boolean }
  | { type: 'done'; sessionId: string; messageId: string; text: string; usage?: { input?: number; output?: number } }
  | { type: 'error'; sessionId: string; messageId: string; error: string }
  | { type: 'title'; sessionId: string; title: string }
  | { type: 'approval'; request: ApprovalRequest }
  | { type: 'approval-done'; id: string; allowed: boolean }

export interface ModelInfo {
  id: string
  label: string
}
