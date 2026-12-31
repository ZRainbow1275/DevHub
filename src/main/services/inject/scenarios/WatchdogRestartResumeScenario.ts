import { ScenarioBase, type InjectScenarioBuildOptions } from './ScenarioBase'

export class WatchdogRestartResumeScenario extends ScenarioBase {
  readonly scenario = 'watchdog-restart-resume' as const
  // source: 0602/01-spec §3.8 + codex-watchdog reference — request-continue is an
  // automated recovery path, so its default scenario action must avoid foreground
  // input fallbacks. Prefer ConsoleBridge background input, then SHIM/pty only.
  protected readonly defaultMode = 'console-input' as const
  protected readonly defaultModeFallback = ['pty'] as const
  protected readonly defaultConfirmedBy = 'auto-policy' as const

  protected override resolveText(options: InjectScenarioBuildOptions): string {
    const text = super.resolveText(options)
    if (text.includes('[continue]')) return text
    return `${text}\n\n[continue]`
  }
}
