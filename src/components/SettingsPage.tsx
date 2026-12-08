import { useEffect, useState, type ReactNode } from 'react'
import type { McpServerConfig, ProviderConfig, Settings } from '@shared/types'
import { api } from '../lib/api'
import { joinArgs, splitArgs } from '@shared/args'
import { Icon } from './Icons'

export function SettingsPage({
  settings,
  onChanged
}: {
  settings: Settings
  onChanged: (next: Settings) => void
}): ReactNode {
  const [draft, setDraft] = useState<Settings>(settings)
  const [status, setStatus] = useState<Record<string, string>>({})
  const [mcpArgs, setMcpArgs] = useState<Record<string, string>>({})
  const [mcpErrors, setMcpErrors] = useState<Array<{ server: string; message: string }>>([])
  const [saved, setSaved] = useState('')
  const [saveError, setSaveError] = useState('')
  const [info, setInfo] = useState<{ version: string; dataDir: string } | null>(null)

  useEffect(() => {
    void api.app.info().then(setInfo)
  }, [])

  function patchProvider(index: number, patch: Partial<ProviderConfig>): void {
    const providers = draft.providers.map((p, i) => (i === index ? { ...p, ...patch } : p))
    setDraft({ ...draft, providers })
    if (patch.baseUrl !== undefined || patch.apiKey !== undefined || patch.kind !== undefined) {
      const id = draft.providers[index]?.id
      setStatus((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
  }

  function patchServer(index: number, patch: Partial<McpServerConfig>): void {
    const mcpServers = draft.mcpServers.map((s, i) => (i === index ? { ...s, ...patch } : s))
    setDraft({ ...draft, mcpServers })
  }

  async function persist(): Promise<void> {
    const next = {
      ...draft,
      mcpServers: draft.mcpServers.map((s) => ({
        ...s,
        args: mcpArgs[s.id] !== undefined ? splitArgs(mcpArgs[s.id]) : s.args
      }))
    }
    try {
      const savedSettings = await api.settings.save(next)
      const result = await api.mcp.save(savedSettings.mcpServers)
      setMcpErrors(result.errors)
      setSaveError('')
      setSaved(`${savedSettings.providers.length} providers · ${result.tools.length} MCP tool${result.tools.length === 1 ? '' : 's'} connected`)
      onChanged(savedSettings)
      setDraft(savedSettings)
    } catch (err) {
      setSaved('')
      setSaveError(err instanceof Error ? err.message : String(err))
    }
  }

  async function test(provider: ProviderConfig): Promise<void> {
    setStatus({ ...status, [provider.id]: 'Testing…' })
    try {
      const result = await api.models.test(provider)
      setStatus({ ...status, [provider.id]: result.message })
      if (result.ok) {
        const models = await api.models.list(provider.id)
        setStatus({ ...status, [provider.id]: `${result.message}${models.length ? ` e.g. ${models[0].id}` : ''}` })
      }
    } catch (err) {
      setStatus({ ...status, [provider.id]: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">Providers, MCP tools, local data. Everything stays on this machine.</p>
        </div>
        <button className="primary-btn" onClick={() => void persist()}>
          Save changes
        </button>
      </header>
      {saved ? <p className="save-note">{saved}</p> : null}
      {saveError ? <p className="error-line">{saveError}</p> : null}

      <section className="card">
        <div className="card-head">
          <h2>Providers</h2>
          <button
            className="ghost-btn small"
            onClick={() =>
              setDraft({
                ...draft,
                providers: [
                  ...draft.providers,
                  { id: `prov_${Date.now().toString(36)}`, name: 'Custom', kind: 'openai', baseUrl: 'http://127.0.0.1:8080/v1' }
                ]
              })
            }
          >
            <Icon name="plus" size={12} /> Add
          </button>
        </div>
        <div className="provider-list">
          {draft.providers.map((provider, index) => (
            <div key={provider.id} className="provider-row">
              <div className="provider-line three">
                <input
                  className="provider-name"
                  value={provider.name}
                  onChange={(e) => patchProvider(index, { name: e.target.value })}
                />
                <select
                  className="provider-kind"
                  value={provider.kind}
                  onChange={(e) => patchProvider(index, { kind: e.target.value as ProviderConfig['kind'] })}
                >
                  <option value="openai">openai-compatible</option>
                  <option value="ollama">ollama</option>
                </select>
                <input
                  className="provider-url"
                  value={provider.baseUrl}
                  placeholder="https://api.openai.com/v1"
                  onChange={(e) => patchProvider(index, { baseUrl: e.target.value })}
                />
              </div>
              <div className="provider-line split">
                {provider.kind === 'openai' ? (
                  <input
                    type="password"
                    value={provider.apiKey ?? ''}
                    placeholder="api key (stored locally, never sent anywhere else)"
                    onChange={(e) => patchProvider(index, { apiKey: e.target.value })}
                  />
                ) : (
                  <span className="tiny muted">Local Ollama server — no key needed.</span>
                )}
                <div className="provider-actions">
                  <button className="ghost-btn small" onClick={() => void test(provider)}>
                    Test
                  </button>
                  <button
                    className="icon-btn"
                    disabled={draft.providers.length === 1}
                    onClick={() => setDraft({ ...draft, providers: draft.providers.filter((_, i) => i !== index) })}
                    title={draft.providers.length === 1 ? 'Keep at least one provider' : 'Remove provider'}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
              {status[provider.id] ? <p className="provider-status mono tiny">{status[provider.id]}</p> : null}
            </div>
          ))}
        </div>
        <p className="hint">
          Ollama runs fully offline. Any OpenAI-compatible server (LM Studio, vLLM, llama.cpp, OpenRouter) works with the same
          shape.
        </p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>MCP tools</h2>
          <button
            className="ghost-btn small"
            onClick={() =>
              setDraft({
                ...draft,
                mcpServers: [
                  ...draft.mcpServers,
                  { id: `mcp_${Date.now().toString(36)}`, name: 'filesystem', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'], enabled: true }
                ]
              })
            }
          >
            <Icon name="plus" size={12} /> Add server
          </button>
        </div>
        {draft.mcpServers.length === 0 ? (
          <p className="muted">No MCP servers yet. Add one to give teammates extra tools.</p>
        ) : null}
        {draft.mcpServers.map((server, index) => (
          <div key={server.id} className="provider-row mcp-row">
            <div className="provider-line mcp-head">
              <input value={server.name} onChange={(e) => patchServer(index, { name: e.target.value })} />
              <input
                value={server.command}
                placeholder="command"
                onChange={(e) => patchServer(index, { command: e.target.value })}
              />
              <label className="check-row tiny">
                <input
                  type="checkbox"
                  checked={server.enabled}
                  onChange={(e) => patchServer(index, { enabled: e.target.checked })}
                />
                enabled
              </label>
            </div>
            <div className="provider-line split">
              <input
                value={mcpArgs[server.id] ?? joinArgs(server.args)}
                placeholder="arguments"
                onChange={(e) => setMcpArgs({ ...mcpArgs, [server.id]: e.target.value })}
              />
              <div className="provider-actions">
                <button
                  className="icon-btn"
                  onClick={() => setDraft({ ...draft, mcpServers: draft.mcpServers.filter((_, i) => i !== index) })}
                  title="Remove server"
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>
          </div>
        ))}
        <p className="hint">MCP servers spawn as child processes over stdio. Tool calls follow the teammate's approval policy.</p>
        {mcpErrors.map((error) => (
          <p key={error.server} className="error-line">
            {error.server}: {error.message}
          </p>
        ))}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Local data</h2>
        </div>
        <div className="data-row">
          <code>{info?.dataDir ?? '…'}</code>
          <button className="ghost-btn small" onClick={() => void api.app.openData()}>
            Open folder
          </button>
        </div>
        <p className="hint">Chats are append-only JSONL. Agents, settings and automations are JSON. Version {info?.version ?? '—'}.</p>
      </section>
    </div>
  )
}
