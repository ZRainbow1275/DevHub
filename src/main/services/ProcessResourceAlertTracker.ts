import type { ProcessSettings } from '@shared/types'
import type { ProcessInfo } from '@shared/types-extended'

export interface ProcessResourceAlert {
  pid: number
  name: string
  processStartedAt?: number
  metric: 'cpu' | 'memory'
  value: number
  threshold: number
  blacklisted: boolean
}

function normalizedNames(names: readonly string[]): Set<string> {
  return new Set(names.map(name => name.trim().toLowerCase()).filter(Boolean))
}

export class ProcessResourceAlertTracker {
  private readonly exceededSince = new Map<string, number>()
  private readonly lastAlertAt = new Map<string, number>()

  reset(): void {
    this.exceededSince.clear()
    this.lastAlertAt.clear()
  }

  evaluate(processes: readonly ProcessInfo[], settings: ProcessSettings, now = Date.now()): ProcessResourceAlert[] {
    const whitelist = normalizedNames(settings.whitelist)
    const blacklist = normalizedNames(settings.blacklist)
    const activeKeys = new Set<string>()
    const alerts: ProcessResourceAlert[] = []
    const durationMs = settings.alertDurationSeconds * 1_000
    const cooldownMs = settings.alertCooldownMinutes * 60_000

    for (const process of processes) {
      const normalizedName = process.name.trim().toLowerCase()
      if (whitelist.has(normalizedName)) continue
      const processStartedAt = Number.isSafeInteger(process.startTimeReal) && Number(process.startTimeReal) > 0
        ? process.startTimeReal
        : undefined

      for (const metric of ['cpu', 'memory'] as const) {
        const value = metric === 'cpu' ? process.cpu : process.memory
        const threshold = metric === 'cpu' ? settings.cpuWarningThreshold : settings.memoryWarningThresholdMB
        const key = `${process.pid}:${processStartedAt ?? 'unknown'}:${normalizedName}:${metric}`
        activeKeys.add(key)

        if (!Number.isFinite(value) || value < threshold) {
          this.exceededSince.delete(key)
          continue
        }

        const since = this.exceededSince.get(key) ?? now
        this.exceededSince.set(key, since)
        const lastAlert = this.lastAlertAt.get(key) ?? Number.NEGATIVE_INFINITY
        if (now - since >= durationMs && now - lastAlert >= cooldownMs) {
          alerts.push({
            pid: process.pid,
            name: process.name,
            processStartedAt,
            metric,
            value,
            threshold,
            blacklisted: blacklist.has(normalizedName),
          })
          this.lastAlertAt.set(key, now)
        }
      }
    }

    for (const key of this.exceededSince.keys()) {
      if (!activeKeys.has(key)) this.exceededSince.delete(key)
    }
    for (const key of this.lastAlertAt.keys()) {
      if (!activeKeys.has(key)) this.lastAlertAt.delete(key)
    }
    return alerts
  }
}
