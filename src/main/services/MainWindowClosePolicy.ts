import { randomUUID } from 'node:crypto'
import {
  CLOSE_PREFERENCE_WRITE_ERROR, closePreferenceSchema, ownedWorkSchema, windowCloseRequestSchema,
  windowCloseResolveSchema, windowCloseResultSchema,
  type ClosePreference, type OwnedWork, type WindowCloseRequest, type WindowCloseResult
} from '@shared/schemas/window-close'
import type { WorkbenchRendererCheckout } from '../ipc/workbenchRendererCheckout'

interface NativeResidentHandoff {
  waitForTray: () => Promise<{ isAvailable: () => boolean } | null>
  checkoutWorkbench: () => Promise<WorkbenchRendererCheckout | null>
  // Acquire only when all workbench owners are drained; keep new work fenced through shutdown.
  holdDrainedWorkbench: () => (() => void) | null
  prepareMonitoring: () => Promise<{ isCurrent: () => boolean; release: () => void } | null>
}

interface ClosePolicyOptions {
  getPreference: () => ClosePreference
  savePreference: (choice: Exclude<ClosePreference, 'unset'>) => void
  getOwnedWork: () => OwnedWork[] | Promise<OwnedWork[]>
  prompt: (request: WindowCloseRequest) => void
  ensureTray: () => boolean
  hide: () => void
  quit: (mode: 'quit' | 'park') => void
  nativeResidentHandoff?: NativeResidentHandoff
}

function workIdentity(work: OwnedWork): string {
  return JSON.stringify([work.id, work.startedAt, work.state, work.evidence])
}

/** One policy for native close, titlebar close and explicit Quit; it never owns external processes. */
export class MainWindowClosePolicy {
  private pending: WindowCloseRequest | null = null
  private deciding = false
  private approved = false

  constructor(private readonly options: ClosePolicyOptions) {}

  get quitApproved(): boolean { return this.approved }

  request(origin: WindowCloseRequest['origin'] = 'close'): Promise<WindowCloseResult> {
    return this.decide(async () => {
      if (this.approved) return this.result('quitting')
      if (this.pending && !(origin === 'quit' && this.pending.kind === 'preference')) {
        this.options.prompt(this.pending)
        return this.result('confirmation')
      }
      this.pending = null
      const preference = closePreferenceSchema.parse(this.options.getPreference())
      if (origin === 'close' && preference === 'unset') return this.ask('preference', origin, [])
      if (origin === 'close' && preference === 'tray') return this.closeToTray()
      return this.requestQuit(origin)
    })
  }

  resolve(input: unknown): Promise<WindowCloseResult> {
    return this.decide(async () => {
      const choice = windowCloseResolveSchema.parse(input)
      const request = this.pending
      if (!request || request.requestId !== choice.requestId) throw new Error('E_STALE:close request')
      if (choice.choice === 'cancel') {
        this.pending = null
        return this.result('cancelled')
      }
      if (request.kind === 'preference') {
        try {
          this.options.savePreference(choice.choice)
          if (this.options.getPreference() !== choice.choice) throw new Error(CLOSE_PREFERENCE_WRITE_ERROR)
        } catch (error) {
          console.warn('Failed to save the close preference:', error)
          return this.result('failed', CLOSE_PREFERENCE_WRITE_ERROR)
        }
        return choice.choice === 'tray' ? this.closeToTray() : this.requestQuit(request.origin)
      }
      if (choice.choice !== 'quit' || !choice.confirmOwned) throw new Error('E_VALIDATION:owned work confirmation required')
      const current = await this.readWork()
      const previouslyShown = new Set(request.work.map(workIdentity))
      if (current.some(work => !previouslyShown.has(workIdentity(work)))) {
        return this.ask('owned-work', request.origin, current)
      }
      this.pending = null
      return this.quit()
    })
  }

  private async readWork(): Promise<OwnedWork[]> {
    return ownedWorkSchema.array().max(256).parse(await this.options.getOwnedWork())
  }

  private async requestQuit(origin: WindowCloseRequest['origin']): Promise<WindowCloseResult> {
    const work = await this.readWork()
    return work.length > 0 ? this.ask('owned-work', origin, work) : this.quit()
  }

  private ask(kind: WindowCloseRequest['kind'], origin: WindowCloseRequest['origin'], work: OwnedWork[]): WindowCloseResult {
    this.pending = windowCloseRequestSchema.parse({ requestId: randomUUID(), kind, origin, work })
    this.options.prompt(this.pending)
    return this.result('confirmation')
  }

  private async closeToTray(): Promise<WindowCloseResult> {
    const handoff = this.options.nativeResidentHandoff
    if (!handoff || (await this.readWork()).length > 0) return this.hide()
    const tray = await handoff.waitForTray()
    if (!tray) return this.hide()
    const renderer = await handoff.checkoutWorkbench()
    if (!renderer) return this.hide()
    let release: (() => void) | null = null
    let monitoring: Awaited<ReturnType<NativeResidentHandoff['prepareMonitoring']>> = null
    try {
      release = handoff.holdDrainedWorkbench()
      if (release && tray.isAvailable() && renderer.isCurrent()) {
        monitoring = await handoff.prepareMonitoring()
        if (monitoring?.isCurrent() && tray.isAvailable() && renderer.isCurrent()) return this.quit('park')
      }
    } finally {
      if (!this.approved) {
        try { monitoring?.release() } finally {
          try { release?.() } finally { renderer.release() }
        }
      }
    }
    return this.hide()
  }

  private hide(): WindowCloseResult {
    if (!this.options.ensureTray()) throw new Error('E_TRAY_UNAVAILABLE')
    this.options.hide()
    this.pending = null
    return this.result('hidden')
  }

  private quit(mode: 'quit' | 'park' = 'quit'): WindowCloseResult {
    this.approved = true
    this.pending = null
    try { this.options.quit(mode) } catch (error) { this.approved = false; throw error }
    return this.result('quitting')
  }

  private result(status: WindowCloseResult['status'], error?: string): WindowCloseResult {
    return windowCloseResultSchema.parse({ status, request: this.pending, ...(error ? { error: error.slice(0, 1024) } : {}) })
  }

  private async decide(action: () => WindowCloseResult | Promise<WindowCloseResult>): Promise<WindowCloseResult> {
    if (this.deciding) return this.result('confirmation')
    this.deciding = true
    try { return await action() } catch (error) {
      return this.result('failed', error instanceof Error ? error.message : String(error))
    } finally { this.deciding = false }
  }
}
