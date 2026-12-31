import { ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { PassThrough } from 'node:stream'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { WindowsSiGraphicsProbe } from './WindowsSiGraphicsProbe'
import { windowsCimProbeLane } from '../runtime/WindowsCimProbeLane'

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const start = vi.fn()
  return { ...real, spawn: start, default: { ...real, spawn: start } }
})

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function fakeChild() {
  return Object.assign(new ChildProcess(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough()
  })
}

it.each([0, 1])('waits before restarting a graphics probe that closed with %i', async (exitCode) => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const firstChild = fakeChild()
  const secondChild = fakeChild()
  vi.mocked(spawn).mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild)
  const probe = new WindowsSiGraphicsProbe('graphics-module', 'koffi-module', 5000)
  try {
    const first = probe.sample().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    firstChild.stdout.write('{"controllers":[]}\n')
    firstChild.emit('close', exitCode, null)
    if (exitCode === 0) expect(await first).toEqual({ controllers: [] })
    else expect(await first).toBeInstanceOf(Error)

    const immediateRetry = probe.sample().catch((error: unknown) => error)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(await immediateRetry).toMatchObject({ message: 'graphics probe retry cooling down' })

    vi.advanceTimersByTime(5000)
    const retry = probe.sample()
    await vi.advanceTimersByTimeAsync(0)
    expect(spawn).toHaveBeenCalledTimes(2)
    secondChild.stdout.write('{"controllers":[{"model":"test adapter","vram":1024}]}\n')
    secondChild.emit('close', 0, null)
    await expect(retry).resolves.toEqual({ controllers: [{ model: 'test adapter', vram: 1024 }] })
  } finally {
    probe.dispose()
  }
})

it('holds the shared CIM slot until the timed-out graphics child actually closes', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const child = fakeChild()
  vi.mocked(spawn).mockReturnValueOnce(child)
  const probe = new WindowsSiGraphicsProbe('graphics-module', 'koffi-module', 5000)
  const result = probe.sample().catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(0)
  expect(spawn).toHaveBeenCalledTimes(1)

  const admitted = vi.fn()
  const inventory = windowsCimProbeLane.acquire().then(release => { admitted(); return release })
  try {
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toMatchObject({ message: 'graphics probe timed out' })
    expect(admitted).not.toHaveBeenCalled()
  } finally {
    child.emit('close', null, 'SIGTERM')
    const release = await inventory
    release()
    probe.dispose()
  }
  expect(admitted).toHaveBeenCalledTimes(1)
})

it('does not open a graphics child when disposed while inventory owns the shared slot', async () => {
  const release = await windowsCimProbeLane.acquire()
  const probe = new WindowsSiGraphicsProbe('graphics-module', 'koffi-module', 5000)
  const result = probe.sample().catch((error: unknown) => error)
  try {
    probe.dispose()
    expect(await result).toMatchObject({ message: 'graphics probe disposed' })
  } finally {
    release()
  }
  const next = await windowsCimProbeLane.acquire()
  next()
  expect(spawn).not.toHaveBeenCalled()
})

const helperName = 'devhub-graphics-inputs-win32-x64.exe'
const videoCommand = 'Get-CimInstance win32_VideoController | fl *'
const driverCommand = 'gp "HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\*" -ErrorAction SilentlyContinue | where MatchingDeviceId $null -NE | select MatchingDeviceId,HardwareInformation.qwMemorySize | fl'
const displayCommand = 'Get-CimInstance win32_desktopmonitor | fl *'
function videoRows(devices: ReadonlyArray<readonly [name: string, pnp: string, ram: string]>) {
  return devices.map(([name, pnp, ram]) => [
    'Name : ' + name, 'AdapterCompatibility : Test', 'PNPDeviceID : ' + pnp,
    'AdapterRAM : ' + ram, 'VideoMemoryType : 2', 'CurrentHorizontalResolution : ',
    'CurrentVerticalResolution : ', 'CurrentBitsPerPixel : ', 'CurrentRefreshRate : ', '', ''
  ].join('\n')).join('')
}
const video = videoRows([
  ['Test GPU', 'PCI\\VEN_10DE&DEV_2520', '4293918720'],
  ['Live Vendor GPU', 'PCI\\VEN_10DE&DEV_2521', '4293918720']
])
const drivers = 'MatchingDeviceId : PCI\\VEN_10DE&DEV_2520\nHardwareInformation.qwMemorySize : 6442450944\n\n'
const frame = (video: string, registry: string) =>
  '--DEVHUB-GRAPHICS-INPUTS-V1--\n' + video + '--DEVHUB-DRIVER-CAPACITY--\n' + registry + '--DEVHUB-GRAPHICS-END--\n'
const nativePayload = frame(video, drivers)
const expected = { controllers: [{ model: 'Test GPU', vram: 6144 }, { model: 'Live Vendor GPU', vram: 8192, memoryTotal: 8192, memoryUsed: 256, utilizationGpu: 30 }] }

function lastProbeArgs() {
  const [, args] = vi.mocked(spawn).mock.calls.at(-1) ?? []
  if (!Array.isArray(args)) throw new Error('graphics child arguments missing')
  return args
}

async function captureInvocation(modulePath: string) {
  const child = fakeChild()
  vi.mocked(spawn).mockReturnValueOnce(child)
  const probe = new WindowsSiGraphicsProbe(modulePath, 'koffi-module', 5000)
  try {
    const result = probe.sample()
    await new Promise<void>(resolve => setImmediate(resolve))
    child.stdout.write('{"controllers":[]}\n')
    child.emit('close', 0, null)
    await result
    return lastProbeArgs()
  } finally {
    probe.dispose()
  }
}

function packagedProbeFixture() {
  const resources = mkdtempSync(join(tmpdir(), 'devhub-graphics-'))
  const modulePath = join(resources, 'app.asar', 'node_modules', 'systeminformation', 'lib', 'index.js')
  const directory = join(resources, 'helpers')
  const helper = join(directory, helperName)
  const host = { platform: 'win32', arch: 'x64', type: 'browser', defaultApp: false, resourcesPath: resources }
  const setHost = (overrides: Partial<typeof host> = {}) => {
    vi.stubGlobal('process', Object.defineProperties(Object.create(process) as object,
      Object.fromEntries(Object.entries({ ...host, ...overrides }).map(([key, value]) => [key, { value }]))))
  }
  mkdirSync(directory)
  writeFileSync(helper, '')
  let exists = true
  const removeHelper = () => {
    unlinkSync(helper)
    exists = false
  }
  const cleanup = () => {
    if (exists) removeHelper()
    rmdirSync(directory)
    rmdirSync(resources)
  }
  return { resources, modulePath, helper, setHost, removeHelper, cleanup }
}

it('passes only the fixed Windows x64 packaged graphics helper', async () => {
  const { resources, modulePath, helper, setHost, removeHelper, cleanup } = packagedProbeFixture()
  try {
    setHost()
    expect((await captureInvocation(modulePath)).slice(5)).toEqual([modulePath, 'koffi-module', helper])
    expect((await captureInvocation(join(resources, 'external', 'index.js'))).slice(7)).toEqual([])
    setHost({ defaultApp: true })
    expect((await captureInvocation(modulePath)).slice(7)).toEqual([])
    setHost({ arch: 'arm64' })
    expect((await captureInvocation(modulePath)).slice(7)).toEqual([])
    removeHelper()
    setHost()
    expect((await captureInvocation(modulePath)).slice(7)).toEqual([])
  } finally {
    cleanup()
  }
})

it.each([0, 60_000])('takes one eligible legacy sample after a total helper timeout even with %i ms parked', async parkedMs => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const { modulePath, helper, setHost, cleanup } = packagedProbeFixture()
  setHost()
  const children = Array.from({ length: parkedMs === 0 ? 4 : 3 }, (_, index) =>
    Object.assign(fakeChild(), { pid: 7020 + index, kill: vi.fn(() => true) }))
  for (const child of children) vi.mocked(spawn).mockReturnValueOnce(child)
  const probe = new WindowsSiGraphicsProbe(modulePath, 'koffi-module', 5000)
  try {
    const first = probe.sample().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(lastProbeArgs().slice(7)).toEqual([helper])
    expect(children[0].kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await first).toMatchObject({ message: 'graphics probe timed out' })
    expect(children[0].kill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(250)
    await expect(probe.sample()).rejects.toThrow('graphics probe not available')
    children[0].emit('close', null, 'SIGTERM')

    await vi.advanceTimersByTimeAsync(4_999)
    await expect(probe.sample()).rejects.toThrow('graphics probe retry cooling down')
    await vi.advanceTimersByTimeAsync(1 + parkedMs)
    const legacy = probe.sample().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(lastProbeArgs().slice(7)).toEqual([])
    expect(children[1].kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await legacy).toMatchObject({ message: 'graphics probe timed out' })
    children[1].emit('close', null, 'SIGTERM')

    await vi.advanceTimersByTimeAsync(5_000)
    if (parkedMs === 0) {
      const withinBackoff = probe.sample().catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(400)
      expect(lastProbeArgs().slice(7)).toEqual([])
      children[2].emit('close', 1, null)
      expect(await withinBackoff).toMatchObject({ message: 'graphics probe failed (1)' })
      await vi.advanceTimersByTimeAsync(5_000)
    }
    const recovered = probe.sample()
    await vi.advanceTimersByTimeAsync(400)
    expect(lastProbeArgs().slice(7)).toEqual([helper])
    const recoveredChild = children[children.length - 1]
    recoveredChild.stdout.write('{"controllers":[{"model":"GPU","vram":6144}]}\n')
    recoveredChild.emit('close', 0, null)
    await expect(recovered).resolves.toEqual({ controllers: [{ model: 'GPU', vram: 6144 }] })
    expect(spawn).toHaveBeenCalledTimes(children.length)
  } finally {
    probe.dispose()
    for (const child of children) child.emit('close', null, 'SIGTERM')
    cleanup()
  }
})

async function invokeChildScript(payload: string | Error, {
  version = '5.31.17', extraCommand, useHelper = true, legacyVideo, providerResult = expected
}: { version?: string; extraCommand?: string; useHelper?: boolean; legacyVideo?: string; providerResult?: typeof expected } = {}) {
  const modulePath = resolvePath('package', 'systeminformation', 'lib', 'index.js')
  const helper = resolvePath('package', 'helpers', helperName)
  const args = await captureInvocation(modulePath)
  let flags = 0
  let active = 1
  const start = vi.fn(() => { active++ })
  const release = vi.fn(() => { active-- })
  const legacy = vi.fn(async (command: string) => command === videoCommand && legacyVideo !== undefined ? legacyVideo : 'legacy')
  const util = {
    powerShell: (command: string): Promise<string> => legacy(command),
    getValue: (lines: string[], property: string) => lines.find(line => line.toLowerCase().startsWith(property.toLowerCase()))
      ?.split(':').slice(1).join(':').trim() ?? ''
  }
  const commands = [videoCommand, driverCommand, displayCommand, ...(extraCommand ? [extraCommand] : [])]
  const replies: string[][] = []
  const si = {
    version: () => version, powerShellStart: start, powerShellRelease: release,
    graphics: async () => {
      try {
        replies.push(await Promise.all(commands.map(command => util.powerShell(command))))
      } catch {
        return { controllers: [] }
      }
      return providerResult
    }
  }
  const execute = vi.fn(() => {
    if (payload instanceof Error) {
      active = 2
      throw payload
    }
    return payload
  })
  const api: Record<string, (...args: never[]) => unknown> = {
    CreateJobObjectW: () => ({}),
    SetInformationJobObject: (_job: unknown, _kind: number, data: Buffer) => { flags = data.readUInt32LE(16); return 1 },
    QueryInformationJobObject: (_job: unknown, kind: number, data: Buffer) => {
      data.writeUInt32LE(kind === 9 ? flags : active, kind === 9 ? 16 : 40)
      return 1
    },
    AssignProcessToJobObject: () => 1, GetCurrentProcess: () => 0, CloseHandle: () => 1
  }
  const drain = vi.fn(async () => { active = 1 })
  const modules = new Map<string, unknown>([
    ['node:timers/promises', { setTimeout: drain }], ['node:perf_hooks', { performance }],
    ['node:path', { dirname, join }], ['node:child_process', { execFileSync: execute }],
    ['koffi-module', { load: () => ({ func: (_abi: string, name: string) => api[name] }) }],
    [modulePath, si], [join(dirname(modulePath), 'util.js'), util]
  ])
  const result = await new Promise<unknown>(resolve => runInNewContext(args[3], {
    Buffer, require: (id: string) => modules.get(id),
    process: { platform: 'win32', arch: 'x64', argv: [process.execPath, modulePath, 'koffi-module', ...(useHelper ? [helper] : [])],
      stdout: { write: (line: string) => resolve(JSON.parse(line) as unknown) } }
  }))
  return { result, replies, execute, start, release, legacy, drain, helper }
}

it('feeds the two pinned inputs without PowerShell and preserves optional vendor fields', async () => {
  const { result, replies, execute, start, release, legacy, helper } = await invokeChildScript(nativePayload.replace(/\n/g, '\r\n'))
  expect(execute).toHaveBeenCalledExactlyOnceWith(helper, [], expect.objectContaining({
    timeout: 3400, maxBuffer: 64 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  }))
  expect(start).not.toHaveBeenCalled()
  expect(release).not.toHaveBeenCalled()
  expect(legacy).not.toHaveBeenCalled()
  expect(replies).toEqual([[video, drivers, '']])
  expect(result).toEqual(expected)
})

it.each([
  ['bad frame', nativePayload.replace('--DEVHUB-GRAPHICS-END--\n', ''), '5.31.17', undefined],
  ['bad capacity', nativePayload.replace('6442450944', 'not a number'), '5.31.17', undefined],
  ['helper timeout', Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), '5.31.17', undefined],
  ['helper execution error', new Error('failed to launch'), '5.31.17', undefined],
  ['different provider version', nativePayload, '5.31.18', undefined],
  ['unexpected provider query', nativePayload, '5.31.17', 'unexpected query']
] as const)('uses the legacy path for %s', async (_label, payload, version, extraCommand) => {
  const { result, execute, start, release, legacy, drain } = await invokeChildScript(payload, { version, extraCommand })
  expect(result).toEqual(expected)
  expect(execute).toHaveBeenCalledTimes(version === '5.31.17' ? 1 : 0)
  expect(start).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledTimes(1)
  expect(legacy.mock.calls.flat()).toEqual([
    videoCommand, driverCommand, ...(version === '5.31.17' ? [] : [displayCommand]), ...(extraCommand ? [extraCommand] : [])
  ])
  if (payload instanceof Error) expect(drain).toHaveBeenCalledBefore(start)
})

it.each(['helper', 'legacy'] as const)('makes only a source-matched missing non-PCI zero unknown in the %s path', async path => {
  const source = videoRows([
    ['Oray virtual adapter', 'ROOT\\IDD\\0000', ''],
    ['Reported zero', 'ROOT\\IDD\\0001', '0'],
    ['Driver QWORD zero', 'PCI\\VEN_10DE&DEV_2520', ''],
    ['Missing PCI identity', '', ''],
    ['Unmatched source model', 'ROOT\\IDD\\0002', ''],
    ['Live Vendor GPU', 'PCI\\VEN_10DE&DEV_2521', '4293918720']
  ])
  const providerResult = { controllers: [
    { model: 'Oray virtual adapter', vram: 0 }, { model: 'Reported zero', vram: 0 },
    { model: 'Driver QWORD zero', vram: 0 }, { model: 'Missing PCI identity', vram: 0 },
    { model: 'Other result model', vram: 0 }, expected.controllers[1]
  ] }
  const useHelper = path === 'helper'
  const { result, start } = await invokeChildScript(frame(source, drivers.replace('6442450944', '0')), {
    useHelper, legacyVideo: source.replace(/ : /g, '             : ').replace(/\n/g, '\r\n'), providerResult
  })
  expect(start).toHaveBeenCalledTimes(useHelper ? 0 : 1)
  expect(result).toEqual({ controllers: [{ model: 'Oray virtual adapter' }, ...providerResult.controllers.slice(1)] })
})
