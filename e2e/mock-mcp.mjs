import fs from 'node:fs'
// Minimal MCP stdio server used by the smoke test: one `echo` tool, JSON-RPC per line.
let buffer = ''

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index = buffer.indexOf('\n')
  while (index >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    index = buffer.indexOf('\n')
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      continue
    }
    if (message.id == null) continue
    switch (message.method) {
      case 'initialize':
        reply(message.id, {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-echo', version: '0.0.1' }
        })
        break
      case 'tools/list':
        reply(message.id, {
          tools: [
            {
              name: 'echo',
              description: 'Echo the given text back.',
              inputSchema: {
                type: 'object',
                properties: { text: { type: 'string' } },
                required: ['text']
              }
            }
          ]
        })
        break
      case 'tools/call': {
        const text = message.params?.arguments?.text ?? ''
        if (process.env.MCP_CALL_LOG) {
          fs.appendFileSync(process.env.MCP_CALL_LOG, `${String(text)}\n`, 'utf8')
        }
        reply(message.id, { content: [{ type: 'text', text: `echo: ${text}` }] })
        break
      }
      default:
        reply(message.id, {})
    }
  }
})
