import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, screen, within, cleanup } from '@testing-library/react'
import { act } from 'react'
import { I18nextProvider } from 'react-i18next'
import type { Project } from '@shared/types'
import i18n from '../../i18n'
import { ProjectCard } from './ProjectCard'

const baseProject: Project = {
  id: 'split-1',
  name: 'Split Button Project',
  path: 'D:/Projects/split-button',
  scripts: ['dev', 'build'],
  defaultScript: 'dev',
  projectType: 'npm',
  tags: [],
  status: 'stopped',
  createdAt: 1713830400000,
  updatedAt: 1713830400000
}

function makeProps(overrides: Partial<Parameters<typeof ProjectCard>[0]> = {}) {
  return {
    project: baseProject,
    isSelected: false,
    onSelect: vi.fn(),
    onStart: vi.fn(),
    onStop: vi.fn(),
    onRemove: vi.fn(),
    onOpenFolder: vi.fn(),
    onOpenIn: vi.fn(),
    onCopyPath: vi.fn(),
    onManageTags: vi.fn(),
    ...overrides
  }
}

function renderCard(props: Parameters<typeof ProjectCard>[0]) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ProjectCard {...props} />
    </I18nextProvider>
  )
}

describe('ProjectCard split-button 打开按钮契约', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    cleanup()
    if (window.devhub?.projects) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(window.devhub.projects as any).getGitInfo = vi.fn().mockResolvedValue(null)
    }
  })

  it('渲染包含 data-testid="project-open-button" 主按钮', async () => {
    const props = makeProps()
    await act(async () => {
      renderCard(props)
    })

    const mainBtn = screen.getByTestId('project-open-button')
    expect(mainBtn).toBeTruthy()
    expect(mainBtn.tagName).toBe('BUTTON')
  })

  it('渲染包含 data-testid="project-open-chevron" 的 chevron 按钮', async () => {
    const props = makeProps()
    await act(async () => {
      renderCard(props)
    })

    const chevron = screen.getByTestId('project-open-chevron')
    expect(chevron).toBeTruthy()
    expect(chevron.tagName).toBe('BUTTON')
  })

  it('keeps Enter and Space available to the nested project-details button', async () => {
    const onSelect = vi.fn()
    const onShowDetail = vi.fn()
    await act(async () => {
      renderCard(makeProps({ onSelect, onShowDetail }))
    })

    const details = screen.getByTitle('项目详情')
    for (const key of ['Enter', ' ']) {
      expect(fireEvent.keyDown(details, { key })).toBe(true)
    }
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.click(details)
    expect(onShowDetail).toHaveBeenCalledOnce()

    fireEvent.keyDown(screen.getByTestId('project-card'), { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledOnce()
  })

  it('点击主按钮直接调用 onOpenFolder 且不弹出菜单', async () => {
    const onOpenFolder = vi.fn()
    const props = makeProps({ onOpenFolder })
    await act(async () => {
      renderCard(props)
    })

    expect(within(document.body).queryByTestId('context-menu-portal')).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByTestId('project-open-button'))
    })

    expect(onOpenFolder).toHaveBeenCalledTimes(1)
    expect(within(document.body).queryByTestId('context-menu-portal')).toBeNull()
  })

  it('点击 chevron 弹出菜单且包含 5 个 open target 项', async () => {
    const props = makeProps()
    await act(async () => {
      renderCard(props)
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('project-open-chevron'))
    })

    const portal = within(document.body).getByTestId('context-menu-portal')
    const text = portal.textContent ?? ''

    expect(text).toContain('VS Code')
    expect(text).toContain('Cursor')
    expect(text).toContain('资源管理器')
    expect(text).toContain('终端')
    expect(text).toContain('复制路径')
  })

  it('鼠标悬浮或键盘聚焦不改变虚拟列表滚动位置或卡片最小宽度', async () => {
    await act(async () => {
      renderCard(makeProps())
    })

    const card = screen.getByTestId('project-card')
    const scrollIntoView = vi.fn()
    Object.defineProperty(card, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    })

    fireEvent.mouseEnter(card)
    fireEvent.focus(card)

    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(card.style.minWidth).toBe('')
  })

  it('按真实 projectType 显示 registry 技术图标，并为 unknown 使用稳定 fallback', async () => {
    const { rerender } = renderCard(makeProps())

    expect(await screen.findByTestId('project-type-icon')).toHaveAttribute(
      'data-icon-token',
      'brand:Npm'
    )

    rerender(
      <I18nextProvider i18n={i18n}>
        <ProjectCard {...makeProps({ project: { ...baseProject, projectType: 'unknown' } })} />
      </I18nextProvider>
    )

    expect(screen.getByTestId('project-type-icon')).toHaveAttribute(
      'data-icon-token',
      'lucide:Folder'
    )
  })

  it('shares one periodic Git refresh timer across project cards', async () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    try {
      const first = renderCard(makeProps())
      const second = renderCard(makeProps({ project: { ...baseProject, id: 'split-2', path: 'D:/Projects/split-button-2' } }))
      await act(async () => { await Promise.resolve() })

      expect(setIntervalSpy).toHaveBeenCalledTimes(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
      expect(window.devhub.projects.getGitInfo).toHaveBeenCalledTimes(4)

      first.unmount()
      second.unmount()
    } finally {
      setIntervalSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})
