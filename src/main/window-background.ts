import { execFileSync } from 'node:child_process'

/** Window background colors matching the renderer's default light/dark `--bg-base`. */
export const LIGHT_WINDOW_BACKGROUND = '#ffffff'
export const DARK_WINDOW_BACKGROUND = '#1f1f1f'

export type WindowThemeChoice = 'light' | 'dark' | 'system'

/**
 * Resolve the native BrowserWindow background before the renderer paints.
 * Using the same base color as the app theme prevents a white flash on dark startup
 * (BrowserWindow defaults to white until the page's first frame is composited).
 */
export function resolveWindowBackgroundColor(
  theme: WindowThemeChoice | string | null | undefined,
  systemPrefersDark: boolean,
): string {
  const isDark = theme === 'dark' || (theme !== 'light' && systemPrefersDark)
  return isDark ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND
}

function readGsettings(schema: string, key: string): string | null {
  try {
    return execFileSync('gsettings', ['get', schema, key], {
      encoding: 'utf8',
      timeout: 500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

/** Parse `org.gnome.desktop.interface color-scheme`; null when no explicit preference. */
export function parseColorSchemePreference(raw: string | null | undefined): boolean | null {
  const value = String(raw ?? '').toLowerCase()
  if (value.includes('prefer-dark')) return true
  if (value.includes('prefer-light')) return false
  return null
}

/**
 * Synchronous system dark-mode detection for the pre-paint window background.
 * On Linux, `nativeTheme.shouldUseDarkColors` can still be false right after `app.whenReady()`
 * (Chromium finishes reading the portal/GTK setting a few dozen ms later), which would paint
 * the window white on a dark desktop. Query the desktop setting directly instead.
 */
export function resolveSystemPrefersDarkSync(
  platform: NodeJS.Platform = process.platform,
  nativeShouldUseDarkColors = false,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform === 'linux') {
    const scheme = parseColorSchemePreference(
      readGsettings('org.gnome.desktop.interface', 'color-scheme'),
    )
    if (scheme !== null) return scheme
    const gtkTheme = readGsettings('org.gnome.desktop.interface', 'gtk-theme')
    if (gtkTheme && /dark/i.test(gtkTheme)) return true
    if (/dark/i.test(env.GTK_THEME ?? '')) return true
  }
  return nativeShouldUseDarkColors
}
