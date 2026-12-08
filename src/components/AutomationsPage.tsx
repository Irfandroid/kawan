import { useEffect, useState, type ReactNode } from 'react'
import type { Agent, Automation } from '@shared/types'
import { api } from '../lib/api'
import { Icon } from './Icons'
import { relativeTime } from '../lib/format'

export function AutomationsPage({
  agents,
  onOpenSession
}: {
  agents: Agent[]
  onOpenSession: (sessionId: string, agentId: string) => void
}): ReactNode {
  const [items, setItems] = useState<Automation[]>([])
  const [draft, setDraft] = useState({
    name: 'Daily review',
    agentId: agents[0]?.id ?? '',
    prompt: 'Review the workspace, list what changed and what needs attention.',
    mode: 'every' as 'every' | 'daily',
    everyMinutes: 60,
    dailyAt: '09:00'
  })
  const [status, setStatus] = useState('')

  async function reload(): Promise<void> {
    setItems(await api.automations.list())
  }

  useEffect(() => {
    void reload()
  }, [])

  async function create(): Promise<void> {
    if (!draft.agentId) return setStatus('Create a teammate first.')
    if (!draft.prompt.trim()) return setStatus('Prompt is required.')
    await api.automations.save({
      id: `auto_${Date.now().toString(36)}`,
      name: draft.name.trim() || 'Automation',
      agentId: draft.agentId,
      prompt: draft.prompt,
      enabled: true,
      everyMinutes: draft.mode === 'every' ? Math.max(1, Number(draft.everyMinutes)) : undefined,
      dailyAt: draft.mode === 'daily' ? draft.dailyAt : undefined,
      createdAt: Date.now()
    })
    setStatus('Automation saved.')
    void reload()
  }

  async function run(item: Automation): Promise<void> {
    setStatus(`Running ${item.name}…`)
    const result = await api.automations.run(item)
    if (result.ok && result.sessionId) {
      setStatus('')
      onOpenSession(result.sessionId, item.agentId)
    } else {
      setStatus(result.error ?? 'Run failed.')
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Automations</h1>
          <p className="muted">Scheduled prompts that start a fresh session for a teammate.</p>
        </div>
      </header>

      <section className="card">
        <div className="card-head">
          <h2>New automation</h2>
        </div>
        <div className="grid-2">
          <label className="field">
            <span className="field-label">Name</span>
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Teammate</span>
            <select value={draft.agentId} onChange={(e) => setDraft({ ...draft, agentId: e.target.value })}>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.emoji} {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Schedule</span>
            <select value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as 'every' | 'daily' })}>
              <option value="every">Every N minutes</option>
              <option value="daily">Every day at</option>
            </select>
          </label>
          {draft.mode === 'every' ? (
            <label className="field">
              <span className="field-label">Minutes</span>
              <input
                type="number"
                min={1}
                value={draft.everyMinutes}
                onChange={(e) => setDraft({ ...draft, everyMinutes: Number(e.target.value) })}
              />
            </label>
          ) : (
            <label className="field">
              <span className="field-label">Time</span>
              <input type="time" value={draft.dailyAt} onChange={(e) => setDraft({ ...draft, dailyAt: e.target.value })} />
            </label>
          )}
        </div>
        <label className="field">
          <span className="field-label">Prompt</span>
          <textarea rows={3} value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
        </label>
        <div className="row-gap end">
          <button className="primary-btn" onClick={() => void create()}>
            <Icon name="plus" size={13} /> Create
          </button>
        </div>
        {status ? <p className="save-note">{status}</p> : null}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Schedule</h2>
        </div>
        {items.length === 0 ? <p className="muted">Nothing scheduled yet.</p> : null}
        {items.map((item) => {
          const agent = agents.find((a) => a.id === item.agentId)
          return (
            <div key={item.id} className="auto-row">
              <div className="auto-main">
                <strong>
                  {agent?.emoji} {item.name}
                </strong>
                <span className="tiny muted mono">
                  {item.everyMinutes ? `every ${item.everyMinutes}m` : `daily ${item.dailyAt}`} ·{' '}
                  {item.enabled ? 'enabled' : 'paused'} · {item.lastRun ? `last ${relativeTime(item.lastRun)}` : 'never ran'}
                </span>
                {item.lastStatus ? <span className="tiny muted">{item.lastStatus}</span> : null}
              </div>
              <div className="row-gap">
                <button className="ghost-btn small" onClick={() => void run(item)}>
                  Run now
                </button>
                <button
                  className="ghost-btn small"
                  onClick={async () => {
                    await api.automations.save({ ...item, enabled: !item.enabled })
                    void reload()
                  }}
                >
                  {item.enabled ? 'Pause' : 'Resume'}
                </button>
                <button
                  className="icon-btn"
                  onClick={async () => {
                    await api.automations.remove(item.id)
                    void reload()
                  }}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>
          )
        })}
      </section>
    </div>
  )
}
