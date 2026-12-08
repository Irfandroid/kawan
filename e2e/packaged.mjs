import { _electron as electron } from 'playwright'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = path.resolve(import.meta.dirname, '..')
const exe = path.join(root, 'release', 'win-unpacked', 'Kawan.exe')

const app = await electron.launch({
  executablePath: exe,
  args: [],
  env: { ...process.env, KAWAN_DATA: path.join(root, 'e2e', '.data-packaged') }
})
const win = await app.firstWindow()
await win.waitForSelector('.brand', { timeout: 30000 })
assert.match(await win.textContent('.brand'), /Kawan/)
assert.match(await win.textContent('.agent-row'), /Atlas/)
await win.screenshot({ path: path.join(root, 'e2e', 'shots', '07-packaged.png') })
await app.close()
console.log('packaged app ok')
