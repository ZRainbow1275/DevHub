const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')
const { app, BrowserWindow, ipcMain, Menu, net, protocol, session } = require('electron')

const phase = process.argv[2]
assert(process.platform === 'win32' && process.argv.length === 3 && ['first', 'reopen'].includes(phase))
const stage = path.resolve(__dirname, '..')
const local = path.join(stage, 'paired-run-r3/electron')
const renderRoot = path.join(stage, 'renderer-r1')
const statePath = path.join(local, 'appearance.json')
const Page = 'devhub-appearance://local/index.html'

const axes = {
  palette: ['constructivism', 'modern-light', 'warm-light', 'cyberpunk', 'swiss', 'dark', 'light'],
  density: ['compact', 'standard', 'comfortable'],
  radiusFamily: ['sharp', 'soft', 'round'],
  motionLevel: ['reduced', 'balanced', 'expressive'],
}
function validState(row) {
  return row && Object.getPrototypeOf(row) === Object.prototype
    && Object.keys(row).length === Object.keys(axes).length
    && Object.entries(axes).every(([key, allowed]) => allowed.includes(row[key]))
}
function state() {
  const info = fs.lstatSync(statePath)
  assert(info.isFile() && !info.isSymbolicLink() && info.size <= 4096)
  const row = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  assert(validState(row))
  return row
}
function writeState(row) {
  state()
  const temporary = statePath + '.' + randomUUID() + '.tmp'
  const stream = fs.openSync(temporary, 'wx')
  try {
    fs.writeFileSync(stream, JSON.stringify(row) + '\n')
    fs.fsyncSync(stream)
  } finally {
    fs.closeSync(stream)
  }
  fs.renameSync(temporary, statePath)
}

state()
const profile = path.join(local, 'profile')
if (!fs.existsSync(profile)) fs.mkdirSync(profile)
app.setName('DevHub Appearance Contrast')
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.commandLine.appendSwitch('disable-background-networking')
// Match the observed native WebView2 viewport for this comparison only.
app.commandLine.appendSwitch('force-device-scale-factor', '1')
protocol.registerSchemesAsPrivileged([{ scheme: 'devhub-appearance', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function run() {
  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, complete) => complete(false))
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, complete) => complete({ cancel: true }))
  protocol.handle('devhub-appearance', request => {
    const url = new URL(request.url)
    if (url.host !== 'local' || !/^\/(?:index\.html|assets\/[A-Za-z0-9_.-]+)$/.test(url.pathname))
      return new Response(null, { status: 404 })
    return net.fetch(pathToFileURL(path.join(renderRoot, url.pathname.slice(1))).href)
  })
  const w = new BrowserWindow({
    width: 1000, height: 760, useContentSize: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'electron-preload.cjs'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, devTools: false },
  })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', event => event.preventDefault())
  w.webContents.on('will-frame-navigate', event => event.preventDefault())
  session.defaultSession.on('will-download', event => event.preventDefault())
  ipcMain.handle('contrast:appearance', (event, command) => {
    assert(event.sender === w.webContents && event.senderFrame === w.webContents.mainFrame && event.senderFrame.url === Page)
    const id = command?.id
    try {
      assert(Number.isSafeInteger(id) && id > 0 && id <= 2147483647)
      if (command.kind === 'save') {
        assert(Object.keys(command).length === 3 && validState(command.state))
        writeState(command.state)
      } else {
        assert(command.kind === 'get' && Object.keys(command).length === 2)
      }
      return { id, ok: true, state: state() }
    } catch {
      return { id, ok: false }
    }
  })
  await w.loadURL(Page)
  w.setContentSize(1000, 760)
  w.showInactive()
  const source = fs.readFileSync(path.join(stage, 'scenario-r2.js'), 'utf8')
  await w.webContents.executeJavaScript('window.__contrastPhase=' + JSON.stringify(phase) + ';\n' + source + ';void 0')
  let result = null
  let idleReported = false
  for (let i = 0; i < 280 && result === null; i++) {
    const status = await w.webContents.executeJavaScript('({idle:!!window.__contrastIdleStarted,result:window.__contrastResult||null})')
    if (status.idle && !idleReported) {
      console.log(JSON.stringify({ event: 'idle-start' }))
      idleReported = true
    }
    result = status.result
    if (result === null) await delay(125)
  }
  if (!result?.ok) throw new Error(JSON.stringify(result))
  if (phase === 'reopen') {
    const image = await w.webContents.capturePage()
    assert(!image.isEmpty())
    fs.writeFileSync(path.join(local, 'light.png'), image.toPNG(), { flag: 'wx' })
  }
  const processes = app.getAppMetrics().map(row => ({ pid: row.pid, kind: row.type }))
  console.log(JSON.stringify({ engine: 'electron', version: process.versions.electron, result, processes }))
  await delay(350)
  w.close()
}
app.on('window-all-closed', () => app.quit())
app.whenReady().then(run).catch(error => {
  console.error(String(error?.message ?? error))
  app.exit(1)
})
