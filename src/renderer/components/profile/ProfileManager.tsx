import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Profile } from '@shared/schemas/r8-runtime'
import { Icon } from '../icon/Icon'
import { useProfileStore } from '../../stores/profileStore'
import { useT } from '../../hooks/useT'
import { ProfileEditor } from './ProfileEditor'
import { LauncherPanel } from './LauncherPanel'

// source: 04-spec §6 — Profile manager: per-CLI tabs -> profile cards -> editor -> launcher panel.
// lucide/brand icon tokens only, NO emoji, NO api-key field. This is entry point #1 (nav Profile tab).

type CliValue = NonNullable<Profile['targetCli']>

const CLI_TABS: Array<{ cli: CliValue; label: string; icon: string }> = [
  { cli: 'claude-code', label: 'Claude', icon: 'brand:Claude' },
  { cli: 'codex', label: 'Codex', icon: 'brand:OpenAI' },
  { cli: 'antigravity', label: 'Antigravity', icon: 'lucide:Sparkles' },
  { cli: 'gemini-cli', label: 'Gemini', icon: 'brand:GoogleGemini' }
]

export interface ProfileManagerProps {
  // Optional deep-link: open the launcher panel for this profile id on mount (entry point #2/#3 hook).
  launchProfileId?: string
  onManagedSessionLaunched?: (sessionId: string) => void
}

export function ProfileManager({ launchProfileId, onManagedSessionLaunched }: ProfileManagerProps) {
  const { t } = useT()
  const panelId = useId()
  const [activeCli, setActiveCli] = useState<CliValue>('claude-code')
  const [editing, setEditing] = useState<Partial<Profile> | null>(null)
  const [launching, setLaunching] = useState<Profile | null>(null)
  // One-shot guard for the launchProfileId deep-link (finding #27): fire the launcher exactly once per id
  // so a later profiles-identity change (hydrate always allocates a fresh object) cannot reopen it.
  const firedLaunchIdRef = useRef<string | undefined>(undefined)

  const profilesByCli = useProfileStore(state => state.profilesByCli)
  const activeByCli = useProfileStore(state => state.activeByCli)
  const error = useProfileStore(state => state.error)
  const hydrate = useProfileStore(state => state.hydrate)
  const remove = useProfileStore(state => state.remove)

  const profiles = useMemo(() => profilesByCli[activeCli] ?? [], [profilesByCli, activeCli])
  const activeId = activeByCli[activeCli]

  useEffect(() => {
    void hydrate(activeCli)
  }, [activeCli, hydrate])

  // Entry point #2/#3 hook: deep-link to launch a specific profile (command palette / project card).
  // Guarded so it fires once per id (finding #27): without the guard, profiles-identity churn from
  // hydrate (a fresh profilesByCli object on every create/update/setActive) would re-fire setLaunching and
  // reopen the launcher after the user closes it.
  useEffect(() => {
    if (!launchProfileId) {
      firedLaunchIdRef.current = undefined
      return
    }
    if (firedLaunchIdRef.current === launchProfileId) return
    const found = profiles.find(profile => profile.id === launchProfileId)
    if (found) {
      firedLaunchIdRef.current = launchProfileId
      setActiveCli(found.targetCli ?? activeCli)
      setLaunching(found)
    }
  }, [launchProfileId, profiles, activeCli])

  // source: 04-spec §6 entry #2 — command-palette "Profile: 新建" / "Profile: 启动最近使用". App.tsx
  // navigates to the monitor 'profile' sub-tab then fires these DOM events; ProfileManager reacts here so
  // the now-reachable panel opens the new-profile editor / focuses the launcher for the last-used profile.
  useEffect(() => {
    const onNew = () => setEditing({ targetCli: activeCli, icon: 'Sparkles', iconColor: '#3b82f6', workdirPolicy: 'per-launch-prompt' })
    const onLaunch = () => {
      const target = profiles.find(profile => profile.id === activeId) ?? profiles[0]
      if (target) setLaunching(target)
    }
    window.addEventListener('devhub:profile-new', onNew)
    window.addEventListener('devhub:profile-launch', onLaunch)
    return () => {
      window.removeEventListener('devhub:profile-new', onNew)
      window.removeEventListener('devhub:profile-launch', onLaunch)
    }
  }, [activeCli, profiles, activeId])

  return (
    <div className="flex h-full flex-col gap-3 p-3" data-testid="profile-manager">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5" role="tablist" aria-label={t('settings.profile.aiCli', 'AI CLI')}>
          {CLI_TABS.map(tab => (
            <button
              key={tab.cli}
              type="button"
              role="tab"
              id={`${panelId}-${tab.cli}`}
              aria-controls={panelId}
              aria-selected={activeCli === tab.cli}
              data-testid={`profile-cli-tab-${tab.cli}`}
              onClick={() => setActiveCli(tab.cli)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs content-tab-transition ${activeCli === tab.cli ? 'border-accent bg-surface-800 text-text' : 'border-surface-700 bg-surface-900 text-text-muted hover:bg-surface-800'}`}
            >
              <Icon token={tab.icon} size={14} />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          data-testid="profile-new"
          onClick={() => setEditing({ targetCli: activeCli, icon: 'Sparkles', iconColor: '#3b82f6', workdirPolicy: 'per-launch-prompt' })}
          className="inline-flex items-center gap-1.5 rounded-md border border-surface-700 bg-surface-900 px-2.5 py-1 text-xs text-text hover:bg-surface-800"
        >
          <Icon token="lucide:Plus" size={14} />
          <span>{t('settings.profile.newProfile', 'New Profile')}</span>
        </button>
      </div>

      {error ? <div className="rounded-md border border-danger/40 bg-danger/10 px-2 py-1 text-[11px] text-danger" data-testid="profile-error">{error}</div> : null}

      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${activeCli}`} className="relative" data-testid="profile-cli-content" data-cli={activeCli}>
        <div
          key={activeCli}
          data-testid="profile-cli-switch-cue"
          className="resident-switch-cue pointer-events-none"
          aria-hidden="true"
        />
        <ProfileList
          profiles={profiles}
          activeId={activeId}
          onLaunch={setLaunching}
          onEdit={profile => setEditing(profile)}
          onDelete={async (profile) => {
            if (!profile.id) return
            await remove(profile.id, 'user-explicit-delete')
          }}
        />
      </div>

      {editing ? (
        <ProfileEditor
          initial={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      {launching ? (
        <LauncherPanel
          profile={launching}
          onClose={() => setLaunching(null)}
          onManagedSessionLaunched={onManagedSessionLaunched}
        />
      ) : null}
    </div>
  )
}

interface ProfileListProps {
  profiles: Profile[]
  activeId?: string
  onLaunch: (profile: Profile) => void
  onEdit: (profile: Profile) => void
  onDelete: (profile: Profile) => void
}

function ProfileList({ profiles, activeId, onLaunch, onEdit, onDelete }: ProfileListProps) {
  const { t } = useT()
  const lastIndex = profiles.filter(profile => !profile.isBuiltin).length
  return (
    <div className="grid grid-cols-1 gap-2 md:grid-cols-2" data-testid="profile-list">
      {profiles.length === 0 && (
        <div className="col-span-full rounded-md border border-dashed border-surface-700 px-3 py-6 text-center text-xs text-text-muted" data-testid="profile-list-empty">
          {t('settings.profile.empty', 'No profiles for this CLI. Select New Profile to create one.')}
        </div>
      )}
      {profiles.map(profile => {
        const isActive = profile.id === activeId
        const deletable = !profile.isBuiltin && lastIndex > 1
        return (
          <div
            key={profile.id}
            data-testid={`profile-card-${profile.id}`}
            className={`flex flex-col gap-2 rounded-lg border px-3 py-2 ${isActive ? 'border-accent bg-surface-800' : 'border-surface-700 bg-surface-900'}`}
          >
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-md" style={{ backgroundColor: `${profile.iconColor}22` }}>
                <Icon token={`lucide:${profile.icon ?? 'Sparkles'}`} size={16} color={profile.iconColor} />
              </span>
              <div className="flex flex-col">
                <span className="text-sm text-text">{profile.name}</span>
                {profile.description ? <span className="text-[11px] text-text-muted">{profile.description}</span> : null}
              </div>
              {isActive ? <span className="ml-auto rounded bg-accent/20 px-1.5 py-0.5 text-[10px] text-accent">{t('settings.profile.recentlyUsed', 'Recently used')}</span> : null}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-text-muted">
              <span className="inline-flex items-center gap-1"><Icon token="lucide:Package" size={12} />MCP {profile.mcpIds?.length ?? 0}</span>
              <span className="inline-flex items-center gap-1"><Icon token="lucide:Zap" size={12} />Skill {profile.skillIds?.length ?? 0}</span>
              {profile.providerRef?.providerType ? <span className="rounded bg-surface-800 px-1.5 py-0.5">{profile.providerRef.providerType}</span> : null}
            </div>
            <div className="flex items-center gap-1.5">
              <button type="button" data-testid={`profile-launch-${profile.id}`} onClick={() => onLaunch(profile)} className="inline-flex items-center gap-1 rounded-md border border-accent bg-accent/10 px-2 py-1 text-xs text-accent hover:bg-accent/20">
                <Icon token="lucide:Play" size={13} /> {t('settings.profile.launch', 'Launch')}
              </button>
              <button type="button" data-testid={`profile-edit-${profile.id}`} onClick={() => onEdit(profile)} className="inline-flex items-center gap-1 rounded-md border border-surface-700 px-2 py-1 text-xs text-text hover:bg-surface-800">
                <Icon token="lucide:Pencil" size={13} /> {t('settings.profile.edit', 'Edit')}
              </button>
              <button
                type="button"
                data-testid={`profile-delete-${profile.id}`}
                disabled={!deletable}
                title={deletable
                  ? t('settings.profile.delete', 'Delete')
                  : t('settings.profile.deleteDisabled', 'Built-in or last profile cannot be deleted')}
                onClick={() => onDelete(profile)}
                className="inline-flex items-center gap-1 rounded-md border border-surface-700 px-2 py-1 text-xs text-text hover:bg-surface-800 disabled:opacity-40"
              >
                <Icon token="lucide:Trash2" size={13} /> {t('settings.profile.delete', 'Delete')}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
