import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEV_OBS_CHANNELS } from '@shared/observability'
import { isDevObservabilityEnabled, setupDevObservabilityHandlers } from '../main/ipc/devObservabilityHandlers'

const electronMock = vi.hoisted(() => ({
  app: { isPackaged: true },
  exposed: new Map<string, typeof window.devhub>(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  invoke: vi.fn()
}))

vi.mock('electron', () => ({
  app: electronMock.app,
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => electronMock.handlers.set(channel, handler)),
    removeHandler: vi.fn((channel: string) => electronMock.handlers.delete(channel))
  },
  contextBridge: { exposeInMainWorld: vi.fn((name: string, api: typeof window.devhub) => electronMock.exposed.set(name, api)) },
  ipcRenderer: { invoke: electronMock.invoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() }
}))

vi.mock('../main/utils/rateLimiter', () => ({ getRateLimitReport: () => ({ generatedAt: 100, channels: {} }) }))

const originalArgv = [...process.argv]

beforeEach(() => {
  vi.stubEnv('ENABLE_DEV_OBS', '')
  process.argv = [...originalArgv.filter(arg => arg !== '--enable-dev-obs')]
  electronMock.exposed.clear()
  electronMock.handlers.clear()
  electronMock.invoke.mockReset().mockResolvedValue({ generatedAt: 100, channels: {} })
})

afterEach(() => {
  process.argv = originalArgv
  vi.unstubAllEnvs()
})

// Evaluate only the actual window option expression; importing main would launch the App.
function rendererArguments(file: string, owner: string): string[] {
  const source = readFileSync(resolve(process.cwd(), file), 'utf8')
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  let ownerNode: ts.Node | undefined
  function findOwner(node: ts.Node) {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name?.getText(ast) === owner) ownerNode = node
    else ts.forEachChild(node, findOwner)
  }
  findOwner(ast)
  if (!ownerNode) throw new Error(`Missing window owner: ${owner}`)
  let expression: ts.Expression | undefined
  function findArguments(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'webPreferences' && ts.isObjectLiteralExpression(node.initializer)) {
      const entry = node.initializer.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(ast) === 'additionalArguments')
      if (entry && ts.isPropertyAssignment(entry)) expression = entry.initializer
    }
    ts.forEachChild(node, findArguments)
  }
  findArguments(ownerNode)
  if (!expression) return []
  const args: unknown = new Function('isDevObservabilityEnabled', `return (${expression.getText(ast)})`)(isDevObservabilityEnabled)
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error('Invalid window additionalArguments')
  return args
}

describe('main/preload developer observability capability', () => {
  it.each([
    { name: 'packaged default even with missing NODE_ENV', packaged: true, nodeEnv: undefined, env: '', argv: false, enabled: false },
    { name: 'packaged default under development NODE_ENV', packaged: true, nodeEnv: 'development', env: '', argv: false, enabled: false },
    { name: 'unpackaged under production NODE_ENV', packaged: false, nodeEnv: 'production', env: '', argv: false, enabled: true },
    { name: 'packaged explicit environment', packaged: true, nodeEnv: 'production', env: '1', argv: false, enabled: true },
    { name: 'packaged explicit argv', packaged: true, nodeEnv: 'production', env: '', argv: true, enabled: true }
  ])('$name uses the same capability in main and both full-preload windows', async ({ packaged, nodeEnv, env, argv, enabled }) => {
    electronMock.app.isPackaged = packaged
    vi.stubEnv('NODE_ENV', nodeEnv)
    vi.stubEnv('ENABLE_DEV_OBS', env)
    if (argv) process.argv.push('--enable-dev-obs')
    expect(isDevObservabilityEnabled()).toBe(enabled)
    const mainArgv = [...process.argv]
    for (const [file, owner] of [
      ['src/main/index.ts', 'createWindow'],
      ['src/main/services/R8RuntimeService.ts', 'createBrowserPopoutWindow']
    ]) {
      process.argv = [...mainArgv]
      const args = rendererArguments(file, owner)
      expect(args.includes('--enable-dev-obs')).toBe(enabled)
      process.argv = ['electron-renderer', ...args]
      vi.resetModules()
      await import('./index')
      const bridge = electronMock.exposed.get('devhub')
      if (!bridge) throw new Error('Missing actual preload bridge')
      expect(Boolean(bridge.devObs)).toBe(enabled)
      expect(bridge.r8.obs.getSnapshot).toBeTypeOf('function')
      expect(bridge.r8.obs.exportSnapshot).toBeTypeOf('function')
      expect(bridge.r8.obs.subscribe).toBeTypeOf('function')
      if (enabled) {
        await bridge.devObs?.getRuntimeMetrics()
        await bridge.devObs?.getThrottleReport()
        await bridge.devObs?.resetMetrics(['rss'])
        await bridge.devObs?.exportDiagnosticBundle({ includeLogs: false })
        expect(electronMock.invoke).toHaveBeenCalledWith(DEV_OBS_CHANNELS.GET_RUNTIME_METRICS)
        expect(electronMock.invoke).toHaveBeenCalledWith(DEV_OBS_CHANNELS.GET_THROTTLE_REPORT)
        expect(electronMock.invoke).toHaveBeenCalledWith(DEV_OBS_CHANNELS.RESET_RUNTIME_METRICS, ['rss'])
        expect(electronMock.invoke).toHaveBeenCalledWith(DEV_OBS_CHANNELS.EXPORT_DIAGNOSTIC_BUNDLE, { includeLogs: false })
      }
    }
  })

  it('keeps main enforcement and unavailable-collector errors distinct from public APIs', async () => {
    electronMock.app.isPackaged = true
    setupDevObservabilityHandlers()
    await expect(electronMock.handlers.get(DEV_OBS_CHANNELS.GET_RUNTIME_METRICS)?.()).rejects.toThrow('DEV_OBS_DISABLED')
    await expect(electronMock.handlers.get(DEV_OBS_CHANNELS.GET_THROTTLE_REPORT)?.()).rejects.toThrow('DEV_OBS_DISABLED')
    vi.stubEnv('ENABLE_DEV_OBS', '1')
    await expect(electronMock.handlers.get(DEV_OBS_CHANNELS.GET_RUNTIME_METRICS)?.()).rejects.toThrow('DEV_OBS_UNAVAILABLE')
    await expect(electronMock.handlers.get(DEV_OBS_CHANNELS.GET_THROTTLE_REPORT)?.()).resolves.toEqual({ generatedAt: 100, channels: {} })
  })
})
