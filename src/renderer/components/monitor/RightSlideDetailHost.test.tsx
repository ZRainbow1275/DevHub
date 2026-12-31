import { useState, type HTMLAttributes } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RightSlideDetailHost } from './RightSlideDetailHost'

const defaultInnerWidth = window.innerWidth

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
}

afterEach(() => {
  setViewportWidth(defaultInnerWidth)
  fireEvent(window, new Event('resize'))
})

describe('RightSlideDetailHost', () => {
  it('disables the slide transition for the supported reduced motion setting', () => {
    const { container } = render(
      <RightSlideDetailHost label="端口详情" onClose={vi.fn()}>
        <div>detail</div>
      </RightSlideDetailHost>
    )

    const styles = container.querySelector('style')?.textContent ?? ''
    expect(styles).toContain('html[data-motion-level="reduced"] .animate-slide-in-right')
    expect(styles).toContain('html[data-motion-reduced="true"] .animate-slide-in-right')
    expect(styles).not.toContain('html[data-motion-level="none"]')
  })

  it('owns the shared backdrop, dialog, and 360-800px pointer/keyboard resize contract', () => {
    const onClose = vi.fn()
    render(
      <RightSlideDetailHost label="端口详情" onClose={onClose} testId="port-detail">
        <div>detail</div>
      </RightSlideDetailHost>
    )

    const dialog = screen.getByRole('dialog', { name: '端口详情' })
    const handle = screen.getByTestId('port-detail-resize-handle')
    expect(screen.getByTestId('port-detail-backdrop')).toBeInTheDocument()
    expect(dialog).toHaveAttribute('data-right-slide-detail-host')
    expect(dialog).toHaveStyle({ width: '480px' })
    expect(handle).toHaveClass('z-20')

    fireEvent.keyDown(handle, { key: 'End' })
    expect(dialog).toHaveStyle({ width: '800px' })
    fireEvent.keyDown(handle, { key: 'Home' })
    expect(dialog).toHaveStyle({ width: '360px' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(dialog).toHaveStyle({ width: '392px' })

    fireEvent.pointerDown(handle, { clientX: 600, pointerId: 1 })
    fireEvent.pointerMove(document, { clientX: 200, pointerId: 1 })
    expect(dialog).toHaveStyle({ width: '792px' })
    fireEvent.pointerMove(document, { clientX: -200, pointerId: 1 })
    expect(dialog).toHaveStyle({ width: '800px' })
    fireEvent.pointerUp(document, { pointerId: 1 })

    fireEvent.click(screen.getByTestId('port-detail-backdrop'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('moves focus into the dialog and returns it after close', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>打开详情</button>
          {open && (
            <RightSlideDetailHost label="窗口详情" onClose={() => setOpen(false)}>
              <button type="button">详情动作</button>
            </RightSlideDetailHost>
          )}
        </>
      )
    }

    render(<Harness />)
    const opener = screen.getByRole('button', { name: '打开详情' })
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByRole('dialog', { name: '窗口详情' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(opener).toHaveFocus()
  })

  it('traps forward and reverse tab focus inside a non-embedded detail dialog', () => {
    render(
      <>
        <button type="button">底层动作</button>
        <RightSlideDetailHost label="进程详情" onClose={vi.fn()} testId="process-detail">
          <button type="button">首个详情动作</button>
          <button type="button">末个详情动作</button>
        </RightSlideDetailHost>
      </>
    )

    const dialog = screen.getByRole('dialog', { name: '进程详情' })
    const resizeHandle = screen.getByTestId('process-detail-resize-handle')
    const underlay = screen.getByRole('button', { name: '底层动作' })
    const lastAction = screen.getByRole('button', { name: '末个详情动作' })

    expect(dialog).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(resizeHandle).toHaveFocus()

    lastAction.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(resizeHandle).toHaveFocus()

    resizeHandle.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(lastAction).toHaveFocus()

    underlay.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(resizeHandle).toHaveFocus()
    expect(underlay).not.toHaveFocus()
  })

  it('yields Escape and Tab handling to another live modal regardless of DOM order', () => {
    const onClose = vi.fn()
    render(
      <>
        <div role="dialog" aria-label="危险操作确认" aria-modal="true">
          <button type="button">确认操作</button>
        </div>
        <RightSlideDetailHost label="窗口详情" onClose={onClose}>
          <button type="button">详情动作</button>
        </RightSlideDetailHost>
      </>
    )

    const confirmAction = screen.getByRole('button', { name: '确认操作' })
    confirmAction.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(confirmAction).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(confirmAction).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps trapping Tab and Escape when another resident modal has a hidden ancestor', () => {
    const onClose = vi.fn()
    render(
      <>
        <div style={{ display: 'none' }}>
          <div role="dialog" aria-label="隐藏确认" aria-modal="true">
            <button type="button">隐藏操作</button>
          </div>
        </div>
        <RightSlideDetailHost label="可见窗口详情" onClose={onClose} testId="visible-window-detail">
          <button type="button">可见详情动作</button>
        </RightSlideDetailHost>
      </>
    )

    const visibleAction = screen.getByRole('button', { name: '可见详情动作' })
    const resizeHandle = screen.getByTestId('visible-window-detail-resize-handle')
    visibleAction.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(resizeHandle).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ['hidden attribute', { hidden: true }, undefined],
    ['aria-hidden attribute', { 'aria-hidden': 'true' }, undefined],
    ['inert attribute', { inert: '' }, undefined],
    ['display none style', {}, { display: 'none' }],
  ] as const)('does not consume document keys while a resident host has a %s ancestor', (_label, attributes, style) => {
    const onClose = vi.fn()
    const { container } = render(
      <>
        <button type="button">活动页面动作</button>
        <div
          {...attributes as HTMLAttributes<HTMLDivElement>}
          data-testid="hidden-detail-ancestor"
          style={style}
        >
          <RightSlideDetailHost label="隐藏详情" onClose={onClose}>
            <button type="button">隐藏详情动作</button>
          </RightSlideDetailHost>
        </div>
      </>
    )
    const underlay = screen.getByRole('button', { name: '活动页面动作' })
    underlay.focus()

    fireEvent.keyDown(document, { key: 'Tab' })
    expect(underlay).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('[data-right-slide-detail-host]')).toBeInTheDocument()
  })

  it('clamps initial, drag, resize, and ARIA widths to the actual narrow viewport', () => {
    setViewportWidth(400)
    render(
      <RightSlideDetailHost label="窄屏详情" onClose={vi.fn()} testId="narrow-detail">
        <div>detail</div>
      </RightSlideDetailHost>
    )

    const dialog = screen.getByRole('dialog', { name: '窄屏详情' })
    const handle = screen.getByTestId('narrow-detail-resize-handle')
    expect(dialog).toHaveStyle({ width: '400px' })
    expect(handle).toHaveAttribute('aria-valuemin', '360')
    expect(handle).toHaveAttribute('aria-valuemax', '400')
    expect(handle).toHaveAttribute('aria-valuenow', '400')

    fireEvent.pointerDown(handle, { clientX: 200, pointerId: 7 })
    fireEvent.pointerMove(document, { clientX: 240, pointerId: 7 })
    expect(dialog).toHaveStyle({ width: '360px' })
    expect(handle).toHaveAttribute('aria-valuenow', '360')
    fireEvent.pointerUp(document, { pointerId: 7 })

    setViewportWidth(320)
    fireEvent(window, new Event('resize'))
    expect(dialog).toHaveStyle({ width: '320px' })
    expect(handle).toHaveAttribute('aria-valuemin', '320')
    expect(handle).toHaveAttribute('aria-valuemax', '320')
    expect(handle).toHaveAttribute('aria-valuenow', '320')

    setViewportWidth(360)
    fireEvent(window, new Event('resize'))
    expect(dialog).toHaveStyle({ width: '360px' })
    expect(handle).toHaveAttribute('aria-valuemin', '360')
    expect(handle).toHaveAttribute('aria-valuemax', '360')
    expect(handle).toHaveAttribute('aria-valuenow', '360')
  })

  it('embeds the canonical body without a second modal host', () => {
    const onClose = vi.fn()
    render(
      <RightSlideDetailHost embedded label="窗口详情" onClose={onClose} testId="window-detail">
        <div data-testid="canonical-body">detail</div>
      </RightSlideDetailHost>
    )

    const embeddedRegion = screen.getByTestId('window-detail-dialog')
    expect(embeddedRegion).toHaveAttribute('role', 'region')
    expect(embeddedRegion).not.toHaveAttribute('aria-label')
    expect(embeddedRegion).not.toHaveAttribute('aria-modal')
    expect(screen.queryByRole('dialog', { name: '窗口详情' })).not.toBeInTheDocument()
    expect(embeddedRegion).toHaveAttribute('data-detail-mode', 'embedded')
    expect(embeddedRegion).toHaveClass('relative', 'h-full', 'w-full')
    expect(embeddedRegion).not.toHaveClass('animate-slide-in-right')
    expect(screen.queryByTestId('window-detail-backdrop')).not.toBeInTheDocument()
    expect(screen.queryByTestId('window-detail-resize-handle')).not.toBeInTheDocument()
    expect(embeddedRegion).toContainElement(screen.getByTestId('canonical-body'))

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })
})
