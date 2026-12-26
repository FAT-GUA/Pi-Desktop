import { describe, expect, it } from 'vitest'
import { settingsSetSchema } from './schemas'

describe('session auto archive settings schema', () => {
  it.each([0, 7, 14, 30])('accepts %i days alone or with an explicit pinned policy', (days) => {
    expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchiveDays', value: days }).success).toBe(true)
    for (const includePinned of [false, true]) {
      const req = { key: 'sessionAutoArchivePolicy', value: { days, includePinned } }
      expect(settingsSetSchema.parse(req)).toEqual(req)
    }
  })

  it('requires both policy fields with strict types and no unexpected keys', () => {
    const key = 'sessionAutoArchivePolicy'
    expect(settingsSetSchema.safeParse({ key }).success).toBe(false)
    for (const value of [undefined, null, {}, [], true, 7, { days: 7 }, { includePinned: true },
      { days: 7, includePinned: 'false' }, { days: 0, includePinned: null }, { days: 7, includePinned: true, extra: 1 }]) {
      expect(settingsSetSchema.safeParse({ key, value }).success).toBe(false)
    }
    for (const days of ['7', 1, -1, 7.5, undefined, null, true]) {
      expect(settingsSetSchema.safeParse({ key, value: { days, includePinned: true } }).success).toBe(false)
      expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchiveDays', value: days }).success).toBe(false)
    }
  })

  it('preserves false and true pinned auto-archive values through settings.set', () => {
    expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchivePinned', value: false }).data).toEqual({
      key: 'sessionAutoArchivePinned',
      value: false,
    })
    expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchivePinned', value: true }).data).toEqual({
      key: 'sessionAutoArchivePinned',
      value: true,
    })
  })

  it('rejects omitted pinned auto-archive values', () => {
    expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchivePinned' }).success).toBe(false)
    expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchivePinned', value: undefined }).success).toBe(false)
  })

  it('rejects non-boolean pinned auto-archive values', () => {
    expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchivePinned', value: 'true' }).success).toBe(false)
    expect(settingsSetSchema.safeParse({ key: 'sessionAutoArchivePinned', value: null }).success).toBe(false)
  })
})
