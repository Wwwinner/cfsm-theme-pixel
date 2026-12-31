import { computed, shallowRef } from 'vue'
import { me } from './me'
import { bases, challenge, fetchConfig, hubs, primary } from './client'
import type { Config } from './cfsm'
import manifest from '../../theme.json'

type Field = { key?: string, type: string, default?: unknown, options?: { value: string }[], min?: number, max?: number }

export type SiteConfig = {
  defaultTheme: 'system' | 'light' | 'dark'
  cardLayout: 'grid' | 'list'
  animatedBackground: boolean
  logoUrl: string
  pixelFont: boolean
  notice: string
  showSummary: boolean
  expiryReminderDays: number
  showPrice: boolean
  hidePriceForGuests: boolean
  hideOffline: boolean
  showPing: boolean
  pingProbes: number
  pingNames: string
  defaultRange: '0.167' | '0.5' | '1' | '6' | '12' | '24' | '48' | '96' | '168'
}

export const configFields = (manifest.config as Field[]).filter((f): f is Field & { key: string } => f.type !== 'title' && !!f.key)
export const configDefaults = Object.fromEntries(configFields.map(f => [f.key, f.default])) as SiteConfig

export function fits(field: Field, value: unknown): boolean {
  switch (field.type) {
    case 'boolean': return typeof value === 'boolean'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
      && value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity)
    case 'select': return !!field.options?.some(o => o.value === value)
    case 'string':
    case 'text': return typeof value === 'string'
    default: return false
  }
}

export const config = shallowRef<SiteConfig>({ ...configDefaults })
export const rebuilding = shallowRef(false)

/** The master switch applies to cards and details, including signed-in users. */
export const showNodePrice = computed(() => config.value.showPrice &&
  (!config.value.hidePriceForGuests || me.value?.authed === true))

export function resolvedConfig(saved: Record<string, unknown>): SiteConfig {
  const valid = configFields.filter(f => Object.hasOwn(saved, f.key) && fits(f, saved[f.key]))
  return { ...configDefaults, ...Object.fromEntries(valid.map(f => [f.key, saved[f.key]])) }
}

export function siteOptions(site: Config) {
  return { defaultTheme: site.preferred_theme, ...site.theme_options }
}

export async function loadConfig(token?: string): Promise<SiteConfig> {
  rebuilding.value = true
  me.value = null
  const pending = challenge.value
  try {
    for (const base of bases) await fetchConfig(base, base === pending?.base ? token : undefined)
    const site = hubs.get(primary)!
    config.value = resolvedConfig(siteOptions(site))
    me.value = { authed: site.authorization, site_name: site.site_title, version: site.version,
      public_page: site.is_public === true || site.is_public === 'true' }
    challenge.value = undefined
    return config.value
  }
  finally { rebuilding.value = false }
}
