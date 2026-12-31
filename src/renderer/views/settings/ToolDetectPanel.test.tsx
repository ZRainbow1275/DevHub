import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolDetectionState, ToolName } from '@shared/schemas/r8-runtime'
import i18n from '../../i18n'
import { ToolDetectPanel } from './ToolDetectPanel'

const TOOLS: ToolName[] = ['codex', 'claude', 'gemini', 'antigravity', 'cursor', 'copilot']

function detectionState(): ToolDetectionState {
  const checkedAt = Date.now()
  return {
    lastFullScanAt: checkedAt,
    scanDurationMs: 42,
    errors: [],
    results: TOOLS.map(tool => ({
      tool,
      found: tool === 'codex',
      version: tool === 'codex' ? 'codex 1.0.0' : null,
      path: tool === 'codex' ? 'C:\\Tools\\codex.exe' : null,
      detectStrategy: tool === 'codex' ? 'path' : 'not-found',
      recommendedParser: tool === 'codex' ? 'stdout' : null,
      capabilities: [],
      errors: [],
      error: null,
      checkedAt,
      detectedAt: checkedAt
    }))
  }
}

describe('ToolDetectPanel localization', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          cli: {
            detectAll: vi.fn(async () => detectionState()),
            setToolOverride: vi.fn(),
            clearToolOverride: vi.fn(),
            onDetectionEvent: vi.fn(() => vi.fn())
          }
        }
      } as unknown as Window['devhub']
    })
  })

  it('renders localized scan state and keeps technical identifiers intact', async () => {
    render(<ToolDetectPanel />)

    expect(await screen.findByText(/Last scan .* 42 ms/)).toBeInTheDocument()
    expect(screen.getByText('AI CLI detection')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rescan' })).toBeInTheDocument()
    expect(screen.getAllByText('Available')).toHaveLength(1)
    expect(screen.getAllByText('Not detected')).toHaveLength(5)
    expect(screen.getByText('Strategy PATH · parser stdout · path C:\\Tools\\codex.exe')).toBeInTheDocument()
    expect(screen.getAllByText('Strategy Not found · parser Unavailable · path Unavailable')).toHaveLength(5)
    expect(screen.queryByText(/not scanned|not-found|N\/A/)).toBeNull()
  })

  it('localizes path validation without invoking the bridge', async () => {
    render(<ToolDetectPanel />)
    await screen.findByText(/Last scan/)

    fireEvent.click(screen.getAllByRole('button', { name: 'Save and rescan' })[0])

    expect(screen.getByText('Enter an executable file path')).toBeInTheDocument()
    expect(window.devhub.r8.cli.setToolOverride).not.toHaveBeenCalled()
  })

  it('shows disabled CLI detection instead of not-found rows and recovers on a real detection event', async () => {
    await i18n.changeLanguage('zh-CN')
    vi.mocked(window.devhub.r8.cli.detectAll).mockRejectedValue(new Error('Error invoking remote method: E_FEATURE_DISABLED:R8.C.cli.detect'))
    render(<ToolDetectPanel />)

    expect(await screen.findByText('CLI 版本检测已关闭')).toBeInTheDocument()
    expect(screen.queryByTestId('tool-detect-path-codex')).not.toBeInTheDocument()
    expect(screen.queryByText('未检测到')).not.toBeInTheDocument()
    const onEvent = vi.mocked(window.devhub.r8.cli.onDetectionEvent).mock.calls[0][0]
    act(() => { onEvent(detectionState()) })
    expect(screen.queryByText('CLI 版本检测已关闭')).not.toBeInTheDocument()
    expect(screen.getByTestId('tool-detect-path-codex')).toBeInTheDocument()
  })

  it.each(['save', 'clear'] as const)('shows disabled CLI detection when %s triggers a rejected forced scan', async action => {
    render(<ToolDetectPanel />)
    await screen.findByText(/Last scan/)
    vi.mocked(window.devhub.r8.cli.detectAll).mockRejectedValue(new Error('E_FEATURE_DISABLED:R8.C.cli.detect'))
    if (action === 'save') {
      vi.mocked(window.devhub.r8.cli.setToolOverride).mockResolvedValue({ tool: 'codex', path: 'C:/fixture.exe' })
      fireEvent.change(screen.getByTestId('tool-detect-path-codex'), { target: { value: 'C:/fixture.exe' } })
      fireEvent.click(screen.getByTestId('tool-detect-save-codex'))
    } else {
      vi.mocked(window.devhub.r8.cli.clearToolOverride).mockResolvedValue({ tool: 'codex', cleared: true, previousPath: null })
      fireEvent.click(screen.getByTestId('tool-detect-clear-codex'))
    }

    expect(await screen.findByText('CLI version detection is disabled')).toBeInTheDocument()
    expect(window.devhub.r8.cli.detectAll).toHaveBeenCalledWith({ force: true })
    expect(screen.queryByTestId('tool-detect-path-codex')).not.toBeInTheDocument()
    const onEvent = vi.mocked(window.devhub.r8.cli.onDetectionEvent).mock.calls[0][0]
    act(() => { onEvent(detectionState()) })
    expect(screen.queryByText('CLI version detection is disabled')).not.toBeInTheDocument()
    expect(screen.queryByText(/E_FEATURE_DISABLED/)).not.toBeInTheDocument()
  })
})
