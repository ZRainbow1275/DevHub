import { afterEach, describe, expect, it } from 'vitest'
import i18n from './index'
import {
  applyLegacyDomTranslations,
  installLegacyDomLocalizer,
  legacyTranslationKey,
  translateLegacyText,
} from './legacy-dom-localizer'

describe('legacy DOM i18n localizer', () => {
  afterEach(async () => {
    document.body.innerHTML = ''
    await i18n.changeLanguage('zh-CN')
  })

  it('translates bundled legacy Chinese text in en-US while preserving whitespace', async () => {
    await i18n.changeLanguage('en-US')
    expect(translateLegacyText(i18n, '  系统监控  ')).toBe('  System Monitor  ')
    expect(translateLegacyText(i18n, '暂无 ACK 压力状态')).toBe('No ACK pressure status')
    expect(translateLegacyText(i18n, '简体中文')).toBe('简体中文')
  })

  it('encodes the complete 32-bit legacy hash as a compact base64url key', () => {
    expect(legacyTranslationKey('监控')).toMatch(/^legacy\.[0-9A-Za-z_-]{6}$/)
    expect(legacyTranslationKey('监控')).not.toBe(legacyTranslationKey('Monitor'))
  })

  it('never leaks missing legacy keys into rendered text', async () => {
    await i18n.changeLanguage('en-US')
    expect(translateLegacyText(i18n, '当前语言')).toBe('当前语言')
  })

  it('translates text nodes and display attributes when a legacy resource exists', async () => {
    const key = legacyTranslationKey('监控')
    i18n.addResource('en-US', 'translation', key, 'Monitor')
    await i18n.changeLanguage('en-US')

    document.body.innerHTML = '<main><button aria-label="监控" title="监控">监控</button><input placeholder="监控" /></main>'
    applyLegacyDomTranslations(i18n)

    expect(document.body.textContent).toContain('Monitor')
    expect(document.querySelector('button')?.getAttribute('aria-label')).toBe('Monitor')
    expect(document.querySelector('button')?.getAttribute('title')).toBe('Monitor')
    expect(document.querySelector('input')?.getAttribute('placeholder')).toBe('Monitor')

    await i18n.changeLanguage('zh-CN')
    applyLegacyDomTranslations(i18n)

    expect(document.body.textContent).toContain('监控')
    expect(document.querySelector('button')?.getAttribute('aria-label')).toBe('监控')
    expect(document.querySelector('input')?.getAttribute('placeholder')).toBe('监控')
  })

  it('retranslates bundled legacy text when the locale changes and restores the original', async () => {
    document.body.innerHTML = '<main><button aria-label="系统监控" title="系统监控">系统监控</button><img alt="系统监控" /></main>'
    applyLegacyDomTranslations(i18n)

    expect(document.body.textContent).toContain('系统监控')
    expect(document.querySelector('button')?.getAttribute('aria-label')).toBe('系统监控')

    await i18n.changeLanguage('en-US')
    applyLegacyDomTranslations(i18n)

    expect(document.body.textContent).toContain('System Monitor')
    expect(document.querySelector('button')?.getAttribute('aria-label')).toBe('System Monitor')
    expect(document.querySelector('button')?.getAttribute('title')).toBe('System Monitor')
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('System Monitor')

    await i18n.changeLanguage('zh-CN')
    applyLegacyDomTranslations(i18n)

    expect(document.body.textContent).toContain('系统监控')
    expect(document.querySelector('button')?.getAttribute('aria-label')).toBe('系统监控')
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('系统监控')
  })

  it('does not overwrite React-owned text after it changes to an English i18n value', async () => {
    document.body.innerHTML = '<main><h4>语言与区域</h4><button aria-label="关闭设置">关闭设置</button></main>'
    applyLegacyDomTranslations(i18n)

    const heading = document.querySelector('h4')
    const button = document.querySelector('button')
    if (!heading || !button) throw new Error('test DOM failed to initialize')

    heading.textContent = 'Language and Region'
    button.setAttribute('aria-label', 'Close settings')
    await i18n.changeLanguage('en-US')
    applyLegacyDomTranslations(i18n)

    expect(heading.textContent).toBe('Language and Region')
    expect(button.getAttribute('aria-label')).toBe('Close settings')
  })

  it('localizes newly added subtrees without rescanning unchanged siblings', async () => {
    const key = legacyTranslationKey('监控')
    i18n.addResource('en-US', 'translation', key, 'Monitor')
    await i18n.changeLanguage('en-US')
    document.body.innerHTML = '<section id="stable"><span>监控</span></section><section id="dynamic"></section>'

    const stop = installLegacyDomLocalizer(i18n)
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

    const stableText = document.querySelector('#stable span')?.firstChild
    if (!(stableText instanceof Text)) throw new Error('stable text fixture missing')
    expect(stableText.nodeValue).toBe('Monitor')
    stableText.nodeValue = '监控'

    document.querySelector('#dynamic')?.insertAdjacentHTML('beforeend', '<button aria-label="监控">监控</button>')
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

    expect(document.querySelector('#dynamic')?.textContent).toBe('Monitor')
    expect(document.querySelector('#dynamic button')?.getAttribute('aria-label')).toBe('Monitor')
    expect(stableText.nodeValue).toBe('监控')
    stop()
  })
})
