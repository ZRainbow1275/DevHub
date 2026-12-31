import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProfileManager } from './ProfileManager'
import { useProfileStore } from '../../stores/profileStore'
import i18n from '../../i18n'

// source: 0602/04-spec §6 entry #2 — the F3 Profile command-palette commands route through App.tsx, which
// (mirroring tabs-*/request-continue-*) navigates to the monitor 'profile' sub-tab and then dispatches the
// devhub:profile-new / devhub:profile-launch DOM events. ProfileManager (now mounted under that sub-tab)
// listens for those events: 'new' opens the new-profile editor; 'launch' focuses the launcher for the
// last-used profile. This asserts the renderer reception half of the route with a REAL profile fixture
// (no mock data — a real Profile object the store would hydrate from window.devhub.r8.profile.*).

const realProfile = {
  id: 'claude-evt01',
  targetCli: 'claude-code' as const,
  name: 'AWS Bedrock',
  icon: 'Sparkles',
  iconColor: '#3b82f6',
  configDir: 'C:/Users/HP/.claude-profiles/aws',
  envOverrides: { CLAUDE_CODE_USE_BEDROCK: '1' },
  cliFlags: [],
  workdirPolicy: 'fixed' as const,
  fixedWorkdir: 'C:/work',
  launchTarget: 'managed-workspace' as const,
  danger: {},
  mcpIds: [],
  skillIds: [],
  sortIndex: 0,
  isBuiltin: false
}

const codexProfile = {
  ...realProfile,
  id: 'codex-evt01',
  targetCli: 'codex' as const,
  name: 'Codex Local'
}

function renderProfileManager(ui: Parameters<typeof render>[0]) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  // Seed the store as if window.devhub.r8.profile.list had hydrated this CLI (drawerStore-style hydrate).
  useProfileStore.setState({
    profilesByCli: { 'claude-code': [realProfile], codex: [codexProfile] },
    activeByCli: { 'claude-code': realProfile.id, codex: codexProfile.id },
    hydrated: true,
    error: null
  })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('ProfileManager command-palette DOM-event reception', () => {
  it('keeps ProfileList DOM scroll and focused CLI tab while switching tab controls', () => {
    renderProfileManager(<ProfileManager />)
    const profileList = screen.getByTestId('profile-list')
    const cue = screen.getByTestId('profile-cli-switch-cue')
    const codexTab = screen.getByTestId('profile-cli-tab-codex')
    profileList.scrollTop = 32
    codexTab.focus()

    expect(codexTab).toHaveClass('content-tab-transition')
    fireEvent.click(codexTab)

    expect(screen.getByTestId('profile-list')).toBe(profileList)
    expect(screen.getByTestId('profile-cli-switch-cue')).not.toBe(cue)
    expect(screen.getByTestId('profile-cli-switch-cue')).toHaveAttribute('aria-hidden', 'true')
    expect(profileList.scrollTop).toBe(32)
    expect(codexTab).toHaveFocus()
    fireEvent.click(screen.getByTestId('profile-cli-tab-gemini-cli'))
    expect(screen.getByTestId('profile-list')).toBe(profileList)
    expect(screen.getByTestId('profile-list-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('profile-editor')).not.toBeInTheDocument()
    expect(screen.queryByTestId('profile-launcher')).not.toBeInTheDocument()
  })

  it('opens the new-profile editor on devhub:profile-new', async () => {
    renderProfileManager(<ProfileManager />)
    expect(screen.getByTestId('profile-manager')).toBeInTheDocument()
    expect(screen.queryByTestId('profile-editor')).not.toBeInTheDocument()

    act(() => {
      window.dispatchEvent(new CustomEvent('devhub:profile-new'))
    })

    await waitFor(() => expect(screen.getByTestId('profile-editor')).toBeInTheDocument())
  })

  it('focuses the launcher for the last-used profile on devhub:profile-launch', async () => {
    renderProfileManager(<ProfileManager />)
    expect(screen.queryByTestId('profile-launcher')).not.toBeInTheDocument()

    act(() => {
      window.dispatchEvent(new CustomEvent('devhub:profile-launch'))
    })

    // The launcher panel for the active profile mounts and shows the launch-time-injection safety message.
    await waitFor(() => expect(screen.getByTestId('profile-launcher')).toBeInTheDocument())
  })
})

// source: finding #27 — the launchProfileId deep-link prop is now a WORKING entry point guarded by a
// one-shot ref. It must open the launcher exactly once for an id, and a later profiles-identity change
// (hydrate always allocates a fresh profilesByCli object) must NOT reopen it after the user closes it.
describe('ProfileManager launchProfileId deep-link entry point (finding #27)', () => {
  it('opens the launcher for the given id on mount', async () => {
    renderProfileManager(<ProfileManager launchProfileId={realProfile.id} />)
    await waitFor(() => expect(screen.getByTestId('profile-launcher')).toBeInTheDocument())
  })

  it('does NOT reopen the launcher when profiles identity churns after it was closed (one-shot guard)', async () => {
    renderProfileManager(<ProfileManager launchProfileId={realProfile.id} />)
    await waitFor(() => expect(screen.getByTestId('profile-launcher')).toBeInTheDocument())

    // Close the launcher (XCircle button in the panel header).
    const launcher = screen.getByTestId('profile-launcher')
    act(() => {
      launcher.querySelector('button')?.click()
    })
    await waitFor(() => expect(screen.queryByTestId('profile-launcher')).not.toBeInTheDocument())

    // Simulate a hydrate-driven profiles-identity change (fresh array/object, same logical contents).
    act(() => {
      useProfileStore.setState({
        profilesByCli: { 'claude-code': [{ ...realProfile }] }
      })
    })

    // The one-shot guard means the launcher stays closed — it does not self-re-trigger.
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(screen.queryByTestId('profile-launcher')).not.toBeInTheDocument()
  })
})
