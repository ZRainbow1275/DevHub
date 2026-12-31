import type { AiToolTypeValue } from '@shared/schemas/tool-detect'

export interface AiToolLaunchDefaults {
  bin: string
  args: string[]
}

const CLI_BIN: Partial<Record<AiToolTypeValue, string>> = {
  'claude-code': 'claude',
  codex: 'codex',
  'gemini-cli': 'gemini',
  antigravity: 'agy'
}

export function resolveAiToolLaunchDefaults(
  toolType: AiToolTypeValue,
  cwd: string
): AiToolLaunchDefaults | null {
  const bin = CLI_BIN[toolType]
  if (!bin) return null
  if (toolType === 'claude-code') return { bin, args: ['--add-dir', cwd] }
  if (toolType === 'codex') return { bin, args: ['--cd', cwd] }
  return { bin, args: [] }
}
