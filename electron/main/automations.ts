import type { Automation } from '@shared/types'
import { listAutomations, patchAutomation } from './store'
import { isDue } from './schedule'

export class AutomationScheduler {
  private timer: NodeJS.Timeout | null = null
  private running = new Set<string>()
  private ticking = false

  constructor(private run: (item: Automation) => Promise<void>) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), 30_000)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const items = await listAutomations()
      const now = Date.now()
      for (const item of items) {
        if (this.running.has(item.id) || !isDue(item, now)) continue
        this.running.add(item.id)
        // Persist the claim before awaiting the run so a slow run cannot be started twice.
        await patchAutomation(item.id, { lastRun: now, lastStatus: 'running' })
        void this.run(item)
          .then(() => patchAutomation(item.id, { lastStatus: 'ok' }))
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err)
            return patchAutomation(item.id, { lastStatus: `error: ${message}`.slice(0, 200) })
          })
          .finally(() => this.running.delete(item.id))
      }
    } finally {
      this.ticking = false
    }
  }
}
