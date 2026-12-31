import type { StatusTile } from '@shared/schemas/r8-runtime'
import type { TranslationKey } from '../../i18n/keys'

type Translate = (key: TranslationKey, fallback?: string) => string

const TILE_TRANSLATION_BASE = {
  cpu: 'statusbar.tiles.cpu',
  mem: 'statusbar.tiles.mem',
  net: 'statusbar.tiles.net',
  battery: 'statusbar.tiles.battery',
  projects: 'statusbar.tiles.projects',
  'ai-tasks': 'statusbar.tiles.aiTasks',
  'public-ports': 'statusbar.tiles.publicPorts',
  'listening-ports': 'statusbar.tiles.listeningPorts',
  notifications: 'statusbar.tiles.notifications',
  popouts: 'statusbar.tiles.popouts',
  theme: 'statusbar.tiles.theme',
  cmdk: 'statusbar.tiles.cmdk',
  time: 'statusbar.tiles.time'
} as const satisfies Record<StatusTile['id'], string>

const THEME_VALUE_TRANSLATION_KEY = {
  constructivism: 'settings.appearance.themes.constructivism.name',
  cyberpunk: 'settings.appearance.themes.cyberpunk.name',
  swiss: 'settings.appearance.themes.swiss.name',
  'modern-light': 'settings.appearance.themes.modernLight.name',
  'warm-light': 'settings.appearance.themes.warmLight.name',
  dark: 'settings.appearance.themes.dark.name',
  light: 'settings.appearance.themes.light.name'
} as const

export function localizeStatusTileLabel(tile: StatusTile, t: Translate): string {
  return t(`${TILE_TRANSLATION_BASE[tile.id]}.label` as TranslationKey, tile.label)
}

export function localizeStatusTileTooltip(tile: StatusTile, t: Translate): string {
  return t(
    `${TILE_TRANSLATION_BASE[tile.id]}.tooltip` as TranslationKey,
    tile.tooltip ?? tile.label
  )
}

export function localizeStatusTileValue(tile: StatusTile, t: Translate, themeSlug?: string): string {
  if (tile.id !== 'theme' || !themeSlug) return String(tile.value)
  const translationKey = (THEME_VALUE_TRANSLATION_KEY as Record<string, TranslationKey>)[themeSlug]
  return translationKey ? t(translationKey, String(tile.value)) : String(tile.value)
}
