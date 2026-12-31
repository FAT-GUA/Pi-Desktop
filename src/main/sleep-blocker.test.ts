import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  start: vi.fn(() => 42),
  stop: vi.fn(() => true),
  get: vi.fn(() => true as unknown),
}))

vi.mock('electron', () => ({
  powerSaveBlocker: { start: mocks.start, stop: mocks.stop },
}))
vi.mock('./config-store', () => ({
  configStore: { get: mocks.get },
}))
vi.mock('./worker-manager', () => ({ workerManager: {} }))

import {
  _resetSleepBlockerForTests,
  isSleepBlocking,
  refreshSleepBlockSetting,
  setSessionBusy,
  stopSleepBlock,
} from './sleep-blocker'

beforeEach(() => {
  _resetSleepBlockerForTests()
  mocks.start.mockReset().mockReturnValue(42)
  mocks.stop.mockReset().mockReturnValue(true)
  mocks.get.mockReset().mockReturnValue(true)
})

describe('sleep blocker', () => {
  it('blocks sleep while a session is busy and the setting is enabled', () => {
    expect(setSessionBusy(true)).toEqual({ ok: true, blocking: true })
    expect(mocks.start).toHaveBeenCalledWith('prevent-app-suspension')
    expect(isSleepBlocking()).toBe(true)
  })

  it('does not block sleep when the setting is disabled', () => {
    mocks.get.mockReturnValue(false)
    expect(setSessionBusy(true)).toEqual({ ok: true, blocking: false })
    expect(mocks.start).not.toHaveBeenCalled()
  })

  it('stops blocking when the session becomes idle', () => {
    setSessionBusy(true)
    expect(setSessionBusy(false)).toEqual({ ok: true, blocking: false })
    expect(mocks.stop).toHaveBeenCalledWith(42)
    expect(isSleepBlocking()).toBe(false)
  })

  it('applies a setting change immediately while a session is busy', () => {
    setSessionBusy(true)
    mocks.get.mockReturnValue(false)
    expect(refreshSleepBlockSetting()).toEqual({ ok: true, blocking: false })
    expect(mocks.stop).toHaveBeenCalledWith(42)
    mocks.get.mockReturnValue(true)
    expect(refreshSleepBlockSetting()).toEqual({ ok: true, blocking: true })
    expect(mocks.start).toHaveBeenCalledTimes(2)
  })

  it('does not start a blocker when the setting is re-enabled while idle', () => {
    mocks.get.mockReturnValue(false)
    setSessionBusy(false)
    mocks.get.mockReturnValue(true)
    expect(refreshSleepBlockSetting()).toEqual({ ok: true, blocking: false })
    expect(mocks.start).not.toHaveBeenCalled()
  })

  it('stops any active blocker on quit', () => {
    setSessionBusy(true)
    stopSleepBlock()
    expect(mocks.stop).toHaveBeenCalledWith(42)
    expect(isSleepBlocking()).toBe(false)
  })
})
