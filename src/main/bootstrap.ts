import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { RESIDENT_MONITOR_ARG } from './residentEntryArgs'

// Apply this before loading either owner, including in the packaged ESM entry.
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
app.commandLine.appendSwitch('disable-domain-reliability')
if (process.env.DEVHUB_R8_POPOUT_PROCESS_REUSE === '1') app.commandLine.appendSwitch('process-per-site')

const explicitUserDataPath = process.env.DEVHUB_USER_DATA_DIR?.trim()
if (explicitUserDataPath) {
  const userDataPath = resolve(explicitUserDataPath)
  mkdirSync(userDataPath, { recursive: true })
  app.setPath('userData', userDataPath)
}

const monitor = process.argv.includes(RESIDENT_MONITOR_ARG)
if (monitor && (!app.isPackaged || process.platform !== 'win32' || process.arch !== 'x64')) {
  app.exit(2)
} else if (!monitor && !app.requestSingleInstanceLock()) {
  // A second workbench launch may be waking a monitor; it must not load another store writer.
  app.exit(0)
} else {
  if (monitor) app.disableHardwareAcceleration()
  try {
    // Await the chosen entry so its before-ready app setup cannot race Electron's ready event.
    const entry = new URL(monitor ? './resident-monitor.js' : './workbench.js', import.meta.url)
    await import(entry.href)
  } catch (error) {
    console.error('DevHub entry failed:', error instanceof Error ? error.message : error)
    app.exit(1)
  }
}
