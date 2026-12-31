import Store from 'electron-store'

interface PopoutPositionStoreShape {
  positions: Record<string, unknown>
}

const DEFAULT_STORE: PopoutPositionStoreShape = { positions: {} }

/**
 * Local-float geometry has no active consumer. Keep only this startup
 * sanitizer so historical records cannot be mistaken for current state.
 */
export function sanitizeLegacyPopoutPositionStore(
  store = new Store<PopoutPositionStoreShape>({
    name: 'popout-positions',
    defaults: DEFAULT_STORE,
  })
): void {
  const positions = store.get('positions', {})
  if (
    typeof positions !== 'object'
    || positions === null
    || Array.isArray(positions)
    || Object.keys(positions).length > 0
  ) {
    store.set('positions', {})
  }
}
