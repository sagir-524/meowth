import { readonly, ref } from 'vue'
import { Monitor, Moon, Sun } from '@lucide/vue'
import type { Data } from '@generated/data'

export type ThemePreference = Data.SharedProps['preferences']['theme']

export const themeOptions = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const

const COOKIE = 'app_theme'
const ONE_YEAR = 60 * 60 * 24 * 365

const preference = ref<ThemePreference>('system')
let osPrefersDark: MediaQueryList | undefined

function apply() {
  const dark =
    preference.value === 'dark' || (preference.value === 'system' && !!osPrefersDark?.matches)
  const root = document.documentElement

  root.dataset.themePreference = preference.value
  root.classList.toggle('dark', dark)
  root.style.colorScheme = dark ? 'dark' : 'light'
  // The bar around the installed app, in the page's --background
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#0a0a0a' : '#ffffff')
}

/**
 * Call once when the app boots. The server has already validated the preference
 * and written it on <html>. From here on the page follows OS changes while the
 * preference is "system".
 */
export function initTheme() {
  if (osPrefersDark) return

  preference.value =
    (document.documentElement.dataset.themePreference as ThemePreference | undefined) ?? 'system'
  osPrefersDark = window.matchMedia('(prefers-color-scheme: dark)')
  osPrefersDark.addEventListener('change', apply)
  apply()
}

function setPreference(next: ThemePreference) {
  preference.value = next
  document.cookie = `${COOKIE}=${next}; path=/; max-age=${ONE_YEAR}; samesite=lax`
  apply()
}

export function useTheme() {
  return { preference: readonly(preference), setPreference }
}
