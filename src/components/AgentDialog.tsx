import { useEffect, useState, type ReactNode } from 'react'
import type { Agent, ModelInfo, Permission, ProviderConfig, Skill } from '@shared/types'
import { api } from '../lib/api'
import { Field, Modal } from './Modal'

const EMOJIS = ['🛰️', '🧠', '🛠️', '🌱', '🦉', '⚙️', '🧭', '🐙', '🔭', '✍️']
const COLORS = ['#7cf5c0', '#8bb4ff', '#ffb86b', '#ff8fa3', '#c6a8ff', '#f2e06b']

export function AgentDialog({
  agent,
  providers,
  skills,
  onSave,
  onDelete,
  onClose
}: {
  agent: Agent | null
  providers: ProviderConfig[]
  skills: Skill[]
  onSave: (agent: Omit<Agent, 'id' | 'createdAt'> & { id?: string }) => Promise<void>
  onDelete?: (id: string) => Promise<void>
  onClose: () => void
}): ReactNode {
  const [draft, setDraft] = useState<Omit<Agent, 'id' | 'createdAt'>>({
    name: agent?.name ?? 'Nova',
    emoji: agent?.emoji ?? '🧠',
    color: agent?.color ?? COLORS[0],
    instructions: agent?.instructions ?? '',
    providerId: agent?.providerId ?? providers[0]?.id ?? '',
    model: agent?.model ?? '',
    workspace: agent?.workspace ?? '',
    permission: agent?.permission ?? 'workspace',
    skills: agent?.skills ?? [],
    temperature: agent?.temperature ?? 0.4,
    autoApprove: agent?.autoApprove ?? false
  })
  const [models, setModels] = useState<ModelInfo[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!draft.providerId) return
    void api.models.list(draft.providerId).then(setModels)
  }, [draft.providerId])

  function set<K extends keyof typeof draft>(key: K, value: (typeof draft)[K]): void {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  async function pickWorkspace(): Promise<void> {
    const dir = await api.fs.pickDir(draft.workspace || undefined)
    if (dir) set('workspace', dir)
  }

  async function save(): Promise<void> {
    if (!draft.name.trim()) return setError('Name is required.')
    if (!draft.providerId) return setError('Pick a provider first.')
    if (!draft.model.trim()) return setError('Model is required.')
    let workspace = draft.workspace.trim()
    if (!workspace) {
      const dir = await api.fs.pickDir()
      if (!dir) return setError('Workspace folder is required.')
      workspace = dir
    }
    setBusy(true)
    setError('')
    try {
      await onSave({ ...draft, workspace, id: agent?.id })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={agent ? `Edit ${agent.name}` : 'New teammate'}
      subtitle="Every teammate owns a workspace folder, a model and a permission profile."
      onClose={onClose}
      width={760}
      footer={
        <>
          {agent && onDelete ? (
            <button
              className="danger-btn"
              onClick={async () => {
                if (confirm(`Remove ${agent.name}? The workspace folder stays on disk.`)) {
                  await onDelete(agent.id)
                  onClose()
                }
              }}
            >
              Remove
            </button>
          ) : null}
          <div className="spacer" />
          <button className="ghost-btn" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-btn" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save teammate'}
          </button>
        </>
      }
    >
      <div className="emoji-row">
        {EMOJIS.map((emoji) => (
          <button
            key={emoji}
            className={`emoji-btn ${draft.emoji === emoji ? 'active' : ''}`}
            onClick={() => set('emoji', emoji)}
          >
            {emoji}
          </button>
        ))}
      </div>
      <div className="grid-2">
        <Field label="Name">
          <input value={draft.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Accent">
          <div className="color-row">
            {COLORS.map((color) => (
              <button
                key={color}
                className={`color-btn ${draft.color === color ? 'active' : ''}`}
                style={{ background: color }}
                onClick={() => set('color', color)}
                aria-label={color}
              />
            ))}
          </div>
        </Field>
        <Field label="Provider">
          <select value={draft.providerId} onChange={(e) => set('providerId', e.target.value)}>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.kind}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Model" hint={models.length ? `${models.length} available` : 'type freely'}>
          <input
            value={draft.model}
            list="model-options"
            placeholder="llama3.2 / gpt-4o-mini"
            onChange={(e) => set('model', e.target.value)}
          />
          <datalist id="model-options">
            {models.map((m) => (
              <option key={m.id} value={m.id} />
            ))}
          </datalist>
        </Field>
        <Field label="Permission">
          <select value={draft.permission} onChange={(e) => set('permission', e.target.value as Permission)}>
            <option value="read-only">read-only — inspect only</option>
            <option value="workspace">workspace — write inside folder</option>
            <option value="full">full — write anywhere</option>
          </select>
        </Field>
        <Field label="Temperature">
          <input
            type="number"
            min={0}
            max={2}
            step={0.1}
            value={draft.temperature}
            onChange={(e) => set('temperature', Number(e.target.value))}
          />
        </Field>
      </div>
      <Field label="Workspace">
        <div className="row-gap">
          <input value={draft.workspace} placeholder="Choose a folder…" onChange={(e) => set('workspace', e.target.value)} />
          <button className="ghost-btn" onClick={() => void pickWorkspace()}>
            Browse
          </button>
        </div>
      </Field>
      <Field label="Instructions" hint="injected as the system prompt">
        <textarea
          rows={5}
          value={draft.instructions}
          onChange={(e) => set('instructions', e.target.value)}
          placeholder="How should this teammate behave?"
        />
      </Field>
      <div className="grid-2">
        <Field label="Skills">
          <div className="skill-picks">
            {skills.length === 0 ? <span className="muted tiny">No skills yet. Create one in Skills.</span> : null}
            {skills.map((skill) => (
              <label key={skill.id} className="check-row">
                <input
                  type="checkbox"
                  checked={draft.skills.includes(skill.id)}
                  onChange={(e) =>
                    set('skills', e.target.checked ? [...draft.skills, skill.id] : draft.skills.filter((s) => s !== skill.id))
                  }
                />
                {skill.name}
              </label>
            ))}
          </div>
        </Field>
        <Field label="Approvals" hint="off means every write and command asks first">
          <label className="check-row">
            <input type="checkbox" checked={draft.autoApprove} onChange={(e) => set('autoApprove', e.target.checked)} />
            Auto-approve tool calls
          </label>
        </Field>
      </div>
      {error ? <p className="error-line">{error}</p> : null}
    </Modal>
  )
}
