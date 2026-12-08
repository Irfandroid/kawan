import { chromium } from 'playwright'
import path from 'node:path'

const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
const pages = browser.contexts().flatMap((context) => context.pages())
const page = pages.find((p) => p.url().includes('localhost:5173')) ?? pages[0]
if (!page) throw new Error('no dev renderer page')

await page.waitForSelector('.brand', { timeout: 30000 })
await page.waitForSelector('.agent-row', { timeout: 15000 })
console.log('dev title:', await page.title())
console.log('dev agents:', (await page.textContent('.agent-list'))?.trim().slice(0, 80))
await page.screenshot({ path: path.join(import.meta.dirname, 'shots', '08-dev.png') })
await browser.close()
console.log('dev renderer ok')
