import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_SKILLS } from '@shared/skill-builtins'
import type { Skill } from '@shared/schemas/r8-runtime'
import { R8RuntimeService } from './R8RuntimeService'

// Its external CJS Electron import bypasses the Host Node mock; this reader never opens a store.
vi.mock('electron-store', () => ({
  default: class StoreMock {
    constructor() {
      throw new Error('electron-store persistence is outside the skill reader fixture')
    }
  }
}))

const builtin = BUILTIN_SKILLS[0]

// Use the real reader with controlled inventory, without starting runtime owners.
function reader(skills: Skill[]) {
  const service = Object.create(R8RuntimeService.prototype) as R8RuntimeService
  vi.spyOn(service, 'listSkills').mockResolvedValue({ skills, errors: [] })
  return service
}

describe('R8RuntimeService skill script loading', () => {
  let root: string
  let skill: Skill

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'devhub-skill-get-'))
    const directory = join(root, 'selected')
    await mkdir(directory)
    skill = { ...builtin.skill, source: 'user', builtIn: false, filePath: join(directory, 'SKILL.md') }
    await writeFile(skill.filePath, builtin.markdown, 'utf8')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('returns the actual builtin script without executing it', async () => {
    const result = await reader([builtin.skill]).getSkill({ name: builtin.name })
    expect(result).toMatchObject({ success: true, text: builtin.markdown, script: builtin.scriptContent, scriptError: null })
  })

  it('reads the selected local script instead of the same-name builtin', async () => {
    const content = 'throw new Error("must not run"); // 本地脚本'
    const path = join(root, 'selected', 'run.js')
    await writeFile(path, content, 'utf8')
    const result = await reader([skill]).getSkill({ name: skill.name })
    expect(result).toMatchObject({ success: true, script: content, scriptError: null })
    expect(await readFile(path, 'utf8')).toBe(content)
  })

  it('keeps metadata readable when a previously listed script is missing', async () => {
    const result = await reader([skill]).getSkill({ name: skill.name })
    expect(result).toMatchObject({ success: true, text: builtin.markdown, script: null })
    expect(result.scriptError).toContain('E_NOT_FOUND')
  })

  it('rejects a relative path escaping the selected skill directory', async () => {
    const result = await reader([{ ...skill, scriptPath: '../outside.js' }]).getSkill({ name: skill.name })
    expect(result.script).toBeNull()
    expect(result.scriptError).toContain('must stay inside')
  })

  it('rejects a directory link resolving outside the selected skill', async () => {
    const outside = join(root, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'run.js'), 'outside content', 'utf8')
    await symlink(outside, join(root, 'selected', 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    const result = await reader([{ ...skill, scriptPath: './linked/run.js' }]).getSkill({ name: skill.name })
    expect(result.script).toBeNull()
    expect(result.scriptError).toContain('E_PERMISSION')
    expect(result.text).toBe(builtin.markdown)
  })

  it('rejects a directory masquerading as a script file', async () => {
    await mkdir(join(root, 'selected', 'run.js'))
    const result = await reader([skill]).getSkill({ name: skill.name })
    expect(result.script).toBeNull()
    expect(result.scriptError).toContain('regular file')
  })

  it('returns an actually empty file as loaded content', async () => {
    await writeFile(join(root, 'selected', 'run.js'), '', 'utf8')
    expect(await reader([skill]).getSkill({ name: skill.name })).toMatchObject({ script: '', scriptError: null })
  })

  it('keeps executable bytes read-only while returning their metadata', async () => {
    const path = join(root, 'selected', 'run.exe')
    const bytes = Buffer.from([0x4d, 0x5a, 0, 0xff])
    await writeFile(path, bytes)
    const result = await reader([{ ...skill, runtime: 'exe', scriptPath: './run.exe' }]).getSkill({ name: skill.name })
    expect(result).toMatchObject({ success: true, text: builtin.markdown, script: null })
    expect(result.scriptError).toContain('binary scripts are read-only')
    expect(await readFile(path)).toEqual(bytes)
  })

  it('refuses a lossy UTF-8 decoding instead of making it editable', async () => {
    const path = join(root, 'selected', 'run.js')
    const bytes = Buffer.from([0x63, 0x80, 0xff, 0xc0, 0xaf])
    await writeFile(path, bytes)
    const result = await reader([skill]).getSkill({ name: skill.name })
    expect(result).toMatchObject({ success: true, text: builtin.markdown, script: null })
    expect(result.scriptError).toContain('lossless UTF-8 text')
    expect(await readFile(path)).toEqual(bytes)
  })

  it('refuses NUL-containing binary content even when it decodes as UTF-8', async () => {
    const path = join(root, 'selected', 'run.js')
    const bytes = Buffer.from('binary\u0000content', 'utf8')
    await writeFile(path, bytes)
    const result = await reader([skill]).getSkill({ name: skill.name })
    expect(result.script).toBeNull()
    expect(result.scriptError).toContain('lossless UTF-8 text')
    expect(await readFile(path)).toEqual(bytes)
  })

  it('preserves a valid UTF-8 BOM, Unicode and CRLF exactly', async () => {
    const path = join(root, 'selected', 'run.js')
    const content = '\uFEFFconsole.log("保留 BOM")\r\n'
    await writeFile(path, content, 'utf8')
    const result = await reader([skill]).getSkill({ name: skill.name })
    expect(result).toMatchObject({ script: content, scriptError: null })
    expect(Buffer.from(result.script ?? '', 'utf8')).toEqual(await readFile(path))
  })

  it('keeps the existing not-found metadata contract', async () => {
    expect(await reader([]).getSkill({ name: 'missing' })).toEqual({ success: false,
      error: 'E_SKILL_NOT_FOUND', skill: null, text: null, script: null, scriptError: null })
  })
})
