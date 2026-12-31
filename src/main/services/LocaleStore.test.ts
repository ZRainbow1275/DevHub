import fs from 'fs'
import os from 'os'
import path from 'path'
import Store from 'electron-store'
import { describe, expect, it } from 'vitest'
import type { Locale } from '@shared/schemas/r8-runtime'
import { LocaleStore } from './LocaleStore'

function createStore() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'devhub-locale-'))
  return new Store<{ locale?: Locale; userSelected: boolean }>({
    cwd,
    name: 'locale-test',
    defaults: { userSelected: false },
  })
}

describe('LocaleStore', () => {
  it('defaults to zh-CN and persists supported locale changes', () => {
    const store = new LocaleStore(createStore(), 'zh-CN')

    expect(store.getLocale()).toBe('zh-CN')
    expect(store.setLocale('en-US')).toBe('en-US')
    expect(store.getLocale()).toBe('en-US')
  })

  it('follows the supported OS language until the user chooses an explicit override', () => {
    const backingStore = createStore()
    const store = new LocaleStore(backingStore, 'en-GB')

    expect(store.getLocale()).toBe('en-US')
    expect(store.setLocale('zh-CN')).toBe('zh-CN')
    expect(store.getLocale()).toBe('zh-CN')
    expect(backingStore.get('userSelected')).toBe(true)
  })

  it('falls unsupported OS languages back to zh-CN', () => {
    expect(new LocaleStore(createStore(), 'fr-FR').getLocale()).toBe('zh-CN')
  })

  it('lists locale manifests without emoji flags', () => {
    const store = new LocaleStore(createStore(), 'zh-CN')
    const manifests = store.listLocales()

    expect(manifests.map(item => item.locale)).toEqual(['zh-CN', 'en-US'])
    expect(manifests.every(item => item.coverage === 1 && item.status === 'stable')).toBe(true)
    expect(JSON.stringify(manifests)).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u)
  })
})
