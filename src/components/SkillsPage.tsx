import { useEffect, useState, type ReactNode } from 'react'
import type { Skill } from '@shared/types'
import { api } from '../lib/api'
import { Icon } from './Icons'

export function SkillsPage(): ReactNode {
  const [skills, setSkills] = useState<Skill[]>([])
  const [name, setName] = useState('')
  const [status, setStatus] = useState('')

  async function reload(): Promise<void> {
    setSkills(await api.skills.list())
  }

  useEffect(() => {
    void reload()
  }, [])

  async function create(): Promise<void> {
    if (!name.trim()) return
    try {
      const skill = await api.skills.create(name.trim())
      setName('')
      setStatus(`Created ${skill.id}. Edit SKILL.md and it applies to the next message.`)
      await reload()
      await api.skills.open(skill.id)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Skills</h1>
          <p className="muted">Folders of instructions. Enable them per teammate in the teammate editor.</p>
        </div>
        <button className="ghost-btn" onClick={() => void api.skills.open()}>
          <Icon name="folder" size={13} /> Open library
        </button>
      </header>

      <section className="card">
        <div className="card-head">
          <h2>New skill</h2>
        </div>
        <div className="row-gap">
          <input
            value={name}
            placeholder="release-notes"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void create()}
          />
          <button className="primary-btn" onClick={() => void create()}>
            Create
          </button>
        </div>
        {status ? <p className="save-note">{status}</p> : null}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Library</h2>
          <button className="icon-btn" onClick={() => void reload()} title="Refresh">
            <Icon name="refresh" />
          </button>
        </div>
        {skills.length === 0 ? <p className="muted">No skills yet.</p> : null}
        {skills.map((skill) => (
          <div key={skill.id} className="skill-row">
            <div>
              <strong>{skill.name}</strong>
              <p className="tiny muted mono">{skill.id}</p>
              <p className="small">{skill.description || 'No description.'}</p>
            </div>
            <button className="ghost-btn small" onClick={() => void api.skills.open(skill.id)}>
              Open
            </button>
          </div>
        ))}
      </section>
    </div>
  )
}
