import type { IInjectMode, InjectModeExecutionContext, InjectModeExecutionResult } from './IInjectMode'

// source: 0602/03-spec §5.3 — 'console-input' inject mode. Injects into an external terminal's
// console input buffer via ConsoleBridge (AttachConsole + WriteConsoleInputW). Background inject:
// no focus steal. Still runs through the full consent pipeline (whitelist/countdown/audit) in
// InjectService; this mode only performs the write once the gates have passed.

export class ConsoleInputMode implements IInjectMode {
  readonly mode = 'console-input' as const

  async execute(context: InjectModeExecutionContext): Promise<InjectModeExecutionResult> {
    const bridge = context.consoleBridge
    if (!bridge) {
      return {
        mode: this.mode,
        success: false,
        error: 'E_RUNTIME:console-input requires an available ConsoleBridge'
      }
    }

    const pid = this.resolvePid(context)
    if (pid === null) {
      return {
        mode: this.mode,
        success: false,
        error: 'E_TARGET_NOT_FOUND:console-input requires a resolved target pid'
      }
    }

    try {
      // source: finding #37 — appendEnter / charDelayMs are no longer hardcoded here. They are
      // forwarded from the inject action when present (so a caller can stage text WITHOUT submitting
      // it, or slow per-char pacing for TUIs that drop characters), defaulting to the prior behavior
      // (appendEnter: true; charDelayMs unset -> the bridge's schema default 5). charDelayMs is bounded
      // by consoleBridgeInjectParamsSchema (.max(1000), aligned with finding #26).
      const overrides = context.action as { appendEnter?: boolean; charDelayMs?: number }
      const appendEnter = overrides.appendEnter ?? true
      const injectInput: { pid: number; text: string; appendEnter?: boolean; charDelayMs?: number } = {
        pid,
        text: context.action.text,
        appendEnter
      }
      if (typeof overrides.charDelayMs === 'number') injectInput.charDelayMs = overrides.charDelayMs
      const result = await bridge.inject(injectInput)
      if (!result.ok) {
        return {
          mode: this.mode,
          success: false,
          error: result.error ?? `E_CONSOLE_INJECT_FAILED:${result.errorKind ?? 'unknown'}`
        }
      }
      return {
        mode: this.mode,
        success: true,
        data: { characters: result.charsWritten ?? context.action.text.length }
      }
    } catch (error) {
      return {
        mode: this.mode,
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  private resolvePid(context: InjectModeExecutionContext): number | null {
    const fromTarget = this.readPid(context.target)
    if (fromTarget !== null) return fromTarget
    const fromAction = this.readPid(context.action.target)
    if (fromAction !== null) return fromAction
    return null
  }

  private readPid(value: unknown): number | null {
    if (typeof value !== 'object' || value === null) return null
    const record = value as Record<string, unknown>
    const candidate = Number(record.resolvedPid ?? record.pid)
    return Number.isInteger(candidate) && candidate > 0 ? candidate : null
  }
}
