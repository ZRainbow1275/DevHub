import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_SETTINGS } from '@shared/types'
import { ProcessPanel } from './SettingsDialog'
import { useScanModeStore } from '../../stores/scanModeStore'

afterEach(() => {
  useScanModeStore.getState().resetForTests()
})

describe('ProcessPanel', () => {
  it('displays 1/120 second endpoints without changing the millisecond slider or saved patch', () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const view = render(<ProcessPanel settings={{ ...DEFAULT_SETTINGS, process: { ...DEFAULT_SETTINGS.process, scanInterval: 45_000 } }} onSave={onSave} />)
    const slider = screen.getByRole('slider', { name: '扫描间隔' })
    expect(slider).toHaveAttribute('min', '1000')
    expect(slider).toHaveAttribute('max', '120000')
    expect(slider).toHaveAttribute('step', '1000')
    expect(slider).toHaveValue('45000')
    const endpoints = slider.nextElementSibling
    expect(endpoints?.children[0]).toHaveTextContent(/^1 秒$/)
    expect(endpoints?.children[1]).toHaveTextContent(/^120 秒$/)
    fireEvent.change(slider, { target: { value: '120000' } })
    expect(onSave).toHaveBeenLastCalledWith({ process: { scanInterval: 120000 } })
    view.rerender(<ProcessPanel settings={{ ...DEFAULT_SETTINGS, process: { ...DEFAULT_SETTINGS.process, scanInterval: 120_000 } }} onSave={onSave} />)
    expect(slider).toHaveValue('120000')
    fireEvent.change(slider, { target: { value: '1000' } })
    expect(onSave).toHaveBeenLastCalledWith({ process: { scanInterval: 1000 } })
    view.rerender(<ProcessPanel settings={{ ...DEFAULT_SETTINGS, process: { ...DEFAULT_SETTINGS.process, scanInterval: 1_000 } }} onSave={onSave} />)
    expect(slider).toHaveValue('1000')
  })

  it('writes ordinary process changes as sparse patches', () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<ProcessPanel settings={DEFAULT_SETTINGS} onSave={onSave} />)

    fireEvent.change(screen.getByLabelText('默认视图'), { target: { value: 'tree' } })
    expect(onSave).toHaveBeenLastCalledWith({ process: { defaultView: 'tree' } })

    fireEvent.click(screen.getByLabelText('线程'))
    expect(onSave).toHaveBeenLastCalledWith({ process: {
      visibleColumns: DEFAULT_SETTINGS.process.visibleColumns.filter(column => column !== 'threads'),
    } })
  })

  it('delegates show-system and restore-default mode writes to the shared transition, never debounce save', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const setMode = vi.fn().mockResolvedValue('all')
    Object.assign(window.devhub, { systemProcess: { ...window.devhub.systemProcess, setMode } })
    render(<ProcessPanel settings={DEFAULT_SETTINGS} onSave={onSave} />)

    fireEvent.click(screen.getByLabelText('显示系统进程'))
    await waitFor(() => expect(setMode).toHaveBeenCalledWith('all'))
    expect(onSave).not.toHaveBeenCalledWith(expect.objectContaining({
      process: expect.objectContaining({ showSystemProcesses: expect.anything() })
    }))

    fireEvent.click(screen.getByRole('button', { name: '恢复默认值' }))
    await waitFor(() => expect(setMode).toHaveBeenLastCalledWith('dev'))
    expect(onSave).toHaveBeenLastCalledWith({ process: expect.not.objectContaining({
      showSystemProcesses: expect.anything()
    }) })
  })

  it('exposes pending and typed failure state while suppressing repeated clicks', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    let rejectMode!: (error: Error) => void
    const setMode = vi.fn(() => new Promise<string>((_resolve, reject) => {
      rejectMode = reject
    }))
    Object.assign(window.devhub, { systemProcess: { ...window.devhub.systemProcess, setMode } })
    render(<ProcessPanel settings={DEFAULT_SETTINGS} onSave={onSave} />)

    const toggle = screen.getByRole('switch', { name: '显示系统进程' })
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-disabled', 'true')
    expect(toggle).toHaveAttribute('aria-busy', 'true')
    expect(toggle).toBeDisabled()
    expect(screen.getByTestId('settings-process-mode-entry')).toHaveAttribute('data-pending', 'true')

    fireEvent.click(toggle)
    expect(setMode).toHaveBeenCalledTimes(1)

    rejectMode(new Error('provider unavailable'))
    await waitFor(() => expect(screen.getByTestId('settings-process-mode-entry')).toHaveAttribute('data-failure-code', 'E_SET_MODE_FAILED'))
    expect(screen.getByTestId('settings-process-mode-status')).toHaveTextContent('E_SET_MODE_FAILED: provider unavailable')
    expect(screen.getByTestId('settings-process-mode-entry')).toHaveAttribute('data-stale', 'true')
  })
})
