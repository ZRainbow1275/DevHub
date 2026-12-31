import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import type { Readable } from 'node:stream'
import { z } from 'zod'
import { windowsCimProbeLane } from '../runtime/WindowsCimProbeLane'

const MAX_RESULT_BYTES = 64 * 1024
const GRAPHICS_RETRY_DELAY_MS = 5_000
const GRAPHICS_HELPER_BACKOFF_MS = 20_000

function packagedGraphicsHelper(modulePath: string): string | undefined {
  const host = process as NodeJS.Process & { type?: string; defaultApp?: boolean; resourcesPath?: string }
  if (host.platform !== 'win32' || host.arch !== 'x64' || host.type !== 'browser' || host.defaultApp
    || !host.resourcesPath || !isAbsolute(host.resourcesPath) || !isAbsolute(modulePath)) return

  const bundledSi = join(host.resourcesPath, 'app.asar', 'node_modules', 'systeminformation', 'lib', 'index.js')
  if (relative(bundledSi, modulePath) !== '') return
  const helper = join(host.resourcesPath, 'helpers', 'devhub-graphics-inputs-win32-x64.exe')
  try {
    if (lstatSync(helper, { throwIfNoEntry: false })?.isFile()) return helper
  } catch {
    // An unreadable optional packaged helper keeps the original transport.
  }
}

const graphicsProbeResult = z.object({
  controllers: z.array(z.object({
    model: z.string().optional(),
    name: z.string().optional(),
    vram: z.number().finite().optional(),
    memoryTotal: z.number().finite().optional(),
    memoryUsed: z.number().finite().optional(),
    utilizationGpu: z.number().finite().optional()
  }).strict())
}).strict()

// The dependency's NVIDIA path uses a synchronous child command. Keep it outside the
// reusable sampling worker so an unresponsive probe can be stopped with its whole tree.
const GRAPHICS_CHILD_SCRIPT = String.raw`
'use strict'
const { setTimeout: sleep } = require('node:timers/promises')
const { performance } = require('node:perf_hooks')
const maxResultBytes = ${MAX_RESULT_BYTES}
const videoControllerCommand = 'Get-CimInstance win32_VideoController | fl *'

function countInputRows(body, columns, textColumns, limit, allowEmptyNumbers = false) {
  if (!body) return 0
  const rows = body.slice(0, -2).split('\n\n')
  const valid = body.endsWith('\n\n') && rows.length <= limit && rows.every(row => {
    const lines = row.split('\n')
    return lines.length === columns.length && columns.every((column, index) => {
      const prefix = column + ' : '
      if (!lines[index].startsWith(prefix)) return false
      const value = lines[index].slice(prefix.length)
      return index < textColumns || (allowEmptyNumbers && value === '') || /^-?\d+$/.test(value)
    })
  })
  if (!valid) throw new Error('invalid graphics input rows')
  return rows.length
}

function readNativeInputs(helper) {
  const { execFileSync } = require('node:child_process')
  const header = '--DEVHUB-GRAPHICS-INPUTS-V1--\n'
  const end = '--DEVHUB-GRAPHICS-END--\n'
  const output = execFileSync(helper, [], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    timeout: 3_400, maxBuffer: maxResultBytes
  }).replace(/\r\n/g, '\n')
  if (!output.startsWith(header) || !output.endsWith(end)) throw new Error('invalid graphics input frame')
  const sections = output.slice(header.length, -end.length).split('--DEVHUB-DRIVER-CAPACITY--\n')
  if (sections.length !== 2) throw new Error('invalid graphics input sections')
  const [video, drivers] = sections
  const rows = countInputRows(video, [
    'Name', 'AdapterCompatibility', 'PNPDeviceID', 'AdapterRAM', 'VideoMemoryType',
    'CurrentHorizontalResolution', 'CurrentVerticalResolution', 'CurrentBitsPerPixel', 'CurrentRefreshRate'
  ], 3, 64, true)
  countInputRows(drivers, ['MatchingDeviceId', 'HardwareInformation.qwMemorySize'], 1, 128)
  return { video, drivers, rows }
}

async function readGraphics() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.argv.length < 3 || process.argv.length > 4) {
    throw new Error('graphics job requires the Windows x64 ABI')
  }
  const kernel = require(process.argv[2]).load('kernel32.dll')
  const create = kernel.func('__stdcall', 'CreateJobObjectW', 'void*', ['void*', 'void*'])
  const set = kernel.func('__stdcall', 'SetInformationJobObject', 'int32', ['void*', 'int32', 'void*', 'uint32'])
  const query = kernel.func('__stdcall', 'QueryInformationJobObject', 'int32', ['void*', 'int32', 'void*', 'uint32', 'void*'])
  const assign = kernel.func('__stdcall', 'AssignProcessToJobObject', 'int32', ['void*', 'void*'])
  const current = kernel.func('__stdcall', 'GetCurrentProcess', 'void*', [])
  const close = kernel.func('__stdcall', 'CloseHandle', 'int32', ['void*'])
  const job = create(null, null)
  if (!job) throw new Error('cannot create the graphics job')
  let joined = false
  try {
    // Win32 x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION: LimitFlags is at byte 16.
    const extendedLimits = 9
    const killOnClose = 0x2000
    const limits = Buffer.alloc(144)
    limits.writeUInt32LE(killOnClose, 16)
    if (!set(job, extendedLimits, limits, limits.length)) throw new Error('cannot contain graphics children')
    limits.fill(0)
    if (!query(job, extendedLimits, limits, limits.length, null) || limits.readUInt32LE(16) !== killOnClose) {
      throw new Error('graphics job limit was not applied')
    }
    if (!assign(job, current())) throw new Error('cannot join the graphics job')
    joined = true

    // Win32 JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION: ActiveProcesses is at byte 40.
    const basicAccounting = 1
    const accounting = Buffer.alloc(48)
    const active = () => {
      if (!query(job, basicAccounting, accounting, accounting.length, null)) {
        throw new Error('cannot read graphics job accounting')
      }
      return accounting.readUInt32LE(40)
    }
    const drain = async () => {
      const deadline = performance.now() + 2_000
      for (let count = active(); count !== 1; count = active()) {
        if (count === 0 || performance.now() >= deadline) throw new Error('unexpected graphics job process count: ' + count)
        await sleep(25)
      }
    }
    const si = require(process.argv[1])
    if (typeof si.powerShellStart !== 'function' || typeof si.powerShellRelease !== 'function') {
      throw new Error('installed graphics provider does not expose the PowerShell lifecycle')
    }
    // systeminformation initializes the codepage with chcp. Let that process exit first.
    await drain()
    let result
    let videoInput
    let getVideoField
    // shortcut: systeminformation has no controller-only API; keep the stock path on upgrades.
    if (si.version?.() === '5.31.17') {
      const { dirname, join } = require('node:path')
      const util = require(join(dirname(process.argv[1]), 'util.js'))
      const query = util.powerShell
      getVideoField = util.getValue
      const displays = new Set([
        'Get-CimInstance win32_desktopmonitor | fl *',
        'Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBasicDisplayParams | fl',
        'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens',
        'Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorConnectionParams | fl'
      ])
      const skip = command => displays.has(command)
        || command.startsWith('gwmi WmiMonitorID -Namespace root\\wmi | ForEach-Object {')
      const legacy = command => {
        if (skip(command)) return Promise.resolve('')
        const response = query(command)
        if (command !== videoControllerCommand) return response
        return response.then(video => {
          videoInput = video
          return video
        })
      }
      util.powerShell = legacy
      if (process.argv[3]) {
        try {
          const { video, drivers, rows } = readNativeInputs(process.argv[3])
          const inputs = new Map([
            [videoControllerCommand, video],
            ['gp "HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\*" -ErrorAction SilentlyContinue | where MatchingDeviceId $null -NE | select MatchingDeviceId,HardwareInformation.qwMemorySize | fl', drivers]
          ])
          let unexpected = false
          util.powerShell = command => {
            if (skip(command)) return Promise.resolve('')
            const data = inputs.get(command)
            if (data === undefined) {
              unexpected = true
              throw new Error('unexpected graphics input command')
            }
            inputs.delete(command)
            return Promise.resolve(data)
          }
          const native = await si.graphics()
          if (!unexpected && inputs.size === 0 && Array.isArray(native?.controllers) && native.controllers.length === rows) {
            result = native
            videoInput = video
          }
        } catch {
          // The same owning probe can still try the original queries within its deadline.
        } finally {
          util.powerShell = legacy
          await drain()
        }
      }
    }
    if (result === undefined) {
      try {
        si.powerShellStart()
        if (active() < 2) throw new Error('graphics PowerShell did not start')
        result = await si.graphics()
      } finally {
        si.powerShellRelease()
        await drain()
      }
    }
    const parsed = Array.isArray(result?.controllers) ? result.controllers : []
    const sourceRows = typeof videoInput === 'string'
      ? videoInput.replace(/\r/g, '').split(/\n\s*\n/).filter(row => row.trim() !== '') : []
    const controllers = parsed.map((value, index) => {
      const controller = {}
      for (const key of ['model', 'name']) {
        if (typeof value?.[key] === 'string') controller[key] = value[key]
      }
      for (const key of ['vram', 'memoryTotal', 'memoryUsed', 'utilizationGpu']) {
        if (typeof value?.[key] === 'number' && Number.isFinite(value[key])) controller[key] = value[key]
      }
      // SI coerces blank AdapterRAM to 0 when the PCI QWORD lookup cannot apply.
      if (controller.vram === 0 && controller.memoryTotal === undefined && controller.model
          && sourceRows.length === parsed.length && typeof getVideoField === 'function') {
        const lines = sourceRows[index].trim().split('\n')
        const device = getVideoField(lines, 'PNPDeviceID', ':')
        if (device && !/PCI\\/i.test(device) && getVideoField(lines, 'name', ':') === controller.model
            && getVideoField(lines, 'AdapterRAM', ':') === '') delete controller.vram
      }
      return controller
    })
    // Only this process is left. Disarm the job before closing so a clean exit keeps code 0.
    limits.fill(0)
    if (!set(job, extendedLimits, limits, limits.length)) throw new Error('cannot finish the graphics job')
    if (!query(job, extendedLimits, limits, limits.length, null) || limits.readUInt32LE(16) !== 0) {
      throw new Error('graphics job did not clear its lifetime limit: ' + limits.readUInt32LE(16))
    }
    joined = false
    return { controllers }
  } finally {
    // On failure or timeout, OS exit closes the non-inheritable handle and stops any children.
    if (!joined) close(job)
  }
}

readGraphics().then(value => {
  const line = JSON.stringify(value) + '\n'
  if (Buffer.byteLength(line) > maxResultBytes) throw new Error('graphics probe result is too large')
  process.stdout.write(line)
}).catch(error => {
  process.exitCode = 1
  const failure = error instanceof Error ? error.message.split('\n', 1)[0].slice(0, 200) : 'unknown graphics failure'
  process.stdout.write(JSON.stringify({ failure }) + '\n')
})
`

/** One in-flight graphics child per sampler. Stops only the original ChildProcess handle. */
export class WindowsSiGraphicsProbe {
  private readonly admission = new AbortController()
  private waitingForAdmission = false
  private stopActive: ((reason: Error) => void) | null = null
  private retryAfter = 0
  private helperRetryAfter = 0
  private skipNextHelper = false
  private disposed = false

  constructor(
    private readonly modulePath: string,
    private readonly koffiPath: string,
    private readonly timeoutMs: number
  ) {}

  async sample(): Promise<unknown> {
    if (this.disposed || this.waitingForAdmission || this.stopActive) throw new Error('graphics probe not available')
    if (performance.now() < this.retryAfter) throw new Error('graphics probe retry cooling down')
    this.waitingForAdmission = true
    const release = await windowsCimProbeLane.acquire(this.admission.signal)
      .finally(() => { this.waitingForAdmission = false })
    if (this.disposed) {
      release()
      throw new Error('graphics probe disposed')
    }

    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' } as NodeJS.ProcessEnv
    delete env.NODE_OPTIONS
    delete env.NODE_PATH
    return new Promise((resolve, reject) => {
      let child: ChildProcessByStdio<null, Readable, Readable>
      let helper: string | undefined
      try {
        if (!this.skipNextHelper && performance.now() >= this.helperRetryAfter) {
          helper = packagedGraphicsHelper(this.modulePath)
        }
        child = spawn(process.execPath, [
          '--max-old-space-size=96', '--max-semi-space-size=4',
          '-e', GRAPHICS_CHILD_SCRIPT, '--', this.modulePath, this.koffiPath, ...(helper ? [helper] : [])
        ], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        this.skipNextHelper = false
      } catch (error) {
        release()
        reject(error)
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      // The packaged Electron runtime needs a piped stderr during vendor-process teardown.
      child.stderr.resume()
      let failure: Error | undefined
      const stop = (reason: Error): void => {
        if (failure) return
        failure = reason
        clearTimeout(timer)
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill()
        // Other metrics may continue, but no new graphics process can replace this one until close.
        reject(reason)
      }
      const timer = setTimeout(() => {
        if (helper) {
          this.helperRetryAfter = performance.now() + GRAPHICS_HELPER_BACKOFF_MS
          // Demand-driven polling may not resume until after the deadline.
          this.skipNextHelper = true
        }
        stop(new Error('graphics probe timed out'))
      }, this.timeoutMs)
      timer.unref()
      this.stopActive = stop
      child.stdout.on('data', (chunk: Buffer) => {
        if (failure) return
        bytes += chunk.length
        if (bytes > MAX_RESULT_BYTES) stop(new Error('graphics probe result is too large'))
        else chunks.push(chunk)
      })
      child.stdout.on('error', stop)
      child.stderr.on('error', stop)
      child.on('error', stop)
      child.once('close', (code, signal) => {
        clearTimeout(timer)
        // A timeout rejects before this original child and its pipe have drained.
        release()
        this.stopActive = null
        this.retryAfter = performance.now() + GRAPHICS_RETRY_DELAY_MS
        if (failure) return
        try {
          const value = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
          if (code !== 0) {
            const details = typeof value?.failure === 'string' ? ': ' + value.failure.slice(0, 200) : ''
            reject(new Error('graphics probe failed (' + (signal ?? code) + ')' + details))
          } else {
            resolve(graphicsProbeResult.parse(value))
          }
        } catch (error) {
          reject(code === 0 ? error : new Error('graphics probe failed (' + (signal ?? code) + ')'))
        }
      })
    })
  }

  dispose(): void {
    this.disposed = true
    this.admission.abort(new Error('graphics probe disposed'))
    this.stopActive?.(new Error('graphics probe disposed'))
  }
}
