/** Private, session-scoped PSConsoleHostReadLine markers; output and keyboard input alone prove no activity. */
export class PowerShellActivity {
  state: 'idle' | 'active' | 'unknown' = 'unknown'
  generation = 0
  startedAt = 0
  private pending = ''
  private readonly prefix: string

  constructor(readonly nonce: string) { this.prefix = `\x1b]633;DevHub;${nonce};` }

  launchArgs(): string[] {
    const script = `try {
  Import-Module PSReadLine -ErrorAction Stop
  $dhOriginal = (Get-Command PSConsoleHostReadLine -CommandType Function -ErrorAction Stop).ScriptBlock
  $dhPrefix = [string][char]27 + ']633;DevHub;${this.nonce};'
  Set-Item -Path Function:global:PSConsoleHostReadLine -Value ({
    [Console]::Write($dhPrefix + 'idle' + [char]7)
    try { $dhLine = & $dhOriginal } catch { [Console]::Write($dhPrefix + 'unknown' + [char]7); throw }
    if (-not [string]::IsNullOrWhiteSpace($dhLine)) { [Console]::Write($dhPrefix + 'active' + [char]7) }
    return $dhLine
  }.GetNewClosure()) -ErrorAction Stop
} catch { [Console]::Write([string][char]27 + ']633;DevHub;${this.nonce};unknown' + [char]7) }`
    return ['-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
  }

  invalidateInput(data: string): void {
    // Input acceptance is not execution evidence. Wait for the owned shell's lifecycle marker.
    if (this.state === 'idle' && /[\r\n]/.test(data)) this.state = 'unknown'
  }

  consume(data: string): string {
    let remaining = this.pending + data
    this.pending = ''
    let visible = ''
    while (remaining) {
      const start = remaining.indexOf(this.prefix)
      if (start < 0) {
        let partial = Math.min(this.prefix.length - 1, remaining.length)
        while (partial > 0 && !this.prefix.startsWith(remaining.slice(-partial))) partial--
        visible += partial ? remaining.slice(0, -partial) : remaining
        this.pending = partial ? remaining.slice(-partial) : ''
        break
      }
      visible += remaining.slice(0, start)
      remaining = remaining.slice(start)
      const end = remaining.indexOf('\x07', this.prefix.length)
      if (end < 0) {
        if (remaining.length <= this.prefix.length + 16) this.pending = remaining
        else { visible += remaining; this.state = 'unknown' }
        break
      }
      const state = remaining.slice(this.prefix.length, end)
      if (state === 'idle' || state === 'active' || state === 'unknown') {
        this.state = state
        if (state === 'active') { this.generation++; this.startedAt = Date.now() }
      } else { visible += remaining.slice(0, end + 1); this.state = 'unknown' }
      remaining = remaining.slice(end + 1)
    }
    return visible
  }
}
