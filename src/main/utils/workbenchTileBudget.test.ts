import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { applyWorkbenchTileBudget } from './workbenchTileBudget'

const display = (width: number, height: number, scaleFactor = 1) => ({
  bounds: { x: 0, y: 0, width, height },
  scaleFactor
})

const makeCommandLine = (...switches: string[]) => ({
  hasSwitch: vi.fn((name: string) => switches.includes(name)),
  appendSwitch: vi.fn()
})

describe('applyWorkbenchTileBudget', () => {
  it.each([
    { setup: '1080p below the 48 MiB floor', displays: [display(1920, 1080)], budget: '48' },
    { setup: '1440p', displays: [display(2560, 1440)], budget: '48' },
    { setup: 'mixed DPI with a larger secondary 4K display', displays: [display(4096, 1080), display(2560, 1440, 1.5)], budget: '96' },
    { setup: '5120x1440 just above the 80 MiB step', displays: [display(5120, 1440)], budget: '96' },
    { setup: 'one aligned 96 MiB measurement among invalid displays', displays: [display(4096, 2048), display(7680, 4320, Number.NaN)], budget: '96' }
  ])('sets the budget once for $setup', ({ displays, budget }) => {
    const commandLine = makeCommandLine()
    const getAllDisplays = vi.fn(() => displays)

    applyWorkbenchTileBudget(commandLine, getAllDisplays, 'win32', 'x64')

    expect(getAllDisplays).toHaveBeenCalledTimes(1)
    expect(commandLine.appendSwitch).toHaveBeenCalledExactlyOnceWith('force-gpu-mem-available-mb', budget)
  })

  it.each(['force-gpu-mem-available-mb', 'disable-gpu', 'disable-gpu-compositing'])(
    'honors %s without querying displays', (existing) => {
      const commandLine = makeCommandLine(existing)
      const getAllDisplays = vi.fn(() => [display(2560, 1440)])

      applyWorkbenchTileBudget(commandLine, getAllDisplays, 'win32', 'x64')

      expect(getAllDisplays).not.toHaveBeenCalled()
      expect(commandLine.appendSwitch).not.toHaveBeenCalled()
    }
  )

  it.each([
    { platform: 'win32', arch: 'arm64' },
    { platform: 'linux', arch: 'x64' }
  ] as const)('does not query displays on $platform $arch', ({ platform, arch }) => {
    const commandLine = makeCommandLine()
    const getAllDisplays = vi.fn(() => [display(2560, 1440)])

    applyWorkbenchTileBudget(commandLine, getAllDisplays, platform, arch)

    expect(getAllDisplays).not.toHaveBeenCalled()
    expect(commandLine.appendSwitch).not.toHaveBeenCalled()
  })

  it.each([
    { setup: 'no displays', displays: [] },
    { setup: 'invalid geometry', displays: [display(0, 1440), display(-2560, -1440), display(2560, 1440, -1), display(Infinity, 1440)] }
  ])('keeps the Chromium default with $setup', ({ displays }) => {
    const commandLine = makeCommandLine()

    applyWorkbenchTileBudget(commandLine, () => displays, 'win32', 'x64')

    expect(commandLine.appendSwitch).not.toHaveBeenCalled()
  })

  it('configures the workbench after Electron is ready and before the first window', () => {
    const source = readFileSync(resolve('src/main/index.ts'), 'utf8')
    const ready = source.indexOf('app.whenReady().then(async () => {')
    const configure = source.indexOf('applyWorkbenchTileBudget(app.commandLine, () => screen.getAllDisplays())')
    const firstWindow = source.indexOf('\n  createWindow()', ready)

    expect(ready).toBeGreaterThanOrEqual(0)
    expect(configure).toBeGreaterThan(ready)
    expect(configure).toBeLessThan(firstWindow)
  })
})
