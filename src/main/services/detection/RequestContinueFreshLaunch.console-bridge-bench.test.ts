import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

import { requestContinueConfigSchema, type RequestContinueConfig } from '@shared/schemas/inject'
import { loadConsoleNative } from '../console-bridge/consoleNative'
import { ExternalTerminalLauncher } from '../launcher/ExternalTerminalLauncher'
import {
  cleanupMarkedCmdShell,
  cleanupProcessTree,
  delay,
  isVisibleTerminalBenchEnabled,
  LIVE_BENCH_TIMEOUT_MS,
  requestCmdShellExit,
  waitForConsoleText
} from '../launcher/liveBenchSupport'
import {
  RequestContinueScheduler,
  buildGateInputsFromSamples,
  type RequestContinueSample
} from './RequestContinueScheduler'

// source: 0602/01-spec §3.8 + task report §21.4.
//
// This is an opt-in live Windows proof for the remaining fresh-launch physical request-continue path:
//   1. launch a real Windows Terminal tab through the production ExternalTerminalLauncher;
//   2. resolve the marked cmd.exe tab-shell pid (not wt.exe wrapper pid);
//   3. write a real stalled/awaiting-input tail into that console through native ConsoleBridge;
//   4. sample the real console buffer and drive the production RequestContinueScheduler gates;
//   5. inject the configured CJK request-continue text through native ConsoleBridge;
//   6. read the injected text back from the real console buffer.
//
// It does not claim auth-backed AI model execution or a 120s no-false-complete matrix. It proves that a
// freshly launched external terminal can be gated and physically nudged by the same launcher +
// ConsoleBridge + scheduler primitives the product path uses.
//
// DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_REQUEST_CONTINUE_FRESH_LAUNCH_BENCH=1 pnpm exec vitest run ...

const ENABLED = isVisibleTerminalBenchEnabled('DEVHUB_REQUEST_CONTINUE_FRESH_LAUNCH_BENCH')
const REPORT_PATH = process.env.DEVHUB_REQUEST_CONTINUE_FRESH_LAUNCH_REPORT

interface FreshLaunchProofReport {
  schemaVersion: 'devhub-request-continue-fresh-launch-proof-v1'
  generatedAt: string
  hostPlatform: NodeJS.Platform
  allPassed: boolean
  proofKind: 'live-fresh-launch-consolebridge-proof'
  launch: {
    terminalPid: number
    attachablePid: number
  }
  scheduler: {
    taskKey: string
    armTransition: unknown
    injectTransition: unknown
    coolingTransition: unknown
  }
  gates: {
    readAvailable: boolean
    spinnerPresent: boolean
    contentBusy: boolean
    targetedTailMatched: boolean
    idleSampleCount: number
    vetoGate: string | null
  }
  injection: {
    text: string
    ok: boolean
    charsWritten: number | null
    readbackContainsText: boolean
  }
  evidence: {
    readyToken: string
    stallToken: string
    excerpt: string
  }
  limitations: string[]
}

function config(): RequestContinueConfig {
  return requestContinueConfigSchema.parse({
    enabled: true,
    debounceMs: 0,
    injectDelayMs: 0,
    cooldownMs: 90_000,
    idleCpuThresholdPct: 5,
    idleSampleCount: 3,
    idleResampleIntervalMs: 200,
    whitelistRequired: true,
    maxNudgesPerTask: 3
  })
}

function monotonicSource(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms
    }
  }
}

async function sampleLiveTail(
  native: ReturnType<typeof loadConsoleNative> & { available: true },
  pid: number,
  inputConfig: RequestContinueConfig
): Promise<RequestContinueSample[]> {
  const samples: RequestContinueSample[] = []
  for (let i = 0; i < inputConfig.idleSampleCount; i += 1) {
    const read = native.readTail(pid, inputConfig.readTailLines, 20_000)
    samples.push({
      rawTail: read.ok && typeof read.text === 'string' ? read.text : null,
      available: read.ok && typeof read.text === 'string',
      cpuPct: 0
    })
    if (i + 1 < inputConfig.idleSampleCount) await delay(inputConfig.idleResampleIntervalMs)
  }
  return samples
}

function writeReport(report: FreshLaunchProofReport): void {
  if (!REPORT_PATH) return
  const dir = dirname(REPORT_PATH)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

function tailExcerpt(text: string | null): string {
  return String(text ?? '').slice(-1600)
}

describe.skipIf(!ENABLED)('request-continue fresh-launch physical proof (win32, opt-in)', () => {
  it('launches a real wt tab, passes policy gates on live read-tail, injects 请继续, and reads it back', async () => {
    const native = loadConsoleNative()
    if (!native.available) throw new Error(native.reason)

    const launchId = randomUUID()
    const suffix = launchId.slice(0, 8).toUpperCase()
    const readyToken = `DEVHUB_RC_READY_${suffix}`
    const stallToken = `DEVHUB_RC_STALLED_${suffix}`
    const auditDir = mkdtempSync(join(tmpdir(), 'devhub-rc-fresh-'))
    const launcher = new ExternalTerminalLauncher({ auditDir })
    const inputConfig = config()
    const taskKey = `fresh-launch-${suffix}`
    const clock = monotonicSource()
    const scheduler = new RequestContinueScheduler({
      config: inputConfig,
      isEnabled: () => true,
      monotonicNow: clock.now
    })
    let attachablePid: number | undefined
    let terminalPid: number | undefined
    let report: FreshLaunchProofReport | null = null

    try {
      const launch = await launcher.launch({
        id: launchId,
        toolType: 'claude-code',
        bin: 'cmd',
        args: ['/K', 'echo', readyToken],
        cwd: process.cwd(),
        env: {},
        terminalKind: 'wt',
        title: `DevHub RC Live ${suffix}`,
        audit: { confirmedBy: 'opt-in-request-continue-fresh-launch' }
      })

      if (!launch.ok) throw new Error(`request-continue fresh launch failed: ${JSON.stringify(launch)}`)
      expect(launch.terminalPid).toEqual(expect.any(Number))
      expect(launch.pid).toEqual(expect.any(Number))
      terminalPid = launch.terminalPid
      if (!terminalPid) throw new Error('fresh launch did not return a terminal pid')
      attachablePid = launch.pid
      if (!attachablePid) throw new Error('fresh launch did not return an attachable pid')

      const readyRead = await waitForConsoleText(native, attachablePid, readyToken)
      expect(readyRead.ok).toBe(true)
      expect(readyRead.attached).toBe(true)
      expect(readyRead.text).toContain(readyToken)

      const stallLine = `echo task stalled no progress ${stallToken}`
      const waitingLine = 'echo waiting for input'
      const wroteStall = native.inject(attachablePid, stallLine, true, 5)
      expect(wroteStall.ok).toBe(true)
      const wroteWaiting = native.inject(attachablePid, waitingLine, true, 5)
      expect(wroteWaiting.ok).toBe(true)

      const stallRead = await waitForConsoleText(native, attachablePid, stallToken)
      expect(stallRead.ok).toBe(true)
      expect(stallRead.text).toContain(stallToken)
      const waitingRead = await waitForConsoleText(native, attachablePid, 'waiting for input')
      expect(waitingRead.ok).toBe(true)
      expect(waitingRead.text).toContain('waiting for input')

      const samples = await sampleLiveTail(native, attachablePid, inputConfig)
      const gateInputs = buildGateInputsFromSamples(inputConfig, samples)
      expect(gateInputs.readAvailable).toBe(true)
      expect(gateInputs.spinnerPresent).toBe(false)
      expect(gateInputs.contentBusy).toBe(false)
      expect(gateInputs.readTail).toContain(stallToken)

      const armTransition = scheduler.arm(taskKey, 'stalled')
      expect(armTransition.kind).toBe('armed')
      const injectTransition = scheduler.evaluateForInject(taskKey, gateInputs)
      expect(injectTransition.kind).toBe('inject')

      const injected = native.inject(attachablePid, inputConfig.text, true, 5)
      expect(injected.ok).toBe(true)
      expect(injected.charsWritten).toBe(inputConfig.text.length)
      const coolingTransition = scheduler.reportInjectResult(taskKey, { success: injected.ok })
      expect(coolingTransition.kind).toBe('cooling')

      const continueRead = await waitForConsoleText(native, attachablePid, inputConfig.text)
      expect(continueRead.ok).toBe(true)
      expect(continueRead.text).toContain(inputConfig.text)

      const passingReport: FreshLaunchProofReport = {
        schemaVersion: 'devhub-request-continue-fresh-launch-proof-v1',
        generatedAt: new Date().toISOString(),
        hostPlatform: process.platform,
        allPassed: true,
        proofKind: 'live-fresh-launch-consolebridge-proof',
        launch: {
          terminalPid,
          attachablePid
        },
        scheduler: {
          taskKey,
          armTransition,
          injectTransition,
          coolingTransition
        },
        gates: {
          readAvailable: gateInputs.readAvailable,
          spinnerPresent: gateInputs.spinnerPresent,
          contentBusy: gateInputs.contentBusy,
          targetedTailMatched: injectTransition.kind === 'inject' && injectTransition.targeted,
          idleSampleCount: gateInputs.idleResamples.length,
          vetoGate: null
        },
        injection: {
          text: inputConfig.text,
          ok: injected.ok,
          charsWritten: injected.charsWritten ?? null,
          readbackContainsText: continueRead.text?.includes(inputConfig.text) === true
        },
        evidence: {
          readyToken,
          stallToken,
          excerpt: tailExcerpt(continueRead.text ?? gateInputs.readTail)
        },
        limitations: [
          'This proof launches a real external Windows Terminal and physically injects through native ConsoleBridge.',
          'It uses a controlled cmd.exe tab-shell with real console output, not an auth-backed AI model run.',
          'It complements but does not replace the real CLI 120s no-false-complete matrix or the 30-minute Claude oracle.'
        ]
      }
      report = passingReport
      writeReport(report)
    } finally {
      if (report === null && REPORT_PATH) {
        writeReport({
          schemaVersion: 'devhub-request-continue-fresh-launch-proof-v1',
          generatedAt: new Date().toISOString(),
          hostPlatform: process.platform,
          allPassed: false,
          proofKind: 'live-fresh-launch-consolebridge-proof',
          launch: {
            terminalPid: 0,
            attachablePid: attachablePid ?? 0
          },
          scheduler: {
            taskKey,
            armTransition: null,
            injectTransition: null,
            coolingTransition: null
          },
          gates: {
            readAvailable: false,
            spinnerPresent: false,
            contentBusy: false,
            targetedTailMatched: false,
            idleSampleCount: 0,
            vetoGate: 'test-failed-before-report'
          },
          injection: {
            text: inputConfig.text,
            ok: false,
            charsWritten: null,
            readbackContainsText: false
          },
          evidence: {
            readyToken,
            stallToken,
            excerpt: ''
          },
          limitations: ['The live proof failed before a passing report could be written. Inspect the Vitest failure output.']
        })
      }
      await requestCmdShellExit(native, attachablePid)
      await cleanupMarkedCmdShell(launchId, attachablePid)
      await cleanupProcessTree(terminalPid)
    }
  }, LIVE_BENCH_TIMEOUT_MS * 4)
})
