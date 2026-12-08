import { randomUUID } from 'node:crypto'
import type { Agent, Attachment, ChatEvent, ChatMessage, ProviderConfig, Session, ToolCall, ToolSpec } from '@shared/types'
import {
  appendMessage,
  getAgent,
  listSkills,
  listSessions,
  readMessages,
  replaceMessages,
  upsertSession
} from './store'
import { streamChat } from './providers'
import { executeTool, toolPolicy } from './tools'
import { mcpManager } from './mcp'
import type { ProviderMessage } from './protocol'
import { truncate } from './paths'
import { deriveTitle } from './title'
import { canceledToolMessages, compactionTail } from './history'

export interface RunDeps {
  emit: (event: ChatEvent) => void
  approve: (
    agent: Agent,
    detail: { kind: 'command' | 'write' | 'network' | 'tool'; title: string; detail: string },
    signal?: AbortSignal
  ) => Promise<boolean>
  tools: () => ToolSpec[]
  providers: () => Promise<ProviderConfig[]>
}

const MAX_STEPS = 8

export function buildSystemPrompt(agent: Agent, skills: { name: string; body: string }[]): string {
  const profile =
    agent.permission === 'read-only'
      ? 'You may inspect files but must not write, run commands, or change the system.'
      : agent.permission === 'workspace'
        ? 'You may read and write inside the workspace. Commands, network access and writes outside the workspace need the user to approve.'
        : 'You may read and write anywhere. Commands still need user approval unless auto-approve is on.'
  const skillBlock = skills.length
    ? `\n\nActive skills:\n${skills.map((s) => `## ${s.name}\n${truncate(s.body, 4000)}`).join('\n\n')}`
    : ''
  return `You are ${agent.name}, a persistent AI teammate running in the Kawan desktop app.

Workspace: ${agent.workspace}
Permission profile: ${agent.permission}
${profile}

Rules:
- Inspect before you change: list and read files before editing.
- Keep changes small and explain what you verified.
- Use tools when you need real file or command output; never invent it.
- When a tool fails or the user denies it, say so plainly and continue with what you can do.

${agent.instructions || ''}${skillBlock}`
}

function toProviderMessages(messages: ChatMessage[], system: string): ProviderMessage[] {
  const out: ProviderMessage[] = [{ role: 'system', content: system }]
  for (const m of messages) {
    if (m.role === 'user') {
      const textParts = [m.content]
      const images: string[] = []
      for (const att of m.attachments ?? []) {
        if (att.kind === 'image') images.push(`data:${att.mime};base64,${att.data}`)
        else textParts.push(`\n\n--- ${att.name} ---\n${truncate(att.data, 20000)}`)
      }
      out.push({ role: 'user', content: textParts.filter(Boolean).join(''), images })
      continue
    }
    if (m.role === 'assistant') {
      out.push({ role: 'assistant', content: m.content, toolCalls: m.toolCalls })
      continue
    }
    out.push({ role: 'tool', content: m.content, toolCallId: m.toolCallId, toolName: m.name })
  }
  return out
}

export class ChatRunner {
  private active = new Map<string, AbortController>()
  private runs = new Map<string, Promise<void>>()

  constructor(private deps: RunDeps) {}

  isRunning(sessionId: string): boolean {
    return this.active.has(sessionId)
  }

  cancel(sessionId: string): boolean {
    const controller = this.active.get(sessionId)
    if (!controller) return false
    controller.abort()
    return true
  }

  /** Cancel and wait (bounded) so callers can delete a transcript without it being recreated. */
  async stop(sessionId: string): Promise<void> {
    this.cancel(sessionId)
    const run = this.runs.get(sessionId)
    if (!run) return
    await Promise.race([run.catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, 5000))])
  }

  async send(sessionId: string, text: string, attachments: Attachment[] = []): Promise<{ ok: boolean; error?: string }> {
    if (!text.trim() && attachments.length === 0) return { ok: false, error: 'Message is empty.' }
    if (this.active.has(sessionId)) return { ok: false, error: 'This chat is already running.' }
    // Claim the session before the first await so two sends in one tick cannot both start.
    const controller = new AbortController()
    this.active.set(sessionId, controller)
    try {
      const sessions = await listSessions()
      const session = sessions.find((s) => s.id === sessionId)
      if (!session) throw new Error('Session not found.')
      const agent = await getAgent(session.agentId)
      if (!agent) throw new Error('Agent not found.')
      if (!agent.model.trim()) throw new Error('No model set for this teammate. Pick one in the teammate editor.')

      await appendMessage(sessionId, {
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'user',
        content: text,
        createdAt: Date.now(),
        attachments
      })

      const title = session.title === 'New chat' ? deriveTitle(text || attachments[0]?.name || '') : session.title
      const updated: Session = { ...session, title, updatedAt: Date.now() }
      await upsertSession(updated)
      this.deps.emit({ type: 'title', sessionId, title })

      const run = this.loop(agent, sessionId, controller)
        .catch((err: unknown) => {
          if (controller.signal.aborted) return
          this.deps.emit({
            type: 'error',
            sessionId,
            messageId: '',
            error: err instanceof Error ? err.message : String(err)
          })
        })
        .finally(() => {
          if (this.active.get(sessionId) === controller) this.active.delete(sessionId)
          // Announce the stop only after every pending tool result is persisted.
          if (controller.signal.aborted) {
            this.deps.emit({ type: 'error', sessionId, messageId: '', error: 'Stopped by the user.' })
          }
        })
      this.runs.set(sessionId, run)
      void run.finally(() => {
        if (this.runs.get(sessionId) === run) this.runs.delete(sessionId)
      })
      return { ok: true }
    } catch (err) {
      if (this.active.get(sessionId) === controller) this.active.delete(sessionId)
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private async appendToolResults(sessionId: string, messages: ChatMessage[]): Promise<void> {
    for (const message of messages) {
      await appendMessage(sessionId, message)
      this.deps.emit({
        type: 'tool-result',
        sessionId,
        callId: message.toolCallId ?? message.id,
        name: message.name ?? 'tool',
        result: truncate(message.content, 4000),
        ok: !message.content.startsWith('Canceled')
      })
    }
  }

  private async loop(agent: Agent, sessionId: string, controller: AbortController): Promise<void> {
    const settings = await this.deps.providers()
    const provider = settings.find((p) => p.id === agent.providerId)
    if (!provider) throw new Error('Provider not configured for this teammate. Open Settings and pick one.')
    const skills = agent.skills.length
      ? (await listSkills()).filter((s) => agent.skills.includes(s.id)).map((s) => ({ name: s.name, body: s.body }))
      : []
    const system = buildSystemPrompt(agent, skills)
    const tools = this.deps.tools()

    for (let step = 0; step < MAX_STEPS; step += 1) {
      if (controller.signal.aborted) return
      const history = await readMessages(sessionId)
      const messageId = `msg_${randomUUID().slice(0, 8)}`
      this.deps.emit({ type: 'start', sessionId, messageId })

      let streamed = ''
      try {
        const result = await streamChat({
          provider,
          model: agent.model,
          messages: toProviderMessages(history, system),
          tools,
          temperature: agent.temperature,
          signal: controller.signal,
          onDelta: (chunk) => {
            streamed += chunk
            this.deps.emit({ type: 'delta', sessionId, messageId, text: chunk })
          }
        })

        await appendMessage(sessionId, {
          id: messageId,
          role: 'assistant',
          content: result.text,
          createdAt: Date.now(),
          toolCalls: result.toolCalls.length ? result.toolCalls : undefined,
          model: agent.model,
          usage: result.usage
        })

        if (!result.toolCalls.length) {
          await this.touch(sessionId)
          this.deps.emit({ type: 'done', sessionId, messageId, text: result.text, usage: result.usage })
          return
        }

        for (let index = 0; index < result.toolCalls.length; index += 1) {
          if (controller.signal.aborted) {
            // Every tool_call must get a tool message or the next request is rejected by the provider.
            await this.appendToolResults(sessionId, canceledToolMessages(result.toolCalls.slice(index)))
            return
          }
          const call: ToolCall = result.toolCalls[index]
          this.deps.emit({ type: 'tool-start', sessionId, call })
          const policy = toolPolicy(agent, call.name)
          let outcome: { ok: boolean; text: string }
          if (!policy.allowed) {
            outcome = {
              ok: false,
              text: `Tool "${call.name}" is blocked by the "${agent.permission}" permission profile.`
            }
          } else if (call.name.startsWith('mcp__')) {
            try {
              const allowed =
                !policy.needsApproval ||
                (await this.deps.approve(
                  agent,
                  {
                    kind: 'tool',
                    title: `${agent.name} wants to use ${call.name}`,
                    detail: truncate(call.args, 800)
                  },
                  controller.signal
                ))
              outcome = allowed
                ? { ok: true, text: await mcpManager.call(call.name, parseArgs(call.args)) }
                : { ok: false, text: 'The user denied this tool call.' }
            } catch (err) {
              outcome = { ok: false, text: err instanceof Error ? err.message : String(err) }
            }
          } else {
            outcome = await executeTool(call.name, call.args, {
              agent,
              signal: controller.signal,
              approve: (req) => this.deps.approve(agent, req, controller.signal)
            })
          }
          await this.appendToolResults(sessionId, [
            {
              id: `msg_${randomUUID().slice(0, 8)}`,
              role: 'tool',
              content: outcome.text,
              createdAt: Date.now(),
              toolCallId: call.id,
              name: call.name
            }
          ])
        }
      } catch (err) {
        const aborted = controller.signal.aborted
        if (streamed) {
          await appendMessage(sessionId, {
            id: messageId,
            role: 'assistant',
            content: streamed,
            createdAt: Date.now(),
            error: aborted ? 'Stopped by the user.' : err instanceof Error ? err.message : String(err)
          })
        }
        await this.touch(sessionId)
        if (aborted) return
        throw err
      }
    }

    this.deps.emit({
      type: 'error',
      sessionId,
      messageId: `msg_${randomUUID().slice(0, 8)}`,
      error: `Stopped after ${MAX_STEPS} tool rounds. Send "continue" to keep going.`
    })
  }

  private async touch(sessionId: string): Promise<void> {
    const sessions = await listSessions()
    const session = sessions.find((s) => s.id === sessionId)
    if (session) await upsertSession({ ...session, updatedAt: Date.now() })
  }

  async compact(sessionId: string): Promise<{ ok: boolean; error?: string }> {
    if (this.active.has(sessionId)) return { ok: false, error: 'Stop the run before compacting.' }
    const sessions = await listSessions()
    const session = sessions.find((s) => s.id === sessionId)
    if (!session) return { ok: false, error: 'Session not found.' }
    const agent = await getAgent(session.agentId)
    if (!agent) return { ok: false, error: 'Agent not found.' }
    const history = await readMessages(sessionId)
    if (history.length < 4) return { ok: false, error: 'Not enough history to compact.' }

    const provider = (await this.deps.providers()).find((p) => p.id === agent.providerId)
    if (!provider) return { ok: false, error: 'Provider not found.' }
    const transcript = history
      .map((m) => `${m.role.toUpperCase()}: ${truncate(m.content, 2000)}`)
      .join('\n\n')
    const controller = new AbortController()
    try {
      const result = await streamChat({
        provider,
        model: agent.model,
        messages: [
          {
            role: 'system',
            content: 'Summarize the conversation so another agent can continue the work. Keep decisions, file paths, open tasks and exact identifiers.'
          },
          { role: 'user', content: truncate(transcript, 60000) }
        ],
        tools: [],
        temperature: 0.2,
        signal: controller.signal,
        onDelta: () => undefined
      })
      const summary: ChatMessage = {
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: `## Context summary\n${result.text}`,
        createdAt: Date.now()
      }
      if (!result.text.trim()) {
        return { ok: false, error: 'The provider returned an empty summary; history was kept.' }
      }
      await replaceMessages(sessionId, [summary, ...compactionTail(history)])
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}
