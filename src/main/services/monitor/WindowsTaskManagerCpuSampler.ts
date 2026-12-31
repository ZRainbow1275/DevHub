import { execFileSync } from 'node:child_process'
import os from 'node:os'

import {
  selectTaskManagerCpuCounter,
  type PdhCpuCounterSource
} from './PdhSession'

const SYSTEM_TIME_OF_DAY_INFORMATION = 3
const SYSTEM_PROCESS_INFORMATION = 5
const STATUS_INFO_LENGTH_MISMATCH = 0xc0000004
const INITIAL_PROCESS_BUFFER_BYTES = 1024 * 1024
const MAX_PROCESS_BUFFER_BYTES = 64 * 1024 * 1024
const PROCESS_PREFIX_BYTES_64 = 88

export interface WindowsProcessTimeSnapshot {
  currentTime100ns: bigint
  processTimes100ns: ReadonlyMap<string, bigint>
}

export interface WindowsTaskManagerCpuSample {
  available: boolean
  totalPercent?: number
  reason?: 'warming-up' | 'unsupported' | 'native-unavailable' | 'query-failed' | 'invalid-sample'
  matchedProcessCount?: number
  newProcessCount?: number
  terminatedProcessCount?: number
}

export interface WindowsVersionInfo {
  build: number
  revision: number
  installationType: string
}

export interface WindowsTaskManagerCpuSamplerOptions {
  querySnapshot?: () => WindowsProcessTimeSnapshot
  coreCount?: number
  platform?: NodeJS.Platform
  arch?: string
}

type NtQuerySystemInformation = (
  informationClass: number,
  buffer: Buffer | null,
  bufferLength: number,
  returnLength: number[]
) => number

function processIdentity(pid: bigint, createTime: bigint): string {
  return `${pid}:${createTime}`
}

function boundedPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

/**
 * Reproduces the current Windows 11 Task Manager "standard metric": sum the
 * KernelTime + UserTime deltas of processes present in both snapshots, exclude
 * System Idle Process (PID 0), then divide by elapsed wall time and logical CPU
 * capacity. New, terminated, or PID-reused processes do not inherit another
 * process's cumulative time.
 */
export function deriveWindowsTaskManagerCpuPercent(
  previous: WindowsProcessTimeSnapshot,
  current: WindowsProcessTimeSnapshot,
  coreCount: number
): WindowsTaskManagerCpuSample {
  if (!Number.isInteger(coreCount) || coreCount <= 0) {
    return { available: false, reason: 'invalid-sample' }
  }

  const elapsed100ns = current.currentTime100ns - previous.currentTime100ns
  if (elapsed100ns <= 0n) {
    return { available: false, reason: 'invalid-sample' }
  }

  let activeDelta100ns = 0n
  let matchedProcessCount = 0
  let newProcessCount = 0
  for (const [identity, currentTime] of current.processTimes100ns) {
    const pidSeparator = identity.indexOf(':')
    const pid = pidSeparator >= 0 ? identity.slice(0, pidSeparator) : identity
    const previousTime = previous.processTimes100ns.get(identity)
    if (previousTime === undefined) {
      newProcessCount += 1
      continue
    }
    matchedProcessCount += 1
    if (pid !== '0' && currentTime >= previousTime) {
      activeDelta100ns += currentTime - previousTime
    }
  }

  let terminatedProcessCount = 0
  for (const identity of previous.processTimes100ns.keys()) {
    if (!current.processTimes100ns.has(identity)) terminatedProcessCount += 1
  }

  const capacity100ns = elapsed100ns * BigInt(coreCount)
  if (capacity100ns <= 0n) {
    return { available: false, reason: 'invalid-sample' }
  }

  // Keep integer precision until the final ratio. Both values remain far below
  // Number.MAX_VALUE over a normal sampling interval, but dividing first avoids
  // converting long-lived cumulative process times.
  const totalPercent = boundedPercent(
    Number(activeDelta100ns) / Number(capacity100ns) * 100
  )
  if (!Number.isFinite(totalPercent)) {
    return { available: false, reason: 'invalid-sample' }
  }

  return {
    available: true,
    totalPercent,
    matchedProcessCount,
    newProcessCount,
    terminatedProcessCount
  }
}

export function parseWindowsProcessTimes64(buffer: Buffer, usedLength = buffer.length): Map<string, bigint> {
  if (usedLength < PROCESS_PREFIX_BYTES_64 || usedLength > buffer.length) {
    throw new RangeError('SYSTEM_PROCESS_INFORMATION buffer length is invalid')
  }

  const result = new Map<string, bigint>()
  let offset = 0
  while (true) {
    if (offset + PROCESS_PREFIX_BYTES_64 > usedLength) {
      throw new RangeError('SYSTEM_PROCESS_INFORMATION entry exceeds its buffer')
    }
    const nextOffset = buffer.readUInt32LE(offset)
    const createTime = buffer.readBigUInt64LE(offset + 32)
    const userTime = buffer.readBigUInt64LE(offset + 40)
    const kernelTime = buffer.readBigUInt64LE(offset + 48)
    const pid = buffer.readBigUInt64LE(offset + 80)
    result.set(processIdentity(pid, createTime), userTime + kernelTime)

    if (nextOffset === 0) break
    if (nextOffset < PROCESS_PREFIX_BYTES_64 || offset + nextOffset > usedLength) {
      throw new RangeError('SYSTEM_PROCESS_INFORMATION chain is malformed')
    }
    offset += nextOffset
  }
  return result
}

function loadNtQuerySystemInformation(): NtQuerySystemInformation | null {
  if (process.platform !== 'win32') return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as typeof import('koffi')
    const ntdll = koffi.load('ntdll.dll')
    return ntdll.func(
      '__stdcall',
      'NtQuerySystemInformation',
      'int32',
      ['int32', 'void*', 'uint32', koffi.out('uint32*')]
    ) as NtQuerySystemInformation
  } catch {
    return null
  }
}

function queryNativeSnapshot(query: NtQuerySystemInformation): WindowsProcessTimeSnapshot {
  const timeBuffer = Buffer.alloc(48)
  const timeReturned = [0]
  const timeStatus = query(
    SYSTEM_TIME_OF_DAY_INFORMATION,
    timeBuffer,
    timeBuffer.length,
    timeReturned
  )
  if (timeStatus !== 0) {
    throw new Error(`SystemTimeOfDayInformation failed: 0x${(timeStatus >>> 0).toString(16)}`)
  }

  let bufferBytes = INITIAL_PROCESS_BUFFER_BYTES
  let processBuffer: Buffer | null = null
  let processReturned = 0
  while (bufferBytes <= MAX_PROCESS_BUFFER_BYTES) {
    const candidate = Buffer.allocUnsafe(bufferBytes)
    const returned = [0]
    const status = query(
      SYSTEM_PROCESS_INFORMATION,
      candidate,
      candidate.length,
      returned
    )
    if ((status >>> 0) === STATUS_INFO_LENGTH_MISMATCH) {
      const requested = returned[0] > 0 ? returned[0] * 2 : bufferBytes * 2
      bufferBytes = Math.max(bufferBytes * 2, requested)
      continue
    }
    if (status !== 0) {
      throw new Error(`SystemProcessInformation failed: 0x${(status >>> 0).toString(16)}`)
    }
    processBuffer = candidate
    processReturned = returned[0] > 0 ? returned[0] : candidate.length
    break
  }
  if (!processBuffer || processReturned > processBuffer.length) {
    throw new RangeError('SystemProcessInformation exceeded the bounded buffer')
  }

  return {
    currentTime100ns: timeBuffer.readBigUInt64LE(8),
    processTimes100ns: parseWindowsProcessTimes64(processBuffer, processReturned)
  }
}

function queryRegistryValue(valueName: 'UBR' | 'InstallationType'): string | null {
  try {
    const output = execFileSync(
      'reg.exe',
      [
        'query',
        String.raw`HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion`,
        '/v',
        valueName,
        '/reg:64'
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
    const row = output
      .split(/\r?\n/)
      .find(line => line.toLowerCase().includes(valueName.toLowerCase()))
    if (!row) return null
    const match = row.match(/\sREG_[A-Z0-9_]+\s+(.+?)\s*$/i)
    return match?.[1]?.trim() || null
  } catch {
    return null
  }
}

export function readCurrentWindowsVersionInfo(): WindowsVersionInfo {
  const releaseParts = os.release().split('.')
  const build = Number.parseInt(releaseParts[2] ?? '0', 10)
  const ubrRaw = queryRegistryValue('UBR')
  const revision = ubrRaw
    ? Number.parseInt(ubrRaw.toLowerCase().startsWith('0x') ? ubrRaw.slice(2) : ubrRaw, ubrRaw.toLowerCase().startsWith('0x') ? 16 : 10)
    : 0
  const installationType = queryRegistryValue('InstallationType')
    ?? (os.version().toLowerCase().includes('server') ? 'Server' : 'Client')
  return {
    build: Number.isFinite(build) ? build : 0,
    revision: Number.isFinite(revision) ? revision : 0,
    installationType
  }
}

export function currentTaskManagerCpuCounterSource(
  version = readCurrentWindowsVersionInfo(),
  override = process.env.DEVHUB_TASKMGR_CPU_COUNTER
): PdhCpuCounterSource {
  return selectTaskManagerCpuCounter(
    version.build,
    version.revision,
    version.installationType,
    override
  )
}

export class WindowsTaskManagerCpuSampler {
  private previous: WindowsProcessTimeSnapshot | null = null
  private readonly querySnapshot: (() => WindowsProcessTimeSnapshot) | null
  private readonly coreCount: number
  readonly supported: boolean

  constructor(options: WindowsTaskManagerCpuSamplerOptions = {}) {
    const platform = options.platform ?? process.platform
    const arch = options.arch ?? process.arch
    this.coreCount = options.coreCount ?? os.cpus().length
    const architectureSupported = arch === 'x64' || arch === 'arm64'
    if (platform !== 'win32' || !architectureSupported) {
      this.querySnapshot = null
      this.supported = false
      return
    }

    if (options.querySnapshot) {
      this.querySnapshot = options.querySnapshot
      this.supported = true
      return
    }

    const query = loadNtQuerySystemInformation()
    this.querySnapshot = query ? () => queryNativeSnapshot(query) : null
    this.supported = this.querySnapshot !== null
  }

  sample(): WindowsTaskManagerCpuSample {
    if (!this.querySnapshot) {
      return { available: false, reason: 'native-unavailable' }
    }
    try {
      const current = this.querySnapshot()
      const previous = this.previous
      this.previous = current
      if (!previous) return { available: false, reason: 'warming-up' }
      return deriveWindowsTaskManagerCpuPercent(previous, current, this.coreCount)
    } catch {
      return { available: false, reason: 'query-failed' }
    }
  }

  dispose(): void {
    this.previous = null
  }
}

export function createCurrentWindowsTaskManagerCpuSampler(): WindowsTaskManagerCpuSampler | null {
  if (process.platform !== 'win32') return null
  if (currentTaskManagerCpuCounterSource() !== 'processor-time') return null
  const sampler = new WindowsTaskManagerCpuSampler()
  return sampler.supported ? sampler : null
}
