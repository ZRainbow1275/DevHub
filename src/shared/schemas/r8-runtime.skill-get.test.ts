import { describe, expect, it } from 'vitest'
import { BUILTIN_SKILLS } from '../skill-builtins'
import { skillGetResultSchema } from './r8-runtime'

const builtin = BUILTIN_SKILLS[0]
const loaded = { success: true, error: null, skill: builtin.skill, text: builtin.markdown,
  script: builtin.scriptContent, scriptError: null }

describe('skill:get result contract', () => {
  it('accepts the actual builtin document and script', () => {
    expect(skillGetResultSchema.parse(loaded).script).toBe(builtin.scriptContent)
  })

  it('preserves readable metadata when the script is unavailable', () => {
    const result = skillGetResultSchema.parse({ ...loaded, script: null, scriptError: 'E_PERMISSION:script unavailable' })
    expect(result.text).toBe(builtin.markdown)
    expect(result.script).toBeNull()
  })

  it('requires explicit script and script-error fields', () => {
    const oldResult = { success: loaded.success, error: loaded.error, skill: loaded.skill, text: loaded.text }
    expect(skillGetResultSchema.safeParse(oldResult).success).toBe(false)
  })

  it('accepts empty script content and a not-found metadata result', () => {
    expect(skillGetResultSchema.parse({ ...loaded, script: '' }).script).toBe('')
    expect(skillGetResultSchema.parse({ success: false, error: 'E_SKILL_NOT_FOUND', skill: null,
      text: null, script: null, scriptError: null }).success).toBe(false)
  })
})
