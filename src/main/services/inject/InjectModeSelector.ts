import type { InjectMode, InjectActionV2 } from '@shared/schemas/inject'

// source: 0602/03-spec §5.3 — external-terminal CLI aliases (incl. antigravity/gemini) prefer
// 'console-input' (background console inject) when no SHIM is installed; SHIM keeps 'pty'.
const CLI_ALIASES = ['codex', 'claude', 'gemini', 'antigravity', 'agy']
const GUI_ALIASES = ['cursor', 'vscode', 'copilot']

export interface InjectModeSelectContext {
  // True when a SHIM control channel is installed for this target (keeps the 'pty' preference).
  shimInstalled?: boolean
}

export class InjectModeSelector {
  select(action: InjectActionV2, context: InjectModeSelectContext = {}): { mode: InjectMode; fallback: InjectMode[] } {
    if (action.isMetaCommand) return { mode: 'pty', fallback: [] }
    if (action.modeFallback.length > 0) return { mode: action.mode, fallback: action.modeFallback }
    const alias = action.targetAlias.toLowerCase()
    if (CLI_ALIASES.some(tool => alias.includes(tool))) {
      // SHIM installed -> keep the existing pty bridge. Otherwise (external terminal) prefer
      // console-input with clipboard-paste/sendinput fallbacks.
      if (context.shimInstalled) {
        return { mode: action.mode === 'sendinput' ? 'pty' : action.mode, fallback: ['clipboard-paste', 'sendinput'] }
      }
      if (action.mode === 'sendinput' || action.mode === 'pty') {
        return { mode: 'console-input', fallback: ['clipboard-paste', 'sendinput'] }
      }
      return { mode: action.mode, fallback: ['console-input', 'clipboard-paste', 'sendinput'].filter(mode => mode !== action.mode) as InjectMode[] }
    }
    if (GUI_ALIASES.some(tool => alias.includes(tool))) {
      if (action.mode === 'sendinput') return { mode: 'clipboard-paste', fallback: ['uia', 'sendinput'] }
      return { mode: action.mode, fallback: ['uia', 'sendinput'].filter(mode => mode !== action.mode) as InjectMode[] }
    }
    return { mode: action.mode, fallback: [] }
  }
}
