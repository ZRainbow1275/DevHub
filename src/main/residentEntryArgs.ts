export const RESIDENT_MONITOR_ARG = '--devhub-resident-monitor'
export const RESIDENT_NOTIFICATIONS_ARG = '--devhub-open-notifications'
export const NATIVE_MONITOR_MODE_ENV = 'DEVHUB_NATIVE_MONITOR_MODE'
export const RESIDENT_NOTIFICATION_HANDOFF_ENV = 'DEVHUB_NATIVE_NOTIFICATION_HANDOFF'

export function takeResidentNotificationHandoff(env: NodeJS.ProcessEnv): string | undefined {
  const receipt = env[RESIDENT_NOTIFICATION_HANDOFF_ENV]
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === RESIDENT_NOTIFICATION_HANDOFF_ENV) delete env[key]
  }
  return receipt
}

export function isResidentNotificationsLaunch(argv: readonly string[], monitorMode: boolean, seatBound: boolean): boolean {
  return monitorMode && seatBound && argv.includes(RESIDENT_NOTIFICATIONS_ARG)
}
