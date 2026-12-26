import { describe, expect, it, vi } from 'vitest'

vi.mock('electron-store', () => ({
  default: class FakeStore {
    path = ''
    store: Record<string, unknown>
    constructor(options: { defaults: Record<string, unknown> }) {
      this.store = options.defaults
    }
    has(): boolean { return false }
    delete(): void {}
    set(key: string, value: unknown): void { this.store[key] = value }
  },
}))

import { configStore, defaultCloseToTray } from './config-store'

describe('defaultCloseToTray', () => {
  it.each(['win32', 'linux'] as const)('defaults to enabled on %s', (platform) => {
    expect(defaultCloseToTray(platform)).toBe(true)
  })

  it.each(['darwin', 'freebsd'] as const)('defaults to disabled on %s', (platform) => {
    expect(defaultCloseToTray(platform)).toBe(false)
  })
})

describe('startup and close preferences', () => {
  it('starts with a fresh chat and uses the platform tray default', () => {
    expect(configStore.get('autoOpenLastProject')).toBe(false)
    expect(configStore.get('closeToTray')).toBe(defaultCloseToTray())
  })

  it.each([true, false])('honors explicitly saved values (%s)', (value) => {
    configStore.set('autoOpenLastProject', value)
    configStore.set('closeToTray', !value)
    expect(configStore.get('autoOpenLastProject')).toBe(value)
    expect(configStore.get('closeToTray')).toBe(!value)
  })
})
