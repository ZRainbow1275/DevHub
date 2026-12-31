import { create } from 'zustand'
import type {
  CliState,
  Profile,
  ProfileDeleteResult,
  ProfileL1Status,
  ProfileLaunchPlan,
  ProfileSafetySummary
} from '@shared/schemas/r8-runtime'
import type { TerminalLaunchTarget } from '@shared/schemas/external-terminal'

// source: 04-spec §6 — Profile renderer store (drawerStore-style hydrate-on-start + write-through).
// Profiles take effect via launch-time injection only; this store never mutates global config.

type LaunchResult = { ok: boolean; error?: string; errorKind?: string; managedSessionId?: string; plan?: ProfileLaunchPlan }

interface ProfileStore {
  profilesByCli: Record<string, Profile[]>
  activeByCli: Record<string, string | undefined>
  l1: ProfileL1Status
  hydrated: boolean
  error: string | null
  hydrate: (targetCli: string) => Promise<void>
  refreshL1: () => Promise<void>
  create: (profile: Partial<Profile>) => Promise<Profile | null>
  update: (profile: Partial<Profile>) => Promise<Profile | null>
  remove: (id: string, confirmedBy: string) => Promise<ProfileDeleteResult | null>
  activate: (id: string) => Promise<CliState | null>
  safetySummary: (input: { id: string; chosenWorkdir?: string; terminalKind?: string; launchTarget?: TerminalLaunchTarget; confirmedBy?: string }) => Promise<ProfileSafetySummary | null>
  launch: (input: { id: string; chosenWorkdir?: string; terminalKind?: string; launchTarget?: TerminalLaunchTarget; title?: string; confirmedBy?: string }) => Promise<LaunchResult | null>
  unlockL1: (confirmedBy: string, ttlMs?: number) => Promise<ProfileL1Status | null>
}

function getBridge() {
  // External-terminal/console/profile bridges live under window.devhub.r8.* (siblings of drawer/command/inject).
  return typeof window === 'undefined' ? undefined : window.devhub?.r8?.profile
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const useProfileStore = create<ProfileStore>((set, get) => ({
  profilesByCli: {},
  activeByCli: {},
  l1: { unlocked: false },
  hydrated: false,
  error: null,

  hydrate: async (targetCli) => {
    const bridge = getBridge()
    if (!bridge?.list) {
      set({ hydrated: true, error: null })
      return
    }
    try {
      const profiles = await bridge.list(targetCli)
      const active = await bridge.getActive(targetCli).catch(() => null)
      set(state => ({
        profilesByCli: { ...state.profilesByCli, [targetCli]: profiles },
        activeByCli: { ...state.activeByCli, [targetCli]: active?.id },
        hydrated: true,
        error: null
      }))
    } catch (error) {
      set({ hydrated: true, error: toErrorMessage(error) })
    }
  },

  refreshL1: async () => {
    const bridge = getBridge()
    if (!bridge?.l1Status) return
    try {
      const l1 = await bridge.l1Status()
      set({ l1 })
    } catch (error) {
      set({ error: toErrorMessage(error) })
    }
  },

  create: async (profile) => {
    const bridge = getBridge()
    if (!bridge?.create) return null
    try {
      const created = await bridge.create(profile)
      if (created.targetCli) await get().hydrate(created.targetCli)
      return created
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  update: async (profile) => {
    const bridge = getBridge()
    if (!bridge?.update) return null
    try {
      const updated = await bridge.update(profile)
      if (updated.targetCli) await get().hydrate(updated.targetCli)
      return updated
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  remove: async (id, confirmedBy) => {
    const bridge = getBridge()
    if (!bridge?.remove) return null
    try {
      const result = await bridge.remove(id, confirmedBy)
      // refresh every loaded cli list (we do not know the cli here cheaply)
      for (const cli of Object.keys(get().profilesByCli)) await get().hydrate(cli)
      return result
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  activate: async (id) => {
    const bridge = getBridge()
    if (!bridge?.activate) return null
    try {
      const state = await bridge.activate(id)
      set(existing => ({ activeByCli: { ...existing.activeByCli, [state.targetCli]: id } }))
      return state
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  safetySummary: async (input) => {
    const bridge = getBridge()
    if (!bridge?.safetySummary) return null
    try {
      return await bridge.safetySummary(input)
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  launch: async (input) => {
    const bridge = getBridge()
    if (!bridge?.launch) return null
    try {
      return await bridge.launch(input)
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return { ok: false, error: toErrorMessage(error) }
    }
  },

  unlockL1: async (confirmedBy, ttlMs) => {
    const bridge = getBridge()
    if (!bridge?.l1Unlock) return null
    try {
      const l1 = await bridge.l1Unlock(confirmedBy, ttlMs)
      set({ l1 })
      return l1
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  }
}))
