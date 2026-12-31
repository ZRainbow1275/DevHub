import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { Profile, ProfileSafetySummary } from '@shared/schemas/r8-runtime'
import { LauncherPanel } from './LauncherPanel'
import { useProfileStore } from '../../stores/profileStore'
import i18n from '../../i18n'

// source: finding #09 — the danger safety-summary is a snapshot of the last IPC dry-run. After the user
// unlocks L1, the server computes danger.downgraded from the LIVE gate, so the dry-run MUST re-fetch;
// otherwise the preview keeps claiming the danger flag will be DOWNGRADED while the launch will apply it.
// l1.unlocked is now a dependency of the safety-summary effect, so unlocking re-fetches (REAL profile,
// no mock data — a Profile the store would hydrate from window.devhub.r8.profile.*).

const dangerProfile: Profile = {
  id: 'claude-danger01',
  targetCli: 'claude-code',
  name: 'Danger Profile',
  icon: 'Sparkles',
  iconColor: '#3b82f6',
  configDir: 'C:/Users/HP/.claude-profiles/aws',
  envOverrides: {},
  cliFlags: [],
  workdirPolicy: 'fixed',
  fixedWorkdir: 'C:/work',
  launchTarget: 'managed-workspace',
  danger: { skipPermissions: true },
  mcpIds: [],
  skillIds: [],
  sortIndex: 0,
  isBuiltin: false
} as Profile

function summary(downgraded: boolean, l1Unlocked: boolean): ProfileSafetySummary {
  return {
    profileId: dangerProfile.id!,
    targetCli: 'claude-code',
    workdir: 'C:/work',
    workdirPolicy: 'fixed',
    launchTarget: 'managed-workspace',
    flags: ['--add-dir', 'C:/work'],
    envKeys: ['CLAUDE_CONFIG_DIR', 'FORCE_COLOR', 'PATH'],
    configDir: 'C:/Users/HP/.claude-profiles/aws',
    authMode: 'unknown',
    mcpCount: 0,
    skillCount: 0,
    danger: {
      requested: { skipPermissions: true },
      willApply: downgraded ? {} : { skipPermissions: true },
      l1Unlocked,
      downgraded
    },
    globalConfigUntouched: true
  } as ProfileSafetySummary
}

let safetySummaryFn: ReturnType<typeof vi.fn>
let unlockL1Fn: ReturnType<typeof vi.fn>

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(next => { resolve = next })
  return { promise, resolve }
}

function renderLauncher(
  profile: Profile,
  onClose: () => void,
  onManagedSessionLaunched?: (sessionId: string) => void
) {
  return render(
    <I18nextProvider i18n={i18n}>
      <LauncherPanel
        profile={profile}
        onClose={onClose}
        onManagedSessionLaunched={onManagedSessionLaunched}
      />
    </I18nextProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  // The server returns downgraded=true while L1 locked, downgraded=false once unlocked. Drive that off the
  // live store l1.unlocked so the re-fetch (after the deps fix) returns the corrected verdict.
  safetySummaryFn = vi.fn(async () => {
    const unlocked = useProfileStore.getState().l1.unlocked === true
    return summary(!unlocked, unlocked)
  })
  unlockL1Fn = vi.fn(async () => {
    useProfileStore.setState({ l1: { unlocked: true } })
    return { unlocked: true }
  })
  useProfileStore.setState({
    l1: { unlocked: false },
    refreshL1: vi.fn(async () => {}),
    unlockL1: unlockL1Fn as unknown as ReturnType<typeof useProfileStore.getState>['unlockL1'],
    safetySummary: safetySummaryFn as unknown as ReturnType<typeof useProfileStore.getState>['safetySummary'],
    launch: vi.fn(async () => ({ ok: true }))
  })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('LauncherPanel danger safety-summary refresh on L1 unlock (finding #09)', () => {
  it('launches a managed Profile without requiring an external terminal installation', async () => {
    const launch = vi.fn(async () => ({ ok: true, managedSessionId: '11111111-1111-4111-8111-111111111111' }))
    useProfileStore.setState({
      launch: launch as unknown as ReturnType<typeof useProfileStore.getState>['launch']
    })
    const onClose = vi.fn()
    const onManagedSessionLaunched = vi.fn()
    const profile = { ...dangerProfile, danger: {}, launchTarget: 'managed-workspace' as const }

    renderLauncher(profile, onClose, onManagedSessionLaunched)

    expect(await screen.findByRole('radio', { name: 'DevHub 内嵌工作区' })).toBeChecked()
    expect(screen.queryByTestId('terminal-picker')).not.toBeInTheDocument()
    const launchButton = screen.getByTestId('launch-btn')
    expect(launchButton).not.toBeDisabled()
    fireEvent.click(launchButton)

    await waitFor(() => expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      id: profile.id,
      launchTarget: 'managed-workspace'
    })))
    await waitFor(() => expect(onManagedSessionLaunched).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111'
    ))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('re-fetches the summary after unlock so the danger block flips from downgraded to "will apply"', async () => {
    renderLauncher(dangerProfile, () => {})

    // Initial dry-run (L1 locked) shows the danger flag will be DOWNGRADED.
    await waitFor(() => expect(screen.getByTestId('safety-summary')).toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('safety-summary')).toHaveTextContent('已请求但被锁定降级'))
    const callsBeforeUnlock = safetySummaryFn.mock.calls.length

    // Click "解锁 L1" -> store l1.unlocked flips true.
    await act(async () => {
      fireEvent.click(screen.getByTestId('l1-unlock'))
    })

    // The effect re-fires because l1.unlocked is now a dependency, and the summary now says "将生效".
    await waitFor(() => expect(safetySummaryFn.mock.calls.length).toBeGreaterThan(callsBeforeUnlock))
    await waitFor(() => expect(screen.getByTestId('safety-summary')).toHaveTextContent('将生效'))
    // The unlock button is gone (live l1.unlocked) and the summary no longer contradicts it.
    expect(screen.queryByTestId('l1-unlock')).not.toBeInTheDocument()
    expect(screen.getByTestId('safety-summary')).toHaveTextContent('L1 已解锁')
  })

  it('keeps an older delayed safety preview from overwriting the current launch target', async () => {
    const first = deferred<ProfileSafetySummary>()
    const second = deferred<ProfileSafetySummary>()
    safetySummaryFn
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    renderLauncher(dangerProfile, () => {})

    await waitFor(() => expect(safetySummaryFn).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('radio', { name: '外部终端' }))
    await waitFor(() => expect(safetySummaryFn).toHaveBeenCalledTimes(2))

    await act(async () => {
      second.resolve({
        ...summary(true, false),
        launchTarget: 'external-terminal',
        configDir: 'C:/new-preview'
      })
      await second.promise
    })
    expect(await screen.findByTestId('safety-summary')).toHaveTextContent('C:/new-preview')

    await act(async () => {
      first.resolve({
        ...summary(true, false),
        launchTarget: 'managed-workspace',
        configDir: 'C:/stale-preview'
      })
      await first.promise
    })
    expect(screen.getByTestId('safety-summary')).toHaveTextContent('C:/new-preview')
    expect(screen.getByTestId('safety-summary')).not.toHaveTextContent('C:/stale-preview')
  })

  it('exposes a modal dialog and closes it with Escape when no launch is running', async () => {
    const onClose = vi.fn()
    renderLauncher(dangerProfile, onClose)

    expect(screen.getByRole('dialog', { name: dangerProfile.name })).toHaveAttribute('aria-modal', 'true')
    await screen.findByTestId('safety-summary')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })
})
