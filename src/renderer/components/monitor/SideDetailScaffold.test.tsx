import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SideDetailScaffold } from './SideDetailScaffold'

describe('SideDetailScaffold', () => {
  it('keeps one outer scroll region and a fixed footer outside it', () => {
    render(
      <SideDetailScaffold
        header={<span>header</span>}
        tabs={<button type="button">tab</button>}
        footer={<button type="button">action</button>}
      >
        <span>body</span>
      </SideDetailScaffold>
    )

    const shell = screen.getByTestId('side-detail-shell')
    const scroll = within(shell).getByTestId('side-detail-scroll')
    const footer = within(shell).getByTestId('side-detail-footer')

    expect(within(shell).getByTestId('side-detail-header')).toHaveClass('flex-nowrap')
    expect(within(shell).getByTestId('side-detail-tabs')).toHaveClass('overflow-x-auto')
    expect(within(shell).getAllByTestId('side-detail-scroll')).toHaveLength(1)
    expect(scroll).not.toContainElement(footer)
    expect(shell.children.item(shell.children.length - 1)).toBe(footer)
  })
})
