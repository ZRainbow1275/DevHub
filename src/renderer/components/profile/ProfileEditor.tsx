import { useState } from 'react'
import type { Profile } from '@shared/schemas/r8-runtime'
import { getProfileForbiddenEnvKeys, isProfileForbiddenEnvKey } from '@shared/schemas/profile'
import { Icon } from '../icon/Icon'
import { useProfileStore } from '../../stores/profileStore'
import { useT } from '../../hooks/useT'
import type { TranslationKey } from '../../i18n/keys'

// source: 04-spec §6 — Profile editor. NO API-KEY field (NO-API-KEY-UI): the only directory-related
// control is a CONFIG-DIR picker. envOverrides is a non-secret KEY-VALUE table; API keys/tokens/credentials
// are rejected and must live in the tool account/config directory or OS/user secret manager. Danger
// section is collapsible and requires a confirm dialog before enabling (third gate, §5.4).

interface EnvRow {
  key: string
  value: string
  // The original persisted value when it was an encrypted envelope (redacted from display). Preserved on
  // save unless the user types a replacement, so editing an unrelated field never clobbers a stored secret.
  redactedOriginal?: string
}

const WORKDIR_POLICY_OPTIONS: Array<{
  value: NonNullable<Profile['workdirPolicy']>
  labelKey: TranslationKey
  fallback: string
}> = [
  { value: 'per-launch-prompt', labelKey: 'settings.profile.workdir.perLaunch', fallback: 'Ask on each launch' },
  { value: 'fixed', labelKey: 'settings.profile.workdir.fixed', fallback: 'Fixed directory' },
  { value: 'sandbox', labelKey: 'settings.profile.workdir.sandbox', fallback: 'Sandbox' },
]

// A previously-scrubbed sensitive value is persisted as a JSON envelope string ({__devhubEncrypted:...}).
// On re-edit we must NOT display that raw blob (finding #33): show a redacted placeholder instead.
function isEncryptedLeafString(value: string): boolean {
  if (typeof value !== 'string' || !value.startsWith('{')) return false
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    return parsed.__devhubEncrypted === true && typeof parsed.value === 'string'
  } catch {
    return false
  }
}

export interface ProfileEditorProps {
  initial: Partial<Profile>
  onClose: () => void
}

export function ProfileEditor({ initial, onClose }: ProfileEditorProps) {
  const { t } = useT()
  const create = useProfileStore(state => state.create)
  const update = useProfileStore(state => state.update)

  const [name, setName] = useState(initial.name ?? '')
  const [description, setDescription] = useState(initial.description ?? '')
  const [icon, setIcon] = useState(initial.icon ?? 'Sparkles')
  const [iconColor, setIconColor] = useState(initial.iconColor ?? '#3b82f6')
  const [providerType, setProviderType] = useState(initial.providerRef?.providerType ?? '__none__')
  const [configDir, setConfigDir] = useState(initial.configDir ?? '')
  const [envRows, setEnvRows] = useState<EnvRow[]>(Object.entries(initial.envOverrides ?? {}).map(([key, value]) => {
    // A stored encrypted leaf must never surface as a raw JSON blob in the value box (finding #33): redact
    // it (empty display + remembered original) so an edit that does not touch this row preserves the secret.
    if (isEncryptedLeafString(value)) return { key, value: '', redactedOriginal: value }
    return { key, value }
  }))
  const [cliFlags, setCliFlags] = useState((initial.cliFlags ?? []).join(' '))
  const [workdirPolicy, setWorkdirPolicy] = useState<Profile['workdirPolicy']>(initial.workdirPolicy ?? 'per-launch-prompt')
  const [launchTarget, setLaunchTarget] = useState<NonNullable<Profile['launchTarget']>>(initial.launchTarget ?? 'managed-workspace')
  const [fixedWorkdir, setFixedWorkdir] = useState(initial.fixedWorkdir ?? '')
  const [mcpIds, setMcpIds] = useState((initial.mcpIds ?? []).join(' '))
  const [skillIds, setSkillIds] = useState((initial.skillIds ?? []).join(' '))
  const [dangerOpen, setDangerOpen] = useState(false)
  const [skipPermissions, setSkipPermissions] = useState(initial.danger?.skipPermissions ?? false)
  const [fullAccess, setFullAccess] = useState(initial.danger?.fullAccess ?? false)
  const [yolo, setYolo] = useState(initial.danger?.yolo ?? false)
  const [pendingDanger, setPendingDanger] = useState<null | 'skipPermissions' | 'fullAccess' | 'yolo'>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  function buildEnvOverrides(rows: EnvRow[]): Record<string, string> {
    return Object.fromEntries(
      rows
        .filter(row => row.key.trim().length > 0)
        .map(row => [row.key.trim(), row.value.length === 0 && row.redactedOriginal ? row.redactedOriginal : row.value])
    )
  }

  const envOverrides = buildEnvOverrides(envRows)
  const forbiddenEnvKeys = getProfileForbiddenEnvKeys(envOverrides)

  async function pickConfigDir() {
    // The directory picker uses the existing file-dialog bridge if present; otherwise it is a no-op
    // and the user types the path. There is NO api-key input anywhere.
    const picker = (window.devhub as unknown as { dialog?: { selectDirectory?: () => Promise<string | null> } })?.dialog?.selectDirectory
    if (picker) {
      const dir = await picker().catch(() => null)
      if (dir) setConfigDir(dir)
    }
  }

  function toggleDanger(kind: 'skipPermissions' | 'fullAccess' | 'yolo', next: boolean) {
    if (next) {
      setPendingDanger(kind)
      return
    }
    if (kind === 'skipPermissions') setSkipPermissions(false)
    if (kind === 'fullAccess') setFullAccess(false)
    if (kind === 'yolo') setYolo(false)
  }

  function confirmDanger() {
    if (pendingDanger === 'skipPermissions') setSkipPermissions(true)
    if (pendingDanger === 'fullAccess') setFullAccess(true)
    if (pendingDanger === 'yolo') setYolo(true)
    setPendingDanger(null)
  }

  async function save() {
    setSaveError(null)
    setSaving(true)
    const nextEnvOverrides = buildEnvOverrides(envRows)
    const blockedKeys = getProfileForbiddenEnvKeys(nextEnvOverrides)
    if (blockedKeys.length > 0) {
      setSaveError(t('settings.profile.secretEnvError', 'Profile environment variables cannot store secret-like keys: {{keys}}')
        .replace('{{keys}}', blockedKeys.join(', ')))
      setSaving(false)
      return
    }
    const payload: Partial<Profile> = {
      ...(initial.id ? { id: initial.id } : {}),
      targetCli: initial.targetCli,
      name,
      description: description || undefined,
      icon,
      iconColor,
      providerRef: providerType !== '__none__' ? { id: providerType, providerType } : undefined,
      configDir: configDir || undefined,
      envOverrides: nextEnvOverrides,
      cliFlags: cliFlags.split(/\s+/).filter(Boolean),
      workdirPolicy,
      fixedWorkdir: workdirPolicy === 'fixed' ? fixedWorkdir : undefined,
      launchTarget,
      mcpIds: mcpIds.split(/\s+/).filter(Boolean),
      skillIds: skillIds.split(/\s+/).filter(Boolean),
      danger: { skipPermissions, fullAccess, yolo }
    }
    const saved = initial.id ? await update(payload) : await create(payload)
    setSaving(false)
    if (saved) onClose()
    else setSaveError(t('settings.profile.saveFailed', 'Failed to save profile'))
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" data-testid="profile-editor">
      <div className="flex max-h-full w-full max-w-lg flex-col gap-3 overflow-auto rounded-lg border border-surface-700 bg-surface-900 p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm text-text">{initial.id
            ? t('settings.profile.editProfile', 'Edit Profile')
            : t('settings.profile.newProfile', 'New Profile')}</h2>
          <button type="button" aria-label={t('settings.profile.closeEditor', 'Close profile editor')} onClick={onClose} className="text-text-muted hover:text-text"><Icon token="lucide:XCircle" size={16} /></button>
        </div>

        <label className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.name', 'Name')}
          <input data-testid="profile-name" value={name} onChange={e => setName(e.target.value)} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.description', 'Description')}
          <input value={description} onChange={e => setDescription(e.target.value)} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
        </label>
        <div className="flex gap-2">
          <label className="flex flex-1 flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.iconName', 'Icon (Lucide name)')}
            <input value={icon} onChange={e => setIcon(e.target.value)} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.color', 'Color')}
            <input type="color" value={iconColor} onChange={e => setIconColor(e.target.value)} className="h-7 w-12 rounded-md border border-surface-700 bg-surface-950" />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.providerType', 'Provider type')}
          <select value={providerType} onChange={e => setProviderType(e.target.value)} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text">
            <option value="__none__">{t('settings.profile.none', 'None')}</option>
            <option value="anthropic">{t('settings.profile.providerAnthropic', 'Anthropic')}</option>
            <option value="bedrock">{t('settings.profile.providerBedrock', 'Amazon Bedrock')}</option>
            <option value="codex_oauth">codex_oauth</option>
            <option value="github_copilot">github_copilot</option>
          </select>
        </label>

        <div className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.configDir', 'Config directory (CONFIG-DIR, not an API key)')}
          <div className="flex gap-2">
            <input data-testid="profile-configdir" value={configDir} onChange={e => setConfigDir(e.target.value)} placeholder={t('settings.profile.configDirPlaceholder', 'For example, ~/.claude-profiles/aws')} className="flex-1 rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
            <button type="button" data-testid="profile-configdir-pick" onClick={() => { void pickConfigDir() }} className="inline-flex items-center gap-1 rounded-md border border-surface-700 px-2 py-1 text-xs text-text hover:bg-surface-800"><Icon token="lucide:Folder" size={13} />{t('settings.profile.select', 'Select')}</button>
          </div>
        </div>

        <div className="flex flex-col gap-1 text-[11px] text-text-muted">
          <div className="flex items-center justify-between">{t('settings.profile.environmentVariables', 'Environment variables (KEY-VALUE)')}
            <button type="button" data-testid="env-add" onClick={() => setEnvRows([...envRows, { key: '', value: '' }])} className="inline-flex items-center gap-1 rounded border border-surface-700 px-1.5 py-0.5 text-[10px] text-text hover:bg-surface-800"><Icon token="lucide:Plus" size={11} />{t('settings.profile.add', 'Add')}</button>
          </div>
          {envRows.map((row, index) => {
            // Mask the VALUE input when the user-typed KEY looks secret and mark the row as forbidden.
            const forbidden = isProfileForbiddenEnvKey(row.key)
            return (
              <div key={index} className="flex gap-1">
                <input data-testid={`env-key-${index}`} value={row.key} placeholder={t('settings.profile.envKeyPlaceholder', 'KEY')} onChange={e => setEnvRows(envRows.map((r, i) => i === index ? { ...r, key: e.target.value } : r))} className={`flex-1 rounded-md border bg-surface-950 px-2 py-1 text-xs text-text ${forbidden ? 'border-danger' : 'border-surface-700'}`} />
                <input
                  data-testid={`env-val-${index}`}
                  type={forbidden ? 'password' : 'text'}
                  autoComplete={forbidden ? 'off' : undefined}
                  value={row.value}
                  placeholder={row.redactedOriginal ? t('settings.profile.encryptedValuePlaceholder', 'Saved and encrypted; leave blank to keep unchanged') : 'VALUE'}
                  // Typing a replacement clears the redacted original so the new value is persisted.
                  onChange={e => setEnvRows(envRows.map((r, i) => i === index ? { ...r, value: e.target.value, redactedOriginal: undefined } : r))}
                  className="flex-1 rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text"
                />
                <button type="button" aria-label={t('settings.profile.removeEnv', 'Remove environment variable')} onClick={() => setEnvRows(envRows.filter((_, i) => i !== index))} className="text-text-muted hover:text-danger"><Icon token="lucide:Trash2" size={13} /></button>
              </div>
            )
          })}
          {forbiddenEnvKeys.length > 0 ? (
            <div data-testid="profile-env-secret-error" className="rounded-md border border-danger/50 bg-danger/10 px-2 py-1 text-[10px] text-danger">
              {t('settings.profile.secretEnvError', 'Profile environment variables cannot store secret-like keys: {{keys}}')
                .replace('{{keys}}', forbiddenEnvKeys.join(', '))}
            </div>
          ) : null}
          {saveError ? (
            <div data-testid="profile-save-error" className="rounded-md border border-danger/50 bg-danger/10 px-2 py-1 text-[10px] text-danger">{saveError}</div>
          ) : null}
        </div>

        <label className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.cliFlags', 'CLI flags (space-separated; danger flags are ignored here)')}
          <input value={cliFlags} onChange={e => setCliFlags(e.target.value)} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
        </label>

        <fieldset className="flex flex-col gap-1 text-[11px] text-text-muted">
          <legend>{t('settings.profile.launchTarget', 'Launch target')}</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className={`flex cursor-pointer items-start gap-2 border px-2 py-2 text-xs ${launchTarget === 'managed-workspace' ? 'border-accent bg-accent/10 text-text' : 'border-surface-700 bg-surface-950 text-text-muted'}`}>
              <input
                type="radio"
                name="launchTarget"
                value="managed-workspace"
                checked={launchTarget === 'managed-workspace'}
                onChange={() => setLaunchTarget('managed-workspace')}
              />
              <span>
                <span className="block font-medium">{t('settings.profile.launchTargetManaged', 'DevHub managed workspace')}</span>
                <span className="mt-0.5 block text-[10px] text-text-muted">{t('settings.profile.launchTargetManagedHint', 'Work directly in the embedded terminal and restore it from a Tab workset.')}</span>
              </span>
            </label>
            <label className={`flex cursor-pointer items-start gap-2 border px-2 py-2 text-xs ${launchTarget === 'external-terminal' ? 'border-accent bg-accent/10 text-text' : 'border-surface-700 bg-surface-950 text-text-muted'}`}>
              <input
                type="radio"
                name="launchTarget"
                value="external-terminal"
                checked={launchTarget === 'external-terminal'}
                onChange={() => setLaunchTarget('external-terminal')}
              />
              <span>
                <span className="block font-medium">{t('settings.profile.launchTargetExternal', 'External terminal')}</span>
                <span className="mt-0.5 block text-[10px] text-text-muted">{t('settings.profile.launchTargetExternalHint', 'Open Windows Terminal, PowerShell, or CMD outside DevHub.')}</span>
              </span>
            </label>
          </div>
        </fieldset>

        <div className="flex flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.workdirPolicy', 'Launch directory policy')}
          <div className="flex gap-3">
            {WORKDIR_POLICY_OPTIONS.map(option => (
              <label key={option.value} className="inline-flex items-center gap-1 text-xs text-text">
                <input type="radio" name="workdirPolicy" checked={workdirPolicy === option.value} onChange={() => setWorkdirPolicy(option.value)} />{t(option.labelKey, option.fallback)}
              </label>
            ))}
          </div>
          {workdirPolicy === 'fixed' ? <input value={fixedWorkdir} onChange={e => setFixedWorkdir(e.target.value)} placeholder={t('settings.profile.fixedDirectory', 'Fixed directory')} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" /> : null}
        </div>

        <div className="flex gap-2">
          <label className="flex flex-1 flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.mcpIds', 'MCP IDs (space-separated)')}
            <input value={mcpIds} onChange={e => setMcpIds(e.target.value)} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-[11px] text-text-muted">{t('settings.profile.skillIds', 'Skill IDs (space-separated)')}
            <input value={skillIds} onChange={e => setSkillIds(e.target.value)} className="rounded-md border border-surface-700 bg-surface-950 px-2 py-1 text-xs text-text" />
          </label>
        </div>

        <div className="rounded-md border border-warning/40">
          <button type="button" data-testid="profile-danger-toggle" onClick={() => setDangerOpen(!dangerOpen)} className="flex w-full items-center gap-1.5 px-2 py-1.5 text-xs text-warning">
            <Icon token="lucide:AlertTriangle" size={13} /> {t('settings.profile.dangerOptions', 'Advanced / dangerous options')} <Icon token={dangerOpen ? 'lucide:ChevronUp' : 'lucide:ChevronDown'} size={12} />
          </button>
          {dangerOpen ? (
            <div className="flex flex-col gap-1.5 border-t border-warning/30 px-2 py-2 text-xs text-text">
              <label className="inline-flex items-center gap-2"><input type="checkbox" data-testid="danger-skip-permissions" checked={skipPermissions} onChange={e => toggleDanger('skipPermissions', e.target.checked)} />{t('settings.profile.dangerClaude', 'claude --dangerously-skip-permissions')}</label>
              <label className="inline-flex items-center gap-2"><input type="checkbox" data-testid="danger-full-access" checked={fullAccess} onChange={e => toggleDanger('fullAccess', e.target.checked)} />{t('settings.profile.dangerCodex', 'codex --dangerously-bypass-approvals-and-sandbox')}</label>
              <label className="inline-flex items-center gap-2"><input type="checkbox" data-testid="danger-yolo" checked={yolo} onChange={e => toggleDanger('yolo', e.target.checked)} />{t('settings.profile.dangerGemini', 'gemini --yolo / agy --dangerously-skip-permissions')}</label>
              <span className="text-[10px] text-text-muted">{t('settings.profile.dangerHint', 'Even when enabled, danger flags enter argv only after L1 unlock and launch confirmation.')}</span>
            </div>
          ) : null}
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md border border-surface-700 px-3 py-1 text-xs text-text hover:bg-surface-800">{t('settings.profile.cancel', 'Cancel')}</button>
          <button type="button" data-testid="profile-save" disabled={saving || name.trim().length === 0 || forbiddenEnvKeys.length > 0} onClick={() => { void save() }} className="rounded-md border border-accent bg-accent/10 px-3 py-1 text-xs text-accent hover:bg-accent/20 disabled:opacity-40">{saving ? t('settings.profile.saving', 'Saving...') : t('settings.profile.save', 'Save')}</button>
        </div>
      </div>

      {pendingDanger ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-testid="danger-confirm">
          <div className="flex flex-col gap-3 rounded-lg border border-danger/50 bg-surface-900 p-4 text-text">
            <div className="flex items-center gap-2 text-danger"><Icon token="lucide:AlertTriangle" size={16} />{t('settings.profile.dangerConfirmTitle', 'Confirm dangerous option')}</div>
            <p className="max-w-xs text-xs text-text-muted">{t('settings.profile.dangerConfirmDescription', 'This option relaxes permission or sandbox limits. Even after saving, it requires L1 unlock and launch-time confirmation.')}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPendingDanger(null)} className="rounded-md border border-surface-700 px-3 py-1 text-xs text-text">{t('settings.profile.cancel', 'Cancel')}</button>
              <button type="button" data-testid="danger-confirm-yes" onClick={confirmDanger} className="rounded-md border border-danger bg-danger/10 px-3 py-1 text-xs text-danger">{t('settings.profile.confirmEnable', 'Enable')}</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
