import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectScanProgress, ProjectScanReport } from '@shared/types'
import { AddProjectDialog } from './AddProjectDialog'

vi.mock('../../hooks/useT', () => ({
  useT: () => ({
    t: (key: string) => key,
    locale: 'en-US',
    change: vi.fn(),
  }),
}))

const idleProgress: ProjectScanProgress = {
  jobId: null,
  status: 'idle',
  startedAt: null,
  updatedAt: 100,
  completedAt: null,
  lastScanAt: null,
  currentSource: null,
  currentPath: null,
  scannedDirectories: 0,
  discoveredProjects: 0,
  errorCount: 0,
  elapsedMs: 0,
  timeoutMs: 45_000,
}

describe('AddProjectDialog project asset center', () => {
  let progressListener: ((progress: ProjectScanProgress) => void) | undefined
  let finishedListener: ((report: ProjectScanReport) => void) | undefined

  beforeEach(() => {
    progressListener = undefined
    finishedListener = undefined
    vi.mocked(window.devhub.projects.getScanStatus).mockResolvedValue(idleProgress)
    vi.mocked(window.devhub.projects.startScan).mockResolvedValue({ jobId: 'job-1', startedAt: 200 })
    vi.mocked(window.devhub.projects.cancelScan).mockResolvedValue({ cancelled: true })
    vi.mocked(window.devhub.projects.onScanProgress).mockImplementation((callback) => {
      progressListener = callback
      return vi.fn()
    })
    vi.mocked(window.devhub.projects.onScanFinished).mockImplementation((callback) => {
      finishedListener = callback
      return vi.fn()
    })
  })

  afterEach(() => vi.clearAllMocks())

  it('starts a bounded smart scan and renders live progress plus explainable assets', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined)
    render(<AddProjectDialog isOpen onClose={vi.fn()} onAdd={onAdd} />)

    fireEvent.click(await screen.findByText('project.assetCenter.smartScan'))
    await waitFor(() => expect(window.devhub.projects.startScan).toHaveBeenCalledWith({ mode: 'smart' }))

    act(() => {
      progressListener?.({
        ...idleProgress,
        jobId: 'job-1',
        status: 'running',
        startedAt: 200,
        currentSource: 'configured-root',
        currentPath: 'D:\\Projects',
        scannedDirectories: 4,
        discoveredProjects: 1,
      })
    })
    expect(screen.getByText('D:\\Projects', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('4')).toBeInTheDocument()

    act(() => {
      finishedListener?.({
        progress: {
          ...idleProgress,
          jobId: 'job-1',
          status: 'completed',
          startedAt: 200,
          completedAt: 500,
          lastScanAt: 500,
          discoveredProjects: 1,
          scannedDirectories: 8,
        },
        results: [{
          path: 'D:\\Projects\\root\\packages\\app',
          name: 'nested-app',
          scripts: ['dev'],
          projectType: 'pnpm',
          projectTypes: ['pnpm'],
          hasPackageJson: true,
          packageManager: 'pnpm',
          sources: ['configured-root', 'vscode-recent'],
          repositoryRoot: 'D:\\Projects\\root',
          workspaceRoot: 'D:\\Projects\\root',
          parentProjectPath: 'D:\\Projects\\root',
          git: {
            repositoryRoot: 'D:\\Projects\\root',
            branch: 'main',
            dirtyFiles: 2,
            isWorktree: false,
          },
          health: 'healthy',
          healthIssues: [],
        }],
        errors: [],
      })
    })

    expect(screen.getByText('nested-app')).toBeInTheDocument()
    expect(screen.getByText('main')).toBeInTheDocument()
    expect(screen.getByText('project.assetCenter.nestedProject')).toBeInTheDocument()
    expect(screen.getByText(/project\.assetCenter\.sourceConfigured \+ project\.assetCenter\.sourceVscode/)).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('project.assetCenter.filterPlaceholder'), { target: { value: 'missing' } })
    expect(screen.getByText('project.assetCenter.noMatches')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('project.assetCenter.filterPlaceholder'), { target: { value: 'main' } })
    expect(screen.getByText('nested-app')).toBeInTheDocument()

    fireEvent.click(screen.getByText('project.assetCenter.add'))
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('D:\\Projects\\root\\packages\\app'))
  })

  it('exposes cancellation for a running scan', async () => {
    vi.mocked(window.devhub.projects.getScanStatus).mockResolvedValue({
      ...idleProgress,
      jobId: 'job-running',
      status: 'running',
      startedAt: 200,
    })
    render(<AddProjectDialog isOpen onClose={vi.fn()} onAdd={vi.fn()} />)

    fireEvent.click(await screen.findByText('project.assetCenter.cancelScan'))

    await waitFor(() => expect(window.devhub.projects.cancelScan).toHaveBeenCalledWith('job-running'))
  })

  it('cancels its active job when the dialog is closed', async () => {
    vi.mocked(window.devhub.projects.getScanStatus).mockResolvedValue({
      ...idleProgress,
      jobId: 'job-close',
      status: 'running',
      startedAt: 200,
    })
    const onClose = vi.fn()
    render(<AddProjectDialog isOpen onClose={onClose} onAdd={vi.fn()} />)
    await screen.findByText('project.assetCenter.cancelScan')

    await act(async () => {
      fireEvent.click(screen.getByLabelText('common.close'))
      await Promise.resolve()
    })

    expect(window.devhub.projects.cancelScan).toHaveBeenCalledWith('job-close')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
