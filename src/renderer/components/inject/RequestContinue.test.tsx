import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { RequestContinueArmEntry, RequestContinueConfig, RequestContinueSchedulerStreamPayload } from '@shared/schemas/inject'
import { RequestContinueToggle } from './RequestContinueToggle'
import { RequestContinueCountdownHost } from './RequestContinueCountdownHost'
import { RequestContinueConfigPanel } from './RequestContinueConfigPanel'
import i18n from '../../i18n'

// R7-NO-MOCK: these tests drive the REAL preload bridge shape (window.devhub.r8.inject.requestContinue.*)
// and the REAL component code paths. No simulated business logic — only the IPC boundary is stubbed,
// exactly as the existing InjectSafetyModal.test.tsx does for the inject namespace.

const DEFAULT_CONFIG: RequestContinueConfig = {
  enabled: false,
  text: '请继续',
  debounceMs: 6000,
  injectDelayMs: 3000,
  cooldownMs: 90000,
  idleCpuThresholdPct: 5,
  idleSampleCount: 3,
  idleResampleIntervalMs: 400,
  maxNudgesPerTask: 3,
  armOn: ['suspect', 'stalled', 'awaiting-human'],
  whitelistRequired: true,
  maxRecoveryMs: 1_800_000,
  maxNoTargetStreak: 5,
  readTailLines: 80
}

type RequestContinueArmBridgeResult = {
  transition: { kind: string; taskKey?: string; armState?: string; reason?: string }
  entry: RequestContinueArmEntry | null
}

function installRequestContinueBridge(overrides?: {
  config?: Partial<RequestContinueConfig>
  entries?: RequestContinueArmEntry[]
  armResult?: RequestContinueArmBridgeResult
}) {
  const schedulerHandlers: Array<(payload: RequestContinueSchedulerStreamPayload) => void> = []
  const config: RequestContinueConfig = { ...DEFAULT_CONFIG, ...overrides?.config }
  const entries: RequestContinueArmEntry[] = overrides?.entries ?? []

  const getConfig = vi.fn(async () => config)
  const setConfig = vi.fn(async (input: Partial<RequestContinueConfig> & { confirmedBy: string }) => ({ success: true, config: { ...config, ...input } }))
  const arm = vi.fn(async (input: { taskKey: string; armState: string }) => overrides?.armResult ?? ({
    transition: { kind: 'armed', taskKey: input.taskKey, armState: input.armState },
    entry: {
      taskKey: input.taskKey,
      schedulerState: 'armed',
      armState: input.armState,
      nudgeCount: 0,
      gaveUp: false,
      lastGate: null,
      armedAtMonotonic: 1,
      cooldownUntilMonotonic: null,
      updatedAtMonotonic: 1
    } as RequestContinueArmEntry
  }))
  const disarm = vi.fn(async () => ({ transition: { kind: 'normal' } }))
  const list = vi.fn(async () => ({ entries }))
  const confirmFirstTime = vi.fn(async () => ({ success: true }))

  const onSchedulerEvent = vi.fn((callback: (payload: RequestContinueSchedulerStreamPayload) => void) => {
    schedulerHandlers.push(callback)
    return () => {
      const index = schedulerHandlers.indexOf(callback)
      if (index >= 0) schedulerHandlers.splice(index, 1)
    }
  })

  ;(window as unknown as { devhub: unknown }).devhub = {
    r8: {
      inject: {
        confirmFirstTime,
        requestContinue: {
          getConfig,
          setConfig,
          arm,
          disarm,
          list,
          onSchedulerEvent,
          onCountdown: onSchedulerEvent
        }
      }
    }
  }

  return {
    getConfig,
    list,
    arm,
    disarm,
    setConfig,
    confirmFirstTime,
    emitScheduler: (payload: RequestContinueSchedulerStreamPayload) => {
      for (const handler of schedulerHandlers) handler(payload)
    }
  }
}

const injectingPayload: RequestContinueSchedulerStreamPayload = {
  taskKey: 'codex-1',
  schedulerState: 'injecting',
  armState: 'stalled',
  nudgeCount: 0,
  maxNudges: 3,
  gaveUp: false,
  vetoGate: null,
  countdownTotalMs: 3000,
  countdownRemainingMs: 1500,
  canCancel: true,
  emittedAt: 1_800_000_000_000
}

function renderRequestContinue(ui: Parameters<typeof render>[0]) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)
}

describe('request-continue UI', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    vi.clearAllMocks()
  })

  it('toggle is OFF by default and opening it surfaces the first-confirm modal (no immediate arm)', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(<RequestContinueToggle taskKey="codex-1" targetAlias="codex-1" cwd="D:/Projects/app" />)

    const toggle = await screen.findByTestId('request-continue-toggle')
    expect(toggle).toHaveAttribute('data-armed', 'false')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(toggle)

    // Opening surfaces the reused first-time confirmation modal; arm is NOT called until consent.
    expect(await screen.findByTestId('request-continue-first-confirm')).toBeInTheDocument()
    expect(screen.getByTestId('inject-first-time-modal').parentElement).toBe(document.body)
    expect(bridge.arm).not.toHaveBeenCalled()
  })

  it('shares one config snapshot across many task-card toggles', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(
      <>
        {Array.from({ length: 12 }, (_, index) => (
          <RequestContinueToggle
            key={index}
            taskKey={`codex-${index}`}
            targetAlias={`codex-${index}`}
          />
        ))}
      </>
    )

    expect(await screen.findAllByTestId('request-continue-toggle')).toHaveLength(12)
    await waitFor(() => {
      expect(bridge.getConfig).toHaveBeenCalledTimes(1)
      expect(bridge.list).toHaveBeenCalledTimes(1)
    })
  })

  it('arms only after the first-time confirmation writes the whitelist entry', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(<RequestContinueToggle taskKey="codex-1" targetAlias="codex-1" cwd="D:/Projects/app" />)

    fireEvent.click(await screen.findByTestId('request-continue-toggle'))
    fireEvent.click(await screen.findByTestId('inject-first-time-confirm'))

    await waitFor(() => expect(bridge.confirmFirstTime).toHaveBeenCalledWith(expect.objectContaining({
      aliasOrId: 'codex-1',
      scenario: 'watchdog-restart-resume'
    })))
    await waitFor(() => expect(bridge.arm).toHaveBeenCalledWith(expect.objectContaining({
      taskKey: 'codex-1',
      armState: 'stalled'
    })))
  })

  it('surfaces rejected arm transitions instead of treating them as success', async () => {
    const bridge = installRequestContinueBridge({
      config: { whitelistRequired: false },
      armResult: {
        transition: {
          kind: 'rejected',
          taskKey: 'codex-1',
          reason: 'E_FLAG_OFF:R9.F1.requestContinue disabled'
        },
        entry: null
      }
    })
    renderRequestContinue(<RequestContinueToggle taskKey="codex-1" targetAlias="codex-1" cwd="D:/Projects/app" />)

    const toggle = await screen.findByTestId('request-continue-toggle')
    fireEvent.click(toggle)

    await waitFor(() => expect(bridge.arm).toHaveBeenCalledWith(expect.objectContaining({ taskKey: 'codex-1' })))
    expect(await screen.findByTestId('request-continue-error')).toHaveTextContent('E_FLAG_OFF:R9.F1.requestContinue disabled')
    expect(toggle).toHaveAttribute('data-armed', 'false')
  })

  it('disarms a task that is already armed without re-prompting consent', async () => {
    const bridge = installRequestContinueBridge({
      entries: [{
        taskKey: 'codex-1',
        schedulerState: 'armed',
        armState: 'stalled',
        nudgeCount: 0,
        gaveUp: false,
        lastGate: null,
        armedAtMonotonic: 1,
        cooldownUntilMonotonic: null,
        updatedAtMonotonic: 1
      }]
    })
    renderRequestContinue(<RequestContinueToggle taskKey="codex-1" targetAlias="codex-1" />)

    const toggle = await screen.findByTestId('request-continue-toggle')
    await waitFor(() => expect(toggle).toHaveAttribute('data-armed', 'true'))
    expect(screen.getByTestId('request-continue-arm-state')).toHaveTextContent('ARMED')

    fireEvent.click(toggle)
    await waitFor(() => expect(bridge.disarm).toHaveBeenCalledWith(expect.objectContaining({ taskKey: 'codex-1' })))
  })

  it('renders the cancellable countdown when the scheduler enters INJECTING and cancel fires disarm', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(<RequestContinueCountdownHost />)

    act(() => {
      bridge.emitScheduler(injectingPayload)
    })

    expect(await screen.findByTestId('request-continue-countdown')).toBeInTheDocument()
    expect(screen.getByTestId('request-continue-countdown-remaining')).toHaveTextContent('1500ms')
    expect(screen.getByTestId('request-continue-countdown-state')).toHaveTextContent('INJECTING')
    expect(screen.getByTestId('request-continue-countdown-nudge')).toHaveTextContent('0/3')

    fireEvent.click(screen.getByTestId('request-continue-cancel'))
    await waitFor(() => expect(bridge.disarm).toHaveBeenCalledWith(expect.objectContaining({
      taskKey: 'codex-1',
      reason: 'countdown-cancelled'
    })))
  })

  it('hides the countdown once the scheduler leaves INJECTING (e.g. COOLING)', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(<RequestContinueCountdownHost />)

    act(() => { bridge.emitScheduler(injectingPayload) })
    expect(await screen.findByTestId('request-continue-countdown')).toBeInTheDocument()

    act(() => { bridge.emitScheduler({ ...injectingPayload, schedulerState: 'cooling', countdownRemainingMs: 0 }) })
    await waitFor(() => expect(screen.queryByTestId('request-continue-countdown')).not.toBeInTheDocument())
  })

  it('renders the config panel default-OFF and saves config with confirmedBy', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(<RequestContinueConfigPanel />)

    const enabled = await screen.findByTestId('request-continue-config-enabled') as HTMLInputElement
    expect(enabled.checked).toBe(false)

    fireEvent.click(enabled)
    fireEvent.click(screen.getByTestId('request-continue-config-save'))

    await waitFor(() => expect(bridge.setConfig).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      confirmedBy: 'request-continue-control'
    })))
  })

  // Regression for finding #28: requestContinueConfigSchema.text is z.string().min(1); clearing the
  // text field is a foreseeable input that otherwise round-trips an opaque raw ZodError. The panel
  // must guard client-side (disable save + inline warning) and never call setConfig with empty text.
  it('disables save and shows an inline warning when the request-continue text is cleared', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(<RequestContinueConfigPanel />)

    const textInput = await screen.findByTestId('request-continue-config-text') as HTMLInputElement
    const saveButton = screen.getByTestId('request-continue-config-save') as HTMLButtonElement
    expect(saveButton.disabled).toBe(false)

    fireEvent.change(textInput, { target: { value: '   ' } })

    expect(saveButton.disabled).toBe(true)
    expect(screen.getByTestId('request-continue-config-text-warning')).toBeInTheDocument()

    // Clicking the disabled button (or the guarded save path) must not call setConfig with empty text.
    fireEvent.click(saveButton)
    expect(bridge.setConfig).not.toHaveBeenCalled()
  })

  it('trims the request-continue text before saving once it is non-empty', async () => {
    const bridge = installRequestContinueBridge()
    renderRequestContinue(<RequestContinueConfigPanel />)

    const textInput = await screen.findByTestId('request-continue-config-text') as HTMLInputElement
    fireEvent.change(textInput, { target: { value: '  请继续  ' } })

    fireEvent.click(screen.getByTestId('request-continue-config-save'))
    await waitFor(() => expect(bridge.setConfig).toHaveBeenCalledWith(expect.objectContaining({
      text: '请继续',
      confirmedBy: 'request-continue-control'
    })))
  })

  it('renders the armed-task list with arm-state badge and supports disarm', async () => {
    const bridge = installRequestContinueBridge({
      entries: [{
        taskKey: 'gemini-2',
        schedulerState: 'cooling',
        armState: 'stalled',
        nudgeCount: 1,
        gaveUp: false,
        lastGate: null,
        armedAtMonotonic: 1,
        cooldownUntilMonotonic: 90000,
        updatedAtMonotonic: 1
      }]
    })
    renderRequestContinue(<RequestContinueConfigPanel />)

    expect(await screen.findByTestId('request-continue-armed-gemini-2')).toBeInTheDocument()
    expect(screen.getByTestId('request-continue-armed-state-gemini-2')).toHaveTextContent('COOLING')

    fireEvent.click(screen.getByTestId('request-continue-disarm-gemini-2'))
    await waitFor(() => expect(bridge.disarm).toHaveBeenCalledWith(expect.objectContaining({ taskKey: 'gemini-2' })))
  })
})
