import type { AppSettings, ProcessSettings } from '@shared/types'
import type { FeatureFlagName } from '@shared/feature-flags'
import type { SystemProcessScanner } from '../SystemProcessScanner'

export function configureProcessScanner(
  scanner: SystemProcessScanner, settings: ProcessSettings, deepRows: boolean, allProcesses: boolean
): void {
  scanner.setRefreshInterval(settings.scanInterval)
  scanner.setZombieThreshold(settings.zombieThresholdMinutes * 60_000)
  scanner.setProcessNamePolicies(settings.whitelist, settings.blacklist)
  scanner.setHistoryRetentionDays(settings.historyRetentionDays)
  scanner.setDeepRowFields(deepRows && settings.loadDeepFields)
  scanner.setScanMode(allProcesses && settings.showSystemProcesses ? 'all' : 'dev')
}

export function requiresFullMonitor(settings: AppSettings, flag: (name: FeatureFlagName) => boolean): boolean {
  const { process, environmentUpdates } = settings
  return environmentUpdates.automatic || process.zombiePolicy === 'auto-safe'
    || (process.zombiePolicy === 'manual' && process.autoCleanZombies)
    || flag('R9.F2.perProcDiskNetGpu')
}
