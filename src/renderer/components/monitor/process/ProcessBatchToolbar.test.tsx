import { fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { describe, expect, it, vi } from 'vitest'
import i18n from '../../../i18n'
import { ProcessBatchToolbar } from './ProcessBatchToolbar'

describe('R8.B ProcessBatchToolbar', () => {
  it('renders six batch actions and forwards enabled actions', async () => {
    await i18n.changeLanguage('zh-CN')
    const onAction = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <ProcessBatchToolbar
          selectedCount={3}
          totalCount={8}
          disabled={false}
          disabledActions={{
            'inject-text': 'not ready',
            'add-watchdog': 'not ready'
          }}
          onAction={onAction}
          onSelectAll={vi.fn()}
          onClearSelection={vi.fn()}
        />
      </I18nextProvider>
    )

    expect(screen.getByTestId('process-selection-counter')).toHaveTextContent('已选 3 / 8')
    expect(screen.getAllByTestId(/^process-batch-action-/)).toHaveLength(6)

    fireEvent.click(screen.getByTestId('process-batch-action-kill'))
    fireEvent.click(screen.getByTestId('process-batch-action-focus'))
    fireEvent.click(screen.getByTestId('process-batch-action-tag'))
    fireEvent.click(screen.getByTestId('process-batch-action-export-diag'))
    fireEvent.click(screen.getByTestId('process-batch-action-inject-text'))

    expect(onAction).toHaveBeenCalledTimes(4)
    expect(onAction).toHaveBeenNthCalledWith(1, 'kill')
    expect(onAction).toHaveBeenNthCalledWith(2, 'focus')
    expect(onAction).toHaveBeenNthCalledWith(3, 'tag')
    expect(onAction).toHaveBeenNthCalledWith(4, 'export-diag')
  })
})
