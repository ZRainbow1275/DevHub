import { describe, expect, it, vi } from 'vitest'
import { PowerShellGatewayTimeoutError, ResidentConsoleHelperUnavailableError, type PowerShellGateway } from '../runtime/PowerShellGateway'
import { createResidentConsoleReader } from './ResidentConsoleReader'

const pid = 42
const startedAt = 1_795_879_000_123
const tailInput = { pid, lines: 80 }

describe('ResidentConsoleReader', () => {
  it('keeps both readers unavailable with the bridge flag disabled without queuing work', async () => {
    const executeResidentConsole = vi.fn<PowerShellGateway['executeResidentConsole']>()
    const reader = createResidentConsoleReader({ executeResidentConsole }, () => false)
    const disabled = { ok: false, pid, attached: false, error: 'E_FLAG_OFF:R9.console.bridge disabled' }

    await expect(reader.readTitle({ pid }, startedAt)).resolves.toEqual(disabled)
    await expect(reader.readTail(tailInput, startedAt)).resolves.toEqual({ ...disabled, degradedTo: 'unavailable' })
    expect(executeResidentConsole).not.toHaveBeenCalled()
  })

  it('returns the exact title and bounded raw tail, with birth kept outside the old input payload', async () => {
    const title = { ok: true, pid, attached: true, title: '控制台 "⠹"' }
    const tail = { ...title, text: 'row\\1\n\nrow2\n末行', lineCount: 80 }
    const executeResidentConsole = vi.fn<PowerShellGateway['executeResidentConsole']>()
      .mockResolvedValueOnce(JSON.stringify(title))
      .mockResolvedValueOnce(JSON.stringify(tail))
    const reader = createResidentConsoleReader({ executeResidentConsole }, () => true)

    await expect(reader.readTitle({ pid }, startedAt)).resolves.toEqual(title)
    await expect(reader.readTail(tailInput, startedAt)).resolves.toEqual(tail)
    expect(executeResidentConsole.mock.calls).toEqual([
      [{ kind: 'title', pid, startedAt }],
      [{ kind: 'tail', ...tailInput, startedAt, maxChars: 20_000 }]
    ])
  })

  it('keeps the native generation rejection and refuses wrong-PID or malformed success output', async () => {
    const rejected = { ok: false, pid, attached: false, error: 'E_TARGET_GENERATION', degradedTo: 'title-only' }
    const executeResidentConsole = vi.fn<PowerShellGateway['executeResidentConsole']>()
      .mockResolvedValueOnce(JSON.stringify(rejected))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, pid: pid + 1, attached: true, title: 'wrong PID' }))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, pid, attached: true, text: 'x', lineCount: 81 }))
    const reader = createResidentConsoleReader({ executeResidentConsole }, () => true)

    await expect(reader.readTail(tailInput, startedAt)).resolves.toEqual(rejected)
    const failure = { ok: false, pid, attached: false, error: 'E_BRIDGE_READ:resident console read failed' }
    await expect(reader.readTitle({ pid }, startedAt)).resolves.toEqual(failure)
    await expect(reader.readTail(tailInput, startedAt)).resolves.toEqual({ ...failure, degradedTo: 'title-only' })
  })

  it.each([
    [new ResidentConsoleHelperUnavailableError(), 'unavailable', 'E_BRIDGE_SPAWN:resident console helper unavailable'],
    [new RangeError('E_RESIDENT_CONSOLE_ARGUMENTS'), 'unavailable', 'E_RESIDENT_CONSOLE_ARGUMENTS'],
    [new PowerShellGatewayTimeoutError(5_000), 'title-only', 'E_BRIDGE_TIMEOUT:resident console read timed out']
  ])('keeps gateway rejection typed: %s', async (cause, degradedTo, error) => {
    const executeResidentConsole = vi.fn<PowerShellGateway['executeResidentConsole']>().mockRejectedValue(cause)
    const reader = createResidentConsoleReader({ executeResidentConsole }, () => true)

    await expect(reader.readTail(tailInput, startedAt)).resolves.toEqual({ ok: false, pid, attached: false, degradedTo, error })
    await expect(reader.readTitle({ pid }, startedAt)).resolves.toEqual({ ok: false, pid, attached: false, error })
  })
})
