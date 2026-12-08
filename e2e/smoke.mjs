import { _electron as electron } from 'playwright'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = path.resolve(import.meta.dirname, '..')
const data = path.join(root, 'e2e', '.data')
const shots = path.join(root, 'e2e', 'shots')
const ollamaModel = process.env.KAWAN_E2E_MODEL || 'qwen2.5:0.5b'
const workspace = path.join(data, 'workspaces', 'atlas')

function orphanedToolCalls(messages) {
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls) || message.tool_calls.length === 0) continue
    const open = new Set(message.tool_calls.map((call) => call.id))
    let j = i + 1
    while (j < messages.length && messages[j].role === 'tool') {
      open.delete(messages[j].tool_call_id)
      j += 1
    }
    if (open.size > 0) return [...open]
  }
  return null
}

/** Deterministic OpenAI-compatible server: first round asks for write_file, second round answers. */
function startMockServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'mock-1' }] }))
      return
    }
    if (!req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      const payload = JSON.parse(raw || '{}')
      const orphaned = orphanedToolCalls(payload.messages ?? [])
      if (orphaned) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: `orphaned tool_calls: ${orphaned.join(',')}` } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
      const lastUser = payload.messages.map((m) => m.role).lastIndexOf('user')
      const hasToolResult = payload.messages.slice(lastUser + 1).some((m) => m.role === 'tool')
      if (!payload.tools || payload.tools.length === 0) {
        // Compaction requests carry no tools; answer with a plain summary.
        send({ choices: [{ delta: { content: 'Summary: the user asked for a file write and approved it.' } }] })
      } else if (hasToolResult) {
        for (const part of ['Done. ', 'The tool result is above.']) {
          send({ choices: [{ delta: { content: part } }] })
        }
      } else if (String(payload.messages[lastUser]?.content ?? '').toLowerCase().includes('two tools')) {
        send({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_one', function: { name: 'write_file', arguments: '{"path":"one.txt","content":"1"}' } },
                  { index: 1, id: 'call_two', function: { name: 'write_file', arguments: '{"path":"two.txt","content":"2"}' } }
                ]
              }
            }
          ]
        })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      } else if (String(payload.messages[lastUser]?.content ?? '').toLowerCase().includes('post compact')) {
        send({ choices: [{ delta: { content: 'post compact ok' } }] })
      } else if (String(payload.messages[lastUser]?.content ?? '').toLowerCase().includes('alive')) {
        send({ choices: [{ delta: { content: 'still alive' } }] })
      } else if (String(payload.messages[lastUser]?.content ?? '').toLowerCase().includes('skill')) {
        send({ choices: [{ delta: { content: 'skill active' } }] })
      } else if (String(payload.messages[lastUser]?.content ?? '').includes('--- sample.txt ---')) {
        send({ choices: [{ delta: { content: 'attachment ok' } }] })
      } else if (String(payload.messages[lastUser]?.content ?? '').toLowerCase().includes('slow')) {
        send({ choices: [{ delta: { content: 'Working' } }] })
        setTimeout(() => {
          if (!res.writableEnded) {
            res.write('data: [DONE]\n\n')
            res.end()
          }
        }, 5000)
        return
      } else {
        const userText = String(payload.messages[lastUser]?.content ?? '')
        if (userText.toLowerCase().includes('echo')) {
          send({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_echo', function: { name: 'mcp__mock_echo__echo', arguments: '{"text":"tool round trip"}' } }
                  ]
                }
              }
            ]
          })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        const deny = userText.toLowerCase().includes('deny')
        const file = deny ? 'blocked.txt' : 'hello.txt'
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_mock', function: { name: 'write_file', arguments: '{"path":"' } }] } }] })
        send({
          choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: `${file}","content":"hi from kawan"}` } }] } }]
        })
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

async function hasOllamaModel() {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return false
    const json = await res.json()
    return (json.models ?? []).some((m) => m.name === ollamaModel)
  } catch {
    return false
  }
}

async function seed(mockPort, withOllama) {
  await fs.rm(data, { recursive: true, force: true })
  await fs.mkdir(workspace, { recursive: true })
  await fs.mkdir(shots, { recursive: true })
  await fs.writeFile(
    path.join(workspace, 'NOTES.md'),
    '# Kawan test workspace\n\nThis file exists so the smoke test can open it.\n',
    'utf8'
  )
  const providers = [
    { id: 'mock', name: 'Mock lab', kind: 'openai', baseUrl: `http://127.0.0.1:${mockPort}/v1` },
    { id: 'ollama', name: 'Ollama (local)', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' }
  ]
  await fs.writeFile(
    path.join(data, 'settings.json'),
    JSON.stringify(
      {
        providers,
        mcpServers: [
          {
            id: 'mcp_echo',
            name: 'mock-echo',
            command: process.execPath,
            args: [path.join(root, 'e2e', 'mock-mcp.mjs')],
            env: { MCP_CALL_LOG: path.join(data, 'mcp-calls.log') },
            enabled: true
          },
          {
            id: 'mcp_broken',
            name: 'broken-server',
            command: 'definitely-not-a-real-command',
            args: [],
            enabled: true
          }
        ],
        defaultProviderId: 'mock',
        defaultModel: 'mock-1'
      },
      null,
      2
    ),
    'utf8'
  )
  const atlas = {
    id: 'agt_atlas',
    name: 'Atlas',
    emoji: '🛰️',
    color: '#7cf5c0',
    instructions: 'You are Atlas. Keep answers short. Use tools when asked.',
    providerId: 'mock',
    model: 'mock-1',
    workspace,
    permission: 'workspace',
    skills: ['release-notes'],
    temperature: 0.2,
    autoApprove: false,
    createdAt: Date.now()
  }
  const local = {
    ...atlas,
    id: 'agt_local',
    name: 'Local',
    emoji: '🦉',
    color: '#8bb4ff',
    providerId: 'ollama',
    model: ollamaModel
  }
  await fs.writeFile(
    path.join(data, 'agents.json'),
    JSON.stringify(withOllama ? [atlas, local] : [atlas], null, 2),
    'utf8'
  )
  await fs.writeFile(path.join(data, 'sessions.json'), '[]', 'utf8')
  const skillDir = path.join(data, 'skills', 'release-notes')
  await fs.mkdir(skillDir, { recursive: true })
  await fs.writeFile(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: release-notes\ndescription: Turn merged changes into short bullets.\n---\n\n# Release notes\n\nWrite three short bullets.\n',
    'utf8'
  )
}

const errors = []

async function main() {
  const { server, port } = await startMockServer()
  const withOllama = await hasOllamaModel()
  await seed(port, withOllama)
  console.log(`mock provider on ${port}; ollama ${ollamaModel}: ${withOllama ? 'available' : 'missing'}`)

  const app = await electron.launch({
    args: ['.'],
    cwd: root,
    env: { ...process.env, KAWAN_DATA: data, NODE_ENV: 'production' }
  })
  const win = await app.firstWindow()
  win.on('dialog', (dialog) => void dialog.accept())
  app.process().stdout?.on('data', (chunk) => process.stdout.write(`[main] ${chunk}`))
  app.process().stderr?.on('data', (chunk) => process.stdout.write(`[main!] ${chunk}`))
  win.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  win.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console: ${msg.text()}`)
      console.log(`[renderer!] ${msg.text()}`)
    }
  })

  await win.waitForSelector('.brand', { timeout: 30000 })
  assert.equal(await win.title(), 'Kawan')
  assert.match(await win.textContent('.agent-row'), /Atlas/)

  // IPC trust boundary: traversal ids and paths are rejected before touching disk
  const guards = await win.evaluate(async () => {
    const rejected = async (fn) => {
      try {
        await fn()
        return false
      } catch {
        return true
      }
    }
    return {
      history: await rejected(() => window.kawan.chat.history('../../evil')),
      fsRead: await rejected(() => window.kawan.fs.read('agt_atlas', '../../secret.txt')),
      fsWrite: await rejected(() => window.kawan.fs.write('agt_atlas', '../escape.txt', 'x')),
      badAgent: await rejected(() => window.kawan.fs.list('../..'))
    }
  })
  assert.deepEqual(guards, { history: true, fsRead: true, fsWrite: true, badAgent: true })
  assert.equal(await fs.readFile(path.join(data, 'workspaces', 'escape.txt'), 'utf8').catch(() => null), null)

  // Workspace + file viewer
  await win.waitForSelector('.tree-row', { timeout: 15000 })
  assert.match(await win.textContent('.tree'), /NOTES\.md/)
  await win.click('text=NOTES.md')
  await win.waitForFunction(() => (document.querySelector('.file-editor textarea')?.value ?? '').includes('Kawan test workspace'))
  await win.screenshot({ path: path.join(shots, '01-workspace.png') })

  // Settings
  await win.click('.side-nav >> text=Settings')
  await win.waitForSelector('.provider-row')
  assert.equal(await win.inputValue('.provider-name'), 'Mock lab')
  await win.click('.provider-row >> text=Test')
  await win.waitForFunction(() => (document.body.innerText ?? '').includes('Connected.'), { timeout: 15000 })

  // A provider that is not saved yet can still be tested from the form
  const providersCard = win.locator('.card').filter({ hasText: 'Providers' })
  await providersCard.getByText('Add', { exact: true }).click()
  const draftRow = providersCard.locator('.provider-row').nth(2)
  await draftRow.locator('input').nth(0).fill('Draft server')
  await draftRow.locator('input').nth(1).fill(`http://127.0.0.1:${port}/v1`)
  await draftRow.getByText('Test', { exact: true }).click()
  await draftRow.locator('.provider-status').waitFor({ timeout: 15000 })
  assert.match(await draftRow.locator('.provider-status').textContent(), /Connected\./)
  await draftRow.locator('.provider-actions .icon-btn').click()
  assert.equal(await providersCard.locator('.provider-row').count(), 2)

  // Keys are sealed at rest, never written in plain text
  await win.fill('.provider-row input[type=password]', 'sk-e2e-secret')
  await win.click('text=Save changes')
  await win.waitForSelector('.save-note', { timeout: 30000 })
  assert.match(await win.textContent('.save-note'), /MCP tool/)
  await win.waitForFunction(
    () => (document.querySelector('.error-line')?.textContent ?? '').includes('broken-server'),
    { timeout: 15000 }
  )
  if (process.platform === 'win32') {
    const raw = await fs.readFile(path.join(data, 'settings.json'), 'utf8')
    assert.ok(!raw.includes('sk-e2e-secret'), 'api key must not be stored in plain text')
    assert.match(raw, /"apiKey": "enc:/)
  }
  await win.screenshot({ path: path.join(shots, '02-settings.png') })

  // Automations and skills pages render
  await win.click('.side-nav >> text=Automations')
  await win.waitForSelector('text=New automation')
  assert.match(await win.textContent('.page'), /Every N minutes/)
  await win.click('.card >> button:has-text("Create")')
  await win.waitForSelector('.auto-row', { timeout: 10000 })
  assert.match(await win.textContent('.auto-row'), /Daily review/)

  // Manual automation run opens a fresh session and goes through the same approval gate
  await win.click('.auto-row >> text=Run now')
  await win.waitForSelector('.modal >> text=Approval needed', { timeout: 30000 })
  await win.click('.modal-foot >> text=Allow once')
  await win.waitForSelector('.composer .send-btn', { timeout: 60000 })
  assert.match(await win.textContent('.chat-title'), /Daily review/)

  await win.click('.side-nav >> text=Skills')
  await win.waitForSelector('text=New skill')

  // Agent editor
  await win.click('.side-nav >> text=Workspace')
  await win.click('button[title="New teammate"]')
  await win.waitForSelector('.modal')
  assert.match(await win.textContent('.modal'), /New teammate/)
  await win.screenshot({ path: path.join(shots, '03-agent-editor.png') })
  await win.click('.modal-foot >> text=Cancel')

  // Create a read-only teammate through the editor and prove it cannot write
  await win.click('button[title="New teammate"]')
  await win.waitForSelector('.modal')
  await win.fill('.modal input >> nth=0', 'Nova QA')
  await win.fill('.modal input[placeholder="Choose a folder…"]', path.join(data, 'workspaces', 'nova'))
  await win.fill('.modal input[list="model-options"]', 'mock-1')
  await win.selectOption('select:has(option[value="read-only"])', 'read-only')
  await win.click('.modal-foot >> text=Save teammate')
  await win.waitForFunction(() => (document.querySelector('.agent-list')?.innerText ?? '').includes('Nova QA'), {
    timeout: 15000
  })
  await win.fill('.composer textarea', 'Write hello.txt for me.')
  await win.press('.composer textarea', 'Enter')
  await win.waitForFunction(
    () => (document.querySelector('.messages')?.innerText ?? '').toLowerCase().includes('blocked by the "read-only"'),
    { timeout: 30000 }
  )
  await win.waitForSelector('.composer .send-btn', { timeout: 30000 })
  assert.equal(await fs.readFile(path.join(data, 'workspaces', 'nova', 'hello.txt'), 'utf8').catch(() => null), null)
  assert.equal(await win.locator('.modal').count(), 0, 'read-only writes must not even ask for approval')

  // Read-only also blocks MCP tools before they reach the spawned server
  await win.fill('.composer textarea', 'echo through MCP')
  await win.press('.composer textarea', 'Enter')
  await win.waitForFunction(
    () => (document.querySelector('.messages')?.innerText ?? '').includes('mcp__mock_echo__echo'),
    { timeout: 30000 }
  )
  await win.waitForSelector('.composer .send-btn', { timeout: 30000 })
  assert.equal(await fs.readFile(path.join(data, 'mcp-calls.log'), 'utf8').catch(() => null), null)
  assert.equal(await win.locator('.modal').count(), 0, 'read-only MCP calls must not ask for approval')

  await win.dblclick('.agent-row:has-text("Nova QA")')
  await win.waitForSelector('.modal >> text=Edit Nova QA')
  await win.click('.modal-foot >> text=Remove')
  await win.waitForFunction(() => !(document.querySelector('.agent-list')?.innerText ?? '').includes('Nova QA'), {
    timeout: 15000
  })
  await win.click('.agent-row:has-text("Atlas")')

  // Skill injection reaches the system prompt
  await win.fill('.composer textarea', 'Which skill applies here?')
  await win.press('.composer textarea', 'Enter')
  await win.waitForFunction(() => (document.querySelector('.messages')?.innerText ?? '').includes('skill active'), {
    timeout: 60000
  })
  await win.waitForSelector('.composer .send-btn', { timeout: 60000 })

  // Attachment is folded into the user message
  await win.setInputFiles('input[type=file]', {
    name: 'sample.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('attached body text')
  })
  await win.fill('.composer textarea', 'Check the attachment.')
  await win.press('.composer textarea', 'Enter')
  await win.waitForFunction(() => (document.querySelector('.messages')?.innerText ?? '').includes('attachment ok'), {
    timeout: 60000
  })
  await win.waitForSelector('.composer .send-btn', { timeout: 60000 })

  // Stop cancels an in-flight stream and clears the running state
  await win.fill('.composer textarea', 'take it slow')
  await win.press('.composer textarea', 'Enter')
  await win.waitForSelector('.stop-btn', { timeout: 15000 })
  await win.click('.stop-btn')
  await win.waitForSelector('.composer .send-btn', { timeout: 15000 })
  await win.waitForSelector('.toast', { timeout: 15000 })
  assert.match(await win.textContent('.toast'), /Stopped/)
  await win.waitForSelector('.toast', { state: 'detached', timeout: 15000 })

  // Tool call -> approval -> write
  await win.fill('.composer textarea', 'Write hello.txt for me.')
  await win.press('.composer textarea', 'Enter')
  await win.waitForSelector('.modal >> text=Approval needed', { timeout: 30000 })
  await win.screenshot({ path: path.join(shots, '04-approval.png') })
  await win.click('.modal-foot >> text=Allow once')
  await win.waitForSelector('.composer .send-btn', { timeout: 60000 })
  await win.waitForSelector('.tool-row', { timeout: 15000 })
  await win.waitForFunction(() => (document.body.innerText ?? '').includes('hello.txt'), { timeout: 15000 })
  const written = await fs.readFile(path.join(workspace, 'hello.txt'), 'utf8')
  assert.equal(written, 'hi from kawan')
  assert.match(await win.textContent('.turn-assistant >> nth=-1'), /Done/)
  await win.screenshot({ path: path.join(shots, '05-tool-chat.png') })

  // Denied tool call must not write
  await win.fill('.composer textarea', 'Please deny this write: create blocked.txt.')
  await win.press('.composer textarea', 'Enter')
  await win.waitForSelector('.modal >> text=Approval needed', { timeout: 30000 })
  await win.click('.modal-foot >> text=Deny')
  await win.waitForSelector('.composer .send-btn', { timeout: 60000 })
  const blocked = await fs.readFile(path.join(workspace, 'blocked.txt'), 'utf8').catch(() => null)
  assert.equal(blocked, null, 'denied write must not create a file')

  // Cancel while an approval is open: pending calls must still be answered, or the next turn 400s
  await win.fill('.composer textarea', 'run two tools at once')
  await win.press('.composer textarea', 'Enter')
  await win.waitForSelector('.modal >> text=Approval needed', { timeout: 30000 })
  const activeSession = await win.getAttribute('.session-row.active', 'data-session-id')
  assert.ok(activeSession, 'active session id should be exposed for automation')
  await win.evaluate((id) => window.kawan.chat.cancel(id), activeSession)
  await win.waitForSelector('.composer .send-btn', { timeout: 30000 })
  await win.waitForFunction(() => document.querySelector('.modal') === null, { timeout: 15000 })
  const one = await fs.readFile(path.join(workspace, 'one.txt'), 'utf8').catch(() => null)
  const two = await fs.readFile(path.join(workspace, 'two.txt'), 'utf8').catch(() => null)
  assert.equal(one, null)
  assert.equal(two, null)

  // The transcript must still be accepted after that cancel
  await win.fill('.composer textarea', 'alive check')
  await win.press('.composer textarea', 'Enter')
  await win.waitForFunction(() => (document.querySelector('.messages')?.innerText ?? '').includes('still alive'), {
    timeout: 30000
  })
  await win.waitForSelector('.composer .send-btn', { timeout: 30000 })

  // Compaction replaces the thread with a summary plus the last valid exchange
  await win.click('.chat-actions >> text=Compact')
  await win.waitForFunction(() => (document.querySelector('.messages')?.innerText ?? '').includes('Context summary'), {
    timeout: 30000
  })
  // The next request must still be accepted: mock rejects orphaned tool_calls with HTTP 400.
  await win.fill('.composer textarea', 'post compact check')
  await win.press('.composer textarea', 'Enter')
  await win.waitForFunction(() => (document.querySelector('.messages')?.innerText ?? '').includes('post compact ok'), {
    timeout: 30000
  })
  await win.waitForSelector('.composer .send-btn', { timeout: 30000 })

  // MCP round trip: tool comes from a spawned stdio server, still gated by approval
  await win.fill('.composer textarea', 'echo the text through MCP')
  await win.press('.composer textarea', 'Enter')
  await win.waitForSelector('.modal >> text=Approval needed', { timeout: 30000 })
  await win.click('.modal-foot >> text=Allow once')
  await win.waitForSelector('.composer .send-btn', { timeout: 60000 })
  await win.waitForFunction(() => (document.body.innerText ?? '').includes('mcp__mock_echo__echo'), { timeout: 10000 })
  assert.match(await fs.readFile(path.join(data, 'mcp-calls.log'), 'utf8'), /tool round trip/)
  await win.screenshot({ path: path.join(shots, '06-mcp.png') })

  // Real local model through the app, when Ollama has it
  if (withOllama) {
    await win.click('.agent-row >> text=Local')
    await win.fill('.composer textarea', 'Answer with one word: pong')
    await win.press('.composer textarea', 'Enter')
    await win.waitForFunction(
      () => {
        const turns = document.querySelectorAll('.turn-assistant')
        const last = turns[turns.length - 1]
        return turns.length > 0 && (last?.textContent ?? '').trim().length > 1
      },
      { timeout: 240000 }
    )
    await win.waitForSelector('.composer .send-btn', { timeout: 240000 })
    const answer = (await win.textContent('.turn-assistant >> nth=-1')) ?? ''
    console.log(`ollama answer: ${answer.trim().slice(0, 80)}`)
    assert.ok(answer.trim().length > 1)
  }

  await app.close()

  // Restart keeps teammates, chats and workspace files
  const app2 = await electron.launch({
    args: ['.'],
    cwd: root,
    env: { ...process.env, KAWAN_DATA: data, NODE_ENV: 'production' }
  })
  const win2 = await app2.firstWindow()
  await win2.waitForSelector('.session-row', { timeout: 30000 })
  assert.match(await win2.textContent('.session-list'), /Daily review/)
  await win2.waitForFunction(() => document.querySelectorAll('.turn').length > 0, { timeout: 15000 })
  assert.match(await win2.textContent('.tree'), /hello\.txt/)
  await win2.screenshot({ path: path.join(shots, '09-restart.png') })
  await app2.close()

  server.close()

  if (errors.length) {
    console.log('renderer errors:')
    for (const err of errors) console.log(` - ${err}`)
  }
  const fatal = errors.filter((e) => !e.includes('Autofill'))
  assert.equal(fatal.length, 0, `renderer reported errors: ${fatal.join(' | ')}`)
  console.log('smoke ok')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})



