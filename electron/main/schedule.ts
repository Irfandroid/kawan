import type { Automation } from '@shared/types'

/** True when an automation should fire now and its last run (or creation) does not cover this slot. */
export function isDue(item: Automation, now: number): boolean {
  if (!item.enabled) return false
  const base = item.lastRun ?? item.createdAt
  if (item.everyMinutes && item.everyMinutes > 0) {
    return now - base >= item.everyMinutes * 60_000
  }
  if (item.dailyAt) {
    const [hh, mm] = item.dailyAt.split(':').map(Number)
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return false
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return false
    const scheduled = new Date(now)
    scheduled.setHours(hh, mm, 0, 0)
    const target = scheduled.getTime()
    return now >= target && base < target
  }
  return false
}
