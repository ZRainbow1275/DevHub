import { act, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { useProjectStore } from '../../stores/projectStore'
import { useScannerStore } from '../../stores/scannerStore'
import i18n from '../../i18n'
import { getValueFontSize, HeroStats } from './HeroStats'

const styles = readFileSync(resolve(process.cwd(), 'src/renderer/styles/globals.css'), 'utf8')
const heroSource = readFileSync(resolve(process.cwd(), 'src/renderer/components/ui/HeroStats.tsx'), 'utf8')

describe('HeroStats stable metric layout', () => {
  beforeEach(() => {
    useProjectStore.setState({ projects: [] })
    useScannerStore.setState({
      initStatus: 'ready',
      summary: {
        processCount: 1_234,
        activePortCount: 48,
        windowCount: 12,
        aiToolCount: 8,
        cpuTotal: 17,
        memoryUsedPercent: 42
      },
      summaryDelta: {
        processCount: 7,
        activePortCount: -2,
        windowCount: 0,
        aiToolCount: 1
      }
    })
  })

  it('keeps the delta beside the value while the label stays on its own stable row', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <HeroStats />
      </I18nextProvider>
    )

    const value = screen.getByText((text) => text.replace(/\D/g, '') === '1234')
    const valueRow = value.parentElement
    expect(valueRow).toHaveClass('items-baseline')
    expect(valueRow).toHaveTextContent('+7')
    expect(valueRow?.nextElementSibling).toHaveTextContent('进程')
    expect(valueRow?.nextElementSibling).not.toHaveTextContent('+7')
  })

  it.each([[123, 32], [1_234, 26], [12_345, 22], [123_456, 18]])('keeps the digit-based font for %i at %ipx', (value, digitLimit) => {
    expect(getValueFontSize(value)).toBe(`${digitLimit}px`)
  })

  it('fits two columns in the narrow project pane and compacts spacing without shrinking labels', () => {
    expect(styles).toMatch(/\.hero-stats-grid\s*\{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 112px\), 1fr\)\)/)
    const shortHeightRules = styles.match(/@media \(max-height: 720px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(shortHeightRules).toContain('--hero-stat-value-max-size: 24px')
    expect(shortHeightRules).toMatch(/\.hero-stat-card\s*\{\s*padding: 4px 8px;/)
    expect(shortHeightRules).not.toMatch(/hero-stat-label|display:\s*none/)
    expect(heroSource).toContain('fontSize: `min(${getValueFontSize(value)}, var(--hero-stat-value-max-size, 32px))`')
  })

  it('keeps the same five metric nodes and order when the AI count changes from zero to positive and back', () => {
    useScannerStore.setState(state => ({
      summary: { ...state.summary, aiToolCount: 0 },
      summaryDelta: { ...state.summaryDelta, aiToolCount: 0 }
    }))
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <HeroStats />
      </I18nextProvider>
    )
    const initialCards = Array.from(container.querySelectorAll('.hero-stat-card'))
    const labels = ['运行中', '进程', '端口', 'AI 工具', '错误']
    expect(initialCards).toHaveLength(5)
    expect(initialCards.map(card => card.querySelector('.hero-stat-label')?.textContent)).toEqual(labels)
    expect(initialCards[3]?.querySelector('.hero-stat-value')?.textContent).toBe('0')

    for (const [aiToolCount, delta] of [[4, 4], [0, -4]] as const) {
      act(() => {
        useScannerStore.setState(state => ({
          summary: { ...state.summary, aiToolCount },
          summaryDelta: { ...state.summaryDelta, aiToolCount: delta }
        }))
      })
      const cards = Array.from(container.querySelectorAll('.hero-stat-card'))
      expect(cards).toHaveLength(5)
      cards.forEach((card, index) => expect(card).toBe(initialCards[index]))
      expect(cards.map(card => card.querySelector('.hero-stat-label')?.textContent)).toEqual(labels)
      expect(cards[3]?.querySelector('.hero-stat-value')?.textContent).toBe(String(aiToolCount))
      expect(cards[3]?.querySelector('.hero-stat-value')?.parentElement).toHaveTextContent(delta > 0 ? '(+4)' : '(-4)')
    }
  })

  it('preserves the five metric nodes and loading values through partial and ready states', () => {
    useScannerStore.setState({ initStatus: 'loading' })
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <HeroStats />
      </I18nextProvider>
    )
    const initialCards = Array.from(container.querySelectorAll('.hero-stat-card'))
    const labels = ['运行中', '进程', '端口', 'AI 工具', '错误']
    expect(initialCards).toHaveLength(5)
    expect(initialCards.map(card => card.querySelector('.hero-stat-label')?.textContent)).toEqual(labels)
    expect(initialCards.map(card => card.querySelector('.hero-stat-value')?.textContent)).toEqual(['0', '0', '0', '0', '0'])

    for (const initStatus of ['partial', 'ready', 'loading'] as const) {
      act(() => { useScannerStore.setState({ initStatus }) })
      const cards = Array.from(container.querySelectorAll('.hero-stat-card'))
      expect(cards).toHaveLength(5)
      cards.forEach((card, index) => expect(card).toBe(initialCards[index]))
      expect(cards.map(card => card.querySelector('.hero-stat-label')?.textContent)).toEqual(labels)
      const values = cards.map(card => card.querySelector('.hero-stat-value')?.textContent?.replace(/\D/g, ''))
      expect(values).toEqual(initStatus === 'loading' ? ['0', '0', '0', '0', '0'] : ['0', '1234', '48', '8', '0'])
    }
  })
})
