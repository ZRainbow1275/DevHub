// source: 0602/01-spec §3.8 / §5 — request-continue arm/disarm DOM events. The command-palette entry
// (#3) navigates to the AI-task tab then fires one of these so the in-tab arm/disarm control + the
// first-time consent surface stay the single source of truth (R8-REDUNDANCY-FIRST, no parallel consent).

export const REQUEST_CONTINUE_ARM_EVENT = 'devhub:request-continue-arm'
export const REQUEST_CONTINUE_DISARM_EVENT = 'devhub:request-continue-disarm'

export interface RequestContinueArmEventDetail {
  taskKey?: string
  source: string
  at: number
}

export function dispatchRequestContinueArm(source: string, taskKey?: string): void {
  window.dispatchEvent(new CustomEvent<RequestContinueArmEventDetail>(REQUEST_CONTINUE_ARM_EVENT, {
    detail: { taskKey, source, at: Date.now() }
  }))
}

export function dispatchRequestContinueDisarm(source: string, taskKey?: string): void {
  window.dispatchEvent(new CustomEvent<RequestContinueArmEventDetail>(REQUEST_CONTINUE_DISARM_EVENT, {
    detail: { taskKey, source, at: Date.now() }
  }))
}
