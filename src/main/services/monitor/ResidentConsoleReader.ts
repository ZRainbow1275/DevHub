import { consoleReadRequestSchema, consoleReadResultSchema, type ConsoleReadDegrade, type ConsoleReadResult } from '@shared/schemas/external-terminal'
import { consoleBridgeTargetCapabilityParamsSchema, consoleBridgeTitleResultSchema, type ConsoleBridgeTitleResult } from '@shared/schemas/console-bridge-rpc'
import { PowerShellGatewayTimeoutError, ResidentConsoleHelperUnavailableError, type PowerShellGateway } from '../runtime/PowerShellGateway'

const FLAG_OFF_ERROR = 'E_FLAG_OFF:R9.console.bridge disabled'

function readFailure(cause: unknown): { error: string; degradedTo: ConsoleReadDegrade } {
  if (cause instanceof ResidentConsoleHelperUnavailableError ||
      (cause instanceof RangeError && cause.message === 'E_RESIDENT_CONSOLE_ARGUMENTS')) {
    return { error: cause.message, degradedTo: 'unavailable' }
  }
  return {
    error: cause instanceof PowerShellGatewayTimeoutError
      ? 'E_BRIDGE_TIMEOUT:resident console read timed out'
      : 'E_BRIDGE_READ:resident console read failed',
    degradedTo: 'title-only'
  }
}

export function createResidentConsoleReader(
  gateway: Pick<PowerShellGateway, 'executeResidentConsole'>,
  isEnabled: () => boolean
) {
  return {
    async readTitle(input: { pid: number }, startedAt: number): Promise<ConsoleBridgeTitleResult> {
      const { pid } = consoleBridgeTargetCapabilityParamsSchema.parse(input)
      if (!isEnabled()) return { ok: false, pid, attached: false, error: FLAG_OFF_ERROR }
      try {
        const stdout = await gateway.executeResidentConsole({ kind: 'title', pid, startedAt })
        const result = consoleBridgeTitleResultSchema.parse(JSON.parse(stdout))
        if (result.pid !== pid || (result.ok && (!result.attached || !result.title))) {
          throw new Error('E_RESIDENT_CONSOLE_RESULT')
        }
        return result
      } catch (error) {
        return { ok: false, pid, attached: false, error: readFailure(error).error }
      }
    },

    async readTail(input: { pid: number; lines: number }, startedAt: number): Promise<ConsoleReadResult> {
      const { pid, lines, maxChars } = consoleReadRequestSchema.parse(input)
      if (!isEnabled()) return { ok: false, pid, attached: false, degradedTo: 'unavailable', error: FLAG_OFF_ERROR }
      try {
        const stdout = await gateway.executeResidentConsole({ kind: 'tail', pid, startedAt, lines, maxChars })
        const result = consoleReadResultSchema.parse(JSON.parse(stdout))
        if (result.pid !== pid || (result.ok && (!result.attached || result.text === undefined ||
            result.text.length > maxChars || result.lineCount === undefined || result.lineCount < 1 || result.lineCount > lines))) {
          throw new Error('E_RESIDENT_CONSOLE_RESULT')
        }
        return result
      } catch (error) {
        return { ok: false, pid, attached: false, ...readFailure(error) }
      }
    }
  }
}
