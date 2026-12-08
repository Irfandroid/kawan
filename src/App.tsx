import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  Agent,
  ApprovalRequest,
  Attachment,
  ChatEvent,
  ChatMessage,
  Session,
  Settings,
  Skill
} from '@shared/types'
import { api } from './lib/api'
import { relativeTime } from './lib/format'
import { ChatView, type ToolActivity } from './components/ChatView'
import { Inspector } from './components/Inspector'
import { AgentDialog } from './components/AgentDialog'
import { SettingsPage } from './components/SettingsPage'
import { AutomationsPage } from './components/AutomationsPage'
import { SkillsPage } from './components/SkillsPage'
import { Icon } from './components/Icons'
import { Modal } from './components/Modal'

type Page = 'chat' | 'automations' | 'skills' | 'settings'

export default function App(): ReactNode {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [agents, setAgents] = useState<Agent[]>([])
  const [skills, setSkills] = useState<Skill[]>([])
  const [agentId, setAgentId] = useState<string | null>(null)
  const [sessions, setSessions] = useState<Session[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [stream, setStream] = useState<{ id: string; text: string } | null>(null)
  const [toolActivity, setToolActivity] = useState<ToolActivity[]>([])
  const [runningSessions, setRunningSessions] = useState<Set<string>>(new Set())
  const [fileVersion, setFileVersion] = useState(0)
  const [compacting, setCompacting] = useState(false)
  const [page, setPage] = useState<Page>('chat')
  const [showFiles, setShowFiles] = useState(true)
  const [dialog, setDialog] = useState<{ agent: Agent | null } | null>(null)
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([])
  const [toast, setToast] = useState('')
  const pendingSession = useRef<string | null>(null)

  const agent = agents.find((a) => a.id === agentId) ?? null
  const session = sessions.find((s) => s.id === sessionId && s.agentId === agentId) ?? null
  const running = sessionId ? runningSessions.has(sessionId) : false

  function markRunning(id: string, active: boolean): void {
    setRunningSessions((prev) => {
      const next = new Set(prev)
      if (active) next.add(id)
      else next.delete(id)
      return next
    })
  }

  async function openAgentDialog(target: Agent | null): Promise<void> {
    setSkills(await api.skills.list())
    setDialog({ agent: target })
  }

  useEffect(() => {
    void (async () => {
      const [loadedSettings, loadedAgents, loadedSkills] = await Promise.all([
        api.settings.get(),
        api.agents.list(),
        api.skills.list()
      ])
      setSettings(loadedSettings)
      setAgents(loadedAgents)
      setSkills(loadedSkills)
      if (loadedAgents.length > 0) setAgentId(loadedAgents[0].id)
      else setDialog({ agent: null })
    })()
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 6000)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!agentId) return
    setMessages([])
    setStream(null)
    setToolActivity([])
    void (async () => {
      const list = await api.sessions.list(agentId)
      const wanted = pendingSession.current
      pendingSession.current = null
      if (wanted && list.some((s) => s.id === wanted)) {
        setSessions(list)
        setSessionId(wanted)
        return
      }
      if (list.length > 0) {
        setSessions(list)
        setSessionId(list[0].id)
        return
      }
      const created = await api.sessions.create(agentId)
      setSessions([created])
      setSessionId(created.id)
    })()
  }, [agentId])

  useEffect(() => {
    if (!sessionId) {
      setMessages([])
      return
    }
    let cancelled = false
    setStream(null)
    setToolActivity([])
    void api.chat.history(sessionId).then((history) => {
      if (!cancelled) setMessages(history)
    })
    return () => {
      cancelled = true
    }
  }, [sessionId])

  useEffect(() => {
    const off = api.chat.onEvent((event: ChatEvent) => {
      if (event.type === 'approval') {
        setApprovals((prev) => [...prev, event.request])
        return
      }
      if (event.type === 'approval-done') {
        setApprovals((prev) => prev.filter((a) => a.id !== event.id))
        return
      }
      if (event.type === 'start') markRunning(event.sessionId, true)
      if (event.type === 'done' || event.type === 'error') markRunning(event.sessionId, false)
      if ('sessionId' in event && event.sessionId !== sessionId) {
        if (event.type === 'title') {
          setSessions((prev) => prev.map((s) => (s.id === event.sessionId ? { ...s, title: event.title } : s)))
        }
        return
      }
      switch (event.type) {
        case 'title':
          setSessions((prev) => prev.map((s) => (s.id === event.sessionId ? { ...s, title: event.title } : s)))
          break
        case 'start':
          setStream({ id: event.messageId, text: '' })
          setToolActivity([])
          break
        case 'delta':
          setStream((prev) => (prev && prev.id === event.messageId ? { ...prev, text: prev.text + event.text } : prev))
          break
        case 'tool-start':
          setToolActivity((prev) => [...prev, { callId: event.call.id, name: event.call.name, args: event.call.args }])
          break
        case 'tool-result':
          setToolActivity((prev) =>
            prev.map((item) =>
              item.callId === event.callId ? { ...item, result: event.result, ok: event.ok } : item
            )
          )
          setFileVersion((v) => v + 1)
          break
        case 'done':
          setStream(null)
          setToolActivity([])
          void api.chat.history(event.sessionId).then(setMessages)
          void api.sessions.list(agentId ?? undefined).then(setSessions)
          break
        case 'error':
          setStream(null)
          setToolActivity([])
          setToast(event.error)
          void api.chat.history(event.sessionId).then(setMessages)
          break
      }
    })
    return off
  }, [sessionId, agentId])

  async function send(text: string, attachments: Attachment[]): Promise<void> {
    let target = sessionId
    if (!target) {
      if (!agentId) return
      const created = await api.sessions.create(agentId)
      setSessions((prev) => [created, ...prev])
      setSessionId(created.id)
      target = created.id
    } else {
      setMessages((prev) => [
        ...prev,
        { id: `local_${Date.now()}`, role: 'user', content: text, createdAt: Date.now(), attachments }
      ])
    }
    markRunning(target, true)
    const result = await api.chat.send(target, text, attachments)
    if (!result.ok) {
      markRunning(target, false)
      setToast(result.error ?? 'Send failed')
      // Drop the optimistic bubble: the run never started, so history is the truth.
      if (target === sessionId) {
        void api.chat.history(target).then(setMessages)
      }
    }
  }

  async function newChat(): Promise<void> {
    if (!agentId) return
    const created = await api.sessions.create(agentId)
    setSessions((prev) => [created, ...prev])
    setSessionId(created.id)
  }

  async function removeSession(id: string): Promise<void> {
    if (!confirm('Delete this chat and its messages?')) return
    await api.sessions.remove(id)
    const list = await api.sessions.list(agentId ?? undefined)
    setSessions(list)
    if (sessionId === id) setSessionId(list[0]?.id ?? null)
  }

  async function saveAgent(draft: Omit<Agent, 'id' | 'createdAt'> & { id?: string }): Promise<void> {
    if (draft.id) {
      const existing = agents.find((a) => a.id === draft.id)
      if (!existing) return
      const saved = await api.agents.save({ ...existing, ...draft, id: draft.id })
      setAgents((prev) => prev.map((a) => (a.id === saved.id ? saved : a)))
      return
    }
    const { id: _ignored, ...rest } = draft
    const created = await api.agents.create(rest)
    setAgents((prev) => [...prev, created])
    setAgentId(created.id)
  }

  async function deleteAgent(id: string): Promise<void> {
    await api.agents.remove(id)
    const next = agents.filter((a) => a.id !== id)
    setAgents(next)
    setAgentId(next[0]?.id ?? null)
    if (next.length === 0) setDialog({ agent: null })
  }

  async function compact(): Promise<void> {
    if (!sessionId) return
    setCompacting(true)
    const result = await api.chat.compact(sessionId)
    setCompacting(false)
    if (!result.ok) setToast(result.error ?? 'Compaction failed')
    else setMessages(await api.chat.history(sessionId))
  }

  async function openSession(nextSession: string, nextAgent: string): Promise<void> {
    setPage('chat')
    if (nextAgent !== agentId) {
      pendingSession.current = nextSession
      setAgentId(nextAgent)
      return
    }
    setSessions(await api.sessions.list(nextAgent))
    setSessionId(nextSession)
  }

  return (
    <div className={`app ${showFiles && agent ? 'has-inspector' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">K</span>
          <div>
            <strong>Kawan</strong>
            <p className="tiny muted mono">local teammates</p>
          </div>
        </div>

        <div className="side-section">
          <div className="side-head">
            <span className="eyebrow">Teammates</span>
            <button className="icon-btn" onClick={() => void openAgentDialog(null)} title="New teammate">
              <Icon name="plus" size={14} />
            </button>
          </div>
          <div className="agent-list">
            {agents.map((item) => (
              <button
                key={item.id}
                className={`agent-row ${item.id === agentId ? 'active' : ''}`}
                onClick={() => {
                  setAgentId(item.id)
                  setPage('chat')
                }}
                onDoubleClick={() => void openAgentDialog(item)}
                title="Double-click to edit"
              >
                <span className="agent-avatar" style={{ background: `${item.color}1f`, color: item.color }}>
                  {item.emoji}
                </span>
                <span className="agent-text">
                  <strong>{item.name}</strong>
                  <span className="tiny muted mono">{item.model || 'no model'}</span>
                </span>
                {item.id === agentId ? <span className="agent-live" style={{ background: item.color }} /> : null}
              </button>
            ))}
            {agents.length === 0 ? <p className="empty-note">No teammates yet.</p> : null}
          </div>
        </div>

        <div className="side-section grow">
          <div className="side-head">
            <span className="eyebrow">Chats</span>
            <button className="icon-btn" onClick={() => void newChat()} title="New chat">
              <Icon name="plus" size={14} />
            </button>
          </div>
          <div className="session-list">
            {sessions.map((item) => (
              <div
                key={item.id}
                data-session-id={item.id}
                className={`session-row ${item.id === sessionId ? 'active' : ''}`}
              >
                <button
                  className="session-open"
                  onClick={() => {
                    setSessionId(item.id)
                    setPage('chat')
                  }}
                >
                  <span className="session-title">{item.title}</span>
                  <span className="tiny muted mono">{relativeTime(item.updatedAt)}</span>
                </button>
                <button className="session-del" onClick={() => void removeSession(item.id)} title="Delete chat">
                  ×
                </button>
              </div>
            ))}
            {sessions.length === 0 ? <p className="empty-note">No chats yet.</p> : null}
          </div>
        </div>

        <nav className="side-nav">
          <button className={page === 'chat' ? 'active' : ''} onClick={() => setPage('chat')}>
            <Icon name="spark" size={15} /> Workspace
          </button>
          <button className={page === 'automations' ? 'active' : ''} onClick={() => setPage('automations')}>
            <Icon name="clock" size={15} /> Automations
          </button>
          <button className={page === 'skills' ? 'active' : ''} onClick={() => setPage('skills')}>
            <Icon name="folder" size={15} /> Skills
          </button>
          <button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}>
            <Icon name="gear" size={15} /> Settings
          </button>
        </nav>
      </aside>

      <main className="main">
        {page === 'chat' && agent ? (
          <ChatView
            agent={agent}
            session={session}
            messages={messages}
            stream={stream}
            running={running}
            activity={toolActivity}
            compacting={compacting}
            onSend={(text, attachments) => void send(text, attachments)}
            onStop={async () => {
              if (!sessionId) return
              const stopped = await api.chat.cancel(sessionId)
              if (!stopped) {
                markRunning(sessionId, false)
                setStream(null)
                setToolActivity([])
              }
            }}
            onCompact={() => void compact()}
            onToggleFiles={() => setShowFiles((v) => !v)}
          />
        ) : null}
        {page === 'chat' && !agent ? (
          <div className="empty-page">
            <h2>No teammate yet</h2>
            <p className="muted">Create one to give an agent a model, a workspace and a permission profile.</p>
            <button className="primary-btn" onClick={() => void openAgentDialog(null)}>
              New teammate
            </button>
          </div>
        ) : null}
        {page === 'settings' && settings ? (
          <SettingsPage settings={settings} onChanged={setSettings} />
        ) : null}
        {page === 'automations' ? <AutomationsPage agents={agents} onOpenSession={openSession} /> : null}
        {page === 'skills' ? <SkillsPage /> : null}
      </main>

      {showFiles && agent && page === 'chat' ? (
        <Inspector
          agentId={agent.id}
          workspace={agent.workspace}
          onClose={() => setShowFiles(false)}
          version={fileVersion}
        />
      ) : null}

      {approvals.length > 0 ? (
        <Modal
          title="Approval needed"
          subtitle={approvals[0].title}
          onClose={() => void api.approval.respond(approvals[0].id, false)}
          width={560}
          footer={
            <>
              <div className="spacer" />
              <button className="ghost-btn" onClick={() => void api.approval.respond(approvals[0].id, false)}>
                Deny
              </button>
              <button className="primary-btn" onClick={() => void api.approval.respond(approvals[0].id, true)}>
                Allow once
              </button>
            </>
          }
        >
          <span className={`kind-badge kind-${approvals[0].kind}`}>{approvals[0].kind}</span>
          <pre className="approval-detail">{approvals[0].detail}</pre>
          {approvals.length > 1 ? <p className="tiny muted">{approvals.length - 1} more request(s) queued.</p> : null}
        </Modal>
      ) : null}

      {dialog ? (
        <AgentDialog
          agent={dialog.agent}
          providers={settings?.providers ?? []}
          skills={skills}
          onSave={saveAgent}
          onDelete={deleteAgent}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {toast ? (
        <div className="toast" onClick={() => setToast('')}>
          {toast}
        </div>
      ) : null}
    </div>
  )
}
