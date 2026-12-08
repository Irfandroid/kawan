import { _electron as electron } from 'playwright'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = path.resolve(import.meta.dirname, '..')

async function launch(dataDir) {
  return electron.launch({
    args: ['.'],
    cwd: root,
    env: { ...process.env, KAWAN_DATA: dataDir, NODE_ENV: 'production' }
  })
}

async function main() {
  // A: both config files are invalid. The app must boot, back them up, and seed defaults.
  const broken = path.join(root, 'e2e', '.data-recovery')
  await fs.rm(broken, { recursive: true, force: true })
  await fs.mkdir(path.join(broken, 'workspaces', 'atlas'), { recursive: true })
  await fs.writeFile(path.join(broken, 'settings.json'), '{ this is not json', 'utf8')
  await fs.writeFile(path.join(broken, 'agents.json'), 'also broken', 'utf8')

  const app = await launch(broken)
  const win = await app.firstWindow()
  await win.waitForSelector('.brand', { timeout: 30000 })
  await win.waitForSelector('.agent-row', { timeout: 20000 })
  assert.match(await win.textContent('.agent-row'), /Atlas/)

  const entries = await fs.readdir(broken)
  assert.ok(entries.some((name) => name.startsWith('settings.json.corrupt-')), 'settings should be backed up')
  assert.ok(entries.some((name) => name.startsWith('agents.json.corrupt-')), 'agents should be backed up')
  await app.close()

  // B: one torn JSONL line must not hide the rest of the transcript.
  const torn = path.join(root, 'e2e', '.data-torn')
  await fs.rm(torn, { recursive: true, force: true })
  const workspace = path.join(torn, 'workspaces', 'atlas')
  await fs.mkdir(workspace, { recursive: true })
  await fs.mkdir(path.join(torn, 'messages'), { recursive: true })
  const sessionId = 'ses_deadbeef'
  await fs.writeFile(
    path.join(torn, 'settings.json'),
    JSON.stringify({
      providers: [{ id: 'ollama', name: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' }],
      mcpServers: [],
      defaultProviderId: 'ollama',
      defaultModel: 'qwen2.5:0.5b'
    }),
    'utf8'
  )
  await fs.writeFile(
    path.join(torn, 'agents.json'),
    JSON.stringify([
      {
        id: 'agt_atlas',
        name: 'Atlas',
        emoji: '🛰️',
        color: '#7cf5c0',
        instructions: '',
        providerId: 'ollama',
        model: 'qwen2.5:0.5b',
        workspace,
        permission: 'workspace',
        skills: [],
        temperature: 0.2,
        autoApprove: false,
        createdAt: Date.now()
      }
    ]),
    'utf8'
  )
  await fs.writeFile(
    path.join(torn, 'sessions.json'),
    JSON.stringify([{ id: sessionId, agentId: 'agt_atlas', title: 'Torn transcript', createdAt: 1, updatedAt: 2 }]),
    'utf8'
  )
  const lines = [
    JSON.stringify({ id: 'msg_1', role: 'user', content: 'first line', createdAt: 1 }),
    '{"id":"msg_broken","role":"assistant"',
    JSON.stringify({ id: 'msg_2', role: 'assistant', content: 'survived', createdAt: 2 })
  ]
  await fs.writeFile(path.join(torn, 'messages', `${sessionId}.jsonl`), `${lines.join('\n')}\n`, 'utf8')

  const app2 = await launch(torn)
  const win2 = await app2.firstWindow()
  await win2.waitForSelector('.brand', { timeout: 30000 })
  await win2.waitForFunction(() => (document.querySelector('.session-list')?.innerText ?? '').includes('Torn transcript'), {
    timeout: 20000
  })
  const turns = await win2.locator('.turn').count()
  assert.equal(turns, 2, 'torn line should be skipped, valid lines kept')
  await win2.waitForFunction(() => (document.body.innerText ?? '').includes('survived'), { timeout: 15000 })
  await app2.close()

  console.log('recovery ok')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
