import { execFile } from 'node:child_process'
import { basename } from 'node:path'

import type { LoadedNative, NativeReadResult } from '../console-bridge/consoleNative'

export const LIVE_BENCH_POLL_INTERVAL_MS = 250
export const LIVE_BENCH_TIMEOUT_MS = 12_000
export const VISIBLE_TERMINAL_BENCH_CONSENT_ENV = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH'

export interface LiveBenchProcessIdentity {
  pid: number
  name: string
  command?: string
}

const CLI_RUNTIME_EXECUTABLES = new Set([
  'bash',
  'bun',
  'deno',
  'java',
  'node',
  'python',
  'pythonw',
  'ruby',
  'sh'
])

function executableToken(value: string): string {
  return value
    .split(/[\\/]/u)
    .at(-1)
    ?.replace(/\.(?:bat|cmd|exe|ps1)$/iu, '')
    .toLowerCase() ?? ''
}

export function matchingLiveCliProcessIds(
  processes: readonly LiveBenchProcessIdentity[],
  toolName: string,
  configuredBin: string
): number[] {
  const normalizedTool = toolName.trim().toLowerCase()
  const configuredToken = executableToken(basename(configuredBin))
  const tokens = [...new Set([
    normalizedTool,
    configuredToken,
    ...(normalizedTool === 'antigravity' ? ['agy'] : [])
  ])].filter(token => token.length >= 3)

  return processes
    .filter(process => {
      if (!Number.isInteger(process.pid) || process.pid <= 0) return false
      const executable = executableToken(process.name)
      if (tokens.includes(executable)) return true
      if (!CLI_RUNTIME_EXECUTABLES.has(executable)) return false
      const commandTokens = String(process.command ?? '').toLowerCase().split(/[^a-z0-9_-]+/u)
      return tokens.some(token => commandTokens.includes(token))
    })
    .map(process => process.pid)
    .filter((pid, index, values) => values.indexOf(pid) === index)
    .sort((left, right) => left - right)
}

export function monotonicNowMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n)
}

export async function delay(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export function isVisibleTerminalBenchEnabled(benchEnvName: string): boolean {
  return process.platform === 'win32' &&
    process.env[benchEnvName] === '1' &&
    process.env[VISIBLE_TERMINAL_BENCH_CONSENT_ENV] === '1'
}

export function execFileBounded(file: string, args: string[], timeout = 5_000): Promise<void> {
  return new Promise(resolve => {
    execFile(file, args, { timeout, windowsHide: true }, () => resolve())
  })
}

export function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''")
}

export async function cleanupProcessTree(pid?: number): Promise<void> {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return
  await execFileBounded('taskkill.exe', ['/PID', String(pid), '/T', '/F'])
}

export async function requestCmdShellExit(native: LoadedNative, pid?: number): Promise<void> {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return
  const result = native.inject(pid, 'exit /b 0', true, 1)
  if (result.ok) await delay(500)
}

export async function cleanupMarkedCmdShell(launchMarker: string, pid?: number): Promise<void> {
  if (pid && Number.isInteger(pid) && pid > 0) {
    await cleanupProcessTree(pid)
    return
  }

  const escapedMarker = escapePowerShellSingleQuoted(launchMarker)
  const script = [
    `$marker = '${escapedMarker}'`,
    "Get-CimInstance -Query \"SELECT ProcessId, Name, CommandLine FROM Win32_Process WHERE Name = 'cmd.exe'\" |",
    '  Where-Object { $_.Name -ieq "cmd.exe" -and $null -ne $_.CommandLine -and $_.CommandLine -like "*$marker*" } |',
    '  ForEach-Object { taskkill.exe /PID $_.ProcessId /T /F | Out-Null }'
  ].join('\n')
  await execFileBounded('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 15_000)
}

export async function waitForConsoleText(
  native: LoadedNative,
  pid: number,
  expected: string | RegExp,
  timeoutMs = LIVE_BENCH_TIMEOUT_MS
): Promise<NativeReadResult> {
  const deadline = monotonicNowMs() + timeoutMs
  let last: NativeReadResult = { ok: false, attached: false, error: 'not-read-yet' }

  while (monotonicNowMs() < deadline) {
    last = native.readTail(pid, 120, 20_000)
    if (last.ok && textMatches(last.text ?? '', expected)) return last
    await delay(LIVE_BENCH_POLL_INTERVAL_MS)
  }

  return last
}

function textMatches(text: string, expected: string | RegExp): boolean {
  return typeof expected === 'string' ? text.includes(expected) : expected.test(text)
}
