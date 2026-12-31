export function nativeNotificationsEnabledForLaunch(): boolean {
  // The opt-out is for a process explicitly aimed at a separate QA profile.
  return process.env.DEVHUB_DISABLE_NATIVE_NOTIFICATIONS !== '1'
    || !process.env.DEVHUB_USER_DATA_DIR?.trim()
}
