import { describe, expect, it } from 'vitest'
import {
  DARK_WINDOW_BACKGROUND,
  LIGHT_WINDOW_BACKGROUND,
  parseColorSchemePreference,
  resolveSystemPrefersDarkSync,
  resolveWindowBackgroundColor,
} from './window-background'

describe('resolveWindowBackgroundColor', () => {
  it('uses dark background when theme is explicitly dark', () => {
    expect(resolveWindowBackgroundColor('dark', false)).toBe(DARK_WINDOW_BACKGROUND)
    expect(resolveWindowBackgroundColor('dark', true)).toBe(DARK_WINDOW_BACKGROUND)
  })

  it('uses light background when theme is explicitly light', () => {
    expect(resolveWindowBackgroundColor('light', true)).toBe(LIGHT_WINDOW_BACKGROUND)
    expect(resolveWindowBackgroundColor('light', false)).toBe(LIGHT_WINDOW_BACKGROUND)
  })

  it('follows the OS preference when theme is system or unset', () => {
    expect(resolveWindowBackgroundColor('system', true)).toBe(DARK_WINDOW_BACKGROUND)
    expect(resolveWindowBackgroundColor('system', false)).toBe(LIGHT_WINDOW_BACKGROUND)
    expect(resolveWindowBackgroundColor(undefined, true)).toBe(DARK_WINDOW_BACKGROUND)
    expect(resolveWindowBackgroundColor(undefined, false)).toBe(LIGHT_WINDOW_BACKGROUND)
  })
})

describe('parseColorSchemePreference', () => {
  it('recognizes prefer-dark and prefer-light', () => {
    expect(parseColorSchemePreference("'prefer-dark'")).toBe(true)
    expect(parseColorSchemePreference("'prefer-light'")).toBe(false)
    expect(parseColorSchemePreference("'default'")).toBeNull()
    expect(parseColorSchemePreference(null)).toBeNull()
  })
})

describe('resolveSystemPrefersDarkSync', () => {
  it('uses nativeTheme value on non-Linux platforms', () => {
    expect(resolveSystemPrefersDarkSync('darwin', true)).toBe(true)
    expect(resolveSystemPrefersDarkSync('win32', false)).toBe(false)
  })
})
