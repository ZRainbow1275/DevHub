import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { BlocklistEditor } from './BlocklistEditor'

const blocklistMock = vi.hoisted(() => ({
  entries: [],
  isLoading: false,
  error: null,
  addEntry: vi.fn(),
  removeEntry: vi.fn(),
  resetDefaults: vi.fn()
}))

vi.mock('../../hooks/useBlocklist', () => ({
  useBlocklist: () => blocklistMock
}))

describe('BlocklistEditor localization', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
  })

  it('renders user-facing storage and validation copy without implementation jargon', () => {
    render(<BlocklistEditor />)

    expect(screen.getByText('Port security blocklist')).toBeInTheDocument()
    expect(screen.getByText(/suspicious ports by default; up to .* user entries/)).toBeInTheDocument()
    expect(screen.getByText('User entries are restored from local settings after restart.')).toBeInTheDocument()
    expect(screen.queryByText(/electron-store/i)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(screen.getByText('Enter a port number from 1 to 65535')).toBeInTheDocument()
    expect(blocklistMock.addEntry).not.toHaveBeenCalled()
  })
})
