import { Suspense, lazy, useCallback, useState } from 'react'
import { AITaskView } from './AITaskView'
import { AIIcon } from '../icons'
import { Icon } from '../icon'
import { useT } from '../../hooks/useT'

const TabsView = lazy(() =>
  import('./tabs/TabsView').then(module => ({ default: module.TabsView })))
const ProfileManager = lazy(() =>
  import('../profile/ProfileManager').then(module => ({ default: module.ProfileManager })))
const R8OpsPanel = lazy(() =>
  import('./R8OpsPanel').then(module => ({ default: module.R8OpsPanel })))

export type AIWorkspaceSection = 'sessions' | 'worksets' | 'profiles' | 'advanced'

interface AIWorkspaceViewProps {
  section: AIWorkspaceSection
  onSectionChange: (section: AIWorkspaceSection) => void
  active?: boolean
}

const SECTIONS = [
  {
    id: 'sessions',
    labelKey: 'monitor.aiWorkspace.sections.sessions',
    label: '当前会话',
    descriptionKey: 'monitor.aiWorkspace.descriptions.sessions',
    description: '盘点、状态与资源',
    icon: <AIIcon size={16} />,
  },
  {
    id: 'worksets',
    labelKey: 'monitor.aiWorkspace.sections.worksets',
    label: '任务组',
    descriptionKey: 'monitor.aiWorkspace.descriptions.worksets',
    description: '保存、恢复与批量启动',
    icon: <Icon token="lucide:Layers3" decorative size={16} />,
  },
  {
    id: 'profiles',
    labelKey: 'monitor.aiWorkspace.sections.profiles',
    label: '启动配置',
    descriptionKey: 'monitor.aiWorkspace.descriptions.profiles',
    description: '工具、目录与参数',
    icon: <Icon token="lucide:Sparkles" decorative size={16} />,
  },
  {
    id: 'advanced',
    labelKey: 'monitor.aiWorkspace.sections.advanced',
    label: '高级工具',
    descriptionKey: 'monitor.aiWorkspace.descriptions.advanced',
    description: '自动化与运行控制',
    icon: <Icon token="lucide:Wrench" decorative size={16} />,
  },
] as const

export function AIWorkspaceView({ section, onSectionChange, active = true }: AIWorkspaceViewProps) {
  const { t } = useT()
  const [managedSessionId, setManagedSessionId] = useState<string | null>(null)
  const selectedSection = SECTIONS.find(item => item.id === section) ?? SECTIONS[0]
  const consumeManagedSession = useCallback(() => setManagedSessionId(null), [])

  return (
    <div
      className="ai-workspace-shell flex h-full min-h-0 flex-col bg-surface-950"
      data-testid="ai-workspace-view"
      data-section={section}
    >
      <aside className="ai-workspace-sidebar relative flex shrink-0 border-b border-surface-700 bg-surface-900">
        <div className="pointer-events-none absolute inset-0 deco-diagonal opacity-10" />
        <div className="ai-workspace-summary relative hidden border-b border-surface-700 px-4 py-4">
          <div className="mb-2 h-1 w-12 bg-gold" />
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-gold">
            {t('monitor.aiWorkspace.eyebrow', '统一控制台')}
          </p>
          <h2 className="mt-1 text-base font-semibold text-text-primary">
            {t('monitor.aiWorkspace.title', 'AI 工作区')}
          </h2>
          <p className="mt-1 text-xs leading-5 text-text-muted">
            {t('monitor.aiWorkspace.subtitle', '会话、任务组、配置与自动化集中管理')}
          </p>
        </div>

        <nav
          className="ai-workspace-navigation relative flex min-w-0 flex-1 gap-1 overflow-x-auto p-2"
          aria-label={t('monitor.aiWorkspace.navigation', 'AI 工作区导航')}
          role="tablist"
          data-testid="ai-workspace-navigation"
        >
          {SECTIONS.map(item => {
            const selected = section === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="ai-workspace-panel"
                data-testid={`ai-workspace-section-${item.id}`}
                onClick={() => onSectionChange(item.id)}
                className={`ai-workspace-nav-item group flex min-w-max items-center gap-2 border-l-2 px-3 py-2 text-left content-tab-transition ${
                  selected
                    ? 'border-accent bg-accent/12 text-text-primary'
                    : 'border-transparent text-text-muted hover:border-gold/60 hover:bg-surface-800 hover:text-text-primary'
                }`}
              >
                <span className={selected ? 'text-accent' : 'text-text-muted group-hover:text-gold'}>{item.icon}</span>
                <span className="min-w-0">
                  <span className="ai-workspace-nav-label block whitespace-nowrap text-xs font-semibold">
                    {t(item.labelKey, item.label)}
                  </span>
                  <span className="ai-workspace-nav-description mt-0.5 hidden text-[11px] leading-4 text-text-tertiary">
                    {t(item.descriptionKey, item.description)}
                  </span>
                </span>
              </button>
            )
          })}
        </nav>
      </aside>

      <section
        id="ai-workspace-panel"
        role="tabpanel"
        className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
        aria-label={t(selectedSection.labelKey, selectedSection.label)}
      >
        <div
          key={section}
          data-testid="ai-workspace-switch-cue"
          className="resident-switch-cue pointer-events-none"
          aria-hidden="true"
        />
        {section === 'sessions' && (
          <AITaskView
            openManagedSessionId={managedSessionId ?? undefined}
            onManagedSessionConsumed={consumeManagedSession}
            active={active}
          />
        )}
        <Suspense
          fallback={section === 'sessions' ? null : (
            <div
              className="flex h-full min-h-32 items-center justify-center text-xs text-text-muted"
              role="status"
            >
              {t('common.loading', '正在加载...')}
            </div>
          )}
        >
          {section === 'worksets' && (
            <div className="h-full min-h-0">
              <TabsView />
            </div>
          )}
          {section === 'profiles' && (
            <ProfileManager
              onManagedSessionLaunched={(sessionId) => {
                setManagedSessionId(sessionId)
                onSectionChange('sessions')
              }}
            />
          )}
          {section === 'advanced' && (
            <div key="r8-ops" className="h-full min-h-0">
              <R8OpsPanel />
            </div>
          )}
        </Suspense>
      </section>
    </div>
  )
}
