import type { CommandLine, Display } from 'electron'

const TILE_BUDGET_SWITCH = 'force-gpu-mem-available-mb'

export function applyWorkbenchTileBudget(
  commandLine: Pick<CommandLine, 'hasSwitch' | 'appendSwitch'>,
  getAllDisplays: () => readonly Pick<Display, 'bounds' | 'scaleFactor'>[],
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch
): void {
  if (platform !== 'win32' || arch !== 'x64') return
  if ([TILE_BUDGET_SWITCH, 'disable-gpu', 'disable-gpu-compositing'].some(name => commandLine.hasSwitch(name))) return

  let largestArea = 0
  for (const { bounds: { width, height }, scaleFactor } of getAllDisplays()) {
    if (width <= 0 || height <= 0 || scaleFactor <= 0) continue
    const area = Math.round(width * scaleFactor) * Math.round(height * scaleFactor)
    if (Number.isSafeInteger(area)) largestArea = Math.max(largestArea, area)
  }
  if (largestArea === 0) return

  // High-zoom overlays lost paint at the lower two-frame budget.
  const threeFramesMiB = (largestArea * 3 * 4) / (1024 ** 2)
  const stepMiB = 16
  const budgetMiB = Math.max(48, Math.ceil(threeFramesMiB / stepMiB) * stepMiB)
  commandLine.appendSwitch(TILE_BUDGET_SWITCH, String(budgetMiB))
}
