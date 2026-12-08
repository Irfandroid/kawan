import type { Settings } from '@shared/types'

export function assertText(value: unknown, label: string, max = 200_000): string {
  if (typeof value !== 'string') throw new Error(`Invalid ${label}`)
  if (value.length > max) throw new Error(`${label} is too long`)
  return value
}

export function assertHttpUrl(value: unknown): string {
  const url = assertText(value, 'base URL', 2000)
  if (!/^https?:\/\//i.test(url)) throw new Error('Base URL must start with http(s)://')
  return url
}

/** Validate everything that crosses the settings IPC boundary before it reaches disk. */
export function validateSettings(next: Settings): Settings {
  if (!next || !Array.isArray(next.providers) || next.providers.length === 0) {
    throw new Error('Keep at least one provider')
  }
  const ids = new Set<string>()
  const providers = next.providers.map((provider) => {
    const id = assertText(provider.id, 'provider id', 100)
    if (ids.has(id)) throw new Error(`Duplicate provider id: ${id}`)
    ids.add(id)
    return {
      id,
      name: assertText(provider.name, 'provider name', 200),
      kind: provider.kind === 'ollama' ? ('ollama' as const) : ('openai' as const),
      baseUrl: assertHttpUrl(provider.baseUrl),
      apiKey: provider.apiKey ? assertText(provider.apiKey, 'api key', 4000) : undefined
    }
  })
  const mcpIds = new Set<string>()
  const mcpServers = (next.mcpServers ?? []).map((server) => {
    const id = assertText(server.id, 'server id', 100)
    if (mcpIds.has(id)) throw new Error(`Duplicate MCP server id: ${id}`)
    mcpIds.add(id)
    return {
      id,
      name: assertText(server.name, 'server name', 200),
      command: assertText(server.command ?? '', 'command', 1000),
      args: Array.isArray(server.args) ? server.args.map((arg) => assertText(arg, 'argument', 2000)) : [],
      env: server.env
        ? Object.fromEntries(
            Object.entries(server.env)
              .slice(0, 50)
              .map(([key, value]) => [assertText(key, 'env key', 200), assertText(value, 'env value', 2000)])
          )
        : undefined,
      enabled: Boolean(server.enabled)
    }
  })
  if (mcpServers.some((server) => server.enabled && !server.command.trim())) {
    throw new Error('Enabled MCP servers need a command')
  }
  return {
    providers,
    mcpServers,
    defaultProviderId: providers.some((p) => p.id === next.defaultProviderId) ? next.defaultProviderId : providers[0].id,
    defaultModel: typeof next.defaultModel === 'string' ? assertText(next.defaultModel, 'default model', 300) : ''
  }
}
