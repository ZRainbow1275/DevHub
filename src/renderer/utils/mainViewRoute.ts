export type MainView = 'logs' | 'monitor' | 'dashboard'

export function resolveMainViewRoute(location: Pick<Location, 'hash' | 'pathname' | 'search'>): { mainView: MainView; monitorTab: 'topology' | null } {
  const params = new URLSearchParams(location.search)
  if (
    location.hash === '#/topology/global'
    || location.hash === '#/monitor/topology'
    || location.pathname.endsWith('/topology/global')
  ) {
    return { mainView: 'monitor', monitorTab: 'topology' }
  }
  if (params.get('surface') === 'monitor' || location.pathname.endsWith('/monitor')) {
    return { mainView: 'monitor', monitorTab: null }
  }
  if (location.hash === '#/dashboard' || location.pathname.endsWith('/dashboard')) {
    return { mainView: 'dashboard', monitorTab: null }
  }
  return { mainView: 'dashboard', monitorTab: null }
}
