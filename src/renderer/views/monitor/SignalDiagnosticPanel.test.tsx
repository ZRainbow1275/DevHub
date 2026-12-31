import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SignalDiagnosticPanel } from './SignalDiagnosticPanel'

describe('SignalDiagnosticPanel', () => {
  it('loads diagnostic explanations from the typed preload bridge only after expansion', async () => {
    const diagnosticExplain = vi.fn(async () => ({
      instanceId: 'ai-window-1',
      currentTaskState: 'idle' as const,
      suggestedAction: 'report-misreport',
      topReasons: [
        { reasonText: 'CLI parser signal contributed 70.0% with confidence 90.0%.', sourceCitation: 'cli_parse', contributionPct: 0.7 }
      ],
      recentTransitions: []
    }))
    const reportMisreport = vi.fn()
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { r8: { ai: { diagnosticExplain, reportMisreport } } }
    })

    render(<SignalDiagnosticPanel instanceId="ai-window-1" />)
    expect(diagnosticExplain).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /信号诊断/ }))

    await waitFor(() => expect(diagnosticExplain).toHaveBeenCalledWith('ai-window-1'))
    expect(await screen.findByText(/CLI parser signal/)).toBeInTheDocument()
    expect(screen.getByText(/source=cli_parse/)).toBeInTheDocument()
    expect(screen.getByText(/contribution=70.0%/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '标记检测正确' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '标记检测错误' })).toBeInTheDocument()
    expect(reportMisreport).not.toHaveBeenCalled()
  })

  it('renders the R9 content signal, ever-active gate, and termination reason when present', async () => {
    // source: 01-spec §5 — extended diagnostic surface for content/spinner/everActive/termination.
    const diagnosticExplain = vi.fn(async () => ({
      instanceId: 'ai-window-2',
      currentTaskState: 'idle' as const,
      suggestedAction: 'wait' as const,
      topReasons: [{ reasonText: 'idle', sourceCitation: 'process_cpu_io', contributionPct: 0.5 }],
      recentTransitions: [],
      contentSignal: { available: true, progress: 0.4, confidence: 0.8, spinnerPresent: true, excerpt: 'working', observedAt: 1 },
      everActive: { everActive: false, reason: 'none' as const, suppressedCompletion: true, observedAt: 1 },
      terminationReason: 'stalled' as const,
      terminationEvidence: 'stall-duration>=12min'
    }))
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { r8: { ai: { diagnosticExplain, reportMisreport: vi.fn() } } }
    })

    render(<SignalDiagnosticPanel instanceId="ai-window-2" />)
    fireEvent.click(screen.getByRole('button', { name: /信号诊断/ }))

    await waitFor(() => expect(diagnosticExplain).toHaveBeenCalledWith('ai-window-2'))
    expect(await screen.findByText(/spinner 进行中/)).toBeInTheDocument()
    expect(screen.getByText(/启动态，完成被门控/)).toBeInTheDocument()
    expect(screen.getByText(/SUPPRESS_FALSE_COMPLETE/)).toBeInTheDocument()
    expect(screen.getByText(/终止原因: stalled/)).toBeInTheDocument()
    expect(screen.getByText(/stall-duration>=12min/)).toBeInTheDocument()
  })
})
