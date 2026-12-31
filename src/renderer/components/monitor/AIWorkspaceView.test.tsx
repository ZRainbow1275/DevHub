import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { AIWorkspaceView, type AIWorkspaceSection } from './AIWorkspaceView'

vi.mock('./AITaskView', () => ({
  AITaskView: ({ openManagedSessionId, active }: { openManagedSessionId?: string; active?: boolean }) => (
    <div
      data-testid="mock-ai-task-view"
      data-managed-session-id={openManagedSessionId}
      data-active={active}
    >
      current-sessions-content
    </div>
  )
}))
vi.mock('./R8OpsPanel', () => ({
  R8OpsPanel: () => <div>advanced-tools-content<input aria-label="r8-ops-state" /></div>
}))
vi.mock('./tabs/TabsView', () => ({ TabsView: () => <div>worksets-content</div> }))
vi.mock('../profile/ProfileManager', () => ({
  ProfileManager: ({ onManagedSessionLaunched }: { onManagedSessionLaunched?: (sessionId: string) => void }) => (
    <div>
      launch-profiles-content
      <button
        type="button"
        onClick={() => onManagedSessionLaunched?.('11111111-1111-4111-8111-111111111111')}
      >
        launch-managed-profile
      </button>
    </div>
  )
}))

function WorkspaceHarness({ active = true }: { active?: boolean } = {}) {
  const [section, setSection] = useState<AIWorkspaceSection>('sessions')
  return <AIWorkspaceView section={section} onSectionChange={setSection} active={active} />
}

describe('AIWorkspaceView', () => {
  it('passes resident monitor visibility to the live AI session surface', () => {
    render(<WorkspaceHarness active={false} />)
    expect(screen.getByTestId('mock-ai-task-view')).toHaveAttribute('data-active', 'false')
  })

  it('keeps the four existing AI capabilities behind one secondary navigation', async () => {
    render(<WorkspaceHarness />)

    const navigation = screen.getByTestId('ai-workspace-navigation')
    const sessions = within(navigation).getByRole('tab', { name: /当前会话/ })
    const worksets = within(navigation).getByRole('tab', { name: /任务组/ })
    const profiles = within(navigation).getByRole('tab', { name: /启动配置/ })
    const advanced = within(navigation).getByRole('tab', { name: /高级工具/ })
    expect(advanced.querySelector('[data-icon-available="true"]')).toBeInTheDocument()
    const panel = screen.getByRole('tabpanel')
    const cue = within(panel).getByTestId('ai-workspace-switch-cue')

    expect(sessions).toHaveAttribute('aria-selected', 'true')
    expect(cue).toHaveClass('resident-switch-cue', 'pointer-events-none')
    expect(cue).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText('current-sessions-content')).toBeInTheDocument()

    worksets.focus()
    fireEvent.click(worksets)
    expect(await screen.findByText('worksets-content')).toBeInTheDocument()
    expect(screen.queryByText('current-sessions-content')).not.toBeInTheDocument()
    expect(worksets).toHaveFocus()
    expect(screen.getByRole('tabpanel')).toBe(panel)
    expect(within(panel).getByTestId('ai-workspace-switch-cue')).not.toBe(cue)

    fireEvent.click(profiles)
    expect(await screen.findByText('launch-profiles-content')).toBeInTheDocument()

    fireEvent.click(advanced)
    expect(await screen.findByText('advanced-tools-content')).toBeInTheDocument()
    expect(screen.getByTestId('ai-workspace-view')).toHaveAttribute('data-section', 'advanced')
    const advancedCue = within(panel).getByTestId('ai-workspace-switch-cue')
    fireEvent.click(advanced)
    expect(within(panel).getByTestId('ai-workspace-switch-cue')).toBe(advancedCue)
  })

  it('opens a newly launched managed Profile directly in the native terminal workspace', async () => {
    render(<WorkspaceHarness />)

    fireEvent.click(within(screen.getByTestId('ai-workspace-navigation')).getByRole('tab', { name: /启动配置/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'launch-managed-profile' }))

    expect(await screen.findByText('current-sessions-content')).toBeInTheDocument()
    expect(screen.getByTestId('mock-ai-task-view')).toHaveAttribute(
      'data-managed-session-id',
      '11111111-1111-4111-8111-111111111111'
    )
    expect(screen.getByTestId('ai-workspace-view')).toHaveAttribute('data-section', 'sessions')
  })

})
