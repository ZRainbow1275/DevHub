import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js'
import type { PaletteName } from '../../theme/theme-language'
import { configureSkillMonaco, refreshSkillEditorMonacoTheme, SKILL_EDITOR_MONACO_THEME } from './skill-monaco-config'

const { defineTheme, registered, workerModes, languages } = vi.hoisted(() => {
  const registered: string[] = []
  const workerModes: string[] = []
  return {
    defineTheme: vi.fn(),
    registered,
    workerModes,
    languages: {
      register: ({ id }: { id: string }) => registered.push(id),
      registerTokensProviderFactory: vi.fn(),
      onLanguageEncountered: vi.fn(),
      onLanguage: (id: string) => workerModes.push(id),
    },
  }
})

vi.mock('./skill-monaco-environment', () => ({}))
vi.mock('@monaco-editor/react', () => ({ loader: { config: vi.fn() } }))
vi.mock('monaco-editor/esm/vs/editor/edcore.main.js', () => ({ editor: { defineTheme }, languages }))
vi.mock('monaco-editor/esm/vs/editor/editor.api.js', () => ({
  editor: { defineTheme },
  languages,
  Emitter: class {
    event = vi.fn()
    fire = vi.fn()
  },
}))
vi.mock('monaco-yaml', () => ({ configureMonacoYaml: vi.fn() }))

const paletteBases = {
  constructivism: 'vs',
  'modern-light': 'vs',
  'warm-light': 'vs',
  cyberpunk: 'vs-dark',
  swiss: 'vs',
  dark: 'vs-dark',
  light: 'vs'
} satisfies Record<PaletteName, 'vs' | 'vs-dark'>

describe('Skill Monaco palette', () => {
  let originalTheme: string | null
  let originalStyle: string | null

  beforeEach(() => {
    vi.clearAllMocks()
    originalTheme = document.documentElement.getAttribute('data-theme')
    originalStyle = document.documentElement.getAttribute('style')
  })

  afterEach(() => {
    for (const [name, value] of [['data-theme', originalTheme], ['style', originalStyle]] as const) {
      if (value === null) document.documentElement.removeAttribute(name)
      else document.documentElement.setAttribute(name, value)
    }
  })

  it('registers the Skill languages without the full workbench language catalog', () => {
    expect([...registered].sort()).toEqual(['javascript', 'markdown', 'powershell', 'python', 'shell', 'yaml'])
    expect(workerModes).toContain('javascript')
  })

  it('keeps JavaScript syntax diagnostics and runtime globals without eager suggestions or page DOM types', () => {
    const defaults = monaco.languages.typescript.javascriptDefaults
    const diagnostics = defaults.getDiagnosticsOptions()
    configureSkillMonaco(monaco)

    expect(defaults.getCompilerOptions()).toMatchObject({
      allowJs: true,
      lib: ['lib.esnext.d.ts', 'lib.webworker.d.ts'],
    })
    expect(defaults.getDiagnosticsOptions()).toEqual({ ...diagnostics, noSyntaxValidation: false, noSuggestionDiagnostics: true })
  })

  it.each(Object.entries(paletteBases))('uses the matching syntax base for %s', (palette, base) => {
    document.documentElement.dataset.theme = palette

    refreshSkillEditorMonacoTheme(monaco)

    expect(defineTheme).toHaveBeenCalledExactlyOnceWith(SKILL_EDITOR_MONACO_THEME,
      expect.objectContaining({ base, inherit: true }))
  })

  it('retains the active palette colors when selecting a light syntax base', () => {
    const root = document.documentElement
    root.dataset.theme = 'constructivism'
    root.style.setProperty('--surface-950', '#fff9ef')
    root.style.setProperty('--text-primary', '#1a1814')

    refreshSkillEditorMonacoTheme(monaco)

    expect(defineTheme).toHaveBeenCalledExactlyOnceWith(SKILL_EDITOR_MONACO_THEME,
      expect.objectContaining({
        base: 'vs',
        colors: expect.objectContaining({
          'editor.background': '#fff9ef',
          'editor.foreground': '#1a1814'
        })
      }))
  })
})
