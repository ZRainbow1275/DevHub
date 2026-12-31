import { describe, expect, it } from 'vitest'
import { resolveMainViewRoute } from './mainViewRoute'

function route(hash: string, pathname = '/', search = '') {
  return resolveMainViewRoute({ hash, pathname, search })
}

describe('main view routing', () => {
  it('maps legacy and current topology routes into the retained monitor topology tab', () => {
    expect(route('#/topology/global')).toEqual({ mainView: 'monitor', monitorTab: 'topology' })
    expect(route('#/monitor/topology')).toEqual({ mainView: 'monitor', monitorTab: 'topology' })
    expect(route('', '/topology/global')).toEqual({ mainView: 'monitor', monitorTab: 'topology' })
  })

  it('keeps dashboard as the default and preserves ordinary monitor routes', () => {
    expect(route('')).toEqual({ mainView: 'dashboard', monitorTab: null })
    expect(route('#/dashboard')).toEqual({ mainView: 'dashboard', monitorTab: null })
    expect(route('', '/monitor')).toEqual({ mainView: 'monitor', monitorTab: null })
    expect(route('', '/', '?surface=monitor')).toEqual({ mainView: 'monitor', monitorTab: null })
  })
})
