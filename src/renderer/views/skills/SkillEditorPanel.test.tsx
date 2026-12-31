import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { SkillEditorPanel } from './SkillEditorPanel'
import { canReleaseWorkbench } from '../../utils/workbenchRetention'
import type { Skill, SkillGetResult } from '@shared/schemas/r8-runtime'

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange, language, theme, options }: { value?: string; onChange?: (value: string) => void; language?: string; theme?: string; options?: { readOnly?: boolean } }) => (
    <textarea aria-label="Monaco editor" data-language={language} data-theme={theme} readOnly={options?.readOnly} value={value ?? ''} onChange={event => onChange?.(event.currentTarget.value)} />
  )
}))

vi.mock('./skill-monaco-config', () => ({
  SKILL_EDITOR_MONACO_THEME: 'devhub-skill-editor',
  configureSkillMonaco: vi.fn()
}))

const skill: Skill = {
  schemaVersion: '1.0',
  name: 'code-review',
  displayName: 'Code Review',
  version: '1.0.0',
  description: 'Review code with local context.',
  author: 'DevHub',
  license: 'MIT',
  sandbox: 'read-only',
  tags: ['review'],
  inputs: [{ name: 'file', type: 'file', required: true }],
  outputs: [{ name: 'report', type: 'json' }],
  scriptPath: './run.js',
  runtime: 'node',
  permissions: ['fs-read'],
  mcpServers: [],
  builtIn: true,
  source: 'builtin',
  loadedAt: 1,
  filePath: 'builtin://code-review/SKILL.md'
}

const skillText = [
  '---',
  'schemaVersion: "1.0"',
  'name: code-review',
  'displayName: "Code Review"',
  'version: "1.0.0"',
  'description: "Review code with local context."',
  'author: "DevHub"',
  'license: "MIT"',
  'sandbox: read-only',
  'tags: [review]',
  'inputs: []',
  'outputs: []',
  'scriptPath: "./run.js"',
  'runtime: node',
  'permissions: [fs-read]',
  'mcpServers: []',
  '---',
  '# Code Review'
].join(String.fromCharCode(10))
const skillScript = 'console.log("existing script")'

function renderSkillEditorPanel() {
  return render(<I18nextProvider i18n={i18n}><SkillEditorPanel /></I18nextProvider>)
}

describe('SkillEditorPanel', () => {
  const api = {
    list: vi.fn(async () => ({ skills: [skill], errors: [] })),
    templateList: vi.fn(async () => [{ templateId: 'full', defaultName: 'full-skill', yaml: 'name: full-skill', body: '', script: '' }]),
    get: vi.fn(async (): Promise<SkillGetResult> => ({ success: true, error: null, skill, text: skillText, script: skillScript, scriptError: null })),
    validate: vi.fn(async () => ({ valid: true, yamlErrors: [], schemaErrors: [] })),
    write: vi.fn(async (): Promise<{ success: boolean; error?: string }> => ({ success: true })),
    delete: vi.fn(async () => ({ success: true })),
    reload: vi.fn(async () => ({ success: true })),
    createFromTemplate: vi.fn(async () => ({ filePath: 'skills/local/SKILL.md', skill: { ...skill, name: 'local-skill-test', source: 'user', builtIn: false } }))
  }

  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
    api.list.mockResolvedValue({ skills: [skill], errors: [] })
    api.templateList.mockResolvedValue([{ templateId: 'full', defaultName: 'full-skill', yaml: 'name: full-skill', body: '', script: '' }])
    api.get.mockResolvedValue({ success: true, error: null, skill, text: skillText, script: skillScript, scriptError: null })
    api.validate.mockResolvedValue({ valid: true, yamlErrors: [], schemaErrors: [] })
    api.write.mockResolvedValue({ success: true })
    api.delete.mockResolvedValue({ success: true })
    api.reload.mockResolvedValue({ success: true })
    api.createFromTemplate.mockResolvedValue({ filePath: 'skills/local/SKILL.md', skill: { ...skill, name: 'local-skill-test', source: 'user', builtIn: false } })
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { r8: { skill: api } }
    })
  })

  it('loads real skill IPC data, validates YAML, and saves through preload API', async () => {
    renderSkillEditorPanel()

    expect(await screen.findByTestId('skill-editor-panel')).toBeInTheDocument()
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('code-review'))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())

    const editor = await screen.findByLabelText('Monaco editor')
    fireEvent.change(editor, { target: { value: `${skillText}${String.fromCharCode(10)}updated: true` } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.write).toHaveBeenCalled())
    expect(api.reload).toHaveBeenCalledWith(true)
  })

  it('retains a pending skill write after the editor has unmounted', async () => {
    let finishWrite!: (result: { success: boolean }) => void
    api.write.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve }))
    expect(canReleaseWorkbench()).toBe(true)
    const view = renderSkillEditorPanel()
    expect(canReleaseWorkbench()).toBe(false)
    const editor = await screen.findByLabelText('Monaco editor')
    await waitFor(() => expect(editor).not.toHaveAttribute('readonly'))
    fireEvent.change(editor, { target: { value: `${skillText}\nupdated: true` } })
    const save = screen.getByRole('button', { name: 'Save' })
    await waitFor(() => expect(save).not.toBeDisabled())
    fireEvent.click(save)
    expect(api.write).toHaveBeenCalledOnce()
    view.unmount()
    expect(canReleaseWorkbench()).toBe(false)
    await act(async () => finishWrite({ success: true }))
    expect(canReleaseWorkbench()).toBe(true)
  })

  it('switches script language and writes the selected runtime language', async () => {
    let finishRead!: (result: SkillGetResult) => void
    api.get.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
    renderSkillEditorPanel()

    const scriptTab = await screen.findByRole('button', { name: 'SCRIPT' })
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('code-review'))
    expect(scriptTab).toBeDisabled()
    await act(async () => finishRead({ success: true, error: null, skill, text: skillText, script: skillScript, scriptError: null }))
    await waitFor(() => expect(scriptTab).not.toBeDisabled())
    fireEvent.click(scriptTab)
    fireEvent.change(screen.getByLabelText('Script language'), { target: { value: 'python' } })

    const editor = await screen.findByLabelText('Monaco editor')
    expect(editor).toHaveAttribute('data-language', 'python')
    expect(editor).toHaveAttribute('data-theme', 'devhub-skill-editor')

    fireEvent.change(editor, { target: { value: 'print("ok")' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.write).toHaveBeenCalledWith(expect.objectContaining({ scriptLanguage: 'python' })))
  })

  it('keeps the mocked editor DOM node while switching semantic tabs', async () => {
    renderSkillEditorPanel()

    const editor = await screen.findByLabelText('Monaco editor')
    const bodyTab = screen.getByRole('button', { name: 'BODY' })
    const scriptTab = screen.getByRole('button', { name: 'SCRIPT' })
    const cue = screen.getByTestId('skill-editor-switch-cue')
    expect(bodyTab).toHaveClass('content-tab-transition')
    expect(scriptTab).toHaveClass('content-tab-transition')
    await waitFor(() => expect(bodyTab).not.toBeDisabled())

    bodyTab.focus()
    fireEvent.click(bodyTab)
    expect(screen.getByLabelText('Monaco editor')).toBe(editor)
    expect(bodyTab).toHaveFocus()
    expect(bodyTab).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('skill-editor-switch-cue')).not.toBe(cue)
    expect(screen.getByTestId('skill-editor-switch-cue')).toHaveClass('resident-switch-cue', 'pointer-events-none')
    fireEvent.click(scriptTab)
    expect(screen.getByLabelText('Monaco editor')).toBe(editor)
    expect(scriptTab).toHaveAttribute('aria-pressed', 'true')
    expect(bodyTab).toHaveAttribute('aria-pressed', 'false')
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('requires confirmation before deleting a user skill', async () => {
    const userSkill: Skill = { ...skill, builtIn: false, source: 'user' }
    api.list.mockResolvedValue({ skills: [userSkill], errors: [] })
    api.get.mockResolvedValue({ success: true, error: null, skill: userSkill, text: skillText, script: skillScript, scriptError: null })
    const confirmSpy = vi.fn(() => true)
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirmSpy })

    try {
      renderSkillEditorPanel()

      await waitFor(() => expect(api.get).toHaveBeenCalledWith('code-review'))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).not.toBeDisabled())
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

      await waitFor(() => expect(confirmSpy).toHaveBeenCalledWith('Delete SKILL "code-review"? This cannot be undone.'))
      expect(api.delete).toHaveBeenCalledWith('code-review', 'skill-editor-panel')
      expect(api.reload).toHaveBeenCalledWith(true)
    } finally {
      Reflect.deleteProperty(window, 'confirm')
    }
  })

  it('creates a local skill from a template through IPC', async () => {
    renderSkillEditorPanel()

    await screen.findByRole('button', { name: 'New from template' })
    fireEvent.click(screen.getByRole('button', { name: 'New from template' }))

    await waitFor(() => expect(api.createFromTemplate).toHaveBeenCalled())
  })

  it('loads the existing script and preserves it when saving YAML-only edits', async () => {
    renderSkillEditorPanel()
    const scriptTab = await screen.findByRole('button', { name: 'SCRIPT' })
    await waitFor(() => expect(scriptTab).not.toBeDisabled())
    fireEvent.click(scriptTab)
    expect(screen.getByLabelText('Monaco editor')).toHaveValue(skillScript)

    fireEvent.click(screen.getByRole('button', { name: 'YAML' }))
    fireEvent.change(screen.getByLabelText('Monaco editor'), { target: { value: 'name: code-review' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.write).toHaveBeenCalledWith(expect.objectContaining({ script: skillScript })))
  })

  it('keeps an unreadable script readonly and retries it through Reload', async () => {
    api.get.mockResolvedValueOnce({ success: true, error: null, skill, text: skillText, script: null, scriptError: 'E_PERMISSION:script unavailable' })
    renderSkillEditorPanel()
    await screen.findByText(/E_PERMISSION:script unavailable/)
    const editor = screen.getByLabelText('Monaco editor')
    expect(editor).toHaveAttribute('readonly')
    fireEvent.change(editor, { target: { value: 'name: code-review' } })
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(api.write).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(editor).not.toHaveAttribute('readonly'))
    fireEvent.click(screen.getByRole('button', { name: 'SCRIPT' }))
    expect(editor).toHaveValue(skillScript)
  })

  it('accepts an actually empty script without treating it as unreadable', async () => {
    api.get.mockResolvedValue({ success: true, error: null, skill, text: skillText, script: '', scriptError: null })
    renderSkillEditorPanel()
    const scriptTab = await screen.findByRole('button', { name: 'SCRIPT' })
    await waitFor(() => expect(scriptTab).not.toBeDisabled())
    fireEvent.click(scriptTab)
    const editor = screen.getByLabelText('Monaco editor')
    expect(editor).toHaveValue('')
    expect(editor).not.toHaveAttribute('readonly')
    fireEvent.change(editor, { target: { value: 'console.log("new")' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled())
  })

  it('retains a retry failure when the library refresh finishes later', async () => {
    api.get.mockResolvedValueOnce({ success: true, error: null, skill, text: skillText, script: null, scriptError: 'E_PERMISSION:script unavailable' })
    renderSkillEditorPanel()
    await screen.findByText(/E_PERMISSION:script unavailable/)

    let finishRefresh: ((value: Awaited<ReturnType<typeof api.list>>) => void) | undefined
    const pendingList = new Promise<Awaited<ReturnType<typeof api.list>>>(resolve => { finishRefresh = resolve })
    api.list.mockImplementationOnce(() => pendingList)
    api.get.mockResolvedValue({ success: true, error: null, skill, text: skillText, script: null, scriptError: 'E_PERMISSION:still unavailable' })
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('E_PERMISSION:still unavailable'))

    await act(async () => {
      if (!finishRefresh) throw new Error('library refresh did not start')
      finishRefresh({ skills: [skill], errors: [] })
      await pendingList
    })
    expect(screen.getByRole('status')).toHaveTextContent('E_PERMISSION:still unavailable')
    expect(screen.getByLabelText('Monaco editor')).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(api.write).not.toHaveBeenCalled()
  })

  it('keeps unsaved buffers when the writer returns an explicit failure', async () => {
    api.write.mockResolvedValueOnce({ success: false, error: 'E_VALIDATION:save rejected' })
    renderSkillEditorPanel()
    const editor = await screen.findByLabelText('Monaco editor')
    await waitFor(() => expect(editor).not.toHaveAttribute('readonly'))
    const changed = 'name: code-review\ndescription: unsaved edit'
    fireEvent.change(editor, { target: { value: changed } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('E_VALIDATION:save rejected'))
    expect(editor).toHaveValue(changed)
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
    expect(api.reload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'SCRIPT' }))
    expect(editor).toHaveValue(skillScript)
  })
})
