import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEVHUB_APP_ID, DEVHUB_TOAST_ACTIVATOR_CLSID, resolveDevhubIconPath, resolveDevhubWindowsAppDetails } from './appIcon'

describe('resolveDevhubIconPath', () => {
  it('pins the Windows toast activator before windows and native notifications initialize', () => {
    expect(DEVHUB_TOAST_ACTIVATOR_CLSID).toBe('{BD18396D-670E-5F1D-AAE8-5539B00CE3A8}')
    const source = readFileSync(resolve(process.cwd(), 'src/main/index.ts'), 'utf8')
    const ready = source.slice(source.indexOf('app.whenReady().then'))
    expect(ready.indexOf('app.setToastActivatorCLSID(DEVHUB_TOAST_ACTIVATOR_CLSID)')).toBeGreaterThan(-1)
    expect(ready.indexOf('app.setToastActivatorCLSID(DEVHUB_TOAST_ACTIVATOR_CLSID)')).toBeLessThan(ready.indexOf('createWindow()'))
    expect(source).toContain('getUnifiedNotificationService(mainWindow).installWindowsActivationHandler(app.isPackaged, undefined, { waitForStartupRenderer: true })')
  })

  it('uses the existing Windows icon resource for BrowserWindow and tray surfaces', () => {
    expect(resolveDevhubIconPath('C:/devhub/out/main', 'win32'))
      .toMatch(/[\\/]resources[\\/]icon\.ico$/)
  })

  it('keeps the PNG resource for platforms that do not use ICO files', () => {
    expect(resolveDevhubIconPath('/opt/devhub/out/main', 'linux'))
      .toMatch(/[\\/]resources[\\/]icon\.png$/)
  })

  it('builds stable Windows taskbar App Details from the same ICO', () => {
    expect(resolveDevhubWindowsAppDetails('C:/devhub/out/main')).toEqual({
      appId: DEVHUB_APP_ID,
      appIconPath: resolveDevhubIconPath('C:/devhub/out/main', 'win32'),
      appIconIndex: 0
    })
  })

  it('uses the OS-readable unpacked ICO for packaged Windows App Details', () => {
    const details = resolveDevhubWindowsAppDetails('C:/Program Files/DevHub/resources/app.asar/out/main')
    expect(details.appIconPath).toBe(resolveDevhubIconPath(
      'C:/Program Files/DevHub/resources/app.asar.unpacked/out/main', 'win32'
    ))
  })

  it('packages the same real ICO used by Windows BrowserWindow surfaces', () => {
    const packageJson = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      build: { files: string[]; asarUnpack: string[]; win: { icon: string } }
    }
    expect(packageJson.build.files).toContain('resources/icon.ico')
    expect(packageJson.build.asarUnpack).toContain('resources/icon.ico')
    expect(packageJson.build.win.icon).toBe('resources/icon.ico')
    const mainSource = readFileSync(resolve(process.cwd(), 'src/main/index.ts'), 'utf8')
    expect(mainSource).toContain('icon: DEVHUB_ICON_PATH')
    expect(mainSource).toContain('mainWindow.setAppDetails(DEVHUB_WINDOWS_APP_DETAILS)')
    expect(mainSource).toContain('nativeImage.createFromPath(DEVHUB_ICON_PATH)')
  })
})
