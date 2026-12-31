import Store from 'electron-store'
import {
  localeManifestSchema,
  localeSchema,
  localeSetRequestSchema,
  type Locale,
  type LocaleManifest,
} from '@shared/schemas/r8-runtime'

interface LocaleStoreShape {
  locale?: Locale
  userSelected: boolean
}

const DEFAULT_LOCALE: Locale = 'zh-CN'

const LOCALE_MANIFESTS: LocaleManifest[] = [
  localeManifestSchema.parse({
    locale: 'zh-CN',
    displayName: 'Simplified Chinese',
    nativeName: '简体中文',
    status: 'stable',
    coverage: 1,
    updatedAt: 0,
  }),
  localeManifestSchema.parse({
    locale: 'en-US',
    displayName: 'English',
    nativeName: 'English',
    status: 'stable',
    coverage: 1,
    updatedAt: 0,
  }),
]

export class LocaleStore {
  private readonly store: Store<LocaleStoreShape>
  private readonly systemLocale: string

  constructor(store?: Store<LocaleStoreShape>, systemLocale = Intl.DateTimeFormat().resolvedOptions().locale) {
    this.store = store ?? new Store<LocaleStoreShape>({
      name: 'devhub-locale',
      defaults: { userSelected: false },
    })
    this.systemLocale = systemLocale
  }

  getLocale(): Locale {
    const stored = localeSchema.safeParse(this.store.get('locale'))
    if (this.store.get('userSelected', false) && stored.success) return stored.data

    // Before userSelected existed, en-US could only have been chosen explicitly because zh-CN was the
    // fixed default. Preserve that legacy choice; a legacy zh-CN default follows the OS as requested.
    if (stored.success && stored.data === 'en-US') {
      this.store.set('userSelected', true)
      return stored.data
    }
    return this.systemLocale.toLowerCase().startsWith('en') ? 'en-US' : DEFAULT_LOCALE
  }

  setLocale(locale: Locale): Locale {
    const parsed = localeSetRequestSchema.parse({ locale })
    this.store.set('locale', parsed.locale)
    this.store.set('userSelected', true)
    return parsed.locale
  }

  listLocales(): LocaleManifest[] {
    return LOCALE_MANIFESTS
  }

  reloadResources(): number {
    return LOCALE_MANIFESTS.length
  }
}
