import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname, release, tmpdir, version as osVersion } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { loadConsoleNative } from '../console-bridge/consoleNative'
import { ExternalTerminalLauncher } from './ExternalTerminalLauncher'
import {
  cleanupMarkedCmdShell,
  cleanupProcessTree,
  isVisibleTerminalBenchEnabled,
  LIVE_BENCH_TIMEOUT_MS,
  requestCmdShellExit,
  waitForConsoleText
} from './liveBenchSupport'

// source: 0602/03-spec §5.1/§5.2 + task report §15/§16.
//
// This is a live Windows proof for the remaining `wt.exe` boundary:
//   1. launch a real Windows Terminal tab through ExternalTerminalLauncher;
//   2. resolve the marked cmd.exe tab-shell pid, not the raw wt.exe wrapper pid;
//   3. read the real console buffer through ConsoleBridge native AttachConsole;
//   4. inject real console input and observe the injected command in the console buffer.
//
// It is opt-in because it opens a real Windows Terminal tab and uses Win32 console APIs:
//   DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run ...

const ENABLED = isVisibleTerminalBenchEnabled('DEVHUB_WT_CONSOLE_BRIDGE_BENCH')
const HOST_SCHEMA_VERSION = 'devhub-r9-wt-console-bridge-host-v1'
const HOST_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1'

function timestampForFile(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function hostReportPath(): string {
  const artifactRoot = resolve(process.cwd(), 'artifacts', 'r9-wt-console-bridge-host')
  const requested = process.env.DEVHUB_WT_CONSOLE_BRIDGE_REPORT?.trim()
  const reportPath = requested
    ? resolve(process.cwd(), requested)
    : resolve(artifactRoot, `${timestampForFile()}-r9-wt-console-bridge-host.json`)
  const relativePath = relative(artifactRoot, reportPath)
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath) || !relativePath.endsWith('.json')) {
    throw new Error('DEVHUB_WT_CONSOLE_BRIDGE_REPORT must resolve to a JSON file under artifacts/r9-wt-console-bridge-host')
  }
  return reportPath
}

function readWindowsTerminalVersion(): { version: string; versionOutput: string } {
  const versionOutput = execFileSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "$package = Get-AppxPackage -Name Microsoft.WindowsTerminal | Sort-Object Version -Descending | Select-Object -First 1; if ($null -eq $package) { exit 1 }; $package.Version.ToString()"
  ], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true
  }).trim()
  const version = versionOutput.match(/\b\d+(?:\.\d+){2,3}\b/u)?.[0]
  if (!version) throw new Error(`Windows Terminal AppX package returned no parseable version: ${versionOutput.slice(0, 500)}`)
  return { version, versionOutput: versionOutput.slice(0, 500) }
}

function isConptyApiAvailable(): boolean {
  // The live bench already requires koffi for ConsoleBridge. Resolving (without calling)
  // CreatePseudoConsole proves that the current kernel exposes the ConPTY API.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi') as typeof import('koffi')
  const kernel32 = koffi.load('kernel32.dll')
  const createPseudoConsole = kernel32.func('__stdcall', 'CreatePseudoConsole', 'int32', ['int32', 'void*', 'void*', 'uint32', 'void*'])
  return typeof createPseudoConsole === 'function'
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 2_000)
}

describe.skipIf(!ENABLED)('wt ConsoleBridge live proof (win32, opt-in)', () => {
  it('launches wt, resolves the tab-shell pid, then reads and injects through ConsoleBridge', async () => {
    const reportPath = hostReportPath()
    const native = loadConsoleNative()
    const launchId = randomUUID()
    const suffix = launchId.slice(0, 8).toUpperCase()
    const readyToken = `DEVHUB_WT_READY_${suffix}`
    const injectedToken = `DEVHUB_WT_INJECT_${suffix}`
    const auditDir = mkdtempSync(join(tmpdir(), 'devhub-wt-live-'))
    const launcher = new ExternalTerminalLauncher({ auditDir })
    let attachablePid: number | undefined
    let terminalPid: number | undefined
    let windowsTerminalVersion: { version: string; versionOutput: string } | null = null
    let conptyApiAvailable = false
    let readyTokenObserved = false
    let injectedTokenObserved = false
    let charsWritten = 0
    let shellExitRequested = false
    let markedShellCleanupCompleted = false
    let terminalProcessCleanupCompleted = false
    let failure: unknown = null

    try {
      if (!native.available) throw new Error(native.reason)
      windowsTerminalVersion = readWindowsTerminalVersion()
      conptyApiAvailable = isConptyApiAvailable()
      expect(conptyApiAvailable).toBe(true)

      const launch = await launcher.launch({
        id: launchId,
        toolType: 'other',
        bin: 'powershell',
        args: ['-NoLogo', '-NoExit', '-Command', `Write-Output '${readyToken}'`],
        cwd: process.cwd(),
        env: {},
        terminalKind: 'wt',
        title: `DevHub WT Live ${suffix}`,
        audit: { confirmedBy: 'opt-in-live-bench' }
      })

      if (!launch.ok) {
        throw new Error(`wt live launch failed: ${JSON.stringify(launch)}`)
      }
      expect(launch.terminalPid).toEqual(expect.any(Number))
      expect(launch.pid).toEqual(expect.any(Number))
      terminalPid = launch.terminalPid
      attachablePid = launch.pid
      if (!attachablePid) throw new Error('wt resolver did not return an attachable pid')
      expect(terminalPid).not.toBe(attachablePid)

      const initialRead = await waitForConsoleText(native, attachablePid, readyToken)
      expect(initialRead.ok).toBe(true)
      expect(initialRead.attached).toBe(true)
      expect(initialRead.text).toContain(readyToken)
      readyTokenObserved = true

      const injected = native.inject(attachablePid, `echo ${injectedToken}`, true, 5)
      expect(injected.ok).toBe(true)
      expect(injected.charsWritten).toBe(`echo ${injectedToken}`.length)
      charsWritten = injected.charsWritten ?? 0

      const injectedRead = await waitForConsoleText(native, attachablePid, injectedToken)
      expect(injectedRead.ok).toBe(true)
      expect(injectedRead.attached).toBe(true)
      expect(injectedRead.text).toContain(injectedToken)
      injectedTokenObserved = true
    } catch (error) {
      failure = error
    } finally {
      try {
        if (native.available) {
          await requestCmdShellExit(native, attachablePid)
          shellExitRequested = true
        }
      } catch (error) {
        failure ??= error
      }
      try {
        await cleanupMarkedCmdShell(launchId, attachablePid)
        markedShellCleanupCompleted = true
      } catch (error) {
        failure ??= error
      }
      try {
        await cleanupProcessTree(terminalPid)
        terminalProcessCleanupCompleted = true
      } catch (error) {
        failure ??= error
      }

      const cleanupPassed = shellExitRequested && markedShellCleanupCompleted && terminalProcessCleanupCompleted
      const hostProofPassed = failure === null &&
        windowsTerminalVersion !== null &&
        conptyApiAvailable &&
        typeof terminalPid === 'number' &&
        typeof attachablePid === 'number' &&
        terminalPid !== attachablePid &&
        readyTokenObserved &&
        injectedTokenObserved &&
        charsWritten > 0 &&
        cleanupPassed
      const relativeReportPath = relative(process.cwd(), reportPath).replace(/\\/g, '/')
      const report = {
        schemaVersion: HOST_SCHEMA_VERSION,
        proofKind: 'r9-wt-console-bridge-host',
        capturedAt: new Date().toISOString(),
        gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
        ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
        command: HOST_COMMAND,
        reportPath: relativeReportPath,
        host: {
          platform: process.platform,
          arch: process.arch,
          windowsBuild: release(),
          windowsVersion: osVersion(),
          nodeVersion: process.version,
          stableHostReference: createHash('sha256').update(`${hostname()}\0${release()}\0${process.arch}`).digest('hex')
        },
        windowsTerminal: windowsTerminalVersion,
        conpty: { apiAvailable: conptyApiAvailable },
        launch: {
          terminalPid: terminalPid ?? null,
          attachablePid: attachablePid ?? null,
          attachablePidResolved: typeof attachablePid === 'number',
          terminalPidDistinctFromAttachablePid: typeof terminalPid === 'number' && typeof attachablePid === 'number' && terminalPid !== attachablePid
        },
        readWrite: {
          readyToken,
          injectedToken,
          readyTokenObserved,
          injectedTokenObserved,
          charsWritten,
          passed: readyTokenObserved && injectedTokenObserved && charsWritten > 0
        },
        cleanup: {
          shellExitRequested,
          markedShellCleanupCompleted,
          terminalProcessCleanupCompleted,
          passed: cleanupPassed
        },
        outcome: hostProofPassed ? 'qualifies-for-matrix-row' : 'host-proof-failed',
        hostProofPassed,
        productGateClosed: false,
        readyToClaimR9Complete: false,
        error: failure === null ? null : errorMessage(failure),
        limitations: [
          'A single-host pass is only one cross-version matrix row.',
          'At least two distinct Windows builds and Windows Terminal versions are required.',
          'Strict owner-evidence intake and an independent closure-review decision are still required.'
        ]
      }

      mkdirSync(dirname(reportPath), { recursive: true })
      writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
      const written = JSON.parse(readFileSync(reportPath, 'utf8')) as { schemaVersion?: unknown; hostProofPassed?: unknown }
      expect(written.schemaVersion).toBe(HOST_SCHEMA_VERSION)
      expect(written.hostProofPassed).toBe(hostProofPassed)
      process.stdout.write(`[DevHub][R9WtConsoleBridgeHost] ${relativeReportPath}\n`)
    }

    if (failure !== null) throw failure
  }, LIVE_BENCH_TIMEOUT_MS * 5)
})
