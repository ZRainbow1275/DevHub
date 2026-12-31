import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest)
const creator = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createWindow')
assert.ok(creator)
const createWindowScript = ts.transpileModule(creator.getText(source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

// Execute the actual entrypoint function with just its window and timer dependencies.
function fixture() {
  const windows = [], activated = [], timers = []
  const closePolicy = { quitApproved: false }
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
    visible = false
    destroyed = false
    shows = 0
    constructor(options) {
      super()
      assert.equal(options.show, false)
      windows.push(this)
    }
    show() { this.visible = true; this.shows++ }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    setAppDetails() {}
    loadFile() {}
  }
  const createWindow = runInNewContext(`${createWindowScript}\ncreateWindow`, {
    mainWindow: null, residentSeat: null, BrowserWindow, join, __dirname: 'out/main', is: { dev: false },
    app: { isPackaged: true }, process: { env: {}, platform: 'win32' }, closePolicy,
    DEVHUB_ICON_PATH: 'icon', DEVHUB_WINDOWS_APP_DETAILS: {}, isDevObservabilityEnabled: () => false,
    setTimeout: (callback, delay) => { assert.equal(delay, 300); timers.push(callback) },
    getUnifiedNotificationService: window => ({ installWindowsActivationHandler(packaged) {
      assert.equal(packaged, true)
      assert.equal(window.isVisible(), true)
      activated.push(window)
    } }),
    sendSplashProgress() {}, closeSplashWindow() {},
  })
  return { create: () => (createWindow(), windows.at(-1)), timers, activated, closePolicy }
}

test('the application entrypoint constructs only its main BrowserWindow', () => {
  const constructors = []
  function visit(node) {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'BrowserWindow') constructors.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.equal(constructors.length, 1)
  assert.ok(constructors[0].pos >= creator.pos && constructors[0].end <= creator.end)
})

test('low-memory rendering applies only to an opted-in Windows x64 primary process before ready', () => {
  const block = source.statements.find(node => ts.isIfStatement(node) && node.getText(source).includes("appendSwitch('disable-gpu-compositing')"))
  const body = source.getFullText()
  assert.ok(block)
  const bootstrap = readFileSync(new URL('../src/main/bootstrap.ts', import.meta.url), 'utf8')
  assert.match(bootstrap, /else if \(!monitor && !app\.requestSingleInstanceLock\(\)\) \{[^{}]*app\.exit\(0\)\s*\} else \{[\s\S]*?await import\(entry\.href\)/)
  assert.ok(block.end < body.indexOf('app.whenReady()'))
  const launch = ts.transpileModule(block.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  for (const [platform, arch, enabled, expected] of [
    ['win32', 'x64', true, [['disable-gpu-compositing'], ['js-flags', '--optimize-for-size']]],
    ['win32', 'x64', false, [['js-flags', '--optimize-for-size']]],
    ['win32', 'arm64', true, []],
    ['linux', 'x64', true, []],
  ]) {
    for (const explicit of [false, true]) {
      const switches = []
      const commandLine = {
        hasSwitch: name => explicit && name === 'js-flags',
        appendSwitch: (...args) => switches.push(args),
      }
      runInNewContext(launch, {
        process: { platform, arch }, appStore: { isLowMemoryRenderingEnabled: () => enabled },
        app: { commandLine },
      })
      assert.deepEqual(switches, explicit ? expected.filter(([name]) => name !== 'js-flags') : expected)
    }
  }
})

test('a loaded document falls back to display, but first paint does not wait or double-register activation', () => {
  const { create, timers, activated } = fixture()
  const window = create()
  window.webContents.emit('did-finish-load')
  assert.equal(window.shows, 0)
  assert.equal(timers.length, 1)
  window.emit('ready-to-show')
  assert.equal(window.shows, 1)
  timers.shift()()
  assert.equal(window.shows, 1)
  assert.deepEqual(activated, [window])
})

test('a missing first-paint event still reveals the loaded main window and registers activation', () => {
  const { create, timers, activated } = fixture()
  const window = create()
  window.webContents.emit('did-finish-load')
  timers.shift()()
  window.emit('ready-to-show')
  assert.equal(window.shows, 1)
  assert.deepEqual(activated, [window])
})

test('pending presentation cannot revive a destroyed, replaced or quitting window', () => {
  const { create, timers, activated, closePolicy } = fixture()
  const disposed = create()
  disposed.webContents.emit('did-finish-load')
  disposed.destroyed = true
  timers.shift()()
  assert.equal(disposed.shows, 0)
  const previous = create()
  previous.webContents.emit('did-finish-load')
  const current = create()
  timers.shift()()
  assert.equal(previous.shows + current.shows, 0)
  closePolicy.quitApproved = true
  current.emit('ready-to-show')
  assert.equal(current.shows, 0)
  assert.deepEqual(activated, [])
})
