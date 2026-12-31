import { join } from 'node:path'

export const DEVHUB_APP_ID = 'com.devhub.app'
// Stable across restarts: the Windows shortcut and COM activation must use one identity.
export const DEVHUB_TOAST_ACTIVATOR_CLSID = '{BD18396D-670E-5F1D-AAE8-5539B00CE3A8}'

export function resolveDevhubIconPath(
  baseDir: string,
  platform: NodeJS.Platform = process.platform
): string {
  return join(baseDir, '../../resources', platform === 'win32' ? 'icon.ico' : 'icon.png')
}

export function resolveDevhubWindowsAppDetails(baseDir: string): {
  appId: string
  appIconPath: string
  appIconIndex: number
} {
  return {
    appId: DEVHUB_APP_ID,
    // Windows Shell cannot resolve Electron's virtual ASAR filesystem.
    appIconPath: resolveDevhubIconPath(baseDir, 'win32').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2'),
    appIconIndex: 0
  }
}
