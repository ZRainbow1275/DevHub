import { fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Profile } from '@shared/schemas/r8-runtime'
import { ProfileEditor } from './ProfileEditor'
import { useProfileStore } from '../../stores/profileStore'
import i18n from '../../i18n'

// source: finding #33 — generic env-secret masking (NOT an API-key collection UI / NO-API-KEY-UI). The
// envOverrides table rejects secret-like keys, and a previously-scrubbed value (a
// {__devhubEncrypted:...} envelope string) must NEVER surface as raw JSON in the value box on re-edit.

const encryptedLeaf = JSON.stringify({
  __devhubEncrypted: true,
  version: 1,
  algorithm: 'electron.safeStorage',
  encoding: 'base64',
  value: 'cnQ6Z2hwX3NlY3JldA==',
  keyHint: 'DEVHUB_LEGACY_ENV'
})

let createFn: ReturnType<typeof vi.fn>
let updateFn: ReturnType<typeof vi.fn>

function renderProfileEditor(ui: Parameters<typeof render>[0]) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  createFn = vi.fn(async () => null)
  updateFn = vi.fn(async () => null)
  useProfileStore.setState({
    create: createFn as unknown as ReturnType<typeof useProfileStore.getState>['create'],
    update: updateFn as unknown as ReturnType<typeof useProfileStore.getState>['update']
  })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('ProfileEditor envOverrides secret masking (finding #33)', () => {
  it('creates new Profiles for the DevHub managed workspace by default', async () => {
    renderProfileEditor(<ProfileEditor initial={{ targetCli: 'codex', name: 'Writing' }} onClose={() => {}} />)

    expect(screen.getByRole('radio', { name: /^DevHub 内嵌工作区/ })).toBeChecked()
    await act(async () => { fireEvent.click(screen.getByTestId('profile-save')) })
    await vi.waitFor(() => expect(createFn).toHaveBeenCalledTimes(1))
    expect(createFn.mock.calls[0][0]).toMatchObject({
      targetCli: 'codex',
      launchTarget: 'managed-workspace'
    })
  })

  it('blocks saving when the typed KEY looks secret-like, plaintext otherwise', () => {
    renderProfileEditor(<ProfileEditor initial={{ targetCli: 'claude-code', name: 'Profile' }} onClose={() => {}} />)
    // Add a row and type a non-sensitive key first -> value stays plaintext text input.
    fireEvent.click(screen.getByTestId('env-add'))
    const key0 = screen.getByTestId('env-key-0') as HTMLInputElement
    fireEvent.change(key0, { target: { value: 'AWS_REGION' } })
    expect((screen.getByTestId('env-val-0') as HTMLInputElement).type).toBe('text')
    expect(screen.queryByTestId('profile-env-secret-error')).toBeNull()
    expect(screen.getByTestId('profile-save')).not.toBeDisabled()

    // Change the key to a secret-looking one -> the value input becomes masked and save is blocked.
    fireEvent.change(key0, { target: { value: 'GITHUB_TOKEN' } })
    expect((screen.getByTestId('env-val-0') as HTMLInputElement).type).toBe('password')
    expect(screen.getByTestId('profile-env-secret-error')).toHaveTextContent('GITHUB_TOKEN')
    expect(screen.getByTestId('profile-save')).toBeDisabled()
  })

  it('does NOT display a stored encrypted-leaf envelope as raw JSON on re-edit (redacted placeholder)', () => {
    const initial: Partial<Profile> = {
      id: 'claude-x',
      targetCli: 'claude-code',
      name: 'has-secret',
      envOverrides: { DEVHUB_LEGACY_ENV: encryptedLeaf }
    }
    renderProfileEditor(<ProfileEditor initial={initial} onClose={() => {}} />)
    const val0 = screen.getByTestId('env-val-0') as HTMLInputElement
    // The raw __devhubEncrypted envelope is NOT shown; the field is empty + masked + redacted placeholder.
    expect(val0.value).toBe('')
    expect(val0.value).not.toContain('__devhubEncrypted')
    expect(val0.type).toBe('text')
    expect(val0.placeholder).toMatch(/已加密|留空保持不变/)
  })

  it('preserves the redacted secret on save when the user does not type a replacement', async () => {
    const initial: Partial<Profile> = {
      id: 'claude-x',
      targetCli: 'claude-code',
      name: 'has-secret',
      envOverrides: { DEVHUB_LEGACY_ENV: encryptedLeaf }
    }
    renderProfileEditor(<ProfileEditor initial={initial} onClose={() => {}} />)
    // Edit only the name; leave the redacted env value blank.
    fireEvent.change(screen.getByTestId('profile-name'), { target: { value: 'Renamed' } })
    await act(async () => { fireEvent.click(screen.getByTestId('profile-save')) })
    await vi.waitFor(() => expect(updateFn).toHaveBeenCalledTimes(1))
    const payload = updateFn.mock.calls[0][0] as Partial<Profile>
    // The stored envelope is preserved (not clobbered to empty), so the secret is not lost.
    expect(payload.envOverrides?.DEVHUB_LEGACY_ENV).toBe(encryptedLeaf)
    expect(payload.name).toBe('Renamed')
  })

  it('persists a typed replacement (clearing the redacted original) when the user enters a new value', async () => {
    const initial: Partial<Profile> = {
      id: 'claude-x',
      targetCli: 'claude-code',
      name: 'has-secret',
      envOverrides: { DEVHUB_LEGACY_ENV: encryptedLeaf }
    }
    renderProfileEditor(<ProfileEditor initial={initial} onClose={() => {}} />)
    fireEvent.change(screen.getByTestId('env-val-0'), { target: { value: 'ghp_new_value' } })
    await act(async () => { fireEvent.click(screen.getByTestId('profile-save')) })
    await vi.waitFor(() => expect(updateFn).toHaveBeenCalledTimes(1))
    const payload = updateFn.mock.calls[0][0] as Partial<Profile>
    expect(payload.envOverrides?.DEVHUB_LEGACY_ENV).toBe('ghp_new_value')
  })

  it('does not call update for a legacy forbidden env key until the row is removed', async () => {
    const initial: Partial<Profile> = {
      id: 'claude-x',
      targetCli: 'claude-code',
      name: 'has-secret',
      envOverrides: { OPENAI_API_KEY: encryptedLeaf }
    }
    renderProfileEditor(<ProfileEditor initial={initial} onClose={() => {}} />)
    expect(screen.getByTestId('profile-env-secret-error')).toHaveTextContent('OPENAI_API_KEY')
    expect(screen.getByTestId('profile-save')).toBeDisabled()
    await act(async () => { fireEvent.click(screen.getByTestId('profile-save')) })
    expect(updateFn).not.toHaveBeenCalled()
  })
})
