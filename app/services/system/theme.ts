import type { HttpContext } from '@adonisjs/core/http'

export const THEME_PREFERENCES = ['light', 'dark', 'system'] as const

export type ThemePreference = (typeof THEME_PREFERENCES)[number]

/**
 * The theme preference from the "app_theme" cookie, which the browser writes.
 * The value ends up in the page, so anything unknown is treated as "system".
 */
export function readThemePreference(request?: HttpContext['request']): ThemePreference {
  const value: unknown = request?.plainCookie('app_theme', { encoded: false })

  return THEME_PREFERENCES.find((theme) => theme === value) ?? 'system'
}
